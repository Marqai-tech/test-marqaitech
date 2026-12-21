'use client';

/* Preboarding module screens — ported to the approved Genspark design system.
 *
 * Flow: Send Invitation → Document Review → BGV Initiation → Employee Creation.
 * Only candidates whose offer is ACCEPTED enter the pipeline. Every screen works
 * on INDIVIDUAL employees (send / review / initiate / create per person), not
 * just lists. Green application palette throughout — no indigo.
 */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState } from 'react';
import { TODAY, addDays, diffDays, fmtD, DOC_TYPES, BGV_CHECKS, BGV_VENDORS, useStore, OB, pbOf, pbDocState, pbReady, pbBlockers, pbNextEmpId } from './ob-store';
import { Icon, Pill, Btn, Field, Inp, Sel, Seg, ChipSel, Tabs, SearchBox, RowMenu, Modal, Drawer, Confirm, toast, DataTable, PBar, PageHead, Card, Kpi2, HowTo, TONES } from './ob-ui';

/* ---------- shared helpers ---------- */
const PW_A = ['Falcon', 'Harbor', 'Maple', 'Nimbus', 'Quartz', 'Solar', 'Cedar', 'Lumen', 'Aurora', 'Zephyr'];
const PW_B = ['Tiger', 'Rocket', 'Panda', 'Storm', 'Comet', 'Ember', 'Onyx', 'Delta', 'Nova', 'Ridge'];
const PW_SYM = ['#', '$', '!', '@', '&'];
const genPassword = () => PW_A[Math.floor(Math.random() * PW_A.length)] + PW_SYM[Math.floor(Math.random() * PW_SYM.length)] + PW_B[Math.floor(Math.random() * PW_B.length)] + String(10 + Math.floor(Math.random() * 90));
const pwStrength = p => (p.length >= 14 ? ['Strong', '#15965f'] : p.length >= 10 ? ['Good', '#d98200'] : ['Weak', '#cf3434']);
const copyText = t => { try { navigator.clipboard.writeText(t); toast('Copied to clipboard'); } catch (e) { toast('Copy failed — select the text manually', 'err'); } };
const INV_TONE = { 'Not Sent': 'gray', Sent: 'green', Viewed: 'teal' };
const DOCST_TONE = { Verified: 'green', Submitted: 'blue', Pending: 'amber', Rejected: 'red' };
const BGV_TONE = { 'Not Started': 'gray', 'In Progress': 'amber', Clear: 'green', Discrepancy: 'red' };
const pad = (n, w) => String(n).padStart(w, '0');

function HistoryList({ items }) {
  return <div style={{ display: 'grid', gap: 8 }}>
    {items.length ? items.map((h, i) => <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
      <span style={{ width: 7, height: 7, borderRadius: 4, background: 'var(--g)', marginTop: 5, flex: 'none' }} />
      <div><div style={{ color: 'var(--ink)', fontSize: 12.5 }}>{h.a}</div><div className="xs mut">{h.ts} · {h.by}</div></div>
    </div>) : <p className="sm mut">No activity yet.</p>}
  </div>;
}

function CandHead({ c }) {
  return <div className="row" style={{ gap: 12 }}>
    <span style={{ width: 42, height: 42, borderRadius: 12, background: 'var(--gL)', color: 'var(--g)', display: 'grid', placeItems: 'center', fontWeight: 800, fontSize: 14, flex: 'none' }}>{c.name.split(' ').map(x => x[0]).slice(0, 2).join('')}</span>
    <div><div className="sb" style={{ fontSize: 14 }}>{c.name}</div><div className="xs mut">{c.id} · {c.title} · {c.dept} · joins {fmtD(c.doj)}</div></div>
  </div>;
}

/* ================= 1 · SEND INVITATIONS ================= */
function SendInviteModal({ c, onClose }) {
  return <Modal title="Send Preboarding Invitation" icon="send" sub="Individual action — this invitation goes only to this candidate." onClose={onClose} w={620}
    footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" icon="send" onClick={() => { OB.pbInvite(c.id); onClose(); }}>Send Invitation</Btn></>}>
    <div className="note green" style={{ marginBottom: 12 }}><Icon n="info" s={16} />The candidate receives a joiner-portal link to upload documents and give BGV consent.</div>
    <div style={{ border: '1px solid var(--bd)', borderRadius: 12, overflow: 'hidden' }}>
      <div style={{ background: 'var(--gL)', padding: '12px 16px', borderBottom: '1px solid var(--gM)' }}>
        <div className="sb">Preboarding Invitation — {c.name}</div><div className="xs mut">To: {c.email} · From: Meera Bansal (HR)</div>
      </div>
      <div style={{ padding: 16, lineHeight: 1.7, fontSize: 12.5, color: 'var(--ink2)' }}>
        <p>Dear <b>{c.name}</b>,</p>
        <p className="mt8">Welcome to the team! Your offer for the <b>{c.title}</b> role ({c.dept}) has been accepted and your joining date is <b>{fmtD(c.doj)}</b>.</p>
        <p className="mt8">Please complete your preboarding before Day 1:</p>
        <div className="mt8" style={{ display: 'grid', gap: 6 }}>
          {['Open your joiner portal (link below)', 'Upload the mandatory joining documents', 'Give consent for background verification'].map(s => <div key={s} className="row" style={{ gap: 8 }}><Icon n="checkCircle" s={14} c="#15965f" />{s}</div>)}
        </div>
        <div className="mt12" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, background: 'var(--g)', color: '#fff', borderRadius: 9, padding: '8px 16px', fontWeight: 700, fontSize: 12 }}><Icon n="link" s={14} />Open Joiner Portal</div>
        <p className="xs mut mt12">This link is valid till your joining date and is personal to you.</p>
      </div>
    </div>
  </Modal>;
}

function PbInvitePage({ s }) {
  const [q, setQ] = useState('');
  const [tab, setTab] = useState('pending');
  const [send, setSend] = useState(null);
  const [hist, setHist] = useState(null);
  const accepted = s.candidates.filter(c => c.status === 'Offer Accepted' && (c.name + c.email + c.dept + c.title).toLowerCase().includes(q.toLowerCase()));
  const pbOfC = c => pbOf(s, c.id);
  const pending = accepted.filter(c => pbOfC(c).invite.status === 'Not Sent');
  const invited = accepted.filter(c => pbOfC(c).invite.status !== 'Not Sent');
  const cols = [
    { k: 'name', label: 'Candidate', r: c => <EmpMini c={c} /> },
    { k: 'title', label: 'Role', r: c => <div><div className="sb">{c.title}</div><div className="xs mut">{c.dept} · {c.type}</div></div> },
    { k: 'accepted', label: 'Offer Accepted', r: c => fmtD(c.accepted) },
    { k: 'doj', label: 'Date of Joining', r: c => { const d = diffDays(c.doj, TODAY); return <div><div className="sb">{fmtD(c.doj)}</div><div className="xs" style={{ color: d <= 14 ? 'var(--red)' : 'var(--mut)' }}>{d} days away</div></div>; } },
    { k: 'inv', label: 'Invitation', nosort: true, r: c => <Pill s={pbOfC(c).invite.status} tone={INV_TONE[pbOfC(c).invite.status]} /> },
    { k: 'act', label: 'Actions', nosort: true, stop: true, r: c => pbOfC(c).invite.status === 'Not Sent'
      ? <Btn size="xs" v="primary" icon="send" onClick={() => setSend(c)}>Send Invitation</Btn>
      : <div className="row" style={{ gap: 6 }}><Btn size="xs" icon="refresh" onClick={() => OB.pbResend(c.id)}>Resend</Btn><RowMenu items={[{ label: 'Resend invitation', icon: 'send', onClick: () => OB.pbResend(c.id) }, { label: 'View invitation history', icon: 'history', onClick: () => setHist(c) }]} /></div> },
  ];
  return <div>
    <PageHead crumbs={['Pre-boarding', 'Send Invitations']} icon="send" title="Send Invitations" sub="Only candidates whose offer is ACCEPTED enter preboarding. Invite each person individually to open their portal and upload documents." />
    <HowTo storageKey="pbinvite" title="How preboarding invitations work" steps={[
      { t: 'Offer accepted', d: 'The candidate lands here automatically from Recruitment', who: 'Recruiter' },
      { t: 'Send invitation', d: 'One click per candidate — portal link + document checklist', who: 'HR' },
      { t: 'Candidate opens portal', d: 'Invitation status turns to Viewed', who: 'New Joiner' },
      { t: 'Documents & BGV follow', d: 'Track them in the next preboarding tabs', who: 'HR' }]} />
    <div className="grid g4 mb16">
      <Kpi2 icon="userCheck" tone="green" l="Offers Accepted" v={accepted.length} onClick={() => setTab('pending')} />
      <Kpi2 icon="send" tone="teal" l="Invitation Sent" v={invited.length} onClick={() => setTab('invited')} />
      <Kpi2 icon="clock" tone="amber" l="Awaiting Invitation" v={pending.length} onClick={() => setTab('pending')} />
      <Kpi2 icon="eye" tone="blue" l="Opened by Candidate" v={accepted.filter(c => pbOfC(c).invite.status === 'Viewed').length} onClick={() => setTab('invited')} />
    </div>
    <div className="note green mb12"><Icon n="userCheck" s={16} /><span><b>Accepted offers only.</b> Candidates who have not accepted their offer never appear in preboarding.</span></div>
    <div className="card" style={{ padding: 12, marginBottom: 12 }}><div className="row"><SearchBox value={q} onChange={setQ} placeholder="Search candidate by name, email, role…" style={{ maxWidth: 380 }} /><span className="sp" /><span className="sm mut">{accepted.length} accepted offer{accepted.length === 1 ? '' : 's'}</span></div></div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'pending', label: 'Awaiting Invitation', icon: 'clock', count: pending.length }, { id: 'invited', label: 'Invited', icon: 'send', count: invited.length }]} />
    {tab === 'pending' && <div className="card"><DataTable rows={pending} cols={cols} empty="Every accepted candidate has been invited. New acceptances appear here automatically." /></div>}
    {tab === 'invited' && <div className="card"><DataTable rows={invited} cols={cols} empty="No invitations sent yet." /></div>}
    {send && <SendInviteModal c={send} onClose={() => setSend(null)} />}
    {hist && <Drawer title="Invitation History" icon="history" sub={hist.name} onClose={() => setHist(null)} w={520}><HistoryList items={pbOf(s, hist.id).hist} /></Drawer>}
  </div>;
}
function EmpMini({ c }) {
  return <div className="row" style={{ gap: 9 }}>
    <span style={{ width: 30, height: 30, borderRadius: 9, background: 'var(--gL)', color: 'var(--g)', display: 'grid', placeItems: 'center', fontWeight: 800, fontSize: 10.5, flex: 'none' }}>{c.name.split(' ').map(x => x[0]).slice(0, 2).join('')}</span>
    <div><div className="sb">{c.name}</div><div className="xs mut">{c.id} · {c.email}</div></div>
  </div>;
}

/* ================= 2 · DOCUMENT REVIEW ================= */
function DocReviewDrawer({ c, s, onClose }) {
  const pb = pbOf(s, c.id);
  const [rej, setRej] = useState(null);
  const mand = pb.docs.filter(d => d.mand);
  const verified = mand.filter(d => d.status === 'Verified').length;
  return <Drawer title="Document Review" icon="fileCheck" sub={`${c.name} · review each document individually`} onClose={onClose} w={640}
    footer={<><Btn icon="clock" onClick={() => OB.pbRemind(c.id, 'pending document uploads')}>Send Reminder</Btn><Btn v="primary" icon="check" disabled={!pb.docs.some(d => d.status === 'Submitted')} onClick={() => OB.pbVerifyAll(c.id)}>Verify All Submitted</Btn></>}>
    <div className="row mb12" style={{ gap: 10 }}>
      <Pill s={`Verified ${verified}/${mand.length}`} tone={verified === mand.length ? 'green' : 'blue'} dot />
      <Pill s={`Overall: ${pbDocState(pb)}`} tone={DOCST_TONE[pbDocState(pb)]} />
      <span className="sp" /><span className="xs mut">Uploaded via candidate portal</span>
    </div>
    <div style={{ display: 'grid', gap: 8 }}>
      {pb.docs.map(d => <div key={d.name} className="card" style={{ padding: '10px 12px', display: 'flex', alignItems: 'center', gap: 10 }}>
        <Icon n={d.mand ? 'fileCheck' : 'file'} s={18} c={d.status === 'Verified' ? '#15965f' : d.status === 'Rejected' ? '#cf3434' : '#5b6b78'} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="row" style={{ gap: 6 }}><span className="sb" style={{ fontSize: 12.5 }}>{d.name}</span>{d.mand && <span className="tag" style={{ background: 'var(--gL)', color: 'var(--gH)' }}>Mandatory</span>}</div>
          <div className="xs mut">{d.file ? d.file + ' · ' : ''}{d.on ? 'on ' + fmtD(d.on) : 'not uploaded yet'}{d.reason ? ' · ' + d.reason : ''}</div>
        </div>
        <Pill s={d.status} tone={DOCST_TONE[d.status]} />
        {d.status === 'Submitted' && <div className="row" style={{ gap: 5 }}>
          <Btn size="xs" v="primary" icon="check" onClick={() => OB.pbDoc(c.id, d.name, 'Verified')}>Verify</Btn>
          <Btn size="xs" v="danger" icon="x" onClick={() => setRej(d)}>Reject</Btn>
        </div>}
        {d.status === 'Pending' && <RowMenu items={[{ label: 'Simulate portal upload (demo)', icon: 'upload', onClick: () => OB.pbSimulateUpload(c.id, d.name) }, { label: 'Remind candidate', icon: 'clock', onClick: () => OB.pbRemind(c.id, d.name) }]} />}
        {d.status === 'Verified' && <RowMenu items={[{ label: 'Undo — request re-upload', icon: 'refresh', danger: true, onClick: () => OB.pbDoc(c.id, d.name, 'Rejected', 'Please re-upload a clear copy') }]} />}
      </div>)}
    </div>
    {rej && <Confirm title={`Reject “${rej.name}”`} danger withReason reasonLabel="Reason for rejection" msg="The candidate will be asked to re-upload this document with the reason you enter." okLabel="Reject Document" onClose={() => setRej(null)} onOk={r => OB.pbDoc(c.id, rej.name, 'Rejected', r)} />}
  </Drawer>;
}

function PbDocsPage({ s }) {
  const [q, setQ] = useState('');
  const [tab, setTab] = useState('review');
  const [open, setOpen] = useState(null);
  const accepted = s.candidates.filter(c => c.status === 'Offer Accepted');
  const rows = accepted.filter(c => (c.name + c.dept).toLowerCase().includes(q.toLowerCase()));
  const pbOfC = c => pbOf(s, c.id);
  const invited = rows.filter(c => pbOfC(c).invite.status !== 'Not Sent');
  const toReview = invited.filter(c => pbOfC(c).docs.some(d => d.status === 'Submitted'));
  const docsProgress = c => { const pb = pbOfC(c); const m = pb.docs.filter(d => d.mand); return Math.round(m.filter(d => d.status === 'Verified').length / (m.length || 1) * 100); };
  const cols = [
    { k: 'name', label: 'Candidate', r: c => <EmpMini c={c} /> },
    { k: 'title', label: 'Role', r: c => <div className="xs" style={{ color: 'var(--ink2)' }}>{c.title} · {c.dept}</div> },
    { k: 'inv', label: 'Invitation', nosort: true, r: c => <Pill s={pbOfC(c).invite.status} tone={INV_TONE[pbOfC(c).invite.status]} /> },
    { k: 'prog', label: 'Mandatory Docs Verified', w: 190, r: c => <PBar v={docsProgress(c)} /> },
    { k: 'st', label: 'Document Status', nosort: true, r: c => <Pill s={pbDocState(pbOfC(c))} tone={DOCST_TONE[pbDocState(pbOfC(c))]} /> },
    { k: 'act', label: 'Actions', nosort: true, stop: true, r: c => <div className="row" style={{ gap: 6 }}>
      <Btn size="xs" v={pbOfC(c).docs.some(d => d.status === 'Submitted') ? 'primary' : 'secondary'} icon="fileCheck" onClick={() => setOpen(c)}>Review Documents</Btn>
      <RowMenu items={[{ label: 'Send document reminder', icon: 'clock', onClick: () => OB.pbRemind(c.id, 'pending document uploads') }, { label: 'View invitation history', icon: 'history', onClick: () => setOpen(c) }]} />
    </div> },
  ];
  const rejCount = s.pb.reduce((n, p) => n + p.docs.filter(d => d.status === 'Rejected').length, 0);
  return <div>
    <PageHead crumbs={['Pre-boarding', 'Document Review']} icon="fileCheck" title="Document Review" sub="Documents uploaded by each accepted candidate land here — verify or reject them individually with a reason." />
    <HowTo storageKey="pbdocs" title="How document review works" steps={[
      { t: 'Invitation sent', d: 'Candidate receives the portal link and uploads documents', who: 'New Joiner' },
      { t: 'HR reviews', d: 'Open the candidate and verify / reject each document', who: 'HR' },
      { t: 'Rejections', d: 'Candidate re-uploads with your reason attached', who: 'New Joiner' },
      { t: 'All mandatory verified', d: 'The joiner becomes eligible for BGV & employee creation', who: 'System' }]} />
    <div className="grid g4 mb16">
      <Kpi2 icon="clock" tone="amber" l="Awaiting Review" v={toReview.length} onClick={() => setTab('review')} />
      <Kpi2 icon="checkCircle" tone="green" l="Fully Verified" v={invited.filter(c => pbDocState(pbOfC(c)) === 'Verified').length} onClick={() => setTab('all')} />
      <Kpi2 icon="xCircle" tone="red" l="Rejected Docs" v={rejCount} onClick={() => setTab('all')} />
      <Kpi2 icon="file" tone="blue" l="Documents Pending Upload" v={invited.filter(c => pbDocState(pbOfC(c)) === 'Pending').length} onClick={() => setTab('all')} />
    </div>
    <div className="card" style={{ padding: 12, marginBottom: 12 }}><div className="row"><SearchBox value={q} onChange={setQ} placeholder="Search candidate…" style={{ maxWidth: 380 }} /><span className="sp" /><span className="sm mut">Only invited (offer-accepted) candidates can upload documents</span></div></div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'review', label: 'To Review', icon: 'clock', count: toReview.length }, { id: 'all', label: 'All Invited Candidates', icon: 'users', count: invited.length }]} />
    <div className="card"><DataTable rows={tab === 'review' ? toReview : invited} cols={cols} empty={tab === 'review' ? 'Nothing awaiting review — submitted documents appear here.' : 'No invited candidates yet — send invitations first.'} /></div>
    {open && <DocReviewDrawer c={open} s={s} onClose={() => setOpen(null)} />}
  </div>;
}

/* ================= 3 · BGV INITIATION ================= */
function InitiateBgvModal({ c, onClose }) {
  const [vendor, setVendor] = useState('AuthBridge');
  const [checks, setChecks] = useState(['Identity', 'Address', 'Education', 'Employment', 'Criminal Record']);
  const [err, setErr] = useState('');
  return <Modal title="Initiate Background Verification" icon="shieldCheck" sub={`Individual action for ${c.name} — the case runs with this vendor only.`} onClose={onClose} w={560}
    footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" icon="shieldCheck" onClick={() => { if (!checks.length) { setErr('Select at least one check'); return; } OB.pbBgv(c.id, { vendor, checks, consent: true, tat: 10 }); onClose(); }}>Initiate BGV</Btn></>}>
    <Field label="Verification Vendor" req><Sel value={vendor} onChange={setVendor} options={BGV_VENDORS} /></Field>
    <Field label="Checks in Package" req hint={err || 'Select the checks to run for this candidate'} err={err}><ChipSel value={checks} onChange={setChecks} options={BGV_CHECKS} /></Field>
    <div className="note green"><Icon n="info" s={16} />A consent request is sent to {c.name.split(' ')[0]} first. Verification starts as soon as consent is given.</div>
  </Modal>;
}

function BgvCaseDrawer({ c, s, onClose }) {
  const pb = pbOf(s, c.id);
  const [disc, setDisc] = useState(null);
  const done = pb.bgv.checks.filter(x => x.status === 'Verified').length;
  return <Drawer title="BGV Case" icon="shieldCheck" sub={`${c.name} · ${pb.bgv.caseId} · ${pb.bgv.vendor}`} onClose={onClose} w={620}
    footer={<><Btn v="primary" icon="check" disabled={pb.bgv.status !== 'In Progress'} onClick={() => OB.pbCloseBgv(c.id, 'Clear')}>Close as Clear</Btn><Btn v="danger" icon="xCircle" disabled={pb.bgv.status !== 'In Progress'} onClick={() => setDisc(true)}>Close as Discrepancy</Btn></>}>
    <div className="row mb12" style={{ gap: 10 }}>
      <Pill s={pb.bgv.status} tone={BGV_TONE[pb.bgv.status]} dot />
      {pb.bgv.consent && <Pill s="Consent given" tone="green" />}
      <span className="sp" /><span className="xs mut">{done}/{pb.bgv.checks.length} checks verified{pb.bgv.initiated ? ' · initiated ' + fmtD(pb.bgv.initiated) : ''}</span>
    </div>
    <div style={{ display: 'grid', gap: 8 }}>
      {pb.bgv.checks.map((x, i) => <div key={x.name} className="card" style={{ padding: '10px 12px', display: 'flex', alignItems: 'center', gap: 10 }}>
        <Icon n={x.status === 'Verified' ? 'checkCircle' : x.status === 'Discrepancy' ? 'xCircle' : 'clock'} s={17} c={x.status === 'Verified' ? '#15965f' : x.status === 'Discrepancy' ? '#cf3434' : '#d98200'} />
        <div style={{ flex: 1 }}><div className="sb" style={{ fontSize: 12.5 }}>{x.name}</div>{x.remarks && <div className="xs mut">{x.remarks}</div>}</div>
        <Pill s={x.status} tone={x.status === 'Verified' ? 'green' : x.status === 'Discrepancy' ? 'red' : 'amber'} />
        {pb.bgv.status === 'In Progress' && x.status === 'In Progress' && <div className="row" style={{ gap: 5 }}>
          <Btn size="xs" v="primary" icon="check" onClick={() => OB.pbCheck(c.id, i, 'Verified')}>Verified</Btn>
          <Btn size="xs" v="danger" icon="x" onClick={() => setDisc(i)}>Discrepancy</Btn>
        </div>}
      </div>)}
    </div>
    <div className="divider" /><HistoryList items={pb.hist.slice(0, 6)} />
    {disc !== null && disc !== true && <Confirm title={`Mark “${pb.bgv.checks[disc].name}” as Discrepancy`} danger withReason reasonLabel="Discrepancy detail" msg="The check is flagged and the vendor re-confirms with the candidate." okLabel="Mark Discrepancy" onClose={() => setDisc(null)} onOk={r => OB.pbCheck(c.id, disc, 'Discrepancy', r)} />}
    {disc === true && <Confirm title="Close BGV as Discrepancy" danger withReason reasonLabel="Summary for the record" msg="The case is closed with a discrepancy verdict. HR review is required before proceeding." okLabel="Close Case" onClose={() => setDisc(null)} onOk={r => OB.pbCloseBgv(c.id, 'Discrepancy', r)} />}
  </Drawer>;
}

function PbBgvPage({ s }) {
  const [q, setQ] = useState('');
  const [tab, setTab] = useState('active');
  const [init, setInit] = useState(null);
  const [open, setOpen] = useState(null);
  const accepted = s.candidates.filter(c => c.status === 'Offer Accepted' && (c.name + c.dept).toLowerCase().includes(q.toLowerCase()));
  const pbOfC = c => pbOf(s, c.id);
  const active = accepted.filter(c => ['In Progress', 'Discrepancy'].includes(pbOfC(c).bgv.status));
  const clear = accepted.filter(c => pbOfC(c).bgv.status === 'Clear');
  const notStarted = accepted.filter(c => pbOfC(c).bgv.status === 'Not Started');
  const rows = tab === 'active' ? active : tab === 'clear' ? clear : notStarted;
  const cols = [
    { k: 'name', label: 'Candidate', r: c => <EmpMini c={c} /> },
    { k: 'docs', label: 'Documents', nosort: true, r: c => <Pill s={pbDocState(pbOfC(c))} tone={DOCST_TONE[pbDocState(pbOfC(c))]} /> },
    { k: 'vendor', label: 'Vendor', r: c => pbOfC(c).bgv.vendor || '—' },
    { k: 'case', label: 'Case ID', r: c => pbOfC(c).bgv.caseId || '—' },
    { k: 'chk', label: 'Checks', nosort: true, r: c => { const b = pbOfC(c).bgv; return b.checks.length ? <span className="sm sb">{b.checks.filter(x => x.status === 'Verified').length}/{b.checks.length} <span className="xs mut">verified</span></span> : <span className="xs mut">—</span>; } },
    { k: 'st', label: 'BGV Status', nosort: true, r: c => <Pill s={pbOfC(c).bgv.status} tone={BGV_TONE[pbOfC(c).bgv.status]} dot /> },
    { k: 'act', label: 'Actions', nosort: true, stop: true, r: c => pbOfC(c).bgv.status === 'Not Started'
      ? <Btn size="xs" v="primary" icon="shieldCheck" onClick={() => setInit(c)}>Initiate BGV</Btn>
      : <Btn size="xs" icon="eye" onClick={() => setOpen(c)}>Open Case</Btn> },
  ];
  return <div>
    <PageHead crumbs={['Pre-boarding', 'BGV Initiation']} icon="shieldCheck" title="BGV Initiation" sub="Start and track background verification per candidate — vendor, package, consent and every check." />
    <HowTo storageKey="pbbgv" title="How BGV works in preboarding" steps={[
      { t: 'Initiate', d: 'Pick vendor + checks for the individual candidate', who: 'HR' },
      { t: 'Consent', d: 'Candidate authorises verification in the portal', who: 'New Joiner' },
      { t: 'Checks run', d: 'Mark each check Verified or Discrepancy with remarks', who: 'Vendor / HR' },
      { t: 'Clear', d: 'Case closed as Clear — candidate ready for employee creation', who: 'HR' }]} />
    <div className="grid g4 mb16">
      <Kpi2 icon="clock" tone="amber" l="In Progress" v={active.filter(c => pbOfC(c).bgv.status === 'In Progress').length} onClick={() => setTab('active')} />
      <Kpi2 icon="checkCircle" tone="green" l="Clear" v={clear.length} onClick={() => setTab('clear')} />
      <Kpi2 icon="xCircle" tone="red" l="Discrepancy" v={active.filter(c => pbOfC(c).bgv.status === 'Discrepancy').length} onClick={() => setTab('active')} />
      <Kpi2 icon="shield" tone="blue" l="Not Initiated" v={notStarted.length} onClick={() => setTab('new')} />
    </div>
    <div className="card" style={{ padding: 12, marginBottom: 12 }}><div className="row"><SearchBox value={q} onChange={setQ} placeholder="Search candidate…" style={{ maxWidth: 380 }} /><span className="sp" /><span className="sm mut">Consent is collected in the candidate portal before checks start</span></div></div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'active', label: 'Active Cases', icon: 'clock', count: active.length }, { id: 'clear', label: 'Clear', icon: 'checkCircle', count: clear.length }, { id: 'new', label: 'Not Initiated', icon: 'shield', count: notStarted.length }]} />
    <div className="card"><DataTable rows={rows} cols={cols} empty="No candidates in this state." /></div>
    {init && <InitiateBgvModal c={init} onClose={() => setInit(null)} />}
    {open && <BgvCaseDrawer c={open} s={s} onClose={() => setOpen(null)} />}
  </div>;
}

/* ================= 4 · EMPLOYEE CREATION ================= */
function IdFormatCard({ s }) {
  const f = s.settings.pbId || { prefix: 'Marq', pad: 2, next: 1 };
  const [prefix, setPrefix] = useState(f.prefix);
  const [padW, setPadW] = useState(String(f.pad));
  const next = (f.next || 1);
  const prev = w => { const p = prefix || 'EMP'; return [0, 1, 2].map(i => p + pad(next + i, +w)); };
  return <Card title="Employee ID Format" icon="settings" dark action={<Btn size="xs" v="primary" icon="save" disabled={!prefix.trim()} onClick={() => OB.pbSaveIdFormat(prefix.trim(), +padW)}>Save Format</Btn>}>
    <div className="row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <Field label="Prefix" hint="Any name — e.g. Marq, TN, EMP" style={{ width: 180 }}><Inp value={prefix} onChange={e => setPrefix(e.target.value)} placeholder="Marq" /></Field>
      <Field label="Number Width" hint="Digits after the prefix" style={{ width: 180 }}><Sel value={padW} onChange={setPadW} options={['1', '2', '3', '4']} /></Field>
      <div style={{ flex: 1, minWidth: 220 }}>
        <div className="xs mut sb" style={{ marginBottom: 6 }}>NEXT IDs THAT WILL BE GENERATED</div>
        <div className="row" style={{ gap: 6 }}>{prev(padW).map((x, i) => <span key={x} className="tag" style={{ background: i === 0 ? 'var(--g)' : 'var(--gL)', color: i === 0 ? '#fff' : 'var(--gH)', fontWeight: 800, fontSize: 12, padding: '5px 12px' }}>{x}{i === 0 ? ' · next' : ''}</span>)}</div>
        <div className="xs mut mt8">Saved here → used everywhere. The Employee ID is locked on creation and follows this rule automatically.</div>
      </div>
    </div>
  </Card>;
}

function CreateEmpModal({ c, s, onClose }) {
  const [mode, setMode] = useState('auto');
  const [pwd, setPwd] = useState(genPassword());
  const [manual, setManual] = useState('');
  const [show, setShow] = useState(false);
  const [created, setCreated] = useState(null);
  const empId = pbNextEmpId(s);
  const val = mode === 'auto' ? pwd : manual;
  const st = pwStrength(val);
  const valid = mode === 'auto' || (val.length >= 10 && /[A-Za-z]/.test(val) && /\d/.test(val) && /[^A-Za-z0-9]/.test(val));
  const doCreate = () => { const id = OB.pbCreateEmp(c.id, val, mode === 'auto' ? 'auto-generated' : 'set manually'); setCreated({ id, pwd: val }); };
  if (created) return <Modal title="Employee Created" icon="checkCircle" onClose={onClose} w={560} footer={<Btn v="primary" onClick={onClose}>Done</Btn>}>
    <div style={{ textAlign: 'center', padding: '6px 0 14px' }}>
      <div style={{ width: 56, height: 56, borderRadius: 18, background: 'var(--gL)', color: 'var(--g)', display: 'grid', placeItems: 'center', margin: '0 auto 10px' }}><Icon n="checkCircle" s={30} /></div>
      <div className="sb" style={{ fontSize: 15 }}>{c.name} is now an employee</div>
      <div className="sm mut mt8">Credentials below — share them over a secure channel only.</div>
    </div>
    <div className="cred"><div><div className="xs mut">EMPLOYEE ID (locked)</div><code className="sb" style={{ fontSize: 16, letterSpacing: 1 }}>{created.id}</code></div><Btn size="xs" icon="copy" onClick={() => copyText(created.id)}>Copy</Btn></div>
    <div className="cred"><div><div className="xs mut">LOGIN PASSWORD</div><code className="sb" style={{ fontSize: 16, letterSpacing: 1 }}>{created.pwd}</code></div><Btn size="xs" icon="copy" onClick={() => copyText(created.pwd)}>Copy</Btn></div>
    <div className="note green mt12"><Icon n="lock" s={16} />The Employee ID followed your saved format rule and cannot be edited here.</div>
  </Modal>;
  return <Modal title="Create Employee" icon="userPlus" sub="Final preboarding step — the employee record is created with a locked ID and login credentials." onClose={onClose} w={580}
    footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v="primary" icon="userPlus" disabled={!valid} onClick={doCreate}>Create Employee</Btn></>}>
    <div className="card" style={{ padding: 12, marginBottom: 12 }}><CandHead c={c} />
      <div className="row mt8" style={{ gap: 6 }}><Pill s="Documents Verified" tone="green" dot /><Pill s="BGV Clear" tone="green" dot /></div>
    </div>
    <Field label="Employee ID" hint="Locked — auto-generated from your Employee ID format setting">
      <div className="idlock"><Icon n="lock" s={16} c="#15965f" /><input value={empId} readOnly /><span className="tag" style={{ background: 'var(--gL)', color: 'var(--gH)' }}>Locked · auto</span></div>
    </Field>
    <Field label="Login Password" hint="Auto-generate a strong password or set one manually">
      <div style={{ marginBottom: 8 }}><Seg value={mode} onChange={m => setMode(m)} options={[{ value: 'auto', label: 'Auto-generate' }, { value: 'manual', label: 'Set manually' }]} /></div>
      {mode === 'auto' ? <div className="pwbox"><code>{pwd}</code><Btn size="xs" icon="refresh" onClick={() => setPwd(genPassword())}>Regenerate</Btn><Btn size="xs" icon="copy" onClick={() => copyText(pwd)}>Copy</Btn></div>
        : <div>
          <div className="row" style={{ gap: 8 }}><Inp type={show ? 'text' : 'password'} value={manual} onChange={e => setManual(e.target.value)} placeholder="Enter a strong password" style={{ flex: 1 }} /><Btn size="sm" icon={show ? 'eye' : 'lock'} onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</Btn></div>
          {manual && <div className="row mt8" style={{ gap: 8 }}><Pill s={st[0]} tone={st[1] === '#15965f' ? 'green' : st[1] === '#d98200' ? 'amber' : 'red'} dot /><span className="xs mut">Min 10 chars with letters, numbers & a symbol</span></div>}
        </div>}
    </Field>
    <div className="note green"><Icon n="lock" s={16} />Employee ID cannot be changed here — it follows the format saved in the Employee ID Format card.</div>
  </Modal>;
}

function BlockersDrawer({ c, s, onClose }) {
  const pb = pbOf(s, c.id);
  const bl = pbBlockers(pb);
  return <Drawer title="Creation Blockers" icon="alert" sub={`${c.name} — complete these before employee creation`} onClose={onClose} w={520}>
    {bl.length ? <div style={{ display: 'grid', gap: 8 }}>
      {bl.map((b, i) => <div key={i} className="card" style={{ padding: '10px 12px', display: 'flex', gap: 10, alignItems: 'center' }}><Icon n="alert" s={16} c="#d98200" /><span className="sm" style={{ color: 'var(--ink2)' }}>{b}</span></div>)}
      <div className="note green mt4"><Icon n="route" s={16} />Work through the Invitation → Documents → BGV tabs — each item clears individually.</div>
    </div> : <div className="note green"><Icon n="checkCircle" s={16} />All clear — this candidate is ready for employee creation.</div>}
  </Drawer>;
}

function PbCreatePage({ s }) {
  const [q, setQ] = useState('');
  const [tab, setTab] = useState('ready');
  const [create, setCreate] = useState(null);
  const [block, setBlock] = useState(null);
  const [cred, setCred] = useState(null);
  const accepted = s.candidates.filter(c => c.status === 'Offer Accepted' && (c.name + c.dept).toLowerCase().includes(q.toLowerCase()));
  const pbOfC = c => pbOf(s, c.id);
  const created = s.candidates.filter(c => c.status === 'Employee Created' && (c.name + c.dept).toLowerCase().includes(q.toLowerCase()));
  const ready = accepted.filter(c => pbReady(pbOfC(c)));
  const blocked = accepted.filter(c => !pbReady(pbOfC(c)));
  const rows = tab === 'ready' ? ready : tab === 'blocked' ? blocked : created;
  const docsProgress = c => { const pb = pbOfC(c); const m = pb.docs.filter(d => d.mand); return Math.round(m.filter(d => d.status === 'Verified').length / (m.length || 1) * 100); };
  const cols = [
    { k: 'name', label: 'Candidate', r: c => <EmpMini c={c} /> },
    { k: 'title', label: 'Role', r: c => <div className="xs" style={{ color: 'var(--ink2)' }}>{c.title} · {c.dept}</div> },
    { k: 'docs', label: 'Documents', w: 170, r: c => <PBar v={docsProgress(c)} /> },
    { k: 'bgv', label: 'BGV', nosort: true, r: c => <Pill s={pbOfC(c).bgv.status} tone={BGV_TONE[pbOfC(c).bgv.status]} dot /> },
    { k: 'gate', label: 'Ready?', nosort: true, r: c => pbOfC(c).emp ? <Pill s="Created" tone="teal" /> : pbReady(pbOfC(c)) ? <Pill s="Ready" tone="green" dot /> : <Pill s="Blocked" tone="amber" dot /> },
    { k: 'empId', label: 'Employee ID', r: c => pbOfC(c).emp ? <span className="tag" style={{ background: 'var(--gL)', color: 'var(--gH)', fontWeight: 800 }}>{pbOfC(c).emp.empId}</span> : <span className="xs mut">—</span> },
    { k: 'act', label: 'Actions', nosort: true, stop: true, r: c => pbOfC(c).emp
      ? <div className="row" style={{ gap: 6 }}><Btn size="xs" icon="key" onClick={() => setCred(c)}>View Credentials</Btn></div>
      : pbReady(pbOfC(c))
        ? <Btn size="xs" v="primary" icon="userPlus" onClick={() => setCreate(c)}>Create Employee</Btn>
        : <div className="row" style={{ gap: 6 }}><span className="xs mut">{pbBlockers(pbOfC(c)).length} blocker{pbBlockers(pbOfC(c)).length === 1 ? '' : 's'}</span><Btn size="xs" icon="eye" onClick={() => setBlock(c)}>View Blockers</Btn></div> },
  ];
  return <div>
    <PageHead crumbs={['Pre-boarding', 'Employee Creation']} icon="userPlus" title="Employee Creation" sub="The final preboarding step — create the employee record with a locked Employee ID (from your format rule) and login credentials." />
    <HowTo storageKey="pbcreate" title="How employee creation works" steps={[
      { t: 'Preconditions', d: 'All mandatory documents verified + BGV Clear', who: 'System' },
      { t: 'Employee ID', d: 'Locked — generated from the format rule saved below', who: 'System' },
      { t: 'Password', d: 'Auto-generate a strong password or set one manually', who: 'HR' },
      { t: 'Created', d: 'Candidate becomes an employee and leaves preboarding', who: 'System' }]} />
    <div className="mb16"><IdFormatCard s={s} /></div>
    <div className="grid g4 mb16">
      <Kpi2 icon="checkCircle" tone="green" l="Ready to Create" v={ready.length} onClick={() => setTab('ready')} />
      <Kpi2 icon="alert" tone="amber" l="Blocked (Docs / BGV)" v={blocked.length} onClick={() => setTab('blocked')} />
      <Kpi2 icon="userCheck" tone="teal" l="Employees Created" v={created.length} onClick={() => setTab('created')} />
      <Kpi2 icon="idcard" tone="blue" l="Next Employee ID" v={pbNextEmpId(s)} onClick={() => setTab('ready')} />
    </div>
    <div className="card" style={{ padding: 12, marginBottom: 12 }}><div className="row"><SearchBox value={q} onChange={setQ} placeholder="Search candidate…" style={{ maxWidth: 380 }} /><span className="sp" /><span className="sm mut">Employee ID is locked at creation — it follows the format rule above</span></div></div>
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'ready', label: 'Ready to Create', icon: 'checkCircle', count: ready.length }, { id: 'blocked', label: 'Blocked', icon: 'alert', count: blocked.length }, { id: 'created', label: 'Created', icon: 'userCheck', count: created.length }]} />
    <div className="card"><DataTable rows={rows} cols={cols} empty={tab === 'ready' ? 'No candidates ready yet — finish document review and BGV first.' : tab === 'blocked' ? 'No blocked candidates.' : 'No employees created yet from preboarding.'} /></div>
    {create && <CreateEmpModal c={create} s={s} onClose={() => setCreate(null)} />}
    {block && <BlockersDrawer c={block} s={s} onClose={() => setBlock(null)} />}
    {cred && <Drawer title="Employee Credentials" icon="key" sub={cred.name + ' · created ' + fmtD(pbOf(s, cred.id).emp.on)} onClose={() => setCred(null)} w={480}>
      <div className="cred"><div><div className="xs mut">EMPLOYEE ID (locked)</div><code className="sb" style={{ fontSize: 16, letterSpacing: 1 }}>{pbOf(s, cred.id).emp.empId}</code></div><Btn size="xs" icon="copy" onClick={() => copyText(pbOf(s, cred.id).emp.empId)}>Copy</Btn></div>
      <div className="cred"><div><div className="xs mut">LOGIN PASSWORD</div><code className="sb" style={{ fontSize: 16, letterSpacing: 1 }}>{pbOf(s, cred.id).emp.pwd}</code></div><Btn size="xs" icon="copy" onClick={() => copyText(pbOf(s, cred.id).emp.pwd)}>Copy</Btn></div>
      <div className="note green mt12"><Icon n="info" s={16} />Issued {pbOf(s, cred.id).emp.mode}. Share over a secure channel only.</div>
      <div className="divider" /><HistoryList items={pbOf(s, cred.id).hist.slice(0, 8)} />
    </Drawer>}
  </div>;
}

export { PbInvitePage, PbDocsPage, PbBgvPage, PbCreatePage };
