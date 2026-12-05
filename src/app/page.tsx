'use client';

// ─────────────────────────────────────────────────────────────
// PREBOARDING REDESIGN — MOCK PROTOTYPE SHELL (renders at /)
// Design system: exact CSS of the live requisitions module
// (Segoe UI · indigo ink palette · rq component patterns)
// ─────────────────────────────────────────────────────────────

import { useState } from 'react';
import { pbCss } from '@/components/preboarding-mock/pbCss';
import { DashboardScreen } from '@/components/preboarding-mock/screen-dashboard';
import { InvitationScreen } from '@/components/preboarding-mock/screen-invitation';
import { DocumentsScreen } from '@/components/preboarding-mock/screen-documents';
import { BgvScreen } from '@/components/preboarding-mock/screen-bgv';
import { EmployeeScreen } from '@/components/preboarding-mock/screen-employee';
import { ReportsScreen } from '@/components/preboarding-mock/screen-reports';
import { SettingsScreen } from '@/components/preboarding-mock/screen-settings';
import { CANDIDATES, currentStage, PIPELINE_COUNTS } from '@/components/preboarding-mock/data';

const TABS = [
  { key: 'dashboard', label: 'Dashboard', icon: '📊' },
  { key: 'invitation', label: 'Send Invitation', icon: '✉️', badge: PIPELINE_COUNTS.invitation },
  { key: 'documents', label: 'Review Documents', icon: '📂', badge: PIPELINE_COUNTS.documents },
  { key: 'bgv', label: 'Initiate BGV', icon: '🛡️', badge: PIPELINE_COUNTS.bgv },
  { key: 'employee', label: 'Create Employee', icon: '🧑‍💻', badge: PIPELINE_COUNTS.employee },
  { key: 'reports', label: 'Reports', icon: '📈' },
  { key: 'settings', label: 'Settings', icon: '⚙️' },
];

const OTHER_MODULES = [
  { label: 'Dashboard', icon: '🏠' },
  { label: 'Recruitment', icon: '🎯' },
  { label: 'Onboarding', icon: '🚀' },
  { label: 'Employees', icon: '👥' },
  { label: 'Attendance', icon: '🗓️' },
  { label: 'Leave', icon: '🌴' },
  { label: 'Payroll', icon: '💰' },
];

const TITLES: Record<string, string> = {
  dashboard: 'Preboarding Dashboard',
  invitation: 'Send Invitation',
  documents: 'Review Documents',
  bgv: 'Initiate BGV',
  employee: 'Create Employee',
  reports: 'Preboarding Reports',
  settings: 'Preboarding Settings',
};

export default function PreboardingMockPage() {
  const [tab, setTab] = useState('dashboard');
  const [focusId, setFocusId] = useState<string | null>(null);

  const go = (t: string) => {
    setTab(t);
    setFocusId(null);
    window.history.replaceState(null, '', `?tab=${t}`);
    window.scrollTo({ top: 0 });
  };

  const focusCandidate = (id: string, t: string) => {
    setFocusId(id);
    setTab(t);
    window.history.replaceState(null, '', `?tab=${t}`);
  };

  const pendingInvites = CANDIDATES.filter((c) => c.invitation.status === 'not_sent' || c.invitation.status === 'expired').length;
  const pendingDocs = CANDIDATES.filter((c) => ['in_review', 'rejected', 'uploading'].includes(stageOf(c))).length;

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: pbCss }} />
      <div className="pb-shell">
        <div style={{ display: 'flex', minHeight: '100vh' }}>
          {/* Sidebar chrome */}
          <aside className="sb-side">
            <div className="sb-logo">
              <span className="lg">3B</span>
              <div>
                <b>3Boxes HRMS</b>
                <span>Preboarding</span>
              </div>
            </div>
            <nav className="sb-nav">
              <div className="sb-sec">Preboarding</div>
              {TABS.map((t) => (
                <div key={t.key} className={`sb-it ${tab === t.key ? 'on' : ''}`} onClick={() => go(t.key)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && go(t.key)}>
                  <span className="ic">{t.icon}</span>
                  {t.label}
                  {t.badge ? <span className="bdg">{t.badge}</span> : null}
                </div>
              ))}
              <div className="sb-sec">Modules</div>
              {OTHER_MODULES.map((m) => (
                <div key={m.label} className="sb-it" style={{ opacity: 0.55, cursor: 'default' }}>
                  <span className="ic">{m.icon}</span>
                  {m.label}
                </div>
              ))}
            </nav>
            <div className="sb-user">
              <span className="pb-av" style={{ background: 'linear-gradient(135deg,#6366f1,#8b5cf6)' }}>HR</span>
              <div>
                <b>HR Manager</b>
                <span>Marq AI Tech</span>
              </div>
            </div>
          </aside>

          {/* Main column */}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            <header className="sb-top">
              <span className="sb-crumb">HR / Preboarding / <b>{TITLES[tab]}</b></span>
              <div className="ml">
                <input className="pb-inp" placeholder="Search candidates…" style={{ width: 210, padding: '6px 12px', fontSize: 12.5 }} />
                <span className="pb-chip pb-c-brand" title="Invitations waiting">✉️ {pendingInvites}</span>
                <span className="pb-chip pb-c-warn" title="Documents waiting">📂 {pendingDocs}</span>
              </div>
            </header>

            <main className="pb-page" style={{ flex: 1 }}>
              <h1 style={{ marginBottom: 4 }}>{TITLES[tab]}</h1>
              <span className="pb-mut" style={{ fontSize: 12.5 }}>
                {tab === 'dashboard' && 'Offer-accepted candidates moving through invitation → documents → BGV → employee creation'}
                {tab === 'invitation' && 'Step 1 of 4 — invite the candidate to complete My Profile and upload documents'}
                {tab === 'documents' && 'Step 2 of 4 — review every uploaded file, approve or request re-upload'}
                {tab === 'bgv' && 'Step 3 of 4 — send the candidate for background verification'}
                {tab === 'employee' && 'Step 4 of 4 — create the employee record and login'}
                {tab === 'reports' && 'Exports and summaries for the whole preboarding pipeline'}
                {tab === 'settings' && 'Configure checklist, BGV timing, gates and notifications'}
              </span>

              {/* Tab strip */}
              <div className="pb-tabs" style={{ marginTop: 14 }}>
                {TABS.map((t) => (
                  <button key={t.key} className={`pb-tab ${tab === t.key ? 'on' : ''}`} onClick={() => go(t.key)} type="button">
                    <span>{t.icon}</span>
                    {t.label}
                    {t.badge ? <span className="n">{t.badge}</span> : null}
                  </button>
                ))}
              </div>

              {/* Screens */}
              {tab === 'dashboard' && <DashboardScreen onNavigate={go} onSelect={focusCandidate} />}
              {tab === 'invitation' && <InvitationScreen key={focusId ?? 'inv'} selectedId={focusId} />}
              {tab === 'documents' && <DocumentsScreen key={focusId ?? 'doc'} selectedId={focusId} />}
              {tab === 'bgv' && <BgvScreen key={focusId ?? 'bgv'} selectedId={focusId} />}
              {tab === 'employee' && <EmployeeScreen key={focusId ?? 'emp'} selectedId={focusId} />}
              {tab === 'reports' && <ReportsScreen />}
              {tab === 'settings' && <SettingsScreen />}
            </main>
          </div>
        </div>
      </div>

      {/* Mock notice bar */}
      <div className="pb-mockbar">
        <span className="dot" />
        MOCK PREVIEW — design proposal for approval · sample data only · nothing is saved or connected to the real module
      </div>
    </>
  );
}

function stageOf(c: (typeof CANDIDATES)[number]) {
  switch (currentStage(c)) {
    case 'documents': {
      const hasReview = c.documents.some((d) => d.status === 'pending_review');
      const hasRej = c.documents.some((d) => d.status === 'rejected');
      const hasUp = c.documents.some((d) => d.status === 'uploading');
      if (hasReview) return 'in_review';
      if (hasRej) return 'rejected';
      if (hasUp) return 'uploading';
      return 'documents';
    }
    default:
      return currentStage(c);
  }
}
