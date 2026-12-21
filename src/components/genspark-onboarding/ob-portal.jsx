'use client';

/* Ported 1:1 from the approved Genspark prototype — do not hand-edit formatting. */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState } from 'react';
import { TODAY, addDays, diffDays, fmtD, PEOPLE, onbTasks, isOverdue, docStatus, moduleDone, OB } from './ob-store';
import { Icon, IconCircle, Avatar, Emp, Btn, Pill, Field, Inp, Sel, TA, Check, Seg, Modal, Confirm, toast, DataTable, Empty, validate } from './ob-ui';

/* ===== Employee (New Joiner) self-service portal ===== */
const PORTAL_ID = 'ONB-2026-010';
function PortalPage({ s, nav, page }) {
  const o = s.onb.find(x => x.id === PORTAL_ID);
  if (!o) return <Empty title="Joiner record not found" sub="Reset demo data from the profile menu." />;
  const P = { portal: PHome, 'p-tasks': PTasks, 'p-docs': PDocs, 'p-policy': PPolicy, 'p-training': PTraining, 'p-team': PTeam, 'p-assets': PAssets, 'p-payroll': PPayroll, 'p-feedback': PFeedback }[page] || PHome;
  return <div style={{ maxWidth: 1180, margin: '0 auto' }}>
    <div className="note mb12" style={{ background: '#eef3ff' }}><Icon n="user" s={16} /><div>You're viewing the <b>Employee View</b> — what <b>{o.name}</b> sees on the joiner portal. Actions here update the Admin view instantly.</div></div>
    <P s={s} o={o} nav={nav} />
  </div>;
}
function PHead({ icon, title, sub }) { return <div className="ph"><div className="ic"><Icon n={icon} s={24} /></div><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div></div>; }

function PHome({ s, o, nav }) {
  const days = diffDays(o.doj, TODAY);
  const steps = [
    { k: 'docs_submit', t: 'Upload joining documents', d: 'PAN, Aadhaar, certificates, relieving letter', go: 'p-docs', icon: 'upload' },
    { k: 'payroll_self', t: 'Add bank & tax details', d: 'So we can pay you on time', go: 'p-payroll', icon: 'bank', done: o.payroll.empSubmitted },
    { k: 'bgv_consent', t: 'Give BGV consent', d: 'Authorise background verification', go: 'p-docs', icon: 'shield', done: o.bgv.consent || o.bgv.status === 'Clear' },
    { k: 'policy', t: 'Read & acknowledge policies', d: `${o.policies.length} company policies`, go: 'p-policy', icon: 'fileCheck' },
    { k: 'asset', t: 'Acknowledge your laptop', d: 'Confirm receipt of assets', go: 'p-assets', icon: 'laptop' },
    { k: 'induction', t: 'Attend induction', d: 'Your schedule & meeting links', go: 'p-training', icon: 'cap' },
  ].map(x => ({ ...x, done: x.done !== undefined ? x.done : moduleDone(s, o, x.k) }));
  const n = steps.filter(x => x.done).length; const cur = steps.findIndex(x => !x.done);
  const sess = s.sessions.filter(x => x.parts.includes(o.id) && x.date >= TODAY).sort((a, b) => a.date > b.date ? 1 : -1);
  return <div>
    <div className="banner" style={{ padding: 26 }}>
      <Avatar name={o.name} s={64} />
      <div style={{ zIndex: 1 }}><div className="welcome" style={{ fontSize: 28, transform: 'none' }}>Welcome Aboard, {o.name.split(' ')[0]}!</div><p style={{ color: 'var(--ink2)', marginTop: 6, maxWidth: 560, lineHeight: 1.5 }}>{s.settings.portal.welcomeMsg}</p></div>
      <span className="sp" />
      <div style={{ zIndex: 1, textAlign: 'center', background: '#fff', borderRadius: 14, padding: '14px 22px', boxShadow: 'var(--sh)' }}>{days > 0 ? <><div style={{ fontSize: 34, fontWeight: 800, color: 'var(--g)', lineHeight: 1 }}>{days}</div><div className="sm sb">days to go</div></> : <><div style={{ fontSize: 22, fontWeight: 800, color: 'var(--g)' }}>Day {-days + 1}</div><div className="sm sb">at TechNova</div></>}<div className="xs mut mt8">Joining {fmtD(o.doj)}</div></div>
    </div>
    <div className="grid" style={{ gridTemplateColumns: '1.4fr 1fr', alignItems: 'start' }}>
      <div className="card"><div className="ch"><Icon n="route" s={16} c="#15965f" />Your onboarding checklist<span className="ca"><span className="pill green">{n}/{steps.length} done</span></span></div>
        <div className="cb"><div className="pbar mb16" style={{ height: 8 }}><i style={{ width: n / steps.length * 100 + '%', background: '#15965f' }} /></div>
          <div className="journey">{steps.map((x, i) => <div key={x.k} className={`jstep ${x.done ? 'done' : i === cur ? 'cur' : ''}`}><div className="jdot">{x.done ? <Icon n="check" s={15} w={3} /> : <Icon n={x.icon} s={15} />}</div>
            <div style={{ flex: 1, paddingTop: 2 }}><div className="sb">{x.t}</div><div className="xs mut">{x.d}</div></div>
            {x.done ? <Pill s="Completed" /> : <Btn size="sm" v={i === cur ? 'primary' : 'secondary'} iconR="arrowRight" onClick={() => nav(x.go)}>{i === cur ? 'Start' : 'Open'}</Btn>}</div>)}</div></div></div>
      <div className="col" style={{ gap: 14 }}>
        <div className="card pad"><div className="b mb12 row"><Icon n="flag" s={16} c="#15965f" />Your Day 1</div><dl className="kv" style={{ gridTemplateColumns: '100px 1fr', margin: 0 }}><dt>Date</dt><dd>{fmtD(o.doj)}</dd><dt>Report at</dt><dd>{o.dayOne?.time}</dd><dt>Where</dt><dd>{o.dayOne?.venue}</dd><dt>Ask for</dt><dd>{o.dayOne?.contact}</dd><dt>Bring</dt><dd style={{ fontWeight: 400 }}>Original ID proofs, 2 photos</dd></dl></div>
        <div className="card pad"><div className="b mb12 row"><Icon n="users" s={16} c="#15965f" />Your people</div>
          <div className="list-row"><Emp name={o.manager} sub="Reporting Manager" /></div>
          <div className="list-row">{o.buddy ? <Emp name={o.buddy} sub="Onboarding Buddy" /> : <span className="sm mut">Your buddy will be assigned soon</span>}</div>
          <div className="list-row"><Emp name={o.hr} sub="HR Contact" /></div></div>
        <div className="card pad"><div className="b mb12 row"><Icon n="calendar" s={16} c="#15965f" />Upcoming sessions</div>{sess.slice(0, 3).map(x => <div key={x.id} className="list-row"><div style={{ flex: 1 }}><div className="sb sm">{x.title}</div><div className="xs mut">{fmtD(x.date)} · {x.time} · {x.mode}</div></div>{x.mode !== 'In-person' && <Btn size="xs" icon="video" onClick={() => window.open(x.link, '_blank')}>Join</Btn>}</div>)}{!sess.length && <div className="sm mut">No sessions scheduled yet.</div>}</div>
      </div>
    </div>
  </div>;
}
function PTasks({ s, o, nav }) {
  const ts = onbTasks(s, o.id).filter(t => t.owner === 'New Joiner' || t.phase === 'Day 1' || t.cat === 'Review');
  return <div><PHead icon="clipboard" title="My Tasks" sub="Things you need to do, and what others are doing for you" />
    <div className="card"><DataTable rows={ts} cols={[{ k: 'title', label: 'Task', r: t => <div><div className="sb">{t.title}</div><div className="xs mut">{t.owner === 'New Joiner' ? 'Your action' : `Handled by ${t.assignee}`}</div></div> }, { k: 'phase', label: 'When', r: t => <span className="tag">{t.phase}</span> }, { k: 'due', label: 'Due', r: t => fmtD(t.due) }, { k: 'status', label: 'Status', r: t => <Pill s={isOverdue(t) ? 'Overdue' : t.status} /> },
      { k: 'a', label: '', nosort: true, stop: true, r: t => t.owner !== 'New Joiner' || t.status === 'Completed' ? null : t.key ? <Btn size="xs" v="primary" iconR="arrowRight" onClick={() => nav({ docs_submit: 'p-docs', policy: 'p-policy', induction: 'p-training' }[t.key] || 'portal')}>Do it</Btn> : <Btn size="xs" v="primary" onClick={() => OB.taskAct(t.id, 'submit')}>Mark done</Btn> }]} /></div></div>;
}
function PDocs({ s, o }) {
  const [consent, setConsent] = useState(false);
  const pick = name => { const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.pdf,.jpg,.jpeg,.png'; inp.onchange = () => { const f = inp.files[0]; if (!f) return; if (f.size > 5 * 1024 * 1024) { toast('File must be under 5 MB', 'err'); return; } OB.uploadDoc(o.id, name, f.name); }; inp.click(); };
  return <div><PHead icon="file" title="My Documents" sub="Upload clear scans (PDF/JPG/PNG, max 5 MB). HR will verify each document." />
    <div className="card mb16"><div className="ch">Joining documents<span className="ca"><Pill s={docStatus(o)} /></span></div>
      {o.docs.map(d => <div key={d.name} className="row" style={{ padding: '12px 16px', borderBottom: '1px solid var(--bd2)' }}><IconCircle n={d.status === 'Verified' ? 'checkCircle' : d.status === 'Rejected' ? 'alert' : 'file'} tone={d.status === 'Verified' ? 'green' : d.status === 'Rejected' ? 'red' : d.status === 'Submitted' ? 'blue' : 'gray'} s={36} is={16} />
        <div style={{ flex: 1 }}><div className="sb">{d.name} {d.mand && <span className="xs" style={{ color: 'var(--red)' }}>*</span>}</div><div className="xs mut">{d.status === 'Rejected' ? <span style={{ color: 'var(--red)' }}>Re-upload needed: {d.reason}</span> : d.status === 'Submitted' ? 'Uploaded — waiting for HR verification' : d.status === 'Verified' ? 'Verified by HR' : 'Not uploaded yet'}</div></div>
        <Pill s={d.status} />{(d.status === 'Pending' || d.status === 'Rejected') && <Btn size="sm" v="primary" icon="upload" onClick={() => pick(d.name)}>Upload</Btn>}{d.status === 'Submitted' && <Btn size="sm" icon="refresh" onClick={() => pick(d.name)}>Replace</Btn>}</div>)}</div>
    <div className="card pad"><div className="b mb12">Background verification consent</div>
      {o.bgv.consent ? <div className="note green"><Icon n="checkCircle" s={16} />Consent given. Verification is {o.bgv.status === 'Clear' ? 'complete' : 'in progress with ' + (o.bgv.vendor || 'our partner')}.</div> : <><p className="sm" style={{ color: 'var(--ink2)', lineHeight: 1.6 }}>I authorise TechNova Solutions and its verification partner to verify my identity, address, education, employment history and criminal records, in line with the Digital Personal Data Protection Act, 2023.</p>
        <Check on={consent} onChange={setConsent} style={{ marginTop: 12 }}>I have read and agree to the above</Check><div className="mt12"><Btn v="primary" icon="pen" disabled={!consent} onClick={() => OB.update(o.id, { bgv: { ...o.bgv, consent: true } }, 'Consent submitted — thank you!', 'Joiner gave BGV consent')}>Give Consent</Btn></div></>}</div>
  </div>;
}
function PPolicy({ s, o }) {
  const [open, setOpen] = useState(null); const [agree, setAgree] = useState(false); const [sig, setSig] = useState(''); const [err, setErr] = useState('');
  const pol = open && s.policies.find(p => p.id === open);
  return <div><PHead icon="fileCheck" title="Company Policies" sub="Please read each policy and acknowledge it with your e-signature" />
    <div className="grid g2">{o.policies.map(p => { const x = s.policies.find(y => y.id === p.id) || {}; return <div key={p.id} className="card pad"><div className="row"><IconCircle n="file" tone={p.status === 'Acknowledged' ? 'green' : 'blue'} s={40} is={18} /><div style={{ flex: 1 }}><div className="b">{x.name}</div><div className="xs mut">{x.ver} · {x.pages} pages · due {fmtD(addDays(o.doj, x.due || 3))}</div></div><Pill s={p.status} /></div>
      <div className="row mt12">{x.mand && <Pill tone="red">Mandatory</Pill>}<span className="sp" />{p.status === 'Acknowledged' ? <span className="xs mut">Signed {fmtD(p.on)}</span> : <Btn size="sm" v="primary" icon="eye" onClick={() => { setOpen(p.id); setAgree(false); setSig(''); setErr(''); OB.viewPolicy(o.id, p.id); }}>Read & Acknowledge</Btn>}</div></div>; })}</div>
    {pol && <Modal title={pol.name} sub={`${pol.ver} · Effective ${fmtD(pol.eff)}`} icon="fileCheck" w={720} onClose={() => setOpen(null)} footer={<><Btn onClick={() => setOpen(null)}>Later</Btn><Btn v="primary" icon="pen" onClick={() => { if (!agree) { setErr('Please tick the declaration'); return; } if (pol.sign && sig.trim().toLowerCase() !== o.name.toLowerCase()) { setErr(`Type your full name exactly: ${o.name}`); return; } OB.ackPolicy(o.id, pol.id, sig || o.name); setOpen(null); }}>I Acknowledge</Btn></>}>
      <div style={{ height: 260, overflow: 'auto', background: '#fafbfc', border: '1px solid var(--bd)', borderRadius: 10, padding: 18, lineHeight: 1.7, fontSize: 12.5, color: 'var(--ink2)' }}><h4 style={{ marginBottom: 8 }}>{pol.name}</h4><p>{pol.desc}</p><p className="mt12">1. Purpose — This policy sets out the standards expected of all employees of TechNova Solutions.</p><p>2. Scope — Applies to {pol.applies.toLowerCase()} including interns and contract staff.</p><p>3. Responsibilities — Employees must read, understand and comply with this policy. Violations may result in disciplinary action.</p><p>4. Reporting — Concerns can be raised with your manager, HR or the ethics helpline.</p><p>5. Review — This policy is reviewed annually by HR & Legal.</p></div>
      <Check on={agree} onChange={v => { setAgree(v); setErr(''); }} style={{ marginTop: 14 }}>I have read and understood the {pol.name} and agree to comply with it.</Check>
      {pol.sign && <Field label="E-signature — type your full name" req className="mt12"><Inp value={sig} onChange={e => { setSig(e.target.value); setErr(''); }} placeholder={o.name} />{sig && <div className="sig mt8">{sig}</div>}</Field>}
      {err && <div className="note red mt12"><Icon n="alert" s={16} />{err}</div>}
    </Modal>}
  </div>;
}
function PTraining({ s, o }) {
  const ss = s.sessions.filter(x => x.parts.includes(o.id)).sort((a, b) => a.date > b.date ? 1 : -1);
  return <div><PHead icon="cap" title="My Induction Schedule" sub="Sessions you're invited to. Virtual sessions include a meeting link." />
    <div className="col" style={{ gap: 12 }}>{ss.map(x => <div key={x.id} className="card pad row" style={{ gap: 16 }}>
      <div style={{ width: 64, textAlign: 'center', background: 'var(--gL)', borderRadius: 12, padding: '8px 0', color: 'var(--g)' }}><div className="xs sb">{fmtD(x.date).split(' ')[1].toUpperCase()}</div><div style={{ fontSize: 22, fontWeight: 800 }}>{fmtD(x.date).split(' ')[0]}</div></div>
      <div style={{ flex: 1 }}><div className="b">{x.title}</div><div className="sm mut">{x.time} · {x.dur} min · {x.trainer}</div>
        <div className="row mt8" style={{ gap: 6, flexWrap: 'wrap' }}><Pill tone={x.mode === 'Virtual' ? 'purple' : x.mode === 'Hybrid' ? 'teal' : 'blue'}>{x.mode}</Pill>{x.mode !== 'Virtual' && <span className="xs mut row" style={{ gap: 4 }}><Icon n="map" s={12} />{x.venue}</span>}{x.mode !== 'In-person' && <span className="xs mut row" style={{ gap: 4 }}><Icon n="video" s={12} />{x.platform}{x.meetingId ? ` · ID ${x.meetingId} · Passcode ${x.pass}` : ''}</span>}</div></div>
      {x.att[o.id] ? <Pill s={x.att[o.id]} tone={x.att[o.id] === 'Attended' ? 'green' : 'red'} /> : <>{x.mode !== 'In-person' && <><Btn size="sm" icon="copy" onClick={() => { navigator.clipboard?.writeText(x.link); toast('Meeting link copied'); }}>Copy link</Btn><Btn size="sm" v="primary" icon="video" onClick={() => window.open(x.link, '_blank')}>Join Meeting</Btn></>}<Btn size="sm" icon="calendar" onClick={() => toast('Added to your calendar', 'info')}>Add to calendar</Btn></>}
    </div>)}{!ss.length && <Empty title="No sessions yet" sub="HR will invite you to induction sessions soon." />}</div></div>;
}
function PTeam({ s, o }) {
  const b = s.buddyPool.find(x => x.name === o.buddy); const m = PEOPLE.managers.find(x => x.name === o.manager);
  return <div><PHead icon="users" title="My Team & Buddy" sub="The people who'll help you settle in" />
    <div className="grid g3">{[[o.manager, m?.title, 'Reporting Manager', 'Sets your goals and runs your 30-60-90 day reviews.'], [o.buddy, b?.title, 'Onboarding Buddy', 'Your go-to person for everyday questions and team culture.'], [o.hr, 'HR Business Partner', 'HR Contact', 'Help with documents, payroll and policies.']].map(([n, t, r, d]) => <div key={r} className="card pad" style={{ textAlign: 'center' }}>{n ? <><div style={{ display: 'flex', justifyContent: 'center' }}><Avatar name={n} s={64} /></div><div className="b mt12">{n}</div><div className="sm mut">{t}</div><Pill tone="green">{r}</Pill><div className="xs mut mt12" style={{ lineHeight: 1.5 }}>{d}</div><div className="row mt12" style={{ justifyContent: 'center' }}><Btn size="sm" icon="mail" onClick={() => toast('Opening email…', 'info')}>Email</Btn><Btn size="sm" icon="message" onClick={() => toast('Opening chat…', 'info')}>Chat</Btn></div></> : <Empty icon="clock" title={`${r} not assigned yet`} sub="You'll be notified once assigned." />}</div>)}</div>
    <div className="card pad mt16"><div className="b mb12">Your follow-up reviews</div>{o.reviews.map(r => <div key={r.type} className="list-row"><span className="pill dark">{r.type}-day</span><span className="sm" style={{ flex: 1 }}>with {r.reviewer} · {fmtD(r.due)}</span><Pill s={r.status} /></div>)}</div></div>;
}
function PAssets({ s, o }) {
  const as = s.assets.filter(a => a.to === o.id); const its = s.it.filter(r => r.onb === o.id);
  return <div><PHead icon="laptop" title="My Assets & Accounts" sub="Equipment issued to you and your system access" />
    <div className="grid g2"><div className="card"><div className="ch">Assets issued</div><div className="cb">{as.map(a => <div key={a.id} className="list-row"><IconCircle n="laptop" tone="blue" s={36} is={16} /><div style={{ flex: 1 }}><div className="sb">{a.name}</div><div className="xs mut">{a.id} · S/N {a.serial} · issued {fmtD(a.date)}</div></div>{a.ack === 'Acknowledged' ? <Pill s="Acknowledged" /> : <Btn size="sm" v="primary" icon="pen" onClick={() => OB.ackAsset(a.id)}>Acknowledge receipt</Btn>}</div>)}{!as.length && <Empty icon="laptop" title="No assets issued yet" sub="IT will hand over your laptop before or on Day 1." />}</div></div>
      <div className="card"><div className="ch">System access</div><div className="cb">{its.map(r => <div key={r.id}><dl className="kv" style={{ margin: 0 }}><dt>Official email</dt><dd>{r.email}</dd><dt>Username</dt><dd>{r.username}</dd><dt>Applications</dt><dd>{r.apps.join(', ')}</dd><dt>Status</dt><dd><Pill s={r.status} /></dd></dl>{r.status === 'Provisioned' && <div className="note green mt12"><Icon n="key" s={16} />Temporary password has been sent to your personal email.</div>}</div>)}{!its.length && <Empty icon="key" title="Accounts are being set up" />}</div></div></div></div>;
}
function PPayroll({ s, o }) {
  const p = o.payroll; const [f, setF] = useState({ holder: p.bank.holder || o.name, bank: p.bank.bank, acc: p.bank.acc, acc2: p.bank.acc, ifsc: p.bank.ifsc, pan: p.pan, uan: p.uan, regime: p.regime }); const [e, setE] = useState({});
  const u = (k, v) => { setF({ ...f, [k]: v }); setE({ ...e, [k]: '' }); };
  const save = () => { const er = validate(f, { holder: { req: 1, label: 'Account holder name' }, bank: { req: 1, label: 'Bank' }, acc: { req: 1, label: 'Account number', pattern: /^\d{9,18}$/, msg: 'Account number must be 9–18 digits' }, acc2: { req: 1, label: 'Confirm account number', fn: v => v !== f.acc ? 'Account numbers do not match' : '' }, ifsc: { req: 1, label: 'IFSC', pattern: /^[A-Z]{4}0[A-Z0-9]{6}$/, msg: 'IFSC format: HDFC0001234' }, pan: { req: 1, label: 'PAN', pattern: /^[A-Z]{5}\d{4}[A-Z]$/, msg: 'PAN format: ABCDE1234F' }, uan: { pattern: /^\d{12}$/, msg: 'UAN must be 12 digits' } }); setE(er); if (Object.keys(er).length) return; OB.savePayroll(o.id, { bank: { holder: f.holder, bank: f.bank, acc: f.acc, ifsc: f.ifsc, branch: o.loc }, pan: f.pan, uan: f.uan, regime: f.regime, empSubmitted: true, status: p.status === 'Not Started' ? 'In Progress' : p.status }, 'Bank & tax details submitted', 'Joiner submitted bank & tax details'); };
  const locked = p.bankVerified;
  return <div><PHead icon="bank" title="Bank & Tax Details" sub="Needed to set up your salary. Your data is encrypted and visible only to Payroll." />
    {locked && <div className="note green mb12"><Icon n="checkCircle" s={16} />Your bank account has been verified by Payroll. Contact HR to make changes.</div>}
    <div className="card pad"><div className="fgrid f2">
      <Field label="Account holder name" req err={e.holder} hint="As per bank records"><Inp disabled={locked} value={f.holder} bad={e.holder} onChange={x => u('holder', x.target.value)} /></Field>
      <Field label="Bank" req err={e.bank}><Sel disabled={locked} value={f.bank} bad={e.bank} onChange={v => u('bank', v)} options={['HDFC Bank', 'ICICI Bank', 'State Bank of India', 'Axis Bank', 'Kotak Mahindra Bank']} placeholder="Select bank" /></Field>
      <Field label="Account number" req err={e.acc}><Inp disabled={locked} type="password" value={f.acc} bad={e.acc} onChange={x => u('acc', x.target.value.replace(/\D/g, ''))} /></Field>
      <Field label="Confirm account number" req err={e.acc2}><Inp disabled={locked} value={f.acc2} bad={e.acc2} onChange={x => u('acc2', x.target.value.replace(/\D/g, ''))} /></Field>
      <Field label="IFSC code" req err={e.ifsc}><Inp disabled={locked} value={f.ifsc} bad={e.ifsc} onChange={x => u('ifsc', x.target.value.toUpperCase())} placeholder="HDFC0001234" /></Field>
      <Field label="PAN" req err={e.pan}><Inp disabled={locked} value={f.pan} bad={e.pan} onChange={x => u('pan', x.target.value.toUpperCase())} placeholder="ABCDE1234F" /></Field>
      <Field label="UAN (if you had PF before)" err={e.uan}><Inp disabled={locked} value={f.uan} bad={e.uan} onChange={x => u('uan', x.target.value.replace(/\D/g, ''))} placeholder="12 digits" /></Field>
      <Field label="Income tax regime" hint="New Regime is default; Old Regime lets you claim deductions"><Seg value={f.regime} onChange={v => !locked && u('regime', v)} options={['New Regime', 'Old Regime']} /></Field>
    </div>{!locked && <div className="row mt16" style={{ justifyContent: 'flex-end' }}><Btn v="primary" icon="send" onClick={save}>{p.empSubmitted ? 'Update Details' : 'Submit Details'}</Btn></div>}</div></div>;
}
function PFeedback({ s, o }) {
  const [score, setScore] = useState(0); const [text, setText] = useState(''); const [err, setErr] = useState(''); const [self, setSelf] = useState('');
  const r = o.reviews.find(x => x.status !== 'Completed' && x.due <= addDays(TODAY, 15));
  const mine = s.survey.filter(x => x.onb === o.id);
  return <div><PHead icon="message" title="Feedback" sub="Tell us how your onboarding is going — it helps us improve for the next joiner" />
    <div className="grid g2"><div className="card pad"><div className="b">How is your onboarding experience so far?</div><div className="stars mt12" style={{ gap: 6 }}>{[1, 2, 3, 4, 5].map(n => <span key={n} style={{ fontSize: 32 }} className={score >= n ? 'on' : ''} onClick={() => { setScore(n); setErr(''); }}>★</span>)}</div>
      <Field label="Anything we could do better?" className="mt12"><TA value={text} onChange={e => setText(e.target.value)} /></Field>{err && <div className="sm mt8" style={{ color: 'var(--red)' }}>{err}</div>}
      <Btn v="primary" className="mt12" icon="send" onClick={() => { if (!score) { setErr('Please select a rating'); return; } OB.addSurvey({ onb: o.id, score, at: 'Pre-joining', text }); setScore(0); setText(''); }}>Submit Feedback</Btn>
      {mine.length > 0 && <div className="xs mut mt12">You've submitted {mine.length} response(s). Thank you!</div>}</div>
      <div className="card pad"><div className="b">Self-feedback for upcoming review</div>{r ? <><div className="sm mut mt8">{r.type}-day review with {r.reviewer} on {fmtD(r.due)}</div><TA style={{ marginTop: 12 }} value={self} onChange={e => setSelf(e.target.value)} placeholder="What's going well? Where do you need support?" /><Btn className="mt12" v="primary" disabled={!self.trim()} onClick={() => { OB.update(o.id, { reviews: o.reviews.map(x => x.type === r.type ? { ...x, emp: self } : x) }, 'Shared with your manager', 'Joiner submitted self-feedback for ' + r.type + '-day review'); setSelf(''); }}>Share with manager</Btn></> : <div className="sm mut mt8">Your first review opens 15 days before it's due ({o.reviews[0] ? fmtD(o.reviews[0].due) : '—'}).</div>}</div></div></div>;
}
export { PortalPage };
