/** Parses the `start-url` input and derives the default asset name from it. */
import { ActionError } from "./errors.js";

export interface ParsedStartUrl {
  startUrl: string;
  extraHosts: string[];
}

const HOST_GLOB = /^(\*\.)?([a-z0-9-]+\.)*[a-z0-9-]+$/;

/**
 * Parse a `start-url` input. The first line is the start URL; later lines are
 * hostnames, globs like `*.example.com` or URLs whose host is used. Blank lines
 * and `#` comments are ignored.
 */
export function parseStartUrl(input: string): ParsedStartUrl | undefined {
  const lines = input
    .split(/\r?\n/)
    .map((line, index) => ({ text: line.replace(/(^|\s)#.*$/, "").trim(), number: index + 1 }))
    .filter((line) => line.text !== "");
  const [first, ...rest] = lines;
  if (!first) return undefined;

  const startUrl = parseHttpUrl(first.text, `start-url line ${first.number}`).toString();
  const extraHosts = rest.map(({ text, number }) => {
    if (/^https?:\/\//i.test(text)) return parseHttpUrl(text, `start-url line ${number}`).hostname;
    const host = text.toLowerCase();
    if (!HOST_GLOB.test(host)) {
      throw new ActionError(
        `start-url line ${number} (\`${text}\`) is not a hostname, a glob like \`*.example.com\`, or a URL.`,
      );
    }
    return host;
  });
  return { startUrl, extraHosts: [...new Set(extraHosts)] };
}

function parseHttpUrl(text: string, where: string): URL {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ActionError(`${where} (\`${text}\`) is not a valid URL.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ActionError(`${where} (\`${text}\`) must be an http(s) URL.`);
  }
  return url;
}

/**
 * The default asset name: the lowercased hostname, plus `:port` unless it is 80
 * or 443. `https://Staging.Example.com/app` gives `staging.example.com`.
 */
export function assetNameFromUrl(startUrl: string): string {
  const url = new URL(startUrl);
  return url.port && url.port !== "80" && url.port !== "443"
    ? `${url.hostname}:${url.port}`
    : url.hostname;
}
