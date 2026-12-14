// YAN-1067: "Create my key" asks before a second key in the same session. A raw
// key is shown once, so a silent second create would leave the first one active
// but unseen. POST /api/keys itself is unchanged (no server throttle).
// Renders ApiKeySelect as a plain function with a tiny hook runtime (same
// approach as cli-tools-member-ui.test.js) and drives the button's onClick.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { transformSync } from "next/dist/build/swc";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const state = { slots: [], index: 0 };
const hooks = {
  useState(initial) {
    const i = state.index++;
    if (!(i in state.slots)) {
      const s = { value: typeof initial === "function" ? initial() : initial };
      s.set = (v) => {
        s.value = typeof v === "function" ? v(s.value) : v;
      };
      state.slots[i] = s;
    }
    return [state.slots[i].value, state.slots[i].set];
  },
  useEffect() {
    state.index++;
  },
  useMemo(fn) {
    state.index++;
    return fn();
  },
};

const src = readFileSync(
  resolve(
    import.meta.dirname,
    "../../src/app/(dashboard)/dashboard/cli-tools/components/ApiKeySelect.js",
  ),
  "utf8",
);
const compiled = transformSync(src, {
  filename: "ApiKeySelect.js",
  jsc: {
    parser: { syntax: "ecmascript", jsx: true },
    transform: { react: { runtime: "automatic" } },
  },
  module: { type: "commonjs" },
});

const createMemberKey = vi.fn();
const jsx = (type, props) => ({ type, props });
const deps = {
  react: hooks,
  "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: Symbol.for("test.fragment") },
  "@/shared/brand": { ACTIVE: { defaultApiKey: "sk-default" } },
  "@/shared/components/SegmentedControl": { default: "SegmentedControl" },
  "@/shared/components/Button": { default: "Button" },
  "@/shared/hooks/useSettingsScope": { useSettingsScope: () => ({ scope: { workspaceId: "w1" } }) },
  "@/store/cliAccessStore": {
    useCliAccessStore: (select) => select({ noHost: true, keyCanCreate: true }),
  },
  "../hooks/useMultiUserActive": { useMultiUserActive: () => true },
  "./createMemberKey": { createMemberKey },
  "./cliEndpointPresets": {
    readKeyPresets: () => [],
    upsertKeyPreset() {},
    deleteKeyPreset() {},
    subscribeKeyPresets: () => () => {},
    readKeyImportError: () => "",
  },
};
const mod = {};
new Function("require", "exports", compiled.code)((name) => {
  if (!(name in deps)) throw new Error(`Unexpected import: ${name}`);
  return deps[name];
}, mod);
const ApiKeySelect = mod.default;

const onChange = vi.fn();
// ApiKeySelect (hashed) returns the HashedKeyPicker element; render that too.
function render() {
  state.index = 0;
  const outer = ApiKeySelect({ hashed: true, value: "", onChange });
  return outer.type(outer.props);
}

function walk(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const n of node) walk(n, out);
    return out;
  }
  out.push(node);
  walk(node.props?.children, out);
  return out;
}
const text = (node) =>
  walk(node)
    .flatMap((n) => [n.props?.children].flat())
    .filter((c) => typeof c === "string")
    .join(" ");
// Default imports compile to an interop object, so a stub type is { default }.
const typeName = (n) => (typeof n.type === "object" ? n.type?.default : n.type);
const buttons = (tree) => walk(tree).filter((n) => typeName(n) === "Button");
const createButton = (tree) => buttons(tree).find((b) => /Create (my|another) key/.test(text(b)));
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("Create my key guardrail (YAN-1067)", () => {
  beforeEach(() => {
    state.slots = [];
    createMemberKey.mockReset();
    onChange.mockReset();
    let n = 0;
    createMemberKey.mockImplementation(async () => `sk-created-${++n}`);
  });

  it("first click creates a key straight away", async () => {
    createButton(render()).props.onClick();
    await flush();
    expect(createMemberKey).toHaveBeenCalledTimes(1);
    expect(createMemberKey).toHaveBeenCalledWith("w1");
    expect(onChange).toHaveBeenLastCalledWith("sk-created-1");
  });

  it("a second click asks first, and creates only after confirming", async () => {
    createButton(render()).props.onClick();
    await flush();

    createButton(render()).props.onClick();
    await flush();
    expect(createMemberKey).toHaveBeenCalledTimes(1);
    const asking = render();
    expect(text(createButton(asking))).toBe("Create another key");
    expect(text(asking)).toContain("You already created a key here");

    createButton(asking).props.onClick();
    await flush();
    expect(createMemberKey).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith("sk-created-2");
    expect(text(createButton(render()))).toBe("Create my key");
  });

  it("Cancel dismisses the prompt without creating", async () => {
    createButton(render()).props.onClick();
    await flush();
    createButton(render()).props.onClick();
    const cancel = buttons(render()).find((b) => text(b) === "Cancel");
    cancel.props.onClick();
    const after = render();
    expect(text(after)).not.toContain("You already created a key here");
    expect(createMemberKey).toHaveBeenCalledTimes(1);
  });

  it("a failed create doesn't count, so the retry needs no confirm", async () => {
    createMemberKey.mockRejectedValueOnce(new Error("nope"));
    createButton(render()).props.onClick();
    await flush();
    createButton(render()).props.onClick();
    await flush();
    expect(createMemberKey).toHaveBeenCalledTimes(2);
  });
});
