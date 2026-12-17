// The customer's way to the API. See src/lib/server/proxy.ts.
import { createProxy } from '@/lib/server/proxy';

export const dynamic = 'force-dynamic';

const proxy = createProxy('customer');

export const GET = proxy;
export const POST = proxy;
export const PATCH = proxy;
export const PUT = proxy;
export const DELETE = proxy;
