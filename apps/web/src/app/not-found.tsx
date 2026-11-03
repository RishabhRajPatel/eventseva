// For a URL that matches neither side of the site. It sits outside both layouts, so it has no
// translations to draw on — both languages are written out instead.
import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="page" style={{ maxWidth: '32rem' }}>
      <div className="card stack">
        <h1>We could not find that page</h1>
        <p className="muted" lang="hi">
          यह पेज नहीं मिला।
        </p>
        <Link className="btn" href="/">
          Go to the home page
        </Link>
      </div>
    </div>
  );
}
