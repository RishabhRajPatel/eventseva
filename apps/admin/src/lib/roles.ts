// Who can see and do what in the admin panel. Mirrors the @AdminRoles guards in
// apps/backend/src/admin; the API still enforces them (403 FORBIDDEN), this only hides UI.

export const ADMIN_ROLES = ['super', 'verifier', 'support', 'finance'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const isAdminRole = (value: unknown): value is AdminRole =>
  typeof value === 'string' && (ADMIN_ROLES as readonly string[]).includes(value);

export const ROLE_LABELS: Record<AdminRole, string> = {
  super: 'Super admin',
  verifier: 'Verifier',
  support: 'Support',
  finance: 'Finance',
};

export type Section =
  | 'dashboard'
  | 'vendors'
  | 'photos'
  | 'bookings'
  | 'payouts'
  | 'disputes'
  | 'escalations'
  | 'refunds'
  | 'refundRequests'
  | 'payments'
  | 'dues'
  | 'commission'
  | 'risk'
  | 'revenue'
  | 'performance'
  | 'broadcasts'
  | 'checks'
  | 'reports'
  | 'complaints'
  | 'users'
  | 'coupons'
  | 'featured'
  | 'categories'
  | 'cities'
  | 'inspiration'
  | 'packages'
  | 'settings'
  | 'overdue'
  | 'audit'
  | 'security';

export interface NavItem {
  section: Section;
  href: `/${string}`;
  label: string;
  /** Dashboard count shown as a badge next to the link. */
  badge?: 'pendingVendors' | 'pendingMedia' | 'openComplaints' | 'duePayouts' | 'openAlerts' | 'pendingChecks' | 'openDisputes' | 'paymentProblems' | 'openRiskCases';
}

export const NAV_ITEMS: readonly NavItem[] = [
  // Open system alerts (SMS budget) are shown on the dashboard, for every role.
  { section: 'dashboard', href: '/dashboard', label: 'Dashboard', badge: 'openAlerts' },
  { section: 'vendors', href: '/vendors', label: 'Vendors', badge: 'pendingVendors' },
  { section: 'photos', href: '/photos', label: 'Photos', badge: 'pendingMedia' },
  // Vehicles, drivers and customers' driving licences waiting for a check.
  { section: 'checks', href: '/checks', label: 'Car checks', badge: 'pendingChecks' },
  { section: 'bookings', href: '/bookings', label: 'Bookings' },
  { section: 'payouts', href: '/payouts', label: 'Payouts', badge: 'duePayouts' },
  // Rental / car charges the customer disputes, and refunds with their Razorpay result.
  { section: 'disputes', href: '/disputes', label: 'Disputes', badge: 'openDisputes' },
  // Phase E: broken or missing items the vendor and the customer could not settle themselves.
  // Deciding one is what waives the charge or lets it stand.
  { section: 'escalations', href: '/escalations', label: 'Damage escalations' },
  // Money somebody has asked to have back, waiting on a decision.
  { section: 'refundRequests', href: '/refund-requests', label: 'Refund requests' },
  { section: 'refunds', href: '/refunds', label: 'Refunds' },
  // Razorpay webhooks: failures and payments that were not confirmed (wrong amount, not captured).
  { section: 'payments', href: '/payment-events', label: 'Payment events', badge: 'paymentProblems' },
  // Commission on cash bookings that vendors still owe.
  { section: 'dues', href: '/commission-dues', label: 'Commission dues' },
  // What EventSeva charges: platform-wide, per category or per vendor, each with its own period.
  { section: 'commission', href: '/commission', label: 'Commission rates' },
  // Rentals and vehicles that should already be back; support chases these by hand.
  { section: 'overdue', href: '/overdue-returns', label: 'Overdue returns' },
  // Behaviour worth a look. A score is never a verdict: nothing here blocks or suspends anybody,
  // it only asks a person to read the file.
  { section: 'risk', href: '/risk', label: 'Risk', badge: 'openRiskCases' },
  // How the platform itself is doing: booked, collected and earned, kept apart.
  { section: 'revenue', href: '/revenue', label: 'Revenue' },
  // Vendor scorecards, blank where there is not enough data to say anything.
  { section: 'performance', href: '/performance', label: 'Vendor performance' },
  { section: 'reports', href: '/reports', label: 'Reports' },
  { section: 'complaints', href: '/complaints', label: 'Complaints', badge: 'openComplaints' },
  { section: 'users', href: '/users', label: 'Users' },
  { section: 'coupons', href: '/coupons', label: 'Coupons' },
  { section: 'featured', href: '/featured', label: 'Featured' },
  // Super admins only: categories and cities change both apps at once.
  { section: 'categories', href: '/categories', label: 'Categories' },
  // EventSeva's own packages, which may span several vendors.
  { section: 'packages', href: '/packages', label: 'Packages' },
  // Commission, advance, GST and the default cancellation policy.
  { section: 'settings', href: '/settings', label: 'Settings' },
  { section: 'cities', href: '/cities', label: 'Cities' },
  // One announcement reaches every customer or every vendor at once and cannot be taken back,
  // which is why it sits with the other super-admin-only controls.
  { section: 'broadcasts', href: '/broadcasts', label: 'Announcements' },
  // Pictures every customer browses, so the same bar as categories and cities.
  { section: 'inspiration', href: '/inspiration', label: 'Inspiration' },
  { section: 'audit', href: '/audit', label: 'Audit log' },
  // Every admin: their own 2FA recovery codes.
  { section: 'security', href: '/security', label: 'My security' },
];

const SECTIONS: Record<Exclude<AdminRole, 'super'>, readonly Section[]> = {
  verifier: ['dashboard', 'vendors', 'photos', 'checks', 'security'],
  support: ['dashboard', 'vendors', 'bookings', 'disputes', 'escalations', 'refundRequests', 'reports', 'complaints', 'users', 'overdue', 'risk', 'performance', 'security'],
  finance: ['dashboard', 'bookings', 'payouts', 'disputes', 'escalations', 'refundRequests', 'refunds', 'payments', 'dues', 'commission', 'reports', 'coupons', 'featured', 'overdue', 'risk', 'revenue', 'performance', 'security'],
};

export function canView(role: AdminRole, section: Section): boolean {
  return role === 'super' || SECTIONS[role].includes(section);
}

export function navFor(role: AdminRole): NavItem[] {
  return NAV_ITEMS.filter((item) => canView(role, item.section));
}

/** The section a pathname belongs to, e.g. '/vendors/abc' → 'vendors'; null for unknown paths. */
export function sectionOf(pathname: string): Section | null {
  const first = pathname.split('/').filter(Boolean)[0] ?? '';
  return NAV_ITEMS.find((item) => item.href === `/${first}`)?.section ?? null;
}

export function canVisit(role: AdminRole, pathname: string): boolean {
  const section = sectionOf(pathname);
  return section === null || canView(role, section);
}

export type AdminAction =
  | 'vendor.decide'
  | 'media.moderate'
  | 'review.hide'
  | 'payout.manage'
  | 'complaint.manage'
  | 'user.block'
  | 'coupon.manage'
  | 'featured.plans'
  | 'featured.grant'
  | 'booking.refund'
  /** Publish or end a commission rate. Finance only, and the API asks for a fresh 2FA code. */
  | 'commission.manage'
  | 'charge.resolve'
  | 'resource.verify'
  | 'alert.resolve'
  /** Read what a vendor changed on a service (price, rules, questions, plans, event types). */
  | 'service.history'
  /** Work a fraud case: assign, note, clear or mark as acted on. Records a decision; moves nothing. */
  | 'risk.investigate'
  /** Re-run the fraud detector by hand. A platform-wide job, so super only. */
  | 'risk.scan'
  /** Write and send an announcement. Super only, and the API asks for a fresh 2FA code to send. */
  | 'broadcast.send';

const ACTIONS: Record<Exclude<AdminRole, 'super'>, readonly AdminAction[]> = {
  verifier: ['vendor.decide', 'media.moderate', 'resource.verify', 'service.history'],
  support: ['review.hide', 'complaint.manage', 'user.block', 'charge.resolve', 'alert.resolve', 'service.history', 'risk.investigate'],
  finance: ['payout.manage', 'coupon.manage', 'booking.refund', 'charge.resolve', 'commission.manage', 'risk.investigate'],
};

export function can(role: AdminRole, action: AdminAction): boolean {
  return role === 'super' || ACTIONS[role].includes(action);
}

/** CSV downloads (GET /v1/admin/export/:kind); EXPORT_ROLES in admin-extras.controller.ts. */
export const EXPORT_KINDS = ['bookings', 'payouts', 'users', 'vendors', 'coupons', 'featured'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

const EXPORTS: Record<ExportKind, readonly Exclude<AdminRole, 'super'>[]> = {
  bookings: ['support', 'finance'],
  payouts: ['finance'],
  users: ['support'],
  vendors: ['verifier', 'support'],
  coupons: ['finance'],
  featured: ['finance'],
};

export function canExport(role: AdminRole, kind: ExportKind): boolean {
  return role === 'super' || EXPORTS[kind].includes(role);
}
