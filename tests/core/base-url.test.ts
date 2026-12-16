import { describe, expect, it } from "vite-plus/test";

import { resolveBaseUrl } from "../../src/core/base-url.js";
import { parseConfig } from "../../src/core/config/load.js";
import { Inputs } from "../../src/core/inputs.js";
import { MemoryLogger } from "../../src/core/logger.js";

const inputs = (baseUrl: string) => new Inputs((name) => (name === "base-url" ? baseUrl : ""));
const config = parseConfig(
  "version: 1\nbaseUrl: https://eu.console.xbow.com\n",
  "config",
  {},
  new MemoryLogger(),
);

describe("resolveBaseUrl", () => {
  it("uses the input when it differs from the default", () => {
    expect(resolveBaseUrl(inputs("https://staging.xbow.test"), config)).toBe(
      "https://staging.xbow.test",
    );
  });

  it("treats the input's default as unset, so the config file applies", () => {
    expect(resolveBaseUrl(inputs("https://console.xbow.com"), config)).toBe(
      "https://eu.console.xbow.com",
    );
    expect(resolveBaseUrl(inputs("https://console.xbow.com/"), config)).toBe(
      "https://eu.console.xbow.com",
    );
  });

  it("falls back to the default", () => {
    expect(resolveBaseUrl(inputs(""), undefined)).toBe("https://console.xbow.com");
    expect(resolveBaseUrl(inputs("https://console.xbow.com"), undefined)).toBe(
      "https://console.xbow.com",
    );
  });
});
