'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { useStore } from './ob-store';
import { Toasts } from './ob-ui';
import { DashboardPage, StartPage, ListPage, ProfileDrawer } from './ob-pages1';
import { BgvPage, TasksPage, AssetsPage } from './ob-pages2';
import { PayrollPage, PolicyPage, TrainingPage } from './ob-pages3';
import { BuddyPage, ReviewsPage } from './ob-pages4';
import { TemplatesPage, SettingsPage, ReportsPage } from './ob-pages5';


// Onboarding screen labels.
const NAV = [
  { id: 'dashboard', label: 'Dashboard', icon: 'layout' },
  { id: 'start', label: 'Start Onboarding', icon: 'userPlus', badge: s => s.candidates.filter(c => c.status === 'Offer Accepted').length + s.onb.filter(o => o.status === 'Pending Approval').length },
  { id: 'list', label: 'Onboarding List', icon: 'list' },
  { lbl: 'Joining setup' },
  { id: 'bgv', label: 'Documents & BGV', icon: 'shieldCheck' },
  { id: 'assets', label: 'Assets & IT', icon: 'laptop' },
  { id: 'payroll', label: 'Payroll Setup', icon: 'wallet' },
  { lbl: 'Joining & Integration' },
  { id: 'tasks', label: 'Task Management', icon: 'clipboard', badge: s => s.tasks.filter(t => t.status === 'Pending Approval').length },
  { id: 'policy', label: 'Policy Acknowledgement', icon: 'fileCheck' },
  { id: 'training', label: 'Training & Induction', icon: 'cap' },
  { id: 'buddy', label: 'Manager & Buddy', icon: 'users' },
  { id: 'reviews', label: 'Follow-up Reviews', icon: 'calendar' },
  { lbl: 'Configure & Analyse' },
  { id: 'templates', label: 'Templates', icon: 'layers' },
  { id: 'reports', label: 'Reports', icon: 'chart' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];
const PAGE_NAMES = Object.fromEntries(NAV.filter(n => n.id).map(n => [n.id, n.label]));

// The shared HRMS layout supplies the sidebar and header.
function App({ embeddedPage = 'dashboard', onNavigate }) {
  const s = useStore();
  const [params, setParams] = useState({});
  const [profile, setProfile] = useState(null);
  const contentRef = useRef();
  const nav = useCallback((page, prm = {}) => {
    setParams(prm);
    if (onNavigate) onNavigate(page);
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [onNavigate]);
  useEffect(() => {
    const openProfile = id => setProfile(id);
    window.__nav = nav;
    window.openProfile = openProfile;
    return () => {
      if (window.__nav === nav) delete window.__nav;
      if (window.openProfile === openProfile) delete window.openProfile;
    };
  }, [nav]);
  const pages = { dashboard: DashboardPage, start: StartPage, list: ListPage, bgv: BgvPage, tasks: TasksPage, assets: AssetsPage, payroll: PayrollPage, policy: PolicyPage, training: TrainingPage, buddy: BuddyPage, reviews: ReviewsPage, templates: TemplatesPage, settings: SettingsPage, reports: ReportsPage };
  const Page = pages[embeddedPage] || pages.dashboard;
  return <div className="genspark-workspace">
    <div className="content" ref={contentRef} data-screen-label={PAGE_NAMES[embeddedPage] || 'Dashboard'}>
      <Page s={s} nav={nav} params={params} page={embeddedPage} />
    </div>
    {profile && <ProfileDrawer id={profile} s={s} onClose={() => setProfile(null)} nav={(page, prm) => { setProfile(null); nav(page, prm); }} />}
    <Toasts />
  </div>;
}
export { App };
