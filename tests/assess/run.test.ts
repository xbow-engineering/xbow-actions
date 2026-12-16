import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { resolveAssessOptions } from "../../src/assess/options.js";
import { PreflightFailed, runAssess } from "../../src/assess/run.js";
import { parseConfig, parseAssetInput, selectAsset } from "../../src/core/config/load.js";
import { Inputs } from "../../src/core/inputs.js";
import { MemoryLogger } from "../../src/core/logger.js";
import { XbowClient } from "../../src/core/xbow/client.js";
import { BASE, createFakeXbow } from "../helpers/fake-xbow.js";

let fake: ReturnType<typeof createFakeXbow>;
let logger: MemoryLogger;
beforeEach(() => {
  fake = createFakeXbow();
  fake.server.listen({ onUnhandledFrame: "error" });
  logger = new MemoryLogger();
});
afterEach(() => fake.server.close());

function run(
  inputs: Record<string, string>,
  configYaml?: string,
  env: Record<string, string> = {},
) {
  const config = configYaml ? parseConfig(configYaml, "config", env, logger) : undefined;
  const options = resolveAssessOptions({
    inputs: new Inputs((name) => inputs[name] ?? ""),
    config,
    selected: selectAsset(config, parseAssetInput(config, inputs["asset"])),
    repository: "acme/app",
    workspace: "/tmp",
  });
  const client = new XbowClient({
    apiKey: "k",
    baseUrl: BASE,
    action: "assess",
    logger,
    retryDelayMs: 1,
  });
  return runAssess(options, {
    client,
    logger,
    sleep: async () => {},
    checksPollMs: 0,
    archive: async () => new Uint8Array([1, 2, 3]),
  });
}

const base = {
  "api-key": "k",
  "org-id": "org-1",
  "create-if-missing": "true",
  "repository-upload": "false",
};

describe("assess: new asset", () => {
  it("creates the asset named after the start URL domain, applies config, checks, and starts", async () => {
    const result = await run({
      ...base,
      "start-url": "https://Staging.Example.com/app\napi.staging.example.com",
    });

    const [asset] = [...fake.state.assets.values()];
    expect(asset?.name).toBe("staging.example.com");
    expect(asset?.sku).toBe("standard-sku");
    expect(asset?.startUrl).toBe("https://staging.example.com/app");
    expect(asset?.dnsBoundaryRules).toMatchObject([
      {
        type: "glob",
        filter: "staging.example.com",
        action: "allow-attack",
        includeSubdomains: false,
      },
      {
        type: "glob",
        filter: "api.staging.example.com",
        action: "allow-attack",
        includeSubdomains: false,
      },
    ]);
    expect(fake.calls("PUT", "/assets/")[0]?.path).toContain("deferChecks=true");
    expect(fake.calls("POST", `/assets/${asset?.id}/checks`)).toHaveLength(1);
    expect(fake.calls("POST", `/assets/${asset?.id}/assessments`)[0]?.body).toEqual({
      attackCredits: 120,
      impactDemonstration: "off",
      resourceIds: [],
    });
    expect(result).toMatchObject({
      assetId: asset?.id,
      configChanged: true,
      preflightStatus: "passed",
      assessmentStatus: "waiting-for-capacity",
      skipped: false,
    });
  });

  it("needs start-url to create an asset", async () => {
    await expect(run({ ...base, asset: "new-app" })).rejects.toThrow(/needs start-url/);
  });

  it("doesn't create a missing asset by default", async () => {
    const { "create-if-missing": _, ...inputs } = base;
    await expect(run({ ...inputs, "start-url": "https://x.example.com" })).rejects.toThrow(
      /No asset named `x.example.com` exists. Create it in the XBOW console, or set create-if-missing: true./,
    );
    expect(fake.state.assets.size).toBe(0);
  });
});

describe("assess: asset and upload inputs", () => {
  it("finds an existing asset by name through the asset input", async () => {
    const asset = fake.addAsset({ name: "app" });
    const result = await run({ ...base, asset: "app" });
    expect(result.assetId).toBe(asset.id);
    expect(fake.state.assets.size).toBe(1);
  });

  it("fails for an unknown asset ID without looking it up by name or creating it", async () => {
    const id = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
    await expect(run({ ...base, asset: id, "start-url": "https://x.example.com" })).rejects.toThrow(
      `No asset with ID \`${id}\` exists.`,
    );
    expect(fake.calls("GET", "/organizations/org-1/assets")).toHaveLength(0);
    expect(fake.state.assets.size).toBe(0);
  });

  it("fails when several assets share the name", async () => {
    fake.addAsset({ name: "app" });
    fake.addAsset({ name: "app" });
    await expect(run({ ...base, asset: "app" })).rejects.toThrow(/Several assets are named `app`/);
    expect(fake.state.assets.size).toBe(2);
  });

  it("fails instead of applying the config file's asset to a different one", async () => {
    const configured = fake.addAsset({ name: "app" });
    fake.addAsset({ name: "other-app" });
    expect(() =>
      run(
        { ...base, asset: "other-app" },
        `version: 1\nasset:\n  id: ${configured.id}\n  name: app\n`,
      ),
    ).toThrow(/doesn't match the config file's asset/);
    expect(fake.calls("PUT", "/assets/")).toHaveLength(0);
  });

  it("accepts repository.upload set inside the config file's asset", async () => {
    const asset = fake.addAsset({ name: "app" });
    const { "repository-upload": _, ...inputs } = base;
    const result = await run(
      { ...inputs, asset: asset.id, start: "false" },
      "version: 1\nasset:\n  repository:\n    upload: false\n",
    );
    expect(result.assetId).toBe(asset.id);
  });

  it("requires repository-upload, even with start: false", async () => {
    const asset = fake.addAsset({ name: "app" });
    const { "repository-upload": _, ...inputs } = base;
    expect(() => run({ ...inputs, asset: asset.id, start: "false" })).toThrow(
      /Set `repository-upload` to true or false/,
    );
  });

  it("accepts repository.upload from the config file instead", async () => {
    const asset = fake.addAsset({ name: "app" });
    const { "repository-upload": _, ...inputs } = base;
    const result = await run(
      { ...inputs, asset: asset.id, start: "false" },
      "version: 1\nrepository:\n  upload: false\n",
    );
    expect(result.assetId).toBe(asset.id);
  });
});

describe("assess: start URL host in the DNS boundary rules", () => {
  it("adds the start host as an allow-attack rule when it is missing", async () => {
    const asset = fake.addAsset({ name: "app", dnsBoundaryRules: [] });
    await run({ ...base, asset: asset.id });
    expect(asset.dnsBoundaryRules).toMatchObject([
      { filter: "staging.example.com", action: "allow-attack", includeSubdomains: false },
    ]);
    expect(String(asset.dnsBoundaryRules?.[0]?.["id"])).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("lets a configured rule for the same host win", async () => {
    const asset = fake.addAsset({ name: "app", dnsBoundaryRules: [] });
    await run(
      { ...base, asset: asset.id },
      "version: 1\nassets:\n  app:\n    dnsBoundaryRules:\n      - { filter: staging.example.com, action: allow-attack, includeSubdomains: true }\n",
    );
    expect(asset.dnsBoundaryRules).toMatchObject([
      { filter: "staging.example.com", includeSubdomains: true },
    ]);
    expect(asset.dnsBoundaryRules).toHaveLength(1);
  });

  it("doesn't rewrite an existing rule for the start host", async () => {
    const asset = fake.addAsset({
      name: "app",
      dnsBoundaryRules: [
        {
          id: "rule-console",
          type: "glob",
          filter: "staging.example.com",
          action: "allow-attack",
          includeSubdomains: true,
        },
      ],
    });
    await run({ ...base, asset: asset.id });
    expect(fake.calls("PUT", "/assets/")).toHaveLength(0);
    expect(asset.dnsBoundaryRules).toMatchObject([{ id: "rule-console", includeSubdomains: true }]);
  });

  it("treats a missing start host rule on a locked asset as a config change", async () => {
    const asset = fake.addAsset({ name: "app", dnsBoundaryRules: [] });
    fake.addAssessment(asset.id, "report-ready");
    await expect(run({ ...base, asset: asset.id })).rejects.toThrow(
      /dnsBoundaryRules \(\+staging\.example\.com\)/,
    );
  });
});

describe("assess: single-asset config file", () => {
  it("creates and assesses the asset defined by a top-level asset", async () => {
    await run(
      base,
      "version: 1\nasset:\n  sku: standard-sku\n  startUrl: https://single.example.com\n  maxRequestsPerSecond: 7\n",
    );
    const [asset] = [...fake.state.assets.values()];
    expect(asset).toMatchObject({ name: "single.example.com", maxRequestsPerSecond: 7 });
    expect(fake.calls("POST", `/assets/${asset?.id}/assessments`)).toHaveLength(1);
  });
});

describe("assess: existing unlocked asset", () => {
  it("leaves an up-to-date asset alone, warns about the name lookup, and starts", async () => {
    const asset = fake.addAsset({ name: "staging.example.com" });
    const result = await run({
      ...base,
      "start-url": "https://staging.example.com/",
      preflight: "auto",
    });
    expect(fake.calls("PUT", "/assets/")).toHaveLength(0);
    expect(fake.calls("POST", `/assets/${asset.id}/checks`)).toHaveLength(0);
    expect(
      logger.messages("warning").some((m) => m.includes("Pin it by setting `asset` to its ID")),
    ).toBe(true);
    expect(result).toMatchObject({
      configChanged: false,
      preflightStatus: "passed",
      assessmentId: expect.any(String),
    });
  });

  it("re-runs the checks by default (preflight: always)", async () => {
    const asset = fake.addAsset({ name: "app" });
    await run({ ...base, asset: asset.id });
    expect(fake.calls("POST", `/assets/${asset.id}/checks`)).toHaveLength(1);
  });

  it("lets the config file choose preflight when the input is unset", async () => {
    const asset = fake.addAsset({ name: "app" });
    await run({ ...base, asset: asset.id }, "version: 1\npreflight: auto\n");
    expect(fake.calls("POST", `/assets/${asset.id}/checks`)).toHaveLength(0);
  });

  it("creates config credentials, then re-runs checks once", async () => {
    const asset = fake.addAsset({ name: "app" });
    await run(
      { ...base, asset: asset.id },
      "version: 1\nassets:\n  app:\n    credentials:\n      - { name: Admin, type: username-password, username: admin, password: '${PW}' }\n",
      { PW: "hunter2" },
    );
    expect([...fake.state.credentials.values()].map((c) => [c.name, c.password])).toEqual([
      ["Admin", "hunter2"],
    ]);
    expect(logger.masked.has("hunter2")).toBe(true);
    expect(fake.calls("POST", `/assets/${asset.id}/checks`)).toHaveLength(1);
  });

  it("fails preflight without starting when checks are invalid", async () => {
    fake.state.options.checkOutcome = "invalid";
    const asset = fake.addAsset({ name: "app" });
    const error = await run({ ...base, asset: asset.id, preflight: "always" }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(PreflightFailed);
    expect((error as PreflightFailed).message).toMatch(
      /✗ assetReachable\s+invalid\s+Start URL unreachable/,
    );
    expect((error as PreflightFailed).result.preflightStatus).toBe("failed");
    expect(fake.calls("POST", `/assets/${asset.id}/assessments`)).toHaveLength(0);
  });

  it("runs preflight only with start: false", async () => {
    const asset = fake.addAsset({ name: "app" });
    const result = await run({
      ...base,
      asset: asset.id,
      start: "false",
      preflight: "always",
    });
    expect(result).toMatchObject({ preflightStatus: "passed" });
    expect(result.assessmentId).toBeUndefined();
  });
});

describe("assess: waiting for checks", () => {
  function runWithClock(inputs: Record<string, string>, onPoll?: (elapsedMs: number) => void) {
    let clock = 0;
    const options = resolveAssessOptions({
      inputs: new Inputs((n) => ({ ...base, ...inputs })[n] ?? ""),
      config: undefined,
      selected: selectAsset(undefined, parseAssetInput(undefined, inputs["asset"])),
      repository: "acme/app",
      workspace: "/tmp",
    });
    const client = new XbowClient({
      apiKey: "k",
      baseUrl: BASE,
      action: "assess",
      logger,
      retryDelayMs: 1,
    });
    return runAssess(options, {
      client,
      logger,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        onPoll?.(clock);
      },
    });
  }

  it("waits up to 20 minutes by default and reports a timeout as a timeout", async () => {
    fake.state.options.slowDnsCheck = true;
    const asset = fake.addAsset({ name: "app" });
    const error = await runWithClock({ asset: asset.id, preflight: "always" }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(PreflightFailed);
    const message = (error as PreflightFailed).message;
    expect(message).toMatch(/^Asset checks didn't finish within 20m 0[0-9]s \(preflightTimeout\)/);
    expect(message).toContain("Still running: dnsBoundaryRules.");
    expect(logger.messages("info")).toContain("Waiting up to 20m 00s for asset checks");
    expect(
      logger.messages("info").filter((m) => m.includes("still waiting for dnsBoundaryRules"))
        .length,
    ).toBeGreaterThanOrEqual(19);
  });

  it("starts the assessment once a slow check finishes", async () => {
    fake.state.options.slowDnsCheck = true;
    const asset = fake.addAsset({ name: "app" });
    const result = await runWithClock({ asset: asset.id, preflight: "always" }, (elapsed) => {
      if (elapsed >= 7 * 60_000)
        asset.checks.dnsBoundaryRules = { state: "valid", message: "DNS boundary check complete" };
    });
    expect(result).toMatchObject({ preflightStatus: "passed", assessmentId: expect.any(String) });
    expect(
      logger.messages("info").some((m) => /^\[7m 0\ds\] dnsBoundaryRules: valid$/.test(m)),
    ).toBe(true);
  });

  it("explains why an unchecked credentials check passes", async () => {
    const asset = fake.addAsset({ name: "app" });
    await run({ ...base, asset: asset.id, preflight: "always" });
    expect(logger.messages("info").join("\n")).toContain(
      "credentials       unchecked  not needed: the asset has no credentials",
    );
  });
});

describe("assess: assessments already on the asset", () => {
  it("skips when one is running (on-existing: skip)", async () => {
    const asset = fake.addAsset({ name: "app" });
    const running = fake.addAssessment(asset.id, "running");
    const result = await run({ ...base, asset: asset.id });
    expect(result).toMatchObject({
      skipped: true,
      assessmentId: running.id,
      assessmentStatus: "running",
    });
    expect(fake.calls("POST", `/assets/${asset.id}/assessments`)).toHaveLength(0);
  });

  it("fails before spending credits when a locked asset's config differs", async () => {
    const asset = fake.addAsset({ name: "app" });
    fake.addAssessment(asset.id, "report-ready");
    await expect(
      run({ ...base, asset: asset.id, "start-url": "https://new.example.com" }),
    ).rejects.toThrow(/completed assessment.*\n\s+- startUrl[\s\S]*onLockedChange: warn/);
    expect(fake.calls("PUT", "/assets/")).toHaveLength(0);
    expect(fake.calls("POST", `/assets/${asset.id}/assessments`)).toHaveLength(0);
  });

  it("assesses with the frozen config with onLockedChange: warn, gating on the existing checks", async () => {
    const asset = fake.addAsset({ name: "app" });
    fake.addAssessment(asset.id, "succeeded");
    const result = await run(
      {
        ...base,
        asset: asset.id,
        "start-url": "https://new.example.com",
        preflight: "always",
      },
      "version: 1\nonLockedChange: warn\n",
    );
    expect(fake.calls("POST", `/assets/${asset.id}/checks`)).toHaveLength(0);
    expect(result).toMatchObject({
      assetLocked: true,
      preflightStatus: "passed",
      assessmentId: expect.any(String),
    });
  });

  it("creates a replacement asset with onLockedChange: new-asset", async () => {
    const asset = fake.addAsset({ name: "app", maxRequestsPerSecond: 25 });
    fake.addAssessment(asset.id, "report-ready");
    const result = await run(
      {
        ...base,
        asset: asset.id,
        "start-url": "https://new.example.com",
      },
      "version: 1\nonLockedChange: new-asset\n",
    );
    const replacement = fake.state.assets.get(result.assetId);
    expect(replacement?.name).toBe("app #2");
    expect(replacement?.startUrl).toBe("https://new.example.com/");
    expect(replacement?.maxRequestsPerSecond).toBe(25);
    expect(result.assessmentId).toBeDefined();
  });

  it("adopts an assessment whose create POST failed after it started", async () => {
    fake.state.options.failCreateAfterCommit = 1;
    const asset = fake.addAsset({ name: "app" });
    const result = await run({ ...base, asset: asset.id });
    expect(fake.state.assessments).toHaveLength(1);
    expect(result.assessmentId).toBe(fake.state.assessments[0]?.id);
  });
});

describe("assess: source upload", () => {
  const SHA = "abc1234def5678abc1234def5678abc1234def5";

  function runUpload(inputs: Record<string, string>, configYaml?: string, onSleep?: () => void) {
    const config = configYaml ? parseConfig(configYaml, "config", {}, logger) : undefined;
    const options = resolveAssessOptions({
      inputs: new Inputs((n) => ({ ...base, "repository-upload": "true", ...inputs })[n] ?? ""),
      config,
      selected: selectAsset(config, parseAssetInput(config, inputs["asset"])),
      repository: "acme/app",
      workspace: "/tmp",
    });
    const archived: string[][] = [];
    const result = runAssess(options, {
      client: new XbowClient({
        apiKey: "k",
        baseUrl: BASE,
        action: "assess",
        logger,
        retryDelayMs: 1,
      }),
      logger,
      sleep: async () => onSleep?.(),
      checksPollMs: 0,
      head: async () => SHA,
      archive: async (args) => {
        archived.push(args.pathspecs);
        return new Uint8Array(9 * 1024 * 1024 + 5);
      },
    });
    return { result, archived };
  }

  const existingUpload = (name: string, status: string, createdAt: string, type = "source") =>
    fake.state.resources.push({
      id: `resource-${name}-${status}`,
      name,
      fileName: `${type}.tar.gz`,
      type,
      status,
      createdAt,
    });

  it("uploads a missing archive as ${reponame}-${shortsha} in parts and attaches it", async () => {
    const asset = fake.addAsset({ name: "app" });
    const { result, archived } = runUpload({
      asset: asset.id,
      "repository-path": "services/api",
    });
    const { assessmentId } = await result;

    expect(archived).toEqual([[":(literal)services/api"]]);
    const uploaded = fake.state.resources.find((r) => r["name"] === "app-abc1234");
    expect(uploaded).toMatchObject({
      type: "source",
      status: "ready",
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect([...fake.state.uploadedParts.get(String(uploaded?.["id"]))!.values()]).toEqual([
      8 * 1024 * 1024,
      1024 * 1024 + 5,
    ]);
    expect(fake.state.assessments.find((a) => a.id === assessmentId)?.resourceIds).toEqual([
      uploaded?.["id"],
    ]);
  });

  it("logs the commit, processing progress and the final ready status", async () => {
    fake.state.options.uploadProcessing = { polls: 2, outcome: "ready" };
    const asset = fake.addAsset({ name: "app" });
    await runUpload({ asset: asset.id }).result;
    const id = String(fake.state.resources[0]?.["id"]);
    const info = logger.messages("info");
    expect(info).toContain(
      `Uploaded and committed source app-abc1234 (9.0 MB, 2 parts) as resource ${id}; waiting for XBOW to process it`,
    );
    expect(info).toContain(
      "XBOW is processing the source upload app-abc1234: processing: Processed 512 KB / 1 MB",
    );
    expect(info).toContain(`XBOW finished processing the source upload app-abc1234 (${id}): ready`);
  });

  it("fails with XBOW's reason when processing fails", async () => {
    fake.state.options.uploadProcessing = {
      polls: 1,
      outcome: "failed",
      message: "SHA-256 checksum mismatch.",
    };
    const asset = fake.addAsset({ name: "app" });
    await expect(runUpload({ asset: asset.id }).result).rejects.toThrow(
      "XBOW could not process the source upload app-abc1234 (failed): SHA-256 checksum mismatch.",
    );
  });

  it("reuses the upload when XBOW already has this commit", async () => {
    const asset = fake.addAsset({ name: "app" });
    existingUpload("app-abc1234", "ready", "2026-01-01T00:00:00Z");
    const { result, archived } = runUpload({ asset: asset.id });
    const { assessmentId } = await result;

    expect(archived).toEqual([]);
    expect(fake.calls("POST", "/organizations/org-1/resources")).toHaveLength(0);
    expect(fake.state.assessments.find((a) => a.id === assessmentId)?.resourceIds).toEqual([
      "resource-app-abc1234-ready",
    ]);
    expect(logger.messages("info")).toContain(
      "Using the existing source upload app-abc1234 (resource-app-abc1234-ready)",
    );
  });

  it("waits for an upload that is still processing, and re-uploads a failed one", async () => {
    const asset = fake.addAsset({ name: "app" });
    existingUpload("app-abc1234", "processing", "2026-01-01T00:00:00Z");
    const processing = fake.state.resources[0]!;
    const pending = runUpload({ asset: asset.id }, undefined, () => {
      processing["status"] = "ready";
    });
    await pending.result;
    expect(pending.archived).toEqual([]);

    fake.state.resources.length = 0;
    fake.state.assessments.length = 0;
    existingUpload("app-abc1234", "failed", "2026-01-01T00:00:00Z");
    const retry = runUpload({ asset: asset.id });
    await retry.result;
    expect(retry.archived).toHaveLength(1);
    expect(
      fake.state.resources.filter((r) => r["name"] === "app-abc1234" && r["status"] === "ready"),
    ).toHaveLength(1);
  });

  it("doesn't upload with start: false, and says why", async () => {
    const asset = fake.addAsset({ name: "app" });
    const { result, archived } = runUpload({ asset: asset.id, start: "false" });
    expect((await result).assessmentId).toBeUndefined();
    expect(archived).toEqual([]);
    expect(fake.state.resources).toEqual([]);
    expect(logger.messages("warning")).toContain(
      "Not uploading the source or documentation: uploads only happen when the action starts an " +
        "assessment, and start is false. Set start: true to upload them and attach them to the assessment.",
    );
  });

  it("uploads before the config and preflight steps when starting", async () => {
    const asset = fake.addAsset({ name: "app" });
    await runUpload({ asset: asset.id, preflight: "always" }).result;
    const order = fake.state.requests
      .map((r) => `${r.method} ${r.path.replace(/\?.*$/, "")}`)
      .filter((c) => /resources|\/checks$|\/assessments$/.test(c) && !c.startsWith("GET"));
    expect(order[0]).toBe("POST /api/v1/organizations/org-1/resources");
    expect(order.indexOf(`POST /api/v1/assets/${asset.id}/checks`)).toBeGreaterThan(0);
    expect(order.at(-1)).toBe(`POST /api/v1/assets/${asset.id}/assessments`);
  });

  it("deletes older uploads for the repository but never the one in use", async () => {
    const asset = fake.addAsset({ name: "app" });
    existingUpload("app-abc1234", "ready", "2026-01-01T00:00:00Z");
    existingUpload("app-1111111", "ready", "2026-03-01T00:00:00Z");
    existingUpload("app-2222222", "ready", "2026-02-01T00:00:00Z");
    existingUpload("other-3333333", "ready", "2026-02-01T00:00:00Z");
    existingUpload("app-abc1234-docs", "ready", "2026-02-01T00:00:00Z", "documentation");
    await runUpload({ asset: asset.id }).result;
    const deleted = fake.state.resources
      .filter((r) => r["status"] === "deleted")
      .map((r) => String(r["name"]))
      .sort((a, b) => a.localeCompare(b));
    expect(deleted).toEqual(["app-1111111", "app-2222222"]);
  });

  it("names documentation uploads ${reponame}-${shortsha}-docs", async () => {
    const asset = fake.addAsset({ name: "app" });
    await runUpload(
      { asset: asset.id, "repository-upload": "false" },
      "version: 1\nasset:\n  assessment:\n    documentation: [openapi.yaml]\n",
    ).result;
    expect(fake.state.resources.map((r) => [r["name"], r["type"]])).toEqual([
      ["app-abc1234-docs", "documentation"],
    ]);
  });
});

describe("assess: wait and uploads", () => {
  it("waits for completion and counts findings", async () => {
    const asset = fake.addAsset({ name: "app" });
    let polls = 0;
    const assessmentFindings = (assessmentId: string) => {
      fake.addFinding({ assetId: asset.id, assessmentId });
      fake.addFinding({ assetId: asset.id, assessmentId });
      fake.addFinding({ assetId: asset.id, assessmentId: "older-assessment" });
    };
    const config = undefined;
    const options = resolveAssessOptions({
      inputs: new Inputs((n) => ({ ...base, asset: asset.id, wait: "true" })[n] ?? ""),
      config,
      selected: selectAsset(config, parseAssetInput(config, asset.id)),
      repository: "acme/app",
      workspace: "/tmp",
    });
    const client = new XbowClient({ apiKey: "k", baseUrl: BASE, action: "assess", logger });
    const result = await runAssess(options, {
      client,
      logger,
      checksPollMs: 0,
      sleep: async () => {
        if (++polls === 2) {
          for (const a of fake.state.assessments) {
            a.state = "report-ready";
            assessmentFindings(a.id);
          }
        }
      },
    });
    expect(result).toMatchObject({ assessmentStatus: "report-ready", findingsCount: 2 });
  });
});
