// The app's own error types, then the shared mapping every front end uses
// (packages/app-shared/src/error-text.ts).
import { errorText as shared } from '@eventseva/app-shared';
import type { TFunction } from 'i18next';
import { PaymentError } from './payments';

export { KNOWN_ERRORS } from '@eventseva/app-shared';

/** Razorpay's own failures are the app's; everything else is the shared mapping. */
export function errorText(t: TFunction, e: unknown): string {
  if (e instanceof PaymentError) return t('payment.failed');
  return shared(t as unknown as (k: string, v?: Record<string, unknown>) => string, e);
}
