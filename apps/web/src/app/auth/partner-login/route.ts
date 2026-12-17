// Logging in as a vendor. Same phone number and same account as the customer side if they use one,
// but a token the API scopes to `partner` — and its own cookies, so being logged in here does not
// log them out of their own bookings. See src/lib/server/login.ts.
import type { NextRequest } from 'next/server';
import { logIn } from '@/lib/server/login';

export const dynamic = 'force-dynamic';

export const POST = (req: NextRequest) => logIn(req, 'partner');
