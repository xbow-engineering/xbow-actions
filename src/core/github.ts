/**
 * GitHub client and run context for `findings` and `verify-fix`. The client
 * waits out primary and secondary rate limits and retries transient errors.
 */
import { readFileSync } from "node:fs";

import { getOctokit } from "@actions/github";
import { retry } from "@octokit/plugin-retry";
import { throttling } from "@octokit/plugin-throttling";

import { ActionError } from "./errors.js";
import type { Logger } from "./logger.js";
import { VERSION } from "./version.js";

export type GitHub = ReturnType<typeof getOctokit>;

export interface GitHubOptions {
  token: string;
  logger: Logger;
  action: string;
  baseUrl?: string;
  rateLimitRetries?: number;
  throttle?: boolean;
  fetch?: typeof fetch;
}

/**
 * Octokit with throttling and retry. Tests pass `throttle: false` and their own
 * `fetch`, since the default proxy-aware fetch bypasses request interceptors.
 */
export function createGitHub(options: GitHubOptions): GitHub {
  const limit = options.rateLimitRetries ?? 3;
  return getOctokit(
    options.token,
    {
      baseUrl: options.baseUrl ?? process.env["GITHUB_API_URL"] ?? "https://api.github.com",
      userAgent: `xbow-actions/${VERSION} (${options.action})`,
      ...(options.fetch ? { request: { fetch: options.fetch } } : {}),
      throttle: {
        enabled: options.throttle ?? true,
        onRateLimit: (
          retryAfter: number,
          request: { method: string; url: string },
          _o: unknown,
          retryCount: number,
        ) => {
          options.logger.warning(
            `GitHub rate limit on ${request.method} ${request.url}; retrying in ${retryAfter}s`,
          );
          return retryCount < limit;
        },
        onSecondaryRateLimit: (
          retryAfter: number,
          request: { method: string; url: string },
          _o: unknown,
          retryCount: number,
        ) => {
          options.logger.warning(
            `GitHub secondary rate limit on ${request.method} ${request.url}; retrying in ${retryAfter}s`,
          );
          return retryCount < limit;
        },
      },
    },
    throttling,
    retry,
  );
}

export interface RepoContext {
  owner: string;
  repo: string;
  eventName: string;
  payload: Record<string, unknown>;
  serverUrl: string;
}

/** Repository and event details from the standard runner environment. */
export function repoContext(env: Record<string, string | undefined> = process.env): RepoContext {
  const full = env["GITHUB_REPOSITORY"];
  const [owner, repo] = full?.split("/") ?? [];
  if (!owner || !repo) throw new ActionError("GITHUB_REPOSITORY is not set (expected owner/repo).");
  let payload: Record<string, unknown> = {};
  const eventPath = env["GITHUB_EVENT_PATH"];
  if (eventPath) {
    try {
      payload = JSON.parse(readFileSync(eventPath, "utf8")) as Record<string, unknown>;
    } catch {
      payload = {};
    }
  }
  return {
    owner,
    repo,
    eventName: env["GITHUB_EVENT_NAME"] ?? "",
    payload,
    serverUrl: env["GITHUB_SERVER_URL"] ?? "https://github.com",
  };
}

/** Login behind the token. Installation tokens such as GITHUB_TOKEN report `github-actions[bot]`. */
export async function tokenIdentity(github: GitHub): Promise<string> {
  try {
    const { data } = await github.rest.users.getAuthenticated();
    return data.login;
  } catch {
    return "github-actions[bot]";
  }
}
