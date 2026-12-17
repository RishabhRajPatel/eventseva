// The one idempotency key a request keeps across its retries.
//
// Kept in its own module with no imports at all, so it can be tested under plain Node — the same
// reason proxy-rules.ts sits beside proxy.ts in the website.

export const newKey = (prefix = 'book') => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * One idempotency key per distinct request, held across retries.
 *
 * `newKey()` on its own does not stop a double booking: minted inside the call, every attempt
 * carries a different key, and the server keys on (customer, key) — so a retry after a timeout
 * creates a *second* booking rather than returning the first. The key has to outlive the attempt
 * and change only when what is being asked for changes.
 *
 * The apps already do this inline with a ref; this is the same rule, in one place and testable.
 */
export function idempotency(prefix = 'book') {
  let sentBody = '';
  let key = newKey(prefix);
  return {
    /** The key for this body: the same one while the body is unchanged, a fresh one when it is not. */
    keyFor(body: unknown): string {
      const json = JSON.stringify(body);
      if (json !== sentBody) {
        sentBody = json;
        key = newKey(prefix);
      }
      return key;
    },
    /** After the request has succeeded: whatever is sent next is a new thing, not a retry. */
    done(): void {
      sentBody = '';
      key = newKey(prefix);
    },
  };
}
