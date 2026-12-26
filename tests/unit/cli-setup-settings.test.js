import { beforeEach, describe, expect, it, vi } from "vitest";

let slots;
let index;
let keyPresets;
vi.mock("react", () => ({
  useState(initial) {
    const slot = index++;
    slots[slot] ??= { value: initial };
    return [slots[slot].value, (v) => (slots[slot].value = v)];
  },
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
}));

const setField = vi.fn();
const setFields = vi.fn();
const loadFromDisk = vi.fn();
let saved;
vi.mock("../../src/app/(dashboard)/dashboard/cli-tools/hooks/useToolSettings.js", () => ({
  useToolSettings: () => [
    saved,
    setField,
    {
      loaded: true,
      status: "",
      hasSaved: false,
      differs: [],
      setFields,
      reset: vi.fn(),
      loadFromDisk,
    },
  ],
}));

vi.mock("../../src/app/(dashboard)/dashboard/cli-tools/components/cliEndpointPresets.js", () => ({
  readPresets: () => [],
  subscribePresets: () => () => {},
  readKeyPresets: () => keyPresets,
  subscribeKeyPresets: () => () => {},
}));

import {
  useSetupSettings,
  asObjectList,
  loopbackBaseUrl,
} from "../../src/app/(dashboard)/dashboard/cli-tools/hooks/useSetupSettings.js";
import { API_KEY_PLACEHOLDER } from "../../src/lib/cliToolConfigs/shared.js";

const apiKeys = [
  { id: "a", key: "sk-a" },
  { id: "b", key: "sk-b" },
];
const render = (cardProps) => {
  index = 0;
  return useSetupSettings({ toolId: "cline", apiKeys, defaults: {}, ...cardProps });
};

beforeEach(() => {
  slots = [];
  saved = {};
  keyPresets = [];
  setField.mockClear();
  setFields.mockClear();
  loadFromDisk.mockClear();
});

describe("useSetupSettings", () => {
  it("saves a known key by id and keeps a typed raw key out of the DB", () => {
    render().onApiKeyChange("sk-b");
    expect(setFields).toHaveBeenCalledWith({ apiKeyId: "b", apiKeyPreset: undefined });

    setFields.mockClear();
    render().onApiKeyChange("sk-typed-secret");
    expect(setFields).not.toHaveBeenCalled();
    expect(render().selectedApiKey).toBe("sk-typed-secret");
  });

  it("saves a picked key preset by name and resolves it later", () => {
    keyPresets.push({ name: "mine", key: "sk-preset" });
    render().onApiKeyChange("sk-preset");
    expect(setFields).toHaveBeenCalledWith({ apiKeyPreset: "mine", apiKeyId: undefined });

    saved = { apiKeyPreset: "mine" };
    expect(render().selectedApiKey).toBe("sk-preset");
  });

  it("resolves the saved key id, falling back to the first key when it's gone", () => {
    saved = { apiKeyId: "b" };
    expect(render().selectedApiKey).toBe("sk-b");
    saved = { apiKeyId: "deleted" };
    expect(render().selectedApiKey).toBe("sk-a");
  });

  it("doesn't save the endpoint the picker picks at mount", () => {
    render().pickerProps.onChange("http://host/v1", { init: true });
    expect(setFields).not.toHaveBeenCalled();
    expect(render().endpoint).toBe("http://host/v1");

    render().pickerProps.onChange("https://custom/v1", { id: "__custom__" });
    expect(setFields).toHaveBeenCalledWith({
      endpoint: "https://custom/v1",
      endpointId: "__custom__",
    });
  });

  it("resolves a saved option id to its current url", () => {
    saved = { endpoint: "https://old/v1", endpointId: "tunnel" };
    const ctx = { tunnelEnabled: true, tunnelPublicUrl: "https://new" };
    const hook = render(ctx);
    expect(hook.endpoint).toBe("https://new/v1");
    expect(hook.pickerProps).toMatchObject({ ...ctx, savedUrl: "https://new/v1" });
  });

  it("builds the picker options from the card props", () => {
    const props = {
      tunnelEnabled: true,
      tunnelPublicUrl: "https://tunnel",
      tailscaleEnabled: true,
      tailscaleUrl: "https://mesh",
    };
    expect(render({ ...props, tool: { requiresExternalUrl: true } }).pickerProps).toMatchObject({
      ...props,
      requiresExternalUrl: true,
    });
  });

  it("effectiveBaseUrl: saved endpoint, then the picker's, then baseUrl, then the default", () => {
    expect(render().effectiveBaseUrl).toBe("http://localhost:20128/v1");
    const props = { baseUrl: "http://localhost:20127" };
    expect(render(props).effectiveBaseUrl).toBe("http://localhost:20127/v1");
    render(props).pickerProps.onChange("http://picked", { init: true });
    expect(render(props).effectiveBaseUrl).toBe("http://picked/v1");
    saved = { endpoint: "https://saved/v1" };
    expect(render(props).effectiveBaseUrl).toBe("https://saved/v1");
  });

  it("effectiveBaseUrl uses the card's normalizer", () => {
    const props = { baseUrl: "http://localhost:20127", normalizeBaseUrl: loopbackBaseUrl };
    expect(render(props).effectiveBaseUrl).toBe("http://127.0.0.1:20127/v1");
    expect(loopbackBaseUrl("https://host/v1")).toBe("https://host/v1");
  });

  it("uses the fallback key only when no saved key resolves", () => {
    expect(render({ fallbackApiKey: "sk-disk" }).selectedApiKey).toBe("sk-disk");
    saved = { apiKeyId: "b" };
    expect(render({ fallbackApiKey: "sk-disk" }).selectedApiKey).toBe("sk-b");
  });

  it("load from file drops a saved endpoint id only when the file has an endpoint", () => {
    saved = { endpoint: "https://old/v1", endpointId: "tunnel" };
    render({ disk: { model: "m" } })
      .scaffoldProps("f")
      .onLoadFromFile();
    expect(loadFromDisk).toHaveBeenCalledTimes(1);
    expect(setFields).not.toHaveBeenCalled();
    render({ disk: { endpoint: "https://file/v1" } })
      .scaffoldProps("f")
      .onLoadFromFile();
    expect(setFields).toHaveBeenCalledWith({ endpointId: undefined });
  });

  it("asObjectList keeps whole plain objects that have a string name and url", () => {
    expect(
      asObjectList([
        { name: "a", url: "http://x", oauth: true, toolPolicy: { default: "allow" } },
        { name: "no-url" },
        null,
        "str",
      ]),
    ).toEqual([{ name: "a", url: "http://x", oauth: true, toolPolicy: { default: "allow" } }]);
    expect(asObjectList("nope")).toEqual([]);
  });
});

describe("useSetupSettings key handling (YAN-363)", () => {
  const hashedKeys = [{ id: "a", name: "alpha", prefix: "th_a" }];

  it("legacy storage sends the selected key, falling back to the first one", () => {
    expect(render()).toMatchObject({ hashed: false, applyKey: "sk-a", manualKey: "sk-a" });
  });

  it.each([
    ["the route's storage flag", { status: { storage: "hashed" } }],
    ["the shared key context without a status", { hashedContext: true }],
    ["the shared key context with a flagless status", { hashedContext: true, status: {} }],
  ])("hashed via %s: omits the key and shows the placeholder", (_name, props) => {
    const hook = render({ ...props, apiKeys: hashedKeys });
    expect(hook).toMatchObject({ hashed: true, manualKey: API_KEY_PLACEHOLDER });
    expect(hook.applyKey).toBeUndefined();
    expect(JSON.stringify({ apiKey: hook.applyKey })).toBe("{}");
  });

  it("hashed: a pasted key is the only key sent or shown", () => {
    const props = { hashedContext: true, apiKeys: hashedKeys };
    render(props).onApiKeyChange("sk-pasted");
    expect(setFields).not.toHaveBeenCalled();
    expect(render(props)).toMatchObject({ applyKey: "sk-pasted", manualKey: "sk-pasted" });
  });
});

describe("buildHermesConfig", () => {
  it("keeps a quote or newline in a saved model inside the YAML string", async () => {
    const { buildHermesConfig, MODEL_BLOCK_RE } = await import(
      "../../src/lib/cliToolConfigs/hermes.js"
    );
    const [yaml] = buildHermesConfig({
      baseUrl: "http://127.0.0.1:20128",
      model: 'x"\nevil: 1',
      existingYaml: "other: keep\n",
    });
    expect(yaml.value).not.toMatch(/^evil:/m);
    expect(yaml.value).toContain('default: "x\\"\\nevil: 1"');
    expect(yaml.value.match(MODEL_BLOCK_RE)[0]).toContain("base_url:");
  });
});
