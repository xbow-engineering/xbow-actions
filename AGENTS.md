# AGENTS.md

Notes for coding agents working on the XBOW GitHub Actions. User docs are in `README.md`.

## Layout

- `src/core/`: code shared by all actions, including the XBOW API client (`xbow/`), the config file
  (`config/`), GitHub helpers and issue markers
- `src/assess/`, `src/findings/`, `src/verify-fix/`: one folder per action
- `src/index.ts`: the bundle entry point
- `<action>/action.yml`: action metadata. `<action>/index.js` runs the action from `dist/index.js`
- `tests/`: Vitest, with fake XBOW and GitHub APIs in `tests/helpers/`
- `examples/`: workflows to copy, checked by `tests/examples.test.ts`

## Commands

```sh
pnpm install
pnpm run check      # format, lint and typecheck
pnpm test
pnpm run generate   # regenerate the config JSON Schema
pnpm run package    # rebuild dist/index.js
```

Run `check` and `test` before committing. Commit `dist/index.js` after `package`, since CI fails when
it's out of date.

## Rules

- Every XBOW request pins `X-XBOW-API-Version` (`src/core/version.ts`). Validate each response field you
  read with Zod in `src/core/xbow/types.ts`.
- Only GET, PUT and DELETE are retried. Never retry a POST blindly.
- XBOW locks an asset once it has an ongoing or completed assessment. Keep the fake API in sync with that.
- Only send credential secrets when the credential is new or `rotateCredentials` is set.
- The `asset` input is an asset ID if it's a UUID, else a key under `assets:`, else an asset name
  (`parseAssetInput` in `src/core/config/load.ts`). Only `assess` creates assets, and only with
  `create-if-missing: true`.
- Config `version: 1` only gains optional fields whose defaults keep current behaviour. Breaking changes
  need a new version.
- Throw `ActionError` for problems the user can fix, and mask secrets with `logger.mask`.
- Finding text is untrusted. Render it through `src/findings/render.ts`.
- Comments: file headers and doc comments on exported items only, a sentence or two each. No inline
  comments.
- Docs (README, examples, `action.yml`) are for people. Keep them short and only describe supported
  features.
- ESM with NodeNext, so relative imports end in `.js`.
