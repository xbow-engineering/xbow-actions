/** GitHub Actions entry point for `verify-fix`, run through `src/index.ts`. */
import * as core from "@actions/core";

import { resolveBaseUrl } from "../core/base-url.js";
import { loadConfig } from "../core/config/load.js";
import { createGitHub, repoContext, tokenIdentity } from "../core/github.js";
import { actionsInputs, Inputs } from "../core/inputs.js";
import { actionsLogger, maskSecret } from "../core/logger.js";
import { XbowClient } from "../core/xbow/client.js";
import { resolveVerifyAsset, resolveVerifySettings } from "./options.js";
import { runVerifyFix, type VerifyOptions } from "./run.js";

/**
 * Run `verify-fix`. The asset is an optional filter: with several assets in the
 * config and no `asset` input, issues for any asset are verified.
 */
export async function main(): Promise<void> {
  const inputs = new Inputs(actionsInputs);
  const apiKey = inputs.required("api-key");
  const githubToken = inputs.required("github-token");
  maskSecret(apiKey);
  maskSecret(githubToken);

  const workspace = process.env["GITHUB_WORKSPACE"] ?? process.cwd();
  const { config } = loadConfig({
    input: inputs.raw("config"),
    workspace,
    env: process.env,
    logger: actionsLogger,
  });
  const settings = resolveVerifySettings(inputs, config);

  const baseUrl = resolveBaseUrl(inputs, config);
  const xbow = new XbowClient({ apiKey, baseUrl, action: "verify-fix", logger: actionsLogger });
  const github = createGitHub({ token: githubToken, logger: actionsLogger, action: "verify-fix" });

  const options: VerifyOptions = { trustedAuthors: settings.trustedAuthors };
  const assetId = await resolveVerifyAsset(xbow, actionsLogger, settings);
  if (assetId) options.assetId = assetId;

  const result = await runVerifyFix(options, {
    xbow,
    github,
    logger: actionsLogger,
    context: repoContext(),
    identity: await tokenIdentity(github),
  });
  core.setOutput("requested", String(result.requested));
  core.setOutput("failed", String(result.failed));
  core.setOutput("findings", JSON.stringify(result.findings));
}
