'use client';
import { useState, useEffect, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Field, Input, Select, Textarea,
  Grid, Section, Check, Tabs, Table, Timeline, LockedInput, Dropzone, toast,
  getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../portal-me-styles.css';
import '../portal-styles.css';

// ─── Constants from zip 9 reference ───
const STATES = ['Andhra Pradesh', 'Karnataka', 'Kerala', 'Maharashtra', 'Tamil Nadu', 'Telangana', 'Delhi', 'Gujarat', 'West Bengal', 'Uttar Pradesh'];
const BANKS = ['HDFC Bank', 'ICICI Bank', 'State Bank of India', 'Axis Bank', 'Kotak Mahindra Bank', 'Yes Bank', 'Canara Bank', 'Bank of Baroda'];
const RELATIONS = ['Father', 'Mother', 'Spouse', 'Sibling', 'Son', 'Daughter', 'Friend', 'Other'];

type FieldDef = { f: string; v: string; by: 'HR' | 'You'; major?: boolean; opts?: string[] };
type CatDef = { k: string; ic: string; by: 'HR' | 'You'; src: string; note?: string; doc?: string; fields: FieldDef[]; major?: boolean };
const F = (f: string, v: string, by: 'HR' | 'You', o: Partial<FieldDef> = {}): FieldDef => ({ f, v, by, ...o });

// ─── Build REQ_CATS dynamically from the employee's own record ───
function buildReqCats(me: any): CatDef[] {
  const fullName = `${me?.firstName || ''} ${me?.lastName || ''}`.trim();
  const dept = me?.department?.name || me?.department || '—';
  const desig = me?.designation?.title || me?.designation || '—';
  const branch = me?.branch?.name || me?.branch || '—';
  const mgr = me?.reportingManager ? `${me.reportingManager.firstName || ''} ${me.reportingManager.lastName || ''}`.trim() : '—';
  const email = me?.email || '—';
  const phone = me?.phone || '—';
  const personalEmail = me?.personalEmail || email;
  const doj = me?.dateOfJoining ? new Date(me.dateOfJoining).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
  const bloodGroup = me?.bloodGroup || '—';
  const bankName = me?.bankName || '—';
  const bankAccountNo = me?.bankAccountNo || '—';
  const bankIfscCode = me?.bankIfscCode || '—';
  const panNumber = me?.panNumber || '—';
  const aadhaarNumber = me?.aadhaarNumber || '—';
  const empId = me?.employeeId || me?.id || '—';

  const cats: CatDef[] = [
    { k: 'Set by HR', ic: 'briefcase', by: 'HR', src: `Add Employee · entered by HR · Employee ID ${empId}`,
      note: 'Corrections only — HR checks the change against your offer letter and appointment records.', doc: 'Offer letter or supporting proof (optional)',
      fields: [
        F('First Name', me?.firstName || '—', 'HR', { major: true }), F('Last Name', me?.lastName || '—', 'HR', { major: true }),
        F('Personal Email ID', personalEmail, 'HR', { major: true }), F('Date of Joining', doj, 'HR', { major: true }),
        F('Employment Type', me?.employmentType || 'Full-time', 'HR', { major: true, opts: ['Permanent', 'Contract', 'Intern', 'Trainee', 'Consultant', 'Part-time'] }),
        F('Department', dept, 'HR', { major: true }), F('Designation', desig, 'HR', { major: true }),
        F('Reporting Manager', mgr, 'HR', { major: true }), F('Company / Legal Entity', me?.company?.name || '—', 'HR', { major: true }),
        F('Branch / Work Location', branch, 'HR', { major: true }), F('Work Email ID', email, 'HR', { major: true }),
        F('Grade', me?.grade || '—', 'HR', { major: true }),
      ] },
    { k: 'Personal Details', ic: 'user', by: 'You', src: 'ESS onboarding · Personal section',
      doc: 'Proof for DOB / marital status / nationality changes (required if those are changed)',
      fields: [
        F('Middle Name', me?.middleName || '—', 'You'), F('Date of Birth', me?.dateOfBirth ? new Date(me.dateOfBirth).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—', 'You', { major: true }),
        F('Gender', me?.gender || '—', 'You', { opts: ['Female', 'Male', 'Non-binary', 'Prefer not to say'] }),
        F('Marital Status', me?.maritalStatus || '—', 'You', { major: true, opts: ['Single', 'Married', 'Divorced', 'Widowed'] }),
        F('Spouse Name', me?.spouseName || '—', 'You'), F('Nationality', me?.nationality || 'Indian', 'You', { major: true, opts: ['Indian', 'Other'] }),
        F("Father's Name", me?.fatherName || '—', 'You'), F('Mobile Number', phone, 'You'),
      ] },
    { k: 'Identification', ic: 'idcard', by: 'You', src: 'ESS onboarding · Personal section · Identification details',
      doc: 'Updated Aadhaar / PAN card copy (required)',
      fields: [
        F('Aadhaar Number', aadhaarNumber, 'You', { major: true }), F('Name as on Aadhaar', fullName.toUpperCase(), 'You', { major: true }),
        F('PAN Number', panNumber, 'You', { major: true }), F('Name as on PAN', fullName.toUpperCase(), 'You', { major: true }),
        F('Voter ID', me?.voterId || '—', 'You'), F('Driving Licence', me?.drivingLicence || '—', 'You'),
      ] },
    { k: 'Address', ic: 'building', by: 'You', src: 'ESS onboarding · Address section',
      doc: 'Address proof — rent agreement / utility bill',
      fields: [
        F('Current Address Line 1', me?.currentAddress || me?.address || '—', 'You'), F('Current Address Line 2', me?.currentAddressLine2 || '—', 'You'),
        F('City', me?.currentCity || me?.city || '—', 'You'), F('State', me?.currentState || me?.state || '—', 'You', { opts: STATES }), F('PIN Code', me?.currentZipCode || me?.zipCode || '—', 'You'),
        F('Residence Type', me?.residenceType || '—', 'You', { opts: ['Owned', 'Rented', 'With family', 'PG / Hostel'] }),
        F('Permanent Address', me?.permanentAddress || '—', 'You'),
      ] },
    { k: 'Bank Details', ic: 'briefcase', by: 'You', src: 'ESS onboarding · Bank section',
      doc: 'Cancelled cheque / passbook (required)',
      fields: [
        F('Account Holder Name', fullName.toUpperCase(), 'You', { major: true }), F('Bank Name', bankName, 'You', { major: true, opts: BANKS }),
        F('Account Type', me?.bankAccountType || 'Savings', 'You', { major: true, opts: ['Savings', 'Salary', 'Current'] }),
        F('Account Number', bankAccountNo, 'You', { major: true }), F('IFSC Code', bankIfscCode, 'You', { major: true }),
        F('UPI ID', me?.upiId || '—', 'You'),
      ] },
    { k: 'Emergency Contact', ic: 'phone', by: 'You', src: 'ESS onboarding · Emergency section',
      fields: [
        F('Contact Name', me?.emergencyContactName || '—', 'You'), F('Relationship', me?.emergencyContactRelation || '—', 'You', { opts: RELATIONS }),
        F('Phone Number', me?.emergencyContactPhone || '—', 'You'), F('Alternate Phone', me?.emergencyAlternatePhone || '—', 'You'),
      ] },
    { k: 'Health', ic: 'shield', by: 'You', src: 'ESS onboarding · Health section',
      fields: [
        F('Blood Group', bloodGroup, 'You', { opts: ['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'] }),
        F('Height (cm)', me?.height || '—', 'You'), F('Weight (kg)', me?.weight || '—', 'You'),
        F('Physically Challenged', me?.physicallyChallenged || 'No', 'You', { opts: ['No', 'Yes'] }), F('Known Allergies', me?.knownAllergies || 'None declared', 'You'),
      ] },
    { k: 'Statutory', ic: 'file', by: 'You', src: 'ESS onboarding · Statutory section · verified by Payroll',
      doc: 'Previous PF statement / nomination form',
      fields: [
        F('UAN', me?.uan || '—', 'You', { major: true }), F('Previous PF Account No.', me?.previousPfAccount || '—', 'You', { major: true }),
        F('ESI IP Number', me?.esiNumber || 'Not applicable', 'You'), F('Professional Tax State', me?.ptState || me?.state || '—', 'You', { opts: STATES }),
        F('Tax Regime', me?.taxRegime || 'New Regime', 'You', { opts: ['New Regime', 'Old Regime'] }),
        F('PF / Gratuity Nominee', me?.pfNominee || '—', 'You', { major: true }),
      ] },
    { k: 'Overseas', ic: 'link', by: 'You', src: 'ESS onboarding · Overseas section (optional)',
      doc: 'Passport first & last page',
      fields: [
        F('Passport Number', me?.passportNumber || '—', 'You', { major: true }), F('Passport Expiry Date', me?.passportExpiry || '—', 'You'),
        F('Place of Issue', me?.passportPlaceOfIssue || '—', 'You'), F('Visa / Work Permit', me?.visa || 'None on record', 'You'),
      ] },
    { k: 'Experience & Education', ic: 'clock', by: 'You', src: 'ESS onboarding · Experience section',
      doc: 'Relieving letter / degree certificate',
      fields: [
        F('Previous Company', me?.previousCompany || '—', 'You'), F('Previous Designation', me?.previousDesignation || '—', 'You'),
        F('Previous Employment Period', me?.previousEmploymentPeriod || '—', 'You'),
        F('Highest Qualification', me?.highestQualification || '—', 'You'), F('Institute / University', me?.institute || '—', 'You'),
        F('Year of Passing', me?.yearOfPassing || '—', 'You'), F('Score (% / CGPA)', me?.score || '—', 'You'),
      ] },
  ];
  cats.forEach(c => { c.major = c.fields.some(x => x.major); });
  return cats;
}

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

// ─── NewRequest component (matches zip 9 reference) ───
function NewRequest({ cats, employeeId, onCancel, onSubmitted }: { cats: CatDef[]; employeeId: string; onCancel: () => void; onSubmitted: () => void }) {
  const router = useRouter();
  const [cat, setCat] = useState(cats[0]?.k || 'Bank Details');
  const c = cats.find(x => x.k === cat) || cats[0];
  const [vals, setVals] = useState<Record<string, { on?: boolean; v?: string }>>({});
  const [doc, setDoc] = useState<string | null>(null);
  const [rem, setRem] = useState('');
  const [ack, setAck] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Reset when category changes
  useEffect(() => { setVals({}); setDoc(null); }, [cat]);

  const picked = c.fields.filter(x => vals[x.f]?.on && vals[x.f]?.v);
  const changes = picked.map(x => [x.f, x.v, vals[x.f].v] as [string, string, string]);
  const major = picked.some(x => x.major) || c.by === 'HR';
  const docReq = !!c.doc && picked.some(x => x.major) && c.by !== 'HR';
  const ok = changes.length > 0 && (!docReq || doc) && ack;

  const set = (f: string, patch: any) => setVals(v => ({ ...v, [f]: { ...v[f], ...patch } }));

  const hrCats = cats.filter(x => x.by === 'HR');
  const youCats = cats.filter(x => x.by === 'You');

  const submit = async () => {
    if (!ok || submitting) return;
    setSubmitting(true);
    try {
      const headers = getAuthHeaders();
      // POST each changed field as its own request
      const results = await Promise.all(changes.map(([f, , v]) =>
        fetch(apiUrl('/api/employees/update-requests'), {
          method: 'POST', headers,
          body: JSON.stringify({
            employeeId,
            fieldName: f,
            fieldLabel: f,
            newValue: v,
            reason: rem || '—',
            category: cat,
            supportingDocument: doc || undefined,
          }),
        }).then(r => r.json().catch(() => ({}))).catch(() => ({})),
      ));
      const okCount = results.filter((r: any) => r.request || r.id).length;
      if (okCount > 0) {
        toast(`Request submitted · ${okCount} field${okCount > 1 ? 's' : ''} · ${major ? 'sent for HR approval' : 'sent to your manager'}`);
        onSubmitted();
      } else {
        toast((results[0]?.error) || 'Could not submit request', 'red');
      }
    } catch {
      toast('Network error — please try again', 'red');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card title="New update request" sub="Only the details captured during your onboarding are shown — pick a section, tick the fields to change and enter the new value">
      <Section title="1 · What do you want to change?">
        <div className="src-h"><span className="src-tag hr">HR</span>Entered by HR when your record was created</div>
        <div className="req-pick" style={{ marginBottom: 14 }}>{hrCats.map(x => (
          <button key={x.k} className={cat === x.k ? 'on' : ''} onClick={() => setCat(x.k)}>
            <div className="row jb"><Icon name={x.ic} size={17} />{x.major && <span className="appr-badge"><Icon name="shield" size={10} />HR approval</span>}</div>
            <b>{x.k}</b><span>{x.fields.length} fields · {x.fields.map(f => f.f).slice(0, 2).join(', ')}…</span>
          </button>
        ))}</div>
        <div className="src-h"><span className="src-tag you">You</span>Filled by you in the onboarding profile (ESS)</div>
        <div className="req-pick">{youCats.map(x => (
          <button key={x.k} className={cat === x.k ? 'on' : ''} onClick={() => setCat(x.k)}>
            <div className="row jb"><Icon name={x.ic} size={17} />{x.major && <span className="appr-badge"><Icon name="shield" size={10} />HR approval</span>}</div>
            <b>{x.k}</b><span>{x.fields.length} fields · {x.fields.map(f => f.f).slice(0, 2).join(', ')}…</span>
          </button>
        ))}</div>
      </Section>

      <Section title={'2 · ' + c.k} sub={c.src}
        right={<span className={'src-tag ' + (c.by === 'HR' ? 'hr' : 'you')}>{c.by === 'HR' ? 'Entered by HR' : 'Filled by you'}</span>}>
        {c.by === 'HR' && <div className="info-b a mb12"><Icon name="shield" size={15} /><div><b>These were set by HR during onboarding.</b> {c.note}</div></div>}
        <div className="chg-wrap">
          <div className="chg-row h"><span /><span>Field</span><span>Value on record (onboarding)</span><span>Requested Value</span></div>
          {c.fields.map(x => {
            const s = vals[x.f] || {};
            return (
              <div key={x.f} className={'chg-row ' + (s.on ? 'on' : '')}>
                <span className={'cbx ' + (s.on ? 'on' : '')} onClick={() => set(x.f, { on: !s.on })} style={{ cursor: 'pointer' }}>{s.on && <Icon name="check" size={11} stroke={3} />}</span>
                <b className="sm row g6">{x.f}{x.major && <span className="hr-tag" title="Change needs HR approval"><Icon name="shield" size={9} />HR</span>}</b>
                <span className="cur">{x.v}</span>
                {x.opts
                  ? <div className="sel"><select className="inp" value={s.v || ''} disabled={!s.on} onChange={e => set(x.f, { v: e.target.value })}><option value="" disabled>Select</option>{x.opts.filter(o => o !== x.v).map(o => <option key={o}>{o}</option>)}</select><Icon name="down" size={14} /></div>
                  : <input className="inp" disabled={!s.on} type={/Date of|Expiry/.test(x.f) ? 'date' : 'text'} value={s.v || ''} placeholder={s.on ? 'New value' : '—'} onChange={e => set(x.f, { v: /IFSC|PAN|Name as on/.test(x.f) ? e.target.value.toUpperCase() : e.target.value })} />}
              </div>
            );
          })}
        </div>
        {cat === 'Bank Details' && <div className="info-b mt12"><Icon name="info" size={15} /><div>Enter the full account number — it's masked after submission. Account holder name must match your PAN. Requests approved after the 25th apply from next month's payroll.</div></div>}
      </Section>

      {c.doc && (
        <Section title="3 · Supporting document" sub={c.doc + (docReq ? '' : ' · optional for the fields you picked')}>
          {doc
            ? <div className="att" style={{ marginTop: 0 }}><Icon name="paperclip" size={14} /><a>{doc}</a><span className="muted xs">Uploaded</span><div className="f1" /><Btn small variant="ghost" icon="trash" onClick={() => setDoc(null)} /></div>
            : <div onClick={() => setDoc(cat.toLowerCase().replace(/[^a-z]+/g, '_') + '_proof.pdf')}><Dropzone label="Upload proof" sub="PDF, JPG, PNG up to 5 MB" /></div>}
        </Section>
      )}

      <Section title={(c.doc ? 4 : 3) + ' · Remarks for the reviewer'}>
        <Grid cols={2}>
          <Field label="Remarks" span={2}><Textarea value={rem} onChange={(e: any) => setRem(e.target.value)} placeholder="Why is this change needed?" /></Field>
        </Grid>
        <div style={{ marginTop: 12 }}><span className="chk" onClick={() => setAck(!ack)}><span className={'cbx ' + (ack ? 'on' : '')}>{ack && <Icon name="check" size={11} stroke={3} />}</span>I confirm the new details are correct and match my documents.</span></div>
      </Section>

      <div className="ffoot">
        <span className="muted xs">{changes.length ? <><b>{changes.length}</b> field{changes.length > 1 ? 's' : ''} selected · </> : ''}{major ? <><b>Goes to:</b> Manager (advisory) → HR (approver)</> : <><b>Goes to:</b> Manager → applied on approval</>}</span>
        <div className="row g8">
          <Btn onClick={onCancel}>Cancel</Btn>
          <Btn variant="primary" icon="send" disabled={!ok || submitting} onClick={submit}>
            {submitting ? 'Submitting…' : 'Submit Request'}
          </Btn>
        </div>
      </div>
    </Card>
  );
}

// ─── Main page ───
export default function UpdateRequestsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [me, setMe] = useState<any>(null);
  const [reqs, setReqs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<'list' | 'new'>(searchParams.get('mode') === 'new' ? 'new' : 'list');
  const [tab, setTab] = useState('All');
  const [sel, setSel] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const headers = getAuthHeaders();
        const empRes = await fetch(apiUrl('/api/employees?own=1&limit=1'), { headers });
        const empJson = await empRes.json().catch(() => ({}));
        if (cancelled) return;
        const emp = (empJson.employees || empJson.data || [])[0] || null;
        if (emp) setMe(emp);

        const reqRes = await fetch(apiUrl('/api/employees/update-requests?scope=mine&limit=50'), { headers });
        const reqJson = reqRes.ok ? await reqRes.json().catch(() => ({})) : {};
        if (cancelled) return;
        setReqs(reqJson.requests || reqJson.data || []);
      } catch {
        // leave empty
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [refreshKey]);

  const cats = useMemo(() => me ? buildReqCats(me) : [], [me]);

  // Normalize requests for display
  const norm = useMemo(() => reqs.map((r: any) => {
    const changes = Array.isArray(r.changes)
      ? r.changes.map((c: any) => Array.isArray(c) ? c : [c.field || c.fieldName, c.oldValue || c.old || '—', c.newValue || c.new || '—'])
      : r.fieldName ? [[r.fieldName, r.oldValue || '—', r.newValue || '—']] : [];
    const s = r.status || 'Pending';
    return {
      id: r.id,
      cat: r.category || r.type || r.fieldName || 'Profile Update',
      date: fmtDate(r.requestedAt || r.createdAt || r.date),
      s,
      major: r.majorChange || r.requiresApproval || false,
      changes,
      doc: r.supportingDocument || r.document || r.doc || '',
      remarks: r.remarks || r.reason || '',
      reviewer: r.reviewer || (r.reviewedBy ? `${r.reviewedBy.firstName || ''} ${r.reviewedBy.lastName || ''}`.trim() : null),
      comment: r.approverComments || r.comment || '',
      eff: r.effectiveDate ? fmtDate(r.effectiveDate) : '',
      flow: r.flow || [],
    };
  }), [reqs]);

  const cnt = (s: string) => s === 'All' ? norm.length : norm.filter(r => r.s.toLowerCase() === s.toLowerCase()).length;
  const list = norm.filter(r => tab === 'All' || r.s.toLowerCase() === tab.toLowerCase());
  const r = list[sel] || list[0];

  if (loading) {
    return (
      <div className="content-in" style={{ padding: '40px 0' }}>
        <div className="center muted" style={{ textAlign: 'center', padding: 60 }}>
          <div style={{ width: 36, height: 36, border: '3px solid #eef2f0', borderTopColor: '#16a34a', borderRadius: '50%', animation: 'spin 1s linear infinite', margin: '0 auto 12px' }} />
          Loading your update requests…
        </div>
      </div>
    );
  }

  if (!me) {
    return (
      <div className="content-in">
        <PageHeader icon="inbox" title="Update Requests" sub="Ask HR to change your profile details and track each request" />
        <Card><div className="empty-st">We couldn't load your employee record. Please contact HR if this looks wrong.</div></Card>
      </div>
    );
  }

  return (
    <div className="content-in">
      {mode === 'new' ? (
        <NewRequest
          cats={cats}
          employeeId={me.id}
          onCancel={() => { setMode('list'); router.replace('/my-profile/update-requests'); }}
          onSubmitted={() => { setMode('list'); setRefreshKey(k => k + 1); router.replace('/my-profile/update-requests'); }}
        />
      ) : (
        <>
          <PageHeader icon="inbox" title="Update Requests"
            sub="Ask HR to change your profile details and track each request"
            actions={<>
              <Btn icon="refresh" onClick={() => setRefreshKey(k => k + 1)}>Refresh</Btn>
              <Btn variant="primary" icon="plus" onClick={() => { setMode('new'); router.replace('/my-profile/update-requests?mode=new'); }}>New Request</Btn>
            </>} />
          <div className="info-b a mb12">
            <Icon name="shield" size={15} />
            <div><b>You can request changes only to details captured at onboarding.</b> Fields marked HR need proof and HR approval — e.g. DOB, ID numbers, bank and anything HR entered for you.</div>
          </div>
          <Tabs tabs={[['All', cnt('All')], ['Pending', cnt('Pending')], ['Approved', cnt('Approved')], ['Rejected', cnt('Rejected')]]} value={tab} onChange={(t: string) => { setTab(t); setSel(0); }} />
          {!r ? (
            <Card><div className="empty-st">No requests here. Click "New Request" to ask HR to change your profile details.</div></Card>
          ) : (
            <div className="cols-split">
              <Card pad={false}>
                <div>
                  {list.map((q, i) => (
                    <div key={q.id || i} className={`my-req ${r === q ? 'on' : ''}`} onClick={() => setSel(i)} style={{ cursor: 'pointer' }}>
                      <span className="ic-sq"><Icon name={(cats.find(c => c.k === q.cat) || {}).ic || 'edit'} size={14} /></span>
                      <div className="f1">
                        <div className="row jb"><b>{q.cat}</b><span className="muted xs">{q.date}</span></div>
                        <div className="row jb mt4">
                          <span className="muted xs mono">{q.id} · {q.changes.length} field{q.changes.length > 1 ? 's' : ''}</span>
                          <div className="row g6">{q.major && <span className="appr-badge"><Icon name="shield" size={10} />HR</span>}<Status s={q.s} /></div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
              <Card title={`${r.cat} change request`} sub={`${r.id} · raised ${r.date}`}
                actions={<div className="row g6">{r.major && <span className="appr-badge"><Icon name="shield" size={10} />Requires HR approval</span>}<Status s={r.s} /></div>}>
                <table className="diff">
                  <thead><tr><th>Field</th><th>Current Value</th><th>Requested Value</th></tr></thead>
                  <tbody>
                    {r.changes.length > 0 ? r.changes.map((c: any, i: number) => (
                      <tr key={i}><td className="strong">{c[0]}</td><td><s>{c[1]}</s></td><td className="new">{c[2]}</td></tr>
                    )) : <tr><td colSpan={3} className="muted center">No field-level changes recorded.</td></tr>}
                  </tbody>
                </table>
                {r.doc && <div className="att"><Icon name="paperclip" size={14} />Supporting document: <a>{r.doc}</a><Btn small variant="ghost" icon="eye">Preview</Btn></div>}
                <Section title="Your remarks"><div className="quote">{r.remarks || 'No remarks provided.'}</div></Section>
                {r.reviewer && (
                  <Section title="Reviewer response" right={r.eff && <span className="muted xs">Effective from <b>{r.eff}</b></span>}>
                    <div className={`info-b ${r.s === 'Rejected' ? 'a' : 'g'}`}><Avatar name={r.reviewer} size={24} /><div><b>{r.reviewer}</b> · {r.s}<div>{r.comment}</div></div></div>
                  </Section>
                )}
                <Section title="Approval progress">
                  <Timeline items={[
                    { t: 'Submitted by you', s: r.date, state: 'done' },
                    { t: 'Manager review', s: r.s === 'Pending' ? 'Pending' : 'Reviewed', state: r.s === 'Pending' ? 'cur' : 'done' },
                    ...(r.major ? [{ t: 'HR approval', s: r.s === 'Pending' ? 'Pending' : r.s, state: r.s === 'Pending' ? '' : 'done' }] : []),
                    { t: 'Applied to your profile', s: r.s === 'Approved' ? 'Applied' : 'On approval', state: r.s === 'Approved' ? 'done' : '' },
                  ]} />
                </Section>
                <div className="ffoot">
                  <span className="muted xs">{r.s === 'Pending' || r.s === 'applied' ? 'You can withdraw until a reviewer acts on it' : r.s === 'Rejected' ? 'Fix the issue and raise a fresh request' : 'Changes are now on your profile and in your edit log'}</span>
                  <div className="row g8">
                    {(r.s === 'Pending' || r.s === 'applied') && (
                      <Btn icon="x" onClick={async () => {
                        try {
                          const res = await fetch(apiUrl(`/api/employees/update-requests/${r.id}`), {
                            method: 'PATCH', headers: getAuthHeaders(),
                            body: JSON.stringify({ action: 'cancel', comments: 'Withdrawn by employee' }),
                          });
                          if (res.ok) { toast('Request withdrawn', 'blue'); setRefreshKey(k => k + 1); }
                          else { const d = await res.json().catch(() => ({})); toast(`Failed: ${d.error || res.statusText}`, 'red'); }
                        } catch { toast('Network error', 'red'); }
                      }}>Withdraw</Btn>
                    )}
                    {r.s === 'Rejected' && <Btn variant="primary" icon="refresh" onClick={() => { setMode('new'); router.replace('/my-profile/update-requests?mode=new'); }}>Raise again</Btn>}
                  </div>
                </div>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
