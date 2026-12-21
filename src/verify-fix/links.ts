/**
 * Finds the issues a push or merged pull request closed, from the pull requests'
 * closing references and closing keywords in commit messages (`Fixes #12`).
 * Only issues in the same repository count.
 */

import type { GitHub, RepoContext } from "../core/github.js";
import type { Logger } from "../core/logger.js";

const CLOSING_KEYWORD = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi;

interface PushCommit {
  id: string;
  message: string;
}

export function issueNumbersInMessage(message: string): number[] {
  return [...message.matchAll(CLOSING_KEYWORD)].map((m) => Number(m[1]));
}

export interface LinkedIssues {
  issueNumbers: number[];
  skipped?: string;
}

export async function findClosedIssues(
  github: GitHub,
  context: RepoContext,
  logger: Logger,
): Promise<LinkedIssues> {
  const repo = { owner: context.owner, repo: context.repo };
  const numbers = new Set<number>();
  const pulls = new Set<number>();
  const payload = context.payload;

  if (context.eventName === "pull_request" || context.eventName === "pull_request_target") {
    const pr = payload["pull_request"] as { number?: number; merged?: boolean } | undefined;
    if (!pr?.number || !pr.merged)
      return { issueNumbers: [], skipped: "the pull request was not merged" };
    pulls.add(pr.number);
  } else if (context.eventName === "push") {
    const ref = payload["ref"] as string | undefined;
    const defaultBranch = (payload["repository"] as { default_branch?: string } | undefined)
      ?.default_branch;
    if (defaultBranch && ref !== `refs/heads/${defaultBranch}`) {
      return {
        issueNumbers: [],
        skipped: `${ref ?? "this ref"} is not the default branch (${defaultBranch})`,
      };
    }
    for (const commit of await pushedCommits(github, context, logger)) {
      for (const n of issueNumbersInMessage(commit.message)) numbers.add(n);
      const { data: prs } = await github.rest.repos.listPullRequestsAssociatedWithCommit({
        ...repo,
        commit_sha: commit.id,
      });
      for (const pr of prs) if (pr.merged_at) pulls.add(pr.number);
    }
  } else {
    return {
      issueNumbers: [],
      skipped: `the ${context.eventName || "unknown"} event isn't supported (use push)`,
    };
  }

  for (const number of pulls) {
    for (const n of await closingIssues(github, context, number)) numbers.add(n);
  }
  return { issueNumbers: [...numbers].sort((a, b) => a - b) };
}

async function pushedCommits(
  github: GitHub,
  context: RepoContext,
  logger: Logger,
): Promise<PushCommit[]> {
  const payload = context.payload;
  const commits = (payload["commits"] as PushCommit[] | undefined) ?? [];
  const before = payload["before"] as string | undefined;
  const after = payload["after"] as string | undefined;
  if (commits.length < 20 || !before || !after || /^0+$/.test(before)) return commits;
  try {
    const { data } = await github.rest.repos.compareCommitsWithBasehead({
      owner: context.owner,
      repo: context.repo,
      basehead: `${before}...${after}`,
      per_page: 250,
    });
    return data.commits.map((c) => ({ id: c.sha, message: c.commit.message }));
  } catch (error) {
    logger.warning(
      `Could not list all pushed commits; using the first ${commits.length}: ${String(error)}`,
    );
    return commits;
  }
}

async function closingIssues(
  github: GitHub,
  context: RepoContext,
  prNumber: number,
): Promise<number[]> {
  const result = await github.graphql<{
    repository: {
      pullRequest: {
        closingIssuesReferences: {
          nodes: { number: number; repository: { nameWithOwner: string } }[];
        };
      } | null;
    } | null;
  }>(
    `query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          closingIssuesReferences(first: 50) {
            nodes { number repository { nameWithOwner } }
          }
        }
      }
    }`,
    { owner: context.owner, name: context.repo, number: prNumber },
  );
  const self = `${context.owner}/${context.repo}`.toLowerCase();
  return (result.repository?.pullRequest?.closingIssuesReferences.nodes ?? [])
    .filter((n) => n.repository.nameWithOwner.toLowerCase() === self)
    .map((n) => n.number);
}
