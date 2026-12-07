import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
} from "../services/auth.js";
import {
  authorizeGatewayTarget,
  gatewayKeyContext,
  resolveGatewayAuth,
} from "@/lib/auth/gatewayAuth.js";
import { getModelInfo } from "../services/model.js";
import { handleEmbeddingsCore } from "open-sse/handlers/embeddingsCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { saveRequestUsageUnscoped } from "@/lib/db/index.js";
import {
  estimateBodyTokens,
  grantRateLimitResponse,
  releaseGrantReservation,
} from "../services/grantRateLimiter.js";
import { budgetResponse, withBudgetScope } from "../services/budgetGuard.js";
import { reauthRequiredResponse } from "open-sse/services/reauthState.js";

function exactEmbeddingUsage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.estimated === true) return null;
  const promptTokens = raw.prompt_tokens ?? raw.input_tokens;
  const completionTokens = raw.completion_tokens ?? raw.output_tokens ?? 0;
  const totalTokens = raw.total_tokens;
  if (
    !Number.isSafeInteger(promptTokens) ||
    promptTokens <= 0 ||
    completionTokens !== 0 ||
    totalTokens !== promptTokens
  )
    return null;
  return { prompt_tokens: promptTokens, completion_tokens: 0, total_tokens: totalTokens };
}

/**
 * Handle embeddings request for the SSE/Next.js server.
 * Follows the same auth + fallback pattern as handleChat.
 *
 * @param {Request} request
 */
export async function handleEmbeddings(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    log.warn("EMBEDDINGS", "Invalid JSON body");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }

  const url = new URL(request.url);
  const modelStr = body.model;

  log.request("POST", `${url.pathname} | ${modelStr}`);

  // YAN-363 shared gateway auth: hashed-storage bearer keys resolve to a
  // workspace principal; legacy storage keeps today's raw-key behavior.
  const auth = await resolveGatewayAuth(request);
  if (auth instanceof Response) return auth;
  const gateway = auth.principal;
  const apiKey = auth.legacy ? extractApiKey(request) : null;
  if (apiKey) {
    log.debug("AUTH", `API Key: ${log.maskKey(apiKey)}`);
  } else if (!auth.legacy) {
    log.debug("AUTH", `Gateway principal: ${gateway?.via || "unknown"}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  if (!modelStr) {
    log.warn("EMBEDDINGS", "Missing model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  }

  if (!body.input) {
    log.warn("EMBEDDINGS", "Missing input");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: input");
  }

  const modelInfo = await getModelInfo(modelStr, gateway ? { principal: gateway } : {});
  if (!modelInfo.provider) {
    log.warn("EMBEDDINGS", "Invalid model format", { model: modelStr });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");
  }

  const { provider, model } = modelInfo;

  const denied = authorizeGatewayTarget(gateway, { modelId: `${provider}/${model}` });
  if (denied) return denied;

  if (modelStr !== `${provider}/${model}`) {
    log.info("ROUTING", `${modelStr} → ${provider}/${model}`);
  } else {
    log.info("ROUTING", `Provider: ${provider}, Model: ${model}`);
  }

  // YAN-372: budgets on the principal's path; the loop runs inside the scope.
  return withBudgetScope(gateway, { provider, model, body, noOutput: true, apiKey }, () =>
    embeddingsLoop({ body, provider, model, gateway, apiKey, url }),
  );
}

async function embeddingsLoop({ body, provider, model, gateway, apiKey, url }) {
  // Credential + fallback loop (mirrors handleChat)
  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;

  while (true) {
    const credentials = await getProviderCredentials(
      provider,
      excludeConnectionIds,
      model,
      gateway ? { principal: gateway, estimateTokens: () => estimateBodyTokens(body) } : {},
    );

    // All accounts unavailable
    if (!credentials || credentials.allRateLimited) {
      if (credentials?.grantRateLimit) return grantRateLimitResponse(credentials.grantRateLimit);
      if (credentials?.budgetLimit) return budgetResponse(credentials.budgetLimit);
      // YAN-1286: all-flagged provider → clear 503 re-auth message, not a lockup.
      if (credentials?.reauthRequired) return reauthRequiredResponse(credentials.reauthRequired);
      if (credentials?.allRateLimited) {
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const status =
          lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        log.warn(
          "EMBEDDINGS",
          `[${provider}/${model}] ${errorMsg} (${credentials.retryAfterHuman})`,
        );
        return unavailableResponse(
          status,
          `[${provider}/${model}] ${errorMsg}`,
          credentials.retryAfter,
          credentials.retryAfterHuman,
        );
      }
      if (excludeConnectionIds.size === 0) {
        log.error("AUTH", `No credentials for provider: ${provider}`);
        return errorResponse(HTTP_STATUS.BAD_REQUEST, `No credentials for provider: ${provider}`);
      }
      log.warn("EMBEDDINGS", "No more accounts available", { provider });
      return errorResponse(
        lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE,
        lastError || "All accounts unavailable",
      );
    }

    log.info("AUTH", `\x1b[32mUsing ${provider} account: ${credentials.connectionName}\x1b[0m`);

    const refreshedCredentials = await checkAndRefreshToken(provider, credentials);

    const result = await handleEmbeddingsCore({
      body: { ...body, model: `${provider}/${model}` },
      modelInfo: { provider, model },
      credentials: refreshedCredentials,
      log,
      onCredentialsRefreshed: async (newCreds) => {
        // YAN-365: delta write — the repo merges onto the live stored row.
        await updateProviderCredentials(credentials.connectionId, {
          ...newCreds,
          testStatus: "active",
        });
      },
      onRequestSuccess: async () => {
        await clearAccountError(credentials.connectionId, credentials, model);
      },
    });

    if (result.success) {
      const usage = exactEmbeddingUsage(result.usage);
      if (usage) {
        saveRequestUsageUnscoped({
          provider,
          model,
          connectionId: credentials.connectionId,
          apiKey,
          ...gatewayKeyContext(gateway),
          grantId: credentials.grantId ?? undefined,
          endpoint: url.pathname,
          tokens: usage,
          status: "success",
        }).catch(() => {});
      }
      return result.response;
    }

    // Failed attempts don't count against the grant's rpm/tpm.
    releaseGrantReservation(credentials.grantReservation);
    const { shouldFallback } = await markAccountUnavailable(
      credentials.connectionId,
      result.status,
      result.error,
      provider,
      model,
      null,
      { grantId: credentials.grantId },
    );

    if (shouldFallback) {
      log.warn(
        "AUTH",
        `Account ${credentials.connectionName} unavailable (${result.status}), trying fallback`,
      );
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      continue;
    }

    return result.response;
  }
}
