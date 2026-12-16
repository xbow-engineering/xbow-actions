/** Tests how `verify-fix` reads its asset filter from inputs and the config file. */
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { parseConfig } from "../../src/core/config/load.js";
import { Inputs } from "../../src/core/inputs.js";
import { MemoryLogger } from "../../src/core/logger.js";
import { XbowClient } from "../../src/core/xbow/client.js";
import { resolveVerifyAsset, resolveVerifySettings } from "../../src/verify-fix/options.js";
import { BASE, createFakeXbow } from "../helpers/fake-xbow.js";

const id = "00000000-0000-4000-8000-00000000abcd";
const config = parseConfig(
  [
    "version: 1",
    "organizationId: org-1",
    "assets:",
    "  staging:",
    `    id: ${id}`,
    "  prod:",
    "    name: www.example.com",
  ].join("\n"),
  "config",
  {},
  new MemoryLogger(),
);
const settings = (inputs: Record<string, string>) =>
  resolveVerifySettings(new Inputs((n) => inputs[n] ?? ""), config);

describe("resolveVerifySettings", () => {
  it("has no filter with several config assets and no asset input", () => {
    expect(settings({})).toEqual({ trustedAuthors: [], organizationId: "org-1" });
  });

  it("uses the selected entry's id or name", () => {
    expect(settings({ asset: "staging" }).assetId).toBe(id);
    expect(settings({ asset: "prod" }).assetName).toBe("www.example.com");
    expect(settings({ asset: id.toUpperCase() }).assetId).toBe(id);
  });

  it("filters by an ID or name that isn't in the config", () => {
    const other = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
    expect(settings({ asset: other }).assetId).toBe(other);
    expect(settings({ asset: "api.example.com" }).assetName).toBe("api.example.com");
  });
});

describe("resolveVerifySettings defaults", () => {
  const parse = (yaml: string) => parseConfig(yaml, "config", {}, new MemoryLogger());
  const read = (inputs: Record<string, string>, yaml?: string) =>
    resolveVerifySettings(new Inputs((n) => inputs[n] ?? ""), yaml ? parse(yaml) : undefined);

  it("filters to the config file's only asset without an input", () => {
    expect(read({}, `version: 1\nasset:\n  id: ${id}\n`).assetId).toBe(id);
    expect(read({}, "version: 1\nassets:\n  prod:\n    name: Prod\n").assetName).toBe("Prod");
  });

  it("names the asset after the start URL's domain", () => {
    expect(read({ "start-url": "https://staging.example.com/app" }).assetName).toBe(
      "staging.example.com",
    );
  });

  it("reads top-level trusted authors when no asset is selected", () => {
    const yaml = "version: 1\nfindings:\n  trustedAuthors: [bot]\nassets:\n  a: {}\n  b: {}\n";
    expect(read({}, yaml).trustedAuthors).toEqual(["bot"]);
  });
});

describe("resolveVerifyAsset", () => {
  let fake: ReturnType<typeof createFakeXbow>;
  let client: XbowClient;
  const logger = new MemoryLogger();
  beforeEach(() => {
    fake = createFakeXbow();
    fake.server.listen({ onUnhandledFrame: "error" });
    client = new XbowClient({
      apiKey: "k",
      baseUrl: BASE,
      action: "verify-fix",
      logger,
      retryDelayMs: 1,
    });
  });
  afterEach(() => fake.server.close());

  it("checks that an asset ID exists", async () => {
    const asset = fake.addAsset({ name: "app" });
    expect(
      await resolveVerifyAsset(client, logger, { trustedAuthors: [], assetId: asset.id }),
    ).toBe(asset.id);
    await expect(
      resolveVerifyAsset(client, logger, { trustedAuthors: [], assetId: id }),
    ).rejects.toThrow(`No asset with ID \`${id}\` exists.`);
  });

  it("looks a name up in the organization and needs org-id for it", async () => {
    const asset = fake.addAsset({ name: "app" });
    expect(
      await resolveVerifyAsset(client, logger, {
        trustedAuthors: [],
        assetName: "app",
        organizationId: "org-1",
      }),
    ).toBe(asset.id);
    await expect(
      resolveVerifyAsset(client, logger, { trustedAuthors: [], assetName: "app" }),
    ).rejects.toThrow(/`org-id` is required/);
  });

  it("returns no filter when there is no asset", async () => {
    expect(await resolveVerifyAsset(client, logger, { trustedAuthors: [] })).toBeUndefined();
  });
});
