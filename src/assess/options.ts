/**
 * Resolves the `assess` options. Inputs override the asset's config, which
 * overrides the top-level config and the built-in defaults.
 */
import { resolveBaseUrl } from "../core/base-url.js";
import type { ResolvedAssetConfig } from "../core/config/load.js";
import type { ConfigV1, CredentialConfig } from "../core/config/schema.js";
import { ActionError } from "../core/errors.js";
import type { Inputs } from "../core/inputs.js";
import { assetNameFromUrl, parseStartUrl } from "../core/start-url.js";
import type { ApprovedTimeWindows, HeaderDomains, Headers } from "../core/xbow/types.js";
import { type DeclaredDnsRule, type DeclaredHttpRule, dedupeDeclared } from "./rules.js";

export type Preflight = "auto" | "always" | "never";
export type OnExisting = "skip" | "fail" | "cancel";
export type OnLockedChange = "fail" | "warn" | "new-asset";
export type ImpactDemonstration = "off" | "moderate" | "deep";

export interface DesiredAssetConfig {
  name?: string;
  sku?: string;
  startUrl?: string;
  maxRequestsPerSecond?: number;
  headers?: Headers;
  customHeaderDomains?: HeaderDomains;
  authorizationHeaderDomains?: HeaderDomains;
  approvedTimeWindows?: ApprovedTimeWindows;
  dnsRules: DeclaredDnsRule[];
  httpRules: DeclaredHttpRule[];
}

export interface AssessOptions {
  apiKey: string;
  baseUrl: string;
  organizationId: string;
  assetId?: string;
  assetName?: string;
  createIfMissing: boolean;
  desired: DesiredAssetConfig;
  credentials?: CredentialConfig[];
  pruneBoundaryRules: boolean;
  pruneCredentials: boolean;
  rotateCredentials: boolean;
  onLockedChange: OnLockedChange;
  preflight: Preflight;
  preflightTimeoutMs: number;
  start: boolean;
  onExisting: OnExisting;
  attackCredits: number;
  impactDemonstration: ImpactDemonstration;
  uploadSource: boolean;
  documentation: string[];
  sourcePath?: string;
  sourceExclude: string[];
  maxUploadSizeBytes: number;
  keepSourceUploads: number;
  wait: boolean;
  waitTimeoutMs: number;
  repository: string;
  workspace: string;
}

const MINUTE = 60_000;

export interface ResolveContext {
  inputs: Inputs;
  config: ConfigV1 | undefined;
  selected: ResolvedAssetConfig;
  repository: string;
  workspace: string;
}

/**
 * Resolve the `assess` options. Fields of `desired` left `undefined` keep the
 * asset's current value.
 */
export function resolveAssessOptions({
  inputs,
  config,
  selected,
  repository,
  workspace,
}: ResolveContext): AssessOptions {
  const asset = selected.asset;
  const assessment = selected.assessment;
  const repoSettings = selected.repository;

  const startInput = parseStartUrl(inputs.raw("start-url"));
  const startUrl = startInput?.startUrl ?? asset.startUrl;

  const dnsRules = dedupeDeclared<DeclaredDnsRule>(
    [
      ...(asset.dnsBoundaryRules ?? []).map((r, i) => ({
        type: "glob" as const,
        filter: r.filter,
        action: r.action,
        ...(r.includeSubdomains === undefined ? {} : { includeSubdomains: r.includeSubdomains }),
        source: `config dnsBoundaryRules[${i}]`,
      })),
      ...(startInput?.extraHosts ?? []).map((host) => ({
        type: "glob" as const,
        filter: host,
        action: "allow-attack" as const,
        includeSubdomains: false,
        source: "the start-url input",
      })),
    ],
    "DNS",
  );
  const httpRules = dedupeDeclared<DeclaredHttpRule>(
    (asset.httpBoundaryRules ?? []).map((r, i) => ({
      type: r.type ?? "prefix",
      filter: r.filter,
      action: r.action,
      ...(r.includeSubdomains === undefined ? {} : { includeSubdomains: r.includeSubdomains }),
      source: `config httpBoundaryRules[${i}]`,
    })),
    "HTTP",
  );

  const explicitName = asset.name;
  const assetId = asset.id;
  const assetName = explicitName ?? (startUrl ? assetNameFromUrl(startUrl) : undefined);
  if (!assetId && !assetName) {
    throw new ActionError(
      "Set `asset` or `start-url` (or the same in the config file) to pick an asset.",
    );
  }

  const uploadSource = inputs.boolean("repository-upload") ?? repoSettings.upload;
  if (uploadSource === undefined) {
    throw new ActionError(
      "Set `repository-upload` to true or false (or `repository.upload` in the config file).",
    );
  }

  const organizationId = inputs.string("org-id") ?? config?.organizationId;
  if (!organizationId)
    throw new ActionError(
      "Input `org-id` is required (or set `organizationId` in the config file).",
    );

  const sku = inputs.string("sku") ?? asset.sku;
  const desired: DesiredAssetConfig = { dnsRules, httpRules };
  if (explicitName) desired.name = explicitName;
  if (sku) desired.sku = sku;
  if (startUrl) desired.startUrl = startUrl;
  if (asset.maxRequestsPerSecond !== undefined)
    desired.maxRequestsPerSecond = asset.maxRequestsPerSecond;
  if (asset.headers) desired.headers = asset.headers;
  if (asset.customHeaderDomains) desired.customHeaderDomains = asset.customHeaderDomains;
  if (asset.authorizationHeaderDomains)
    desired.authorizationHeaderDomains = asset.authorizationHeaderDomains;
  if (asset.approvedTimeWindows) desired.approvedTimeWindows = asset.approvedTimeWindows;

  const options: AssessOptions = {
    apiKey: inputs.required("api-key"),
    baseUrl: resolveBaseUrl(inputs, config),
    organizationId,
    createIfMissing: inputs.boolean("create-if-missing") ?? false,
    desired,
    pruneBoundaryRules: asset.pruneBoundaryRules ?? false,
    pruneCredentials: asset.pruneCredentials ?? false,
    rotateCredentials: asset.rotateCredentials ?? false,
    onLockedChange: asset.onLockedChange ?? "fail",
    preflight:
      inputs.oneOf("preflight", ["auto", "always", "never"]) ?? asset.preflight ?? "always",
    preflightTimeoutMs: (asset.preflightTimeout ?? 20) * MINUTE,
    start: inputs.boolean("start") ?? true,
    onExisting:
      inputs.oneOf("on-existing", ["skip", "fail", "cancel"]) ?? assessment.onExisting ?? "skip",
    attackCredits: inputs.integer("attack-credits", { min: 1 }) ?? assessment.attackCredits ?? 120,
    impactDemonstration:
      inputs.oneOf("impact-demonstration", ["off", "moderate", "deep"]) ??
      assessment.impactDemonstration ??
      "off",
    uploadSource,
    documentation: assessment.documentation ?? [],
    sourceExclude: repoSettings.exclude ?? [],
    maxUploadSizeBytes: (repoSettings.maxSizeMb ?? 500) * 1024 * 1024,
    keepSourceUploads: inputs.integer("repositories-keep", { min: 0 }) ?? repoSettings.keep ?? 1,
    wait: inputs.boolean("wait") ?? assessment.wait ?? false,
    waitTimeoutMs: (assessment.waitTimeout ?? 60) * MINUTE,
    repository,
    workspace,
  };
  const sourcePath = normaliseSourcePath(inputs.string("repository-path") ?? repoSettings.path);
  if (sourcePath) options.sourcePath = sourcePath;
  if (assetId) options.assetId = assetId;
  if (assetName) options.assetName = assetName;
  if (asset.credentials) options.credentials = asset.credentials;
  return options;
}

/**
 * Normalise `repository-path` to a repository-relative folder. Returns
 * `undefined` for the whole repository and throws `ActionError` for absolute
 * paths or `..`.
 */
export function normaliseSourcePath(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const path = value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/\/+$/, "");
  if (path === "" || path === ".") return undefined;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.split("/").includes("..")) {
    throw new ActionError(
      `repository-path \`${value}\` must be a folder inside the repository, e.g. \`services/api\`.`,
    );
  }
  return path;
}
