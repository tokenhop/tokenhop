// The one API-key probe for every provider. Both the add-time validator
// (/api/providers/validate) and the saved-connection re-test
// (/api/providers/[id]/test) call probeProviderKey, so a key that passes on
// add also passes a re-test (YAN-674, YAN-3492). The re-test passes its
// proxy-aware fetch; the validator passes the global one.
//
// The lower-level probes below return true (key accepted), false (key
// rejected), or null (probe not applicable to this provider).
import {
  AI_PROVIDERS,
  isAnthropicCompatibleProvider,
  isCustomEmbeddingProvider,
  isOpenAICompatibleProvider,
} from "@/shared/constants/providers";
import { buildClineHeaders } from "@/shared/utils/clineAuth";
import { getDefaultModel } from "open-sse/config/providerModels.js";
import {
  PROVIDERS,
  resolveOllamaLocalHost,
  resolveXiaomiTokenplanBaseUrl,
} from "open-sse/config/providers.js";
import { OPENCODE_PUBLIC_HEADERS } from "open-sse/executors/opencode.js";
import { PROVIDER_OAUTH } from "open-sse/providers/index.js";
import { ANTHROPIC_API_VERSION } from "open-sse/providers/shared.js";
import {
  QODER_CLIENT_TYPE,
  QODER_IDE_VERSION,
  QODER_JOB_TOKEN_EXCHANGE_URL,
} from "open-sse/shared/qoder/constants.js";
import { openaiToCommandCodeRequest } from "open-sse/translator/request/openai-to-commandcode.js";
import { googleKeyHeader } from "open-sse/utils/googleKeyHeader.js";

const PROBE_TIMEOUT_MS = 8000;
const CHAT_PROBE_TIMEOUT_MS = 10000;

// Parses a Vertex service-account JSON key. Duplicated from
// open-sse/services/tokenRefresh.js (parseVertexSaJson) on purpose: importing
// that module here would pull its global fetch patch into every caller,
// including the connection test route.
function parseVertexSaJson(apiKey) {
  if (typeof apiKey !== "string") return null;
  try {
    const parsed = JSON.parse(apiKey);
    return parsed.type === "service_account" &&
      parsed.client_email &&
      parsed.private_key &&
      parsed.project_id
      ? parsed
      : null;
  } catch {
    return null;
  }
}

// Vertex ADC (authorized_user) JSON — mirrors parseVertexAdcJson in tokenRefresh.js.
function parseVertexAdcJson(apiKey) {
  if (typeof apiKey !== "string") return null;
  try {
    const parsed = JSON.parse(apiKey);
    return parsed?.type === "authorized_user" &&
      parsed.client_id &&
      parsed.client_secret &&
      parsed.refresh_token
      ? parsed
      : null;
  } catch {
    return null;
  }
}

// Vertex Partner's transport root is a bare host, not an OpenAI endpoint —
// the generic /models + chat probe would 404 into a false "valid". It has its
// own probe (probeVertexKey) below.
const GENERIC_PROBE_EXCLUDE = new Set(["vertex-partner"]);

// Probe a webSearch/webFetch provider using its searchConfig/fetchConfig.
export async function probeWebProvider(provider, apiKey, fetchImpl = fetch) {
  const p = AI_PROVIDERS[provider];
  if (!p) return null;
  // Skip if provider has dual-purpose (LLM + search), let LLM validate handle it
  const kinds = p.serviceKinds || ["llm"];
  const isWebOnly = kinds.every((k) => k === "webSearch" || k === "webFetch");
  if (!isWebOnly) return null;
  const cfg = p.searchConfig || p.fetchConfig;
  if (!cfg) return null;
  if (cfg.authType === "none") return true; // no-auth (e.g. searxng)

  let url = cfg.validateUrl || cfg.baseUrl;
  const headers = { "Content-Type": "application/json" };
  let body;

  // Apply auth based on authHeader
  switch (cfg.authHeader) {
    case "bearer":
      headers["Authorization"] = `Bearer ${apiKey}`;
      break;
    case "x-api-key":
      headers["x-api-key"] = apiKey;
      break;
    case "x-subscription-token":
      headers["x-subscription-token"] = apiKey;
      break;
    case "key":
      // Key in a header, not ?key= — proxy relays log pathname+search (YAN-1629).
      Object.assign(headers, googleKeyHeader(apiKey));
      url += `?q=ping&cx=test`;
      break; // google-pse
    case "api_key":
      url += `?api_key=${encodeURIComponent(apiKey)}&q=ping&engine=google`;
      break; // searchapi
  }

  // Minimal body for POST endpoints; GET sends nothing
  if (cfg.method === "POST") {
    body = JSON.stringify({ query: "ping", q: "ping", url: "https://example.com" });
  }

  const res = await fetchImpl(url, {
    method: cfg.method,
    headers,
    body,
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  return res.status !== 401 && res.status !== 403;
}

const MEDIA_KINDS = new Set(["tts", "embedding", "stt", "image", "video", "music", "imageToText"]);

// Probe a media provider (tts/embedding/stt/image/video) using *Config.
export async function probeMediaProvider(provider, apiKey, fetchImpl = fetch) {
  const p = AI_PROVIDERS[provider];
  if (!p) return null;
  const kinds = p.serviceKinds || ["llm"];
  const isMediaOnly = kinds.every((k) => MEDIA_KINDS.has(k));
  if (!isMediaOnly) return null;
  const cfg =
    p.ttsConfig ||
    p.sttConfig ||
    p.embeddingConfig ||
    p.imageConfig ||
    p.videoConfig ||
    p.musicConfig;
  // No probe config → best-effort accept (validate at usage time)
  if (!cfg) return true;
  if (p.noAuth || cfg.authType === "none") return true;
  // Skip auth schemes that need provider-specific data
  if (cfg.authHeader === "playht") return true;

  const headers = { "Content-Type": "application/json", ...(cfg.extraHeaders || {}) };

  switch (cfg.authHeader) {
    case "bearer":
      headers["Authorization"] = `Bearer ${apiKey}`;
      break;
    case "key":
      headers["Authorization"] = `Key ${apiKey}`;
      break;
    case "x-api-key":
      headers["x-api-key"] = apiKey;
      break;
    case "x-key":
      headers["x-key"] = apiKey;
      break;
    case "xi-api-key":
      headers["xi-api-key"] = apiKey;
      break;
    case "token":
      headers["Authorization"] = `Token ${apiKey}`;
      break;
    case "basic":
      headers["Authorization"] = `Basic ${apiKey}`;
      break;
    default:
      return null;
  }

  const method = cfg.method || "POST";
  const res = await fetchImpl(cfg.baseUrl, {
    method,
    headers,
    body:
      method === "GET"
        ? undefined
        : JSON.stringify({
            input: "ping",
            text: "ping",
            prompt: "ping",
            model: getDefaultModel(provider) || "test",
          }),
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  return res.status !== 401 && res.status !== 403;
}

// Generic probe for transport-backed providers (config-driven from PROVIDERS):
// registry validateUrl, else derived <baseUrl>/models, else a minimal chat
// probe. 401/403 means the key was rejected; anything else means accepted.
export async function probeRegistryProvider(provider, apiKey, fetchImpl = fetch) {
  const cfg = PROVIDERS[provider];
  if (!cfg || GENERIC_PROBE_EXCLUDE.has(provider)) return null;
  if (!cfg.validateUrl && (cfg.format !== "openai" || !cfg.baseUrl)) return null;
  if (cfg.noAuth) return true;
  // Build auth headers based on cfg.authHeader (default: bearer)
  const headers = { "Content-Type": "application/json", ...(cfg.headers || {}) };
  if (cfg.authHeader === "x-api-key") headers["X-API-Key"] = apiKey;
  else headers["Authorization"] = `Bearer ${apiKey}`;
  // Try /models first (fast GET), fallback to chat probe on ambiguous response
  const modelsUrl =
    cfg.validateUrl ||
    cfg.baseUrl.replace(/\/chat\/completions$/, "/models").replace(/\/chatbot$/, "/models");
  try {
    const probeRes = await fetchImpl(modelsUrl, {
      headers,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (probeRes.status === 401 || probeRes.status === 403) return false;
    if (probeRes.ok) return true;
  } catch {
    /* fallback to chat */
  }
  // Fallback: minimal chat probe
  const defaultModel = getDefaultModel(provider) || "test";
  const chatRes = await fetchImpl(cfg.baseUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: defaultModel,
      messages: [{ role: "user", content: "ping" }],
      max_tokens: 1,
    }),
    signal: AbortSignal.timeout(CHAT_PROBE_TIMEOUT_MS),
  });
  return chatRes.status !== 401 && chatRes.status !== 403;
}

// Vertex raw key / service-account JSON probe (Vertex + Vertex Partner).
export async function probeVertexKey(apiKey, fetchImpl = fetch) {
  const saJson = parseVertexSaJson(apiKey);
  if (saJson) return true; // parseVertexSaJson already requires the SA fields
  if (parseVertexAdcJson(apiKey)) return true; // authorized_user ADC: field check, like SA
  // Any other JSON object (incomplete SA/ADC, arbitrary) is not an API key —
  // don't probe it as one. JSON scalars and non-JSON strings still probe.
  try {
    const parsed = JSON.parse(apiKey);
    if (parsed && typeof parsed === "object") return false;
  } catch {
    /* raw key — probe below */
  }
  // Raw key: probe a nonexistent model — 404 means the key was accepted
  // (never 401 for an unknown model), 401/403 means the key is bad.
  // Key in a header, not ?key= — proxy relays log pathname+search (YAN-1629).
  const probeRes = await fetchImpl(
    `https://aiplatform.googleapis.com/v1/publishers/google/models/__probe__:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...googleKeyHeader(apiKey) },
      body: "{}",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    },
  );
  return probeRes.status !== 401 && probeRes.status !== 403;
}

// Fallback chain for an API-key provider with no bespoke tester: registry
// transport probe, web-only probe, media-only probe, Vertex key probe.
// Returns null when nothing applies (caller keeps "not supported").
export async function probeApiKeyProvider(provider, apiKey, fetchImpl = fetch) {
  const registry = await probeRegistryProvider(provider, apiKey, fetchImpl);
  if (registry !== null) return registry;
  const web = await probeWebProvider(provider, apiKey, fetchImpl);
  if (web !== null) return web;
  const media = await probeMediaProvider(provider, apiKey, fetchImpl);
  if (media !== null) return media;
  if (provider === "vertex" || provider === "vertex-partner") {
    return await probeVertexKey(apiKey, fetchImpl);
  }
  return null;
}

// ── Unified probe ───────────────────────────────────────────────────────────

const INVALID_KEY = "Invalid API key";
const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
const PROBE_MESSAGES = [{ role: "user", content: "test" }];

const authAccepted = (res) => res.status !== 401 && res.status !== 403;
const result = (valid, error = INVALID_KEY) => ({ valid, error: valid ? null : error });
const trimSlash = (url) => (url || "").trim().replace(/\/$/, "");

// Minimal Anthropic Messages call. Any status but 401/403 means the key was
// accepted (400 = unknown model, 529 = overloaded).
async function probeMessages(url, apiKey, model, fetchImpl, extraHeaders = {}) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_API_VERSION,
      "content-type": "application/json",
      ...extraHeaders,
    },
    body: JSON.stringify({ model, max_tokens: 1, messages: PROBE_MESSAGES }),
  });
  return authAccepted(res);
}

// Minimal OpenAI chat call against the registry baseUrl and default model.
async function probeChat(provider, apiKey, fetchImpl) {
  const res = await fetchImpl(PROVIDERS[provider]?.baseUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: getDefaultModel(provider),
      max_tokens: 1,
      messages: PROBE_MESSAGES,
      stream: false,
    }),
  });
  return result(authAccepted(res));
}

// Anthropic-format providers: Messages probe on the registry baseUrl.
async function probeRegistryMessages(provider, apiKey, fetchImpl) {
  const cfg = PROVIDERS[provider];
  const valid = await probeMessages(
    cfg.baseUrl,
    apiKey,
    getDefaultModel(provider),
    fetchImpl,
    cfg.headers || {},
  );
  return result(valid);
}

// GET a key-protected endpoint; 2xx means the key works.
async function probeGetOk(url, headers, fetchImpl, error = INVALID_KEY) {
  const res = await fetchImpl(url, { headers });
  return result(res.ok, error);
}

const bearer = (apiKey) => ({ Authorization: `Bearer ${apiKey}` });

// Grok Web: Cloudflare-bypass POST with the GrokWebExecutor browser fingerprint.
async function probeGrokWeb({ apiKey }, fetchImpl) {
  const token = apiKey.startsWith("sso=") ? apiKey.slice(4) : apiKey;
  const randomHex = (n) =>
    Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  const statsigId = Buffer.from(
    "e:TypeError: Cannot read properties of null (reading 'children')",
  ).toString("base64");
  const res = await fetchImpl(PROVIDERS["grok-web"].baseUrl, {
    method: "POST",
    headers: {
      Accept: "*/*",
      "Accept-Encoding": "gzip, deflate, br, zstd",
      "Accept-Language": "en-US,en;q=0.9",
      "Cache-Control": "no-cache",
      "Content-Type": "application/json",
      Cookie: `sso=${token}`,
      Origin: "https://grok.com",
      Pragma: "no-cache",
      Referer: "https://grok.com/",
      "Sec-Ch-Ua": '"Google Chrome";v="136", "Chromium";v="136", "Not(A:Brand";v="24"',
      "Sec-Ch-Ua-Mobile": "?0",
      "Sec-Ch-Ua-Platform": '"macOS"',
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
      "User-Agent": BROWSER_UA,
      "x-statsig-id": statsigId,
      "x-xai-request-id": crypto.randomUUID(),
      traceparent: `00-${randomHex(16)}-${randomHex(8)}-00`,
    },
    body: JSON.stringify({
      temporary: true,
      modelName: "grok-4",
      modelMode: "MODEL_MODE_GROK_4",
      message: "ping",
      fileAttachments: [],
      imageAttachments: [],
      disableSearch: false,
      enableImageGeneration: false,
      returnImageBytes: false,
      returnRawGrokInXaiRequest: false,
      enableImageStreaming: false,
      imageGenerationCount: 0,
      forceConcise: false,
      toolOverrides: {},
      enableSideBySide: true,
      sendFinalMetadata: true,
      isReasoning: false,
      disableTextFollowUps: true,
      disableMemory: true,
      forceSideBySide: false,
      isAsyncChat: false,
      disableSelfHarmShortCircuit: false,
    }),
  });
  // Any non-401/403 response (200, 400, 429) means the cookie was accepted.
  return result(
    authAccepted(res),
    "Invalid SSO cookie — re-paste from grok.com DevTools → Cookies → sso",
  );
}

// Perplexity Web: read the session instead of spending a query on an ask.
const PERPLEXITY_COOKIE = "__Secure-next-auth.session-token";
async function probePerplexityWeb({ apiKey }, fetchImpl) {
  const sessionToken = apiKey.startsWith(`${PERPLEXITY_COOKIE}=`)
    ? apiKey.slice(PERPLEXITY_COOKIE.length + 1)
    : apiKey;
  const res = await fetchImpl("https://www.perplexity.ai/api/auth/session", {
    method: "GET",
    headers: { "User-Agent": BROWSER_UA, Cookie: `${PERPLEXITY_COOKIE}=${sessionToken}` },
  });
  if (!res.ok) {
    return result(
      false,
      `Invalid session cookie — re-paste ${PERPLEXITY_COOKIE} from perplexity.ai`,
    );
  }
  const data = await res.json().catch(() => null);
  return result(!!data?.user, "Session expired — re-paste cookie");
}

// Provider-specific probes, keyed by provider id. Each takes
// ({ provider, apiKey, providerSpecificData }, fetchImpl) and returns
// { valid, error }. Providers not listed here use the registry-driven chain
// (probeApiKeyProvider), which reads URLs and models from the registry.
const KEY_PROBES = {
  anthropic: ({ provider, apiKey }, f) => probeRegistryMessages(provider, apiKey, f),
  glm: ({ provider, apiKey }, f) => probeRegistryMessages(provider, apiKey, f),
  kimi: ({ provider, apiKey }, f) => probeRegistryMessages(provider, apiKey, f),
  minimax: ({ provider, apiKey }, f) => probeRegistryMessages(provider, apiKey, f),
  "minimax-cn": ({ provider, apiKey }, f) => probeRegistryMessages(provider, apiKey, f),

  // Coding plans whose /models is missing or not key-protected: chat probe.
  "glm-cn": ({ provider, apiKey }, f) => probeChat(provider, apiKey, f),
  alicode: ({ provider, apiKey }, f) => probeChat(provider, apiKey, f),
  "alicode-intl": ({ provider, apiKey }, f) => probeChat(provider, apiKey, f),
  "alims-intl": ({ provider, apiKey }, f) => probeChat(provider, apiKey, f),
  "volcengine-ark": ({ provider, apiKey }, f) => probeChat(provider, apiKey, f),
  byteplus: ({ provider, apiKey }, f) => probeChat(provider, apiKey, f),
  "opencode-go": ({ provider, apiKey }, f) => probeChat(provider, apiKey, f),
  blackbox: ({ provider, apiKey }, f) => probeChat(provider, apiKey, f),

  // Key in a header, not ?key= — proxy relays log pathname+search (YAN-1629).
  gemini: ({ apiKey }, f) =>
    probeGetOk("https://generativelanguage.googleapis.com/v1/models", googleKeyHeader(apiKey), f),
  // /models is public (200 for any key); /auth/key requires a valid key.
  openrouter: ({ apiKey }, f) =>
    probeGetOk("https://openrouter.ai/api/v1/auth/key", bearer(apiKey), f),
  deepgram: ({ apiKey }, f) =>
    probeGetOk("https://api.deepgram.com/v1/projects", { Authorization: `Token ${apiKey}` }, f),
  "fal-ai": async ({ apiKey }, f) => {
    const res = await f("https://api.fal.ai/v1/models?limit=1", {
      headers: { Authorization: `Key ${apiKey}` },
    });
    return result(authAccepted(res));
  },
  llm7: ({ apiKey, providerSpecificData }, f) => {
    const base = trimSlash(providerSpecificData?.baseUrl);
    const url = base ? `${base}/models` : PROVIDERS.llm7.validateUrl;
    return probeGetOk(url, bearer(apiKey), f, "Invalid API key or base URL");
  },
  // Key-free free tier: the public headers must still list models.
  opencode: (_ctx, f) =>
    probeGetOk(
      "https://opencode.ai/zen/v1/models",
      OPENCODE_PUBLIC_HEADERS,
      f,
      "OpenCode free tier unavailable",
    ),
  // Dual-auth: same endpoint the OAuth flow validates against.
  kimchi: ({ apiKey }, f) =>
    probeGetOk(
      PROVIDER_OAUTH.kimchi?.validationUrl,
      { Accept: "application/json", ...bearer(apiKey), "User-Agent": "kimchi/0.1.40" },
      f,
    ),
  // /users/me authenticates without spending quota; /models is public.
  clinepass: async ({ apiKey }, f) => {
    const res = await f("https://api.cline.bot/api/v1/users/me", {
      method: "GET",
      headers: buildClineHeaders(apiKey, { Accept: "application/json" }),
    });
    if (res.ok) return result(true);
    if (res.status === 401) return result(false);
    if (res.status === 403) return result(false, "Access denied");
    return result(false, `API returned ${res.status}`);
  },

  // xai returns 400 for a bad key and 403 for a valid key with no credit.
  xai: async ({ apiKey }, f) => {
    const res = await f(PROVIDERS.xai.validateUrl, {
      headers: bearer(apiKey),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return result(res.status === 200 || res.status === 403);
  },
  // /models returns 403 for valid keys lacking list permission; only 401 is a bad key.
  "xiaomi-tokenplan": async ({ apiKey, providerSpecificData }, f) => {
    const res = await f(`${resolveXiaomiTokenplanBaseUrl({ providerSpecificData })}/models`, {
      headers: bearer(apiKey),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return result(res.status !== 401);
  },
  // Local daemon: always the direct fetch, never the connection proxy.
  "ollama-local": async ({ providerSpecificData }) => {
    const host = resolveOllamaLocalHost({ providerSpecificData });
    const res = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return result(res.ok, `Ollama not reachable at ${host}`);
  },

  "cloudflare-ai": async ({ apiKey, providerSpecificData }, f) => {
    const accountId = providerSpecificData?.accountId;
    if (!accountId) return result(false, "Missing Account ID");
    const url = PROVIDERS["cloudflare-ai"].baseUrl.replace("{accountId}", accountId);
    const res = await f(url, {
      method: "POST",
      headers: { ...bearer(apiKey), "Content-Type": "application/json" },
      body: JSON.stringify({
        model: getDefaultModel("cloudflare-ai"),
        messages: PROBE_MESSAGES,
        max_tokens: 1,
      }),
    });
    // 404 = unknown account id.
    return result(authAccepted(res) && res.status !== 404, "Invalid API token or Account ID");
  },
  azure: async ({ apiKey, providerSpecificData }, f) => {
    const psd = providerSpecificData || {};
    const endpoint = trimSlash(psd.azureEndpoint);
    const deployment = psd.deployment || "gpt-4";
    const apiVersion = psd.apiVersion || "2024-10-01-preview";
    const headers = { "api-key": apiKey, "Content-Type": "application/json" };
    if (psd.organization) headers["OpenAI-Organization"] = psd.organization;
    const res = await f(
      `${endpoint}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ messages: PROBE_MESSAGES, max_completion_tokens: 1 }),
      },
    );
    return result(authAccepted(res), "Invalid API key or Azure configuration");
  },

  commandcode: async ({ apiKey }, f) => {
    const cfg = PROVIDERS.commandcode;
    const payload = openaiToCommandCodeRequest(
      getDefaultModel("commandcode"),
      { messages: [{ role: "user", content: "ping" }], max_tokens: 1, stream: false },
      false,
    );
    const res = await f(cfg.baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cfg.headers || {}),
        "x-session-id": crypto.randomUUID(),
        ...bearer(apiKey),
      },
      body: JSON.stringify(payload),
    });
    return result(authAccepted(res));
  },
  // A PAT (pt-...) exchanges for a job token; a successful exchange proves it.
  // The stored key is used as-is at runtime, and QoderExecutor only exchanges
  // pt- tokens, so an unprefixed value is rejected rather than patched here.
  qoder: async ({ apiKey }, f) => {
    // Same rule as isQoderPat (open-sse/services/qoderModels.js), not imported:
    // that module pulls in the global fetch patch.
    if (typeof apiKey !== "string" || !apiKey.startsWith("pt-")) {
      return result(false, "Qoder personal access tokens start with pt-");
    }
    const res = await f(QODER_JOB_TOKEN_EXCHANGE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "qodercli/1.0.0",
        "Cosy-Version": QODER_IDE_VERSION,
        "Cosy-ClientType": QODER_CLIENT_TYPE,
      },
      body: JSON.stringify({ personal_token: apiKey }),
    });
    return result(res.ok, "Invalid personal access token");
  },

  // Service-account / ADC JSON: field check; raw key: header-auth probe (YAN-1629).
  vertex: async ({ apiKey }, f) => result(await probeVertexKey(apiKey, f)),
  "vertex-partner": async ({ apiKey }, f) => result(await probeVertexKey(apiKey, f)),

  "grok-web": probeGrokWeb,
  "perplexity-web": probePerplexityWeb,
};

// User-defined OpenAI-compatible, Anthropic-compatible and custom-embedding
// nodes: probe the node's own baseUrl (providerSpecificData.baseUrl).
async function probeCompatibleNode({ provider, apiKey, providerSpecificData, defaultModel }, f) {
  const base = trimSlash(providerSpecificData?.baseUrl);
  if (!base) return result(false, "Missing base URL");

  if (isAnthropicCompatibleProvider(provider)) {
    const root = base.endsWith("/messages") ? base.slice(0, -"/messages".length) : base;
    const valid = await probeMessages(
      `${root}/v1/messages`,
      apiKey,
      defaultModel || "claude-3-haiku-20240307",
      f,
      { Authorization: `Bearer ${apiKey}` },
    );
    return result(valid, "Invalid API key or base URL");
  }

  const modelsRes = await f(`${base}/models`, { headers: bearer(apiKey) });
  if (modelsRes.ok) return result(true);
  if (isOpenAICompatibleProvider(provider) || !authAccepted(modelsRes)) {
    return result(false, "Invalid API key or base URL");
  }
  // Embedding APIs often lack /models: probe /embeddings. Anything but 401/403
  // (including 400 "model not found") means the key works.
  const embedRes = await f(`${base}/embeddings`, {
    method: "POST",
    headers: { ...bearer(apiKey), "Content-Type": "application/json" },
    body: JSON.stringify({ model: "test", input: "ping" }),
  });
  return result(authAccepted(embedRes), "Invalid API key or base URL");
}

/**
 * Probe one provider credential. Returns { valid, error }, or null when no
 * probe exists for the provider. Network errors propagate to the caller.
 *
 * @param {object} ctx
 * @param {string} ctx.provider - normalized provider id
 * @param {string} [ctx.apiKey]
 * @param {object} [ctx.providerSpecificData] - baseUrl, accountId, azureEndpoint, region…
 * @param {string} [ctx.defaultModel] - Anthropic-compatible nodes only
 * @param {typeof fetch} [fetchImpl] - the re-test passes its proxy-aware fetch
 */
export async function probeProviderKey(ctx, fetchImpl = fetch) {
  const { provider, apiKey } = ctx;
  if (
    isOpenAICompatibleProvider(provider) ||
    isAnthropicCompatibleProvider(provider) ||
    isCustomEmbeddingProvider(provider)
  ) {
    return probeCompatibleNode(ctx, fetchImpl);
  }
  const probe = KEY_PROBES[provider];
  if (probe) return probe(ctx, fetchImpl);
  const valid = await probeApiKeyProvider(provider, apiKey, fetchImpl);
  return valid === null ? null : result(valid);
}
