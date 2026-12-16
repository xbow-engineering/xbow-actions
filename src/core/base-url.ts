/**
 * Picks the XBOW base URL from the `base-url` input, then the config file's
 * `baseUrl`, then the default. GitHub always passes an input's default, so an
 * input equal to the default counts as unset.
 */
import type { ConfigV1 } from "./config/schema.js";
import type { Inputs } from "./inputs.js";
import { DEFAULT_BASE_URL } from "./version.js";

export function resolveBaseUrl(inputs: Inputs, config: ConfigV1 | undefined): string {
  const input = inputs.string("base-url");
  if (input && input.replace(/\/+$/, "") !== DEFAULT_BASE_URL) return input;
  return config?.baseUrl ?? DEFAULT_BASE_URL;
}
