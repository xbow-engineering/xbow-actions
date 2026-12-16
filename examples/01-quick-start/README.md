# Quick start

Assesses one web app every week using action inputs only.

With `create-if-missing: true`, the first run creates the asset, named after the start URL's
domain. Extra lines in `start-url` add more hosts to the scope. Run it by hand first with
`start: false` to create and check the asset without spending credits.

Copy `.github/workflows/xbow-assess.yml` into your repository.
