// Provider transport schema: shared defaults + endpoint defaults + resolver (skeleton, not wired)

/**
 * RegistryEntry shape — full contract for registry/{id}.js. See REGISTRY_TEMPLATE.js for a worked example.
 * Only `id` + `category` + `sharing` are strictly required; everything else is optional/derived.
 *
 * @typedef {Object} RegistryEntry
 * @property {string}   id            Unique provider id (kebab-case). REQUIRED.
 * @property {string}  [alias]        Short key for PROVIDER_MODELS (defaults to id).
 * @property {string[]}[aliases]      Extra lookup tokens resolving to this provider.
 * @property {string}  [uiAlias]      Token shown in UI badges.
 * @property {string}   category      "apikey"|"oauth"|"freeTier"|... drives UI grouping. REQUIRED.
 * @property {"personal"|"shareable"} sharing Sharing class (ADR-0006). "personal" = subscription-bound,
 *   not grantable without an admin ToS override; authType "oauth" connections are personal regardless. REQUIRED.
 * @property {string}  [authType]     "apikey"|"oauth" auth hint.
 * @property {string[]}[authModes]    Allowed auth modes when provider supports both.
 * @property {boolean} [hasOAuth]     Provider exposes an OAuth flow.
 * @property {boolean} [noAuth]       Provider needs no credentials (local/free).
 * @property {Object}  [display]      UI: {name,icon,color,textIcon,website,notice,deprecated,deprecationNotice,kindNotice,mediaPriority}.
 * @property {Object}  [transport]    Runtime HTTP config (see TransportConfig below). Builds PROVIDERS[id].
 * @property {Object}  [oauth]        OAuth flow config (see OAuthConfig). Builds PROVIDER_OAUTH[id].
 * @property {Object}  [media]        Non-LLM services (see MediaConfig). Builds PROVIDER_MEDIA[id].
 * @property {Array}   [models]       Model list; omit = no model key, [] = explicit empty.
 * @property {Object}  [features]     Feature flags, e.g. {usage:true}.
 * @property {Object}  [thinkingConfig] Reasoning UI: {options:[...],defaultMode}.
 * @property {boolean} [passthroughModels] Forward client model id untouched.
 *
 * TransportConfig: { baseUrl, format, headers, auth, forceStream, urlSuffix, quirks, retry, timeoutMs,
 *   executor, clientId, clientSecret, tokenUrl, refreshUrl, usage, cliVersion, apiClient, regions,
 *   defaultRegion, modelsFetcher, validateUrl, responsesUrl } — clientId/clientSecret/tokenUrl are
 *   injected from `oauth` automatically (single source); declare them in `oauth`, not here.
 *
 * OAuthConfig: { clientId, authorizeUrl, tokenUrl, deviceCodeUrl, refreshUrl, scope|scopes, redirectUri,
 *   callbackPath, fixedPort, codeChallengeMethod, extraParams, refresh:{encoding,scope}, refreshLeadMs,
 *   maxRefreshAgeMs, trackRefreshAt, lifetimeAware, rotatingRefreshToken, userInfoUrl }.
 *   rotatingRefreshToken: single-use refresh tokens; the refresh lock re-reads the stored row, adopts
 *   a token rotated by another request and persists the new one before unlocking (YAN-1037).
 *
 * MediaConfig: { serviceKinds:[...], ttsConfig, sttConfig, embeddingConfig, imageConfig,
 *   searchViaChat:{defaultModel,pricingUrl}, hiddenKinds } — each *Config: {baseUrl,authType,authHeader,
 *   format,defaultModel,models:[{id,name,dimensions?}]}.
 */

// Shared transport defaults — runtime (index.js buildTransport) applies only `format`.
export const PROVIDER_DEFAULTS = {
  format: "openai",
};
