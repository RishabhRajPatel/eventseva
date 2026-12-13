// Phase E, customer side — the damage claim as the customer sees it.
//
// The promise worth protecting is that a damage report is an **argument with two sides**, not a
// bill. The customer must be able to see what is claimed, see what the vendor wrote down when the
// item left the yard, put their own account on the record, and say they do not accept it — and the
// screen must never suggest that money has already been taken, because it has not.
import { screen, waitFor, within } from '@testing-library/react-native';
import type { DamageReport } from '@eventseva/app-shared';
import BookingScreen from '../app/booking/[id]';
import { api } from '../lib/api';
import { booking, inDays } from './fixtures';
import { renderApp } from './render';

jest.mock('../lib/api', () => require('./mockApi').mockApiModule());
jest.mock('../lib/session', () => ({ useSession: () => ({}), useMe: () => ({ data: { id: 'u1', name: 'Sunita' } }) }));

const mockedApi = api as unknown as Record<string, jest.Mock>;
const Stub = () => null;

beforeEach(() => jest.clearAllMocks());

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
  history: [],
  ...over,
});

const show = async (items: DamageReport[]) => {
  mockedApi.booking.mockResolvedValue(
    booking({ status: 'confirmed', bookingType: 'rental', stage: 'return_pending', day: inDays(-2) }),
  );
  mockedApi.rental.mockResolvedValue({
    startsAt: '2026-11-20T02:30:00.000Z', endsAt: '2026-11-21T02:30:00.000Z', returnDueAt: null,
    fulfilment: 'return_pending', lines: [], steps: [], charges: [],
    deposit: { requiredPaise: 0, paidPaise: 0, keptPaise: 0, settledAt: null },
  });
  mockedApi.deliveries.mockResolvedValue({ items: [] });
  mockedApi.damageReports.mockResolvedValue({ items });
  await renderApp({ 'booking/[id]': BookingScreen, 'pay/[id]': Stub, 'chat/[id]': Stub, help: Stub, search: Stub }, '/booking/b1');
};

describe('a damage claim, as the customer sees it', () => {
  it('says what is claimed and how many', async () => {
    await show([report()]);
    expect(await screen.findByTestId('damage-dr1')).toBeTruthy();
    expect(screen.getByTestId('damage-what-dr1')).toHaveTextContent(/3/);
    expect(screen.getByTestId('damage-status-dr1')).toBeTruthy();
  });

  /** The "before" is the customer's defence as much as the vendor's case, so they get to see it. */
  it('shows what the vendor recorded when the item left the yard', async () => {
    await show([report({ conditionBefore: 'used', dispatchNote: 'One leg already wobbly' })]);
    expect(await screen.findByTestId('damage-before-dr1')).toHaveTextContent(/already wobbly/);
  });

  it('says plainly when no money has been asked for', async () => {
    await show([report()]);
    expect(await screen.findByTestId('damage-nocharge-dr1')).toHaveTextContent(/No money has been asked for/);
    expect(screen.queryByTestId('damage-charge-dr1')).toBeNull();
  });

  /** When there *is* a charge, the screen must not imply it has been taken. It has not. */
  it('says a charge is a request, not a deduction', async () => {
    await show([report({ chargeId: 'c1' })]);
    expect(await screen.findByTestId('damage-charge-dr1')).toHaveTextContent(/Nothing has been taken/);
  });

  it('shows the two counts behind a missing-item claim', async () => {
    await show([report({ kind: 'missing', category: 'not_returned', qty: 2, expectedQty: 20, returnedQty: 18 })]);
    const row = within(await screen.findByTestId('damage-dr1'));
    expect(row.getByText(/20 went out, 18 came back/)).toBeTruthy();
  });

  it('lets the customer dispute it, with their own account attached', async () => {
    await show([report()]);
    mockedApi.answerDamageReport.mockResolvedValue(report({ status: 'disputed' }));

    const { userEvent } = require('@testing-library/react-native');
    const user = userEvent.setup();
    await user.press(await screen.findByTestId('damage-reply-dr1'));
    await user.type(await screen.findByTestId('damage-note-dr1'), 'They were cracked when they arrived.');
    await user.press(screen.getByTestId('damage-dispute-dr1'));

    await waitFor(() =>
      expect(mockedApi.answerDamageReport).toHaveBeenCalledWith('b1', 'dr1', 'respond', {
        decision: 'dispute', note: 'They were cracked when they arrived.',
      }),
    );
  });

  /** A closed report is history: there is nothing left to answer. */
  it('offers no reply once the report is closed, and says how it ended', async () => {
    await show([report({ status: 'resolved', responsibleParty: 'no_fault', resolution: 'Found in our own lorry.', resolvedAt: '2026-11-22T09:00:00.000Z' })]);
    expect(await screen.findByTestId('damage-resolved-dr1')).toHaveTextContent(/Found in our own lorry/);
    expect(screen.queryByTestId('damage-reply-dr1')).toBeNull();
  });

  it('shows nothing at all when the vendor has reported nothing', async () => {
    await show([]);
    await waitFor(() => expect(mockedApi.damageReports).toHaveBeenCalledWith('b1'));
    expect(screen.queryByTestId('damage-section')).toBeNull();
  });
});
