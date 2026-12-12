/**
 * Experimental adapter for the Yahoo Fantasy web frontend API.
 *
 * This is intentionally separate from the documented OAuth/XML API client.
 * The frontend API is an observed browser surface, not an OAuth compatibility
 * layer.
 */

import { type ApiRoot, createApi } from '../resources/api.js';
import { parseYahooXML } from '../utils/xmlParser.js';
import { parseXMLError } from './errors.js';
import type { HttpTransport } from './http.js';

export const FRONTEND_API_ORIGINS = {
   readOnly: 'https://pub-api-ro.fantasysports.yahoo.com',
   readWrite: 'https://pub-api-rw.fantasysports.yahoo.com',
   neutral: 'https://pub-api.fantasysports.yahoo.com',
} as const;

export type FrontendApiHost = keyof typeof FRONTEND_API_ORIGINS;
export type FrontendAuthentication = 'public' | 'browser-session';
export type FrontendHttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** Parsed v2 XML response, normalized by the existing Yahoo XML parser. */
export type FrontendV2Response<T = unknown> = T;

export interface FrontendV3Response<T = unknown> {
   service: T;
}

export interface BrowserSession {
   /** A user-managed Cookie request header. Never derive this from OAuth tokens. */
   cookieHeader: string;
}

export interface FrontendApiClientOptions {
   authentication?: FrontendAuthentication;
   session?: BrowserSession;
   /**
    * Deadline in milliseconds for one client call (default `20_000`). It is a
    * single `AbortSignal` passed to `fetch`, so with a retrying `fetch`
    * wrapper it covers every attempt and backoff sleep, and for writes it also
    * covers the crumb request. `0` or `Infinity` sends no deadline; the
    * wrapper then owns per-attempt timeouts. Ignored when a request supplies
    * its own `signal`.
    */
   timeoutMs?: number;
   /**
    * Replaces the global `fetch`, for example with a retrying wrapper. The
    * adapter itself never retries.
    */
   fetch?: FetchLike;
}

export interface FrontendRequestOptions {
   access?: 'public' | 'private';
   params?: Record<string, string | number | boolean | undefined>;
   headers?: Record<string, string>;
   body?: Record<string, unknown> | string;
   signal?: AbortSignal;
}

export interface FrontendResourceApiOptions {
   /** Explicitly select the visibility scope used by resource reads. */
   access?: 'public' | 'private';
}

export interface ResolvedFrontendRoute {
   host: FrontendApiHost;
   origin: string;
   method: FrontendHttpMethod;
   path: string;
}

type FetchLike = (input: URL, init?: RequestInit) => Promise<Response>;

const V2_ROUTE = /^\/fantasy\/v2\/[^/]/;
const V3_ROUTE = /^\/fantasy\/v3\/[^/]/;

interface FrontendWriteRoute {
   readonly method: Exclude<FrontendHttpMethod, 'GET'>;
   /** Matched against the request pathname (query string excluded). */
   readonly pattern: RegExp;
}

/**
 * Frontend writes the adapter will send. Reads are not allowlisted because
 * Yahoo rejects paths it does not serve and nothing is mutated, but a write to
 * a real path changes real data, so every non-GET request must match an entry.
 * Matrix parameters (`;date=...`) are allowed on the final segment only; the
 * pattern is anchored at both ends so look-alike paths such as
 * `.../roster/players` or `.../roster;x=1/players` are rejected. The team key
 * must have Yahoo's `{game}.l.{league}.t.{team}` shape, which also rejects
 * percent-encoded keys such as `T%2Fplayers`.
 */
const FRONTEND_WRITE_ROUTES: readonly FrontendWriteRoute[] = Object.freeze([
   Object.freeze({
      method: 'PUT',
      pattern:
         /^\/fantasy\/v2\/team\/[0-9a-z]+\.l\.\d+\.t\.\d+\/roster(?:;[^/?]*)?$/,
   } as const),
]);

function isAllowlistedWrite(
   method: FrontendHttpMethod,
   pathname: string,
): boolean {
   return FRONTEND_WRITE_ROUTES.some(
      (route) => route.method === method && route.pattern.test(pathname),
   );
}

/**
 * Why a frontend request failed.
 *
 * - `route`: the route was rejected locally; nothing was sent.
 * - `request`: the request was rejected locally (authentication mode or
 *   headers); nothing was sent.
 * - `timeout`: the deadline (`timeoutMs`, or a timeout `signal`) expired.
 * - `aborted`: the caller's `signal` was aborted.
 * - `network`: `fetch` or the body read failed for any other reason, such as
 *   DNS or a connection reset.
 * - `http`: Yahoo answered with a non-2xx status.
 * - `parse`: the response body was read but could not be parsed, or lacked a
 *   write crumb.
 */
export type FrontendApiErrorKind =
   | 'route'
   | 'request'
   | 'timeout'
   | 'aborted'
   | 'network'
   | 'http'
   | 'parse';

export interface FrontendApiErrorOptions {
   kind?: FrontendApiErrorKind;
   cause?: unknown;
   /** Seconds from the `Retry-After` response header. */
   retryAfter?: number;
}

export class FrontendApiError extends Error {
   readonly status?: number;
   readonly route: string;
   readonly kind: FrontendApiErrorKind;
   /**
    * The underlying error, such as the one thrown by `fetch`. Declared here so
    * the type is visible without `lib.es2022.error`; `declare` emits no field
    * that would overwrite the value set by `super`.
    */
   declare readonly cause?: unknown;
   /** Seconds from the `Retry-After` header of an HTTP error, when present. */
   readonly retryAfter?: number;

   constructor(
      message: string,
      route: string,
      status?: number,
      options: FrontendApiErrorOptions = {},
   ) {
      super(
         message,
         'cause' in options ? { cause: options.cause } : undefined,
      );
      this.name = 'FrontendApiError';
      this.route = route;
      this.status = status;
      this.kind =
         options.kind ?? (status === undefined ? 'request' : 'http');
      this.retryAfter = options.retryAfter;
   }
}

/** Yahoo's non-standard throttling status. */
const YAHOO_THROTTLE_STATUS = 999;

/**
 * True for a frontend HTTP error that signals throttling: `429`, or Yahoo's
 * non-standard `999`. Treat `999` as a long back-off, not an immediate retry.
 */
export function isFrontendRateLimited(
   error: unknown,
): error is FrontendApiError & { kind: 'http'; status: 429 | 999 } {
   return (
      error instanceof FrontendApiError &&
      error.kind === 'http' &&
      (error.status === 429 || error.status === YAHOO_THROTTLE_STATUS)
   );
}

/**
 * Parses `Retry-After` as delta-seconds or an HTTP date, in seconds. Anything
 * else is ignored: `Date.parse` would otherwise read `-5` or `5.5` as a past
 * date, which means "retry now".
 */
function parseRetryAfter(value: string | null): number | undefined {
   if (value === null) return undefined;
   const trimmed = value.trim();
   if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
   if (!/^[A-Za-z]{3}, /.test(trimmed)) return undefined;
   const timestamp = Date.parse(trimmed);
   if (!Number.isFinite(timestamp)) return undefined;
   return Math.max(0, Math.ceil((timestamp - Date.now()) / 1000));
}

function isNamedError(error: unknown, name: string): boolean {
   return (
      typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      error.name === name
   );
}

/** Classifies a thrown `fetch` or body read using the request's signal. */
function failureKind(
   error: unknown,
   signal: AbortSignal | undefined,
): 'timeout' | 'aborted' | 'network' {
   const reason = signal?.aborted ? signal.reason : error;
   if (isNamedError(reason, 'TimeoutError')) return 'timeout';
   if (signal?.aborted || isNamedError(error, 'AbortError'))
      return 'aborted';
   return 'network';
}

function normalizePath(route: string): string {
   const url = new URL(route, FRONTEND_API_ORIGINS.readOnly);
   if (url.origin !== FRONTEND_API_ORIGINS.readOnly) {
      throw new FrontendApiError(
         'Frontend routes must be relative paths',
         route,
         undefined,
         { kind: 'route' },
      );
   }
   return `${url.pathname}${url.search}`;
}

/**
 * Selects the frontend host for a request. Reads are not allowlisted: Yahoo
 * rejects paths it does not serve. Writes must match
 * {@link FRONTEND_WRITE_ROUTES}, and v3 routes are read-only.
 */
function routeHost(
   method: FrontendHttpMethod,
   pathname: string,
): FrontendApiHost {
   if (V3_ROUTE.test(pathname)) {
      if (method !== 'GET') {
         throw new FrontendApiError(
            'Frontend v3 routes are read-only',
            pathname,
            undefined,
            { kind: 'route' },
         );
      }
      return 'neutral';
   }
   if (V2_ROUTE.test(pathname)) {
      if (method === 'GET') return 'readOnly';
      if (!isAllowlistedWrite(method, pathname)) {
         throw new FrontendApiError(
            'Frontend write route is not in the write allowlist',
            pathname,
            undefined,
            { kind: 'route' },
         );
      }
      return 'readWrite';
   }
   throw new FrontendApiError(
      'Frontend routes must target /fantasy/v2 or /fantasy/v3',
      pathname,
      undefined,
      { kind: 'route' },
   );
}

export function resolveFrontendRoute(
   method: FrontendHttpMethod,
   route: string,
): ResolvedFrontendRoute {
   const path = normalizePath(route);
   const url = new URL(path, FRONTEND_API_ORIGINS.readOnly);
   const host = routeHost(method, url.pathname);

   return {
      host,
      origin: FRONTEND_API_ORIGINS[host],
      method,
      path,
   };
}

function normalizeCookieHeader(cookieHeader: string): string {
   const normalized = cookieHeader.replace(/^\s*cookie\s*:\s*/i, '').trim();
   if (!normalized || /[\r\n]/.test(normalized)) {
      throw new Error('Browser session cookie header is invalid');
   }
   return normalized;
}

const MAX_ERROR_DESCRIPTION_LENGTH = 200;

/**
 * Extracts Yahoo's error description, e.g. `subresource ... not supported`,
 * so unsupported routes fail with a useful message. Authentication failures
 * never surface response content.
 */
async function yahooErrorDescription(
   response: Response,
): Promise<string | undefined> {
   if (response.status === 401 || response.status === 403) return undefined;
   let description: unknown;
   try {
      const body = await response.text();
      const contentType = response.headers.get('content-type') ?? '';
      description = contentType.includes('json')
         ? (JSON.parse(body) as { error?: { description?: unknown } }).error
              ?.description
         : parseXMLError(body);
   } catch {
      return undefined;
   }
   if (typeof description !== 'string') return undefined;
   const normalized = description.replace(/\s+/g, ' ').trim();
   return normalized.slice(0, MAX_ERROR_DESCRIPTION_LENGTH) || undefined;
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
   return Object.keys(headers).some((key) => key.toLowerCase() === name);
}

export class YahooFrontendApiClient {
   private readonly authentication: FrontendAuthentication;
   private readonly session?: BrowserSession;
   private readonly timeoutMs: number;
   private readonly fetcher: FetchLike;

   constructor(options: FrontendApiClientOptions = {}) {
      this.authentication = options.authentication ?? 'public';
      this.session = options.session;
      this.timeoutMs = options.timeoutMs ?? 20_000;
      if (Number.isNaN(this.timeoutMs) || this.timeoutMs < 0) {
         throw new Error('timeoutMs must be a non-negative number');
      }
      // Never call the global fetch as a method: workerd rejects a foreign
      // `this` with "Illegal invocation".
      this.fetcher =
         options.fetch ?? ((input, init) => globalThis.fetch(input, init));

      if (this.authentication === 'browser-session') {
         if (!this.session) {
            throw new Error(
               'A browser session is required for browser-session authentication',
            );
         }
         this.session = {
            ...this.session,
            cookieHeader: normalizeCookieHeader(this.session.cookieHeader),
         };
      } else if (this.session) {
         throw new Error(
            'A browser session requires browser-session authentication',
         );
      }
   }

   get<T = unknown>(
      route: string,
      options?: Omit<FrontendRequestOptions, 'body'>,
   ): Promise<T> {
      return this.request<T>('GET', route, options) as Promise<T>;
   }

   post<T = unknown>(
      route: string,
      body?: Record<string, unknown> | string,
      options?: Omit<FrontendRequestOptions, 'body'>,
   ): Promise<T | undefined> {
      return this.request<T>('POST', route, { ...options, body });
   }

   put<T = unknown>(
      route: string,
      body?: Record<string, unknown> | string,
      options?: Omit<FrontendRequestOptions, 'body'>,
   ): Promise<T | undefined> {
      return this.request<T>('PUT', route, { ...options, body });
   }

   delete<T = unknown>(
      route: string,
      options?: Omit<FrontendRequestOptions, 'body'>,
   ): Promise<T | undefined> {
      return this.request<T>('DELETE', route, options);
   }

   private async request<T>(
      method: FrontendHttpMethod,
      route: string,
      options: FrontendRequestOptions = {},
   ): Promise<T | undefined> {
      if (this.authentication === 'public' && method !== 'GET') {
         throw new FrontendApiError(
            'Public frontend authentication is read-only',
            route,
         );
      }
      if (
         this.authentication === 'public' &&
         options.access === 'private'
      ) {
         throw new FrontendApiError(
            'Private frontend reads require browser-session authentication',
            route,
         );
      }

      const resolved = resolveFrontendRoute(method, route);
      const url = new URL(resolved.path, resolved.origin);
      for (const [key, value] of Object.entries(options.params ?? {})) {
         if (value !== undefined) url.searchParams.set(key, String(value));
      }
      const headers: Record<string, string> = {
         Accept:
            resolved.host === 'neutral' || method !== 'GET'
               ? 'application/json'
               : 'application/xml',
         ...options.headers,
      };
      if (hasHeader(headers, 'authorization')) {
         throw new FrontendApiError(
            'OAuth bearer tokens are not supported by the frontend adapter',
            resolved.path,
         );
      }
      if (
         this.authentication === 'public' &&
         hasHeader(headers, 'cookie')
      ) {
         throw new FrontendApiError(
            'Public frontend requests cannot include browser cookies',
            resolved.path,
         );
      }
      if (this.session) {
         for (const name of Object.keys(headers)) {
            if (name.toLowerCase() === 'cookie') delete headers[name];
         }
         headers.Cookie = this.session.cookieHeader;
      }
      if (
         options.body !== undefined &&
         !hasHeader(headers, 'content-type')
      ) {
         headers['Content-Type'] =
            typeof options.body === 'string'
               ? 'application/xml'
               : 'application/json';
      }

      const signal = options.signal ?? this.deadline();
      const init: RequestInit = { method, headers };
      if (signal) init.signal = signal;
      if (options.body !== undefined) {
         init.body =
            typeof options.body === 'string'
               ? options.body
               : JSON.stringify(options.body);
      }
      if (method !== 'GET') {
         const crumb = await this.fetchWriteCrumb(signal);
         url.searchParams.set('format', 'json_f');
         url.searchParams.set('crumb', crumb);
      }

      let response: Response;
      try {
         response = await this.fetcher(url, init);
      } catch (error) {
         throw new FrontendApiError(
            `Frontend API request failed: ${error instanceof Error ? error.message : 'unknown error'}`,
            resolved.path,
            undefined,
            { kind: failureKind(error, signal), cause: error },
         );
      }

      if (!response.ok) {
         const retryAfter = parseRetryAfter(
            response.headers.get('retry-after'),
         );
         const description = await yahooErrorDescription(response);
         throw new FrontendApiError(
            `Frontend API request failed with HTTP ${response.status}${description ? `: ${description}` : ''}`,
            resolved.path,
            response.status,
            { kind: 'http', retryAfter },
         );
      }
      if (response.status === 204) return undefined;

      let body: string;
      try {
         body = await response.text();
      } catch (error) {
         throw new FrontendApiError(
            `Frontend API response could not be read: ${error instanceof Error ? error.message : 'unknown error'}`,
            resolved.path,
            response.status,
            { kind: failureKind(error, signal), cause: error },
         );
      }

      try {
         const contentType = response.headers.get('content-type') ?? '';
         if (contentType.includes('xml')) return parseYahooXML<T>(body);
         return JSON.parse(body) as T;
      } catch (error) {
         throw new FrontendApiError(
            `Frontend API returned invalid JSON: ${error instanceof Error ? error.message : 'unknown error'}`,
            resolved.path,
            response.status,
            { kind: 'parse', cause: error },
         );
      }
   }

   /** The client deadline, or none when `timeoutMs` is `0` or `Infinity`. */
   private deadline(): AbortSignal | undefined {
      if (
         this.timeoutMs === 0 ||
         this.timeoutMs === Number.POSITIVE_INFINITY
      ) {
         return undefined;
      }
      return AbortSignal.timeout(this.timeoutMs);
   }

   private async fetchWriteCrumb(
      signal: AbortSignal | undefined,
   ): Promise<string> {
      const route = '/fantasy/v3/getCrumb';
      const response = await this.get<unknown>(route, {
         access: 'private',
         params: { format: 'json_f' },
         signal,
      });
      const crumb = extractCrumb(response);
      if (!crumb) {
         throw new FrontendApiError(
            'Yahoo did not provide a write crumb for this browser session',
            route,
            undefined,
            { kind: 'parse' },
         );
      }
      return crumb;
   }
}

function extractCrumb(response: unknown): string | undefined {
   if (typeof response !== 'object' || response === null) return undefined;
   if (!('service' in response)) return undefined;
   const service = response.service;
   if (typeof service !== 'object' || service === null) return undefined;
   if (!('crumb' in service)) return undefined;
   const crumb = service.crumb;
   return typeof crumb === 'string' && crumb.length > 0 ? crumb : undefined;
}

class FrontendResourceTransport implements HttpTransport {
   constructor(
      private readonly client: YahooFrontendApiClient,
      private readonly access: 'public' | 'private',
   ) {}

   get<T = unknown>(path: string): Promise<T> {
      return this.client.get<T>(frontendResourcePath(path), {
         access: this.access,
      });
   }

   post<T = unknown>(
      path: string,
      body?: Record<string, unknown> | string,
   ): Promise<T | undefined> {
      const route = frontendResourcePath(path);
      this.assertPrivateAccess(route);
      return this.client.post<T>(route, body, {
         access: this.access,
      });
   }

   async put<T = unknown>(
      path: string,
      body?: Record<string, unknown> | string,
   ): Promise<T | undefined> {
      const route = frontendResourcePath(path);
      this.assertPrivateAccess(route);
      const response = await this.client.put<T | { fantasy_content: T }>(
         route,
         body,
         { access: this.access },
      );
      // Match the canonical resource response when Yahoo returns json_f.
      if (
         typeof response === 'object' &&
         response !== null &&
         'fantasy_content' in response
      ) {
         return response.fantasy_content;
      }
      return response;
   }

   delete<T = unknown>(path: string): Promise<T | undefined> {
      const route = frontendResourcePath(path);
      this.assertPrivateAccess(route);
      return this.client.delete<T>(route, {
         access: this.access,
      });
   }

   private assertPrivateAccess(route: string): void {
      if (this.access === 'public') {
         throw new FrontendApiError(
            'Public frontend resource API access is read-only',
            route,
         );
      }
   }
}

function frontendResourcePath(path: string): string {
   return `/fantasy/v2/${path.replace(/^\/+/, '')}`;
}

/**
 * Creates the canonical fluent resource API over the observed frontend v2
 * adapter. Reads go to any v2 path; writes must match
 * {@link FRONTEND_WRITE_ROUTES}.
 */
export function createFrontendApi(
   client: YahooFrontendApiClient,
   options: FrontendResourceApiOptions = {},
): ApiRoot {
   return createApi(
      new FrontendResourceTransport(client, options.access ?? 'public'),
   );
}
