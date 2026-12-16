# Examples

Workflows and config files to copy. Each folder uses the same paths as your repository:
`.github/workflows/` for workflows and `.xbow/config.yml` for the optional config file.

| Example                                                | What it shows                                                                 |
| ------------------------------------------------------ | ----------------------------------------------------------------------------- |
| [01-quick-start](./01-quick-start)                     | Assess a web app with action inputs only                                      |
| [02-config-file](./02-config-file)                     | One asset with headers, boundary rules and credentials in a config file       |
| [03-multiple-environments](./03-multiple-environments) | Staging and production in one config file, assessed with a matrix             |
| [04-source-upload](./04-source-upload)                 | Upload one folder of a monorepo plus API documentation                        |
| [05-findings-to-issues](./05-findings-to-issues)       | Turn findings into issues and assign a person and a coding agent              |
| [06-full-loop](./06-full-loop)                         | Assess, sync issues, and re-test findings when their fixes merge              |
| [07-self-hosted-proxy](./07-self-hosted-proxy)         | Self-hosted runners behind a proxy                                            |
| [08-agent-fixes](./08-agent-fixes)                     | Have Claude Code, Codex, Cursor or Copilot fix each finding in a pull request |

Every example needs the `XBOW_API_KEY` secret and `XBOW_ORG_ID` variable described in the
[main README](../README.md#before-you-start). The examples use `@v0.1`; pin to a commit SHA instead.

A few things to know:

- Assessments spend attack credits (`attack-credits`, default 120).
- XBOW locks an asset after its first completed assessment. If the config changes after that, `assess`
  fails before spending credits.
- An assessment starts only when every asset check passes. Checks can take several minutes.
- Protect `.xbow/` with CODEOWNERS, since it controls what XBOW attacks.
