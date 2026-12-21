'use client';

/* Ported 1:1 from the approved Genspark prototype — do not hand-edit formatting. */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState, useRef } from 'react';
import { useStore, OB, resetDemo } from './ob-store';
import { Icon, Avatar, Menu, toast, Toasts } from './ob-ui';
import { DashboardPage, StartPage, ListPage, ProfileDrawer } from './ob-pages1';
import { BgvPage, TasksPage, AssetsPage } from './ob-pages2';
import { PayrollPage, PolicyPage, TrainingPage } from './ob-pages3';
import { BuddyPage, ReviewsPage } from './ob-pages4';
import { TemplatesPage, SettingsPage, ReportsPage } from './ob-pages5';
import { PortalPage } from './ob-portal';


/* ===== App shell: sidebar, topbar, router, role switch ===== */
const NAV = [
  { id: 'dashboard', label: 'Dashboard', icon: 'layout' },
  { id: 'start', label: 'Start Onboarding', icon: 'userPlus', badge: s => s.candidates.filter(c => c.status === 'Offer Accepted').length + s.onb.filter(o => o.status === 'Pending Approval').length },
  { id: 'list', label: 'Onboarding List', icon: 'list' },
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

function Sidebar({ page, nav, mini, role, s }) {
  const [obOpen, setObOpen] = useState(true);
  const top = [['home', 'Home'], ['briefcase', 'Recruitment'], ['users', 'Employees']];
  const bot = [['wallet', 'Payroll'], ['shield', 'Compliance'], ['chart', 'Reports'], ['settings', 'Settings']];
  const stub = l => toast(`${l} is outside the Onboarding module in this prototype`, 'info');
  return <aside className={`side ${mini ? 'mini' : ''}`}>
    <div className="brand"><div className="mk"><i><b /><b /><b /></i></div>{!mini && <div className="t">3Boxes <span style={{ fontWeight: 500, fontSize: 12 }}>HRMS</span><small>People · Process · Technology</small></div>}</div>
    <div className="nav">
      {role === 'admin' ? <>
        {top.map(([i, l]) => <div key={l} className="ni" onClick={() => stub(l)} title={l}><Icon n={i} s={18} />{!mini && l}</div>)}
        <div className={`ni ${'on'}`} onClick={() => setObOpen(!obOpen)} title="Onboarding"><Icon n="rocket" s={18} />{!mini && <>Onboarding<span className="chev"><Icon n={obOpen ? 'chevUp' : 'chevDown'} s={14} /></span></>}</div>
        {obOpen && !mini && <div className="sub">
          {NAV.map((n, i) => n.lbl ? <div key={i} className="navlbl" style={{ paddingLeft: 4 }}>{n.lbl}</div> :
            <div key={n.id} className={`ni ${page === n.id ? 'on' : ''}`} onClick={() => nav(n.id)}><Icon n={n.icon} s={15} />{n.label}{n.badge && n.badge(s) > 0 && <span className="num">{n.badge(s)}</span>}</div>)}
        </div>}
        {obOpen && mini && NAV.filter(n => n.id).map(n => <div key={n.id} className={`ni ${page === n.id ? 'on' : ''}`} style={{ justifyContent: 'center' }} onClick={() => nav(n.id)} title={n.label}><Icon n={n.icon} s={17} /></div>)}
        {bot.map(([i, l]) => <div key={l} className="ni" onClick={() => stub(l)} title={l}><Icon n={i} s={18} />{!mini && l}</div>)}
      </> : <>
        {[['portal', 'home', 'My Onboarding'], ['p-tasks', 'clipboard', 'My Tasks'], ['p-docs', 'file', 'My Documents'], ['p-policy', 'fileCheck', 'Policies'], ['p-training', 'cap', 'My Schedule'], ['p-team', 'users', 'My Team & Buddy'], ['p-assets', 'laptop', 'My Assets'], ['p-payroll', 'bank', 'Bank & Tax Details'], ['p-feedback', 'message', 'Feedback']].map(([id, i, l]) =>
          <div key={id} className={`ni ${page === id ? 'on' : ''}`} onClick={() => nav(id)} title={l}><Icon n={i} s={18} />{!mini && l}</div>)}
      </>}
    </div>
    <div className="sidefoot">
      <div className="ucard">{role === 'admin' ? <><Avatar name="Meera Bansal" s={32} />{!mini && <div><div className="n">Meera Bansal</div><div className="r">HR Manager</div></div>}</> : <><Avatar name="Farhan Sheikh" s={32} />{!mini && <div><div className="n">Farhan Sheikh</div><div className="r">New Joiner · Sales</div></div>}</>}</div>
      {!mini && <div className="pw"><Icon n="sparkle" s={12} />Powered by 3Boxes HRMS · v2.0</div>}
    </div>
  </aside>;
}

function TopBar({ role, setRole, mini, setMini, s, nav }) {
  const [q, setQ] = useState(''); const [openN, setOpenN] = useState(false);
  const res = q.length > 1 ? s.onb.filter(o => (o.name + o.id + o.emp + o.dept).toLowerCase().includes(q.toLowerCase())).slice(0, 6) : [];
  const unread = s.notifs.filter(n => !n.read).length;
  return <div className="top">
    <button className="iconbtn" onClick={() => setMini(!mini)}><Icon n="menu" s={20} /></button>
    <div style={{ position: 'relative', flex: 1, maxWidth: 440 }}>
      <div className="gsearch" style={{ maxWidth: 'none' }}><Icon n="search" s={16} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={role === 'admin' ? 'Search joiners by name, Onboarding ID or Employee ID…' : 'Search help articles…'} /></div>
      {res.length > 0 && <div className="menu" style={{ left: 0, right: 0 }}>{res.map(o => <div key={o.id} className="mi" onClick={() => { setQ(''); window.openProfile(o.id); }}><Avatar name={o.name} s={24} /><div><div className="sb" style={{ color: 'var(--ink)' }}>{o.name}</div><div className="xs mut">{o.id} · {o.dept}</div></div></div>)}</div>}
    </div>
    <span className="sp" />
    <div className="rolesw" title="Switch between the HR Admin view and the New Joiner (employee) view">
      <button className={role === 'admin' ? 'on' : ''} onClick={() => setRole('admin')}><Icon n="shield" s={14} />Admin View</button>
      <button className={role === 'emp' ? 'on' : ''} onClick={() => setRole('emp')}><Icon n="user" s={14} />Employee View</button>
    </div>
    <div className="compchip"><Icon n="building" s={18} c="#2f6bd8" /><div><span className="mut">3Boxes HRMS Demo</span><b>TechNova Solutions</b></div></div>
    <div className="row sm sb" style={{ gap: 5, color: 'var(--ink2)' }}><Icon n="globe" s={16} />EN</div>
    <div style={{ position: 'relative' }}>
      <button className="iconbtn" onClick={() => { setOpenN(!openN); }}><Icon n="bell" s={19} />{unread > 0 && <span className="badge">{unread}</span>}</button>
      {openN && <div className="menu" style={{ width: 330, padding: 0 }}>
        <div className="row" style={{ padding: '10px 12px', borderBottom: '1px solid var(--bd2)' }}><b>Notifications</b><span className="sp" /><button className="lnk" onClick={() => OB.readNotifs()}>Mark all read</button></div>
        <div style={{ maxHeight: 320, overflow: 'auto' }}>{s.notifs.slice(0, 8).map(n => <div key={n.id} className="mi" style={{ whiteSpace: 'normal', alignItems: 'flex-start', borderRadius: 0, padding: '10px 12px' }} onClick={() => { setOpenN(false); if (role === 'admin') nav(n.page); }}>
          <span style={{ width: 8, height: 8, borderRadius: 4, background: n.read ? 'transparent' : 'var(--g)', marginTop: 5, flex: 'none' }} /><div><div style={{ color: 'var(--ink)' }}>{n.t}</div><div className="xs mut">{n.ts}</div></div></div>)}</div>
      </div>}
    </div>
    <Menu items={[{ label: 'Reset demo data', icon: 'refresh', onClick: resetDemo }, { label: 'Help & process guide', icon: 'help', onClick: () => role === 'admin' ? nav('dashboard') : nav('portal') }, '-', { label: 'Sign out', icon: 'logout', onClick: () => toast('Sign-out is disabled in the prototype', 'info') }]}
      trigger={<div className="row" style={{ cursor: 'pointer', gap: 9 }}>{role === 'admin' ? <><Avatar name="Meera Bansal" s={34} /><div style={{ lineHeight: 1.25 }}><div className="sb">Meera Bansal</div><div className="xs mut">HR Manager</div></div></> : <><Avatar name="Farhan Sheikh" s={34} /><div style={{ lineHeight: 1.25 }}><div className="sb">Farhan Sheikh</div><div className="xs mut">New Joiner</div></div></>}<Icon n="chevDown" s={14} /></div>} />
  </div>;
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
  const P = { dashboard: DashboardPage, start: StartPage, list: ListPage, bgv: BgvPage, tasks: TasksPage, assets: AssetsPage, payroll: PayrollPage, policy: PolicyPage, training: TrainingPage, buddy: BuddyPage, reviews: ReviewsPage, templates: TemplatesPage, settings: SettingsPage, reports: ReportsPage };
  const Page = role === 'admin' ? (P[page] || P.dashboard) : PortalPage;
  return <div className="app">
    <Sidebar page={page} nav={nav} mini={mini} role={role} s={s} />
    <div className="main">
      <TopBar role={role} setRole={setRole} mini={mini} setMini={setMini} s={s} nav={nav} />
      <div className="content" ref={contentRef} data-screen-label={role === 'admin' ? (PAGE_NAMES[page] || 'Dashboard') : 'Employee ' + page}>
        {Page ? <Page s={s} nav={nav} params={params} page={page} /> : <div>Loading…</div>}
      </div>
    </div>
    {profile && <ProfileDrawer id={profile} s={s} onClose={() => setProfile(null)} nav={(p, prm) => { setProfile(null); nav(p, prm); }} />}
    <Toasts />
  </div>;
}
export { App };
