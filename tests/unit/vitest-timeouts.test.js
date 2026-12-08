import { describe, expect, it } from "vitest";
import config from "../vitest.config.js";

// YAN-917: tests that re-import route/DB modules after vi.resetModules() time
// out at vitest's 5s/10s defaults under full-suite load. Keep the headroom.
describe("vitest timeouts", () => {
  it("leaves headroom for cold imports under load", () => {
    expect(config.test.testTimeout).toBeGreaterThanOrEqual(60_000);
    expect(config.test.hookTimeout).toBeGreaterThanOrEqual(120_000);
  });
});
