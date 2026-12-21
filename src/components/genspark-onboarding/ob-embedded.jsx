'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { App } from './ob-shell';
import './ob-styles.css';

const screens = new Set([
  'dashboard', 'start', 'list', 'bgv', 'assets', 'payroll', 'tasks',
  'policy', 'training', 'buddy', 'reviews', 'templates', 'reports', 'settings',
]);

function EmbeddedOnboarding() {
  const router = useRouter();
  const search = useSearchParams();
  const requested = search.get('tab') || 'dashboard';
  const page = screens.has(requested) ? requested : 'dashboard';
  return <App embeddedPage={page} onNavigate={tab => {
    if (screens.has(tab)) router.push('/genspark-onboarding?tab=' + encodeURIComponent(tab));
  }} />;
}

export default function OnboardingApp() {
  return <Suspense fallback={<div className="p-6 text-sm text-slate-500">Loading onboarding…</div>}>
    <EmbeddedOnboarding />
  </Suspense>;
}
