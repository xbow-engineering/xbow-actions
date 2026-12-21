# Fix findings with a coding agent

One job lists the findings, then a coding agent fixes each one in its own job and pull request.

1. `list` runs `findings` with `create-issues: false` and `min-severity: critical`. Its `matrix` output
   has one entry per finding with the details the agent needs and a fix branch (`xbow/fix-<finding id>`).
   Findings that already have an open pull request on that branch, or a closed issue, are left out.
2. `fix` runs once per finding with the agent set by the `XBOW_FIX_AGENT` variable: `claude` (default),
   `codex` or `cursor`. The agent edits files and the last step opens the pull request.
3. `copilot` shows the Copilot route instead: `findings` opens an issue per finding and assigns Copilot,
   which opens its own pull request.

## Secrets and variables

| Name                           | Kind      | Used for                                                    |
| ------------------------------ | --------- | ----------------------------------------------------------- |
| `XBOW_API_KEY`                 | secret    | All jobs                                                    |
| `XBOW_ORG_ID`, `XBOW_ASSET_ID` | variables | All jobs                                                    |
| `XBOW_FIX_AGENT`               | variable  | `claude`, `codex` or `cursor` (default `claude`)            |
| `ANTHROPIC_API_KEY`            | secret    | Claude Code                                                 |
| `OPENAI_API_KEY`               | secret    | Codex                                                       |
| `CURSOR_API_KEY`               | secret    | Cursor                                                      |
| `XBOW_PR_TOKEN`                | secret    | Optional token for opening pull requests so CI runs on them |
| `XBOW_AGENT_PAT`               | secret    | Assigning Copilot (`GITHUB_TOKEN` can't assign agents)      |

Pull requests opened with `GITHUB_TOKEN` don't trigger other workflows. Use a fine-grained token with
contents and pull requests write access as `XBOW_PR_TOKEN` if you want CI on them.

## Safety

- Finding details come from the tested application, so treat them as untrusted. The prompt marks them as
  data, and they reach the agent as an input or environment variable, never inside a shell command.
- Keep the repository private. The job log shows step inputs, including the prompt.
- Review every pull request. XBOW's re-test (see 06-full-loop) confirms whether a fix works.
- `details` is capped at about 60 KB per finding to stay within environment variable and output limits.
  A trimmed entry ends with a link to the finding in XBOW.
- Use `max-parallel` to limit how many agents run at once.
