import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { createGitHub } from "../../src/core/github.js";
import { findingMarker, LABELS, MANAGED_BEGIN, MANAGED_END } from "../../src/core/issues.js";
import { Inputs } from "../../src/core/inputs.js";
import { MemoryLogger } from "../../src/core/logger.js";
import { XbowClient } from "../../src/core/xbow/client.js";
import { AgentAssigner } from "../../src/findings/agents.js";
import { resolveFindingsOptions } from "../../src/findings/options.js";
import { syncFindings } from "../../src/findings/sync.js";
import { parseAssetInput, selectAsset } from "../../src/core/config/load.js";
import { createFakeGitHub, GITHUB_API, testFetch } from "../helpers/fake-github.js";
import { BASE, createFakeXbow } from "../helpers/fake-xbow.js";

let xbowFake: ReturnType<typeof createFakeXbow>;
let gh: ReturnType<typeof createFakeGitHub>;
let logger: MemoryLogger;
let asset: { id: string; name: string };

function setup(github: Parameters<typeof createFakeGitHub>[0] = {}) {
  xbowFake = createFakeXbow();
  gh = createFakeGitHub(github);
  xbowFake.server.use(...gh.handlers);
  xbowFake.server.listen({ onUnhandledFrame: "error" });
  const a = xbowFake.addAsset({ name: "staging" });
  asset = { id: a.id, name: a.name };
}

beforeEach(() => {
  logger = new MemoryLogger();
  setup();
});
afterEach(() => xbowFake.server.close());

async function sync(inputs: Record<string, string> = {}, publicRepo = false) {
  const options = resolveFindingsOptions({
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
  const github = createGitHub({
    token: "t",
    baseUrl: GITHUB_API,
    logger,
    action: "findings",
    throttle: false,
    fetch: testFetch,
  });
  const agents = options.agent
    ? new AgentAssigner(
        createGitHub({
          token: "pat",
          baseUrl: GITHUB_API,
          logger,
          action: "findings",
          throttle: false,
          fetch: testFetch,
        }),
        gh.owner,
        gh.repo,
      )
    : undefined;
  return syncFindings(options, asset, {
    xbow: new XbowClient({
      apiKey: "k",
      baseUrl: BASE,
      action: "findings",
      logger,
      retryDelayMs: 1,
    }),
    github,
    ...(agents ? { agents } : {}),
    logger,
    owner: gh.owner,
    repo: gh.repo,
    identity: "github-actions[bot]",
    publicRepo,
    consoleOrigin: "https://console.xbow.com",
  });
}

const issues = () => [...gh.state.issues.values()];
const labelsOf = (n: number) => gh.state.issues.get(n)!.labels.map((l) => l.name);

describe("findings: creating issues", () => {
  it("creates issues for matching findings, highest severity first, and links them in XBOW", async () => {
    const medium = xbowFake.addFinding({
      assetId: asset.id,
      severity: "medium",
      name: "Open redirect",
    });
    const critical = xbowFake.addFinding({ assetId: asset.id, severity: "critical", name: "RCE" });
    xbowFake.addFinding({ assetId: asset.id, severity: "low", name: "Too low" });
    xbowFake.addFinding({
      assetId: asset.id,
      severity: "high",
      state: "untriaged",
      name: "Not triaged",
    });

    const result = await sync({ labels: "security" });

    expect(result).toMatchObject({ created: 2, remaining: 0 });
    expect(issues().map((i) => i.title)).toEqual([
      "[XBOW][critical] RCE",
      "[XBOW][medium] Open redirect",
    ]);
    const [first] = issues();
    expect(first?.body?.startsWith(findingMarker(asset.id, critical.id))).toBe(true);
    expect(first?.body).toContain(MANAGED_BEGIN);
    expect(labelsOf(first!.number)).toEqual([
      "xbow",
      "xbow:severity:critical",
      "xbow:asset:staging",
      "security",
    ]);
    expect(gh.state.labels.has("xbow:severity:medium")).toBe(true);
    expect(xbowFake.state.findings.get(medium.id)).toMatchObject({
      externalTicketReference: expect.stringContaining("/issues/2"),
      externalWorkflowState: "not-started",
    });
  });

  it("is idempotent: a second run creates nothing", async () => {
    xbowFake.addFinding({ assetId: asset.id });
    await sync();
    const again = await sync();
    expect(again).toMatchObject({ created: 0, updated: 0 });
    expect(issues()).toHaveLength(1);
  });

  it("caps new issues per run and reports the rest", async () => {
    for (let i = 0; i < 5; i++) xbowFake.addFinding({ assetId: asset.id, name: `F${i}` });
    expect(await sync({ "max-issues-per-run": "2" })).toMatchObject({ created: 2, remaining: 3 });
    expect(await sync({ "max-issues-per-run": "2" })).toMatchObject({ created: 2, remaining: 1 });
  });

  it("limits new issues to one assessment when assessment-id is set", async () => {
    xbowFake.addFinding({ assetId: asset.id, assessmentId: "a-1", name: "In it" });
    xbowFake.addFinding({ assetId: asset.id, assessmentId: "a-0", name: "Older" });
    await sync({ "assessment-id": "a-1" });
    expect(issues().map((i) => i.title)).toEqual(["[XBOW][high] In it"]);
  });

  it("ignores forged issues from untrusted authors and creates its own", async () => {
    const f = xbowFake.addFinding({ assetId: asset.id });
    gh.addIssue({
      user: { login: "mallory" },
      labels: [{ name: "xbow" }],
      body: findingMarker(asset.id, f.id),
    });
    await sync();
    expect(issues()).toHaveLength(2);
    expect(logger.messages("warning").some((m) => m.includes("created by mallory"))).toBe(true);
  });
});

describe("findings: lifecycle", () => {
  it("closes the issue when XBOW marks the finding fixed, and reopens it if it comes back", async () => {
    const f = xbowFake.addFinding({ assetId: asset.id });
    await sync();
    f.state = "fixed";
    expect(await sync()).toMatchObject({ closed: 1 });
    const issue = issues()[0]!;
    expect(issue).toMatchObject({ state: "closed", state_reason: "completed" });
    expect(xbowFake.state.findings.get(f.id)?.externalWorkflowState).toBe("completed");

    f.state = "open";
    expect(await sync()).toMatchObject({ reopened: 1 });
    expect(issue.state).toBe("open");
  });

  it("leaves issues closed by a person closed", async () => {
    const f = xbowFake.addFinding({ assetId: asset.id });
    await sync();
    const issue = issues()[0]!;
    Object.assign(issue, {
      state: "closed",
      state_reason: "not_planned",
      closed_by: { login: "octocat" },
    });
    expect(await sync()).toMatchObject({ reopened: 0 });
    expect(issue.state).toBe("closed");
    expect(labelsOf(issue.number)).toContain(LABELS.wontFix);
    expect(f.state).toBe("open");
  });

  it("refreshes the managed section only, keeping people's notes, and comments on severity changes", async () => {
    const f = xbowFake.addFinding({ assetId: asset.id, severity: "high" });
    await sync();
    const issue = issues()[0]!;
    issue.body = `${issue.body}\nNotes from the team: repro on staging only.`;
    Object.assign(f, { severity: "low", updatedAt: "2026-02-01T00:00:00Z" });

    expect(await sync()).toMatchObject({ updated: 1, closed: 0 });
    expect(issue.title).toBe("[XBOW][low] SQL injection in /search");
    expect(issue.body).toContain("Notes from the team");
    expect(issue.body!.indexOf(MANAGED_END)).toBeLessThan(
      issue.body!.indexOf("Notes from the team"),
    );
    expect(labelsOf(issue.number)).toContain("xbow:severity:low");
    expect(labelsOf(issue.number)).not.toContain("xbow:severity:high");
    expect(issue.comments.at(-1)?.body).toContain(
      "lowered the severity of this finding from **high** to **low**",
    );
  });

  it("reopens a fix-closed issue when XBOW's re-test still finds the vulnerability", async () => {
    const f = xbowFake.addFinding({ assetId: asset.id });
    await sync();
    const issue = issues()[0]!;
    const retest = xbowFake.addAssessment(asset.id, "running");
    Object.assign(issue, {
      state: "closed",
      state_reason: "completed",
      closed_by: { login: "dev" },
    });
    issue.labels.push({ name: LABELS.verifying });
    issue.comments.push({
      id: 99,
      user: { login: "github-actions[bot]" },
      body: `<!-- xbow-verify:v1:${retest.id} -->`,
    });

    await sync();
    expect(issue.state).toBe("closed");

    retest.state = "report-ready";
    expect(await sync()).toMatchObject({ reopened: 1 });
    expect(issue.state).toBe("open");
    expect(labelsOf(issue.number)).not.toContain(LABELS.verifying);
    expect(issue.comments.at(-1)?.body).toContain("still **open**");
    expect(f.state).toBe("open");
  });

  it("confirms the fix when a fix-closed issue's finding becomes fixed", async () => {
    const f = xbowFake.addFinding({ assetId: asset.id });
    await sync();
    const issue = issues()[0]!;
    Object.assign(issue, { state: "closed", closed_by: { login: "dev" } });
    issue.labels.push({ name: LABELS.verifying });
    f.state = "fixed";
    await sync();
    expect(issue.state).toBe("closed");
    expect(labelsOf(issue.number)).not.toContain(LABELS.verifying);
    expect(issue.comments.at(-1)?.body).toContain("XBOW confirmed the fix");
  });
});

describe("findings: assignment", () => {
  it("rejects more than one agent, and an agent without agent-token", async () => {
    await expect(sync({ assignees: "copilot, claude", "agent-token": "pat" })).rejects.toThrow(
      /at most one coding agent/,
    );
    await expect(sync({ assignees: "copilot" })).rejects.toThrow(/needs `agent-token`/);
  });

  it("assigns humans and the agent, keeping the humans", async () => {
    xbowFake.server.close();
    setup({ actors: [{ login: "copilot-swe-agent", id: "BOT_copilot" }] });
    xbowFake.addFinding({ assetId: asset.id });
    await sync({ assignees: "@octocat, copilot", "agent-token": "pat" });
    const issue = issues()[0]!;
    expect(issue.assignees.map((a) => a.login)).toEqual(["octocat"]);
    expect(gh.state.assignedActors.get(issue.node_id)).toEqual(["U_octocat", "BOT_copilot"]);
  });

  it("keeps the issue and labels it when the agent isn't available", async () => {
    xbowFake.addFinding({ assetId: asset.id });
    const result = await sync({ assignees: "claude", "agent-token": "pat" });
    expect(result.created).toBe(1);
    expect(labelsOf(issues()[0]!.number)).toContain(LABELS.agentFailed);
    expect(
      logger
        .messages("warning")
        .some((m) => m.includes("`claude` is not an assignable coding agent")),
    ).toBe(true);
  });
});

describe("findings: public repositories", () => {
  it("posts summary-only issues", async () => {
    xbowFake.addFinding({ assetId: asset.id });
    await sync({}, true);
    const body = issues()[0]!.body!;
    expect(body).toContain("not shown because this repository is public");
    expect(body).not.toContain("Authorization");
  });
});
