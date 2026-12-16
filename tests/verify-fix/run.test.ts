import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { createGitHub, type RepoContext } from "../../src/core/github.js";
import { findingMarker, LABELS } from "../../src/core/issues.js";
import { MemoryLogger } from "../../src/core/logger.js";
import { XbowClient } from "../../src/core/xbow/client.js";
import { issueNumbersInMessage } from "../../src/verify-fix/links.js";
import { runVerifyFix } from "../../src/verify-fix/run.js";
import { createFakeGitHub, GITHUB_API, testFetch } from "../helpers/fake-github.js";
import { BASE, createFakeXbow } from "../helpers/fake-xbow.js";

let xbowFake: ReturnType<typeof createFakeXbow>;
let gh: ReturnType<typeof createFakeGitHub>;
let logger: MemoryLogger;
let assetId: string;

beforeEach(() => {
  xbowFake = createFakeXbow();
  gh = createFakeGitHub();
  xbowFake.server.use(...gh.handlers);
  xbowFake.server.listen({ onUnhandledFrame: "error" });
  assetId = xbowFake.addAsset({ name: "staging" }).id;
  logger = new MemoryLogger();
});
afterEach(() => xbowFake.server.close());

const push = (
  commits: { id: string; message: string }[],
  ref = "refs/heads/main",
): RepoContext => ({
  owner: gh.owner,
  repo: gh.repo,
  eventName: "push",
  serverUrl: "https://github.com",
  payload: {
    ref,
    after: commits.at(-1)?.id,
    before: "b".repeat(40),
    commits,
    repository: { default_branch: "main" },
  },
});

function run(context: RepoContext, options: { assetId?: string } = {}) {
  return runVerifyFix(
    { trustedAuthors: [], ...options },
    {
      xbow: new XbowClient({
        apiKey: "k",
        baseUrl: BASE,
        action: "verify-fix",
        logger,
        retryDelayMs: 1,
      }),
      github: createGitHub({
        token: "t",
        baseUrl: GITHUB_API,
        logger,
        action: "verify-fix",
        throttle: false,
        fetch: testFetch,
      }),
      logger,
      context,
      identity: "github-actions[bot]",
    },
  );
}

function trackedIssue(findingId: string, extra: Partial<Parameters<typeof gh.addIssue>[0]> = {}) {
  return gh.addIssue({
    labels: [{ name: LABELS.managed }],
    body: `${findingMarker(assetId, findingId)}\n...`,
    state: "closed",
    ...extra,
  });
}

describe("issueNumbersInMessage", () => {
  it("reads GitHub closing keywords", () => {
    expect(
      issueNumbersInMessage("Fix XSS\n\nFixes #12, closes #3 and resolved: #9. See #4"),
    ).toEqual([12, 3, 9]);
  });
});

describe("verify-fix", () => {
  it("requests a re-test for issues closed by a merged PR and by commit messages", async () => {
    const f1 = xbowFake.addFinding({ assetId });
    const f2 = xbowFake.addFinding({ assetId });
    const viaPr = trackedIssue(f1.id);
    const viaCommit = trackedIssue(f2.id);
    gh.state.commitPulls.set("c1", [{ number: 50, merged_at: "2026-01-01T00:00:00Z" }]);
    gh.state.closingIssues.set(50, [viaPr.number]);

    const result = await run(
      push([
        { id: "c1", message: "Merge pull request #50" },
        { id: "c2", message: `fix: escape output (fixes #${viaCommit.number})` },
      ]),
    );

    expect(result).toMatchObject({ requested: 2, failed: 0 });
    for (const issue of [viaPr, viaCommit]) {
      expect(issue.labels.map((l) => l.name)).toContain(LABELS.verifying);
      expect(issue.comments.at(-1)?.body).toMatch(/^<!-- xbow-verify:v1:retest-\d+ -->/);
    }
    expect(xbowFake.state.findings.get(f1.id)?.externalWorkflowState).toBe("in-progress");
  });

  it("does nothing for pushes to other branches", async () => {
    const result = await run(push([{ id: "c1", message: "fixes #1" }], "refs/heads/feature"));
    expect(result.skipped).toMatch(/not the default branch/);
  });

  it("skips untrusted issues, other assets, and re-tests already in progress", async () => {
    const f = xbowFake.addFinding({ assetId });
    const forged = trackedIssue(f.id, { user: { login: "mallory" } });
    const other = gh.addIssue({
      labels: [{ name: LABELS.managed }],
      body: findingMarker("other-asset", f.id),
    });
    const busy = trackedIssue(f.id, {
      labels: [{ name: LABELS.managed }, { name: LABELS.verifying }],
    });
    const message = `fixes #${forged.number} fixes #${other.number} fixes #${busy.number}`;
    const result = await run(push([{ id: "c1", message }]), { assetId });
    expect(result).toMatchObject({ requested: 0, failed: 0 });
    expect(xbowFake.calls("POST", "/findings/")).toHaveLength(0);
  });

  it("comments when XBOW refuses one re-test but still requests the others", async () => {
    const refused = xbowFake.addFinding({ assetId });
    const ok = xbowFake.addFinding({ assetId });
    xbowFake.state.unverifiable.add(refused.id);
    const a = trackedIssue(refused.id);
    const b = trackedIssue(ok.id);
    const result = await run(
      push([{ id: "c1", message: `fixes #${a.number}, fixes #${b.number}` }]),
    );
    expect(result).toMatchObject({ requested: 1, failed: 1 });
    expect(a.comments.at(-1)?.body).toContain("XBOW did not start a re-test");
    expect(a.labels.map((l) => l.name)).not.toContain(LABELS.verifying);
  });
});
