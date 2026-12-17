// Phase F — the Partner app's money screens.
//
// Two things are worth protecting here, and they are the two the server was built around.
//
// First, **the phone never recomputes a total.** Every figure on these screens is the one the
// server sent; a profit worked out twice can disagree with itself and the vendor has no way to tell
// which half is wrong. So the tests feed deliberately *inconsistent* numbers in places and check
// the screen still shows what it was given rather than quietly fixing it.
//
// Second, **what is not income has to look like it is not income.** GST and deposits are the
// vendor's to hold and not to keep, and a screen that put them anywhere near the profit figure
// would be lying in the most expensive possible direction.
import { Share } from 'react-native';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import {
  ApiError, todayIst,
  type FinancePeriod, type FinanceReceivables, type FinanceReconciliation, type FinanceSummary,
  type FinanceTransactionPage, type VendorExpensePage, type VendorRecurringExpense,
} from '@eventseva/app-shared';
import { api } from '../lib/api';
import { paiseFromRupees, periodBars } from '../lib/finance';
import FinanceScreen from '../app/finance/index';
import ExpenseBookScreen from '../app/finance/expenses';
import ExpenseFormScreen from '../app/finance/expense';
import ReceivablesScreen from '../app/finance/receivables';
import RecurringScreen from '../app/finance/recurring/index';
import RecurringFormScreen from '../app/finance/recurring/form';
import TransactionsScreen from '../app/finance/transactions';
import { renderScreen } from './render';
import { expoRouterMock, router } from './routerMock';

jest.mock('expo-router', () => require('./routerMock').expoRouterMock);
jest.mock('../hooks/useIsTablet', () => ({ useIsTablet: () => false }));
// Every Button press fires a haptic, whose promise settles after the test that caused it unless it
// is stubbed — a stray floating promise is enough to break the render that comes next.
jest.mock('expo-haptics', () => ({
  selectionAsync: jest.fn(async () => undefined),
  impactAsync: jest.fn(async () => undefined),
  notificationAsync: jest.fn(async () => undefined),
  ImpactFeedbackStyle: { Light: 'light' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('../lib/api', () => ({
  api: { get: jest.fn(), getText: jest.fn(), post: jest.fn(), patch: jest.fn(), put: jest.fn(), delete: jest.fn() },
  onSessionEnded: jest.fn(),
}));
// Writing a file and opening a share sheet are the two things a test machine cannot do.
let mockFileName = '';
const mockWriteFile = jest.fn();
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache/' },
  File: class {
    uri: string;
    constructor(_dir: unknown, name: string) {
      mockFileName = name;
      this.uri = `file:///cache/${name}`;
    }
    create() {}
    write(text: string) { mockWriteFile(text); }
  },
}));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn(async () => undefined) }));

const get = api.get as jest.Mock;
const getText = api.getText as jest.Mock;
const post = api.post as jest.Mock;
const patch = api.patch as jest.Mock;
const del = api.delete as jest.Mock;
const params = expoRouterMock.useLocalSearchParams as jest.Mock;
const isSharingAvailable = jest.requireMock('expo-sharing').isAvailableAsync as jest.Mock;
const shareFile = jest.requireMock('expo-sharing').shareAsync as jest.Mock;

/**
 * Days against the real clock, not a frozen one.
 *
 * The clock is deliberately *not* faked here. Fake timers stop React Query resolving under this
 * renderer, which `delivery.test.tsx` already records the hard way: a screen that never finishes
 * mounting takes every test after it down. So what is asserted is the shape of the window — thirty
 * days ending today — rather than two dates that only hold on one particular afternoon.
 */
const day = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const period = (over: Partial<FinancePeriod> = {}): FinancePeriod => ({
  bookings: 3, bookedPaise: 475_000, collectedPaise: 300_000, expensesPaise: 227_450, profitPaise: 247_550, ...over,
});

const summary = (over: Partial<FinanceSummary> = {}): FinanceSummary => ({
  from: day(-29),
  to: day(0),
  days: 30,
  basis: 'event_day',
  booked: {
    bookings: 6, confirmed: 4, completed: 2, cancelled: 1,
    grossValuePaise: 1_062_000, cancelledValuePaise: 150_000, taxPaise: 162_000, depositPaise: 50_000,
  },
  collected: {
    onlinePaise: 400_000, cashPaise: 120_000, couponFundedPaise: 30_000, capturedPaise: 550_000,
    refundedPaise: 40_000, refundsPendingPaise: 0, netCollectedPaise: 510_000, depositsHeldPaise: 50_000,
  },
  income: { bookings: 6, serviceRevenuePaise: 900_000, extraChargesPaise: 90_000, refundsPaise: 40_000, netRevenuePaise: 950_000 },
  expenses: {
    commissionPaise: 90_000,
    repairPaise: 45_000,
    promotionPaise: 19_900,
    recordedPaise: 300_000,
    totalPaise: 454_900,
    byCategory: [
      { category: 'staff', amountPaise: 200_000, count: 3, derived: false },
      { category: 'fuel', amountPaise: 100_000, count: 2, derived: false },
      { category: 'commission', amountPaise: 90_000, count: 6, derived: true },
      { category: 'damage_repair', amountPaise: 45_000, count: 1, derived: true },
      { category: 'promotion', amountPaise: 19_900, count: 1, derived: true },
    ],
  },
  profit: {
    grossBookingValuePaise: 1_062_000,
    capturedRevenuePaise: 550_000,
    refundsPaise: 40_000,
    vendorPayablePaise: 240_000,
    commissionPaise: 90_000,
    businessExpensesPaise: 364_900,
    estimatedOperatingProfitPaise: 495_100,
    netProfitPaise: 495_100,
    marginPercent: 52.1,
  },
  held: { taxCollectedPaise: 162_000, depositsPaise: 50_000 },
  series: {
    daily: [period({ profitPaise: 195_100 }), period({ profitPaise: 300_000 })].map((p, i) => ({ ...p, day: day(i - 1) })),
    weekly: [{ ...period({ profitPaise: 495_100 }), period: day(-6) }],
    monthly: [
      { ...period({ bookedPaise: 350_000, expensesPaise: 154_900, profitPaise: 195_100 }), period: '2026-10' },
      { ...period({ bookedPaise: 600_000, expensesPaise: 300_000, profitPaise: 300_000 }), period: '2026-11' },
    ],
  },
  monthly: [
    { month: '2026-10', revenuePaise: 350_000, expensesPaise: 154_900, profitPaise: 195_100 },
    { month: '2026-11', revenuePaise: 600_000, expensesPaise: 300_000, profitPaise: 300_000 },
  ],
  ...over,
});

/** The STEP 4 block with one or two figures moved; the rest stay as the fixture has them. */
const profitOf = (over: Partial<FinanceSummary['profit']>): FinanceSummary['profit'] => ({ ...summary().profit, ...over });

const ledger = (over: Partial<FinanceTransactionPage> = {}): FinanceTransactionPage => ({
  total: 3,
  page: 1,
  pageSize: 50,
  hasMore: false,
  items: [
    { at: '2026-11-24T06:30:00Z', kind: 'payment', direction: 'in', amountPaise: 375_000, bookingId: 'b1', detail: 'advance', reference: 'pay_1', status: 'paid' },
    { at: '2026-11-23T06:30:00Z', kind: 'expense', direction: 'out', amountPaise: 50_000, bookingId: null, detail: 'fuel', reference: 'Shanti Petrol Pump', status: 'recorded' },
    { at: '2026-11-22T06:30:00Z', kind: 'refund', direction: 'out', amountPaise: 20_000, bookingId: 'b2', detail: 'cancellation', reference: null, status: 'processed' },
  ],
  ...over,
});

const reconciled = (over: Partial<FinanceReconciliation> = {}): FinanceReconciliation => ({
  ok: true,
  checkedAt: '2026-11-25T06:30:00Z',
  checks: [
    { check: 'confirmed_without_payment', description: 'Online bookings marked confirmed with no captured advance', ok: true, count: 0, sample: [] },
    { check: 'duplicate_payments', description: 'The same gateway payment recorded more than once', ok: true, count: 0, sample: [] },
  ],
  ...over,
});

const book = (over: Partial<VendorExpensePage> = {}): VendorExpensePage => ({
  total: 2,
  totalPaise: 300_000,
  page: 1,
  pageSize: 50,
  items: [
    {
      id: 'e1', category: 'staff', amountPaise: 200_000, spentOn: '2026-11-20', payee: 'Ramesh', note: '4 helpers',
      paymentMethod: 'cash', bookingId: null, receiptPhotoId: null, createdAt: '2026-11-20T10:00:00Z', updatedAt: '2026-11-20T10:00:00Z',
    },
    {
      id: 'e2', category: 'fuel', amountPaise: 100_000, spentOn: '2026-11-18', payee: null, note: null,
      paymentMethod: 'upi', bookingId: 'b1', receiptPhotoId: null, createdAt: '2026-11-18T10:00:00Z', updatedAt: '2026-11-18T10:00:00Z',
    },
  ],
  ...over,
});

const owed = (over: Partial<FinanceReceivables> = {}): FinanceReceivables => ({
  payouts: { totalPaise: 240_000, scheduledPaise: 200_000, processingPaise: 40_000, heldPaise: 0, failedPaise: 0, count: 3, nextReleaseAt: '2026-11-27T04:30:00Z' },
  fromCustomers: {
    totalPaise: 1_125_000,
    count: 2,
    items: [
      { id: 'b1', day: '2026-11-22', payMode: 'online', status: 'confirmed', eventTitle: 'Shaadi', itemTitle: 'Wedding DJ', kind: 'collect_at_event', outstandingPaise: 1_125_000 },
      { id: 'b2', day: '2026-11-19', payMode: 'cash', status: 'confirmed', eventTitle: 'Tilak', itemTitle: 'Tent', kind: 'cash', outstandingPaise: 0 },
    ],
  },
  commissionDue: { amountPaise: 150_000, count: 1 },
  unagreedCharges: { amountPaise: 90_000, count: 1 },
  refundsInFlight: { amountPaise: 0, count: 0 },
  ...over,
});

function mockApi(routes: Record<string, unknown>) {
  get.mockImplementation(async (path: string) => {
    if (path in routes) return routes[path];
    throw new ApiError(404, 'NOT_FOUND', `no mock for ${path}`);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  params.mockReturnValue({});
});

// ------------------------------------------------------------------ helpers

describe('rupees typed in become paise', () => {
  it('takes what a bill actually looks like, and refuses what is not a number', () => {
    expect(paiseFromRupees('500')).toBe(50_000);
    expect(paiseFromRupees('1,250.50')).toBe(125_050);
    expect(paiseFromRupees(' ₹ 99.9 ')).toBe(9_990);
    // Rounding, not truncation: 0.005 of a rupee is half a paisa and has to land somewhere.
    expect(paiseFromRupees('10.555')).toBeNull();
    expect(paiseFromRupees('')).toBeNull();
    expect(paiseFromRupees('0')).toBeNull();
    expect(paiseFromRupees('-50')).toBeNull();
    expect(paiseFromRupees('abc')).toBeNull();
  });
});

describe('the profit chart', () => {
  it('draws a losing period below the line, scaled against the biggest one either way', () => {
    const bars = periodBars([{ profitPaise: -100_000 }, { profitPaise: 200_000 }, { profitPaise: 0 }], 100);
    expect(bars[0]).toMatchObject({ negative: true, height: 50 });
    expect(bars[1]).toMatchObject({ negative: false, height: 100 });
    // A flat month still gets a sliver, so the row of bars has no holes in it.
    expect(bars[2]).toMatchObject({ negative: false, height: 2 });
  });
});

// ------------------------------------------------------------------ the P&L

describe('Profit & loss', () => {
  it('shows the profit, what came in, what went out, and the margin', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    expect(await screen.findByTestId('finance-profit')).toHaveTextContent('₹4,951');
    expect(screen.getByTestId('finance-in')).toHaveTextContent('₹9,500');
    expect(screen.getByTestId('finance-out')).toHaveTextContent('₹4,549');
    expect(screen.getByText('52.1% of what came in')).toBeTruthy();
    expect(screen.getByText('Profit')).toBeTruthy();
  });

  it('calls a loss a loss, rather than printing a minus sign', async () => {
    mockApi({
      '/v1/partner/finance/summary': summary({
        income: { bookings: 1, serviceRevenuePaise: 100_000, extraChargesPaise: 0, refundsPaise: 0, netRevenuePaise: 100_000 },
        profit: profitOf({ netProfitPaise: -354_900, estimatedOperatingProfitPaise: -354_900, marginPercent: -354.9 }),
      }),
    });
    await renderScreen(<FinanceScreen />);
    expect(await screen.findByTestId('finance-profit')).toHaveTextContent('₹3,549');
    expect(screen.getByText('Loss')).toBeTruthy();
  });

  it('says nothing rather than zero when there is no margin to report', async () => {
    mockApi({
      '/v1/partner/finance/summary': summary({
        income: { bookings: 0, serviceRevenuePaise: 0, extraChargesPaise: 0, refundsPaise: 0, netRevenuePaise: 0 },
        profit: profitOf({ netProfitPaise: 0, estimatedOperatingProfitPaise: 0, marginPercent: null }),
      }),
    });
    await renderScreen(<FinanceScreen />);
    expect(await screen.findByText('Nothing came in yet')).toBeTruthy();
  });

  /** The whole point of the phase: tax and deposits are shown, and shown as *not* earnings. */
  it('keeps GST and deposits out of the profit and says why', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    await screen.findByTestId('finance-held');
    expect(screen.getByText('GST collected')).toBeTruthy();
    expect(screen.getByText('₹1,620')).toBeTruthy();
    expect(screen.getByText('Security deposits')).toBeTruthy();
    expect(screen.getByText('This money is not yours to keep, so it is left out of profit.')).toBeTruthy();
    // And neither figure is anywhere near the headline.
    expect(screen.getByTestId('finance-profit')).toHaveTextContent('₹4,951');
  });

  it('breaks the spending down, and marks the three it worked out itself', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    await screen.findByTestId('expense-cat-staff');
    expect(screen.getByText('Staff & labour')).toBeTruthy();
    expect(screen.getByTestId('expense-cat-commission')).toBeTruthy();
    expect(screen.getAllByText('EventSeva commission').length).toBeGreaterThan(0);
    expect(screen.getByText('Damage repairs')).toBeTruthy();
    expect(screen.getByText(/Commission, damage repairs and featured listings are counted for you/)).toBeTruthy();
  });

  /**
   * The screen is a window onto the server's arithmetic, not a second opinion on it. Given totals
   * that do not add up it shows them anyway — because the alternative is a screen that silently
   * corrects a server bug and leaves nobody able to see it.
   */
  it('shows the server’s totals even when they do not add up', async () => {
    mockApi({ '/v1/partner/finance/summary': summary({ profit: profitOf({ netProfitPaise: 1, estimatedOperatingProfitPaise: 1, marginPercent: 0.1 }) }) });
    await renderScreen(<FinanceScreen />);
    expect(await screen.findByTestId('finance-profit')).toHaveTextContent('₹0.01');
    expect(screen.getByTestId('finance-in')).toHaveTextContent('₹9,500');
  });

  it('asks for a different window when one is picked', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    await screen.findByTestId('finance-profit');
    expect(get).toHaveBeenCalledWith('/v1/partner/finance/summary', { from: day(-29), to: day(0) });

    fireEvent.press(screen.getByText('1 year'));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/v1/partner/finance/summary', { from: day(-364), to: day(0) }));
    // Ends on a screen that has finished reacting; a half-applied render left behind under this
    // renderer stops the *next* test's screen mounting at all.
    await screen.findByTestId('finance-profit');
  });

  it('says which day its money is counted by, so two screens disagreeing is not a mystery', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    expect(await screen.findByText(/Counted by the event day/)).toBeTruthy();
  });

  /**
   * One press per test, deliberately.
   *
   * Two presses in one test leave an act() scope still settling when the test ends, and under this
   * renderer that stops the *next* test's screen mounting at all — the same trap `damage.test.tsx`
   * and `delivery.test.tsx` already document from the other direction.
   */
  it('opens the expense book', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    fireEvent.press(await screen.findByTestId('open-expense-book'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/finance/expenses'));
  });

  it('opens the money owed', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    fireEvent.press(await screen.findByTestId('open-receivables'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/finance/receivables'));
  });
});

// --------------------------------------------- booked against actually received

describe('Booked vs received', () => {
  /**
   * The distinction STEP 2 turns on. A vendor whose profit looks healthy and whose bank account
   * does not is looking at the gap between these two numbers, so both have to be on the screen.
   */
  it('shows what was booked and how much of it actually arrived', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    await screen.findByTestId('finance-collected');
    expect(screen.getByText('Booked this period')).toBeTruthy();
    expect(screen.getAllByText('₹10,620').length).toBeGreaterThan(0);
    expect(screen.getByText('Received online')).toBeTruthy();
    expect(screen.getByText('₹4,000')).toBeTruthy();
    expect(screen.getByTestId('finance-collected-net')).toHaveTextContent('₹5,100');
    expect(screen.getByText(/A payment that was started and never completed is not/)).toBeTruthy();
  });

  it('names the part of an advance EventSeva funded, rather than crediting the customer with it', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    await screen.findByTestId('finance-collected');
    expect(screen.getByText('Of which EventSeva funded (coupon)')).toBeTruthy();
    expect(screen.getByText('₹300')).toBeTruthy();
  });

  it('shows what cancelled bookings would have been worth, outside the revenue', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    await screen.findByTestId('finance-in');
    expect(screen.getByText('Cancelled (1)')).toBeTruthy();
    // And the revenue is still what it was: a cancelled booking is not income.
    expect(screen.getByTestId('finance-in')).toHaveTextContent('₹9,500');
  });

  it('puts STEP 4’s figures side by side and says how profit is worked out', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    await screen.findByTestId('finance-metrics');
    expect(screen.getByText('Gross booking value')).toBeTruthy();
    expect(screen.getByText('Captured revenue')).toBeTruthy();
    expect(screen.getByText('Owed to you by EventSeva')).toBeTruthy();
    expect(screen.getByTestId('finance-operating-profit')).toHaveTextContent('₹4,951');
    expect(screen.getByText(/Booked revenue \(without GST, after refunds and agreed charges\)/)).toBeTruthy();
  });

  it('switches the chart between days, weeks and months', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    // Months by default: two bars, keyed by month.
    expect(await screen.findByTestId('finance-bar-2026-10')).toBeTruthy();
    fireEvent.press(screen.getByText('Weekly'));
    await waitFor(() => expect(screen.getByTestId(`finance-bar-${day(-6)}`)).toBeTruthy());
  });

  it('opens the money history', async () => {
    mockApi({ '/v1/partner/finance/summary': summary() });
    await renderScreen(<FinanceScreen />);
    fireEvent.press(await screen.findByTestId('open-transactions'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/finance/transactions'));
  });
});

// ------------------------------------------------------------- the money history

describe('Money history', () => {
  const routes = { '/v1/partner/finance/transactions': ledger(), '/v1/partner/finance/reconciliation': reconciled() };

  it('lists every kind of movement, newest first, with its direction', async () => {
    mockApi(routes);
    await renderScreen(<TransactionsScreen />);
    expect(await screen.findByText('Payment received · advance')).toBeTruthy();
    expect(screen.getByText('+₹3,750')).toBeTruthy();
    expect(screen.getByText('Expense · fuel')).toBeTruthy();
    expect(screen.getByText('−₹500')).toBeTruthy();
    expect(screen.getByText('Refund · cancellation')).toBeTruthy();
  });

  it('filters by what kind of money it was', async () => {
    mockApi(routes);
    await renderScreen(<TransactionsScreen />);
    await screen.findByText('Payment received · advance');
    fireEvent.press(screen.getByTestId('kind-refund'));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/v1/partner/finance/transactions', expect.objectContaining({ kind: 'refund', page: '1' })),
    );
  });

  it('says the books reconcile when they do', async () => {
    mockApi(routes);
    await renderScreen(<TransactionsScreen />);
    expect(await screen.findByTestId('reconciliation-ok')).toBeTruthy();
    expect(screen.getByText('Your payments, refunds, payouts and commission all reconcile.')).toBeTruthy();
  });

  /** A failing check is named, not hidden behind a number: it is something to go and look at. */
  it('names a check that did not pass', async () => {
    mockApi({
      ...routes,
      '/v1/partner/finance/reconciliation': reconciled({
        ok: false,
        checks: [
          { check: 'duplicate_payments', description: 'The same gateway payment recorded more than once', ok: false, count: 2, sample: ['p1', 'p2'] },
          { check: 'confirmed_without_payment', description: 'Online bookings marked confirmed with no captured advance', ok: true, count: 0, sample: [] },
        ],
      }),
    });
    await renderScreen(<TransactionsScreen />);
    expect(await screen.findByTestId('reconciliation-warning')).toBeTruthy();
    expect(screen.getByText('1 check needs looking at')).toBeTruthy();
    expect(screen.getByText('The same gateway payment recorded more than once')).toBeTruthy();
  });

  it('pages back through the older movements', async () => {
    mockApi({ ...routes, '/v1/partner/finance/transactions': ledger({ hasMore: true, total: 120 }) });
    await renderScreen(<TransactionsScreen />);
    await screen.findByText('Payment received · advance');
    fireEvent.press(screen.getByTestId('page-next'));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/v1/partner/finance/transactions', expect.objectContaining({ page: '2' })),
    );
  });

  it('an empty history says what will appear in it', async () => {
    mockApi({ ...routes, '/v1/partner/finance/transactions': ledger({ items: [], total: 0 }) });
    await renderScreen(<TransactionsScreen />);
    expect(await screen.findByText('Nothing has moved yet.')).toBeTruthy();
  });

  /**
   * The file comes from the server, not from the phone. A spreadsheet assembled on the client
   * would be a second implementation of the same arithmetic, free to disagree with the screen
   * above it — and it is the file that gets sent to an accountant.
   */
  /**
   * Written to a real `.csv` and handed to the share sheet as a file. It used to go as the *body of
   * a message*, which a year of a tent house's transactions turns into a wall of text that a
   * messaging app truncates and no spreadsheet will open.
   */
  it('saves the window as a spreadsheet file, and asks the server for it rather than building one', async () => {
    mockApi(routes);
    getText.mockResolvedValue('at,kind,amountPaise\r\n2026-11-24,payment,375000\r\n');
    await renderScreen(<TransactionsScreen />);
    await screen.findByText('Payment received · advance');
    fireEvent.press(screen.getByTestId('export-csv'));

    await waitFor(() =>
      expect(getText).toHaveBeenCalledWith('/v1/partner/finance/export', expect.objectContaining({ what: 'transactions' })),
    );
    await waitFor(() => expect(mockWriteFile).toHaveBeenCalledWith(expect.stringContaining('at,kind,amountPaise')));
    // The window is in the file's name, not only in its rows.
    expect(mockFileName).toMatch(/^transactions-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(shareFile).toHaveBeenCalledWith(expect.stringContaining(mockFileName), expect.objectContaining({ mimeType: 'text/csv' }));
  });

  /** A platform that cannot share a file still gets the old text share rather than nothing. */
  it('falls back to sharing the text where a file cannot be shared', async () => {
    mockApi(routes);
    getText.mockResolvedValue('at,kind\r\n2026-11-24,payment\r\n');
    isSharingAvailable.mockResolvedValue(false);
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    await renderScreen(<TransactionsScreen />);
    await screen.findByText('Payment received · advance');
    fireEvent.press(screen.getByTestId('export-csv'));

    await waitFor(() => expect(share).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('at,kind') })));
    expect(mockWriteFile).not.toHaveBeenCalled();
    share.mockRestore();
    isSharingAvailable.mockResolvedValue(true);
  });
});

// ------------------------------------------------------------- the expense book

describe('Expense book', () => {
  it('lists what was spent, newest first, with the total for the filter', async () => {
    mockApi({ '/v1/partner/finance/expenses': book() });
    await renderScreen(<ExpenseBookScreen />);
    expect(await screen.findByTestId('expense-total')).toHaveTextContent('₹3,000');
    expect(screen.getByText('Staff & labour · Ramesh')).toBeTruthy();
    expect(screen.getByText(/4 helpers/)).toBeTruthy();
    expect(screen.getByTestId('expense-e2')).toBeTruthy();
    // The one pinned to a booking says so.
    expect(screen.getByText('For one booking')).toBeTruthy();
  });

  it('filters by what the money was for', async () => {
    mockApi({ '/v1/partner/finance/expenses': book() });
    await renderScreen(<ExpenseBookScreen />);
    await screen.findByTestId('expense-e1');
    fireEvent.press(screen.getByTestId('filter-fuel'));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/v1/partner/finance/expenses', expect.objectContaining({ category: 'fuel', page: '1' })),
    );
  });

  it('an empty book says what to do about it', async () => {
    mockApi({ '/v1/partner/finance/expenses': book({ items: [], total: 0, totalPaise: 0 }) });
    await renderScreen(<ExpenseBookScreen />);
    expect(await screen.findByText('No expenses written down yet.')).toBeTruthy();
    expect(screen.getByText(/the profit figure becomes a real one/)).toBeTruthy();
  });

  it('opens the form for a new cost', async () => {
    mockApi({ '/v1/partner/finance/expenses': book() });
    await renderScreen(<ExpenseBookScreen />);
    fireEvent.press(await screen.findByTestId('add-expense'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/finance/expense'));
  });

  it('opens the form for an existing one', async () => {
    mockApi({ '/v1/partner/finance/expenses': book() });
    await renderScreen(<ExpenseBookScreen />);
    fireEvent.press(await screen.findByTestId('expense-e1'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/finance/expense?id=e1'));
  });
});

// ------------------------------------------------------------- writing one down

describe('Adding an expense', () => {
  /**
   * Under this renderer a state change from `fireEvent` is not applied before the next line runs —
   * a form filled in with four events in a row submits with the first field still empty. So each
   * step waits for the change it made to be on screen before the next one is typed, which is also
   * the only way the test ends up pressing Save against the form a person would be looking at.
   */
  const typed = async (testID: string, value: string) => {
    fireEvent.changeText(screen.getByTestId(testID), value);
    await waitFor(() => expect(screen.getByTestId(testID).props.value).toBe(value));
  };
  const picked = async (testID: string) => {
    fireEvent.press(screen.getByTestId(testID));
    await waitFor(() => undefined);
  };

  it('sends paise, not the rupees that were typed', async () => {
    mockApi({ '/v1/partner/finance/expenses': book({ items: [], total: 0, totalPaise: 0 }) });
    post.mockResolvedValue(book().items[0]);
    await renderScreen(<ExpenseFormScreen />);

    await screen.findByTestId('pick-category-fuel');
    await picked('pick-category-fuel');
    await typed('expense-amount', '1,250.50');
    await typed('expense-payee', 'Shanti Petrol Pump');
    await picked('pick-method-upi');
    fireEvent.press(screen.getByTestId('expense-save'));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/partner/finance/expenses', {
        category: 'fuel',
        amountPaise: 125_050,
        spentOn: day(0),
        payee: 'Shanti Petrol Pump',
        note: undefined,
        paymentMethod: 'upi',
      }),
    );
  });

  it('will not send an amount that is not an amount, or a cost with no reason', async () => {
    mockApi({ '/v1/partner/finance/expenses': book({ items: [], total: 0, totalPaise: 0 }) });
    await renderScreen(<ExpenseFormScreen />);

    await screen.findByTestId('pick-category-staff');
    fireEvent.press(screen.getByTestId('expense-save'));
    expect(await screen.findByTestId('category-error')).toBeTruthy();
    expect(screen.getByText('Enter an amount in rupees')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();

    // A reason and something that is not a number is still not something to send.
    await picked('pick-category-staff');
    await typed('expense-amount', 'paanch hazaar');
    fireEvent.press(screen.getByTestId('expense-save'));
    await waitFor(() => expect(screen.getByText('Enter an amount in rupees')).toBeTruthy());
    expect(post).not.toHaveBeenCalled();
  });

  /** The server refuses a future day; the screen says so before the vendor is told "no" by the API. */
  it('refuses a day that has not happened', async () => {
    mockApi({ '/v1/partner/finance/expenses': book({ items: [], total: 0, totalPaise: 0 }) });
    await renderScreen(<ExpenseFormScreen />);
    await screen.findByTestId('pick-category-staff');
    await picked('pick-category-staff');
    await typed('expense-amount', '500');
    await typed('expense-day', day(5));
    fireEvent.press(screen.getByTestId('expense-save'));

    expect(await screen.findByText('That day has not happened yet')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('fills the form from the row being edited and patches it', async () => {
    params.mockReturnValue({ id: 'e1' });
    mockApi({ '/v1/partner/finance/expenses': book() });
    patch.mockResolvedValue({ ...book().items[0], amountPaise: 180_000 });
    await renderScreen(<ExpenseFormScreen />);

    await waitFor(() => expect(screen.getByTestId('expense-amount').props.value).toBe('2000'));
    expect(screen.getByTestId('expense-payee').props.value).toBe('Ramesh');

    await typed('expense-amount', '1800');
    fireEvent.press(screen.getByTestId('expense-save'));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith('/v1/partner/finance/expenses/e1', expect.objectContaining({ amountPaise: 180_000, category: 'staff' })),
    );
  });

  it('asks before deleting, and says what it will do to the profit', async () => {
    params.mockReturnValue({ id: 'e1' });
    mockApi({ '/v1/partner/finance/expenses': book() });
    del.mockResolvedValue(undefined);
    await renderScreen(<ExpenseFormScreen />);

    fireEvent.press(await screen.findByTestId('expense-delete'));
    expect(await screen.findByText('Delete this expense?')).toBeTruthy();
    // Waited for rather than read on the same tick: the dialog's title and the sentence under it
    // do not always land in one render, and this test failed roughly two runs in three on that.
    expect(await screen.findByText('Your profit for that month will go back up by ₹2,000.')).toBeTruthy();

    fireEvent.press(screen.getByTestId('confirm-yes'));
    await waitFor(() => expect(del).toHaveBeenCalledWith('/v1/partner/finance/expenses/e1'));
  });

  it('a new cost has no delete button to press', async () => {
    mockApi({ '/v1/partner/finance/expenses': book({ items: [], total: 0, totalPaise: 0 }) });
    await renderScreen(<ExpenseFormScreen />);
    await screen.findByTestId('pick-category-fuel');
    expect(screen.queryByTestId('expense-delete')).toBeNull();
  });
});

// ------------------------------------------------------------- what is still owed

describe('Money owed', () => {
  it('shows what EventSeva owes, when it lands, and how it splits', async () => {
    mockApi({ '/v1/partner/finance/receivables': owed() });
    await renderScreen(<ReceivablesScreen />);
    expect(await screen.findByTestId('owed-payouts')).toHaveTextContent('₹2,400');
    expect(screen.getByTestId('payout-breakdown')).toBeTruthy();
    expect(screen.getByText('Scheduled')).toBeTruthy();
    expect(screen.getByText('₹2,000')).toBeTruthy();
    expect(screen.getByText('Being sent')).toBeTruthy();
    expect(screen.getByText('₹400')).toBeTruthy();
  });

  it('flags a payout that is stuck rather than burying it in the total', async () => {
    mockApi({
      '/v1/partner/finance/receivables': owed({
        payouts: { totalPaise: 300_000, scheduledPaise: 200_000, processingPaise: 0, heldPaise: 60_000, failedPaise: 40_000, count: 3, nextReleaseAt: null },
      }),
    });
    await renderScreen(<ReceivablesScreen />);
    expect(await screen.findByTestId('payouts-stuck')).toBeTruthy();
    expect(screen.getByText('Held')).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
  });

  it('says how each unpaid booking is meant to be collected', async () => {
    mockApi({ '/v1/partner/finance/receivables': owed() });
    await renderScreen(<ReceivablesScreen />);
    await screen.findByTestId('owed-b1');
    expect(screen.getByText('Collect on the day')).toBeTruthy();
    expect(screen.getByText(/stops showing here once the day is past/)).toBeTruthy();
    fireEvent.press(screen.getByTestId('owed-b1'));
    expect(router.push).toHaveBeenCalledWith('/booking/b1');
  });

  it('shows the money the vendor owes back, and the money nobody has agreed to', async () => {
    mockApi({ '/v1/partner/finance/receivables': owed() });
    await renderScreen(<ReceivablesScreen />);
    await screen.findByTestId('commission-due');
    expect(screen.getByText('₹1,500')).toBeTruthy();
    expect(screen.getByText('Taken out of your next payout.')).toBeTruthy();
    expect(screen.getByTestId('unagreed-charges')).toBeTruthy();
    expect(screen.getByText('₹900')).toBeTruthy();
    expect(screen.getByText('Not counted as income until the customer agrees to it.')).toBeTruthy();
  });

  it('a vendor owed nothing is told so, not shown an empty table', async () => {
    mockApi({
      '/v1/partner/finance/receivables': owed({
        payouts: { totalPaise: 0, scheduledPaise: 0, processingPaise: 0, heldPaise: 0, failedPaise: 0, count: 0, nextReleaseAt: null },
        fromCustomers: { totalPaise: 0, count: 0, items: [] },
        commissionDue: { amountPaise: 0, count: 0 },
        unagreedCharges: { amountPaise: 0, count: 0 },
      }),
    });
    await renderScreen(<ReceivablesScreen />);
    expect(await screen.findByText('No payouts on the way.')).toBeTruthy();
    expect(screen.getByText('Nothing left to collect.')).toBeTruthy();
    expect(screen.queryByTestId('commission-due')).toBeNull();
  });
});

// --------------------------------------------------------------- repeating costs

/**
 * The schedule screens.
 *
 * The thing worth protecting here is the same one the server is built around: **a schedule is an
 * instruction, not money.** Nothing on these screens adds a figure up, and nothing works out when
 * the next rent will land — the clamping and the catch-up are the server's, and a phone that
 * guessed at them would eventually disagree with the book it is describing.
 */
describe('Repeating costs', () => {
  const schedules = (over: Partial<VendorRecurringExpense>[] = []): { items: VendorRecurringExpense[] } => ({
    items: over.length
      ? (over as VendorRecurringExpense[])
      : [
        {
          id: 'r1', category: 'rent', amountPaise: 800_000, dayOfMonth: 5, payee: 'Godown, Rajrooppur', note: null,
          paymentMethod: 'cash', startsOn: '2026-11-01', endsOn: null, isActive: true,
          writtenCount: 2, lastWrittenOn: '2026-12-05', createdAt: '2026-11-01T06:00:00Z', updatedAt: '2026-11-01T06:00:00Z',
        },
        {
          id: 'r2', category: 'utilities', amountPaise: 120_000, dayOfMonth: 18, payee: null, note: null,
          paymentMethod: 'upi', startsOn: '2026-10-01', endsOn: '2026-11-30', isActive: false,
          writtenCount: 0, lastWrittenOn: null, createdAt: '2026-10-01T06:00:00Z', updatedAt: '2026-11-30T06:00:00Z',
        },
      ],
  });

  const typed = async (testID: string, value: string) => {
    fireEvent.changeText(screen.getByTestId(testID), value);
    await waitFor(() => expect(screen.getByTestId(testID).props.value).toBe(value));
  };
  const picked = async (testID: string) => {
    fireEvent.press(screen.getByTestId(testID));
    await waitFor(() => undefined);
  };

  it('lists each cost with the day it falls on and what it has written so far', async () => {
    mockApi({ '/v1/partner/finance/recurring': schedules() });
    await renderScreen(<RecurringScreen />);

    expect(await screen.findByTestId('recurring-r1')).toBeTruthy();
    expect(screen.getByText('Rent · Godown, Rajrooppur')).toBeTruthy();
    expect(screen.getByText(/Every month on day 5/)).toBeTruthy();
    expect(screen.getByText('₹8,000')).toBeTruthy();
    // What it has actually done — the question a schedule cannot answer by itself.
    expect(screen.getByText(/2 so far/)).toBeTruthy();
    expect(screen.getByText('Nothing written yet')).toBeTruthy();
    // And one that was stopped says so instead of quietly looking live.
    expect(screen.getByText('Stopped')).toBeTruthy();
  });

  it('an empty list says what this is for', async () => {
    mockApi({ '/v1/partner/finance/recurring': { items: [] } });
    await renderScreen(<RecurringScreen />);
    expect(await screen.findByText('No repeating costs yet.')).toBeTruthy();
    expect(screen.getByText(/Godown rent, a loan instalment/)).toBeTruthy();
  });

  it('opens the form for a new one and for an existing one', async () => {
    mockApi({ '/v1/partner/finance/recurring': schedules() });
    await renderScreen(<RecurringScreen />);

    // The footer button is on screen before the list has arrived, so the row is waited for first.
    const row = await screen.findByTestId('recurring-r1');
    fireEvent.press(screen.getByTestId('add-recurring'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/finance/recurring/form'));
    fireEvent.press(row);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/finance/recurring/form?id=r1'));
  });

  it('is reachable from the expense book', async () => {
    mockApi({ '/v1/partner/finance/expenses': book() });
    await renderScreen(<ExpenseBookScreen />);
    fireEvent.press(await screen.findByTestId('open-recurring'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/finance/recurring'));
  });

  it('sends paise, the day tapped, and "no end" as an end that was cleared', async () => {
    mockApi({ '/v1/partner/finance/recurring': { items: [] } });
    post.mockResolvedValue(schedules().items[0]);
    await renderScreen(<RecurringFormScreen />);

    await screen.findByTestId('pick-category-rent');
    await picked('pick-category-rent');
    await typed('recurring-amount', '8,000');
    await picked('pick-day-5');
    await typed('recurring-payee', 'Godown, Rajrooppur');
    fireEvent.press(screen.getByTestId('recurring-save'));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/partner/finance/recurring', {
        category: 'rent',
        amountPaise: 800_000,
        dayOfMonth: 5,
        startsOn: `${day(0).slice(0, 8)}01`,
        endsOn: null,
        payee: 'Godown, Rajrooppur',
        note: undefined,
        paymentMethod: 'cash',
      }),
    );
  });

  it('says what a short month does to the 31st, and only when it matters', async () => {
    mockApi({ '/v1/partner/finance/recurring': { items: [] } });
    await renderScreen(<RecurringFormScreen />);

    await screen.findByTestId('pick-day-1');
    expect(screen.queryByTestId('short-month-note')).toBeNull();
    await picked('pick-day-31');
    expect(await screen.findByTestId('short-month-note')).toBeTruthy();
    expect(screen.getByText(/the 31st is the 28th in February/)).toBeTruthy();
  });

  it('will not send a cost with no reason, no amount, or an end before its start', async () => {
    mockApi({ '/v1/partner/finance/recurring': { items: [] } });
    await renderScreen(<RecurringFormScreen />);

    await screen.findByTestId('pick-category-rent');
    fireEvent.press(screen.getByTestId('recurring-save'));
    expect(await screen.findByTestId('category-error')).toBeTruthy();
    expect(screen.getByText('Enter an amount in rupees')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();

    // A complete form, with an end in the month before it begins.
    await picked('pick-category-rent');
    await typed('recurring-amount', '8000');
    await picked('pick-start-next');
    await typed('recurring-ends', day(-40));
    fireEvent.press(screen.getByTestId('recurring-save'));

    expect(await screen.findByText('This is before it starts')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('fills the form from the schedule being changed, and patches it', async () => {
    params.mockReturnValue({ id: 'r1' });
    mockApi({ '/v1/partner/finance/recurring': schedules() });
    patch.mockResolvedValue({ ...schedules().items[0], amountPaise: 850_000 });
    await renderScreen(<RecurringFormScreen />);

    await waitFor(() => expect(screen.getByTestId('recurring-amount').props.value).toBe('8000'));
    expect(screen.getByTestId('recurring-payee').props.value).toBe('Godown, Rajrooppur');
    expect(screen.getByTestId('recurring-starts').props.value).toBe('2026-11-01');
    // What it has already written is on the screen, not just in the list behind it.
    expect(screen.getByTestId('recurring-written')).toBeTruthy();

    await typed('recurring-amount', '8500');
    fireEvent.press(screen.getByTestId('recurring-save'));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith('/v1/partner/finance/recurring/r1', expect.objectContaining({ amountPaise: 850_000, dayOfMonth: 5 })),
    );
  });

  it('stops one after saying what stopping does, and leaves the book alone', async () => {
    params.mockReturnValue({ id: 'r1' });
    mockApi({ '/v1/partner/finance/recurring': schedules() });
    del.mockResolvedValue({ ...schedules().items[0], isActive: false });
    await renderScreen(<RecurringFormScreen />);

    fireEvent.press(await screen.findByTestId('recurring-stop'));
    expect(await screen.findByText('Stop this repeating cost?')).toBeTruthy();
    expect(await screen.findByText(/The months already in your book stay exactly as they are/)).toBeTruthy();

    fireEvent.press(screen.getByTestId('confirm-yes'));
    await waitFor(() => expect(del).toHaveBeenCalledWith('/v1/partner/finance/recurring/r1'));
  });

  it('offers nothing to stop on a new one, or on one already stopped', async () => {
    mockApi({ '/v1/partner/finance/recurring': schedules() });
    await renderScreen(<RecurringFormScreen />);
    await screen.findByTestId('pick-category-rent');
    expect(screen.queryByTestId('recurring-stop')).toBeNull();
    screen.unmount();

    params.mockReturnValue({ id: 'r2' });
    await renderScreen(<RecurringFormScreen />);
    await waitFor(() => expect(screen.getByTestId('recurring-amount').props.value).toBe('1200'));
    expect(screen.queryByTestId('recurring-stop')).toBeNull();
    expect(screen.getByTestId('recurring-stopped-note')).toBeTruthy();
  });
});
