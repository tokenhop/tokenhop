import { NextResponse } from "next/server";
import { createProxyPool, getProxyPoolById, updateProxyPool } from "@/lib/db/index.js";
import { VERCEL_RELAY_CODE } from "@/lib/network/relayTemplates";

const VERCEL_API = "https://api.vercel.com";

async function pollDeployment(deploymentId, token, maxMs = 120000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const res = await fetch(`${VERCEL_API}/v13/deployments/${deploymentId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (data.readyState === "READY") return data;
    if (data.readyState === "ERROR" || data.readyState === "CANCELED") {
      throw new Error(`Deployment failed: ${data.readyState}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("Deployment timed out");
}

// POST /api/proxy-pools/vercel-deploy
// With `poolId`, redeploys that Vercel pool in place: the pool keeps its id
// (so connection bindings follow) and gets the new deployment URL.
export async function POST(request) {
  try {
    const body = await request.json();
    const vercelToken = body.vercelToken;

    if (!vercelToken) {
      return NextResponse.json({ error: "Vercel API token is required" }, { status: 400 });
    }

    let existingPool = null;
    if (body.poolId) {
      existingPool = await getProxyPoolById(body.poolId);
      if (!existingPool) {
        return NextResponse.json({ error: "Proxy pool not found" }, { status: 404 });
      }
      if (existingPool.type !== "vercel") {
        return NextResponse.json(
          { error: "Only Vercel relay pools can be redeployed here" },
          { status: 400 },
        );
      }
    }

    const projectName =
      body.projectName?.trim() || existingPool?.name || `relay-${Date.now().toString(36)}`;

    // Deploy relay function to Vercel
    const deployRes = await fetch(`${VERCEL_API}/v13/deployments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${vercelToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: projectName,
        files: [
          {
            file: "api/relay.js",
            data: VERCEL_RELAY_CODE,
          },
          {
            file: "package.json",
            data: JSON.stringify({ name: projectName, version: "1.0.0" }),
          },
          {
            file: "vercel.json",
            data: JSON.stringify({
              rewrites: [{ source: "/(.*)", destination: "/api/relay" }],
            }),
          },
        ],
        projectSettings: {
          framework: null,
        },
        target: "production",
      }),
    });

    if (!deployRes.ok) {
      const err = await deployRes.json().catch(() => ({}));
      return NextResponse.json(
        { error: err.error?.message || "Failed to create Vercel deployment" },
        { status: deployRes.status },
      );
    }

    const deployment = await deployRes.json();
    const deploymentId = deployment.id || deployment.uid;

    // Disable deployment protection (Vercel Authentication)
    const projectId = deployment.projectId || projectName;
    await fetch(`${VERCEL_API}/v9/projects/${projectId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${vercelToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ssoProtection: null }),
    });

    // Poll until deployment is ready
    const ready = await pollDeployment(deploymentId, vercelToken);
    const deployUrl = `https://${ready.url}`;

    if (existingPool) {
      // Reset test state so the stale "Redeploy needed" notice is gone; the
      // next pool test probes the new relay.
      const proxyPool = await updateProxyPool(existingPool.id, {
        proxyUrl: deployUrl,
        testStatus: "unknown",
        lastTestedAt: null,
        lastError: null,
      });
      if (!proxyPool) {
        return NextResponse.json(
          { error: "Proxy pool was deleted during the redeploy", deployUrl },
          { status: 404 },
        );
      }
      return NextResponse.json({ proxyPool, deployUrl, redeployed: true }, { status: 200 });
    }

    // Create proxy pool entry with type vercel
    const proxyPool = await createProxyPool({
      name: projectName,
      proxyUrl: deployUrl,
      type: "vercel",
      noProxy: "",
      isActive: true,
      strictProxy: false,
    });

    return NextResponse.json({ proxyPool, deployUrl }, { status: 201 });
  } catch (error) {
    console.log("Error deploying Vercel relay:", error);
    return NextResponse.json({ error: error.message || "Deploy failed" }, { status: 500 });
  }
}
