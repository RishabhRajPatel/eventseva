'use client';
// ADM-07 — the last twenty administrative actions, on the dashboard.
//
// WHAT THIS SCREEN DOES NOT DO, and why none of it is an oversight:
//
//  * **No friendly wording for `action`.** The column shows the raw string the server wrote —
//    `vendor.approve`, `refund.create` — in mono, exactly as `/audit` shows it. There are dozens of
//    action strings, defined by whichever call site wrote the row, and inventing an English
//    sentence for each would mean inventing meanings the API never stated. A reader who needs more
//    than the string has the audit log, which also has the before/after.
//  * **No before/after.** This route does not select those columns; only `/audit` does.
//  * **No pager and no filters.** The route takes no parameters and ends in `LIMIT 20`. The footer
//    says so rather than leaving the reader to assume the day was quiet.
//  * **No relative time ("2 hours ago").** The server's timestamp is shown as it came.
import Link from 'next/link';
import { formatDateTime } from '@eventseva/app-shared';
import { EmptyState, QueryView, TableHead, TableSkeleton, type Col } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { ACTIVITY_LIMIT, ACTIVITY_PATH, activityItems, activityTarget, type ActivityFeed } from '@/lib/activity';
import { isAdminRole, ROLE_LABELS } from '@/lib/roles';

const COLS: Col[] = [{ label: 'Time' }, { label: 'Admin' }, { label: 'Action' }, { label: 'Target' }];

export function RecentActivity() {
  const state = useApiQuery<ActivityFeed>(ACTIVITY_PATH);

  return (
    <section className="box stack" aria-labelledby="activity-title" data-testid="recent-activity">
      <div className="section-head">
        <h2 id="activity-title">Recent admin activity</h2>
        <Link href="/audit" className="small">
          Full audit log
        </Link>
      </div>

      <QueryView
        state={state}
        skeleton={<TableSkeleton cols={COLS} rows={5} label="Loading recent activity…" />}
        isEmpty={(d) => activityItems(d).length === 0}
        empty={<EmptyState title="No admin actions yet">Nothing has been recorded on this installation.</EmptyState>}
      >
        {(data) => {
          const items = activityItems(data);
          return (
            <>
              <div className="table-wrap">
                <table className="tbl">
                  <TableHead cols={COLS} />
                  <tbody>
                    {items.map((entry) => {
                      const target = activityTarget(entry);
                      return (
                        <tr key={entry.id} data-testid="activity-row">
                          {/* The server's timestamp, formatted but not recomputed. */}
                          <td className="nowrap">{entry.createdAt ? formatDateTime(entry.createdAt) : '—'}</td>
                          <td>
                            <span className="cell-main">{entry.adminEmail || '—'}</span>
                            {entry.adminRole ? (
                              <span className="role-badge">
                                {isAdminRole(entry.adminRole) ? ROLE_LABELS[entry.adminRole] : entry.adminRole}
                              </span>
                            ) : null}
                          </td>
                          <td className="mono">{entry.action || '—'}</td>
                          <td>
                            <span className="cell-sub">{target.type}</span>
                            {target.href ? (
                              <Link href={target.href} className="mono" title={target.title}>
                                {target.text}
                              </Link>
                            ) : (
                              <span className="mono" title={target.title}>
                                {target.text}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="small muted">
                {/* Said plainly: this is a window, not the whole log. The route has no paging. */}
                The last {ACTIVITY_LIMIT} actions, newest first. Older entries, and what each one
                changed, are in the <Link href="/audit">full audit log</Link>.
              </p>
            </>
          );
        }}
      </QueryView>
    </section>
  );
}
