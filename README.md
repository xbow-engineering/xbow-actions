# XBOW GitHub Actions

GitHub Actions for [XBOW](https://xbow.com/platform), the autonomous offensive security platform. XBOW
finds and exploits vulnerabilities in your applications and APIs, proves each finding with a working
exploit, and re-tests fixes.

> [!NOTE]
> These actions are in preview. Inputs, outputs and behaviour may change before a stable release, so pin
> each action to a commit SHA.

| Action                                  | What it does                                                                             |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| [`assess`](./assess/action.yml)         | Creates or updates an XBOW asset, waits for its checks to pass, and starts an assessment |
| [`findings`](./findings/action.yml)     | Keeps one GitHub issue per XBOW finding and can assign a coding agent                    |
| [`verify-fix`](./verify-fix/action.yml) | Asks XBOW to re-test a finding when its fix reaches the default branch                   |

Every input and output is listed in each action's `action.yml`.

## Before you start

You need access to an XBOW organization.

1. Create an API key in the XBOW console (profile menu, Settings, Personal Access Tokens) and save it as
   the repository secret `XBOW_API_KEY`.
2. Save your organization ID as the repository variable `XBOW_ORG_ID`.
3. For `findings`, save the asset's ID as the repository variable `XBOW_ASSET_ID`, or use a config file
   with a single asset.

[`examples/`](./examples) has workflows to copy, from a quick start to the full assess, issues and
re-test loop.

## `assess`

```yaml
on:
  schedule: [{ cron: "0 3 * * 1" }]
  workflow_dispatch:

jobs:
  assess:
    runs-on: ubuntu-latest
    permissions: { contents: read }
    steps:
      - uses: actions/checkout@v4
      - uses: xbow-engineering/xbow-actions/assess@v0.1
        with:
          api-key: ${{ secrets.XBOW_API_KEY }}
          org-id: ${{ vars.XBOW_ORG_ID }}
          create-if-missing: true
          repository-upload: false
          start-url: |
            https://staging.example.com
            api.staging.example.com
```

Line 1 of `start-url` is where XBOW starts, and the asset is named after its domain. Every host listed is
added to the scope as a DNS `allow-attack` rule.

`asset` picks the asset. It takes an XBOW asset ID, an asset name, or the key of an entry under `assets:`
in the config file. Without it, the action uses the config file's only asset, or the start URL's domain as
the name. If that config asset sets `id` or `name`, `asset` has to match one of them.

`repository-upload` is required: set it to `true` or `false`, or set `repository.upload` in the config
file.

On each run the action:

1. Finds the asset. With `create-if-missing: true` it creates the asset if it doesn't exist; otherwise the run fails.
2. Skips if an assessment is already running (`on-existing`).
3. With `repository-upload`, uploads the source committed at `HEAD` (or just `repository-path`). An upload
   XBOW already has for the commit is reused, and older ones are deleted.
4. Applies the config. XBOW locks an asset once it has a completed assessment, so if the config changed
   after that, the run fails before spending credits (`onLockedChange` in the config file).
5. Runs the asset's checks and stops unless they all pass (`preflight`). With `start: false` it stops here
   and uploads nothing.
6. Starts the assessment and, with `wait: true`, waits for it to finish.

Assessments spend attack credits (`attack-credits`, default 120). Start lower while you try it out.

## `findings`

Run it on a schedule, or after `assess` with `wait: true`.

```yaml
on:
  schedule: [{ cron: "0 * * * *" }]
  workflow_dispatch:

jobs:
  sync:
    runs-on: ubuntu-latest
    concurrency: { group: "xbow-findings-${{ github.repository }}", cancel-in-progress: false }
    permissions: { issues: write, contents: read }
    steps:
      - uses: actions/checkout@v4
      - uses: xbow-engineering/xbow-actions/findings@v0.1
        with:
          api-key: ${{ secrets.XBOW_API_KEY }}
          org-id: ${{ vars.XBOW_ORG_ID }}
          asset: ${{ vars.XBOW_ASSET_ID }}
          assignees: octocat, copilot
          agent-token: ${{ secrets.XBOW_AGENT_PAT }}
```

- It opens an issue for each finding that matches `states` and `min-severity`, highest severity first, up
  to `max-issues-per-run`. The issue link is written back to the finding.
- Issues follow the finding. They close when XBOW marks it fixed or invalid and reopen if it comes back.
  An issue a person closed stays closed.
- Only the section between `<!-- xbow:begin -->` and `<!-- xbow:end -->` is rewritten, so your notes stay.
  Change the text with `findings.titleTemplate` and `findings.bodyTemplate` in the config file.
- `assignees` can include `copilot` to assign the Copilot coding agent. That needs
  `agent-token`, a user token, because `GITHUB_TOKEN` can't. If the assignment fails the issue is labelled
  `xbow:agent-failed`.
- The `matrix` output lists the findings as JSON for `strategy.matrix`, so you can run your own agent per
  finding. See [`examples/08-agent-fixes`](./examples/08-agent-fixes).

Finding text comes from the tested application and is treated as untrusted. It is escaped, mentions are
defused and secrets are redacted. The action refuses public repositories unless `allow-public: true`, and
then writes summaries only. It only touches issues created by its own token or by `trusted-authors`.

## `verify-fix`

```yaml
on:
  push: { branches: [main] }

jobs:
  verify:
    runs-on: ubuntu-latest
    permissions: { issues: write, pull-requests: read, contents: read }
    steps:
      - uses: xbow-engineering/xbow-actions/verify-fix@v0.1
        with:
          api-key: ${{ secrets.XBOW_API_KEY }}
```

For each XBOW issue closed by the push (`Fixes #123` in a merged pull request or commit message), it asks
XBOW to re-test the finding and labels the issue `xbow:verifying`. The next `findings` run closes it, or
reopens it if the vulnerability is still there.

## Config file

Settings such as headers, boundary rules, credentials and rate limits go in `.xbow/config.yml`. The
actions load it when it exists, and action inputs override it. Set `config:` to another path, inline YAML
or `none`.

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/xbow-engineering/xbow-actions/v0.1/src/schemas/config.v1.schema.json
version: 1
organizationId: 00000000-0000-0000-0000-000000000000

asset:
  startUrl: https://staging.example.com
  headers:
    X-Api-Key: ${STAGING_API_KEY}
  dnsBoundaryRules:
    - { filter: admin.staging.example.com, action: deny }
  credentials:
    - name: Admin
      type: username-password
      username: admin
      password: ${STAGING_ADMIN_PASSWORD}
  assessment:
    attackCredits: 120
```

- `${NAME}` comes from the step's `env:` and is masked in logs. Quote it inside `{ ... }`.
- The API key is never read from the file.
- Credential secrets are sent only when the credential is created, or with `rotateCredentials: true`,
  because changing one resets the asset's checks.
- For several assets, use `assets:` keyed by name and pick one with the `asset` input. See
  [`examples/03-multiple-environments`](./examples/03-multiple-environments).
- Protect `.xbow/` with CODEOWNERS, since it controls what XBOW attacks.

## Proxies

On self-hosted runners, all three actions use `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` the same way the
Actions toolkit does. Credentials in the proxy URL are masked in logs. If the proxy re-signs TLS, add its
CA with `NODE_EXTRA_CA_CERTS`.

## Development

Needs Node 24 and pnpm 12.

```sh
pnpm install
pnpm run check          # format, lint and typecheck
pnpm test               # tests against a fake XBOW API
pnpm run package        # build dist/index.js, which is committed
pnpm run local assess   # run against a real organization using .env
```

See [`AGENTS.md`](./AGENTS.md) for the layout and coding rules.

## License

MIT. See [`LICENSE`](./LICENSE).
