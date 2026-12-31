import { clearAccountError } from "../services/auth.js";
import { authorizeGatewayTarget, gatewayKeyContext } from "@/lib/auth/gatewayAuth.js";
import { saveRequestUsageUnscoped } from "@/lib/db/index.js";
import { AI_PROVIDERS, resolveProviderId } from "@/shared/constants/providers.js";
import { handleSearchCore } from "open-sse/handlers/search/index.js";
import { errorResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { budgeted } from "../services/budgetGuard.js";
import { handleWebRequest, stripWebSuffix } from "../services/webRequest.js";
import { withAccountFallback } from "../services/accountFallbackLoop.js";

function recordSearch(request, gateway, apiKey, providerId, connectionId, data, grantId) {
  const usage = data?.usage;
  saveRequestUsageUnscoped({
    provider: providerId,
    model: null,
    endpoint: new URL(request.url).pathname,
    connectionId,
    apiKey,
    ...gatewayKeyContext(gateway),
    grantId: grantId ?? undefined,
    units: { queries: usage?.queries_used ?? 1 },
    cost: usage?.search_cost_usd ?? undefined,
    status: "success",
  }).catch(() => {});
}

/**
 * Handle web search request for the SSE/Next.js server.
 * Provider IS the model (no model field). Mirrors handleEmbeddings auth + fallback flow.
 *
 * @param {Request} request
 */
export async function handleSearch(request) {
  return handleWebRequest(request, {
    kind: "search",
    tag: "SEARCH",
    validate: validateSearch,
    handleSingle: handleSingleProviderSearch,
  });
}

function validateSearch(body) {
  const query = body.query;
  if (!query || typeof query !== "string" || !query.trim()) {
    log.warn("SEARCH", "Missing query");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: query");
  }

  return null;
}

async function handleSingleProviderSearch(body, providerInput, request, gateway, apiKey) {
  const query = body.query;
  const providerId = resolveProviderId(stripWebSuffix(providerInput, "search"));
  const resolvedProvider = AI_PROVIDERS[providerId];

  if (!resolvedProvider) {
    log.warn("SEARCH", "Unknown provider", { provider: providerInput });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `Unknown provider: ${providerInput}`);
  }

  const providerConfig = resolvedProvider.searchConfig;
  const supportsSearch = !!providerConfig || !!resolvedProvider.searchViaChat;

  if (!supportsSearch) {
    log.warn("SEARCH", "Provider does not support web search", { provider: providerId });
    return errorResponse(
      HTTP_STATUS.BAD_REQUEST,
      `Provider ${providerId} does not support web search`,
    );
  }

  if (providerInput !== providerId) {
    log.info("ROUTING", `${providerInput} → ${providerId}`);
  } else {
    log.info("ROUTING", `Provider: ${providerId}`);
  }

  // Sanitized body forwarded to core
  const coreBody = {
    query: query.trim(),
    provider: providerId,
    max_results: body.max_results,
    search_type: body.search_type,
    country: body.country,
    language: body.language,
    time_range: body.time_range,
    offset: body.offset,
    domain_filter: body.domain_filter,
    content_options: body.content_options,
    provider_options: body.provider_options,
  };

  const denied = authorizeGatewayTarget(gateway, { modelId: `${providerId}/search` });
  if (denied) return denied;

  // YAN-372: budgets on the principal's path (non-token request).
  const held = await budgeted(gateway, { provider: providerId, nonToken: true, apiKey }, () =>
    handleSingleProviderSearch(body, providerInput, request, gateway, apiKey),
  );
  if (held) return held;

  // No-auth providers (e.g. searxng) bypass credential lookup
  if (resolvedProvider.noAuth) {
    log.info("AUTH", `\x1b[32m${providerId} no-auth mode\x1b[0m`);
    const result = await handleSearchCore({
      body: coreBody,
      provider: resolvedProvider,
      providerConfig,
      credentials: null,
      log,
    });
    if (result.success) {
      recordSearch(request, gateway, apiKey, providerId, null, result.data);
      return result.response;
    }
    return result.response;
  }

  // Credential fallback: some search providers reuse the API key of a related
  // chat provider (e.g. ollama-search reuses the `ollama` chat key, zai-search
  // reuses the `glm` chat key). When the search provider has no own connection,
  // the loop falls back to the linked provider's credentials.
  //
  // Lock scope for this handler. Without it markAccountUnavailable would write
  // an account-wide `__all` lock, which on the credentialFallback path takes
  // the shared chat key (e.g. glm) offline for chat as well. The loop passes it
  // to getProviderCredentials too, so the lock is read back under the same key.
  return withAccountFallback({
    provider: providerId,
    model: `websearch:${providerId}`,
    label: providerId,
    tag: "SEARCH",
    credentialOptions: { principal: gateway },
    fallbackProvider: resolvedProvider.credentialFallback,
    attempt: async (credentials) => {
      const refreshedCredentials = await checkAndRefreshToken(providerId, credentials);
      const result = await handleSearchCore({
        body: coreBody,
        provider: resolvedProvider,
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
        onRequestSuccess: async () => {
          await clearAccountError(credentials.connectionId, credentials);
        },
      });
      if (result.success) {
        recordSearch(
          request,
          gateway,
          apiKey,
          providerId,
          credentials.connectionId,
          result.data,
          credentials.grantId,
        );
      }
      return result;
    },
  });
}
