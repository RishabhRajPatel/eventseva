// ADM-30b — taking ownership of a case, in the two places that have one.
//
//   POST /v1/admin/dispute-cases/:id/assign   @AdminRoles('support', 'finance'), no @StepUp
//   POST /v1/admin/risk/cases/:id/assign      @AdminRoles('support', 'finance'), no @StepUp
//
// Both had no caller. Both take the SAME body — `class AssignDto { @IsUUID() adminId: string }` —
// and both read the actor from the session while taking the target from that body. So assigning
// to yourself is simply sending your own id, which the panel already holds: `AdminSession.admin`
// is `{ id, email, role }`.
//
// **THIS IS ASSIGN-TO-SELF ONLY, AND THAT IS A LIMIT OF THE API, NOT A CHOICE.** A picker would
// need a list of admins to pick from, and the only `SELECT … FROM admin_users` list in the whole
// API is embedded in `GET /v1/admin/audit`, which is `super` only — while these two routes are
// support and finance. There is no roster those roles can read, so there is nothing to populate a
// picker with. Offering one built from the handful of admins who happen to appear on existing
// cases would be a directory with no way of knowing who was missing from it.
//
// **THERE IS NO UNASSIGN.** `AssignDto.adminId` is `@IsUUID()` and not optional, and neither
// service accepts null — `assigned_to` can be moved but never cleared. The panel therefore does
// not offer it rather than sending something the DTO would refuse.
//
// WHERE THE TWO ROUTES DIFFER, and both differences are the server's:
//   * **A closed risk case is refused**: `UPDATE risk_cases … WHERE id = $1 AND closed_at IS NULL`,
//     and a missing row becomes `NOT_FOUND` "Case not found or already closed."
//   * **A decided dispute is NOT refused.** `lock()` checks only that the row exists, so the
//     server would happily assign a resolved dispute. The panel does not offer it on one — the
//     same choice the page already makes for its other actions, which `movesFor` reduces to
//     "reopen" once a case is closed — but that is the panel's judgement and not an API rule.
//   * The "target is an active admin" check answers differently: `ADMIN_NOT_FOUND` (400) for a
//     dispute, `NOT_FOUND` (404) for a risk case. Neither should be reachable while sending your
//     own id, but an admin deactivated mid-session would see it.

export const disputeAssignPath = (id: string) => `/v1/admin/dispute-cases/${id}/assign`;
export const riskAssignPath = (id: string) => `/v1/admin/risk/cases/${id}/assign`;

/** `AssignDto`, whole. The only field either route takes. */
export const assignBody = (adminId: string): { adminId: string } => ({ adminId });

export type Ownership = 'unassigned' | 'mine' | 'theirs';

/** Who holds a case, from the point of view of whoever is signed in. */
export function ownershipOf(assignedTo: string | null | undefined, meId: string): Ownership {
  if (!assignedTo) return 'unassigned';
  return assignedTo === meId ? 'mine' : 'theirs';
}

/**
 * Whether there is anything to do.
 *
 * Re-assigning a case to the admin who already holds it would write an audit row and an event
 * saying somebody took a case they already had.
 */
export const canTakeCase = (ownership: Ownership): boolean => ownership !== 'mine';

/**
 * What the button says.
 *
 * **A case somebody else holds says so on the button.** Both services overwrite `assigned_to`
 * without complaint, so taking one is a silent takeover unless the screen is the thing that is not
 * silent about it — which is why the other admin is named here and again in the confirmation.
 */
export function takeLabel(ownership: Ownership, holderEmail?: string | null): string {
  if (ownership === 'mine') return 'You have this case';
  if (ownership === 'theirs') return `Take it from ${holderEmail ?? 'the current owner'}`;
  return 'Take this case';
}

/** The two refusals these routes can produce, in words an admin can act on. */
export const ASSIGN_ERRORS: Record<string, string> = {
  ADMIN_NOT_FOUND: 'Your admin account is no longer active. Sign in again.',
  RISK_CASE_CLOSED: 'This case has been closed, so it cannot be taken.',
};
