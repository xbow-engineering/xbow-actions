import { describe, expect, it } from "vite-plus/test";

import type { Finding } from "../../src/core/xbow/types.js";
import {
  AGENT_INSTRUCTIONS,
  DEFAULT_BODY_TEMPLATE,
  fence,
  neutralise,
  PUBLIC_BODY_TEMPLATE,
  type RenderContext,
  renderBody,
  renderTitle,
  validateTemplate,
} from "../../src/findings/render.js";

const finding: Finding = {
  id: "f-1",
  assetId: "asset-1",
  organizationId: "org-1",
  name: "Stored XSS in <comment> | @admin",
  severity: "high",
  state: "open",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  externalTicketReference: null,
  externalWorkflowState: null,
  summary: "Ping @security-team <!-- xbow:end --> injected",
  impact: "Session theft",
  mitigations: "Encode output",
  recipe: "Post a comment",
  evidence: "POST /c HTTP/1.1\nCookie: session=abc123secret\n\n```js\nalert(1)\n```",
  cwe: "CWE-79",
  cvss: {
    "3.1": { score: 6.1, vector: "CVSS:3.1/..." },
    "4.0": { score: 5.3, vector: "CVSS:4.0/..." },
  },
};

const ctx = (publicRepo = false): RenderContext => ({
  finding,
  asset: { id: "asset-1", name: "staging" },
  organizationId: "org-1",
  consoleOrigin: "https://console.xbow.com",
  publicRepo,
  secrets: ["abc123secret"],
});

describe("render", () => {
  it("escapes plain-text fields and defuses mentions in titles", () => {
    expect(renderTitle("[XBOW][${finding.severity}] ${finding.name}", ctx())).toBe(
      "[XBOW][high] Stored XSS in &lt;comment&gt; \\| @\u200badmin",
    );
  });

  it("breaks HTML comments so content can't forge markers", () => {
    const body = renderBody(DEFAULT_BODY_TEMPLATE, ctx());
    expect(body).not.toContain("<!-- xbow:end -->");
    expect(body).toContain("&lt;!-- xbow:end --&gt;");
    expect(body).toContain("@​security-team");
  });

  it("redacts evidence and fences it longer than any backtick run", () => {
    const body = renderBody(DEFAULT_BODY_TEMPLATE, ctx());
    expect(body).toContain("Cookie: [REDACTED]");
    expect(body).not.toContain("abc123secret");
    expect(body).toContain("````text\n");
  });

  it("uses the newest CVSS version and links to the console", () => {
    const body = renderBody(DEFAULT_BODY_TEMPLATE, ctx());
    expect(body).toContain("| 5.3 (v4.0) |");
    expect(body).toContain(
      "https://console.xbow.com/v2/organizations/org-1/assets/asset-1/findings/f-1",
    );
  });

  it("hides sensitive fields on public repositories, even with a custom template", () => {
    expect(renderBody(PUBLIC_BODY_TEMPLATE, ctx(true))).not.toContain("Session theft");
    const custom = renderBody("${finding.evidence} ${finding.recipe}", ctx(true));
    expect(custom).not.toContain("POST /c");
    expect(custom).toContain("Hidden: this repository is public");
  });

  it("always appends the agent instructions", () => {
    expect(renderBody("just ${finding.name}", ctx()).endsWith(AGENT_INSTRUCTIONS)).toBe(true);
  });

  it("rejects unknown placeholders but allows $${literal}", () => {
    expect(() => validateTemplate("${finding.nam}", "findings.titleTemplate")).toThrow(
      /unknown placeholder `\$\{finding.nam\}`/,
    );
    expect(() => validateTemplate("$${not.a.var} ${finding.name}", "t")).not.toThrow();
    expect(renderTitle("$${x} ${finding.severity}", ctx())).toBe("${x} high");
  });

  it("helpers", () => {
    expect(fence("a ``` b")).toBe("````text\na ``` b\n````");
    expect(neutralise("email me@example.com or @bob")).toBe("email me@example.com or @​bob");
    expect(neutralise("a --> b --!> c <!-- d")).toBe("a --&gt; b --!&gt; c &lt;!-- d");
  });
});
