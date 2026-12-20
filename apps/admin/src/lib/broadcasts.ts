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

// ------------------------------------ ADM-41: editing a draft, and what happened after a send
//
// Two routes that had been written, guarded and left without a caller. Both are `super` only, from
// the controller's class guard; neither carries `@StepUp` — only sending does.
//
//   PATCH /v1/admin/broadcasts/:id          edit, while the server still allows it
//   GET   /v1/admin/broadcasts/:id/recipients   who it went to, and what happened to each
//
// **`recipients` IS NOT A PRE-SEND PREVIEW.** `broadcast_recipients` rows are written by `send()`,
// so before a send the list is empty by construction. The pre-send audience is `:id/preview`,
// which this screen has always called. The controller calls this one "Delivery results".

export const broadcastPath = (id: string) => `/v1/admin/broadcasts/${id}`;
export const recipientsPath = (id: string) => `/v1/admin/broadcasts/${id}/recipients`;

/** `PAGE` in broadcasts.service.ts. The only query this route takes is `page`. */
export const RECIPIENTS_PAGE = 25;

/**
 * When the server will accept an edit — its rule, not a guess:
 *
 *     if (before.status !== 'draft' && before.status !== 'scheduled')
 *       throw new AppError('BROADCAST_STATE', 'Only a draft or a scheduled announcement can be edited.')
 *
 * So `sending`, `sent` and `cancelled` are all refused. A cancelled announcement stays on the list
 * as a record of what was planned and cannot be revived by editing it.
 */
export const EDITABLE_STATUSES: readonly BroadcastStatus[] = ['draft', 'scheduled'];
export const canEditBroadcast = (status: BroadcastStatus): boolean => EDITABLE_STATUSES.includes(status);

/**
 * Whether a delivery log could hold anything yet.
 *
 * `send()` inserts the recipient rows, so nothing exists before one. The route answers an empty
 * list rather than a 404 for a draft — asking anyway would spend a request to be told nothing.
 */
export const hasDeliveryLog = (status: BroadcastStatus): boolean => status === 'sending' || status === 'sent';

/** The current values, as the edit form holds them. */
export function formFrom(b: Broadcast): BroadcastForm {
  return {
    titleEn: b.titleEn,
    titleHi: b.titleHi,
    bodyEn: b.bodyEn ?? '',
    bodyHi: b.bodyHi ?? '',
    audience: b.audience,
    cityIds: [...(b.cityIds ?? [])],
    categoryIds: [...(b.categoryIds ?? [])],
  };
}

/**
 * The PATCH body.
 *
 * **`scheduledAt` IS DELIBERATELY NEVER SENT.** The server treats the field's *presence* as the
 * instruction, not its value: `scheduled_at` and `status` are rewritten only when `scheduledAt !==
 * undefined`, and then `null` makes it a draft while a date makes it scheduled. Including it here
 * would mean a correction to a typo silently un-scheduled a scheduled announcement. The panel has
 * no scheduling control to drive it with either — not on create, and not here.
 *
 * Every other field is sent. The server's UPDATE is a COALESCE, so a full body and a changed-only
 * body do the same thing, and a full one is the same shape the compose form already builds.
 */
export function toUpdateBody(form: BroadcastForm): BroadcastForm {
  return {
    titleEn: form.titleEn.trim(),
    titleHi: form.titleHi.trim(),
    bodyEn: form.bodyEn.trim(),
    bodyHi: form.bodyHi.trim(),
    audience: form.audience,
    cityIds: [...form.cityIds],
    categoryIds: [...form.categoryIds],
  };
}

/**
 * Nothing to save when the form still matches what the server holds.
 *
 * Targets are compared SORTED, position by position, not by "same length and every one present" —
 * that pair of tests calls `[1,1,2]` and `[1,2,2]` equal. Checkbox toggles cannot produce a
 * duplicate today, so this is a correctness guard rather than a live bug; `city-coverage.ts`
 * already sorts for the same reason and the two should not disagree about what equal means.
 */
const sameIds = (x: number[], y: number[]): boolean => {
  if (x.length !== y.length) return false;
  const a = [...x].sort((m, n) => m - n);
  const b = [...y].sort((m, n) => m - n);
  return a.every((id, i) => id === b[i]);
};

export function isUnedited(b: Broadcast, form: BroadcastForm): boolean {
  const a = toUpdateBody(formFrom(b));
  const c = toUpdateBody(form);
  return (
    a.titleEn === c.titleEn && a.titleHi === c.titleHi && a.bodyEn === c.bodyEn && a.bodyHi === c.bodyHi &&
    a.audience === c.audience &&
    sameIds(a.cityIds, c.cityIds) && sameIds(a.categoryIds, c.categoryIds)
  );
}

/** The delivery log, read defensively; the server's order (createdAt, userId) is kept. */
export function deliveryRows(data: unknown): Recipients['items'] {
  const items = (data as { items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items)) return [];
  return items
    .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
    .map((r) => ({
      userId: typeof r.userId === 'string' ? r.userId : '',
      name: typeof r.name === 'string' && r.name.trim() !== '' ? r.name : null,
      language: typeof r.language === 'string' ? r.language : '',
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
      pushedAt: typeof r.pushedAt === 'string' ? r.pushedAt : null,
      readAt: typeof r.readAt === 'string' ? r.readAt : null,
    }));
}

/** The server's three totals, or zeros — never derived from the page of rows on screen. */
export function deliveryTotals(data: unknown): Recipients['totals'] {
  const t = (data as { totals?: Record<string, unknown> } | null | undefined)?.totals;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return { total: num(t?.total), pushed: num(t?.pushed), read: num(t?.read) };
}

/**
 * What happened to one recipient, in words that claim only what the server knows.
 *
 * The service is explicit about the ceiling on that knowledge: *"'Delivered' here means the push
 * left this server … Whether a phone with a dead token actually showed it is not something this
 * system can observe, and claiming otherwise in a column called 'delivered' would be the kind of
 * number that gets quoted later."* So nothing here says delivered, received or seen-by.
 */
export function deliveryState(r: Pick<Recipients['items'][number], 'pushedAt' | 'readAt'>): {
  label: string;
  hint: string;
} {
  if (r.readAt) return { label: 'Opened', hint: 'They opened it in the app.' };
  if (r.pushedAt) return { label: 'Push sent', hint: 'The push left this server. Whether the phone showed it is not something EventSeva can see.' };
  return { label: 'In their inbox', hint: 'Waiting in the app. No push has left this server for it.' };
}

// --------------------------------------------------------- ADM-41b: when it goes out
//
// `scheduledAt` has been on BOTH DTOs since Phase H (`@IsOptional() @IsDateString()`) and the
// sweep has always dispatched what it finds. No screen ever set it — a broadcast could only be
// written and sent by hand.
//
// **THE FIELD MEANS THREE DIFFERENT THINGS DEPENDING ON HOW IT IS SENT**, and that is the whole of
// this feature:
//
//   create: `input.scheduledAt ? 'scheduled' : 'draft'`  — a value schedules it, absent is a draft.
//   update: the field's PRESENCE is the instruction. `scheduled_at` and `status` are rewritten
//           only when `input.scheduledAt !== undefined`; then `null` makes it a draft again and a
//           date makes it scheduled. Absent leaves both exactly as they were.
//
// So an ordinary text edit must OMIT the field, and `toUpdateBody` above still never emits it.
// Scheduling is expressed as a separate, explicit choice and merged in, so "leave it alone" is
// what happens when nobody says otherwise rather than something the caller has to remember.

/** The same grace the commission form allows, so a form open for a minute does not go stale. */
export const SCHEDULE_GRACE_MS = 60_000;

/** `STALE_AFTER_MS` in broadcasts.service.ts: later than this and the sweep cancels it instead. */
export const STALE_AFTER_HOURS = 24;

/** What the admin chose on the edit form. `keep` is the default and sends nothing. */
export type ScheduleChoice = { mode: 'keep' } | { mode: 'set'; at: string } | { mode: 'clear' };

/** What the admin chose on the compose form. `draft` is the existing behaviour, unchanged. */
export type CreateSchedule = { mode: 'draft' } | { mode: 'set'; at: string };

/**
 * A `datetime-local` value as ISO 8601, or null when it is not a real moment.
 *
 * `new Date('2026-12-25T10:00')` reads the typed wall-clock in the BROWSER's zone and
 * `toISOString()` converts it to UTC — the same two steps the commission forms already use for
 * `effectiveFrom` and `at`. The server stores a `timestamptz`, so the instant is unambiguous once
 * it arrives; what the admin must be able to see is which clock they typed on, which is why the
 * form shows both their zone and the India time the moment lands on.
 */
export function toScheduleIso(local: string): string | null {
  const at = new Date(local);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The browser's own zone, named, so the admin knows which clock the box is on. */
export const browserZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'your computer’s time';
  } catch {
    return 'your computer’s time';
  }
};

/**
 * What is wrong with a chosen moment, or null.
 *
 * **The server does not check this.** `@IsDateString()` accepts any valid ISO string, and
 * `dispatchDue` sends everything `scheduled_at <= now`, so a past time would go out on the very
 * next sweep — which is a send nobody asked for, from a form that said "later".
 */
export function scheduleError(local: string, now: number = Date.now()): string | null {
  if (local.trim() === '') return 'Choose when it should go out.';
  const iso = toScheduleIso(local);
  if (iso === null) return 'That is not a real date and time.';
  if (Date.parse(iso) < now - SCHEDULE_GRACE_MS) return 'Choose a time in the future — a past time would go out at once.';
  return null;
}

/**
 * The scheduling part of a PATCH body: `{}`, `{ scheduledAt: iso }` or `{ scheduledAt: null }`.
 *
 * Returning an empty object for `keep` is what makes a text edit safe: spreading `{}` adds no key,
 * so `input.scheduledAt` stays `undefined` and the server leaves the schedule and the status
 * alone. Nothing here can produce a `null` unless the admin explicitly asked to clear it.
 */
export function schedulePatch(choice: ScheduleChoice): { scheduledAt?: string | null } {
  if (choice.mode === 'clear') return { scheduledAt: null };
  if (choice.mode === 'set') {
    const iso = toScheduleIso(choice.at);
    return iso === null ? {} : { scheduledAt: iso };
  }
  return {};
}

/**
 * The scheduling part of a create body: `{}` for a draft, or `{ scheduledAt: iso }`.
 *
 * `null` is never sent on create — the server reads it as falsy and makes a draft either way, and
 * omitting the field says the same thing without asking the reader to know that.
 */
export function createSchedule(choice: CreateSchedule): { scheduledAt?: string } {
  if (choice.mode !== 'set') return {};
  const iso = toScheduleIso(choice.at);
  return iso === null ? {} : { scheduledAt: iso };
}

/** Clearing only means something for an announcement that actually has a schedule. */
export const canClearSchedule = (b: Pick<Broadcast, 'status' | 'scheduledAt'>): boolean =>
  b.status === 'scheduled' || b.scheduledAt !== null;

/**
 * A stored `scheduledAt` as the value a `datetime-local` box wants: the same instant, written on
 * the browser's clock, with the seconds and the zone dropped — which is all that control accepts.
 */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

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
