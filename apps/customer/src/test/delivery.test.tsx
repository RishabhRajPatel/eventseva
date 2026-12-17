// Phase D, customer side — "where is my tent?".
//
// Two promises are worth protecting here. The first is what this section must never show: the
// vendor's roster, the money, or the handover code. The code is issued to the customer's own app by
// its own endpoint and typed in by the driver; if it ever appeared in a delivery payload, anyone who
// could read that payload could walk up to a gate with it. The second is that the screen says what
// the server says — including that a trip failed, and why.
//
// Driven through the real booking screen, which is where the section is mounted.
import { screen, waitFor, within } from '@testing-library/react-native';
import type { CustomerDelivery } from '@eventseva/app-shared';
import BookingScreen from '../app/booking/[id]';
import { api } from '../lib/api';
import { booking, inDays } from './fixtures';
import { renderApp } from './render';

jest.mock('../lib/api', () => require('./mockApi').mockApiModule());
jest.mock('../lib/session', () => ({ useSession: () => ({}), useMe: () => ({ data: { id: 'u1', name: 'Sunita' } }) }));

const mockedApi = api as unknown as Record<string, jest.Mock>;
const Stub = () => null;

beforeEach(() => jest.clearAllMocks());

const delivery = (over: Partial<CustomerDelivery> = {}): CustomerDelivery => ({
  id: 'r1',
  kind: 'delivery',
  status: 'out_for_delivery',
  windowFrom: '2026-12-01T02:30:00.000Z',
  windowTo: '2026-12-01T05:30:00.000Z',
  address: '14 Civil Lines, near the clock tower, Prayagraj',
  landmark: null,
  instructions: null,
  driver: { name: 'Ramesh', phone: '9866666666' },
  startedAt: '2026-12-01T03:10:00.000Z',
  completedAt: null,
  failureReason: null,
  attempt: 1,
  ...over,
});

/** A confirmed rental booking with these trips planned against it. */
const show = async (items: CustomerDelivery[]) => {
  mockedApi.booking.mockResolvedValue(
    booking({ status: 'confirmed', bookingType: 'rental', stage: 'dispatched', day: inDays(9) }),
  );
  mockedApi.rental.mockResolvedValue({
    startsAt: '2026-12-01T02:30:00.000Z', endsAt: '2026-12-02T02:30:00.000Z', returnDueAt: null,
    fulfilment: 'dispatched', lines: [], steps: [], charges: [],
    deposit: { requiredPaise: 0, paidPaise: 0, keptPaise: 0, settledAt: null },
  });
  mockedApi.deliveries.mockResolvedValue({ items });
  await renderApp({ 'booking/[id]': BookingScreen, 'pay/[id]': Stub, 'chat/[id]': Stub, help: Stub, search: Stub }, '/booking/b1');
};

describe('where is my tent', () => {
  it('says when it is coming and who is bringing it', async () => {
    await show([delivery()]);
    expect(await screen.findByTestId('delivery-r1')).toBeTruthy();
    expect(screen.getByTestId('delivery-driver-r1')).toHaveTextContent(/Ramesh/);
    expect(screen.getByTestId('delivery-status-r1')).toBeTruthy();
  });

  /**
   * The one moment the code matters is when the lorry is already moving, so that is when the
   * customer is told to have it ready.
   */
  it('tells the customer to have their code ready once it is on the road', async () => {
    await show([delivery()]);
    expect(await screen.findByTestId('delivery-otw-r1')).toHaveTextContent(/code/i);
  });

  it('does not say that about a trip that has not set off', async () => {
    await show([delivery({ status: 'assigned', startedAt: null })]);
    await screen.findByTestId('delivery-r1');
    expect(screen.queryByTestId('delivery-otw-r1')).toBeNull();
  });

  it('says plainly when a trip failed, and why', async () => {
    await show([delivery({ status: 'failed', failureReason: 'Lorry broke down on the way', attempt: 1 })]);
    expect(await screen.findByTestId('delivery-failed-r1')).toHaveTextContent(/Lorry broke down/);
  });

  /** A second attempt is shown as a second attempt rather than quietly replacing the first. */
  it('shows both attempts when a trip was tried twice', async () => {
    await show([
      delivery({ id: 'r1', status: 'failed', failureReason: 'Nobody at the venue' }),
      delivery({ id: 'r2', status: 'delivered', attempt: 2, completedAt: '2026-12-01T06:00:00.000Z' }),
    ]);
    expect(await screen.findByTestId('delivery-r1')).toBeTruthy();
    expect(screen.getByTestId('delivery-r2')).toHaveTextContent(/2/);
  });

  /**
   * The code is never part of a delivery payload. This asserts the screen could not leak one even if
   * a future change to the server started sending it.
   */
  it('never shows a handover code', async () => {
    await show([{ ...delivery(), code: '123456' } as unknown as CustomerDelivery]);
    await screen.findByTestId('delivery-r1');

    // The booking screen has prices of its own, so this is scoped to the delivery section: what the
    // customer is told about the lorry carries no code and no money.
    const section = within(screen.getByTestId('delivery-section'));
    expect(section.queryByText(/123456/)).toBeNull();
    expect(section.queryByText(/₹/)).toBeNull();
  });

  it('shows nothing at all when no trip has been planned', async () => {
    await show([]);
    await waitFor(() => expect(mockedApi.deliveries).toHaveBeenCalledWith('b1'));
    expect(screen.queryByTestId('delivery-section')).toBeNull();
  });
});
