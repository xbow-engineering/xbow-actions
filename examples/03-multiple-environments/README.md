# Several environments

List assets under `assets:` with any key and pick one per run with the `asset` input. Top-level
`assessment:` and `findings:` are defaults each asset can override.

The workflow assesses every environment with a matrix. Each environment is its own XBOW asset, so a
completed assessment on staging doesn't lock production.
