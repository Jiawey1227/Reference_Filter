# Contributing

The project currently accepts bug reports and feature requests through GitHub Issues. External Pull Requests require prior discussion and maintainer approval.

Before contributing code, confirm that:

- you have the right to submit the contribution;
- the contribution can be distributed under the project's eventual license;
- no confidential employer, client, author, or paper data is included;
- tests and documentation are updated with the change.

## Local Checks

```bash
.venv/bin/python -m unittest discover -s tests -v
npm --prefix frontend run build
```

Never commit:

- API keys or credential-store exports;
- real spreadsheets or generated result files;
- files under `runtime/` or `cache/`;
- internal presentations or course scripts;
- logs containing personal or confidential data.

## Pull Requests

Accepted PRs should:

- keep changes scoped;
- include regression tests for behavior changes;
- preserve the local-only security model;
- update English documentation first and Chinese documentation when applicable;
- pass the cross-platform CI workflow.
