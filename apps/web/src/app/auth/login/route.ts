// Logging in as a customer. The website is the customer app's other front door: same identity,
// same `customer` role. See src/lib/server/login.ts.
import type { NextRequest } from 'next/server';
import { logIn } from '@/lib/server/login';

export const dynamic = 'force-dynamic';

export const POST = (req: NextRequest) => logIn(req, 'customer');
