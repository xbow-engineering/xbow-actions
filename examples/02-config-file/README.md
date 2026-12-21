# One asset in a config file

Headers, boundary rules, credentials, rate limits and time windows go in `.xbow/config.yml`, which the
action loads automatically.

- Write secrets as `${NAME}` and map them from GitHub secrets in the step's `env:`. They are masked in
  logs.
- Credential passwords are sent when the credential is created. After that, set `rotateCredentials: true`
  to send them again, because changing one resets the asset's checks.
- The `yaml-language-server` line at the top gives you autocomplete in editors.

Copy `.xbow/config.yml` and `.github/workflows/xbow-assess.yml` into your repository.
