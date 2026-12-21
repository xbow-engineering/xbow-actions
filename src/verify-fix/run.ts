/**
 * Asks XBOW to re-test the findings behind the issues a fix closed. Only trusted
 * XBOW issues are used, and a refusal for one finding doesn't stop the others.
 */

import { errorMessage, XbowApiError } from "../core/errors.js";
import type { GitHub, RepoContext } from "../core/github.js";
import { LABELS, labelColour, parseMarker, trustedAuthors, verifyMarker } from "../core/issues.js";
import type { Logger } from "../core/logger.js";
import type { XbowClient } from "../core/xbow/client.js";
import { findClosedIssues } from "./links.js";

export interface VerifyDeps {
  xbow: XbowClient;
  github: GitHub;
  logger: Logger;
  context: RepoContext;
  identity: string;
}

export interface VerifyOptions {
  assetId?: string;
  trustedAuthors: string[];
}

export interface VerifyRequest {
  issue: number;
  findingId: string;
  assessmentId?: string;
  error?: string;
}

export interface VerifyResult {
  requested: number;
  failed: number;
  skipped?: string;
  findings: VerifyRequest[];
}

export async function runVerifyFix(
  options: VerifyOptions,
  deps: VerifyDeps,
): Promise<VerifyResult> {
  const { github, xbow, logger, context } = deps;
  const repo = { owner: context.owner, repo: context.repo };
  const trusted = trustedAuthors(deps.identity, options.trustedAuthors);

  const links = await findClosedIssues(github, context, logger);
  if (links.skipped) {
    logger.info(`Nothing to verify: ${links.skipped}.`);
    return { requested: 0, failed: 0, skipped: links.skipped, findings: [] };
  }
  if (links.issueNumbers.length === 0) {
    logger.info("No issues were closed by this change.");
    return { requested: 0, failed: 0, findings: [] };
  }

  const result: VerifyResult = { requested: 0, failed: 0, findings: [] };
  let fatal = 0;
  let labelReady = false;

  for (const number of links.issueNumbers) {
    let issue;
    try {
      ({ data: issue } = await github.rest.issues.get({ ...repo, issue_number: number }));
    } catch (error) {
      logger.warning(`Could not read issue #${number}: ${errorMessage(error)}`);
      continue;
    }
    if (issue.pull_request) continue;
    const marker = parseMarker(issue.body);
    const labels = issue.labels.map((l) => (typeof l === "string" ? l : l.name));
    if (!marker || !labels.includes(LABELS.managed)) continue;
    if (options.assetId && marker.assetId !== options.assetId) continue;
    const author = issue.user?.login?.toLowerCase() ?? "";
    if (!trusted.has(author)) {
      logger.warning(
        `Ignoring issue #${number}: it has an XBOW marker but was created by ${author || "unknown"}.`,
      );
      continue;
    }
    if (labels.includes(LABELS.verifying)) {
      logger.info(`Issue #${number} already has a re-test in progress; skipping.`);
      continue;
    }

    try {
      const retest = await xbow.verifyFindingFix(marker.findingId);
      if (!labelReady) {
        await github.rest.issues
          .createLabel({ ...repo, name: LABELS.verifying, color: labelColour(LABELS.verifying) })
          .catch(() => undefined);
        labelReady = true;
      }
      await github.rest.issues.addLabels({
        ...repo,
        issue_number: number,
        labels: [LABELS.verifying],
      });
      await github.rest.issues.createComment({
        ...repo,
        issue_number: number,
        body:
          `${verifyMarker(retest.id)}\nRequested an XBOW re-test of this finding (assessment ${retest.id}) ` +
          `after ${describeTrigger(context)}. The next \`findings\` sync closes this issue when XBOW confirms ` +
          "the fix, or reopens it if the finding is still there.",
      });
      await xbow
        .updateFindingTracking(marker.findingId, {
          externalTicketReference: issue.html_url,
          externalWorkflowState: "in-progress",
        })
        .catch((error: unknown) =>
          logger.warning(`Could not update the workflow state in XBOW: ${errorMessage(error)}`),
        );
      logger.info(
        `Issue #${number}: requested re-test ${retest.id} for finding ${marker.findingId}`,
      );
      result.requested++;
      result.findings.push({ issue: number, findingId: marker.findingId, assessmentId: retest.id });
    } catch (error) {
      result.failed++;
      const message = errorMessage(error);
      result.findings.push({ issue: number, findingId: marker.findingId, error: message });
      if (isFatal(error)) {
        fatal++;
        logger.warning(`Issue #${number}: could not request a re-test: ${message}`);
        continue;
      }
      logger.warning(
        `Issue #${number}: XBOW won't re-test finding ${marker.findingId}: ${message}`,
      );
      await github.rest.issues
        .createComment({
          ...repo,
          issue_number: number,
          body: `XBOW did not start a re-test of this finding: ${reason(error)}`,
        })
        .catch(() => undefined);
    }
  }

  const attempted = result.requested + result.failed;
  if (attempted > 0 && fatal === attempted) {
    throw new Error(
      `Could not request any re-tests (${fatal} failed with authentication or server errors).`,
    );
  }
  return result;
}

function isFatal(error: unknown): boolean {
  if (!(error instanceof XbowApiError)) return true;
  return error.status === 401 || error.status === 403 || error.status >= 500;
}

function reason(error: unknown): string {
  if (error instanceof XbowApiError)
    return error.message.replace(/^XBOW API \S+ \S+ failed with /, "");
  return errorMessage(error);
}

function describeTrigger(context: RepoContext): string {
  const pr = context.payload["pull_request"] as { number?: number } | undefined;
  if (pr?.number) return `pull request #${pr.number} was merged`;
  const after = context.payload["after"] as string | undefined;
  return after ? `commit ${after.slice(0, 7)} reached the default branch` : "the fix was merged";
}
