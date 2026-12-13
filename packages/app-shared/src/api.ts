// One HTTP client for all three front ends. It adds the access token and the app language,
// turns error bodies into ApiError, and renews the access token once when it expires.
import type { ApiErrorBody, AppName, Language, LoginResult, TokenPair } from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Where tokens live: SecureStore on phones, memory/sessionStorage in the admin panel. */
export interface TokenStore {
  get(): Promise<Pick<TokenPair, 'accessToken' | 'refreshToken'> | null>;
  set(tokens: Pick<TokenPair, 'accessToken' | 'refreshToken'> | null): Promise<void>;
}

export interface ApiClientOptions {
  baseUrl: string;
  tokens: TokenStore;
  /** Sent as Accept-Language, so category names and similar text come back in that language. */
  getLanguage?: () => Language;
  /** Called when the login is gone for good (refresh failed, account blocked): show the login screen. */
  onSessionEnded?: () => void;
  /** false for the admin panel, whose tokens are not renewed. */
  canRefresh?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /**
   * Admin panel: a sensitive action answered "enter a fresh 2FA code". Ask the person and resolve
   * with the 6-digit code to send it again, or null to give up. `wrong` = the last code was refused.
   */
  askSecondFactor?: (wrong: boolean) => Promise<string | null>;
}

/** Codes that mean "confirm with a fresh 2FA code and send again". */
const SECOND_FACTOR_CODES = ['ADMIN_2FA_REQUIRED', 'ADMIN_2FA_INVALID'];

type Query = Record<string, string | number | boolean | undefined | null>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  /** false for public routes (no token sent). */
  auth?: boolean;
  headers?: Record<string, string>;
  /**
   * How to read a successful reply. `json` for every API route; `text` for the handful that return
   * a file — a CSV export is a CSV, and running it through `res.json()` would quietly hand the
   * caller `null`. An error reply is still read as JSON either way, so error handling is unchanged.
   */
  as?: 'json' | 'text';
}

export function createApiClient(opts: ApiClientOptions) {
  const doFetch = opts.fetchImpl ?? fetch;
  const canRefresh = opts.canRefresh ?? true;
  let refreshing: Promise<boolean> | null = null;

  function url(path: string, query?: Query) {
    const qs = Object.entries(query ?? {})
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&');
    return `${opts.baseUrl.replace(/\/$/, '')}${path}${qs ? `?${qs}` : ''}`;
  }

  async function send(method: string, path: string, o: RequestOptions, accessToken?: string) {
    const headers: Record<string, string> = { Accept: 'application/json', 'Accept-Language': opts.getLanguage?.() ?? 'en' };
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    Object.assign(headers, o.headers);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20_000);
    try {
      return await doFetch(url(path, o.query), {
        method,
        headers,
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        signal: controller.signal,
      });
    } catch {
      throw new ApiError(0, 'NETWORK', 'No internet connection. Please check and try again.');
    } finally {
      clearTimeout(timer);
    }
  }

  async function parse<T>(res: Response, as: 'json' | 'text' = 'json'): Promise<T> {
    if (res.status === 204) return undefined as T;
    if (res.ok && as === 'text') return (await res.text()) as T;
    const json = (await res.json().catch(() => null)) as unknown;
    if (res.ok) return json as T;
    const err = (json as ApiErrorBody | null)?.error;
    if (!err) throw new ApiError(res.status, 'HTTP_' + res.status, 'Something went wrong. Please try again.');
    const { code, message, ...details } = err;
    throw new ApiError(res.status, code, message, details);
  }

  /** Renews the token pair; parallel callers share one refresh call. */
  function refresh(): Promise<boolean> {
    refreshing ??= (async () => {
      try {
        const current = await opts.tokens.get();
        if (!current?.refreshToken) return false;
        const res = await send('POST', '/v1/auth/refresh', { body: { refreshToken: current.refreshToken } });
        if (!res.ok) {
          // Only a definite "no" logs the user out; a network blip keeps the tokens.
          if (res.status === 401) await endSession();
          return false;
        }
        const pair = (await res.json()) as TokenPair;
        await opts.tokens.set({ accessToken: pair.accessToken, refreshToken: pair.refreshToken });
        return true;
      } catch {
        return false;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  async function endSession() {
    await opts.tokens.set(null);
    opts.onSessionEnded?.();
  }

  async function request<T>(method: string, path: string, o: RequestOptions = {}): Promise<T> {
    const auth = o.auth ?? true;
    const tokens = auth ? await opts.tokens.get() : null;
    let res = await send(method, path, o, tokens?.accessToken);
    if (res.status === 401 && auth && tokens) {
      if (!canRefresh) {
        await endSession();
      } else if (await refresh()) {
        res = await send(method, path, o, (await opts.tokens.get())?.accessToken);
        // Refused even with a fresh token: the session was closed (logout everywhere, blocked).
        if (res.status === 401) await endSession();
      }
      // A failed refresh has already ended the session if the server said no; after a
      // network error the tokens are kept and the 401 below reaches the caller.
    }
    // Confirm with a fresh 2FA code, at most 3 tries; the server locks after too many wrong codes.
    for (let attempt = 0; attempt < 3 && res.status === 403 && opts.askSecondFactor; attempt++) {
      const code = ((await res.clone().json().catch(() => null)) as ApiErrorBody | null)?.error?.code;
      if (!code || !SECOND_FACTOR_CODES.includes(code)) break;
      const answer = await opts.askSecondFactor(code === 'ADMIN_2FA_INVALID');
      if (!answer) break;
      res = await send(method, path, { ...o, headers: { ...o.headers, 'X-Admin-2FA': answer } }, (await opts.tokens.get())?.accessToken);
    }
    return parse<T>(res, o.as);
  }

  return {
    request,
    get: <T>(path: string, query?: Query, o: Omit<RequestOptions, 'query'> = {}) => request<T>('GET', path, { ...o, query }),
    /** A route that answers with a file rather than JSON (the finance export). */
    getText: (path: string, query?: Query) => request<string>('GET', path, { query, as: 'text' }),
    post: <T>(path: string, body?: unknown, o: Omit<RequestOptions, 'body'> = {}) => request<T>('POST', path, { ...o, body: body ?? {} }),
    patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, { body }),
    put: <T>(path: string, body?: unknown) => request<T>('PUT', path, { body }),
    delete: <T>(path: string, body?: unknown) => request<T>('DELETE', path, { body }),

    // ---- phone login (customer + Partner app) ----
    sendOtp: (phone: string) =>
      request<{ sent: true; expiresInSec: number; resendAfterSec: number }>('POST', '/v1/auth/otp/send', { body: { phone }, auth: false }),
    async verifyOtp(phone: string, code: string, app: AppName, deviceName?: string): Promise<LoginResult> {
      const result = await request<LoginResult>('POST', '/v1/auth/otp/verify', { body: { phone, code, app, deviceName }, auth: false });
      await opts.tokens.set({ accessToken: result.accessToken, refreshToken: result.refreshToken });
      return result;
    },
    async logout() {
      await request('POST', '/v1/auth/logout').catch(() => undefined);
      await opts.tokens.set(null);
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

/** For forms: the message to show for an error from any call. */
export const errorMessage = (e: unknown) =>
  e instanceof ApiError ? e.message : 'Something went wrong. Please try again.';
