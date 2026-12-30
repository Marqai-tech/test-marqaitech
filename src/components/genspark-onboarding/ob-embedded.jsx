'use client';

import { Suspense, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { App } from './ob-shell';
import { OB } from './ob-store';
import { getAuthHeaders } from '@/lib/token-storage';
import { useCompanyContextStore } from '@/store/companyContextStore';
import './ob-styles.css';

// Preboarding embedded screens REMOVED (2026-12-30 user request — the
// Preboarding tab group is gone from the module sidebar; /preboarding/*
// routes stay alive standalone for RBAC but are no longer embedded here).
// Kept: the REAL BGV Result screen (renamed from "Documents & BGV"). Waits
// for the vendor BGV result; Failed rows let HR request On hold / Revoke
// credentials through the configured business approval chain (server-enforced
// Failed gate + approval history).
const preScreens = {
  'bgv': dynamic(() => import('@/app/(dashboard)/genspark-onboarding/bgv/page')),
};

const screens = new Set([
  'dashboard', 'start', 'list', 'assets', 'payroll', 'tasks',
  'policy', 'training', 'buddy', 'reviews', 'templates', 'reports', 'settings',
]);

function EmbeddedOnboarding() {
  const router = useRouter();
  const search = useSearchParams();
  const requested = search.get('tab') || 'dashboard';
  const page = screens.has(requested) ? requested : 'dashboard';
  const PreScreen = Object.prototype.hasOwnProperty.call(preScreens, requested)
    ? preScreens[requested] : null;

  // ── Live sync from other modules (single source of truth) ──────────
  // On mount, pull departments (Employee module), leave policies (Leave
  // → Leave Setup) and attendance policies (Attendance → Policy Rules)
  // into the store so Templates picks from live data. Runs once, silent
  // on failure — the module keeps working on local data if the call fails.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        let cid = null;
        try { cid = useCompanyContextStore.getState().effectiveCompanyId?.() || null; } catch (e) { /* context not hydrated yet */ }
        const url = '/api/genspark-onboarding/sync-data' + (cid ? `?companyId=${encodeURIComponent(cid)}` : '');
        const res = await fetch(url, { headers: getAuthHeaders(), credentials: 'include' });
        if (!res.ok) return;
        const data = await res.json();
        if (!alive || !data || typeof data !== 'object') return;
        if ((data.departments && data.departments.length) ||
            (data.leavePolicies && data.leavePolicies.length) ||
            (data.attendancePolicies && data.attendancePolicies.length) ||
            (data.joiners && data.joiners.length) ||
            (data.managers && data.managers.length) ||
            (data.employees && data.employees.length)) {
          OB.setSync(data);
        }
      } catch (e) { /* silent — local demo data stays */ }
      // ── LIVE WIRING: full store state from the real HRMS tables ──
      // Onboardings, tasks, preboarding documents & BGV, policy acks,
      // assets, trainings, follow-up reviews. Replaces the prototype seed
      // so the Dashboard (and every screen) renders REAL data.
      try {
        const res = await fetch('/api/genspark-onboarding/state', { headers: getAuthHeaders(), credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          if (alive && data && typeof data === 'object' && Array.isArray(data.onb)) {
            OB.hydrateLive(data);
          }
        }
      } catch (e) { /* silent — local demo data stays */ }
      // ── LIVE WIRING: Templates tab reads the real OnboardingTemplatePackage
      //    rows (shared across devices; Save/Delete persist through the same
      //    API the HRMS template library uses). ──
      try {
        const res = await fetch('/api/onboarding/template-packages', { headers: getAuthHeaders(), credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          if (alive && data && Array.isArray(data.packages) && data.packages.length) OB.hydrateTemplates(data.packages);
        }
      } catch (e) { /* silent — seeded templates stay */ }
      // ── LIVE WIRING: Settings tab restores the saved module configuration
      //    (general timeline, workflow, notifications, rules, masters). ──
      try {
        let cid2 = null; try { cid2 = useCompanyContextStore.getState().effectiveCompanyId?.() || null; } catch (e2) { /* not hydrated */ }
        const res = await fetch('/api/genspark-onboarding/settings' + (cid2 ? `?companyId=${encodeURIComponent(cid2)}` : ''), { headers: getAuthHeaders(), credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          if (alive && data && data.moduleSettings) OB.hydrateModuleSettings(data.moduleSettings);
        }
      } catch (e) { /* silent — default settings stay */ }
    })();
    return () => { alive = false; };
  }, []);

  if (PreScreen) return <PreScreen />;
  return <App embeddedPage={page} onNavigate={tab => {
    // 'bgv' routes to the REAL BGV Result screen (preScreens) — it is
    // no longer in the mock screens set, so accept it here too.
    if (screens.has(tab) || tab === 'bgv') router.push('/genspark-onboarding?tab=' + encodeURIComponent(tab));
  }} />;
}

export default function OnboardingApp() {
  return <Suspense fallback={<div className="p-6 text-sm text-slate-500">Loading onboarding…</div>}>
    <EmbeddedOnboarding />
  </Suspense>;
}
