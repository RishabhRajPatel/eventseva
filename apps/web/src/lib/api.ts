// The one API client for the website. It is the same `createApiClient` the two apps use, pointed at
// /api — the route handler that adds the access token from the httpOnly cookie. So this client
// never sees a token, and `tokens` below only mirrors *whether* someone is logged in, which is what
// makes the client treat a 401 as "the session ended" rather than as an ordinary error.
import { createApiClient } from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';
import { forgetUser, readUser } from './user-cookie';

let language: Language = 'en';
/** The apps send Accept-Language so category names come back translated; so does the site. */
export const setApiLanguage = (lang: Language) => {
  language = lang;
};

/** Full page load, so nothing from the old session survives in memory. */
export function goToLogin(reason?: 'expired') {
  if (typeof window === 'undefined') return;
  const here = window.location.pathname + window.location.search;
  const params = new URLSearchParams();
  if (reason) params.set('reason', reason);
  if (here !== '/' && !here.startsWith('/login')) params.set('next', here);
  const query = params.toString();
  window.location.replace(`/login${query ? `?${query}` : ''}`);
}

export const api = createApiClient({
  baseUrl: '/api',
  tokens: {
    // Not a credential: an empty access token adds no Authorization header (the proxy does that).
    // It only tells the client a session exists, so a 401 means it has ended.
    get: async () => (readUser() ? { accessToken: '', refreshToken: '' } : null),
    set: async (tokens) => {
      if (tokens === null) forgetUser();
    },
  },
  // Renewal happens in the proxy, where the refresh token is. By the time a 401 reaches the
  // browser the proxy has already tried and given up.
  canRefresh: false,
  getLanguage: () => language,
  onSessionEnded: () => goToLogin('expired'),
});

export { ApiError, errorMessage } from '@eventseva/app-shared';

/** Where pictures come from: a Cloudinary cloud name, or the API's base URL in local development. */
export const cloudName = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME || null;

/** 'dev' puts a "Test payment" button next to Razorpay; only works against PAYMENT_PROVIDER=fake. */
export const paymentsMode = process.env.NEXT_PUBLIC_PAYMENTS === 'dev' ? 'dev' : 'live';

export const supportEmail = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || 'support@eventseva.in';

/** Logs out through the handler that can clear the httpOnly cookies, then reloads. */
export async function logout() {
  await fetch('/auth/logout', { method: 'POST' }).catch(() => undefined);
  forgetUser();
  window.location.replace('/');
}
