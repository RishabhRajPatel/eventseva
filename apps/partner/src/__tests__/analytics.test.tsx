import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { ApiError, type VendorAnalytics } from '@eventseva/app-shared';
import { api } from '../lib/api';
import AnalyticsScreen from '../app/analytics';
import { renderScreen } from './render';

jest.mock('expo-router', () => require('./routerMock').expoRouterMock);
jest.mock('../hooks/useIsTablet', () => ({ useIsTablet: () => false }));
jest.mock('../lib/api', () => ({
  api: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), put: jest.fn(), delete: jest.fn() },
  onSessionEnded: jest.fn(),
}));

const get = api.get as jest.Mock;

const day = (n: number) => {
  const d = new Date('2026-11-13T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const report = (over: Partial<VendorAnalytics> = {}): VendorAnalytics => ({
  from: day(-29),
  to: day(0),
  days: 30,
  views: { views: 140, viewerDays: 96 },
  enquiries: 24,
  bookings: { made: 9, requested: 2, accepted: 1, confirmed: 5, completed: 1, cancelled: 0 },
  moneyBasis: 'booked',
  grossPaise: 480_000,
  payoutPaise: 108_000,
  funnel: { viewerDays: 96, enquiries: 24, bookings: 6, enquiryPercent: 25, bookingPercent: 25 },
  daily: Array.from({ length: 30 }, (_, i) => ({ day: day(i - 29), viewers: 3, views: i === 20 ? 31 : 4, enquiries: 1, bookings: 0 })),
  topServices: [
    { id: 's1', title: 'Sound + lights', bookings: 4, payoutPaise: 72_000 },
    { id: 's2', title: 'Full night package', bookings: 2, payoutPaise: 36_000 },
  ],
  ...over,
});

function mockGet(data: VendorAnalytics | (() => VendorAnalytics)) {
  get.mockImplementation(async (path: string) => {
    if (path === '/v1/partner/analytics') return typeof data === 'function' ? data() : data;
    throw new ApiError(404, 'NOT_FOUND', `no mock for ${path}`);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers().setSystemTime(new Date('2026-11-13T12:00:00+05:30'));
});
afterEach(() => jest.useRealTimers());

describe('Your report', () => {
  it('shows views, enquiries, bookings and the money they came to', async () => {
    mockGet(report());
    await renderScreen(<AnalyticsScreen />);
    expect(await screen.findByTestId('analytics-views')).toHaveTextContent('140');
    // The headline is visits; the line under it is people, and says why it is the smaller number.
    expect(screen.getByText('96 people, counted once a day')).toBeTruthy();
    expect(screen.getByText('Enquiries')).toBeTruthy();
    expect(screen.getByText('24')).toBeTruthy();
    expect(screen.getByText('9')).toBeTruthy();
    expect(screen.getByTestId('analytics-payout')).toHaveTextContent('₹1,080');
    expect(screen.getByTestId('analytics-service-s1')).toHaveTextContent(/Sound \+ lights/);
    expect(screen.getByTestId('analytics-service-s1')).toHaveTextContent(/4 · ₹720/);
  });

  it('spells out that this money is counted differently from the earnings page', async () => {
    // Two screens showing a vendor two different totals is how a vendor stops trusting both.
    mockGet(report());
    await renderScreen(<AnalyticsScreen />);
    expect(await screen.findByText(/Counted by the day a booking was made/)).toBeTruthy();
  });

  it('names the busiest day rather than making the vendor read the bars', async () => {
    mockGet(report());
    await renderScreen(<AnalyticsScreen />);
    expect(await screen.findByText('Busiest: 4 Nov 2026, 31 views')).toBeTruthy();
  });

  it('says nothing about rates it cannot work out', async () => {
    mockGet(report({
      views: { views: 0, viewerDays: 0 },
      enquiries: 0,
      funnel: { viewerDays: 0, enquiries: 0, bookings: 0, enquiryPercent: null, bookingPercent: null },
      daily: Array.from({ length: 30 }, (_, i) => ({ day: day(i - 29), viewers: 0, views: 0, enquiries: 0, bookings: 0 })),
      topServices: [],
    }));
    await renderScreen(<AnalyticsScreen />);
    // A dash, not "0%": nobody looked, so there is no rate, and 0% would read as a failure.
    expect(await screen.findByText('No views yet in this period.')).toBeTruthy();
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.getByText('No bookings in this period.')).toBeTruthy();
  });

  it('asks the server for the window the vendor picked', async () => {
    mockGet(report());
    await renderScreen(<AnalyticsScreen />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/v1/partner/analytics', { from: day(-29), to: day(0) }));

    await fireEvent.press(screen.getByTestId('segment-7'));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/v1/partner/analytics', { from: day(-6), to: day(0) }));
  });
});
