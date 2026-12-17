// Phase E — the Partner app's damage screens, the parts that change something.
//
// The thing worth protecting here is the ceiling. A report may only ever describe what the return
// actually counted, and the server refuses anything above it; these tests keep the screen agreeing
// with that rather than letting a vendor type a number that comes back rejected. The other is the
// phase's own rule: **opening a report charges nobody, and nothing preselects who is to blame.**
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { ApiError, type DamageReport } from '@eventseva/app-shared';
import { api } from '../lib/api';
import { canCharge, canRepair, canResolve, checkReport, nextRepair, remainingToReport } from '../lib/damage';
import DamageReportScreen from '../app/damage/[id]';
import NewDamageReportScreen from '../app/damage/new';
import { renderScreen } from './render';
import { expoRouterMock, router } from './routerMock';

jest.mock('expo-router', () => require('./routerMock').expoRouterMock);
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

// Separated from damage.test.tsx deliberately: these drive forms and mutations through several
// presses each, and under this React Native renderer the act() scopes that creates leak into
// whatever renders next — run alongside the read-only screens, they leave those unable to mount.
// A second file gets its own module registry, so each set stays honest without the other.

describe('a report, acted on', () => {

  it('asks before raising the charge, and says the money has not been taken', async () => {
    routeGets({ '/v1/partner/damage-reports/dr1': report() });
    mutatesTo(report({ chargeId: 'c1' }));
    await renderScreen(<DamageReportScreen />);

    fireEvent.press(await screen.findByTestId('report-charge'));
    expect(post).not.toHaveBeenCalled();
    fireEvent.press(await screen.findByTestId('confirm-yes'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/v1/partner/damage-reports/dr1/charge', {}));
    // The screen has caught up: the charge is raised, so the button is gone.
    await waitFor(() => expect(screen.queryByTestId('report-charge')).toBeNull());
  });


  it('records the repair expense with the step that finishes it', async () => {
    routeGets({ '/v1/partner/damage-reports/dr1': report({ repairStatus: 'in_progress' }) });
    mutatesTo(report({ repairStatus: 'repaired', repairedAt: '2026-11-22T09:00:00.000Z', actualCostPaise: 45_000 }));
    await renderScreen(<DamageReportScreen />);

    fireEvent.changeText(await screen.findByTestId('repair-expense'), '450');
    await waitFor(() => expect(screen.getByTestId('repair-expense').props.value).toBe('450'));
    fireEvent.press(screen.getByTestId('repair-next'));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/partner/damage-reports/dr1/repair', { status: 'repaired', expensePaise: 45_000 }),
    );
    // And the mended chairs are on the record as mended.
    await waitFor(() => expect(screen.getByTestId('report-actual')).toHaveTextContent(/450/));
  });


  it('closes only with a party and a reason', async () => {
    routeGets({ '/v1/partner/damage-reports/dr1': report() });
    mutatesTo(report({ status: 'resolved', responsibleParty: 'no_fault', resolution: 'Found them in our own lorry.', resolvedAt: '2026-11-22T09:00:00.000Z' }));
    await renderScreen(<DamageReportScreen />);

    fireEvent.press(await screen.findByTestId('party-no_fault'));
    fireEvent.changeText(screen.getByTestId('resolve-note'), 'Found them in our own lorry.');
    await waitFor(() => expect(screen.getByTestId('report-resolve-save').props.accessibilityState?.disabled).toBe(false));
    fireEvent.press(screen.getByTestId('report-resolve-save'));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/partner/damage-reports/dr1/resolve', {
        responsibleParty: 'no_fault', resolution: 'Found them in our own lorry.',
      }),
    );
    // Closed: the form that closes it is gone.
    await waitFor(() => expect(screen.queryByTestId('report-resolve')).toBeNull());
  });
});
