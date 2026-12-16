/** GitHub Actions entry point for `assess`, run through `src/index.ts`. */
import * as core from "@actions/core";

import { loadConfig, parseAssetInput, selectAsset } from "../core/config/load.js";
import { actionsInputs, Inputs } from "../core/inputs.js";
import { actionsLogger, maskSecret } from "../core/logger.js";
import { XbowClient } from "../core/xbow/client.js";
import { resolveAssessOptions } from "./options.js";
import { type AssessResult, PreflightFailed, runAssess } from "./run.js";

/** Run `assess` and set its outputs, including after a failed preflight. */
export async function main(): Promise<void> {
  const inputs = new Inputs(actionsInputs);
  const apiKey = inputs.required("api-key");
  maskSecret(apiKey);

  const workspace = process.env["GITHUB_WORKSPACE"] ?? process.cwd();
  const { config } = loadConfig({
    input: inputs.raw("config"),
    workspace,
    env: process.env,
    logger: actionsLogger,
  });
  const selected = selectAsset(config, parseAssetInput(config, inputs.string("asset")));
  const options = resolveAssessOptions({
    inputs,
    config,
    selected,
    repository: process.env["GITHUB_REPOSITORY"] ?? "local",
    workspace,
  });

  const client = new XbowClient({
    apiKey,
    baseUrl: options.baseUrl,
    action: "assess",
    logger: actionsLogger,
  });
  try {
    setOutputs(await runAssess(options, { client, logger: actionsLogger }));
  } catch (error) {
    if (error instanceof PreflightFailed) setOutputs(error.result);
    throw error;
  }
}

function setOutputs(result: AssessResult): void {
  core.setOutput("asset-id", result.assetId);
  core.setOutput("asset-locked", String(result.assetLocked));
  core.setOutput("assessment-id", result.assessmentId ?? "");
  core.setOutput("assessment-status", result.assessmentStatus ?? "");
  core.setOutput(
    "findings-count",
    result.findingsCount === undefined ? "" : String(result.findingsCount),
  );
  core.setOutput("skipped", String(result.skipped));
  core.setOutput("config-changed", String(result.configChanged));
  core.setOutput("preflight-status", result.preflightStatus);
  core.setOutput(
    "preflight-checks",
    result.preflightChecks ? JSON.stringify(result.preflightChecks) : "",
  );
}
