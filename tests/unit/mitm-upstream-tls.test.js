import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import tls from "node:tls";

// YAN-3176: the MITM passthrough forwards the IDE's own bearer/OAuth token to
// the real upstream, dialled by IP. It must refuse an upstream whose
// certificate does not chain to a trusted CA or does not match the hostname.

const require = createRequire(import.meta.url);
const { upstreamTlsOptions } = require("../../src/mitm/upstreamTls.js");

const UPSTREAM_HOST = "upstream.test";
let server;
let port;
let caPem;

function loadRootCAModule(dataDir) {
  const modules = ["../../src/mitm/cert/rootCA.js", "../../src/mitm/paths.js"].map((m) =>
    require.resolve(m),
  );
  for (const m of modules) delete require.cache[m];
  const oldDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    return require("../../src/mitm/cert/rootCA.js");
  } finally {
    if (oldDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = oldDataDir;
  }
}

function connect(extra = {}, servername = UPSTREAM_HOST) {
  return new Promise((resolve) => {
    const socket = tls.connect({ ...upstreamTlsOptions("127.0.0.1", servername, port), ...extra });
    socket.once("secureConnect", () => {
      socket.end();
      resolve({ ok: true });
    });
    socket.once("error", (error) => resolve({ ok: false, error }));
  });
}

beforeAll(async () => {
  const dataDir = fs.mkdtempSync(path.join(process.env.TOKENHOP_TEST_ROOT, "mitm-upstream-"));
  const rootCA = loadRootCAModule(dataDir);
  rootCA.generateRootCA();
  const ca = rootCA.loadRootCA();
  const leaf = rootCA.generateLeafCert(UPSTREAM_HOST, ca);
  caPem = fs.readFileSync(path.join(dataDir, "mitm", "rootCA.crt"), "utf8");

  server = tls.createServer({ key: leaf.key, cert: leaf.cert }, (socket) => socket.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
}, 30_000);

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe("MITM upstream TLS verification (YAN-3176)", () => {
  it("never disables certificate verification", () => {
    const options = upstreamTlsOptions("203.0.113.1", UPSTREAM_HOST);
    expect(options).toEqual({ host: "203.0.113.1", port: 443, servername: UPSTREAM_HOST });
    expect(options).not.toHaveProperty("rejectUnauthorized");

    const serverSource = fs.readFileSync(require.resolve("../../src/mitm/server.js"), "utf8");
    expect(serverSource).not.toMatch(/rejectUnauthorized/);
  });

  it("refuses an upstream with a certificate from an untrusted CA", async () => {
    const result = await connect();
    expect(result.ok).toBe(false);
    expect(result.error.code).toMatch(/SELF_SIGNED|UNABLE_TO_(GET_ISSUER|VERIFY)/);
  });

  it("refuses the untrusted upstream on the HTTP/1.1 (https.request) path too", async () => {
    const error = await new Promise((resolve) => {
      const req = https.request(
        { ...upstreamTlsOptions("127.0.0.1", UPSTREAM_HOST, port), path: "/", agent: false },
        (res) => {
          res.resume();
          resolve(null);
        },
      );
      req.once("error", resolve);
      req.end();
    });
    expect(error?.code).toMatch(/SELF_SIGNED|UNABLE_TO_(GET_ISSUER|VERIFY)/);
  });

  it("accepts the upstream once its CA is trusted (as NODE_EXTRA_CA_CERTS does)", async () => {
    const result = await connect({ ca: [...tls.rootCertificates, caPem] });
    expect(result).toEqual({ ok: true });
  });

  it("checks the certificate against servername, not the dialled IP", async () => {
    const result = await connect({ ca: [...tls.rootCertificates, caPem] }, "other.test");
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
  });
});
