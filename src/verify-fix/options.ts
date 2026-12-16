/** Resolves which issues `verify-fix` acts on from its inputs and the config file. */
import { resolveAssetRef } from "../core/asset-ref.js";
import { parseAssetInput, selectAsset } from "../core/config/load.js";
import type { ConfigV1 } from "../core/config/schema.js";
import { ActionError } from "../core/errors.js";
import type { Inputs } from "../core/inputs.js";
import type { Logger } from "../core/logger.js";
import { assetNameFromUrl, parseStartUrl } from "../core/start-url.js";
import type { XbowClient } from "../core/xbow/client.js";
import { list } from "../findings/options.js";

/** The asset filter and trusted authors for `verify-fix`, before any XBOW lookup. */
export interface VerifySettings {
  trustedAuthors: string[];
  assetId?: string;
  assetName?: string;
  organizationId?: string;
}

/**
 * Read the `asset` filter and trusted authors. With several assets in the config
 * and no input that selects one, there is no filter and issues for any asset count.
 */
export function resolveVerifySettings(
  inputs: Inputs,
  config: ConfigV1 | undefined,
): VerifySettings {
  const assetInput = parseAssetInput(config, inputs.string("asset"));
  const assetCount = Object.keys(config?.assets ?? {}).length;
  const selected = assetInput.key || assetCount <= 1 ? selectAsset(config, assetInput) : undefined;

  const settings: VerifySettings = {
    trustedAuthors:
      list(inputs.string("trusted-authors")) ??
      (selected ? selected.findings.trustedAuthors : config?.findings?.trustedAuthors) ??
      [],
  };
  const startUrl = parseStartUrl(inputs.raw("start-url"))?.startUrl ?? selected?.asset.startUrl;
  const assetId = selected?.asset.id ?? assetInput.id;
  const assetName =
    selected?.asset.name ?? assetInput.name ?? (startUrl ? assetNameFromUrl(startUrl) : undefined);
  if (assetId) settings.assetId = assetId;
  else if (assetName) settings.assetName = assetName;
  const organizationId = inputs.string("org-id") ?? config?.organizationId;
  if (organizationId) settings.organizationId = organizationId;
  return settings;
}

/**
 * Resolve the filter to the asset ID XBOW returns, or undefined for no filter.
 * Throws `ActionError` for an unknown ID or name, or a name without an organization.
 */
export async function resolveVerifyAsset(
  client: XbowClient,
  logger: Logger,
  settings: VerifySettings,
): Promise<string | undefined> {
  if (settings.assetId) {
    return (
      await resolveAssetRef(client, logger, {
        organizationId: settings.organizationId ?? "",
        assetId: settings.assetId,
      })
    ).id;
  }
  if (!settings.assetName) return undefined;
  if (!settings.organizationId) {
    throw new ActionError("Input `org-id` is required to look up an asset by name.");
  }
  return (
    await resolveAssetRef(client, logger, {
      organizationId: settings.organizationId,
      assetName: settings.assetName,
    })
  ).id;
}
