import { beforeEach, describe, expect, it, vi } from "vitest";

// YAN-1720 / #1273: redeploying a flagged Vercel relay updates that pool in
// place (same id, new URL) instead of creating a second pool.

const mocks = vi.hoisted(() => ({
  createProxyPool: vi.fn(),
  getProxyPoolById: vi.fn(),
  updateProxyPool: vi.fn(),
}));

vi.mock("next/server", () => ({
  NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200 }) },
}));
vi.mock("@/lib/db/index.js", () => ({
  createProxyPool: mocks.createProxyPool,
  getProxyPoolById: mocks.getProxyPoolById,
  updateProxyPool: mocks.updateProxyPool,
}));

import { POST } from "../../src/app/api/proxy-pools/vercel-deploy/route.js";

const FLAGGED_POOL = {
  id: "pool-1",
  name: "relay-one",
  type: "vercel",
  proxyUrl: "https://relay-one-old.vercel.app",
  testStatus: "active",
  lastError: "Relay template is outdated — redeploy it",
};

function request(body) {
  return new Request("http://localhost/api/proxy-pools/vercel-deploy", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function stubVercel(newUrl = "relay-one-new.vercel.app") {
  const calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || "GET", body: init.body });
      if (String(url).endsWith("/v13/deployments") && init.method === "POST") {
        return Response.json({ id: "dpl_1", projectId: "prj_1" });
      }
      if (String(url).includes("/v9/projects/")) return Response.json({});
      return Response.json({ readyState: "READY", url: newUrl });
    }),
  );
  return calls;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  mocks.getProxyPoolById.mockResolvedValue(FLAGGED_POOL);
  mocks.updateProxyPool.mockImplementation(async (id, data) => ({
    ...FLAGGED_POOL,
    ...data,
    id,
  }));
  mocks.createProxyPool.mockImplementation(async (data) => ({ id: "pool-new", ...data }));
});

describe("Vercel relay redeploy in place", () => {
  it("updates the flagged pool's URL and clears its outdated notice", async () => {
    const calls = stubVercel();

    const res = await POST(request({ vercelToken: "tok", poolId: "pool-1" }));

    expect(res.status).toBe(200);
    expect(mocks.createProxyPool).not.toHaveBeenCalled();
    expect(mocks.updateProxyPool).toHaveBeenCalledWith("pool-1", {
      proxyUrl: "https://relay-one-new.vercel.app",
      testStatus: "unknown",
      lastTestedAt: null,
      lastError: null,
    });
    expect(res.body).toMatchObject({
      redeployed: true,
      deployUrl: "https://relay-one-new.vercel.app",
      proxyPool: { id: "pool-1", proxyUrl: "https://relay-one-new.vercel.app", lastError: null },
    });
    // Reuses the pool's name as the Vercel project so the redeploy lands there.
    const deploy = calls.find((c) => c.method === "POST");
    expect(JSON.parse(deploy.body).name).toBe("relay-one");
  });

  it("prefers an explicit project name over the pool name", async () => {
    const calls = stubVercel();

    await POST(request({ vercelToken: "tok", poolId: "pool-1", projectName: " other " }));

    const deploy = calls.find((c) => c.method === "POST");
    expect(JSON.parse(deploy.body).name).toBe("other");
  });

  it("returns 404 without deploying when the pool does not exist", async () => {
    const calls = stubVercel();
    mocks.getProxyPoolById.mockResolvedValue(null);

    const res = await POST(request({ vercelToken: "tok", poolId: "missing" }));

    expect(res.status).toBe(404);
    expect(calls).toHaveLength(0);
    expect(mocks.updateProxyPool).not.toHaveBeenCalled();
  });

  it("refuses to redeploy a non-Vercel pool", async () => {
    const calls = stubVercel();
    mocks.getProxyPoolById.mockResolvedValue({ ...FLAGGED_POOL, type: "cloudflare" });

    const res = await POST(request({ vercelToken: "tok", poolId: "pool-1" }));

    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("reports 404 when the pool is deleted while the deploy runs", async () => {
    stubVercel();
    mocks.updateProxyPool.mockResolvedValue(null);

    const res = await POST(request({ vercelToken: "tok", poolId: "pool-1" }));

    expect(res.status).toBe(404);
    expect(mocks.createProxyPool).not.toHaveBeenCalled();
  });

  it("still creates a new pool when no poolId is given", async () => {
    stubVercel("fresh.vercel.app");

    const res = await POST(request({ vercelToken: "tok", projectName: "fresh" }));

    expect(res.status).toBe(201);
    expect(mocks.updateProxyPool).not.toHaveBeenCalled();
    expect(mocks.createProxyPool).toHaveBeenCalledWith(
      expect.objectContaining({ name: "fresh", proxyUrl: "https://fresh.vercel.app" }),
    );
  });
});
