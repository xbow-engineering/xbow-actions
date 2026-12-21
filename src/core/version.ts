/**
 * The xbow-actions version (sent in the User-Agent), the XBOW API version every
 * request is pinned to, and the default XBOW base URL.
 */

import pkg from "../../package.json" with { type: "json" };

export const VERSION: string = pkg.version;

export const XBOW_API_VERSION = "2026-11-01";

export const DEFAULT_BASE_URL = "https://console.xbow.com";
