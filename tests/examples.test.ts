/**
 * Checks that example configs parse, example workflows only pass declared inputs
 * and set the required ones (in the step or the config file), and every `${NAME}`
 * in a config is mapped in the step's `env:`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vite-plus/test";

import { parseConfig } from "../src/core/config/load.js";
import { MemoryLogger } from "../src/core/logger.js";

const root = path.resolve(import.meta.dirname, "..");
const examplesDir = path.join(root, "examples");
const examples = readdirSync(examplesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

interface Step {
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}

function actionInputs(action: string): { all: Set<string>; required: string[] } {
  const meta = parseYaml(readFileSync(path.join(root, action, "action.yml"), "utf8")) as {
    inputs: Record<string, { required?: boolean; default?: unknown }>;
  };
  const entries = Object.entries(meta.inputs);
  return {
    all: new Set(entries.map(([name]) => name)),
    required: entries.filter(([, spec]) => spec.required).map(([name]) => name),
  };
}

function workflows(example: string): { file: string; steps: Step[] }[] {
  const dir = path.join(examplesDir, example, ".github", "workflows");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).map((file) => {
    const workflow = parseYaml(readFileSync(path.join(dir, file), "utf8")) as {
      jobs: Record<string, { steps: Step[] }>;
    };
    return { file, steps: Object.values(workflow.jobs).flatMap((job) => job.steps) };
  });
}

const anyEnv = new Proxy({}, { get: () => "example-value" }) as Record<string, string>;

function uploadSetIn(text: string | undefined): boolean {
  if (!text) return false;
  const config = parseConfig(text, "config", anyEnv, new MemoryLogger());
  const entries = [config.asset, ...Object.values(config.assets ?? {})];
  return (
    config.repository?.upload !== undefined ||
    entries.some((entry) => entry?.repository?.upload !== undefined)
  );
}

describe.each(examples)("examples/%s", (example) => {
  const configPath = path.join(examplesDir, example, ".xbow", "config.yml");
  const configText = existsSync(configPath) ? readFileSync(configPath, "utf8") : undefined;

  it("has a README and at least one workflow", () => {
    expect(existsSync(path.join(examplesDir, example, "README.md"))).toBe(true);
    expect(workflows(example).length).toBeGreaterThan(0);
  });

  it.runIf(configText !== undefined)("has a config file that matches the current schema", () => {
    expect(() =>
      parseConfig(configText!, `${example}/.xbow/config.yml`, anyEnv, new MemoryLogger()),
    ).not.toThrow();
  });

  it("only passes inputs the actions declare", () => {
    for (const { file, steps } of workflows(example)) {
      for (const step of steps) {
        const match = /xbow-engineering\/xbow-actions\/(assess|findings|verify-fix)@/.exec(
          step.uses ?? "",
        );
        if (!match) continue;
        const inputs = actionInputs(match[1]!);
        const given = Object.keys(step.with ?? {});
        const inline = step.with?.["config"];
        const text = typeof inline === "string" && /^version:/m.test(inline) ? inline : configText;
        const inConfig = new Set(uploadSetIn(text) ? ["repository-upload"] : []);
        expect(
          given.filter((name) => !inputs.all.has(name)),
          `${file}: unknown inputs`,
        ).toEqual([]);
        expect(
          inputs.required.filter((name) => !given.includes(name) && !inConfig.has(name)),
          `${file}: missing inputs`,
        ).toEqual([]);
      }
    }
  });

  it.runIf(configText !== undefined)("maps every ${NAME} in the config in the step's env", () => {
    const names = [...configText!.matchAll(/(?<!\$)\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map(
      (m) => m[1]!,
    );
    for (const { file, steps } of workflows(example)) {
      for (const step of steps) {
        if (!/xbow-engineering\/xbow-actions\/assess@/.test(step.uses ?? "")) continue;
        const mapped = Object.keys(step.env ?? {});
        expect(
          names.filter((name) => !mapped.includes(name)),
          `${file}: unmapped env`,
        ).toEqual([]);
      }
    }
  });
});
