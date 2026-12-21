/**
 * GitHub always passes an input's default, which would override the config file,
 * so only input-only settings and `base-url` (whose default counts as unset) may
 * declare one. Each action must run from `dist/index.js`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vite-plus/test";

const root = path.resolve(import.meta.dirname, "..");
const INPUT_ONLY = new Set(["create-if-missing", "start", "github-token", "allow-public"]);
const DEFAULT_MEANS_UNSET = new Set(["base-url"]);

describe.each(["assess", "findings", "verify-fix"])("%s/action.yml", (action) => {
  const meta = parseYaml(readFileSync(path.join(root, action, "action.yml"), "utf8")) as {
    inputs: Record<string, { default?: unknown }>;
    runs: { using: string; main: string };
  };

  it("runs its own action from the shared bundle", () => {
    expect(meta.runs).toEqual({ using: "node24", main: "index.js" });
    const entry = readFileSync(path.join(root, action, "index.js"), "utf8");
    expect(entry).toContain('import { run } from "../dist/index.js";');
    expect(entry).toContain(`await run("${action}");`);
  });

  it("declares non-empty defaults only on inputs without a config equivalent", () => {
    const offending = Object.entries(meta.inputs)
      .filter(
        ([name, spec]) =>
          spec.default !== undefined &&
          spec.default !== "" &&
          !INPUT_ONLY.has(name) &&
          !DEFAULT_MEANS_UNSET.has(name),
      )
      .map(([name]) => name);
    expect(offending).toEqual([]);
  });
});
