import { Suspense } from 'react';
import { NewOnboardingList } from '@/components/new-onboarding/list-screen';

export const metadata = {
  title: 'Employee Onboarding | New Onboarding',
};

export default function NewOnboardingListPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-sm font-medium text-slate-400">Loading Employee Onboarding…</div>}>
      <NewOnboardingList />
    </Suspense>
  );
}
