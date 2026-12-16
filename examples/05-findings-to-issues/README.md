# Findings to issues

The `findings` action keeps one GitHub issue per XBOW finding.

- It opens issues for findings that match `states` and `min-severity`, highest severity first, up to
  `max-issues-per-run`.
- Issues close when the finding is fixed or invalid and reopen if it comes back. An issue a person
  closed stays closed.
- Only the marked section of the issue body is rewritten, so your notes stay.
- `assignees` can include `copilot` to assign the Copilot coding agent. That needs `agent-token`, a user
  token with issues and pull requests write access.

Issues contain exploit details, so use a private repository. Public repositories are refused unless
`allow-public: true`, and then get summaries only.
