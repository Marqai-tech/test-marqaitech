'use client';

/* Ported 1:1 from the approved Genspark prototype — do not hand-edit formatting. */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState, useEffect, Fragment } from 'react';
import { TODAY, addDays, diffDays, fmtD, fmtDS, DEPTS, LOCATIONS, EMP_TYPES, COMPANIES, OWNER_ROLES, CATS, MODULE_KEYS, PEOPLE, DOC_TYPES, BGV_CHECKS, pickTemplate, onbTasks, isOverdue, progressOf, statusOf, stageOf, STAGES, STATUS_LABEL_TONE, docStatus, moduleDone, OB, ME, tier1Label } from './ob-store';
import { Icon, Avatar, Emp, Btn, Pill, Field, Inp, Sel, TA, Toggle, Check, Seg, ChipSel, Tabs, FSel, SearchBox, Menu, RowMenu, Modal, Drawer, Confirm, toast, DataTable, Donut, Bars, LineChart, PBar, PageHead, Card, Kpi, Kpi2, HowTo, Empty, Stepper, exportData, ExportBtn, validate } from './ob-ui';

/* ===== Dashboard · Start Onboarding · Onboarding List · Profile ===== */
function OStatus({ s, o }) { const st = statusOf(s, o); return <Pill tone={STATUS_LABEL_TONE[st]} dot>{st}</Pill>; }
const live = s => s.onb.filter(o => !['Withdrawn', 'Rejected'].includes(o.status));
const phaseLbl = off => off < 0 ? 'Pre-boarding' : off === 0 ? 'Day 1' : off <= 7 ? 'Week 1' : off <= 30 ? 'Month 1' : 'Month 2–3';

/* ---------------- DASHBOARD ---------------- */
function DashboardPage({ s, nav }) {
  const L = live(s);
  const act = L.filter(o => o.status !== 'Completed');
  const T = s.tasks.filter(t => act.find(o => o.id === t.onb));
  const pend = T.filter(t => t.status !== 'Completed' && t.status !== 'Skipped');
  const over = pend.filter(isOverdue);
  const docsP = act.filter(o => docStatus(o) !== 'Verified').length;
  const itP = act.filter(o => !moduleDone(s, o, 'it') || !moduleDone(s, o, 'asset')).length;
  const trP = act.filter(o => !moduleDone(s, o, 'induction')).length;
  const polP = act.filter(o => !moduleDone(s, o, 'policy')).length;
  const comp = L.filter(o => o.status === 'Completed').length;
  const stageCounts = STAGES.map((_, i) => L.filter(o => stageOf(s, o) === i && o.status !== 'Pending Approval').length);
  const ready = s.candidates.filter(c => c.status === 'Offer Accepted').length;
  const pipe = [
    { l: 'Offer Accepted', v: ready, ic: 'fileCheck', c: '#22b573', go: 'start' },
    { l: 'Onboarding Initiated', v: L.filter(o => stageOf(s, o) <= 1 && o.status !== 'Completed').length, ic: 'rocket', c: '#2f6bd8', go: 'list' },
    { l: 'Docs & BGV', v: stageCounts[2], ic: 'shieldCheck', c: '#f0a020', go: 'bgv' },
    { l: 'Day-1 Ready', v: stageCounts[3], ic: 'laptop', c: '#6a46d8', go: 'assets' },
    { l: 'Joined & Integrating', v: stageCounts[4], ic: 'users', c: '#0d8a8a', go: 'tasks' },
    { l: 'HR Review', v: stageCounts[5], ic: 'clipboard', c: '#c23b7a', go: 'list' },
    { l: 'Completed', v: comp, ic: 'checkCircle', c: '#15965f', go: 'reports' },
  ];
  const depts = DEPTS.map(d => ({ l: d, v: L.filter(o => o.dept === d).length })).filter(d => d.v).sort((a, b) => b.v - a.v).slice(0, 6);
  const allT = s.tasks.filter(t => L.find(o => o.id === t.onb));
  const cP = Math.round(allT.filter(t => t.status === 'Completed').length / allT.length * 100);
  const ipP = Math.round(allT.filter(t => ['In Progress', 'Pending Approval'].includes(t.status)).length / allT.length * 100);
  const overCat = {}; over.forEach(t => overCat[t.cat] = (overCat[t.cat] || 0) + 1);
  const assetAlloc = act.filter(o => s.assets.some(a => a.to === o.id && a.cat === 'Laptop')).length;
  const polAck = (() => { const all = act.flatMap(o => o.policies); return all.length ? Math.round(all.filter(p => p.status === 'Acknowledged').length / all.length * 100) : 0; })();
  const trPct = act.length ? Math.round(act.filter(o => moduleDone(s, o, 'induction')).length / act.length * 100) : 0;
  const ups = act.flatMap(o => o.reviews.filter(r => r.status !== 'Completed').map(r => ({ o, r }))).sort((a, b) => a.r.due > b.r.due ? 1 : -1).slice(0, 4);
  const joining = act.filter(o => o.doj >= TODAY).sort((a, b) => a.doj > b.doj ? 1 : -1).slice(0, 4);
  const appr = s.onb.filter(o => o.status === 'Pending Approval').length + s.tasks.filter(t => t.status === 'Pending Approval').length + s.onb.filter(o => o.status === 'HR Review').length;
  const Status = ({ title, icon, pct, a, b, la, lb, illo, go }) => <Card title={title} icon={icon} action={<button className="lnk" onClick={() => nav(go)}>View Details <Icon n="arrowRight" s={12} /></button>}>
    <div className="row" style={{ gap: 14 }}><Donut pct={pct} s={74} sw={8} /><div className="col" style={{ gap: 8, flex: 1 }}>
      <div className="row sm"><span style={{ width: 8, height: 8, borderRadius: 4, background: '#15965f' }} /><span style={{ flex: 1 }}>{la}</span><b>{a}</b></div>
      <div className="row sm"><span style={{ width: 8, height: 8, borderRadius: 4, background: '#f0a020' }} /><span style={{ flex: 1 }}>{lb}</span><b>{b}</b></div></div>
      <div style={{ color: '#2f6bd8', opacity: .8 }}><Icon n={illo} s={34} w={1.5} /></div></div></Card>;
  return <div>
    <div className="banner">
      <div style={{ width: 76, height: 76, borderRadius: 18, background: '#fff', display: 'grid', placeItems: 'center', boxShadow: 'var(--sh)', color: 'var(--g)', zIndex: 1 }}><Icon n="rocket" s={38} w={1.6} /></div>
      <div style={{ zIndex: 1 }}><h1 style={{ fontSize: 24, fontWeight: 800, color: '#0f2a3d' }}>Onboarding Dashboard</h1><p style={{ fontSize: 14, color: 'var(--ink2)', marginTop: 4 }}>Track and manage new joiner progress at a glance</p>
        <div className="row mt12" style={{ gap: 8 }}><Btn v="primary" icon="userPlus" onClick={() => nav('start')}>Start Onboarding</Btn>{appr > 0 && <Btn v="outline" icon="checkCircle" onClick={() => nav('tasks', { tab: 'approvals' })}>{appr} awaiting your approval</Btn>}</div></div>
      <span className="sp" /><div className="welcome" style={{ zIndex: 1 }}>Welcome Aboard!{s.live ? <span style={{ marginLeft: 10, fontSize: 11, fontWeight: 700, letterSpacing: .4, color: '#15965f', background: '#eaf7f0', border: '1px solid #bfe6cf', borderRadius: 99, padding: '3px 10px', verticalAlign: 'middle' }}>● LIVE DATA</span> : null}</div>
    </div>
    <HowTo storageKey="dash" title="End-to-end onboarding process" steps={[
      { t: 'Offer Accepted', d: 'Recruitment hands over the joiner', who: 'Recruiter' }, { t: 'Start Onboarding', d: 'Pick template, owners & timeline', who: 'HR' },
      { t: 'Documents & BGV', d: 'Collect, verify, run background checks', who: 'HR / Vendor' }, { t: 'Day-1 Readiness', d: 'IT accounts, laptop, payroll setup', who: 'IT / Payroll' },
      { t: 'Joining & Induction', d: 'Policies, induction, buddy, tasks', who: 'Joiner / Manager' }, { t: '30-60-90 Reviews', d: 'Structured follow-ups', who: 'Manager' }, { t: 'HR Closure', d: 'Review & mark Completed', who: 'HR Manager' }]} />
    <div className="kpis" style={{ gridTemplateColumns: 'repeat(8,1fr)' }}>
      <Kpi icon="users" tone="green" v={act.length} l="Active Onboardings" onClick={() => nav('list')} />
      <Kpi icon="clipboard" tone="amber" v={pend.length} l="Tasks Pending" onClick={() => nav('tasks')} />
      <Kpi icon="alert" tone="red" v={over.length} l="Tasks Overdue" onClick={() => nav('tasks', { tab: 'overdue' })} />
      <Kpi icon="file" tone="blue" v={docsP} l="Documents Pending" onClick={() => nav('bgv')} />
      <Kpi icon="laptop" tone="purple" v={itP} l="IT / Asset Pending" onClick={() => nav('assets')} />
      <Kpi icon="cap" tone="teal" v={trP} l="Induction Pending" onClick={() => nav('training')} />
      <Kpi icon="shield" tone="blue" v={polP} l="Policy Ack. Pending" onClick={() => nav('policy')} />
      <Kpi icon="checkCircle" tone="green" v={comp} l="Onboarding Completed" onClick={() => nav('list', { status: 'Completed' })} />
    </div>
    <div className="grid mb16" style={{ gridTemplateColumns: '1.15fr 1fr' }}>
      <Card dark title="Onboarding Pipeline" icon="route" action={<button className="lnk" style={{ color: '#fff' }} onClick={() => nav('list')}>View Details <Icon n="arrowRight" s={12} /></button>}>
        <div className="row" style={{ alignItems: 'flex-start', padding: '8px 0 4px' }}>{pipe.map((p, i) => <Fragment key={p.l}>
          <div style={{ flex: 1, textAlign: 'center', cursor: 'pointer' }} onClick={() => nav(p.go)}>
            <div style={{ width: 38, height: 38, borderRadius: '50%', background: p.c + '22', color: p.c, display: 'grid', placeItems: 'center', margin: '0 auto' }}><Icon n={p.ic} s={18} /></div>
            <div className="sb" style={{ fontSize: 11, color: p.c, marginTop: 6, minHeight: 28, lineHeight: 1.2 }}>{p.l}</div><div className="b" style={{ fontSize: 17 }}>{p.v}</div></div>
          {i < pipe.length - 1 && <div style={{ paddingTop: 10, color: '#8aa' }}><Icon n="arrowRight" s={14} /></div>}</Fragment>)}</div>
        <div className="row mt12" style={{ gap: 3, height: 6 }}>{pipe.map(p => <div key={p.l} style={{ flex: 1, background: p.c, borderRadius: 4, height: 6 }} />)}</div>
      </Card>
      <Card dark title="Department-wise Onboarding" icon="users" action={<button className="lnk" style={{ color: '#fff' }} onClick={() => nav('reports')}>View Details <Icon n="arrowRight" s={12} /></button>}>
        <Bars data={depts} h={110} onBar={d => nav('list', { dept: d.l })} />
      </Card>
    </div>
    <div className="grid mb16" style={{ gridTemplateColumns: '1.15fr 1fr' }}>
      <Card dark title="Overall Task Progress" icon="chart" action={<button className="lnk" style={{ color: '#fff' }} onClick={() => nav('tasks')}>View Details <Icon n="arrowRight" s={12} /></button>}>
        <div className="row" style={{ gap: 18 }}>
          <Donut s={110} sw={12} label="Overall Progress" segs={[{ v: cP, c: '#15965f' }, { v: ipP, c: '#2f6bd8' }, { v: 100 - cP - ipP, c: '#f0a020' }]} />
          <div className="col" style={{ gap: 9, minWidth: 130 }}>{[['Completed', cP, '#15965f'], ['In Progress', ipP, '#2f6bd8'], ['Pending', 100 - cP - ipP, '#f0a020']].map(([l, v, c]) => <div key={l} className="row sm"><span style={{ width: 9, height: 9, borderRadius: 5, background: c }} /><span style={{ flex: 1 }}>{l}</span><b>{v}%</b></div>)}</div>
          <div style={{ flex: 1, borderLeft: '1px solid var(--bd2)', paddingLeft: 14 }}><div className="xs mut sb">Avg. completion of December joiners</div><LineChart pts={[12, 34, 51, cP]} labels={['Week 1', 'Week 2', 'Week 3', 'Week 4']} h={120} /></div>
        </div>
      </Card>
      <div className="card" style={{ background: 'linear-gradient(110deg,#fff1f1,#fff8f8)', borderColor: '#f6d3d3' }}>
        <div className="ch" style={{ borderColor: '#f6dede', color: 'var(--red)' }}><Icon n="alert" s={16} />Overdue Tasks<span className="ca"><button className="lnk" style={{ color: 'var(--red)' }} onClick={() => nav('tasks', { tab: 'overdue' })}>View Details <Icon n="arrowRight" s={12} /></button></span></div>
        <div className="cb row" style={{ gap: 20 }}>
          <div style={{ textAlign: 'center', minWidth: 120 }}><div style={{ fontSize: 46, fontWeight: 800, color: 'var(--red)', lineHeight: 1 }}>{over.length}</div><div className="sb mt8">Tasks Overdue</div>
            <Btn size="sm" v="danger" className="mt12" icon="send" onClick={() => OB.remind([...new Set(over.map(t => t.onb))], 'overdue tasks')}>Remind all owners</Btn></div>
          <div style={{ flex: 1, borderLeft: '1px solid #f3d1d1', paddingLeft: 18 }}><div className="b mb12">Top Categories</div>
            {Object.entries(overCat).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => <div key={k} className="row sm" style={{ marginBottom: 8 }}><span style={{ width: 8, height: 8, borderRadius: 4, background: 'var(--red)' }} /><span style={{ flex: 1 }}>{k}</span><b>{v}</b></div>)}
            {!over.length && <div className="mut sm">Nothing overdue — great job!</div>}</div>
          <div style={{ color: '#f08a8a' }}><Icon n="clock" s={60} w={1.3} /></div>
        </div>
      </div>
    </div>
    <div className="grid g4 mb16">
      <Status title="Assets Allocation" icon="laptop" pct={act.length ? Math.round(assetAlloc / act.length * 100) : 0} a={assetAlloc} b={act.length - assetAlloc} la="Allocated" lb="Pending" illo="laptop" go="assets" />
      <Status title="Policy Acknowledgement" icon="shieldCheck" pct={polAck} a={polAck + '%'} b={100 - polAck + '%'} la="Acknowledged" lb="Pending" illo="shieldCheck" go="policy" />
      <Status title="Induction Completion" icon="cap" pct={trPct} a={trPct + '%'} b={100 - trPct + '%'} la="Completed" lb="Pending" illo="cap" go="training" />
      <Card title="Upcoming Follow-ups" icon="calendar" action={<button className="lnk" onClick={() => nav('reviews')}>View Details <Icon n="arrowRight" s={12} /></button>}>
        {ups.map(({ o, r }) => <div key={o.id + r.type} className="row sm" style={{ marginBottom: 7 }}><span style={{ width: 8, height: 8, borderRadius: 4, background: r.due < TODAY ? 'var(--red)' : '#f0a020' }} /><span style={{ flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.type}-day · {o.name}</span><b className="xs">{fmtDS(r.due)}</b></div>)}
      </Card>
    </div>
    <div className="grid mb16" style={{ gridTemplateColumns: '1fr 1fr' }}>
      <Card title="Joining Soon — Day-1 Readiness" icon="calendar" action={<button className="lnk" onClick={() => nav('list', { status: 'Pre-boarding' })}>View all</button>} pad={false}>
        {joining.map(o => { const n = ['docs', 'bgv', 'it', 'asset', 'buddy'].filter(k => moduleDone(s, o, k)).length; return <div key={o.id} className="row" style={{ padding: '10px 16px', borderBottom: '1px solid var(--bd2)', cursor: 'pointer' }} onClick={() => window.openProfile(o.id)}>
          <Emp name={o.name} sub={`${o.title} · ${o.dept}`} /><span className="sp" /><div style={{ textAlign: 'right' }}><div className="sb sm">{fmtD(o.doj)}</div><div className="xs mut">in {diffDays(o.doj, TODAY)} days</div></div>
          <div style={{ width: 120 }}><div className="xs mut sb">Readiness {n}/5</div><div className="pbar mt8"><i style={{ width: n * 20 + '%', background: n === 5 ? '#15965f' : n >= 3 ? '#f0a020' : '#e04848' }} /></div></div></div>; })}
        {!joining.length && <Empty title="No upcoming joiners" />}
      </Card>
      <Card title="Ready to Onboard (Offer Accepted)" icon="userCheck" action={<button className="lnk" onClick={() => nav('start')}>Open queue</button>} pad={false}>
        {s.candidates.filter(c => c.status === 'Offer Accepted').slice(0, 4).map(c => <div key={c.id} className="row" style={{ padding: '10px 16px', borderBottom: '1px solid var(--bd2)' }}>
          <Emp name={c.name} sub={`${c.title} · ${c.dept}`} /><span className="sp" /><span className="xs mut">Joins {fmtD(c.doj)}</span><Btn size="xs" v="primary" icon="rocket" onClick={() => nav('start', { cand: c.id })}>Start</Btn></div>)}
        {!ready && <Empty title="Queue is empty" sub="New offer acceptances from Recruitment will appear here." />}
      </Card>
    </div>
    <div className="card row" style={{ padding: '12px 16px', gap: 10, background: 'linear-gradient(90deg,#eaf7f0,#f4fbf8)', flexWrap: 'wrap' }}>
      <b className="row" style={{ gap: 6, marginRight: 10 }}><Icon n="zap" s={16} c="#15965f" />Quick Actions</b>
      {[['users', 'View Onboarding List', 'list'], ['clipboard', 'Assign Onboarding Tasks', 'tasks'], ['cap', 'Schedule Induction', 'training'], ['layers', 'Configure Templates', 'templates'], ['chart', 'Generate Report', 'reports']].map(([i, l, p]) => <Btn key={l} size="sm" icon={i} iconR="chevRight" onClick={() => nav(p)} style={{ borderRadius: 20 }}>{l}</Btn>)}
      <Btn size="sm" icon="send" iconR="chevRight" style={{ borderRadius: 20 }} onClick={() => OB.remind([...new Set(pend.map(t => t.onb))], 'pending onboarding items')}>Send Reminder</Btn>
    </div>
  </div>;
}

/* ---------------- START ONBOARDING ---------------- */
function StartPage({ s, nav, params }) {
  const [wiz, setWiz] = useState(params.cand ? { cand: params.cand } : null);
  const [tab, setTab] = useState('ready');
  const [q, setQ] = useState('');
  const [add, setAdd] = useState(false);
  const [rej, setRej] = useState(null);
  const [done, setDone] = useState(null);
  useEffect(() => { if (params.cand) setWiz({ cand: params.cand }); }, [params.cand]);
  if (done) return <StartSuccess o={done} s={s} nav={nav} onAgain={() => setDone(null)} />;
  if (wiz) return <StartWizard s={s} cand={s.candidates.find(c => c.id === wiz.cand)} onCancel={() => setWiz(null)} onDone={o => { setWiz(null); setDone(o); }} />;
  const ready = s.candidates.filter(c => c.status === 'Offer Accepted' && (c.name + c.title + c.dept).toLowerCase().includes(q.toLowerCase()));
  const pendA = s.onb.filter(o => o.status === 'Pending Approval');
  const recent = s.onb.filter(o => o.created >= addDays(TODAY, -30) || o.status === 'Rejected').sort((a, b) => b.id > a.id ? 1 : -1);
  const other = s.candidates.filter(c => c.status !== 'Offer Accepted');
  return <div>
    <PageHead crumbs={['Start Onboarding']} icon="userPlus" title="Start Onboarding" sub="Turn accepted offers into an onboarding journey in 5 guided steps" right={<><Btn icon="plus" onClick={() => setAdd(true)}>Add Joiner Manually</Btn><Btn v="primary" icon="rocket" onClick={() => setWiz({})}>Start New Onboarding</Btn></>} />
    <HowTo storageKey="start" title="How Start Onboarding works" steps={[
      { t: 'Offer accepted', d: 'Joiner lands in “Ready to Onboard” from Recruitment', who: 'Recruiter' }, { t: 'Preboarding completes', d: 'Documents + BGV done → employee ID & account created', who: 'Preboarding' }, { t: 'Start', d: 'HR opens the 5-step wizard (details auto-fetched)', who: 'HR Executive' },
      { t: 'Template auto-selected', d: 'Based on department & employment type', who: 'System' }, { t: 'Approval', d: s.settings.workflow.approvalToStart ? `Dynamic workflow — ${s.sync?.approvalWorkflow?.tiers?.map(t => t.label || t.approverType).join(' → ') || s.settings.workflow.startApprover}` : 'Not required (Settings)', who: 'Approver' },
      { t: 'Kick-off', d: 'Tasks, invites, portal access and welcome email go out', who: 'System' }]} />
    <div className="grid g4 mb16">
      <Kpi2 icon="userCheck" tone="teal" l="Ready to Onboard" v={s.candidates.filter(c => c.status === 'Offer Accepted').length} onClick={() => setTab('ready')} />
      <Kpi2 icon="clock" tone="amber" l="Awaiting Start Approval" v={pendA.length} onClick={() => setTab('approval')} />
      <Kpi2 icon="rocket" tone="blue" l="Started in last 30 days" v={recent.filter(o => o.status !== 'Rejected').length} onClick={() => setTab('recent')} />
      <Kpi2 icon="calendar" tone="green" l="Joining in next 15 days" v={s.onb.filter(o => o.doj >= TODAY && o.doj <= addDays(TODAY, 15)).length + s.candidates.filter(c => c.status === 'Offer Accepted' && c.doj <= addDays(TODAY, 15)).length} onClick={() => setTab('ready')} />
    </div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'ready', label: 'Ready to Onboard', icon: 'userCheck', count: s.candidates.filter(c => c.status === 'Offer Accepted').length }, { id: 'approval', label: 'Pending Start Approval', icon: 'clock', count: pendA.length }, { id: 'recent', label: 'Recently Started', icon: 'history', count: recent.length }, { id: 'other', label: 'Deferred / Withdrawn', icon: 'pause2', count: other.length }]} />
    {tab === 'ready' && <div className="card">
      <div className="row" style={{ padding: 12 }}><SearchBox value={q} onChange={setQ} placeholder="Search by name, role or department…" /><span className="sp" /><span className="sm mut">Only employees whose preboarding is complete (employee ID &amp; account created) enter onboarding</span></div>
      <DataTable rows={ready} cols={[
        { k: 'name', label: 'Joiner', r: c => <Emp name={c.name} sub={[c.empCode || c.id, c.email].filter(Boolean).join(' · ')} /> },
        { k: 'src', label: 'Source', nosort: true, r: c => c.portal ? <Pill tone="teal">Preboarding done</Pill> : <Pill tone="gray">Manual</Pill> },
        { k: 'title', label: 'Role', r: c => <div><div className="sb">{c.title || '—'}</div><div className="xs mut">{c.dept || '—'} · {c.type}</div></div> },
        { k: 'loc', label: 'Location', r: c => c.loc || '—' }, { k: 'accepted', label: 'Offer Accepted', r: c => c.accepted ? fmtD(c.accepted) : '—' },
        { k: 'doj', label: 'Date of Joining', r: c => { if (!c.doj) return '—'; const d = diffDays(c.doj, TODAY); return <div><div className="sb">{fmtD(c.doj)}</div><div className="xs" style={{ color: d < 14 ? 'var(--red)' : 'var(--mut)' }}>{d} days away{d < 14 ? ' · urgent' : ''}</div></div>; } },
        { k: 'req', label: 'Requisition', r: c => c.req || '—' }, { k: 'tpl', label: 'Suggested Template', nosort: true, r: c => <span className="tag">{pickTemplate(s.templates, c.dept, c.type).name}</span> },
        { k: 'act', label: 'Actions', nosort: true, stop: true, r: c => <div className="row" style={{ gap: 6 }}><Btn size="xs" v="primary" icon="rocket" onClick={() => setWiz({ cand: c.id })}>Start Onboarding</Btn>
          <RowMenu items={[{ label: 'Defer joining', icon: 'pause2', onClick: () => setRej({ c, st: 'Deferred' }) }, { label: 'Mark offer withdrawn / no-show', icon: 'xCircle', danger: true, onClick: () => setRej({ c, st: 'Withdrawn' }) }]} /></div> }]}
        empty="No joiners waiting. Employees appear here automatically once their preboarding completes (offer accepted → documents & BGV done → employee ID created)." />
    </div>}
    {tab === 'approval' && <div className="card">
      <DataTable rows={pendA} cols={[
        { k: 'name', label: 'Joiner', r: o => <Emp name={o.name} sub={o.id} /> }, { k: 'title', label: 'Role', r: o => `${o.title} · ${o.dept}` }, { k: 'tplName', label: 'Template' },
        { k: 'doj', label: 'DOJ', r: o => fmtD(o.doj) }, { k: 'manager', label: 'Manager' }, { k: 'created', label: 'Requested', r: o => fmtD(o.created) + ' by ' + o.hr },
        { k: 'act', label: 'Decision', nosort: true, stop: true, r: o => <div className="row" style={{ gap: 6 }}><Btn size="xs" icon="eye" onClick={() => window.openProfile(o.id)}>Review</Btn><Btn size="xs" v="primary" icon="check" onClick={() => OB.approveStart(o.id)}>Approve</Btn><Btn size="xs" v="danger" icon="x" onClick={() => setRej({ o })}>Reject</Btn></div> }]}
        empty="No onboarding requests are waiting for approval." />
    </div>}
    {tab === 'recent' && <div className="card"><DataTable rows={recent} onRow={o => window.openProfile(o.id)} cols={[
      { k: 'id', label: 'Onboarding ID' }, { k: 'name', label: 'Joiner', r: o => <Emp name={o.name} sub={o.emp} /> }, { k: 'dept', label: 'Department' }, { k: 'tplName', label: 'Template' }, { k: 'doj', label: 'DOJ', r: o => fmtD(o.doj) },
      { k: 'st', label: 'Status', r: o => <OStatus s={s} o={o} /> }, { k: 'p', label: 'Progress', w: 130, r: o => <PBar v={progressOf(s, o)} /> }]} /></div>}
    {tab === 'other' && <div className="card"><DataTable rows={other} cols={[
      { k: 'name', label: 'Candidate', r: c => <Emp name={c.name} sub={c.id} /> }, { k: 'title', label: 'Role' }, { k: 'doj', label: 'Planned DOJ', r: c => fmtD(c.doj) },
      { k: 'status', label: 'Status', r: c => <Pill s={c.status} tone={c.status === 'Onboarding Initiated' ? 'blue' : c.status === 'Deferred' ? 'purple' : 'red'} /> }, { k: 'reason', label: 'Reason', r: c => c.reason || '—' },
      { k: 'a', label: '', nosort: true, stop: true, r: c => c.status === 'Deferred' ? <Btn size="xs" onClick={() => OB.setCand(c.id, 'Offer Accepted', '')}>Move back to queue</Btn> : null }]} /></div>}
    {add && <AddJoinerModal s={s} onClose={() => setAdd(false)} />}
    {rej && rej.c && <Confirm title={rej.st === 'Deferred' ? 'Defer joining' : 'Mark as withdrawn / no-show'} danger={rej.st !== 'Deferred'} withReason msg={`${rej.c.name} will be removed from the Ready to Onboard queue.`} okLabel={rej.st === 'Deferred' ? 'Defer' : 'Mark Withdrawn'} onClose={() => setRej(null)} onOk={r => OB.setCand(rej.c.id, rej.st, r)} />}
    {rej && rej.o && <Confirm title="Reject onboarding request" danger withReason msg={`The request for ${rej.o.name} will be sent back. The candidate returns to the Ready to Onboard queue.`} okLabel="Reject" onClose={() => setRej(null)} onOk={r => OB.rejectStart(rej.o.id, r)} />}
  </div>;
}
function AddJoinerModal({ s, onClose }) {
  // ── Live masters (same wiring as the Start wizard) ──
  const deptOpts = (s?.sync?.departments?.length ? s.sync.departments : (s?.settings?.masters?.depts?.length ? s.settings.masters.depts : DEPTS));
  const locOpts = (s?.sync?.locations?.length ? s.sync.locations : (s?.settings?.masters?.locations?.length ? s.settings.masters.locations : LOCATIONS));
  const typeOpts = (s?.settings?.masters?.empTypes?.length ? s.settings.masters.empTypes : EMP_TYPES);
  const companyOpts = (s?.sync?.companies?.length ? s.sync.companies : COMPANIES);
  const [f, setF] = useState({ name: '', email: '', phone: '', dept: '', title: '', loc: '', type: 'Full-time', company: companyOpts[0], doj: '', ctc: '', recruiter: s?.sync?.me?.name || '', req: '' });
  const [e, setE] = useState({}); const u = (k, v) => { setF({ ...f, [k]: v }); setE({ ...e, [k]: '' }); };
  const save = () => { const er = validate(f, { name: { req: 1, label: 'Full name' }, email: { req: 1, email: 1, label: 'Email' }, phone: { req: 1, phone: 1, label: 'Mobile' }, dept: { req: 1, label: 'Department' }, title: { req: 1, label: 'Designation' }, loc: { req: 1, label: 'Location' }, doj: { req: 1, label: 'Date of joining', fn: v => v < TODAY ? 'Date of joining cannot be in the past' : '' } }); setE(er); if (Object.keys(er).length) return; OB.addCandidate({ ...f, ctc: +f.ctc || 0 }); onClose(); };
  return <Modal title="Add Joiner Manually" sub="Use this for direct hires or referrals that didn't come through the ATS" icon="userPlus" w={680} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" icon="check" onClick={save}>Add to Ready to Onboard</Btn></>}>
    <div className="fgrid f2">
      <Field label="Full Name" req err={e.name}><Inp value={f.name} bad={e.name} onChange={x => u('name', x.target.value)} placeholder="As per PAN / Aadhaar" /></Field>
      <Field label="Personal Email" req err={e.email}><Inp value={f.email} bad={e.email} onChange={x => u('email', x.target.value)} placeholder="name@gmail.com" /></Field>
      <Field label="Mobile Number" req err={e.phone}><Inp value={f.phone} bad={e.phone} onChange={x => u('phone', x.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="10-digit mobile" /></Field>
      <Field label="Date of Joining" req err={e.doj}><Inp type="date" value={f.doj} bad={e.doj} onChange={x => u('doj', x.target.value)} /></Field>
      <Field label="Department" req err={e.dept}><Sel value={f.dept} bad={e.dept} onChange={v => u('dept', v)} options={deptOpts} placeholder="Select department" /></Field>
      <Field label="Designation" req err={e.title}><Inp value={f.title} bad={e.title} onChange={x => u('title', x.target.value)} placeholder="e.g. Software Engineer" /></Field>
      <Field label="Work Location" req err={e.loc}><Sel value={f.loc} bad={e.loc} onChange={v => u('loc', v)} options={locOpts} placeholder="Select location" /></Field>
      <Field label="Employment Type" req><Sel value={f.type} onChange={v => u('type', v)} options={typeOpts} /></Field>
      <Field label="Annual CTC (₹)"><Inp value={f.ctc} onChange={x => u('ctc', x.target.value.replace(/\D/g, ''))} placeholder="e.g. 1200000" /></Field>
    </div>
  </Modal>;
}

const WSTEPS = ['Joiner Details', 'Template & Timeline', 'Owners & Team', 'Pre-boarding Setup', 'Review & Submit'];
function StartWizard({ s, cand, onCancel, onDone }) {
  const [step, setStep] = useState(0); const [max, setMax] = useState(0);
  const initTpl = cand ? pickTemplate(s.templates, cand.dept, cand.type) : null;
  // ── Live masters (from sync-data; graceful demo fallbacks) ──
  const mgrs = (s.sync?.managers?.length ? s.sync.managers : PEOPLE.managers.map(m => ({ name: m.name, departmentName: m.dept, title: m.title, isHead: false })));
  const liveEmps = s.sync?.employees || [];
  const liveDesigs = s.sync?.designations || [];
  const reqOpts = (s.sync?.requisitions || []).map(r => ({ value: r.code, label: `${r.code} — ${r.designation || r.department}${r.openings ? ` · ${r.openings} opening${r.openings > 1 ? 's' : ''}` : ''}` }));
  const hrOpts = (s.sync?.hrTeam?.length ? s.sync.hrTeam.map(h => h.name) : PEOPLE.hr);
  const itOpts = (s.sync?.itOwners?.length ? s.sync.itOwners.map(h => h.name) : PEOPLE.it);
  // Payroll owner — live Finance/Payroll team, falls back to the Settings approver
  const payrollOpts = (s.sync?.payrollOwners?.length ? s.sync.payrollOwners.map(p => p.name) : [s.settings.payroll?.approver || 'Payroll Manager']);
  // Work locations — Branch master (live) → Settings masters → prototype defaults
  const locOpts = (s.sync?.locations?.length ? s.sync.locations : (s.settings.masters?.locations?.length ? s.settings.masters.locations : LOCATIONS));
  // Employment types — Settings masters → prototype defaults
  const typeOpts = (s.settings.masters?.empTypes?.length ? s.settings.masters.empTypes : EMP_TYPES);
  // Company / Entity — Company master (live) → prototype defaults
  const companyOpts = (s.sync?.companies?.length ? s.sync.companies : COMPANIES);
  const mgrsForDept = dept => { const m = dept ? mgrs.filter(x => x.departmentName === dept) : []; return m.length ? m : mgrs; };
  const [f, setF] = useState(() => ({
    cand: cand?.id || '', name: cand?.name || '', email: cand?.email || '', phone: cand?.phone || '', dept: cand?.dept || '', title: cand?.title || '', loc: cand?.loc || '', type: cand?.type || 'Full-time', company: cand?.company || companyOpts[0], doj: cand?.doj || '', ctc: cand?.ctc || '', recruiter: cand?.recruiter || '', req: cand?.req || '',
    empCode: cand?.empCode || '', employeeDbId: cand?.employeeDbId || '',
    workEmail: cand ? cand.name.toLowerCase().replace(/[^a-z ]/g, '').split(' ').filter(Boolean).join('.') + '@technova.com' : '',
    tpl: initTpl?.id || '', duration: initTpl?.duration || s.settings.general.duration,
    manager: cand ? (mgrsForDept(cand.dept)[0] || {}).name || '' : '', buddy: '', hr: hrOpts[0] || ME, itOwner: itOpts[0] || 'Ramesh K', payrollOwner: payrollOpts[0] || '',
    docs: initTpl?.docs || DOC_TYPES.map(d => d.name), itNow: true, apps: ['Microsoft 365', 'Slack'], welcome: true,
    dayOne: { time: '09:30', venue: (cand?.loc || 'Bengaluru') + ' Office – Reception', contact: cand ? (mgrsForDept(cand.dept)[0] || {}).name || ME : ME }, extraTasks: [],
  }));
  const [e, setE] = useState({});
  const u = (k, v) => { setF(p => ({ ...p, [k]: v })); setE(p => ({ ...p, [k]: '' })); };
  // Designation options for the joiner's department (live masters, dept-scoped)
  const desigOpts = (f.dept && liveDesigs.length ? liveDesigs.filter(x => x.departmentId && liveEmps.find(e2 => e2.id && e2.departmentName === f.dept && e2.departmentId === x.departmentId)) : []).map(x => x.title);
  const deptDesigs = (s.sync?.designations || []).filter(x => {
    if (!f.dept) return false;
    const deptRow = (s.sync?.departmentsFull || []).find(d => d.name === f.dept);
    return deptRow ? x.departmentId === deptRow.id : true;
  }).map(x => x.title);
  const desigList = [...new Set([...(deptDesigs.length ? deptDesigs : desigOpts)])].filter(Boolean);
  // Keep the joiner's current designation selectable even when it is not in
  // the Designation master — otherwise the field shows the placeholder and
  // the pre-filled value silently disappears from the UI.
  if (f.title && !desigList.includes(f.title)) desigList.push(f.title);
  const tpl = s.templates.find(t => t.id === f.tpl);
  const setTpl = id => { const t = s.templates.find(x => x.id === id); setF(p => ({ ...p, tpl: id, duration: t.duration, docs: t.docs })); setE(p => ({ ...p, tpl: '' })); };
  useEffect(() => { if (f.dept && f.type && !f.tpl) { const t = pickTemplate(s.templates, f.dept, f.type); if (t) setTpl(t.id); } }, [f.dept, f.type]);
  const rules = [
    { name: { req: 1, label: 'Full name' }, email: { req: 1, email: 1, label: 'Personal email' }, phone: { req: 1, phone: 1, label: 'Mobile number' }, dept: { req: 1, label: 'Department' }, title: { req: 1, label: 'Designation' }, loc: { req: 1, label: 'Work location' }, doj: { req: 1, label: 'Date of joining', fn: v => v < TODAY ? 'Date of joining cannot be in the past' : '' }, workEmail: { req: 1, email: 1, label: 'Official email' } },
    { tpl: { req: 1, label: 'Onboarding template' }, duration: { req: 1, min: 15, label: 'Duration' } },
    { manager: { req: 1, label: 'Reporting manager' }, hr: { req: 1, label: 'HR SPOC' }, itOwner: { req: 1, label: 'IT owner' }, buddy: { fn: v => tpl?.buddy && !v ? 'This template requires a buddy — pick one or choose “Assign later”' : '' } },
    { docs: { req: 1, label: 'At least one document' } },
    {},
  ];
  const next = () => { const er = validate(f, rules[step]); setE(er); if (Object.keys(er).length) { toast('Please fix the highlighted fields', 'err'); return; } const n = step + 1; setStep(n); setMax(Math.max(max, n)); };
  const submit = () => { const er = validate(f, rules[0]); const er2 = validate(f, rules[2]); if (Object.keys(er).length || Object.keys(er2).length || !f.tpl) { toast('Please review earlier steps — some fields need attention', 'err'); setStep(0); return; } const o = OB.startOnboarding({ ...f, buddy: f.buddy === '__later' ? '' : f.buddy }); onDone(o); };
  const tplTasks = tpl ? tpl.tasks.filter(t => !t.key || !/^r\d+$/.test(t.key) || tpl.reviews.includes(+t.key.slice(1))) : [];
  // ── Buddy candidates: same-department employees (live) + buddy pool ──
  const poolBuddies = s.buddyPool.filter(b => b.active && (!f.dept || b.dept === f.dept)).map(b => ({ ...b, load: s.onb.filter(o => o.buddy === b.name && o.status !== 'Completed').length }));
  const liveBuddies = liveEmps.filter(x => f.dept && x.departmentName === f.dept && x.name !== f.name && x.name !== f.manager && !poolBuddies.some(b => b.name === x.name))
    .map(x => ({ name: x.name, dept: x.departmentName, title: x.designation || x.title || 'Employee', tenure: x.dateOfJoining ? Math.max(0, Math.round(diffDays(TODAY, x.dateOfJoining) / 365)) + ' yrs' : '—', cap: 2, active: true, rating: '—', load: s.onb.filter(o => o.buddy === x.name && o.status !== 'Completed').length }));
  const buddies = [...poolBuddies, ...liveBuddies];
  const pocOpts = [...new Set([...liveEmps.filter(x => f.dept && x.departmentName === f.dept).map(x => x.name), ...mgrsForDept(f.dept).map(m => m.name)])].filter(Boolean);
  const pocFor = dept => [...new Set([...liveEmps.filter(x => dept && x.departmentName === dept).map(x => x.name), ...mgrsForDept(dept).map(m => m.name)])].filter(Boolean);
  return <div>
    <PageHead crumbs={['Start Onboarding', 'New']} icon="rocket" title={cand ? `Start Onboarding — ${cand.name}` : 'Start New Onboarding'} sub={cand ? [cand.empCode ? `Employee ID ${cand.empCode}` : cand.id, 'Preboarding completed — employee ID & account ready', cand.doj ? `Joins ${fmtD(cand.doj)}` : '', cand.req ? `Requisition ${cand.req}` : ''].filter(Boolean).join(' · ') : 'Fill in the joiner details to create an onboarding journey'} right={<Btn icon="x" onClick={onCancel}>Cancel</Btn>} />
    <div className="card pad mb16"><Stepper steps={WSTEPS} cur={step} maxReached={max} onStep={setStep} /></div>
    <div className="grid" style={{ gridTemplateColumns: '1fr 320px', alignItems: 'start' }}>
      <div className="card">
        <div className="ch"><span className="pill dark">Step {step + 1} of 5</span>{WSTEPS[step]}</div>
        <div className="cb" style={{ padding: 20 }}>
          {step === 0 && <div className="fgrid f3">
            {cand && <div className="note green spanAll"><Icon n="info" s={16} />{cand.empCode ? <>Preboarding completed — employee ID <b>{cand.empCode}</b> created. Personal email & mobile are auto-fetched from the candidate portal.</> : 'Details are pre-filled from the accepted offer. Edit only if something has changed.'}</div>}
            <Field label="Full Name" req err={e.name}><Inp value={f.name} bad={e.name} onChange={x => u('name', x.target.value)} /></Field>
            <Field label="Personal Email" req err={e.email} hint={cand?.portal ? 'Auto-fetched from candidate portal' : 'Portal invite is sent here'}><Inp value={f.email} bad={e.email} onChange={x => u('email', x.target.value)} /></Field>
            <Field label="Mobile Number" req err={e.phone} hint={cand?.portal ? 'Auto-fetched from candidate portal' : ''}><Inp value={f.phone} bad={e.phone} onChange={x => u('phone', x.target.value.replace(/\D/g, '').slice(0, 10))} /></Field>
            <Field label="Department" req err={e.dept}><Sel value={f.dept} bad={e.dept} onChange={v => { u('dept', v); setF(p => ({ ...p, tpl: '', title: '', manager: (mgrsForDept(v)[0] || {}).name || '', dayOne: { ...p.dayOne, contact: pocFor(v)[0] || p.dayOne.contact } })); }} options={(s.settings.masters?.depts?.length ? s.settings.masters.depts : DEPTS)} placeholder="Select department" /></Field>
            <Field label="Designation" req err={e.title} hint={desigList.length ? 'From Designation master' : ''}>{desigList.length ? <Sel value={f.title} bad={e.title} onChange={v => u('title', v)} options={desigList} placeholder="Select designation" /> : <Inp value={f.title} bad={e.title} onChange={x => u('title', x.target.value)} />}</Field>
            <Field label="Employment Type" req><Sel value={f.type} onChange={v => { u('type', v); setF(p => ({ ...p, tpl: '' })); }} options={typeOpts} /></Field>
            <Field label="Work Location" req err={e.loc} hint={s.sync?.locations?.length ? 'Live from Branch master' : ''}><Sel value={f.loc} bad={e.loc} onChange={v => u('loc', v)} options={locOpts} placeholder="Select location" /></Field>
            <Field label="Date of Joining" req err={e.doj} hint={f.doj && !e.doj ? `${diffDays(f.doj, TODAY)} days from today` : ''}><Inp type="date" value={f.doj} bad={e.doj} onChange={x => u('doj', x.target.value)} /></Field>
            <Field label="Official Email (to be created)" req err={e.workEmail} hint="HR suggests it here — the mailbox itself is created by IT"><Inp value={f.workEmail} bad={e.workEmail} onChange={x => u('workEmail', x.target.value.toLowerCase())} /></Field>
            <Field label="Annual CTC (₹)" hint="Carried to Payroll Setup"><Inp value={f.ctc} onChange={x => u('ctc', x.target.value.replace(/\D/g, ''))} /></Field>
            <Field label="Company / Entity" hint={s.sync?.companies?.length ? 'Live from Company master' : ''}><Sel value={f.company} onChange={v => { u('company', v); setF(p => ({ ...p, workEmail: /@technova\.com$/.test(p.workEmail) ? p.workEmail.split('@')[0] + '@' + v.toLowerCase().replace(/[^a-z0-9]/g, '') + '.com' : p.workEmail })); }} options={companyOpts} /></Field>
            <Field label="Requisition / Job ID" hint={reqOpts.length ? 'Live from Recruitment requisitions' : ''}>{reqOpts.length ? <Sel value={f.req} onChange={v => u('req', v)} options={[...reqOpts, ...(f.req && !reqOpts.some(r => r.value === f.req) ? [{ value: f.req, label: f.req }] : [])]} placeholder="Select requisition" /> : <Inp value={f.req} onChange={x => u('req', x.target.value)} placeholder="REQ-XXX-000" />}</Field>
          </div>}
          {step === 1 && <div>
            <div className="sect-t">Choose onboarding template</div>
            {e.tpl && <div className="note red mb12"><Icon n="alert" s={16} />{e.tpl}</div>}
            <div className="grid g2 mb16">{s.templates.filter(t => t.active).map(t => { const sug = pickTemplate(s.templates, f.dept, f.type)?.id === t.id; return <div key={t.id} onClick={() => setTpl(t.id)} className="card" style={{ padding: 14, cursor: 'pointer', borderColor: f.tpl === t.id ? 'var(--g)' : null, boxShadow: f.tpl === t.id ? '0 0 0 3px rgba(21,150,95,.12)' : null }}>
              <div className="row"><span style={{ width: 18, height: 18, borderRadius: 9, border: '2px solid ' + (f.tpl === t.id ? 'var(--g)' : '#c5d0d8'), display: 'grid', placeItems: 'center' }}>{f.tpl === t.id && <i style={{ width: 8, height: 8, borderRadius: 4, background: 'var(--g)' }} />}</span><b>{t.name}</b><span className="sp" />{sug && <Pill tone="teal">Recommended</Pill>}</div>
              <div className="sm mut mt8">{t.desc}</div>
              <div className="row mt8 xs" style={{ gap: 6, flexWrap: 'wrap' }}><span className="tag">{t.tasks.length} tasks</span><span className="tag">{t.duration} days</span><span className="tag">Reviews: {t.reviews.join('/')}</span><span className="tag">{t.policies.length} policies</span></div></div>; })}</div>
            <div className="fgrid f3">
              <Field label="Onboarding Duration (days)" req err={e.duration} hint={`From template. Org default is ${s.settings.general.duration} days`}><Inp type="number" value={f.duration} bad={e.duration} onChange={x => u('duration', x.target.value)} /></Field>
              <Field label="Pre-boarding starts"><Inp readOnly value={f.doj ? fmtD(addDays(f.doj, -s.settings.general.preboard)) + ` (DOJ − ${s.settings.general.preboard}d)` : '—'} /></Field>
              <Field label="Target Completion Date"><Inp readOnly value={f.doj ? fmtD(addDays(f.doj, +f.duration || 0)) : '—'} /></Field>
            </div>
            {tpl && <><div className="sect-t mt16">What this template assigns automatically</div>
              <div className="grid g3 mb16">
                <div className="card" style={{ padding: 12 }}><div className="row xs sb mut mb8">POLICIES ({tpl.policies.length})</div><div className="col" style={{ gap: 4, maxHeight: 110, overflow: 'auto' }}>{tpl.policies.map(pid => { const p = s.policies.find(x => x.id === pid); return p ? <div key={pid} className="xs">• {p.name}{p.synced ? <Pill tone="teal">{p.synced}</Pill> : null}</div> : null; })}{!tpl.policies.length && <span className="xs mut">None</span>}</div></div>
                <div className="card" style={{ padding: 12 }}><div className="row xs sb mut mb8">TRAINING & INDUCTION ({tpl.sessions.length})</div><div className="col" style={{ gap: 4, maxHeight: 110, overflow: 'auto' }}>{tpl.sessions.map(sid => { const x = s.sessions.find(y => y.id === sid); return x ? <div key={sid} className="xs">• {x.title}</div> : null; })}{!tpl.sessions.length && <span className="xs mut">None</span>}</div></div>
                <div className="card" style={{ padding: 12 }}><div className="row xs sb mut mb8">FOLLOW-UP REVIEWS ({tpl.reviews.length})</div><div className="row" style={{ gap: 5, flexWrap: 'wrap' }}>{tpl.reviews.map(r => <span key={r} className="tag">{r}-day</span>)}{!tpl.reviews.length && <span className="xs mut">None</span>}</div><div className="xs mut mt8">Auto-scheduled from the joining date — only these reviews are created.</div></div>
              </div>
              <div className="sect-t">Tasks that will be generated ({tplTasks.length})</div>
              <div className="card" style={{ maxHeight: 280, overflow: 'auto' }}><table className="t"><thead><tr><th>Phase</th><th>Task</th><th>Owner</th><th>Due</th><th>Type</th></tr></thead><tbody>
                {tplTasks.map(t => <tr key={t.id}><td><Pill tone="gray">{phaseLbl(t.offset)}</Pill></td><td className="sb">{t.title}</td><td>{t.owner}</td><td className="sm">{f.doj ? fmtD(addDays(f.doj, t.offset)) : `DOJ ${t.offset >= 0 ? '+' : ''}${t.offset}d`}</td><td>{t.mandatory ? <Pill tone="red">Mandatory</Pill> : <Pill tone="gray">Optional</Pill>}{t.approval && <> <Pill tone="amber">Approval</Pill></>}</td></tr>)}
              </tbody></table></div>
              <div className="row mt12"><span className="sm mut">Need a one-off task for this joiner only?</span><button className="lnk" onClick={() => setF(p => ({ ...p, extraTasks: [...p.extraTasks, { title: '', due: p.doj || TODAY }] }))}><Icon n="plus" s={13} />Add custom task</button></div>
              {f.extraTasks.map((t, i) => <div key={i} className="row mt8"><Inp value={t.title} placeholder="Task title" onChange={x => setF(p => { const a = [...p.extraTasks]; a[i] = { ...a[i], title: x.target.value }; return { ...p, extraTasks: a }; })} /><Inp type="date" style={{ width: 170 }} value={t.due} onChange={x => setF(p => { const a = [...p.extraTasks]; a[i] = { ...a[i], due: x.target.value }; return { ...p, extraTasks: a }; })} /><button className="iconbtn" onClick={() => setF(p => ({ ...p, extraTasks: p.extraTasks.filter((_, j) => j !== i) }))}><Icon n="trash" s={15} /></button></div>)}
            </>}
          </div>}
          {step === 2 && <div>
            <div className="note mb16"><Icon n="info" s={16} />Each template task is owned by a <b>&nbsp;role&nbsp;</b>. Here you decide <b>&nbsp;who&nbsp;</b> fills that role for this joiner — tasks are routed to them automatically.</div>
            <div className="fgrid f2">
              <Field label="Reporting Manager" req err={e.manager} hint={f.dept ? `Managers & HODs of ${f.dept}` : 'Owns Day-1 welcome, goals and 30-60-90 reviews'}><Sel value={f.manager} bad={e.manager} onChange={v => u('manager', v)} options={mgrsForDept(f.dept).map(m => ({ value: m.name, label: `${m.name} — ${m.title || 'Manager'}${m.isHead ? ' (HOD)' : ''}` }))} placeholder="Select manager" /></Field>
              <Field label="HR SPOC" req err={e.hr} hint="Owns documents and closure"><Sel value={f.hr} onChange={v => u('hr', v)} options={hrOpts} /></Field>
              <Field label="IT Owner" req err={e.itOwner} hint="IT Admins — roles are managed in Company module"><Sel value={f.itOwner} onChange={v => u('itOwner', v)} options={itOpts} /></Field>
              <Field label="Payroll Owner" hint={s.sync?.payrollOwners?.length ? 'Live — Finance/Payroll team' : 'Default approver from Settings'}><Sel value={f.payrollOwner} onChange={v => u('payrollOwner', v)} options={payrollOpts} /></Field>
            </div>
            <div className="sect-t mt16">Onboarding Buddy {tpl?.buddy && <Pill tone="amber">Required by template</Pill>} <span className="xs mut">· same-department employees only</span></div>
            {e.buddy && <div className="note red mb12"><Icon n="alert" s={16} />{e.buddy}</div>}
            <div className="grid g3">{buddies.map(b => { const full = b.load >= b.cap; return <div key={b.name} className="card" onClick={() => !full && u('buddy', b.name)} style={{ padding: 12, cursor: full ? 'not-allowed' : 'pointer', opacity: full ? .5 : 1, borderColor: f.buddy === b.name ? 'var(--g)' : null, boxShadow: f.buddy === b.name ? '0 0 0 3px rgba(21,150,95,.12)' : null }}>
              <Emp name={b.name} sub={b.title} /><div className="row mt8 xs" style={{ gap: 6 }}><span className="tag">{b.tenure}</span><span className="tag">★ {b.rating}</span><span className="sp" /><span className={full ? 'sb' : 'mut'} style={{ color: full ? 'var(--red)' : null }}>{b.load}/{b.cap} joiners</span></div></div>; })}
              <div className="card" onClick={() => u('buddy', '__later')} style={{ padding: 12, cursor: 'pointer', display: 'grid', placeItems: 'center', borderStyle: 'dashed', borderColor: f.buddy === '__later' ? 'var(--g)' : null }}><div className="sm sb mut row"><Icon n="clock" s={15} />Assign later (from Manager & Buddy)</div></div></div>
            {!buddies.length && <div className="note amber mt12"><Icon n="alert" s={16} />No active buddies in {f.dept}. Add buddies in Manager & Buddy → Buddy Pool, or choose “Assign later”.</div>}
          </div>}
          {step === 3 && <div>
            <div className="note green mb16"><Icon n="checkCircle" s={16} />Background verification is completed in <b>&nbsp;Preboarding&nbsp;</b> before employees enter onboarding — it is no longer part of this wizard{f.employeeDbId ? ' (this joiner\'s BGV is already Clear)' : '. Direct hires can initiate it later from Documents & BGV.'}</div>
            <div className="sect-t">1 · Documents to collect from joiner</div>
            {e.docs && <div className="note red mb12"><Icon n="alert" s={16} />{e.docs}</div>}
            <div className="grid g2 mb16" style={{ gap: 8 }}>{DOC_TYPES.map(d => <Check key={d.name} on={f.docs.includes(d.name)} onChange={v => u('docs', v ? [...f.docs, d.name] : f.docs.filter(x => x !== d.name))}>{d.name} {d.mand && <span className="xs mut">(mandatory)</span>}</Check>)}</div>
            <div className="divider" />
            <div className="row mb12"><div className="sect-t" style={{ margin: 0 }}>2 · IT account request</div><span className="sp" /><span className="sm">Auto-raise to IT</span><Toggle on={f.itNow} onChange={v => u('itNow', v)} /></div>
            {f.itNow && <Field label="Applications" className="mb16"><ChipSel value={f.apps} options={['Microsoft 365', 'Google Workspace', 'Slack', 'Jira', 'GitHub', 'Salesforce', 'HubSpot', 'Zoho Books', 'Figma']} onChange={v => u('apps', v)} /></Field>}
            <div className="divider" />
            <div className="sect-t">3 · Day-1 joining instructions (shown on joiner portal)</div>
            <div className="fgrid f3"><Field label="Reporting Time"><Inp type="time" value={f.dayOne.time} onChange={x => u('dayOne', { ...f.dayOne, time: x.target.value })} /></Field>
              <Field label="Reporting Venue"><Inp value={f.dayOne.venue} onChange={x => u('dayOne', { ...f.dayOne, venue: x.target.value })} /></Field>
              <Field label="Point of Contact" hint={f.dept ? `${f.dept} employees & managers` : ''}><Sel value={f.dayOne.contact} onChange={v => u('dayOne', { ...f.dayOne, contact: v })} options={pocOpts.length ? pocOpts : [f.dayOne.contact || ME].filter(Boolean)} /></Field></div>
            <Check on={f.welcome} onChange={v => u('welcome', v)} style={{ marginTop: 14 }}>Send welcome email & joiner portal invite {s.settings.workflow.approvalToStart ? 'after approval' : 'immediately'}</Check>
          </div>}
          {step === 4 && <div>
            {s.settings.workflow.approvalToStart ? <div className="note amber mb16"><Icon n="info" s={16} />As per the approval workflow (Settings), this onboarding goes to <b>&nbsp;{tier1Label(s)}&nbsp;</b> for approval. Tasks are created now; invites go out after approval.</div> : <div className="note green mb16"><Icon n="checkCircle" s={16} />Onboarding becomes active immediately after you submit.</div>}
            <div className="grid g2">
              {[['Joiner', [['Name', f.name], ['Role', `${f.title} · ${f.dept}`], ['Type / Location', `${f.type} · ${f.loc}`], ['DOJ', fmtD(f.doj)], ['Official email', f.workEmail]], 0],
                ['Plan', [['Template', tpl?.name], ['Duration', f.duration + ' days'], ['Target completion', fmtD(addDays(f.doj, +f.duration))], ['Tasks', tplTasks.length + f.extraTasks.length], ['Reviews', tpl?.reviews.map(r => r + '-day').join(', ')]], 1],
                ['Owners', [['Manager', f.manager], ['Buddy', f.buddy === '__later' ? 'Assign later' : f.buddy || '—'], ['HR SPOC', f.hr], ['IT owner', f.itOwner], ['Payroll owner', f.payrollOwner]], 2],
                ['Pre-boarding', [['Documents', f.docs.length + ' to collect'], ['BGV', f.employeeDbId ? 'Clear — completed in preboarding' : 'Later (Documents & BGV)'], ['IT request', f.itNow ? f.apps.join(', ') : 'Later'], ['Day 1', `${f.dayOne.time} · ${f.dayOne.venue}`]], 3]].map(([t, kv, st]) =>
                <div key={t} className="card" style={{ padding: 14 }}><div className="row mb12"><b>{t}</b><span className="sp" /><button className="lnk" onClick={() => setStep(st)}><Icon n="edit" s={12} />Edit</button></div><dl className="kv" style={{ margin: 0 }}>{kv.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v || '—'}</dd></Fragment>)}</dl></div>)}
            </div>
          </div>}
        </div>
        <div className="mf"><Btn onClick={step ? () => setStep(step - 1) : onCancel} icon={step ? 'arrowLeft' : null}>{step ? 'Back' : 'Cancel'}</Btn><span className="sp" /><Btn v="ghost" icon="save" onClick={() => toast('Draft saved — you can resume from Start Onboarding', 'info')}>Save as Draft</Btn>
          {step < 4 ? <Btn v="primary" iconR="arrowRight" onClick={next}>Continue</Btn> : <Btn v="primary" icon="rocket" onClick={submit}>{s.settings.workflow.approvalToStart ? 'Submit for Approval' : 'Start Onboarding'}</Btn>}</div>
      </div>
      <div className="col" style={{ gap: 14, position: 'sticky', top: 0 }}>
        <div className="card pad"><div className="row mb12"><Avatar name={f.name || '?'} s={44} /><div><div className="b">{f.name || 'New Joiner'}</div><div className="sm mut">{f.empCode ? `${f.empCode} · ` : ''}{f.title || 'Designation'} · {f.dept || 'Department'}</div></div></div>
          <dl className="kv" style={{ gridTemplateColumns: '100px 1fr', margin: 0 }}><dt>Joining</dt><dd>{fmtD(f.doj)}</dd><dt>Template</dt><dd>{tpl?.name || '—'}</dd><dt>Completes by</dt><dd>{f.doj ? fmtD(addDays(f.doj, +f.duration || 0)) : '—'}</dd><dt>Manager</dt><dd>{f.manager || '—'}</dd></dl></div>
        <div className="card pad"><div className="b mb12">What happens after you submit</div>{['Onboarding ID & task plan are created', 'Manager, buddy & joiner get real notifications', s.settings.workflow.approvalToStart ? `${tier1Label(s)} gets an approval request (dynamic workflow)` : null, 'Joiner gets portal access to upload documents', 'Owners receive their tasks with due dates', 'Induction invites are auto-scheduled'].filter(Boolean).map((t, i) => <div key={i} className="row sm" style={{ marginBottom: 8, alignItems: 'flex-start' }}><span style={{ width: 20, height: 20, borderRadius: 10, background: 'var(--gL)', color: 'var(--g)', display: 'grid', placeItems: 'center', fontSize: 10.5, fontWeight: 700, flex: 'none' }}>{i + 1}</span>{t}</div>)}</div>
      </div>
    </div>
  </div>;
}
function StartSuccess({ o, s, nav, onAgain }) {
  const oo = s.onb.find(x => x.id === o.id) || o;
  return <div className="card" style={{ maxWidth: 720, margin: '30px auto', padding: 34, textAlign: 'center' }}>
    <div style={{ width: 72, height: 72, borderRadius: 36, background: 'var(--gL)', color: 'var(--g)', display: 'grid', placeItems: 'center', margin: '0 auto 14px' }}><Icon n="checkCircle" s={38} /></div>
    <h2 style={{ fontSize: 22 }}>{oo.status === 'Pending Approval' ? 'Submitted for approval' : 'Onboarding started!'}</h2>
    <p className="mut mt8">{oo.name} · <b>{oo.id}</b> · {onbTasks(s, oo.id).length} tasks created · Joins {fmtD(oo.doj)}</p>
    {oo.status === 'Pending Approval' && <div className="note amber mt16" style={{ textAlign: 'left' }}><Icon n="clock" s={16} />Waiting for {s.settings.workflow.startApprover}. In this prototype you can approve it yourself below or from Start Onboarding → Pending Start Approval.</div>}
    <div className="row mt16" style={{ justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
      <Btn icon="eye" onClick={() => window.openProfile(oo.id)}>View Onboarding Profile</Btn>
      {oo.status === 'Pending Approval' && <Btn v="outline" icon="check" onClick={() => OB.approveStart(oo.id)}>Approve now (as HR Head)</Btn>}
      <Btn icon="clipboard" onClick={() => nav('tasks')}>Open Task Board</Btn><Btn v="primary" icon="userPlus" onClick={onAgain}>Onboard another joiner</Btn></div>
  </div>;
}

/* ---------------- ONBOARDING LIST ---------------- */
function ListPage({ s, nav, params }) {
  const [q, setQ] = useState(''); const [f, setF] = useState({ dept: params.dept || '', status: params.status || '', stage: '', manager: '', loc: '', tpl: '', company: '', from: '', to: '' });
  const [sel, setSel] = useState([]); const [view, setView] = useState('table'); const [dlg, setDlg] = useState(null); const [moreF, setMoreF] = useState(false);
  useEffect(() => { setF(p => ({ ...p, dept: params.dept || p.dept, status: params.status || p.status })); }, [params]);
  const rows = s.onb.map(o => ({ ...o, _st: statusOf(s, o), _stage: STAGES[stageOf(s, o)], _p: progressOf(s, o), _pend: onbTasks(s, o.id).filter(t => !['Completed', 'Skipped'].includes(t.status)).length, _over: onbTasks(s, o.id).filter(isOverdue).length }))
    .filter(o => (o.name + o.id + o.emp + o.dept + o.title).toLowerCase().includes(q.toLowerCase()) && (!f.dept || o.dept === f.dept) && (!f.status || o._st === f.status) && (!f.stage || o._stage === f.stage) && (!f.manager || o.manager === f.manager) && (!f.loc || o.loc === f.loc) && (!f.tpl || o.tplName === f.tpl) && (!f.company || o.company === f.company) && (!f.from || o.doj >= f.from) && (!f.to || o.doj <= f.to));
  const all = s.onb;
  const cnt = st => all.filter(o => statusOf(s, o) === st).length;
  const exportCols = [{ k: 'id', label: 'Onboarding ID' }, { k: 'emp', label: 'Employee ID' }, { k: 'name', label: 'Employee Name' }, { k: 'dept', label: 'Department' }, { k: 'title', label: 'Designation' }, { k: 'loc', label: 'Location' }, { k: 'doj', label: 'Date of Joining', x: r => fmtD(r.doj) }, { k: 'manager', label: 'Reporting Manager' }, { k: 'buddy', label: 'Buddy' }, { k: 'tplName', label: 'Template' }, { k: '_stage', label: 'Stage' }, { k: '_p', label: 'Completion %' }, { k: '_pend', label: 'Pending Tasks' }, { k: '_over', label: 'Overdue Tasks' }, { k: '_st', label: 'Status' }, { k: 'target', label: 'Target Completion', x: r => fmtD(r.target) }];
  const clear = () => { setF({ dept: '', status: '', stage: '', manager: '', loc: '', tpl: '', company: '', from: '', to: '' }); setQ(''); };
  const actions = o => [
    { label: 'View Profile', icon: 'eye', onClick: () => window.openProfile(o.id) },
    { label: 'Assign Manager / Buddy', icon: 'users', onClick: () => nav('buddy', { id: o.id }) },
    { label: 'Add Task', icon: 'plus', onClick: () => setDlg({ t: 'task', o }) },
    { label: 'Send Reminder', icon: 'send', onClick: () => OB.remind([o.id]) },
    { label: 'Extend Target Date', icon: 'calendar', onClick: () => setDlg({ t: 'extend', o }) },
    '-',
    o.status === 'On Hold' ? { label: 'Resume Onboarding', icon: 'play', onClick: () => OB.setStatus(o.id, 'Active') } : { label: 'Put On Hold', icon: 'pause2', disabled: ['Completed', 'Withdrawn'].includes(o.status), onClick: () => setDlg({ t: 'hold', o }) },
    o._st === 'Ready for HR Review' && { label: 'Submit for HR Review', icon: 'clipboard', onClick: () => OB.submitHrReview(o.id) },
    o._st === 'HR Review' && { label: 'Complete HR Review', icon: 'checkCircle', onClick: () => window.openProfile(o.id) },
    { label: 'Withdraw Onboarding', icon: 'xCircle', danger: true, disabled: ['Completed', 'Withdrawn'].includes(o.status), onClick: () => setDlg({ t: 'withdraw', o }) },
  ];
  return <div>
    <PageHead crumbs={['Onboarding List']} icon="users" title="Onboarding List" sub="Every joiner's onboarding in one place — track, filter, act and export" right={<><ExportBtn rows={rows} cols={exportCols} name="Onboarding List" size="" /><Btn v="primary" icon="userPlus" onClick={() => nav('start')}>Start Onboarding</Btn></>} />
    <div className="kpis" style={{ gridTemplateColumns: 'repeat(7,1fr)' }}>
      <Kpi icon="users" tone="green" v={all.length} l="Total Onboardings" onClick={() => setF({ ...f, status: '' })} />
      <Kpi icon="calendar" tone="blue" v={cnt('Pre-boarding')} l="Pre-boarding" onClick={() => setF({ ...f, status: 'Pre-boarding' })} />
      <Kpi icon="refresh" tone="teal" v={cnt('In Progress')} l="Joined – In Progress" onClick={() => setF({ ...f, status: 'In Progress' })} />
      <Kpi icon="clipboard" tone="purple" v={cnt('Ready for HR Review') + cnt('HR Review')} l="HR Review" onClick={() => setF({ ...f, status: 'Ready for HR Review' })} />
      <Kpi icon="pause2" tone="amber" v={cnt('On Hold')} l="On Hold" onClick={() => setF({ ...f, status: 'On Hold' })} />
      <Kpi icon="alert" tone="red" v={all.filter(o => onbTasks(s, o.id).some(isOverdue)).length} l="With Overdue Tasks" onClick={() => setView('table')} />
      <Kpi icon="checkCircle" tone="green" v={cnt('Completed')} l="Completed" onClick={() => setF({ ...f, status: 'Completed' })} />
    </div>
    <div className="filterbar">
      <SearchBox value={q} onChange={setQ} placeholder="Search by name, Onboarding ID, Employee ID…" style={{ flex: 1 }} />
      <FSel icon="building" label="Department" value={f.dept} options={DEPTS} onChange={v => setF({ ...f, dept: v })} />
      <FSel icon="flag" label="Status" value={f.status} options={['Pending Approval', 'Pre-boarding', 'In Progress', 'Ready for HR Review', 'HR Review', 'On Hold', 'Completed', 'Withdrawn', 'Rejected']} onChange={v => setF({ ...f, status: v })} />
      <FSel icon="route" label="Stage" value={f.stage} options={STAGES} onChange={v => setF({ ...f, stage: v })} />
      <FSel icon="user" label="Reporting Manager" value={f.manager} options={PEOPLE.managers.map(m => m.name)} onChange={v => setF({ ...f, manager: v })} />
      <Btn size="sm" v="ghost" icon="sliders" onClick={() => setMoreF(!moreF)}>{moreF ? 'Fewer' : 'More'} filters</Btn>
      <Btn size="sm" icon="refresh" onClick={clear}>Clear</Btn>
      {moreF && <div className="row" style={{ flexBasis: '100%', gap: 10, flexWrap: 'wrap' }}>
        <FSel icon="map" label="Location" value={f.loc} options={LOCATIONS} onChange={v => setF({ ...f, loc: v })} />
        <FSel icon="layers" label="Template" value={f.tpl} options={s.templates.map(t => t.name)} onChange={v => setF({ ...f, tpl: v })} />
        <FSel icon="building" label="Company" value={f.company} options={COMPANIES} onChange={v => setF({ ...f, company: v })} />
        <div className="fsel"><span className="fi"><Icon n="calendar" s={16} /></span><div><div className="ft">Joining from</div><input type="date" style={{ border: 0, outline: 0, fontWeight: 600, fontSize: 12 }} value={f.from} onChange={e => setF({ ...f, from: e.target.value })} /></div></div>
        <div className="fsel"><span className="fi"><Icon n="calendar" s={16} /></span><div><div className="ft">Joining to</div><input type="date" style={{ border: 0, outline: 0, fontWeight: 600, fontSize: 12 }} value={f.to} onChange={e => setF({ ...f, to: e.target.value })} /></div></div>
      </div>}
    </div>
    <div className="card">
      <div className="row" style={{ padding: '10px 14px', borderBottom: '1px solid var(--bd2)' }}>
        {sel.length ? <><b>{sel.length} selected</b><Btn size="sm" icon="send" onClick={() => { OB.remind(sel); setSel([]); }}>Send Reminder</Btn><ExportBtn rows={rows.filter(r => sel.includes(r.id))} cols={exportCols} name="Onboarding Selection" /><Btn size="sm" v="ghost" onClick={() => setSel([])}>Clear selection</Btn></> : <span className="mut sm">Tip: click a row to open the full onboarding profile</span>}
        <span className="sp" /><Seg value={view} onChange={setView} options={[{ value: 'table', label: 'Table', icon: 'list' }, { value: 'board', label: 'By Stage', icon: 'kanban' }]} />
      </div>
      {view === 'table' ? <DataTable rows={rows} selectable selected={sel} onSelect={setSel} pageSize={10} onRow={o => window.openProfile(o.id)} cols={[
        { k: 'id', label: 'Onboarding ID', r: o => <span className="sb">{o.id}</span> },
        { k: 'name', label: 'Employee', r: o => <Emp name={o.name} sub={o.emp} /> },
        { k: 'dept', label: 'Department', r: o => <div><div>{o.dept}</div><div className="xs mut">{o.title}</div></div> },
        { k: 'doj', label: 'Date of Joining', r: o => fmtD(o.doj) },
        { k: 'manager', label: 'Manager / Buddy', r: o => <div><div>{o.manager}</div><div className="xs" style={{ color: o.buddy ? 'var(--mut)' : 'var(--amb)' }}>{o.buddy || 'Buddy not assigned'}</div></div> },
        { k: '_stage', label: 'Stage', r: o => <span className="tag">{o._stage}</span> },
        { k: '_p', label: 'Completion', w: 130, r: o => <PBar v={o._p} /> },
        { k: '_pend', label: 'Pending', align: 'center' },
        { k: '_over', label: 'Overdue', align: 'center', r: o => o._over ? <b style={{ color: 'var(--red)' }}>{o._over}</b> : 0 },
        { k: '_st', label: 'Status', r: o => <Pill tone={STATUS_LABEL_TONE[o._st]} dot>{o._st}</Pill> },
        { k: 'a', label: 'Actions', nosort: true, stop: true, r: o => <Menu items={actions(o)} trigger={<Btn size="xs" iconR="chevDown">Actions</Btn>} /> }]} />
        : <div className="kan" style={{ gridTemplateColumns: `repeat(${STAGES.length},minmax(190px,1fr))`, padding: 12 }}>{STAGES.map(st => <div key={st} className="kcol"><div className="kh">{st}<span className="tag">{rows.filter(r => r._stage === st).length}</span></div>
          {rows.filter(r => r._stage === st).map(o => <div key={o.id} className="kcard" onClick={() => window.openProfile(o.id)}><Emp name={o.name} sub={o.dept} s={26} /><div className="mt8"><PBar v={o._p} /></div><div className="row xs mt8"><span className="mut">DOJ {fmtDS(o.doj)}</span><span className="sp" />{o._over > 0 && <Pill tone="red">{o._over} overdue</Pill>}</div></div>)}</div>)}</div>}
    </div>
    {dlg?.t === 'hold' && <Confirm title={`Put ${dlg.o.name} on hold`} withReason msg="All tasks pause and reminders stop until you resume." okLabel="Put On Hold" onClose={() => setDlg(null)} onOk={r => OB.setStatus(dlg.o.id, 'On Hold', r)} />}
    {dlg?.t === 'withdraw' && <Confirm danger title={`Withdraw onboarding — ${dlg.o.name}`} withReason msg="Use this when a joiner backs out or doesn't report. Allocated assets go back to inventory. This cannot be undone." okLabel="Withdraw" onClose={() => setDlg(null)} onOk={r => OB.setStatus(dlg.o.id, 'Withdrawn', r)} />}
    {dlg?.t === 'extend' && <ExtendModal o={dlg.o} onClose={() => setDlg(null)} />}
    {dlg?.t === 'task' && <TaskModal s={s} onb={dlg.o.id} onClose={() => setDlg(null)} />}
  </div>;
}
function ExtendModal({ o, onClose }) {
  /* Live rows carry a computed target (furthest OPEN due date, else DOJ+90);
     older/local rows may have none — fall back so the modal never opens on an
     invalid date (was: addDays('', 15) → NaN). */
  const cur = o.target && /^\d{4}-\d{2}-\d{2}/.test(o.target) ? o.target : addDays(o.doj || TODAY, 90);
  const [d, setD] = useState(addDays(cur, 15)); const [r, setR] = useState(''); const [e, setE] = useState({});
  return <Modal title="Extend Target Completion" icon="calendar" w={440} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" onClick={() => { const er = validate({ d, r }, { d: { req: 1, label: 'New date', fn: v => v <= cur ? 'Must be after current target ' + fmtD(cur) : '' }, r: { req: 1, label: 'Reason' } }); setE(er); if (Object.keys(er).length) return; OB.extendTarget(o.id, d, r); onClose(); }}>Extend</Btn></>}>
    <div className="fgrid"><Field label="Current target"><Inp readOnly value={fmtD(cur)} /></Field><Field label="New target date" req err={e.d}><Inp type="date" value={d} bad={e.d} onChange={x => setD(x.target.value)} /></Field><Field label="Reason" req err={e.r}><TA value={r} onChange={x => setR(x.target.value)} placeholder="e.g. BGV delayed by vendor" /></Field></div>
  </Modal>;
}

/* ---------------- PROFILE DRAWER ---------------- */
function ProfileDrawer({ id, s, onClose, nav }) {
  const o = s.onb.find(x => x.id === id); const [tab, setTab] = useState('overview'); const [dlg, setDlg] = useState(null);
  if (!o) return null;
  const st = statusOf(s, o), stg = stageOf(s, o), ts = onbTasks(s, o.id), p = progressOf(s, o);
  const mods = Object.entries({ docs: 'Documents', bgv: 'BGV', it: 'IT Accounts', asset: 'Laptop', buddy: 'Manager & Buddy', policy: 'Policies', induction: 'Induction', payroll: 'Payroll' });
  const assets = s.assets.filter(a => a.to === o.id); const its = s.it.filter(r => r.onb === o.id);
  return <Drawer w={980} onClose={onClose} head={<div className="row" style={{ flex: 1, gap: 14 }}><Avatar name={o.name} s={48} /><div><div className="row"><h3 style={{ fontSize: 17 }}>{o.name}</h3><Pill tone={STATUS_LABEL_TONE[st]} dot>{st}</Pill></div><div className="sm mut" style={{ marginTop: 3 }}>{o.id} · {o.emp} · {o.title}, {o.dept} · Joins {fmtD(o.doj)}</div></div><span className="sp" />
    {o.status === 'Pending Approval' && <><Btn size="sm" v="danger" onClick={() => setDlg('rej')}>Reject</Btn><Btn size="sm" v="primary" icon="check" onClick={() => OB.approveStart(o.id)}>Approve Start</Btn></>}
    {st === 'Ready for HR Review' && <Btn size="sm" v="primary" icon="clipboard" onClick={() => OB.submitHrReview(o.id)}>Submit for HR Review</Btn>}
    {st === 'HR Review' && <><Btn size="sm" v="danger" icon="arrowLeft" onClick={() => setDlg('ret')}>Return</Btn><Btn size="sm" v="primary" icon="checkCircle" onClick={() => OB.hrClose(o.id, true)}>Approve & Complete</Btn></>}
    <Menu items={[{ label: 'Send Reminder', icon: 'send', onClick: () => OB.remind([o.id]) }, { label: 'Add Task', icon: 'plus', onClick: () => setDlg('task') }, { label: 'Extend Target Date', icon: 'calendar', onClick: () => setDlg('ext') }, { label: 'Download Profile (PDF)', icon: 'download', onClick: () => exportData(ts, [{ k: 'title', label: 'Task' }, { k: 'phase', label: 'Phase' }, { k: 'assignee', label: 'Owner' }, { k: 'due', label: 'Due', x: r => fmtD(r.due) }, { k: 'status', label: 'Status' }], 'Onboarding Profile - ' + o.name, 'PDF') }, '-', o.status === 'On Hold' ? { label: 'Resume', icon: 'play', onClick: () => OB.setStatus(o.id, 'Active') } : { label: 'Put On Hold', icon: 'pause2', onClick: () => setDlg('hold') }]} trigger={<Btn size="sm" iconR="chevDown">More</Btn>} />
  </div>}>
    {o.status === 'On Hold' && <div className="note amber mb12"><Icon n="pause2" s={16} /><b>On Hold:</b>&nbsp;{o.holdReason}</div>}
    {o.status === 'Rejected' && <div className="note red mb12"><Icon n="xCircle" s={16} /><b>Rejected:</b>&nbsp;{o.holdReason}</div>}
    {st === 'Ready for HR Review' && <div className="note green mb12"><Icon n="checkCircle" s={16} />All mandatory tasks are complete. Submit for HR completion review to close this onboarding.</div>}
    <div className="card pad mb12"><Stepper steps={STAGES} cur={o.status === 'Completed' ? 7 : stg} /></div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'overview', label: 'Overview', icon: 'user' }, { id: 'tasks', label: 'Tasks', icon: 'clipboard', count: ts.length }, { id: 'docs', label: 'Documents & BGV', icon: 'shieldCheck' }, { id: 'it', label: 'Assets & IT', icon: 'laptop' }, { id: 'more', label: 'Policies, Training & Reviews', icon: 'cap' }, { id: 'hist', label: 'Activity Log', icon: 'history' }]} />
    {tab === 'overview' && <div className="grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
      <div className="card pad"><div className="row mb12"><b>Onboarding Progress</b><span className="sp" /><span className="sm mut">Target {fmtD(o.target)}</span></div>
        <div className="row" style={{ gap: 16 }}><Donut pct={p} s={96} label="complete" /><div className="col" style={{ gap: 6, flex: 1 }}>{[['Completed', ts.filter(t => t.status === 'Completed').length, 'green'], ['Pending', ts.filter(t => !['Completed', 'Skipped'].includes(t.status)).length, 'amber'], ['Overdue', ts.filter(isOverdue).length, 'red'], ['Awaiting approval', ts.filter(t => t.status === 'Pending Approval').length, 'blue']].map(([l, v, c]) => <div key={l} className="row sm"><Pill tone={c}>{v}</Pill>{l}</div>)}</div></div></div>
      <div className="card pad"><b>Module Checklist</b><div className="grid g2 mt12" style={{ gap: 8 }}>{mods.map(([k, l]) => { const d = moduleDone(s, o, k); return <div key={k} className="row sm" style={{ cursor: 'pointer' }} onClick={() => nav(MODULE_KEYS[k].page)}><span style={{ color: d ? 'var(--g)' : 'var(--mut2)' }}><Icon n={d ? 'checkCircle' : 'clock'} s={16} /></span><span style={{ fontWeight: d ? 600 : 500 }}>{l}</span></div>; })}</div></div>
      <div className="card pad"><b>Employee Details</b><dl className="kv" style={{ margin: '12px 0 0' }}><dt>Personal email</dt><dd>{o.email}</dd><dt>Official email</dt><dd>{o.workEmail}</dd><dt>Mobile</dt><dd>{o.phone}</dd><dt>Employment type</dt><dd>{o.type}</dd><dt>Location</dt><dd>{o.loc}</dd><dt>Company</dt><dd>{o.company}</dd><dt>Requisition</dt><dd>{o.req}</dd><dt>Recruiter</dt><dd>{o.recruiter}</dd></dl></div>
      <div className="card pad"><b>Onboarding Team & Plan</b><dl className="kv" style={{ margin: '12px 0 0' }}><dt>Template</dt><dd>{o.tplName}</dd><dt>Duration</dt><dd>{o.duration} days</dd><dt>Reporting manager</dt><dd>{o.manager}</dd><dt>Buddy</dt><dd>{o.buddy || <a onClick={() => nav('buddy', { id: o.id })}>Assign buddy →</a>}</dd><dt>HR SPOC</dt><dd>{o.hr}</dd><dt>IT owner</dt><dd>{o.itOwner}</dd><dt>Day 1</dt><dd>{o.dayOne?.time} · {o.dayOne?.venue}</dd></dl></div>
    </div>}
    {tab === 'tasks' && <div className="card"><DataTable rows={ts} pageSize={10} dense cols={[{ k: 'phase', label: 'Phase', r: t => <span className="tag">{t.phase}</span> }, { k: 'title', label: 'Task', r: t => <div><div className="sb">{t.title}</div>{t.key && <div className="xs mut">Auto-completes when: {MODULE_KEYS[t.key].label}</div>}</div> }, { k: 'assignee', label: 'Owner', r: t => <div><div>{t.assignee}</div><div className="xs mut">{t.owner}</div></div> }, { k: 'due', label: 'Due', r: t => <span style={{ color: isOverdue(t) ? 'var(--red)' : null, fontWeight: isOverdue(t) ? 700 : 400 }}>{fmtD(t.due)}</span> }, { k: 'status', label: 'Status', r: t => <Pill s={isOverdue(t) ? 'Overdue' : t.status} /> },
      { k: 'a', label: '', nosort: true, stop: true, r: t => t.key ? <button className="lnk" onClick={() => nav(MODULE_KEYS[t.key].page)}>Open {MODULE_KEYS[t.key].mod}</button> : t.status === 'Pending Approval' ? <Btn size="xs" v="primary" onClick={() => OB.taskAct(t.id, 'approve')}>Approve</Btn> : !['Completed', 'Skipped'].includes(t.status) ? <Btn size="xs" onClick={() => OB.taskAct(t.id, 'submit')}>Mark done</Btn> : null }]} /></div>}
    {tab === 'docs' && <div className="grid g2"><div className="card"><div className="ch">Joining Documents<span className="ca"><Pill s={docStatus(o)} /></span></div><div className="cb">{o.docs.map(d => <div key={d.name} className="list-row"><Icon n="file" s={16} c="#6b7b88" /><div style={{ flex: 1 }}><div className="sb sm">{d.name}</div>{d.reason && <div className="xs" style={{ color: 'var(--red)' }}>{d.reason}</div>}</div><Pill s={d.status} /></div>)}</div></div>
      <div className="card"><div className="ch">Background Verification<span className="ca"><Pill s={o.bgv.status} /></span></div><div className="cb">{o.bgv.caseId && <div className="sm mut mb12">{o.bgv.vendor} · {o.bgv.caseId} · Initiated {fmtD(o.bgv.initiated)}</div>}{o.bgv.checks.map(c => <div key={c.name} className="list-row"><Icon n="shield" s={16} c="#6b7b88" /><div style={{ flex: 1 }}><div className="sb sm">{c.name}</div>{c.remarks && <div className="xs" style={{ color: 'var(--red)' }}>{c.remarks}</div>}</div><Pill s={c.status} /></div>)}<Btn size="sm" className="mt12" iconR="arrowRight" onClick={() => nav('bgv', { id: o.id })}>Open in Documents & BGV</Btn></div></div></div>}
    {tab === 'it' && <div className="grid g2"><div className="card"><div className="ch">IT Account Requests</div><div className="cb">{its.map(r => <div key={r.id} className="list-row"><Icon n="key" s={16} /><div style={{ flex: 1 }}><div className="sb sm">{r.id} · {r.email}</div><div className="xs mut">{r.apps.join(', ')}</div></div><Pill s={r.status} /></div>)}{!its.length && <Empty title="No IT request yet" action={<Btn size="sm" onClick={() => nav('assets', { tab: 'it', id: o.id })}>Raise request</Btn>} />}</div></div>
      <div className="card"><div className="ch">Allocated Assets</div><div className="cb">{assets.map(a => <div key={a.id} className="list-row"><Icon n="laptop" s={16} /><div style={{ flex: 1 }}><div className="sb sm">{a.name}</div><div className="xs mut">{a.id} · {a.serial}</div></div><Pill s={a.ack} /></div>)}{!assets.length && <Empty title="No assets allocated" action={<Btn size="sm" onClick={() => nav('assets', { tab: 'alloc', id: o.id })}>Allocate asset</Btn>} />}</div></div></div>}
    {tab === 'more' && <div className="grid g3"><div className="card"><div className="ch">Policies</div><div className="cb">{o.policies.map(pp => { const pol = s.policies.find(x => x.id === pp.id); return <div key={pp.id} className="list-row"><div style={{ flex: 1 }} className="sm sb">{pol?.name}</div><Pill s={pp.status} /></div>; })}</div></div>
      <div className="card"><div className="ch">Induction Sessions</div><div className="cb">{s.sessions.filter(x => x.parts.includes(o.id)).map(x => <div key={x.id} className="list-row"><div style={{ flex: 1 }}><div className="sm sb">{x.title}</div><div className="xs mut">{fmtD(x.date)} · {x.mode}</div></div><Pill s={x.att[o.id] || 'Scheduled'} /></div>)}{!s.sessions.some(x => x.parts.includes(o.id)) && <div className="sm mut">No sessions assigned</div>}</div></div>
      <div className="card"><div className="ch">Follow-up Reviews</div><div className="cb">{o.reviews.map(r => <div key={r.type} className="list-row"><div style={{ flex: 1 }}><div className="sm sb">{r.type}-day review</div><div className="xs mut">Due {fmtD(r.due)} · {r.reviewer}</div></div><Pill s={r.status === 'Completed' ? r.outcome || 'Completed' : r.due < TODAY ? 'Overdue' : 'Scheduled'} tone={r.outcome === 'At Risk' ? 'red' : r.outcome === 'Needs Support' ? 'amber' : r.outcome === 'On Track' ? 'green' : undefined} /></div>)}</div></div></div>}
    {tab === 'hist' && <div className="card pad"><div className="journey">{[...o.history].reverse().map((h, i) => <div key={i} className="jstep done"><div className="jdot" style={{ width: 24, height: 24, marginLeft: 4 }}><Icon n="check" s={12} w={3} /></div><div><div className="sb sm">{h.a}</div><div className="xs mut">{h.ts} · {h.by}</div></div></div>)}</div></div>}
    {dlg === 'hold' && <Confirm title="Put on hold" withReason msg="Tasks pause until you resume." okLabel="Put On Hold" onClose={() => setDlg(null)} onOk={r => OB.setStatus(o.id, 'On Hold', r)} />}
    {dlg === 'ret' && <Confirm title="Return from HR review" withReason danger msg="The onboarding goes back to Active and owners are notified of what's missing." okLabel="Return" onClose={() => setDlg(null)} onOk={r => OB.hrClose(o.id, false, r)} />}
    {dlg === 'rej' && <Confirm title="Reject onboarding request" withReason danger msg="The candidate returns to Ready to Onboard." okLabel="Reject" onClose={() => setDlg(null)} onOk={r => OB.rejectStart(o.id, r)} />}
    {dlg === 'ext' && <ExtendModal o={o} onClose={() => setDlg(null)} />}
    {dlg === 'task' && <TaskModal s={s} onb={o.id} onClose={() => setDlg(null)} />}
  </Drawer>;
}

/* Shared: create task modal */
function TaskModal({ s, onb, onClose, edit }) {
  const [f, setF] = useState(edit || { onb: onb || '', title: '', cat: 'General', owner: 'HR', assignee: '', due: addDays(TODAY, 3), mandatory: false, approval: false, approver: 'HR Manager', desc: '' });
  const [e, setE] = useState({}); const u = (k, v) => { setF(p => ({ ...p, [k]: v })); setE(p => ({ ...p, [k]: '' })); };
  const o = s.onb.find(x => x.id === f.onb);
  useEffect(() => { if (o && !edit) { const m = { 'HR': o.hr, 'IT': o.itOwner, 'Reporting Manager': o.manager, 'Buddy': o.buddy, 'Payroll': 'Kavya Nair', 'Facilities': 'Suresh B', 'New Joiner': o.name }; setF(p => ({ ...p, assignee: m[p.owner] || '' })); } }, [f.onb, f.owner]);
  const save = () => { const er = validate(f, { onb: { req: 1, label: 'Joiner' }, title: { req: 1, label: 'Task title' }, assignee: { req: 1, label: 'Assignee' }, due: { req: 1, label: 'Due date' } }); setE(er); if (Object.keys(er).length) return; if (edit) OB.updateTask(edit.id, f, 'Task updated'); else OB.addTask(f); onClose(); };
  return <Modal title={edit ? 'Edit Task' : 'Add Onboarding Task'} sub="One-off task for a specific joiner. For recurring tasks, add them to a Template." icon="clipboard" w={620} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" icon="check" onClick={save}>{edit ? 'Save' : 'Create Task'}</Btn></>}>
    <div className="fgrid f2">
      <Field label="Joiner" req err={e.onb} className="spanAll"><Sel value={f.onb} bad={e.onb} disabled={!!onb || !!edit} onChange={v => u('onb', v)} options={s.onb.filter(x => !['Completed', 'Withdrawn', 'Rejected'].includes(x.status)).map(x => ({ value: x.id, label: `${x.name} (${x.id})` }))} placeholder="Select joiner" /></Field>
      <Field label="Task Title" req err={e.title} className="spanAll"><Inp value={f.title} bad={e.title} onChange={x => u('title', x.target.value)} placeholder="e.g. Arrange client site visit" /></Field>
      <Field label="Category"><Sel value={f.cat} onChange={v => u('cat', v)} options={CATS} /></Field>
      <Field label="Owner Role"><Sel value={f.owner} onChange={v => u('owner', v)} options={OWNER_ROLES} /></Field>
      <Field label="Assignee" req err={e.assignee} hint="Auto-filled from the joiner's team"><Inp value={f.assignee} bad={e.assignee} onChange={x => u('assignee', x.target.value)} /></Field>
      <Field label="Due Date" req err={e.due}><Inp type="date" value={f.due} onChange={x => u('due', x.target.value)} /></Field>
      <Field label="Description" className="spanAll"><TA value={f.desc} onChange={x => u('desc', x.target.value)} placeholder="Instructions for the assignee (optional)" /></Field>
      <div className="row spanAll" style={{ gap: 22 }}><Check on={f.mandatory} onChange={v => u('mandatory', v)}>Mandatory for completion</Check><Check on={f.approval} onChange={v => u('approval', v)}>Needs approval after submission</Check>{f.approval && <Sel value={f.approver} onChange={v => u('approver', v)} options={['HR Manager', 'Reporting Manager', 'HR Head']} style={{ width: 180 }} />}</div>
    </div>
  </Modal>;
}

export { DashboardPage, StartPage, ListPage, ProfileDrawer, TaskModal, OStatus, ExtendModal, live, phaseLbl };
