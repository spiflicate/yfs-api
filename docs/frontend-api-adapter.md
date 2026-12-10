# Experimental Frontend API Adapter

The `YahooFrontendApiClient` is a separate, experimental adapter for observed
Yahoo Fantasy web frontend routes. It does not replace the documented OAuth2
client and does not claim that these routes are a supported third-party API.

## Authentication and hosts

- `public` allows unauthenticated `GET` requests only. It does not use OAuth2,
  OAuth1, or cookies.
- `browser-session` requires an explicitly supplied, user-managed Cookie header.
  It is the only mode that permits writes and is also required when reading
  private league data. Mark a private read with `access: 'private'`.
- v2 `GET` requests use `pub-api-ro`. The web app sends the league-to-teams
  read (`league/{league_key}/teams`) to `pub-api-rw`, but `pub-api-ro` returns
  the same body for it, with or without a browser session.
- v2 writes use `pub-api-rw`.
- v3 requests use the neutral `pub-api` host and are read-only.

The adapter rejects OAuth bearer headers, never exchanges bearer tokens for
cookies, and never manufactures browser credentials from client secrets.

## Response formats

The observed v2 reads return XML without a `format` query parameter. The adapter
passes those responses through the existing `parseYahooXML` normalizer, so v2
results use the same shape as the canonical client. Roster writes use Yahoo's
observed `format=json_f` response mode. Raw writes return the JSON envelope;
typed roster writes unwrap `fantasy_content` to return the canonical
confirmation shape. The observed v3 routes return JSON and are modeled
separately:

```ts
type V2 = FrontendV2Response<MyParsedPayload>;
type V3 = FrontendV3Response<MyPayload>;
```

## Request gating

Reads are not allowlisted; writes are.

- Routes must be relative paths under `/fantasy/v2/` or `/fantasy/v3/`.
  Anything else, including absolute URLs, fails before a request is sent.
- `public` authentication sends `GET` requests only, never with cookies.
- Unknown read paths are sent to Yahoo, which rejects routes it does not
  serve. Yahoo's error description is included in the `FrontendApiError`
  message (for example `subresource ... not supported`). Authentication
  failures (`401`/`403`) never include response content.
- Every write (`client.post()`, `client.put()`, `client.delete()`, or a typed
  resource operation) must match the adapter's internal write allowlist, and
  fails before a request is sent otherwise. A
  write to a real path changes real data, so writes keep a local gate. The
  allowlist currently holds one route:

  | Method | Route                                            |
  | ------ | ------------------------------------------------ |
  | `PUT`  | `/fantasy/v2/team/{team_key}/roster[;params]`    |

  Matrix parameters such as `;date=YYYY-MM-DD` are allowed on the `roster`
  segment, but the match is anchored at the end, so look-alike paths such as
  `.../roster/players`, `.../roster;x=1/players`, or `.../rosterx` are
  rejected. `{team_key}` must have Yahoo's `{game}.l.{league}.t.{team}`
  shape.
- Writes also require browser-session authentication. Typed resource writes,
  such as `team(key).roster().date(...).update(moves)`, additionally require
  an API created with `createFrontendApi(client, { access: 'private' })`.
- Before a roster write, the adapter requests `/fantasy/v3/getCrumb?format=json_f`
  with the same browser session, then includes the returned crumb and
  `format=json_f` on the allowlisted v2 roster `PUT`. If Yahoo returns no crumb,
  the adapter fails before sending the write.
- v3 routes are read-only.

`client.get(path)` is an unchecked escape hatch for reads the fluent builder
does not model, such as the top-level
`transactions;transaction_keys=...` collection.

## Errors

Every adapter failure is a `FrontendApiError` with `route`, an HTTP `status`
when Yahoo answered, and a `kind`:

| `kind`    | Meaning                                                              |
| --------- | -------------------------------------------------------------------- |
| `route`   | The route was rejected locally; nothing was sent.                    |
| `request` | The request was rejected locally (authentication mode or headers).   |
| `timeout` | The deadline (`timeoutMs`, or a timeout `signal`) expired.           |
| `aborted` | The caller's `signal` was aborted.                                   |
| `network` | `fetch` or the body read failed for another reason, such as DNS.     |
| `http`    | Yahoo answered with a non-2xx status.                                |
| `parse`   | The body was read but not parsed, or Yahoo returned no write crumb.  |

When `fetch`, the body read, or parsing throws, the original error is kept as
`cause`. HTTP errors carry `retryAfter` in seconds when Yahoo sends a
`Retry-After` header as delta-seconds or an HTTP date; other values are
ignored.
`isFrontendRateLimited(error)` is true for HTTP `429` and for Yahoo's
non-standard `999` throttling status.

## Timeouts and retries

The adapter never retries. `timeoutMs` (default `20000`) is one deadline for a
whole client call: it is a single `AbortSignal` passed to `fetch`, so a
custom `fetch` that retries spends that one deadline on every attempt and
every backoff sleep, and a write's crumb request shares the deadline with the
write. Once the deadline expires the call fails with `kind: 'timeout'` and no
`status`, even if a wrapper was waiting out a `Retry-After`.

- Set `timeoutMs: 0` (or `Infinity`) to send no deadline, and let the `fetch`
  wrapper set a per-attempt timeout. Negative or `NaN` values are rejected
  when the client is created.
- A request `signal` replaces the `timeoutMs` deadline for that call.
- The default `fetch` is the global `fetch`, called unbound, so it works in
  Cloudflare Workers.

To retry, pass a wrapped `fetch`. A reasonable policy: retry `5xx`, `429`, and
network errors with jittered exponential backoff; honor `Retry-After` up to a
cap; and give Yahoo's `999` at most one late retry (around 10 seconds), never
an immediate one. [`examples/08-frontend-retrying-fetch.ts`](../examples/08-frontend-retrying-fetch.ts)
implements that policy. Built-in retries, if ever added, will be opt-in so they
do not multiply with a wrapper's retries.

## Route evidence

Which routes have been verified live against the frontend hosts is recorded
in the [frontend verification matrix](../research/frontend-api-validation/README.md),
not enforced by the adapter. Verified reads include the `game`, `games`,
`league`, `player`, `team`, and `user` resources, the game child reads, league
`settings`, `standings`, `scoreboard`, `teams`, `players`, `transactions`, and
`draftresults`, team `roster`, `matchups`, `stats`, and `standings`, player
`stats` (including date-scoped `stats;type=date;date=YYYY-MM-DD` coverage), the
top-level `transactions` collection, and the v3 `getCrumb`,
`suggested_players`, and `user/subscriptions` routes. The only observed write
is the roster `PUT`.

Team `standings` and league `draftresults` are reachable through the fluent
resource API via `include()` — `team(key).include('standings')` and
`league(key).include('draftresults')` — which requests them as `;out=`
expansions on the base resource.
