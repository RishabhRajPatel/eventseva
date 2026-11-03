// Grouping a vendor's bookings and counting down their deadlines: shared with the vendor dashboard,
// in @eventseva/app-shared/vendor-bookings.ts. Kept as a re-export so the screens' imports stay as
// they were.
export { SEGMENTS, groupBookings, isCancellable, remaining, segmentOf, vendorPayout } from '@eventseva/app-shared';
export type { Remaining, Segment } from '@eventseva/app-shared';
