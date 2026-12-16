/**
 * `assess`: find or create the asset, apply its config, wait for its checks, then
 * start an assessment. XBOW locks an asset's config and checks once it has an
 * ongoing or completed assessment.
 */

import { randomUUID } from "node:crypto";

import { findAssetByName, getAssetById } from "../core/asset-ref.js";
import { ActionError, errorMessage, XbowApiError } from "../core/errors.js";
import type { Logger } from "../core/logger.js";
import { sleep as realSleep, type XbowClient } from "../core/xbow/client.js";
import {
  type Assessment,
  type AssessmentListItem,
  type Asset,
  COMPLETED_ASSESSMENT_STATES,
  FINAL_ASSESSMENT_STATES,
  ONGOING_ASSESSMENT_STATES,
} from "../core/xbow/types.js";
import { type CredentialAction, planCredentials, resetsChecks } from "./credentials.js";
import type { AssessOptions } from "./options.js";
import { planAssetUpdate } from "./plan.js";
import {
  type ChecksEvaluation,
  evaluateChecks,
  formatChecks,
  formatDuration,
  pendingChecks,
} from "./preflight.js";
import {
  type ArchiveFn,
  documentationPathspecs,
  ensureUpload,
  gitArchive,
  gitHead,
  type HeadFn,
  rotateUploads,
  sourcePathspecs,
  uploadName,
  uploadNamePattern,
} from "./upload.js";

export interface AssessDeps {
  client: XbowClient;
  logger: Logger;
  archive?: ArchiveFn;
  head?: HeadFn;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  checksPollMs?: number;
  waitPollMs?: number;
}

export interface AssessResult {
  assetId: string;
  assetLocked: boolean;
  assessmentId?: string;
  assessmentStatus?: string;
  findingsCount?: number;
  skipped: boolean;
  configChanged: boolean;
  preflightStatus: "passed" | "failed" | "skipped";
  preflightChecks?: ChecksEvaluation["rows"];
}

type LockState =
  | { kind: "unlocked" }
  | { kind: "locked" }
  | { kind: "ongoing"; assessment: AssessmentListItem };

/** Run `assess`. Throws `PreflightFailed`, which carries the result, when the asset's checks fail. */
export async function runAssess(options: AssessOptions, deps: AssessDeps): Promise<AssessResult> {
  const { client, logger } = deps;
  const sleep = deps.sleep ?? realSleep;
  const now = deps.now ?? Date.now;

  let asset = await resolveAsset(options, deps);

  let assessments = await client.listAssessments(asset.id);
  let lock = lockState(assessments);
  if (lock.kind === "ongoing") {
    const ongoing = lock.assessment;
    switch (options.onExisting) {
      case "skip":
        logger.warning(
          `Assessment ${ongoing.id} is already ${ongoing.state} on this asset; not starting another.`,
        );
        return {
          assetId: asset.id,
          assetLocked: true,
          assessmentId: ongoing.id,
          assessmentStatus: ongoing.state,
          skipped: true,
          configChanged: false,
          preflightStatus: "skipped",
        };
      case "fail":
        throw new ActionError(
          `Assessment ${ongoing.id} is already ${ongoing.state} on this asset (on-existing: fail).`,
        );
      case "cancel":
        logger.info(`Cancelling assessment ${ongoing.id} (on-existing: cancel)`);
        await client.cancelAssessment(ongoing.id);
        await waitFor(
          async () => FINAL_ASSESSMENT_STATES.has((await client.getAssessment(ongoing.id)).state),
          {
            timeoutMs: 5 * 60_000,
            pollMs: 5_000,
            sleep,
            now,
            what: `assessment ${ongoing.id} to cancel`,
          },
        );
        assessments = await client.listAssessments(asset.id);
        lock = lockState(assessments);
        break;
    }
  }

  const uploads = options.start ? await prepareUploads(options, deps, assessments) : [];
  if (!options.start && (options.uploadSource || options.documentation.length > 0)) {
    logger.warning(
      "Not uploading the source or documentation: uploads only happen when the action starts an " +
        "assessment, and start is false. Set start: true to upload them and attach them to the assessment.",
    );
  }

  let configChanged = false;
  let checksReset = false;
  let locked = lock.kind === "locked";
  const credentials = await client.listCredentials(asset.id);
  let assetPlan = planAssetUpdate(asset, options.desired, {
    pruneBoundaryRules: options.pruneBoundaryRules,
  });
  let credPlan = planCredentials(credentials, options.credentials, {
    rotate: options.rotateCredentials,
    prune: options.pruneCredentials,
  });
  for (const d of credPlan.drift) {
    logger.warning(
      `${d} differ from the config; set \`rotateCredentials: true\` in the config file to update them.`,
    );
  }

  if (locked) {
    const lockedChanges = [
      ...assetPlan.changes,
      ...credPlan.actions.filter(resetsChecks).map((a) => `credential ${a.kind} (${a.name})`),
    ];
    if (lockedChanges.length > 0) {
      const message =
        `Asset ${asset.name} (${asset.id}) has a completed assessment, so XBOW no longer allows changing its ` +
        `config or re-running its checks. These changes can't be applied:\n${lockedChanges.map((c) => `  - ${c}`).join("\n")}`;
      switch (options.onLockedChange) {
        case "fail":
          throw new ActionError(
            `${message}\nSet \`onLockedChange: warn\` in the config file to assess with the current config, or \`new-asset\` to create a new asset.`,
          );
        case "warn":
          logger.warning(
            `${message}\nContinuing with the asset's current config (onLockedChange: warn).`,
          );
          credPlan = { ...credPlan, actions: credPlan.actions.filter((a) => !resetsChecks(a)) };
          await applyCredentials(client, logger, asset.id, credPlan.actions);
          break;
        case "new-asset": {
          logger.warning(`${message}\nCreating a new asset instead (onLockedChange: new-asset).`);
          asset = await createReplacementAsset(options, deps, asset);
          locked = false;
          configChanged = true;
          checksReset = true;
          const fresh = await client.listCredentials(asset.id);
          assetPlan = planAssetUpdate(asset, options.desired, {
            pruneBoundaryRules: options.pruneBoundaryRules,
          });
          credPlan = planCredentials(fresh, options.credentials, {
            rotate: true,
            prune: options.pruneCredentials,
          });
          break;
        }
      }
    } else {
      await applyCredentials(client, logger, asset.id, credPlan.actions);
    }
  }

  if (!locked) {
    if (assetPlan.changes.length > 0) {
      logger.info(`Updating asset config: ${assetPlan.changes.join(", ")}`);
      asset = await client.updateAsset(asset.id, assetPlan.update, { deferChecks: true });
      configChanged = true;
      checksReset = true;
    }
    if (credPlan.actions.length > 0) {
      await applyCredentials(client, logger, asset.id, credPlan.actions);
      configChanged = true;
      if (credPlan.actions.some(resetsChecks)) checksReset = true;
    }
    if (!configChanged) logger.info("Asset config is up to date");
  }

  const preflight = await runPreflight(options, deps, asset.id, { locked, checksReset });
  const base = { assetId: asset.id, assetLocked: locked, configChanged, skipped: false };
  if (preflight.status === "failed") {
    throw new PreflightFailed(
      preflight.evaluation,
      { ...base, preflightStatus: "failed", preflightChecks: preflight.evaluation.rows },
      preflight.waitedMs,
    );
  }
  const preflightFields =
    preflight.status === "skipped"
      ? { preflightStatus: preflight.status }
      : { preflightStatus: preflight.status, preflightChecks: preflight.evaluation.rows };
  if (!options.start) {
    logger.info("start: false, so no assessment was started");
    return { ...base, ...preflightFields };
  }

  const assessment = await startAssessment(
    options,
    deps,
    asset.id,
    uploads.map((u) => u.id),
  );
  logger.info(`Started assessment ${assessment.id} (${options.attackCredits} attack credits)`);

  const result: AssessResult = {
    ...base,
    ...preflightFields,
    assetLocked: true,
    assessmentId: assessment.id,
    assessmentStatus: assessment.state,
  };

  if (options.wait) {
    const final = await waitForAssessment(options, deps, assessment.id);
    result.assessmentStatus = final.state;
    if (FINAL_ASSESSMENT_STATES.has(final.state)) {
      result.findingsCount = await client.countFindings(asset.id, assessment.id);
    }
  }
  return result;
}

async function prepareUploads(
  options: AssessOptions,
  deps: AssessDeps,
  assessments: AssessmentListItem[],
): Promise<{ id: string; name: string; type: "source" | "documentation" }[]> {
  if (!options.uploadSource && options.documentation.length === 0) return [];
  const { client, logger } = deps;
  const uploadDeps = { client, logger, sleep: deps.sleep ?? realSleep };
  const archive = deps.archive ?? gitArchive;
  const sha = await (deps.head ?? gitHead)(options.workspace);
  let existing = await client.listResources(options.organizationId);

  const wanted: { type: "source" | "documentation"; pathspecs: string[] }[] = [];
  if (options.uploadSource) {
    wanted.push({
      type: "source",
      pathspecs: sourcePathspecs(options.sourcePath, options.sourceExclude),
    });
  }
  if (options.documentation.length > 0) {
    wanted.push({
      type: "documentation",
      pathspecs: documentationPathspecs(options.documentation),
    });
  }

  const uploads: { id: string; name: string; type: "source" | "documentation" }[] = [];
  for (const { type, pathspecs } of wanted) {
    const { resource, reused } = await ensureUpload(uploadDeps, {
      organizationId: options.organizationId,
      name: uploadName(options.repository, sha, type),
      type,
      existing,
      build: () =>
        archive({ cwd: options.workspace, pathspecs, maxBytes: options.maxUploadSizeBytes }),
    });
    uploads.push({ id: resource.id, name: resource.name, type });
    if (!reused) existing = [...existing, resource];
    const inFlight = await Promise.all(
      assessments
        .filter((a) => ONGOING_ASSESSMENT_STATES.has(a.state))
        .map((a) => client.getAssessment(a.id)),
    );
    await rotateUploads(uploadDeps, {
      organizationId: options.organizationId,
      pattern: uploadNamePattern(options.repository, type),
      type,
      keep: options.keepSourceUploads,
      current: [resource.id],
      inFlight,
      existing,
    });
  }
  return uploads;
}

/** The asset's checks failed or didn't finish in time, so no assessment was started. */
export class PreflightFailed extends ActionError {
  constructor(
    readonly evaluation: ChecksEvaluation,
    readonly result: AssessResult,
    waitedMs: number,
  ) {
    super(
      evaluation.verdict === "pending"
        ? `Asset checks didn't finish within ${formatDuration(waitedMs)} (preflightTimeout), so no ` +
            `assessment was started. Still running: ${pendingChecks(evaluation).join(", ")}.\n` +
            `${formatChecks(evaluation.rows)}\n` +
            "XBOW's checks can take longer than this, for example while the DNS boundary check " +
            "discovers the asset's domains. Increase `preflightTimeout` in the config file, or re-run once they finish " +
            "(with preflight: auto, finished checks aren't run again)."
        : `Asset checks failed, so no assessment was started:\n${formatChecks(evaluation.rows)}`,
    );
  }
}

async function resolveAsset(options: AssessOptions, deps: AssessDeps): Promise<Asset> {
  const { client, logger } = deps;
  if (options.assetId) return getAssetById(client, options.assetId);

  const name = options.assetName!;
  const match = await findAssetByName(client, logger, options.organizationId, name);
  if (match) return client.getAsset(match.id);
  if (!options.createIfMissing) {
    throw new ActionError(
      `No asset named \`${name}\` exists. Create it in the XBOW console, or set create-if-missing: true.`,
    );
  }
  return createAsset(options, deps, name);
}

const DEFAULT_SKU = "standard-sku";

async function createAsset(options: AssessOptions, deps: AssessDeps, name: string): Promise<Asset> {
  const { sku = DEFAULT_SKU, startUrl } = options.desired;
  if (!startUrl) {
    throw new ActionError(
      `Creating asset \`${name}\` needs start-url (as an input or \`startUrl\` in the config file).`,
    );
  }
  const asset = await deps.client.createAsset(options.organizationId, { name, sku });
  deps.logger.info(
    `Created asset \`${name}\` (${asset.id}). Pin it by setting \`asset\` to its ID.`,
  );
  return asset;
}

async function createReplacementAsset(
  options: AssessOptions,
  deps: AssessDeps,
  locked: Asset,
): Promise<Asset> {
  const base = (options.desired.name ?? locked.name).replace(/ #\d+$/, "");
  const names = new Set((await deps.client.listAssets(options.organizationId)).map((a) => a.name));
  let n = 2;
  while (names.has(`${base} #${n}`)) n++;
  const asset = await deps.client.createAsset(options.organizationId, {
    name: `${base} #${n}`,
    sku: options.desired.sku ?? locked.sku,
  });
  const carried: Asset = {
    ...locked,
    id: asset.id,
    name: asset.name,
    dnsBoundaryRules: locked.dnsBoundaryRules?.map((r) => ({ ...r, id: randomUUID() })) ?? null,
    httpBoundaryRules: locked.httpBoundaryRules?.map((r) => ({ ...r, id: randomUUID() })) ?? null,
  };
  const { update } = planAssetUpdate(
    carried,
    { ...options.desired, name: asset.name },
    {
      pruneBoundaryRules: options.pruneBoundaryRules,
    },
  );
  const updated = await deps.client.updateAsset(asset.id, update, { deferChecks: true });
  deps.logger.warning(
    `Created asset \`${updated.name}\` (${updated.id}). Pin it by setting \`asset\` to its ID.`,
  );
  return updated;
}

function lockState(assessments: AssessmentListItem[]): LockState {
  const ongoing = assessments.find((a) => ONGOING_ASSESSMENT_STATES.has(a.state));
  if (ongoing) return { kind: "ongoing", assessment: ongoing };
  return assessments.some((a) => COMPLETED_ASSESSMENT_STATES.has(a.state))
    ? { kind: "locked" }
    : { kind: "unlocked" };
}

async function applyCredentials(
  client: XbowClient,
  logger: Logger,
  assetId: string,
  actions: CredentialAction[],
): Promise<void> {
  for (const action of actions) {
    switch (action.kind) {
      case "create":
        await client.createCredential(assetId, action.body);
        logger.info(`Created credential \`${action.name}\``);
        break;
      case "rotate":
        await client.updateCredential(action.id, action.body);
        logger.info(`Updated credential \`${action.name}\` (rotateCredentials)`);
        break;
      case "describe":
        await client.updateCredential(action.id, action.body);
        logger.info(`Updated description of credential \`${action.name}\``);
        break;
      case "delete":
        await client.deleteCredential(action.id);
        logger.info(`Deleted credential \`${action.name}\` (pruneCredentials)`);
        break;
    }
  }
}

async function runPreflight(
  options: AssessOptions,
  deps: AssessDeps,
  assetId: string,
  state: { locked: boolean; checksReset: boolean },
): Promise<
  | { status: "skipped" }
  | { status: "passed" | "failed"; evaluation: ChecksEvaluation; waitedMs: number }
> {
  const { client, logger } = deps;
  if (options.preflight === "never") {
    if (state.checksReset) {
      logger.warning(
        "Asset changes reset its checks and preflight is never; XBOW will refuse to start until checks pass.",
      );
    }
    return { status: "skipped" };
  }

  let evaluation = evaluateChecks(await client.getAsset(assetId));
  let waitedMs = 0;
  if (state.locked) {
    if (options.preflight === "always") {
      logger.info(
        "This asset has a completed assessment, so its checks can't be re-run; using the existing results.",
      );
    }
  } else if (options.preflight === "always" || state.checksReset || evaluation.verdict !== "pass") {
    logger.info("Running asset checks");
    await client.runChecks(assetId);
    const sleep = deps.sleep ?? realSleep;
    const now = deps.now ?? Date.now;
    const started = now();
    const deadline = started + options.preflightTimeoutMs;
    let lastStates = new Map<string, string>();
    let lastHeartbeat = started;
    logger.info(`Waiting up to ${formatDuration(options.preflightTimeoutMs)} for asset checks`);
    for (;;) {
      await sleep(deps.checksPollMs ?? 5_000);
      evaluation = evaluateChecks(await client.getAsset(assetId));
      const elapsed = now() - started;
      const changed = evaluation.rows.filter((r) => lastStates.get(r.name) !== r.state);
      if (changed.length > 0) {
        logger.info(
          `[${formatDuration(elapsed)}] ${changed.map((r) => `${r.name}: ${r.state}`).join(", ")}`,
        );
        lastHeartbeat = now();
      } else if (now() - lastHeartbeat >= 60_000) {
        logger.info(
          `[${formatDuration(elapsed)}] still waiting for ${pendingChecks(evaluation).join(", ")}`,
        );
        lastHeartbeat = now();
      }
      lastStates = new Map(evaluation.rows.map((r) => [r.name, r.state]));
      waitedMs = elapsed;
      if (evaluation.verdict !== "pending" || now() >= deadline) break;
    }
  }

  logger.info(`Asset checks:\n${formatChecks(evaluation.rows)}`);
  return { status: evaluation.verdict === "pass" ? "passed" : "failed", evaluation, waitedMs };
}

async function startAssessment(
  options: AssessOptions,
  deps: AssessDeps,
  assetId: string,
  resourceIds: string[],
): Promise<Assessment> {
  const { client, logger } = deps;
  const body = {
    attackCredits: options.attackCredits,
    impactDemonstration: options.impactDemonstration,
    resourceIds,
  };
  const startedAt = (deps.now ?? Date.now)();
  for (let attempt = 1; ; attempt++) {
    try {
      return await client.createAssessment(assetId, body);
    } catch (error) {
      if (error instanceof XbowApiError && error.code === "ERR_QUOTA_EXHAUSTED") {
        throw new ActionError(
          `XBOW refused to start the assessment: the organization is out of attack credits. ${error.message}`,
        );
      }
      if (error instanceof XbowApiError && error.status < 500 && error.status !== 429) throw error;
      if (attempt > 1) throw error;
      logger.warning(
        `Starting the assessment failed (${errorMessage(error)}); checking whether it started anyway.`,
      );
      const adopted = (await client.listAssessments(assetId)).find(
        (a) =>
          ONGOING_ASSESSMENT_STATES.has(a.state) && Date.parse(a.createdAt) >= startedAt - 60_000,
      );
      if (adopted) {
        logger.info(`Assessment ${adopted.id} did start; using it.`);
        return client.getAssessment(adopted.id);
      }
    }
  }
}

async function waitForAssessment(
  options: AssessOptions,
  deps: AssessDeps,
  assessmentId: string,
): Promise<Assessment> {
  const sleep = deps.sleep ?? realSleep;
  const now = deps.now ?? Date.now;
  const deadline = now() + options.waitTimeoutMs;
  for (;;) {
    const current = await deps.client.getAssessment(assessmentId);
    if (FINAL_ASSESSMENT_STATES.has(current.state)) {
      deps.logger.info(`Assessment ${assessmentId} finished: ${current.state}`);
      return current;
    }
    if (now() >= deadline) {
      deps.logger.warning(
        `Stopped waiting after ${Math.round(options.waitTimeoutMs / 60_000)} min; assessment ${assessmentId} is still ${current.state}.`,
      );
      return current;
    }
    await sleep(deps.waitPollMs ?? 60_000);
  }
}

async function waitFor(
  done: () => Promise<boolean>,
  o: {
    timeoutMs: number;
    pollMs: number;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
    what: string;
  },
): Promise<void> {
  const deadline = o.now() + o.timeoutMs;
  while (!(await done())) {
    if (o.now() >= deadline) throw new ActionError(`Timed out waiting for ${o.what}.`);
    await o.sleep(o.pollMs);
  }
}
