# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Support Policy

- `2.1.x` and newer are the supported API line.
- All releases earlier than `2.1.0` are deprecated and unsupported.
- Legacy entries remain below for historical reference only.

## [Unreleased]

### Added

- `FrontendApiError` now has a `kind` (`route`, `request`, `timeout`,
  `aborted`, `network`, `http`, or `parse`), keeps the thrown `fetch` error as
  `cause`, and exposes `retryAfter` seconds from Yahoo's `Retry-After` header.
- `isFrontendRateLimited(error)` recognizes HTTP `429` and Yahoo's `999`
  throttling status.
- `YahooFrontendApiClient` accepts `timeoutMs: 0` or `Infinity` to send no
  deadline, so a retrying `fetch` wrapper can own per-attempt timeouts.
- Documentation of the frontend timeout and retry contract, with a retrying
  `fetch` example.

### Fixed

- The frontend adapter no longer calls the default global `fetch` as a method
  of the client, which threw "Illegal invocation" in Cloudflare Workers.

### Changed

- `timeoutMs: 0` on `YahooFrontendApiClient` now sends no deadline. It
  previously made every request fail at once.
- `YahooFrontendApiClient` rejects a negative or `NaN` `timeoutMs` when it is
  created. Such values previously made every request fail.
- A frontend response body that fails mid-read is now reported with
  `kind: 'network'` and the message "Frontend API response could not be
  read", instead of as invalid JSON.

## [2.3.1] - 2026-12-08

### Fixed

- The experimental frontend adapter now fetches Yahoo's browser-session crumb
  before an allowlisted roster `PUT`, and sends it with `format=json_f`.

### Security

- Updated `fast-xml-parser`, `undici`, and Express dependencies to address
  security advisories.

## [2.3.0] - 2026-09-25

### Added

- `TeamResource`/`TeamsCollection.include('standings')`, requesting a team's
  own rank and outcome record (`teamStandings`) as a `;out=` expansion.
- `LeagueResource`/`LeaguesCollection.include('draftresults')`, requesting a
  league's draft picks (`draftResults`) as a `;out=` expansion.
- `YahooDraftResultDto`, `YahooTeamWithStandingsDto`, and
  `YahooLeagueWithDraftResultsDto` normalized types for the above.

### Changed

- The experimental frontend adapter now gates on capability instead of a
  route allowlist. `resolveFrontendRoute` selects a host from the method and
  API version (v2 reads → `pub-api-ro`, v2 writes → `pub-api-rw`, v3 →
  `pub-api`) and only throws for paths outside `/fantasy/v2/` and
  `/fantasy/v3/`, for v3 writes, or for writes outside the write allowlist.
  Every v2 read, including `league/{league_key}/teams`, goes to `pub-api-ro`;
  a live check showed it serves the same body as `pub-api-rw`.
- Frontend writes are gated by a separate internal write allowlist, which
  currently holds only `PUT /fantasy/v2/team/{team_key}/roster`. It applies to
  `YahooFrontendApiClient.post()`, `.put()`, `.delete()` and typed resource
  writes alike, and is anchored at both ends, so look-alike paths such as
  `.../roster/players` or `.../roster;x=1/players` (accepted by the previous
  start-anchored patterns) are now rejected before a request is sent.
- `FrontendApiError` messages for rejected requests include Yahoo's error
  description when the response carries one (never for `401`/`403`).
- The frontend verification matrix records route evidence instead of the
  adapter's local policy; probe results report `adapterHost`.
- Verified the read-only `league/{league_key}/draftresults` and
  `team/{team_key}/standings` nested routes and the top-level
  `transactions;transaction_keys=...` collection route live against Yahoo's
  public read-only host, and recorded them in the frontend verification
  matrix.

### Removed

- The frontend adapter read allowlist. Any `GET` under `/fantasy/v2/` or
  `/fantasy/v3/` is sent; Yahoo rejects routes it does not serve.

## [2.2.2] - 2026-09-12

### Fixed

- Expanded the experimental frontend adapter allowlist to accept the
  observed, read-only `player/{player_key}/stats` nested route (GET only),
  enabling date-scoped `playerStats` reads (e.g.
  `stats;type=date;date=YYYY-MM-DD`) through the frontend adapter. Verified
  against Yahoo's live public read-only host, which returns
  `coverage_type: date` for this route (unlike league-nested player
  expansions, which fall back to season coverage).

## [2.2.1] - 2026-07-31

### Added

- Frontend API verification matrix for probing observed and candidate
  read-only routes against Yahoo without sending writes.

### Changed

- Expanded the experimental frontend adapter allowlist for verified public
  game collections and game child reads.
- Documented the verified frontend route coverage and retained rejection of
  unverified routes.

## [2.2.0] - 2026-07-31

### Overview

Experimental Yahoo frontend API adapter layered over the canonical fluent resource API.

### Added

- `createFrontendApi` for building the fluent resource API over observed Yahoo frontend routes.
- Public `FrontendResourceApiOptions` and `HttpTransport` types for configuring and extending resource transports.
- Frontend adapter coverage for public and private resource reads, including route validation and read-only public access enforcement.
- A frontend chaining example covering public reads and private browser-session reads from storage state or a copied `Cookie` header.

### Changed

- Frontend v2 route validation now requires resource keys and covers the observed league-to-teams read route.
- Resource clients depend on the smaller transport interface, allowing them to run through the frontend adapter.
- Fluent private resource access requires explicit `access: 'private'` configuration and forwards the supplied browser session only to the request.

### Notes

- The frontend adapter remains experimental, is based on observed Yahoo web routes, and does not replace the documented OAuth client.
- Public frontend access is read-only; private reads and writes require the browser-session access flow and explicit user-managed cookies.

## [2.1.0] - 2026-07-14

### Overview
Stable ESM release of the parent-preserving resource API.

### Added
- OAuth 1.0 and OAuth 2.0 clients and public types at the package root.
- Normalized DTOs and common Yahoo key/scalar types.
- OAuth authorization request state generation and validation.
- Package-root examples for reads, token storage, roster confirmation, and raw XML.
### Changed
- Native Node ESM output uses explicit `.js` relative specifiers and NodeNext declarations.
- Nested reads preserve parent response hierarchy.
- The package requires Node.js 18 or newer and no longer declares TypeScript as a peer dependency.
- Release verification builds, packs, installs, imports, signs OAuth 1.0, and type-checks the exact tarball.

### Deprecated

- All `2.0.0-beta.*` and `1.x` releases are historical and unsupported.
- Transaction mutation builders/resources are not part of the stable root export surface.

### Fixed
- OAuth 1.0 signing now uses native ESM `node:crypto` imports.
- Strict integration tests follow selectors, parent hierarchy, expansions, and current OAuth behavior.
- Token-file detection now uses the asynchronous storage contract.

### Notes
- Normal integration tests are read-only; destructive probes require a separate manual opt-in.
- No publication or tag is created by repository release verification.

## Legacy Releases

Entries below this heading are retained for history only. They do not represent the supported API line.

## [2.0.0-beta.4] - 2026-03-20

### Overview

Incremental beta release focused on team roster editing support, request typing/schema cleanup, and stronger validation around request-builder filters and write flows.

### Added

- **Roster Editing Helper:** Added `team(...).roster(...).updateLineup(...)` for staged roster `PUT` requests, with exported `RosterChangeRequest` typing for week-based and date-based lineup updates.
- **Roster Editing Example:** Added a dedicated request-builder example covering weekly and daily lineup updates, preview XML generation, and live-authenticated execution paths.
- **Roster Edit Coverage:** Added request-builder and client typing coverage for roster edit flows, including compile-time checks for valid chaining and stage-restricted helpers.

### Changed

- **Request Typing Schema:** Consolidated request stage metadata and response inference around a central `RouteSchema`, replacing older scattered request typing definitions with a single source of truth.
- **Request Type Organization:** Renamed query-context terminology to request-context terminology and moved request parameter/filter definitions into `filters.ts` for clearer type exports.
- **Date Normalization:** Updated request-builder date handling so date-based filters and roster edit payloads consistently normalize and validate `YYYY-MM-DD` values, including `Date` inputs.
- **Examples and Docs:** Expanded request-builder documentation for roster editing and refreshed example naming and integration guidance to match the current v2 beta surface.

### Fixed

- **Roster Coverage Validation:** Added explicit runtime validation for roster update payloads so missing required `week` or `date` values fail fast before dispatch.
- **Request Builder Typing:** Tightened response inference and stage constraints for root games, nested user chains, roster player paths, and invalid runtime transitions.
- **Parameter Surface Cleanup:** Removed unused request parameter exports and aligned helper naming toward clearer, more consistent request-builder terminology.

### Notes

- This release extends the v2 beta write workflow beyond transactions into team roster updates while continuing the request typing cleanup introduced in earlier beta releases.

## [2.0.0-beta.3] - 2026-03-15

### Overview

Incremental beta release focused on transaction write ergonomics, new transaction payload builders, games collection query filters, and expanded test/documentation coverage for transaction workflows.

### Added

- **Transaction Payload Builder:** Added `TransactionBuilder` for fluent construction of add/drop and pending-trade payloads, including FAAB bids and optional trade notes.
- **Staged Transaction Write Helpers:** Added request-builder `create`, `edit`, and `cancel` helpers for transaction endpoints, designed for staged write execution via `execute()`.
- **Games Collection Filters:** Added request-builder helpers for root games collection filters: `isAvailable`, `gameTypes`, `gameCodes`, and `seasons`.
- **Trade/Drop Semantics Probe:** Added an opt-in live integration scaffold to validate pending-trade drop-player payload behavior across leagues.
- **Transaction Builder Coverage:** Added dedicated unit coverage for `TransactionBuilder` mode inference, payload shape validation, and error paths.

### Changed

- **Write Dispatch Flow:** Updated request-builder write execution to support staged write state, including explicit dispatch paths for collection-scoped edit/cancel operations.
- **Automatic XML Serialization:** Updated transaction write requests so object payloads are normalized to Yahoo XML at dispatch time for `POST`/`PUT` transaction paths.
- **Public Exports:** Exported `TransactionBuilder` from package entrypoints for direct consumer use.
- **Examples and Guides:** Added a new request-builder transaction example and expanded transactions guide coverage for edit/cancel semantics and pending-trade notes.

### Fixed

- **Execute Reuse Guard:** Prevented accidental duplicate `execute()` calls after a staged write has already been successfully sent unless a new write is explicitly staged.
- **Write Retry Semantics:** Preserved staged write state after failed write attempts so callers can retry `POST`/`PUT`/`DELETE` execution without rebuilding the request chain.
- **Game Parameter Naming:** Aligned game filter parameter naming toward pluralized `seasons` usage in request parameter definitions.

### Notes

- This release further stabilizes v2 transaction write flows and test scaffolding while keeping the broader beta API surface incremental.

## [2.0.0-beta.2] - 2026-03-14

### Overview

Incremental beta release focused on transaction write workflows, request-builder coverage for transaction paths, and safer HTTP body handling for Yahoo write operations.

### Added

- **Transaction Fluent Writes:** Added fluent request-builder support for direct transaction resource paths plus `POST`, `PUT`, and `DELETE` execution against transaction endpoints.
- **Transaction Collection Filters:** Added transaction collection helpers for `type`, `types`, and `team_key` parameters when querying league transactions.

### Changed

- **Transaction Key Modeling:** Updated transaction key typing so standard transactions, waiver claims, and pending trades can be addressed through a single transaction resource path model.
- **Write Request Options:** Expanded request-builder write helpers to accept raw string payloads and request options for transaction-oriented write calls.

### Fixed

- **XML Content Type Handling:** Updated `HttpClient` to default string `POST`/`PUT` bodies to `application/xml` while preserving explicit `Content-Type` overrides.
- **Regression Coverage:** Added unit coverage for transaction path construction, transaction write execution helpers, and content-type behavior for JSON, XML, and delete requests.

### Notes

- This release is focused on transaction API ergonomics and correctness; no additional breaking changes are expected beyond the existing v2 beta surface.

## [2.0.0-beta.1] - 2026-03-12

### Overview

Incremental beta release focused on strengthening the v2 request typing model and aligning key-type behavior across core types and tests.

### Added

- **Request Type Definitions:** Expanded request-context and response-type definitions to improve type-safe request construction across the v2 request flow.

### Changed

- **Key Type Flexibility:** Updated league, team, player, transaction, waiver-claim, and pending-trade key types to support broader string-based key unions.

### Fixed

- **Test Type Alignment:** Updated `RequestBuilderClient` league-key test typing to match the current key-type model.

### Notes

- This release is focused on type-system quality and developer experience; no runtime behavior changes are expected.

---

## [2.0.0-beta.0] - 2026-03-12

### Overview

First beta release of the v2 line, driven by a major refactor/rewrite after v1.1.1.
This release reshapes the API around a composable request-building workflow and removes the legacy resource-oriented surface.

### Added

- **Composable Request Builder:** Introduced request-builder-first API (`src/request/builder.ts`, `src/request/index.ts`) for flexible Yahoo path composition.
- **Query Type Layer:** Added dedicated query typing modules under `src/types/query/*`.
- **Client Test Coverage:** Added request-builder-centric and client-focused tests, including `RequestBuilderClient` unit coverage.

### Changed

- **Client Flow:** Refactored `HttpClient` token handling to use a token-provider callback and improved 401 refresh behavior.
- **Examples & Docs:** Reworked examples and docs to align with request-builder usage; removed outdated advanced-query docs/examples.
- **Project Cleanup:** Consolidated and removed obsolete scripts and debug helpers no longer aligned with the v2 direction.

### Removed

- **Legacy Resources:** Removed resource modules (`GameResource`, `LeagueResource`, `PlayerResource`, `TeamResource`, `TransactionResource`, `UserResource`).
- **Legacy Query APIs:** Removed `AdvancedQuery` and `QueryBuilder` implementations from the v1.x approach.

### Breaking Changes

- **Public API Surface:** v1.x resource-based usage patterns are no longer the primary API in this beta.
- **Migration Required:** Existing integrations using removed resource/query-builder APIs will require code changes.
- **Beta Stability:** This is a beta release and public API details may still evolve before stable v2.0.0.

### Deprecated

- **v1.x Line:** All v1.x releases are officially deprecated and no longer recommended for new or existing production use.
- **Support Status:** v1.x is in end-of-life maintenance status and should be migrated to v2.

### Notes

- Migrate all active integrations to the v2 API surface as soon as possible.

---

## [1.1.1] - 2025-11-29

Patch release with bug fixes, parser improvements, and type/refactor cleanups.

### Changed

- **Refactor:** Response types and resource handling reorganized for consistency (game, league, player, team, transaction).
- **Refactor:** Streamlined TypeScript types and simplified `AdvancedQuery` / `QueryBuilder` type safety.
- **Remove:** Unused local OAuth server implementation removed.

### Fixed

- **XML Parser:** Handle empty arrays represented as empty strings and optimized parsing performance.
- **Advanced Query Builder:** Fixed query parameter serialization edge cases.
- **Response Handling:** Resolved edge cases when extracting data from parsed XML responses.

### Added

- **Types:** Stubs for MLB, NBA, and NFL added to support future sport-specific types.

### Notes

- **HttpClient:** TODO added to track automatic token-refresh handling in a future patch.
- **LeagueResource:** `getScoreboard` updated to return a `League`-typed response.

No breaking changes; safe to upgrade for fixes and refactors.

---

## [1.1.0] - 2025-11-24

### Overview

Major refactor addressing significant implementation flaws in v1.0.0. This release improves XML parsing, enhances the API with an advanced query builder, and reorganizes documentation for clarity.

### Added

#### Advanced Query Builder (⚠️ Experimental)

- **Advanced Query Builder** - New `client.advanced()` method for constructing complex API requests with fluent API
- Support for resource chaining, parameter passing, and output selection
- Enables queries not covered by standard resource methods
- ⚠️ API and behavior may change; use with caution in production

#### Testing & Fixtures

- **Data Collection Script** - `multi-league-collector.ts` for gathering comprehensive fixture data from real Yahoo Fantasy API
- Enhanced fixture data covering multiple sports and league configurations
- Script-based discovery of league and team keys for integration testing

#### Developer Tools

- **Auto-Discovery Script** - Automatically find and configure test resources from user's Yahoo Fantasy account
- Comprehensive fixture management and data collection infrastructure

### Changed

#### Core Improvements

- **Response Property Names** - Updated game, player, and team response property names for consistency
- **Array Normalization** - Enhanced XML parser array normalization with mappings for users and leagues
- **Transaction Interfaces** - Streamlined transaction API interfaces and documentation
- **Response Handling** - Updated response handling in resource classes for better data extraction

#### Documentation

- **Restructured Docs** - Reorganized documentation files for the Yahoo API guide
- **Removed Outdated Docs** - Cleaned up CI/CD and OAuth improvement documentation
- **API Documentation** - Added comprehensive documentation for players, teams, transactions, and users
- **Design Folder Cleanup** - Removed outdated design documents and summaries
- **README Updates** - Updated README to remove design folder references and reflect current capabilities

#### Type System

- **Type Organization** - Restored and reorganized TypeScript response types into dedicated folder structure
- **Type Consistency** - Improved type consistency across resource clients

### Fixed

#### Parser & XML Handling

- **Array Normalization** - Fixed nested array handling for Yahoo API responses (`[[{...}], null]` format)
- **XML Parser Mappings** - Added proper mappings for users and leagues in array normalization

#### Type & Build Issues

- **TypeScript Diagnostics** - Resolved TypeScript warnings and diagnostic errors in tests
- **Import Cleanup** - Cleaned up imports to enable proper building

### Other

- Removed exposed client credentials from repository history
- Cleaned out legacy fixture data and consolidated test infrastructure
- Minor improvements to error handling and validation

### Upgrade Guide from 1.0.0

If upgrading from v1.0.0, be aware of:

- **Response property names** have been updated for consistency - review your usage of resource responses
- **Array normalization** has been improved - nested arrays should now parse correctly
- **Advanced query builder** is experimental - prefer standard resource methods for stable APIs

---

## [1.0.0] - 2025-11-16

### Initial Release

First stable release of yfs-api, a TypeScript wrapper for the Yahoo Fantasy Sports API.

### Added

#### Core Features

- **OAuth 1.0 Support** - Public API access without user authentication
- **OAuth 2.0 Support** - User authentication with token refresh support
- **Token Storage Interface** - Save and restore authentication tokens between sessions
- **Resource-Based API** - Client organization for user, league, team, player, game, and transaction
- **TypeScript Support** - Type definitions with IDE autocomplete
- **JSDoc** - Inline documentation on public APIs

#### Resources

- **UserResource** - Get current user, games, leagues, and teams
- **LeagueResource** - Fetch league details, settings, standings, scoreboard, and teams
- **TeamResource** - Get team info, roster, matchups, and stats
- **PlayerResource** - Search players, get stats, ownership, and draft analysis
- **GameResource** - Query available games, search players, get position types and stat categories
- **TransactionResource** - Add/drop players, propose trades (⚠️ experimental, not integration tested)

#### Sports Support

All major Yahoo Fantasy sports (NHL, NBA, NFL, MLB) are intended to work with this release, but initial testing has focused on NHL leagues.

#### Testing

- **301 Unit Tests** - 96.83% line coverage, 98.19% function coverage
- **45 Integration Tests** - Tested against live Yahoo Fantasy API
- **Test Infrastructure** - Comprehensive test helpers and fixtures
- **Auto-Discovery Script** - Automatically find league/team keys for testing

#### Documentation

- Complete README with quickstart examples
- OAuth 1.0 and 2.0 authentication guides
- Integration test setup guide
- Token storage examples
- Public API examples
- Contributing guidelines
- MIT License

#### Developer Experience

- **Type Safety** - Compile-time checking via TypeScript
- **Token Refresh** - OAuth 2.0 token refresh support
- **Error Handling** - Specific error types with descriptive messages
- **Rate Limiting** - Request throttling to help respect API limits
- **Retry Logic** - Automatic retry for selected failures
- **Local OAuth Server** - Helper for OAuth 2.0 flow during development

### Fixed

#### Critical Parsing Bugs

- **Nested Array Handling** - Yahoo API returns data as `[[{...}], null]` instead of flat arrays
- **Team Parsing** - Fixed team data extraction from nested structures in UserResource
- **Game Parsing** - Fixed game and player parsing in GameResource
- **Player Parsing** - Safe name object access in PlayerResource
- **Roster Parsing** - Fixed roster player parsing in TeamResource
- **League Key Extraction** - Properly extract league info from team_key format

All parsing methods now safely handle nested arrays, null values, and non-array data.

### Known Limitations

- **Transaction APIs** - Marked as experimental; add/drop/trade operations implemented but not integration tested
- **NFL/MLB Support** - Types may need refinement based on real-world usage
- **Stat Categories** - Sport-specific stats may vary; report issues if you find missing categories
- **League Settings** - Most options supported; some edge cases may exist

### Technical Details

#### Dependencies

- `fast-xml-parser` - XML to JSON conversion for Yahoo API responses
- TypeScript 5.6.3+ (peer dependency)
- Node.js 18.0.0+ or Bun 1.0.0+

#### Package Configuration

- ESM module format
- Source maps included
- Tree-shakeable exports
- TypeScript definitions included

### Migration Guide

This is the first release, so there's no migration needed. See the README for getting started.

### Contributors

- [jbru](https://github.com/spiflicate) - Initial development and release

---

## Future Releases

Future updates may include:

- Enhanced NFL/MLB/NBA support based on community feedback
- Integration tests for Transaction APIs
- Performance optimizations
- Additional examples and documentation
- Improved TypeScript inference
- Additional Yahoo Fantasy features

Breaking changes will be clearly documented in major version releases.

[1.0.0]: https://github.com/spiflicate/yfs-api/releases/tag/v1.0.0
[1.1.0]: https://github.com/spiflicate/yfs-api/releases/tag/v1.1.0
[1.1.1]: https://github.com/spiflicate/yfs-api/releases/tag/v1.1.1
[2.0.0-beta.4]: https://github.com/spiflicate/yfs-api/releases/tag/v2.0.0-beta4
[2.0.0-beta.3]: https://github.com/spiflicate/yfs-api/releases/tag/v2.0.0-beta3
[2.0.0-beta.0]: https://github.com/spiflicate/yfs-api/releases/tag/v2.0.0-beta0
[2.0.0-beta.1]: https://github.com/spiflicate/yfs-api/releases/tag/v2.0.0-beta1
[2.0.0-beta.2]: https://github.com/spiflicate/yfs-api/releases/tag/v2.0.0-beta2
