import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  loadConfig,
  parseConfig,
  isUuid,
  parseAssetInput,
  selectAsset,
} from "../../src/core/config/load.js";
import { MemoryLogger } from "../../src/core/logger.js";

let workspace: string;
let logger: MemoryLogger;

beforeEach(() => {
  workspace = mkdtempSync(path.join(tmpdir(), "xbow-config-"));
  logger = new MemoryLogger();
});

const write = (relative: string, text: string) => {
  mkdirSync(path.dirname(path.join(workspace, relative)), { recursive: true });
  writeFileSync(path.join(workspace, relative), text);
};
const load = (input = "", env: Record<string, string> = {}) =>
  loadConfig({ input, workspace, env, logger });

describe("loadConfig: locating the file", () => {
  it("skips silently when there is no default file", () => {
    expect(load().config).toBeUndefined();
    expect(logger.messages("info")).toContain("No config file found, using inputs only");
  });

  it("loads .xbow/config.yml, then .xbow/config.yaml", () => {
    write(".xbow/config.yaml", "version: 1\norganizationId: org-yaml\n");
    expect(load().config?.organizationId).toBe("org-yaml");
    write(".xbow/config.yml", "version: 1\norganizationId: org-yml\n");
    expect(() => load()).toThrow(/Both .xbow\/config.yml and .xbow\/config.yaml exist/);
  });

  it("honours config: none even when the file exists", () => {
    write(".xbow/config.yml", "version: 1\n");
    expect(load("none").source.kind).toBe("none");
    expect(load("false").source.kind).toBe("none");
  });

  it("errors when an explicit path is missing", () => {
    expect(() => load("deploy/xbow.yml")).toThrow(/does not exist/);
  });

  it("rejects paths outside the workspace, including via symlinks", () => {
    expect(() => load("../outside.yml")).toThrow(/outside the repository/);
    expect(() => load("/etc/xbow.yml")).toThrow(/relative to the repository root/);
    const outside = mkdtempSync(path.join(tmpdir(), "xbow-outside-"));
    writeFileSync(path.join(outside, "secret.yml"), "version: 1\n");
    symlinkSync(path.join(outside, "secret.yml"), path.join(workspace, "link.yml"));
    expect(() => load("link.yml")).toThrow(/outside the repository/);
  });

  it("accepts inline YAML", () => {
    expect(load("version: 1\norganizationId: inline-org\n").config?.organizationId).toBe(
      "inline-org",
    );
  });
});

describe("parseConfig: validation and versioning", () => {
  const parse = (text: string, env: Record<string, string> = {}) =>
    parseConfig(text, "config", env, logger);

  it("requires version", () => {
    expect(() => parse("organizationId: x\n")).toThrow(/missing `version`/);
  });

  it("asks to upgrade the action for a newer version", () => {
    expect(() => parse("version: 2\n")).toThrow(/only supports up to 1\. Upgrade the action/);
  });

  it("rejects unknown keys and the API key", () => {
    expect(() =>
      parse("version: 1\nassets:\n  a:\n    startUrll: https://x.example.com\n"),
    ).toThrow(/startUrll/);
    expect(() => parse("version: 1\napiKey: abc\n")).toThrow(
      /only accepted as the `api-key` input/,
    );
  });

  it("keeps a quoted 'off' and also accepts YAML 1.2 bare off as a string", () => {
    expect(
      parse("version: 1\nassessment:\n  impactDemonstration: off\n").assessment
        ?.impactDemonstration,
    ).toBe("off");
  });

  it("substitutes ${ENV}, masks the values, and errors on unset variables", () => {
    const config = parse(
      [
        "version: 1",
        "assets:",
        "  staging:",
        "    headers:",
        "      X-Api-Key: ${STAGING_KEY}",
        "      X-Literal: $${NOT_A_VAR}",
        "    findings:",
        "      titleTemplate: '[XBOW] ${finding.name}'",
      ].join("\n"),
      { STAGING_KEY: "s3cret" },
    );
    const asset = config.assets?.["staging"];
    expect(asset?.headers).toEqual({ "X-Api-Key": "s3cret", "X-Literal": "${NOT_A_VAR}" });
    expect(asset?.findings?.titleTemplate).toBe("[XBOW] ${finding.name}");
    expect(logger.masked.has("s3cret")).toBe(true);
    expect(() => parse("version: 1\nassets:\n  a:\n    sku: ${MISSING}\n")).toThrow(
      /MISSING \(used at assets\.a\.sku\) is not set/,
    );
  });
});

describe("single top-level asset", () => {
  const parse = (text: string) => parseConfig(text, "config", {}, new MemoryLogger());
  const single = [
    "version: 1",
    "preflight: always",
    "assessment: { attackCredits: 50 }",
    "asset:",
    "  sku: standard-sku",
    "  startUrl: https://staging.example.com",
    "  assessment: { impactDemonstration: moderate }",
  ].join("\n");

  it("is selected without the asset input, with top-level defaults merged in", () => {
    const resolved = selectAsset(parse(single), undefined);
    expect(resolved.key).toBeUndefined();
    expect(resolved.asset).toMatchObject({
      startUrl: "https://staging.example.com",
      preflight: "always",
    });
    expect(resolved.assessment).toEqual({ attackCredits: 50, impactDemonstration: "moderate" });
  });

  it("takes an asset ID or name from the input over the file", () => {
    const config = parse(single);
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(selectAsset(config, parseAssetInput(config, id)).asset).toMatchObject({
      id,
      startUrl: "https://staging.example.com",
    });
    expect(selectAsset(config, parseAssetInput(config, "staging")).asset.name).toBe("staging");
  });

  it("can't be combined with assets", () => {
    expect(() => parse("version: 1\nasset:\n  sku: a\nassets:\n  b:\n    sku: b\n")).toThrow(
      /asset: use either `asset` \(one asset\) or `assets` \(several\), not both/,
    );
  });

  it("is strict like an assets entry", () => {
    expect(() => parse("version: 1\nasset:\n  startUrll: https://x.example.com\n")).toThrow(
      /startUrll/,
    );
  });
});

describe("selectAsset", () => {
  const config = parseConfig(
    [
      "version: 1",
      "preflight: always",
      "assessment: { attackCredits: 50, impactDemonstration: moderate }",
      "assets:",
      "  staging:",
      "    startUrl: https://staging.example.com",
      "    assessment: { attackCredits: 10 }",
      "  prod:",
      "    startUrl: https://www.example.com",
      "    preflight: never",
    ].join("\n"),
    "config",
    {},
    new MemoryLogger(),
  );

  const select = (value: string | undefined) => selectAsset(config, parseAssetInput(config, value));

  it("requires the asset input when there are several assets", () => {
    expect(() => select(undefined)).toThrow(/set `asset` to one of them/);
    expect(() => select("dev")).toThrow(/doesn't match a key.*Known assets: staging, prod/);
  });

  it("merges top-level defaults under the asset's settings", () => {
    const staging = select("staging");
    expect(staging.asset.preflight).toBe("always");
    expect(staging.assessment).toEqual({ attackCredits: 10, impactDemonstration: "moderate" });
    expect(select("prod").asset.preflight).toBe("never");
  });

  it("returns empty settings without a config", () => {
    expect(selectAsset(undefined, undefined)).toEqual({
      key: undefined,
      asset: {},
      assessment: {},
      findings: {},
      repository: {},
    });
  });
});

describe("parseAssetInput", () => {
  const id = "0F8FAD5B-D9CB-469F-A165-70867728950E";
  const config = parseConfig(
    [
      "version: 1",
      "assets:",
      "  staging:",
      `    id: ${id.toLowerCase()}`,
      "  prod:",
      "    name: www.example.com",
    ].join("\n"),
    "config",
    {},
    new MemoryLogger(),
  );

  it("reads a UUID as an asset ID and selects the entry with that id", () => {
    expect(parseAssetInput(config, id)).toEqual({ key: "staging", id: id.toLowerCase() });
    const other = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
    expect(parseAssetInput(config, other)).toEqual({ id: other });
  });

  it("prefers a key under assets, then an entry's name, then a plain asset name", () => {
    expect(parseAssetInput(config, "prod")).toEqual({ key: "prod" });
    expect(parseAssetInput(config, "www.example.com")).toEqual({
      key: "prod",
      name: "www.example.com",
    });
    expect(parseAssetInput(config, "api.example.com")).toEqual({ name: "api.example.com" });
    expect(parseAssetInput(undefined, "staging")).toEqual({ name: "staging" });
  });

  it("returns nothing for an empty input", () => {
    expect(parseAssetInput(config, undefined)).toEqual({});
    expect(isUuid("asset-0001")).toBe(false);
  });
});

describe("selectAsset with an asset input that differs from the entry", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const parse = (yaml: string) => parseConfig(yaml, "config", {}, new MemoryLogger());
  const withId = parse(
    `version: 1\nasset:\n  id: ${id}\n  name: app\n  startUrl: https://app.example.com\n`,
  );
  const select = (config: ReturnType<typeof parse>, value: string) =>
    selectAsset(config, parseAssetInput(config, value));

  it("fails when the input matches neither the id nor the name of the config's asset", () => {
    expect(() => select(withId, "other-app")).toThrow(
      `\`asset\` (other-app) doesn't match the config file's asset (id ${id}, name app).`,
    );
    expect(() => select(withId, "6ba7b810-9dad-41d1-80b4-00c04fd430c8")).toThrow(
      /doesn't match the config file's asset/,
    );
  });

  it("fails the same way for the only entry under assets", () => {
    const config = parse("version: 1\nassets:\n  prod:\n    name: Prod\n");
    expect(() => select(config, "Unrelated")).toThrow(
      /doesn't match the config file's asset \(name Prod\)/,
    );
  });

  it("keeps both fields when the input matches the entry", () => {
    expect(select(withId, "app").asset).toMatchObject({ id, name: "app" });
    expect(select(withId, id.toUpperCase()).asset).toMatchObject({ id, name: "app" });
  });

  it("selects a UUID key in any case and keeps the entry's name", () => {
    const config = parse(
      `version: 1\nassets:\n  ${id}:\n    name: Foo\n  b:\n    startUrl: https://b.example.com\n`,
    );
    expect(parseAssetInput(config, id.toUpperCase())).toEqual({ key: id, id });
    expect(select(config, id).asset).toMatchObject({ id, name: "Foo" });
  });
});
