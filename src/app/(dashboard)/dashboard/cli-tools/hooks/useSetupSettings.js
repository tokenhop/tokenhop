"use client";

import { useState, useSyncExternalStore } from "react";
import {
  readPresets,
  subscribePresets,
  readKeyPresets,
  subscribeKeyPresets,
} from "../components/cliEndpointPresets";
import { resolveSavedEndpoint } from "../lib/toolStatus";
import { manualApiKey, resolveApiKey, withV1 } from "@/lib/cliToolConfigs/shared";
import { useToolSettings } from "./useToolSettings";

// The API accepts nested objects and arrays; these cards only read strings.
const str = (v) => (typeof v === "string" ? v : "");
// Stable snapshot for useSyncExternalStore's SSR fallback.
const EMPTY = [];
const DEFAULT_BASE_URL = "http://localhost:20128/v1";

/**
 * `normalizeBaseUrl` for tools that need an IPv4 loopback address: same as the
 * default, with `localhost` written as `127.0.0.1`.
 */
export const loopbackBaseUrl = (url) => withV1(url.replace("://localhost", "://127.0.0.1"));

/** Saved endpoint resolved against the live options. */
const savedEndpointUrl = (values, endpointContext, savedPresets) =>
  resolveSavedEndpoint(
    { endpoint: str(values.endpoint), endpointId: str(values.endpointId) },
    {
      ...endpointContext,
      localOrigin: typeof window === "undefined" ? "" : window.location.origin,
      savedPresets,
    },
  );

/** Type guards for saved values the API allows but a card must not trust. */
export const asList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : []);
export const asMap = (v) =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "string"))
    : {};
// Saved values are read back untrusted; plugin lists keep whole plain objects,
// filtered to entries with a string name and url.
export const asObjectList = (v) =>
  Array.isArray(v)
    ? v.filter(
        (p) =>
          p && typeof p === "object" && typeof p.name === "string" && typeof p.url === "string",
      )
    : [];

/**
 * API-key selection. Saved key id, else saved key preset, else the caller's
 * fallback (host: the key in the file), else the first key. A deleted key's id
 * matches nothing and falls through the same way.
 */
export const resolveSelectedApiKey = ({
  customKey,
  apiKeys = [],
  keyPresets = [],
  values,
  fallback = "",
}) =>
  customKey ??
  (apiKeys.find((k) => k.id === values.apiKeyId)?.key ||
    keyPresets.find((p) => p.name === values.apiKeyPreset)?.key ||
    fallback ||
    apiKeys[0]?.key ||
    "");

/**
 * Persisted patch for a picked key: a dashboard key by id, a raw key preset by
 * name, or null when the key is typed/custom (kept in memory only).
 */
export const apiKeyPatch = (key, apiKeys = [], keyPresets = []) => {
  const match = apiKeys.find((k) => k.key === key);
  if (match) return { apiKeyId: match.id, apiKeyPreset: undefined };
  const preset = keyPresets.find((p) => p.key === key);
  if (preset) return { apiKeyPreset: preset.name, apiKeyId: undefined };
  return null;
};

/**
 * Persisted model / endpoint / API key for a setup card (`useToolSettings`).
 * Saved values win, then `disk` (host only), then `defaults`. The API key is
 * saved by `apiKeyId`; the endpoint is saved as url + option id, so a saved
 * option follows its current URL (`resolveSavedEndpoint`). The endpoint the
 * picker picks at mount isn't a user edit, so it isn't saved.
 *
 * Cards spread their own props in (`useSetupSettings({ ...props, … })`): the
 * endpoint options, base URL, keys and `hashedContext` are read from there.
 *
 * Hashed key storage (YAN-363) is handled here for every card. The tool route
 * reports `storage`; the shared key context covers a status that hasn't loaded
 * or a card without a route. Hashed: `applyKey` is a pasted key or undefined,
 * which drops it from the JSON body so the server keeps the credential on disk
 * for an unchanged destination. `manualKey` is the pasted key or a placeholder.
 *
 * @param {object} opts Card props plus:
 * @param {string} opts.toolId
 * @param {object} opts.defaults Memoized card defaults.
 * @param {?object} [opts.disk] Memoized on-disk values.
 * @param {?object} [opts.status] The card's status payload (`useSetupCard`).
 * @param {string} [opts.fallbackApiKey] Raw key used before the first dashboard key.
 * @param {(url: string) => string} [opts.normalizeBaseUrl] Shapes the base URL
 *   the tool's config gets.
 */
export function useSetupSettings({
  toolId,
  tool,
  baseUrl,
  apiKeys = [],
  hashedContext = false,
  tunnelEnabled = false,
  tunnelPublicUrl = "",
  tailscaleEnabled = false,
  tailscaleUrl = "",
  defaults,
  disk = null,
  status = null,
  fallbackApiKey = "",
  normalizeBaseUrl = withV1,
}) {
  const endpointContext = {
    tunnelEnabled,
    tunnelPublicUrl,
    tailscaleEnabled,
    tailscaleUrl,
    requiresExternalUrl: tool?.requiresExternalUrl,
  };
  const hashed = status?.storage === "hashed" || hashedContext;
  const [values, setField, settings] = useToolSettings(toolId, defaults, disk);
  const [initUrl, setInitUrl] = useState("");
  // ponytail: only typed, unsaved keys stay in memory; saved picks persist by
  // apiKeyId (dashboard key) or apiKeyPreset (raw key preset, YAN-642).
  const [customKey, setCustomKey] = useState(null);
  const [pickerKey, setPickerKey] = useState(0);
  const keyPresets = useSyncExternalStore(subscribeKeyPresets, readKeyPresets, () => EMPTY);
  const endpointPresets = useSyncExternalStore(subscribePresets, readPresets, () => EMPTY);

  const selectedApiKey = resolveSelectedApiKey({
    customKey,
    apiKeys,
    keyPresets,
    values,
    fallback: fallbackApiKey,
  });

  const onApiKeyChange = (key) => {
    const patch = apiKeyPatch(key, apiKeys, keyPresets);
    if (!patch) return setCustomKey(key);
    setCustomKey(null);
    settings.setFields(patch);
  };

  const onEndpointChange = (url, meta) => {
    if (meta?.init) setInitUrl(url);
    else settings.setFields({ endpoint: url, endpointId: meta?.id });
  };

  const remountPicker = () => {
    setCustomKey(null);
    setPickerKey((k) => k + 1);
  };

  const resetDefaults = async () => {
    if (!(await settings.reset())) return;
    setInitUrl("");
    remountPicker();
  };

  const loadFromFile = () => {
    settings.loadFromDisk();
    // The saved endpoint id would keep winning over the file URL, so clear it.
    if (values.endpointId && disk?.endpoint) settings.setFields({ endpointId: undefined });
    remountPicker();
  };

  const savedEndpoint = savedEndpointUrl(values, endpointContext, endpointPresets);
  const endpoint = savedEndpoint || initUrl;

  return {
    values,
    setField,
    setFields: settings.setFields,
    model: str(values.model),
    setModel: (v) => setField("model", v),
    loaded: settings.loaded,
    hashed,
    selectedApiKey,
    onApiKeyChange,
    applyKey: resolveApiKey(selectedApiKey, apiKeys, { hashed }),
    manualKey: manualApiKey(selectedApiKey, apiKeys, { hashed }),
    endpoint,
    effectiveBaseUrl: normalizeBaseUrl(endpoint || baseUrl || DEFAULT_BASE_URL),
    pickerKey,
    pickerProps: { ...endpointContext, savedUrl: savedEndpoint, onChange: onEndpointChange },
    scaffoldProps: (fileHint) => ({
      saveStatus: settings.status,
      onResetDefaults: settings.hasSaved ? resetDefaults : undefined,
      differsHint: settings.differs.length ? fileHint : undefined,
      onLoadFromFile: loadFromFile,
    }),
  };
}
