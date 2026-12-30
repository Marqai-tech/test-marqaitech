'use client';

/* Ported 1:1 from the approved Genspark prototype — do not hand-edit formatting. */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState, useEffect, Fragment } from 'react';
import { TODAY, diffDays, fmtD, fmtDS, PHASES, OWNER_ROLES, CATS, MODULE_KEYS, PEOPLE, BGV_CHECKS, isOverdue, docStatus, OB, ME } from './ob-store';
import { Icon, IconCircle, Avatar, Emp, Btn, Pill, Field, Inp, Sel, TA, Toggle, Check, Seg, ChipSel, Tabs, FSel, SearchBox, Menu, RowMenu, Modal, Drawer, Confirm, toast, DataTable, PageHead, Kpi2, HowTo, Empty, Stepper, ExportBtn, validate } from './ob-ui';
import SignaturePad from '@/components/signature/SignaturePad';
import { TaskModal } from './ob-pages1';

/* ===== Documents & BGV · Task Management · Assets & IT ===== */
const activeOnb = s => s.onb.filter(o => !['Completed', 'Withdrawn', 'Rejected'].includes(o.status));
const onbName = (s, id) => (s.onb.find(o => o.id === id) || {}).name || id;

/* ---------------- DOCUMENTS & BGV ---------------- */
function BgvPage({ s, nav, params }) {
  const [tab, setTab] = useState('docs'); const [q, setQ] = useState(''); const [fs, setFs] = useState('');
  const [sel, setSel] = useState(params.id || null); const [init, setInit] = useState(null); const [dlg, setDlg] = useState(null);
  useEffect(() => { if (params.id) setSel(params.id); }, [params.id]);
  const A = activeOnb(s).filter(o => (o.name + o.id).toLowerCase().includes(q.toLowerCase()));
  const docRows = A.map(o => ({ ...o, _ds: docStatus(o), _sub: o.docs.filter(d => d.status === 'Submitted').length, _ver: o.docs.filter(d => d.status === 'Verified').length })).filter(o => !fs || o._ds === fs);
  const bgvRows = A.filter(o => !fs || o.bgv.status === fs);
  const cur = s.onb.find(o => o.id === sel);
  return <div>
    <PageHead crumbs={['Documents & BGV']} icon="shieldCheck" title="Documents & Background Verification" sub="Collect joining documents, verify them, and run background checks before Day 1" right={<ExportBtn rows={bgvRows} name="BGV Status" cols={[{ k: 'id', label: 'Onboarding ID' }, { k: 'name', label: 'Name' }, { k: 'dept', label: 'Department' }, { k: 'doj', label: 'DOJ', x: r => fmtD(r.doj) }, { k: 'v', label: 'Vendor', x: r => r.bgv.vendor }, { k: 'c', label: 'Case ID', x: r => r.bgv.caseId }, { k: 's', label: 'BGV Status', x: r => r.bgv.status }, { k: 'd', label: 'Document Status', x: r => docStatus(r) }]} size="" />} />
    <HowTo storageKey="bgv" title="Documents & BGV workflow" steps={[{ t: 'Joiner uploads', d: 'Via joiner portal (mandatory list from template)', who: 'New Joiner' }, { t: 'HR verifies', d: 'Verify or reject each document with a reason', who: 'HR' }, { t: 'Initiate BGV', d: 'Select vendor & checks; consent link goes to joiner', who: 'HR' }, { t: 'Vendor updates checks', d: 'Each check: Verified / Discrepancy / Insufficient', who: 'BGV Vendor' }, { t: 'Final verdict', d: 'Clear → task auto-completes. Discrepancy → HR decides', who: 'HR Manager' }]} />
    <div className="grid g4 mb16">
      <Kpi2 icon="file" tone="amber" l="Documents Pending" v={activeOnb(s).filter(o => docStatus(o) === 'Pending').length} onClick={() => { setTab('docs'); setFs('Pending'); }} />
      <Kpi2 icon="eye" tone="blue" l="Awaiting HR Verification" v={activeOnb(s).filter(o => o.docs.some(d => d.status === 'Submitted')).length} onClick={() => { setTab('docs'); setFs('Submitted'); }} />
      <Kpi2 icon="shield" tone="purple" l="BGV In Progress" v={activeOnb(s).filter(o => o.bgv.status === 'In Progress').length} onClick={() => { setTab('bgv'); setFs('In Progress'); }} />
      <Kpi2 icon="alert" tone="red" l="BGV Discrepancies" v={activeOnb(s).filter(o => o.bgv.status === 'Discrepancy').length} onClick={() => { setTab('bgv'); setFs('Discrepancy'); }} />
    </div>
    <Tabs value={tab} onChange={t => { setTab(t); setFs(''); }} tabs={[{ id: 'docs', label: 'Document Collection', icon: 'file' }, { id: 'bgv', label: 'Background Verification', icon: 'shieldCheck' }]} />
    <div className="card">
      <div className="row" style={{ padding: 12, gap: 10 }}><SearchBox value={q} onChange={setQ} placeholder="Search joiner…" />
        <FSel icon="flag" label="Status" value={fs} onChange={setFs} options={tab === 'docs' ? ['Pending', 'Submitted', 'Rejected', 'Verified'] : ['Not Started', 'In Progress', 'Discrepancy', 'Clear', 'Insufficient Info']} />
        <span className="sp" />{tab === 'docs' && <Btn size="sm" icon="send" onClick={() => OB.remind(docRows.filter(o => o._ds === 'Pending').map(o => o.id), 'pending documents')}>Remind all pending</Btn>}</div>
      {tab === 'docs' ? <DataTable rows={docRows} onRow={o => setSel(o.id)} cols={[
        { k: 'name', label: 'Joiner', r: o => <Emp name={o.name} sub={o.id} /> }, { k: 'dept', label: 'Department' }, { k: 'doj', label: 'DOJ', r: o => fmtD(o.doj) },
        { k: 'cnt', label: 'Documents', nosort: true, r: o => <div style={{ width: 160 }}><div className="xs mut">{o._ver} verified · {o._sub} to review · {o.docs.length} total</div><div className="pbar mt8"><i style={{ width: o._ver / o.docs.length * 100 + '%', background: '#15965f' }} /></div></div> },
        { k: '_ds', label: 'Status', r: o => <Pill s={o._ds} /> },
        { k: 'a', label: 'Action', nosort: true, stop: true, r: o => <Btn size="xs" v={o._sub ? 'primary' : 'secondary'} icon={o._sub ? 'eye' : 'file'} onClick={() => setSel(o.id)}>{o._sub ? `Review ${o._sub}` : 'Open'}</Btn> }]} />
        : <DataTable rows={bgvRows} onRow={o => setSel(o.id)} cols={[
          { k: 'name', label: 'Joiner', r: o => <Emp name={o.name} sub={o.id} /> }, { k: 'doj', label: 'DOJ', r: o => fmtD(o.doj) },
          { k: 'v', label: 'Vendor / Case', r: o => o.bgv.caseId ? <div><div className="sb">{o.bgv.vendor}</div><div className="xs mut">{o.bgv.caseId}</div></div> : '—' },
          { k: 'ch', label: 'Checks', nosort: true, r: o => <div className="row" style={{ gap: 3 }}>{o.bgv.checks.map(c => <span key={c.name} title={`${c.name}: ${c.status}`} style={{ width: 22, height: 8, borderRadius: 3, background: { Verified: '#15965f', 'In Progress': '#2f6bd8', Discrepancy: '#cf3434', 'Insufficient Info': '#f0a020' }[c.status] || '#dde4ea' }} />)}</div> },
          { k: 'init', label: 'Initiated', r: o => o.bgv.initiated ? fmtD(o.bgv.initiated) : '—' },
          { k: 'tat', label: 'TAT', r: o => o.bgv.initiated && o.bgv.status !== 'Clear' ? (() => { const d = diffDays(TODAY, o.bgv.initiated); return <span style={{ color: d > s.settings.bgv.tat ? 'var(--red)' : null, fontWeight: 600 }}>Day {d}/{s.settings.bgv.tat}</span>; })() : '—' },
          { k: 's', label: 'Status', r: o => <Pill s={o.bgv.status} /> },
          { k: 'a', label: 'Action', nosort: true, stop: true, r: o => o.bgv.status === 'Not Started' ? <Btn size="xs" v="primary" icon="play" onClick={() => setInit(o)}>Initiate BGV</Btn> : <Btn size="xs" icon="eye" onClick={() => setSel(o.id)}>View Case</Btn> }]} />}
    </div>
    {cur && <Drawer w={820} onClose={() => setSel(null)} title={cur.name} sub={`${cur.id} · ${cur.title}, ${cur.dept} · Joins ${fmtD(cur.doj)}`} icon="shieldCheck"
      footer={<><Btn onClick={() => window.openProfile(cur.id)} icon="user">Open full profile</Btn><span className="sp" /><Btn onClick={() => setSel(null)}>Close</Btn></>}>
      <div className="card mb16"><div className="ch">Joining Documents<span className="ca row">{cur.docs.some(d => d.status === 'Submitted') && <Btn size="xs" v="primary" icon="check" onClick={() => OB.verifyAllDocs(cur.id)}>Verify all submitted</Btn>}<Btn size="xs" icon="send" onClick={() => OB.remind([cur.id], 'pending documents')}>Remind joiner</Btn></span></div>
        <table className="t"><thead><tr><th>Document</th><th>Type</th><th>Uploaded</th><th>Status</th><th style={{ width: 210 }}>Action</th></tr></thead><tbody>
          {cur.docs.map(d => <tr key={d.name}><td><div className="sb">{d.name}</div>{d.reason && <div className="xs" style={{ color: 'var(--red)' }}>{d.reason}</div>}</td><td>{d.mand ? <Pill tone="red">Mandatory</Pill> : <Pill tone="gray">Optional</Pill>}</td><td className="sm">{d.on && d.status !== 'Pending' ? fmtD(d.on) : '—'}</td><td><Pill s={d.status} /></td>
            <td><div className="row" style={{ gap: 5 }}>{d.status !== 'Pending' && <Btn size="xs" icon="eye" onClick={() => setDlg({ t: 'preview', d })}>View</Btn>}
              {d.status === 'Submitted' && <><Btn size="xs" v="primary" icon="check" onClick={() => OB.setDoc(cur.id, d.name, 'Verified')}>Verify</Btn><Btn size="xs" v="danger" icon="x" onClick={() => setDlg({ t: 'rej', d })}>Reject</Btn></>}
              {(d.status === 'Pending' || d.status === 'Rejected') && <Btn size="xs" icon="upload" onClick={() => OB.uploadDoc(cur.id, d.name, d.name + '.pdf')}>Upload on behalf</Btn>}</div></td></tr>)}
        </tbody></table></div>
      <div className="card"><div className="ch">Background Verification<span className="ca"><Pill s={cur.bgv.status} /></span></div>
        <div className="cb">{cur.bgv.status === 'Not Started' ? <Empty icon="shield" title="BGV not initiated" sub="Select a vendor and checks to start." action={<Btn v="primary" icon="play" onClick={() => setInit(cur)}>Initiate BGV</Btn>} /> : <>
          <div className="grid g4 mb16" style={{ gap: 10 }}>{[['Vendor', cur.bgv.vendor], ['Case ID', cur.bgv.caseId], ['Initiated', fmtD(cur.bgv.initiated)], ['Closed', cur.bgv.closed ? fmtD(cur.bgv.closed) : '—']].map(([k, v]) => <div key={k}><div className="xs mut">{k}</div><div className="sb">{v}</div></div>)}</div>
          <table className="t"><thead><tr><th>Check</th><th>Status</th><th>Remarks</th><th>Update</th></tr></thead><tbody>
            {cur.bgv.checks.map((c, i) => <tr key={c.name}><td className="sb">{c.name}</td><td><Pill s={c.status} /></td><td className="sm" style={{ color: c.status === 'Discrepancy' ? 'var(--red)' : null }}>{c.remarks || '—'}</td>
              <td>{cur.bgv.status !== 'Clear' && <Menu items={[{ label: 'Mark Verified', icon: 'checkCircle', onClick: () => OB.setCheck(cur.id, i, 'Verified') }, { label: 'Insufficient Info', icon: 'info', onClick: () => setDlg({ t: 'check', i, st: 'Insufficient Info' }) }, { label: 'Report Discrepancy', icon: 'alert', danger: true, onClick: () => setDlg({ t: 'check', i, st: 'Discrepancy' }) }]} trigger={<Btn size="xs" iconR="chevDown">Update</Btn>} />}</td></tr>)}
          </tbody></table>
          {cur.bgv.status === 'Discrepancy' && <div className="note red mt12"><Icon n="alert" s={16} /><div style={{ flex: 1 }}>A discrepancy needs an HR decision. You can clear it after clarification with the joiner, or stop onboarding.</div><Btn size="xs" v="primary" onClick={() => setDlg({ t: 'close', st: 'Clear' })}>Clear after clarification</Btn><Btn size="xs" v="danger" onClick={() => setDlg({ t: 'close', st: 'Failed' })}>Mark Failed</Btn></div>}
          {cur.bgv.report && <div className="row mt12"><Btn size="sm" icon="download" onClick={() => toast('BGV report downloaded')}>Download BGV report</Btn></div>}</>}
        </div></div>
    </Drawer>}
    {init && <InitBgvModal s={s} o={init} onClose={() => setInit(null)} />}
    {dlg?.t === 'rej' && <Confirm title={`Reject “${dlg.d.name}”`} danger withReason reasonLabel="Reason shown to joiner" msg="The joiner will be asked to re-upload." okLabel="Reject" onClose={() => setDlg(null)} onOk={r => OB.setDoc(cur.id, dlg.d.name, 'Rejected', r)} />}
    {dlg?.t === 'check' && <Confirm title={`${dlg.st} — ${cur.bgv.checks[dlg.i].name}`} danger={dlg.st === 'Discrepancy'} withReason reasonLabel="Remarks" msg="Describe what the vendor found." okLabel="Save" onClose={() => setDlg(null)} onOk={r => OB.setCheck(cur.id, dlg.i, dlg.st, r)} />}
    {dlg?.t === 'close' && <Confirm title={dlg.st === 'Clear' ? 'Close BGV as Clear' : 'Mark BGV as Failed'} danger={dlg.st !== 'Clear'} withReason reasonLabel="HR decision note" msg={dlg.st === 'Clear' ? 'All checks will be marked Verified.' : 'You should then withdraw the onboarding from the Onboarding List.'} okLabel="Confirm" onClose={() => setDlg(null)} onOk={r => OB.closeBgv(cur.id, dlg.st, r)} />}
    {dlg?.t === 'preview' && <Modal title={dlg.d.name} icon="file" w={560} onClose={() => setDlg(null)} footer={<Btn onClick={() => setDlg(null)}>Close</Btn>}><div style={{ height: 300, borderRadius: 10, background: 'repeating-linear-gradient(45deg,#f3f6f8,#f3f6f8 10px,#eef2f5 10px,#eef2f5 20px)', display: 'grid', placeItems: 'center', color: 'var(--mut)' }}><div style={{ textAlign: 'center' }}><Icon n="file" s={40} w={1.4} /><div className="sb mt8">{dlg.d.name}.pdf</div><div className="xs">Document preview</div></div></div></Modal>}
  </div>;
}
function InitBgvModal({ s, o, onClose }) {
  const tpl = s.templates.find(t => t.id === o.tpl);
  const [f, setF] = useState({ vendor: s.settings.bgv.defaultVendor, checks: tpl?.bgvPkg || BGV_CHECKS.slice(0, 4), consent: true, tat: s.settings.bgv.tat }); const [e, setE] = useState({});
  return <Modal title="Initiate Background Verification" sub={`${o.name} · ${o.id}`} icon="shieldCheck" w={560} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" icon="send" onClick={() => { const er = validate(f, { vendor: { req: 1, label: 'Vendor' }, checks: { req: 1, label: 'At least one check' } }); setE(er); if (Object.keys(er).length) return; OB.initiateBgv(o.id, f); onClose(); }}>Initiate & Send Consent</Btn></>}>
    <div className="fgrid"><Field label="BGV Vendor" req err={e.vendor}><Sel value={f.vendor} onChange={v => setF({ ...f, vendor: v })} options={s.settings.bgv.vendors} /></Field>
      <Field label="Checks (pre-filled from template package)" req err={e.checks}><ChipSel value={f.checks} options={BGV_CHECKS} onChange={v => setF({ ...f, checks: v })} /></Field>
      <Field label="Expected TAT (days)"><Inp type="number" value={f.tat} onChange={x => setF({ ...f, tat: x.target.value })} /></Field>
      <Check on={f.consent} onChange={v => setF({ ...f, consent: v })}>Send digital consent form to joiner (required by DPDP Act)</Check></div>
  </Modal>;
}

/* ---------------- TASK MANAGEMENT ---------------- */
function TasksPage({ s, nav, params }) {
  const [tab, setTab] = useState(params.tab || 'all'); const [view, setView] = useState('board');
  const [f, setF] = useState({ q: '', owner: '', cat: '', phase: '', onb: '' }); const [add, setAdd] = useState(false); const [open, setOpen] = useState(null); const [dlg, setDlg] = useState(null);
  useEffect(() => { if (params.tab) setTab(params.tab); }, [params.tab]);
  const A = activeOnb(s).map(o => o.id).concat(s.onb.filter(o => o.status === 'Completed').map(o => o.id));
  let rows = s.tasks.filter(t => activeOnb(s).find(o => o.id === t.onb)).map(t => ({ ...t, _name: onbName(s, t.onb), _st: isOverdue(t) ? 'Overdue' : t.status }));
  const counts = { all: rows.length, mine: rows.filter(t => t.assignee === ME && t._st !== 'Completed').length, approvals: rows.filter(t => t.status === 'Pending Approval').length, overdue: rows.filter(t => t._st === 'Overdue').length };
  if (tab === 'mine') rows = rows.filter(t => t.assignee === ME && t._st !== 'Completed');
  if (tab === 'approvals') rows = rows.filter(t => t.status === 'Pending Approval');
  if (tab === 'overdue') rows = rows.filter(t => t._st === 'Overdue');
  rows = rows.filter(t => (t.title + t._name + t.assignee).toLowerCase().includes(f.q.toLowerCase()) && (!f.owner || t.owner === f.owner) && (!f.cat || t.cat === f.cat) && (!f.phase || t.phase === f.phase) && (!f.onb || t._name === f.onb));
  const pendOnb = s.onb.filter(o => o.status === 'Pending Approval'); const hrRev = s.onb.filter(o => o.status === 'HR Review');
  const COLS = [['Not Started', 'gray'], ['In Progress', 'blue'], ['Pending Approval', 'amber'], ['Overdue', 'red'], ['Completed', 'green']];
  const colOf = t => t._st === 'Returned' ? 'In Progress' : t._st === 'Skipped' ? 'Completed' : t._st;
  const exportCols = [{ k: 'id', label: 'Task ID' }, { k: '_name', label: 'Joiner' }, { k: 'title', label: 'Task' }, { k: 'cat', label: 'Category' }, { k: 'phase', label: 'Phase' }, { k: 'owner', label: 'Owner Role' }, { k: 'assignee', label: 'Assignee' }, { k: 'due', label: 'Due Date', x: r => fmtD(r.due) }, { k: '_st', label: 'Status' }];
  const cur = open && s.tasks.find(t => t.id === open);
  return <div>
    <PageHead crumbs={['Task Management']} icon="clipboard" title="Task Management" sub="The single to-do list for everyone involved in onboarding — HR, IT, Managers, Buddies, Payroll and the joiner" right={<><ExportBtn rows={rows} cols={exportCols} name="Onboarding Tasks" size="" /><Btn v="primary" icon="plus" onClick={() => setAdd(true)}>Add Task</Btn></>} />
    <div className="card pad mb16" style={{ background: 'linear-gradient(100deg,#f3faf7,#f5f8fd)' }}>
      <div className="row" style={{ alignItems: 'flex-start', gap: 18 }}>
        <IconCircle n="help" tone="blue" s={46} />
        <div style={{ flex: 1 }}><div className="b" style={{ fontSize: 14 }}>What is this screen for?</div>
          <div className="sm mt8" style={{ color: 'var(--ink2)', lineHeight: 1.6 }}>When onboarding starts, the <b>template</b> creates a list of tasks (e.g. “Allocate laptop”, “Share 30-60-90 plan”) and routes each one to the right person by role. This screen is where those people <b>see, work on, and close</b> their tasks — and where HR <b>monitors and approves</b>. Tasks linked to another screen (BGV, Assets, Payroll, Policies, Induction, Reviews) <b>complete automatically</b> when that work is done there, so nobody updates things twice.</div></div>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(4,auto)', gap: 8 }}>{[['Not Started', 'gray'], ['In Progress', 'blue'], ['Pending Approval', 'amber'], ['Completed', 'green']].map(([l, t], i) => <Fragment key={l}><Pill tone={t}>{l}</Pill></Fragment>)}</div>
      </div>
      <div className="row mt12 xs" style={{ gap: 18, color: 'var(--ink2)' }}><span className="row" style={{ gap: 5 }}><Icon n="zap" s={13} c="#15965f" /><b>Auto</b> = completes from linked module</span><span className="row" style={{ gap: 5 }}><Icon n="hand" s={13} c="#2f6bd8" /><b>Manual</b> = owner marks done</span><span className="row" style={{ gap: 5 }}><Icon n="checkCircle" s={13} c="#d98200" /><b>Approval</b> = reviewer confirms after submission</span><span className="row" style={{ gap: 5 }}><Icon n="alert" s={13} c="#cf3434" />Overdue tasks trigger reminders, then escalate after {s.settings.notif.escalateAfter} days</span></div>
    </div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'all', label: 'All Tasks', icon: 'list', count: counts.all }, { id: 'mine', label: 'My Tasks', icon: 'user', count: counts.mine }, { id: 'approvals', label: 'Approvals', icon: 'checkCircle', count: counts.approvals + pendOnb.length + hrRev.length }, { id: 'overdue', label: 'Overdue', icon: 'alert', count: counts.overdue }]} />
    {tab === 'approvals' && (pendOnb.length + hrRev.length > 0) && <div className="card mb16"><div className="ch"><Icon n="rocket" s={16} c="#15965f" />Onboarding-level approvals</div>
      {pendOnb.map(o => <div key={o.id} className="row" style={{ padding: '10px 16px', borderBottom: '1px solid var(--bd2)' }}><Emp name={o.name} sub={o.id} /><Pill tone="amber">Start approval</Pill><span className="sm mut">{o.tplName} · DOJ {fmtD(o.doj)}</span><span className="sp" /><Btn size="xs" icon="eye" onClick={() => window.openProfile(o.id)}>Review</Btn><Btn size="xs" v="primary" icon="check" onClick={() => OB.approveStart(o.id)}>Approve</Btn></div>)}
      {hrRev.map(o => <div key={o.id} className="row" style={{ padding: '10px 16px', borderBottom: '1px solid var(--bd2)' }}><Emp name={o.name} sub={o.id} /><Pill tone="purple">HR completion review</Pill><span className="sp" /><Btn size="xs" icon="eye" onClick={() => window.openProfile(o.id)}>Review</Btn><Btn size="xs" v="primary" icon="checkCircle" onClick={() => OB.hrClose(o.id, true)}>Approve & Complete</Btn></div>)}</div>}
    <div className="filterbar">
      <SearchBox value={f.q} onChange={v => setF({ ...f, q: v })} placeholder="Search task, joiner or assignee…" style={{ flex: 1 }} />
      <FSel icon="user" label="Joiner" value={f.onb} options={activeOnb(s).map(o => o.name)} onChange={v => setF({ ...f, onb: v })} />
      <FSel icon="users" label="Owner Role" value={f.owner} options={OWNER_ROLES} onChange={v => setF({ ...f, owner: v })} />
      <FSel icon="layers" label="Category" value={f.cat} options={CATS} onChange={v => setF({ ...f, cat: v })} />
      <FSel icon="calendar" label="Phase" value={f.phase} options={PHASES} onChange={v => setF({ ...f, phase: v })} />
      <Seg value={view} onChange={setView} options={[{ value: 'board', label: 'Board', icon: 'kanban' }, { value: 'table', label: 'List', icon: 'list' }]} />
    </div>
    {view === 'board' ? <div className="kan">{COLS.map(([c, tone]) => { const items = rows.filter(t => colOf(t) === c); return <div key={c} className="kcol"><div className="kh"><Pill tone={tone} dot>{c}</Pill><span className="sp" /><span className="xs mut sb">{items.length}</span></div>
      <div style={{ maxHeight: 560, overflow: 'auto' }}>{items.slice(0, 30).map(t => <div key={t.id} className="kcard" onClick={() => setOpen(t.id)}>
        <div className="row xs" style={{ gap: 5 }}><span className="tag">{t.cat}</span>{t.key ? <span title="Auto-completes from linked module" style={{ color: 'var(--g)' }}><Icon n="zap" s={12} /></span> : t.approval ? <span style={{ color: 'var(--amb)' }}><Icon n="checkCircle" s={12} /></span> : null}<span className="sp" /><span className="mut">{t.id}</span></div>
        <div className="sb mt8" style={{ fontSize: 12.5, lineHeight: 1.35 }}>{t.title}</div>
        <div className="xs mut mt8">{t._name}</div>
        <div className="row mt8 xs"><Avatar name={t.assignee} s={20} /><span className="mut" style={{ flex: 1, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{t.assignee}</span><span style={{ color: t._st === 'Overdue' ? 'var(--red)' : 'var(--mut)', fontWeight: 600 }}>{fmtDS(t.due)}</span></div>
        {t.status === 'Pending Approval' && <div className="row mt8" style={{ gap: 5 }} onClick={e => e.stopPropagation()}><Btn size="xs" v="primary" icon="check" onClick={() => OB.taskAct(t.id, 'approve')}>Approve</Btn><Btn size="xs" v="danger" onClick={() => setDlg({ t, a: 'return' })}>Return</Btn></div>}
      </div>)}{items.length > 30 && <div className="xs mut" style={{ textAlign: 'center', padding: 6 }}>+{items.length - 30} more — switch to List view</div>}{!items.length && <div className="xs mut" style={{ textAlign: 'center', padding: 20 }}>No tasks</div>}</div></div>; })}</div>
      : <div className="card"><DataTable rows={rows} pageSize={12} onRow={t => setOpen(t.id)} cols={[
        { k: 'title', label: 'Task', r: t => <div><div className="sb row" style={{ gap: 5 }}>{t.key && <Icon n="zap" s={12} c="#15965f" />}{t.title}</div><div className="xs mut">{t.id} · {t.cat}</div></div> },
        { k: '_name', label: 'Joiner' }, { k: 'phase', label: 'Phase', r: t => <span className="tag">{t.phase}</span> },
        { k: 'assignee', label: 'Assignee', r: t => <div><div>{t.assignee}</div><div className="xs mut">{t.owner}</div></div> },
        { k: 'due', label: 'Due', r: t => <span style={{ color: t._st === 'Overdue' ? 'var(--red)' : null, fontWeight: 600 }}>{fmtD(t.due)}</span> },
        { k: '_st', label: 'Status', r: t => <Pill s={t._st} /> },
        { k: 'a', label: 'Action', nosort: true, stop: true, r: t => <TaskQuick t={t} nav={nav} onRet={() => setDlg({ t, a: 'return' })} /> }]} /></div>}
    {cur && <TaskDrawer s={s} t={cur} nav={nav} onClose={() => setOpen(null)} />}
    {add && <TaskModal s={s} onClose={() => setAdd(false)} />}
    {dlg?.a === 'return' && <Confirm title="Return task to owner" danger withReason reasonLabel="What needs to be fixed?" msg={`“${dlg.t.title}” will go back to ${dlg.t.assignee}.`} okLabel="Return" onClose={() => setDlg(null)} onOk={r => OB.taskAct(dlg.t.id, 'return', r)} />}
  </div>;
}
function TaskQuick({ t, nav, onRet }) {
  if (t.key && t.status !== 'Completed') return <button className="lnk" onClick={() => nav(MODULE_KEYS[t.key].page)}>Go to {MODULE_KEYS[t.key].mod} <Icon n="arrowRight" s={11} /></button>;
  if (t.status === 'Pending Approval') return <div className="row" style={{ gap: 5 }}><Btn size="xs" v="primary" onClick={() => OB.taskAct(t.id, 'approve')}>Approve</Btn><Btn size="xs" v="danger" onClick={onRet}>Return</Btn></div>;
  if (t.status === 'Not Started') return <Btn size="xs" icon="play" onClick={() => OB.taskAct(t.id, 'start')}>Start</Btn>;
  if (['In Progress', 'Returned'].includes(t.status)) return <Btn size="xs" v="primary" icon="check" onClick={() => OB.taskAct(t.id, 'submit')}>{t.approval ? 'Submit' : 'Complete'}</Btn>;
  return <span className="xs mut">{t.done ? 'Done ' + fmtDS(t.done) : ''}</span>;
}
function TaskDrawer({ s, t, nav, onClose }) {
  const [c, setC] = useState(''); const [edit, setEdit] = useState(false); const [ret, setRet] = useState(false);
  const o = s.onb.find(x => x.id === t.onb); const st = isOverdue(t) ? 'Overdue' : t.status;
  const flow = t.approval ? ['Not Started', 'In Progress', 'Pending Approval', 'Completed'] : ['Not Started', 'In Progress', 'Completed'];
  const idx = Math.max(0, flow.indexOf(t.status === 'Returned' ? 'In Progress' : t.status));
  return <Drawer w={620} onClose={onClose} title={t.title} sub={`${t.id} · ${o.name} (${o.id})`} icon="clipboard"
    footer={<>{!t.key && !['Completed', 'Skipped'].includes(t.status) && <Btn v="ghost" onClick={() => OB.taskAct(t.id, 'skip', 'Not applicable')}>Mark N/A</Btn>}<Btn icon="edit" onClick={() => setEdit(true)}>Edit</Btn><span className="sp" />
      {t.key && t.status !== 'Completed' ? <Btn v="primary" iconR="arrowRight" onClick={() => nav(MODULE_KEYS[t.key].page)}>Open {MODULE_KEYS[t.key].mod}</Btn> :
        t.status === 'Not Started' ? <Btn v="primary" icon="play" onClick={() => OB.taskAct(t.id, 'start')}>Start Task</Btn> :
          ['In Progress', 'Returned'].includes(t.status) ? <Btn v="primary" icon="check" onClick={() => OB.taskAct(t.id, 'submit', c || undefined)}>{t.approval ? 'Submit for Approval' : 'Mark Complete'}</Btn> :
            t.status === 'Pending Approval' ? <><Btn v="danger" onClick={() => setRet(true)}>Return</Btn><Btn v="primary" icon="check" onClick={() => OB.taskAct(t.id, 'approve')}>Approve</Btn></> :
              <Btn icon="refresh" onClick={() => OB.taskAct(t.id, 'reopen')}>Reopen</Btn>}</>}>
    <div className="card pad mb12"><Stepper steps={flow} cur={t.status === 'Completed' ? flow.length : idx} /></div>
    {t.key && <div className="note green mb12"><Icon n="zap" s={16} /><div><b>Auto-linked task.</b> Completes automatically when: {MODULE_KEYS[t.key].label}. Do the work in <a onClick={() => nav(MODULE_KEYS[t.key].page)}>{MODULE_KEYS[t.key].mod}</a>.</div></div>}
    {t.status === 'Returned' && <div className="note amber mb12"><Icon n="arrowLeft" s={16} />Returned by approver — see comments below.</div>}
    <div className="card pad mb12"><dl className="kv" style={{ margin: 0 }}><dt>Status</dt><dd><Pill s={st} /></dd><dt>Category / Phase</dt><dd>{t.cat} · {t.phase}</dd><dt>Owner role</dt><dd>{t.owner}</dd><dt>Assignee</dt><dd>{t.assignee}</dd><dt>Due date</dt><dd style={{ color: st === 'Overdue' ? 'var(--red)' : null }}>{fmtD(t.due)}{st === 'Overdue' && ` (${diffDays(TODAY, t.due)} days late)`}</dd><dt>Mandatory</dt><dd>{t.mandatory ? 'Yes — blocks completion' : 'No'}</dd><dt>Approval</dt><dd>{t.approval ? 'Required by ' + t.approver : 'Not required'}</dd>{t.done && <><dt>Completed on</dt><dd>{fmtD(t.done)}</dd></>}{t.desc && <><dt>Instructions</dt><dd style={{ fontWeight: 400 }}>{t.desc}</dd></>}</dl></div>
    <div className="card pad"><b>Comments & Attachments</b>
      {t.comments.map((x, i) => <div key={i} className="row mt12" style={{ alignItems: 'flex-start' }}><Avatar name={x.by} s={28} /><div style={{ background: '#f4f7f9', borderRadius: 10, padding: '8px 11px', flex: 1 }}><div className="xs mut"><b style={{ color: 'var(--ink)' }}>{x.by}</b> · {x.ts}</div><div className="sm mt8" style={{ marginTop: 3 }}>{x.text}</div></div></div>)}
      {!t.comments.length && <div className="sm mut mt8">No comments yet.</div>}
      <div className="row mt12"><Inp value={c} onChange={e => setC(e.target.value)} placeholder="Write a comment or update…" onKeyDown={e => { if (e.key === 'Enter' && c.trim()) { OB.comment(t.id, c); setC(''); } }} /><Btn icon="upload" onClick={() => toast('Attachment added', 'info')} /><Btn v="primary" icon="send" disabled={!c.trim()} onClick={() => { OB.comment(t.id, c); setC(''); }}>Post</Btn></div></div>
    {edit && <TaskModal s={s} edit={t} onClose={() => setEdit(false)} />}
    {ret && <Confirm title="Return task" danger withReason reasonLabel="What needs to be fixed?" msg="The owner will be notified." okLabel="Return" onClose={() => setRet(false)} onOk={r => OB.taskAct(t.id, 'return', r)} />}
  </Drawer>;
}

/* ---------------- ASSETS & IT ---------------- */
function AssetsPage({ s, nav, params }) {
  const [tab, setTab] = useState(params.tab || 'overview');
  /* Status filter preset for the IT Provisioning tab — set when the HR user
     clicks the "IT Requests Open" KPI so the KPI number and the rows the
     table shows always agree (Open = Requested + In Progress). */
  const [itFs, setItFs] = useState('');
  useEffect(() => { if (params.tab) setTab(params.tab); }, [params.tab]);
  const alloc = s.assets.filter(a => a.status === 'Allocated');
  const ackRate = alloc.length ? Math.round(alloc.filter(a => a.ack === 'Acknowledged').length / alloc.length * 100) : 0;
  const pendingAlloc = activeOnb(s).filter(o => !s.assets.some(a => a.to === o.id && a.cat === 'Laptop')).length;
  return <div>
    <PageHead crumbs={['Assets & IT']} icon="monitor" title="Equipment & IT Readiness Board" sub="Make sure every joiner has accounts and equipment ready before Day 1" right={<Btn icon="calendar">Last 30 Days</Btn>} />
    <div className="grid g4 mb16">
      <Kpi2 icon="monitor" tone="blue" l="Total Assets Allocated" v={alloc.length} onClick={() => setTab('overview')} />
      <Kpi2 icon="key" tone="green" l="IT Requests Open" v={s.it.filter(r => !['Provisioned', 'Rejected'].includes(r.status)).length} onClick={() => { setItFs('Open'); setTab('it'); }} />
      <Kpi2 icon="clock" tone="amber" l="Joiners Awaiting Laptop" v={pendingAlloc} onClick={() => setTab('alloc')} />
      <Kpi2 icon="shieldCheck" tone="purple" l="Acknowledgement Rate" v={ackRate + '%'} onClick={() => setTab('overview')} />
    </div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'overview', label: 'Assets Overview', icon: 'grid' }, { id: 'it', label: 'IT Account Provisioning', icon: 'user' }, { id: 'alloc', label: 'Asset Allocation', icon: 'layers' }, { id: 'inv', label: 'Inventory', icon: 'inbox', count: s.assets.filter(a => a.status === 'Available').length }]} />
    {tab === 'overview' && <AssetOverview s={s} />}
    {tab === 'it' && <ItProvision s={s} pre={params.id} fs={itFs} />}
    {tab === 'alloc' && <AssetAlloc s={s} pre={params.id} />}
    {tab === 'inv' && <Inventory s={s} />}
  </div>;
}
function AssetOverview({ s }) {
  const [q, setQ] = useState(''); const [cat, setCat] = useState(''); const [ack, setAck] = useState(''); const [view, setView] = useState(null); const [ret, setRet] = useState(null); const [ackM, setAckM] = useState(null); const [sigV, setSigV] = useState(null);
  const rows = s.assets.filter(a => a.status === 'Allocated').map(a => ({ ...a, _n: (s.onb.find(x => x.id === a.to) || {}).name || a.assignName || a.to || '' })).filter(a => (a._n + a.name + a.id + a.serial).toLowerCase().includes(q.toLowerCase()) && (!cat || a.cat === cat) && (!ack || a.ack === ack));
  const cols = [{ k: '_n', label: 'Employee' }, { k: 'name', label: 'Asset Name' }, { k: 'cat', label: 'Category' }, { k: 'id', label: 'Asset Tag' }, { k: 'serial', label: 'Serial No.' }, { k: 'date', label: 'Issued Date', x: r => fmtD(r.date) }, { k: 'by', label: 'Issued By' }, { k: 'cond', label: 'Condition' }, { k: 'ack', label: 'Acknowledgement' }];
  const catTone = { Laptop: 'blue', Monitor: 'purple', Accessory: 'teal', Mobile: 'amber' };
  return <div className="card">
    <div className="row" style={{ padding: 12, gap: 10 }}><FSel icon="filter" label="Category" value={cat} onChange={setCat} options={['Laptop', 'Monitor', 'Accessory', 'Mobile']} /><FSel icon="shieldCheck" label="Acknowledgement" value={ack} onChange={setAck} options={['Acknowledged', 'Pending']} /><SearchBox value={q} onChange={setQ} placeholder="Search by employee name, asset name, asset tag…" style={{ flex: 1 }} /><ExportBtn rows={rows} cols={cols} name="Asset Allocations" /></div>
    <DataTable rows={rows} cols={[
      { k: '_n', label: 'Employee', r: a => <Emp name={a._n} s={26} /> }, { k: 'name', label: 'Asset Name', r: a => <span className="sb">{a.name}</span> }, { k: 'cat', label: 'Category', r: a => <Pill tone={catTone[a.cat]}>{a.cat}</Pill> },
      { k: 'id', label: 'Asset Tag' }, { k: 'serial', label: 'Serial No.' }, { k: 'date', label: 'Issued Date', r: a => fmtD(a.date) }, { k: 'by', label: 'Issued By' },
      { k: 'cond', label: 'Condition', r: a => <Pill tone={a.cond === 'Excellent' ? 'blue' : 'green'}>{a.cond}</Pill> },
      { k: 'ack', label: 'Acknowledgement', r: a => a.ack === 'Acknowledged' ? <a onClick={() => setSigV(a)}>View Signature</a> : <Pill s="Pending" dot /> },
      { k: 'x', label: 'Actions', nosort: true, stop: true, r: a => <div className="row" style={{ gap: 4 }}><button className="iconbtn" style={{ width: 28, height: 28, color: 'var(--g)' }} onClick={() => setView(a)}><Icon n="eye" s={15} /></button><RowMenu items={[{ label: 'View Details', icon: 'eye', onClick: () => setView(a) }, a.ack === 'Pending' && { label: 'Send acknowledgement reminder', icon: 'send', onClick: () => OB.remind([a.to], 'asset acknowledgement') }, a.ack === 'Pending' && { label: 'Acknowledge with signature', icon: 'pen', onClick: () => setAckM(a) }, { label: 'Download Assignment Receipt', icon: 'download', onClick: () => toast('Assignment receipt downloaded') }, '-', { label: 'Return / Revoke Asset', icon: 'refresh', danger: true, onClick: () => setRet(a) }]} /></div> }]} />
    {view && <Modal title={view.name} sub={`${view.id} · ${view.serial || 'no serial'}`} icon="laptop" onClose={() => setView(null)} footer={<Btn onClick={() => setView(null)}>Close</Btn>}><dl className="kv" style={{ margin: 0 }}><dt>Assigned to</dt><dd>{onbName(s, view.to) || view.assignName || '—'}</dd><dt>Brand / Model</dt><dd>{[view.brand, view.model].filter(Boolean).join(' · ') || '—'}</dd><dt>Serial number</dt><dd>{view.serial || '—'}</dd><dt>Category</dt><dd>{view.cat}</dd><dt>Issued</dt><dd>{fmtD(view.date)} by {view.by}</dd><dt>Condition</dt><dd>{view.cond}</dd><dt>Expected return</dt><dd>{view.ret ? fmtD(view.ret) : 'Not applicable'}</dd><dt>Acknowledgement</dt><dd>{view.ack === 'Acknowledged' ? <>Acknowledged{view.ackBy ? ` by ${view.ackBy}` : ''}{view.ackOn ? ` · ${fmtD(view.ackOn)}` : ''} — <a onClick={() => { setView(null); setSigV(view); }}>view signature</a></> : <Pill s="Pending" />}</dd><dt>History</dt><dd style={{ fontWeight: 400 }}>Purchased → In inventory → Allocated {fmtD(view.date)}</dd></dl></Modal>}
    {ret && <ReturnModal a={ret} onClose={() => setRet(null)} />}
    {ackM && <AckAssetModal a={ackM} s={s} onClose={() => setAckM(null)} />}
    {sigV && <SigViewModal a={sigV} s={s} onClose={() => setSigV(null)} />}
  </div>;
}
function ReturnModal({ a, onClose }) {
  const [c, setC] = useState('Good'); const [r, setR] = useState('');
  return <Modal title="Return / Revoke Asset" sub={`${a.id} · ${a.name}`} icon="refresh" w={460} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="dangerS" onClick={() => { OB.returnAsset(a.id, c); onClose(); }}>Confirm Return</Btn></>}>
    <div className="fgrid"><Field label="Condition on return" req><Sel value={c} onChange={setC} options={['Excellent', 'Good', 'Damaged']} /></Field><Field label="Remarks"><TA value={r} onChange={e => setR(e.target.value)} placeholder="e.g. Wrong configuration issued" /></Field>{c === 'Damaged' && <div className="note amber"><Icon n="alert" s={16} />Asset will move to “In Repair”.</div>}</div>
  </Modal>;
}
/* Acknowledge an asset with a hand-drawn digital signature (mouse / touch /
   stylus). The signature PNG + printed name + timestamp are stored with the
   AssetAssignment row (server: ack-asset action). */
function AckAssetModal({ a, s, onClose }) {
  const me = (s.sync?.me?.name) || ME;
  const [sig, setSig] = useState(null); const [name, setName] = useState(me); const [err, setErr] = useState('');
  const emp = onbName(s, a.to) || a.assignName || 'the employee';
  return <Modal title="Asset Receipt Acknowledgement" sub={`${a.id} · ${a.name}`} icon="pen" w={560} onClose={onClose}
    footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" icon="check" onClick={() => {
      if (!name.trim()) { setErr('Enter the full name of the person signing'); return; }
      if (!sig || !sig.startsWith('data:image/')) { setErr('Draw the signature with mouse or touch'); return; }
      OB.ackAsset(a.id, name.trim(), sig); onClose();
    }}>Save Acknowledgement</Btn></>}>
    <dl className="kv" style={{ margin: '0 0 12px' }}><dt>Issued to</dt><dd>{emp}</dd><dt>Asset</dt><dd>{a.name} ({a.id})</dd><dt>Issued by</dt><dd>{a.by || '—'}{a.date ? ` · ${fmtD(a.date)}` : ''}</dd></dl>
    <Field label="Signed by (full name)" req err={err && !name.trim() ? err : ''}><Inp value={name} bad={err && !name.trim()} onChange={e => { setName(e.target.value); setErr(''); }} placeholder="Person signing the receipt" /></Field>
    <div style={{ marginTop: 12 }}>
      <SignaturePad value={sig} onChange={v => { setSig(v); setErr(''); }} label={`Digital signature — ${emp} acknowledges receipt`} hint="Draw with your mouse, finger or stylus — like a pen on paper" />
      {err && (!sig || !name.trim()) && <div className="note amber" style={{ marginTop: 8 }}><Icon n="alert" s={16} />{err}</div>}
    </div>
  </Modal>;
}
/* Displays the stored acknowledgement signature (PNG + printed name + date). */
function SigViewModal({ a, s, onClose }) {
  const emp = onbName(s, a.to) || a.assignName || '—';
  return <Modal title="Acknowledgement Signature" sub={`${a.id} · ${a.name}`} icon="pen" w={560} onClose={onClose} footer={<Btn onClick={onClose}>Close</Btn>}>
    <dl className="kv" style={{ margin: '0 0 12px' }}><dt>Employee</dt><dd>{emp}</dd><dt>Acknowledged by</dt><dd>{a.ackBy || emp}</dd><dt>Acknowledged on</dt><dd>{a.ackOn || '—'}</dd></dl>
    {a.sig ? <div style={{ border: '1px solid var(--line2)', borderRadius: 10, background: '#fff', padding: 8 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={a.sig} alt={`Hand-drawn acknowledgement signature for ${emp}`} style={{ width: '100%', height: 'auto', display: 'block' }} />
    </div> : <div className="note amber"><Icon n="alert" s={16} />No signature image stored for this acknowledgement — re-acknowledge to capture one.</div>}
  </Modal>;
}
function ItProvision({ s, pre, fs: fsPreset }) {
  const blank = { onb: pre || '', email: '', username: '', apps: [], roleProfile: '', vpn: true, device: 'Laptop', itOwner: (s.sync?.itOwners?.[0]?.name) || 'Ramesh K', remarks: '' };
  const [f, setF] = useState(blank); const [e, setE] = useState({}); const [q, setQ] = useState(''); const [fs, setFs] = useState(fsPreset || ''); const [view, setView] = useState(null); const [rej, setRej] = useState(null);
  useEffect(() => { setFs(fsPreset || ''); }, [fsPreset]);
  /* Role profiles come from the Company module (Roles & Permissions) via
     live sync — NOT the employee's designation. */
  const roleOpts = (s.sync?.roleProfiles?.length ? s.sync.roleProfiles : ['Employee', 'Manager', 'HR Administrator', 'IT Administrator', 'Recruiter', 'Finance', 'Read-only']);
  const o = s.onb.find(x => x.id === f.onb);
  const pick = id => { const x = s.onb.find(y => y.id === id); setF({ ...f, onb: id, email: x ? x.workEmail : '', username: x ? x.workEmail.split('@')[0] : '' }); setE({}); };
  useEffect(() => { if (pre) pick(pre); }, [pre]);
  const submit = () => { const er = validate(f, { onb: { req: 1, label: 'Employee' }, email: { req: 1, email: 1, label: 'Official email', fn: v => s.it.some(r => r.email === v && r.status !== 'Rejected') ? 'A request already exists for this email' : '' }, username: { req: 1, label: 'Login username', pattern: /^[a-z0-9._]+$/, msg: 'Use lowercase letters, numbers, dot or underscore' }, apps: { req: 1, label: 'At least one application' }, roleProfile: { req: 1, label: 'Role profile' }, itOwner: { req: 1, label: 'IT owner' } }); setE(er); if (Object.keys(er).length) return; OB.addIt(f); setF(blank); };
  /* "Open" = Requested + In Progress (matches the IT Requests Open KPI). */
  const OPEN = 'Open (Requested + In Progress)';
  const rows = s.it.map(r => ({ ...r, _o: s.onb.find(x => x.id === r.onb) || {} })).filter(r => (r._o.name + r.email + r.id).toLowerCase().includes(q.toLowerCase()) && (!fs || (fs === OPEN ? ['Requested', 'In Progress'].includes(r.status) : r.status === fs)));
  const next = { Requested: 'In Progress', 'In Progress': 'Provisioned' };
  // ── Provisioning clarity for HR: who is DONE vs who is NOT ──
  const active = activeOnb(s);
  const doneList = active.filter(x => s.it.some(r => r.onb === x.id && r.status === 'Provisioned'));
  const notDoneList = active.filter(x => !s.it.some(r => r.onb === x.id && r.status === 'Provisioned'));
  const itOwnerOpts = (s.sync?.itOwners?.length ? s.sync.itOwners.map(h => h.name) : PEOPLE.it);
  return <div>
    <div className="card mb16"><div className="cb">
      <div className="row mb16"><IconCircle n="userPlus" tone="green" s={42} /><div><div className="b" style={{ fontSize: 15 }}>IT Provisioning</div><div className="sm mut">Provide and manage system access for new employees.</div></div><span className="sp" /><div className="note green" style={{ maxWidth: 380 }}><Icon n="info" s={16} /><div><b>IT Access Guidelines</b><div className="xs">Role profiles are managed in the Company module (roles & permissions). Requests are auto-raised from Start Onboarding when enabled.</div></div></div></div>
      <div className="row mb16" style={{ gap: 14, alignItems: 'stretch', flexWrap: 'wrap' }}>
        <div className="card" style={{ flex: 1, minWidth: 260, padding: 12, borderColor: 'var(--gL)' }}><div className="row xs sb" style={{ color: 'var(--g)' }}><Icon n="checkCircle" s={14} />IT PROVISIONING DONE ({doneList.length})</div><div className="sm mt8" style={{ lineHeight: 1.7 }}>{doneList.map(x => x.name).join(' · ') || <span className="mut">Nobody fully provisioned yet</span>}</div></div>
        <div className="card" style={{ flex: 1, minWidth: 260, padding: 12, borderColor: '#fde8c8' }}><div className="row xs sb" style={{ color: '#b77316' }}><Icon n="clock" s={14} />NOT PROVISIONED YET ({notDoneList.length})</div><div className="sm mt8" style={{ lineHeight: 1.7 }}>{notDoneList.slice(0, 8).map(x => <a key={x.id} style={{ marginRight: 8 }} onClick={() => pick(x.id)}>{x.name}</a>).slice(0, 8)}{notDoneList.length > 8 ? ` +${notDoneList.length - 8} more` : ''}{!notDoneList.length && <span className="mut">All caught up</span>}</div></div>
      </div>
      <div className="fgrid f5">
        <Field label="Employee" req err={e.onb} className="span2"><Sel value={f.onb} bad={e.onb} onChange={pick} options={activeOnb(s).map(x => ({ value: x.id, label: `${x.name} (${x.emp})` }))} placeholder="Select employee" /></Field>
        <Field label="Employee ID" hint="From preboarding"><Inp readOnly value={o?.emp || ''} placeholder="Auto" /></Field>
        <Field label="Department"><Inp readOnly value={o?.dept || ''} placeholder="Auto" /></Field>
        <Field label="Official Email" req err={e.email} hint="HR creates the mailbox here"><Inp value={f.email} bad={e.email} onChange={x => setF({ ...f, email: x.target.value })} placeholder="employee@technova.com" /></Field>
        <Field label="Login Username" req err={e.username}><Inp value={f.username} bad={e.username} onChange={x => setF({ ...f, username: x.target.value })} placeholder="Enter username" /></Field>
        <Field label="Device Requirement"><Sel value={f.device} onChange={v => setF({ ...f, device: v })} options={['Laptop', 'Desktop', 'BYOD', 'None']} /></Field>
        <Field label="IT Owner" req err={e.itOwner}><Sel value={f.itOwner} onChange={v => setF({ ...f, itOwner: v })} options={itOwnerOpts} /></Field>
        <Field label="Application Access" req err={e.apps} className="span3"><ChipSel value={f.apps} options={['Microsoft 365', 'Google Workspace', 'Slack', 'Jira', 'Confluence', 'GitHub', 'Salesforce', 'HubSpot', 'Workday', 'Zoho Books', 'Figma']} onChange={v => setF({ ...f, apps: v })} /></Field>
        <Field label="Role Profile" req err={e.roleProfile} hint="From Company → Roles & Permissions"><Sel value={f.roleProfile} bad={e.roleProfile} onChange={v => setF({ ...f, roleProfile: v })} options={roleOpts} placeholder="Select role profile" /></Field>
        <Field label="VPN Access"><div className="row" style={{ height: 36 }}><Toggle on={f.vpn} onChange={v => setF({ ...f, vpn: v })} /><span className="sm">{f.vpn ? 'Enabled' : 'Disabled'}</span></div></Field>
        <Field label="Remarks"><Inp value={f.remarks} onChange={x => setF({ ...f, remarks: x.target.value })} placeholder="Optional" /></Field>
      </div>
      <div className="row mt16" style={{ justifyContent: 'flex-end' }}><Btn icon="refresh" onClick={() => { setF(blank); setE({}); }}>Reset</Btn><Btn v="primary" icon="send" onClick={submit}>Submit Request</Btn></div>
    </div></div>
    <div className="card"><div className="row" style={{ padding: 12, gap: 10 }}><b>IT Provisioning Requests ({rows.length}{fs === OPEN ? ' open' : ''})</b><span className="sp" /><SearchBox value={q} onChange={setQ} placeholder="Search by employee, email or request ID…" /><FSel icon="filter" label="Status" value={fs} onChange={setFs} options={[OPEN, 'Requested', 'In Progress', 'Provisioned', 'Rejected']} /><ExportBtn rows={rows} name="IT Provisioning Requests" cols={[{ k: 'id', label: 'Request ID' }, { k: 'n', label: 'Employee', x: r => r._o.name }, { k: 'email', label: 'Official Email' }, { k: 'username', label: 'Username' }, { k: 'apps', label: 'Applications', x: r => r.apps.join('; ') }, { k: 'role', label: 'Role Profile' }, { k: 'vpn', label: 'VPN', x: r => r.vpn ? 'Yes' : 'No' }, { k: 'device', label: 'Device' }, { k: 'status', label: 'Status' }, { k: 'date', label: 'Request Date', x: r => fmtD(r.date) }]} /></div>
      <DataTable rows={rows} cols={[
        { k: 'id', label: 'Request ID', r: r => <span className="sb">{r.id}</span> }, { k: 'n', label: 'Employee', r: r => <Emp name={r._o.name || '—'} sub={r._o.emp} s={26} /> }, { k: 'd', label: 'Department', r: r => r._o.dept },
        { k: 'email', label: 'Official Email', r: r => <span className="sm">{r.email}</span> }, { k: 'apps', label: 'Application Access', nosort: true, r: r => <span className="sm">{r.apps.length ? r.apps.slice(0, 2).join(', ') + (r.apps.length > 2 ? ` +${r.apps.length - 2}` : '') : '—'}</span> },
        { k: 'role', label: 'Role Profile', r: r => <span className="sm">{r.role || '—'}</span> }, { k: 'vpn', label: 'VPN', r: r => r.vpn ? <Icon n="checkCircle" s={16} c="#15965f" /> : <Icon n="xCircle" s={16} c="#cf3434" /> }, { k: 'device', label: 'Device' },
        { k: 'status', label: 'Status', r: r => <Pill s={r.status} /> }, { k: 'date', label: 'Request Date', r: r => fmtD(r.date) },
        { k: 'a', label: 'Actions', nosort: true, stop: true, r: r => <div className="row" style={{ gap: 4 }}><button className="lnk" onClick={() => setView(r)}><Icon n="eye" s={13} />View</button>{next[r.status] && <Btn size="xs" v="primary" onClick={() => OB.setIt(r.id, next[r.status])}>{r.status === 'Requested' ? 'Start' : 'Mark Provisioned'}</Btn>}{r.status === 'Requested' && <Btn size="xs" v="danger" onClick={() => setRej(r)}>Reject</Btn>}</div> }]} /></div>
    {view && <Modal title={view.id} sub={view._o.name} icon="key" onClose={() => setView(null)} footer={<Btn onClick={() => setView(null)}>Close</Btn>}><dl className="kv" style={{ margin: 0 }}><dt>Official email</dt><dd>{view.email}</dd><dt>Username</dt><dd>{view.username}</dd><dt>Applications</dt><dd>{view.apps.join(', ')}</dd><dt>Role profile</dt><dd>{view.role || '—'}</dd><dt>VPN</dt><dd>{view.vpn ? 'Enabled' : 'No'}</dd><dt>Device</dt><dd>{view.device}</dd><dt>IT owner</dt><dd>{view.itOwner}</dd><dt>Status</dt><dd><Pill s={view.status} /></dd><dt>Remarks</dt><dd>{view.remarks || '—'}</dd></dl></Modal>}
    {rej && <Confirm title="Reject IT request" danger withReason msg="HR will be notified to correct and resubmit." okLabel="Reject" onClose={() => setRej(null)} onOk={r => OB.setIt(rej.id, 'Rejected', r)} />}
  </div>;
}
function AssetAlloc({ s, pre }) {
  const me = (s.sync?.me?.name) || ME;
  const blank = { asset: '', cat: '', onb: pre || '', date: TODAY, cond: 'Good', by: me, ret: '', remarks: '', notify: true };
  const [f, setF] = useState(blank); const [e, setE] = useState({}); const [q, setQ] = useState(''); const [ret, setRet] = useState(null); const [ackM, setAckM] = useState(null); const [sigV, setSigV] = useState(null);
  const avail = s.assets.filter(a => a.status === 'Available' && (!f.cat || a.cat === f.cat)); const a = s.assets.find(x => x.id === f.asset);
  const submit = () => { const er = validate(f, { asset: { req: 1, label: 'Asset' }, onb: { req: 1, label: 'Employee', fn: v => f.cat !== 'Accessory' && a && s.assets.some(x => x.to === v && x.cat === a.cat && a.cat === 'Laptop') ? 'This employee already has a laptop allocated' : '' }, date: { req: 1, label: 'Assigned date' }, ret: { fn: v => v && v <= f.date ? 'Return date must be after assigned date' : '' } }); setE(er); if (Object.keys(er).length) return; OB.allocate(f); setF({ ...blank, onb: '' }); };
  const rows = s.assets.filter(x => x.status === 'Allocated').map(x => ({ ...x, _o: s.onb.find(o => o.id === x.to) || { name: x.assignName || '', emp: x.assignCode || '' } })).filter(x => (x._o.name + x.id + x.name).toLowerCase().includes(q.toLowerCase())).sort((x, y) => y.date > x.date ? 1 : -1);
  const waiting = activeOnb(s).filter(o => !s.assets.some(x => x.to === o.id && x.cat === 'Laptop'));
  const issuerOpts = [...new Set([me, ...(s.sync?.itOwners?.length ? s.sync.itOwners.map(h => h.name) : PEOPLE.it)])];
  return <div>
    {waiting.length > 0 && <div className="note amber mb12"><Icon n="clock" s={16} /><div style={{ flex: 1 }}><b>{waiting.length} joiners have no laptop yet:</b> {waiting.slice(0, 5).map(o => <a key={o.id} style={{ marginRight: 10 }} onClick={() => setF({ ...f, onb: o.id, cat: 'Laptop' })}>{o.name} (DOJ {fmtDS(o.doj)})</a>)}</div></div>}
    <div className="card mb16"><div className="cb">
      <div className="row mb16"><IconCircle n="layers" tone="blue" s={42} /><div><div className="b" style={{ fontSize: 15 }}>Asset Allocation</div><div className="sm mut">Assign an available asset to an employee.</div></div><span className="sp" /><div className="note green"><Icon n="info" s={16} />Available assets are fetched from the Assets inventory ({s.assets.filter(x => x.status === 'Available').length} available).</div></div>
      <div className="fgrid f5">
        <Field label="Asset Type / Category"><Sel value={f.cat} onChange={v => setF({ ...f, cat: v, asset: '' })} options={['Laptop', 'Monitor', 'Accessory', 'Mobile']} placeholder="All categories" /></Field>
        <Field label="Asset ID" req err={e.asset} className="span2"><Sel value={f.asset} bad={e.asset} onChange={v => { setF({ ...f, asset: v }); setE({ ...e, asset: '' }); }} options={avail.map(x => ({ value: x.id, label: `${x.id} - ${x.name}` }))} placeholder={avail.length ? 'Select available asset' : 'No assets available'} /></Field>
        <Field label="Serial Number"><Inp readOnly value={a?.serial || ''} placeholder="Auto — from the asset record" /></Field>
        <Field label="Brand / Model"><Inp readOnly value={[a?.brand, a?.model].filter(Boolean).join(' · ') || ''} placeholder="Auto — from the asset record" /></Field>
        <Field label="Employee" req err={e.onb} className="span2"><Sel value={f.onb} bad={e.onb} onChange={v => { setF({ ...f, onb: v }); setE({ ...e, onb: '' }); }} options={activeOnb(s).map(o => ({ value: o.id, label: `${o.emp} - ${o.name}` }))} placeholder="Select employee" /></Field>
        <Field label="Employee ID"><Inp readOnly value={(s.onb.find(x => x.id === f.onb) || {}).emp || ''} placeholder="Auto — from preboarding" /></Field>
        <Field label="Department"><Inp readOnly value={(s.onb.find(x => x.id === f.onb) || {}).dept || ''} placeholder="Auto" /></Field>
        <Field label="Assigned Date" req err={e.date}><Inp type="date" value={f.date} onChange={x => setF({ ...f, date: x.target.value })} /></Field>
        <Field label="Asset Condition"><Sel value={f.cond} onChange={v => setF({ ...f, cond: v })} options={['Excellent', 'Good', 'Fair']} /></Field>
        <Field label="Issued By" hint={f.by === me ? 'You (admin issuing this asset)' : ''}><Sel value={f.by} onChange={v => setF({ ...f, by: v })} options={issuerOpts} /></Field>
        <Field label="Expected Return Date" err={e.ret} hint="For interns / contracts"><Inp type="date" value={f.ret} bad={e.ret} onChange={x => setF({ ...f, ret: x.target.value })} /></Field>
        <Field label="Remarks" className="span3"><Inp value={f.remarks} onChange={x => setF({ ...f, remarks: x.target.value })} placeholder="Enter remarks (optional)…" /></Field>
        <Field label=" "><Check on={f.notify} onChange={v => setF({ ...f, notify: v })} style={{ height: 36 }}>Notify employee to acknowledge</Check></Field>
      </div>
      <div className="row mt16" style={{ justifyContent: 'flex-end' }}><Btn icon="refresh" onClick={() => { setF(blank); setE({}); }}>Cancel</Btn><Btn v="primary" icon="send" onClick={submit}>Assign & Notify Employee</Btn></div>
    </div></div>
    <div className="card"><div className="row" style={{ padding: 12, gap: 10 }}><b>Asset Allocation Records ({rows.length})</b><span className="sp" /><SearchBox value={q} onChange={setQ} placeholder="Search by employee, asset ID, asset name…" /><ExportBtn rows={rows} name="Asset Allocation Records" cols={[{ k: 'id', label: 'Asset ID' }, { k: 'name', label: 'Asset Name' }, { k: 'cat', label: 'Category' }, { k: 'serial', label: 'Serial' }, { k: 'brand', label: 'Brand' }, { k: 'e', label: 'Employee ID', x: r => r._o.emp }, { k: 'n', label: 'Employee', x: r => r._o.name }, { k: 'date', label: 'Assigned', x: r => fmtD(r.date) }, { k: 'cond', label: 'Condition' }, { k: 'ack', label: 'Acknowledgement' }]} /></div>
      <DataTable rows={rows} cols={[
        { k: 'id', label: 'Asset ID', r: x => <span className="sb">{x.id}</span> }, { k: 'name', label: 'Asset Name' }, { k: 'cat', label: 'Category' }, { k: 'serial', label: 'Serial Number' }, { k: 'brand', label: 'Brand / Model' },
        { k: 'e', label: 'Employee ID', r: x => x._o.emp }, { k: 'n', label: 'Employee Name', r: x => x._o.name }, { k: 'date', label: 'Assigned Date', r: x => fmtD(x.date) },
        { k: 'cond', label: 'Condition', r: x => <Pill tone={x.cond === 'Excellent' ? 'blue' : 'green'}>{x.cond}</Pill> },
        { k: 'it', label: 'IT Verification', r: x => s.it.some(r => r.onb === x.to && r.status === 'Provisioned') ? <span className="sb" style={{ color: 'var(--g)' }}>Verified ✓</span> : <span className="mut">—</span> },
        { k: 'ack', label: 'Acknowledgement', r: x => x.ack === 'Acknowledged' ? <a onClick={() => setSigV(x)}>View Signature</a> : <Pill s="Pending" /> },
        { k: 'a', label: 'Actions', nosort: true, stop: true, r: x => <RowMenu items={[x.ack === 'Pending' && { label: 'Acknowledge with signature', icon: 'pen', onClick: () => setAckM(x) }, { label: 'Download receipt', icon: 'download', onClick: () => toast('Receipt downloaded') }, { label: 'Return / Revoke', icon: 'refresh', danger: true, onClick: () => setRet(x) }]} /> }]} /></div>
    {ret && <ReturnModal a={ret} onClose={() => setRet(null)} />}
    {ackM && <AckAssetModal a={ackM} s={s} onClose={() => setAckM(null)} />}
    {sigV && <SigViewModal a={sigV} s={s} onClose={() => setSigV(null)} />}
  </div>;
}
function Inventory({ s }) {
  const [add, setAdd] = useState(false); const [f, setF] = useState({ id: '', name: '', cat: 'Laptop', serial: '', brand: '', model: '', cond: 'Good', loc: '', pur: '', cost: '', war: '', notes: '' }); const [e, setE] = useState({}); const [fs, setFs] = useState('');
  const rows = s.assets.filter(a => !fs || a.status === fs);
  /* Category cards — the canonical four plus any category actually present
     in inventory (e.g. Mouse, Keyboard…), with proper plurals. Stock chips:
     nothing when the category isn't stocked at all, "Out of stock" at 0
     available, "Low stock" at 1-2 available. */
  const PLURAL = { Laptop: 'Laptops', Monitor: 'Monitors', Accessory: 'Accessories', Mobile: 'Mobiles', Mouse: 'Mice', Keyboard: 'Keyboards', Headset: 'Headsets', Desktop: 'Desktops', Tablet: 'Tablets', Dock: 'Docks' };
  const extraCats = [...new Set(s.assets.map(a => a.cat))].filter(c => !['Laptop', 'Monitor', 'Accessory', 'Mobile'].includes(c));
  const cats = [...['Laptop', 'Monitor', 'Accessory', 'Mobile'], ...extraCats].slice(0, 8);
  const LOC_OPTS = ['Hyderabad HQ', 'Bangalore Office', 'Mumbai BKC', 'Chennai Office', 'Remote / WFH Stock', 'Vendor'];
  return <div>
    <div className="grid g4 mb16">{cats.map(c => { const all = s.assets.filter(a => a.cat === c); const av = all.filter(a => a.status === 'Available').length; return <div key={c} className="card pad"><div className="row"><b>{PLURAL[c] || (c + 's')}</b><span className="sp" />{all.length > 0 && av === 0 && <Pill tone="red">Out of stock</Pill>}{av > 0 && av <= 2 && <Pill tone="amber">Low stock</Pill>}</div><div className="row mt8"><span style={{ fontSize: 22, fontWeight: 800 }}>{av}</span><span className="sm mut">available of {all.length}</span></div></div>; })}</div>
    <div className="card"><div className="row" style={{ padding: 12, gap: 10 }}><b>Asset Inventory</b><FSel icon="filter" label="Status" value={fs} onChange={setFs} options={['Available', 'Allocated', 'In Repair', 'Retired']} /><span className="sp" /><Btn v="primary" size="sm" icon="plus" onClick={() => setAdd(true)}>Add Asset</Btn></div>
      <DataTable rows={rows} cols={[{ k: 'id', label: 'Asset ID' }, { k: 'name', label: 'Name' }, { k: 'cat', label: 'Category' }, { k: 'serial', label: 'Serial' }, { k: 'brand', label: 'Brand' }, { k: 'cond', label: 'Condition' }, { k: 'loc', label: 'Location' }, { k: 'war', label: 'Warranty', r: a => <span className="sm">{a.war ? fmtD(a.war) : '—'}</span> }, { k: 'status', label: 'Status', r: a => <Pill s={a.status} /> }, { k: 'to', label: 'Assigned To', r: a => a.to ? onbName(s, a.to) : (a.assignName || '—') }]} /></div>
    {add && <Modal title="Add Asset to Inventory" icon="plus" w={640} onClose={() => setAdd(false)} footer={<><Btn onClick={() => setAdd(false)}>Cancel</Btn><Btn v="primary" onClick={() => { const er = validate(f, { id: { req: 1, label: 'Asset ID', fn: v => s.assets.some(a => a.id === v) ? 'Asset ID already exists' : '' }, name: { req: 1, label: 'Name' }, serial: { req: 1, label: 'Serial number', fn: v => s.assets.some(a => a.serial === v) ? 'Serial already exists' : '' }, cost: { fn: v => v !== '' && v !== null && (!Number.isFinite(Number(v)) || Number(v) < 0) ? 'Enter a valid non-negative amount' : '' } }); setE(er); if (Object.keys(er).length) return; OB.addAsset({ ...f, cost: f.cost === '' ? '' : Number(f.cost) }); setAdd(false); }}>Add</Btn></>}>
      <div className="fgrid f2">
        <Field label="Asset ID" req err={e.id}><Inp value={f.id} bad={e.id} onChange={x => setF({ ...f, id: x.target.value.toUpperCase() })} placeholder="AST-00xxx" /></Field>
        <Field label="Category" req><Sel value={f.cat} onChange={v => setF({ ...f, cat: v })} options={cats} /></Field>
        <Field label="Asset Name" req err={e.name}><Inp value={f.name} bad={e.name} onChange={x => setF({ ...f, name: x.target.value })} /></Field>
        <Field label="Serial Number" req err={e.serial}><Inp value={f.serial} bad={e.serial} onChange={x => setF({ ...f, serial: x.target.value.toUpperCase() })} /></Field>
        <Field label="Brand"><Inp value={f.brand} onChange={x => setF({ ...f, brand: x.target.value })} placeholder="e.g. Dell / Apple / Lenovo" /></Field>
        <Field label="Model"><Inp value={f.model} onChange={x => setF({ ...f, model: x.target.value })} placeholder="e.g. Latitude 5540 / MacBook Pro 14" /></Field>
        <Field label="Condition"><Sel value={f.cond} onChange={v => setF({ ...f, cond: v })} options={['Excellent', 'Good', 'Fair']} /></Field>
        <Field label="Location"><Sel value={f.loc} onChange={v => setF({ ...f, loc: v })} options={LOC_OPTS} placeholder="Where the asset is kept" /></Field>
        <Field label="Purchase Date"><Inp type="date" value={f.pur} onChange={x => setF({ ...f, pur: x.target.value })} /></Field>
        <Field label="Purchase Cost (₹)" err={e.cost}><Inp type="number" value={f.cost} bad={e.cost} onChange={x => setF({ ...f, cost: x.target.value })} placeholder="e.g. 85000" /></Field>
        <Field label="Warranty Expiry"><Inp type="date" value={f.war} onChange={x => setF({ ...f, war: x.target.value })} /></Field>
        <Field label="Notes" className="span2"><Inp value={f.notes} onChange={x => setF({ ...f, notes: x.target.value })} placeholder="Optional — accessories, config, remarks…" /></Field>
      </div>
    </Modal>}
  </div>;
}

export { BgvPage, TasksPage, AssetsPage, activeOnb, onbName };
