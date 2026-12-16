import { describe, expect, it } from "vite-plus/test";

import { planCredentials } from "../../src/assess/credentials.js";
import { evaluateChecks } from "../../src/assess/preflight.js";
import { dedupeDeclared, type DeclaredDnsRule, mergeRules } from "../../src/assess/rules.js";
import type { Asset, Credential, DnsBoundaryRule } from "../../src/core/xbow/types.js";

const dns = (
  filter: string,
  action: DnsBoundaryRule["action"],
  extra: Partial<DeclaredDnsRule> = {},
): DeclaredDnsRule => ({
  type: "glob",
  filter,
  action,
  source: "test",
  ...extra,
});

describe("mergeRules", () => {
  const current: DnsBoundaryRule[] = [
    {
      id: "r1",
      type: "glob",
      filter: "staging.example.com",
      action: "allow-attack",
      includeSubdomains: false,
    },
    { id: "r2", type: "glob", filter: "admin.example.com", action: "allow-attack" },
    { id: "r3", type: "glob", filter: "crawled.example.com", action: "allow-visit" },
  ];
  let n = 0;
  const newId = () => `new-${++n}`;

  it("keeps IDs on match, updates settings, adds new rules and keeps undeclared ones", () => {
    const result = mergeRules(
      current,
      [
        dns("STAGING.example.com", "allow-attack"),
        dns("admin.example.com", "deny"),
        dns("api.example.com", "allow-attack"),
      ],
      {
        prune: false,
        newId,
      },
    );
    expect(result.rules.map((r) => [r.id, r.filter, r.action])).toEqual([
      ["r1", "staging.example.com", "allow-attack"],
      ["r2", "admin.example.com", "deny"],
      ["r3", "crawled.example.com", "allow-visit"],
      ["new-1", "api.example.com", "allow-attack"],
    ]);
    expect(result).toMatchObject({
      changed: true,
      added: ["api.example.com"],
      updated: ["admin.example.com"],
      removed: [],
    });
  });

  it("reports no change when everything matches", () => {
    expect(
      mergeRules(current, [dns("staging.example.com", "allow-attack")], { prune: false }).changed,
    ).toBe(false);
  });

  it("prunes undeclared rules only when asked", () => {
    const result = mergeRules(current, [dns("staging.example.com", "allow-attack")], {
      prune: true,
    });
    expect(result.rules.map((r) => r.id)).toEqual(["r1"]);
    expect(result.removed).toEqual(["admin.example.com", "crawled.example.com"]);
  });

  it("generates lowercase UUIDs by default", () => {
    const [rule] = mergeRules(null, [dns("x.example.com", "allow-attack")], { prune: false }).rules;
    expect(rule?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

describe("dedupeDeclared", () => {
  it("collapses identical duplicates and rejects conflicting ones", () => {
    expect(
      dedupeDeclared(
        [dns("a.example.com", "allow-attack"), dns("A.example.com", "allow-attack")],
        "DNS",
      ),
    ).toHaveLength(1);
    expect(() =>
      dedupeDeclared(
        [
          dns("a.example.com", "allow-attack", { source: "start-url" }),
          dns("a.example.com", "deny", { source: "config" }),
        ],
        "DNS",
      ),
    ).toThrow(
      /Conflicting DNS boundary rules for `a.example.com`: start-url says allow-attack, config says deny/,
    );
  });
});

describe("planCredentials", () => {
  const existing: Credential[] = [
    {
      id: "c1",
      name: "Admin",
      type: "username-password",
      username: "admin",
      emailAddress: null,
      description: "",
      passwordSet: true,
      authenticatorUriSet: false,
    },
    {
      id: "c2",
      name: "Old",
      type: "username-password",
      username: "old",
      emailAddress: null,
      description: "",
      passwordSet: true,
      authenticatorUriSet: false,
    },
  ];
  const admin = {
    name: "Admin",
    type: "username-password" as const,
    username: "admin",
    password: "pw",
  };

  it("does nothing when the config doesn't manage credentials", () => {
    expect(planCredentials(existing, undefined, { rotate: false, prune: true })).toEqual({
      actions: [],
      drift: [],
    });
  });

  it("creates missing credentials but never pushes secrets for existing ones", () => {
    const plan = planCredentials(
      existing,
      [admin, { ...admin, name: "Viewer", username: "viewer" }],
      { rotate: false, prune: false },
    );
    expect(plan.actions.map((a) => `${a.kind}:${a.name}`)).toEqual(["create:Viewer"]);
  });

  it("updates descriptions without sending the password", () => {
    const plan = planCredentials(existing, [{ ...admin, description: "Main admin" }], {
      rotate: false,
      prune: false,
    });
    expect(plan.actions).toEqual([
      {
        kind: "describe",
        name: "Admin",
        id: "c1",
        body: {
          name: "Admin",
          type: "username-password",
          username: "admin",
          description: "Main admin",
        },
      },
    ]);
  });

  it("reports sign-in drift unless rotating", () => {
    expect(
      planCredentials(existing, [{ ...admin, username: "root" }], { rotate: false, prune: false })
        .drift,
    ).toEqual(["credential `Admin` sign-in details"]);
    const rotated = planCredentials(existing, [{ ...admin, username: "root" }], {
      rotate: true,
      prune: true,
    });
    expect(rotated.actions.map((a) => `${a.kind}:${a.name}`)).toEqual([
      "rotate:Admin",
      "delete:Old",
    ]);
  });
});

describe("evaluateChecks", () => {
  const asset = (checks: Record<string, string>, credentialIds: string[] = []) =>
    ({
      credentialIds,
      checks: {
        assetReachable: { state: checks["assetReachable"] ?? "valid", message: "" },
        credentials: { state: checks["credentials"] ?? "unchecked", message: "" },
        dnsBoundaryRules: { state: checks["dnsBoundaryRules"] ?? "valid", message: "" },
      },
    }) as unknown as Asset;

  it("passes when every check is valid, treating an unused credentials check as passing", () => {
    expect(evaluateChecks(asset({})).verdict).toBe("pass");
  });
  it("is pending while checks run, or when credentials exist but weren't checked", () => {
    expect(evaluateChecks(asset({ assetReachable: "checking" })).verdict).toBe("pending");
    expect(evaluateChecks(asset({}, ["c1"])).verdict).toBe("pending");
  });
  it("fails if any check is invalid", () => {
    expect(
      evaluateChecks(asset({ assetReachable: "checking", dnsBoundaryRules: "invalid" })).verdict,
    ).toBe("fail");
  });
});
