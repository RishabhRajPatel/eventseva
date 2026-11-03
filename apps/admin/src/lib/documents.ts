import { isSafeExternalUrl } from '@eventseva/app-shared';
import { sameOriginApiPath } from './document-path';

/**
 * Where to open a private document (a vendor's papers, a customer's licence).
 *
 * With Cloudinary the API returns a signed absolute link, which has to pass the allow-list before
 * the panel opens it. While developing, the API stores files itself and returns a signed path on
 * its own API instead, which the panel reaches through its `/api` proxy.
 */
export function documentUrl(viewUrl: unknown): string | null {
  return sameOriginApiPath(viewUrl) ?? (isSafeExternalUrl(viewUrl) ? viewUrl : null);
}
