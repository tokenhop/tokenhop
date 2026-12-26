// ElevenLabs TTS — voice id with optional model_id prefix
import { Buffer } from "node:buffer";
import { proxyOptionsFromCredentials } from "../../utils/connectionProxyOptions.js";
import { MEMORY_CONFIG } from "../../config/runtimeConfig.js";
import { boundedMap, hashCacheKey } from "../../utils/boundedMap.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";

const VOICES_TTL = 24 * 60 * 60 * 1000;
const VOICES_CACHE_MAX_SIZE = MEMORY_CONFIG.voicesCacheMaxSize;
const _voicesCache = boundedMap(VOICES_CACHE_MAX_SIZE, {
  isExpired: (entry, now) => now - entry.time >= VOICES_TTL,
}); // by sha256(API key)

export async function fetchElevenLabsVoices(apiKey, proxyOptions = null) {
  if (!apiKey) throw new Error("ElevenLabs API key required");
  const key = hashCacheKey(apiKey);
  const cached = _voicesCache.get(key);
  if (cached && Date.now() - cached.time < VOICES_TTL) return cached.voices;

  const res = await proxyAwareFetch(
    "https://api.elevenlabs.io/v1/voices",
    { headers: { "xi-api-key": apiKey, "Content-Type": "application/json" } },
    proxyOptions,
  );
  if (!res.ok) throw new Error(`ElevenLabs voices fetch failed: ${res.status}`);
  const data = await res.json();
  // Normalize: derive lang from labels for grouping
  const voices = (data.voices || []).map((v) => ({ ...v, lang: v.labels?.language || "en" }));
  _voicesCache.set(key, { voices, time: Date.now() });
  return voices;
}

export const __test__ = { voicesCache: _voicesCache, VOICES_TTL, VOICES_CACHE_MAX_SIZE };

export default {
  async synthesize(text, model, credentials) {
    if (!credentials?.apiKey) throw new Error("ElevenLabs API key required");
    let modelId = "eleven_flash_v2_5";
    let voiceId = model;
    if (model && model.includes("/")) [modelId, voiceId] = model.split("/");

    const proxyOptions = proxyOptionsFromCredentials(credentials);
    const res = await proxyAwareFetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
      {
        method: "POST",
        headers: { "xi-api-key": credentials.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          model_id: modelId,
          voice_settings: { stability: 0.5, similarity_boost: 0.75 },
        }),
      },
      proxyOptions,
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.detail?.message || `ElevenLabs TTS failed: ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 1024) throw new Error("ElevenLabs TTS returned empty audio");
    return { base64: Buffer.from(buf).toString("base64"), format: "mp3" };
  },
};
