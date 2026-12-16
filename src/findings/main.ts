/** GitHub Actions entry point for `findings`, run through `src/index.ts`. */
import * as core from "@actions/core";

import { resolveAssetRef } from "../core/asset-ref.js";
import { loadConfig, parseAssetInput, selectAsset } from "../core/config/load.js";
import { ActionError, errorMessage } from "../core/errors.js";
import { createGitHub, repoContext, tokenIdentity } from "../core/github.js";
import { trustedAuthors } from "../core/issues.js";
import { actionsInputs, Inputs } from "../core/inputs.js";
import { actionsLogger, type Logger, maskSecret } from "../core/logger.js";
import { XbowClient } from "../core/xbow/client.js";
import { AgentAssigner } from "./agents.js";
import { resolveFindingsOptions } from "./options.js";
import { buildMatrix, openFixBranches } from "./matrix.js";
import { listTracked, syncFindings } from "./sync.js";

/**
 * Run `findings`: sync issues (unless create-issues is false), then output the
 * matching findings as a matrix. Masked config values are stripped from both.
 */
export async function main(): Promise<void> {
  const inputs = new Inputs(actionsInputs);
  for (const name of ["api-key", "github-token", "agent-token"]) {
    const value = inputs.string(name);
    maskSecret(value);
  }
  const masked = new Set<string>();
  const logger: Logger = {
    ...actionsLogger,
    mask: (value) => {
      masked.add(value);
      actionsLogger.mask(value);
    },
  };

  const workspace = process.env["GITHUB_WORKSPACE"] ?? process.cwd();
  const { config } = loadConfig({
    input: inputs.raw("config"),
    workspace,
    env: process.env,
    logger,
  });
  const options = resolveFindingsOptions({
    inputs,
    config,
    selected: selectAsset(config, parseAssetInput(config, inputs.string("asset"))),
  });
  const context = repoContext();

  const github = createGitHub({ token: options.githubToken, logger, action: "findings" });
  const { data: repository } = await github.rest.repos.get({
    owner: context.owner,
    repo: context.repo,
  });
  const publicRepo = repository.visibility
    ? repository.visibility === "public"
    : !repository.private;
  if (publicRepo && !options.allowPublic) {
    throw new ActionError(
      `${context.owner}/${context.repo} is public, so issues and logs would disclose unfixed ` +
        "vulnerabilities. Use a private repository, or set allow-public: true for summaries only.",
    );
  }

  const xbow = new XbowClient({
    apiKey: options.apiKey,
    baseUrl: options.baseUrl,
    action: "findings",
    logger,
  });
  const asset = await resolveAssetRef(xbow, logger, {
    organizationId: options.organizationId,
    ...(options.assetId ? { assetId: options.assetId } : {}),
    ...(options.assetName ? { assetName: options.assetName } : {}),
  });

  const consoleOrigin = new URL(options.baseUrl).origin;
  let issues: Map<string, { number: number; state: string }> | undefined;
  const identity = await tokenIdentity(github);
  const trusted = trustedAuthors(identity, options.trustedAuthors);
  const readDeps = {
    xbow,
    github,
    logger,
    owner: context.owner,
    repo: context.repo,
    identity,
    publicRepo,
    consoleOrigin,
    secrets: masked,
  };

  if (options.createIssues) {
    const agents =
      options.agent && options.agentToken
        ? new AgentAssigner(
            createGitHub({ token: options.agentToken, logger, action: "findings" }),
            context.owner,
            context.repo,
          )
        : undefined;
    const syncDeps = { ...readDeps, ...(agents ? { agents } : {}) };
    const result = await syncFindings(options, asset, syncDeps);
    logger.info(
      `Issues: ${result.created} created, ${result.updated} updated, ${result.closed} closed, ` +
        `${result.reopened} reopened, ${result.remaining} left for later runs`,
    );
    core.setOutput("created", String(result.created));
    core.setOutput("updated", String(result.updated));
    core.setOutput("closed", String(result.closed));
    core.setOutput("reopened", String(result.reopened));
    core.setOutput("remaining", String(result.remaining));
    core.setOutput("issues", JSON.stringify(result.issues));

    issues = issueStates(await listTracked(syncDeps, asset.id, trusted));
  } else {
    logger.info("create-issues is false: listing findings only");
    try {
      issues = issueStates(await listTracked(readDeps, asset.id, trusted));
    } catch (error) {
      logger.info(
        `Couldn't read issues (${errorMessage(error)}); matrix entries have no issue numbers. Grant issues: read to link existing issues.`,
      );
    }
  }
  const openBranches = await openFixBranches(github, context.owner, context.repo, logger);

  const matrix = await buildMatrix(options, asset, {
    xbow,
    logger,
    organizationId: options.organizationId,
    consoleOrigin,
    publicRepo,
    secrets: masked,
    ...(issues ? { issues } : {}),
    ...(openBranches ? { openBranches } : {}),
  });
  core.setOutput("matrix", JSON.stringify(matrix));
  core.setOutput("count", String(matrix.length));
}

function issueStates(
  tracked: Awaited<ReturnType<typeof listTracked>>,
): Map<string, { number: number; state: string }> {
  return new Map(
    [...tracked].map(([findingId, { issue }]) => [
      findingId,
      { number: issue.number, state: issue.state },
    ]),
  );
}
