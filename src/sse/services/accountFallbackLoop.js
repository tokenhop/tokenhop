import { getProviderCredentials, markAccountUnavailable } from "./auth.js";
import { grantRateLimitResponse, releaseGrantReservation } from "./grantRateLimiter.js";
import { budgetResponse } from "./budgetGuard.js";
import { reauthRequiredResponse } from "open-sse/services/reauthState.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";

/**
 * Map a "no usable credential" selection result to the client response.
 * Order matters: grant limit → budget → re-auth (YAN-1286) → all rate-limited
 * → no credentials at all → every tried account failed.
 */
function selectionFailureResponse(
  credentials,
  { provider, label, tag, tried, lastError, lastStatus },
) {
  if (credentials?.grantRateLimit) return grantRateLimitResponse(credentials.grantRateLimit);
  if (credentials?.budgetLimit) return budgetResponse(credentials.budgetLimit);
  // YAN-1286: all-flagged provider → clear 503 re-auth message, not a lockup.
  if (credentials?.reauthRequired) return reauthRequiredResponse(credentials.reauthRequired);
  if (credentials?.allRateLimited) {
    const errorMsg = lastError || credentials.lastError || "Unavailable";
    const status =
      lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
    log.warn(tag, `[${label}] ${errorMsg} (${credentials.retryAfterHuman})`);
    return unavailableResponse(
      status,
      `[${label}] ${errorMsg}`,
      credentials.retryAfter,
      credentials.retryAfterHuman,
    );
  }
  if (!tried) {
    log.error("AUTH", `No credentials for provider: ${provider}`);
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `No credentials for provider: ${provider}`);
  }
  log.warn(tag, "No more accounts available", { provider });
  return errorResponse(
    lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE,
    lastError || "All accounts unavailable",
  );
}

/**
 * Shared account-fallback loop for the non-chat handlers (YAN-3493).
 *
 * Owns credential selection, the grant/budget/re-auth/rate-limit/no-credential
 * responses, the grant-reservation release, marking the account unavailable,
 * and the retry on the next account. The caller supplies only `attempt`.
 *
 * `attempt(credentials, { credentialProvider })` runs one upstream call and
 * returns `{ success, response, status, error, markError? }`. On success it
 * has already recorded usage and `response` goes to the client. On a terminal
 * failure `response` is returned when set, else an error response is built.
 * `markError` (optional) replaces `error` in the stored account error.
 *
 * @param {object} opts
 * @param {string} opts.provider - provider id to select credentials for
 * @param {string|null} opts.model - model, or the capability lock key, for selection and locks
 * @param {object} [opts.credentialOptions] - passed to getProviderCredentials (principal, preferredConnectionId, …)
 * @param {string} [opts.fallbackProvider] - provider whose credentials to reuse when `provider` has none
 * @param {string} [opts.label] - prefix for the all-rate-limited message (default `provider/model`)
 * @param {string} [opts.tag] - log tag (default "AUTH")
 * @param {(result: object) => boolean} [opts.canFallback] - extra gate on retrying after a failure
 * @param {Function} opts.attempt
 * @returns {Promise<Response>}
 */
export async function withAccountFallback({
  provider,
  model,
  credentialOptions = {},
  fallbackProvider,
  label = `${provider}/${model}`,
  tag = "AUTH",
  canFallback = () => true,
  attempt,
}) {
  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;

  while (true) {
    // Provider that owns the connection in use: differs from `provider` once
    // we reuse a linked provider's key, and error locks are attributed to it.
    let credentialProvider = provider;
    let credentials = await getProviderCredentials(
      provider,
      excludeConnectionIds,
      model,
      credentialOptions,
    );
    if (!credentials && fallbackProvider) {
      credentials = await getProviderCredentials(
        fallbackProvider,
        excludeConnectionIds,
        model,
        credentialOptions,
      );
      if (credentials) {
        credentialProvider = fallbackProvider;
        log.info("AUTH", `\x1b[32m${provider} reusing ${fallbackProvider} credentials\x1b[0m`);
      }
    }

    if (!credentials || credentials.allRateLimited) {
      return selectionFailureResponse(credentials, {
        provider,
        label,
        tag,
        tried: excludeConnectionIds.size > 0,
        lastError,
        lastStatus,
      });
    }

    log.info("AUTH", `\x1b[32mUsing ${provider} account: ${credentials.connectionName}\x1b[0m`);

    const result = await attempt(credentials, { credentialProvider });
    if (result.success) return result.response;

    // Failed attempts don't count against the grant's rpm/tpm.
    releaseGrantReservation(credentials.grantReservation);
    const { shouldFallback } = await markAccountUnavailable(
      credentials.connectionId,
      result.status,
      result.markError ?? result.error,
      credentialProvider,
      model,
      null,
      { grantId: credentials.grantId },
    );

    if (shouldFallback && canFallback(result)) {
      log.warn(
        "AUTH",
        `Account ${credentials.connectionName} unavailable (${result.status}), trying fallback`,
      );
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      continue;
    }

    return (
      result.response ||
      errorResponse(result.status || HTTP_STATUS.BAD_GATEWAY, result.error || "Request failed")
    );
  }
}
