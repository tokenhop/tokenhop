// YAN-3508: a provider that advertises web search must have a handler for it.
// Vercel AI Gateway declared `webSearch` + `searchViaChat` with no CHAT_SEARCH_CONFIG
// entry, so every /v1/search call failed with "Unsupported chat-search provider".
import { describe, it, expect } from "vitest";
import { PROVIDER_MEDIA } from "open-sse/providers/index.js";
import { CHAT_SEARCH_CONFIG } from "open-sse/handlers/search/chatSearch.js";

const entries = Object.entries(PROVIDER_MEDIA);

describe("web search registry consistency", () => {
  it("every searchViaChat provider has a CHAT_SEARCH_CONFIG entry", () => {
    const missing = entries
      .filter(([, media]) => media.searchViaChat)
      .map(([id]) => id)
      .filter((id) => !CHAT_SEARCH_CONFIG[id]);
    expect(missing).toEqual([]);
  });

  it("every webSearch provider has a dedicated searchConfig or a chat-search handler", () => {
    const unhandled = entries
      .filter(([, media]) => media.serviceKinds?.includes("webSearch"))
      .filter(
        ([id, media]) => !media.searchConfig && !(media.searchViaChat && CHAT_SEARCH_CONFIG[id]),
      )
      .map(([id]) => id);
    expect(unhandled).toEqual([]);
  });

  it("Vercel AI Gateway no longer advertises web search", () => {
    const media = PROVIDER_MEDIA["vercel-ai-gateway"];
    expect(media.serviceKinds).not.toContain("webSearch");
    expect(media.searchViaChat).toBeUndefined();
  });
});
