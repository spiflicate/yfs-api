import { afterEach, describe, expect, mock, test } from 'bun:test';
import { RosterMoveBuilder } from '../resources/builders/roster-move-builder.js';
import {
   createFrontendApi,
   FrontendApiError,
   isFrontendRateLimited,
   resolveFrontendRoute,
   YahooFrontendApiClient,
} from './frontend.js';

const V2_GAME_FIXTURE =
   '<fantasy_content><game><game_key>nhl</game_key></game></fantasy_content>';
const V3_CRUMB_FIXTURE = { service: { crumb: null } };

describe('Yahoo frontend API adapter', () => {
   test('selects the frontend host from the method and API version', () => {
      expect(
         resolveFrontendRoute('GET', '/fantasy/v2/league/223.l.1'),
      ).toMatchObject({
         host: 'readOnly',
         origin: 'https://pub-api-ro.fantasysports.yahoo.com',
      });
      expect(
         resolveFrontendRoute('PUT', '/fantasy/v2/team/223.l.1.t.1/roster'),
      ).toMatchObject({
         host: 'readWrite',
         origin: 'https://pub-api-rw.fantasysports.yahoo.com',
      });
      expect(
         resolveFrontendRoute('GET', '/fantasy/v3/getCrumb'),
      ).toMatchObject({
         host: 'neutral',
         origin: 'https://pub-api.fantasysports.yahoo.com',
      });
   });

   test('sends every v2 read to the read-only host', () => {
      for (const path of [
         '/fantasy/v2/league/223.l.1/teams',
         '/fantasy/v2/league/223.l.1/teams;out=standings',
         '/fantasy/v2/league/223.l.1/teams/roster',
         '/fantasy/v2/league/223.l.1;out=teams',
         '/fantasy/v2/leagues;league_keys=223.l.1/teams',
      ]) {
         expect(resolveFrontendRoute('GET', path)).toMatchObject({
            host: 'readOnly',
         });
      }
   });

   test('does not gate reads on a route allowlist', () => {
      for (const path of [
         '/fantasy/v2/users;use_login=1/games;game_keys=nhl/leagues',
         '/fantasy/v2/players;player_keys=nhl.p.1/stats',
         '/fantasy/v2/game/nhl/leagues;league_keys=nhl.l.1/teams',
         '/fantasy/v2/team/223.l.1.t.1/roster/players',
         '/fantasy/v2/league/223.l.1/unknown',
         '/fantasy/v3/suggested_players?context=add-drop',
      ]) {
         expect(() => resolveFrontendRoute('GET', path)).not.toThrow();
      }
   });

   test('rejects routes outside the frontend API namespaces', () => {
      for (const route of [
         '/fantasy/v1/game/nhl',
         '/fantasy/v2',
         '/fantasy/v2/',
         '/fantasy/v3/',
         '/other/v2/game/nhl',
         '/fantasy/v2/game/nhl/../../../other',
         'https://example.com/fantasy/v2/game/nhl',
      ]) {
         expect(() => resolveFrontendRoute('GET', route)).toThrow(
            FrontendApiError,
         );
      }
   });

   test('keeps v3 routes read-only', () => {
      expect(() =>
         resolveFrontendRoute('PUT', '/fantasy/v3/getCrumb'),
      ).toThrow('Frontend v3 routes are read-only');
   });

   test('allows unauthenticated public reads without OAuth headers', async () => {
      let requestUrl: URL | undefined;
      let requestHeaders: HeadersInit | undefined;
      const client = new YahooFrontendApiClient({
         fetch: async (url, init) => {
            requestUrl = url;
            requestHeaders = init?.headers;
            return new Response(V2_GAME_FIXTURE, {
               headers: { 'content-type': 'application/xml' },
            });
         },
      });

      await expect(client.get('/fantasy/v2/game/nhl')).resolves.toEqual({
         game: { gameKey: 'nhl' },
      });
      expect(requestUrl?.origin).toBe(
         'https://pub-api-ro.fantasysports.yahoo.com',
      );
      expect(requestUrl?.search).toBe('');
      expect(requestHeaders).toEqual({ Accept: 'application/xml' });
   });

   test('keeps the v3 service envelope on the neutral host', async () => {
      const client = new YahooFrontendApiClient({
         fetch: async () => Response.json(V3_CRUMB_FIXTURE),
      });

      await expect(client.get('/fantasy/v3/getCrumb')).resolves.toEqual(
         V3_CRUMB_FIXTURE,
      );
   });

   test('sends typed resource writes with the browser session to the read-write host', async () => {
      const requests: Array<{ url: URL; init: RequestInit | undefined }> =
         [];
      const client = new YahooFrontendApiClient({
         authentication: 'browser-session',
         session: { cookieHeader: 'session=secret' },
         fetch: async (url, init) => {
            requests.push({ url, init });
            if (url.pathname === '/fantasy/v3/getCrumb') {
               return Response.json({ service: { crumb: 'write-crumb' } });
            }
            return Response.json({
               fantasy_content: { confirmation: { status: 'success' } },
            });
         },
      });

      const response = await createFrontendApi(client, {
         access: 'private',
      })
         .team('223.l.1.t.1')
         .roster()
         .date('2026-09-23')
         .update(new RosterMoveBuilder().movePlayer('223.p.1', 'BN'));
      expect(response).toEqual({ confirmation: { status: 'success' } });
      expect(requests).toHaveLength(2);
      expect(requests[0]?.url.toString()).toBe(
         'https://pub-api.fantasysports.yahoo.com/fantasy/v3/getCrumb?format=json_f',
      );
      expect(requests[0]?.init?.method).toBe('GET');
      expect(requests[0]?.init?.headers).toMatchObject({
         Accept: 'application/json',
         Cookie: 'session=secret',
      });
      expect(requests[1]?.init?.method).toBe('PUT');
      expect(requests[1]?.url.toString()).toBe(
         'https://pub-api-rw.fantasysports.yahoo.com/fantasy/v2/team/223.l.1.t.1/roster;date=2026-09-23?format=json_f&crumb=write-crumb',
      );
      expect(requests[1]?.init?.headers).toMatchObject({
         Accept: 'application/json',
         Cookie: 'session=secret',
         'Content-Type': 'application/xml',
      });
   });

   test('sends raw roster writes with the browser session to the read-write host', async () => {
      const requests: Array<{ url: URL; init: RequestInit | undefined }> =
         [];
      const client = new YahooFrontendApiClient({
         authentication: 'browser-session',
         session: { cookieHeader: 'session=secret' },
         fetch: async (url, init) => {
            requests.push({ url, init });
            if (url.pathname === '/fantasy/v3/getCrumb') {
               return Response.json({ service: { crumb: 'write-crumb' } });
            }
            return new Response(null, { status: 204 });
         },
      });

      await expect(
         client.put(
            '/fantasy/v2/team/223.l.1.t.1/roster;date=2026-09-23',
            '<fantasy_content />',
            { access: 'private', headers: { cookie: 'session=other' } },
         ),
      ).resolves.toBeUndefined();
      expect(requests).toHaveLength(2);
      expect(requests[1]?.init?.method).toBe('PUT');
      expect(requests[1]?.url.toString()).toBe(
         'https://pub-api-rw.fantasysports.yahoo.com/fantasy/v2/team/223.l.1.t.1/roster;date=2026-09-23?format=json_f&crumb=write-crumb',
      );
      expect(requests[1]?.init?.headers).toMatchObject({
         Cookie: 'session=secret',
         'Content-Type': 'application/xml',
      });
      expect(new Headers(requests[1]?.init?.headers).get('cookie')).toBe(
         'session=secret',
      );
      expect(requests[1]?.init?.body).toBe('<fantasy_content />');
   });

   test('does not send a roster write when Yahoo supplies no browser-session crumb', async () => {
      const requestUrls: URL[] = [];
      const client = new YahooFrontendApiClient({
         authentication: 'browser-session',
         session: { cookieHeader: 'session=secret' },
         fetch: async (url) => {
            requestUrls.push(url);
            return Response.json({ service: { crumb: null } });
         },
      });

      await expect(
         client.put(
            '/fantasy/v2/team/223.l.1.t.1/roster;date=2026-09-23',
            '<fantasy_content />',
            { access: 'private' },
         ),
      ).rejects.toMatchObject({
         message:
            'Yahoo did not provide a write crumb for this browser session',
      });
      expect(requestUrls).toHaveLength(1);
      expect(requestUrls[0]?.pathname).toBe('/fantasy/v3/getCrumb');
   });

   test('rejects raw writes to routes outside the write allowlist before fetch', async () => {
      let called = false;
      const client = new YahooFrontendApiClient({
         authentication: 'browser-session',
         session: { cookieHeader: 'session=secret' },
         fetch: async () => {
            called = true;
            return Response.json({});
         },
      });
      const message = 'Frontend write route is not in the write allowlist';

      await expect(
         client.post('/fantasy/v2/league/223.l.1/transactions', '<x />'),
      ).rejects.toMatchObject({ message });
      await expect(
         client.put('/fantasy/v2/league/223.l.1/teams', '<x />'),
      ).rejects.toMatchObject({ message });
      await expect(
         client.delete('/fantasy/v2/transaction/223.l.1.tr.1'),
      ).rejects.toMatchObject({ message });
      await expect(
         client.post('/fantasy/v2/team/223.l.1.t.1/roster', '<x />'),
      ).rejects.toMatchObject({ message });
      expect(called).toBe(false);
   });

   test('rejects look-alike roster write paths', async () => {
      let called = false;
      const client = new YahooFrontendApiClient({
         authentication: 'browser-session',
         session: { cookieHeader: 'session=secret' },
         fetch: async () => {
            called = true;
            return Response.json({});
         },
      });

      for (const route of [
         '/fantasy/v2/team/223.l.1.t.1/roster/players',
         '/fantasy/v2/team/223.l.1.t.1/roster;x=1/players',
         '/fantasy/v2/team/223.l.1.t.1/rosterx',
         '/fantasy/v2/team/223.l.1.t.1%2Fplayers/roster',
         '/fantasy/v2/team/not-a-team-key/roster',
         '/fantasy/v2/team/223.l.1.t.1/roster/',
         '/fantasy/v2/league/223.l.1/team/223.l.1.t.1/roster',
      ]) {
         expect(() => resolveFrontendRoute('PUT', route)).toThrow(
            'Frontend write route is not in the write allowlist',
         );
         await expect(client.put(route, '<x />')).rejects.toBeInstanceOf(
            FrontendApiError,
         );
      }
      expect(called).toBe(false);
   });

   test('rejects raw writes with public authentication before fetch', async () => {
      let called = false;
      const client = new YahooFrontendApiClient({
         fetch: async () => {
            called = true;
            return Response.json({});
         },
      });

      for (const write of [
         () => client.put('/fantasy/v2/team/223.l.1.t.1/roster', '<x />'),
         () => client.post('/fantasy/v2/team/223.l.1.t.1/roster', '<x />'),
         () => client.delete('/fantasy/v2/team/223.l.1.t.1/roster'),
      ]) {
         await expect(write()).rejects.toMatchObject({
            message: 'Public frontend authentication is read-only',
         });
      }
      expect(called).toBe(false);
   });

   test('rejects typed writes through public resource access before fetch', async () => {
      let called = false;
      const client = new YahooFrontendApiClient({
         fetch: async () => {
            called = true;
            return Response.json({});
         },
      });

      await expect(
         createFrontendApi(client)
            .team('223.l.1.t.1')
            .roster()
            .date('2026-09-23')
            .update(new RosterMoveBuilder().movePlayer('223.p.1', 'BN')),
      ).rejects.toMatchObject({
         message: 'Public frontend resource API access is read-only',
      });
      expect(called).toBe(false);
   });

   test('accepts a Cookie header copied from browser developer tools', async () => {
      let requestHeaders: HeadersInit | undefined;
      const client = new YahooFrontendApiClient({
         authentication: 'browser-session',
         session: { cookieHeader: 'Cookie: session=secret; crumb=value' },
         fetch: async (_url, init) => {
            requestHeaders = init?.headers;
            return new Response(
               '<fantasy_content><game><game_key>nhl</game_key></game></fantasy_content>',
               { headers: { 'content-type': 'application/xml' } },
            );
         },
      });

      await client.get('/fantasy/v2/game/nhl');
      expect(requestHeaders).toMatchObject({
         Cookie: 'session=secret; crumb=value',
      });
   });

   test('rejects invalid requests before fetch', async () => {
      let called = false;
      const client = new YahooFrontendApiClient({
         fetch: async () => {
            called = true;
            return Response.json({});
         },
      });

      await expect(
         client.get('/fantasy/v1/game/nhl'),
      ).rejects.toBeInstanceOf(FrontendApiError);
      await expect(
         client.get('/fantasy/v2/league/223.l.1', { access: 'private' }),
      ).rejects.toMatchObject({
         message:
            'Private frontend reads require browser-session authentication',
      });
      await expect(
         client.get('/fantasy/v2/game/nhl', {
            headers: { Authorization: 'Bearer token' },
         }),
      ).rejects.toMatchObject({
         message:
            'OAuth bearer tokens are not supported by the frontend adapter',
      });
      expect(called).toBe(false);
   });

   test('rejects a roster write with an OAuth header before fetching a crumb', async () => {
      const fetch = mock(async () => Response.json({}));
      const client = new YahooFrontendApiClient({
         authentication: 'browser-session',
         session: { cookieHeader: 'session=secret' },
         fetch,
      });

      await expect(
         client.put('/fantasy/v2/team/223.l.1.t.1/roster', '<x />', {
            headers: { Authorization: 'Bearer token' },
         }),
      ).rejects.toMatchObject({
         message:
            'OAuth bearer tokens are not supported by the frontend adapter',
      });
      expect(fetch).not.toHaveBeenCalled();
   });

   test('reports authentication-required responses without exposing the body', async () => {
      const client = new YahooFrontendApiClient({
         fetch: async () =>
            new Response('private response', { status: 401 }),
      });

      await expect(
         client.get('/fantasy/v3/user/subscriptions'),
      ).rejects.toMatchObject({
         status: 401,
         route: '/fantasy/v3/user/subscriptions',
      });
   });

   test("surfaces Yahoo's error description for unsupported routes", async () => {
      const client = new YahooFrontendApiClient({
         fetch: async () =>
            new Response(
               '<?xml version="1.0"?><error xmlns="http://www.yahooapis.com/v1/base.rng"><description>subresource not-a-real-child not supported</description></error>',
               {
                  status: 400,
                  headers: { 'content-type': 'application/xml' },
               },
            ),
      });

      await expect(
         client.get('/fantasy/v2/team/223.l.1.t.1/not-a-real-child'),
      ).rejects.toMatchObject({
         status: 400,
         message:
            'Frontend API request failed with HTTP 400: subresource not-a-real-child not supported',
      });
   });

   test('runs the fluent resource API through the observed v2 adapter', async () => {
      let requestUrl: URL | undefined;
      const client = new YahooFrontendApiClient({
         authentication: 'browser-session',
         session: { cookieHeader: 'session=secret' },
         fetch: async (url, init) => {
            requestUrl = url;
            expect(init?.headers).toMatchObject({
               Cookie: 'session=secret',
            });
            return new Response(
               '<fantasy_content><league><league_key>223.l.1</league_key><teams><team><team_key>223.l.1.t.1</team_key></team></teams></league></fantasy_content>',
               { headers: { 'content-type': 'application/xml' } },
            );
         },
      });

      const response = await createFrontendApi(client, {
         access: 'private',
      })
         .league('223.l.1')
         .teams([])
         .get();
      expect(response.league?.leagueKey).toBe('223.l.1');
      expect(response.league?.teams?.[0]?.teamKey).toBe('223.l.1.t.1');
      expect(requestUrl?.toString()).toBe(
         'https://pub-api-ro.fantasysports.yahoo.com/fantasy/v2/league/223.l.1/teams',
      );
   });

   test('resolves date-scoped player stats through the fluent resource API', async () => {
      let requestUrl: URL | undefined;
      const client = new YahooFrontendApiClient({
         fetch: async (url) => {
            requestUrl = url;
            return new Response(
               '<fantasy_content><player><player_key>386.p.6381</player_key><player_stats><coverage_type>date</coverage_type><date>2018-11-01</date></player_stats></player></fantasy_content>',
               { headers: { 'content-type': 'application/xml' } },
            );
         },
      });

      const response = await createFrontendApi(client)
         .player('386.p.6381')
         .stats()
         .date('2018-11-01')
         .get();
      expect(response.player?.playerStats?.coverageType).toBe('date');
      expect(requestUrl?.toString()).toBe(
         'https://pub-api-ro.fantasysports.yahoo.com/fantasy/v2/player/386.p.6381/stats;type=date;date=2018-11-01',
      );
   });

   test('keeps private fluent access explicit', async () => {
      let called = false;
      const client = new YahooFrontendApiClient({
         fetch: async () => {
            called = true;
            return Response.json({});
         },
      });

      await expect(
         createFrontendApi(client, { access: 'private' })
            .league('223.l.1')
            .teams([])
            .get(),
      ).rejects.toMatchObject({
         message:
            'Private frontend reads require browser-session authentication',
      });
      expect(called).toBe(false);
   });
});

async function rejection(
   promise: Promise<unknown>,
): Promise<FrontendApiError> {
   const error = await promise.then(
      () => {
         throw new Error('Expected the request to fail');
      },
      (reason: unknown) => reason,
   );
   if (!(error instanceof FrontendApiError)) throw error;
   return error;
}

describe('Yahoo frontend API adapter: fetch, errors, and timeout contract', () => {
   const originalFetch = globalThis.fetch;
   afterEach(() => {
      globalThis.fetch = originalFetch;
   });

   test('calls the default global fetch without rebinding it to the client', async () => {
      // workerd throws "Illegal invocation" when fetch runs with a foreign `this`.
      const receivers: unknown[] = [];
      globalThis.fetch = Object.assign(
         function (this: unknown): Promise<Response> {
            receivers.push(this);
            if (this !== undefined && this !== globalThis) {
               return Promise.reject(new TypeError('Illegal invocation'));
            }
            return Promise.resolve(
               new Response(V2_GAME_FIXTURE, {
                  headers: { 'content-type': 'application/xml' },
               }),
            );
         },
         { preconnect: originalFetch.preconnect },
      );
      const client = new YahooFrontendApiClient();

      await expect(client.get('/fantasy/v2/game/nhl')).resolves.toEqual({
         game: { gameKey: 'nhl' },
      });
      expect(receivers).toHaveLength(1);
   });

   test('keeps the thrown fetch error as the cause of a network error', async () => {
      const failure = new TypeError('getaddrinfo ENOTFOUND');
      const client = new YahooFrontendApiClient({
         fetch: async () => {
            throw failure;
         },
      });

      const error = await rejection(client.get('/fantasy/v2/game/nhl'));
      expect(error).toMatchObject({
         kind: 'network',
         route: '/fantasy/v2/game/nhl',
         message: 'Frontend API request failed: getaddrinfo ENOTFOUND',
      });
      expect(error.status).toBeUndefined();
      expect(error.cause).toBe(failure);
   });

   test('reports an expired client deadline as a timeout', async () => {
      const client = new YahooFrontendApiClient({
         timeoutMs: 1,
         fetch: (_url, init) =>
            new Promise<Response>((_resolve, reject) => {
               init?.signal?.addEventListener('abort', () =>
                  reject(init.signal?.reason),
               );
            }),
      });

      const error = await rejection(client.get('/fantasy/v2/game/nhl'));
      expect(error).toMatchObject({ kind: 'timeout' });
      expect(error.cause).toBeInstanceOf(DOMException);
      expect(error.cause).toMatchObject({ name: 'TimeoutError' });
   });

   test('reports a caller abort as aborted, not as a timeout', async () => {
      const controller = new AbortController();
      const client = new YahooFrontendApiClient({
         fetch: (_url, init) =>
            new Promise<Response>((_resolve, reject) => {
               init?.signal?.addEventListener('abort', () =>
                  reject(init.signal?.reason),
               );
               controller.abort();
            }),
      });

      await expect(
         client.get('/fantasy/v2/game/nhl', { signal: controller.signal }),
      ).rejects.toMatchObject({ kind: 'aborted' });
   });

   test('classifies HTTP, parse, route, and request failures', async () => {
      const httpClient = new YahooFrontendApiClient({
         fetch: async () => new Response('', { status: 500 }),
      });
      await expect(
         httpClient.get('/fantasy/v2/game/nhl'),
      ).rejects.toMatchObject({ kind: 'http', status: 500 });

      const parseClient = new YahooFrontendApiClient({
         fetch: async () =>
            new Response('{not json', {
               headers: { 'content-type': 'application/json' },
            }),
      });
      const parseError = await rejection(
         parseClient.get('/fantasy/v3/getCrumb'),
      );
      expect(parseError).toMatchObject({ kind: 'parse', status: 200 });
      expect(parseError.cause).toBeInstanceOf(SyntaxError);

      const fetch = mock(async () => Response.json({}));
      const client = new YahooFrontendApiClient({ fetch });
      await expect(
         client.get('/fantasy/v1/game/nhl'),
      ).rejects.toMatchObject({
         kind: 'route',
      });
      await expect(
         client.get('/fantasy/v2/game/nhl', {
            headers: { Authorization: 'Bearer token' },
         }),
      ).rejects.toMatchObject({ kind: 'request' });
      expect(() => resolveFrontendRoute('GET', '/other')).toThrow(
         expect.objectContaining({ kind: 'route' }),
      );
      expect(fetch).not.toHaveBeenCalled();
   });

   test('exposes Retry-After seconds and treats 429 and 999 as rate limits', async () => {
      // Response rejects statuses above 599, but Yahoo's network responses can
      // carry 999, so override the status on a constructed error response.
      const httpResponse = (
         status: number,
         headers?: Record<string, string>,
      ) =>
         Object.defineProperty(
            new Response('', { status: Math.min(status, 599), headers }),
            'status',
            { value: status },
         );
      const respond = (status: number, headers?: Record<string, string>) =>
         rejection(
            new YahooFrontendApiClient({
               fetch: async () => httpResponse(status, headers),
            }).get('/fantasy/v2/game/nhl'),
         );

      const limited = await respond(429, { 'Retry-After': '30' });
      expect(limited).toMatchObject({ kind: 'http', retryAfter: 30 });
      expect(isFrontendRateLimited(limited)).toBe(true);

      const dated = await respond(429, {
         'Retry-After': new Date(Date.now() + 120_000).toUTCString(),
      });
      expect(dated.retryAfter).toBeGreaterThanOrEqual(118);
      expect(dated.retryAfter).toBeLessThanOrEqual(120);

      const throttled = await respond(999);
      expect(throttled).toMatchObject({ kind: 'http', status: 999 });
      expect(throttled.retryAfter).toBeUndefined();
      expect(isFrontendRateLimited(throttled)).toBe(true);

      expect(isFrontendRateLimited(await respond(503))).toBe(false);
      expect(isFrontendRateLimited(new Error('HTTP 429'))).toBe(false);
   });

   test('narrows only rate-limited errors, leaving other frontend errors typed', async () => {
      const error: unknown = await rejection(
         new YahooFrontendApiClient({
            fetch: async () => new Response('', { status: 503 }),
         }).get('/fantasy/v2/game/nhl'),
      );
      let status: number | undefined;
      if (error instanceof FrontendApiError) {
         if (isFrontendRateLimited(error)) {
            const limited: 429 | 999 = error.status;
            status = limited;
         } else {
            // Fails to type-check if the guard narrows the else branch to never.
            status = error.status;
         }
      }
      expect(status).toBe(503);
   });

   test('ignores a malformed Retry-After header', async () => {
      for (const value of ['-5', '5.5', 'soon']) {
         const error = await rejection(
            new YahooFrontendApiClient({
               fetch: async () =>
                  new Response('', {
                     status: 429,
                     headers: { 'Retry-After': value },
                  }),
            }).get('/fantasy/v2/game/nhl'),
         );
         expect(error.retryAfter).toBeUndefined();
      }
   });

   test('reports a body that fails mid-read as a network error', async () => {
      const failure = new TypeError('socket hang up');
      const client = new YahooFrontendApiClient({
         fetch: async () =>
            new Response(
               new ReadableStream({
                  pull(controller) {
                     controller.error(failure);
                  },
               }),
               { headers: { 'content-type': 'application/json' } },
            ),
      });

      const error = await rejection(client.get('/fantasy/v3/getCrumb'));
      expect(error).toMatchObject({ kind: 'network', status: 200 });
      expect(error.message).toBe(
         'Frontend API response could not be read: socket hang up',
      );
      expect(error.cause).toBe(failure);
   });

   test('reports a deadline that expires while reading the body as a timeout', async () => {
      const client = new YahooFrontendApiClient({
         timeoutMs: 1,
         fetch: async (_url, init) =>
            new Response(
               new ReadableStream({
                  start(controller) {
                     init?.signal?.addEventListener('abort', () =>
                        controller.error(init.signal?.reason),
                     );
                  },
               }),
               { headers: { 'content-type': 'application/json' } },
            ),
      });

      await expect(
         rejection(client.get('/fantasy/v3/getCrumb')),
      ).resolves.toMatchObject({ kind: 'timeout', status: 200 });
   });

   test('reports a TimeoutError thrown by a fetch wrapper as a timeout', async () => {
      const client = new YahooFrontendApiClient({
         timeoutMs: 0,
         fetch: async () => {
            throw new DOMException('attempt timed out', 'TimeoutError');
         },
      });

      await expect(
         rejection(client.get('/fantasy/v2/game/nhl')),
      ).resolves.toMatchObject({ kind: 'timeout' });
   });

   test('shares one deadline between the write crumb and the write', async () => {
      const signals: Array<AbortSignal | null | undefined> = [];
      const client = new YahooFrontendApiClient({
         authentication: 'browser-session',
         session: { cookieHeader: 'session=secret' },
         timeoutMs: 1,
         fetch: (_url, init) => {
            signals.push(init?.signal);
            return new Promise<Response>((_resolve, reject) => {
               init?.signal?.addEventListener('abort', () =>
                  reject(init.signal?.reason),
               );
            });
         },
      });

      const error = await rejection(
         client.put('/fantasy/v2/team/223.l.1.t.1/roster', '<roster/>'),
      );
      expect(error).toMatchObject({
         kind: 'timeout',
         route: '/fantasy/v3/getCrumb',
      });
      expect(signals).toHaveLength(1);

      const shared: Array<AbortSignal | null | undefined> = [];
      const writer = new YahooFrontendApiClient({
         authentication: 'browser-session',
         session: { cookieHeader: 'session=secret' },
         fetch: async (url, init) => {
            shared.push(init?.signal);
            return url.pathname === '/fantasy/v3/getCrumb'
               ? Response.json({ service: { crumb: 'c' } })
               : Response.json({});
         },
      });
      await writer.put('/fantasy/v2/team/223.l.1.t.1/roster', '<roster/>');
      expect(shared).toHaveLength(2);
      expect(shared[0]).toBeInstanceOf(AbortSignal);
      expect(shared[1]).toBe(shared[0]);
   });

   test('keeps the 2.3 constructor signature', () => {
      const error = new FrontendApiError('failed', '/fantasy/v2/game', 502);
      expect(error).toMatchObject({
         name: 'FrontendApiError',
         route: '/fantasy/v2/game',
         status: 502,
         kind: 'http',
      });
      expect(new FrontendApiError('bad', '/x').kind).toBe('request');
   });

   test('sends no client deadline when timeoutMs is 0 or Infinity', async () => {
      for (const timeoutMs of [0, Number.POSITIVE_INFINITY]) {
         let signal: AbortSignal | null | undefined = null;
         const client = new YahooFrontendApiClient({
            timeoutMs,
            fetch: async (_url, init) => {
               signal = init?.signal;
               return Response.json({ service: {} });
            },
         });

         await expect(client.get('/fantasy/v3/getCrumb')).resolves.toEqual({
            service: {},
         });
         expect(signal).toBeUndefined();
      }
   });

   test('rejects an invalid timeoutMs at construction', () => {
      for (const timeoutMs of [-1, Number.NaN]) {
         expect(() => new YahooFrontendApiClient({ timeoutMs })).toThrow(
            'timeoutMs must be a non-negative number',
         );
      }
   });
});
