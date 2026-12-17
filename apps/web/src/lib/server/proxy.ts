// Every call the browser makes to the API goes through one of these, so the access token can be
// attached on the server and the browser never holds one. On a 401 it refreshes once and sends the
// request again — which is what `createApiClient` does in the apps; the difference is only where
// the tokens are kept.
//
// There is one per login: `/api/*` carries the customer's token, `/papi/*` the vendor's. The path
// decides, not the request, so a page cannot ask for the other one's.
import { NextResponse, type NextRequest } from 'next/server';
import { FORWARD, isBlocked } from './proxy-rules';
import { API_URL, clearSessionCookies, cookieNames, refreshTokens, setSessionCookies, type Audience } from './tokens';

const networkError = () =>
  NextResponse.json({ error: { code: 'NETWORK', message: 'Could not reach EventSeva. Please try again.' } }, { status: 502 });

function forwardHeaders(req: NextRequest, accessToken: string | undefined): Headers {
  const headers = new Headers();
  for (const name of FORWARD) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!headers.has('accept')) headers.set('accept', 'application/json');
  if (accessToken) headers.set('authorization', `Bearer ${accessToken}`);
  return headers;
}

type Context = { params: Promise<{ path: string[] }> };

export function createProxy(audience: Audience) {
  const names = cookieNames(audience);

  return async function proxy(req: NextRequest, ctx: Context) {
    const { path } = await ctx.params;
    const target = path.join('/');
    if (isBlocked(target)) {
      return NextResponse.json({ error: { code: 'NOT_FOUND', message: 'Not found.' } }, { status: 404 });
    }

    const url = `${API_URL}/${target}${req.nextUrl.search}`;
    // The body is read once and reused, because a 401 retry has to send the same bytes again.
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer();
    const access = req.cookies.get(names.access)?.value;
    const refresh = req.cookies.get(names.refresh)?.value;

    const call = (token: string | undefined) =>
      fetch(url, { method: req.method, headers: forwardHeaders(req, token), body, cache: 'no-store', redirect: 'manual' });

    let upstream: Response;
    try {
      upstream = await call(access);
    } catch {
      return networkError();
    }

    let renewed: Awaited<ReturnType<typeof refreshTokens>> = null;
    let sessionEnded = false;
    if (upstream.status === 401 && refresh) {
      renewed = await refreshTokens(refresh);
      if (renewed) {
        try {
          upstream = await call(renewed.accessToken);
        } catch {
          return networkError();
        }
        // Refused with a token minted a moment ago: the session itself is gone (logged out
        // everywhere, account blocked), so the cookies go rather than being renewed.
        if (upstream.status === 401) sessionEnded = true;
      } else {
        sessionEnded = true;
      }
    }

    const out = new NextResponse(upstream.body, {
      status: upstream.status,
      headers: {
        'content-type': upstream.headers.get('content-type') ?? 'application/json',
        // Nothing the API returns to someone logged in may sit in a shared cache.
        'cache-control': 'no-store',
      },
    });
    if (sessionEnded) clearSessionCookies(out.cookies, audience);
    else if (renewed) setSessionCookies(out.cookies, audience, renewed);
    return out;
  };
}
