// Phase D — the Partner app's delivery screens, driven against the real API surface with the network
// mocked.
//
// The thing worth protecting here is the same rule Phase C set: **the phone never decides anything
// the server decides.** The step helpers may hide a button the server would refuse anyway; they may
// never let one through on the phone's own say-so, and every refusal the server sends is shown as it
// came. Several tests below exist only to keep that true.
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { ApiError, type DeliveryRun, type DriverTask } from '@eventseva/app-shared';
import { api } from '../lib/api';
import { canCancel, canEdit, canFail, checkWindow, isOverdue, nextStep, windowLabel } from '../lib/delivery';
import { routeFor } from '../lib/routing';
import DeliveriesScreen from '../app/deliveries/index';
import DeliveryScreen from '../app/deliveries/[id]';
import ScheduleDeliveryScreen from '../app/deliveries/new';
import DriverTasksScreen from '../app/driver/index';
import DriverTaskScreen from '../app/driver/[id]';
import { renderScreen } from './render';
import { expoRouterMock, router } from './routerMock';

jest.mock('expo-router', () => require('./routerMock').expoRouterMock);
jest.mock('../lib/api', () => ({
  api: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), put: jest.fn(), delete: jest.fn() },
  onSessionEnded: jest.fn(),
}));
// The picker and the upload are the two things these screens do that a test machine cannot.
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('../lib/upload', () => ({ ...jest.requireActual('../lib/upload'), uploadEvidencePhoto: jest.fn() }));

const get = api.get as jest.Mock;
const post = api.post as jest.Mock;
const del = api.delete as jest.Mock;
const params = expoRouterMock.useLocalSearchParams as jest.Mock;
const pickImage = jest.requireMock('expo-image-picker').launchImageLibraryAsync as jest.Mock;
const uploadPhoto = jest.requireMock('../lib/upload').uploadEvidencePhoto as jest.Mock;

const run = (over: Partial<DeliveryRun> = {}): DeliveryRun => ({
  id: 'r1',
  bookingId: 'b1',
  kind: 'delivery',
  status: 'assigned',
  attempt: 1,
  windowFrom: '2026-12-01T02:30:00.000Z', // 08:00 IST
  windowTo: '2026-12-01T05:30:00.000Z', // 11:00 IST
  address: '14 Civil Lines, near the clock tower, Prayagraj',
  landmark: null,
  lat: null,
  lng: null,
  contactName: null,
  contactPhone: null,
  instructions: null,
  assignedAt: '2026-11-22T06:00:00.000Z',
  dispatchedAt: null,
  startedAt: null,
  completedAt: null,
  failureReason: null,
  createdAt: '2026-11-22T05:00:00.000Z',
  driver: { id: 'd1', name: 'Ramesh', phone: '9866666666', hasLogin: true },
  vehicle: null,
  staff: [],
  customerName: 'Sunita',
  ...over,
});

const task = (over: Partial<DriverTask> = {}): DriverTask => ({
  id: 'r1',
  bookingId: 'b1',
  kind: 'delivery',
  status: 'out_for_delivery',
  windowFrom: '2026-12-01T02:30:00.000Z',
  windowTo: '2026-12-01T05:30:00.000Z',
  address: '14 Civil Lines, Prayagraj',
  landmark: null,
  lat: null,
  lng: null,
  instructions: null,
  contactName: 'Sunita',
  contactPhone: '9833333333',
  vendorName: 'Shree Tent House',
  vehicle: null,
  dispatchedAt: '2026-11-22T06:30:00.000Z',
  startedAt: '2026-11-22T07:00:00.000Z',
  completedAt: null,
  failureReason: null,
  attempt: 1,
  lines: [{ id: 'l1', name: 'Plastic chair', unit: 'piece', qty: 20, dispatchedQty: 20 }],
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
  params.mockReturnValue({ id: 'r1' });
});

// A test that fails after switching the clock must not leave it switched: fake timers stop React
// Query resolving, so one red test would otherwise take every test after it down with it.
afterEach(() => {
  jest.useRealTimers();
});

// ---------- the rules, as pure functions ----------

describe('what a trip can do next', () => {
  it('walks a delivery through load, set off, confirm', () => {
    expect(nextStep({ kind: 'delivery', status: 'scheduled' })).toBe('assign');
    expect(nextStep({ kind: 'delivery', status: 'assigned' })).toBe('dispatch');
    expect(nextStep({ kind: 'delivery', status: 'dispatched' })).toBe('start');
    expect(nextStep({ kind: 'delivery', status: 'out_for_delivery' })).toBe('confirm');
    expect(nextStep({ kind: 'delivery', status: 'delivered' })).toBeNull();
  });

  /**
   * A pickup has nothing in the yard to count out — the items are already at the venue. The server
   * refuses a dispatch on one with `RUN_KIND`; this is the screen agreeing rather than offering a
   * button that cannot work.
   */
  it('sends a pickup straight from assigned to setting off', () => {
    expect(nextStep({ kind: 'pickup', status: 'assigned' })).toBe('start');
    expect(nextStep({ kind: 'pickup', status: 'out_for_delivery' })).toBe('confirm');
  });

  it('offers a retry only on a failure', () => {
    expect(nextStep({ kind: 'delivery', status: 'failed' })).toBe('retry');
    expect(nextStep({ kind: 'delivery', status: 'cancelled' })).toBeNull();
  });

  /**
   * A lorry on the road is somewhere real. The honest record of a trip that did not work is a
   * failure with a reason, not a cancellation that pretends it never happened.
   */
  it('stops cancelling once the lorry has left, and starts allowing failure', () => {
    expect(canCancel('scheduled')).toBe(true);
    expect(canCancel('assigned')).toBe(true);
    expect(canCancel('dispatched')).toBe(false);
    expect(canCancel('out_for_delivery')).toBe(false);

    expect(canFail('scheduled')).toBe(false);
    expect(canFail('dispatched')).toBe(true);
    expect(canFail('out_for_delivery')).toBe(true);

    expect(canEdit('dispatched')).toBe(true);
    expect(canEdit('delivered')).toBe(false);
  });

  it('refuses a window that ends before it starts, or runs longer than a day', () => {
    const a = new Date('2026-12-01T02:30:00Z');
    expect(checkWindow(a, new Date('2026-12-01T05:30:00Z'))).toBeNull();
    expect(checkWindow(a, a)).toBe('order');
    expect(checkWindow(a, new Date('2026-11-30T05:30:00Z'))).toBe('order');
    expect(checkWindow(a, new Date('2026-12-02T05:30:00Z'))).toBe('tooLong');
    expect(checkWindow(null, a)).toBe('required');
  });

  /** A window that has closed on a trip still to be done. A finished trip is never late. */
  it('calls a trip late only while it is still to be done', () => {
    const past = { windowTo: '2026-12-01T05:30:00.000Z', status: 'assigned' as const };
    const now = new Date('2026-12-01T09:00:00Z').getTime();
    expect(isOverdue(past, now)).toBe(true);
    expect(isOverdue({ ...past, status: 'delivered' }, now)).toBe(false);
    expect(isOverdue({ ...past, status: 'failed' }, now)).toBe(false);
    expect(isOverdue(past, new Date('2026-12-01T04:00:00Z').getTime())).toBe(false);
  });

  /**
   * A pickup from 11 pm to 1 am is two dates. Showing one would send a driver on the wrong day, so
   * the label carries both sides when the window crosses midnight.
   */
  it('shows both dates when the window crosses midnight', () => {
    const sameDay = windowLabel('2026-12-01T02:30:00.000Z', '2026-12-01T05:30:00.000Z', 'en');
    expect(sameDay).toContain('–');
    expect(sameDay.match(/Dec/g)).toHaveLength(1);

    const overnight = windowLabel('2026-12-01T17:30:00.000Z', '2026-12-01T19:30:00.000Z', 'en');
    expect(overnight.match(/Dec/g)).toHaveLength(2);
  });

  /**
   * A driver logs into this same app with the same phone number and has no tent house of their own.
   * Without this they are sent to "register your business", which they cannot complete.
   */
  it('sends a driver with no business of their own to their stops, not to onboarding', () => {
    expect(routeFor({ name: 'Ramesh', vendorStatus: null, isDriver: true })).toBe('/driver');
    expect(routeFor({ name: 'Ramesh', vendorStatus: null, isDriver: false })).toBe('/onboarding');
    expect(routeFor({ name: 'Ramesh', vendorStatus: null })).toBe('/onboarding');
    // Someone who is both keeps their business: that is the account they opened the app for.
    expect(routeFor({ name: 'Ramesh', vendorStatus: 'approved', isDriver: true })).toBe('/home');
  });
});

// ---------- the vendor's schedule ----------

describe('the schedule', () => {
  it('asks the server for the day rather than slicing a list on the phone', async () => {
    routeGets({ '/v1/partner/deliveries': { items: [run()], hasMore: false, total: 1 } });
    await renderScreen(<DeliveriesScreen />);
    await screen.findByTestId('run-r1');

    const [, query] = get.mock.calls[0];
    expect(query).toMatchObject({ limit: '25', offset: '0' });
    // "Today" is a window the server filters on, not a filter applied after downloading everything.
    expect(query.from).toBeTruthy();
    expect(query.to).toBeTruthy();
  });

  it('shows a trip whose window has closed as late', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(new Date('2026-12-01T09:00:00Z').getTime());
    routeGets({ '/v1/partner/deliveries': { items: [run()], hasMore: false, total: 1 } });
    await renderScreen(<DeliveriesScreen />);
    expect(await screen.findByTestId('run-window-r1')).toHaveTextContent(/overdue/);
    jest.spyOn(Date, 'now').mockRestore();
  });

  it('names a trip with nobody on it', async () => {
    routeGets({ '/v1/partner/deliveries': { items: [run({ driver: null, status: 'scheduled' })], hasMore: false, total: 1 } });
    await renderScreen(<DeliveriesScreen />);
    expect(await screen.findByTestId('run-driver-r1')).toHaveTextContent(/No driver yet/);
  });

  it('opens the trip that was tapped', async () => {
    routeGets({ '/v1/partner/deliveries': { items: [run()], hasMore: false, total: 1 } });
    await renderScreen(<DeliveriesScreen />);
    fireEvent.press(await screen.findByTestId('run-r1'));
    expect(router.push).toHaveBeenCalledWith('/deliveries/r1');
  });
});

// ---------- one trip ----------

describe('a trip', () => {
  const drivers = { items: [{ id: 'd1', name: 'Ramesh', status: 'active', verification: 'approved', attributes: {}, phone: '9866666666', loginName: 'Ramesh', hasLogin: true, openTasks: 0, completed: 4, failed: 0, nextAt: null }] };

  it('offers loading the lorry when a driver is on it, and sends what was counted', async () => {
    routeGets({
      '/v1/partner/deliveries/r1': run({ status: 'assigned' }),
      '/v1/partner/drivers': drivers,
      '/v1/partner/bookings/b1/rental': { lines: [{ id: 'l1', item: { name: 'Plastic chair', unit: 'piece' }, qty: 20, dispatchedQty: 0 }] },
    });
    post.mockResolvedValue(run({ status: 'dispatched' }));
    await renderScreen(<DeliveryScreen />);

    const box = await screen.findByTestId('dispatch-qty-l1');
    expect(box.props.value).toBe('20');
    fireEvent.changeText(box, '18');
    await waitFor(() => expect(screen.getByTestId('dispatch-qty-l1').props.value).toBe('18'));
    fireEvent.press(screen.getByTestId('dispatch-send'));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/partner/deliveries/r1/dispatch', { lines: [{ lineId: 'l1', qty: 18 }] }),
    );
  });

  /** More than was booked is refused by the server; the box refuses it first, at the keyboard. */
  it('will not send more than the booking holds', async () => {
    routeGets({
      '/v1/partner/deliveries/r1': run({ status: 'assigned' }),
      '/v1/partner/drivers': drivers,
      '/v1/partner/bookings/b1/rental': { lines: [{ id: 'l1', item: { name: 'Plastic chair', unit: 'piece' }, qty: 20, dispatchedQty: 0 }] },
    });
    await renderScreen(<DeliveryScreen />);

    fireEvent.changeText(await screen.findByTestId('dispatch-qty-l1'), '25');
    await waitFor(() => expect(screen.getByTestId('dispatch-qty-l1').props.value).toBe('25'));
    fireEvent.press(screen.getByTestId('dispatch-send'));
    expect(post).not.toHaveBeenCalled();
  });

  it('sends the code with the confirmation, and only when it is all six digits', async () => {
    routeGets({ '/v1/partner/deliveries/r1': run({ status: 'out_for_delivery' }), '/v1/partner/drivers': drivers });
    post.mockResolvedValue(run({ status: 'delivered' }));
    await renderScreen(<DeliveryScreen />);

    fireEvent.changeText(await screen.findByTestId('delivery-code'), '1234');
    await waitFor(() => expect(screen.getByTestId('delivery-code').props.value).toBe('1234'));
    fireEvent.press(screen.getByTestId('delivery-confirm'));
    // Four digits are not a code. The record still saves; the customer agrees to it later.
    await waitFor(() => expect(post).toHaveBeenCalledWith('/v1/partner/deliveries/r1/confirm', {}));

    post.mockClear();
    fireEvent.changeText(screen.getByTestId('delivery-code'), '123456');
    await waitFor(() => expect(screen.getByTestId('delivery-code').props.value).toBe('123456'));
    fireEvent.press(screen.getByTestId('delivery-confirm'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/v1/partner/deliveries/r1/confirm', { customerCode: '123456' }));
  });

  /** Bookings this screen never loaded are the server's business, and it gets the last word. */
  it('shows the server\'s refusal rather than a message of its own', async () => {
    routeGets({ '/v1/partner/deliveries/r1': run({ status: 'out_for_delivery' }), '/v1/partner/drivers': drivers });
    post.mockRejectedValue(new ApiError(400, 'CODE_INVALID', 'That is not the customer’s handover code.'));
    await renderScreen(<DeliveryScreen />);

    fireEvent.press(await screen.findByTestId('delivery-confirm'));
    expect(await screen.findByText(/not the customer/i)).toBeTruthy();
  });

  it('hides cancelling once the lorry has left, and offers failing instead', async () => {
    routeGets({ '/v1/partner/deliveries/r1': run({ status: 'out_for_delivery' }), '/v1/partner/drivers': drivers });
    await renderScreen(<DeliveryScreen />);
    await screen.findByTestId('delivery-status');

    expect(screen.queryByTestId('delivery-cancel')).toBeNull();
    expect(screen.getByTestId('delivery-fail')).toBeTruthy();
  });

  it('cancels only after the vendor says so', async () => {
    routeGets({ '/v1/partner/deliveries/r1': run({ status: 'scheduled', driver: null }), '/v1/partner/drivers': drivers });
    del.mockResolvedValue(undefined);
    await renderScreen(<DeliveryScreen />);

    fireEvent.press(await screen.findByTestId('delivery-cancel'));
    expect(del).not.toHaveBeenCalled();
    fireEvent.press(await screen.findByTestId('confirm-yes'));
    await waitFor(() => expect(del).toHaveBeenCalledWith('/v1/partner/deliveries/r1'));
  });

  it('puts a driver on a trip that has none', async () => {
    routeGets({ '/v1/partner/deliveries/r1': run({ status: 'scheduled', driver: null }), '/v1/partner/drivers': drivers });
    post.mockResolvedValue(run());
    await renderScreen(<DeliveryScreen />);

    fireEvent.press(await screen.findByTestId('pick-driver-d1'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/v1/partner/deliveries/r1/driver', { driverId: 'd1' }));
  });

  /**
   * Changing a planned trip reuses the scheduling form, filled in from the server's own copy. The
   * window comes back split into the three boxes a vendor types, in IST.
   */
  it('fills the form in from the trip being changed, and patches it', async () => {
    params.mockReturnValue({ bookingId: 'b1', editOf: 'r1' });
    routeGets({
      '/v1/partner/deliveries/r1': run({ status: 'assigned', instructions: 'Back gate' }),
      '/v1/partner/drivers': drivers,
      '/v1/partner/resources': { items: [] },
    });
    (api.patch as jest.Mock).mockResolvedValue(run());
    await renderScreen(<ScheduleDeliveryScreen />);

    await waitFor(() => expect(screen.getByTestId('schedule-day').props.value).toBe('2026-12-01'));
    expect(screen.getByTestId('schedule-instructions').props.value).toBe('Back gate');
    // The times are chips now rather than boxes, so "filled in from the trip" means the right two
    // are already selected.
    expect(screen.getByTestId('from-08:00').props.accessibilityState?.selected).toBe(true);
    expect(screen.getByTestId('to-11:00').props.accessibilityState?.selected).toBe(true);

    fireEvent.press(screen.getByTestId('to-13:00'));
    await waitFor(() => expect(screen.getByTestId('to-13:00').props.accessibilityState?.selected).toBe(true));
    fireEvent.press(screen.getByTestId('schedule-save'));

    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    const [url, body] = (api.patch as jest.Mock).mock.calls[0];
    expect(url).toBe('/v1/partner/deliveries/r1');
    // A trip is changed, not re-created: the window moves and the driver stays on it.
    expect(body.windowTo).toContain('07:30:00.000Z'); // 13:00 IST
    expect(body.driverId).toBe('d1');
  });

  it('carries the failure reason and the attempt forward on a retry', async () => {
    routeGets({ '/v1/partner/deliveries/r1': run({ status: 'failed', failureReason: 'Lorry broke down', attempt: 2 }), '/v1/partner/drivers': drivers });
    await renderScreen(<DeliveryScreen />);

    expect(await screen.findByTestId('delivery-failure')).toHaveTextContent(/Lorry broke down/);
    fireEvent.press(screen.getByTestId('delivery-retry'));
    expect(router.push).toHaveBeenCalledWith('/deliveries/new?bookingId=b1&kind=delivery&retryOf=r1');
  });
});

// ---------- the driver ----------

describe('driver mode', () => {
  it('says so plainly when this account drives for nobody', async () => {
    routeGets({ '/v1/driver/me': { isDriver: false, items: [] } });
    await renderScreen(<DriverTasksScreen />);
    expect(await screen.findByTestId('driver-none')).toBeTruthy();
  });

  it('lists the stops this driver has, and opens the one tapped', async () => {
    routeGets({
      '/v1/driver/me': { isDriver: true, items: [{ id: 'd1', name: 'Ramesh', status: 'active', verification: 'approved', vendorId: 'v1', vendorName: 'Shree Tent House', openTasks: 1, completed: 4 }] },
      '/v1/driver/tasks': { items: [task({ status: 'assigned' })], hasMore: false },
    });
    await renderScreen(<DriverTasksScreen />);

    fireEvent.press(await screen.findByTestId('task-r1'));
    expect(router.push).toHaveBeenCalledWith('/driver/r1');
  });

  /**
   * The manifest is what a driver dispatches with. Without it they can reach the route but have no
   * way to learn a line's id — so the server grew it, and this is the screen using it.
   */
  it('loads the lorry from the manifest the server sent', async () => {
    routeGets({ '/v1/driver/tasks/r1': task({ status: 'assigned', dispatchedAt: null, startedAt: null, lines: [{ id: 'l1', name: 'Plastic chair', unit: 'piece', qty: 20, dispatchedQty: 0 }] }) });
    post.mockResolvedValue(task({ status: 'dispatched' }));
    await renderScreen(<DriverTaskScreen />);

    fireEvent.press(await screen.findByTestId('task-dispatch'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/v1/driver/tasks/r1/dispatch', { lines: [{ lineId: 'l1', qty: 20 }] }));
  });

  it('takes the code at the gate', async () => {
    routeGets({ '/v1/driver/tasks/r1': task() });
    post.mockResolvedValue(task({ status: 'delivered' }));
    await renderScreen(<DriverTaskScreen />);

    fireEvent.changeText(await screen.findByTestId('task-code'), '654321');
    await waitFor(() => expect(screen.getByTestId('task-code').props.value).toBe('654321'));
    fireEvent.press(screen.getByTestId('task-confirm'));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/driver/tasks/r1/confirm', {
        lines: [{ lineId: 'l1', qty: 20 }],
        customerCode: '654321',
      }),
    );
    // A driver carrying chairs has no business with what the customer paid for them, and the
    // server's driver copy carries no money for the screen to show even by accident.
    expect(screen.queryByText(/₹/)).toBeNull();
  });

  /**
   * The API has taken photos on the confirm route all along; only this screen never offered them,
   * so a disputed handover had the vendor's loading-bay pictures and nothing from the doorstep.
   */
  it('sends what the driver photographed at the gate', async () => {
    routeGets({ '/v1/driver/tasks/r1': task() });
    post.mockResolvedValue(task({ status: 'delivered' }));
    pickImage.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///gate.jpg', fileName: 'gate.jpg', mimeType: 'image/jpeg', fileSize: 1000 }] });
    uploadPhoto.mockResolvedValue({ publicId: 'eventseva/vendors/v1/media/gate', version: 1, signature: 'a'.repeat(40) });
    await renderScreen(<DriverTaskScreen />);

    fireEvent.press(await screen.findByTestId('gate-photos'));
    await waitFor(() => expect(uploadPhoto).toHaveBeenCalled());

    fireEvent.press(screen.getByTestId('task-confirm'));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/driver/tasks/r1/confirm', {
        lines: [{ lineId: 'l1', qty: 20 }],
        photos: [{ publicId: 'eventseva/vendors/v1/media/gate', version: 1, signature: 'a'.repeat(40) }],
      }),
    );
  });

  /**
   * Returned + damaged + missing must equal what went out. The server refuses anything else with
   * `RETURN_COUNT_MISMATCH`; a driver standing at a gate should be told before they send it.
   */
  it('will not send a count that does not add up to what went out', async () => {
    routeGets({ '/v1/driver/tasks/r1': task({ kind: 'pickup' }) });
    await renderScreen(<DriverTaskScreen />);

    fireEvent.changeText(await screen.findByTestId('back-returned-l1'), '10');
    expect(await screen.findByTestId('count-mismatch')).toBeTruthy();
    fireEvent.press(screen.getByTestId('task-confirm'));
    expect(post).not.toHaveBeenCalled();

    // 10 back + 8 broken + 2 lost is the twenty that went out, and it sends.
    post.mockResolvedValue(task({ status: 'delivered' }));
    fireEvent.changeText(screen.getByTestId('back-damaged-l1'), '8');
    fireEvent.changeText(screen.getByTestId('back-missing-l1'), '2');
    await waitFor(() => expect(screen.queryByTestId('count-mismatch')).toBeNull());
    fireEvent.press(screen.getByTestId('task-confirm'));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/driver/tasks/r1/confirm', {
        returnLines: [{ lineId: 'l1', returned: 10, damaged: 8, missing: 2 }],
      }),
    );
    // Let the refetch that confirming kicks off finish inside this test rather than during the next.
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(1));
  });

});
