// Response shapes of the EventSeva API (apps/backend). Money is always paise; days are
// 'YYYY-MM-DD' strings (India dates); timestamps are ISO strings.
import type { AppName, BookingStatus, Language, VendorStatus } from '@eventseva/core';

export type { AppName, BookingStatus, Language, VendorStatus };

export type Slot = 'full' | 'day' | 'night';
export type PricingUnit =
  | 'per_event'
  | 'per_day'
  | 'per_shift'
  | 'per_plate'
  | 'per_hour'
  | 'per_km'
  | 'per_room_night'
  | 'per_person'
  | 'package';
export type EventType =
  | 'wedding'
  | 'engagement'
  | 'haldi'
  | 'mehendi'
  | 'birthday'
  | 'anniversary'
  | 'puja'
  | 'griha_pravesh'
  | 'naamkaran'
  | 'corporate'
  | 'party'
  | 'other';

export const SLOTS: Slot[] = ['full', 'day', 'night'];
export const EVENT_TYPES: EventType[] = [
  'wedding', 'engagement', 'haldi', 'mehendi', 'birthday', 'anniversary', 'puja', 'griha_pravesh', 'naamkaran', 'corporate', 'party', 'other',
];
/** Units where the customer enters a count (plates, hours …). */
export const COUNTED_UNITS: PricingUnit[] = ['per_plate', 'per_person', 'per_hour', 'per_day', 'per_km', 'per_room_night'];

export interface Paged<T> {
  items: T[];
  page: number;
  hasMore: boolean;
}

// ---- auth & profile ----

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  accessExpiresInSec: number;
}

export interface Me {
  id: string;
  phone: string;
  name: string | null;
  language: Language;
  cityId: number | null;
}

export interface LoginResult extends TokenPair {
  isNewUser: boolean;
  user: Omit<Me, 'cityId'>;
  vendor: { id: string; status: VendorStatus } | null;
}

export interface City {
  id: number;
  name: string;
  state: string;
}

export interface Category {
  id: number;
  slug: string;
  name: string;
  icon: string;
  defaultUnit: PricingUnit;
}

// ---- vendors ----

export interface MediaRef {
  publicId: string;
  width: number;
  height: number;
  blurhash: string | null;
}

export interface Media extends MediaRef {
  id: string;
  type: 'photo' | 'video';
  durationSec: number | null;
  isCover: boolean;
  coverCrop: unknown;
  sortOrder: number;
  /** Owner / admin views only. */
  status?: 'pending' | 'approved' | 'rejected';
  rejectReason?: string | null;
}

export interface VendorCard {
  id: string;
  businessName: string;
  area: string | null;
  category: { slug: string; name: string; icon: string };
  ratingAvg: number;
  ratingCount: number;
  isFeatured: boolean;
  startingPricePaise: number | null;
  cover: MediaRef | null;
  /** Only when the search had the venue's lat/lng: estimated road km (nearest 0.5), or null. */
  distanceKm?: number | null;
  serviceRadiusKm?: number | null;
  /** The opening of the vendor's own description, for lists that have room for a line of it. */
  about?: string | null;
}

/** How a vendor list may be ordered. The same words as the app's sort sheet. */
export type VendorSort = 'recommended' | 'rating' | 'priceLow' | 'name' | 'nearest';

/**
 * What the current filters match, counted over the whole result rather than the page on screen —
 * so a number beside a filter is the number of vendors ticking it would really show.
 */
export interface VendorFacets {
  total: number;
  /** An area's count ignores the area filter itself, the way a facet count must. */
  areas: { area: string; count: number }[];
}

export interface LatLng {
  lat: number;
  lng: number;
}

/** Estimated trip from the vendor to the venue. */
export interface Travel {
  roadKm: number;
  minutes: number;
  serviceRadiusKm: number | null;
  outsideServiceArea: boolean;
}

export interface Service {
  id: string;
  title: string;
  description: string | null;
  pricePaise: number;
  unit: PricingUnit;
  minGuests: number | null;
  maxGuests: number | null;
  isActive: boolean;
  /** The vendor accepts cash: customers may pay the whole booking in person. */
  cashAllowed?: boolean;
}

export interface Package {
  id: string;
  title: string;
  items: string[];
  pricePaise: number;
  isActive: boolean;
  cashAllowed?: boolean;
}

export interface VendorDetail {
  id: string;
  businessName: string;
  /** bookingType: how the category is booked (slot, rental, transport, staffing …). */
  category: { id: number; slug: string; name: string; icon: string; bookingType: BookingType };
  city: { id: number; name: string };
  area: string | null;
  /** null for the public. */
  address: string | null;
  /** null for the public (customers only see distances). */
  location: LatLng | null;
  /** How far the vendor usually travels, in km. */
  serviceRadiusKm: number | null;
  about: string | null;
  rating: { avg: number; count: number };
  services: Service[];
  packages: Package[];
  /** Items on rent (tent, furniture, utensils …): when > 0 the vendor page offers "Rent items". */
  rentalItemCount: number;
  /** Services booked by time / quantity (cars, staff, catering …): when > 0 the vendor page offers "Book". */
  engineServiceCount: number;
  media: Media[];
  /** Owner and admin views only. */
  status?: VendorStatus;
  rejectReason?: string | null;
  approvedAt?: string | null;
  createdAt?: string;
  /** Owner and admin views: end of the current featured period, or null. */
  featuredUntil?: string | null;
  /** Owner and admin views: GST number, needed before charging GST. */
  gstin?: string | null;
}

/** GET /v1/partner/vendor */
export interface OwnVendor extends VendorDetail {
  status: VendorStatus;
  missingForReview: Array<'area' | 'about' | 'services_or_packages' | 'photos'>;
}

export interface Review {
  id: string;
  rating: number;
  comment: string | null;
  vendorReply: string | null;
  createdAt: string;
  customerName: string;
  eventType?: EventType;
  day?: string;
}

// ---- uploads (Cloudinary signed upload) ----

export type UploadKind = 'photo' | 'video' | 'document';

/** POST /v1/partner/uploads/sign — send `params` exactly as given, plus file, api_key and signature. */
export interface UploadSignature {
  uploadUrl: string;
  cloudName: string;
  apiKey: string;
  params: Record<string, string | number>;
  signature: string;
  maxBytes: number;
}

/** The parts of Cloudinary's upload response the API needs. */
export interface CloudinaryUploadResult {
  public_id: string;
  version: number;
  signature: string;
  width?: number;
  height?: number;
  bytes: number;
  etag: string;
  format: string;
  duration?: number;
}

export type DocType = 'aadhaar' | 'pan' | 'gst' | 'shop_photo';

export interface VendorDocument {
  id: string;
  docType: DocType;
  last4: string | null;
  status: 'pending' | 'approved' | 'rejected';
  rejectReason: string | null;
  createdAt: string;
  /** Admin (verifier) only: a link that works for 10 minutes. */
  viewUrl?: string | null;
}

// ---- events & bookings ----

export interface EventSummary {
  id: string;
  title: string;
  eventType: EventType;
  eventDate: string;
  cityId: number;
  venueAddress: string | null;
  venueLandmark: string | null;
  venueLocation: LatLng | null;
  guestCount: number | null;
  budgetPaise: number | null;
  createdAt: string;
  confirmedCount?: number;
  pendingCount?: number;
  committedPaise?: number;
}

/** slot: the classic day + slot booking; the rest come from the booking engine with exact times. */
export type BookingType = 'slot' | 'time_window' | 'rental' | 'per_person' | 'staffing' | 'appointment' | 'transport' | 'quote';

/**
 * Where a booking is, for the status chip. Rentals add their delivery steps:
 * pending_confirmation → awaiting_payment → confirmed → preparing → dispatched → delivered →
 * return_pending → returned_verified → completed.
 */
export type PayMode = 'online' | 'cash';

export type CashKind = 'advance' | 'balance' | 'deposit' | 'deposit_return' | 'refund';

/** GET /v1/bookings/:id/cash and /v1/partner/bookings/:id/cash */
export interface CashSummary {
  payMode: PayMode;
  amountPaise: number;
  depositPaise: number;
  /** Advance and balance taken, minus refunds given back. */
  receivedPaise: number;
  /** Deposit taken minus deposit given back. */
  depositHeldPaise: number;
  receipts: { id: string; kind: CashKind; amountPaise: number; note: string | null; createdAt: string }[];
}

/** GET /v1/partner/commission-dues: EventSeva's commission on the vendor's cash bookings. */
export interface CommissionDues {
  openPaise: number;
  limitPaise: number;
  items: { id: string; bookingId: string; amountPaise: number; remainingPaise: number; status: 'open' | 'settled' | 'waived'; reference: string | null; createdAt: string; settledAt: string | null }[];
}

export type BookingState =
  | 'draft'
  | 'pending_vendor'
  | 'awaiting_payment'
  | 'confirmed'
  | 'in_progress'
  | 'return_pending'
  | 'completed'
  | 'cancelled'
  | 'expired'
  | 'disputed';

export type BookingStage =
  | 'pending_confirmation'
  | 'awaiting_payment'
  | 'confirmed'
  | 'preparing'
  | 'assigned'
  | 'ready'
  | 'dispatched'
  | 'delivered'
  | 'in_progress'
  | 'return_pending'
  | 'returned_verified'
  | 'completed'
  | 'cancelled'
  | 'rejected'
  | 'expired';

export interface Booking {
  id: string;
  status: BookingStatus;
  bookingType: BookingType;
  stage: BookingStage;
  /** Lifecycle state kept by the database state machine (see docs/BOOKING_ENGINE.md). */
  state?: BookingState;
  /** online (Razorpay), or cash: the whole booking is paid to the vendor in person. */
  payMode?: PayMode;
  /** Customer view: the cart checkout it was booked in, if any (its accepted bookings can be paid together). */
  /** The rate plan booked, when the service had several. */
  plan?: { id: string; name: Bilingual } | null;
  checkoutId?: string | null;
  /** Engine bookings: exact start and end (ISO); null for slot bookings. */
  startsAt: string | null;
  endsAt: string | null;
  day: string;
  slot: Slot;
  item: { type: 'service' | 'package'; id: string; title: string; unit: PricingUnit };
  quantity: number;
  note: string | null;
  event: {
    id: string;
    title: string;
    eventType: EventType;
    guestCount: number | null;
    /** Partner app: null until the booking is confirmed (same for the landmark and the pin). */
    venueAddress: string | null;
    venueLandmark: string | null;
    venueLocation: LatLng | null;
  };
  /** Estimated trip from the vendor to the venue; null until both pins are known. */
  travel: Travel | null;
  /** Partner app, once paid: Google Maps directions to the venue. */
  directionsUrl: string | null;
  /** 'HH:MM' India time the vendor should arrive by. */
  arriveBy: string | null;
  /** Event-day updates from the vendor. */
  progress: { status: 'on_the_way' | 'reached'; at: string; etaAt: string | null } | null;
  /** Chat between this customer and vendor, if one exists. */
  conversationId: string | null;
  amountPaise: number;
  advancePaise: number;
  balancePaise: number;
  refundPaise: number;
  taxPaise: number;
  /** Refundable security deposit (rentals, self-drive), paid apart from the price. */
  depositPaise: number;
  depositSettledAt: string | null;
  /** Engine bookings: the customer's answers (menu, occasion, requirements …). */
  answers?: Record<string, unknown> | null;
  /** Labels of the category's questions, to show `answers` in the app language. */
  questions?: { key: string; label: Bilingual; options?: { value: string; label: Bilingual }[] }[];
  /** Extras asked for; ones needing approval wait for the vendor's answer when accepting. */
  addons?: { addonId: string; name: string; pricePaise: number; status: 'included' | 'pending_approval' | 'approved' | 'declined'; note: string | null }[];
  /** Car bookings, once the vendor may see the venue. */
  route?: { pickup: { address: string }; destination: { address: string } } | null;
  /** Coupon discount (paid by EventSeva): lowers what is paid in the app. */
  discountPaise: number;
  /** Customer app only: the applied coupon code, or null. */
  couponCode: string | null;
  /** What the customer pays in the app now: advancePaise − discountPaise. */
  payNowPaise: number;
  /** Partner app only. */
  commissionPaise?: number;
  /** Partner app only: taken off the payout by an admin refund. */
  payoutDeductionPaise?: number;
  payoutPaise?: number;
  respondBy: string | null;
  payBy: string | null;
  cancelReason: string | null;
  /** phone is null until the advance is paid. */
  vendor: { id: string; businessName: string; categorySlug: string; categoryIcon: string; phone: string | null };
  /** Whether the customer already reviewed this (completed) booking. */
  reviewed: boolean;
  customer?: { name: string | null; phone: string | null };
  createdAt: string;
}

export interface PaymentOrder {
  orderId: string;
  amountPaise: number;
  currency: 'INR';
  /** Razorpay public key for the checkout. */
  keyId: string;
}

export interface CalendarEntry {
  day: string;
  slot: Slot;
  status: 'booked' | 'blocked';
  bookingId: string | null;
}

// ---- chat, notifications ----

export interface Conversation {
  id: string;
  lastMessageAt: string | null;
  vendorId: string;
  vendorName: string;
  customerName: string;
  lastMessage: string | null;
  lastKind: 'text' | 'booking' | null;
  lastData: BookingEventData | null;
  unreadCount: number;
  hasBooking: boolean;
}

export type BookingEventName =
  | 'requested'
  | 'accepted'
  | 'confirmed'
  | 'rejected'
  | 'cancelled_by_customer'
  | 'cancelled_by_vendor'
  | 'expired'
  | 'on_the_way'
  | 'reached'
  | 'venue_updated'
  | 'dispatched'
  | 'delivered'
  | 'returned'
  | 'return_verified';

/** `data` of a `kind: 'booking'` chat line. */
export interface BookingEventData {
  event: BookingEventName;
  bookingId: string;
  item?: string;
  day?: string;
  slot?: Slot;
  reason?: string;
  refundPaise?: number;
  minutes?: number | null;
  etaAt?: string | null;
  payBy?: string;
  why?: 'no_reply' | 'not_paid';
}

export interface Message {
  id: number;
  /** null for system lines (e.g. an expiry). */
  senderId: string | null;
  body: string;
  /** 'booking' = an automatic booking update; show it centred, translated from `data`. */
  kind: 'text' | 'booking';
  data: BookingEventData | null;
  readAt: string | null;
  createdAt: string;
  mine: boolean;
}

export interface AppNotification {
  id: number;
  kind: string;
  title: string;
  body: string;
  data: { bookingId?: string; conversationId?: string; vendorId?: string; eventId?: string; [k: string]: unknown };
  readAt: string | null;
  createdAt: string;
}

export interface Complaint {
  id: string;
  bookingId: string | null;
  subject: string;
  details: string;
  status: 'open' | 'in_progress' | 'resolved';
  resolution: string | null;
  createdAt: string;
}

// ---- partner home ----

export interface PartnerDashboard {
  month: string;
  status: VendorStatus;
  ratingAvg: number;
  ratingCount: number;
  newRequests: number;
  awaitingPayment: number;
  /** Rentals and vehicles past their return time that the vendor has not closed. */
  overdueReturns: number;
  monthBookings: number;
  monthEarningsPaise: number;
  pendingPayoutPaise: number;
  unreadChats: number;
  upcoming: Array<{ id: string; day: string; slot: Slot; status: BookingStatus; eventTitle: string; itemTitle: string }>;
}

export interface Earnings {
  month: string;
  bookings: number;
  grossPaise: number;
  commissionPaise: number;
  payoutPaise: number;
  /** The rest of the price, which the customer pays the vendor directly after the event. */
  collectAtEventPaise: number;
  payouts: Array<{
    id: string;
    amountPaise: number;
    status: 'scheduled' | 'processing' | 'paid' | 'failed' | 'held';
    releaseAfter: string;
    bookingId: string;
    day: string;
    eventTitle: string;
    eventType: EventType;
  }>;
}

/**
 * A vendor's own numbers over a date range (`GET /v1/partner/analytics`).
 *
 * Everything is keyed on the day the thing happened — the profile was opened, the enquiry arrived,
 * the booking was made — which is why the money here is not `Earnings`. That report keys off the
 * event day, because that is when a payout falls due; `moneyBasis` says which one this is.
 */
export interface VendorAnalytics {
  from: string;
  to: string;
  days: number;
  views: {
    /** Times the profile was opened. */
    views: number;
    /**
     * People, counted once a day: somebody who came back on Tuesday is two. They cannot be joined
     * up, because the hash standing in for a viewer is salted with the date on purpose.
     */
    viewerDays: number;
  };
  /** Conversations a customer opened, dated by their first message. */
  enquiries: number;
  bookings: { made: number; requested: number; accepted: number; confirmed: number; completed: number; cancelled: number };
  /** `booked`: the money is for the bookings *made* in this window, not the payouts due in it. */
  moneyBasis: 'booked';
  grossPaise: number;
  payoutPaise: number;
  /** Each step as a share of the one before it; `null` when there is nothing to divide by. */
  funnel: { viewerDays: number; enquiries: number; bookings: number; enquiryPercent: number | null; bookingPercent: number | null };
  daily: Array<{ day: string; viewers: number; views: number; enquiries: number; bookings: number }>;
  topServices: Array<{ id: string; title: string; bookings: number; payoutPaise: number }>;
}

// ---- vendor bank account (payouts) ----

/** GET/PUT /v1/partner/bank-account → { account }. Only the last 4 digits ever come back. */
export interface BankAccount {
  holderName: string;
  accountLast4: string;
  ifsc: string;
  upiId: string | null;
  status: 'pending' | 'verified' | 'rejected';
  rejectReason: string | null;
  updatedAt: string;
}

// ---- offers and coupons ----

/** One service inside an EventSeva package (not a vendor's own `Package`, which is a price list). */
export interface CuratedPackageService {
  serviceId: string;
  title: string;
  /** Needed to open this service's booking screen: a package may span vendors. */
  vendorId: string;
  vendorName: string;
  pricePaise: number;
  unit: PricingUnit;
  /** Required: leaving it out is refused at checkout. */
  mandatory: boolean;
}

/**
 * GET /v1/packages: an EventSeva package, which may span several vendors. Booking one sends every
 * service as a checkout line with this package's id, and makes all the bookings or none.
 */
export interface CuratedPackage {
  id: string;
  /** In the request language. */
  name: string;
  description: string | null;
  eventType: EventType;
  discountPercent: number;
  services: CuratedPackageService[];
  /** False when one of the services is switched off or its vendor is not approved — do not offer it. */
  available: boolean;
}

/** GET /v1/offers: public coupons for the home banner and the payment screen. */
export interface Offer {
  code: string;
  title: string;
  /** "10% off, up to ₹500", in the request language. */
  summary: string;
  discountType: 'percent' | 'flat';
  /** Percent, or paise for flat. */
  discountValue: number;
  maxDiscountPaise: number | null;
  minAmountPaise: number;
  firstBookingOnly: boolean;
  validUntil: string | null;
  category: { slug: string; icon: string; name: string } | null;
}

// ---- featured listings (Partner app) ----

export interface FeaturedPlan {
  id: number;
  name: string;
  days: number;
  pricePaise: number;
}

export interface FeaturedPurchase {
  id: string;
  days: number;
  amountPaise: number;
  /** 'granted' = free days from EventSeva. */
  status: 'paid' | 'granted';
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
}

/** GET /v1/partner/featured */
export interface FeaturedOverview {
  /** null when not featured right now. */
  featuredUntil: string | null;
  /** Only live (approved) vendors can buy. */
  canBuy: boolean;
  plans: FeaturedPlan[];
  history: FeaturedPurchase[];
}

/** POST /v1/partner/featured/plans/:planId/order */
export interface FeaturedOrder extends PaymentOrder {
  purchaseId: string;
}

// ---- errors ----

/** Every API error: { error: { code, message, ...details } }. */
export interface ApiErrorBody {
  error: { code: string; message: string; [detail: string]: unknown };
}

// ---- rentals: vendor stock, customer catalogue, delivery and return ----

export type ItemQuality = 'basic' | 'standard' | 'premium' | 'custom';
export type ItemCondition = 'new' | 'good' | 'used' | 'needs_repair';
export type RentPer = 'booking' | 'day' | 'hour';

export interface ItemCategory {
  id: string;
  /** Default categories have a key (tent_decor, furniture, cooking, dining, serving, equipment); the vendor's own have null. */
  key: string | null;
  nameEn: string;
  nameHi: string;
  examplesEn?: string | null;
  examplesHi?: string | null;
  isCustom: boolean;
  itemCount: number;
}

export interface ItemPhoto {
  id: string;
  publicId: string;
  width: number;
  height: number;
  blurhash: string | null;
  status: 'pending' | 'approved' | 'rejected';
}

/** A rental item as its vendor sees it (GET /v1/partner/inventory). */
export interface InventoryItem {
  id: string;
  name: string;
  description: string | null;
  categoryId: string;
  categoryName: string | null;
  categoryNameHi: string | null;
  /** piece, set, pair, dozen or the vendor's own word. */
  unit: string;
  rentPaise: number;
  rentPer: RentPer;
  totalQty: number;
  /** Out of use, the two buckets added up: `damagedQty + maintenanceQty`. Never bookable. */
  repairQty: number;
  /** Broken: waiting to be repaired or written off. */
  damagedQty: number;
  /** Out for cleaning or servicing, and expected back. */
  maintenanceQty: number;
  depositPaise: number;
  damagePaise: number;
  missingPaise: number;
  minQty: number;
  maxQty: number | null;
  minDays: number;
  maxDays: number | null;
  quality: ItemQuality;
  qualityLabel: string | null;
  condition: ItemCondition;
  attributes: Record<string, string | number | boolean>;
  isActive: boolean;
  updatedAt: string;
  photos: ItemPhoto[];
  /**
   * Free at the moment asked about — `total − damaged − maintenance − booked − out`, floored at 0.
   * Without an `on` parameter that moment is now, so a booking ten days away does not reduce it.
   */
  availableNow: number;
  /** Reserved for a booking covering that moment, still in the yard. */
  bookedQty: number;
  /** Dispatched to a customer and not yet checked back in: gone from the yard. */
  outQty: number;
  /** List only: open bookings that include this item. */
  openBookings?: number;
}

/** What `POST /v1/partner/inventory/:id/stock` can be asked to do. */
export type StockAction = 'add' | 'remove' | 'damage' | 'repair' | 'maintenance' | 'service' | 'write_off' | 'adjust';

/** Every kind of row the stock history can show, physical movements and bookings alike. */
export type MovementKind =
  | 'initial' | 'added' | 'removed' | 'adjusted'
  | 'damaged' | 'repaired' | 'maintenance' | 'serviced'
  | 'written_off' | 'missing' | 'dispatch' | 'return'
  | 'reserved' | 'blocked' | 'released' | 'hold_expired';

/** One item's five numbers, as the dashboard lists them. */
export interface StockLine {
  id: string;
  name: string;
  unit: string;
  totalQty: number;
  availableNow: number;
  bookedQty: number;
  outQty: number;
  damagedQty: number;
  maintenanceQty: number;
}

export interface StockSummary {
  /** The moment the five numbers describe; they are only ever true of one. */
  asOf: string;
  totals: {
    items: number;
    totalQty: number;
    availableQty: number;
    bookedQty: number;
    outQty: number;
    damagedQty: number;
    maintenanceQty: number;
    /** Total less damaged and maintenance: what could earn at all. */
    usableQty: number;
    /** Committed at the busiest moment still to come, summed over every item. */
    peakAheadQty: number;
    utilisationPercent: number;
    peakAheadPercent: number;
  };
  /** Nothing free enough to take even the smallest order this item sells in. */
  lowStock: (StockLine & { minQty: number })[];
  attention: (StockLine & { condition: ItemCondition })[];
  /** Should always be empty; listed rather than hidden by the floor on `availableNow`. */
  oversold: (StockLine & { shortBy: number })[];
  /** Promised for later, which the five "as of now" numbers say nothing about. */
  committedAhead: (StockLine & { peakCommitted: number; spareAtPeak: number })[];
  recent: (StockMovement & { itemId: string; itemName: string })[];
}

export interface StockUtilisation {
  lookaheadDays: number;
  usableQty: number;
  peakCommitted: number;
  spareAtPeak: number;
  peakPercent: number;
  upcomingBookings: number;
  upcomingUnits: number;
}

export interface InventoryInput {
  name?: string;
  description?: string | null;
  categoryId?: string;
  unit?: string;
  rentPaise?: number;
  rentPer?: RentPer;
  totalQty?: number;
  /** The old single "in repair" box; it means `damagedQty`. Sending both is refused. */
  repairQty?: number;
  damagedQty?: number;
  maintenanceQty?: number;
  depositPaise?: number;
  damagePaise?: number;
  missingPaise?: number;
  minQty?: number;
  maxQty?: number | null;
  minDays?: number;
  maxDays?: number | null;
  quality?: ItemQuality;
  qualityLabel?: string | null;
  condition?: ItemCondition;
  isActive?: boolean;
}

export interface StockMovement {
  id: string;
  kind: MovementKind;
  qty: number;
  /**
   * Which number moved, and what it was and became. Null on a reservation (the booking engine's
   * holds move no bucket) and on rows written before 2026-11-20, which do not know their own before.
   */
  bucket: 'total' | 'damaged' | 'maintenance' | null;
  prevQty: number | null;
  newQty: number | null;
  note: string | null;
  bookingId: string | null;
  actorId: string | null;
  at: string;
}

/** A page of stock history, newest first; `nextCursor` is null on the last one. */
export interface StockHistory {
  items: StockMovement[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface StockBlock {
  id: string;
  qty: number;
  from: string;
  until: string;
  note: string;
}

export interface RentalSettings {
  serviceId: string | null;
  deliveryFeePaise: number;
  travelFreeKm: number | null;
  travelPerKmPaise: number | null;
  minOrderPaise: number | null;
  taxPercent: number;
  leadTimeHours: number | null;
  setupMin: number;
  dismantleMin: number;
  bufferAfterMin: number;
  approval: 'vendor' | 'auto';
  instructions: string | null;
  cashAllowed?: boolean;
  adjustments?: PriceAdjustment[];
  workingDays?: number[] | null;
  blockedDates?: string[];
  maxAdvanceDays?: number | null;
  maxPerDay?: number | null;
  breaks?: { from: string; to: string }[];
}

/** GET /v1/vendors/:id/rentals: what a customer can rent. */
export interface RentalCatalogue {
  serviceId: string | null;
  settings: Pick<RentalSettings, 'deliveryFeePaise' | 'travelFreeKm' | 'travelPerKmPaise' | 'minOrderPaise' | 'taxPercent' | 'leadTimeHours' | 'approval' | 'instructions' | 'cashAllowed'>;
  categories: { id: string; nameEn: string; nameHi: string; itemCount: number }[];
  // A customer is told what is bookable and nothing about why the rest is not: the three out-of-use
  // numbers and the yard's own arithmetic stay on the vendor's side of the wire.
  items: Array<
    Omit<InventoryItem, 'repairQty' | 'damagedQty' | 'maintenanceQty' | 'totalQty' | 'availableNow' | 'bookedQty' | 'outQty' | 'openBookings'>
    & { stock: number; available: number | null }
  >;
}

export interface QuoteLine {
  code: string;
  label: string;
  qty: number;
  unitPaise: number;
  amountPaise: number;
  kind: 'base' | 'extra' | 'addon' | 'fee' | 'tax' | 'deposit';
}

/** POST /v1/quotes */
export interface Quote {
  lines: QuoteLine[];
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  advancePaise: number;
  balancePaise: number;
  depositPaise: number;
  priceKind: 'confirmed' | 'indicative';
  startsAt: string;
  endsAt: string;
  returnDueAt: string | null;
  approval: 'vendor' | 'auto';
  cancellation: { customer: { minDays: number; percent: number }[]; vendorPercent: number };
  notes: string[];
}

export interface RentalLine {
  id: string;
  itemId: string;
  /** Name, unit, quality and prices as booked; listing edits never change it. */
  item: { name: string; unit: string; category: string | null; quality: ItemQuality; qualityLabel: string | null; condition: ItemCondition; rentPaise: number; rentPer: RentPer };
  qty: number;
  unitPaise: number;
  amountPaise: number;
  depositPaise: number;
  damagePaise: number;
  missingPaise: number;
  loadedQty: number;
  dispatchedQty: number;
  deliveredQty: number;
  returnedQty: number;
  damagedQty: number;
  missingQty: number;
  note: string | null;
  verifiedAt: string | null;
}

export interface RentalCharge {
  id: string;
  kind: 'damage' | 'missing' | string;
  description: string;
  amountPaise: number;
  status: 'proposed' | 'accepted' | 'disputed' | 'waived' | 'resolved';
  fromDeposit: boolean;
  decisionNote: string | null;
  createdAt: string;
  /** Unanswered charges count as accepted after this. */
  replyBy: string;
}

/** GET /v1/bookings/:id/rental and /v1/partner/bookings/:id/rental */
export interface RentalView {
  fulfilment: 'scheduled' | 'preparing' | 'dispatched' | 'delivered' | 'return_pending' | 'closed';
  startsAt: string;
  endsAt: string;
  returnDueAt: string | null;
  lines: RentalLine[];
  steps: { phase: 'dispatch' | 'delivery' | 'return'; notes: string | null; photoIds: string[]; recordedAt: string }[];
  charges: RentalCharge[];
  deposit: { requiredPaise: number; paidPaise: number; keptPaise: number; settledAt: string | null };
  balancePaidPaise: number;
  /** Agreed charges the online deposit did not cover: added to the balance. */
  dueToVendorPaise: number;
  /** What "Pay balance" charges now: the rest of the price plus charges beyond the deposit. */
  balanceDuePaise: number;
}

// ---- booking engine: vendor services, resources, extras, trips, changes, checkout ----

export type Bilingual = { en: string; hi: string };
export type PricingModel = 'fixed' | 'hourly' | 'daily' | 'per_unit' | 'per_person' | 'per_trip' | 'quote';

/** A field a vendor fills (attributes) or a customer answers (questions). */
export interface FieldDef {
  key: string;
  label: Bilingual;
  /** text: one line; longtext: a paragraph; date: YYYY-MM-DD; time: HH:MM (India time). */
  type: 'text' | 'longtext' | 'number' | 'boolean' | 'select' | 'multiselect' | 'date' | 'time' | 'photo';
  /** A line shown under the question. */
  help?: Bilingual;
  /** Asked only when the answer to an earlier question is one of `values`. */
  showIf?: { key: string; values: (string | boolean)[] };
  required?: boolean;
  options?: { value: string; label: Bilingual; pricePaise?: number; perPerson?: boolean }[];
  min?: number;
  max?: number;
  unit?: string;
  maxLength?: number;
}

export interface EnginePricing {
  model: PricingModel;
  ratePaise: number;
  minChargePaise?: number;
  includedHours?: number;
  includedKm?: number;
  overtimeHourPaise?: number;
  extraKmPaise?: number;
  driverDayPaise?: number;
  dayRatePaise?: number;
  travelFreeKm?: number;
  travelPerKmPaise?: number;
  earlyMorningPaise?: number;
  taxPercent?: 0 | 5 | 12 | 18 | 28;
  /** Price rules (weekend, peak dates, event types), applied in order to the service's own price. */
  adjustments?: PriceAdjustment[];
}

/** A price rule: applies when every condition it sets holds; percent (negative = discount) and / or a flat amount. */
export interface PriceAdjustment {
  label: Bilingual;
  /** India weekdays, 0 = Sunday. */
  days?: number[];
  from?: string;
  until?: string;
  eventTypes?: EventType[];
  percent?: number;
  amountPaise?: number;
}

/** One way to book a service (per hour, full night, outstation …) with its own price and rule overrides. */
export interface RatePlan {
  id: string;
  name: Bilingual;
  description?: Bilingual;
  pricing: EnginePricing;
  rules?: EngineRules;
}

/** Rules a vendor may set on a service (the category sets the rest). */
export interface EngineRules {
  minDurationMin?: number;
  maxDurationMin?: number;
  minQty?: number;
  maxQty?: number;
  workingHours?: { from: string; to: string };
  leadTimeHours?: number;
  setupMin?: number;
  dismantleMin?: number;
  bufferAfterMin?: number;
  approval?: 'vendor' | 'auto';
  capacity?: number;
  perPersonMin?: number;
  minAge?: number;
  instructions?: string;
  deposit?: { fixedPaise?: number; percent?: number };
  /** India weekdays the service works (0 = Sunday); unset: every day. */
  workingDays?: number[];
  /** Dates not offered (YYYY-MM-DD). */
  blockedDates?: string[];
  maxAdvanceDays?: number;
  maxPerDay?: number;
  /** Daily breaks, India time. */
  breaks?: { from: string; to: string }[];
  /** Team services: bookings that may run at the same time (several teams). */
  maxConcurrent?: number;
}

export type ResourceKind = 'vehicle' | 'driver' | 'staff' | 'artist' | 'venue' | 'equipment';

/** GET /v1/partner/service-setup */
export interface ServiceSetup {
  bookingType: BookingType;
  pricingModels: PricingModel[];
  attributes: FieldDef[];
  questions: FieldDef[];
  resourceKind: ResourceKind | 'crew' | null;
  staffKind: string | null;
  defaultRules: EngineRules;
  vendorRuleKeys: (keyof EngineRules)[];
  resourceFields: Record<ResourceKind, FieldDef[]>;
}

/** A vendor's own service booked by time / quantity (GET /v1/partner/engine-services). */
export interface EngineService {
  id: string;
  title: string;
  description: string | null;
  bookingType: BookingType;
  pricing: EnginePricing;
  rules: EngineRules;
  attributes: Record<string, unknown>;
  resourceId: string | null;
  minGuests: number | null;
  maxGuests: number | null;
  isActive: boolean;
  cashAllowed?: boolean;
  /** The vendor's own questions, asked after the category's. */
  questions?: FieldDef[];
  /** Event types served; empty: every event. */
  eventTypes?: EventType[];
  /** Ways to book with their own prices; empty: `pricing`. */
  plans?: RatePlan[];
  /** Goes up with each change to price, rules, questions, plans or event types. */
  configVersion?: number;
  /** Set when EventSeva took the service off the app; the vendor cannot change it until support puts it back. */
  disabledReason?: string | null;
}

/** GET /v1/vendors/:id/engine-services/:serviceId/day?date=&planId= : one day of a service for the time picker. */
export interface ServiceDay {
  date: string;
  open: boolean;
  reason: 'past' | 'too_far' | 'blocked' | 'closed' | 'full' | null;
  workingHours: { from: string; to: string } | null;
  /** ISO; a start before this breaks the vendor's notice. */
  earliestStart: string;
  /** Minutes the vendor needs free before the start and after the end. */
  setupMin: number;
  afterMin: number;
  /** When the car, hall or team is already taken (ISO), set-up and cleaning included. */
  busy: { from: string; until: string }[];
  maxPerDay: number | null;
  booked: number;
}

/** GET /v1/partner/engine-services/:id/history and /v1/admin/services/:id/history */
export interface ServiceConfigChange {
  version: number;
  changes: Partial<Record<'pricing' | 'rules' | 'questions' | 'plans' | 'eventTypes', { before: unknown; after: unknown }>>;
  createdAt: string;
}

export interface VendorResource {
  id: string;
  kind: ResourceKind;
  name: string;
  attributes: Record<string, unknown>;
  status: 'active' | 'maintenance' | 'inactive';
  verification: 'not_required' | 'pending' | 'approved' | 'rejected' | 'suspended';
  rejectReason: string | null;
  documents: { id: string; docType: string; status: string; rejectReason: string | null }[];
}

export interface ServiceAddon {
  id: string;
  serviceId: string | null;
  name: string;
  kind: string;
  inclusions: string[];
  exclusions: string[];
  pricePaise: number;
  setupMinutes: number;
  requiresApproval: boolean;
  isActive: boolean;
}

export interface ServiceBundle {
  id: string;
  name: string;
  description: string | null;
  discountPercent: number;
  items: { serviceId: string; mandatory: boolean }[];
  isActive: boolean;
}

/** GET /v1/vendors/:id/engine-services: what a customer books from. */
export interface PublicEngineService {
  id: string;
  title: string;
  description: string | null;
  bookingType: BookingType;
  pricing: EnginePricing;
  attributes: Record<string, unknown>;
  minGuests: number | null;
  maxGuests: number | null;
  cashAllowed?: boolean;
  rules: {
    minDurationMin: number | null;
    maxDurationMin: number | null;
    minQty: number | null;
    maxQty: number | null;
    workingHours: { from: string; to: string } | null;
    leadTimeHours: number | null;
    perPersonMin: number | null;
    minAge: number | null;
    approval: 'vendor' | 'auto';
    requiredDocuments: string[];
    instructions: string | null;
    workingDays?: number[] | null;
    blockedDates?: string[];
    maxAdvanceDays?: number | null;
    maxPerDay?: number | null;
  };
  /** The category's questions, then the vendor's own. */
  questions: FieldDef[];
  /** Event types served; empty: every event. */
  eventTypes?: EventType[];
  /** When not empty the customer picks one (`planId`); each has its own price and rules. */
  plans?: { id: string; name: Bilingual; description: Bilingual | null; pricing: EnginePricing; rules: PublicEngineService['rules'] }[];
  resource: { id: string; kind: string; name: string; bookable: boolean; attributes: Record<string, unknown> & { registrationMasked?: string | null }; photos: MediaRef[] } | null;
  addons: ServiceAddon[];
}

export interface Place {
  address: string;
  lat: number;
  lng: number;
}

/** POST /v1/quotes and /v1/engine-bookings for every engine type. */
export interface EngineBookingRequest {
  eventId: string;
  serviceId: string;
  startsAt: string;
  endsAt?: string;
  quantity?: number;
  guestCount?: number;
  people?: number;
  lines?: { itemId: string; qty: number }[];
  addons?: { addonId: string; note?: string }[];
  answers?: Record<string, unknown>;
  route?: { pickup: Place; destination: Place; stops?: Place[] };
  mode?: 'with_driver' | 'self_drive';
  note?: string;
  /** cash: pay the whole booking to the vendor in person (only where the vendor accepts cash). */
  payMode?: PayMode;
  /** One of the service's plans (required when it has any). */
  planId?: string;
  /** The total the customer saw; a different server total answers PRICE_CHANGED. */
  expectedTotalPaise?: number;
}

export interface TripInspection {
  phase: 'handover' | 'return';
  readings: { odometerKm: number; fuelEighths: number; km?: number };
  notes: string | null;
  photoIds: string[];
  recordedAt: string;
  customerAck: 'agreed' | 'disputed' | null;
  customerNote: string | null;
  /** code: the vendor entered the customer's handover code, so the customer agreed on the spot. */
  confirmedBy?: 'code' | null;
}

/** GET /v1/bookings/:id/trip and /v1/partner/bookings/:id/trip */
export interface TripView {
  fulfilment: 'scheduled' | 'assigned' | 'in_progress' | 'closed';
  mode: 'with_driver' | 'self_drive';
  startsAt: string;
  endsAt: string;
  vehicle: { name: string; registration: string | null } | null;
  driver: { id: string; name: string } | null;
  route: { pickup: Place; destination: Place } | null;
  inspections: TripInspection[];
  charges: RentalCharge[];
  deposit: { requiredPaise: number; paidPaise: number; keptPaise: number; settledAt: string | null };
  balancePaidPaise: number;
  balanceDuePaise: number;
}

export interface BookingChange {
  id: string;
  kind: 'reschedule' | 'extension';
  startsAt: string;
  endsAt: string;
  priceDiffPaise: number;
  status: 'requested' | 'approved' | 'rejected' | 'cancelled';
  reason: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface DriverLicence {
  last4: string;
  /** A photo of the licence was uploaded (the verifier compares it with the details). */
  hasPhoto?: boolean;
  dateOfBirth: string;
  expiresOn: string;
  status: 'pending' | 'verified' | 'rejected';
  rejectReason: string | null;
}

/** GET /v1/bookings/:id/cancel-preview: what cancelling now would mean, by the server's rules. */
export interface CancelPreview {
  allowed: boolean;
  reason: string | null;
  payMode: PayMode;
  daysBefore: number;
  percent: number;
  paidPaise: number;
  refundPaise: number;
  keptPaise: number;
  depositBackPaise: number;
  refundBy: 'original_payment' | 'vendor_cash';
}

/** GET /v1/bookings/:id/money (and the Partner and admin versions): one booking's money in one place. */
export interface MoneySummary {
  currency: 'INR';
  payMode: PayMode;
  pricePaise: number;
  chargesPaise: number;
  advancePaise: number;
  couponPaise: number;
  paidOnline: { advancePaise: number; balancePaise: number; depositPaise: number; sharedOrder: boolean };
  cash: { receivedPaise: number; depositHeldPaise: number } | null;
  deposit: { requiredPaise: number; heldPaise: number; keptPaise: number };
  refunds: { refundedPaise: number; pendingPaise: number; failedPaise: number };
  outstandingPaise: number;
  paymentState: 'not_due' | 'awaiting_payment' | 'unpaid' | 'partly_paid' | 'paid' | 'closed';
  refundState: 'none' | 'pending' | 'refunded' | 'failed';
}

/** POST /v1/checkouts/:id/pay: one order for every accepted booking of the checkout waiting for its advance. */
export interface CheckoutPaymentOrder extends PaymentOrder {
  bookings: { bookingId: string; amountPaise: number }[];
}

/** GET /v1/checkouts/:id */
export interface CheckoutView extends CheckoutResult {
  bookings: (CheckoutResult['bookings'][number] & { state: string; payMode: PayMode; payBy: string | null; payNowPaise: number })[];
  /** What "Pay together" charges now, and for how many bookings. */
  payableNowPaise: number;
  payableCount: number;
}

/** POST /v1/checkouts */
export interface CheckoutResult {
  id: string;
  eventId: string;
  createdAt: string;
  bookings: { id: string; status: BookingStatus; vendorId: string; businessName: string; title: string | null; amountPaise: number; advancePaise: number; depositPaise: number; startsAt: string; endsAt: string }[];
}

/** GET /v1/bookings/:id/invoice (customer), /v1/partner/bookings/:id/invoice and …/commission-invoice. */
export interface Invoice {
  /** "Proforma invoice" (number "PROFORMA") until the booking is completed; then the final, numbered one. */
  title: 'Tax invoice' | 'Bill of supply' | 'Proforma invoice';
  number: string;
  issuedAt: string;
  seller: { name: string; address: string | null; gstin: string | null };
  buyer: { name: string; address: string | null; gstin: string | null };
  booking: { id: string; service: string; from: string | null; until: string | null; day: string };
  lines: { description: string; qty: number; amountPaise: number }[];
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  totalPaise: number;
  paidPaise?: number;
  refundedPaise?: number;
  note: string;
}

// ---------- Phase D: delivery & pickup ----------

export type RunKind = 'delivery' | 'pickup';

/**
 * `scheduled` planned, nobody on it · `assigned` a driver is on it · `dispatched` loaded, counted
 * out of the yard · `out_for_delivery` on the road · `delivered` done and confirmed at the gate ·
 * `failed` the trip did not work (a retry is a new run) · `cancelled` called off before it left.
 */
export type RunStatus = 'scheduled' | 'assigned' | 'dispatched' | 'out_for_delivery' | 'delivered' | 'failed' | 'cancelled';

/** A driver, vehicle or helper as the schedule shows them. */
export interface RunPerson {
  id: string;
  name: string;
}

/** GET /v1/partner/deliveries, /v1/partner/deliveries/:id — the vendor's full copy. */
export interface DeliveryRun {
  id: string;
  bookingId: string;
  kind: RunKind;
  status: RunStatus;
  /** Which try this is; a failed run is never edited back to life, a retry is a new row. */
  attempt: number;
  windowFrom: string;
  windowTo: string;
  address: string;
  landmark: string | null;
  lat: number | null;
  lng: number | null;
  contactName: string | null;
  contactPhone: string | null;
  instructions: string | null;
  assignedAt: string | null;
  dispatchedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  failureReason: string | null;
  createdAt: string;
  driver: (RunPerson & { phone: string | null; hasLogin: boolean }) | null;
  vehicle: RunPerson | null;
  staff: RunPerson[];
  customerName?: string;
  customerPhone?: string;
  vendorName?: string;
}

/** GET /v1/partner/deliveries — offset-paged, because a schedule is read by the day, not scrolled. */
export interface DeliveryPage {
  items: DeliveryRun[];
  hasMore: boolean;
  total: number;
}

/**
 * GET /v1/driver/tasks, /v1/driver/tasks/:id — the driver's copy.
 *
 * Deliberately smaller than the vendor's: no customer id, no money, no roster. `contactPhone` is
 * who to ring at the gate and is present only while the trip is live.
 */
export interface DriverTask {
  id: string;
  bookingId: string;
  kind: RunKind;
  status: RunStatus;
  windowFrom: string;
  windowTo: string;
  address: string;
  landmark: string | null;
  lat: number | null;
  lng: number | null;
  instructions: string | null;
  contactName: string | null;
  contactPhone: string | null;
  vendorName: string;
  vehicle: RunPerson | null;
  dispatchedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  failureReason: string | null;
  attempt: number;
  /**
   * What is on the lorry. Present on the **detail** read only, not on the task list. Four fields and
   * no money: a driver carrying chairs has no business with what the customer paid for them.
   */
  lines?: { id: string; name: string; unit: string; qty: number; dispatchedQty: number }[];
}

export interface DriverTaskPage {
  items: DriverTask[];
  hasMore: boolean;
}

/** GET /v1/driver/me — which vendors this person drives for. */
export interface DriverProfile {
  isDriver: boolean;
  items: {
    id: string;
    name: string;
    status: string;
    verification: string;
    vendorId: string;
    vendorName: string;
    openTasks: number;
    completed: number;
  }[];
}

/** GET /v1/partner/drivers — the vendor's roster. */
export interface VendorDriver {
  id: string;
  name: string;
  status: string;
  verification: string;
  attributes: Record<string, string | number | boolean>;
  phone: string | null;
  loginName: string | null;
  hasLogin: boolean;
  openTasks: number;
  completed: number;
  failed: number;
  nextAt: string | null;
}

/**
 * GET /v1/bookings/:id/deliveries — the customer's copy: when it is coming, who is bringing it and
 * how to reach them. Never the vendor's roster, and never the code.
 */
export interface CustomerDelivery {
  id: string;
  kind: RunKind;
  status: RunStatus;
  windowFrom: string;
  windowTo: string;
  address: string;
  landmark: string | null;
  instructions: string | null;
  driver: { name: string; phone: string | null } | null;
  startedAt: string | null;
  completedAt: string | null;
  failureReason: string | null;
  attempt: number;
}

// ---------- Phase E: damage, missing items and repair ----------

export type ReportKind = 'damage' | 'missing';

export type DamageCategory =
  | 'broken' | 'torn' | 'stained' | 'burnt' | 'scratched' | 'part_missing'
  | 'water_damage' | 'soiled' | 'lost' | 'not_returned' | 'other';

/**
 * `open` just raised · `under_review` being looked at · `agreed` the customer accepted it ·
 * `disputed` they did not · `escalated` with the EventSeva team · `resolved` closed, with a reason ·
 * `withdrawn` the vendor took it back.
 */
export type ReportStatus = 'open' | 'under_review' | 'agreed' | 'disputed' | 'escalated' | 'resolved' | 'withdrawn';

export type RepairStatus = 'not_required' | 'requested' | 'in_progress' | 'repaired' | 'written_off';

/**
 * Who is answerable. Starts `undetermined` and is only ever moved by a person — nothing assigns
 * liability to a customer automatically. `no_fault` is for the cases where nobody is to blame.
 */
export type ResponsibleParty = 'undetermined' | 'customer' | 'vendor' | 'driver' | 'shared' | 'no_fault';

/** One piece of evidence. Append-only: these are added, never replaced or removed. */
export interface DamageEvidence {
  id: string;
  role: 'before' | 'after' | 'support';
  photoId: string | null;
  note: string | null;
  uploadedRole: 'vendor' | 'customer' | 'admin';
  createdAt: string;
}

/** Everything that has happened to a report, in order. Also append-only. */
export interface DamageEvent {
  id: number;
  event: 'opened' | 'comment' | 'evidence_added' | 'status_changed' | 'cost_changed'
       | 'repair_changed' | 'responsibility_set' | 'escalated' | 'resolved' | 'withdrawn';
  actorRole: 'vendor' | 'customer' | 'admin' | 'system';
  actorName: string | null;
  note: string | null;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface DamageReport {
  id: string;
  bookingId: string;
  lineId: string;
  itemId: string | null;
  itemName: string;
  unit: string;
  kind: ReportKind;
  qty: number;
  category: DamageCategory;
  description: string;
  /** What the item was like leaving the yard, from the dispatch record. */
  conditionBefore: ItemCondition | null;
  conditionAfter: ItemCondition | null;
  /** What the dispatch said was already wrong with it — not chargeable damage. */
  dispatchCondition: ItemCondition | null;
  dispatchNote: string | null;
  estimatedCostPaise: number;
  actualCostPaise: number | null;
  /** Missing reports only: what went out, and what came back. */
  expectedQty: number | null;
  returnedQty: number | null;
  responsibleParty: ResponsibleParty;
  resolution: string | null;
  repairStatus: RepairStatus;
  repairedAt: string | null;
  status: ReportStatus;
  /** The `booking_charges` row this report raised, if the vendor asked for one. */
  chargeId: string | null;
  /** What the return counted on this line — the ceiling every report on it shares. */
  countedDamaged: number;
  countedMissing: number;
  dispatchedQty: number;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  customerName?: string;
  vendorName?: string;
  /** Present on a single report, not on a list. */
  evidence?: DamageEvidence[];
  history?: DamageEvent[];
}

export interface DamageReportPage {
  items: DamageReport[];
  hasMore: boolean;
  total: number;
}

// ---------------------------------------------------------------- Phase F: the vendor's finances

/** What a vendor may file a cost under; mirrored by a CHECK constraint on `vendor_expenses`. */
export type ExpenseCategory =
  | 'staff' | 'delivery' | 'transport' | 'fuel' | 'rent' | 'utilities' | 'purchase'
  | 'repair' | 'maintenance' | 'marketing' | 'food' | 'packaging' | 'tax' | 'other';

/**
 * Costs the vendor cannot type in: they are derived from rows that already exist (the commission on
 * their bookings, Phase E repairs they paid for, promotion they bought), so the app shows them in
 * the breakdown but never offers to edit them.
 */
export type DerivedExpenseCategory = 'commission' | 'damage_repair' | 'promotion';

export type PaymentMethod = 'cash' | 'upi' | 'bank' | 'card' | 'other';

export interface VendorExpense {
  id: string;
  category: ExpenseCategory;
  amountPaise: number;
  /** The day the money left, which is what the P&L is keyed on — not when the row was created. */
  spentOn: string;
  payee: string | null;
  note: string | null;
  paymentMethod: PaymentMethod;
  /** Set when the cost belongs to one job rather than to the business as a whole. */
  bookingId: string | null;
  receiptPhotoId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VendorExpensePage {
  items: VendorExpense[];
  total: number;
  totalPaise: number;
  page: number;
  pageSize: number;
}

/**
 * A cost that comes round every month — the godown rent, the loan instalment.
 *
 * This is the *instruction*, not the money: on its day the server writes an ordinary
 * `VendorExpense` from it, and nothing downstream can tell that row from a typed one. Changing a
 * schedule changes what happens next; the months it has already written are expenses of their own.
 */
export interface VendorRecurringExpense {
  id: string;
  category: ExpenseCategory;
  amountPaise: number;
  /** Clamped to a short month by the server: the 31st falls on the 28th in February. */
  dayOfMonth: number;
  payee: string | null;
  note: string | null;
  paymentMethod: PaymentMethod;
  startsOn: string;
  /** `null` is "until the vendor says stop". */
  endsOn: string | null;
  isActive: boolean;
  /**
   * How many months it has written so far, and the last one. Counted by the list only: creating or
   * changing a schedule answers with the row itself, and a row that has just been written has
   * nothing to count.
   */
  writtenCount?: number;
  lastWrittenOn?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One row of the daily / weekly / monthly series, on whichever grain asked for it. */
export interface FinancePeriod {
  bookings: number;
  /** Value of the work done in the period, net of GST and refunds. Accrual. */
  bookedPaise: number;
  /** Money that actually arrived in the period, less what went back out. Cash. */
  collectedPaise: number;
  expensesPaise: number;
  profitPaise: number;
}

/**
 * A vendor's profit and loss over a date range (`GET /v1/partner/finance/summary`).
 *
 * **Two bases, never mixed inside one number.**
 *  - `booked` — the value of work done, dated by the event day, the same way `/v1/partner/earnings`
 *    is and deliberately not the way `/v1/partner/analytics` is (that keys on the day a booking was
 *    taken, because it measures a sales funnel).
 *  - `collected` — money that actually arrived, dated by the day it arrived. A payment that is
 *    `created` or `failed` is in none of these figures.
 *
 * Spending is dated by the day it left.
 */
/**
 * What one booking made, after what it cost.
 *
 * `counted` is false for a booking that never became money — a cancelled job has no margin, rather
 * than a profit on something that did not happen. `excludes` names what is deliberately left out,
 * because a margin that quietly omits things is a margin nobody can act on.
 */
export interface BookingProfit {
  bookingId: string;
  day: string;
  status: string;
  eventTitle: string | null;
  customerName: string | null;
  counted: boolean;
  revenue: {
    pricePaise: number;
    taxPaise: number;
    depositPaise: number;
    refundedPaise: number;
    extraChargesPaise: number;
    extraCharges: number;
    netPaise: number;
  };
  costs: {
    commissionPaise: number;
    expensesPaise: number;
    expenses: number;
    repairsPaise: number;
    repairs: number;
    totalPaise: number;
  };
  profitPaise: number;
  excludes: string[];
}

export interface FinanceSummary {
  from: string;
  to: string;
  days: number;
  basis: 'event_day';

  /** What was booked, whether or not every rupee of it has arrived. */
  booked: {
    bookings: number;
    confirmed: number;
    completed: number;
    cancelled: number;
    grossValuePaise: number;
    /** What cancelled, rejected and expired bookings would have been worth. Never income. */
    cancelledValuePaise: number;
    taxPaise: number;
    depositPaise: number;
  };

  /** Money that actually moved, on the day it moved. */
  collected: {
    onlinePaise: number;
    cashPaise: number;
    /** EventSeva's share of a captured advance: the customer paid less, the vendor did not. */
    couponFundedPaise: number;
    capturedPaise: number;
    refundedPaise: number;
    /** Queued or being sent — out of the vendor's hands, not yet out of the customer's. */
    refundsPendingPaise: number;
    netCollectedPaise: number;
    /**
     * Deposit money that moved in this window: captured, less the deposit returns sent in it.
     * Refundable and in no revenue figure. A window figure, not a running balance — the standing
     * total being held is `held.depositsPaise`.
     */
    depositsHeldPaise: number;
  };

  income: {
    bookings: number;
    /** The price without the GST on it: tax is collected for the government, never earned. */
    serviceRevenuePaise: number;
    /** Charges after the job that somebody actually agreed to. A proposed one is not income. */
    extraChargesPaise: number;
    refundsPaise: number;
    netRevenuePaise: number;
  };
  expenses: {
    commissionPaise: number;
    repairPaise: number;
    promotionPaise: number;
    /** Everything the vendor typed in themselves. */
    recordedPaise: number;
    totalPaise: number;
    /** Adds up to `totalPaise`; `derived` costs cannot be edited. Biggest first. */
    byCategory: Array<{ category: ExpenseCategory | DerivedExpenseCategory; amountPaise: number; count: number; derived: boolean }>;
  };
  /** The metrics side by side, each on the basis its name says. */
  profit: {
    grossBookingValuePaise: number;
    /** What the gateway and the cash box actually took in this window. */
    capturedRevenuePaise: number;
    refundsPaise: number;
    /** Owed by EventSeva right now — not a window figure, and not yet in the bank. */
    vendorPayablePaise: number;
    commissionPaise: number;
    businessExpensesPaise: number;
    /** Booked revenue less every cost of the window. */
    estimatedOperatingProfitPaise: number;
    netProfitPaise: number;
    /** Profit as a share of what came in; `null` when there was nothing to divide by. */
    marginPercent: number | null;
  };
  /** Money in the vendor's hands that is not theirs, kept out of revenue and profit entirely. */
  held: { taxCollectedPaise: number; depositsPaise: number };
  series: {
    daily: Array<FinancePeriod & { day: string }>;
    weekly: Array<FinancePeriod & { period: string }>;
    monthly: Array<FinancePeriod & { period: string }>;
  };
  monthly: Array<{ month: string; revenuePaise: number; expensesPaise: number; profitPaise: number }>;
}

/** Which ledger a line came from, and therefore what it means. */
export type TransactionKind =
  | 'payment' | 'cash' | 'refund' | 'payout' | 'charge' | 'commission' | 'expense' | 'promotion';

/** One line of the financial history (`GET /v1/partner/finance/transactions`). */
export interface FinanceTransaction {
  at: string;
  kind: TransactionKind;
  direction: 'in' | 'out';
  amountPaise: number;
  bookingId: string | null;
  /** The payment type, cash kind, refund reason, charge kind or expense category. */
  detail: string | null;
  /** A gateway id where there is one. */
  reference: string | null;
  status: string;
}

export interface FinanceTransactionPage {
  items: FinanceTransaction[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

/**
 * The books checked against themselves (`GET /v1/partner/finance/reconciliation`). Read-only:
 * every check is phrased so that zero is the right answer, and nothing here settles what it finds.
 */
export interface FinanceReconciliation {
  ok: boolean;
  checkedAt: string;
  checks: Array<{ check: string; description: string; ok: boolean; count: number; sample: string[] }>;
}

/** One write to the expense book. Append-only, and it outlives the row it describes. */
/**
 * Cloudinary's signed upload reply, in the shape the API's `SignedPhotoDto` expects.
 *
 * The signature is the whole point: the server re-computes it, so a client can only ever point at
 * a file it really did upload into its own folder.
 */
export interface SignedPhoto {
  publicId: string;
  version: number;
  signature: string;
}

export interface ExpenseEvent {
  id: number;
  expenseId: string;
  event: 'recorded' | 'changed' | 'removed';
  actorId: string | null;
  data: Record<string, unknown>;
  createdAt: string;
}

/**
 * How a customer's unpaid balance is collected, which decides whether it can be known to be unpaid:
 *  - `balance_due` — payable in the app, so `payments` knows when it is settled;
 *  - `cash` — recorded by the vendor as receipts;
 *  - `collect_at_event` — a slot booking's balance, handed over on the day and recorded nowhere;
 *    shown while the booking is live and dropped once it completes.
 */
export type ReceivableKind = 'balance_due' | 'cash' | 'collect_at_event';

/** Money owed in both directions, right now (`GET /v1/partner/finance/receivables`). */
export interface FinanceReceivables {
  payouts: {
    totalPaise: number;
    scheduledPaise: number;
    processingPaise: number;
    /** Held or failed: these need somebody to look at them. */
    heldPaise: number;
    failedPaise: number;
    count: number;
    nextReleaseAt: string | null;
  };
  fromCustomers: {
    totalPaise: number;
    count: number;
    items: Array<{
      id: string;
      day: string;
      payMode: 'online' | 'cash';
      status: BookingStatus;
      eventTitle: string;
      itemTitle: string | null;
      kind: ReceivableKind;
      outstandingPaise: number;
    }>;
  };
  /** Owed *by* the vendor: commission on cash bookings, taken from their next payouts. */
  commissionDue: { amountPaise: number; count: number };
  /** Claimed from a customer but not agreed — neither income nor a receivable. */
  unagreedCharges: { amountPaise: number; count: number };
  refundsInFlight: { amountPaise: number; count: number };
}
