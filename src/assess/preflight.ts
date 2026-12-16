/**
 * Preflight: an assessment starts only if every check on the asset is valid.
 * Checks that don't apply count as passing.
 */

import type { Asset, Check } from "../core/xbow/types.js";

export type CheckVerdict = "pass" | "fail" | "pending";

export interface CheckRow {
  name: string;
  state: string;
  verdict: CheckVerdict;
  message: string;
  error?: string;
}

export interface ChecksEvaluation {
  verdict: CheckVerdict;
  rows: CheckRow[];
}

const CHECK_NAMES = ["assetReachable", "credentials", "dnsBoundaryRules"] as const;

/**
 * Verdict for the asset's checks. XBOW leaves the credentials check unchecked
 * when the asset has no credentials, so that counts as passing.
 */
export function evaluateChecks(asset: Asset): ChecksEvaluation {
  const rows = CHECK_NAMES.map((name) => {
    const check: Check = asset.checks[name];
    let verdict: CheckVerdict;
    if (check.state === "valid") verdict = "pass";
    else if (check.state === "invalid") verdict = "fail";
    else if (
      name === "credentials" &&
      check.state === "unchecked" &&
      asset.credentialIds.length === 0
    )
      verdict = "pass";
    else verdict = "pending";
    const notNeeded = verdict === "pass" && check.state === "unchecked";
    const row: CheckRow = {
      name,
      state: check.state,
      verdict,
      message: check.message || (notNeeded ? "not needed: the asset has no credentials" : ""),
    };
    if (check.error !== undefined && check.error !== null) row.error = JSON.stringify(check.error);
    return row;
  });
  const verdict: CheckVerdict = rows.some((r) => r.verdict === "fail")
    ? "fail"
    : rows.some((r) => r.verdict === "pending")
      ? "pending"
      : "pass";
  return { verdict, rows };
}

/** Names of the checks that haven't finished yet. */
export function pendingChecks(evaluation: ChecksEvaluation): string[] {
  return evaluation.rows.filter((r) => r.verdict === "pending").map((r) => r.name);
}

/** `1m 05s`-style duration. */
export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${seconds}s`;
}

export function formatChecks(rows: CheckRow[]): string {
  const width = Math.max(...rows.map((r) => r.name.length));
  return rows
    .map(
      (r) =>
        `  ${r.verdict === "pass" ? "✓" : r.verdict === "fail" ? "✗" : "…"} ${r.name.padEnd(width)}  ${r.state}` +
        (r.message ? `  ${r.message}` : "") +
        (r.error ? `  ${r.error}` : ""),
    )
    .join("\n");
}
