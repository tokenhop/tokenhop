import { clearAccountError } from "../services/auth.js";
import { authorizeGatewayTarget, gatewayKeyContext } from "@/lib/auth/gatewayAuth.js";
import { saveRequestUsageUnscoped } from "@/lib/db/index.js";
import { AI_PROVIDERS, resolveProviderId } from "@/shared/constants/providers.js";
import { handleFetchCore } from "open-sse/handlers/fetch/index.js";
import { errorResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { assertPublicUrlResolved } from "open-sse/shared/ssrfGuard.js";
import { budgeted } from "../services/budgetGuard.js";
import { handleWebRequest, stripWebSuffix } from "../services/webRequest.js";
import { withAccountFallback } from "../services/accountFallbackLoop.js";

function recordFetch(request, gateway, apiKey, providerId, connectionId, data, grantId) {
  saveRequestUsageUnscoped({
    provider: providerId,
    model: null,
    endpoint: new URL(request.url).pathname,
    connectionId,
    apiKey,
    ...gatewayKeyContext(gateway),
    grantId: grantId ?? undefined,
    units: { fetches: 1, characters: data?.content?.length ?? 0 },
    cost: data?.usage?.fetch_cost_usd ?? undefined,
    status: "success",
  }).catch(() => {});
}

/**
 * Handle web fetch (URL extraction) request for the SSE/Next.js server.
 * Provider IS the model. Mirrors handleEmbeddings auth + fallback flow.
 *
 * @param {Request} request
 */
export async function handleFetch(request) {
  return handleWebRequest(request, {
    kind: "fetch",
    tag: "FETCH",
    validate: validateFetch,
    handleSingle: handleSingleProviderFetch,
  });
}

async function validateFetch(body) {
  const targetUrl = body.url;
  if (!targetUrl || typeof targetUrl !== "string") {
    log.warn("FETCH", "Missing url");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: url");
  }

  // Validate URL format
  try {
    new URL(targetUrl);
  } catch {
    log.warn("FETCH", "Invalid URL", { url: targetUrl });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid URL format");
  }

  // SSRF guard: reject internal/private/metadata targets, including
  // hostnames that merely resolve to one (DNS lookup, not just literal checks).
  try {
    await assertPublicUrlResolved(targetUrl);
  } catch (err) {
    log.warn("FETCH", "Blocked URL", { url: targetUrl });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, err.message);
  }

  return null;
}

async function handleSingleProviderFetch(body, providerInput, request, gateway, apiKey) {
  const targetUrl = body.url;
  const format = body.format;
  const maxCharacters = body.max_characters;
  const providerId = resolveProviderId(stripWebSuffix(providerInput, "fetch"));
  const resolvedProvider = AI_PROVIDERS[providerId];

  if (!resolvedProvider) {
    log.warn("FETCH", "Unknown provider", { provider: providerInput });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `Unknown provider: ${providerInput}`);
  }

  const providerConfig = resolvedProvider.fetchConfig;
  if (!providerConfig) {
    log.warn("FETCH", "Provider does not support web fetch", { provider: providerId });
    return errorResponse(
      HTTP_STATUS.BAD_REQUEST,
      `Provider ${providerId} does not support web fetch`,
    );
  }

  if (providerInput !== providerId) {
    log.info("ROUTING", `${providerInput} → ${providerId}`);
  } else {
    log.info("ROUTING", `Provider: ${providerId}`);
  }

  const denied = authorizeGatewayTarget(gateway, { modelId: `${providerId}/fetch` });
  if (denied) return denied;

  // YAN-372: budgets on the principal's path (non-token request).
  const held = await budgeted(gateway, { provider: providerId, nonToken: true, apiKey }, () =>
    handleSingleProviderFetch(body, providerInput, request, gateway, apiKey),
  );
  if (held) return held;

  // Keep web-fetch failures scoped to this capability. Providers such as
  // Ollama use the same connection for chat and fetch, so an upstream fetch
  // failure must not take the account offline for LLM requests.
  const fetchLockKey = `webfetch:${providerId}`;

  return withAccountFallback({
    provider: providerId,
    model: fetchLockKey,
    label: providerId,
    tag: "FETCH",
    credentialOptions: gateway ? { principal: gateway } : {},
    attempt: async (credentials) => {
      const refreshedCredentials = await checkAndRefreshToken(providerId, credentials);
      const result = await handleFetchCore({
        url: targetUrl,
        format,
        maxCharacters,
        provider: resolvedProvider.id,
        providerConfig,
        credentials: refreshedCredentials,
        log,
        onCredentialsRefreshed: async (newCreds) => {
          await updateProviderCredentials(credentials.connectionId, {
            accessToken: newCreds.accessToken,
            refreshToken: newCreds.refreshToken,
            providerSpecificData: newCreds.providerSpecificData,
            testStatus: "active",
          });
        },
      });
      if (!result.success) {
        return {
          ...result,
          response: errorResponse(
            result.status || HTTP_STATUS.BAD_GATEWAY,
            result.error || "Fetch failed",
          ),
        };
      }
      await clearAccountError(credentials.connectionId, credentials, fetchLockKey);
      recordFetch(
        request,
        gateway,
        apiKey,
        providerId,
        credentials.connectionId,
        result.data,
        credentials.grantId,
      );
      return {
        success: true,
        response: new Response(JSON.stringify(result.data), {
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
        }),
      };
    },
  });
}
