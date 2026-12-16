/** Tests the shared asset lookup by ID and name against the fake XBOW API. */
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { resolveAssetRef } from "../../src/core/asset-ref.js";
import { MemoryLogger } from "../../src/core/logger.js";
import { XbowClient } from "../../src/core/xbow/client.js";
import { BASE, createFakeXbow } from "../helpers/fake-xbow.js";

let fake: ReturnType<typeof createFakeXbow>;
let logger: MemoryLogger;
let client: XbowClient;
beforeEach(() => {
  fake = createFakeXbow();
  fake.server.listen({ onUnhandledFrame: "error" });
  logger = new MemoryLogger();
  client = new XbowClient({
    apiKey: "k",
    baseUrl: BASE,
    action: "findings",
    logger,
    retryDelayMs: 1,
  });
});
afterEach(() => fake.server.close());

const resolve = (ref: { assetId?: string; assetName?: string }) =>
  resolveAssetRef(client, logger, { organizationId: "org-1", ...ref });

describe("resolveAssetRef", () => {
  it("fetches an asset by ID without listing assets", async () => {
    const asset = fake.addAsset({ name: "app" });
    expect(await resolve({ assetId: asset.id })).toEqual({ id: asset.id, name: "app" });
    expect(fake.calls("GET", "/organizations/org-1/assets")).toHaveLength(0);
  });

  it("fails for an unknown ID", async () => {
    const id = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
    await expect(resolve({ assetId: id })).rejects.toThrow(`No asset with ID \`${id}\` exists.`);
  });

  it("finds an asset by name, skips archived ones, and warns to pin the ID", async () => {
    fake.addAsset({ name: "app", lifecycle: "archived" });
    const asset = fake.addAsset({ name: "app" });
    expect(await resolve({ assetName: "app" })).toEqual({ id: asset.id, name: "app" });
    expect(fake.calls("GET", "/organizations/org-1/assets")).toHaveLength(1);
    expect(logger.messages("warning").some((m) => m.includes("Pin it by setting `asset`"))).toBe(
      true,
    );
  });

  it("fails for an unknown name", async () => {
    await expect(resolve({ assetName: "missing" })).rejects.toThrow(
      "No asset named `missing` exists.",
    );
  });

  it("fails when several assets share the name, listing their IDs", async () => {
    const a = fake.addAsset({ name: "app" });
    const b = fake.addAsset({ name: "app" });
    await expect(resolve({ assetName: "app" })).rejects.toThrow(
      `Several assets are named \`app\` (${a.id}, ${b.id}); set \`asset\` to one of their IDs.`,
    );
  });

  it("needs an ID or a name", async () => {
    await expect(resolve({})).rejects.toThrow(/Set `asset` or `start-url`/);
  });
});
