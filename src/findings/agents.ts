/**
 * Assigns coding agents to issues through GitHub's GraphQL API. Needs a user
 * token (`agent-token`); GitHub rejects GITHUB_TOKEN and App tokens. Copilot is
 * matched by its documented login, Claude and Codex by login prefix.
 */

import { errorMessage } from "../core/errors.js";
import type { GitHub } from "../core/github.js";
import type { Agent } from "./options.js";

const AGENT_LOGIN_PREFIX: Record<Agent, string> = {
  copilot: "copilot-swe-agent",
  claude: "claude",
  codex: "codex",
};

const FEATURES_HEADER = { "GraphQL-Features": "issues_copilot_assignment_api_support" };

interface Actor {
  login: string;
  id?: string;
}

export class AgentAssigner {
  private actors: Promise<Actor[]> | undefined;

  constructor(
    private readonly github: GitHub,
    private readonly owner: string,
    private readonly repo: string,
  ) {}

  /** Resolve the agent's node ID, or explain why it isn't assignable. */
  async agentId(agent: Agent): Promise<{ id: string } | { error: string }> {
    let actors: Actor[];
    try {
      actors = await (this.actors ??= this.loadActors());
    } catch (error) {
      this.actors = undefined;
      return { error: `could not list assignable agents: ${errorMessage(error)}` };
    }
    const prefix = AGENT_LOGIN_PREFIX[agent];
    const actor = actors.find((a) => a.login.toLowerCase().startsWith(prefix) && a.id);
    if (!actor?.id) {
      return {
        error:
          `\`${agent}\` is not an assignable coding agent in ${this.owner}/${this.repo}. ` +
          "Check that it is enabled for the repository (Copilot coding agent / partner agents) and that " +
          "agent-token belongs to a user with access to it.",
      };
    }
    return { id: actor.id };
  }

  /** Assign the agent while keeping the issue's existing assignees. */
  async assign(
    agent: Agent,
    issueNodeId: string,
    currentAssigneeNodeIds: string[],
  ): Promise<string | undefined> {
    const resolved = await this.agentId(agent);
    if ("error" in resolved) return resolved.error;
    try {
      await this.github.graphql(
        `mutation($assignableId: ID!, $actorIds: [ID!]!) {
          replaceActorsForAssignable(input: { assignableId: $assignableId, actorIds: $actorIds }) {
            __typename
          }
        }`,
        {
          assignableId: issueNodeId,
          actorIds: [...new Set([...currentAssigneeNodeIds, resolved.id])],
          headers: FEATURES_HEADER,
        },
      );
      return undefined;
    } catch (error) {
      return `GitHub refused to assign \`${agent}\`: ${errorMessage(error)}`;
    }
  }

  private async loadActors(): Promise<Actor[]> {
    const result = await this.github.graphql<{
      repository: { suggestedActors: { nodes: ({ login: string; id?: string } | null)[] } } | null;
    }>(
      `query($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) {
          suggestedActors(capabilities: [CAN_BE_ASSIGNED], first: 100) {
            nodes {
              login
              ... on Bot { id }
              ... on User { id }
            }
          }
        }
      }`,
      { owner: this.owner, name: this.repo, headers: FEATURES_HEADER },
    );
    return (result.repository?.suggestedActors.nodes ?? []).filter((n): n is Actor => n !== null);
  }
}
