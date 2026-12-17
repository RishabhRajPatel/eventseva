// Turning an error into a sentence a person can act on (docs/UX.md §5: never a raw code, never
// "Error 500" — what happened and what to do next).
//
// The choice of sentence lives in error-keys.ts, which imports nothing and is tested on its own.
// This file is the glue: it recognises an API error and formats the money and dates.
//
// It used to live inside the customer app, which meant the website had no mapping at all and
// showed a hardcoded English fallback for exactly the failures that matter most, the network ones.
import { ApiError } from './api';
import { chooseError } from './error-keys';
import { formatDateTime, rupees } from './format';

export { KNOWN_ERRORS, byStatus, chooseError, isKnown } from './error-keys';

/** i18next's `t`, without making this package depend on i18next. */
export type Translate = (key: string, vars?: Record<string, unknown>) => string;

/**
 * The sentence to show for any error.
 *
 * Nothing here is app-specific: every front end meets the same codes from the same API, so the
 * mapping belongs beside the strings rather than in one app's lib. A caller with its own error
 * types (the apps' PaymentError) checks those first and falls through to this.
 */
export function errorText(t: Translate, e: unknown): string {
  if (!(e instanceof ApiError)) return t('common.errorBody');
  const choice = chooseError(e.code, e.status, e.details);
  if (choice.amountPaise !== undefined) return t(choice.key, { amount: rupees(choice.amountPaise) });
  if (choice.at !== undefined) return t(choice.key, { time: formatDateTime(choice.at) });
  if (typeof choice.vars.rangeKey === 'string') {
    const { rangeKey, ...bounds } = choice.vars;
    return t(choice.key, { range: t(rangeKey as string, bounds) });
  }
  return t(choice.key, choice.vars);
}
