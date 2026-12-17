// Which sentence an error maps to — the decision, with nothing else attached.
//
// No imports at all, so this is covered by tests under Node's strip-only TypeScript. The caller
// (error-text.ts) turns the result into words and formats the numbers; everything that *chooses*
// is here.

export const KNOWN_ERRORS = [
  'NETWORK',
  'INVALID_PHONE',
  'OTP_TOO_SOON',
  'OTP_LIMIT',
  'OTP_LOCKED',
  'OTP_INVALID',
  'OTP_EXPIRED',
  'USER_BLOCKED',
  'RATE_LIMITED',
  'SLOT_TAKEN',
  'BOOKING_EXISTS',
  'OWN_VENDOR',
  'ITEM_NOT_FOUND',
  'EVENT_NOT_FOUND',
  'EVENT_IN_PAST',
  'QUANTITY_REQUIRED',
  'AMOUNT_TOO_HIGH',
  'VENDOR_NOT_FOUND',
  'BOOKING_BAD_STATUS',
  'BOOKING_BAD_TRANSITION',
  'CASH_BOOKING',
  'CASH_NOT_ACCEPTED',
  'CASH_NOT_AVAILABLE',
  'CASH_NOT_IN_CART',
  'BOOKING_EXPIRED',
  'PAYMENT_TIME_OVER',
  'PAYMENT_INVALID',
  'REVIEW_NOT_ALLOWED',
  'REVIEW_EXISTS',
  'COUPON_INVALID',
  'COUPON_NOT_APPLICABLE',
  'COUPON_ALREADY_USED',
  'COUPON_USED_UP',
  'PRICE_CHANGED',
  'RATE_PLAN_REQUIRED',
  'RATE_PLAN_NOT_FOUND',
  'EVENT_TYPE_NOT_SERVED',
  'DATE_BLOCKED',
  'CLOSED_THAT_DAY',
  'DAY_FULL',
  'DURING_BREAK',
  'NOTHING_TO_PAY',
  'COUPON_NOT_ALLOWED',
  'ACCOUNT_HAS_ACTIVE_BOOKINGS',
  'ACCOUNT_HAS_PENDING_PAYOUT',
  'OTP_SERVICE_BUSY',
  'CITY_NOT_FOUND',
  'VALIDATION',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'PARTNER_APP_ONLY',
  'TOO_LATE_TO_BOOK',
  'TOO_MANY_OPEN_REQUESTS',
  'QUANTITY_OUT_OF_RANGE',
  'DATE_TOO_FAR',
  'TOO_MANY_MESSAGES',
  // Rentals and other bookings by time.
  'NOT_AVAILABLE',
  'ITEMS_REQUIRED',
  'RENTAL_DAYS_OUT_OF_RANGE',
  'TIME_ORDER',
  'TOO_SOON',
  'DURATION_TOO_SHORT',
  'DURATION_TOO_LONG',
  'OUTSIDE_WORKING_HOURS',
  'OUTSIDE_EVENT_DATES',
  'BOOKING_IN_PROGRESS',
  'CHARGE_ALREADY_ANSWERED',
  'NOTHING_TO_PAY',
  // Services by time, cars, packages and changes.
  'SERVICE_NOT_FOUND',
  'USE_SLOT_BOOKING',
  'SERVICE_NOT_CONFIGURED',
  'ANSWER_REQUIRED',
  'ANSWER_INVALID',
  'ADDON_NOT_FOUND',
  'DATE_IN_PAST',
  'ROUTE_REQUIRED',
  'MODE_NOT_OFFERED',
  'VEHICLE_NOT_AVAILABLE',
  'NO_DRIVER',
  'LICENCE_REQUIRED',
  'LICENCE_EXPIRED',
  'TOO_YOUNG',
  'BUNDLE_NOT_FOUND',
  'BUNDLE_INCOMPLETE',
  'PACKAGE_UNAVAILABLE',
  'COMMISSION_OVER_ADVANCE',
  'CHANGE_PENDING',
  'CHANGE_NOT_SUPPORTED',
  'INVOICE_NOT_READY',
] as const;

/** For a code no front end knows: a sentence chosen by HTTP status. */
export function byStatus(status: number): string {
  if (status === 0) return 'errors.NETWORK';
  if (status === 401) return 'errors.UNAUTHORIZED';
  if (status === 403) return 'errors.FORBIDDEN';
  if (status === 404) return 'errors.NOT_FOUND';
  if (status === 409) return 'errors.CONFLICT';
  if (status === 429) return 'errors.RATE_LIMITED';
  if (status >= 500) return 'errors.SERVER';
  if (status >= 400) return 'errors.VALIDATION';
  return 'common.errorBody';
}

/** COUPON_NOT_APPLICABLE says why in `details.reason`; each reason has its own text. */
export const COUPON_REASONS: Record<string, string> = {
  min_amount: 'coupon.reasons.minAmount',
  category: 'coupon.reasons.category',
  first_booking: 'coupon.reasons.firstBooking',
  zero: 'coupon.reasons.zero',
};

export type KnownError = (typeof KNOWN_ERRORS)[number];
export const isKnown = (code: string): code is KnownError => (KNOWN_ERRORS as readonly string[]).includes(code);

/** A number the message needs formatting as money or a date, rather than passed through. */
export interface ErrorChoice {
  key: string;
  vars: Record<string, unknown>;
  /** paise, to be shown as rupees */
  amountPaise?: number;
  /** an ISO timestamp, to be shown as a date and time */
  at?: string;
}

const num = (v: unknown, fallback: number) => (typeof v === 'number' ? v : fallback);

/** Everything about which sentence to use, for an error that is already known to be an API error. */
export function chooseError(code: string, status: number, d: Record<string, unknown> = {}): ErrorChoice {
  if (!isKnown(code)) return { key: byStatus(status), vars: {} };

  if (code === 'COUPON_NOT_APPLICABLE' && typeof d.reason === 'string' && d.reason in COUPON_REASONS) {
    return { key: COUPON_REASONS[d.reason], vars: {}, amountPaise: num(d.minAmountPaise, 0) };
  }
  // Rolling 24-hour limit: say exactly when the next code is allowed.
  if (code === 'OTP_LIMIT' && typeof d.retryAt === 'string') return { key: 'errors.OTP_LIMIT_UNTIL', vars: {}, at: d.retryAt };
  if (code === 'ACCOUNT_HAS_ACTIVE_BOOKINGS') return { key: 'errors.ACCOUNT_HAS_ACTIVE_BOOKINGS', vars: { count: num(d.bookings, 1) } };
  if (code === 'NOT_AVAILABLE' && typeof d.available === 'number') return { key: 'errors.NOT_AVAILABLE_COUNT', vars: { available: d.available } };
  if (code === 'TOO_YOUNG') return { key: 'errors.TOO_YOUNG', vars: { minAge: num(d.minAge, 21) } };
  if (code === 'QUANTITY_OUT_OF_RANGE') {
    const rangeKey = typeof d.max === 'number' ? 'errors.RANGE_BETWEEN' : 'errors.RANGE_AT_LEAST';
    return { key: 'errors.QUANTITY_OUT_OF_RANGE', vars: { rangeKey, min: num(d.min, 1), max: num(d.max, 0) } };
  }
  return {
    key: `errors.${code}`,
    vars: {
      max: num(d.max, 15),
      attemptsLeft: num(d.attemptsLeft, 0),
      // Retry-After, for 429.
      seconds: num(d.retryAfterSec, 30),
      count: num(d.attemptsLeft, 0),
    },
  };
}
