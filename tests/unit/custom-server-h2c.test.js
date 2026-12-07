import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import http from "node:http";
import net from "node:net";

// h2c upgrade downgrade in custom-server.js (JetBrains/JBR clients). YAN-3179:
// on Node 26 the upgrade request's body arrives through `req`, not on the raw
// socket, and the downgrade used to hang waiting for it.

const require = createRequire(import.meta.url);
const CUSTOM_SERVER = require.resolve("../../custom-server.js");
const HTTP2_SETTINGS = "AAEAAEAAAAIAAAAAAAMAAAAAAAQBAAAAAAUAAEAAAAYABgAA";

let originalCreateServer;
let server;

beforeEach(() => {
  originalCreateServer = http.createServer;
  delete require.cache[CUSTOM_SERVER];
  require(CUSTOM_SERVER);
});

afterEach(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  server = undefined;
  http.createServer = originalCreateServer;
});

async function listen(handler) {
  server = http.createServer(handler);
  server.on("upgrade", (_req, socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}

function h2cHeaders(port, path, extra) {
  return [
    `POST ${path} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    "Connection: Upgrade, HTTP2-Settings",
    "Upgrade: h2c",
    `HTTP2-Settings: ${HTTP2_SETTINGS}`,
    ...extra,
    "",
    "",
  ].join("\r\n");
}

// Sends `writes` in order, one per tick, and resolves with the raw response.
function rawExchange(port, writes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
      const next = (i) => {
        if (i >= writes.length) return;
        socket.write(writes[i]);
        setImmediate(() => next(i + 1));
      };
      next(0);
    });
    socket.setTimeout(2_000, () => {
      socket.destroy();
      reject(new Error("h2c response timed out"));
    });
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("error", reject);
  });
}

function echoHandler(seen) {
  return async (req, res) => {
    seen.url = req.url;
    seen.headers = { ...req.headers };
    const body = [];
    for await (const chunk of req) body.push(chunk);
    seen.body = Buffer.concat(body).toString("utf8");
    res.setHeader("Content-Type", "text/event-stream");
    res.end("data: [DONE]\n\n");
  };
}

function expectSseResponse(response) {
  expect(response).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
  expect(response).toMatch(/\r\nContent-Type: text\/event-stream\r\n/i);
  expect(response).toMatch(/\r\nConnection: close\r\n/i);
  expect(response).toMatch(/\r\n\r\ndata: \[DONE\]\n\n$/);
}

describe("custom-server h2c downgrade", () => {
  const body = '{"model":"test","stream":true}';
  const jsonHeaders = [
    `Content-Length: ${Buffer.byteLength(body)}`,
    "Content-Type: application/json",
  ];

  it("serves h2c POST requests as HTTP/1.1 (body sent after the headers)", async () => {
    const seen = {};
    const port = await listen(echoHandler(seen));

    const response = await rawExchange(port, [
      h2cHeaders(port, "/v1/chat/completions", jsonHeaders),
      body,
    ]);

    expectSseResponse(response);
    expect(seen.url).toBe("/v1/chat/completions");
    expect(seen.headers.upgrade).toBeUndefined();
    expect(seen.headers["http2-settings"]).toBeUndefined();
    expect(seen.headers.connection).toBe("close");
    expect(seen.body).toBe(body);
  });

  it("serves h2c POST requests whose body arrives with the headers", async () => {
    const seen = {};
    const port = await listen(echoHandler(seen));

    const response = await rawExchange(port, [
      h2cHeaders(port, "/v1/chat/completions", jsonHeaders) + body,
    ]);

    expectSseResponse(response);
    expect(seen.body).toBe(body);
  });

  it("reassembles an h2c body split across several writes", async () => {
    const seen = {};
    const port = await listen(echoHandler(seen));
    const big = JSON.stringify({ model: "test", pad: "x".repeat(200_000) });

    const response = await rawExchange(port, [
      h2cHeaders(port, "/v1/chat/completions", [`Content-Length: ${Buffer.byteLength(big)}`]),
      big.slice(0, 1_000),
      big.slice(1_000, 100_000),
      big.slice(100_000),
    ]);

    expectSseResponse(response);
    expect(seen.body).toBe(big);
  });

  it("rejects h2c bodies over the size limit before buffering", async () => {
    let handlerCalls = 0;
    const port = await listen((_req, res) => {
      handlerCalls++;
      res.end();
    });

    const response = await rawExchange(port, [
      h2cHeaders(port, "/", ["Content-Length: 1000000000000"]),
    ]);

    expect(response).toMatch(/^HTTP\/1\.1 413 /);
    expect(handlerCalls).toBe(0);
  });
});
