/** Builds the asset PUT body from the current asset and the desired config, and lists what changes. */
import type { Asset, AssetUpdate, Headers } from "../core/xbow/types.js";
import type { DesiredAssetConfig } from "./options.js";
import { type DeclaredDnsRule, mergeRules } from "./rules.js";

export interface AssetPlan {
  update: AssetUpdate;
  changes: string[];
}

export function planAssetUpdate(
  current: Asset,
  desired: DesiredAssetConfig,
  options: { pruneBoundaryRules: boolean; newId?: () => string },
): AssetPlan {
  const changes: string[] = [];
  const pick = <K extends keyof AssetUpdate>(
    field: K,
    want: AssetUpdate[K] | undefined,
    equal = isEqual,
  ): AssetUpdate[K] => {
    const have = current[field as keyof Asset] as AssetUpdate[K];
    if (want === undefined || equal(have, want)) return have;
    changes.push(field);
    return want;
  };

  const dns = mergeRules(current.dnsBoundaryRules, withStartHost(current, desired), {
    prune: options.pruneBoundaryRules,
    ...(options.newId ? { newId: options.newId } : {}),
  });
  const http = mergeRules(current.httpBoundaryRules, desired.httpRules, {
    prune: options.pruneBoundaryRules,
    ...(options.newId ? { newId: options.newId } : {}),
  });
  const update: AssetUpdate = {
    name: pick("name", desired.name),
    sku: pick("sku", desired.sku),
    startUrl: pick("startUrl", desired.startUrl, (a, b) => normalizeUrl(a) === normalizeUrl(b)),
    maxRequestsPerSecond: pick("maxRequestsPerSecond", desired.maxRequestsPerSecond),
    headers: pick("headers", desired.headers, headersEqual),
    customHeaderDomains: pick("customHeaderDomains", desired.customHeaderDomains),
    authorizationHeaderDomains: pick(
      "authorizationHeaderDomains",
      desired.authorizationHeaderDomains,
    ),
    approvedTimeWindows: pick("approvedTimeWindows", desired.approvedTimeWindows),
    dnsBoundaryRules: dns.changed ? dns.rules : current.dnsBoundaryRules,
    httpBoundaryRules: http.changed ? http.rules : current.httpBoundaryRules,
  };
  if (dns.changed) changes.push(`dnsBoundaryRules (${describeRuleChanges(dns)})`);
  if (http.changed) changes.push(`httpBoundaryRules (${describeRuleChanges(http)})`);
  return { update, changes };
}

/**
 * Declared DNS rules plus an allow-attack rule for the start URL's host, since
 * XBOW won't assess an asset without DNS rules. A rule for that host that is
 * declared or already on the asset takes precedence.
 */
export function withStartHost(current: Asset, desired: DesiredAssetConfig): DeclaredDnsRule[] {
  const startUrl = desired.startUrl ?? current.startUrl;
  if (!startUrl) return desired.dnsRules;
  let host: string;
  try {
    host = new URL(startUrl).hostname;
  } catch {
    return desired.dnsRules;
  }
  const covers = (rule: { filter: string }) => rule.filter.toLowerCase() === host;
  if (desired.dnsRules.some(covers) || (current.dnsBoundaryRules ?? []).some(covers))
    return desired.dnsRules;
  return [
    {
      type: "glob",
      filter: host,
      action: "allow-attack",
      includeSubdomains: false,
      source: "the start URL",
    },
    ...desired.dnsRules,
  ];
}

function describeRuleChanges(r: { added: string[]; updated: string[]; removed: string[] }): string {
  return [
    ...r.added.map((f) => `+${f}`),
    ...r.updated.map((f) => `~${f}`),
    ...r.removed.map((f) => `-${f}`),
  ].join(", ");
}

function normalizeUrl(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return new URL(value).toString();
  } catch {
    return value;
  }
}

function headersEqual(a: unknown, b: unknown): boolean {
  const norm = (h: unknown) => {
    if (!h || typeof h !== "object") return {};
    return Object.fromEntries(
      Object.entries(h as Headers)
        .map(([k, v]) => [k.toLowerCase(), [...(Array.isArray(v) ? v : [v])].sort()] as const)
        .sort(([x], [y]) => x.localeCompare(y)),
    );
  };
  return isEqual(norm(a), norm(b));
}

/** Structural equality for JSON-like values, ignoring key order and `undefined` fields. */
export function isEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => isEqual(v, b[i]));
  }
  const ak = Object.keys(a as object).filter(
    (k) => (a as Record<string, unknown>)[k] !== undefined,
  );
  const bk = Object.keys(b as object).filter(
    (k) => (b as Record<string, unknown>)[k] !== undefined,
  );
  return (
    ak.length === bk.length &&
    ak.every((k) => isEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}
