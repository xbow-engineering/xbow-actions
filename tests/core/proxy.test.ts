/**
 * Proxy tests against a real local proxy. The client calls `xbow.proxytest`,
 * which only the proxy resolves, because loopback hosts always bypass it.
 */
import { createServer, type IncomingMessage, request as httpRequest, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { MemoryLogger } from "../../src/core/logger.js";
import { XbowClient } from "../../src/core/xbow/client.js";

let target: Server;
let proxy: Server;
let targetPort = 0;
let proxyPort = 0;
const seen: { method: string; url: string; auth: string | undefined }[] = [];
const targetHeaders: Record<string, string | string[] | undefined>[] = [];

beforeAll(async () => {
  target = createServer((req, res) => {
    targetHeaders.push(req.headers);
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id: "a1",
        assetId: "x",
        state: "running",
        createdAt: "2026-01-01T00:00:00Z",
      }),
    );
  });
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
  targetPort = (target.address() as AddressInfo).port;

  proxy = createServer((req: IncomingMessage, res) => {
    seen.push({
      method: req.method ?? "",
      url: req.url ?? "",
      auth: req.headers["proxy-authorization"],
    });
    const upstream = httpRequest(
      {
        host: "127.0.0.1",
        port: targetPort,
        method: req.method,
        path: new URL(req.url ?? "/").pathname,
        headers: req.headers,
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    req.pipe(upstream);
  });
  proxy.on("connect", (req: IncomingMessage, socket, head) => {
    seen.push({ method: "CONNECT", url: req.url ?? "", auth: req.headers["proxy-authorization"] });
    const upstream = connect(targetPort, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  proxyPort = (proxy.address() as AddressInfo).port;
});

afterAll(async () => {
  proxy.closeAllConnections();
  target.closeAllConnections();
  await Promise.all([new Promise((r) => proxy.close(r)), new Promise((r) => target.close(r))]);
});

afterEach(() => {
  seen.length = 0;
  targetHeaders.length = 0;
  for (const k of ["HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"]) process.env[k] = "";
});

const client = (logger = new MemoryLogger(), host = "xbow.proxytest") =>
  new XbowClient({
    apiKey: "key",
    baseUrl: `http://${host}:${targetPort}`,
    action: "assess",
    logger,
    maxRetries: 0,
  });

describe("proxy support", () => {
  it("sends XBOW requests through HTTP_PROXY", async () => {
    process.env["HTTP_PROXY"] = `http://127.0.0.1:${proxyPort}`;
    const logger = new MemoryLogger();
    await expect(client(logger).getAssessment("a1")).resolves.toMatchObject({ id: "a1" });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toContain(`xbow.proxytest:${targetPort}`);
    expect(targetHeaders[0]?.["x-xbow-api-version"]).toBe("2026-11-01");
    expect(targetHeaders[0]?.["authorization"]).toBe("Bearer key");
    expect(logger.messages("info")).toContain(
      `Using proxy http://127.0.0.1:${proxyPort} for XBOW requests`,
    );
  });

  it("sends proxy credentials and masks the password", async () => {
    process.env["HTTP_PROXY"] = `http://user:p%40ss@127.0.0.1:${proxyPort}`;
    const logger = new MemoryLogger();
    await client(logger).getAssessment("a1");
    expect(seen[0]?.auth).toBe(`Basic ${Buffer.from("user:p@ss").toString("base64")}`);
    expect(logger.masked.has("p@ss")).toBe(true);
    expect(logger.messages().join("\n")).not.toContain("p@ss");
  });

  it("bypasses the proxy for NO_PROXY hosts and loopback addresses", async () => {
    process.env["HTTP_PROXY"] = `http://127.0.0.1:${proxyPort}`;
    process.env["NO_PROXY"] = ".invalid";
    await expect(client(new MemoryLogger(), "xbow.invalid").getAssessment("a1")).rejects.toThrow();
    await expect(
      client(new MemoryLogger(), "127.0.0.1").getAssessment("a1"),
    ).resolves.toMatchObject({ id: "a1" });
    expect(seen).toHaveLength(0);
  });

  it("goes direct when no proxy is configured", async () => {
    await expect(
      client(new MemoryLogger(), "127.0.0.1").getAssessment("a1"),
    ).resolves.toMatchObject({ id: "a1" });
    expect(seen).toHaveLength(0);
  });
});
