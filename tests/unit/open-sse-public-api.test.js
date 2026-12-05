import { execFileSync } from "node:child_process";
import { it } from "vitest";

it("loads the public engine API in Node without a bundler", () => {
  const entry = new URL("../../open-sse/index.js", import.meta.url);
  execFileSync(process.execPath, [
    "--input-type=module",
    "-e",
    `
      import assert from "node:assert/strict";
      import {
        getExecutor,
        handleChatCore,
        parseModel,
        parseQuotaData,
        translateRequest,
        translateResponse,
      } from ${JSON.stringify(entry.href)};

      assert.equal(parseModel("openai/gpt-5").provider, "openai");
      assert.deepEqual(parseQuotaData("openai", {}), []);
      for (const exported of [getExecutor, handleChatCore, translateRequest, translateResponse]) {
        assert.equal(typeof exported, "function");
      }
    `,
  ]);
});
