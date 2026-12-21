/** Resolves the `findings` options from action inputs and the config file. */
import { resolveBaseUrl } from "../core/base-url.js";
import type { ResolvedAssetConfig } from "../core/config/load.js";
import type { ConfigV1 } from "../core/config/schema.js";
import { ActionError } from "../core/errors.js";
import type { Inputs } from "../core/inputs.js";
import { assetNameFromUrl, parseStartUrl } from "../core/start-url.js";
import { type Severity, SEVERITIES } from "../core/xbow/types.js";
import { DEFAULT_TITLE_TEMPLATE, validateTemplate } from "./render.js";

export const AGENTS = ["copilot", "claude", "codex"] as const;
export type Agent = (typeof AGENTS)[number];

const NEW_ISSUE_STATES = ["untriaged", "open", "confirmed"] as const;

export interface FindingsOptions {
  apiKey: string;
  baseUrl: string;
  organizationId: string;
  assetId?: string;
  assetName?: string;
  githubToken: string;
  createIssues: boolean;
  agentToken?: string;
  assessmentId?: string;
  minSeverity: Severity;
  states: string[];
  labels: string[];
  humans: string[];
  agent?: Agent;
  allowPublic: boolean;
  maxIssuesPerRun: number;
  trustedAuthors: string[];
  titleTemplate: string;
  bodyTemplate?: string;
}

export interface ResolveFindingsContext {
  inputs: Inputs;
  config: ConfigV1 | undefined;
  selected: ResolvedAssetConfig;
}

export function resolveFindingsOptions({
  inputs,
  config,
  selected,
}: ResolveFindingsContext): FindingsOptions {
  const asset = selected.asset;
  const settings = selected.findings;

  const organizationId = inputs.string("org-id") ?? config?.organizationId;
  if (!organizationId)
    throw new ActionError(
      "Input `org-id` is required (or set `organizationId` in the config file).",
    );

  const startUrl = parseStartUrl(inputs.raw("start-url"))?.startUrl ?? asset.startUrl;
  const assetId = asset.id;
  const assetName = asset.name ?? (startUrl ? assetNameFromUrl(startUrl) : undefined);
  if (!assetId && !assetName) {
    throw new ActionError(
      "Set `asset` or `start-url` (or the same in the config file) to pick an asset.",
    );
  }

  const states = list(inputs.string("states")) ?? settings.states ?? ["open", "confirmed"];
  for (const state of states) {
    if (!(NEW_ISSUE_STATES as readonly string[]).includes(state)) {
      throw new ActionError(
        `\`states\` can only include ${NEW_ISSUE_STATES.join(", ")} (got \`${state}\`).`,
      );
    }
  }

  const assignees = (list(inputs.string("assignees")) ?? settings.assignees ?? []).map((a) =>
    a.replace(/^@/, ""),
  );
  const agents = assignees.filter((a): a is Agent =>
    (AGENTS as readonly string[]).includes(a.toLowerCase()),
  );
  if (agents.length > 1) {
    throw new ActionError(
      `\`assignees\` can include at most one coding agent (got ${agents.join(", ")}).`,
    );
  }
  const createIssues = inputs.boolean("create-issues") ?? settings.createIssues ?? true;
  const agentToken = inputs.string("agent-token");
  if (createIssues && agents.length === 1 && !agentToken) {
    throw new ActionError(
      `Assigning \`${agents[0]}\` needs \`agent-token\`: a user PAT with issues and pull requests write access. ` +
        "GITHUB_TOKEN and GitHub App tokens can't assign coding agents.",
    );
  }

  const titleTemplate = settings.titleTemplate ?? DEFAULT_TITLE_TEMPLATE;
  validateTemplate(titleTemplate, "findings.titleTemplate");
  if (settings.bodyTemplate) validateTemplate(settings.bodyTemplate, "findings.bodyTemplate");

  const options: FindingsOptions = {
    apiKey: inputs.required("api-key"),
    baseUrl: resolveBaseUrl(inputs, config),
    organizationId,
    githubToken: inputs.required("github-token"),
    createIssues,
    minSeverity: inputs.oneOf("min-severity", SEVERITIES) ?? settings.minSeverity ?? "medium",
    states,
    labels: list(inputs.string("labels")) ?? settings.labels ?? [],
    humans: assignees.filter((a) => !(AGENTS as readonly string[]).includes(a.toLowerCase())),
    allowPublic: inputs.boolean("allow-public") ?? false,
    maxIssuesPerRun:
      inputs.integer("max-issues-per-run", { min: 0 }) ?? settings.maxIssuesPerRun ?? 20,
    trustedAuthors: list(inputs.string("trusted-authors")) ?? settings.trustedAuthors ?? [],
    titleTemplate,
  };
  if (assetId) options.assetId = assetId;
  if (assetName) options.assetName = assetName;
  if (agents[0]) options.agent = agents[0].toLowerCase() as Agent;
  if (agentToken) options.agentToken = agentToken;
  const assessmentId = inputs.string("assessment-id");
  if (assessmentId) options.assessmentId = assessmentId;
  if (settings.bodyTemplate) options.bodyTemplate = settings.bodyTemplate;
  return options;
}

/** Comma- or newline-separated list; undefined when empty. */
export function list(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const items = value
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : undefined;
}
