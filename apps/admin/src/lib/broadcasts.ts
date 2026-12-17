// Phase H, Module 5 — announcements in the panel.
//
// The form rules below mirror the DTO and `checkContent` on the server. The server still decides;
// this exists so the admin is told *before* pressing send, which for the one action in this panel
// that cannot be undone is worth more than usual.
import type { StatusLabel } from './labels.ts';

export type Audience = 'customers' | 'vendors';
export type BroadcastStatus = 'draft' | 'scheduled' | 'sending' | 'sent' | 'cancelled';

export interface Broadcast {
  id: string;
  titleEn: string;
  titleHi: string;
  bodyEn?: string;
  bodyHi?: string;
  audience: Audience;
  status: BroadcastStatus;
  cityIds: number[];
  categoryIds: number[];
  cities?: { id: number; name: string }[];
  categories?: { id: number; name: string }[];
  scheduledAt: string | null;
  sentAt: string | null;
  recipients: number;
  createdAt: string;
  createdByEmail?: string | null;
}

export interface BroadcastPage {
  items: Broadcast[];
  page: number;
  hasMore: boolean;
}

export interface BroadcastPreview {
  id: string;
  audience: Audience;
  counts: {
    matched: number;
    reaches: number;
    optedOut: number;
    blocked: number;
    deleted: number;
    hindi: number;
    english: number;
    alreadySent: number;
  };
  messages: { en: { title: string; body: string }; hi: { title: string; body: string } };
  sample: { name: string; language: 'en' | 'hi' }[];
}

export interface Recipients {
  items: { userId: string; name: string | null; language: string; createdAt: string; pushedAt: string | null; readAt: string | null }[];
  page: number;
  hasMore: boolean;
  totals: { total: number; pushed: number; read: number };
}

export const BROADCAST_STATUSES: readonly BroadcastStatus[] = ['draft', 'scheduled', 'sending', 'sent', 'cancelled'];

export const BROADCAST_STATUS: Record<BroadcastStatus, StatusLabel> = {
  draft: { label: 'Draft', tone: 'neutral' },
  scheduled: { label: 'Scheduled', tone: 'info' },
  sending: { label: 'Sending', tone: 'warning' },
  sent: { label: 'Sent', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'outline' },
};

export const AUDIENCE_LABELS: Record<Audience, string> = {
  customers: 'Customers',
  vendors: 'Vendors',
};

export const TITLE_MAX = 80;
export const BODY_MAX = 500;

export interface BroadcastForm {
  titleEn: string;
  titleHi: string;
  bodyEn: string;
  bodyHi: string;
  audience: Audience;
  cityIds: number[];
  categoryIds: number[];
}

/**
 * What the server will refuse, said first.
 *
 * Both languages are required and that is not negotiable: an announcement that arrives in English
 * for a Hindi-speaking vendor is an announcement that does not get read, and half the point of
 * sending it was that they would read it.
 */
export function validate(f: BroadcastForm): Partial<Record<keyof BroadcastForm, string>> {
  const errors: Partial<Record<keyof BroadcastForm, string>> = {};
  const check = (key: 'titleEn' | 'titleHi' | 'bodyEn' | 'bodyHi', max: number, what: string) => {
    const value = f[key].trim();
    if (value.length < 3) errors[key] = `${what} is needed in both languages.`;
    else if (value.length > max) errors[key] = `${max} characters at most; this is ${value.length}.`;
    else {
      const links = value.match(/https?:\/\/\S+/gi) ?? [];
      if (links.length > 1) errors[key] = 'At most one link.';
      else if (links.some((l) => !/^https:\/\//i.test(l))) errors[key] = 'A link must start with https://.';
    }
  };
  check('titleEn', TITLE_MAX, 'A title');
  check('titleHi', TITLE_MAX, 'A title');
  check('bodyEn', BODY_MAX, 'A message');
  check('bodyHi', BODY_MAX, 'A message');
  return errors;
}

/** An empty list means no restriction on that dimension, which is the opposite of "nobody". */
export const targetSummary = (b: Pick<Broadcast, 'audience' | 'cities' | 'categories'>): string => {
  const parts: string[] = [AUDIENCE_LABELS[b.audience].toLowerCase()];
  if (b.cities?.length) parts.push(`in ${b.cities.map((c) => c.name).join(', ')}`);
  else parts.push('everywhere');
  if (b.categories?.length) parts.push(`for ${b.categories.map((c) => c.name).join(', ')}`);
  return `All ${parts.join(' ')}`;
};

export const BROADCAST_ERRORS: Record<string, string> = {
  BROADCAST_SENT: 'This has already gone out. An announcement cannot be taken back.',
  BROADCAST_STATE: 'Only a draft or a scheduled announcement can be changed.',
  BROADCAST_RATE_LIMIT: 'Enough announcements have gone out today. Try again tomorrow.',
  BROADCAST_TOO_SOON: 'Another announcement went out a few minutes ago. Give people a moment.',
  BROADCAST_LINKS: 'An announcement may contain at most one link.',
  BROADCAST_INSECURE_LINK: 'Links must start with https://.',
  CITY_UNKNOWN: 'One of those cities no longer exists.',
  CATEGORY_UNKNOWN: 'One of those categories no longer exists.',
  STEP_UP_REQUIRED: 'Enter a fresh 2FA code before sending.',
};
