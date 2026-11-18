# Security Policy

## Supported Versions

Only the latest `0.1.x` preview release is supported with security fixes.

## Local-Only Design

Author Scope Screening is designed to bind to `127.0.0.1` and run on a single user's computer. It does not provide authentication, authorization, tenant isolation, or rate limiting for public deployment. Do not expose the service to a public network or a shared untrusted network.

## Sensitive Data

- Never commit API keys, credential-store exports, real author lists, result workbooks, or internal course materials.
- API keys may be saved only through the operating system credential store.
- Research text and scope text are sent to DashScope for processing.
- Job files are retained locally for seven days from their last update unless deleted earlier.
- Remove API keys and unnecessary personal information before sharing logs or screenshots.

## Dependency Auditing

Use `npm audit --omit=dev --prefix frontend` for the runtime dependency audit. Vite and TypeScript are development-only build tools and are not shipped in the browser bundle. Never expose the Vite development server to an untrusted network.

## Reporting a Vulnerability

While the repository is private, report vulnerabilities directly to the repository owner through the organization's approved private channel. After public release, use GitHub Security Advisories rather than a public Issue.

Include:

- affected version or commit;
- operating system;
- reproduction steps;
- impact;
- redacted logs or screenshots.

Do not include API keys, author records, or other restricted data.
