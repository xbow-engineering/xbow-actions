/**
 * Runs an action locally against a real XBOW organization: `pnpm run local assess`.
 * `INPUT_<NAME>` variables in `.env` become action inputs. GITHUB_WORKSPACE
 * defaults to the current folder and GITHUB_REPOSITORY to its `origin` remote.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import type { ActionName } from "../src/index.js";

const action = process.argv[2] ?? "assess";
const actions = ["assess", "findings", "verify-fix"];
if (!actions.includes(action)) {
  console.error(`Unknown action "${action}". Available: ${actions.join(", ")}`);
  process.exit(1);
}

if (existsSync(".env")) process.loadEnvFile(".env");
process.env["GITHUB_WORKSPACE"] ||= process.cwd();
const workspaceRepository = repositoryOf(process.env["GITHUB_WORKSPACE"]);
process.env["GITHUB_REPOSITORY"] ||= workspaceRepository;
warnOnMismatch(
  process.env["GITHUB_REPOSITORY"],
  workspaceRepository,
  process.env["GITHUB_WORKSPACE"],
);

const { run } = await import("../src/index.js");
await run(action as ActionName);

function repositoryOf(workspace: string): string {
  try {
    const url = execFileSync("git", ["-C", workspace, "remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const match = /[:/]([^/:]+)\/([^/]+?)(?:\.git)?$/.exec(url);
    if (match) return `${match[1]}/${match[2]}`;
  } catch {}
  return `local/${path.basename(path.resolve(workspace))}`;
}

function warnOnMismatch(repository: string, workspaceRepository: string, workspace: string): void {
  const name = (r: string) => r.split("/").pop()?.toLowerCase();
  if (name(repository) === name(workspaceRepository)) return;
  console.warn(
    `Warning: GITHUB_REPOSITORY is ${repository}, but GITHUB_WORKSPACE (${workspace}) is a checkout of ` +
      `${workspaceRepository}. Uploads are archived from GITHUB_WORKSPACE and named after GITHUB_REPOSITORY, ` +
      "so set GITHUB_WORKSPACE to the matching checkout.",
  );
}
