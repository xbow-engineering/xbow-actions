# Assess, issues, re-test

- `xbow-assess.yml` starts an assessment, waits for it, then opens issues for its findings.
- `xbow-verify-fix.yml` runs on every push to the default branch. When a merged pull request closes an
  XBOW issue (`Fixes #123`), it asks XBOW to re-test the finding and labels the issue `xbow:verifying`.

Add an hourly `findings` run (see 05-findings-to-issues) so re-test results show up without waiting for
the next assessment.
