/**
 * Zod schemas for the XBOW API (2026-11-01) responses the actions read. Objects
 * keep unknown keys and extensible enums are strings, so additive API changes
 * still parse.
 */
import { z } from "zod";

export const DnsBoundaryRuleSchema = z.looseObject({
  id: z.string(),
  type: z.literal("glob"),
  filter: z.string(),
  action: z.enum(["allow-attack", "allow-visit", "deny"]),
  includeSubdomains: z.boolean().optional(),
});
export type DnsBoundaryRule = z.infer<typeof DnsBoundaryRuleSchema>;

export const HttpBoundaryRuleSchema = z.looseObject({
  id: z.string(),
  type: z.enum(["exact", "prefix", "contains", "glob", "regexp"]),
  filter: z.string(),
  action: z.enum(["allow-attack", "allow-auth", "allow-visit", "deny"]),
  includeSubdomains: z.boolean().optional(),
});
export type HttpBoundaryRule = z.infer<typeof HttpBoundaryRuleSchema>;

export const HeadersSchema = z.record(z.string(), z.union([z.string(), z.array(z.string())]));
export type Headers = z.infer<typeof HeadersSchema>;

export const HeaderDomainsSchema = z.enum(["attackable", "all"]);
export type HeaderDomains = z.infer<typeof HeaderDomainsSchema>;

export const ApprovedTimeWindowsSchema = z.looseObject({
  tz: z.string(),
  entries: z.array(
    z.looseObject({
      startWeekday: z.number().int(),
      startTime: z.string(),
      endWeekday: z.number().int(),
      endTime: z.string(),
    }),
  ),
});
export type ApprovedTimeWindows = z.infer<typeof ApprovedTimeWindowsSchema>;

export const CheckStateSchema = z.string();
export const CheckSchema = z.looseObject({
  state: CheckStateSchema,
  message: z.string().nullish(),
  error: z.unknown().optional(),
});
export type Check = z.infer<typeof CheckSchema>;

export const AssetChecksSchema = z.looseObject({
  assetReachable: CheckSchema,
  credentials: CheckSchema,
  dnsBoundaryRules: CheckSchema,
  updatedAt: z.string().nullish(),
});
export type AssetChecks = z.infer<typeof AssetChecksSchema>;

export const AssetSchema = z.looseObject({
  id: z.string(),
  organizationId: z.string(),
  name: z.string(),
  sku: z.string(),
  lifecycle: z.string(),
  startUrl: z.string().nullable(),
  maxRequestsPerSecond: z.number().nullable(),
  headers: HeadersSchema.nullable(),
  customHeaderDomains: HeaderDomainsSchema,
  authorizationHeaderDomains: HeaderDomainsSchema,
  dnsBoundaryRules: z.array(DnsBoundaryRuleSchema).nullable(),
  httpBoundaryRules: z.array(HttpBoundaryRuleSchema).nullable(),
  approvedTimeWindows: ApprovedTimeWindowsSchema.nullable(),
  credentialIds: z.array(z.string()),
  checks: AssetChecksSchema,
});
export type Asset = z.infer<typeof AssetSchema>;

export const AssetListItemSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  lifecycle: z.string(),
});
export type AssetListItem = z.infer<typeof AssetListItemSchema>;

export const CredentialSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  description: z.string(),
  username: z.string().nullable(),
  emailAddress: z.string().nullable(),
  passwordSet: z.boolean(),
  authenticatorUriSet: z.boolean(),
});
export type Credential = z.infer<typeof CredentialSchema>;

export const AssessmentSchema = z.looseObject({
  id: z.string(),
  assetId: z.string(),
  name: z.string().optional(),
  state: z.string(),
  attackCredits: z.number().optional(),
  createdAt: z.string(),
  resourceIds: z.array(z.string()).optional(),
});
export type Assessment = z.infer<typeof AssessmentSchema>;

export const AssessmentListItemSchema = z.looseObject({
  id: z.string(),
  name: z.string().optional(),
  state: z.string(),
  createdAt: z.string(),
});
export type AssessmentListItem = z.infer<typeof AssessmentListItemSchema>;

export const ONGOING_ASSESSMENT_STATES: ReadonlySet<string> = new Set([
  "waiting-for-capacity",
  "running",
  "paused",
  "waiting-for-time-window",
  "cancelling",
]);
export const COMPLETED_ASSESSMENT_STATES: ReadonlySet<string> = new Set([
  "succeeded",
  "report-ready",
]);
export const FINAL_ASSESSMENT_STATES: ReadonlySet<string> = new Set([
  "succeeded",
  "report-ready",
  "failed",
  "cancelled",
]);

export const FindingListItemSchema = z.looseObject({
  id: z.string(),
  state: z.string().optional(),
  severity: z.string().optional(),
});

export const SEVERITIES = ["critical", "high", "medium", "low", "informational"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** Severity rank for sorting and thresholds: critical is 4, informational 0 and unknown -1. */
export function severityRank(severity: string): number {
  const i = (SEVERITIES as readonly string[]).indexOf(severity);
  return i === -1 ? -1 : SEVERITIES.length - 1 - i;
}

export const FINDING_STATES = [
  "untriaged",
  "open",
  "challenged",
  "confirmed",
  "invalid",
  "fixed",
] as const;
export const RESOLVED_FINDING_STATES: ReadonlySet<string> = new Set(["fixed", "invalid"]);

export const ExternalWorkflowStateSchema = z.enum(["not-started", "in-progress", "completed"]);
export type ExternalWorkflowState = z.infer<typeof ExternalWorkflowStateSchema>;

export const FindingSummarySchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  severity: z.string(),
  state: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  externalTicketReference: z.string().nullable(),
  externalWorkflowState: z.string().nullable(),
});
export type FindingSummary = z.infer<typeof FindingSummarySchema>;

export const CvssSchema = z.looseObject({ score: z.number(), vector: z.string() });

export const FindingSchema = FindingSummarySchema.extend({
  assetId: z.string(),
  organizationId: z.string(),
  summary: z.string(),
  impact: z.string(),
  mitigations: z.string(),
  recipe: z.string(),
  evidence: z.string(),
  cwe: z.string().nullish(),
  cvss: z.record(z.string(), CvssSchema).nullish(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const ResourceSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  fileName: z.string(),
  type: z.string(),
  status: z.string().optional(),
  statusMessage: z.string().nullish(),
  createdAt: z.string(),
});
export type Resource = z.infer<typeof ResourceSchema>;

export const UploadPartsSchema = z.looseObject({
  parts: z.array(
    z.looseObject({ partNumber: z.number().int(), url: z.string(), expiresAt: z.string() }),
  ),
  storageProtocol: z.string(),
});

export function pageSchema<T extends z.ZodType>(item: T) {
  return z.looseObject({ items: z.array(item), nextCursor: z.string().nullish() });
}

export const ErrorBodySchema = z.looseObject({
  code: z.string().optional(),
  error: z.string().optional(),
  message: z.string().optional(),
  requestId: z.string().optional(),
});

export interface AssetUpdate {
  name: string;
  sku: string;
  startUrl: string | null;
  maxRequestsPerSecond: number | null;
  headers: Headers | null;
  customHeaderDomains: HeaderDomains;
  authorizationHeaderDomains: HeaderDomains;
  dnsBoundaryRules: DnsBoundaryRule[] | null;
  httpBoundaryRules: HttpBoundaryRule[] | null;
  approvedTimeWindows: ApprovedTimeWindows | null;
}

export interface CredentialWrite {
  name: string;
  type: "username-password";
  username?: string;
  password?: string;
  emailAddress?: string;
  authenticatorUri?: string | null;
  description?: string;
}

export interface AssessmentCreate {
  attackCredits: number;
  impactDemonstration: "off" | "moderate" | "deep";
  resourceIds: string[];
}
