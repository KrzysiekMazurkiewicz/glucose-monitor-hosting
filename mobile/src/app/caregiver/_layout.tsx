import { Redirect } from 'expo-router';
import { AppTabs } from '@/features/tabs';
import { useSession } from '@/state/session';

export default function CaregiverLayout() {
  const { mode } = useSession();
  if (mode !== 'caregiver') return <Redirect href="/" />;
  return <AppTabs caregiver />;
}
