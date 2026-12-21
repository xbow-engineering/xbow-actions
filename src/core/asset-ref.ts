/** Finds an existing XBOW asset by ID or name. */
import { ActionError, XbowApiError } from "./errors.js";
import type { Logger } from "./logger.js";
import type { Asset } from "./xbow/types.js";
import type { XbowClient } from "./xbow/client.js";

export interface AssetRef {
  id: string;
  name: string;
}

/** Fetch an asset by ID. Throws `ActionError` when XBOW has no asset with that ID. */
export async function getAssetById(client: XbowClient, id: string): Promise<Asset> {
  try {
    return await client.getAsset(id);
  } catch (error) {
    if (error instanceof XbowApiError && error.status === 404) {
      throw new ActionError(`No asset with ID \`${id}\` exists.`);
    }
    throw error;
  }
}

/**
 * Find the one non-archived asset with this name, or undefined when there is none.
 * Throws `ActionError` when several share the name.
 */
export async function findAssetByName(
  client: XbowClient,
  logger: Logger,
  organizationId: string,
  name: string,
): Promise<AssetRef | undefined> {
  const matches = (await client.listAssets(organizationId)).filter(
    (a) => a.name === name && a.lifecycle !== "archived",
  );
  const [match, ...others] = matches;
  if (others.length > 0) {
    throw new ActionError(
      `Several assets are named \`${name}\` (${matches.map((m) => m.id).join(", ")}); set \`asset\` to one of their IDs.`,
    );
  }
  if (match) {
    logger.warning(
      `Found asset \`${match.name}\` by name (${match.id}). Pin it by setting \`asset\` to its ID.`,
    );
  }
  return match ? { id: match.id, name: match.name } : undefined;
}

/** Resolve an existing asset by ID, or else by name. Throws `ActionError` when it doesn't exist. */
export async function resolveAssetRef(
  client: XbowClient,
  logger: Logger,
  ref: { organizationId: string; assetId?: string; assetName?: string },
): Promise<AssetRef> {
  if (ref.assetId) {
    const asset = await getAssetById(client, ref.assetId);
    return { id: asset.id, name: asset.name };
  }
  if (!ref.assetName) {
    throw new ActionError("Set `asset` or `start-url` (or the same in the config file).");
  }
  const match = await findAssetByName(client, logger, ref.organizationId, ref.assetName);
  if (!match) throw new ActionError(`No asset named \`${ref.assetName}\` exists.`);
  return match;
}
