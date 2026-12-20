// ADM-07 — the dashboard's recent-activity feed.
//
// `GET /v1/admin/dashboard/activity` (admin-ops.controller.ts:171-181) is a `@AdminRoles('super')`
// read over `admin_audit_log`, joined to `admin_users`, `ORDER BY l.id DESC LIMIT 20`. It takes no
// query parameters at all: no page, no cursor, no filter, no range. So this module offers none —
// a pager with nothing behind it would be a lie about what the screen can show.
//
// WHY `super` ONLY, AND WHY IT IS GATED ON THE AUDIT SECTION. The controller's own comment:
//
//     "`super` only, and that is not an oversight. The full audit log is already restricted to
//      `super` (`GET /v1/admin/audit`), so putting a live feed of the same rows on a dashboard
//      every admin can open would quietly undo that restriction — the kind of leak that happens
//      because a widget looked harmless rather than because anybody decided it."
//
// These are the same rows as `/audit`, so the gate is the EXISTING `audit` section rather than a
// new one. That is the same restriction expressed once, not a second one that can drift from it.
import { humanize, shortId } from './labels.ts';
import { auditTargetHref } from './audit.ts';
import { canView, type AdminRole } from './roles.ts';

export const ACTIVITY_PATH = '/v1/admin/dashboard/activity';

/** The server's own `LIMIT 20`. Hardcoded there, so it is a fact here, not a preference. */
export const ACTIVITY_LIMIT = 20;

/**
 * One row, exactly as the SELECT names it — and nothing else.
 *
 * `before`/`after` are columns on the table but **are not selected by this route**, so no diff can
 * be shown here; that is what `/audit` is for. `requestId` is the only nullable field: it was added
 * by migration `20261127000001`, so rows written before it have none.
 */
export interface ActivityEntry {
  id: number;
  action: string;
  targetType: string;
  targetId: string | null;
  requestId: string | null;
  createdAt: string;
  adminEmail: string;
  adminRole: string;
}

export interface ActivityFeed {
  items: ActivityEntry[];
}

/** Same gate as the audit log, which is where these rows come from. */
export const canSeeActivity = (role: AdminRole): boolean => canView(role, 'audit');

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/**
 * The feed, **in the order the server sent it**.
 *
 * Deliberately no sort. The server orders by `l.id DESC`, not by `created_at`, and those two can
 * disagree — two rows written inside one transaction share a timestamp, and a clock that steps
 * backwards puts an older stamp on a newer row. The sequence is the authority on what happened
 * after what, so re-sorting here would replace the true order with a plausible one.
 *
 * Rows missing a required field are kept, not dropped: the renderer shows a dash for what is
 * absent. An action nobody can read is still an action that happened, and silently discarding it
 * would make the feed claim a quieter day than there was.
 */
export function activityItems(data: unknown): ActivityEntry[] {
  const items = (data as { items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items)) return [];
  return items
    .filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
    .map((row, index) => ({
      // `id` is a bigserial, parsed to a number by the backend's INT8 type parser (db.service.ts:15).
      id: typeof row.id === 'number' ? row.id : index,
      action: str(row.action) ?? '',
      targetType: str(row.targetType) ?? '',
      targetId: str(row.targetId),
      requestId: str(row.requestId),
      createdAt: str(row.createdAt) ?? '',
      adminEmail: str(row.adminEmail) ?? '',
      adminRole: str(row.adminRole) ?? '',
    }));
}

/**
 * How a target reads, by the same rules the audit log already uses — `humanize` for the type,
 * `shortId` for a UUID, and `auditTargetHref` for the two types that have an admin page.
 *
 * Reused rather than reimplemented: these rows ARE audit rows, and a second mapping would be a
 * second thing to keep in step.
 */
export function activityTarget(entry: Pick<ActivityEntry, 'targetType' | 'targetId'>): {
  type: string;
  text: string;
  href: string | null;
  title: string | undefined;
} {
  const id = entry.targetId;
  const isUuid = id !== null && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  return {
    type: entry.targetType ? humanize(entry.targetType) : '—',
    text: id === null ? '—' : isUuid ? shortId(id) : id,
    href: entry.targetType && id !== null ? auditTargetHref(entry.targetType, id) : null,
    title: id ?? undefined,
  };
}
