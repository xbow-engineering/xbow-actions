/**
 * Client for the XBOW public API, pinned to one API version, with every response
 * validated. GET, PUT and DELETE retry with backoff on 429, 5xx and network
 * errors (`maxRetries` 3, `retryDelayMs` 500, doubling); POST never retries, so
 * a timeout can't spend credits twice. Deprecation headers log one warning.
 */
import type { z } from "zod";

import { ActionError, XbowApiError } from "../errors.js";
import type { Logger } from "../logger.js";
import { createProxyAwareFetch } from "../proxy.js";
import { DEFAULT_BASE_URL, VERSION, XBOW_API_VERSION } from "../version.js";
import {
  type Assessment,
  type AssessmentCreate,
  type AssessmentListItem,
  AssessmentListItemSchema,
  AssessmentSchema,
  type Asset,
  type AssetListItem,
  AssetListItemSchema,
  AssetSchema,
  type AssetUpdate,
  type Credential,
  CredentialSchema,
  type CredentialWrite,
  ErrorBodySchema,
  type ExternalWorkflowState,
  type Finding,
  FindingListItemSchema,
  FindingSchema,
  type FindingSummary,
  FindingSummarySchema,
  pageSchema,
  type Resource,
  ResourceSchema,
  UploadPartsSchema,
} from "./types.js";

export interface XbowClientOptions {
  apiKey: string;
  baseUrl?: string;
  action: string;
  logger: Logger;
  fetch?: typeof fetch;
  maxRetries?: number;
  retryDelayMs?: number;
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Query = Record<string, string | number | boolean | string[] | undefined>;

interface RequestOptions<T extends z.ZodType> {
  query?: Query;
  body?: unknown;
  schema?: T;
}

const RETRYABLE_METHODS: ReadonlySet<Method> = new Set(["GET", "PUT", "DELETE"]);
const PAGE_LIMIT = 100;

export class XbowClient {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly userAgent: string;
  private readonly logger: Logger;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private warnedDeprecation = false;

  constructor(options: XbowClientOptions) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.userAgent = `xbow-actions/${VERSION} (${options.action})`;
    this.logger = options.logger;
    this.fetchImpl = options.fetch ?? createProxyAwareFetch(options.logger);
    this.maxRetries = options.maxRetries ?? 3;
    this.retryDelayMs = options.retryDelayMs ?? 500;
  }

  listAssets(organizationId: string): Promise<AssetListItem[]> {
    return this.listAll(`/api/v1/organizations/${enc(organizationId)}/assets`, AssetListItemSchema);
  }

  getAsset(assetId: string): Promise<Asset> {
    return this.request("GET", `/api/v1/assets/${enc(assetId)}`, { schema: AssetSchema });
  }

  createAsset(organizationId: string, body: { name: string; sku: string }): Promise<Asset> {
    return this.request("POST", `/api/v1/organizations/${enc(organizationId)}/assets`, {
      body,
      schema: AssetSchema,
    });
  }

  updateAsset(
    assetId: string,
    body: AssetUpdate,
    options: { deferChecks?: boolean } = {},
  ): Promise<Asset> {
    return this.request("PUT", `/api/v1/assets/${enc(assetId)}`, {
      query: { deferChecks: options.deferChecks ? "true" : undefined },
      body,
      schema: AssetSchema,
    });
  }

  /** Starts the asset's checks (async); results appear on `asset.checks`. */
  async runChecks(assetId: string): Promise<void> {
    await this.request("POST", `/api/v1/assets/${enc(assetId)}/checks`);
  }

  listCredentials(assetId: string): Promise<Credential[]> {
    return this.listAll(`/api/v1/assets/${enc(assetId)}/credentials`, CredentialSchema);
  }

  createCredential(assetId: string, body: CredentialWrite): Promise<Credential> {
    return this.request("POST", `/api/v1/assets/${enc(assetId)}/credentials`, {
      body,
      schema: CredentialSchema,
    });
  }

  updateCredential(credentialId: string, body: CredentialWrite): Promise<Credential> {
    return this.request("PUT", `/api/v1/credentials/${enc(credentialId)}`, {
      body,
      schema: CredentialSchema,
    });
  }

  async deleteCredential(credentialId: string): Promise<void> {
    await this.request("DELETE", `/api/v1/credentials/${enc(credentialId)}`);
  }

  /** An asset's assessments. List items carry only id, name, state and timestamps. */
  listAssessments(assetId: string): Promise<AssessmentListItem[]> {
    return this.listAll(`/api/v1/assets/${enc(assetId)}/assessments`, AssessmentListItemSchema);
  }

  getAssessment(assessmentId: string): Promise<Assessment> {
    return this.request("GET", `/api/v1/assessments/${enc(assessmentId)}`, {
      schema: AssessmentSchema,
    });
  }

  createAssessment(assetId: string, body: AssessmentCreate): Promise<Assessment> {
    return this.request("POST", `/api/v1/assets/${enc(assetId)}/assessments`, {
      body,
      schema: AssessmentSchema,
    });
  }

  cancelAssessment(assessmentId: string): Promise<Assessment> {
    return this.request("POST", `/api/v1/assessments/${enc(assessmentId)}/cancel`, {
      schema: AssessmentSchema,
    });
  }

  /** Number of findings an assessment produced. */
  async countFindings(assetId: string, assessmentId: string): Promise<number> {
    const items = await this.listAll(
      `/api/v1/assets/${enc(assetId)}/findings`,
      FindingListItemSchema,
      {
        assessmentId,
      },
    );
    return items.length;
  }

  /** All findings on an asset, optionally narrowed by assessment. */
  listFindings(assetId: string, query: { assessmentId?: string } = {}): Promise<FindingSummary[]> {
    return this.listAll(`/api/v1/assets/${enc(assetId)}/findings`, FindingSummarySchema, query);
  }

  getFinding(findingId: string): Promise<Finding> {
    return this.request("GET", `/api/v1/findings/${enc(findingId)}`, { schema: FindingSchema });
  }

  /** Set the customer-side ticket link and workflow state (both must be set together). */
  updateFindingTracking(
    findingId: string,
    body: {
      externalTicketReference: string | null;
      externalWorkflowState: ExternalWorkflowState | null;
    },
  ): Promise<Finding> {
    return this.request("PATCH", `/api/v1/findings/${enc(findingId)}`, {
      body,
      schema: FindingSchema,
    });
  }

  /** Ask XBOW to re-test a finding. Returns the targeted re-test assessment. */
  verifyFindingFix(findingId: string): Promise<Assessment> {
    return this.request("POST", `/api/v1/findings/${enc(findingId)}/verify-fix`, {
      schema: AssessmentSchema,
    });
  }

  listResources(organizationId: string): Promise<Resource[]> {
    return this.listAll(`/api/v1/organizations/${enc(organizationId)}/resources`, ResourceSchema);
  }

  createResource(
    organizationId: string,
    body: { name: string; fileName: string; type: "source" | "documentation" },
  ): Promise<Resource> {
    return this.request("POST", `/api/v1/organizations/${enc(organizationId)}/resources`, {
      body,
      schema: ResourceSchema,
    });
  }

  getUploadParts(resourceId: string, parts: number[]) {
    return this.request("POST", `/api/v1/resources/${enc(resourceId)}/parts`, {
      body: { parts },
      schema: UploadPartsSchema,
    });
  }

  commitResource(
    resourceId: string,
    body: { parts: { partNumber: number; eTag: string }[]; sha256?: string },
  ): Promise<Resource> {
    return this.request("POST", `/api/v1/resources/${enc(resourceId)}/commit`, {
      body,
      schema: ResourceSchema,
    });
  }

  getResource(resourceId: string): Promise<Resource> {
    return this.request("GET", `/api/v1/resources/${enc(resourceId)}`, { schema: ResourceSchema });
  }

  async deleteResource(resourceId: string): Promise<void> {
    await this.request("DELETE", `/api/v1/resources/${enc(resourceId)}`);
  }

  /** PUT one part of a multipart upload to its pre-signed URL; returns the ETag. */
  async uploadPart(url: string, data: Uint8Array): Promise<string> {
    const response = await this.withRetries("PUT", url, () =>
      this.fetch(url, { method: "PUT", body: data }),
    );
    if (!response.ok) {
      throw new ActionError(`Uploading a source part failed with HTTP ${response.status}`);
    }
    const eTag = response.headers.get("etag");
    if (!eTag) throw new ActionError("Upload storage did not return an ETag for a part");
    return eTag;
  }

  async listAll<T extends z.ZodType>(
    path: string,
    item: T,
    query: Query = {},
  ): Promise<z.infer<T>[]> {
    const schema = pageSchema(item);
    const items: z.infer<T>[] = [];
    let after: string | undefined;
    do {
      const page = await this.request("GET", path, {
        query: { ...query, limit: PAGE_LIMIT, after },
        schema,
      });
      items.push(...(page.items as z.infer<T>[]));
      after = page.nextCursor ?? undefined;
    } while (after);
    return items;
  }

  async request<T extends z.ZodType = z.ZodUnknown>(
    method: Method,
    path: string,
    options: RequestOptions<T> = {},
  ): Promise<z.infer<T>> {
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value === undefined) continue;
      for (const v of Array.isArray(value) ? value : [value])
        url.searchParams.append(key, String(v));
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "X-XBOW-API-Version": XBOW_API_VERSION,
      "User-Agent": this.userAgent,
      Accept: "application/json",
    };
    let body: string | undefined;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }

    const response = await this.withRetries(method, path, () =>
      this.fetch(url, { method, headers, ...(body === undefined ? {} : { body }) }),
    );
    this.checkDeprecation(response);

    const text = await response.text();
    const json: unknown = text ? safeJson(text) : undefined;

    if (!response.ok) {
      const parsed = ErrorBodySchema.safeParse(json);
      const err = parsed.success ? parsed.data : {};
      if (err.code === "ERR_DEPRECATED_VERSION") {
        throw new ActionError(
          `XBOW no longer supports API version ${XBOW_API_VERSION}. Upgrade xbow-actions to a newer release.`,
        );
      }
      throw new XbowApiError(
        method,
        path,
        response.status,
        err.code,
        err.message ?? err.error ?? (text.slice(0, 300) || response.statusText),
        err.requestId ?? response.headers.get("x-request-id") ?? undefined,
      );
    }

    if (!options.schema) return json as z.infer<T>;
    const result = options.schema.safeParse(json);
    if (!result.success) {
      throw new ActionError(
        `Unexpected response from XBOW API ${method} ${path}: ${result.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ")}`,
      );
    }
    return result.data;
  }

  private async withRetries(
    method: Method,
    label: string,
    send: () => Promise<Response>,
  ): Promise<Response> {
    const retryable = RETRYABLE_METHODS.has(method);
    for (let attempt = 0; ; attempt++) {
      let response: Response | undefined;
      let networkError: unknown;
      try {
        response = await send();
      } catch (error) {
        networkError = error;
      }
      const shouldRetry =
        retryable &&
        attempt < this.maxRetries &&
        (networkError !== undefined || response!.status === 429 || response!.status >= 500);
      if (!shouldRetry) {
        if (networkError !== undefined) throw networkError;
        return response!;
      }
      const delay =
        retryAfterMs(response) ?? this.retryDelayMs * 2 ** attempt * (1 + Math.random() * 0.2);
      this.logger.debug(
        `Retrying ${method} ${label} in ${Math.round(delay)}ms (attempt ${attempt + 1}/${this.maxRetries}, ` +
          `${networkError !== undefined ? "network error" : `HTTP ${response!.status}`})`,
      );
      await response?.body?.cancel().catch(() => undefined);
      await sleep(delay);
    }
  }

  private fetch(input: string | URL, init: RequestInit): Promise<Response> {
    return this.fetchImpl(input, init);
  }

  private checkDeprecation(response: Response): void {
    if (this.warnedDeprecation) return;
    const deprecation = response.headers.get("deprecation");
    const sunset = response.headers.get("sunset");
    if (!deprecation && !sunset) return;
    this.warnedDeprecation = true;
    this.logger.warning(
      `XBOW API version ${XBOW_API_VERSION} is deprecated` +
        (sunset ? ` and stops working on ${sunset}` : "") +
        ". Upgrade xbow-actions to a newer release.",
    );
  }
}

function enc(segment: string): string {
  return encodeURIComponent(segment);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function retryAfterMs(response: Response | undefined): number | undefined {
  const header = response?.headers.get("retry-after");
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.min(seconds * 1000, 60_000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.min(Math.max(date - Date.now(), 0), 60_000);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
