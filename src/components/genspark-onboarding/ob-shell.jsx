'use client';

/* Ported from the approved Genspark prototype — shell adjustments per owner:
 *  • NO static top bar (search / view toggle / company chip / language /
 *    notifications / avatar) — the HRMS app shell already provides that chrome.
 *  • Sidebar = the Onboarding module ONLY. Home, Recruitment, Employees,
 *    Payroll, Compliance, Reports, Settings stub tabs are removed.
 *  • Pre-boarding pipeline tabs added (Invitations → Documents → BGV →
 *    Employee Creation) — the admin view switch lives in the sidebar.
 */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState, useRef } from 'react';
import { useStore, OB, resetDemo, pbOf, pbReady } from './ob-store';
import { Icon, Avatar, Menu, toast, Toasts } from './ob-ui';
import { DashboardPage, StartPage, ListPage, ProfileDrawer } from './ob-pages1';
import { BgvPage, TasksPage, AssetsPage } from './ob-pages2';
import { PayrollPage, PolicyPage, TrainingPage } from './ob-pages3';
import { BuddyPage, ReviewsPage } from './ob-pages4';
import { TemplatesPage, SettingsPage, ReportsPage } from './ob-pages5';
import { PbInvitePage, PbDocsPage, PbBgvPage, PbCreatePage } from './ob-preboarding';
import { PortalPage } from './ob-portal';

/* ===== App shell: onboarding-only sidebar + router + role switch ===== */
const NAV = [
  { id: 'dashboard', label: 'Dashboard', icon: 'layout' },
  { id: 'start', label: 'Start Onboarding', icon: 'userPlus', badge: s => s.candidates.filter(c => c.status === 'Offer Accepted').length + s.onb.filter(o => o.status === 'Pending Approval').length },
  { id: 'list', label: 'Onboarding List', icon: 'list' },
  { lbl: 'Pre-boarding' },
  { id: 'pbinvite', label: 'Send Invitations', icon: 'send', badge: s => s.candidates.filter(c => c.status === 'Offer Accepted' && pbOf(s, c.id).invite.status === 'Not Sent').length },
  { id: 'pbdocs', label: 'Document Review', icon: 'fileCheck', badge: s => s.candidates.filter(c => c.status === 'Offer Accepted' && pbOf(s, c.id).docs.some(d => d.status === 'Submitted')).length },
  { id: 'pbbgv', label: 'BGV Initiation', icon: 'shieldCheck', badge: s => s.candidates.filter(c => c.status === 'Offer Accepted' && ['In Progress', 'Discrepancy'].includes(pbOf(s, c.id).bgv.status)).length },
  { id: 'pbcreate', label: 'Employee Creation', icon: 'idcard', badge: s => s.candidates.filter(c => c.status === 'Offer Accepted' && pbReady(pbOf(s, c.id))).length },
  { lbl: 'Pre-joining' },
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

function Sidebar({ page, nav, mini, setMini, role, setRole, s }) {
  return <aside className={`side ${mini ? 'mini' : ''}`}>
    <div className="brandrow">
      <button className="iconbtn" title={mini ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => setMini(!mini)}><Icon n="menu" s={18} /></button>
      {!mini && <div className="t" style={{ margin: 0 }}>Onboarding <small>3Boxes HRMS</small></div>}
    </div>
    <div className="sw">
      {!mini ? <div className="rolesw" title="Switch between the HR Admin view and the New Joiner (employee) view">
        <button className={role === 'admin' ? 'on' : ''} onClick={() => setRole('admin')}><Icon n="shield" s={13} />Admin View</button>
        <button className={role === 'emp' ? 'on' : ''} onClick={() => setRole('emp')}><Icon n="user" s={13} />Employee View</button>
      </div> : <div style={{ display: 'grid', gap: 4 }}>
        <button className={`iconbtn ${role === 'admin' ? 'on' : ''}`} style={{ margin: '0 auto', color: role === 'admin' ? '#5fe0a3' : undefined }} title="Admin View" onClick={() => setRole('admin')}><Icon n="shield" s={16} /></button>
        <button className="iconbtn" style={{ margin: '0 auto', color: role === 'emp' ? '#5fe0a3' : undefined }} title="Employee View" onClick={() => setRole('emp')}><Icon n="user" s={16} /></button>
      </div>}
    </div>
    <div className="nav">
      {role === 'admin' ? <>
        {NAV.map((n, i) => n.lbl ? (!mini ? <div key={i} className="navlbl" style={{ paddingLeft: 4 }}>{n.lbl}</div> : null) :
          <div key={n.id} className={`ni ${page === n.id ? 'on' : ''}`} onClick={() => nav(n.id)} title={n.label}><Icon n={n.icon} s={n.lbl ? 18 : 15} />{!mini && n.label}{n.badge && n.badge(s) > 0 && <span className="num">{n.badge(s)}</span>}</div>)}
      </> : <>
        {[['portal', 'home', 'My Onboarding'], ['p-tasks', 'clipboard', 'My Tasks'], ['p-docs', 'file', 'My Documents'], ['p-policy', 'fileCheck', 'Policies'], ['p-training', 'cap', 'My Schedule'], ['p-team', 'users', 'My Team & Buddy'], ['p-assets', 'laptop', 'My Assets'], ['p-payroll', 'bank', 'Bank & Tax Details'], ['p-feedback', 'message', 'Feedback']].map(([id, i, l]) =>
          <div key={id} className={`ni ${page === id ? 'on' : ''}`} onClick={() => nav(id)} title={l}><Icon n={i} s={18} />{!mini && l}</div>)}
      </>}
    </div>
    <div className="sidefoot">
      <div className="ucard">
        <Avatar name={role === 'admin' ? 'Meera Bansal' : 'Farhan Sheikh'} s={32} />
        {!mini && <div><div className="n">{role === 'admin' ? 'Meera Bansal' : 'Farhan Sheikh'}</div><div className="r">{role === 'admin' ? 'HR Manager' : 'New Joiner · Sales'}</div></div>}
        {!mini && <span className="sp" />}
        <Menu up items={[
          { label: 'Reset demo data', icon: 'refresh', onClick: resetDemo },
          { label: 'Help & process guide', icon: 'help', onClick: () => nav(role === 'admin' ? 'dashboard' : 'portal') },
        ]} trigger={<button className="iconbtn" title="More" style={{ color: '#9fb3c2' }}><Icon n="moreH" s={16} /></button>} />
      </div>
      {!mini && <div className="pw"><Icon n="sparkle" s={12} />Powered by 3Boxes HRMS · v2.0</div>}
    </div>
  </aside>;
}

function App() {
  const s = useStore();
  const [role, setRoleS] = useState(() => localStorage.getItem('ob_role') || 'admin');
  const [page, setPageS] = useState(() => localStorage.getItem('ob_page_' + (localStorage.getItem('ob_role') || 'admin')) || (role === 'admin' ? 'dashboard' : 'portal'));
  const [params, setParams] = useState({});
  const [mini, setMini] = useState(false);
  const [profile, setProfile] = useState(null);
  const contentRef = useRef();
  const nav = (p, prm = {}) => { setPageS(p); setParams(prm); localStorage.setItem('ob_page_' + role, p); if (contentRef.current) contentRef.current.scrollTop = 0; };
  const setRole = r => { setRoleS(r); localStorage.setItem('ob_role', r); const p = localStorage.getItem('ob_page_' + r) || (r === 'admin' ? 'dashboard' : 'portal'); setPageS(p); setParams({}); };
  window.__nav = nav; window.openProfile = id => setProfile(id);
  const P = { dashboard: DashboardPage, start: StartPage, list: ListPage, pbinvite: PbInvitePage, pbdocs: PbDocsPage, pbbgv: PbBgvPage, pbcreate: PbCreatePage, bgv: BgvPage, tasks: TasksPage, assets: AssetsPage, payroll: PayrollPage, policy: PolicyPage, training: TrainingPage, buddy: BuddyPage, reviews: ReviewsPage, templates: TemplatesPage, settings: SettingsPage, reports: ReportsPage };
  const Page = role === 'admin' ? (P[page] || P.dashboard) : PortalPage;
  return <div className="app">
    <Sidebar page={page} nav={nav} mini={mini} setMini={setMini} role={role} setRole={setRole} s={s} />
    <div className="main">
      <div className="content" ref={contentRef} data-screen-label={role === 'admin' ? (PAGE_NAMES[page] || 'Dashboard') : 'Employee ' + page}>
        {Page ? <Page s={s} nav={nav} params={params} page={page} /> : <div>Loading…</div>}
      </div>
    </div>
    {profile && <ProfileDrawer id={profile} s={s} onClose={() => setProfile(null)} nav={(p, prm) => { setProfile(null); nav(p, prm); }} />}
    <Toasts />
  </div>;
}
export { App };
