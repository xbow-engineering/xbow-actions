import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { parseAssetInput, selectAsset } from "../../src/core/config/load.js";
import { createGitHub } from "../../src/core/github.js";
import { Inputs } from "../../src/core/inputs.js";
import { trustedAuthors } from "../../src/core/issues.js";
import { MemoryLogger } from "../../src/core/logger.js";
import { XbowClient } from "../../src/core/xbow/client.js";
import { buildMatrix, fixBranch, openFixBranches } from "../../src/findings/matrix.js";
import { resolveFindingsOptions } from "../../src/findings/options.js";
import { listTracked, syncFindings } from "../../src/findings/sync.js";
import { createFakeGitHub, GITHUB_API, testFetch } from "../helpers/fake-github.js";
import { BASE, createFakeXbow } from "../helpers/fake-xbow.js";

let xbowFake: ReturnType<typeof createFakeXbow>;
let gh: ReturnType<typeof createFakeGitHub>;
let logger: MemoryLogger;
let asset: { id: string; name: string };

beforeEach(() => {
  xbowFake = createFakeXbow();
  gh = createFakeGitHub();
  xbowFake.server.use(...gh.handlers);
  xbowFake.server.listen({ onUnhandledFrame: "error" });
  const a = xbowFake.addAsset({ name: "staging" });
  asset = { id: a.id, name: a.name };
  logger = new MemoryLogger();
});
afterEach(() => xbowFake.server.close());

const options = (inputs: Record<string, string> = {}) =>
  resolveFindingsOptions({
    inputs: new Inputs(
      (n) =>
        ({
          "api-key": "k",
          "org-id": "org-1",
          "github-token": "t",
          ...inputs,
        })[n] ?? "",
    ),
    config: undefined,
    selected: selectAsset(undefined, parseAssetInput(undefined, inputs["asset"] ?? asset.id)),
  });

const xbow = () => new XbowClient({ apiKey: "k", baseUrl: BASE, action: "findings", logger });
const matrix = (
  opts: ReturnType<typeof options>,
  extra: {
    publicRepo?: boolean;
    issues?: Map<string, { number: number; state: string }>;
    openBranches?: Set<string>;
  } = {},
) =>
  buildMatrix(opts, asset, {
    xbow: xbow(),
    logger,
    organizationId: "org-1",
    consoleOrigin: "https://console.xbow.com",
    publicRepo: extra.publicRepo ?? false,
    ...(extra.issues ? { issues: extra.issues } : {}),
    ...(extra.openBranches ? { openBranches: extra.openBranches } : {}),
  });

const github = () =>
  createGitHub({
    token: "t",
    baseUrl: GITHUB_API,
    logger,
    action: "findings",
    throttle: false,
    fetch: testFetch,
  });

describe("findings matrix", () => {
  it("lists only matching findings, highest severity first, with redacted details", async () => {
    const critical = xbowFake.addFinding({
      assetId: asset.id,
      severity: "critical",
      name: "RCE in @admin upload",
    });
    xbowFake.addFinding({ assetId: asset.id, severity: "high", name: "SQLi" });
    xbowFake.addFinding({
      assetId: asset.id,
      severity: "critical",
      state: "fixed",
      name: "Already fixed",
    });
    xbowFake.addFinding({
      assetId: asset.id,
      severity: "critical",
      state: "untriaged",
      name: "Not triaged",
    });

    const entries = await matrix(options({ "min-severity": "critical", "create-issues": "false" }));

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: critical.id,
      name: "RCE in @​admin upload",
      severity: "critical",
      issue: null,
      branch: `xbow/fix-${critical.id}`,
      title: "Fix critical finding: RCE in @​admin upload",
      url: `https://console.xbow.com/v2/organizations/org-1/assets/${asset.id}/findings/${critical.id}`,
    });
    expect(entries[0]?.details).toContain("Authorization: [REDACTED]");
    expect(entries[0]?.details).not.toContain("abcdefghijklmnop");
    expect(entries[0]?.details).not.toContain("Instructions for coding agents");
  });

  it("caps the matrix at max-issues-per-run", async () => {
    for (let i = 0; i < 5; i++) xbowFake.addFinding({ assetId: asset.id, name: `F${i}` });
    expect(await matrix(options({ "max-issues-per-run": "3" }))).toHaveLength(3);
  });

  it("is summary-only on public repositories", async () => {
    xbowFake.addFinding({ assetId: asset.id });
    const [entry] = await matrix(options(), { publicRepo: true });
    expect(entry?.details).toContain("not shown because this repository is public");
    expect(entry?.details).not.toContain("GET /search");
  });

  it("links open issues and leaves out findings whose issue is closed", async () => {
    const open = xbowFake.addFinding({ assetId: asset.id, name: "Open one" });
    const closedByPerson = xbowFake.addFinding({ assetId: asset.id, name: "Closed one" });
    const github = createGitHub({
      token: "t",
      baseUrl: GITHUB_API,
      logger,
      action: "findings",
      throttle: false,
      fetch: testFetch,
    });
    const deps = {
      xbow: xbow(),
      github,
      logger,
      owner: gh.owner,
      repo: gh.repo,
      identity: "github-actions[bot]",
      publicRepo: false,
      consoleOrigin: "https://console.xbow.com",
    };
    const opts = options();
    await syncFindings(opts, asset, deps);
    const closedIssue = [...gh.state.issues.values()].find((i) => i.title.includes("Closed one"))!;
    Object.assign(closedIssue, { state: "closed", closed_by: { login: "octocat" } });

    const tracked = await listTracked(deps, asset.id, trustedAuthors("github-actions[bot]"));
    const issues = new Map(
      [...tracked].map(([id, { issue }]) => [id, { number: issue.number, state: issue.state }]),
    );
    const entries = await matrix(opts, { issues });

    expect(entries.map((e) => e.id)).toEqual([open.id]);
    expect(entries[0]?.issue).toBe(
      [...gh.state.issues.values()].find((i) => i.title.includes("Open one"))?.number,
    );
    expect(entries.some((e) => e.id === closedByPerson.id)).toBe(false);
  });

  it("leaves out findings that already have an open fix pull request", async () => {
    const inProgress = xbowFake.addFinding({ assetId: asset.id, name: "Being fixed" });
    const todo = xbowFake.addFinding({ assetId: asset.id, name: "To fix" });
    gh.state.openPulls.push(
      { number: 7, head: { ref: fixBranch(inProgress.id) } },
      { number: 8, head: { ref: "feature/unrelated" } },
    );

    const openBranches = await openFixBranches(github(), gh.owner, gh.repo, logger);
    expect(openBranches).toEqual(new Set([fixBranch(inProgress.id)]));
    const entries = await matrix(options(), openBranches ? { openBranches } : {});

    expect(entries.map((e) => e.id)).toEqual([todo.id]);
    expect(logger.messages().join("\n")).toMatch(
      /1 finding\(s\) already have an open fix pull request/,
    );
  });

  it("keeps every finding when pull requests can't be read", async () => {
    gh.state.pullsForbidden = true;
    expect(await openFixBranches(github(), gh.owner, gh.repo, logger)).toBeUndefined();
    expect(logger.messages().join("\n")).toMatch(/Grant pull-requests: read/);
  });

  it("keeps details small enough for an environment variable or action input", async () => {
    xbowFake.addFinding({ assetId: asset.id, evidence: "é".repeat(200_000) });
    const [entry] = await matrix(options());
    const bytes = Buffer.byteLength(JSON.stringify(entry?.details), "utf8");
    expect(bytes).toBeLessThanOrEqual(60_000);
    expect(bytes).toBeGreaterThan(50_000);
    expect(entry?.details).toMatch(/Details shortened; see the finding in XBOW\._$/);
  });

  it("doesn't need agent-token when only listing", () => {
    expect(() => options({ "create-issues": "false", assignees: "copilot" })).not.toThrow();
    expect(() => options({ assignees: "copilot" })).toThrow(/needs `agent-token`/);
  });
});
