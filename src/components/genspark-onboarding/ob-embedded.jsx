'use client';

import { Suspense } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { App } from './ob-shell';
import './ob-styles.css';

const preScreens = {
  'pre-dashboard': dynamic(() => import('@/app/(dashboard)/preboarding/page')),
  'pre-invitation': dynamic(() => import('@/app/(dashboard)/preboarding/invitation/page')),
  'pre-documents': dynamic(() => import('@/app/(dashboard)/preboarding/documents/page')),
  'pre-bgv': dynamic(() => import('@/app/(dashboard)/preboarding/bgv/page')),
  'pre-employee': dynamic(() => import('@/app/(dashboard)/preboarding/employee/page')),
  'pre-reports': dynamic(() => import('@/app/(dashboard)/preboarding/reports/page')),
  'pre-settings': dynamic(() => import('@/app/(dashboard)/preboarding/settings/page')),
};

const preRoutes = {
  '/preboarding': 'pre-dashboard',
  '/preboarding/invitation': 'pre-invitation',
  '/preboarding/documents': 'pre-documents',
  '/preboarding/bgv': 'pre-bgv',
  '/preboarding/employee': 'pre-employee',
  '/preboarding/reports': 'pre-reports',
  '/preboarding/settings': 'pre-settings',
};

const screens = new Set([
  'dashboard', 'start', 'list', 'bgv', 'assets', 'payroll', 'tasks',
  'policy', 'training', 'buddy', 'reviews', 'templates', 'reports', 'settings',
]);

function EmbeddedOnboarding() {
  const router = useRouter();
  const search = useSearchParams();
  const requested = search.get('tab') || 'dashboard';
  const page = screens.has(requested) ? requested : 'dashboard';
  const PreScreen = Object.prototype.hasOwnProperty.call(preScreens, requested)
    ? preScreens[requested] : null;

  function handlePreNavigation(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target;
    const link = target instanceof Element ? target.closest('a[href]') : null;
    if (!(link instanceof HTMLAnchorElement) || link.target || link.hasAttribute('download')) return;
    const url = new URL(link.href, window.location.href);
    if (url.origin !== window.location.origin || url.search || url.hash) return;
    const tab = preRoutes[url.pathname];
    if (!tab) return;
    event.preventDefault();
    router.push('/genspark-onboarding?tab=' + tab);
  }

  if (PreScreen) return <div onClickCapture={handlePreNavigation}><PreScreen /></div>;
  return <App embeddedPage={page} onNavigate={tab => {
    if (screens.has(tab)) router.push('/genspark-onboarding?tab=' + encodeURIComponent(tab));
  }} />;
}

export default function OnboardingApp() {
  return <Suspense fallback={<div className="p-6 text-sm text-slate-500">Loading onboarding…</div>}>
    <EmbeddedOnboarding />
  </Suspense>;
}
