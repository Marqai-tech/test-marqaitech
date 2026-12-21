import { Suspense } from 'react';
import { NewOnboardingAssetsIt } from '@/components/new-onboarding/assets-it-screen';

export const metadata = {
  title: 'Assets & IT | New Onboarding',
};

export default function NewOnboardingAssetsItPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-sm font-medium text-slate-400">Loading Equipment Assignment Board…</div>}>
      <NewOnboardingAssetsIt />
    </Suspense>
  );
}
