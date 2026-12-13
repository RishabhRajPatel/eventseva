// Vendor comparison and the inspiration gallery, Phase B.
//
// The comparison's whole reason to exist is the availability column, so most of this is about that
// column telling the truth: free, taken and *not asked* must look like three different things, and
// looking must never hold anything. The gallery's risk is the opposite one — a draft reaching a
// customer — so the tests check that the screen never asks for anything but published pictures.
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { rupees } from '@eventseva/app-shared';
import CompareScreen from '../app/compare';
import InspirationScreen from '../app/inspiration/index';
import SavedInspirationScreen from '../app/inspiration/saved';
import { api, type CompareResult, type InspirationItem } from '../lib/api';
import { compare } from '../lib/compare';
import { renderApp } from './render';

jest.mock('../lib/api', () => require('./mockApi').mockApiModule());

const mockedApi = api as unknown as Record<string, jest.Mock>;
const Stub = () => null;

const row = (over: Partial<CompareResult['items'][number]> = {}) => ({
  id: 'v1', businessName: 'Sharma Tent House', area: 'Civil Lines', cityName: 'Prayagraj',
  categorySlug: 'tent', categoryName: 'Tent & Furniture',
  ratingAvg: 4.5, ratingCount: 12, verified: true, featured: false,
  fromPaise: 50_000, serviceCount: 3, rentalItemCount: 24, photoCount: 8,
  distanceKm: null, available: null as boolean | null,
  ...over,
});

const result = (over: Partial<CompareResult> = {}): CompareResult => ({
  day: null, slot: null, checkedAt: '2026-11-20T10:30:00.000Z', reserved: false,
  items: [row()], missing: [],
  ...over,
});

const openCompare = () => renderApp({ compare: CompareScreen, search: Stub, index: Stub }, '/compare');

describe('vendor comparison', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    compare.clear();
    mockedApi.shortlist.mockResolvedValue({ items: [] });
  });

  it('asks for nothing until a vendor has been picked', async () => {
    await openCompare();

    await waitFor(() => expect(screen.getByText('Nothing to compare yet')).toBeTruthy());
    expect(mockedApi.compareVendors).not.toHaveBeenCalled();
  });

  it('shows price, rating and what the vendor carries, for each selected vendor', async () => {
    compare.add('v1');
    compare.add('v2');
    mockedApi.compareVendors.mockResolvedValue(
      result({ items: [row(), row({ id: 'v2', businessName: 'Gupta Decorators', fromPaise: 75_000, ratingCount: 0, rentalItemCount: 9 })] }),
    );

    await openCompare();

    await waitFor(() => expect(screen.getByText('Sharma Tent House')).toBeTruthy());
    expect(screen.getByText('Gupta Decorators')).toBeTruthy();
    expect(screen.getByText(rupees(50_000))).toBeTruthy();
    expect(screen.getByText(rupees(75_000))).toBeTruthy();
    expect(screen.getByText('4.5 (12)')).toBeTruthy();
    // A vendor nobody has reviewed says so rather than showing a zero.
    expect(screen.getByText('No reviews yet')).toBeTruthy();
    expect(screen.getByText('24')).toBeTruthy();        // rental items, vendor one
    expect(screen.getByText('9')).toBeTruthy();         // …and the other's, side by side
    expect(screen.getAllByText('Verified')).toHaveLength(2);
  });

  it('keeps "not asked" apart from "free" when no date has been chosen', async () => {
    compare.add('v1');
    mockedApi.compareVendors.mockResolvedValue(result());

    await openCompare();

    await waitFor(() => expect(screen.getByText('Pick a date to check')).toBeTruthy());
    // The three states must never collapse into one another.
    expect(screen.queryByText('Free')).toBeNull();
    expect(screen.queryByText('Already booked')).toBeNull();
    // And the request carried no date at all.
    expect(mockedApi.compareVendors).toHaveBeenCalledWith({ ids: ['v1'], day: undefined, slot: undefined });
  });

  it('shows free and taken differently once a date is asked about', async () => {
    compare.add('v1');
    compare.add('v2');
    mockedApi.compareVendors.mockResolvedValue(
      result({
        day: '2027-03-10', slot: 'full',
        items: [row({ available: true }), row({ id: 'v2', businessName: 'Gupta Decorators', available: false })],
      }),
    );

    await openCompare();

    await waitFor(() => expect(screen.getByText('Free')).toBeTruthy());
    expect(screen.getByText('Already booked')).toBeTruthy();
    expect(screen.queryByText('Pick a date to check')).toBeNull();
  });

  it('sends the chosen date and slot, and never asks to hold anything', async () => {
    compare.add('v1');
    mockedApi.compareVendors.mockResolvedValue(result({ day: '2027-03-10', slot: 'night', items: [row({ available: true })] }));

    await openCompare();
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByText('Sharma Tent House')).toBeTruthy());
    await user.press(screen.getAllByText('Event date').at(-1)!); // the button, not the section label
    await user.press(screen.getByText('Evening'));             // picks the slot

    await waitFor(() => {
      const last = mockedApi.compareVendors.mock.calls.at(-1)?.[0];
      expect(last.slot).toBe('night');
      expect(last.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    // Looking is not booking: nothing that could reserve stock was called.
    expect(mockedApi.createBooking).not.toHaveBeenCalled();
    expect(mockedApi.requestRental).not.toHaveBeenCalled();
    expect(mockedApi.quote).not.toHaveBeenCalled();
  });

  it('says so, in words, that a comparison holds nothing', async () => {
    compare.add('v1');
    mockedApi.compareVendors.mockResolvedValue(result({ day: '2027-03-10', slot: 'full', items: [row({ available: true })] }));

    await openCompare();

    await waitFor(() => expect(screen.getByText(/does not hold the date/i)).toBeTruthy());
    expect(screen.getByText(/Checked at/)).toBeTruthy();
  });

  it('names the vendors that have gone rather than dropping them quietly', async () => {
    compare.add('v1');
    compare.add('v2');
    mockedApi.compareVendors.mockResolvedValue(result({ items: [row()], missing: ['v2'] }));

    await openCompare();

    await waitFor(() => expect(screen.getByText(/no longer available/i)).toBeTruthy());
  });

  it('removes a vendor from the comparison', async () => {
    compare.add('v1');
    mockedApi.compareVendors.mockResolvedValue(result());

    await openCompare();
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByText('Sharma Tent House')).toBeTruthy());
    await user.press(screen.getByText('Remove'));

    expect(compare.get()).toEqual([]);
  });
});

const picture = (over: Partial<InspirationItem> = {}): InspirationItem => ({
  id: 'p1', title: 'Marigold mandap', description: 'Open lawn',
  publicId: 'eventseva/inspiration/p1', width: 1200, height: 800, blurhash: null,
  tags: ['marigold', 'lawn'], categoryKey: 'mandap',
  ...over,
});

const openGallery = () =>
  renderApp({ 'inspiration/index': InspirationScreen, 'inspiration/saved': Stub, index: Stub }, '/inspiration');

describe('inspiration gallery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedApi.inspirationCategories.mockResolvedValue({
      items: [{ id: 'c1', key: 'mandap', name: 'Mandap designs', itemCount: 4 }],
    });
  });

  it('shows what the gallery returned, and asks only for published pictures', async () => {
    mockedApi.inspiration.mockResolvedValue({ items: [picture()], page: 1, hasMore: false });

    await openGallery();

    await waitFor(() => expect(screen.getByText('Marigold mandap')).toBeTruthy());
    expect(screen.getByText('marigold · lawn')).toBeTruthy();
    // The screen has no way to ask for drafts: no such flag is ever sent.
    const [params] = mockedApi.inspiration.mock.calls[0];
    expect(params).not.toHaveProperty('isPublished');
    expect(params).not.toHaveProperty('draft');
  });

  it('filters by heading', async () => {
    mockedApi.inspiration.mockResolvedValue({ items: [picture()], page: 1, hasMore: false });

    await openGallery();
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByText('Mandap designs')).toBeTruthy());
    await user.press(screen.getByText('Mandap designs'));

    await waitFor(() => {
      const last = mockedApi.inspiration.mock.calls.at(-1)?.[0];
      expect(last.category).toBe('mandap');
    });
  });

  it('waits for the typing to stop before searching', async () => {
    mockedApi.inspiration.mockResolvedValue({ items: [picture()], page: 1, hasMore: false });

    await openGallery();
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByText('Marigold mandap')).toBeTruthy());
    const before = mockedApi.inspiration.mock.calls.length;
    await user.type(screen.getByLabelText('Search ideas'), 'genda');

    // One request for the whole word, not one per letter.
    await waitFor(() => {
      const last = mockedApi.inspiration.mock.calls.at(-1)?.[0];
      expect(last.q).toBe('genda');
    });
    expect(mockedApi.inspiration.mock.calls.length - before).toBeLessThan(5);
  });

  it('says when a search found nothing, naming what was searched for', async () => {
    mockedApi.inspiration.mockResolvedValue({ items: [], page: 1, hasMore: false });

    await openGallery();
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Search ideas'), 'xyz');
    await waitFor(() => expect(screen.getByText(/No ideas match/)).toBeTruthy());
  });

  it('saves an idea', async () => {
    mockedApi.inspiration.mockResolvedValue({ items: [picture()], page: 1, hasMore: false });
    mockedApi.saveInspiration.mockResolvedValue({ saved: true });

    await openGallery();
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByText('Marigold mandap')).toBeTruthy());
    await user.press(screen.getByText('Save'));

    await waitFor(() => expect(mockedApi.saveInspiration).toHaveBeenCalledWith('p1'));
  });

  it('offers a retry when the gallery could not be loaded', async () => {
    mockedApi.inspiration.mockRejectedValue(new Error('boom'));

    await openGallery();

    await waitFor(() => expect(screen.getByText('Try again')).toBeTruthy());
  });
});

const openSaved = () =>
  renderApp({ 'inspiration/saved': SavedInspirationScreen, index: Stub }, '/inspiration/saved');

describe('saved ideas', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows what was kept, with the customer\'s own note', async () => {
    mockedApi.savedInspiration.mockResolvedValue({
      items: [{ ...picture(), note: 'Show this to mummy', savedAt: '2026-11-01T00:00:00.000Z' }],
      page: 1, hasMore: false,
    });

    await openSaved();

    await waitFor(() => expect(screen.getByText('Marigold mandap')).toBeTruthy());
    expect(screen.getByText('Show this to mummy')).toBeTruthy();
  });

  it('writes a note against a saved idea', async () => {
    mockedApi.savedInspiration.mockResolvedValue({
      items: [{ ...picture(), note: null, savedAt: '2026-11-01T00:00:00.000Z' }],
      page: 1, hasMore: false,
    });
    mockedApi.saveInspiration.mockResolvedValue({ saved: true });

    await openSaved();
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByText('Add a note')).toBeTruthy());
    await user.press(screen.getByText('Add a note'));
    await user.type(screen.getByLabelText('Your note'), 'Ask for white flowers');
    await user.press(screen.getByText('Save'));

    await waitFor(() => expect(mockedApi.saveInspiration).toHaveBeenCalledWith('p1', 'Ask for white flowers'));
  });

  it('removes a saved idea', async () => {
    mockedApi.savedInspiration.mockResolvedValue({
      items: [{ ...picture(), note: null, savedAt: '2026-11-01T00:00:00.000Z' }],
      page: 1, hasMore: false,
    });
    mockedApi.unsaveInspiration.mockResolvedValue(undefined);

    await openSaved();
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByText('Remove')).toBeTruthy());
    await user.press(screen.getByText('Remove'));

    await waitFor(() => expect(mockedApi.unsaveInspiration).toHaveBeenCalledWith('p1'));
  });

  it('shows an empty state when nothing has been saved', async () => {
    mockedApi.savedInspiration.mockResolvedValue({ items: [], page: 1, hasMore: false });

    await openSaved();

    await waitFor(() => expect(screen.getByText('No saved ideas')).toBeTruthy());
  });
});
