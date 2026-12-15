// YAN-3511: the self-hosted STT, TTS and embedding providers carry setup text
// (which baseUrl to enter). The dashboard shows provider.notice.text, built from
// the registry entry's display.notice, so the text must live there.
import { describe, expect, it } from "vitest";
import REGISTRY from "open-sse/providers/registry/index.js";
import { AI_PROVIDERS } from "@/shared/constants/providers.js";

const IDS = ["selfhosted-stt", "selfhosted-tts", "selfhosted-embedding"];

describe("self-hosted provider setup notice", () => {
  for (const id of IDS) {
    it(`${id} exposes its baseUrl hint as notice.text`, () => {
      const entry = REGISTRY.find((r) => r.id === id);
      expect(entry).toBeDefined();
      expect(entry.auth).toBeUndefined();
      expect(entry.display.notice.text).toMatch(/providerSpecificData\.baseUrl/);
      expect(AI_PROVIDERS[id].notice.text).toBe(entry.display.notice.text);
    });
  }
});
