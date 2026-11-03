import type { Metadata } from 'next';
import { ProfileView } from './ProfileView';

export const metadata: Metadata = {
  title: 'My account',
  robots: { index: false, follow: false },
};

export default function AccountPage() {
  return <ProfileView />;
}
