/**
 * The `.xbow/config.yml` schema, version 1. Version 1 only gains optional fields
 * that keep current behaviour; anything else needs `version: 2` and a migration
 * in `load.ts`. Unknown keys are errors.
 */
import { z } from "zod";

const Severity = z.enum(["critical", "high", "medium", "low", "informational"]);
const FindingState = z.enum(["untriaged", "open", "confirmed", "invalid", "fixed"]);
const OnLockedChange = z.enum(["fail", "warn", "new-asset"]);
const Preflight = z.enum(["auto", "always", "never"]);
const OnExisting = z.enum(["skip", "fail", "cancel"]);
const ImpactDemonstration = z.enum(["off", "moderate", "deep"]);
const HeaderDomains = z.enum(["attackable", "all"]);
const Minutes = z.number().positive().max(360);

export const AssessmentSettingsV1 = z.strictObject({
  attackCredits: z.number().int().positive().optional(),
  impactDemonstration: ImpactDemonstration.optional(),
  onExisting: OnExisting.optional(),
  documentation: z.array(z.string()).optional(),
  wait: z.boolean().optional(),
  waitTimeout: Minutes.optional(),
});

export const RepositorySettingsV1 = z.strictObject({
  upload: z.boolean().optional(),
  path: z.string().min(1).optional(),
  exclude: z.array(z.string()).optional(),
  keep: z.number().int().min(0).optional(),
  maxSizeMb: z.number().positive().optional(),
});

export const FindingsSettingsV1 = z.strictObject({
  createIssues: z.boolean().optional(),
  minSeverity: Severity.optional(),
  states: z.array(FindingState).optional(),
  labels: z.array(z.string()).optional(),
  assignees: z.array(z.string()).optional(),
  maxIssuesPerRun: z.number().int().min(0).optional(),
  trustedAuthors: z.array(z.string()).optional(),
  titleTemplate: z.string().optional(),
  bodyTemplate: z.string().optional(),
});

const SharedSettingsV1 = {
  preflight: Preflight.optional(),
  preflightTimeout: Minutes.optional(),
  onLockedChange: OnLockedChange.optional(),
  pruneBoundaryRules: z.boolean().optional(),
  pruneCredentials: z.boolean().optional(),
  rotateCredentials: z.boolean().optional(),
  assessment: AssessmentSettingsV1.optional(),
  repository: RepositorySettingsV1.optional(),
  findings: FindingsSettingsV1.optional(),
};

export const DnsRuleV1 = z.strictObject({
  filter: z.string().min(1),
  action: z.enum(["allow-attack", "allow-visit", "deny"]),
  type: z.literal("glob").optional(),
  includeSubdomains: z.boolean().optional(),
});

export const HttpRuleV1 = z.strictObject({
  filter: z.string().min(1),
  action: z.enum(["allow-attack", "allow-auth", "allow-visit", "deny"]),
  type: z.enum(["exact", "prefix", "contains", "glob", "regexp"]).optional(),
  includeSubdomains: z.boolean().optional(),
});

export const CredentialV1 = z.strictObject({
  name: z.string().min(1),
  type: z.literal("username-password"),
  username: z.string().min(1),
  password: z.string().min(1),
  emailAddress: z.string().optional(),
  authenticatorUri: z.string().startsWith("otpauth://").optional(),
  description: z.string().optional(),
});

export const AssetV1 = z.strictObject({
  id: z.string().optional(),
  name: z.string().min(1).optional(),
  sku: z.string().min(1).optional(),
  startUrl: z.url({ protocol: /^https?$/ }).optional(),
  maxRequestsPerSecond: z.number().int().positive().max(100_000).optional(),
  headers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
  customHeaderDomains: HeaderDomains.optional(),
  authorizationHeaderDomains: HeaderDomains.optional(),
  dnsBoundaryRules: z.array(DnsRuleV1).optional(),
  httpBoundaryRules: z.array(HttpRuleV1).optional(),
  approvedTimeWindows: z
    .strictObject({
      tz: z.string().min(1),
      entries: z.array(
        z.strictObject({
          startWeekday: z.number().int().min(1).max(7),
          startTime: z.string().regex(/^\d{2}:\d{2}$/),
          endWeekday: z.number().int().min(1).max(7),
          endTime: z.string().regex(/^\d{2}:\d{2}$/),
        }),
      ),
    })
    .optional(),
  credentials: z.array(CredentialV1).optional(),
  ...SharedSettingsV1,
});

export const ConfigV1 = z
  .strictObject({
    version: z.literal(1),
    organizationId: z.string().min(1).optional(),
    baseUrl: z.url({ protocol: /^https$/ }).optional(),
    asset: AssetV1.optional(),
    assets: z.record(z.string().min(1), AssetV1).optional(),
    ...SharedSettingsV1,
  })
  .superRefine((config, ctx) => {
    if (config.asset && config.assets) {
      ctx.addIssue({
        code: "custom",
        path: ["asset"],
        message: "use either `asset` (one asset) or `assets` (several), not both",
      });
    }
  });

export type ConfigV1 = z.infer<typeof ConfigV1>;
export type AssetConfigV1 = z.infer<typeof AssetV1>;
export type AssessmentSettings = z.infer<typeof AssessmentSettingsV1>;
export type FindingsSettings = z.infer<typeof FindingsSettingsV1>;
export type RepositorySettings = z.infer<typeof RepositorySettingsV1>;
export type DnsRuleConfig = z.infer<typeof DnsRuleV1>;
export type HttpRuleConfig = z.infer<typeof HttpRuleV1>;
export type CredentialConfig = z.infer<typeof CredentialV1>;

export const LATEST_CONFIG_VERSION = 1;

export const TEMPLATE_KEYS: ReadonlySet<string> = new Set(["titleTemplate", "bodyTemplate"]);
