// The vendor dashboard's API client. The same `createApiClient` the Partner app uses, pointed at
// /papi — the route handler that adds the vendor's access token from its httpOnly cookie. So this
// client never sees a token either; `tokens` below only mirrors *whether* a vendor is logged in,
// which is what makes it treat a 401 as "the session ended" rather than as an ordinary error.
import { createApiClient } from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';
import { VENDOR_COOKIE, forgetUser, readVendor } from './user-cookie';

let language: Language = 'en';
export const setPartnerLanguage = (lang: Language) => {
  language = lang;
};

/** Full page load, so nothing from the old session survives in memory. */
export function goToPartnerLogin(reason?: 'expired') {
  if (typeof window === 'undefined') return;
  const here = window.location.pathname + window.location.search;
  const params = new URLSearchParams();
  if (reason) params.set('reason', reason);
  if (here.startsWith('/partner') && !here.startsWith('/partner/login')) params.set('next', here);
  const query = params.toString();
  window.location.replace(`/partner/login${query ? `?${query}` : ''}`);
}

export const partnerApi = createApiClient({
  baseUrl: '/papi',
  tokens: {
    // Not a credential: an empty access token adds no Authorization header (the proxy does that).
    get: async () => (readVendor() ? { accessToken: '', refreshToken: '' } : null),
    set: async (tokens) => {
      if (tokens === null) forgetUser(VENDOR_COOKIE);
    },
  },
  // Renewal happens in the proxy, where the refresh token is.
  canRefresh: false,
  getLanguage: () => language,
  onSessionEnded: () => goToPartnerLogin('expired'),
});

/** Ends the vendor session only; a customer login in the same browser is untouched. */
export async function partnerLogout() {
  await fetch('/auth/logout?as=partner', { method: 'POST' }).catch(() => undefined);
  forgetUser(VENDOR_COOKIE);
  window.location.replace('/partner/login');
}
