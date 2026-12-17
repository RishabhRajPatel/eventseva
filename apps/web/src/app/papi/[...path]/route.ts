// The vendor's way to the API: the same proxy, carrying the partner token instead. A page under
// /partner calls this; nothing else does. See src/lib/server/proxy.ts.
import { createProxy } from '@/lib/server/proxy';

export const dynamic = 'force-dynamic';

const proxy = createProxy('partner');

export const GET = proxy;
export const POST = proxy;
export const PATCH = proxy;
export const PUT = proxy;
export const DELETE = proxy;
