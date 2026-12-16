import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { ActionError, XbowApiError } from "../../src/core/errors.js";
import { MemoryLogger } from "../../src/core/logger.js";
import { XbowClient } from "../../src/core/xbow/client.js";
import { VERSION } from "../../src/core/version.js";

const BASE = "https://xbow.test";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const logger = new MemoryLogger();
const client = new XbowClient({
  apiKey: "key-123",
  baseUrl: `${BASE}/`,
  action: "assess",
  logger,
  retryDelayMs: 1,
});
const assessment = {
  id: "a1",
  assetId: "asset-1",
  state: "running",
  createdAt: "2026-01-01T00:00:00Z",
};

describe("XbowClient", () => {
  it("sends auth, the pinned API version and a User-Agent", async () => {
    let headers: Headers | undefined;
    server.use(
      http.get(`${BASE}/api/v1/assessments/a1`, ({ request }) => {
        headers = request.headers;
        return HttpResponse.json(assessment);
      }),
    );
    await client.getAssessment("a1");
    expect(headers?.get("authorization")).toBe("Bearer key-123");
    expect(headers?.get("x-xbow-api-version")).toBe("2026-11-01");
    expect(headers?.get("user-agent")).toBe(`xbow-actions/${VERSION} (assess)`);
  });

  it("retries idempotent requests on 503 and 429", async () => {
    let calls = 0;
    server.use(
      http.get(`${BASE}/api/v1/assessments/a1`, () => {
        calls++;
        if (calls === 1) return new HttpResponse(null, { status: 503 });
        if (calls === 2)
          return new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } });
        return HttpResponse.json(assessment);
      }),
    );
    await expect(client.getAssessment("a1")).resolves.toMatchObject({ id: "a1" });
    expect(calls).toBe(3);
  });

  it("never retries POST", async () => {
    let calls = 0;
    server.use(
      http.post(`${BASE}/api/v1/assets/asset-1/assessments`, () => {
        calls++;
        return HttpResponse.json({ code: "ERR_UNAVAILABLE", message: "down" }, { status: 503 });
      }),
    );
    await expect(
      client.createAssessment("asset-1", {
        attackCredits: 1,
        impactDemonstration: "off",
        resourceIds: [],
      }),
    ).rejects.toMatchObject({ status: 503, code: "ERR_UNAVAILABLE" });
    expect(calls).toBe(1);
  });

  it("maps error bodies to XbowApiError", async () => {
    server.use(
      http.get(`${BASE}/api/v1/assets/nope`, () =>
        HttpResponse.json(
          {
            code: "ERR_NOT_FOUND",
            error: "Not Found",
            message: "Asset not found",
            requestId: "r-9",
          },
          { status: 404 },
        ),
      ),
    );
    const error = await client.getAsset("nope").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(XbowApiError);
    expect((error as XbowApiError).message).toBe(
      "XBOW API GET /api/v1/assets/nope failed with 404 ERR_NOT_FOUND: Asset not found (request r-9)",
    );
  });

  it("turns ERR_DEPRECATED_VERSION into an upgrade message", async () => {
    server.use(
      http.get(`${BASE}/api/v1/assessments/a1`, () =>
        HttpResponse.json({ code: "ERR_DEPRECATED_VERSION", message: "gone" }, { status: 400 }),
      ),
    );
    await expect(client.getAssessment("a1")).rejects.toThrow(/Upgrade xbow-actions/);
  });

  it("warns once on deprecation headers", async () => {
    server.use(
      http.get(`${BASE}/api/v1/assessments/a1`, () =>
        HttpResponse.json(assessment, {
          headers: { deprecation: "true", sunset: "Wed, 01 Jul 2027 00:00:00 GMT" },
        }),
      ),
    );
    await client.getAssessment("a1");
    await client.getAssessment("a1");
    const warnings = logger.messages("warning").filter((m) => m.includes("deprecated"));
    expect(warnings).toEqual([
      "XBOW API version 2026-11-01 is deprecated and stops working on Wed, 01 Jul 2027 00:00:00 GMT. Upgrade xbow-actions to a newer release.",
    ]);
  });

  it("follows cursor pagination", async () => {
    server.use(
      http.get(`${BASE}/api/v1/organizations/org-1/assets`, ({ request }) => {
        const after = new URL(request.url).searchParams.get("after");
        return after === "c2"
          ? HttpResponse.json({ items: [{ id: "b", name: "B", lifecycle: "active" }] })
          : HttpResponse.json({
              items: [{ id: "a", name: "A", lifecycle: "active" }],
              nextCursor: "c2",
            });
      }),
    );
    expect((await client.listAssets("org-1")).map((a) => a.id)).toEqual(["a", "b"]);
  });

  it("rejects responses that don't match the schema", async () => {
    server.use(http.get(`${BASE}/api/v1/assessments/a1`, () => HttpResponse.json({ id: 42 })));
    await expect(client.getAssessment("a1")).rejects.toThrow(ActionError);
  });
});
