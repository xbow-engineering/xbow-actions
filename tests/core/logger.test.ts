import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { actionsLogger, fail, maskSecret, redact } from "../../src/core/logger.js";

let output: string;
let restore: () => void;

beforeEach(() => {
  output = "";
  const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  restore = () => write.mockRestore();
});

afterEach(() => {
  restore();
  delete process.env["GITHUB_ACTIONS"];
  process.exitCode = undefined;
});

describe("masking secrets", () => {
  it("never prints the secret outside GitHub Actions", () => {
    delete process.env["GITHUB_ACTIONS"];
    maskSecret("xbow_local_key_123");
    actionsLogger.info("Calling XBOW with xbow_local_key_123");
    fail("Request with xbow_local_key_123 failed");
    expect(output).not.toContain("xbow_local_key_123");
    expect(output).not.toContain("::add-mask::");
    expect(output).toContain("Calling XBOW with ***");
    expect(output).toContain("::error::Request with *** failed");
  });

  it("registers the secret with the runner on GitHub Actions", () => {
    process.env["GITHUB_ACTIONS"] = "true";
    maskSecret("xbow_runner_key_456");
    expect(output).toContain("::add-mask::xbow_runner_key_456");
  });

  it("redacts longer secrets first and ignores empty values", () => {
    maskSecret("");
    maskSecret(undefined);
    maskSecret("abc");
    maskSecret("abcdef");
    expect(redact("abcdef and abc")).toBe("*** and ***");
  });
});
