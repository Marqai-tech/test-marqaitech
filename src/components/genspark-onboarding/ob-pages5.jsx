'use client';

/* Ported 1:1 from the approved Genspark prototype — do not hand-edit formatting. */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState, useMemo } from 'react';
import { TODAY, addDays, diffDays, fmtD, DEPTS, LOCATIONS, PHASES, OWNER_ROLES, CATS, MODULE_KEYS, DOC_TYPES, BGV_CHECKS, onbTasks, isOverdue, progressOf, statusOf, stageOf, STAGES, STATUS_LABEL_TONE, docStatus, moduleDone, OB } from './ob-store';
import { Icon, IconCircle, Btn, Pill, Field, Inp, Sel, TA, Toggle, Check, Seg, ChipSel, Tabs, FSel, SearchBox, Menu, RowMenu, Modal, Confirm, toast, DataTable, Bars, PageHead, Kpi2, HowTo, Empty, exportData, validate } from './ob-ui';
import { phaseLbl } from './ob-pages1';
import { onbName } from './ob-pages2';

/* ===== Templates · Settings · Reports ===== */

/* ---------------- TEMPLATES ---------------- */
function TemplatesPage({ s }) {
  const [edit, setEdit] = useState(null); const [q, setQ] = useState(''); const [fs, setFs] = useState(''); const [del, setDel] = useState(null); const [view, setView] = useState(null);
  const usage = id => s.onb.filter(o => o.tpl === id && !['Completed', 'Withdrawn', 'Rejected'].includes(o.status)).length;
  const rows = s.templates.filter(t => t.name.toLowerCase().includes(q.toLowerCase()) && (!fs || (fs === 'Active') === t.active));
  const blank = { name: '', desc: '', depts: [], types: ['Full-time'], locations: [], duration: s.settings.general.duration, active: true, isDefault: false, buddy: true, reviews: [30, 60, 90], bgvPkg: ['Identity', 'Address', 'Education', 'Employment'], docs: DOC_TYPES.filter(d => d.mand).map(d => d.name), policies: s.policies.filter(p => p.mand && p.status === 'Active').map(p => p.id), sessions: [], tasks: [] };
  if (edit) return <TemplateEditor s={s} t={edit} onClose={() => setEdit(null)} />;
  return <div>
    <PageHead crumbs={['Templates']} icon="layers" title="Onboarding Template Configuration" sub="Templates are reusable onboarding plans. The right one is auto-picked when you start onboarding, based on department & employment type." right={<Btn v="primary" icon="plus" onClick={() => setEdit(blank)}>Create Template</Btn>} />
    <HowTo storageKey="tpl" title="How templates drive the whole module" steps={[{ t: 'Define rules', d: 'Which departments / employment types it applies to', who: 'HR Admin' }, { t: 'Attach policies', d: 'Leave & attendance policies sync from their own modules', who: 'HR Admin' }, { t: 'Add induction', d: 'Pick training sessions and follow-up review milestones', who: 'HR Admin' }, { t: 'Auto-match', d: 'Start Onboarding recommends the best match', who: 'System' }, { t: 'Auto-assign', d: 'Policies & sessions are assigned to joiners automatically', who: 'System' }]} />
    <div className="filterbar"><SearchBox value={q} onChange={setQ} placeholder="Search templates…" style={{ flex: 1 }} /><FSel icon="flag" label="Status" value={fs} onChange={setFs} options={['Active', 'Inactive']} /></div>
    <div className="grid g3">{rows.map(t => <div key={t.id} className="card" style={{ opacity: t.active ? 1 : .7 }}>
      <div className="cb">
        <div className="row"><IconCircle n="layers" tone={t.active ? 'green' : 'gray'} s={40} is={18} /><div style={{ flex: 1 }}><div className="b">{t.name}</div><div className="xs mut">{t.id} · updated {fmtD(t.updated)} by {t.by}</div></div>
          <RowMenu items={[{ label: 'View', icon: 'eye', onClick: () => setView(t) }, { label: 'Edit', icon: 'edit', onClick: () => setEdit(structuredClone(t)) }, { label: 'Duplicate', icon: 'copy', onClick: () => setEdit({ ...structuredClone(t), id: undefined, name: t.name + ' (Copy)', isDefault: false }) }, { label: t.active ? 'Deactivate' : 'Activate', icon: t.active ? 'pause2' : 'play', disabled: t.isDefault, onClick: () => OB.saveTemplate({ ...t, active: !t.active }) }, !t.isDefault && { label: 'Set as default', icon: 'star', onClick: () => OB.saveTemplate({ ...t, isDefault: true, active: true }) }, '-', { label: 'Delete', icon: 'trash', danger: true, disabled: usage(t.id) > 0 || t.isDefault, onClick: () => setDel(t) }]} /></div>
        <div className="sm mut mt12" style={{ minHeight: 36 }}>{t.desc}</div>
        <div className="row mt12" style={{ gap: 5, flexWrap: 'wrap' }}>{t.isDefault && <Pill tone="dark">Default</Pill>}<Pill s={t.active ? 'Active' : 'Inactive'} />{(t.depts.length ? t.depts : ['All departments']).map(d => <span key={d} className="tag">{d}</span>)}{t.types.map(d => <span key={d} className="tag">{d}</span>)}</div>
        <div className="grid g4 mt12" style={{ gap: 6, textAlign: 'center' }}>{[[t.policies.length, 'Policies'], [t.sessions.length, 'Sessions'], [t.duration + 'd', 'Duration'], [usage(t.id), 'In use']].map(([v, l]) => <div key={l} style={{ background: '#f5f8fa', borderRadius: 8, padding: '7px 4px' }}><div className="b">{v}</div><div className="xs mut">{l}</div></div>)}</div>
      </div>
      <div className="row" style={{ padding: '10px 16px', borderTop: '1px solid var(--bd2)' }}><button className="lnk" onClick={() => setView(t)}><Icon n="eye" s={13} />Preview plan</button><span className="sp" /><Btn size="xs" icon="edit" onClick={() => setEdit(structuredClone(t))}>Configure</Btn></div>
    </div>)}
      <div className="card" onClick={() => setEdit(blank)} style={{ display: 'grid', placeItems: 'center', minHeight: 240, cursor: 'pointer', borderStyle: 'dashed', background: '#fafcfd' }}><div style={{ textAlign: 'center', color: 'var(--g)' }}><Icon n="plus" s={30} /><div className="b mt8">Create new template</div><div className="xs mut">or duplicate an existing one</div></div></div>
    </div>
    {del && <Confirm danger title="Delete template" msg={`“${del.name}” will be permanently deleted. Existing onboardings are not affected.`} okLabel="Delete" onClose={() => setDel(null)} onOk={() => OB.delTemplate(del.id)} />}
    {view && <Modal title={view.name} sub={view.desc} icon="layers" w={820} onClose={() => setView(null)} footer={<><Btn onClick={() => setView(null)}>Close</Btn><Btn v="primary" icon="edit" onClick={() => { setEdit(structuredClone(view)); setView(null); }}>Edit</Btn></>}>
      <div className="mb16"><div className="sect-t">Policies to acknowledge <span className="tag">{view.policies.length}</span></div>
        {view.policies.map(pid => { const p = s.policies.find(x => x.id === pid); return p ? <div key={pid} className="list-row sm"><b style={{ flex: 1 }}>{p.name}</b>{p.synced && <Pill tone="teal">{p.synced}</Pill>}<span className="mut">{p.cat}</span>{p.mand && <Pill tone="red">M</Pill>}</div> : null; })}
        {!view.policies.length && <Empty title="No policies attached" sub="Attach policies on the Policies tab." />}
      </div>
      <div className="mb16"><div className="sect-t">Induction & training sessions <span className="tag">{view.sessions.length}</span></div>
        {view.sessions.map(sid => { const x = s.sessions.find(y => y.id === sid); return x ? <div key={sid} className="list-row sm"><b style={{ flex: 1 }}>{x.title}</b><span className="mut">{fmtD(x.date)} · {x.time} · {x.mode}</span>{x.mand && <Pill tone="red">M</Pill>}</div> : null; })}
        {!view.sessions.length && <Empty title="No sessions attached" sub="Attach sessions on the Induction & Reviews tab." />}
      </div>
      <div><div className="sect-t">Follow-up reviews <span className="tag">{view.reviews.length}</span></div>
        <div className="row" style={{ gap: 5, flexWrap: 'wrap' }}>{view.reviews.map(r => <span key={r} className="tag">{r}-day</span>)}{!view.reviews.length && <span className="xs mut">No review milestones</span>}</div>
      </div>
    </Modal>}
  </div>;
}
function TemplateEditor({ s, t, onClose }) {
  const [f, setF] = useState(t); const [tab, setTab] = useState('basic'); const [e, setE] = useState({});
  const u = (k, v) => { setF(p => ({ ...p, [k]: v })); setE(p => ({ ...p, [k]: '' })); };
  const save = () => { const er = validate(f, { name: { req: 1, label: 'Template name', fn: v => s.templates.some(x => x.name.toLowerCase() === v.toLowerCase() && x.id !== f.id) ? 'A template with this name exists' : '' }, types: { req: 1, label: 'At least one employment type' }, duration: { req: 1, min: 15, label: 'Duration' } }); setE(er); if (Object.keys(er).length) { setTab('basic'); toast('Please fix the highlighted fields', 'err'); return; } OB.saveTemplate(f); onClose(); };
  const conflict = s.templates.find(x => x.id !== f.id && x.active && f.active && x.types.some(y => f.types.includes(y)) && x.depts.length === f.depts.length && x.depts.every(d => f.depts.includes(d)));
  const liveDepts = (s.settings.masters?.depts?.length ? s.settings.masters.depts : DEPTS);
  return <div>
    <PageHead crumbs={['Templates', f.id ? 'Edit' : 'New']} icon="layers" title={f.id ? `Edit Template — ${t.name}` : 'Create Onboarding Template'} sub="Changes apply to new onboardings only. Running onboardings keep their original plan." right={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" icon="save" onClick={save}>Save Template</Btn></>} />
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'basic', label: '1. Basics & Applicability', icon: 'sliders' }, { id: 'content', label: '2. Policies', icon: 'fileCheck', count: f.policies.length }, { id: 'more', label: '3. Induction & Reviews', icon: 'cap' }]} />
    {tab === 'basic' && <div className="card pad"><div className="fgrid f3">
      <Field label="Template Name" req err={e.name} className="span2"><Inp value={f.name} bad={e.name} onChange={x => u('name', x.target.value)} placeholder="e.g. Engineering Onboarding" /></Field>
      <Field label="Onboarding Duration (days)" req err={e.duration} hint="Target completion = DOJ + duration"><Inp type="number" value={f.duration} bad={e.duration} onChange={x => u('duration', +x.target.value)} /></Field>
      <Field label="Description" className="spanAll"><TA value={f.desc} onChange={x => u('desc', x.target.value)} /></Field>
      <Field label="Applies to Departments" hint="Synced live from the Employee module — leave empty for all departments" className="spanAll"><ChipSel value={f.depts} options={liveDepts} onChange={v => u('depts', v)} /></Field>
      <Field label="Employment Types" req err={e.types} className="span2"><ChipSel value={f.types} options={s.settings.masters.empTypes} onChange={v => u('types', v)} /></Field>
      <Field label="Locations" hint="Empty = all"><ChipSel value={f.locations} options={s.settings.masters.locations} onChange={v => u('locations', v)} /></Field>
      <div className="row spanAll" style={{ gap: 26 }}><span className="row sm"><Toggle on={f.active} onChange={v => u('active', v)} />Active</span><span className="row sm"><Toggle on={f.isDefault} onChange={v => u('isDefault', v)} />Default (fallback when no rule matches)</span><span className="row sm"><Toggle on={f.buddy} onChange={v => u('buddy', v)} />Buddy mandatory</span></div>
      {conflict && <div className="note amber spanAll"><Icon n="alert" s={16} />“{conflict.name}” has the same applicability. The most specific template is recommended first — consider narrowing the rules.</div>}
    </div></div>}
    {tab === 'content' && <div className="grid g2">
      <div className="card pad"><div className="row"><div className="sect-t">Policies to acknowledge</div><span className="sp" /><Pill tone="teal">Synced</Pill></div>
        <div className="sm mut mb12">Leave policies sync from <b>Leave → Leave Setup → Create Policy</b> and attendance policies from <b>Attendance → Policy Rules → Add Policy</b>. Create them there — they appear here automatically.</div>
        <div className="col" style={{ gap: 9, maxHeight: 430, overflow: 'auto', paddingRight: 4 }}>{s.policies.filter(p => p.status === 'Active').map(p => <Check key={p.id} on={f.policies.includes(p.id)} onChange={v => u('policies', v ? [...f.policies, p.id] : f.policies.filter(x => x !== p.id))}>{p.name} {p.synced && <Pill tone="teal">{p.synced}</Pill>} {p.mand && <span className="xs mut">(mandatory)</span>}</Check>)}</div>
        {!s.policies.filter(p => p.status === 'Active').length && <Empty title="No policies yet" sub="Create leave / attendance policies in their modules — they sync here automatically." />}
      </div>
      <div className="card pad"><div className="sect-t">Selected policies <span className="tag">{f.policies.length}</span></div>
        <div className="sm mut mb12">These are auto-assigned for acknowledgement to every joiner on this template.</div>
        <div className="col" style={{ gap: 9 }}>{f.policies.map(pid => { const p = s.policies.find(x => x.id === pid); return p ? <div key={pid} className="list-row sm"><b style={{ flex: 1 }}>{p.name}</b>{p.synced && <Pill tone="teal">{p.synced}</Pill>}<button className="iconbtn" style={{ width: 26, height: 26 }} onClick={() => u('policies', f.policies.filter(x => x !== pid))}><Icon n="trash" s={13} /></button></div> : null; })}</div>
        {!f.policies.length && <Empty title="No policies selected" sub="Pick policies from the left — they will be auto-assigned to joiners." />}
      </div>
    </div>}
    {tab === 'more' && <div className="grid g2">
      <div className="card pad"><div className="sect-t">Induction & training sessions</div><div className="sm mut mb12">Joiners are auto-invited to the next scheduled occurrence.</div><div className="col" style={{ gap: 9 }}>{s.sessions.filter(x => !x.past).map(x => <Check key={x.id} on={f.sessions.includes(x.id)} onChange={v => u('sessions', v ? [...f.sessions, x.id] : f.sessions.filter(y => y !== x.id))}>{x.title} <Pill tone={x.mode === 'Virtual' ? 'purple' : 'blue'}>{x.mode}</Pill></Check>)}</div></div>
      <div className="card pad"><div className="sect-t">Follow-up reviews</div><div className="sm mut mb12">Review tasks are scheduled at these offsets after joining, owned by the reporting manager.</div><ChipSel value={f.reviews.map(String)} options={['30', '45', '60', '90', '180']} onChange={v => u('reviews', v.map(Number).sort((a, b) => a - b))} />
        {f.reviews.some(r => r > f.duration) && <div className="note amber mt12"><Icon n="alert" s={16} />Some reviews fall after the {f.duration}-day duration. Consider increasing the duration.</div>}</div>
    </div>}
  </div>;
}

/* ---------------- SETTINGS ---------------- */
const APPROVER_TYPES = [
  { v: 'tenant_admin', l: 'Tenant Admin' }, { v: 'hr_admin', l: 'HR Admin' }, { v: 'department_head', l: 'Department Head (HOD)' },
  { v: 'reporting_manager', l: 'Reporting Manager' }, { v: 'finance', l: 'Finance' }, { v: 'specific_user', l: 'Specific person…' },
];
function SettingsPage({ s }) {
  const [tab, setTab] = useState('general'); const [f, setF] = useState(() => structuredClone(s.settings)); const [e, setE] = useState({});
  // ── Dynamic approval workflow (same engine as Requisition approvals) ──
  const [tiers, setTiers] = useState(() => structuredClone(s.sync?.approvalWorkflow?.tiers || [{ tier: 1, approverType: 'tenant_admin', approverUserId: null, label: 'Tenant Admin' }]));
  const [wfDirty, setWfDirty] = useState(false); const [wfSaving, setWfSaving] = useState(false);
  const [wfMsg, setWfMsg] = useState('');
  const saveWorkflow = async () => {
    setWfSaving(true); setWfMsg('');
    try {
      const { getAuthHeaders } = await import('@/lib/token-storage');
      let cid = null; try { cid = (await import('@/store/companyContextStore')).useCompanyContextStore.getState().effectiveCompanyId?.() || null; } catch (err) { /* not hydrated */ }
      const res = await fetch('/api/genspark-onboarding/settings' + (cid ? `?companyId=${encodeURIComponent(cid)}` : ''), {
        method: 'PUT', headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) }, credentials: 'include',
        body: JSON.stringify({ tiers: tiers.map((t, i) => ({ tier: i + 1, approverType: t.approverType, approverUserId: t.approverUserId || null, label: t.label || APPROVER_TYPES.find(a => a.v === t.approverType)?.l || '' })) }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok) { setWfMsg(j?.error || 'Failed to save workflow'); toast(j?.error || 'Failed to save workflow', 'err'); }
      else { setWfDirty(false); setWfMsg('Saved — applies to new onboarding submissions'); toast('Approval workflow saved — ' + tiers.length + ' tier(s)'); if (j?.approvalWorkflow?.tiers) OB.setSync({ ...(s.sync || {}), approvalWorkflow: j.approvalWorkflow }); }
    } catch (err) { setWfMsg('Network error while saving'); toast('Network error while saving workflow', 'err'); }
    setWfSaving(false);
  };
  const moveTier = (i, dir) => { const a = [...tiers]; const j = i + dir; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; setTiers(a); setWfDirty(true); };
  const dirty = JSON.stringify(f) !== JSON.stringify(s.settings);
  const u = (sec, k, v) => { setF(p => ({ ...p, [sec]: { ...p[sec], [k]: v } })); setE(p => ({ ...p, [k]: '' })); };
  const save = () => { const er = validate({ ...f.general, ...f.notif, ...f.payroll }, { duration: { req: 1, min: 15, label: 'Overall duration', fn: v => +v > 365 ? 'Maximum 365 days' : '' }, preboard: { req: 1, min: 1, label: 'Pre-boarding window' }, idPrefix: { req: 1, label: 'ID prefix' }, reminderBefore: { min: 0, label: 'Reminder' }, escalateAfter: { min: 1, label: 'Escalation' }, cutoffDay: { fn: v => +v < 1 || +v > 28 ? 'Cut-off day must be 1–28' : '' } }); const slaSum = f.workflow.stages.filter(x => x.on && x.name !== 'Integration & Follow-up Reviews').length; setE(er); if (Object.keys(er).length) { toast('Please fix the highlighted fields', 'err'); return; } OB.saveSettings(f); };
  const TABS = [['general', 'General & Timeline', 'clock'], ['workflow', 'Workflow Stages', 'route'], ['approval', 'Approval Workflow', 'sliders'], ['notif', 'Notifications & Escalation', 'bell'], ['bgv', 'BGV & Documents', 'shieldCheck'], ['payroll', 'Payroll Rules', 'wallet'], ['training', 'Training & Meetings', 'video'], ['portal', 'Employee Portal', 'user'], ['masters', 'Master Data', 'list'], ['roles', 'Roles & Access', 'lock']];
  const Row = ({ t, d, children }) => <div className="row" style={{ padding: '13px 0', borderBottom: '1px solid var(--bd2)', gap: 20 }}><div style={{ flex: 1 }}><div className="sb">{t}</div>{d && <div className="xs mut" style={{ marginTop: 2 }}>{d}</div>}</div><div style={{ minWidth: 240, display: 'flex', justifyContent: 'flex-end' }}>{children}</div></div>;
  const g = f.general, w = f.workflow, n = f.notif, p = f.payroll, tr = f.training;
  const MasterList = ({ k, label }) => { const [v, setV] = useState(''); return <div className="card pad"><b>{label}</b><div className="chipsel mt12">{f.masters[k].map(x => <span key={x} className="on">{x}<Icon n="x" s={11} style={{ cursor: 'pointer' }} onClick={() => u('masters', k, f.masters[k].filter(y => y !== x))} /></span>)}</div><div className="row mt12"><Inp value={v} onChange={x => setV(x.target.value)} placeholder={`Add ${label.toLowerCase().replace(/s$/, '')}`} /><Btn icon="plus" onClick={() => { if (!v.trim() || f.masters[k].includes(v.trim())) { toast(v.trim() ? 'Already exists' : 'Enter a value', 'err'); return; } u('masters', k, [...f.masters[k], v.trim()]); setV(''); }}>Add</Btn></div></div>; };
  return <div>
    <PageHead crumbs={['Settings']} icon="settings" title="Onboarding Settings" sub="All module configuration in one place — timeline, workflow, approvals, notifications, rules, masters and access" right={<>{dirty && <Pill tone="amber" dot>Unsaved changes</Pill>}<Btn disabled={!dirty} onClick={() => setF(structuredClone(s.settings))}>Discard</Btn><Btn v="primary" icon="save" disabled={!dirty} onClick={save}>Save Settings</Btn></>} />
    <div className="grid" style={{ gridTemplateColumns: '230px 1fr', alignItems: 'start' }}>
      <div className="card" style={{ padding: 6, position: 'sticky', top: 0 }}>{TABS.map(([id, l, i]) => <div key={id} className="mi" style={{ background: tab === id ? 'var(--gL)' : null, color: tab === id ? 'var(--g)' : null, fontWeight: tab === id ? 700 : 500, padding: '10px 12px' }} onClick={() => setTab(id)}><Icon n={i} s={16} />{l}</div>)}</div>
      <div className="card pad">
        {tab === 'general' && <><h3 className="mb12">General & Overall Timeline</h3>
          <div className="card pad mb16" style={{ background: '#f6fbf8' }}><div className="b mb12">Onboarding timeline</div>
            <div className="row" style={{ height: 46, borderRadius: 10, overflow: 'hidden', fontSize: 11.5, fontWeight: 700, color: '#fff' }}>
              <div style={{ flex: g.preboard, background: '#2f6bd8', display: 'grid', placeItems: 'center', minWidth: 80 }}>Pre-boarding · {g.preboard}d</div>
              <div style={{ width: 54, background: '#15965f', display: 'grid', placeItems: 'center' }}>Day 1</div>
              <div style={{ flex: +g.duration || 1, background: 'linear-gradient(90deg,#22b573,#0d8a8a)', display: 'grid', placeItems: 'center' }}>Integration · {g.duration} days → HR closure</div></div>
            <div className="row xs mut mt8"><span>DOJ − {g.preboard}d</span><span className="sp" /><span>DOJ</span><span className="sp" /><span>DOJ + {g.duration}d</span></div></div>
          <div className="fgrid f3">
            <Field label="Overall onboarding duration (days)" req err={e.duration} hint="Default for new templates & joiners"><Inp type="number" value={g.duration} bad={e.duration} onChange={x => u('general', 'duration', +x.target.value)} /></Field>
            <Field label="Pre-boarding window (days before DOJ)" req err={e.preboard}><Inp type="number" value={g.preboard} bad={e.preboard} onChange={x => u('general', 'preboard', +x.target.value)} /></Field>
            <Field label="Probation period (months)"><Sel value={String(g.probation)} onChange={v => u('general', 'probation', +v)} options={['3', '6', '12']} /></Field>
            <Field label="Onboarding ID prefix" req err={e.idPrefix}><Inp value={g.idPrefix} bad={e.idPrefix} onChange={x => u('general', 'idPrefix', x.target.value)} /></Field>
            <Field label="Employee ID prefix"><Inp value={g.empPrefix} onChange={x => u('general', 'empPrefix', x.target.value)} /></Field>
            <Field label="Time zone"><Sel value={g.timezone} onChange={v => u('general', 'timezone', v)} options={['Asia/Kolkata (IST)', 'Asia/Dubai (GST)', 'Europe/London (GMT)']} /></Field></div>
          <Row t="Count due dates in working days only" d="Skips weekends & holidays when computing task due dates"><Toggle on={g.workingDaysOnly} onChange={v => u('general', 'workingDaysOnly', v)} /></Row>
          <Row t="Auto-start onboarding when offer is accepted" d="Skips the manual Start step using the recommended template"><Toggle on={g.autoStartOnAccept} onChange={v => u('general', 'autoStartOnAccept', v)} /></Row>
          <Row t="Enable joiner self-service portal" d="Joiners log in before Day 1 to upload documents, sign policies etc."><Toggle on={g.portalAccess} onChange={v => u('general', 'portalAccess', v)} /></Row></>}
        {tab === 'workflow' && <><h3 className="mb12">Workflow Stages & Approvals</h3>
          <table className="t mb16"><thead><tr><th>#</th><th>Stage</th><th>SLA (days)</th><th>Stage owner</th><th>Enabled</th></tr></thead><tbody>{w.stages.map((x, i) => <tr key={x.name}><td>{i + 1}</td><td className="sb">{x.name}</td><td style={{ width: 120 }}><Inp type="number" value={x.sla} onChange={ev => { const a = [...w.stages]; a[i] = { ...x, sla: +ev.target.value }; u('workflow', 'stages', a); }} /></td><td style={{ width: 200 }}><Sel value={x.owner} onChange={v => { const a = [...w.stages]; a[i] = { ...x, owner: v }; u('workflow', 'stages', a); }} options={OWNER_ROLES} /></td><td><Toggle on={x.on} disabled={i === 0 || i === w.stages.length - 1} onChange={v => { const a = [...w.stages]; a[i] = { ...x, on: v }; u('workflow', 'stages', a); }} /></td></tr>)}</tbody></table>
          <Row t="Approval required to start onboarding" d={`Dynamic workflow decides the approver chain — ${s.sync?.approvalWorkflow?.tiers?.map(t => t.label || t.approverType).join(' → ') || s.settings.workflow.startApprover}`}><div className="row"><Toggle on={w.approvalToStart} onChange={v => u('workflow', 'approvalToStart', v)} /><a className="lnk" onClick={() => setTab('approval')}>Configure workflow</a></div></Row>
          <Row t="HR completion review before closing" d="Onboarding is closed only after HR approves the final review"><div className="row"><Toggle on={w.closureApproval} onChange={v => u('workflow', 'closureApproval', v)} />{w.closureApproval && <Sel value={w.closureApprover} onChange={v => u('workflow', 'closureApprover', v)} options={['HR Manager', 'HR Head']} style={{ width: 160 }} />}</div></Row>
          <Row t="BGV must be Clear before Day 1"><Toggle on={w.bgvBeforeJoin} onChange={v => u('workflow', 'bgvBeforeJoin', v)} /></Row>
          <Row t="Allow joining with BGV in progress (conditional)" d="Joiner may start; employment is subject to BGV clearance"><Toggle on={w.allowJoinPendingBgv} onChange={v => u('workflow', 'allowJoinPendingBgv', v)} /></Row>
          <Row t="Auto-submit for HR review when all mandatory tasks complete"><Toggle on={w.autoCloseOnAllDone} onChange={v => u('workflow', 'autoCloseOnAllDone', v)} /></Row></>}
        {tab === 'approval' && <><h3 className="mb12">Dynamic Approval Workflow — Start Onboarding</h3>
          <div className="note mb16"><Icon n="info" s={16} />Same configurable engine as Requisition approvals. Build the approval chain for <b>&nbsp;“Submit for Approval”&nbsp;</b> when starting onboarding — add, edit, reorder or remove any level. Saved for the whole tenant. Current default: <b>&nbsp;Tier 1 = Tenant Admin</b>.</div>
          <div className="col" style={{ gap: 10 }}>
            {tiers.map((t, i) => <div key={i} className="card row" style={{ padding: 12, gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="pill dark">Tier {i + 1}</span>
              <div style={{ minWidth: 220, flex: 1 }}><Sel value={t.approverType} onChange={v => { const a = [...tiers]; a[i] = { ...t, approverType: v, approverUserId: v === 'specific_user' ? a[i].approverUserId : null }; setTiers(a); setWfDirty(true); }} options={APPROVER_TYPES.map(x => ({ value: x.v, label: x.l }))} /></div>
              {t.approverType === 'specific_user' && <div style={{ minWidth: 220, flex: 1 }}><Sel value={t.approverUserId || ''} onChange={v => { const a = [...tiers]; a[i] = { ...t, approverUserId: v || null }; setTiers(a); setWfDirty(true); }} options={(s.sync?.employees || []).filter(x => x.userId).map(x => ({ value: x.userId, label: `${x.name}${x.designation ? ' — ' + x.designation : ''}` }))} placeholder="Pick the approver" /></div>}
              <div style={{ minWidth: 180 }}><Inp value={t.label || ''} placeholder="Display label (optional)" onChange={ev => { const a = [...tiers]; a[i] = { ...t, label: ev.target.value }; setTiers(a); setWfDirty(true); }} /></div>
              <div className="row" style={{ gap: 4 }}><button className="iconbtn" title="Move up" disabled={i === 0} onClick={() => moveTier(i, -1)}>↑</button><button className="iconbtn" title="Move down" disabled={i === tiers.length - 1} onClick={() => moveTier(i, 1)}>↓</button><button className="iconbtn" disabled={tiers.length <= 1} onClick={() => { setTiers(tiers.filter((_, j) => j !== i)); setWfDirty(true); }}><Icon n="trash" s={14} /></button></div>
            </div>)}
          </div>
          <div className="row mt16">
            <Btn icon="plus" onClick={() => { setTiers([...tiers, { tier: tiers.length + 1, approverType: 'hr_admin', approverUserId: null, label: '' }]); setWfDirty(true); }}>Add approval tier</Btn>
            <Btn icon="refresh" disabled={!wfDirty} onClick={() => { setTiers(structuredClone(s.sync?.approvalWorkflow?.tiers || [{ tier: 1, approverType: 'tenant_admin', approverUserId: null, label: 'Tenant Admin' }])); setWfDirty(false); }}>Discard changes</Btn>
            <span className="sp" />
            {wfMsg && <span className="sm" style={{ color: wfMsg.startsWith('Saved') ? 'var(--g)' : 'var(--red)' }}>{wfMsg}</span>}
            <Btn v="primary" icon="save" disabled={!wfDirty || wfSaving} onClick={saveWorkflow}>{wfSaving ? 'Saving…' : 'Save Approval Workflow'}</Btn>
          </div>
          <div className="note amber mt16"><Icon n="alert" s={16} />Tier 1 approves first when HR clicks <b>&nbsp;Submit for Approval&nbsp;</b> on Start Onboarding. Later tiers can be wired into multi-level sign-offs as the flow expands.</div></>}
        {tab === 'notif' && <><h3 className="mb12">Notifications, Reminders & Escalation</h3>
          <div className="fgrid f3 mb12"><Field label="First reminder (days before due)" err={e.reminderBefore}><Inp type="number" value={n.reminderBefore} onChange={x => u('notif', 'reminderBefore', +x.target.value)} /></Field><Field label="Repeat reminder every (days)"><Inp type="number" value={n.reminderRepeat} onChange={x => u('notif', 'reminderRepeat', +x.target.value)} /></Field><Field label="Escalate after overdue (days)" err={e.escalateAfter}><Inp type="number" value={n.escalateAfter} bad={e.escalateAfter} onChange={x => u('notif', 'escalateAfter', +x.target.value)} /></Field>
            <Field label="Escalate to"><Sel value={n.escalateTo} onChange={v => u('notif', 'escalateTo', v)} options={['Reporting Manager', 'HR Manager', 'HR Head']} /></Field><Field label="Digest email"><Sel value={n.digest} onChange={v => u('notif', 'digest', v)} options={['Off', 'Daily', 'Weekly']} /></Field><Field label="Channels"><ChipSel value={n.channels} options={['Email', 'In-app', 'SMS', 'WhatsApp', 'Slack']} onChange={v => u('notif', 'channels', v)} /></Field></div>
          <Row t="Send welcome email when onboarding starts"><Toggle on={n.welcomeEmail} onChange={v => u('notif', 'welcomeEmail', v)} /></Row>
          <Row t="Send calendar invites for sessions & reviews"><Toggle on={n.calendarInvites} onChange={v => u('notif', 'calendarInvites', v)} /></Row>
          <Row t="Notify manager & team on joiner's Day 1"><Toggle on={n.notifyManagerOnJoin} onChange={v => u('notif', 'notifyManagerOnJoin', v)} /></Row>
          <div className="sect-t mt16">Email templates</div>{['Welcome & portal invite', 'Document reminder', 'Task assigned', 'Task overdue escalation', 'Induction invite (with meeting link)', 'Review due'].map(x => <div key={x} className="list-row"><Icon n="mail" s={16} c="#6b7b88" /><span className="sb sm" style={{ flex: 1 }}>{x}</span><Btn size="xs" icon="edit" onClick={() => toast('Email template editor — available in build', 'info')}>Edit</Btn></div>)}</>}
        {tab === 'bgv' && <><h3 className="mb12">BGV & Documents</h3><div className="fgrid f3 mb12"><Field label="Default BGV vendor"><Sel value={f.bgv.defaultVendor} onChange={v => u('bgv', 'defaultVendor', v)} options={f.bgv.vendors} /></Field><Field label="Standard TAT (days)"><Inp type="number" value={f.bgv.tat} onChange={x => u('bgv', 'tat', +x.target.value)} /></Field></div>
          <Field label="Empanelled vendors"><ChipSel value={f.bgv.vendors} options={['AuthBridge', 'SpringVerify', 'IDfy', 'First Advantage', 'In-house HR']} onChange={v => u('bgv', 'vendors', v)} /></Field>
          <Row t="Joiner digital consent required before BGV"><Toggle on={f.bgv.consentRequired} onChange={v => u('bgv', 'consentRequired', v)} /></Row>
          <div className="mt16"><MasterList k="docTypes" label="Document Types" /></div></>}
        {tab === 'payroll' && <><h3 className="mb12">Payroll Rules</h3><div className="fgrid f3"><Field label="Monthly payroll cut-off day" err={e.cutoffDay}><Inp type="number" value={p.cutoffDay} bad={e.cutoffDay} onChange={x => u('payroll', 'cutoffDay', +x.target.value)} /></Field><Field label="Basic (% of CTC)"><Inp type="number" value={p.basicPct} onChange={x => u('payroll', 'basicPct', +x.target.value)} /></Field><Field label="HRA (% of Basic)"><Inp type="number" value={p.hraPct} onChange={x => u('payroll', 'hraPct', +x.target.value)} /></Field><Field label="Default tax regime"><Sel value={p.defaultRegime} onChange={v => u('payroll', 'defaultRegime', v)} options={['New Regime', 'Old Regime']} /></Field><Field label="Default PT state"><Sel value={p.ptState} onChange={v => u('payroll', 'ptState', v)} options={['Karnataka', 'Maharashtra', 'Telangana', 'Tamil Nadu']} /></Field><Field label="Payroll setup approver"><Sel value={p.approver} onChange={v => u('payroll', 'approver', v)} options={['Payroll Manager', 'Finance Controller', 'HR Manager']} /></Field></div>
          <Row t="PF applicable by default"><Toggle on={p.pfApplicable} onChange={v => u('payroll', 'pfApplicable', v)} /></Row><Row t="Cap PF wage at ₹15,000"><Toggle on={p.pfCap} onChange={v => u('payroll', 'pfCap', v)} /></Row></>}
        {tab === 'training' && <><h3 className="mb12">Training & Virtual Meetings</h3><Field label="Allowed meeting platforms"><ChipSel value={tr.platforms} options={['Microsoft Teams', 'Zoom', 'Google Meet', 'Webex']} onChange={v => u('training', 'platforms', v)} /></Field>
          <div className="fgrid f3 mt12"><Field label="Default platform for virtual sessions"><Sel value={tr.defaultPlatform} onChange={v => u('training', 'defaultPlatform', v)} options={tr.platforms} /></Field><Field label="Send meeting link reminder (mins before)"><Inp type="number" value={tr.linkReminderMins} onChange={x => u('training', 'linkReminderMins', +x.target.value)} /></Field><Field label="Min. attendance to complete induction (%)"><Inp type="number" value={tr.attendanceThreshold} onChange={x => u('training', 'attendanceThreshold', +x.target.value)} /></Field></div>
          <Row t="Auto-invite joiners to template sessions"><Toggle on={tr.autoAssignInduction} onChange={v => u('training', 'autoAssignInduction', v)} /></Row>
          <Row t="Calendar integration" d="Create meetings directly in Microsoft 365 / Google Workspace"><Btn size="sm" icon="link" onClick={() => toast('Microsoft 365 connected', 'info')}>Connect</Btn></Row></>}
        {tab === 'portal' && <><h3 className="mb12">Employee (Joiner) Portal</h3><Field label="Welcome message"><TA value={f.portal.welcomeMsg} onChange={x => u('portal', 'welcomeMsg', x.target.value)} /></Field>
          <Row t="Show buddy & manager details"><Toggle on={f.portal.showBuddy} onChange={v => u('portal', 'showBuddy', v)} /></Row><Row t="Show induction schedule & meeting links"><Toggle on={f.portal.showSchedule} onChange={v => u('portal', 'showSchedule', v)} /></Row><Row t="Allow document upload"><Toggle on={f.portal.allowDocUpload} onChange={v => u('portal', 'allowDocUpload', v)} /></Row><Row t="Allow bank & tax self-entry"><Toggle on={f.portal.allowPayrollSelf} onChange={v => u('portal', 'allowPayrollSelf', v)} /></Row><Row t="Ask for onboarding experience feedback"><Toggle on={f.portal.survey} onChange={v => u('portal', 'survey', v)} /></Row></>}
        {tab === 'masters' && <><h3 className="mb12">Master Data</h3><div className="grid g2"><MasterList k="depts" label="Departments" /><MasterList k="locations" label="Locations" /><MasterList k="empTypes" label="Employment Types" /><MasterList k="taskCats" label="Task Categories" /><MasterList k="assetCats" label="Asset Categories" /></div></>}
        {tab === 'roles' && <><h3 className="mb12">Roles & Access</h3><table className="t"><thead><tr><th>Role</th>{['View onboardings', 'Start onboarding', 'Approve', 'Work on tasks', 'Configure', 'Reports'].map(x => <th key={x} style={{ textAlign: 'center' }}>{x}</th>)}</tr></thead><tbody>{Object.entries(f.roles).map(([r, v]) => <tr key={r}><td className="sb">{r}</td>{['view', 'start', 'approve', 'tasks', 'config', 'reports'].map(k => <td key={k} style={{ textAlign: 'center' }}><span style={{ display: 'inline-flex' }}><Check on={v[k]} onChange={x => { if (r === 'HR Admin' && k === 'config') { toast('HR Admin must keep configuration access', 'err'); return; } u('roles', r, { ...v, [k]: x }); }} /></span></td>)}</tr>)}</tbody></table>
          <div className="note mt12"><Icon n="info" s={16} />Managers, buddies and IT see only the joiners/tasks assigned to them. New Joiners only see their own portal.</div></>}
      </div>
    </div>
  </div>;
}

/* ---------------- REPORTS ---------------- */
const REPORTS = [
  { id: 'status', name: 'Onboarding Status Summary', cat: 'Operational', icon: 'list', desc: 'Every joiner with stage, progress, pending & overdue tasks.' },
  { id: 'tasks', name: 'Task Completion & SLA', cat: 'Operational', icon: 'clipboard', desc: 'Tasks by owner, on-time vs late, average delay.' },
  { id: 'overdue', name: 'Overdue & Escalations', cat: 'Operational', icon: 'alert', desc: 'All overdue tasks with owner and days late.' },
  { id: 'bgv', name: 'Documents & BGV Status', cat: 'Compliance', icon: 'shieldCheck', desc: 'Document verification and BGV case status by joiner.' },
  { id: 'policy', name: 'Policy Acknowledgement Audit', cat: 'Compliance', icon: 'fileCheck', desc: 'Who acknowledged which policy version and when.' },
  { id: 'assets', name: 'Asset & IT Readiness', cat: 'Operational', icon: 'laptop', desc: 'Day-1 readiness: accounts, laptop, acknowledgement.' },
  { id: 'training', name: 'Induction Attendance', cat: 'Engagement', icon: 'cap', desc: 'Session-wise attendance including virtual sessions.' },
  { id: 'reviews', name: '30-60-90 Review Outcomes', cat: 'Engagement', icon: 'calendar', desc: 'Review outcomes, at-risk joiners and action plans.' },
  { id: 'tth', name: 'Time-to-Productivity & Duration', cat: 'Analytics', icon: 'clock', desc: 'Average days to complete onboarding by department.' },
  { id: 'nps', name: 'Onboarding Experience (eNPS)', cat: 'Engagement', icon: 'star', desc: 'Joiner feedback scores and comments.' },
];
function ReportsPage({ s }) {
  const [sel, setSel] = useState('status'); const [f, setF] = useState({ dept: '', from: '2026-10-01', to: TODAY, loc: '' }); const [cat, setCat] = useState(''); const [sch, setSch] = useState(false);
  const O = s.onb.filter(o => !['Rejected'].includes(o.status) && (!f.dept || o.dept === f.dept) && (!f.loc || o.loc === f.loc) && o.doj >= f.from && o.doj <= addDays(f.to, 60));
  const data = useMemo(() => buildReport(sel, s, O), [sel, s, f]);
  const R = REPORTS.find(r => r.id === sel);
  const comp = O.filter(o => o.status === 'Completed'); const avgDur = comp.length ? Math.round(comp.reduce((a, o) => a + diffDays(o.closedOn || TODAY, o.doj), 0) / comp.length) : 0;
  const allT = s.tasks.filter(t => O.find(o => o.id === t.onb)); const doneT = allT.filter(t => t.status === 'Completed'); const onTime = doneT.length ? Math.round(doneT.filter(t => !t.done || t.done <= t.due).length / doneT.length * 100) : 0;
  const nps = s.survey.length ? (s.survey.reduce((a, x) => a + x.score, 0) / s.survey.length).toFixed(1) : '—';
  return <div>
    <PageHead crumbs={['Reports']} icon="chart" title="Onboarding Reports" sub="Pick a report, set filters, preview, then export in Excel, CSV or PDF — or schedule it by email" right={<Btn icon="clock" onClick={() => setSch(true)}>Schedule Report</Btn>} />
    <div className="grid g4 mb16">
      <Kpi2 icon="users" tone="green" l="Joiners in period" v={O.length} />
      <Kpi2 icon="clock" tone="blue" l="Avg. onboarding duration" v={avgDur ? avgDur + ' days' : '—'} />
      <Kpi2 icon="checkCircle" tone="teal" l="Tasks done on time" v={onTime + '%'} />
      <Kpi2 icon="star" tone="amber" l="Experience score" v={nps + ' / 5'} />
    </div>
    <div className="grid" style={{ gridTemplateColumns: '300px 1fr', alignItems: 'start' }}>
      <div className="card"><div className="row" style={{ padding: 10 }}><Seg value={cat} onChange={setCat} options={[{ value: '', label: 'All' }, 'Operational', 'Compliance', 'Engagement']} /></div>
        {REPORTS.filter(r => !cat || r.cat === cat).map(r => <div key={r.id} onClick={() => setSel(r.id)} className="row" style={{ padding: '11px 14px', cursor: 'pointer', borderTop: '1px solid var(--bd2)', background: sel === r.id ? 'var(--gL)' : null, alignItems: 'flex-start' }}><Icon n={r.icon} s={17} c={sel === r.id ? '#15965f' : '#6b7b88'} /><div><div className="sb sm" style={{ color: sel === r.id ? 'var(--g)' : null }}>{r.name}</div><div className="xs mut">{r.desc}</div></div></div>)}</div>
      <div className="col" style={{ gap: 14 }}>
        <div className="filterbar" style={{ margin: 0 }}><div><div className="b">{R.name}</div><div className="xs mut">{R.cat} · {data.rows.length} rows</div></div><span className="sp" />
          <FSel icon="building" label="Department" value={f.dept} options={DEPTS} onChange={v => setF({ ...f, dept: v })} /><FSel icon="map" label="Location" value={f.loc} options={LOCATIONS} onChange={v => setF({ ...f, loc: v })} />
          <div className="fsel"><span className="fi"><Icon n="calendar" s={16} /></span><div><div className="ft">Joining from</div><input type="date" style={{ border: 0, outline: 0, fontWeight: 600, fontSize: 12 }} value={f.from} onChange={e => setF({ ...f, from: e.target.value })} /></div></div>
          <div className="fsel"><span className="fi"><Icon n="calendar" s={16} /></span><div><div className="ft">to</div><input type="date" style={{ border: 0, outline: 0, fontWeight: 600, fontSize: 12 }} value={f.to} onChange={e => setF({ ...f, to: e.target.value })} /></div></div>
          <Menu items={[{ label: 'Excel (.xls)', icon: 'grid', onClick: () => exportData(data.rows, data.cols, R.name, 'Excel') }, { label: 'CSV (.csv)', icon: 'file', onClick: () => exportData(data.rows, data.cols, R.name, 'CSV') }, { label: 'PDF (print-ready)', icon: 'printer', onClick: () => exportData(data.rows, data.cols, R.name, 'PDF') }]} trigger={<Btn v="primary" icon="download" iconR="chevDown">Export</Btn>} /></div>
        {data.chart && <div className="card pad"><div className="b mb12">{data.chart.title}</div><Bars data={data.chart.data} h={120} /></div>}
        <div className="card"><DataTable rows={data.rows} pageSize={10} rowKey="_k" cols={data.cols.map(c => ({ ...c, r: c.r || (r => c.x ? c.x(r) : r[c.k]) }))} /></div>
      </div>
    </div>
    <div className="card mt16"><div className="ch"><Icon n="clock" s={16} c="#15965f" />Scheduled Reports<span className="ca"><Btn size="xs" icon="plus" onClick={() => setSch(true)}>Add</Btn></span></div>
      <table className="t"><thead><tr><th>Report</th><th>Frequency</th><th>Format</th><th>Recipients</th><th>Next run</th><th /></tr></thead><tbody>{s.scheduled.map(x => <tr key={x.id}><td className="sb">{x.report}</td><td>{x.freq}</td><td><span className="tag">{x.fmt}</span></td><td className="sm">{x.to}</td><td>{fmtD(x.next)}</td><td><button className="iconbtn" onClick={() => OB.delSchedule(x.id)}><Icon n="trash" s={15} /></button></td></tr>)}{!s.scheduled.length && <tr><td colSpan={6}><Empty title="No scheduled reports" /></td></tr>}</tbody></table></div>
    {sch && <ScheduleModal def={R.name} onClose={() => setSch(false)} />}
  </div>;
}
function ScheduleModal({ def, onClose }) {
  const [f, setF] = useState({ report: def, freq: 'Weekly (Mon)', fmt: 'Excel', to: '' }); const [e, setE] = useState({});
  return <Modal title="Schedule Report" icon="clock" w={520} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" onClick={() => { const er = validate(f, { to: { req: 1, label: 'Recipients', fn: v => v.split(',').some(x => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.trim())) ? 'Enter valid comma-separated emails' : '' } }); setE(er); if (Object.keys(er).length) return; OB.addSchedule({ ...f, next: addDays(TODAY, 2) }); onClose(); }}>Schedule</Btn></>}>
    <div className="fgrid"><Field label="Report"><Sel value={f.report} onChange={v => setF({ ...f, report: v })} options={REPORTS.map(r => r.name)} /></Field><Field label="Frequency"><Seg value={f.freq} onChange={v => setF({ ...f, freq: v })} options={['Daily', 'Weekly (Mon)', 'Monthly (1st)']} /></Field><Field label="Format"><Seg value={f.fmt} onChange={v => setF({ ...f, fmt: v })} options={['Excel', 'CSV', 'PDF']} /></Field><Field label="Recipients" req err={e.to} hint="Comma-separated"><Inp value={f.to} bad={e.to} onChange={x => setF({ ...f, to: x.target.value })} placeholder="hr@technova.com, ceo@technova.com" /></Field></div>
  </Modal>;
}
function buildReport(id, s, O) {
  const k = (r, i) => ({ ...r, _k: i });
  if (id === 'status') return { rows: O.map((o, i) => k({ id: o.id, name: o.name, dept: o.dept, doj: fmtD(o.doj), manager: o.manager, stage: STAGES[stageOf(s, o)], p: progressOf(s, o) + '%', pend: onbTasks(s, o.id).filter(t => t.status !== 'Completed').length, over: onbTasks(s, o.id).filter(isOverdue).length, st: statusOf(s, o) }, i)), cols: [{ k: 'id', label: 'Onboarding ID' }, { k: 'name', label: 'Employee' }, { k: 'dept', label: 'Department' }, { k: 'doj', label: 'DOJ' }, { k: 'manager', label: 'Manager' }, { k: 'stage', label: 'Stage' }, { k: 'p', label: 'Completion' }, { k: 'pend', label: 'Pending' }, { k: 'over', label: 'Overdue' }, { k: 'st', label: 'Status', r: r => <Pill tone={STATUS_LABEL_TONE[r.st]}>{r.st}</Pill> }], chart: { title: 'Joiners by stage', data: STAGES.map(st => ({ l: st, v: O.filter(o => STAGES[stageOf(s, o)] === st).length })) } };
  if (id === 'tasks' || id === 'overdue') { const T = s.tasks.filter(t => O.find(o => o.id === t.onb) && (id === 'tasks' || isOverdue(t))); return { rows: T.map((t, i) => k({ id: t.id, name: onbName(s, t.onb), title: t.title, owner: t.owner, assignee: t.assignee, due: fmtD(t.due), st: isOverdue(t) ? 'Overdue' : t.status, late: isOverdue(t) ? diffDays(TODAY, t.due) : '' }, i)), cols: [{ k: 'id', label: 'Task ID' }, { k: 'name', label: 'Joiner' }, { k: 'title', label: 'Task' }, { k: 'owner', label: 'Owner Role' }, { k: 'assignee', label: 'Assignee' }, { k: 'due', label: 'Due' }, { k: 'late', label: 'Days Late' }, { k: 'st', label: 'Status', r: r => <Pill s={r.st} /> }], chart: { title: id === 'tasks' ? 'Open tasks by owner role' : 'Overdue by owner role', data: OWNER_ROLES.map(r => ({ l: r, v: T.filter(t => t.owner === r && t.status !== 'Completed').length })).filter(x => x.v), } }; }
  if (id === 'bgv') return { rows: O.map((o, i) => k({ name: o.name, id: o.id, docs: docStatus(o), vendor: o.bgv.vendor || '—', case: o.bgv.caseId || '—', bgv: o.bgv.status, init: o.bgv.initiated ? fmtD(o.bgv.initiated) : '—' }, i)), cols: [{ k: 'id', label: 'Onboarding ID' }, { k: 'name', label: 'Employee' }, { k: 'docs', label: 'Documents', r: r => <Pill s={r.docs} /> }, { k: 'vendor', label: 'Vendor' }, { k: 'case', label: 'Case ID' }, { k: 'init', label: 'Initiated' }, { k: 'bgv', label: 'BGV Status', r: r => <Pill s={r.bgv} /> }], chart: { title: 'BGV status', data: ['Not Started', 'In Progress', 'Discrepancy', 'Clear'].map(x => ({ l: x, v: O.filter(o => o.bgv.status === x).length })) } };
  if (id === 'policy') { const rows = O.flatMap(o => o.policies.map(p => ({ o, p, pol: s.policies.find(x => x.id === p.id) || {} }))).map((x, i) => k({ name: x.o.name, pol: x.pol.name, ver: x.pol.ver, st: x.p.status, on: x.p.on && x.p.status === 'Acknowledged' ? fmtD(x.p.on) : '', sig: x.p.status === 'Acknowledged' ? x.p.sig : '', ip: x.p.status === 'Acknowledged' ? '10.20.' + (i % 50) + '.' + (i * 7 % 255) : '' }, i)); return { rows, cols: [{ k: 'name', label: 'Employee' }, { k: 'pol', label: 'Policy' }, { k: 'ver', label: 'Version' }, { k: 'st', label: 'Status', r: r => <Pill s={r.st} /> }, { k: 'on', label: 'Acknowledged On' }, { k: 'sig', label: 'E-Signature' }, { k: 'ip', label: 'IP Address' }] }; }
  if (id === 'assets') return { rows: O.map((o, i) => { const lap = s.assets.find(a => a.to === o.id && a.cat === 'Laptop'); const it = s.it.find(r => r.onb === o.id); return k({ name: o.name, doj: fmtD(o.doj), it: it ? it.status : 'Not raised', asset: lap ? lap.name : '—', ack: lap ? lap.ack : '—', ready: moduleDone(s, o, 'it') && moduleDone(s, o, 'asset') ? 'Ready' : 'Not Ready' }, i); }), cols: [{ k: 'name', label: 'Employee' }, { k: 'doj', label: 'DOJ' }, { k: 'it', label: 'IT Accounts', r: r => <Pill s={r.it} /> }, { k: 'asset', label: 'Laptop' }, { k: 'ack', label: 'Acknowledged', r: r => <Pill s={r.ack} /> }, { k: 'ready', label: 'Day-1 Ready', r: r => <Pill tone={r.ready === 'Ready' ? 'green' : 'red'}>{r.ready}</Pill> }] };
  if (id === 'training') { const rows = s.sessions.flatMap(x => x.parts.filter(p => O.find(o => o.id === p)).map(p => ({ x, p }))).map((y, i) => k({ session: y.x.title, mode: y.x.mode, date: fmtD(y.x.date), name: onbName(s, y.p), link: y.x.mode !== 'In-person' ? y.x.platform : '—', att: y.x.att[y.p] || (y.x.date < TODAY ? 'Not marked' : 'Scheduled') }, i)); return { rows, cols: [{ k: 'session', label: 'Session' }, { k: 'mode', label: 'Mode' }, { k: 'link', label: 'Platform' }, { k: 'date', label: 'Date' }, { k: 'name', label: 'Joiner' }, { k: 'att', label: 'Attendance', r: r => <Pill s={r.att} tone={r.att === 'Attended' ? 'green' : r.att === 'Absent' ? 'red' : 'blue'} /> }], chart: { title: 'Invitations by mode', data: ['In-person', 'Virtual', 'Hybrid'].map(m => ({ l: m, v: rows.filter(r => r.mode === m).length })) } }; }
  if (id === 'reviews') { const rows = O.flatMap(o => o.reviews.map(r => ({ o, r }))).map((x, i) => k({ name: x.o.name, type: x.r.type + '-day', due: fmtD(x.r.due), reviewer: x.r.reviewer, st: x.r.status === 'Completed' ? 'Completed' : x.r.due < TODAY ? 'Overdue' : 'Scheduled', oc: x.r.outcome || '—', act: x.r.actions || '' }, i)); return { rows, cols: [{ k: 'name', label: 'Employee' }, { k: 'type', label: 'Review' }, { k: 'due', label: 'Due' }, { k: 'reviewer', label: 'Reviewer' }, { k: 'st', label: 'Status', r: r => <Pill s={r.st} /> }, { k: 'oc', label: 'Outcome' }, { k: 'act', label: 'Action Plan' }], chart: { title: 'Outcomes', data: ['On Track', 'Needs Support', 'At Risk'].map(x => ({ l: x, v: rows.filter(r => r.oc === x).length, c: x === 'On Track' ? '#22b573' : x === 'At Risk' ? '#e04848' : '#f0a020' })) } }; }
  if (id === 'tth') { const rows = DEPTS.map((d, i) => { const os = O.filter(o => o.dept === d); const c = os.filter(o => o.status === 'Completed'); return k({ dept: d, joiners: os.length, completed: c.length, avg: c.length ? Math.round(c.reduce((a, o) => a + diffDays(o.closedOn, o.doj), 0) / c.length) : '—', prog: os.length ? Math.round(os.reduce((a, o) => a + progressOf(s, o), 0) / os.length) + '%' : '—' }, i); }).filter(r => r.joiners); return { rows, cols: [{ k: 'dept', label: 'Department' }, { k: 'joiners', label: 'Joiners' }, { k: 'completed', label: 'Completed' }, { k: 'avg', label: 'Avg. Days to Complete' }, { k: 'prog', label: 'Avg. Progress' }], chart: { title: 'Joiners by department', data: rows.map(r => ({ l: r.dept, v: r.joiners })) } }; }
  if (id === 'nps') return { rows: s.survey.map((x, i) => k({ name: onbName(s, x.onb), at: x.at, score: x.score, text: x.text }, i)), cols: [{ k: 'name', label: 'Employee' }, { k: 'at', label: 'Survey' }, { k: 'score', label: 'Score (1-5)', r: r => <span className="stars">{[1, 2, 3, 4, 5].map(n => <span key={n} className={r.score >= n ? 'on' : ''} style={{ fontSize: 14 }}>★</span>)}</span> }, { k: 'text', label: 'Comment' }], chart: { title: 'Score distribution', data: [1, 2, 3, 4, 5].map(n => ({ l: n + '★', v: s.survey.filter(x => x.score === n).length })) } };
  return { rows: [], cols: [] };
}

export { TemplatesPage, SettingsPage, ReportsPage };
