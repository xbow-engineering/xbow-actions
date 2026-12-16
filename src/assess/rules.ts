/**
 * Merges declared boundary rules into an asset's rules. Rules match on type and
 * filter. A matched rule keeps its `id`, new rules get a random UUID, and rules
 * the config doesn't declare stay unless `prune` is set.
 */

import { randomUUID } from "node:crypto";

import { ActionError } from "../core/errors.js";
import type { DnsBoundaryRule, HttpBoundaryRule } from "../core/xbow/types.js";

export interface DeclaredRule<A extends string, T extends string> {
  type: T;
  filter: string;
  action: A;
  includeSubdomains?: boolean;
  source: string;
}

type AnyRule = {
  id: string;
  type: string;
  filter: string;
  action: string;
  includeSubdomains?: boolean | undefined;
};

const keyOf = (rule: { type: string; filter: string }) =>
  `${rule.type}\u0000${rule.filter.toLowerCase()}`;
const sameSettings = (
  a: { action: string; includeSubdomains?: boolean | undefined },
  b: typeof a,
) => a.action === b.action && (a.includeSubdomains ?? false) === (b.includeSubdomains ?? false);

/** Remove duplicate declared rules. Throws `ActionError` when duplicates conflict. */
export function dedupeDeclared<R extends DeclaredRule<string, string>>(
  rules: R[],
  kind: string,
): R[] {
  const seen = new Map<string, R>();
  for (const rule of rules) {
    const existing = seen.get(keyOf(rule));
    if (!existing) {
      seen.set(keyOf(rule), rule);
    } else if (!sameSettings(existing, rule)) {
      throw new ActionError(
        `Conflicting ${kind} boundary rules for \`${rule.filter}\`: ${existing.source} says ` +
          `${describe(existing)}, ${rule.source} says ${describe(rule)}.`,
      );
    }
  }
  return [...seen.values()];
}

function describe(rule: { action: string; includeSubdomains?: boolean }): string {
  return `${rule.action}${rule.includeSubdomains ? " (with subdomains)" : ""}`;
}

export interface MergeResult<R> {
  rules: R[];
  changed: boolean;
  added: string[];
  updated: string[];
  removed: string[];
}

export function mergeRules<R extends AnyRule>(
  current: readonly R[] | null,
  declared: readonly DeclaredRule<R["action"], R["type"]>[],
  options: { prune: boolean; newId?: () => string },
): MergeResult<R> {
  const newId = options.newId ?? randomUUID;
  const existing = current ?? [];
  const declaredByKey = new Map(declared.map((rule) => [keyOf(rule), rule]));
  const result: R[] = [];
  const added: string[] = [];
  const updated: string[] = [];
  const removed: string[] = [];
  const matched = new Set<string>();

  for (const rule of existing) {
    const want = declaredByKey.get(keyOf(rule));
    if (!want) {
      if (options.prune) removed.push(rule.filter);
      else result.push(rule);
      continue;
    }
    matched.add(keyOf(rule));
    if (sameSettings(rule, want)) {
      result.push(rule);
    } else {
      updated.push(rule.filter);
      result.push(withSettings(rule, want));
    }
  }

  for (const want of declared) {
    if (matched.has(keyOf(want))) continue;
    added.push(want.filter);
    result.push(withSettings({ id: newId(), type: want.type, filter: want.filter } as R, want));
  }

  return {
    rules: result,
    changed: added.length + updated.length + removed.length > 0,
    added,
    updated,
    removed,
  };
}

function withSettings<R extends AnyRule>(
  rule: R,
  want: { action: string; includeSubdomains?: boolean | undefined },
): R {
  const next = { ...rule, action: want.action };
  if (want.includeSubdomains === undefined) delete next.includeSubdomains;
  else next.includeSubdomains = want.includeSubdomains;
  return next;
}

export type DeclaredDnsRule = DeclaredRule<DnsBoundaryRule["action"], "glob">;
export type DeclaredHttpRule = DeclaredRule<HttpBoundaryRule["action"], HttpBoundaryRule["type"]>;
