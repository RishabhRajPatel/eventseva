'use client';
// ADM-41 — what happened after an announcement went out.
//
// `GET /v1/admin/broadcasts/:id/recipients` had no caller. **It is not a pre-send preview**, which
// is what `:id/preview` is and has always been wired to: `broadcast_recipients` rows are written
// by `send()`, so before a send this list is empty by construction. The controller calls it
// "Delivery results".
//
// THE WORD THIS SCREEN WILL NOT USE IS "DELIVERED". From the service:
//
//     "'Delivered' here means the push left this server — `notifications.pushed_at`. Whether a
//      phone with a dead token actually showed it is not something this system can observe, and
//      claiming otherwise in a column called 'delivered' would be the kind of number that gets
//      quoted later."
//
// So the three figures are "In their inbox" (the row exists), "Push sent" (`pushedAt`) and
// "Opened" (`readAt`) — the last being the only one that is evidence a person saw anything.
import { useState } from 'react';
import { formatDateTime } from '@eventseva/app-shared';
import { EmptyState, Fact, QueryView, TableHead, TableSkeleton, type Col } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import {
  deliveryRows, deliveryState, deliveryTotals, RECIPIENTS_PAGE, recipientsPath, type Recipients,
} from '@/lib/broadcasts';

const COLS: Col[] = [{ label: 'Who' }, { label: 'Language' }, { label: 'What happened' }, { label: 'When' }];

export function DeliveryLog({ broadcastId }: { broadcastId: string }) {
  const [page, setPage] = useState(1);
  const state = useApiQuery<Recipients>(recipientsPath(broadcastId), page > 1 ? { page } : {});

  return (
    <section className="stack-tight" aria-labelledby="delivery-log-title" data-testid="delivery-log">
      <h4 id="delivery-log-title">What happened after it went out</h4>

      <QueryView
        state={state}
        skeleton={<TableSkeleton cols={COLS} rows={4} label="Loading delivery results…" />}
        isEmpty={(d) => deliveryTotals(d).total === 0}
        empty={
          <EmptyState title="No recipients recorded">
            Nobody was written to for this announcement. That happens when the audience was empty at the moment it was sent.
          </EmptyState>
        }
      >
        {(data) => {
          const totals = deliveryTotals(data);
          const rows = deliveryRows(data);
          return (
            <>
              {/* The server's totals for the whole announcement — not counted from this page. */}
              <div className="facts">
                <Fact label="Written to">{totals.total}</Fact>
                <Fact label="Push left the server">{totals.pushed}</Fact>
                <Fact label="Opened in the app">{totals.read}</Fact>
              </div>
              <p className="hint">
                <b>&ldquo;Push left the server&rdquo; is not &ldquo;delivered&rdquo;.</b> EventSeva can see that it handed the
                message to the push service; whether a phone with a stale token ever showed it is not something it can
                observe. Everyone counted under &ldquo;Written to&rdquo; has it in their in-app inbox either way.
              </p>

              <div className="table-wrap">
                <table className="tbl" aria-label="Delivery results">
                  <TableHead cols={COLS} />
                  <tbody>
                    {rows.map((r) => {
                      const what = deliveryState(r);
                      return (
                        <tr key={r.userId}>
                          <td>{r.name ?? <span className="hint">Name not recorded</span>}</td>
                          <td>{r.language === 'hi' ? 'Hindi' : r.language === 'en' ? 'English' : (r.language || '—')}</td>
                          <td title={what.hint}>{what.label}</td>
                          <td className="nowrap">
                            {r.readAt
                              ? formatDateTime(r.readAt, 'en')
                              : r.pushedAt
                                ? formatDateTime(r.pushedAt, 'en')
                                : r.createdAt
                                  ? formatDateTime(r.createdAt, 'en')
                                  : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* The shared Pager navigates by link; this panel's page is local state. */}
              {data.page > 1 || data.hasMore ? (
                <nav className="pager" aria-label="Pages">
                  <span className="muted">
                    Showing {(data.page - 1) * RECIPIENTS_PAGE + 1}–{(data.page - 1) * RECIPIENTS_PAGE + rows.length} of {totals.total}
                  </span>
                  <div className="btn-row">
                    {data.page > 1 ? (
                      <button type="button" className="btn btn-small" onClick={() => setPage(data.page - 1)}>
                        ← Previous
                      </button>
                    ) : null}
                    {data.hasMore ? (
                      <button type="button" className="btn btn-small" onClick={() => setPage(data.page + 1)}>
                        Next {RECIPIENTS_PAGE} →
                      </button>
                    ) : null}
                  </div>
                </nav>
              ) : null}
            </>
          );
        }}
      </QueryView>
    </section>
  );
}
