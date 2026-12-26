import { resolveDns } from "./dnsResolver.js";

/**
 * Health probes for one tunnel provider.
 * @param {{ intervalMs: number, timeoutMs: number, fetchTimeoutMs: number, dnsTimeoutMs: number }} healthCheck
 */
export function createHealthCheck(healthCheck) {
  async function probeUrlAlive(url) {
    if (!url) return false;
    let hostname;
    try {
      hostname = new URL(url).hostname;
    } catch {
      return false;
    }

    if (!(await resolveDns(hostname, healthCheck.dnsTimeoutMs))) return false;

    try {
      const res = await fetch(`${url}/api/health`, {
        signal: AbortSignal.timeout(healthCheck.fetchTimeoutMs),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function waitForHealth(url, cancelToken = { cancelled: false }) {
    const start = Date.now();
    while (Date.now() - start < healthCheck.timeoutMs) {
      if (cancelToken.cancelled) throw new Error("cancelled");
      if (await probeUrlAlive(url)) return true;
      await new Promise((r) => setTimeout(r, healthCheck.intervalMs));
    }
    throw new Error(`Health check timeout after ${healthCheck.timeoutMs}ms`);
  }

  return { probeUrlAlive, waitForHealth };
}
