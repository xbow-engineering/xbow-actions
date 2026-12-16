/**
 * Builds the `matrix` output: one entry per finding, for jobs that fix findings
 * with a coding agent. Entries use the same filters as new issues and leave out
 * resolved findings, findings with a closed issue and findings that already have
 * an open fix pull request. `details` is rendered like an issue body (escaped,
 * mentions and HTML comments defused, secrets redacted) and is still untrusted.
 * Entries are trimmed to fit GitHub's 1 MB output limit and one environment variable.
 */
import type { GitHub } from "../core/github.js";
import type { Logger } from "../core/logger.js";
import type { XbowClient } from "../core/xbow/client.js";
import { errorMessage } from "../core/errors.js";
import { RESOLVED_FINDING_STATES, severityRank } from "../core/xbow/types.js";
import type { FindingsOptions } from "./options.js";
import {
  DEFAULT_BODY_TEMPLATE,
  neutralise,
  PUBLIC_BODY_TEMPLATE,
  type RenderContext,
  renderDetails,
} from "./render.js";

export interface MatrixEntry {
  id: string;
  name: string;
  severity: string;
  state: string;
  cwe: string | null;
  url: string;
  issue: number | null;
  branch: string;
  title: string;
  details: string;
}

const MAX_MATRIX_JOBS = 256;
const OUTPUT_BUDGET = 900_000;
const ENTRY_OVERHEAD = 2_000;
const DETAILS_MAX_BYTES = 60_000;
const BRANCH_PREFIX = "xbow/fix-";

export interface MatrixDeps {
  xbow: XbowClient;
  logger: Logger;
  organizationId: string;
  consoleOrigin: string;
  publicRepo: boolean;
  secrets?: Iterable<string>;
  /** Open issues by finding ID; findings whose issue is closed are left out. */
  issues?: Map<string, { number: number; state: string }>;
  /** Branches with an open pull request; their findings are left out. */
  openBranches?: Set<string>;
}

/**
 * Head branches of open pull requests that look like fix branches, or
 * `undefined` (with a log line) when the token can't read pull requests.
 */
export async function openFixBranches(
  github: GitHub,
  owner: string,
  repo: string,
  logger: Logger,
): Promise<Set<string> | undefined> {
  try {
    const pulls = await github.paginate(github.rest.pulls.list, {
      owner,
      repo,
      state: "open",
      per_page: 100,
    });
    return new Set(pulls.map((p) => p.head.ref).filter((ref) => ref.startsWith(BRANCH_PREFIX)));
  } catch (error) {
    logger.info(
      `Couldn't list open pull requests (${errorMessage(error)}); findings with an open fix pull request stay in the matrix. Grant pull-requests: read to leave them out.`,
    );
    return undefined;
  }
}

/** The fix branch for a finding. */
export function fixBranch(findingId: string): string {
  return `${BRANCH_PREFIX}${findingId.replace(/[^A-Za-z0-9._-]/g, "-")}`;
}

/** List the findings to fix, highest severity first, as matrix entries. */
export async function buildMatrix(
  options: FindingsOptions,
  asset: { id: string; name: string },
  deps: MatrixDeps,
): Promise<MatrixEntry[]> {
  const { xbow, logger } = deps;
  let candidates = (await xbow.listFindings(asset.id)).filter(
    (f) =>
      !RESOLVED_FINDING_STATES.has(f.state) &&
      options.states.includes(f.state) &&
      severityRank(f.severity) >= severityRank(options.minSeverity),
  );
  if (options.assessmentId) {
    const inAssessment = new Set(
      (await xbow.listFindings(asset.id, { assessmentId: options.assessmentId })).map((f) => f.id),
    );
    candidates = candidates.filter((f) => inAssessment.has(f.id));
  }
  if (deps.issues) {
    candidates = candidates.filter((f) => deps.issues!.get(f.id)?.state !== "closed");
  }
  if (deps.openBranches) {
    const before = candidates.length;
    candidates = candidates.filter((f) => !deps.openBranches!.has(fixBranch(f.id)));
    if (candidates.length < before) {
      logger.info(
        `${before - candidates.length} finding(s) already have an open fix pull request; left out of the matrix.`,
      );
    }
  }
  candidates.sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) || a.createdAt.localeCompare(b.createdAt),
  );

  const limit = Math.min(options.maxIssuesPerRun, MAX_MATRIX_JOBS);
  const selected = candidates.slice(0, limit);
  if (candidates.length > selected.length) {
    logger.info(
      `${candidates.length - selected.length} more matching finding(s) left out of the matrix (limit ${limit}).`,
    );
  }

  const template =
    options.bodyTemplate ?? (deps.publicRepo ? PUBLIC_BODY_TEMPLATE : DEFAULT_BODY_TEMPLATE);
  const perEntry = selected.length
    ? Math.min(DETAILS_MAX_BYTES, Math.floor(OUTPUT_BUDGET / selected.length) - ENTRY_OVERHEAD)
    : 0;
  const entries: MatrixEntry[] = [];
  for (const summary of selected) {
    const finding = await xbow.getFinding(summary.id);
    const ctx: RenderContext = {
      finding,
      asset,
      organizationId: deps.organizationId,
      consoleOrigin: deps.consoleOrigin,
      publicRepo: deps.publicRepo,
      ...(deps.secrets ? { secrets: deps.secrets } : {}),
    };
    const name = neutralise(finding.name).replace(/\s+/g, " ").trim();
    entries.push({
      id: finding.id,
      name,
      severity: finding.severity,
      state: finding.state,
      cwe: finding.cwe ?? null,
      url: `${deps.consoleOrigin}/v2/organizations/${deps.organizationId}/assets/${asset.id}/findings/${finding.id}`,
      issue: deps.issues?.get(finding.id)?.number ?? null,
      branch: fixBranch(finding.id),
      title: truncate(`Fix ${finding.severity} finding: ${name}`, 200),
      details: truncateBytes(
        renderDetails(template, ctx),
        perEntry,
        "\n\n_Details shortened; see the finding in XBOW._",
      ),
    });
  }
  logger.info(`Matrix: ${entries.length} finding(s) to fix`);
  return entries;
}

function truncateBytes(text: string, maxBytes: number, suffix: string): string {
  const size = (s: string) => Buffer.byteLength(JSON.stringify(s), "utf8");
  if (size(text) <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (size(text.slice(0, mid) + suffix) <= maxBytes) low = mid;
    else high = mid - 1;
  }
  return text.slice(0, low).replace(/[\uD800-\uDBFF]$/, "") + suffix;
}

function truncate(text: string, max: number, suffix = "..."): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - suffix.length))}${suffix}`;
}
