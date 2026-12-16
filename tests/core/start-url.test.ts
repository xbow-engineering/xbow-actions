import { describe, expect, it } from "vite-plus/test";

import { ActionError } from "../../src/core/errors.js";
import { assetNameFromUrl, parseStartUrl } from "../../src/core/start-url.js";

describe("parseStartUrl", () => {
  it("returns undefined for an empty input", () => {
    expect(parseStartUrl("")).toBeUndefined();
    expect(parseStartUrl("\n  # just a comment\n")).toBeUndefined();
  });

  it("uses line 1 as the start URL and later lines as hosts", () => {
    expect(
      parseStartUrl(`https://staging.example.com/app
        api.staging.example.com
        *.CDN.example.com   # assets
        https://auth.example.com/login

        api.staging.example.com`),
    ).toEqual({
      startUrl: "https://staging.example.com/app",
      extraHosts: ["api.staging.example.com", "*.cdn.example.com", "auth.example.com"],
    });
  });

  it("reports the line number of a bad entry", () => {
    expect(() => parseStartUrl("https://ok.example.com\nnot a host")).toThrow(/line 2/);
    expect(() => parseStartUrl("ftp://example.com")).toThrow(ActionError);
  });
});

describe("assetNameFromUrl", () => {
  it.each([
    ["https://Staging.Example.com/app", "staging.example.com"],
    ["http://localhost:8080", "localhost:8080"],
    ["https://www.example.com:443/", "www.example.com"],
    ["http://example.com:443", "example.com"],
    ["https://example.com:8443", "example.com:8443"],
  ])("%s → %s", (url, name) => {
    expect(assetNameFromUrl(url)).toBe(name);
  });
});
