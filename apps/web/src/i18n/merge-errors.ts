// The one rule the dashboard's bundle needs, kept apart from i18next so it can be tested directly.
//
// The two bundles key their error strings differently. The Partner app names them by its own
// wording (`errors.otpTooSoon`) and maps the API's codes onto those names in its own lib; the
// customer bundle is keyed by the code itself (`errors.OTP_TOO_SOON`), which is what the shared
// `errorText()` asks for — and `errorText()` is what every dashboard screen calls. So the
// dashboard was asking its bundle for names it did not have, and i18next renders a missing key as
// the key: a vendor who asked for a second code too soon saw the literal `errors.OTP_TOO_SOON`.
//
// Laying the codes underneath the partner's own strings fixes both halves: anything the Partner
// app words for itself still wins, and every remaining code resolves to a sentence instead of a
// code. The interpolation names ride along with the strings — `chooseError()` fills `seconds`,
// `max`, `attemptsLeft` and `count`, the names the customer strings were written against.
type Tree = Record<string, unknown>;

export function withErrorCodes<T extends Tree>(partner: T, customer: Tree): T {
  const theirs = (customer.errors ?? {}) as Tree;
  const ours = (partner.errors ?? {}) as Tree;
  return { ...partner, errors: { ...theirs, ...ours } };
}
