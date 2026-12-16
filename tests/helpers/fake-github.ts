/**
 * MSW fake of the GitHub REST and GraphQL endpoints `findings` and `verify-fix`
 * use. Add it with `server.use(...fakeGitHub.handlers)`.
 */
import { http, HttpResponse } from "msw";

export const GITHUB_API = "https://github.test";

export const testFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

type Json = Record<string, unknown>;

export interface FakeIssue {
  number: number;
  node_id: string;
  title: string;
  body: string | null;
  state: "open" | "closed";
  state_reason: string | null;
  labels: { name: string }[];
  assignees: { login: string; node_id: string }[];
  user: { login: string };
  closed_by: { login: string } | null;
  html_url: string;
  comments: { id: number; body: string; user: { login: string } }[];
  pull_request?: Json;
}

export interface FakeGitHubOptions {
  owner?: string;
  repo?: string;
  visibility?: "public" | "private" | "internal";
  userLogin?: string;
  actors?: { login: string; id: string }[];
}

export function createFakeGitHub(options: FakeGitHubOptions = {}) {
  const owner = options.owner ?? "acme";
  const repo = options.repo ?? "app";
  const base = `${GITHUB_API}/repos/${owner}/${repo}`;
  const state = {
    issues: new Map<number, FakeIssue>(),
    labels: new Set<string>(["bug"]),
    commitPulls: new Map<string, { number: number; merged_at: string | null }[]>(),
    closingIssues: new Map<number, number[]>(),
    assignedActors: new Map<string, string[]>(),
    actor: options.userLogin ?? "github-actions[bot]",
    openPulls: [] as { number: number; head: { ref: string } }[],
    pullsForbidden: false,
    issuesForbidden: false,
  };
  let nextIssue = 1;
  let nextComment = 1;

  const view = (i: FakeIssue) => ({
    ...i,
    comments: i.comments.length,
    url: `${base}/issues/${i.number}`,
  });
  const notFound = () => HttpResponse.json({ message: "Not Found" }, { status: 404 });

  function addIssue(partial: Partial<FakeIssue> = {}): FakeIssue {
    const number = partial.number ?? nextIssue++;
    nextIssue = Math.max(nextIssue, number + 1);
    const issue: FakeIssue = {
      number,
      node_id: `I_${number}`,
      title: `Issue ${number}`,
      body: "",
      state: "open",
      state_reason: null,
      labels: [],
      assignees: [],
      user: { login: state.actor },
      closed_by: null,
      html_url: `https://github.com/${owner}/${repo}/issues/${number}`,
      comments: [],
      ...partial,
    };
    state.issues.set(number, issue);
    return issue;
  }

  const handlers = [
    http.get(`${GITHUB_API}/repos/${owner}/${repo}`, () =>
      HttpResponse.json({
        name: repo,
        full_name: `${owner}/${repo}`,
        private: (options.visibility ?? "private") !== "public",
        visibility: options.visibility ?? "private",
      }),
    ),
    http.get(`${GITHUB_API}/user`, () =>
      options.userLogin
        ? HttpResponse.json({ login: options.userLogin })
        : HttpResponse.json({ message: "Resource not accessible by integration" }, { status: 403 }),
    ),

    http.get(`${base}/issues`, ({ request }) => {
      if (state.issuesForbidden) {
        return HttpResponse.json(
          { message: "Resource not accessible by integration" },
          { status: 403 },
        );
      }
      const url = new URL(request.url);
      const label = url.searchParams.get("labels");
      const stateFilter = url.searchParams.get("state") ?? "open";
      const items = [...state.issues.values()].filter(
        (i) =>
          (!label || i.labels.some((l) => l.name === label)) &&
          (stateFilter === "all" || i.state === stateFilter),
      );
      return HttpResponse.json(items.map((i) => ({ ...view(i), closed_by: undefined })));
    }),
    http.get(`${base}/issues/:number`, ({ params }) => {
      const issue = state.issues.get(Number(params["number"]));
      return issue ? HttpResponse.json(view(issue)) : notFound();
    }),
    http.post(`${base}/issues`, async ({ request }) => {
      const body = (await request.json()) as {
        title: string;
        body: string;
        labels?: string[];
        assignees?: string[];
      };
      for (const l of body.labels ?? []) {
        if (!state.labels.has(l))
          return HttpResponse.json({ message: `label ${l} missing` }, { status: 422 });
      }
      const issue = addIssue({
        title: body.title,
        body: body.body,
        labels: (body.labels ?? []).map((name) => ({ name })),
        assignees: (body.assignees ?? []).map((login) => ({ login, node_id: `U_${login}` })),
      });
      return HttpResponse.json(view(issue), { status: 201 });
    }),
    http.patch(`${base}/issues/:number`, async ({ params, request }) => {
      const issue = state.issues.get(Number(params["number"]));
      if (!issue) return notFound();
      const body = (await request.json()) as Json;
      if (body["title"] !== undefined) issue.title = body["title"] as string;
      if (body["body"] !== undefined) issue.body = body["body"] as string;
      if (Array.isArray(body["labels"]))
        issue.labels = (body["labels"] as string[]).map((name) => ({ name }));
      if (body["state"] === "closed" && issue.state === "open") {
        issue.state = "closed";
        issue.state_reason = (body["state_reason"] as string) ?? "completed";
        issue.closed_by = { login: state.actor };
      } else if (body["state"] === "open") {
        issue.state = "open";
        issue.state_reason = "reopened";
        issue.closed_by = null;
      }
      return HttpResponse.json(view(issue));
    }),
    http.get(`${base}/issues/:number/comments`, ({ params }) => {
      const issue = state.issues.get(Number(params["number"]));
      return issue ? HttpResponse.json(issue.comments) : notFound();
    }),
    http.post(`${base}/issues/:number/comments`, async ({ params, request }) => {
      const issue = state.issues.get(Number(params["number"]));
      if (!issue) return notFound();
      const { body } = (await request.json()) as { body: string };
      const comment = { id: nextComment++, body, user: { login: state.actor } };
      issue.comments.push(comment);
      return HttpResponse.json(comment, { status: 201 });
    }),
    http.post(`${base}/issues/:number/labels`, async ({ params, request }) => {
      const issue = state.issues.get(Number(params["number"]));
      if (!issue) return notFound();
      const { labels } = (await request.json()) as { labels: string[] };
      for (const name of labels)
        if (!issue.labels.some((l) => l.name === name)) issue.labels.push({ name });
      return HttpResponse.json(issue.labels);
    }),
    http.delete(`${base}/issues/:number/labels/:name`, ({ params }) => {
      const issue = state.issues.get(Number(params["number"]));
      if (!issue) return notFound();
      issue.labels = issue.labels.filter(
        (l) => l.name !== decodeURIComponent(String(params["name"])),
      );
      return HttpResponse.json(issue.labels);
    }),
    http.get(`${base}/labels`, () =>
      HttpResponse.json([...state.labels].map((name) => ({ name, color: "ededed" }))),
    ),
    http.post(`${base}/labels`, async ({ request }) => {
      const { name } = (await request.json()) as { name: string };
      if (state.labels.has(name))
        return HttpResponse.json({ message: "already_exists" }, { status: 422 });
      state.labels.add(name);
      return HttpResponse.json({ name }, { status: 201 });
    }),
    http.get(`${base}/pulls`, () =>
      state.pullsForbidden
        ? HttpResponse.json({ message: "Resource not accessible by integration" }, { status: 403 })
        : HttpResponse.json(state.openPulls),
    ),
    http.get(`${base}/commits/:sha/pulls`, ({ params }) =>
      HttpResponse.json(state.commitPulls.get(String(params["sha"])) ?? []),
    ),

    http.post(`${GITHUB_API}/graphql`, async ({ request }) => {
      const { query, variables } = (await request.json()) as { query: string; variables: Json };
      if (query.includes("suggestedActors")) {
        return HttpResponse.json({
          data: { repository: { suggestedActors: { nodes: options.actors ?? [] } } },
        });
      }
      if (query.includes("replaceActorsForAssignable")) {
        state.assignedActors.set(
          String(variables["assignableId"]),
          variables["actorIds"] as string[],
        );
        return HttpResponse.json({
          data: { replaceActorsForAssignable: { __typename: "ReplaceActorsForAssignablePayload" } },
        });
      }
      if (query.includes("closingIssuesReferences")) {
        const numbers = state.closingIssues.get(Number(variables["number"])) ?? [];
        return HttpResponse.json({
          data: {
            repository: {
              pullRequest: {
                closingIssuesReferences: {
                  nodes: numbers.map((number) => ({
                    number,
                    repository: { nameWithOwner: `${owner}/${repo}` },
                  })),
                },
              },
            },
          },
        });
      }
      return HttpResponse.json({ errors: [{ message: "unknown query" }] }, { status: 400 });
    }),
  ];

  return { handlers, state, owner, repo, addIssue };
}
