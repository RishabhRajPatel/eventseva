'use client';

// The status pill. The words and the colours are the ones the apps use, so a booking that reads
// "Pay pending" in orange on a phone reads the same here.
import { useTranslation } from 'react-i18next';
import type { BookingStatus } from '@eventseva/app-shared';

/** From docs/UX.md: waiting is warm, confirmed is green, an ending is plain. */
const TONE: Record<BookingStatus, string> = {
  requested: 'badge-neutral',
  accepted: 'badge-waiting',
  confirmed: 'badge-success',
  completed: 'badge-success',
  rejected: 'badge-neutral',
  expired: 'badge-neutral',
  cancelled_by_customer: 'badge-danger',
  cancelled_by_vendor: 'badge-danger',
};

export function BookingStatusBadge({ status }: { status: BookingStatus }) {
  const { t } = useTranslation();
  return <span className={`badge ${TONE[status]}`}>{t(`status.${status}.pill` as 'status.requested.pill')}</span>;
}
