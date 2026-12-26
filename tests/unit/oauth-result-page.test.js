/**
 * YAN-3657: every OAuth callback server renders its result page through
 * renderOAuthResultPage, so error text never reaches the HTML unescaped.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const HOSTILE = `<img src=x onerror="alert('x')">&`;
const ESCAPED = "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;";

const decryptCallback = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/oauth/providers/xiaomi-mimo.js", async (importOriginal) => ({
  ...(await importOriginal()),
  decryptCallback,
}));

import { renderOAuthResultPage } from "../../src/lib/oauth/utils/server/shared.js";
import {
  handleCodexCallback,
  registerCodexSession,
} from "../../src/lib/oauth/utils/server/codex.js";
import { handleXaiCallback, registerXaiSession } from "../../src/lib/oauth/utils/server/xai.js";
import {
  handleXiaomiMimoCallback,
  registerXiaomiMimoSession,
  stopXiaomiMimoProxy,
} from "../../src/lib/oauth/utils/server/xiaomi-mimo.js";

const callbackUrl = (state) => {
  const url = new URL("http://localhost/callback");
  url.searchParams.set("state", state);
  url.searchParams.set("error", "access_denied");
  url.searchParams.set("error_description", HOSTILE);
  return url;
};

describe("OAuth result page", () => {
  afterEach(() => {
    stopXiaomiMimoProxy();
    decryptCallback.mockReset();
  });

  it.each([
    [true, "Authentication successful"],
    [false, "Authentication failed"],
  ])("escapes the message (success: %s)", (success, title) => {
    const page = renderOAuthResultPage(success, HOSTILE);
    expect(page).toContain(`<h1>${title}</h1><p>${ESCAPED}</p>`);
    expect(page).not.toContain("<img");
  });

  it.each([
    ["Codex", registerCodexSession, handleCodexCallback],
    ["xAI", registerXaiSession, handleXaiCallback],
  ])("%s shows a provider error through the shared page", async (name, register, handle) => {
    const state = `result-page-${name}`;
    register({ state, codeVerifier: "v", redirectUri: "http://localhost/callback" });
    const out = await handle(callbackUrl(state), 20128);
    expect(out.body).toBe(renderOAuthResultPage(false, HOSTILE));
  });

  it("Xiaomi MiMo shows a decryption error through the shared page", async () => {
    decryptCallback.mockReturnValue({
      get sk() {
        throw new Error(HOSTILE);
      },
    });
    registerXiaomiMimoSession({ state: "s", privateKeyDer: Buffer.from("key") });
    const out = await handleXiaomiMimoCallback("payload");
    expect(out).toEqual({
      status: 400,
      body: renderOAuthResultPage(false, `Decryption failed: ${HOSTILE}`),
    });
    expect(out.body).toContain(`<p>Decryption failed: ${ESCAPED}</p>`);
  });

  it("Xiaomi MiMo shows success through the shared page", async () => {
    decryptCallback.mockReturnValue({ uid: "u1", sk: "sk-test" });
    registerXiaomiMimoSession({ state: "s", privateKeyDer: Buffer.from("key") });
    const out = await handleXiaomiMimoCallback("payload");
    expect(out).toEqual({
      status: 200,
      body: renderOAuthResultPage(true, "Xiaomi account linked. You can close this tab."),
    });
  });
});
