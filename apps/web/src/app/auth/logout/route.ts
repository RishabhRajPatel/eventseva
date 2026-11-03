// Logging out. The cookies go whatever happens; telling the API is best effort, so someone on a
// shared computer is never left logged in because the network blinked.
//
// `?as=partner` ends the vendor session, which is a different one: a person who is both keeps the
// other half of their login.
import { NextResponse, type NextRequest } from 'next/server';
import { API_URL, clearSessionCookies, cookieNames, type Audience } from '@/lib/server/tokens';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const audience: Audience = req.nextUrl.searchParams.get('as') === 'partner' ? 'partner' : 'customer';
  const access = req.cookies.get(cookieNames(audience).access)?.value;
  const all = req.nextUrl.searchParams.get('all') === 'true';
  if (access) {
    await fetch(`${API_URL}/v1/auth/${all ? 'logout-all' : 'logout'}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}`, Accept: 'application/json' },
      cache: 'no-store',
    }).catch(() => undefined);
  }
  const res = NextResponse.json({ ok: true });
  clearSessionCookies(res.cookies, audience);
  return res;
}
