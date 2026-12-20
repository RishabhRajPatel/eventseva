// Phase H, Modules 2 and 7 — the platform's own numbers in the panel.
//
// The one job this file has beyond declaring shapes is **keeping the three bases apart in the
// words on the screen**. The API returns a `basis` map saying which reckoning each headline figure
// is on; the labels below say it in English, next to the number, so that nobody has to remember
// that "collected" and "booked" are different questions.

export type Basis = 'event-day' | 'cash' | 'event-day, delivered only' | 'event-day, confirmed and not yet delivered';

export interface RevenueMoney {
  grossBookingValuePaise: number;
  deliveredValuePaise: number;
  confirmedValuePaise: number;
  lostValuePaise: number;

  capturedPaise: number;
  advancesPaise: number;
  balancesPaise: number;
  depositsPaise: number;
  refundsPaise: number;
  netCollectedPaise: number;

  paidOutPaise: number;
  payableScheduledPaise: number;
  payableHeldPaise: number;
  duesDeductedPaise: number;

  commissionEarnedPaise: number;
  featuredPaise: number;
  couponDiscountPaise: number;
  recognisedIncomePaise: number;
  commissionExpectedPaise: number;
}

export interface RevenueBreakdown {
  id: number;
  name: string;
  slug?: string;
  bookings: number;
  grossPaise: number;
  commissionPaise: number;
  lost?: number;
  vendors?: number;
}

export interface Revenue {
  from: string;
  to: string;
  days: number;
  counts: {
    bookings: number;
    earningBookings: number;
    deliveredBookings: number;
    refunds: number;
    featuredPurchases: number;
    couponRedemptions: number;
  };
  money: RevenueMoney;
  daily: { day: string; grossPaise: number; commissionPaise: number; bookings: number; capturedPaise: number }[];
  monthly: { month: string; grossPaise: number; commissionPaise: number; bookings: number }[];
  byCategory: RevenueBreakdown[];
  byCity: RevenueBreakdown[];
  cancellations: {
    total: number;
    byCustomer: number;
    byVendor: number;
    rejected: number;
    expired: number;
    byCustomerPaise: number;
    byVendorPaise: number;
    refundedPaise: number;
    vendorFailureRate: number | null;
  };
  basis: Record<string, Basis>;
}

/** What each basis means, said once, where the number is. */
export const BASIS_NOTE: Record<Basis, string> = {
  'event-day': 'Counted on the day of the event, whenever the money moves.',
  cash: 'Counted on the day the money actually moved.',
  'event-day, delivered only': 'Counted on the event day, and only once the service has been delivered.',
  'event-day, confirmed and not yet delivered': 'A forecast: confirmed bookings that have not happened yet.',
};

export const HEADLINES = [
  {
    key: 'grossBookingValuePaise' as const,
    label: 'Gross booking value',
    hint: 'What customers agreed to pay vendors. Almost none of this is EventSeva’s — it is the size of the marketplace.',
  },
  {
    key: 'netCollectedPaise' as const,
    label: 'Collected, net of refunds',
    hint: 'Money that actually arrived, less money sent back, on the days each moved.',
  },
  {
    key: 'recognisedIncomePaise' as const,
    label: 'Platform income',
    hint: 'Commission on bookings that have happened, plus promotions sold, less the discounts EventSeva funded.',
  },
] as const;

// ---------------------------------------------------------------- vendor performance

export interface Metric {
  value: number | null;
  sample: number;
  min: number;
  enough: boolean;
}

export interface VendorScore {
  id: string;
  name: string;
  status: string;
  city: string | null;
  category: string | null;
  approvedAt: string | null;
  bookings: number;
  completed: number;
  accepted: number;
  rejected: number;
  expired: number;
  cancelledByVendor: number;
  grossPaise: number;
  cancellationRate: Metric;
  acceptanceRate: Metric;
  rating: Metric;
  reviewCount: number;
  responseMinutes: Metric;
  onTimeRate: Metric;
  disputeRate: Metric;
  repeatCustomerRate: Metric;
  note?: string;
}

export interface PerformancePage {
  items: VendorScore[];
  page: number;
  hasMore: boolean;
  from: string;
  to: string;
  minSample: Record<string, number>;
}

// ---------- ADM-13: one vendor's scorecard ----------

/**
 * `GET /v1/admin/performance/:vendorId` answers ONE OF TWO SHAPES, and they are not the same type.
 *
 * `PerformanceService.vendor` runs the list query filtered to one id and returns `items[0]` — a
 * full `VendorScore` — **or**, when that vendor had no bookings in the window, a much smaller
 * object: `{ id, from, to, minSample, bookings: 0, note }`. It carries no name, no city and none of
 * the metrics. Its own comment says why the fallback exists: *"Not '0% cancellations' — no
 * bookings at all. The difference is the whole point."*
 *
 * Note also that the FULL shape carries no `from`/`to`/`minSample`: on the list those live on the
 * page envelope, and `vendor()` returns the item alone. So the two shapes disagree in both
 * directions, and the screen has to know which one it is holding.
 */
export interface NoBookingsScore {
  id: string;
  from: string;
  to: string;
  minSample: Record<string, number>;
  bookings: 0;
  note: string;
}

export type VendorScoreDetail = VendorScore | NoBookingsScore;

/**
 * Which shape came back.
 *
 * Discriminated on `name`, which only the full scorecard has. NOT on `note` — `VendorScore`
 * declares `note?` too, so it cannot tell them apart; and not on `bookings === 0`, because that is
 * the very confusion the fallback exists to prevent.
 */
export const hasScore = (d: VendorScoreDetail): d is VendorScore => 'name' in d;

export const performancePath = (vendorId: string) => `/v1/admin/performance/${vendorId}`;

/** The range travels with the drilldown so it answers for the window the row was read in. */
export function scoreQuery(from: string, to: string): Record<string, string> {
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/**
 * `:vendorId` goes through `ParseUUIDPipe`, so anything that is not a UUID is a 400 from the
 * server rather than a 404. Checked here only to avoid sending a request that cannot succeed.
 */
export const isVendorId = (id: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);

/**
 * Every formula, in the words the server uses, so the panel can explain a number instead of just
 * printing one.
 */
export const METRICS = [
  { key: 'acceptanceRate' as const, label: 'Accepted', kind: 'percent' as const, good: 'high' as const,
    formula: 'Accepted ÷ (accepted + declined + never answered)' },
  { key: 'cancellationRate' as const, label: 'Cancelled by vendor', kind: 'percent' as const, good: 'low' as const,
    formula: 'Cancelled by vendor ÷ (confirmed + completed + cancelled by vendor)' },
  { key: 'rating' as const, label: 'Rating', kind: 'rating' as const, good: 'high' as const,
    formula: 'Mean of visible reviews on bookings in this window' },
  { key: 'responseMinutes' as const, label: 'Answers in', kind: 'minutes' as const, good: 'low' as const,
    formula: 'Median minutes from the request reaching the vendor to the vendor answering' },
  { key: 'onTimeRate' as const, label: 'On time', kind: 'percent' as const, good: 'high' as const,
    formula: 'Deliveries finished by the promised window ÷ deliveries finished' },
  { key: 'disputeRate' as const, label: 'Disputes', kind: 'percent' as const, good: 'low' as const,
    formula: 'Dispute cases about this vendor ÷ confirmed and completed bookings' },
  { key: 'repeatCustomerRate' as const, label: 'Came back', kind: 'percent' as const, good: 'high' as const,
    formula: 'Customers who booked more than once ÷ customers who booked' },
];

/**
 * How a metric reads.
 *
 * **`null` is never rendered as zero.** A vendor with three bookings has no cancellation rate, and
 * showing "0%" would be a claim nobody made — the worst kind of wrong number, because it looks
 * like a measurement. The sample count comes with it so the reader knows how far off a real figure
 * is, rather than just being told to come back later.
 */
export function metricText(m: Metric | undefined, kind: 'percent' | 'rating' | 'minutes'): { text: string; dim: boolean; title: string } {
  if (!m) return { text: '—', dim: true, title: 'Not measured.' };
  if (!m.enough) {
    return {
      text: '—',
      dim: true,
      title: `Not enough yet: ${m.sample} of the ${m.min} needed. A new vendor is not marked down for having no history.`,
    };
  }
  const v = m.value ?? 0;
  const text =
    kind === 'percent' ? `${Math.round(v * 100)}%`
    : kind === 'rating' ? v.toFixed(1)
    : v >= 60 ? `${Math.round(v / 60)} h`
    : `${Math.round(v)} min`;
  return { text, dim: false, title: `From ${m.sample} observation${m.sample === 1 ? '' : 's'}.` };
}
