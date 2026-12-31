// YAN-3932: /api/headroom/start and /restart share one handler.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ settings: vi.fn(), start: vi.fn(), restart: vi.fn() }));
vi.mock("@/lib/db/index.js", () => ({ getSettings: mocks.settings }));
vi.mock("@/lib/headroom/process", () => ({
  startHeadroomProxy: mocks.start,
  restartHeadroomProxy: mocks.restart,
}));

import { POST as startPOST } from "@/app/api/headroom/start/route.js";
import { POST as restartPOST } from "@/app/api/headroom/restart/route.js";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.settings.mockResolvedValue({});
  mocks.start.mockResolvedValue({ pid: 1 });
  mocks.restart.mockResolvedValue({ pid: 1 });
});

describe.each([
  ["start", startPOST, mocks.start, mocks.restart],
  ["restart", restartPOST, mocks.restart, mocks.start],
])("POST /api/headroom/%s", (_name, POST, launch, other) => {
  it("launches with defaults and calls only its own function", async () => {
    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, pid: 1 });
    expect(launch).toHaveBeenCalledWith({ port: 8787, codeAware: false, kompress: true });
    expect(other).not.toHaveBeenCalled();
  });

  it("passes the configured port and flags", async () => {
    mocks.settings.mockResolvedValue({
      headroomUrl: "http://127.0.0.1:9999",
      headroomCodeAware: true,
      headroomKompress: false,
    });
    await POST();
    expect(launch).toHaveBeenCalledWith({ port: 9999, codeAware: true, kompress: false });
  });

  it("refuses an external proxy", async () => {
    mocks.settings.mockResolvedValue({ headroomUrl: "http://proxy.example.com:8787" });
    const res = await POST();
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("EXTERNAL_PROXY");
    expect(launch).not.toHaveBeenCalled();
  });

  it("maps NOT_INSTALLED to 400 and anything else to 500", async () => {
    launch.mockRejectedValueOnce(Object.assign(new Error("missing"), { code: "NOT_INSTALLED" }));
    const missing = await POST();
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "missing", code: "NOT_INSTALLED" });
    launch.mockRejectedValueOnce(new Error("boom"));
    const failed = await POST();
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "boom", code: null });
  });
});
