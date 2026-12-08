// Ensure proxyFetch is loaded to patch globalThis.fetch
import "open-sse/index.js";

import { getProviderConnectionByIdUnscoped, getConnection } from "@/lib/db/index.js";
import { loadScoped } from "@/lib/users/workspaceScope.js";
import {
  consumeCodexRateLimitResetCredit,
  getCodexRateLimitResetCredits,
} from "open-sse/services/usage.js";
import { getCodexUsage } from "open-sse/services/usage/codex.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { proxyOptionsFromConfig } from "@/lib/network/proxyOptions";
import { refreshAndUpdateCredentials } from "../route.js";
import { releaseCodexResetLocks } from "@/sse/services/quotaSnapshotSync.js";

const AUTH_EXPIRED_PATTERNS = ["expired", "authentication", "unauthorized", "401", "re-authorize"];

function isAuthExpiredResult(result) {
  const values = [result?.message, result?.code, result?.raw?.detail, result?.raw?.error]
    .filter(Boolean)
    .map((value) => String(value).toLowerCase());
  return values.some((value) => AUTH_EXPIRED_PATTERNS.some((pattern) => value.includes(pattern)));
}

function isAuthExpiredError(error) {
  return isAuthExpiredResult({ message: error?.message });
}

function getResponseForConsumeResult(result, redeemRequestId) {
  if (result.ok) {
    return Response.json({
      code: result.code,
      reset: true,
      windows_reset: result.windowsReset,
      redeemRequestId,
      credit: result.raw?.credit || null,
    });
  }

  if (result.noCredit) {
    return Response.json(
      {
        code: "no_credit",
        reset: false,
        windows_reset: result.windowsReset,
        message: "No Codex reset credits available.",
      },
      { status: 409 },
    );
  }

  return Response.json(
    {
      code: result.code || "unknown_response",
      reset: false,
      windows_reset: result.windowsReset,
      message: result.message || "Codex reset credit consume returned an unexpected response.",
    },
    { status: result.status >= 400 && result.status < 500 ? result.status : 502 },
  );
}

// YAN-361: switch on, only a connection the principal may read (GET) or manage (POST).
async function getCodexConnection(connectionId, capability) {
  const loaded = await loadScoped(
    capability,
    connectionId,
    getConnection,
    getProviderConnectionByIdUnscoped,
    "Connection not found",
  );
  if (loaded instanceof Response) return { response: loaded };
  const connection = loaded.row;

  if (connection.provider !== "codex") {
    return {
      response: Response.json(
        { error: "Codex reset credits are only available for Codex connections." },
        { status: 400 },
      ),
    };
  }

  const isOAuth = connection.authType === "oauth";
  const isAccessToken = connection.authType === "access_token";
  if (!isOAuth && !isAccessToken) {
    return {
      response: Response.json(
        { error: "Codex reset credits require an OAuth or access-token connection." },
        { status: 400 },
      ),
    };
  }

  const proxyConfig = await resolveConnectionProxyConfig(connection.providerSpecificData);
  const proxyOptions = proxyOptionsFromConfig(proxyConfig);

  return { connection, isOAuth, proxyOptions };
}

async function refreshCodexConnection(connection, proxyOptions) {
  try {
    const result = await refreshAndUpdateCredentials(connection, false, proxyOptions);
    return { connection: result.connection };
  } catch (refreshError) {
    console.error("[Codex Reset Credits API] Credential refresh failed:", refreshError);
    return {
      response: Response.json(
        { error: `Credential refresh failed: ${refreshError.message}` },
        { status: 401 },
      ),
    };
  }
}

export async function GET(_request, { params }) {
  let connection;
  try {
    const { connectionId } = await params;
    const resolved = await getCodexConnection(connectionId, "workspace.usage.read");
    if (resolved.response) return resolved.response;
    ({ connection } = resolved);
    const { isOAuth, proxyOptions } = resolved;

    if (isOAuth) {
      const refreshed = await refreshCodexConnection(connection, proxyOptions);
      if (refreshed.response) return refreshed.response;
      connection = refreshed.connection;
    }

    let result;
    try {
      result = await getCodexRateLimitResetCredits(
        connection.accessToken,
        proxyOptions,
        connection.providerSpecificData,
      );
    } catch (fetchError) {
      if (!isOAuth || !connection.refreshToken || !isAuthExpiredError(fetchError)) throw fetchError;
      const retryResult = await refreshAndUpdateCredentials(connection, true, proxyOptions);
      connection = retryResult.connection;
      result = await getCodexRateLimitResetCredits(
        connection.accessToken,
        proxyOptions,
        connection.providerSpecificData,
      );
    }

    return Response.json(result);
  } catch (error) {
    const provider = connection?.provider ?? "unknown";
    console.warn(`[Codex Reset Credits] ${provider}: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request, { params }) {
  let connection;
  try {
    const { connectionId } = await params;
    const resolved = await getCodexConnection(connectionId, "workspace.connections.manage");
    if (resolved.response) return resolved.response;
    ({ connection } = resolved);
    const { isOAuth, proxyOptions } = resolved;

    if (isOAuth) {
      const refreshed = await refreshCodexConnection(connection, proxyOptions);
      if (refreshed.response) return refreshed.response;
      connection = refreshed.connection;
    }

    // Server-generated redeem id prevents client-controlled replay
    const redeemRequestId = crypto.randomUUID();
    const spendStartedAt = Date.now();
    let consumeResult = await consumeCodexRateLimitResetCredit(
      connection.accessToken,
      redeemRequestId,
      proxyOptions,
    );

    if (isOAuth && isAuthExpiredResult(consumeResult) && connection.refreshToken) {
      try {
        const retryResult = await refreshAndUpdateCredentials(connection, true, proxyOptions);
        connection = retryResult.connection;
        consumeResult = await consumeCodexRateLimitResetCredit(
          connection.accessToken,
          redeemRequestId,
          proxyOptions,
        );
      } catch (retryError) {
        console.warn(`[Codex Reset Credits] force refresh failed: ${retryError.message}`);
      }
    }

    // Consume reports a window count. A fresh usage response tells us which
    // main allowances have headroom. A failed probe leaves cooldowns in place.
    if (consumeResult?.ok) {
      try {
        const usage = await getCodexUsage(connection.accessToken, proxyOptions, {
          signal: AbortSignal.timeout(5000),
        });
        await releaseCodexResetLocks(connection.id, usage, spendStartedAt);
      } catch (clearError) {
        console.warn(`[Codex Reset Credits] post-reset quota check failed: ${clearError.message}`);
      }
    }

    return getResponseForConsumeResult(consumeResult, redeemRequestId);
  } catch (error) {
    const provider = connection?.provider ?? "unknown";
    console.warn(`[Codex Reset Credits] ${provider}: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
}
