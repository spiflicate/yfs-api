# Examples

These examples import only from the package root and are compiled by
`bun run type-check:examples` after `bun run build`.

- `01-public-read.ts`: OAuth 1.0 public read
- `02-oauth-oob-flow.ts`: interactive OAuth 2.0 OOB authorization and secure token persistence
- `03-nested-read.ts`: parent-preserving nested response traversal
- `04-roster-confirmation.ts`: roster write confirmation or `undefined`
- `05-raw-xml.ts`: unparsed XML access
- `06-frontend-adapter.ts`: experimental frontend API routes with optional internal browser-cookie tooling
- `08-frontend-retrying-fetch.ts`: a retrying `fetch` wrapper for the frontend adapter, with per-attempt timeouts

Examples are not run by CI and do not contain credentials.
