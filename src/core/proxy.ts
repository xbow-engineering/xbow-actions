/**
 * Proxy support for XBOW API and upload requests, using the Actions toolkit
 * rules. `HTTPS_PROXY` and `HTTP_PROXY` apply per request URL, `NO_PROXY` and
 * loopback hosts bypass the proxy, and proxy credentials are masked.
 */
import { getProxyUrl } from "@actions/http-client";
import { ProxyAgent, fetch as undiciFetch } from "undici";

import type { Logger } from "./logger.js";

/** A fetch that routes each request through its proxy, or uses the global fetch when none applies. */
export function createProxyAwareFetch(logger: Logger): typeof fetch {
  const agents = new Map<string, ProxyAgent>();

  const agentFor = (proxyHref: string): ProxyAgent => {
    let agent = agents.get(proxyHref);
    if (agent) return agent;
    const proxy = new URL(proxyHref);
    const username = decodeURIComponent(proxy.username);
    const password = decodeURIComponent(proxy.password);
    if (password) logger.mask(password);
    agent = new ProxyAgent({
      uri: `${proxy.protocol}//${proxy.host}`,
      ...(username || password
        ? { token: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` }
        : {}),
    });
    agents.set(proxyHref, agent);
    logger.info(`Using proxy ${proxy.protocol}//${proxy.host} for XBOW requests`);
    return agent;
  };

  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const proxyHref = getProxyUrl(url.href);
    if (!proxyHref) return globalThis.fetch(input, init);
    const request = init ?? {};
    return undiciFetch(url, {
      method: request.method ?? "GET",
      ...(request.headers ? { headers: request.headers as Record<string, string> } : {}),
      ...(request.body !== undefined && request.body !== null
        ? { body: request.body as string | Uint8Array }
        : {}),
      ...(request.signal ? { signal: request.signal } : {}),
      dispatcher: agentFor(proxyHref),
    }) as unknown as Promise<Response>;
  };
}
