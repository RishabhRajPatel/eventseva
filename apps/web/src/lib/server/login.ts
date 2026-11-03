// Verifying an OTP and turning it into a session, without the tokens ever leaving this server.
// The customer site and the vendor dashboard share this; only the `app` they log in as differs,
// and that is what the API scopes the token to.
import type { ApiErrorBody, LoginResult } from '@eventseva/app-shared';
import { NextResponse, type NextRequest } from 'next/server';
import { API_URL, publicUser, setSessionCookies, type Audience } from './tokens';

/** What the apps send as `deviceName`, so a vendor can tell their sessions apart. */
const DEVICE = { customer: 'Website', partner: 'Vendor dashboard' } as const;

export async function logIn(req: NextRequest, audience: Audience) {
  const body = (await req.json().catch(() => null)) as { phone?: unknown; code?: unknown } | null;
  if (typeof body?.phone !== 'string' || typeof body?.code !== 'string') {
    return NextResponse.json({ error: { code: 'BAD_REQUEST', message: 'Enter your phone number and the code.' } }, { status: 400 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/v1/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ phone: body.phone, code: body.code, app: audience, deviceName: DEVICE[audience] }),
      cache: 'no-store',
    });
  } catch {
    return NextResponse.json({ error: { code: 'NETWORK', message: 'Could not reach EventSeva. Please try again.' } }, { status: 502 });
  }

  const json = (await upstream.json().catch(() => null)) as LoginResult | ApiErrorBody | null;
  if (!upstream.ok || !json || !('accessToken' in json)) {
    const err = (json as ApiErrorBody | null)?.error;
    return NextResponse.json(
      { error: err ?? { code: 'LOGIN_FAILED', message: 'Could not log you in. Please try again.' } },
      { status: upstream.status },
    );
  }

  const user = publicUser(json, audience);
  const res = NextResponse.json({ user, isNewUser: json.isNewUser, vendor: json.vendor });
  setSessionCookies(res.cookies, audience, json, user);
  return res;
}
