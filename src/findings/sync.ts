/**
 * Keeps GitHub issues in step with an asset's XBOW findings. Creates issues for
 * matching findings and records the issue URL on the finding in XBOW. Tracked
 * issues close when XBOW marks the finding fixed or invalid, and reopen only if
 * the action closed them. Only issues created by trusted authors are read.
 */

import { createHash } from "node:crypto";

import { errorMessage } from "../core/errors.js";
import type { GitHub } from "../core/github.js";
import {
  composeBody,
  findingMarker,
  LABELS,
  labelColour,
  parseMarker,
  parseVerifyMarker,
  replaceManaged,
  trustedAuthors,
} from "../core/issues.js";
import type { Logger } from "../core/logger.js";
import type { XbowClient } from "../core/xbow/client.js";
import {
  FINAL_ASSESSMENT_STATES,
  type Finding,
  type FindingSummary,
  RESOLVED_FINDING_STATES,
  severityRank,
} from "../core/xbow/types.js";
import type { AgentAssigner } from "./agents.js";
import type { FindingsOptions } from "./options.js";
import {
  DEFAULT_BODY_TEMPLATE,
  PUBLIC_BODY_TEMPLATE,
  type RenderContext,
  renderBody,
  renderTitle,
} from "./render.js";

type Issue = Awaited<ReturnType<GitHub["rest"]["issues"]["get"]>>["data"];

export interface SyncDeps {
  xbow: XbowClient;
  github: GitHub;
  agents?: AgentAssigner;
  logger: Logger;
  owner: string;
  repo: string;
  identity: string;
  publicRepo: boolean;
  consoleOrigin: string;
  secrets?: Iterable<string>;
}

export interface IssueChange {
  number: number;
  url: string;
  findingId: string;
  action: "created" | "updated" | "closed" | "reopened";
}

export interface SyncResult {
  created: number;
  updated: number;
  closed: number;
  reopened: number;
  remaining: number;
  issues: IssueChange[];
}

interface Tracked {
  issue: Issue;
  findingId: string;
}

export async function syncFindings(
  options: FindingsOptions,
  asset: { id: string; name: string },
  deps: SyncDeps,
): Promise<SyncResult> {
  const { xbow, logger } = deps;
  const result: SyncResult = {
    created: 0,
    updated: 0,
    closed: 0,
    reopened: 0,
    remaining: 0,
    issues: [],
  };
  const trusted = trustedAuthors(deps.identity, options.trustedAuthors);
  const bodyTemplate =
    options.bodyTemplate ?? (deps.publicRepo ? PUBLIC_BODY_TEMPLATE : DEFAULT_BODY_TEMPLATE);
  const templateHash = createHash("sha256")
    .update(`${options.titleTemplate}\u0000${bodyTemplate}\u0000${deps.publicRepo}`)
    .digest("hex")
    .slice(0, 8);
  const labels = new LabelCache(deps);

  const findings = await xbow.listFindings(asset.id);
  let tracked = await listTracked(deps, asset.id, trusted);
  logger.info(`${findings.length} finding(s) on ${asset.name}; ${tracked.size} tracked issue(s)`);

  const ctxFor = (finding: Finding): RenderContext => ({
    finding,
    asset,
    organizationId: options.organizationId,
    consoleOrigin: deps.consoleOrigin,
    publicRepo: deps.publicRepo,
    ...(deps.secrets ? { secrets: deps.secrets } : {}),
  });
  const stampFor = (f: FindingSummary) =>
    `<!-- xbow-sync:v1:${f.updatedAt}:${f.state}:${f.severity}:${templateHash} -->`;
  const managedFor = (finding: Finding) =>
    `${stampFor(finding)}\n${renderBody(bodyTemplate, ctxFor(finding))}`;
  const record = (issue: Issue, findingId: string, action: IssueChange["action"]) => {
    result[action]++;
    result.issues.push({ number: issue.number, url: issue.html_url, findingId, action });
  };

  for (const summary of findings) {
    const entry = tracked.get(summary.id);
    if (!entry) continue;
    const { issue } = entry;
    try {
      await syncTracked(summary, issue);
    } catch (error) {
      logger.warning(
        `Could not sync issue #${issue.number} (finding ${summary.id}): ${errorMessage(error)}`,
      );
    }
  }

  async function syncTracked(summary: FindingSummary, issue: Issue): Promise<void> {
    const resolved = RESOLVED_FINDING_STATES.has(summary.state);
    if (resolved) {
      if (issue.state === "closed" && hasLabel(issue, LABELS.verifying)) {
        await deps.github.rest.issues.createComment({
          ...repo(deps),
          issue_number: issue.number,
          body: `XBOW confirmed the fix: this finding is now **${summary.state}**.`,
        });
        await removeLabel(deps, issue, LABELS.verifying);
        await setTracking(xbow, logger, summary.id, issue.html_url, "completed");
        return;
      }
      if (issue.state === "open") {
        await deps.github.rest.issues.createComment({
          ...repo(deps),
          issue_number: issue.number,
          body: `XBOW marked this finding as **${summary.state}**. Closing.`,
        });
        await deps.github.rest.issues.update({
          ...repo(deps),
          issue_number: issue.number,
          state: "closed",
          state_reason: summary.state === "fixed" ? "completed" : "not_planned",
        });
        await removeLabel(deps, issue, LABELS.verifying);
        await setTracking(xbow, logger, summary.id, issue.html_url, "completed");
        record(issue, summary.id, "closed");
      }
      return;
    }

    if (issue.state === "closed" && hasLabel(issue, LABELS.verifying)) {
      await checkRetest(summary, issue);
      return;
    }

    if (issue.state === "closed") {
      const { data: full } = await deps.github.rest.issues.get({
        ...repo(deps),
        issue_number: issue.number,
      });
      const closedBy = full.closed_by?.login?.toLowerCase();
      if (closedBy && trusted.has(closedBy)) {
        await deps.github.rest.issues.update({
          ...repo(deps),
          issue_number: issue.number,
          state: "open",
        });
        await deps.github.rest.issues.createComment({
          ...repo(deps),
          issue_number: issue.number,
          body: `XBOW reports this finding as **${summary.state}** again. Reopening.`,
        });
        await setTracking(xbow, logger, summary.id, issue.html_url, "not-started");
        record(issue, summary.id, "reopened");
      } else {
        const label = issue.state_reason === "not_planned" ? LABELS.wontFix : LABELS.closedManually;
        if (!hasLabel(issue, label)) {
          await labels.ensure([label]);
          await deps.github.rest.issues.addLabels({
            ...repo(deps),
            issue_number: issue.number,
            labels: [label],
          });
        }
      }
      return;
    }

    if (!issue.body?.includes(stampFor(summary))) {
      const finding = await xbow.getFinding(summary.id);
      const title = renderTitle(options.titleTemplate, ctxFor(finding));
      const body = replaceManaged(issue.body ?? "", managedFor(finding));
      const severityLabel = LABELS.severity(finding.severity);
      const oldSeverity = issueSeverity(issue);
      await labels.ensure([severityLabel]);
      await deps.github.rest.issues.update({
        ...repo(deps),
        issue_number: issue.number,
        title,
        ...(body === undefined ? {} : { body }),
        labels: [
          ...issue.labels
            .map((l) => (typeof l === "string" ? l : (l.name ?? "")))
            .filter((l) => l && !l.startsWith("xbow:severity:")),
          severityLabel,
        ],
      });
      if (body === undefined) {
        logger.warning(
          `Issue #${issue.number} no longer has the xbow:begin/end markers; only the title and labels were updated.`,
        );
      }
      if (oldSeverity && oldSeverity !== finding.severity) {
        const direction =
          severityRank(finding.severity) < severityRank(oldSeverity) ? "lowered" : "raised";
        await deps.github.rest.issues.createComment({
          ...repo(deps),
          issue_number: issue.number,
          body: `XBOW ${direction} the severity of this finding from **${oldSeverity}** to **${finding.severity}**.`,
        });
      }
      record(issue, summary.id, "updated");
    }

    if (hasLabel(issue, LABELS.verifying)) await checkRetest(summary, issue);
  }

  async function checkRetest(summary: FindingSummary, issue: Issue): Promise<void> {
    const comments = await deps.github.paginate(deps.github.rest.issues.listComments, {
      ...repo(deps),
      issue_number: issue.number,
      per_page: 100,
    });
    const assessmentId = comments
      .filter((c) => trusted.has((c.user?.login ?? "").toLowerCase()))
      .map((c) => parseVerifyMarker(c.body))
      .filter((id): id is string => id !== undefined)
      .at(-1);
    if (!assessmentId) return;
    const retest = await xbow.getAssessment(assessmentId);
    if (!FINAL_ASSESSMENT_STATES.has(retest.state)) return;
    if (issue.state === "closed") {
      await deps.github.rest.issues.update({
        ...repo(deps),
        issue_number: issue.number,
        state: "open",
      });
      await setTracking(xbow, logger, summary.id, issue.html_url, "not-started");
      record(issue, summary.id, "reopened");
    }
    await deps.github.rest.issues.createComment({
      ...repo(deps),
      issue_number: issue.number,
      body:
        retest.state === "failed" || retest.state === "cancelled"
          ? `XBOW's re-test ${retest.id} ${retest.state}. The finding is still **${summary.state}**.`
          : `XBOW re-tested this finding (${retest.id}) and it is still **${summary.state}**. The fix didn't resolve it.`,
    });
    await removeLabel(deps, issue, LABELS.verifying);
  }

  let candidates = findings.filter(
    (f) =>
      !tracked.has(f.id) &&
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
  candidates.sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) || a.createdAt.localeCompare(b.createdAt),
  );

  if (candidates.length > 0) {
    tracked = await listTracked(deps, asset.id, trusted);
    candidates = candidates.filter((f) => !tracked.has(f.id));
  }
  candidates = await adoptLinked(deps, candidates, asset.id, trusted, logger);

  const toCreate = candidates.slice(0, options.maxIssuesPerRun);
  result.remaining = candidates.length - toCreate.length;
  if (toCreate.length > 0) {
    await labels.ensure([LABELS.managed, LABELS.asset(asset.name), ...options.labels]);
  }

  for (const summary of toCreate) {
    try {
      const finding = await xbow.getFinding(summary.id);
      const severityLabel = LABELS.severity(finding.severity);
      await labels.ensure([severityLabel]);
      const { data: issue } = await deps.github.rest.issues.create({
        ...repo(deps),
        title: renderTitle(options.titleTemplate, ctxFor(finding)),
        body: composeBody(findingMarker(asset.id, finding.id), managedFor(finding)),
        labels: [LABELS.managed, severityLabel, LABELS.asset(asset.name), ...options.labels],
        ...(options.humans.length ? { assignees: options.humans } : {}),
      });
      record(issue, finding.id, "created");
      logger.info(
        `Created issue #${issue.number} for ${finding.severity} finding: ${finding.name}`,
      );
      await setTracking(xbow, logger, finding.id, issue.html_url, "not-started");

      if (options.agent && deps.agents) {
        const failure = await deps.agents.assign(
          options.agent,
          issue.node_id,
          (issue.assignees ?? []).map((a) => a.node_id),
        );
        if (failure) {
          logger.warning(`Issue #${issue.number}: ${failure}`);
          await labels.ensure([LABELS.agentFailed]);
          await deps.github.rest.issues.addLabels({
            ...repo(deps),
            issue_number: issue.number,
            labels: [LABELS.agentFailed],
          });
        } else {
          logger.info(`Assigned ${options.agent} to issue #${issue.number}`);
        }
      }
    } catch (error) {
      logger.warning(`Could not create an issue for finding ${summary.id}: ${errorMessage(error)}`);
    }
  }
  if (result.remaining > 0) {
    logger.info(
      `${result.remaining} more finding(s) will get issues in later runs (max-issues-per-run: ${options.maxIssuesPerRun}).`,
    );
  }
  return result;
}

/** Trusted, marked issues for this asset, keyed by finding ID. */
export async function listTracked(
  deps: SyncDeps,
  assetId: string,
  trusted: Set<string>,
): Promise<Map<string, Tracked>> {
  const issues = await deps.github.paginate(deps.github.rest.issues.listForRepo, {
    ...repo(deps),
    labels: LABELS.managed,
    state: "all",
    per_page: 100,
  });
  const tracked = new Map<string, Tracked>();
  for (const issue of issues as Issue[]) {
    if (issue.pull_request) continue;
    const marker = parseMarker(issue.body);
    if (!marker || marker.assetId !== assetId) continue;
    const author = issue.user?.login?.toLowerCase() ?? "";
    if (!trusted.has(author)) {
      deps.logger.warning(
        `Ignoring issue #${issue.number}: it has an XBOW marker but was created by ${author || "unknown"}, not a trusted author.`,
      );
      continue;
    }
    const existing = tracked.get(marker.findingId);
    if (existing) {
      deps.logger.warning(
        `Issues #${existing.issue.number} and #${issue.number} track the same finding; using #${existing.issue.number}.`,
      );
      continue;
    }
    tracked.set(marker.findingId, { issue, findingId: marker.findingId });
  }
  return tracked;
}

async function adoptLinked(
  deps: SyncDeps,
  candidates: FindingSummary[],
  assetId: string,
  trusted: Set<string>,
  logger: Logger,
): Promise<FindingSummary[]> {
  const prefix = `/${deps.owner}/${deps.repo}/issues/`.toLowerCase();
  const remaining: FindingSummary[] = [];
  for (const finding of candidates) {
    const ref = finding.externalTicketReference;
    const number = ref?.toLowerCase().includes(prefix) ? Number(ref.split("/").pop()) : NaN;
    if (!Number.isInteger(number)) {
      remaining.push(finding);
      continue;
    }
    try {
      const { data: issue } = await deps.github.rest.issues.get({
        ...repo(deps),
        issue_number: number,
      });
      const marker = parseMarker(issue.body);
      if (
        marker?.findingId === finding.id &&
        marker.assetId === assetId &&
        trusted.has((issue.user?.login ?? "").toLowerCase())
      ) {
        await deps.github.rest.issues.addLabels({
          ...repo(deps),
          issue_number: number,
          labels: [LABELS.managed],
        });
        logger.info(
          `Re-labelled issue #${number} for finding ${finding.id} instead of creating a duplicate.`,
        );
        continue;
      }
    } catch {}
    remaining.push(finding);
  }
  return remaining;
}

async function setTracking(
  xbow: XbowClient,
  logger: Logger,
  findingId: string,
  url: string,
  state: "not-started" | "completed",
): Promise<void> {
  try {
    await xbow.updateFindingTracking(findingId, {
      externalTicketReference: url,
      externalWorkflowState: state,
    });
  } catch (error) {
    logger.warning(
      `Could not record the issue link on finding ${findingId} in XBOW: ${errorMessage(error)}`,
    );
  }
}

class LabelCache {
  private existing: Promise<Set<string>> | undefined;
  constructor(private readonly deps: SyncDeps) {}

  async ensure(names: string[]): Promise<void> {
    this.existing ??= this.deps.github
      .paginate(this.deps.github.rest.issues.listLabelsForRepo, {
        ...repo(this.deps),
        per_page: 100,
      })
      .then((ls) => new Set(ls.map((l) => l.name.toLowerCase())));
    const existing = await this.existing;
    for (const name of names) {
      if (existing.has(name.toLowerCase())) continue;
      try {
        await this.deps.github.rest.issues.createLabel({
          ...repo(this.deps),
          name,
          color: labelColour(name),
        });
      } catch (error) {
        if ((error as { status?: number }).status !== 422) throw error;
      }
      existing.add(name.toLowerCase());
    }
  }
}

function repo(deps: { owner: string; repo: string }) {
  return { owner: deps.owner, repo: deps.repo };
}

function hasLabel(issue: Issue, name: string): boolean {
  return issue.labels.some((l) => (typeof l === "string" ? l : l.name) === name);
}

function issueSeverity(issue: Issue): string | undefined {
  for (const l of issue.labels) {
    const name = typeof l === "string" ? l : l.name;
    if (name?.startsWith("xbow:severity:")) return name.slice("xbow:severity:".length);
  }
  return undefined;
}

async function removeLabel(deps: SyncDeps, issue: Issue, name: string): Promise<void> {
  if (!hasLabel(issue, name)) return;
  try {
    await deps.github.rest.issues.removeLabel({ ...repo(deps), issue_number: issue.number, name });
  } catch {}
}
