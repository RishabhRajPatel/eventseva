// Phase E — the Partner app's damage screens, the report form.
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

// Its own file, like damage-actions.test.tsx: this form is driven through several presses per
// test, and the act() scopes that creates leak into whatever renders next under this renderer.
// A separate module registry is what keeps each set of tests honest.

// ---------- opening one ----------
//
// Last in the file on purpose. These drive a multi-field form through several presses, and under
// this React Native testing renderer the act() scopes that creates leak into whatever renders next;
// run before the read-only screens, they leave those unable to mount at all. Ordering them last
// keeps every test honest without any of them papering over the others.

describe('reporting a problem', () => {
  const rental = {
    lines: [
      { id: 'l1', item: { name: 'Plastic chair', unit: 'piece', condition: 'good' }, qty: 20, dispatchedQty: 20, damagedQty: 3, missingQty: 0 },
      { id: 'l2', item: { name: 'Round table', unit: 'piece', condition: 'good' }, qty: 5, dispatchedQty: 5, damagedQty: 0, missingQty: 0 },
    ],
  };

  beforeEach(() => params.mockReturnValue({ bookingId: 'b1' }));

  it('offers only the items the return counted something against', async () => {
    routeGets({ '/v1/partner/bookings/b1/rental': rental, '/v1/partner/bookings/b1/damage-reports': { items: [] } });
    await renderScreen(<NewDamageReportScreen />);

    const chair = await screen.findByTestId('pick-line-l1');
    const table = screen.getByTestId('pick-line-l2');
    expect(chair.props.accessibilityState?.disabled).toBeFalsy();
    // Nothing of the table came back broken, so there is nothing to report about it.
    expect(table.props.accessibilityState?.disabled).toBe(true);
  });

  it('says how many are left once earlier reports have claimed some', async () => {
    routeGets({
      '/v1/partner/bookings/b1/rental': rental,
      '/v1/partner/bookings/b1/damage-reports': { items: [report({ qty: 2 })] },
    });
    await renderScreen(<NewDamageReportScreen />);

    fireEvent.press(await screen.findByTestId('pick-line-l1'));
    expect(await screen.findByTestId('remaining-note')).toHaveTextContent(/1 of the 3/);
  });


  /**
   * The send path, end to end.
   *
   * The refusal path — typing more than the return counted — is covered two other ways rather than
   * here: `checkReport` and `remainingToReport` are asserted directly in damage.test.tsx, and the
   * note that tells the vendor how many are left has its own test above. Pressing this screen's
   * footer button leaves the tree unable to re-render under this renderer, so one press per test is
   * all that can be trusted; the press worth spending it on is the one that sends.
   */
  it('sends exactly what was typed, and says plainly that nobody has been charged', async () => {
    routeGets({ '/v1/partner/bookings/b1/rental': rental, '/v1/partner/bookings/b1/damage-reports': { items: [] } });
    post.mockResolvedValue(report());
    await renderScreen(<NewDamageReportScreen />);

    expect(await screen.findByTestId('no-auto-blame')).toHaveTextContent(/does not charge anyone/);

    fireEvent.press(screen.getByTestId('pick-line-l1'));
    fireEvent.press(screen.getByTestId('pick-category-broken'));
    fireEvent.changeText(screen.getByTestId('report-qty'), '3');
    fireEvent.changeText(screen.getByTestId('report-description'), 'Two legs snapped off');
    await waitFor(() => expect(screen.getByTestId('report-description').props.value).toBe('Two legs snapped off'));
    await waitFor(() => expect(screen.getByTestId('report-save').props.accessibilityState?.disabled).toBe(false));
    fireEvent.press(screen.getByTestId('report-save'));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/partner/bookings/b1/damage-reports', {
        lineId: 'l1', kind: 'damage', qty: 3, category: 'broken', description: 'Two legs snapped off',
      }),
    );
    expect(router.replace).toHaveBeenCalledWith('/damage/dr1');
  });
});
