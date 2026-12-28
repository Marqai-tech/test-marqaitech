'use client';

/* Ported 1:1 from the approved Genspark prototype — do not hand-edit formatting. */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState, useEffect, Fragment } from 'react';
import { TODAY, addDays, diffDays, fmtD, fmtDS, DEPTS, PEOPLE, onbTasks, moduleDone, OB } from './ob-store';
import { Icon, IconCircle, TONES, Emp, Btn, Pill, Field, Inp, Sel, TA, Toggle, Check, Seg, Tabs, FSel, RowMenu, Modal, Drawer, Confirm, toast, DataTable, PageHead, Kpi2, ExportBtn, validate } from './ob-ui';
import { activeOnb, onbName } from './ob-pages2';
import { getAuthHeaders } from '@/lib/token-storage';

/* ===== Manager & Buddy · Follow-up Reviews ===== */

/* ---------------- MANAGER & BUDDY ---------------- */
function BuddyPage({ s, params }) {
  const [tab, setTab] = useState('assign'); const [edit, setEdit] = useState(params.id || null); const [log, setLog] = useState(null); const [pool, setPool] = useState(false); const [fs, setFs] = useState('');
  useEffect(() => { if (params.id) setEdit(params.id); }, [params.id]);
  const A = activeOnb(s);
  const load = n => A.filter(o => o.buddy === n).length;
  const rows = A.filter(o => !fs || (fs === 'Buddy not assigned' ? !o.buddy : fs === 'Assigned' ? !!o.buddy : true));
  return <div>
    <PageHead crumbs={['Manager & Buddy']} icon="users" title="Manager & Buddy" sub="Every joiner gets a reporting manager (owns performance) and a buddy (peer guide for culture & day-to-day questions)" right={<><Btn icon="users" onClick={() => setPool(true)}>Manage Buddy Pool</Btn><Btn v="primary" icon="message" onClick={() => setLog({})}>Log Check-in</Btn></>} />
    <div className="grid g2 mb16">
      <div className="card pad row" style={{ alignItems: 'flex-start', gap: 14 }}><IconCircle n="briefcase" tone="blue" /><div><b>Reporting Manager</b><div className="sm mut mt8" style={{ lineHeight: 1.6 }}>Welcomes on Day 1, shares role goals & 30-60-90 plan, conducts follow-up reviews and recommends probation outcome. Usually set from the requisition.</div></div></div>
      <div className="card pad row" style={{ alignItems: 'flex-start', gap: 14 }}><IconCircle n="hand" tone="green" /><div><b>Onboarding Buddy</b><div className="sm mut mt8" style={{ lineHeight: 1.6 }}>A peer from the same team (not the manager). Gives a team tour, answers informal questions, and logs weekly check-ins for the first 30 days. Max {Math.max(...s.buddyPool.map(b => b.cap))} joiners at a time.</div></div></div>
    </div>
    <div className="grid g4 mb16">
      <Kpi2 icon="userCheck" tone="green" l="Buddy Assigned" v={A.filter(o => o.buddy).length} onClick={() => setFs('Assigned')} />
      <Kpi2 icon="alert" tone="amber" l="Buddy Not Assigned" v={A.filter(o => !o.buddy).length} onClick={() => setFs('Buddy not assigned')} />
      <Kpi2 icon="users" tone="blue" l="Active Buddies" v={s.buddyPool.filter(b => b.active).length} onClick={() => setTab('pool')} />
      <Kpi2 icon="message" tone="purple" l="Check-ins (30 days)" v={s.checkins.length} onClick={() => setTab('checkins')} />
    </div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'assign', label: 'Assignments', icon: 'users' }, { id: 'pool', label: 'Buddy Pool & Capacity', icon: 'grid' }, { id: 'checkins', label: 'Check-in Log', icon: 'message', count: s.checkins.length }]} />
    {tab === 'assign' && <div className="card"><div className="row" style={{ padding: 12 }}><FSel icon="filter" label="Buddy" value={fs} onChange={setFs} options={['Assigned', 'Buddy not assigned']} /></div>
      <DataTable rows={rows} cols={[
        { k: 'name', label: 'Joiner', r: o => <Emp name={o.name} sub={`${o.title} · ${o.dept}`} /> }, { k: 'doj', label: 'DOJ', r: o => fmtD(o.doj) },
        { k: 'manager', label: 'Reporting Manager', r: o => <Emp name={o.manager} s={24} /> },
        { k: 'buddy', label: 'Buddy', r: o => o.buddy ? <Emp name={o.buddy} s={24} /> : <Pill tone="amber" dot>Not assigned</Pill> },
        { k: 'ci', label: 'Last Check-in', nosort: true, r: o => { const c = s.checkins.find(x => x.onb === o.id); return c ? <div><div className="sm">{fmtD(c.date)}</div><Pill tone={c.mood === 'Positive' ? 'green' : c.mood === 'Concerned' ? 'red' : 'amber'}>{c.mood}</Pill></div> : <span className="xs mut">None yet</span>; } },
        { k: 'a', label: 'Actions', nosort: true, stop: true, r: o => <div className="row" style={{ gap: 5 }}><Btn size="xs" v={o.buddy ? 'secondary' : 'primary'} icon={o.buddy ? 'edit' : 'userPlus'} onClick={() => setEdit(o.id)}>{o.buddy ? 'Change' : 'Assign Buddy'}</Btn><Btn size="xs" icon="message" onClick={() => setLog({ onb: o.id })}>Check-in</Btn></div> }]} /></div>}
    {tab === 'pool' && <div className="grid g3">{s.buddyPool.map(b => { const l = load(b.name); return <div key={b.name} className="card pad" style={{ opacity: b.active ? 1 : .6 }}><div className="row"><Emp name={b.name} sub={`${b.title} · ${b.dept}`} /><span className="sp" /><Pill s={b.active ? 'Active' : 'Inactive'} /></div>
      <div className="row mt12 xs" style={{ gap: 6 }}><span className="tag">{b.tenure}</span><span className="tag">★ {b.rating}</span></div>
      <div className="mt12"><div className="row xs"><span className="mut">Capacity</span><span className="sp" /><b style={{ color: l >= b.cap ? 'var(--red)' : null }}>{l}/{b.cap}</b></div><div className="pbar mt8"><i style={{ width: Math.min(100, l / b.cap * 100) + '%', background: l >= b.cap ? '#e04848' : '#15965f' }} /></div></div>
      <div className="xs mut mt8">{A.filter(o => o.buddy === b.name).map(o => o.name).join(', ') || 'No current joiners'}</div></div>; })}</div>}
    {tab === 'checkins' && <div className="card"><DataTable rows={s.checkins} cols={[{ k: 'date', label: 'Date', r: c => fmtD(c.date) }, { k: 'onb', label: 'Joiner', r: c => onbName(s, c.onb) }, { k: 'type', label: 'Type', r: c => <span className="tag">{c.type}</span> }, { k: 'by', label: 'Logged by' }, { k: 'mood', label: 'Sentiment', r: c => <Pill tone={c.mood === 'Positive' ? 'green' : c.mood === 'Concerned' ? 'red' : 'amber'}>{c.mood}</Pill> }, { k: 'notes', label: 'Notes', r: c => <span className="sm">{c.notes}</span> }]} /></div>}
    {edit && <AssignTeamModal s={s} o={s.onb.find(x => x.id === edit)} onClose={() => setEdit(null)} />}
    {log && <CheckinModal s={s} pre={log.onb} onClose={() => setLog(null)} />}
    {pool && <PoolModal s={s} onClose={() => setPool(false)} />}
  </div>;
}
function AssignTeamModal({ s, o, onClose }) {
  const [m, setM] = useState(o.manager); const [b, setB] = useState(o.buddy || ''); const [note, setNote] = useState(''); const [e, setE] = useState({});
  const A = activeOnb(s);
  /* LIVE: real employees (manager options + buddy candidates) from the
     Employee module via /api/genspark-onboarding/list-actions; falls back to
     the prototype pools offline. */
  const [livePool, setLivePool] = useState(null);
  useEffect(() => {
    let alive = true;
    fetch('/api/genspark-onboarding/list-actions', { headers: getAuthHeaders() || {}, credentials: 'include' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (alive && j && Array.isArray(j.employees) && j.employees.length) setLivePool(j.employees); })
      .catch(() => { /* demo pool stays */ });
    return () => { alive = false; };
  }, []);
  const byName = new Map((livePool || []).map(x => [x.name, x.id]));
  let mgrOptions = livePool
    ? livePool.filter(x => x.id !== o.empDbId).map(x => ({ value: x.name, label: `${x.name} — ${x.title || x.dept || 'Employee'}${x.isManager ? ' · manager' : ''}` }))
    : PEOPLE.managers.map(x => ({ value: x.name, label: `${x.name} — ${x.title}` }));
  /* Native select shows blank for a value missing from the options — keep the
     current manager visible (e.g. inactive employee not in the live pool). */
  if (o.manager && !mgrOptions.some(x => x.value === o.manager)) {
    mgrOptions = [{ value: o.manager, label: `${o.manager} — current` }, ...mgrOptions];
  }
  const cands = (livePool
    ? livePool.filter(x => x.id !== o.empDbId && x.name !== m).map(x => ({ name: x.name, title: x.title, dept: x.dept, cap: 0, load: A.filter(y => y.buddy === x.name && y.id !== o.id).length }))
    : s.buddyPool.filter(x => x.active && x.name !== m).map(x => ({ ...x, load: A.filter(y => y.buddy === x.name && y.id !== o.id).length }))
  ).sort((a, c) => (c.dept === o.dept) - (a.dept === o.dept) || a.load - c.load);
  const save = () => { const er = validate({ m, b }, { m: { req: 1, label: 'Reporting manager' }, b: { fn: v => v && v === m ? 'Buddy cannot be the reporting manager' : '' } }); setE(er); if (Object.keys(er).length) return;
    OB.assignTeam(o.id, m, b, note, livePool ? { managerDbId: byName.get(m) || '', buddyDbId: b ? (byName.get(b) || '') : '' } : undefined); onClose(); };
  return <Modal title={`Manager & Buddy — ${o.name}`} sub={`${o.title} · ${o.dept} · DOJ ${fmtD(o.doj)}`} icon="users" w={720} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" icon="check" onClick={save}>Save & Notify</Btn></>}>
    <Field label="Reporting Manager" req err={e.m}><Sel value={m} onChange={setM} options={mgrOptions} /></Field>
    <div className="sect-t mt16">Choose a buddy <span className="xs mut" style={{ textTransform: 'none', letterSpacing: 0 }}>· same-department & lower load shown first</span></div>
    {e.b && <div className="note red mb12"><Icon n="alert" s={16} />{e.b}</div>}
    <div className="grid g3" style={{ maxHeight: 300, overflow: 'auto' }}>{cands.map(x => { const full = !livePool && x.load >= x.cap; return <div key={x.name} className="card" onClick={() => !full && setB(x.name)} style={{ padding: 11, cursor: full ? 'not-allowed' : 'pointer', opacity: full ? .45 : 1, borderColor: b === x.name ? 'var(--g)' : null, boxShadow: b === x.name ? '0 0 0 3px rgba(21,150,95,.12)' : null }}>
      <Emp name={x.name} sub={x.title} s={26} /><div className="row mt8 xs" style={{ gap: 5 }}>{x.dept === o.dept ? <Pill tone="green">Same team</Pill> : <span className="tag">{x.dept}</span>}<span className="sp" /><span style={{ color: 'var(--mut)' }}>{livePool ? (x.load ? `${x.load} joiner${x.load > 1 ? 's' : ''}` : 'available') : `${x.load}/${x.cap}`}</span></div></div>; })}</div>
    {b && <button className="lnk mt8" onClick={() => setB('')}>Remove buddy</button>}
    <Field label="Note to manager & buddy" className="mt12"><TA value={note} onChange={x => setNote(x.target.value)} placeholder="Optional — e.g. joiner is relocating from Delhi" /></Field>
  </Modal>;
}
function CheckinModal({ s, pre, onClose }) {
  const [f, setF] = useState({ onb: pre || '', type: 'Buddy', by: '', date: TODAY, mood: 'Positive', notes: '' }); const [e, setE] = useState({});
  const o = s.onb.find(x => x.id === f.onb);
  useEffect(() => { if (o) setF(p => ({ ...p, by: p.type === 'Buddy' ? o.buddy || '' : o.manager })); }, [f.onb, f.type]);
  return <Modal title="Log Check-in" icon="message" w={560} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" onClick={() => { const er = validate(f, { onb: { req: 1, label: 'Joiner' }, by: { req: 1, label: 'Logged by' }, date: { req: 1, label: 'Date', fn: v => v > TODAY ? 'Date cannot be in the future' : '' }, notes: { req: 1, label: 'Notes' } }); setE(er); if (Object.keys(er).length) return; OB.logCheckin(f); onClose(); }}>Save Check-in</Btn></>}>
    <div className="fgrid f2"><Field label="Joiner" req err={e.onb} className="spanAll"><Sel value={f.onb} bad={e.onb} onChange={v => setF({ ...f, onb: v })} options={activeOnb(s).map(x => ({ value: x.id, label: x.name }))} placeholder="Select joiner" /></Field>
      <Field label="Check-in Type"><Seg value={f.type} onChange={v => setF({ ...f, type: v })} options={['Buddy', 'Manager 1:1']} /></Field>
      <Field label="Date" req err={e.date}><Inp type="date" value={f.date} bad={e.date} onChange={x => setF({ ...f, date: x.target.value })} /></Field>
      <Field label="Logged by" req err={e.by}><Inp value={f.by} bad={e.by} onChange={x => setF({ ...f, by: x.target.value })} /></Field>
      <Field label="How is the joiner settling in?"><Seg value={f.mood} onChange={v => setF({ ...f, mood: v })} options={['Positive', 'Neutral', 'Concerned']} /></Field>
      <Field label="Notes" req err={e.notes} className="spanAll"><TA value={f.notes} onChange={x => setF({ ...f, notes: x.target.value })} placeholder="What was discussed, any blockers…" /></Field>
      {f.mood === 'Concerned' && <div className="note amber spanAll"><Icon n="alert" s={16} />HR SPOC will be notified to follow up.</div>}</div>
  </Modal>;
}
function PoolModal({ s, onClose }) {
  const [p, setP] = useState(structuredClone(s.buddyPool)); const [n, setN] = useState({ name: '', dept: '', title: '', cap: 2 }); const [e, setE] = useState({});
  return <Modal title="Buddy Pool" sub="Employees eligible to be onboarding buddies" icon="users" w={760} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" onClick={() => { OB.savePool(p); onClose(); }}>Save Pool</Btn></>}>
    <table className="t"><thead><tr><th>Employee</th><th>Department</th><th>Max joiners</th><th>Active</th><th /></tr></thead><tbody>{p.map((b, i) => <tr key={b.name}><td><Emp name={b.name} sub={b.title} s={26} /></td><td>{b.dept}</td><td style={{ width: 110 }}><Inp type="number" value={b.cap} onChange={x => { const a = [...p]; a[i] = { ...b, cap: Math.max(1, +x.target.value) }; setP(a); }} /></td><td><Toggle on={b.active} onChange={v => { const a = [...p]; a[i] = { ...b, active: v }; setP(a); }} /></td><td><button className="iconbtn" onClick={() => setP(p.filter((_, j) => j !== i))}><Icon n="trash" s={15} /></button></td></tr>)}</tbody></table>
    <div className="sect-t mt16">Add buddy</div>
    <div className="row" style={{ alignItems: 'flex-start' }}><Field err={e.name} style={{ flex: 1 }}><Inp placeholder="Employee name" value={n.name} bad={e.name} onChange={x => setN({ ...n, name: x.target.value })} /></Field><Field err={e.dept}><Sel value={n.dept} bad={e.dept} onChange={v => setN({ ...n, dept: v })} options={DEPTS} placeholder="Department" /></Field><Inp placeholder="Designation" value={n.title} onChange={x => setN({ ...n, title: x.target.value })} /><Btn icon="plus" onClick={() => { const er = validate(n, { name: { req: 1, label: 'Name', fn: v => p.some(b => b.name === v) ? 'Already in pool' : '' }, dept: { req: 1, label: 'Department' } }); setE(er); if (Object.keys(er).length) return; setP([...p, { ...n, tenure: '—', rating: '—', active: true }]); setN({ name: '', dept: '', title: '', cap: 2 }); }}>Add</Btn></div>
  </Modal>;
}

/* ---------------- FOLLOW-UP REVIEWS ---------------- */
const OUTCOMES = [['On Track', 'green', 'Settling in well, meeting expectations'], ['Needs Support', 'amber', 'Some gaps — action plan agreed'], ['At Risk', 'red', 'Serious concerns — HR intervention needed']];
function ReviewsPage({ s }) {
  const [tab, setTab] = useState('due'); const [open, setOpen] = useState(null); const [resch, setResch] = useState(null); const [ft, setFt] = useState(''); const [sched, setSched] = useState(false); const [fs, setFs] = useState('');
  const all = s.onb.filter(o => !['Withdrawn', 'Rejected', 'Pending Approval'].includes(o.status)).flatMap(o => o.reviews.map(r => ({ key: o.id + r.type, o, r, _st: r.status === 'Completed' ? 'Completed' : r.due < TODAY ? 'Overdue' : diffDays(r.due, TODAY) <= 7 ? 'Due Soon' : 'Scheduled' })));
  let rows = all.filter(x => !ft || x.r.type === +ft);
  if (fs === 'Meeting set') rows = rows.filter(x => !!x.r.meeting);
  if (fs === 'Not scheduled') rows = rows.filter(x => !x.r.meeting);
  if (fs === 'Overdue') rows = rows.filter(x => x._st === 'Overdue');
  if (fs === 'Completed') rows = rows.filter(x => x._st === 'Completed');
  if (tab === 'due') rows = rows.filter(x => ['Overdue', 'Due Soon'].includes(x._st));
  if (tab === 'up') rows = rows.filter(x => x._st === 'Scheduled');
  if (tab === 'done') rows = rows.filter(x => x._st === 'Completed');
  const done = all.filter(x => x._st === 'Completed');
  const cur = open && (() => { const o = s.onb.find(y => y.id === open.id); return { o, r: o.reviews.find(r => r.type === open.type) }; })();
  return <div>
    <PageHead crumbs={['Follow-up Reviews']} icon="calendar" title="Follow-up Reviews (30-60-90)" sub="Schedule review sessions per candidate with their reporting manager — dates auto-computed from the joining date — and capture outcomes" right={<><ExportBtn size="" rows={rows} name="Follow-up Reviews" cols={[{ k: 'n', label: 'Employee', x: x => x.o.name }, { k: 't', label: 'Review', x: x => x.r.type + '-day' }, { k: 'd', label: 'Due', x: x => fmtD(x.r.due) }, { k: 'rv', label: 'Reviewer', x: x => x.r.reviewer }, { k: '_st', label: 'Status' }, { k: 'oc', label: 'Outcome', x: x => x.r.outcome }, { k: 'c', label: 'Comments', x: x => x.r.comments }, { k: 'ac', label: 'Action Plan', x: x => x.r.actions }]} /><Btn v="primary" icon="calendar" onClick={() => setSched(true)}>Schedule Review</Btn></>} />
    <div className="card pad mb16" style={{ background: 'linear-gradient(100deg,#f3faf7,#f5f8fd)' }}>
      <div className="row" style={{ gap: 18, alignItems: 'flex-start' }}><IconCircle n="help" tone="blue" s={46} /><div style={{ flex: 1 }}><b style={{ fontSize: 14 }}>Why follow-up reviews?</b><div className="sm mt8" style={{ color: 'var(--ink2)', lineHeight: 1.6 }}>Onboarding doesn't end on Day 1. Reviews are scheduled at <b>30, 60 and 90 days</b> after the joining date — dates are picked automatically from each employee's DOJ. Each session is assigned to the <b>reporting manager</b>, who submits the review form; HR can reschedule any session at any time and both manager & joiner are notified.</div></div>
        <div className="row" style={{ gap: 8 }}>{[[30, 'Settling in'], [60, 'Contributing'], [90, 'Probation view']].map(([d, l], i) => <Fragment key={d}><div style={{ textAlign: 'center', background: '#fff', border: '1px solid var(--bd)', borderRadius: 10, padding: '8px 12px' }}><div className="b" style={{ color: 'var(--g)', fontSize: 16 }}>{d}d</div><div className="xs mut">{l}</div></div>{i < 2 && <Icon n="arrowRight" s={14} c="#9fb6c4" />}</Fragment>)}</div></div></div>
    <div className="grid g4 mb16">
      <Kpi2 icon="calendar" tone="blue" l="Meetings Scheduled" v={all.filter(x => x.r.meeting && x._st !== 'Completed').length} onClick={() => { setTab('all'); setFs('Meeting set'); }} />
      <Kpi2 icon="alert" tone="red" l="Overdue Reviews" v={all.filter(x => x._st === 'Overdue').length} onClick={() => setTab('due')} />
      <Kpi2 icon="clock" tone="amber" l="Due in 7 days" v={all.filter(x => x._st === 'Due Soon').length} onClick={() => setTab('due')} />
      <Kpi2 icon="checkCircle" tone="green" l="Completed" v={done.length} onClick={() => setTab('done')} />
    </div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'due', label: 'Action Needed', icon: 'alert', count: all.filter(x => ['Overdue', 'Due Soon'].includes(x._st)).length }, { id: 'up', label: 'Upcoming', icon: 'calendar', count: all.filter(x => x._st === 'Scheduled').length }, { id: 'done', label: 'Completed', icon: 'checkCircle', count: done.length }, { id: 'all', label: 'All', icon: 'list', count: all.length }]} />
    <div className="card"><div className="row" style={{ padding: 12, gap: 10 }}><FSel icon="calendar" label="Review" value={ft} onChange={setFt} options={['30', '45', '60', '90', '180'].filter(t => all.some(x => x.r.type === +t))} /><FSel icon="filter" label="Schedule status" value={fs} onChange={setFs} options={['Meeting set', 'Not scheduled', 'Overdue', 'Completed']} /><span className="sp" /><span className="sm mut">{all.filter(x => x.r.meeting).length} with a meeting · {all.filter(x => !x.r.meeting).length} without</span></div>
      <DataTable rows={rows} rowKey="key" cols={[
        { k: 'n', label: 'Employee', sortVal: x => x.o.name, r: x => <Emp name={x.o.name} sub={`${x.o.dept} · Joined ${fmtD(x.o.doj)}`} /> },
        { k: 't', label: 'Review', sortVal: x => x.r.type, r: x => <span className="pill dark">{x.r.type}-day</span> },
        { k: 'd', label: 'Auto Due (DOJ+days)', sortVal: x => x.r.due, r: x => <span style={{ color: x._st === 'Overdue' ? 'var(--red)' : null, fontWeight: 600 }}>{fmtD(x.r.due)}</span> },
        { k: 'm', label: 'Meeting', nosort: true, r: x => x.r.meeting ? <div><div className="sm sb">{fmtD(x.r.meeting.date)}{x.r.meeting.time ? ` · ${x.r.meeting.time}` : ''}</div><div className="xs mut">{x.r.meeting.mode}{x.r.meeting.link ? ' · link set' : ''}</div></div> : <Pill tone="amber">Not scheduled</Pill> },
        { k: 'rv', label: 'Reviewer', r: x => x.r.reviewer }, { k: '_st', label: 'Status', r: x => <Pill s={x._st} /> },
        { k: 'oc', label: 'Outcome', r: x => x.r.outcome ? <Pill tone={OUTCOMES.find(o => o[0] === x.r.outcome)[1]} dot>{x.r.outcome}</Pill> : '—' },
        { k: 'a', label: 'Actions', nosort: true, stop: true, r: x => x._st === 'Completed' ? <Btn size="xs" icon="eye" onClick={() => setOpen({ id: x.o.id, type: x.r.type })}>View</Btn> : <div className="row" style={{ gap: 5 }}><Btn size="xs" v="primary" icon={x.r.meeting ? 'edit' : 'calendar'} disabled={x.o.doj > TODAY && !x.r.meeting} onClick={() => x.r.meeting ? setOpen({ id: x.o.id, type: x.r.type }) : setSched({ id: x.o.id, type: x.r.type })}>{x.r.meeting ? 'Conduct Review' : 'Schedule'}</Btn><RowMenu items={[{ label: 'Reschedule meeting', icon: 'calendar', onClick: () => setResch(x) }, { label: 'Schedule meeting', icon: 'calendar', onClick: () => setSched({ id: x.o.id, type: x.r.type }) }, { label: 'Remind reviewer', icon: 'send', onClick: () => OB.remind([x.o.id], `${x.r.type}-day review`) }]} /></div> }]} /></div>
    {cur && <ReviewDrawer s={s} o={cur.o} r={cur.r} onClose={() => setOpen(null)} />}
    {resch && <RescheduleModal x={resch} onClose={() => setResch(null)} />}
    {sched && <ScheduleReviewModal s={s} pre={sched} onClose={() => setSched(false)} />}
  </div>;
}
function ScheduleReviewModal({ s, pre, onClose }) {
  const active = s.onb.filter(o => !['Withdrawn', 'Rejected', 'Pending Approval'].includes(o.status));
  const initO = pre && pre.id ? s.onb.find(x => x.id === pre.id) : null;
  const initType = pre && pre.type ? pre.type : null;
  const [f, setF] = useState(() => {
    const o = initO || active[0] || null;
    const type = initType || (o ? ([30, 45, 60, 90, 180].find(t => !(o.reviews || []).some(r => r.type === t)) || 30) : 30);
    return { id: o?.id || '', type, due: o?.doj ? addDays(o.doj, type) : TODAY, reviewer: o?.manager || '', mdate: o?.doj ? addDays(o.doj, type) : TODAY, mtime: '10:00', mode: 'Virtual', platform: (s.settings.training.defaultPlatform) || 'Microsoft Teams', link: '', notes: '' };
  });
  const [e, setE] = useState({});
  const pick = id => { const o = s.onb.find(x => x.id === id); const type = [30, 45, 60, 90, 180].find(t => !(o.reviews || []).some(r => r.type === t)) || 30; setF(p => ({ ...p, id, type, due: o.doj ? addDays(o.doj, type) : p.due, reviewer: o.manager || '', mdate: o.doj ? addDays(o.doj, type) : p.mdate })); setE({}); };
  const setType = t => { const o = s.onb.find(x => x.id === f.id); setF(p => ({ ...p, type: t, due: o && o.doj ? addDays(o.doj, t) : p.due, mdate: o && o.doj ? addDays(o.doj, t) : p.mdate })); setE(p => ({ ...p, type: '' })); };
  const mgrOpts = [...new Set([...(s.sync?.managers || []).map(m => m.name), ...(s.sync?.hrTeam || []).map(h => h.name), ...s.onb.map(o => o.manager)])].filter(Boolean);
  const o = s.onb.find(x => x.id === f.id);
  const save = () => { const er = validate(f, { id: { req: 1, label: 'Employee' }, reviewer: { req: 1, label: 'Reviewer' }, mdate: { req: 1, label: 'Meeting date' }, link: { fn: v => f.mode !== 'In-person' && v && !/^https?:\/\/\S+\.\S+/.test(v) ? 'Enter a valid meeting URL (https://…)' : '' } }); setE(er); if (Object.keys(er).length) return; OB.scheduleReview({ id: f.id, type: f.type, due: f.due, reviewer: f.reviewer, meeting: { date: f.mdate, time: f.mtime, mode: f.mode, platform: f.mode !== 'In-person' ? f.platform : '', link: f.mode !== 'In-person' ? f.link : '', notes: f.notes } }); onClose(); };
  return <Modal title="Schedule Review Session" sub="Per-candidate review meeting with the reporting manager — due date auto-computed from the joining date" icon="calendar" w={700} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" icon="send" onClick={save}>Schedule & Notify</Btn></>}>
    <div className="fgrid f3">
      <Field label="Employee (candidate)" req err={e.id} className="span2"><Sel value={f.id} bad={e.id} onChange={pick} options={active.map(x => ({ value: x.id, label: `${x.name} · joined ${fmtD(x.doj)}` }))} placeholder="Select candidate" /></Field>
      <Field label="Review milestone" req err={e.type} hint="Auto from template offsets"><Sel value={String(f.type)} bad={e.type} onChange={v => setType(+v)} options={['30', '45', '60', '90', '180']} /></Field>
      <Field label="Auto due date (DOJ + days)"><Inp readOnly value={o?.doj ? `${fmtD(addDays(o.doj, f.type))} (${fmtD(o.doj)} + ${f.type}d)` : 'Pick employee first'} /></Field>
      <Field label="Reviewer (reporting manager)" req err={e.reviewer} hint="Auto-assigned, editable"><Sel value={f.reviewer} bad={e.reviewer} onChange={v => setF(p => ({ ...p, reviewer: v }))} options={mgrOpts} placeholder="Select reporting manager" /></Field>
      <Field label="Meeting date" req err={e.mdate} hint="Defaults to the auto due date"><Inp type="date" value={f.mdate} bad={e.mdate} onChange={x => setF(p => ({ ...p, mdate: x.target.value }))} /></Field>
      <Field label="Meeting time" req><Inp type="time" value={f.mtime} onChange={x => setF(p => ({ ...p, mtime: x.target.value }))} /></Field>
      <Field label="Mode"><Seg value={f.mode} onChange={v => setF(p => ({ ...p, mode: v }))} options={[{ value: 'In-person', label: 'In-person', icon: 'map' }, { value: 'Virtual', label: 'Virtual', icon: 'video' }]} /></Field>
      {f.mode !== 'In-person' && <><Field label="Platform"><Sel value={f.platform} onChange={v => setF(p => ({ ...p, platform: v }))} options={s.settings.training.platforms.concat('Other')} /></Field>
        <Field label="Meeting link" err={e.link} className="span2"><Inp value={f.link} bad={e.link} onChange={x => setF(p => ({ ...p, link: x.target.value }))} placeholder="https://teams.microsoft.com/l/…" /></Field></>}
      <Field label="Agenda / notes" className="spanAll"><TA value={f.notes} onChange={x => setF(p => ({ ...p, notes: x.target.value }))} placeholder="What will be covered in this review…" /></Field>
      <div className="note green spanAll"><Icon n="info" s={16} />On schedule, the <b>reporting manager</b> and the <b>employee</b> both receive a notification with the meeting details. Reschedule anytime from the row menu.</div>
    </div>
  </Modal>;
}
function RescheduleModal({ x, onClose }) {
  const m = x.r.meeting || {};
  const [d, setD] = useState(addDays(x.r.meeting?.date || x.r.due, 7)); const [t, setT] = useState(m.time || '10:00'); const [link, setLink] = useState(m.link || ''); const [notify, setNotify] = useState(true); const [err, setErr] = useState('');
  return <Modal title={`Reschedule ${x.r.type}-day review`} sub={`${x.o.name} · reviewer ${x.r.reviewer}`} icon="calendar" w={520} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" onClick={() => { if (d < TODAY) { setErr('Date cannot be in the past'); return; } OB.rescheduleReview(x.o.id, x.r.type, d, { date: d, time: t, link }); if (notify) toast('Manager & employee notified of the new schedule', 'info'); onClose(); }}>Reschedule & Notify</Btn></>}>
    <div className="fgrid">
      <Field label="New meeting date" req err={err}><Inp type="date" value={d} bad={err} onChange={e => { setD(e.target.value); setErr(''); }} /></Field>
      <Field label="New meeting time"><Inp type="time" value={t} onChange={e => setT(e.target.value)} /></Field>
      {x.r.meeting && x.r.meeting.mode !== 'In-person' && <Field label="Updated meeting link"><Inp value={link} onChange={e => setLink(e.target.value)} placeholder="https://…" /></Field>}
      <Field label="Due date note"><Inp readOnly value={`Auto milestone stays DOJ + ${x.r.type}d — only the meeting moves`} /></Field>
      <Check on={notify} onChange={v => setNotify(v)}>Notify reporting manager & employee about the change</Check>
    </div>
  </Modal>;
}
function ReviewDrawer({ s, o, r, onClose }) {
  const ro = r.status === 'Completed';
  const [f, setF] = useState({ ratings: r.ratings || { role: 0, team: 0, goals: 0, learning: 0 }, outcome: r.outcome || '', comments: r.comments || '', actions: r.actions || '', emp: r.emp || '', prob: r.prob || '' }); const [e, setE] = useState({});
  const AREAS = [['role', 'Role clarity & understanding'], ['team', 'Team integration & culture fit'], ['goals', 'Progress on agreed goals'], ['learning', 'Learning & ramp-up speed']];
  const submit = () => { const er = validate(f, { ratings: { fn: v => Object.values(v).some(x => !x) ? 'Rate all 4 areas' : '' }, outcome: { req: 1, label: 'Outcome' }, comments: { req: 1, label: 'Manager comments' }, actions: { fn: (v, o2) => o2.outcome !== 'On Track' && !v ? 'Action plan is required when outcome is not On Track' : '' }, prob: { fn: v => r.type === 90 && !v ? 'Select probation recommendation' : '' } }); setE(er); if (Object.keys(er).length) { toast('Please complete the required fields', 'err'); return; } OB.submitReview(o.id, r.type, f); onClose(); };
  const ts = onbTasks(s, o.id); const ci = s.checkins.filter(c => c.onb === o.id);
  return <Drawer w={900} onClose={onClose} title={`${r.type}-day Review — ${o.name}`} sub={`${o.title}, ${o.dept} · Joined ${fmtD(o.doj)} · Reviewer ${r.reviewer}`} icon="calendar" footer={<><Btn onClick={onClose}>Close</Btn><span className="sp" />{!ro && <><Btn v="ghost" icon="save" onClick={() => toast('Draft saved', 'info')}>Save Draft</Btn><Btn v="primary" icon="send" onClick={submit}>Submit Review</Btn></>}{ro && <Btn icon="download" onClick={() => toast('Review PDF downloaded')}>Download PDF</Btn>}</>}>
    <div className="grid" style={{ gridTemplateColumns: '1fr 280px', alignItems: 'start' }}>
      <div className="col" style={{ gap: 14 }}>
        <div className="card pad"><div className="sect-t">1 · Rate each area {e.ratings && <span style={{ color: 'var(--red)', textTransform: 'none', letterSpacing: 0 }}>— {e.ratings}</span>}</div>
          {AREAS.map(([k, l]) => <div key={k} className="list-row"><span style={{ flex: 1 }} className="sb sm">{l}</span><div className="stars">{[1, 2, 3, 4, 5].map(n => <span key={n} className={f.ratings[k] >= n ? 'on' : ''} onClick={() => !ro && setF({ ...f, ratings: { ...f.ratings, [k]: n } })}>★</span>)}</div><span className="xs mut" style={{ width: 70, textAlign: 'right' }}>{['—', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'][f.ratings[k]]}</span></div>)}</div>
        <div className="card pad"><div className="sect-t">2 · Overall outcome {e.outcome && <span style={{ color: 'var(--red)', textTransform: 'none', letterSpacing: 0 }}>— required</span>}</div>
          <div className="grid g3">{OUTCOMES.map(([l, t, d]) => <div key={l} onClick={() => !ro && setF({ ...f, outcome: l })} className="card" style={{ padding: 12, cursor: ro ? 'default' : 'pointer', borderColor: f.outcome === l ? TONES[t][1] : null, background: f.outcome === l ? TONES[t][0] : '#fff' }}><div className="b" style={{ color: TONES[t][1] }}>{l}</div><div className="xs mut mt8">{d}</div></div>)}</div></div>
        <div className="card pad"><div className="sect-t">3 · Comments & action plan</div>
          <Field label="Manager comments" req err={e.comments}><TA disabled={ro} value={f.comments} onChange={x => setF({ ...f, comments: x.target.value })} placeholder="Strengths, observations, concerns…" /></Field>
          <Field label="Action plan / support needed" req={f.outcome && f.outcome !== 'On Track'} err={e.actions} className="mt12"><TA disabled={ro} value={f.actions} onChange={x => setF({ ...f, actions: x.target.value })} placeholder="e.g. Pair with senior AE for 2 weeks" /></Field>
          {r.type === 90 && <Field label="Probation recommendation" req err={e.prob} className="mt12"><Seg value={f.prob} onChange={v => !ro && setF({ ...f, prob: v })} options={['Confirm', 'Extend probation', 'Not confirm']} /></Field>}</div>
        <div className="card pad"><div className="sect-t">Joiner's self-feedback (from portal)</div>{r.emp || f.emp ? <div className="sm" style={{ background: '#f4f7f9', padding: 12, borderRadius: 10 }}>“{r.emp || f.emp}”</div> : <div className="sm mut">Not submitted yet. <a onClick={() => OB.remind([o.id], `${r.type}-day self-feedback`)}>Send reminder</a></div>}</div>
      </div>
      <div className="col" style={{ gap: 12 }}>
        <div className="card pad"><b>Context</b><dl className="kv" style={{ gridTemplateColumns: '1fr auto', margin: '10px 0 0' }}><dt>Tasks done</dt><dd>{ts.filter(t => t.status === 'Completed').length}/{ts.length}</dd><dt>Induction</dt><dd>{moduleDone(s, o, 'induction') ? 'Done' : 'Pending'}</dd><dt>Policies</dt><dd>{moduleDone(s, o, 'policy') ? 'Done' : 'Pending'}</dd><dt>Buddy</dt><dd>{o.buddy || '—'}</dd></dl></div>
        <div className="card pad"><b>Previous reviews</b>{o.reviews.filter(x => x.type < r.type).map(x => <div key={x.type} className="list-row sm"><span style={{ flex: 1 }}>{x.type}-day</span>{x.outcome ? <Pill tone={OUTCOMES.find(y => y[0] === x.outcome)[1]}>{x.outcome}</Pill> : <Pill s={x.status} />}</div>)}{!o.reviews.some(x => x.type < r.type) && <div className="xs mut mt8">This is the first review.</div>}</div>
        <div className="card pad"><b>Recent check-ins</b>{ci.slice(0, 3).map(c => <div key={c.id} className="mt8 xs"><b>{fmtDS(c.date)} · {c.by}</b><div className="mut">{c.notes}</div></div>)}{!ci.length && <div className="xs mut mt8">None logged.</div>}</div>
      </div>
    </div>
  </Drawer>;
}

export { BuddyPage, ReviewsPage, OUTCOMES };
