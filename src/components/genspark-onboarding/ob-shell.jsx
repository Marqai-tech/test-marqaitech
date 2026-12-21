'use client';

/* Ported from the approved Genspark prototype — shell adjustments per owner:
 *  • Static top bar RESTORED (owner request): 3BoxesHRMS brand · global search ·
 *    Tech Globe company chip · AI Center · notifications (19) · Madhuri
 *    (tenant admin) profile — mirroring the HRMS app chrome. NO back button to
 *    the Modules page.
 *  • Sidebar = the Onboarding module ONLY. Home, Recruitment, Employees,
 *    Payroll, Compliance, Reports, Settings stub tabs are removed.
 *  • Admin View / Employee View role switch REMOVED (owner request) — the
 *    module is admin-only; stale localStorage role keys are ignored.
 *  • Pre-boarding pipeline tabs kept (Invitations → Documents → BGV →
 *    Employee Creation).
 */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState, useEffect, useRef } from 'react';
import { useStore, OB, resetDemo, pbOf, pbReady } from './ob-store';
import { Icon, Avatar, Menu, toast, Toasts } from './ob-ui';
import { DashboardPage, StartPage, ListPage, ProfileDrawer } from './ob-pages1';
import { BgvPage, TasksPage, AssetsPage } from './ob-pages2';
import { PayrollPage, PolicyPage, TrainingPage } from './ob-pages3';
import { BuddyPage, ReviewsPage } from './ob-pages4';
import { TemplatesPage, SettingsPage, ReportsPage } from './ob-pages5';
import { PbInvitePage, PbDocsPage, PbBgvPage, PbCreatePage } from './ob-preboarding';

/* ===== App shell: static top bar + onboarding-only sidebar + router ===== */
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

/* ===== Static top bar — mirrors the HRMS app header (owner request) ===== */
const NOTIFS = [
  { icon: 'send', tone: 'green', t: 'Invitation accepted — Rhea Mehta', d: 'Pre-boarding documents unlocked for the candidate', when: '12 min ago' },
  { icon: 'fileCheck', tone: 'blue', t: '3 documents awaiting review', d: 'Submitted by Aditya Rao · Passport, PAN, Address proof', when: '1 h ago' },
  { icon: 'shieldCheck', tone: 'teal', t: 'BGV cleared — Farhan Sheikh', d: 'All checks green · verification report attached', when: '3 h ago' },
  { icon: 'alert', tone: 'amber', t: 'Address mismatch in Aadhaar', d: 'Nikita Verma — needs an HR decision on the discrepancy', when: 'Yesterday' },
  { icon: 'userPlus', tone: 'purple', t: 'Employee ID MRT-014 created', d: 'Welcome credentials emailed to the candidate', when: 'Yesterday' },
];

function TopBar({ nav }) {
  const [q, setQ] = useState('');
  const [sugOpen, setSugOpen] = useState(false);
  const [nOpen, setNOpen] = useState(false);
  const [read, setRead] = useState(false);
  const sugRef = useRef(null);
  const nRef = useRef(null);

  useEffect(() => {
    const onDoc = e => {
      if (sugRef.current && !sugRef.current.contains(e.target)) setSugOpen(false);
      if (nRef.current && !nRef.current.contains(e.target)) setNOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const qq = q.trim().toLowerCase();
  const matches = qq ? Object.entries(PAGE_NAMES).filter(([, l]) => l.toLowerCase().includes(qq)).slice(0, 7) : [];
  const go = id => { nav(id); setQ(''); setSugOpen(false); };

  return <div className="top">
    {/* 3BoxesHRMS brand */}
    <div className="tb-brand" title="3Boxes HRMS">
      <div className="mk">
        <svg viewBox="0 0 35 11" width="20" height="8" fill="none">
          <rect x="0" y="0" width="9" height="9" rx="2" fill="white" opacity="0.9" />
          <rect x="13" y="0" width="9" height="9" rx="2" fill="white" opacity="0.9" />
          <rect x="26" y="0" width="9" height="9" rx="2" fill="white" opacity="0.9" />
        </svg>
      </div>
      <div className="tb-name"><b>3Boxes</b><span>HRMS</span></div>
    </div>

    {/* Global search — jumps to any onboarding screen */}
    <div className="gsearch" ref={sugRef} style={{ position: 'relative' }}>
      <Icon n="search" s={15} />
      <input
        value={q}
        placeholder="Search modules, company, employees..."
        onChange={e => { setQ(e.target.value); setSugOpen(true); }}
        onFocus={() => { if (qq) setSugOpen(true); }}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            if (matches[0]) go(matches[0][0]);
            else if (qq) toast(`No onboarding screen matches "${q.trim()}"`, 'info');
          } else if (e.key === 'Escape') setSugOpen(false);
        }}
        aria-label="Search modules, company, employees"
      />
      {sugOpen && matches.length > 0 && <div className="tbsug">
        {matches.map(([id, label]) => <div key={id} className="tbsug-i" onMouseDown={() => go(id)}><Icon n="arrowRight" s={13} />{label}</div>)}
      </div>}
    </div>

    {/* Company chip — Tech Globe */}
    <div className="compchip" title="Active company">
      <Icon n="globe" s={15} c="#15965f" />
      <b>Tech Globe</b>
    </div>

    <span className="sp" />

    {/* AI Center */}
    <button className="aicenter" title="AI Center" onClick={() => toast('AI Center is available on the module dashboards', 'info')}>
      <Icon n="sparkle" s={15} />
      <span>AI Center</span>
      <Icon n="chevDown" s={12} />
    </button>

    {/* Notifications — 19 unread */}
    <div className="tb-bell" ref={nRef}>
      <button className="iconbtn" title="Notifications" onClick={() => setNOpen(!nOpen)} aria-label="Notifications">
        <Icon n="bell" s={18} />
        {!read && <span className="badge">19</span>}
      </button>
      {nOpen && <div className="tbnot">
        <div className="tbnot-h">
          <b>Notifications</b>
          {!read && <button className="lnk" onClick={() => setRead(true)}>Mark all as read</button>}
        </div>
        {NOTIFS.map((n, i) => <div className="tbnot-i" key={i}>
          <span className={`pill ${n.tone}`}><span className="dot" /></span>
          <div className="tbnot-b"><b>{n.t}</b><span>{n.d}</span></div>
          <small>{n.when}</small>
        </div>)}
        <div className="tbnot-f">
          <button className="btn sm secondary" style={{ width: '100%' }} onClick={() => { setNOpen(false); nav('dashboard'); }}>Go to dashboard</button>
        </div>
      </div>}
    </div>

    {/* Profile — Madhuri · tenant admin */}
    <div className="tb-prof" title="Signed in as tenant admin">
      <Avatar name="Madhuri" s={32} />
      <div className="tb-prof-t"><b>Madhuri</b><span>tenant admin</span></div>
    </div>
  </div>;
}

function Sidebar({ page, nav, mini, setMini, s }) {
  return <aside className={`side ${mini ? 'mini' : ''}`}>
    <div className="brandrow">
      <button className="iconbtn" title={mini ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => setMini(!mini)}><Icon n="menu" s={18} /></button>
      {!mini && <div className="t" style={{ margin: 0 }}>Onboarding <small>3Boxes HRMS</small></div>}
    </div>
    <div className="nav">
      {NAV.map((n, i) => n.lbl ? (!mini ? <div key={i} className="navlbl" style={{ paddingLeft: 4 }}>{n.lbl}</div> : null) :
        <div key={n.id} className={`ni ${page === n.id ? 'on' : ''}`} onClick={() => nav(n.id)} title={n.label}><Icon n={n.icon} s={n.lbl ? 18 : 15} />{!mini && n.label}{n.badge && n.badge(s) > 0 && <span className="num">{n.badge(s)}</span>}</div>)}
    </div>
    <div className="sidefoot">
      <div className="ucard">
        <Avatar name="Meera Bansal" s={32} />
        {!mini && <div><div className="n">Meera Bansal</div><div className="r">HR Manager</div></div>}
        {!mini && <span className="sp" />}
        <Menu up items={[
          { label: 'Reset demo data', icon: 'refresh', onClick: resetDemo },
          { label: 'Help & process guide', icon: 'help', onClick: () => nav('dashboard') },
        ]} trigger={<button className="iconbtn" title="More" style={{ color: '#9fb3c2' }}><Icon n="moreH" s={16} /></button>} />
      </div>
      {!mini && <div className="pw"><Icon n="sparkle" s={12} />Powered by 3Boxes HRMS · v2.0</div>}
    </div>
  </aside>;
}

function App() {
  const s = useStore();
  const [page, setPageS] = useState(() => localStorage.getItem('ob_page_admin') || 'dashboard');
  const [params, setParams] = useState({});
  const [mini, setMini] = useState(() => typeof window !== 'undefined' && window.innerWidth < 820);
  const [profile, setProfile] = useState(null);
  const contentRef = useRef();
  const nav = (p, prm = {}) => { setPageS(p); setParams(prm); localStorage.setItem('ob_page_admin', p); if (contentRef.current) contentRef.current.scrollTop = 0; };
  window.__nav = nav; window.openProfile = id => setProfile(id);
  const P = { dashboard: DashboardPage, start: StartPage, list: ListPage, pbinvite: PbInvitePage, pbdocs: PbDocsPage, pbbgv: PbBgvPage, pbcreate: PbCreatePage, bgv: BgvPage, tasks: TasksPage, assets: AssetsPage, payroll: PayrollPage, policy: PolicyPage, training: TrainingPage, buddy: BuddyPage, reviews: ReviewsPage, templates: TemplatesPage, settings: SettingsPage, reports: ReportsPage };
  const Page = P[page] || P.dashboard;
  return <div className="app">
    <Sidebar page={page} nav={nav} mini={mini} setMini={setMini} s={s} />
    <div className="main">
      <TopBar nav={nav} />
      <div className="content" ref={contentRef} data-screen-label={PAGE_NAMES[page] || 'Dashboard'}>
        {Page ? <Page s={s} nav={nav} params={params} page={page} /> : <div>Loading…</div>}
      </div>
    </div>
    {profile && <ProfileDrawer id={profile} s={s} onClose={() => setProfile(null)} nav={(p, prm) => { setProfile(null); nav(p, prm); }} />}
    <Toasts />
  </div>;
}
export { App };
