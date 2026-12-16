/**
 * Loads `.xbow/config.yml` or the `config` input, substitutes `${ENV}` values,
 * validates it and resolves the settings for one asset.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import { parse as parseYaml, YAMLParseError } from "yaml";
import type { z } from "zod";

import { ActionError } from "../errors.js";
import type { Logger } from "../logger.js";
import {
  type AssessmentSettings,
  type AssetConfigV1,
  ConfigV1,
  type FindingsSettings,
  type RepositorySettings,
  LATEST_CONFIG_VERSION,
  TEMPLATE_KEYS,
} from "./schema.js";

export const DEFAULT_CONFIG_PATHS = [".xbow/config.yml", ".xbow/config.yaml"] as const;

export type ConfigSource =
  | { kind: "none"; reason: "disabled" | "not-found" }
  | { kind: "file"; path: string; text: string }
  | { kind: "inline"; text: string };

export interface LoadedConfig {
  source: ConfigSource;
  config: ConfigV1 | undefined;
}

/** Work out where config comes from, given the raw `config` input. */
export function resolveConfigSource(input: string, workspace: string): ConfigSource {
  const value = input.trim();
  if (value === "none" || value === "false") return { kind: "none", reason: "disabled" };

  if (value === "") {
    const found = DEFAULT_CONFIG_PATHS.filter((p) => existsSync(path.join(workspace, p)));
    if (found.length > 1) {
      throw new ActionError(
        `Both ${found.join(" and ")} exist. Keep one, or point the \`config\` input at the one to use.`,
      );
    }
    const [only] = found;
    if (!only) return { kind: "none", reason: "not-found" };
    const file = safePath(workspace, only);
    return { kind: "file", path: only, text: readFileSync(file, "utf8") };
  }

  const isPath = !value.includes("\n") && /\.ya?ml$/i.test(value);
  if (!isPath) return { kind: "inline", text: input };

  const file = safePath(workspace, value);
  if (!existsSync(file)) {
    throw new ActionError(`Config file \`${value}\` (from the \`config\` input) does not exist.`);
  }
  return { kind: "file", path: value, text: readFileSync(file, "utf8") };
}

function safePath(workspace: string, relative: string): string {
  if (path.isAbsolute(relative)) {
    throw new ActionError(`Config path \`${relative}\` must be relative to the repository root.`);
  }
  const root = realpathSync(workspace);
  const candidate = path.resolve(root, relative);
  const real = existsSync(candidate) ? realpathSync(candidate) : candidate;
  const rel = path.relative(root, real);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new ActionError(`Config path \`${relative}\` resolves outside the repository.`);
  }
  return real;
}

export interface LoadOptions {
  input: string;
  workspace: string;
  env: Record<string, string | undefined>;
  logger: Logger;
}

/** Load and validate the config, or return no config when there is none. */
export function loadConfig(options: LoadOptions): LoadedConfig {
  const source = resolveConfigSource(options.input, options.workspace);
  if (source.kind === "none") {
    options.logger.info(
      source.reason === "disabled"
        ? "Config file loading is turned off (config: none)"
        : "No config file found, using inputs only",
    );
    return { source, config: undefined };
  }
  const label = source.kind === "file" ? source.path : "the inline `config` input";
  const config = parseConfig(source.text, label, options.env, options.logger);
  options.logger.info(
    source.kind === "file"
      ? `Loaded config from ${source.path}`
      : "Loaded config from the `config` input",
  );
  return { source, config };
}

/** Parse and validate config text. Throws `ActionError` for invalid YAML, an API key or an unsupported version. */
export function parseConfig(
  text: string,
  label: string,
  env: Record<string, string | undefined>,
  logger: Logger,
): ConfigV1 {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    const detail = error instanceof YAMLParseError ? error.message : String(error);
    throw new ActionError(`${label} is not valid YAML: ${detail}`);
  }
  if (!isRecord(raw)) throw new ActionError(`${label} must be a YAML mapping (key: value pairs).`);

  for (const key of ["apiKey", "api-key", "api_key"]) {
    if (key in raw) {
      throw new ActionError(
        `${label} contains \`${key}\`. The XBOW API key is only accepted as the \`api-key\` input (from a secret).`,
      );
    }
  }

  const version = raw["version"];
  if (version === undefined) {
    throw new ActionError(`${label} is missing \`version\`. Add \`version: 1\` as the first line.`);
  }
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new ActionError(
      `${label} has an invalid \`version\` (${JSON.stringify(version)}); expected \`version: 1\`.`,
    );
  }
  if (version > LATEST_CONFIG_VERSION) {
    throw new ActionError(
      `${label} uses config version ${version}, but this release of xbow-actions only supports up to ` +
        `${LATEST_CONFIG_VERSION}. Upgrade the action.`,
    );
  }

  const substituted = substituteEnv(raw, env, logger, []);
  const result = ConfigV1.safeParse(substituted);
  if (!result.success) throw new ActionError(`${label} is invalid:\n${formatIssues(result.error)}`);
  return result.data;
}

/**
 * Replace `${NAME}` with `env.NAME` in every string except template fields, and
 * mask the values. `$${...}` gives a literal `${...}`.
 */
export function substituteEnv(
  value: unknown,
  env: Record<string, string | undefined>,
  logger: Logger,
  at: (string | number)[],
): unknown {
  if (typeof value === "string") {
    const key = at[at.length - 1];
    if (typeof key === "string" && TEMPLATE_KEYS.has(key)) return value;
    return value.replace(/\$(\$?)\{([^}]*)\}/g, (match, escaped: string, name: string) => {
      if (escaped) return match.slice(1);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        throw new ActionError(
          `Invalid variable \`${match}\` at ${formatPath(at)}; use \`\${NAME}\`.`,
        );
      }
      const resolved = env[name];
      if (resolved === undefined || resolved === "") {
        throw new ActionError(
          `Environment variable ${name} (used at ${formatPath(at)}) is not set. Map it in the step's \`env:\`, ` +
            `e.g. \`${name}: \${{ secrets.${name} }}\`.`,
        );
      }
      logger.mask(resolved);
      return resolved;
    });
  }
  if (Array.isArray(value)) return value.map((v, i) => substituteEnv(v, env, logger, [...at, i]));
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, substituteEnv(v, env, logger, [...at, k])]),
    );
  }
  return value;
}

export interface ResolvedAssetConfig {
  key: string | undefined;
  asset: AssetConfigV1;
  assessment: AssessmentSettings;
  findings: FindingsSettings;
  repository: RepositorySettings;
}

const SHARED_FLAGS = [
  "preflight",
  "preflightTimeout",
  "onLockedChange",
  "pruneBoundaryRules",
  "pruneCredentials",
  "rotateCredentials",
] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when `value` has the 8-4-4-4-12 hex form XBOW uses for IDs. */
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** The `asset` input, read as a key under `assets:`, an XBOW asset ID or an asset name. */
export interface AssetInput {
  key?: string;
  id?: string;
  name?: string;
}

/**
 * Read the `asset` input. A UUID is an asset ID, a key under `assets:` selects that
 * entry, and anything else is an asset name. An ID or name also selects the entry
 * with the same key, `id` or `name`.
 */
export function parseAssetInput(
  config: ConfigV1 | undefined,
  value: string | undefined,
): AssetInput {
  if (!value) return {};
  const assets = config?.assets ?? {};
  const keys = Object.keys(assets);
  if (isUuid(value)) {
    const id = value.toLowerCase();
    const key =
      keys.find((k) => k.toLowerCase() === id) ??
      keys.find((k) => assets[k]?.id?.toLowerCase() === id);
    return key ? { key, id } : { id };
  }
  if (value in assets) return { key: value };
  const key = keys.find((k) => assets[k]?.name === value);
  return key ? { key, name: value } : { name: value };
}

/**
 * Pick the top-level `asset`, the `assets` entry the input selects, or the only
 * entry, merge the top-level defaults into it, and apply the input's ID or name.
 * Throws `ActionError` when several entries exist and the input selects none, or
 * when the input doesn't match the `id` or `name` of the only entry it falls back to.
 */
export function selectAsset(
  config: ConfigV1 | undefined,
  input: AssetInput = {},
): ResolvedAssetConfig {
  const assets = config?.assets ?? {};
  const keys = Object.keys(assets);
  let selected = input.key;
  if (!selected && !config?.asset && keys.length > 0) {
    if (keys.length > 1) {
      const given = input.id ?? input.name;
      throw new ActionError(
        given
          ? `\`asset\` (${given}) doesn't match a key, \`id\` or \`name\` under \`assets:\` in the ` +
              `config file. Known assets: ${keys.join(", ")}.`
          : `The config file defines several assets (${keys.join(", ")}); set \`asset\` to one of them.`,
      );
    }
    selected = keys[0];
  }

  const asset: AssetConfigV1 = config?.asset ?? (selected ? (assets[selected] ?? {}) : {});
  const merged: AssetConfigV1 = { ...asset };
  for (const k of SHARED_FLAGS) {
    const v = asset[k] ?? config?.[k];
    if (v !== undefined) (merged as Record<string, unknown>)[k] = v;
  }
  const given = input.id ?? input.name;
  if (given && !input.key && (asset.id || asset.name)) {
    const sameId = input.id !== undefined && asset.id?.toLowerCase() === input.id;
    const sameName = input.name !== undefined && asset.name === input.name;
    if (!sameId && !sameName) {
      const own = [asset.id && `id ${asset.id}`, asset.name && `name ${asset.name}`]
        .filter(Boolean)
        .join(", ");
      throw new ActionError(
        `\`asset\` (${given}) doesn't match the config file's asset (${own}). ` +
          "Change `asset`, or update `id` or `name` in the config file.",
      );
    }
  }
  if (input.id) merged.id = input.id;
  if (input.name) merged.name = input.name;

  return {
    key: selected,
    asset: merged,
    assessment: { ...config?.assessment, ...asset.assessment },
    findings: { ...config?.findings, ...asset.findings },
    repository: { ...config?.repository, ...asset.repository },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatPath(at: (string | number)[]): string {
  return at.length
    ? at
        .map((p) => (typeof p === "number" ? `[${p}]` : p))
        .join(".")
        .replace(/\.\[/g, "[")
    : "(root)";
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 10)
    .map((issue) => `  - ${formatPath(issue.path as (string | number)[])}: ${issue.message}`)
    .join("\n");
}
