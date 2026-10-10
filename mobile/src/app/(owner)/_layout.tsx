import { Redirect } from 'expo-router';
import { AppTabs } from '@/features/tabs';
import { useSession } from '@/state/session';

export default function OwnerLayout() {
  const { mode } = useSession();
  if (mode !== 'owner') return <Redirect href="/" />;
  return <AppTabs />;
}
