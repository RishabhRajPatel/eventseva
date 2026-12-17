// Phase F — the vendor's finances: server reads as React Query hooks, the keys a change has to
// invalidate, and the small pure helpers the screens share.
//
// The rule the earlier phases set holds here too: **the phone never decides anything the server
// decides.** Nothing below recomputes a total the server sent — a profit worked out twice is a
// profit that can disagree with itself, and the vendor has no way of knowing which half is wrong.
// The only arithmetic here is turning a figure into a bar's height.
import { useMutation, useQuery, type QueryClient } from '@tanstack/react-query';
import type {
  BookingProfit, ExpenseCategory, FinanceReceivables, FinanceReconciliation, FinanceSummary, FinanceTransactionPage,
  PaymentMethod, TransactionKind, VendorExpense, VendorExpensePage, VendorRecurringExpense,
} from '@eventseva/app-shared';
import { api } from './api';
import { STALE } from './queries';
import type { SignedPhoto } from './upload';

/** The order they are offered in: what a tent house or a caterer actually spends on, commonest first. */
export const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'staff', 'delivery', 'transport', 'fuel', 'purchase', 'repair', 'maintenance',
  'rent', 'utilities', 'food', 'packaging', 'marketing', 'tax', 'other',
];

export const PAYMENT_METHODS: PaymentMethod[] = ['cash', 'upi', 'bank', 'card', 'other'];

export const TRANSACTION_KINDS: TransactionKind[] = [
  'payment', 'cash', 'refund', 'payout', 'charge', 'commission', 'expense', 'promotion',
];

export const financeKeys = {
  all: ['finance'] as const,
  summary: (from: string, to: string) => ['finance', 'summary', from, to] as const,
  receivables: ['finance', 'receivables'] as const,
  reconciliation: ['finance', 'reconciliation'] as const,
  transactions: (from: string, to: string, kind: string, page: number) =>
    ['finance', 'transactions', from, to, kind, page] as const,
  expenses: (from: string, to: string, category: string, page: number) =>
    ['finance', 'expenses', from, to, category, page] as const,
  recurring: ['finance', 'recurring'] as const,
  bookingProfit: (bookingId: string) => ['finance', 'booking-profit', bookingId] as const,
};

/**
 * What one job made, after what it cost.
 *
 * Only worth asking once the work has happened: a booking still ahead has no costs tagged to it
 * yet and its margin is just the price less commission, which the booking screen already shows.
 */
export function useBookingProfit(bookingId: string, enabled = true) {
  return useQuery({
    queryKey: financeKeys.bookingProfit(bookingId),
    queryFn: () => api.get<BookingProfit>(`/v1/partner/finance/bookings/${bookingId}/profit`),
    staleTime: STALE.list,
    enabled,
  });
}

export function useFinanceSummary(from: string, to: string) {
  return useQuery({
    queryKey: financeKeys.summary(from, to),
    queryFn: () => api.get<FinanceSummary>('/v1/partner/finance/summary', { from, to }),
    staleTime: STALE.list,
    placeholderData: (prev) => prev,
  });
}

export function useReceivables() {
  return useQuery({
    queryKey: financeKeys.receivables,
    queryFn: () => api.get<FinanceReceivables>('/v1/partner/finance/receivables'),
    staleTime: STALE.list,
  });
}

/** STEP 5 — every rupee that moved, newest first. */
export function useTransactions(from: string, to: string, kind: TransactionKind | 'all', page = 1) {
  return useQuery({
    queryKey: financeKeys.transactions(from, to, kind, page),
    queryFn: () =>
      api.get<FinanceTransactionPage>('/v1/partner/finance/transactions', {
        from, to, page: String(page), ...(kind === 'all' ? {} : { kind }),
      }),
    staleTime: STALE.list,
    placeholderData: (prev) => prev,
  });
}

/** STEP 6 — the books checked against themselves. Read-only; it settles nothing. */
export function useReconciliation() {
  return useQuery({
    queryKey: financeKeys.reconciliation,
    queryFn: () => api.get<FinanceReconciliation>('/v1/partner/finance/reconciliation'),
    staleTime: STALE.profile,
  });
}

/**
 * The same numbers as a CSV.
 *
 * Fetched as text and handed to the share sheet rather than written to disk: the app has no file
 * picker and no storage permission, and a vendor sending the file to their accountant on WhatsApp
 * is what this is actually for. The route returns a real `text/csv` body, so the same URL opens as
 * a download from a browser when the panel or the website wants one.
 */
export function fetchExport(from: string, to: string, what: 'transactions' | 'expenses', kind?: TransactionKind) {
  return api.getText('/v1/partner/finance/export', { from, to, what, ...(kind ? { kind } : {}) });
}

export function useExpenses(from: string, to: string, category: ExpenseCategory | 'all', page = 1) {
  return useQuery({
    queryKey: financeKeys.expenses(from, to, category, page),
    queryFn: () =>
      api.get<VendorExpensePage>('/v1/partner/finance/expenses', {
        from, to, page: String(page), ...(category === 'all' ? {} : { category }),
      }),
    staleTime: STALE.list,
    placeholderData: (prev) => prev,
  });
}

export interface ExpenseDraft {
  category: ExpenseCategory;
  amountPaise: number;
  spentOn: string;
  payee?: string;
  note?: string;
  paymentMethod?: PaymentMethod;
  bookingId?: string;
  /** Cloudinary's signed reply for the bill, which the server checks; `null` takes it off again. */
  receipt?: SignedPhoto | null;
}

export function useSaveExpense(id?: string) {
  return useMutation({
    mutationFn: (body: Partial<ExpenseDraft>) =>
      id
        ? api.patch<VendorExpense>(`/v1/partner/finance/expenses/${id}`, body)
        : api.post<VendorExpense>('/v1/partner/finance/expenses', body),
  });
}

export function useDeleteExpense() {
  return useMutation({ mutationFn: (id: string) => api.delete<void>(`/v1/partner/finance/expenses/${id}`) });
}

// ----------------------------------------------------------------- repeating costs

/**
 * The standing costs: ₹8,000 of rent on the 5th, typed once instead of twelve times.
 *
 * A schedule is an instruction, not an expense. The server writes an ordinary expense row from it
 * on its day, so everything else on these screens — the book, the P&L, the export — reads those
 * rows and never this list.
 */
export function useRecurring() {
  return useQuery({
    queryKey: financeKeys.recurring,
    queryFn: () => api.get<{ items: VendorRecurringExpense[] }>('/v1/partner/finance/recurring'),
    staleTime: STALE.list,
  });
}

export interface RecurringDraft {
  category: ExpenseCategory;
  amountPaise: number;
  dayOfMonth: number;
  startsOn: string;
  endsOn?: string | null;
  payee?: string;
  note?: string;
  paymentMethod?: PaymentMethod;
}

export function useSaveRecurring(id?: string) {
  return useMutation({
    mutationFn: (body: Partial<RecurringDraft>) =>
      id
        ? api.patch<VendorRecurringExpense>(`/v1/partner/finance/recurring/${id}`, body)
        : api.post<VendorRecurringExpense>('/v1/partner/finance/recurring', body),
  });
}

/**
 * Stops one. Deliberately not a delete, and the server agrees: the months it has already written
 * stay in the book as ordinary expenses, and the schedule stays as the explanation of what they
 * were.
 */
export function useStopRecurring() {
  return useMutation({ mutationFn: (id: string) => api.delete<VendorRecurringExpense>(`/v1/partner/finance/recurring/${id}`) });
}

/**
 * Everything a change to the book can move. The summary is keyed by range, so the whole `finance`
 * tree goes rather than one range: an expense dated last month changes a window the screen is not
 * looking at, and a stale total there is the kind of wrong nobody notices.
 */
export function invalidateFinance(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: financeKeys.all });
}

/** Paise from what was typed in rupees. `"1,250.50"` → `125050`; anything unreadable → `null`. */
export function paiseFromRupees(text: string): number | null {
  const cleaned = text.replace(/[,\s₹]/g, '');
  if (!/^\d{1,8}(\.\d{0,2})?$/.test(cleaned)) return null;
  const paise = Math.round(Number(cleaned) * 100);
  return Number.isFinite(paise) && paise > 0 ? paise : null;
}

/**
 * Bar heights for the profit chart, as a share of the biggest figure in it — whichever grain the
 * vendor is looking at.
 *
 * Losses are drawn too. A period that lost money is the one the vendor most needs to see, and a
 * chart that only drew the positive ones would quietly hide it — so the scale is taken from the
 * largest *magnitude*, and `negative` says which way the bar points.
 */
export function periodBars<T extends { profitPaise: number }>(periods: T[], height = 72) {
  const peak = Math.max(1, ...periods.map((p) => Math.abs(p.profitPaise)));
  return periods.map((p) => ({
    ...p,
    negative: p.profitPaise < 0,
    height: Math.max(2, Math.round((Math.abs(p.profitPaise) / peak) * height)),
  }));
}
