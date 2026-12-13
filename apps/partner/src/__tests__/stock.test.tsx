// Phase C — the Partner app's stock screens, driven against the real API surface with the network
// mocked. The thing worth protecting here is that the phone never does the yard's arithmetic: every
// number on these screens is the one the server sent, and the one case where the screen does compute
// something (what a move is allowed to be) it only ever refuses sooner than the server would.
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { ApiError, type InventoryItem, type StockSummary } from '@eventseva/app-shared';
import { api } from '../lib/api';
import { stockCeiling } from '../lib/inventory';
import StockScreen from '../app/inventory/stock';
import ItemEditor from '../app/inventory/[id]';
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

const categories = [{ id: 'c-furn', key: 'furniture', nameEn: 'Furniture & bedding', nameHi: 'फ़र्नीचर', isCustom: false, itemCount: 1 }];

/**
 * One item in any of the summary's four lists. Each list carries the five numbers plus its own extra
 * — `minQty` for low stock, `condition` for attention, `shortBy` for oversold — so the override is
 * the union of them and the return type is the caller's own, not the first list's.
 */
type StockLineOver = Partial<
  StockSummary['lowStock'][number] & StockSummary['attention'][number] &
  StockSummary['oversold'][number] & StockSummary['committedAhead'][number]
>;

const line = <T extends StockLineOver>(over: T = {} as T) => ({
  id: 'i1', name: 'Plastic chair', unit: 'piece', totalQty: 100, availableNow: 50, bookedQty: 40, outQty: 0,
  damagedQty: 8, maintenanceQty: 2, minQty: 10, ...over,
});

const summary = (over: Partial<StockSummary> = {}): StockSummary => ({
  asOf: '2026-11-30T06:30:00.000Z',
  totals: {
    items: 2, totalQty: 100, availableQty: 50, bookedQty: 40, outQty: 0, damagedQty: 8, maintenanceQty: 2,
    usableQty: 90, peakAheadQty: 40, utilisationPercent: 40, peakAheadPercent: 44,
  },
  lowStock: [],
  attention: [],
  oversold: [],
  committedAhead: [],
  recent: [],
  ...over,
});

const chair: InventoryItem = {
  id: 'i1', name: 'Plastic chair', description: null, categoryId: 'c-furn', categoryName: 'Furniture & bedding', categoryNameHi: 'फ़र्नीचर',
  unit: 'piece', rentPaise: 1_000, rentPer: 'booking', totalQty: 100, repairQty: 10, damagedQty: 8, maintenanceQty: 2,
  depositPaise: 500, damagePaise: 30_000, missingPaise: 30_000,
  minQty: 1, maxQty: null, minDays: 1, maxDays: null, quality: 'standard', qualityLabel: null, condition: 'good', attributes: {}, isActive: true,
  updatedAt: '2026-11-20T00:00:00Z', photos: [], availableNow: 50, bookedQty: 40, outQty: 0, openBookings: 2,
};

function routeGets(map: Record<string, unknown>) {
  get.mockImplementation(async (url: string) => {
    const key = Object.keys(map).find((k) => url === k || url.startsWith(k));
    if (!key) throw new Error(`unexpected GET ${url}`);
    return map[key];
  });
}

const EMPTY_HISTORY = { items: [], hasMore: false, nextCursor: null };

describe('stock rules', () => {
  it('knows how many units each action may move', () => {
    const item = { totalQty: 100, damagedQty: 8, maintenanceQty: 2 };
    // 90 are in working order: that is what can be removed, broken or sent for a wash.
    expect(stockCeiling('remove', item)).toBe(90);
    expect(stockCeiling('damage', item)).toBe(90);
    expect(stockCeiling('maintenance', item)).toBe(90);
    // Only what is already damaged can be repaired or written off; only what is out can come back.
    expect(stockCeiling('repair', item)).toBe(8);
    expect(stockCeiling('write_off', item)).toBe(8);
    expect(stockCeiling('service', item)).toBe(2);
    // Adding stock and naming a counted total are not taken from any pool.
    expect(stockCeiling('add', item)).toBeNull();
    expect(stockCeiling('adjust', item)).toBeNull();
  });
});

describe('the stock dashboard', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows the five numbers exactly as the server sent them', async () => {
    routeGets({ '/v1/partner/inventory/summary': summary() });
    await renderScreen(<StockScreen />);

    expect(await screen.findByTestId('stock-available')).toHaveTextContent('50');
    expect(screen.getByTestId('stock-booked')).toHaveTextContent('40');
    expect(screen.getByTestId('stock-out')).toHaveTextContent('0');
    expect(screen.getByTestId('stock-damaged')).toHaveTextContent('8');
    expect(screen.getByTestId('stock-maintenance')).toHaveTextContent('2');
    expect(screen.getByTestId('stock-utilisation')).toHaveTextContent('40%');
  });

  /**
   * The screen must not add the list up for itself. The totals below deliberately disagree with the
   * five numbers: if anyone ever makes the hero figure the phone's own arithmetic, it becomes 1 and
   * this goes red.
   */
  it('never recomputes the totals from the item lists', async () => {
    routeGets({
      '/v1/partner/inventory/summary': summary({
        lowStock: [line({ availableNow: 1, totalQty: 1 })],
        attention: [line({ damagedQty: 1, maintenanceQty: 0, condition: 'good' })],
      }),
    });
    await renderScreen(<StockScreen />);

    expect(await screen.findByTestId('stock-available')).toHaveTextContent('50');
    expect(screen.getByTestId('stock-damaged')).toHaveTextContent('8');
  });

  it('asks for a moment when one is chosen, and says which moment it is showing', async () => {
    routeGets({ '/v1/partner/inventory/summary': summary() });
    await renderScreen(<StockScreen />);
    await screen.findByTestId('stock-available');

    // With no moment chosen the request carries none, and the screen says so in words.
    expect(get).toHaveBeenCalledWith('/v1/partner/inventory/summary', {});
    expect(screen.getByText(/Stock booked for a later date is still in your yard today/)).toBeTruthy();

    await fireEvent.press(screen.getByText('In 7 days'));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/v1/partner/inventory/summary', { on: expect.any(String) }));
  });

  it('names what is running low, and what is promised for later', async () => {
    routeGets({
      '/v1/partner/inventory/summary': summary({
        lowStock: [line({ name: 'Steel deg', availableNow: 0, minQty: 1 })],
        committedAhead: [{ ...line({ name: 'Plastic chair' }), peakCommitted: 70, spareAtPeak: 20 }],
      }),
    });
    await renderScreen(<StockScreen />);

    expect(await screen.findByText('Steel deg')).toBeTruthy();
    expect(screen.getByTestId('stock-ahead')).toBeTruthy();
    expect(screen.getByText('70 at the busiest moment · 20 spare')).toBeTruthy();
  });

  /**
   * `availableNow` is floored at zero so a vendor is never shown "-4 chairs". That floor must not
   * also be how they find out, so anything it hid is reported separately — and shown.
   */
  it('shows stock promised beyond what exists rather than letting the floor hide it', async () => {
    routeGets({ '/v1/partner/inventory/summary': summary({ oversold: [{ ...line({ availableNow: 0 }), shortBy: 4 }] }) });
    await renderScreen(<StockScreen />);

    expect(await screen.findByTestId('stock-oversold')).toBeTruthy();
    expect(screen.getByText('4 short')).toBeTruthy();
  });

  it('opens the item when a line is tapped — the dashboard reports, the item screen changes things', async () => {
    routeGets({ '/v1/partner/inventory/summary': summary({ lowStock: [line()] }) });
    await renderScreen(<StockScreen />);

    await fireEvent.press(await screen.findByTestId('stock-item-i1'));
    expect(router.push).toHaveBeenCalledWith('/inventory/i1');
  });

  it('says so plainly when there is no stock yet instead of showing zeroes', async () => {
    routeGets({ '/v1/partner/inventory/summary': summary({ totals: { ...summary().totals, items: 0 } }) });
    await renderScreen(<StockScreen />);
    expect(await screen.findByText('Add a rental item and its stock will show here.')).toBeTruthy();
  });
});

describe('moving stock from the item screen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    params.mockReturnValue({ id: 'i1' });
  });

  const openItem = async () => {
    routeGets({
      '/v1/partner/inventory/i1/movements': EMPTY_HISTORY,
      '/v1/partner/inventory/i1': chair,
      '/v1/partner/item-categories': { items: categories },
    });
    await renderScreen(<ItemEditor />);
    await screen.findByTestId('item-stock');
  };

  it('shows the item\'s five numbers and leaves the out-of-use ones out of the form', async () => {
    await openItem();
    expect(screen.getByTestId('item-available')).toHaveTextContent('50');
    expect(screen.getByTestId('item-booked')).toHaveTextContent('40');
    expect(screen.getByTestId('item-damaged-qty')).toHaveTextContent('8');
    expect(screen.getByTestId('item-maintenance-qty')).toHaveTextContent('2');
    // An existing item's damaged and maintenance stock is moved with a reason, never retyped.
    expect(screen.queryByTestId('item-damaged')).toBeNull();
    expect(screen.queryByTestId('item-maintenance')).toBeNull();
  });

  it('sends the action and the quantity, and nothing the server would have to guess at', async () => {
    await openItem();
    post.mockResolvedValue({ ...chair, damagedQty: 11, availableNow: 47 });

    await fireEvent.press(screen.getByTestId('item-stock-move'));
    await fireEvent.press(screen.getByTestId('stock-action-damage'));
    await fireEvent.changeText(screen.getByTestId('stock-qty'), '3');
    await fireEvent.changeText(screen.getByTestId('stock-note'), 'Legs cracked');
    await fireEvent.press(screen.getByTestId('stock-submit'));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/partner/inventory/i1/stock', { action: 'damage', qty: 3, note: 'Legs cracked' }),
    );
  });

  it('a recount sends the counted total, not a difference', async () => {
    await openItem();
    post.mockResolvedValue({ ...chair, totalQty: 96 });

    await fireEvent.press(screen.getByTestId('item-stock-move'));
    await fireEvent.press(screen.getByTestId('stock-action-adjust'));
    await fireEvent.changeText(screen.getByTestId('stock-qty'), '96');
    await fireEvent.changeText(screen.getByTestId('stock-note'), 'Counted the yard');
    await fireEvent.press(screen.getByTestId('stock-submit'));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/partner/inventory/i1/stock', { action: 'adjust', totalQty: 96, note: 'Counted the yard' }),
    );
  });

  it('will not send a write-off without a reason', async () => {
    await openItem();
    await fireEvent.press(screen.getByTestId('item-stock-move'));
    await fireEvent.press(screen.getByTestId('stock-action-write_off'));
    await fireEvent.changeText(screen.getByTestId('stock-qty'), '2');
    await fireEvent.press(screen.getByTestId('stock-submit'));
    expect(post).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId('stock-note'), 'Beyond repair');
    post.mockResolvedValue({ ...chair, totalQty: 98, damagedQty: 6 });
    await fireEvent.press(screen.getByTestId('stock-submit'));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/v1/partner/inventory/i1/stock', { action: 'write_off', qty: 2, note: 'Beyond repair' }),
    );
  });

  it('refuses a move larger than the stock it would come from, before the server has to', async () => {
    await openItem();
    await fireEvent.press(screen.getByTestId('item-stock-move'));
    await fireEvent.press(screen.getByTestId('stock-action-repair'));
    // Only 8 are damaged.
    await fireEvent.changeText(screen.getByTestId('stock-qty'), '9');
    expect(await screen.findByText('You do not have that many to move')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('stock-submit'));
    expect(post).not.toHaveBeenCalled();
  });

  it('shows the server\'s refusal when it knows something the screen does not', async () => {
    await openItem();
    post.mockRejectedValue(new ApiError(409, 'STOCK_COMMITTED', 'x', { committed: 60, bookable: 50 }));

    await fireEvent.press(screen.getByTestId('item-stock-move'));
    await fireEvent.press(screen.getByTestId('stock-action-remove'));
    await fireEvent.changeText(screen.getByTestId('stock-qty'), '45');
    await fireEvent.press(screen.getByTestId('stock-submit'));

    // Bookings this screen never loaded are the server's business, and it gets the last word.
    expect(await screen.findByText(/Bookings already hold more than that/)).toBeTruthy();
  });

  it('pages the history instead of asking for all of it', async () => {
    const page1 = {
      items: [
        { id: 'm3', kind: 'damaged', qty: 3, bucket: 'damaged', prevQty: 5, newQty: 8, note: 'Cracked', bookingId: null, actorId: 'u1', at: '2026-11-19T10:00:00Z' },
        { id: 'r2', kind: 'reserved', qty: 40, bucket: null, prevQty: null, newQty: null, note: null, bookingId: 'b1', actorId: null, at: '2026-11-18T10:00:00Z' },
      ],
      hasMore: true,
      nextCursor: '2026-11-18T10:00:00.000Z|r2',
    };
    const page2 = {
      items: [{ id: 'm1', kind: 'initial', qty: 100, bucket: 'total', prevQty: 0, newQty: 100, note: 'Listed', bookingId: null, actorId: null, at: '2026-11-01T10:00:00Z' }],
      hasMore: false,
      nextCursor: null,
    };
    get.mockImplementation(async (url: string, q?: Record<string, string>) => {
      if (url === '/v1/partner/inventory/i1') return chair;
      if (url === '/v1/partner/item-categories') return { items: categories };
      if (url === '/v1/partner/inventory/i1/movements') return q?.cursor ? page2 : page1;
      throw new Error(`unexpected GET ${url}`);
    });
    await renderScreen(<ItemEditor />);

    // A movement shows what the bucket was and what it became; a reservation moves no bucket, so it
    // shows neither rather than inventing a before and after for it.
    expect(await screen.findByText('3 moved to repair · 5 → 8')).toBeTruthy();
    expect(screen.getByText('40 reserved by a booking')).toBeTruthy();
    expect(screen.queryByText(/Listed with 100/)).toBeNull();

    await fireEvent.press(screen.getByTestId('history-more'));
    expect(await screen.findByText('Listed with 100 · 0 → 100')).toBeTruthy();
    // The cursor goes back exactly as it came, rather than the screen computing an offset.
    expect(get).toHaveBeenCalledWith('/v1/partner/inventory/i1/movements', { limit: '25', cursor: '2026-11-18T10:00:00.000Z|r2' });
  });
});
