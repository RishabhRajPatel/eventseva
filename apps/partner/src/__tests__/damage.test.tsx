// Phase E — the Partner app's damage, missing-item and repair screens.
//
// The thing worth protecting here is the ceiling. A report may only ever describe what the return
// actually counted, and the server refuses anything above it; these tests keep the screen agreeing
// with that rather than letting a vendor type a number that comes back rejected. The other is the
// phase's own rule: **opening a report charges nobody, and nothing preselects who is to blame.**
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { ApiError, type DamageReport } from '@eventseva/app-shared';
import { api } from '../lib/api';
import { canCharge, canRepair, canResolve, checkReport, nextRepair, remainingToReport } from '../lib/damage';
import DamageListScreen from '../app/damage/index';
import DamageReportScreen from '../app/damage/[id]';
import NewDamageReportScreen from '../app/damage/new';
import { renderScreen } from './render';
import { expoRouterMock, router } from './routerMock';

jest.mock('expo-router', () => require('./routerMock').expoRouterMock);
jest.mock('../lib/api', () => ({
  api: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), put: jest.fn(), delete: jest.fn() },
  onSessionEnded: jest.fn(),
}));

const get = api.get as jest.Mock;
const post = api.post as jest.Mock;
const params = expoRouterMock.useLocalSearchParams as jest.Mock;

const report = (over: Partial<DamageReport> = {}): DamageReport => ({
  id: 'dr1',
  bookingId: 'b1',
  lineId: 'l1',
  itemId: 'i1',
  itemName: 'Plastic chair',
  unit: 'piece',
  kind: 'damage',
  qty: 3,
  category: 'broken',
  description: 'Two legs snapped off',
  conditionBefore: 'good',
  conditionAfter: 'needs_repair',
  dispatchCondition: 'good',
  dispatchNote: null,
  estimatedCostPaise: 60_000,
  actualCostPaise: null,
  expectedQty: null,
  returnedQty: null,
  responsibleParty: 'undetermined',
  resolution: null,
  repairStatus: 'not_required',
  repairedAt: null,
  status: 'open',
  chargeId: null,
  countedDamaged: 3,
  countedMissing: 0,
  dispatchedQty: 20,
  createdAt: '2026-11-22T06:00:00.000Z',
  updatedAt: '2026-11-22T06:00:00.000Z',
  resolvedAt: null,
  evidence: [],
  history: [{ id: 1, event: 'opened', actorRole: 'vendor', actorName: 'Ramesh', note: null, data: {}, createdAt: '2026-11-22T06:00:00.000Z' }],
  ...over,
});

function routeGets(map: Record<string, unknown>) {
  get.mockImplementation(async (url: string) => {
    const key = Object.keys(map).find((k) => url === k || url.startsWith(k));
    if (!key) throw new Error(`unexpected GET ${url}`);
    return map[key];
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  params.mockReturnValue({ id: 'dr1' });
});

/**
 * Lets the refetch a mutation kicks off finish inside the test that caused it.
 *
 * Without this it lands during the *next* test, and under this renderer a render that overlaps a
 * settling act() scope leaves the following screen unable to mount at all — so one careless test
 * takes the ones after it down with it.
 */
const settle = () => waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(1));

/**
 * Makes a mutation answer with the changed report *and* makes the refetch it triggers return the
 * same thing, so the test ends on a screen that has finished reacting rather than one still
 * catching up. A half-applied render left behind is what takes the next test down.
 */
const mutatesTo = (after: DamageReport) => {
  post.mockResolvedValue(after);
  const first = get.getMockImplementation()!;
  let done = false;
  get.mockImplementation(async (url: string) => {
    if (done && url.startsWith('/v1/partner/damage-reports/')) return after;
    return first(url);
  });
  post.mockImplementation(async () => { done = true; return after; });
};

// ---------- the rules, as pure functions ----------

describe('what a report may claim', () => {
  /**
   * Three broken chairs can be one report of three or three reports of one. A fourth chair was
   * never broken, and no arrangement of reports may conjure it.
   */
  it('counts every live report on a line against the same counted total', () => {
    const line = [report({ id: 'a', qty: 1 }), report({ id: 'b', qty: 1 })];
    expect(remainingToReport(line, 'l1', 'damage', 3)).toBe(1);
    expect(remainingToReport([...line, report({ id: 'c', qty: 1 })], 'l1', 'damage', 3)).toBe(0);
    // Damage and missing are separate counts; one never borrows from the other.
    expect(remainingToReport(line, 'l1', 'missing', 2)).toBe(2);
    // A withdrawn report gives its units back, because it is no longer claiming them.
    expect(remainingToReport([...line, report({ id: 'c', qty: 1, status: 'withdrawn' })], 'l1', 'damage', 3)).toBe(1);
    // Another line's reports are not this line's.
    expect(remainingToReport([report({ id: 'd', lineId: 'l2', qty: 3 })], 'l1', 'damage', 3)).toBe(3);
  });

  it('refuses a form that claims more than is left, or says nothing', () => {
    expect(checkReport(2, 3, 'A leg snapped')).toBeNull();
    expect(checkReport(4, 3, 'A leg snapped')).toBe('tooMany');
    expect(checkReport(null, 3, 'A leg snapped')).toBe('qty');
    expect(checkReport(0, 3, 'A leg snapped')).toBe('qty');
    expect(checkReport(2, 3, '  ')).toBe('description');
  });

  it('walks a repair in the order a workshop actually does it', () => {
    expect(nextRepair('not_required')).toBe('requested');
    expect(nextRepair('requested')).toBe('in_progress');
    expect(nextRepair('in_progress')).toBe('repaired');
    expect(nextRepair('repaired')).toBeNull();
    expect(nextRepair('written_off')).toBeNull();
  });

  it('only mends damage, only charges once, and never settles what is with the team', () => {
    expect(canRepair(report())).toBe(true);
    // A missing item is not there to mend.
    expect(canRepair(report({ kind: 'missing' }))).toBe(false);
    expect(canRepair(report({ repairStatus: 'repaired' }))).toBe(false);
    expect(canRepair(report({ status: 'resolved' }))).toBe(false);

    expect(canCharge(report())).toBe(true);
    expect(canCharge(report({ chargeId: 'c1' }))).toBe(false);

    expect(canResolve(report())).toBe(true);
    // Escalation would mean nothing if the vendor could still close it themselves.
    expect(canResolve(report({ status: 'escalated' }))).toBe(false);
    expect(canResolve(report({ status: 'resolved' }))).toBe(false);
  });
});

// ---------- one report ----------

describe('a report', () => {
  it('shows what the item was like leaving the yard', async () => {
    routeGets({ '/v1/partner/damage-reports/dr1': report({ conditionBefore: 'used', dispatchNote: 'One leg already wobbly' }) });
    await renderScreen(<DamageReportScreen />);
    expect(await screen.findByTestId('report-before')).toHaveTextContent(/already wobbly/);
  });

  it('says nobody is answerable until somebody says so', async () => {
    routeGets({ '/v1/partner/damage-reports/dr1': report() });
    await renderScreen(<DamageReportScreen />);
    expect(await screen.findByTestId('report-party')).toHaveTextContent(/Not decided yet/);
    // And the close form arrives with nothing chosen.
    for (const p of ['customer', 'vendor', 'no_fault']) {
      expect(screen.getByTestId(`party-${p}`).props.accessibilityState?.selected).toBeFalsy();
    }
    expect(screen.getByTestId('report-resolve-save').props.accessibilityState?.disabled).toBe(true);
  });

  it('hides the charge button once one has been raised', async () => {
    routeGets({ '/v1/partner/damage-reports/dr1': report({ chargeId: 'c1' }) });
    await renderScreen(<DamageReportScreen />);
    expect(await screen.findByTestId('report-charged')).toBeTruthy();
    expect(screen.queryByTestId('report-charge')).toBeNull();
  });

  it('offers no repair at all on a missing item', async () => {
    routeGets({ '/v1/partner/damage-reports/dr1': report({ kind: 'missing', expectedQty: 20, returnedQty: 18, qty: 2, category: 'not_returned' }) });
    await renderScreen(<DamageReportScreen />);
    await screen.findByTestId('report-status');
    expect(screen.queryByTestId('report-repair')).toBeNull();
    expect(screen.getByTestId('report-counts')).toHaveTextContent(/20 \/ 18/);
  });

  /** Escalation means the team decides. A vendor who could still close it would make it theatre. */
  it('takes the closing controls away once it is with the team', async () => {
    routeGets({ '/v1/partner/damage-reports/dr1': report({ status: 'escalated' }) });
    await renderScreen(<DamageReportScreen />);
    expect(await screen.findByTestId('report-with-team')).toBeTruthy();
    expect(screen.queryByTestId('report-resolve')).toBeNull();
  });

  it('shows the server\'s refusal rather than a message of its own', async () => {
    routeGets({ '/v1/partner/damage-reports/dr1': report() });
    post.mockRejectedValue(new ApiError(409, 'CHARGE_EXISTS', 'This report already has a charge on the booking.'));
    await renderScreen(<DamageReportScreen />);

    fireEvent.press(await screen.findByTestId('report-charge'));
    fireEvent.press(await screen.findByTestId('confirm-yes'));
    expect(await screen.findByText(/already has a charge/)).toBeTruthy();
  });

  it('lists evidence with who added it, and the whole history', async () => {
    routeGets({
      '/v1/partner/damage-reports/dr1': report({
        evidence: [
          { id: 'e1', role: 'after', photoId: 'p1', note: null, uploadedRole: 'vendor', createdAt: '2026-11-22T06:00:00.000Z' },
          { id: 'e2', role: 'support', photoId: null, note: 'They were cracked already.', uploadedRole: 'customer', createdAt: '2026-11-22T07:00:00.000Z' },
        ],
        history: [
          { id: 1, event: 'opened', actorRole: 'vendor', actorName: 'R', note: null, data: {}, createdAt: '2026-11-22T06:00:00.000Z' },
          { id: 2, event: 'comment', actorRole: 'customer', actorName: 'S', note: 'Not our doing', data: {}, createdAt: '2026-11-22T07:00:00.000Z' },
        ],
      }),
    });
    await renderScreen(<DamageReportScreen />);

    const evidence = await screen.findByTestId('report-evidence');
    expect(evidence).toHaveTextContent(/cracked already/);
    expect(evidence).toHaveTextContent(/Customer/);
    expect(screen.getByTestId('report-history')).toHaveTextContent(/Not our doing/);
  });
});

// ---------- the queue ----------

describe('the list', () => {
  it('asks the server for the open ones, and opens the one tapped', async () => {
    routeGets({ '/v1/partner/damage-reports': { items: [report()], hasMore: false, total: 1 } });
    await renderScreen(<DamageListScreen />);

    await screen.findByTestId('report-dr1');
    expect(get.mock.calls[0][1]).toMatchObject({ open: 'true' });

    fireEvent.press(screen.getByTestId('report-dr1'));
    expect(router.push).toHaveBeenCalledWith('/damage/dr1');
  });

  /** The money on a card is the server's figure. The phone adds nothing up. */
  it('shows the cost the server sent, not one of its own', async () => {
    routeGets({ '/v1/partner/damage-reports': { items: [report({ actualCostPaise: 45_000, estimatedCostPaise: 60_000 })], hasMore: false, total: 1 } });
    await renderScreen(<DamageListScreen />);
    expect(await screen.findByTestId('report-cost-dr1')).toHaveTextContent(/450/);
  });
});
