/**
 * MSW fake of the XBOW API (2026-11-01). Like XBOW, it rejects asset updates
 * (400) and check runs (409) once an assessment is ongoing or completed, refuses
 * to start an assessment until every check passes, and discards checks when
 * credentials change.
 */

import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

export const BASE = "https://xbow.test";
const API = `${BASE}/api/v1`;

type Json = Record<string, unknown>;

export interface FakeAsset {
  id: string;
  organizationId: string;
  name: string;
  sku: string;
  lifecycle: string;
  startUrl: string | null;
  maxRequestsPerSecond: number | null;
  headers: Json | null;
  customHeaderDomains: string;
  authorizationHeaderDomains: string;
  dnsBoundaryRules: Json[] | null;
  httpBoundaryRules: Json[] | null;
  approvedTimeWindows: Json | null;
  credentialIds: string[];
  checks: Record<
    "assetReachable" | "credentials" | "dnsBoundaryRules",
    { state: string; message: string }
  > & {
    updatedAt: string | null;
  };
}

export interface FakeCredential {
  id: string;
  assetId: string;
  name: string;
  type: string;
  username: string | null;
  emailAddress: string | null;
  description: string;
  password: string;
}

export interface FakeAssessment {
  id: string;
  assetId: string;
  state: string;
  attackCredits: number;
  impactDemonstration: string;
  resourceIds: string[];
  createdAt: string;
}

export interface FakeFinding {
  id: string;
  assetId: string;
  organizationId: string;
  assessmentId?: string;
  name: string;
  severity: string;
  state: string;
  createdAt: string;
  updatedAt: string;
  externalTicketReference: string | null;
  externalWorkflowState: string | null;
  summary: string;
  impact: string;
  mitigations: string;
  recipe: string;
  evidence: string;
  notes: string;
  cwe?: string;
  cvss?: Record<string, { score: number; vector: string; fields: Json }>;
}

export interface FakeOptions {
  checkOutcome?: "valid" | "invalid";
  failCreateAfterCommit?: number;
  slowDnsCheck?: boolean;
  uploadProcessing?: { polls: number; outcome: "ready" | "failed"; message?: string };
}

const uncheckedChecks = (): FakeAsset["checks"] => ({
  assetReachable: { state: "unchecked", message: "" },
  credentials: { state: "unchecked", message: "" },
  dnsBoundaryRules: { state: "unchecked", message: "" },
  updatedAt: null,
});

export function createFakeXbow(options: FakeOptions = {}) {
  let seq = 0;
  const id = (prefix: string) => `${prefix}-${(++seq).toString().padStart(4, "0")}`;
  const assetId = () => `00000000-0000-4000-8000-${(++seq).toString().padStart(12, "0")}`;
  const state = {
    assets: new Map<string, FakeAsset>(),
    credentials: new Map<string, FakeCredential>(),
    assessments: [] as FakeAssessment[],
    resources: [] as Json[],
    uploadedParts: new Map<string, Map<number, number>>(),
    findings: new Map<string, FakeFinding>(),
    unverifiable: new Set<string>(),
    requests: [] as { method: string; path: string; body: unknown; headers: Headers }[],
    options,
  };

  const isLocked = (assetId: string) =>
    state.assessments.some(
      (a) =>
        a.assetId === assetId &&
        [
          "waiting-for-capacity",
          "running",
          "paused",
          "waiting-for-time-window",
          "cancelling",
          "succeeded",
          "report-ready",
        ].includes(a.state),
    );
  const resetChecks = (asset: FakeAsset) => (asset.checks = uncheckedChecks());
  const error = (status: number, code: string, message: string) =>
    HttpResponse.json({ code, error: code, message, requestId: "req-test" }, { status });
  const page = (items: unknown[]) => HttpResponse.json({ items, nextCursor: null });
  const credentialView = (c: FakeCredential) => ({
    id: c.id,
    name: c.name,
    type: c.type,
    username: c.username,
    emailAddress: c.emailAddress,
    description: c.description,
    passwordSet: true,
    authenticatorUriSet: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  });

  const handlers = [
    http.all(`${API}/*`, async ({ request }) => {
      const body = ["POST", "PUT", "PATCH"].includes(request.method)
        ? await request
            .clone()
            .text()
            .then((t) => (t ? JSON.parse(t) : undefined))
        : undefined;
      state.requests.push({
        method: request.method,
        path: new URL(request.url).pathname + new URL(request.url).search,
        body,
        headers: request.headers,
      });
      return undefined;
    }),

    http.get(`${API}/organizations/:org/assets`, ({ params }) =>
      page(
        [...state.assets.values()]
          .filter((a) => a.organizationId === params["org"])
          .map(({ id, name, lifecycle }) => ({
            id,
            name,
            lifecycle,
            createdAt: "x",
            updatedAt: "x",
          })),
      ),
    ),
    http.post(`${API}/organizations/:org/assets`, async ({ params, request }) => {
      const body = (await request.json()) as { name: string; sku: string };
      const asset: FakeAsset = {
        id: assetId(),
        organizationId: String(params["org"]),
        name: body.name,
        sku: body.sku,
        lifecycle: "active",
        startUrl: null,
        maxRequestsPerSecond: null,
        headers: null,
        customHeaderDomains: "attackable",
        authorizationHeaderDomains: "attackable",
        dnsBoundaryRules: null,
        httpBoundaryRules: null,
        approvedTimeWindows: null,
        credentialIds: [],
        checks: uncheckedChecks(),
      };
      state.assets.set(asset.id, asset);
      return HttpResponse.json(asset, { status: 201 });
    }),
    http.get(`${API}/assets/:id`, ({ params }) => {
      const asset = state.assets.get(String(params["id"]));
      return asset ? HttpResponse.json(asset) : error(404, "ERR_NOT_FOUND", "not found");
    }),
    http.put(`${API}/assets/:id`, async ({ params, request }) => {
      const asset = state.assets.get(String(params["id"]));
      if (!asset) return error(404, "ERR_NOT_FOUND", "not found");
      if (isLocked(asset.id))
        return error(
          400,
          "FST_ERR_VALIDATION",
          "Cannot update asset with ongoing or completed assessments",
        );
      const body = (await request.json()) as Json;
      for (const rule of [
        ...((body["dnsBoundaryRules"] as Json[]) ?? []),
        ...((body["httpBoundaryRules"] as Json[]) ?? []),
      ]) {
        if (
          !/^[0-9a-f-]{36}$/.test(String(rule["id"])) &&
          !String(rule["id"]).startsWith("rule-")
        ) {
          return error(400, "FST_ERR_VALIDATION", `Invalid rule id ${String(rule["id"])}`);
        }
      }
      Object.assign(asset, body);
      resetChecks(asset);
      return HttpResponse.json(asset);
    }),
    http.post(`${API}/assets/:id/checks`, ({ params }) => {
      const asset = state.assets.get(String(params["id"]));
      if (!asset) return error(404, "ERR_NOT_FOUND", "not found");
      if (isLocked(asset.id))
        return error(409, "ERR_CONFLICT", "The asset has an ongoing or completed assessment");
      const outcome = state.options.checkOutcome ?? "valid";
      asset.checks = {
        assetReachable: {
          state: outcome,
          message: outcome === "valid" ? "OK" : "Start URL unreachable",
        },
        credentials: asset.credentialIds.length
          ? { state: outcome, message: "Authentication" }
          : { state: "unchecked", message: "" },
        dnsBoundaryRules: state.options.slowDnsCheck
          ? { state: "checking", message: "DNS boundary check is running" }
          : { state: "valid", message: "DNS boundary check complete" },
        updatedAt: "2026-01-01T00:00:00Z",
      };
      return new HttpResponse(null, { status: 202 });
    }),

    http.get(`${API}/assets/:id/credentials`, ({ params }) =>
      page(
        [...state.credentials.values()]
          .filter((c) => c.assetId === params["id"])
          .map(credentialView),
      ),
    ),
    http.post(`${API}/assets/:id/credentials`, async ({ params, request }) => {
      const asset = state.assets.get(String(params["id"]))!;
      const body = (await request.json()) as Json;
      const cred: FakeCredential = {
        id: id("cred"),
        assetId: asset.id,
        name: String(body["name"]),
        type: String(body["type"]),
        username: (body["username"] as string) ?? null,
        emailAddress: (body["emailAddress"] as string) ?? null,
        description: (body["description"] as string) ?? "",
        password: String(body["password"]),
      };
      state.credentials.set(cred.id, cred);
      asset.credentialIds.push(cred.id);
      resetChecks(asset);
      return HttpResponse.json(credentialView(cred), { status: 201 });
    }),
    http.put(`${API}/credentials/:id`, async ({ params, request }) => {
      const cred = state.credentials.get(String(params["id"]));
      if (!cred) return error(404, "ERR_NOT_FOUND", "not found");
      const body = (await request.json()) as Json;
      const signIn = body["password"] !== undefined || body["username"] !== cred.username;
      Object.assign(cred, {
        name: body["name"],
        username: body["username"] ?? null,
        description: body["description"] ?? cred.description,
        ...(body["password"] ? { password: body["password"] } : {}),
      });
      if (signIn) resetChecks(state.assets.get(cred.assetId)!);
      return HttpResponse.json(credentialView(cred));
    }),
    http.delete(`${API}/credentials/:id`, ({ params }) => {
      const cred = state.credentials.get(String(params["id"]));
      if (!cred) return error(404, "ERR_NOT_FOUND", "not found");
      state.credentials.delete(cred.id);
      const asset = state.assets.get(cred.assetId)!;
      asset.credentialIds = asset.credentialIds.filter((c) => c !== cred.id);
      resetChecks(asset);
      return new HttpResponse(null, { status: 204 });
    }),

    http.get(`${API}/assets/:id/assessments`, ({ params }) =>
      page(
        state.assessments
          .filter((a) => a.assetId === params["id"])
          .map(({ id, state: assessmentState, createdAt }) => ({
            id,
            name: `Assessment ${id}`,
            state: assessmentState,
            progress: null,
            createdAt,
            updatedAt: createdAt,
          })),
      ),
    ),
    http.post(`${API}/assets/:id/assessments`, async ({ params, request }) => {
      const asset = state.assets.get(String(params["id"]))!;
      const ok = Object.entries(asset.checks).every(
        ([k, c]) =>
          k === "updatedAt" ||
          (c as { state: string }).state === "valid" ||
          (k === "credentials" && asset.credentialIds.length === 0),
      );
      if (!ok) {
        return error(
          400,
          "FST_ERR_VALIDATION",
          "Preflight check must be completed successfully before starting an assessment. Current state: not started",
        );
      }
      if (
        state.assessments.some(
          (a) => a.assetId === asset.id && ["running", "waiting-for-capacity"].includes(a.state),
        )
      ) {
        return error(
          400,
          "FST_ERR_VALIDATION",
          "There is already an ongoing assessment for this asset",
        );
      }
      const body = (await request.json()) as {
        attackCredits: number;
        impactDemonstration: string;
        resourceIds: string[];
      };
      const assessment: FakeAssessment = {
        id: id("assessment"),
        assetId: asset.id,
        state: "waiting-for-capacity",
        ...body,
        createdAt: new Date().toISOString(),
      };
      state.assessments.push(assessment);
      if (state.options.failCreateAfterCommit) {
        state.options.failCreateAfterCommit--;
        return error(503, "ERR_UNAVAILABLE", "upstream timeout");
      }
      return HttpResponse.json(assessment, { status: 201 });
    }),
    http.get(`${API}/assessments/:id`, ({ params }) => {
      const a = state.assessments.find((x) => x.id === params["id"]);
      return a ? HttpResponse.json(a) : error(404, "ERR_NOT_FOUND", "not found");
    }),
    http.post(`${API}/assessments/:id/cancel`, ({ params }) => {
      const a = state.assessments.find((x) => x.id === params["id"])!;
      a.state = "cancelled";
      return HttpResponse.json(a);
    }),
    http.get(`${API}/organizations/:org/resources`, () => page(state.resources)),
    http.post(`${API}/organizations/:org/resources`, async ({ params, request }) => {
      const body = (await request.json()) as Json;
      const resource = {
        id: id("resource"),
        organizationId: String(params["org"]),
        name: body["name"],
        fileName: body["fileName"],
        type: body["type"],
        status: "initiated",
        createdAt: new Date(Date.now() + seq).toISOString(),
        updatedAt: new Date().toISOString(),
      };
      state.resources.push(resource);
      state.uploadedParts.set(resource.id, new Map());
      return HttpResponse.json(resource, { status: 201 });
    }),
    http.post(`${API}/resources/:id/parts`, async ({ params, request }) => {
      const { parts } = (await request.json()) as { parts: number[] };
      return HttpResponse.json({
        storageProtocol: "S3",
        parts: parts.map((partNumber) => ({
          partNumber,
          url: `https://storage.test/${String(params["id"])}/${partNumber}`,
          expiresAt: "2099-01-01T00:00:00Z",
        })),
      });
    }),
    http.put("https://storage.test/:resource/:part", async ({ params, request }) => {
      const size = (await request.arrayBuffer()).byteLength;
      state.uploadedParts.get(String(params["resource"]))?.set(Number(params["part"]), size);
      return new HttpResponse(null, {
        status: 200,
        headers: { ETag: `"etag-${String(params["part"])}"` },
      });
    }),
    http.post(`${API}/resources/:id/commit`, async ({ params, request }) => {
      const resource = state.resources.find((r) => r["id"] === params["id"]);
      if (!resource) return error(404, "ERR_NOT_FOUND", "not found");
      const body = (await request.json()) as {
        parts: { partNumber: number; eTag: string }[];
        sha256?: string;
      };
      const uploaded = state.uploadedParts.get(String(resource["id"]))!;
      if (body.parts.length !== uploaded.size)
        return error(400, "FST_ERR_VALIDATION", "missing parts");
      const processing = state.options.uploadProcessing;
      Object.assign(resource, {
        status: processing ? "processing" : "ready",
        statusMessage: processing ? "Processed 0 B / 1 MB" : null,
        sha256: body.sha256,
        pollsLeft: processing?.polls ?? 0,
      });
      return HttpResponse.json(resource);
    }),
    http.get(`${API}/resources/:id`, ({ params }) => {
      const resource = state.resources.find((r) => r["id"] === params["id"]);
      if (!resource) return error(404, "ERR_NOT_FOUND", "not found");
      const processing = state.options.uploadProcessing;
      if (resource["status"] === "processing" && processing) {
        const left = Number(resource["pollsLeft"] ?? 0);
        if (left > 0) {
          resource["pollsLeft"] = left - 1;
          resource["statusMessage"] = "Processed 512 KB / 1 MB";
        } else {
          resource["status"] = processing.outcome;
          resource["statusMessage"] = processing.message ?? null;
        }
      }
      return HttpResponse.json(resource);
    }),
    http.delete(`${API}/resources/:id`, ({ params }) => {
      const resource = state.resources.find((r) => r["id"] === params["id"]);
      if (!resource) return error(404, "ERR_NOT_FOUND", "not found");
      resource["status"] = "deleted";
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${API}/assets/:id/findings`, ({ params, request }) => {
      const assessmentId = new URL(request.url).searchParams.get("assessmentId");
      return page(
        [...state.findings.values()]
          .filter(
            (f) => f.assetId === params["id"] && (!assessmentId || f.assessmentId === assessmentId),
          )
          .map(({ assessmentId: _a, ...f }) => f),
      );
    }),
    http.get(`${API}/findings/:id`, ({ params }) => {
      const f = state.findings.get(String(params["id"]));
      if (!f) return error(404, "ERR_NOT_FOUND", "not found");
      const { assessmentId: _a, ...rest } = f;
      return HttpResponse.json(rest);
    }),
    http.patch(`${API}/findings/:id`, async ({ params, request }) => {
      const f = state.findings.get(String(params["id"]));
      if (!f) return error(404, "ERR_NOT_FOUND", "not found");
      Object.assign(f, (await request.json()) as Json);
      return HttpResponse.json(f);
    }),
    http.post(`${API}/findings/:id/verify-fix`, ({ params }) => {
      const f = state.findings.get(String(params["id"]));
      if (!f) return error(404, "ERR_NOT_FOUND", "not found");
      if (state.unverifiable.has(f.id))
        return error(400, "ERR_INVALID_STATE", "Finding cannot be verified in its current state");
      const retest: FakeAssessment = {
        id: id("retest"),
        assetId: f.assetId,
        state: "running",
        attackCredits: 0,
        impactDemonstration: "off",
        resourceIds: [],
        createdAt: new Date().toISOString(),
      };
      state.assessments.push(retest);
      return HttpResponse.json(retest);
    }),
  ];

  const server = setupServer(...handlers);

  return {
    server,
    state,
    addAsset(partial: Partial<FakeAsset> & { name: string; organizationId?: string }): FakeAsset {
      const asset: FakeAsset = {
        id: assetId(),
        organizationId: "org-1",
        sku: "standard-sku",
        lifecycle: "active",
        startUrl: "https://staging.example.com/",
        maxRequestsPerSecond: null,
        headers: null,
        customHeaderDomains: "attackable",
        authorizationHeaderDomains: "attackable",
        dnsBoundaryRules: [
          {
            id: "rule-start",
            type: "glob",
            filter: "staging.example.com",
            action: "allow-attack",
            includeSubdomains: false,
          },
        ],
        httpBoundaryRules: [],
        approvedTimeWindows: null,
        credentialIds: [],
        checks: {
          assetReachable: { state: "valid", message: "OK" },
          credentials: { state: "unchecked", message: "" },
          dnsBoundaryRules: { state: "valid", message: "DNS boundary check complete" },
          updatedAt: "2026-01-01T00:00:00Z",
        },
        ...partial,
      };
      state.assets.set(asset.id, asset);
      return asset;
    },
    addAssessment(assetId: string, assessmentState: string): FakeAssessment {
      const a: FakeAssessment = {
        id: id("assessment"),
        assetId,
        state: assessmentState,
        attackCredits: 120,
        impactDemonstration: "off",
        resourceIds: [],
        createdAt: "2026-01-01T00:00:00Z",
      };
      state.assessments.push(a);
      return a;
    },
    addFinding(partial: Partial<FakeFinding> & { assetId: string }): FakeFinding {
      const f: FakeFinding = {
        id: id("finding"),
        organizationId: "org-1",
        name: "SQL injection in /search",
        severity: "high",
        state: "open",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        externalTicketReference: null,
        externalWorkflowState: null,
        summary: "The `q` parameter is concatenated into a SQL query.",
        impact: "Read any row in the database.",
        mitigations: "Use parameterised queries.",
        recipe: "1. Send `GET /search?q='`",
        evidence:
          "GET /search?q=%27 HTTP/1.1\nAuthorization: Bearer abcdefghijklmnop\n\nHTTP/1.1 500",
        notes: "",
        cwe: "CWE-89",
        cvss: { "3.1": { score: 8.6, vector: "CVSS:3.1/AV:N", fields: {} } },
        ...partial,
      };
      state.findings.set(f.id, f);
      return f;
    },
    calls(method: string, pathPrefix: string) {
      return state.requests.filter(
        (r) => r.method === method && r.path.startsWith(`/api/v1${pathPrefix}`),
      );
    },
  };
}
