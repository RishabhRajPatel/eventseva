import type { NextConfig } from 'next';

/**
 * Where pictures come from. Cloudinary in production; while developing the API serves its own
 * uploads (MEDIA_STORAGE=local), and NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME is that server's base URL
 * instead of a cloud name — see packages/app-shared/src/cloudinary.ts. Either way the origin has
 * to be in img-src, or the browser blocks every photo.
 */
const mediaName = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME ?? '';
const mediaOrigin = /^https?:\/\//.test(mediaName) ? new URL(mediaName).origin : 'https://res.cloudinary.com';

/**
 * Files a customer attaches (a licence, an answer to a vendor's question) are posted straight to
 * Cloudinary with a signature from our API — so the browser has to be allowed to reach it. The
 * local store used in development is on our own origin and needs nothing extra.
 */
const UPLOAD_CONNECT = 'https://api.cloudinary.com';

// Razorpay's checkout opens in an iframe it injects, loads its script from its own CDN and reports
// to lumberjack. Dropping any of these three leaves the customer looking at a blank overlay.
const RAZORPAY_SCRIPT = 'https://checkout.razorpay.com';
const RAZORPAY_FRAME = 'https://api.razorpay.com https://checkout.razorpay.com';
const RAZORPAY_CONNECT = 'https://api.razorpay.com https://lumberjack.razorpay.com https://lumberjack-cx.razorpay.com';

const dev = process.env.NODE_ENV !== 'production';
const csp = [
  "default-src 'self'",
  // Next inlines its bootstrap script; dev mode also needs eval for fast refresh.
  `script-src 'self' 'unsafe-inline' ${RAZORPAY_SCRIPT}${dev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${mediaOrigin}`,
  "font-src 'self'",
  `connect-src 'self' ${RAZORPAY_CONNECT} ${UPLOAD_CONNECT}${dev ? ' ws:' : ''}`,
  `frame-src ${RAZORPAY_FRAME}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

export const SECURITY_HEADERS = [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // The catalogue is public, so an outgoing link may carry the origin — but never the path, which
  // would leak which vendor or booking the customer was looking at.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self), payment=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }];
  },
  // The shared package ships TypeScript source.
  transpilePackages: ['@eventseva/app-shared', '@eventseva/core'],
  // No rewrite for /api: unlike the admin panel, the website's calls go through the route handler
  // at src/app/api/[...path]/route.ts, which adds the access token from the httpOnly cookie.
  // API_URL is read there, at request time.
};

export default nextConfig;
