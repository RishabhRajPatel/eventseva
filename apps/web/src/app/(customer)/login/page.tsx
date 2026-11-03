import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoginView } from './LoginView';

export const metadata: Metadata = {
  title: 'Log in',
  // A login page has nothing to index and should never be a search result.
  robots: { index: false, follow: false },
};

export default function LoginPage() {
  // useSearchParams needs a boundary; the form is useful before the query string is read.
  return (
    <Suspense>
      <LoginView />
    </Suspense>
  );
}
