/**
 * Logger used by the actions, so they also run locally and in tests. On a GitHub
 * runner masking uses `core.setSecret`; elsewhere masked values are replaced
 * with `***`, since printing `::add-mask::` would expose them.
 */

import * as core from "@actions/core";

export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warning(message: string): void;
  error(message: string): void;
  mask(value: string): void;
}

const secrets = new Set<string>();

/** True when running on a GitHub Actions runner. */
export function onGitHubRunner(env: Record<string, string | undefined> = process.env): boolean {
  return env["GITHUB_ACTIONS"] === "true";
}

/** Hide a secret from all later output, without ever printing it. */
export function maskSecret(value: string | undefined): void {
  if (!value) return;
  secrets.add(value);
  if (onGitHubRunner()) core.setSecret(value);
}

/** Replace every masked secret in a message with `***`. */
export function redact(message: string): string {
  let out = message;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join("***");
  }
  return out;
}

/** Fail the step with a redacted message. */
export function fail(message: string): void {
  core.setFailed(redact(message));
}

export const actionsLogger: Logger = {
  debug: (m) => core.debug(redact(m)),
  info: (m) => core.info(redact(m)),
  warning: (m) => core.warning(redact(m)),
  error: (m) => core.error(redact(m)),
  mask: maskSecret,
};

export class MemoryLogger implements Logger {
  readonly lines: { level: "debug" | "info" | "warning" | "error"; message: string }[] = [];
  readonly masked = new Set<string>();

  debug(message: string): void {
    this.lines.push({ level: "debug", message });
  }
  info(message: string): void {
    this.lines.push({ level: "info", message });
  }
  warning(message: string): void {
    this.lines.push({ level: "warning", message });
  }
  error(message: string): void {
    this.lines.push({ level: "error", message });
  }
  mask(value: string): void {
    this.masked.add(value);
  }

  messages(level?: "debug" | "info" | "warning" | "error"): string[] {
    return this.lines.filter((l) => !level || l.level === level).map((l) => l.message);
  }
}
