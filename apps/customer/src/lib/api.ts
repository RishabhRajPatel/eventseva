// The one API client for the app, plus a typed function for every route the customer app uses.
// Screens call `api.*`; tests mock this module.
import {
  createApiClient,
  type AppNotification,
  type Booking,
  type Category,
  type Complaint,
  type Conversation,
  type EventSummary,
  type EventType,
  type LatLng,
  type Travel,
  type Language,
  type Me,
  type Message,
  type Offer,
  type CuratedPackage,
  type Paged,
  type PaymentOrder,
  type Quote,
  type BookingChange,
  type CheckoutResult,
  type CheckoutView,
  type CheckoutPaymentOrder,
  type CancelPreview,
  type MoneySummary,
  type DriverLicence,
  type EngineBookingRequest,
  type PayMode,
  type CashSummary,
  type Invoice,
  type PublicEngineService,
  type ServiceDay,
  type ServiceBundle,
  type TripView,
  type UploadSignature,
  type RentalCatalogue,
  type CustomerDelivery,
  type DamageReport,
  type RentalView,
  type Review,
  type Slot,
  type VendorCard,
  type VendorDetail,
  type SignedPhoto,
} from '@eventseva/app-shared';
import i18n from '../i18n';
import { API_URL, CITY } from './config';
import { trackingFetch } from './network';
import { secureTokens } from './tokens';

let sessionEndedHandler: () => void = () => undefined;

/** The session provider registers what to do when the login is gone for good. */
export function onSessionEnded(handler: () => void) {
  sessionEndedHandler = handler;
}

export const client = createApiClient({
  baseUrl: API_URL,
  tokens: secureTokens,
  getLanguage: () => (i18n.language === 'hi' ? 'hi' : 'en'),
  onSessionEnded: () => sessionEndedHandler(),
  // Network failures switch on the offline banner; the next answer from the server switches it off.
  fetchImpl: trackingFetch(),
});

export interface NewEvent {
  title: string;
  eventType: EventType;
  eventDate: string;
  venueAddress?: string;
  venueLandmark?: string;
  venueLat?: number;
  venueLng?: number;
  guestCount?: number;
}

/** PATCH /v1/events/:id: null clears a field. */
export interface EventChanges {
  venueAddress?: string | null;
  venueLandmark?: string | null;
  venueLat?: number | null;
  venueLng?: number | null;
}

export interface BookingRequest {
  eventId: string;
  vendorId: string;
  serviceId?: string;
  packageId?: string;
  slot: Slot;
  quantity?: number;
  note?: string;
  /** 'HH:MM' */
  arriveBy?: string;
  payMode?: PayMode;
}

/** POST /v1/quotes and /v1/engine-bookings: items for dates (rentals). */
export interface RentalRequest {
  eventId: string;
  serviceId: string;
  /** ISO with time zone. */
  startsAt: string;
  endsAt: string;
  lines: { itemId: string; qty: number }[];
  note?: string;
  payMode?: PayMode;
}

export type PayPart = 'advance' | 'balance' | 'deposit';

export interface MessagesPage {
  items: Message[];
  hasMore: boolean;
  phoneShared: boolean;
}

export interface NotificationsPage {
  items: AppNotification[];
  hasMore: boolean;
  unreadCount: number;
}

export interface NotificationPrefs {
  announcements: boolean;
  /** The kinds that keep arriving either way, named so the screen does not have to guess. */
  alwaysOn: string[];
}

export type SavedVendor = Omit<VendorCard, 'isFeatured' | 'startingPricePaise'> & { savedAt: string };

export const api = {
  // ---- login ----
  sendOtp: (phone: string) => client.sendOtp(phone),
  verifyOtp: (phone: string, code: string) => client.verifyOtp(phone, code, 'customer'),
  logout: () => client.logout(),
  logoutAll: async () => {
    await client.post('/v1/auth/logout-all').catch(() => undefined);
    await secureTokens.set(null);
  },

  // ---- profile & catalog ----
  me: () => client.get<Me>('/v1/me'),
  updateMe: (body: { name?: string; language?: Language }) => client.patch<Me>('/v1/me', body),
  /** Google Play requires in-app account deletion; the API refuses while bookings are open. */
  deleteAccount: () => client.delete<void>('/v1/me', { confirm: 'DELETE' }),
  categories: () => client.get<{ items: Category[] }>('/v1/categories', undefined, { auth: false }),

  // ---- vendors ----
  vendors: (q: { category?: string; page?: number; limit?: number; lat?: number; lng?: number; sort?: 'nearest' }) =>
    client.get<Paged<VendorCard>>('/v1/vendors', { cityId: CITY.id, ...q }, { auth: false }),
  vendor: (id: string) => client.get<VendorDetail>(`/v1/vendors/${id}`, undefined, { auth: false }),
  vendorTravel: (id: string, p: LatLng) => client.get<{ travel: Travel | null }>(`/v1/vendors/${id}/travel`, { lat: p.lat, lng: p.lng }, { auth: false }),
  reviews: (id: string, page = 1) => client.get<Paged<Review>>(`/v1/vendors/${id}/reviews`, { page }, { auth: false }),
  availability: (id: string, month: string) =>
    client.get<{ month: string; busy: { day: string; slot: Slot }[] }>(`/v1/vendors/${id}/availability`, { month }, { auth: false }),

  // ---- events & bookings ----
  events: () => client.get<{ items: EventSummary[] }>('/v1/events'),
  event: (id: string) => client.get<EventSummary & { bookings: Booking[] }>(`/v1/events/${id}`),
  createEvent: (e: NewEvent) => client.post<EventSummary>('/v1/events', { ...e, cityId: CITY.id }),
  updateEvent: (id: string, e: EventChanges) => client.patch<EventSummary>(`/v1/events/${id}`, e),
  bookings: (q: { eventId?: string } = {}) => client.get<{ items: Booking[] }>('/v1/bookings', q),
  booking: (id: string) => client.get<Booking>(`/v1/bookings/${id}`),
  createBooking: (b: BookingRequest) => client.post<Booking>('/v1/bookings', b),
  startPayment: (id: string, part: PayPart = 'advance') => client.post<PaymentOrder>(`/v1/bookings/${id}/pay`, undefined, part === 'advance' ? {} : { query: { part } }),
  verifyPayment: (id: string, p: { razorpayOrderId: string; razorpayPaymentId: string; razorpaySignature: string }) =>
    client.post<Booking>(`/v1/bookings/${id}/pay/verify`, p),
  devPay: (id: string, part: PayPart = 'advance') => client.post<Booking>(`/v1/bookings/${id}/pay/dev`, undefined, part === 'advance' ? {} : { query: { part } }),
  /** What cancelling now would refund, by the same rules as the cancel. Changes nothing. */
  cancelPreview: (id: string) => client.get<CancelPreview>(`/v1/bookings/${id}/cancel-preview`),
  cancelBooking: (id: string, reason: string) => client.post<Booking>(`/v1/bookings/${id}/cancel`, { reason }),
  // ---- rentals (tent, furniture, utensils …) ----
  rentals: (vendorId: string, q: { from?: string; until?: string; q?: string; categoryId?: string } = {}) =>
    client.get<RentalCatalogue>(`/v1/vendors/${vendorId}/rentals`, q, { auth: false }),
  quote: (body: RentalRequest) => client.post<Quote>('/v1/quotes', body),
  /** The same key on a retry returns the booking already made, never a second one. */
  requestRental: (body: RentalRequest, idempotencyKey: string) =>
    client.post<{ id: string }>('/v1/engine-bookings', body, { headers: { 'Idempotency-Key': idempotencyKey } }),
  rental: (bookingId: string) => client.get<RentalView>(`/v1/bookings/${bookingId}/rental`),
  /** When it is coming, who is bringing it, and how to reach them. Never the code. */
  deliveries: (bookingId: string) => client.get<{ items: CustomerDelivery[] }>(`/v1/bookings/${bookingId}/deliveries`),
  /** Phase E: damage and missing-item reports raised against this booking. */
  damageReports: (bookingId: string) => client.get<{ items: DamageReport[] }>(`/v1/bookings/${bookingId}/damage-reports`),
  /** Accept, dispute, comment on or add evidence to one. `path` is the action. */
  answerDamageReport: (bookingId: string, reportId: string, path: string, body: object) =>
    client.post<DamageReport>(`/v1/bookings/${bookingId}/damage-reports/${reportId}/${path}`, body),
  answerCharge: (bookingId: string, chargeId: string, decision: 'accept' | 'dispute', note?: string) =>
    client.post<RentalView>(`/v1/bookings/${bookingId}/charges/${chargeId}`, { decision, note }),
  // ---- services booked by time / quantity (DJ, catering, cars, staff …) ----
  engineServices: (vendorId: string) => client.get<{ items: PublicEngineService[] }>(`/v1/vendors/${vendorId}/engine-services`, undefined, { auth: false }),
  bundles: (vendorId: string) => client.get<{ items: ServiceBundle[] }>(`/v1/vendors/${vendorId}/bundles`, undefined, { auth: false }),
  /** One day of a service: offered or not, the notice, and when the vendor is already taken. */
  serviceDay: (vendorId: string, serviceId: string, date: string, planId?: string) =>
    client.get<ServiceDay>(`/v1/vendors/${vendorId}/engine-services/${serviceId}/day`, { date, ...(planId ? { planId } : {}) }, { auth: false }),
  engineQuote: (body: EngineBookingRequest) => client.post<Quote>('/v1/quotes', body),
  /** The same key on a retry returns the booking already made, never a second one. */
  requestEngine: (body: EngineBookingRequest, idempotencyKey: string) =>
    client.post<{ id: string }>('/v1/engine-bookings', body, { headers: { 'Idempotency-Key': idempotencyKey } }),
  checkoutQuote: (items: EngineBookingRequest[], bundleId?: string) =>
    client.post<{ items: Quote[]; totalPaise: number; advancePaise: number; depositPaise: number }>('/v1/checkouts/quote', bundleId ? { items, bundleId } : { items }),
  /** All the bookings or none. */
  /** `expectedTotalPaise`: the total the customer saw; a different server total answers PRICE_CHANGED. */
  checkout: (items: EngineBookingRequest[], bundleId: string | undefined, idempotencyKey: string, expectedTotalPaise?: number) =>
    client.post<CheckoutResult>('/v1/checkouts', { items, ...(bundleId ? { bundleId } : {}), ...(expectedTotalPaise !== undefined ? { expectedTotalPaise } : {}) }, { headers: { 'Idempotency-Key': idempotencyKey } }),
  checkoutView: (id: string) => client.get<CheckoutView>(`/v1/checkouts/${id}`),
  /** One Razorpay order for every accepted booking of the checkout waiting for its advance. */
  checkoutPay: (id: string) => client.post<CheckoutPaymentOrder>(`/v1/checkouts/${id}/pay`),
  checkoutPayVerify: (id: string, p: { razorpayOrderId: string; razorpayPaymentId: string; razorpaySignature: string }) =>
    client.post<CheckoutView>(`/v1/checkouts/${id}/pay/verify`, p),
  checkoutDevPay: (id: string) => client.post<CheckoutView>(`/v1/checkouts/${id}/pay/dev`),
  money: (bookingId: string) => client.get<MoneySummary>(`/v1/bookings/${bookingId}/money`),
  licence: async () => (await client.get<{ licence: DriverLicence | null }>('/v1/me/licence')).licence,
  signLicencePhoto: () => client.post<UploadSignature>('/v1/me/licence/upload'),
  /** A private upload for a photo or PDF answer to a vendor's question. */
  signAnswerUpload: () => client.post<UploadSignature>('/v1/me/answer-upload'),
  /** A 10-minute link to a file attached to the booking. */
  answerFile: (bookingId: string, key: string) => client.get<{ url: string }>(`/v1/bookings/${bookingId}/answer-files/${encodeURIComponent(key)}`),
  saveLicence: (body: { number: string; dateOfBirth: string; expiresOn: string; photo?: { publicId: string; version: number; signature: string; format: string } }) =>
    client.put<DriverLicence>('/v1/me/licence', body),
  trip: (bookingId: string) => client.get<TripView>(`/v1/bookings/${bookingId}/trip`),
  cash: (bookingId: string) => client.get<CashSummary>(`/v1/bookings/${bookingId}/cash`),
  handoverCode: (bookingId: string) => client.get<{ code: string; phase: 'handover' | 'delivery' | 'return'; expiresAt: string }>(`/v1/bookings/${bookingId}/handover-code`),
  ackInspection: (bookingId: string, phase: 'handover' | 'return', decision: 'agreed' | 'disputed', note?: string) =>
    client.post<TripView>(`/v1/bookings/${bookingId}/inspections/${phase}/ack`, note ? { decision, note } : { decision }),
  changes: (bookingId: string) => client.get<{ items: BookingChange[] }>(`/v1/bookings/${bookingId}/changes`),
  requestChange: (bookingId: string, body: { kind: 'reschedule' | 'extension'; startsAt?: string; endsAt: string; reason?: string }) =>
    client.post<BookingChange>(`/v1/bookings/${bookingId}/changes`, body),
  cancelChange: (bookingId: string, changeId: string) => client.post<void>(`/v1/bookings/${bookingId}/changes/${changeId}/cancel`),
  invoice: (bookingId: string) => client.get<Invoice>(`/v1/bookings/${bookingId}/invoice`),
  review: (id: string, rating: number, comment?: string) => client.post<Review>(`/v1/bookings/${id}/review`, { rating, comment }),

  // ---- coupons & offers ----
  /** Public coupons (no login), in the app language. */
  offers: () => client.get<{ items: Offer[] }>('/v1/offers', undefined, { auth: false }),
  /** EventSeva's own packages, for the event's occasion. No login: this is catalogue. */
  packages: (eventType?: EventType) =>
    client.get<{ items: CuratedPackage[] }>('/v1/packages', { eventType }, { auth: false }),
  /** Only before paying; the server checks the code and returns the booking with the new pay-now amount. */
  applyCoupon: (id: string, code: string) => client.post<Booking>(`/v1/bookings/${id}/coupon`, { code }),
  removeCoupon: (id: string) => client.delete<Booking>(`/v1/bookings/${id}/coupon`),

  // ---- saved vendors ----
  shortlist: () => client.get<{ items: SavedVendor[] }>('/v1/shortlist'),
  save: (vendorId: string) => client.put<void>(`/v1/shortlist/${vendorId}`),
  unsave: (vendorId: string) => client.delete<void>(`/v1/shortlist/${vendorId}`),

  // ---- event budget & checklist (Phase A) ----
  budget: (eventId: string) => client.get<BudgetSummary>(`/v1/events/${eventId}/budget`),
  addBudgetCategory: (eventId: string, body: { name: string; limitPaise?: number }) =>
    client.post<BudgetCategory>(`/v1/events/${eventId}/budget/categories`, body),
  updateBudgetCategory: (categoryId: string, body: { name?: string; limitPaise?: number }) =>
    client.patch<BudgetCategory>(`/v1/budget/categories/${categoryId}`, body),
  deleteBudgetCategory: (categoryId: string) => client.delete<void>(`/v1/budget/categories/${categoryId}`),
  expenses: (eventId: string, page = 1) => client.get<Paged<Expense>>(`/v1/events/${eventId}/expenses`, { page }),
  addExpense: (eventId: string, body: ExpenseInput & { title: string }) => client.post<Expense>(`/v1/events/${eventId}/expenses`, body),
  updateExpense: (expenseId: string, body: ExpenseInput) => client.patch<Expense>(`/v1/expenses/${expenseId}`, body),
  deleteExpense: (expenseId: string) => client.delete<void>(`/v1/expenses/${expenseId}`),
  checklist: (eventId: string) => client.get<Checklist>(`/v1/events/${eventId}/checklist`),
  seedChecklist: (eventId: string) => client.post<{ added: number }>(`/v1/events/${eventId}/checklist/starter`),
  addTask: (eventId: string, body: { title: string; dueOn?: string; priority?: 'low' | 'normal' | 'high'; note?: string }) =>
    client.post<ChecklistTask>(`/v1/events/${eventId}/tasks`, body),
  updateTask: (taskId: string, body: { title?: string; dueOn?: string; priority?: 'low' | 'normal' | 'high'; note?: string; done?: boolean }) =>
    client.patch<ChecklistTask>(`/v1/tasks/${taskId}`, body),
  deleteTask: (taskId: string) => client.delete<void>(`/v1/tasks/${taskId}`),

  // ---- comparison & inspiration (Phase B) ----
  /** Public: the comparison needs no login, and it never reserves anything. */
  compareVendors: (q: { ids: string[]; day?: string; slot?: Slot; lat?: number; lng?: number }) =>
    client.get<CompareResult>('/v1/compare/vendors', { ...q, ids: q.ids.join(',') }, { auth: false }),
  inspirationCategories: () => client.get<{ items: InspirationCategory[] }>('/v1/inspiration/categories', undefined, { auth: false }),
  inspiration: (q: { category?: string; q?: string; page?: number } = {}) =>
    client.get<Paged<InspirationItem>>('/v1/inspiration', q, { auth: false }),
  inspirationItem: (id: string) => client.get<InspirationItem>(`/v1/inspiration/${id}`, undefined, { auth: false }),
  savedInspiration: (page = 1) => client.get<Paged<SavedInspiration>>('/v1/me/inspiration', { page }),
  saveInspiration: (id: string, note?: string) => client.put<{ saved: true }>(`/v1/me/inspiration/${id}`, note ? { note } : {}),
  unsaveInspiration: (id: string) => client.delete<void>(`/v1/me/inspiration/${id}`),

  // ---- chat ----
  startChat: (vendorId: string) => client.post<{ id: string }>('/v1/conversations', { vendorId }),
  conversations: () => client.get<{ items: Conversation[] }>('/v1/conversations'),
  messages: (id: string, beforeId?: number) => client.get<MessagesPage>(`/v1/conversations/${id}/messages`, { beforeId }),
  sendMessage: (id: string, body: string) => client.post<Message>(`/v1/conversations/${id}/messages`, { body }),

  // ---- help & notifications ----
  complaints: () => client.get<{ items: Complaint[] }>('/v1/complaints'),
  createComplaint: (c: { bookingId?: string; subject: string; details: string }) => client.post<Complaint>('/v1/complaints', c),
  notifications: () => client.get<NotificationsPage>('/v1/notifications'),
  markNotificationsRead: (ids?: number[]) => client.post<void>('/v1/notifications/read', ids ? { ids } : {}),

  /**
   * Phase H. Announcements only.
   *
   * Booking, payment and handover messages are the service somebody signed up for rather than a
   * campaign, and switching this off does not touch them. `alwaysOn` names them so the screen can
   * say which ones keep arriving instead of leaving it to be guessed.
   */
  notificationPrefs: () => client.get<NotificationPrefs>('/v1/me/notification-preferences'),
  setNotificationPrefs: (announcements: boolean) =>
    client.patch<{ announcements: boolean }>('/v1/me/notification-preferences', { announcements }),
};

// ---- planning: budget and checklist (Phase A) ----

/** Every total here is the server's. The screens render these; they never add the list up again. */
export interface BudgetSummary {
  eventId: string;
  /** What the customer set on the event. null means no total has been decided yet. */
  budgetPaise: number | null;
  estimatedPaise: number;
  actualPaise: number;
  paidPaise: number;
  /** Committed but not handed over — the number people want in the last week. */
  pendingPaise: number;
  /** null when no budget was set: "no budget" and "nothing left" are different answers. */
  remainingPaise: number | null;
  overBudget: boolean;
  lines: number;
  categories: BudgetCategory[];
}

export interface BudgetCategory {
  id: string;
  name: string;
  limitPaise: number | null;
  estimatedPaise: number;
  actualPaise: number;
  paidPaise: number;
  lines: number;
  sortOrder: number;
  overBudget: boolean;
}

export interface Expense {
  id: string;
  title: string;
  categoryId: string | null;
  categoryName: string | null;
  estimatedPaise: number;
  actualPaise: number;
  paidPaise: number;
  spentOn: string | null;
  vendorId: string | null;
  bookingId: string | null;
  /** A booking's shadow: shown, but its money is not editable here. */
  fromBooking: boolean;
  note: string | null;
  /** Cloudinary public id of the receipt photo, or null when none is attached. */
  receiptPhotoId: string | null;
}

export interface ExpenseInput {
  title?: string;
  categoryId?: string;
  estimatedPaise?: number;
  actualPaise?: number;
  paidPaise?: number;
  spentOn?: string;
  note?: string;
  /** A photo replaces whatever is there; `null` takes it off; leaving it out changes nothing. */
  receipt?: SignedPhoto | null;
}

export interface ChecklistTask {
  id: string;
  title: string;
  category: string | null;
  dueOn: string | null;
  priority: 'low' | 'normal' | 'high';
  note: string | null;
  sortOrder: number;
  done: boolean;
  doneAt?: string | null;
  overdue?: boolean;
}

export interface Checklist {
  items: ChecklistTask[];
  total: number;
  done: number;
  pending: number;
  overdue: number;
  canSeedStarter: boolean;
}

// ---- discovery: comparison and inspiration (Phase B) ----

export interface CompareRow {
  id: string;
  businessName: string;
  area: string | null;
  cityName: string;
  categorySlug: string;
  categoryName: string;
  ratingAvg: string | number | null;
  ratingCount: number;
  verified: boolean;
  featured: boolean;
  fromPaise: number | null;
  serviceCount: number;
  rentalItemCount: number;
  photoCount: number;
  distanceKm: number | null;
  /** null means the question was not asked — never render it as "free". */
  available: boolean | null;
}

export interface CompareResult {
  day: string | null;
  slot: Slot | null;
  checkedAt: string;
  /** Always false: a comparison looks at the diary, it never holds a slot. */
  reserved: boolean;
  items: CompareRow[];
  /** Ids that matched no visible vendor, named rather than silently dropped. */
  missing: string[];
}

export interface InspirationCategory {
  id: string;
  key: string;
  name: string;
  itemCount: number;
}

export interface InspirationItem {
  id: string;
  title: string;
  description?: string | null;
  publicId: string;
  width: number;
  height: number;
  blurhash: string | null;
  tags: string[];
  categoryKey: string;
  createdAt?: string;
}

export type SavedInspiration = InspirationItem & { note: string | null; savedAt: string };

export type Api = typeof api;
