// Where to send someone after they log in. The `?next=` in the login URL comes from whatever was
// in the address bar, which means it can also come from a link someone else wrote — so it is only
// ever followed when it points back into this site.
export function safeNext(next: string | null | undefined): string {
  if (!next) return '/';
  // A protocol-relative URL ('//evil.example') and a scheme ('https://…', 'javascript:…') both
  // leave this site; only a single leading slash is a path on it.
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  // A backslash is treated as a slash by some browsers, so '/\evil.example' is another way out.
  if (next.includes('\\')) return '/';
  return next;
}

/**
 * The same, for the vendor dashboard — but narrower: it must land inside /partner, because the two
 * sides have separate sessions and sending a vendor to a customer page after logging in would show
 * them a page their dashboard token cannot load.
 */
export function safePartnerNext(next: string | null | undefined): string {
  const path = safeNext(next);
  if (path !== '/partner' && !path.startsWith('/partner/')) return '/partner';
  return path.startsWith('/partner/login') ? '/partner' : path;
}
