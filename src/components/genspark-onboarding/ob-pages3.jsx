'use client';

/* Ported 1:1 from the approved Genspark prototype — do not hand-edit formatting. */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState, useEffect } from 'react';
import { TODAY, addDays, fmtD, fmtDS, inr, moduleDone, DEPTS, PEOPLE, OB } from './ob-store';
import { Icon, IconCircle, Emp, Btn, Pill, Field, Inp, Sel, TA, Toggle, Check, Seg, Tabs, FSel, SearchBox, RowMenu, Modal, Drawer, Confirm, toast, DataTable, PageHead, Kpi2, HowTo, Empty, Stepper, ExportBtn, validate } from './ob-ui';
import { activeOnb } from './ob-pages2';
import LeavePolicyForm from '@/components/leave/LeavePolicyForm';
import AttendancePolicyWizard from '@/components/attendance/AttendancePolicyWizard';
import { scopeQuery } from '@/components/emp-ui';

/* ===== Payroll Setup · Policy Acknowledgement · Training & Induction ===== */

/* ---------------- PAYROLL SETUP ---------------- */
const PAY_STEPS = ['Joiner Details', 'Bank Verification', 'Salary Structure', 'Statutory & Tax', 'Approval'];
function payStep(p) { if (p.status === 'Completed') return 5; if (p.status === 'Pending Approval') return 4; if (!p.empSubmitted) return 0; if (!p.bankVerified) return 1; if (!p.structure) return 2; if (!p.statutory) return 3; return 4; }
function salaryBreakup(ctc, set) {
  const m = ctc / 12, basic = m * set.basicPct / 100, hra = basic * set.hraPct / 100, pf = Math.min(basic, set.pfCap ? 15000 : basic) * 0.12;
  const special = Math.max(0, m - basic - hra - pf - 1600);
  return [['Basic', basic], ['House Rent Allowance', hra], ['Conveyance & Medical', 1600], ['Special Allowance', special], ['Employer PF', pf]];
}
function PayrollPage({ s, nav }) {
  const [q, setQ] = useState(''); const [fs, setFs] = useState(''); const [sel, setSel] = useState(null);
  const A = activeOnb(s).map(o => ({ ...o, _ps: payStep(o.payroll) })).filter(o => (o.name + o.id).toLowerCase().includes(q.toLowerCase()) && (!fs || o.payroll.status === fs));
  const cur = s.onb.find(o => o.id === sel);
  const cutoff = s.settings.payroll.cutoffDay;
  return <div>
    <PageHead crumbs={['Payroll Setup']} icon="wallet" title="Payroll Setup" sub="Get every joiner into the right payroll cycle — correct bank, salary and statutory details, approved before cut-off" right={<ExportBtn size="" rows={A} name="Payroll Setup Status" cols={[{ k: 'id', label: 'Onboarding ID' }, { k: 'name', label: 'Employee' }, { k: 'doj', label: 'DOJ', x: r => fmtD(r.doj) }, { k: 'ctc', label: 'CTC', x: r => r.ctc }, { k: 's', label: 'Payroll Status', x: r => r.payroll.status }, { k: 'step', label: 'Current Step', x: r => PAY_STEPS[Math.min(r._ps, 4)] }]} />} />
    <HowTo storageKey="pay" title="Payroll setup in 5 simple steps" steps={[{ t: 'Joiner submits', d: 'Bank, PAN, Aadhaar, UAN, tax regime via portal', who: 'New Joiner' }, { t: 'Verify bank', d: 'Penny-drop / cancelled cheque check', who: 'Payroll' }, { t: 'Salary structure', d: 'Auto-split from offer CTC', who: 'Payroll' }, { t: 'Statutory & tax', d: 'PF, ESI, PT, regime & pay group', who: 'Payroll' }, { t: 'Approve', d: `${s.settings.payroll.approver} approves; included in payroll run`, who: 'Payroll Manager' }]} />
    <div className="note mb16"><Icon n="calendar" s={16} />Payroll cut-off for this month is <b>&nbsp;{cutoff} Dec 2026</b>. Joiners approved after cut-off will be paid arrears in the next cycle.</div>
    <div className="grid g4 mb16">
      <Kpi2 icon="user" tone="amber" l="Waiting on Joiner" v={activeOnb(s).filter(o => !o.payroll.empSubmitted).length} onClick={() => setFs('Not Started')} />
      <Kpi2 icon="refresh" tone="blue" l="Setup In Progress" v={activeOnb(s).filter(o => o.payroll.status === 'In Progress').length} onClick={() => setFs('In Progress')} />
      <Kpi2 icon="clock" tone="purple" l="Pending Approval" v={activeOnb(s).filter(o => o.payroll.status === 'Pending Approval').length} onClick={() => setFs('Pending Approval')} />
      <Kpi2 icon="checkCircle" tone="green" l="Ready for Payroll" v={activeOnb(s).filter(o => o.payroll.status === 'Completed').length} onClick={() => setFs('Completed')} />
    </div>
    <div className="card"><div className="row" style={{ padding: 12, gap: 10 }}><SearchBox value={q} onChange={setQ} placeholder="Search employee…" /><FSel icon="flag" label="Status" value={fs} onChange={setFs} options={['Not Started', 'In Progress', 'Pending Approval', 'Completed']} /></div>
      <DataTable rows={A} onRow={o => setSel(o.id)} cols={[
        { k: 'name', label: 'Employee', r: o => <Emp name={o.name} sub={`${o.emp} · ${o.dept}`} /> }, { k: 'doj', label: 'DOJ', r: o => fmtD(o.doj) }, { k: 'ctc', label: 'Annual CTC', r: o => inr(o.ctc) },
        { k: '_ps', label: 'Progress', w: 260, r: o => <div className="row" style={{ gap: 3 }}>{PAY_STEPS.map((p, i) => <div key={p} title={p} style={{ flex: 1, height: 7, borderRadius: 4, background: i < o._ps ? '#15965f' : i === o._ps ? '#9bd8b8' : '#e5ebef' }} />)}<span className="xs mut" style={{ marginLeft: 6, whiteSpace: 'nowrap' }}>{o._ps >= 5 ? 'Done' : PAY_STEPS[o._ps]}</span></div> },
        { k: 'pg', label: 'Pay Group', r: o => o.payroll.payGroup }, { k: 's', label: 'Status', r: o => <Pill s={o.payroll.status} /> },
        { k: 'a', label: 'Action', nosort: true, stop: true, r: o => <Btn size="xs" v={o.payroll.status === 'Pending Approval' ? 'primary' : 'secondary'} onClick={() => setSel(o.id)}>{o.payroll.status === 'Pending Approval' ? 'Review & Approve' : o.payroll.status === 'Completed' ? 'View' : 'Continue Setup'}</Btn> }]} /></div>
    {cur && <PayrollDrawer s={s} o={cur} onClose={() => setSel(null)} />}
  </div>;
}
function PayrollDrawer({ s, o, onClose }) {
  const p = o.payroll; const cur = payStep(p); const [step, setStep] = useState(Math.min(cur, 4));
  const [f, setF] = useState(() => structuredClone(p)); const [e, setE] = useState({}); const [ret, setRet] = useState(false);
  useEffect(() => { setF(structuredClone(o.payroll)); }, [o.payroll.status, o.payroll.empSubmitted, o.payroll.bankVerified, o.payroll.structure, o.payroll.statutory]);
  const ub = (k, v) => { setF(x => ({ ...x, bank: { ...x.bank, [k]: v } })); setE(x => ({ ...x, [k]: '' })); };
  const brk = salaryBreakup(+f.ctc || 0, s.settings.payroll);
  const locked = p.status === 'Completed' || p.status === 'Pending Approval';
  const save0 = () => { const er = validate({ ...f, ...f.bank }, { holder: { req: 1, label: 'Account holder name' }, bank: { req: 1, label: 'Bank name' }, acc: { req: 1, label: 'Account number', pattern: /^\d{9,18}$/, msg: 'Account number must be 9–18 digits' }, ifsc: { req: 1, label: 'IFSC', pattern: /^[A-Z]{4}0[A-Z0-9]{6}$/, msg: 'IFSC format: 4 letters + 0 + 6 characters (e.g. HDFC0001234)' }, pan: { req: 1, label: 'PAN', pattern: /^[A-Z]{5}\d{4}[A-Z]$/, msg: 'PAN format: ABCDE1234F' }, uan: { pattern: /^\d{12}$/, msg: 'UAN must be 12 digits' } }); setE(er); if (Object.keys(er).length) return; OB.savePayroll(o.id, { ...f, empSubmitted: true, status: 'In Progress' }, 'Joiner details saved', 'Payroll details captured'); setStep(1); };
  return <Drawer w={860} onClose={onClose} title={`Payroll Setup — ${o.name}`} sub={`${o.emp} · ${o.title} · DOJ ${fmtD(o.doj)} · CTC ${inr(o.ctc)}`} icon="wallet" footer={<><Btn onClick={onClose}>Close</Btn><span className="sp" />
    {step === 0 && !locked && <Btn v="primary" icon="check" onClick={save0}>Save & Continue</Btn>}
    {step === 1 && !locked && <Btn v="primary" icon="checkCircle" disabled={!p.empSubmitted} onClick={() => { OB.savePayroll(o.id, { bankVerified: true }, 'Bank account verified', 'Bank account verified (penny-drop)'); setStep(2); }}>Mark Bank Verified</Btn>}
    {step === 2 && !locked && <Btn v="primary" icon="check" disabled={!p.bankVerified} onClick={() => { if (!(+f.ctc > 0)) { setE({ ctc: 'CTC is required' }); return; } OB.savePayroll(o.id, { ctc: +f.ctc, structure: true }, 'Salary structure confirmed', 'Salary structure confirmed'); setStep(3); }}>Confirm Structure</Btn>}
    {step === 3 && !locked && <Btn v="primary" icon="check" disabled={!p.structure} onClick={() => { if (!f.startMonth) { setE({ startMonth: 'Select first payroll month' }); return; } OB.savePayroll(o.id, { pf: f.pf, esi: f.esi, pt: f.pt, regime: f.regime, payGroup: f.payGroup, startMonth: f.startMonth, statutory: true }, 'Statutory details saved'); setStep(4); }}>Save & Continue</Btn>}
    {step === 4 && p.status !== 'Completed' && p.status !== 'Pending Approval' && <Btn v="primary" icon="send" disabled={!p.statutory} onClick={() => OB.savePayroll(o.id, { status: 'Pending Approval', submittedOn: TODAY }, `Sent to ${s.settings.payroll.approver} for approval`, 'Payroll setup submitted for approval')}>Submit for Approval</Btn>}
    {p.status === 'Pending Approval' && <><Btn v="danger" onClick={() => setRet(true)}>Send Back</Btn><Btn v="primary" icon="checkCircle" onClick={() => OB.savePayroll(o.id, { status: 'Completed', approvedOn: TODAY }, 'Payroll setup approved — included in next payroll run', 'Payroll setup approved')}>Approve</Btn></>}
  </>}>
    <div className="card pad mb12"><Stepper steps={PAY_STEPS} cur={cur} maxReached={Math.min(cur, 4)} onStep={setStep} /></div>
    {p.status === 'Completed' && <div className="note green mb12"><Icon n="checkCircle" s={16} />Approved on {fmtD(p.approvedOn)}. {o.name} is included in the {p.startMonth} payroll run.</div>}
    {p.status === 'Pending Approval' && <div className="note amber mb12"><Icon n="clock" s={16} />Submitted on {fmtD(p.submittedOn)} — waiting for {s.settings.payroll.approver}.</div>}
    <div className="card"><div className="ch"><span className="pill dark">Step {step + 1}</span>{PAY_STEPS[step]}</div><div className="cb" style={{ padding: 18 }}>
      {step === 0 && <>{!p.empSubmitted && <div className="note mb12"><Icon n="info" s={16} /><div style={{ flex: 1 }}>The joiner normally fills this in on their portal. You can also enter it on their behalf.</div><Btn size="xs" icon="send" onClick={() => OB.remind([o.id], 'bank & tax details')}>Remind joiner</Btn></div>}
        <div className="fgrid f3">
          <Field label="Account Holder Name" req err={e.holder}><Inp disabled={locked} value={f.bank.holder} bad={e.holder} onChange={x => ub('holder', x.target.value)} /></Field>
          <Field label="Bank Name" req err={e.bank}><Sel disabled={locked} value={f.bank.bank} bad={e.bank} onChange={v => ub('bank', v)} options={['HDFC Bank', 'ICICI Bank', 'State Bank of India', 'Axis Bank', 'Kotak Mahindra Bank']} placeholder="Select bank" /></Field>
          <Field label="Account Number" req err={e.acc}><Inp disabled={locked} value={f.bank.acc} bad={e.acc} onChange={x => ub('acc', x.target.value.replace(/\D/g, ''))} /></Field>
          <Field label="IFSC Code" req err={e.ifsc}><Inp disabled={locked} value={f.bank.ifsc} bad={e.ifsc} onChange={x => ub('ifsc', x.target.value.toUpperCase())} placeholder="HDFC0001234" /></Field>
          <Field label="PAN" req err={e.pan}><Inp disabled={locked} value={f.pan} bad={e.pan} onChange={x => { setF({ ...f, pan: x.target.value.toUpperCase() }); setE({ ...e, pan: '' }); }} placeholder="ABCDE1234F" /></Field>
          <Field label="UAN (if previously employed)" err={e.uan}><Inp disabled={locked} value={f.uan} bad={e.uan} onChange={x => setF({ ...f, uan: x.target.value.replace(/\D/g, '') })} placeholder="12 digits" /></Field>
        </div></>}
      {step === 1 && <div><dl className="kv mb16" style={{ margin: 0 }}><dt>Account holder</dt><dd>{p.bank.holder || '—'}</dd><dt>Bank</dt><dd>{p.bank.bank || '—'}</dd><dt>Account no.</dt><dd>{p.bank.acc ? '•••• ' + p.bank.acc.slice(-4) : '—'}</dd><dt>IFSC</dt><dd>{p.bank.ifsc || '—'}</dd><dt>Proof</dt><dd>{o.docs.find(d => d.name.includes('Cheque'))?.status || 'Not collected'}</dd></dl>
        {p.empSubmitted ? (p.bankVerified ? <div className="note green mt12"><Icon n="checkCircle" s={16} />Bank account verified — name matches PAN records.</div> : <div className="note mt12"><Icon n="info" s={16} />Run a penny-drop test or compare with the cancelled cheque, then mark verified.</div>) : <div className="note amber"><Icon n="alert" s={16} />Complete Step 1 first.</div>}</div>}
      {step === 2 && <div className="grid g2"><div><Field label="Annual CTC (₹)" err={e.ctc} hint="Pre-filled from the offer. Change only if revised."><Inp disabled={locked} value={f.ctc} onChange={x => setF({ ...f, ctc: x.target.value.replace(/\D/g, '') })} /></Field><div className="note mt12"><Icon n="info" s={16} />Split uses rules from Settings → Payroll: Basic {s.settings.payroll.basicPct}% of CTC, HRA {s.settings.payroll.hraPct}% of Basic.</div></div>
        <div className="card"><table className="t"><thead><tr><th>Component</th><th style={{ textAlign: 'right' }}>Monthly</th><th style={{ textAlign: 'right' }}>Annual</th></tr></thead><tbody>{brk.map(([k, v]) => <tr key={k}><td>{k}</td><td style={{ textAlign: 'right' }}>{inr(v)}</td><td style={{ textAlign: 'right' }}>{inr(v * 12)}</td></tr>)}<tr><td className="b">Total</td><td className="b" style={{ textAlign: 'right' }}>{inr((+f.ctc || 0) / 12)}</td><td className="b" style={{ textAlign: 'right' }}>{inr(+f.ctc || 0)}</td></tr></tbody></table></div></div>}
      {step === 3 && <div className="fgrid f3">
        <Field label="Provident Fund (PF)"><div className="row" style={{ height: 36 }}><Toggle disabled={locked} on={f.pf} onChange={v => setF({ ...f, pf: v })} /><span className="sm">{f.pf ? 'Applicable' : 'Not applicable'}</span></div></Field>
        <Field label="ESI" hint="Only if gross ≤ ₹21,000/month"><div className="row" style={{ height: 36 }}><Toggle disabled={locked || (+f.ctc / 12) > 21000} on={f.esi} onChange={v => setF({ ...f, esi: v })} /><span className="sm">{(+f.ctc / 12) > 21000 ? 'Not eligible' : f.esi ? 'Applicable' : 'Off'}</span></div></Field>
        <Field label="Professional Tax State"><Sel disabled={locked} value={f.pt} onChange={v => setF({ ...f, pt: v })} options={['Karnataka', 'Maharashtra', 'Telangana', 'Tamil Nadu', 'Not Applicable']} /></Field>
        <Field label="Income Tax Regime" hint="Chosen by joiner; can change once per year"><Seg value={f.regime} onChange={v => !locked && setF({ ...f, regime: v })} options={['New Regime', 'Old Regime']} /></Field>
        <Field label="Pay Group"><Sel disabled={locked} value={f.payGroup} onChange={v => setF({ ...f, payGroup: v })} options={['Monthly – India', 'Interns – Stipend', 'Contract – Monthly']} /></Field>
        <Field label="First Payroll Month" req err={e.startMonth}><Sel disabled={locked} value={f.startMonth} bad={e.startMonth} onChange={v => setF({ ...f, startMonth: v })} options={['Nov 2026', 'Dec 2026', 'Jan 2027', 'Feb 2027']} placeholder="Select month" /></Field>
      </div>}
      {step === 4 && <div className="grid g2">{[['Bank', p.bankVerified], ['Salary structure', p.structure], ['Statutory & tax', p.statutory], ['Joiner details', p.empSubmitted]].map(([k, v]) => <div key={k} className="row card" style={{ padding: 12 }}><Icon n={v ? 'checkCircle' : 'clock'} s={18} c={v ? '#15965f' : '#94a3af'} /><b>{k}</b><span className="sp" /><Pill s={v ? 'Completed' : 'Pending'} /></div>)}
        <div className="spanAll" style={{ gridColumn: '1/-1' }}><dl className="kv mt12" style={{ margin: 0 }}><dt>Pay group</dt><dd>{p.payGroup}</dd><dt>First payroll</dt><dd>{p.startMonth || '—'}</dd><dt>Tax regime</dt><dd>{p.regime}</dd><dt>Approver</dt><dd>{s.settings.payroll.approver}</dd></dl></div></div>}
    </div></div>
    {ret && <Confirm title="Send back payroll setup" danger withReason msg="Payroll executive will be asked to correct." okLabel="Send Back" onClose={() => setRet(false)} onOk={r => OB.savePayroll(o.id, { status: 'In Progress', statutory: false, remarks: r }, 'Sent back for correction', 'Payroll setup sent back — ' + r)} />}
  </Drawer>;
}

/* ---------------- POLICY ACKNOWLEDGEMENT ---------------- */
function PolicyPage({ s }) {
  const [tab, setTab] = useState('track'); const [edit, setEdit] = useState(null); const [assign, setAssign] = useState(null); const [q, setQ] = useState(''); const [fp, setFp] = useState(''); const [fs, setFs] = useState('');
  const rows = activeOnb(s).flatMap(o => o.policies.map(p => { const pol = s.policies.find(x => x.id === p.id) || {}; const due = addDays(o.doj, pol.due || 3); return { key: o.id + p.id, o, p, pol, due, _st: p.status !== 'Acknowledged' && due < TODAY ? 'Overdue' : p.status }; }))
    .filter(r => (r.o.name + r.pol.name).toLowerCase().includes(q.toLowerCase()) && (!fp || r.pol.name === fp) && (!fs || r._st === fs));
  const all = activeOnb(s).flatMap(o => o.policies);
  return <div>
    <PageHead crumbs={['Policy Acknowledgement']} icon="fileCheck" title="Policy Acknowledgement" sub="Publish company policies, assign them to joiners and capture legally valid e-acknowledgements" right={<><ExportBtn size="" rows={rows} name="Policy Acknowledgements" cols={[{ k: 'n', label: 'Employee', x: r => r.o.name }, { k: 'id', label: 'Onboarding ID', x: r => r.o.id }, { k: 'pol', label: 'Policy', x: r => r.pol.name }, { k: 'v', label: 'Version', x: r => r.pol.ver }, { k: 'due', label: 'Due', x: r => fmtD(r.due) }, { k: '_st', label: 'Status' }, { k: 'on', label: 'Acknowledged On', x: r => r.p.on ? fmtD(r.p.on) : '' }, { k: 'sig', label: 'Signature', x: r => r.p.sig }]} /><Btn v="primary" icon="plus" onClick={() => setEdit({ name: '', cat: 'HR', ver: 'v1.0', eff: TODAY, mand: true, sign: true, due: 3, applies: 'All Employees', status: 'Draft', desc: '', file: '', pages: 1 })}>Add Policy</Btn></>} />
    <HowTo storageKey="pol" title="How policy acknowledgement works" steps={[{ t: 'Publish policy', d: 'Upload PDF, version, effective date, rules', who: 'HR Admin' }, { t: 'Auto-assign', d: 'Added to templates → assigned at onboarding start', who: 'System' }, { t: 'Joiner reads', d: 'Opens on portal — status becomes Viewed', who: 'New Joiner' }, { t: 'E-acknowledge', d: 'Tick declaration + type name as e-signature', who: 'New Joiner' }, { t: 'Track & remind', d: 'Overdue reminders; audit trail stored', who: 'HR' }]} />
    <div className="grid g4 mb16">
      <Kpi2 icon="fileCheck" tone="blue" l="Active Policies" v={s.policies.filter(p => p.status === 'Active').length} onClick={() => setTab('lib')} />
      <Kpi2 icon="checkCircle" tone="green" l="Acknowledged" v={all.filter(p => p.status === 'Acknowledged').length} onClick={() => { setTab('track'); setFs('Acknowledged'); }} />
      <Kpi2 icon="clock" tone="amber" l="Pending / Viewed" v={all.filter(p => p.status !== 'Acknowledged').length} onClick={() => { setTab('track'); setFs('Pending'); }} />
      <Kpi2 icon="alert" tone="red" l="Overdue" v={activeOnb(s).flatMap(o => o.policies.map(p => ({ o, p }))).filter(({ o, p }) => p.status !== 'Acknowledged' && addDays(o.doj, (s.policies.find(x => x.id === p.id) || {}).due || 3) < TODAY).length} onClick={() => { setTab('track'); setFs('Overdue'); }} />
    </div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'track', label: 'Acknowledgement Tracker', icon: 'list' }, { id: 'lib', label: 'Policy Library', icon: 'layers', count: s.policies.length }]} />
    {tab === 'track' && <div className="card"><div className="row" style={{ padding: 12, gap: 10 }}><SearchBox value={q} onChange={setQ} placeholder="Search employee or policy…" /><FSel icon="file" label="Policy" value={fp} onChange={setFp} options={s.policies.map(p => p.name)} /><FSel icon="flag" label="Status" value={fs} onChange={setFs} options={['Pending', 'Viewed', 'Acknowledged', 'Overdue']} /><span className="sp" /><Btn size="sm" icon="send" onClick={() => OB.remind([...new Set(rows.filter(r => r._st !== 'Acknowledged').map(r => r.o.id))], 'policy acknowledgement')}>Remind all pending</Btn></div>
      <DataTable rows={rows} rowKey="key" cols={[
        { k: 'n', label: 'Employee', sortVal: r => r.o.name, r: r => <Emp name={r.o.name} sub={r.o.id} s={26} /> }, { k: 'pol', label: 'Policy', sortVal: r => r.pol.name, r: r => <div><div className="sb">{r.pol.name}</div><div className="xs mut">{r.pol.ver} · {r.pol.mand ? 'Mandatory' : 'Optional'}</div></div> },
        { k: 'due', label: 'Due', r: r => fmtD(r.due) }, { k: '_st', label: 'Status', r: r => <Pill s={r._st} /> },
        { k: 'on', label: 'Acknowledged', r: r => r.p.on && r.p.status === 'Acknowledged' ? <div><div className="sm">{fmtD(r.p.on)}</div><div className="sig" style={{ fontSize: 15 }}>{r.p.sig}</div></div> : '—' },
        { k: 'a', label: 'Action', nosort: true, stop: true, r: r => r.p.status === 'Acknowledged' ? <Btn size="xs" icon="download" onClick={() => toast('Acknowledgement certificate downloaded')}>Certificate</Btn> : <Btn size="xs" icon="send" onClick={() => OB.remind([r.o.id], r.pol.name)}>Remind</Btn> }]} /></div>}
    {tab === 'lib' && <div className="grid g3">{s.policies.map(p => { const assigned = activeOnb(s).filter(o => o.policies.some(x => x.id === p.id)); const ack = assigned.filter(o => o.policies.find(x => x.id === p.id).status === 'Acknowledged').length; return <div key={p.id} className="card pad">
      <div className="row"><IconCircle n="file" tone={p.cat === 'Compliance' ? 'red' : p.cat === 'IT & Security' ? 'purple' : 'blue'} s={38} is={17} /><div style={{ flex: 1 }}><div className="b">{p.name}</div><div className="xs mut">{p.id} · {p.cat} · {p.ver}</div></div><Pill s={p.status} /></div>
      <div className="sm mut mt12" style={{ minHeight: 36 }}>{p.desc}</div>
      <div className="row mt8 xs" style={{ gap: 5, flexWrap: 'wrap' }}>{p.synced && <Pill tone="teal">Synced · {p.synced} module</Pill>}{p.mand && <Pill tone="red">Mandatory</Pill>}{p.sign && <Pill tone="purple">E-signature</Pill>}<span className="tag">Due DOJ+{p.due}d</span><span className="tag">{p.applies}</span></div>
      <div className="mt12"><div className="row xs"><span className="mut">Acknowledged</span><span className="sp" /><b>{ack}/{assigned.length}</b></div><div className="pbar mt8"><i style={{ width: (assigned.length ? ack / assigned.length * 100 : 0) + '%', background: '#15965f' }} /></div></div>
      <div className="row mt12" style={{ gap: 6 }}><Btn size="xs" icon="edit" onClick={() => setEdit(p)}>Edit</Btn><Btn size="xs" icon="userPlus" disabled={p.status !== 'Active'} onClick={() => setAssign(p)}>Assign</Btn><span className="sp" /><Btn size="xs" v="ghost" icon="eye" onClick={() => toast(`${p.file} opened`, 'info')}>Preview</Btn></div>
    </div>; })}</div>}
    {edit && <PolicyModal s={s} p={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); }} />}
    {assign && <AssignModal s={s} title={`Assign “${assign.name}”`} already={o => o.policies.some(x => x.id === assign.id)} onClose={() => setAssign(null)} onOk={ids => OB.assignPolicy(assign.id, ids)} />}
  </div>;
}
function PolicyModal({ s, p, onClose, onSaved }) {
  const [f, setF] = useState({ ...p }); const [e, setE] = useState({}); const u = (k, v) => { setF({ ...f, [k]: v }); setE({ ...e, [k]: '' }); };
  const CATS_ALL = ['HR', 'Ethics', 'Compliance', 'IT & Security', 'Legal', 'Finance', 'Leave', 'Attendance'];
  // Leave & Attendance categories AUTO-SYNC from their own modules — picking
  // them shows the live policy list AND the full creation form/wizard from
  // those modules, so a policy can be CREATED here exactly like there.
  const syncedMode = f.cat === 'Leave' || f.cat === 'Attendance';
  const liveList = f.cat === 'Leave' ? (s.sync?.leavePolicies || []) : (s.sync?.attendancePolicies || []);
  // In-library check covers every shape a synced policy can take:
  // the Policy-master row (same DB id), the LP-*/AP-* overlay ids, and
  // leave policies that arrive from the sync feed with their own id.
  const inLibrary = pol => (s.policies || []).some(x => String(x.id) === String(pol.id) || x.id === (f.cat === 'Leave' ? 'LP-' : 'AP-') + pol.id);
  const syncOne = (pol) => {
    const id = (f.cat === 'Leave' ? 'LP-' : 'AP-') + pol.id;
    OB.savePolicy({ id, name: f.cat === 'Leave' ? (pol.title || 'Leave policy') : (pol.name || 'Attendance policy'), cat: f.cat, ver: pol.version || 'v1', eff: (f.cat === 'Leave' ? pol.effectiveDate : pol.effectiveFrom) || TODAY, mand: true, sign: false, due: 3, applies: 'All Employees', status: 'Active', desc: pol.description || `${f.cat} policy — synced from ${f.cat === 'Leave' ? 'Leave → Leave Setup' : 'Attendance → Policy Rules'}`, file: '', pages: 1, synced: f.cat });
  };
  /* Full creation embeds — the SAME forms the Leave / Attendance modules use.
     Leave → LeavePolicyForm (POST /api/policies?category=leave, identical
     payload). Attendance → the 8-step wizard (POST
     /api/attendance-policy-versions, identical payload). After a successful
     save the server list is re-synced so the new policy lands in the library
     immediately (and in its own module). */
  const [createMode, setCreateMode] = useState(''); // '' | 'leave' | 'attendance'
  const [leaveTypes, setLeaveTypes] = useState([]);
  const [sq, setSq] = useState('');
  useEffect(() => {
    if (createMode !== 'leave') return;
    /* Same company-scope query string the Leave module passes to every API
       (scopeQuery reads the shared company-context store). */
    const q = scopeQuery() || '';
    setSq(q);
    try { const t = localStorage.getItem('tb_token'); const h = t ? { Authorization: `Bearer ${t}` } : {};
      fetch('/api/leave-types?limit=100&includeInactive=1' + (q ? '&' + q : ''), { headers: h }).then(r => r.ok ? r.json() : null).then(j => setLeaveTypes((j && (j.types || j.data || j.leaveTypes)) || [])).catch(() => setLeaveTypes([]));
    } catch (e3) { setLeaveTypes([]); }
  }, [createMode]);
  const afterCreate = () => { setCreateMode(''); onClose(); if (onSaved) onSaved(); OB.refreshSync && OB.refreshSync(); };
  const save = st => { const er = validate(f, { name: { req: 1, label: 'Policy name' }, ver: { req: 1, label: 'Version', pattern: /^v\d+(\.\d+)?$/, msg: 'Use format v1.0' }, eff: { req: 1, label: 'Effective date' }, due: { req: 1, min: 1, label: 'Due days' }, file: { req: 1, label: 'Policy document' } }); setE(er); if (Object.keys(er).length) return; OB.savePolicy({ ...f, status: st || f.status, due: +f.due }); onClose(); };
  /* Full-screen wide modal while a creation form / wizard is open. */
  if (syncedMode && createMode) return <Modal title={createMode === 'leave' ? 'Create Leave Policy (Leave Setup form)' : 'Create Attendance Policy (8-step wizard)'} sub={createMode === 'leave' ? 'Exactly the Leave → Leave Setup → Leave Policy form — saving here creates the same policy through the same API.' : 'Exactly the Attendance → Policy Rules → Add Policy wizard — saving here creates the same immutable version through the same API.'} icon="fileCheck" w={1080} onClose={() => setCreateMode('')}>
    {createMode === 'leave'
      ? <LeavePolicyForm editId={null} policies={[]} types={leaveTypes} sq={sq} onCancel={() => setCreateMode('')} onSaved={afterCreate} />
      : <AttendancePolicyWizard onCancel={() => setCreateMode('')} onSaved={afterCreate} />}
  </Modal>;
  return <Modal title={p.id ? 'Edit Policy' : 'Add Policy'} icon="fileCheck" w={680} onClose={onClose} footer={syncedMode ? <Btn v="primary" icon="check" onClick={onClose}>Done</Btn> : <><Btn onClick={onClose}>Cancel</Btn><Btn onClick={() => save('Draft')}>Save as Draft</Btn><Btn v="primary" icon="check" onClick={() => save('Active')}>Publish</Btn></>}>
    <div className="fgrid f3">
      <Field label="Category" className={syncedMode ? '' : 'span2'} err={e.cat}><Sel value={f.cat} onChange={v => u('cat', v)} options={CATS_ALL} /></Field>
      {syncedMode && <div className="spanAll">
        <div className="note green mb12"><Icon n="refresh" s={16} />{f.cat === 'Leave' ? 'Leave policies sync from Leave → Leave Setup → Leave Policy.' : 'Attendance policies sync from Attendance → Policy Rules.'} Sync an existing one below, or <b>create a brand-new {f.cat.toLowerCase()} policy right here</b> with the same form that module uses.</div>
        <div className="row mb12" style={{ gap: 8 }}><Btn v="primary" icon="plus" onClick={() => setCreateMode(f.cat === 'Leave' ? 'leave' : 'attendance')}>{f.cat === 'Leave' ? 'Create new leave policy here' : 'Create attendance policy here (full wizard)'}</Btn></div>
        <div className="col" style={{ gap: 8, maxHeight: 320, overflow: 'auto' }}>
          {liveList.length ? liveList.map(pol => { const already = inLibrary(pol); return <div key={pol.id} className="row card" style={{ padding: 10 }}>
            <div style={{ flex: 1 }}><div className="sb sm">{f.cat === 'Leave' ? pol.title : pol.name} {pol.version && <span className="tag">{pol.version}</span>}{already && <Pill tone="teal">In library</Pill>}</div>
              <div className="xs mut">{pol.description || (f.cat === 'Leave' ? `Effective ${pol.effectiveDate || '—'}` : `${pol.policyCode || ''} · effective ${pol.effectiveFrom || '—'}`)}</div></div>
            <Btn size="xs" v={already ? 'secondary' : 'primary'} icon={already ? 'check' : 'plus'} onClick={() => syncOne(pol)}>{already ? 'Sync again' : 'Sync here'}</Btn>
          </div>; }) : <Empty title={`No ${f.cat.toLowerCase()} policies found in their module`} sub={f.cat === 'Leave' ? 'Create one here with the form above, or in Leave → Leave Setup → Leave Policy.' : 'Create one here with the wizard above, or in Attendance → Policy Rules.'} />}
        </div>
        {liveList.length > 1 && <Btn className="mt12" icon="refresh" onClick={() => liveList.forEach(pol => { if (!inLibrary(pol)) syncOne(pol); })}>Sync all {f.cat.toLowerCase()} policies ({liveList.length})</Btn>}
      </div>}
      {!syncedMode && <>
      <Field label="Policy Name" req err={e.name} className="span2"><Inp value={f.name} bad={e.name} onChange={x => u('name', x.target.value)} /></Field>
      <Field label="Version" req err={e.ver}><Inp value={f.ver} bad={e.ver} onChange={x => u('ver', x.target.value)} /></Field>
      <Field label="Effective Date" req err={e.eff}><Inp type="date" value={f.eff} onChange={x => u('eff', x.target.value)} /></Field>
      <Field label="Acknowledge within (days from DOJ)" req err={e.due}><Inp type="number" value={f.due} bad={e.due} onChange={x => u('due', x.target.value)} /></Field>
      <Field label="Applies To"><Sel value={f.applies} onChange={v => u('applies', v)} options={['All Employees', ...DEPTS]} /></Field>
      <Field label="Description" className="span2"><Inp value={f.desc} onChange={x => u('desc', x.target.value)} /></Field>
      <Field label="Policy Document (PDF)" req err={e.file} className="spanAll">{f.file ? <div className="row card" style={{ padding: 10 }}><Icon n="file" s={18} c="#cf3434" /><b className="sm">{f.file}</b><span className="sp" /><button className="lnk" onClick={() => u('file', '')}>Replace</button></div> : <div className="dropz" onClick={() => u('file', (f.name || 'Policy').replace(/\s+/g, '_') + '_' + f.ver + '.pdf')}><Icon n="upload" s={20} /><div className="mt8">Click to upload PDF (max 10 MB)</div></div>}</Field>
      <div className="row spanAll" style={{ gap: 24 }}><Check on={f.mand} onChange={v => u('mand', v)}>Mandatory (blocks onboarding completion)</Check><Check on={f.sign} onChange={v => u('sign', v)}>Require typed e-signature</Check></div>
      </>}
      {p.id && !syncedMode && <div className="note amber spanAll"><Icon n="info" s={16} />Publishing a new version asks existing joiners to re-acknowledge.</div>}
    </div>
  </Modal>;
}
function AssignModal({ s, title, already, onClose, onOk }) {
  const [sel, setSel] = useState([]); const list = activeOnb(s).filter(o => !already(o));
  return <Modal title={title} icon="userPlus" w={520} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" disabled={!sel.length} onClick={() => { onOk(sel); onClose(); }}>Assign to {sel.length}</Btn></>}>
    {list.length ? <><Check on={sel.length === list.length} onChange={v => setSel(v ? list.map(o => o.id) : [])}><b>Select all ({list.length})</b></Check><div className="divider" />
      <div className="col" style={{ gap: 10, maxHeight: 340, overflow: 'auto' }}>{list.map(o => <Check key={o.id} on={sel.includes(o.id)} onChange={v => setSel(v ? [...sel, o.id] : sel.filter(x => x !== o.id))}><Emp name={o.name} sub={`${o.dept} · DOJ ${fmtD(o.doj)}`} s={26} /></Check>)}</div></> : <Empty title="All active joiners already have this assigned" />}
  </Modal>;
}

/* ---------------- TRAINING & INDUCTION ---------------- */
function TrainingPage({ s }) {
  const [tab, setTab] = useState('sessions'); const [edit, setEdit] = useState(null); const [att, setAtt] = useState(null); const [fm, setFm] = useState(''); const [ft, setFt] = useState('');
  const blank = { title: '', type: 'Induction', mode: 'In-person', date: addDays(TODAY, 3), time: '10:00', dur: 60, trainer: '', venue: '', platform: s.settings.training.defaultPlatform, link: '', meetingId: '', pass: '', cap: 25, mand: true, att: {}, parts: [], agenda: '' };
  const upcoming = s.sessions.filter(x => x.date >= TODAY).sort((a, b) => a.date > b.date ? 1 : -1);
  const rows = s.sessions.filter(x => (!fm || x.mode === fm) && (!ft || x.type === ft)).sort((a, b) => a.date > b.date ? 1 : -1);
  const week = Array.from({ length: 7 }, (_, i) => addDays('2026-12-21', i));
  const indDone = activeOnb(s).filter(o => moduleDone(s, o, 'induction')).length;
  return <div>
    <PageHead crumbs={['Training & Induction']} icon="cap" title="Training & Induction" sub="Schedule induction and role training (in-person, virtual or hybrid), invite joiners and track attendance" right={<><ExportBtn size="" rows={rows} name="Training Sessions" cols={[{ k: 'id', label: 'ID' }, { k: 'title', label: 'Session' }, { k: 'type', label: 'Type' }, { k: 'mode', label: 'Mode' }, { k: 'date', label: 'Date', x: r => fmtD(r.date) }, { k: 'time', label: 'Time' }, { k: 'trainer', label: 'Trainer' }, { k: 'loc', label: 'Venue / Link', x: r => r.mode === 'In-person' ? r.venue : r.link }, { k: 'p', label: 'Participants', x: r => r.parts.length }]} /><Btn v="primary" icon="plus" onClick={() => setEdit(blank)}>Schedule Session</Btn></>} />
    <HowTo storageKey="trn" title="Induction workflow" steps={[{ t: 'Plan sessions', d: 'Templates list which sessions each joiner needs', who: 'HR / L&D' }, { t: 'Schedule', d: 'Choose mode — virtual adds a meeting link', who: 'HR / L&D' }, { t: 'Auto-invite', d: 'Joiners get calendar invites & portal entry', who: 'System' }, { t: 'Mark attendance', d: 'Trainer marks Attended / Absent', who: 'Trainer' }, { t: 'Auto-complete', d: 'All mandatory attended → induction task done', who: 'System' }]} />
    <div className="grid g4 mb16">
      <Kpi2 icon="calendar" tone="blue" l="Upcoming Sessions" v={upcoming.length} onClick={() => setTab('sessions')} />
      <Kpi2 icon="video" tone="purple" l="Virtual / Hybrid" v={upcoming.filter(x => x.mode !== 'In-person').length} onClick={() => { setTab('sessions'); setFm('Virtual'); }} />
      <Kpi2 icon="users" tone="teal" l="Joiners Invited" v={new Set(upcoming.flatMap(x => x.parts)).size} onClick={() => setTab('joiners')} />
      <Kpi2 icon="checkCircle" tone="green" l="Induction Completed" v={`${indDone}/${activeOnb(s).length}`} onClick={() => setTab('joiners')} />
    </div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'sessions', label: 'Sessions', icon: 'list' }, { id: 'cal', label: 'Calendar', icon: 'calendar' }, { id: 'joiners', label: 'Joiner Progress', icon: 'users' }]} />
    {tab === 'sessions' && <div className="card"><div className="row" style={{ padding: 12, gap: 10 }}><FSel icon="video" label="Mode" value={fm} onChange={setFm} options={['In-person', 'Virtual', 'Hybrid']} /><FSel icon="layers" label="Type" value={ft} onChange={setFt} options={['Induction', 'Compliance', 'Department Training']} /></div>
      <DataTable rows={rows} cols={[
        { k: 'title', label: 'Session', r: x => <div><div className="sb">{x.title}</div><div className="xs mut">{x.id} · {x.type}{x.mand ? ' · Mandatory' : ''}</div></div> },
        { k: 'date', label: 'Date & Time', r: x => <div><div className="sb">{fmtD(x.date)}</div><div className="xs mut">{x.time} · {x.dur} min</div></div> },
        { k: 'mode', label: 'Mode', r: x => <Pill tone={x.mode === 'Virtual' ? 'purple' : x.mode === 'Hybrid' ? 'teal' : 'blue'}>{x.mode}</Pill> },
        { k: 'loc', label: 'Venue / Meeting Link', nosort: true, r: x => <div className="sm">{x.mode !== 'Virtual' && <div className="row" style={{ gap: 4 }}><Icon n="map" s={12} />{x.venue}</div>}{x.mode !== 'In-person' && <div className="row" style={{ gap: 4 }}><Icon n="video" s={12} c="#6a46d8" /><a onClick={() => { navigator.clipboard?.writeText(x.link); toast('Meeting link copied'); }}>{x.platform} — copy link</a></div>}</div> },
        { k: 'trainer', label: 'Trainer' }, { k: 'p', label: 'Seats', r: x => `${x.parts.length}/${x.cap}` },
        { k: 's', label: 'Status', r: x => x.date < TODAY ? <Pill s="Completed" /> : x.date === TODAY ? <Pill tone="amber">Today</Pill> : <Pill s="Upcoming" /> },
        { k: 'a', label: 'Actions', nosort: true, stop: true, r: x => <div className="row" style={{ gap: 5 }}><Btn size="xs" icon="userCheck" onClick={() => setAtt(x.id)}>Attendance</Btn><RowMenu items={[{ label: 'Edit session', icon: 'edit', onClick: () => setEdit(x) }, x.mode !== 'In-person' && { label: 'Join meeting', icon: 'video', onClick: () => window.open(x.link, '_blank') }, { label: 'Send reminder', icon: 'send', onClick: () => OB.remind(x.parts, x.title) }, { label: 'Duplicate', icon: 'copy', onClick: () => setEdit({ ...x, id: undefined, title: x.title + ' (copy)', att: {}, parts: [] }) }]} /></div> }]} /></div>}
    {tab === 'cal' && <div className="card pad"><div className="row mb12"><b>Week of 21 Dec 2026</b><span className="sp" /><span className="sm mut">Click a session to manage attendance</span></div>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(7,1fr)', gap: 8 }}>{week.map(d => <div key={d} className={`cal-day ${d === TODAY ? 'today' : ''}`}><div className="xs sb mut">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][(new Date(d + 'T00:00').getDay() + 6) % 7]}</div><div className="b">{fmtDS(d)}</div>
        {s.sessions.filter(x => x.date === d).map(x => <div key={x.id} className="sess" onClick={() => setAtt(x.id)} style={{ borderColor: x.mode === 'Virtual' ? '#6a46d8' : x.mode === 'Hybrid' ? '#0d8a8a' : '#2f6bd8', background: x.mode === 'Virtual' ? '#f0ebff' : x.mode === 'Hybrid' ? '#e0f5f5' : '#e8f0fe' }}><b>{x.time}</b> {x.title}<div className="xs mut">{x.mode} · {x.parts.length} joiners</div></div>)}</div>)}</div></div>}
    {tab === 'joiners' && <div className="card"><DataTable rows={activeOnb(s)} cols={[
      { k: 'name', label: 'Joiner', r: o => <Emp name={o.name} sub={o.dept} s={26} /> }, { k: 'doj', label: 'DOJ', r: o => fmtD(o.doj) },
      { k: 'ss', label: 'Sessions', nosort: true, r: o => { const ss = s.sessions.filter(x => x.parts.includes(o.id)); return <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>{ss.map(x => <Pill key={x.id} s={x.att[o.id] || 'Scheduled'} tone={x.att[o.id] === 'Attended' ? 'green' : x.att[o.id] === 'Absent' ? 'red' : 'blue'}>{x.title.split(' ').slice(0, 2).join(' ')}</Pill>)}{!ss.length && <span className="xs mut">None assigned</span>}</div>; } },
      { k: 'd', label: 'Induction', r: o => <Pill s={moduleDone(s, o, 'induction') ? 'Completed' : 'Pending'} /> }]} /></div>}
    {edit && <SessionModal s={s} x={edit} onClose={() => setEdit(null)} />}
    {att && <AttendanceDrawer s={s} x={s.sessions.find(y => y.id === att)} onClose={() => setAtt(null)} />}
  </div>;
}
function SessionModal({ s, x, onClose }) {
  const [f, setF] = useState({ ...x, parts: [...x.parts] }); const [e, setE] = useState({}); const u = (k, v) => { setF(p => ({ ...p, [k]: v })); setE(p => ({ ...p, [k]: '' })); };
  const virt = f.mode !== 'In-person', phys = f.mode !== 'Virtual';
  // Trainer / Facilitator = department managers & HODs (live from Employee module)
  const trainerOpts = [...new Set([
    ...(s.sync?.managers?.length ? s.sync.managers.map(m => `${m.name}${m.isHead ? ' (HOD)' : ''}`).filter(n => !n.includes(' (HOD)')) : []),
    ...(s.sync?.managers || []).filter(m => m.isHead).map(m => m.name),
    ...(s.sync?.hrTeam || []).map(h => h.name),
    ...((s.sync?.managers?.length || s.sync?.hrTeam?.length) ? [] : [...PEOPLE.hr, ...PEOPLE.it, 'Vikram Singh', 'Nikhil Bose']),
    'External Trainer',
  ])].filter(Boolean);
  const genLink = () => { const m = { 'Microsoft Teams': 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_', 'Zoom': 'https://zoom.us/j/', 'Google Meet': 'https://meet.google.com/' }; const id = Math.random().toString(36).slice(2, 12); u('link', (m[f.platform] || 'https://meet.example.com/') + id); setF(p => ({ ...p, link: (m[f.platform] || 'https://meet.example.com/') + id, meetingId: String(Math.floor(1e9 + Math.random() * 9e9)).replace(/(\d{3})(\d{3})(\d+)/, '$1 $2 $3'), pass: Math.random().toString(36).slice(2, 8) })); toast('Meeting link generated', 'info'); };
  const save = () => { const er = validate(f, { title: { req: 1, label: 'Session title' }, date: { req: 1, label: 'Date', fn: v => !x.id && v < TODAY ? 'Date cannot be in the past' : '' }, time: { req: 1, label: 'Start time' }, dur: { req: 1, min: 15, label: 'Duration' }, trainer: { req: 1, label: 'Trainer' }, venue: { fn: v => phys && !v ? 'Venue is required for in-person / hybrid' : '' }, platform: { fn: v => virt && !v ? 'Select meeting platform' : '' }, link: { fn: v => virt && !v ? 'Meeting link is required for virtual / hybrid sessions' : virt && !/^https?:\/\/\S+\.\S+/.test(v) ? 'Enter a valid meeting URL (https://…)' : '' }, cap: { min: 1, label: 'Capacity', fn: v => f.parts.length > +v ? `Capacity is less than ${f.parts.length} invited joiners` : '' } }); setE(er); if (Object.keys(er).length) return; OB.saveSession({ ...f, dur: +f.dur, cap: +f.cap, trainer: f.trainer.replace(' (HOD)', '') }); onClose(); };
  const cands = activeOnb(s);
  const invitedEverywhere = new Set(s.sessions.filter(y => y.id !== x.id && !y.past).flatMap(y => y.parts));
  const sentN = f.parts.length, notSentN = cands.length - f.parts.length;
  return <Modal title={x.id ? 'Edit Session' : 'Schedule Training / Induction Session'} icon="cap" w={760} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" icon="send" onClick={save}>{x.id ? 'Save Changes' : 'Schedule & Send Invites'}</Btn></>}>
    <div className="fgrid f3">
      <Field label="Session Title" req err={e.title} className="span2"><Inp value={f.title} bad={e.title} onChange={v => u('title', v.target.value)} placeholder="e.g. Company Orientation – January Batch" /></Field>
      <Field label="Session Type"><Sel value={f.type} onChange={v => u('type', v)} options={['Induction', 'Compliance', 'Department Training']} /></Field>
      <Field label="Mode" req className="spanAll"><Seg value={f.mode} onChange={v => u('mode', v)} options={[{ value: 'In-person', label: 'In-person', icon: 'map' }, { value: 'Virtual', label: 'Virtual', icon: 'video' }, { value: 'Hybrid', label: 'Hybrid', icon: 'globe' }]} /></Field>
      <Field label="Date" req err={e.date}><Inp type="date" value={f.date} bad={e.date} onChange={v => u('date', v.target.value)} /></Field>
      <Field label="Start Time" req err={e.time}><Inp type="time" value={f.time} onChange={v => u('time', v.target.value)} /></Field>
      <Field label="Duration (minutes)" req err={e.dur}><Inp type="number" value={f.dur} bad={e.dur} onChange={v => u('dur', v.target.value)} /></Field>
      <Field label="Trainer / Facilitator" req err={e.trainer} hint="Department managers & HODs (live)"><Sel value={f.trainer} bad={e.trainer} onChange={v => u('trainer', v)} options={trainerOpts} placeholder="Select manager / HOD" /></Field>
      <Field label="Capacity" err={e.cap}><Inp type="number" value={f.cap} bad={e.cap} onChange={v => u('cap', v.target.value)} /></Field>
      <Field label=" "><Check on={f.mand} onChange={v => u('mand', v)} style={{ height: 36 }}>Mandatory for induction</Check></Field>
      {phys && <Field label="Venue / Room" req err={e.venue} className="spanAll"><Inp value={f.venue} bad={e.venue} onChange={v => u('venue', v.target.value)} placeholder="e.g. Bengaluru HQ – Board Room 3F" /></Field>}
      {virt && <div className="spanAll card" style={{ padding: 14, background: '#faf8ff', borderColor: '#e3dafc' }}>
        <div className="row mb12"><Icon n="video" s={16} c="#6a46d8" /><b style={{ color: '#4b2fb0' }}>Virtual Meeting Details</b><span className="sp" /><span className="xs mut">Shown to joiners on their portal & in the calendar invite</span></div>
        <div className="fgrid f3">
          <Field label="Meeting Platform" req err={e.platform}><Sel value={f.platform} onChange={v => u('platform', v)} options={s.settings.training.platforms.concat('Other')} /></Field>
          <Field label="Meeting Link" req err={e.link} className="span2"><div className="row"><Inp value={f.link} bad={e.link} onChange={v => u('link', v.target.value)} placeholder="https://teams.microsoft.com/l/meetup-join/…" />{f.platform !== 'Other' && <Btn icon="zap" onClick={genLink}>Generate</Btn>}</div></Field>
          <Field label="Meeting ID"><Inp value={f.meetingId || ''} onChange={v => u('meetingId', v.target.value)} /></Field>
          <Field label="Passcode"><Inp value={f.pass || ''} onChange={v => u('pass', v.target.value)} /></Field>
          <Field label="Reminder"><Inp readOnly value={`${s.settings.training.linkReminderMins} min before (Settings)`} /></Field>
        </div></div>}
      <Field label="Agenda / Notes" className="spanAll"><TA value={f.agenda || ''} onChange={v => u('agenda', v.target.value)} placeholder="What will be covered…" /></Field>
      <Field label={`Invite Joiners — invites sent: ${sentN} · not sent: ${notSentN}`} className="spanAll">
        <div className="row xs mut mb8" style={{ gap: 14 }}><span><span className="dot" style={{ background: 'var(--g)', width: 8, height: 8, borderRadius: 4, display: 'inline-block', marginRight: 5 }} />Selected = invite will be sent</span><span><span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, border: '1.5px solid #9fb6c4', marginRight: 5 }} />Unselected = not sent</span><span className="sp" /><span>· marked with <Pill tone="amber">already invited</Pill> have a pending invite in another upcoming session</span></div>
        <div className="chipsel">{cands.map(o => { const on = f.parts.includes(o.id); const elsewhere = !on && invitedEverywhere.has(o.id); return <span key={o.id} className={on ? 'on' : ''} onClick={() => u('parts', on ? f.parts.filter(y => y !== o.id) : [...f.parts, o.id])}>{on && <Icon n="check" s={11} w={3} />}{o.name}{elsewhere && <span className="xs" style={{ marginLeft: 4, opacity: .75 }}>·invited</span>}</span>; })}</div>
      </Field>
    </div>
  </Modal>;
}
function AttendanceDrawer({ s, x, onClose }) {
  const [add, setAdd] = useState(false);
  return <Drawer w={640} onClose={onClose} title={x.title} sub={`${fmtD(x.date)} · ${x.time} · ${x.dur} min · ${x.trainer}`} icon="userCheck" footer={<><Btn icon="send" onClick={() => OB.remind(x.parts, x.title)}>Remind all</Btn><span className="sp" /><Btn v="primary" icon="check" onClick={() => { const unmarked = x.parts.filter(p => !x.att[p]); unmarked.forEach(p => OB.setAtt(x.id, p, 'Attended')); toast('Attendance saved'); onClose(); }}>Mark remaining as Attended & Save</Btn></>}>
    {x.mode !== 'In-person' && <div className="card pad mb12" style={{ background: '#faf8ff', borderColor: '#e3dafc' }}><div className="row"><Icon n="video" s={18} c="#6a46d8" /><div style={{ flex: 1 }}><div className="sb">{x.platform}</div><div className="xs mut" style={{ wordBreak: 'break-all' }}>{x.link}</div>{x.meetingId && <div className="xs mut">Meeting ID {x.meetingId} · Passcode {x.pass}</div>}</div><Btn size="sm" icon="copy" onClick={() => { navigator.clipboard?.writeText(x.link); toast('Link copied'); }}>Copy</Btn><Btn size="sm" v="primary" icon="video" onClick={() => window.open(x.link, '_blank')}>Join</Btn></div></div>}
    {x.mode !== 'Virtual' && <div className="note mb12"><Icon n="map" s={16} />{x.venue}</div>}
    <div className="card"><div className="ch">Participants ({x.parts.length}/{x.cap})<span className="ca"><Btn size="xs" icon="plus" onClick={() => setAdd(true)}>Add joiner</Btn></span></div>
      {x.parts.map(id => { const o = s.onb.find(y => y.id === id); if (!o) return null; return <div key={id} className="row" style={{ padding: '10px 16px', borderBottom: '1px solid var(--bd2)' }}><Emp name={o.name} sub={o.dept} s={28} /><span className="sp" /><Seg value={x.att[id] || ''} onChange={v => OB.setAtt(x.id, id, v)} options={[{ value: 'Attended', label: 'Attended' }, { value: 'Absent', label: 'Absent' }]} /></div>; })}
      {!x.parts.length && <Empty title="No participants yet" />}</div>
    {add && <AssignModal s={s} title="Add joiners to session" already={o => x.parts.includes(o.id)} onClose={() => setAdd(false)} onOk={ids => OB.saveSession({ ...x, parts: [...x.parts, ...ids] })} />}
  </Drawer>;
}

export { PayrollPage, PolicyPage, TrainingPage, AssignModal, salaryBreakup, payStep };
