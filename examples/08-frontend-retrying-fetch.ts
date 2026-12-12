import {
   type FrontendApiClientOptions,
   isFrontendRateLimited,
   YahooFrontendApiClient,
} from 'yfs-api';

type FetchLike = NonNullable<FrontendApiClientOptions['fetch']>;

const MAX_ATTEMPTS = 4;
const ATTEMPT_TIMEOUT_MS = 10_000;
const BASE_DELAY_MS = 500;
const MAX_RETRY_AFTER_MS = 30_000;
/** Yahoo's non-standard throttling status. */
const YAHOO_THROTTLE_STATUS = 999;
const YAHOO_THROTTLE_DELAY_MS = 10_000;

/** Waits `ms`, or rejects with the abort reason as soon as `signal` aborts. */
function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
   return new Promise((resolve, reject) => {
      if (signal?.aborted) {
         reject(signal.reason);
         return;
      }
      const onAbort = (): void => {
         clearTimeout(timer);
         reject(signal?.reason);
      };
      const timer = setTimeout(() => {
         signal?.removeEventListener('abort', onAbort);
         resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
   });
}

/** Full jitter: a random delay up to the exponential backoff ceiling. */
const backoff = (attempt: number): number =>
   Math.random() * BASE_DELAY_MS * 2 ** attempt;

function retryAfterMs(response: Response): number | undefined {
   const value = response.headers.get('retry-after');
   if (value === null) return undefined;
   const trimmed = value.trim();
   // Only delta-seconds or an HTTP date; Date.parse reads "-5" as a past date.
   const seconds = /^\d+$/.test(trimmed)
      ? Number(trimmed)
      : /^[A-Za-z]{3}, /.test(trimmed)
        ? (Date.parse(trimmed) - Date.now()) / 1000
        : Number.NaN;
   if (!Number.isFinite(seconds)) return undefined;
   return Math.min(Math.max(0, seconds * 1000), MAX_RETRY_AFTER_MS);
}

/**
 * Wraps `fetch` with retries. The frontend adapter itself never retries, so
 * this wrapper owns the retry budget and a per-attempt timeout. Create the
 * client with `timeoutMs: 0`; otherwise the client's single deadline covers
 * every attempt and sleep below.
 *
 * - 5xx, 429, and network errors retry with jittered exponential backoff.
 * - 429 honors `Retry-After`, capped at `MAX_RETRY_AFTER_MS`.
 * - Yahoo's 999 gets at most one late retry, never an immediate one.
 * - A caller abort ends the wait at once, including a backoff sleep.
 *
 * Every allowlisted frontend write is a roster `PUT`, which is idempotent, so
 * retrying a request whose outcome is unknown does not apply a change twice.
 */
function retryingFetch(baseFetch: FetchLike): FetchLike {
   return async (input, init) => {
      let throttleRetried = false;
      for (let attempt = 0; ; attempt++) {
         const last = attempt === MAX_ATTEMPTS - 1;
         // AbortSignal.any needs Node 20.3+ or a current Workers runtime.
         const timeout = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
         const signal = init?.signal
            ? AbortSignal.any([init.signal, timeout])
            : timeout;

         let response: Response;
         try {
            response = await baseFetch(input, { ...init, signal });
         } catch (error) {
            // A caller abort is final; a per-attempt timeout or network error
            // is retried.
            if (init?.signal?.aborted || last) throw error;
            await sleep(backoff(attempt), init?.signal);
            continue;
         }

         if (response.status === YAHOO_THROTTLE_STATUS) {
            if (throttleRetried || last) return response;
            throttleRetried = true;
            await sleep(YAHOO_THROTTLE_DELAY_MS, init?.signal);
            continue;
         }
         if (last || (response.status !== 429 && response.status < 500)) {
            return response;
         }
         await sleep(
            response.status === 429
               ? (retryAfterMs(response) ?? backoff(attempt))
               : backoff(attempt),
            init?.signal,
         );
      }
   };
}

if (import.meta.main) {
   const client = new YahooFrontendApiClient({
      // The wrapper owns timeouts; see the timeout contract in the docs.
      timeoutMs: 0,
      fetch: retryingFetch((input, init) => fetch(input, init)),
   });

   try {
      const game = await client.get('/fantasy/v2/game/nhl');
      console.log('Game:', game);
   } catch (error) {
      if (isFrontendRateLimited(error)) {
         console.error(
            `Still throttled (HTTP ${error.status}); retry after ${error.retryAfter ?? 'an unknown delay'}s`,
         );
      } else {
         throw error;
      }
   }
}
