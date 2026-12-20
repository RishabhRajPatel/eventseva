'use client';
// ADM-36 (remaining) — who is registered in a city, and what is booked there.
//
// Two routes that had been written, guarded and left without a caller:
//   GET /v1/admin/cities/:id/vendors   every vendor in the city, approved ones first
//   GET /v1/admin/cities/:id/bookings  bookings whose EVENT is in the city, newest day first
//
// Both are `@AdminRoles('super')` and both take one optional `page` and nothing else — no filter,
// no sort, no search. So this screen offers none of those, and its pager is the only control.
//
// **Bookings are matched through the event, not the vendor** (`JOIN events e … WHERE e.city_id`).
// A vendor from a neighbouring city working a Prayagraj wedding appears in the Prayagraj list, and
// a Prayagraj vendor working elsewhere does not. That is the city the work happened in, which is
// the question this list is read for — and it is also why these two tabs do not reconcile.
import Link from 'next/link';
import { useState } from 'react';
import { formatDateTime, rupees } from '@eventseva/app-shared';
import { EmptyState, QueryView, StatusPill, TableHead, TableSkeleton, type Col } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import {
  cityBookingRows, cityBookingsPath, CITY_LIST_PAGE, cityListQuery, cityVendorRows, cityVendorsPath, ratingText,
  type CityListPage, type CityBookingRow, type CityVendorRow,
} from '@/lib/city-coverage';
import { BOOKING_STATUS, VENDOR_STATUS } from '@/lib/labels';
import { canView, type AdminRole } from '@/lib/roles';

const VENDOR_COLS: Col[] = [
  { label: 'Vendor' },
  { label: 'Status' },
  { label: 'Rating', num: true },
  { label: 'Bookings', num: true },
  { label: 'Joined' },
];

const BOOKING_COLS: Col[] = [
  { label: 'Event day' },
  { label: 'Event' },
  { label: 'Vendor' },
  { label: 'Status' },
  { label: 'Value', num: true },
];

export function CityLists({ cityId, cityName, role, onClose }: { cityId: number; cityName: string; role: AdminRole; onClose: () => void }) {
  const [tab, setTab] = useState<'vendors' | 'bookings'>('vendors');
  // Each tab keeps its own page: switching away and back should not lose the reader's place.
  const [vendorPage, setVendorPage] = useState(1);
  const [bookingPage, setBookingPage] = useState(1);

  return (
    <section className="box stack" aria-labelledby="city-lists-title" data-testid="city-lists">
      <div className="btn-row" style={{ justifyContent: 'space-between' }}>
        <h2 id="city-lists-title">Who works in {cityName}, and what is booked there</h2>
        <button type="button" className="btn btn-small" onClick={onClose}>
          Close
        </button>
      </div>

      <nav className="tabs" aria-label={`Lists for ${cityName}`}>
        <button type="button" className="tab" data-current={tab === 'vendors' ? 'true' : undefined} onClick={() => setTab('vendors')}>
          Vendors
        </button>
        <button type="button" className="tab" data-current={tab === 'bookings' ? 'true' : undefined} onClick={() => setTab('bookings')}>
          Bookings
        </button>
      </nav>

      {tab === 'vendors' ? (
        <Vendors cityId={cityId} cityName={cityName} page={vendorPage} onPage={setVendorPage} linked={canView(role, 'vendors')} />
      ) : (
        <Bookings cityId={cityId} cityName={cityName} page={bookingPage} onPage={setBookingPage} linked={canView(role, 'bookings')} />
      )}
    </section>
  );
}

/**
 * The shared `Pager` navigates by link, and this panel's page lives in component state rather than
 * the URL — so it gets its own, with the same wording. Changing the shared one to take a callback
 * would mean touching a component a dozen other screens already rely on.
 */
function ListPager({ page, hasMore, count, onPage }: { page: number; hasMore: boolean; count: number; onPage: (p: number) => void }) {
  if (page === 1 && !hasMore) return null;
  const from = (page - 1) * CITY_LIST_PAGE + 1;
  return (
    <nav className="pager" aria-label="Pages">
      <span className="muted">
        Showing {from}–{from + count - 1} · page {page}
      </span>
      <div className="btn-row">
        {page > 1 ? (
          <button type="button" className="btn btn-small" onClick={() => onPage(page - 1)}>
            ← Previous
          </button>
        ) : null}
        {hasMore ? (
          <button type="button" className="btn btn-small" onClick={() => onPage(page + 1)}>
            Next {CITY_LIST_PAGE} →
          </button>
        ) : null}
      </div>
    </nav>
  );
}

function Vendors({ cityId, cityName, page, onPage, linked }: { cityId: number; cityName: string; page: number; onPage: (p: number) => void; linked: boolean }) {
  const state = useApiQuery<CityListPage<CityVendorRow>>(cityVendorsPath(cityId), cityListQuery(page));

  return (
    <QueryView
      state={state}
      skeleton={<TableSkeleton cols={VENDOR_COLS} rows={5} label="Loading vendors…" />}
      isEmpty={(d) => cityVendorRows(d).length === 0}
      empty={
        <EmptyState title="No vendors here yet">
          Nobody has registered a business in {cityName}. A city with no vendors is the one case that can be deleted rather than hidden.
        </EmptyState>
      }
    >
      {(data) => {
        // Normalised once: the table and the pager were each re-running the same filter+map.
        const rows = cityVendorRows(data);
        return (
        <>
          <p className="small muted">Every vendor registered in {cityName}, approved ones first. Includes those still waiting and those turned down.</p>
          <div className="table-wrap">
            <table className="tbl">
              <TableHead cols={VENDOR_COLS} />
              <tbody>
                {rows.map((v) => (
                  <tr key={v.id}>
                    <td>
                      {linked ? (
                        <Link href={`/vendors/${v.id}`} className="cell-main">
                          {v.businessName || '—'}
                        </Link>
                      ) : (
                        <span className="cell-main">{v.businessName || '—'}</span>
                      )}
                      <span className="cell-sub">{v.category ?? '—'}</span>
                    </td>
                    <td>
                      <StatusPill map={VENDOR_STATUS} status={v.status} />
                    </td>
                    {/* An unrated vendor arrives as 0.0; printing that would read as a bad rating. */}
                    <td className="num">
                      {ratingText(v.ratingAvg, v.ratingCount)}
                      <span className="cell-sub">{v.ratingCount ? `${v.ratingCount} rated` : 'not rated'}</span>
                    </td>
                    <td className="num">{v.bookings}</td>
                    <td className="nowrap">{v.createdAt ? formatDateTime(v.createdAt, 'en') : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ListPager page={data.page} hasMore={data.hasMore} count={rows.length} onPage={onPage} />
        </>
        );
      }}
    </QueryView>
  );
}

function Bookings({ cityId, cityName, page, onPage, linked }: { cityId: number; cityName: string; page: number; onPage: (p: number) => void; linked: boolean }) {
  const state = useApiQuery<CityListPage<CityBookingRow>>(cityBookingsPath(cityId), cityListQuery(page));

  return (
    <QueryView
      state={state}
      skeleton={<TableSkeleton cols={BOOKING_COLS} rows={5} label="Loading bookings…" />}
      isEmpty={(d) => cityBookingRows(d).length === 0}
      empty={<EmptyState title="Nothing booked here">No event in {cityName} has a booking against it.</EmptyState>}
    >
      {(data) => {
        // Normalised once, as above.
        const rows = cityBookingRows(data);
        return (
        <>
          <p className="small muted">
            Bookings whose <b>event</b> is in {cityName}, newest event day first — not bookings taken by vendors based here. A vendor from
            elsewhere working this city appears below; a local vendor working another city does not.
          </p>
          <div className="table-wrap">
            <table className="tbl">
              <TableHead cols={BOOKING_COLS} />
              <tbody>
                {rows.map((b) => (
                  <tr key={b.id}>
                    <td className="nowrap">{b.day || '—'}</td>
                    <td>
                      <span className="cell-main">{b.eventTitle ?? '—'}</span>
                      <span className="cell-sub">{b.bookingType || '—'}</span>
                    </td>
                    <td>{b.vendorName || '—'}</td>
                    <td>
                      <StatusPill map={BOOKING_STATUS} status={b.status} />
                    </td>
                    <td className="num">
                      {linked ? <Link href={`/bookings/${b.id}`}>{rupees(b.amountPaise)}</Link> : rupees(b.amountPaise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ListPager page={data.page} hasMore={data.hasMore} count={rows.length} onPage={onPage} />
        </>
        );
      }}
    </QueryView>
  );
}
