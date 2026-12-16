# Source upload from a monorepo

Gives XBOW the application's source for a white-box assessment.

- `repository.upload: true` (or the `repository-upload` input) sends `git archive HEAD`, so only committed
  files go. A committed `.env` would go too, so exclude anything like that.
- `repository.path` limits the upload to one folder. Paths stay as they are in the repository, so file
  paths in findings match yours.
- An upload XBOW already has for the commit is reused, and older uploads are deleted.
- Uploads only happen when the action starts an assessment.
- `documentation` uploads files such as an OpenAPI spec alongside the source.
