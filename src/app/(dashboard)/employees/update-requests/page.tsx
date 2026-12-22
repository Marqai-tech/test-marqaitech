'use client';
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Field, Input, Select, Textarea,
  Grid, Section, Radio, Check, Tabs, SearchBox, Dropzone, Timeline, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import '../emp-styles.css';

function fmtName(e: any): string {
  if (!e) return '—';
  return e.name || `${e.firstName || ''} ${e.lastName || ''}`.trim() || '—';
}
function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

// BUG_414 — proper section titles instead of raw lowercase categories
// ('personal change request' → 'Personal Details change request').
const CATEGORY_LABELS: Record<string, string> = {
  personal: 'Personal Details', identification: 'Identification', address: 'Address',
  bank: 'Bank Details', emergency: 'Emergency Contact', contact: 'Contact Details',
  family: 'Family & Dependents', overseas: 'Overseas', experience: 'Experience & Education',
  documents: 'Documents', profile_photo: 'Profile Photo', profilePhoto: 'Profile Photo',
  employment: 'Employment', education: 'Education', set_by_hr: 'Set by HR',
};
function catLabel(c: string): string {
  if (!c) return 'Profile Update';
  if (CATEGORY_LABELS[c]) return CATEGORY_LABELS[c];
  // humanize camelCase field-name fallbacks (firstName → First Name)
  const spaced = c.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

// ─── New Request categories (from zip design) ───
const F = (f: string, v: string, by: string, o: any = {}) => ({ f, v, by, ...o });
const STATES = ['Andhra Pradesh','Karnataka','Kerala','Maharashtra','Tamil Nadu','Telangana','Delhi','Gujarat','West Bengal','Uttar Pradesh'];
const BANKS = ['HDFC Bank','ICICI Bank','State Bank of India','Axis Bank','Kotak Mahindra Bank','Yes Bank','Canara Bank','Bank of Baroda'];
const RELATIONS = ['Father','Mother','Spouse','Sibling','Son','Daughter','Friend','Other'];
const REQ_CATS = [
  { k: 'Set by HR', ic: 'briefcase', by: 'HR', src: 'Add Employee · entered by HR',
    note: 'Corrections only — HR checks the change against your offer letter and appointment records.', doc: 'Offer letter or supporting proof (optional)',
    fields: [F('First Name','—','HR',{major:true}),F('Last Name','—','HR',{major:true}),F('Personal Email ID','—','HR',{major:true}),F('Date of Joining','—','HR',{major:true}),F('Employment Type','Permanent','HR',{major:true,opts:['Permanent','Contract','Intern','Trainee','Consultant','Part-time']}),F('Department','—','HR',{major:true}),F('Designation','—','HR',{major:true}),F('Reporting Manager','—','HR',{major:true}),F('Company / Legal Entity','—','HR',{major:true}),F('Branch / Work Location','—','HR',{major:true}),F('Work Email ID','—','HR',{major:true}),F('Grade','—','HR',{major:true})] },
  { k: 'Personal Details', ic: 'user', by: 'You', src: 'ESS onboarding · Personal section',
    doc: 'Proof for DOB / marital status / nationality changes (required if those are changed)',
    fields: [F('Middle Name','—','You'),F('Date of Birth','—','You',{major:true}),F('Gender','—','You',{opts:['Female','Male','Non-binary','Prefer not to say']}),F('Marital Status','—','You',{major:true,opts:['Single','Married','Divorced','Widowed']}),F('Spouse Name','—','You'),F('Nationality','Indian','You',{major:true,opts:['Indian','Other']}),F("Father's Name",'—','You'),F('Mobile Number','—','You')] },
  { k: 'Identification', ic: 'idcard', by: 'You', src: 'ESS onboarding · Identification details',
    doc: 'Updated Aadhaar / PAN card copy (required)',
    // BUG_381: Driving Licence removed (also removed from onboarding).
    fields: [F('Aadhaar Number','—','You',{major:true}),F('Name as on Aadhaar','—','You',{major:true}),F('PAN Number','—','You',{major:true}),F('Name as on PAN','—','You',{major:true})] },
  { k: 'Address', ic: 'building', by: 'You', src: 'ESS onboarding · Address section',
    doc: 'Address proof — rent agreement / utility bill',
    fields: [F('Current Address Line 1','—','You'),F('Current Address Line 2','—','You'),F('City','—','You'),F('State','—','You',{opts:STATES}),F('PIN Code','—','You'),F('Residence Type','—','You',{opts:['Owned','Rented','With family','PG / Hostel']}),F('Permanent Address','—','You')] },
  { k: 'Bank Details', ic: 'briefcase', by: 'You', src: 'ESS onboarding · Bank section',
    doc: 'Cancelled cheque / passbook (required)',
    // BUG_381/BUG_360: UPI ID removed — bank screen keeps account details only.
    fields: [F('Account Holder Name','—','You',{major:true}),F('Bank Name','—','You',{major:true,opts:BANKS}),F('Account Type','Savings','You',{major:true,opts:['Savings','Salary','Current']}),F('Account Number','—','You',{major:true}),F('IFSC Code','—','You',{major:true})] },
  { k: 'Emergency Contact', ic: 'phone', by: 'You', src: 'ESS onboarding · Emergency section',
    fields: [F('Contact Name','—','You'),F('Relationship','—','You',{opts:RELATIONS}),F('Phone Number','—','You'),F('Alternate Phone','—','You')] },
  // BUG_379/BUG_380/BUG_413: Health and Statutory sections removed from the
  // request catalogue — they no longer exist in onboarding either.
  { k: 'Overseas', ic: 'link', by: 'You', src: 'ESS onboarding · Overseas section (optional)',
    doc: 'Passport first & last page',
    fields: [F('Passport Number','—','You',{major:true}),F('Passport Expiry Date','—','You'),F('Place of Issue','—','You'),F('Visa / Work Permit','None on record','You')] },
];

// ─── New Request Form ───
function NewRequestForm({ onCancel, onSubmit }: { onCancel: () => void; onSubmit: (q: any) => void }) {
  const [cat, setCat] = useState(REQ_CATS[0].k);
  const c = REQ_CATS.find(x => x.k === cat)!;
  const [vals, setVals] = useState<any>({});
  const [rem, setRem] = useState('');
  const [ack, setAck] = useState(false);
  const hrCats = REQ_CATS.filter(x => x.by === 'HR');
  const youCats = REQ_CATS.filter(x => x.by === 'You');
  const picked = c.fields.filter((x: any) => vals[x.f]?.on && vals[x.f]?.v);
  const changes = picked.map((x: any) => [x.f, x.v, vals[x.f].v]);
  const major = picked.some((x: any) => x.major) || c.by === 'HR';
  const ok = changes.length > 0 && ack;
  const set = (f: string, patch: any) => setVals((v: any) => ({ ...v, [f]: { ...v[f], ...patch } }));

  return (
    <Card title="New update request" sub="Only the details captured during your onboarding are shown — pick a section, tick the fields to change and enter the new value">
      <Section title="1 · What do you want to change?">
        <div style={{ fontSize: 12, color: '#64748b', marginBottom: 8 }}><span style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '1px 7px', borderRadius: 20, fontSize: 10.5, fontWeight: 700, marginRight: 6 }}>HR</span>Entered by HR when your record was created</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 8, marginBottom: 14 }}>
          {hrCats.map(x => (
            <button key={x.k} onClick={() => setCat(x.k)} style={{ border: cat === x.k ? '1px solid #16a34a' : '1px solid #e2e8f0', background: cat === x.k ? '#f0fdf4' : '#fff', borderRadius: 10, padding: 12, textAlign: 'left', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 6, fontFamily: 'inherit' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><Icon name={x.ic} size={17} />{x.fields.some((f: any) => f.major) && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 9.5, fontWeight: 700, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', padding: '0 5px', borderRadius: 10 }}><Icon name="shield" size={10} />HR approval</span>}</div>
              <b style={{ fontSize: 12.5 }}>{x.k}</b><span style={{ fontSize: 11, color: '#64748b' }}>{x.fields.length} fields</span>
            </button>
          ))}
        </div>
        <div style={{ fontSize: 12, color: '#64748b', marginBottom: 8 }}><span style={{ background: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0', padding: '1px 7px', borderRadius: 20, fontSize: 10.5, fontWeight: 700, marginRight: 6 }}>You</span>Filled by you in the onboarding profile (ESS)</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 8 }}>
          {youCats.map(x => (
            <button key={x.k} onClick={() => setCat(x.k)} style={{ border: cat === x.k ? '1px solid #16a34a' : '1px solid #e2e8f0', background: cat === x.k ? '#f0fdf4' : '#fff', borderRadius: 10, padding: 12, textAlign: 'left', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 6, fontFamily: 'inherit' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><Icon name={x.ic} size={17} />{x.fields.some((f: any) => f.major) && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 9.5, fontWeight: 700, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', padding: '0 5px', borderRadius: 10 }}><Icon name="shield" size={10} />HR</span>}</div>
              <b style={{ fontSize: 12.5 }}>{x.k}</b><span style={{ fontSize: 11, color: '#64748b' }}>{x.fields.length} fields</span>
            </button>
          ))}
        </div>
      </Section>
      <Section title={`2 · ${c.k}`} sub={c.src}
        right={<span style={{ display: 'inline-flex', alignItems: 'center', height: 20, padding: '0 8px', borderRadius: 10, fontSize: 10.5, fontWeight: 700, background: c.by === 'HR' ? '#eff6ff' : '#f0fdf4', color: c.by === 'HR' ? '#1d4ed8' : '#15803d', border: `1px solid ${c.by === 'HR' ? '#bfdbfe' : '#bbf7d0'}` }}>{c.by === 'HR' ? 'Entered by HR' : 'Filled by you'}</span>}>
        {c.by === 'HR' && <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', background: '#fefce8', border: '1px solid #fef3c7', borderRadius: 8, padding: 10, fontSize: 12.5, color: '#854d0e', marginBottom: 12 }}><Icon name="shield" size={15} /><div><b>These were set by HR during onboarding.</b> {c.note}</div></div>}
        <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '22px 1.1fr 1fr 1.3fr', gap: 12, alignItems: 'center', padding: '9px 12px', fontSize: 11, color: '#64748b', fontWeight: 600, background: '#f8faf9', borderBottom: '1px solid #e2e8f0' }}>
            <span /><span>Field</span><span>Value on record</span><span>Requested Value</span>
          </div>
          {c.fields.map((x: any) => {
            const s = vals[x.f] || {};
            return (
              <div key={x.f} style={{ display: 'grid', gridTemplateColumns: '22px 1.1fr 1fr 1.3fr', gap: 12, alignItems: 'center', padding: '9px 12px', borderBottom: '1px solid #f1f5f9', background: s.on ? '#f6fbf8' : 'transparent' }}>
                <span onClick={() => set(x.f, { on: !s.on })} style={{ cursor: 'pointer', width: 16, height: 16, border: s.on ? '1px solid #16a34a' : '1px solid #cbd5e1', borderRadius: 4, background: s.on ? '#16a34a' : '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{s.on && <Icon name="check" size={11} stroke={3} />}</span>
                <b style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 6 }}>{x.f}{x.major && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 9.5, fontWeight: 700, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', padding: '0 5px', borderRadius: 10 }}><Icon name="shield" size={9} />HR</span>}</b>
                <span style={{ color: '#64748b', fontSize: 12.5 }}>{x.v}</span>
                {x.opts ? (
                  <select disabled={!s.on} value={s.v || ''} onChange={e => set(x.f, { v: e.target.value })} style={{ height: 32, border: '1px solid #e2e8f0', borderRadius: 6, padding: '0 8px', fontSize: 13, background: '#fff', color: '#0f172a', outline: 'none', fontFamily: 'inherit', opacity: s.on ? 1 : 0.5 }}>
                    <option value="" disabled>Select</option>
                    {x.opts.filter(o => o !== x.v).map(o => <option key={o}>{o}</option>)}
                  </select>
                ) : (
                  <input disabled={!s.on} type={/Date of|Expiry/.test(x.f) ? 'date' : 'text'} value={s.v || ''} placeholder={s.on ? 'New value' : '—'} onChange={e => set(x.f, { v: /IFSC|PAN|Name as on/.test(x.f) ? e.target.value.toUpperCase() : e.target.value })} style={{ height: 32, border: '1px solid #e2e8f0', borderRadius: 6, padding: '0 8px', fontSize: 13, background: '#fff', color: '#0f172a', outline: 'none', fontFamily: 'inherit', opacity: s.on ? 1 : 0.5 }} />
                )}
              </div>
            );
          })}
        </div>
      </Section>
      <Section title="3 · Remarks for the reviewer">
        <Textarea value={rem} onChange={(e: any) => setRem(e.target.value)} placeholder="Why is this change needed?" />
        <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12.5 }} onClick={() => setAck(!ack)}>
          <span style={{ width: 16, height: 16, border: ack ? '1px solid #16a34a' : '1px solid #cbd5e1', borderRadius: 4, background: ack ? '#16a34a' : '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{ack && <Icon name="check" size={11} stroke={3} />}</span>
          I confirm the new details are correct and match my documents.
        </div>
      </Section>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 0', borderTop: '1px solid #f1f5f9', marginTop: 12 }}>
        <span style={{ fontSize: 11, color: '#64748b' }}>{changes.length ? <><b>{changes.length}</b> field{changes.length > 1 ? 's' : ''} selected · </> : ''}{major ? <><b>Goes to:</b> Manager (advisory) → HR (approver)</> : <><b>Goes to:</b> Manager → applied on approval</>}</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <Btn onClick={onCancel}>Cancel</Btn>
          <Btn variant="primary" icon="send" disabled={!ok} onClick={() => onSubmit({ id: `UR-${Date.now()}`, cat, date: new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }), s: 'Pending', major, changes, remarks: rem || '—' })}>Submit Request</Btn>
        </div>
      </div>
    </Card>
  );
}

// BUG_440 — both entry points open the same live My Profile request form.
function RedirectToProfileForm() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/my-profile/update-requests?mode=new');
  }, [router]);
  return (
    <Card title="Opening the update request form…">
      <div style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>
        <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
        Redirecting to the full request form (live values on record, dropdown masters and document upload)…
      </div>
    </Card>
  );
}

export default function UpdateRequestsPage() {
  const router = useRouter();
  const me = useAuthStore((s) => s.user);
  const myUserId = (me as { id?: string } | null)?.id || '';
  const [tab, setTab] = useState('All');
  const [sel, setSel] = useState(0);
  const [search, setSearch] = useState('');
  const [reqs, setReqs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [mode, setMode] = useState<string | null>(null);
  const [decision, setDecision] = useState('');
  const [comments, setComments] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [acting, setActing] = useState(false);
  // ─── Photos tab: profile-photo approval queue (Task 163 follow-up — the
  // notification Review_Link points to /employees/update-requests?tab=photos).
  const [photoReqs, setPhotoReqs] = useState<any[]>([]);
  const [photoMine, setPhotoMine] = useState<any>(null);
  const [photoLoading, setPhotoLoading] = useState(false);
  const [photoActing, setPhotoActing] = useState('');

  const fetchReqs = useCallback(() => {
    setLoading(true);
    fetch(apiUrl('/api/employees/update-requests?scope=all&limit=50'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { setReqs(d.requests || d.data || d.items || []); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  const fetchPhotos = useCallback(() => {
    setPhotoLoading(true);
    fetch(apiUrl('/api/employees/avatar-approvals'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { setPhotoReqs(d.pending || []); setPhotoMine(d.mine || null); setPhotoLoading(false); })
      .catch(() => setPhotoLoading(false));
  }, []);

  useEffect(() => { fetchReqs(); }, [fetchReqs, refreshKey]);
  // BUG_411 — the Photos tab count showed 0 until the tab was opened; fetch
  // the approval queue on mount so the badge is always accurate.
  useEffect(() => { fetchPhotos(); }, [fetchPhotos, refreshKey]);
  useEffect(() => { setDecision(''); setComments(''); setEffectiveFrom(''); }, [sel]);
  // Open directly on the Photos tab when the link says so (e.g. the
  // core_hr.profile.photo_submitted notification).
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      if (q.get('tab') === 'photos') setTab('Photos');
      if (q.get('mode') === 'new') setMode('new');
    } catch { /* ignore */ }
  }, []);
  useEffect(() => { if (tab === 'Photos') fetchPhotos(); }, [tab, fetchPhotos]);

  const reviewPhoto = async (employeeId: string, action: 'approve' | 'reject') => {
    setPhotoActing(`${employeeId}:${action}`);
    try {
      const res = await fetch(apiUrl('/api/employees/avatar-approvals'), {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ employeeId, action, comment: action === 'approve' ? 'Approved from photo queue' : 'Rejected from photo queue' }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${d.error || res.statusText}`, 'red'); return; }
      toast(action === 'approve' ? 'Photo approved · now visible to everyone' : 'Photo rejected · employee notified');
      fetchPhotos();
      setRefreshKey(k => k + 1);
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setPhotoActing(''); }
  };

  const norm = useMemo(() => reqs.map((r: any) => {
    const empName = fmtName(r.employee || r);
    const empId = r.employee?.employeeId || r.employeeId || r.id || '';
    const empDept = r.employee?.department?.name || r.department || '—';
    // The API stores changes as individual field requests (fieldName + oldValue + newValue)
    // Map them to the [field, oldVal, newVal] tuple format the UI expects
    const changes = r.fieldName
      ? [[r.fieldLabel || r.fieldName, r.oldValue || '—', r.newValue || '—']]
      : Array.isArray(r.changes)
        ? r.changes.map((c: any) => Array.isArray(c) ? c : [c.field || c.fieldName, c.oldValue || c.old || '—', c.newValue || c.new || '—'])
        : [];
    return {
      id: r.id,
      emp: { name: empName, id: empId, dept: empDept },
      cat: catLabel(r.category || r.type || r.fieldName || ''),
      date: fmtDate(r.requestedAt || r.createdAt || r.date),
      // BUG_445 — one status vocabulary: Pending | Approved | Rejected |
      // Withdrawn | Auto-applied. 'applied' (changes already written to the
      // master by a completed approval or an admin edit) is NEVER pending.
      s: r.status === 'cancelled' ? 'Withdrawn' : r.status === 'applied' ? 'Auto-applied' : (r.status || 'Pending').charAt(0).toUpperCase() + (r.status || 'Pending').slice(1),
      major: r.majorChange || r.requiresApproval || false,
      changes,
      doc: r.documentId || r.supportingDocument || r.document || r.doc || '',
      remarks: r.reason || r.remarks || '',
      // BUG_403: carry the requester so own requests render read-only.
      requestedById: r.requestedById || '',
    };
  }), [reqs]);

  const counts = useMemo(() => ({ Pending: norm.filter(r => ['Pending', 'pending'].includes(r.s)).length, Applied: norm.filter(r => r.s === 'Auto-applied').length, Approved: norm.filter(r => ['Approved', 'approved'].includes(r.s)).length, Rejected: norm.filter(r => ['Rejected', 'rejected'].includes(r.s)).length, Withdrawn: norm.filter(r => r.s === 'Withdrawn').length, All: norm.length }), [norm]);
  const list = useMemo(() => { let r = norm; if (tab !== 'All') r = r.filter(x => x.s === tab); if (search.trim()) { const q = search.toLowerCase(); r = r.filter(x => `${x.emp.name} ${x.cat}`.toLowerCase().includes(q)); } return r; }, [norm, tab, search]);
  const r = list[sel] || list[0];
  // BUG_403/BUG_444 — buttons depend ONLY on (a) the logged-in user's role
  // relation to THIS request and (b) its status: the requester sees Withdraw
  // while Pending and nothing else; reviewers see Approve / Reject / Cancel
  // while Pending; every non-pending status is read-only — for every request.
  const isOwnPendingRequest = !!(r && r.requestedById && myUserId && r.requestedById === myUserId && r.s === 'Pending');
  const isFinalized = !!r && ['Approved', 'Rejected', 'Withdrawn', 'Auto-applied', 'approved', 'rejected', 'cancelled', 'applied'].includes(r.s);

  const submitDecision = async () => {
    if (!r) return; if (!decision) { toast('Please select a decision', 'red'); return; }
    setActing(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/update-requests/${r.id}`), { method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ action: decision === 'Approve' ? 'approve' : 'reject', comments, effectiveFrom }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); toast(`Failed: ${d.error || res.statusText}`, 'red'); return; }
      toast(decision === 'Approve' ? 'Approved · employee master updated' : 'Rejected · employee notified');
      setDecision(''); setComments(''); setEffectiveFrom(''); setRefreshKey(k => k + 1);
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); } finally { setActing(false); }
  };

  return (
    <div className="content-in">
      <PageHeader icon="inbox" title="Update Requests" sub="Review employee profile change requests — approve, reject or send back with comments"
        actions={<Btn icon="refresh" onClick={() => setRefreshKey(k => k + 1)}>Refresh</Btn>} />
      <div className="info-b a mb12"><Icon name="shield" size={15} /><div><b>Review queue.</b> Requests marked HR need proof and approval before they touch the employee master; low-risk details apply automatically. Raise your own changes from My Profile → Update Requests.</div></div>
      {/* BUG_440 — one update-request form for both entry points. The old local
          form showed '—' for every current value, accepted free text for
          master-data fields and posted display labels as fieldName (which the
          API rejected with 'Unknown field', so Submit always failed — BUG_406
          / BUG_407). It is retired: route to the My Profile form which loads
          real values, masters-backed dropdowns and dd/mm/yyyy date inputs. */}
      {mode === 'new' ? (
        <RedirectToProfileForm />
      ) : (
        <>
          <Tabs tabs={[['All', counts.All], ['Pending', counts.Pending], ['Photos', photoReqs.length], ['Auto-applied', counts.Applied], ['Approved', counts.Approved], ['Rejected', counts.Rejected], ['Withdrawn', counts.Withdrawn]]} value={tab} onChange={(t: string) => { setTab(t); setSel(0); }} />
          {tab === 'Photos' ? (
            photoLoading ? (
              <Card><div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading photo approvals…</div></Card>
            ) : (
              <>
                {photoMine && photoMine.pending && (
                  <div className="info-b a mb12"><Icon name="clock" size={15} /><div><b>Your new photo is waiting for HR approval.</b> It is visible to you but not to others until approved.</div></div>
                )}
                {photoReqs.length === 0 ? (
                  <Card><div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><Icon name="userCheck" size={26} style={{ opacity: 0.4, marginBottom: 8 }} /><div>No photos waiting for approval.</div><div style={{ fontSize: 11 }}>When an employee submits a new profile photo it appears here.</div></div></Card>
                ) : (
                  <div className="ph-approve-grid">
                    {photoReqs.map((p: any) => (
                      <Card key={p.employeeId} title={p.name || p.email || 'Employee'} sub={`${p.employeeCode || ''}${p.department ? ` · ${p.department}` : ''}${p.designation ? ` · ${p.designation}` : ''}`}
                        actions={<Badge tone="amber">Pending</Badge>}>
                        <div className="ph-cmp">
                          <div className="ph-cmp-c">
                            <span className="ph-lbl">Current</span>
                            {p.currentAvatar
                              ? <img src={p.currentAvatar.startsWith('data:') ? p.currentAvatar : apiUrl(`/api/employees/${p.employeeId}/photo`)} alt="current" />
                              : <Avatar name={p.name} size={84} />}
                          </div>
                          <Icon name="right" size={18} style={{ color: '#94a3b8' }} />
                          <div className="ph-cmp-c">
                            <span className="ph-lbl">Submitted</span>
                            <img src={p.pendingAvatar} alt="pending" />
                          </div>
                        </div>
                        <div className="muted xs" style={{ marginBottom: 10 }}>Submitted {fmtDate(p.submittedAt)} · {p.email || '—'}</div>
                        <div className="row g8">
                          <Btn icon="x" disabled={!!photoActing} onClick={() => reviewPhoto(p.employeeId, 'reject')}>Reject</Btn>
                          <Btn variant="primary" icon="check" disabled={!!photoActing} onClick={() => reviewPhoto(p.employeeId, 'approve')}>{photoActing === `${p.employeeId}:approve` ? 'Approving…' : 'Approve photo'}</Btn>
                        </div>
                      </Card>
                    ))}
                  </div>
                )}
              </>
            )
          ) : loading ? (
            <Card><div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading requests…</div></Card>
          ) : list.length === 0 ? (
            <Card><div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><Icon name="inbox" size={26} style={{ opacity: 0.4, marginBottom: 8 }} /><div>No update requests.</div><div style={{ fontSize: 11 }}>Employee-submitted profile changes will appear here.</div></div></Card>
          ) : (
            <div className="cols-split">
              <Card pad={false}>
                <div className="req-list">
                  {list.map((q, i) => (
                    <div key={q.id || i} className={`req ${sel === i ? 'on' : ''}`} onClick={() => setSel(i)}>
                      <Avatar name={q.emp.name} size={34} />
                      <div className="f1">
                        <div className="row jb"><b>{q.emp.name}</b><span className="muted xs">{q.date}</span></div>
                        <div className="row jb mt4">
                          <span className="muted xs">{q.cat} · {q.changes.length} field{q.changes.length > 1 ? 's' : ''}</span>
                          <div className="row g6">{q.major && <span className="appr-badge"><Icon name="shield" size={10} />HR</span>}<Status s={q.s} /></div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
              {r && (
                <Card title={`${r.cat} change request`} sub={`${r.emp.name} · ${r.emp.id} · ${r.emp.dept}`}
                  actions={<div className="row g6">{r.major && <span className="appr-badge"><Icon name="shield" size={10} />Requires HR approval</span>}<Status s={r.s} /></div>}>
                  <table className="diff"><thead><tr><th>Field</th><th>Current Value</th><th>Requested Value</th></tr></thead>
                    <tbody>{r.changes.length > 0 ? r.changes.map((c: any, i: number) => <tr key={i}><td className="strong">{c[0]}</td><td><s>{c[1]}</s></td><td className="new">{c[2]}</td></tr>) : <tr><td colSpan={3} style={{ color: '#94a3b8', textAlign: 'center' }}>No field-level changes recorded.</td></tr>}</tbody>
                  </table>
                  {r.doc && <div className="att"><Icon name="paperclip" size={14} />Supporting document: <a>{r.doc}</a><Btn small variant="ghost" icon="eye">Preview</Btn></div>}
                  <Section title="Employee remarks"><div className="quote">{r.remarks || 'No remarks provided.'}</div></Section>
                  {r.s === 'Pending' && !isOwnPendingRequest && (
                    <Section title="Reviewer action">
                      <Grid cols={2}>
                        <Field label="Decision" req><Radio options={['Approve', 'Reject']} def={decision} onChange={(v: string) => setDecision(v)} /></Field>
                        <Field label="Effective From" req><Input type="date" value={effectiveFrom} onChange={(e: any) => setEffectiveFrom(e.target.value)} /></Field>
                        <Field label="Reviewer Comments" span={2}><Textarea value={comments} onChange={(e: any) => setComments(e.target.value)} placeholder="Add a comment visible to the employee" /></Field>
                      </Grid>
                    </Section>
                  )}
                  {r.s === 'Pending' && isOwnPendingRequest && (
                    <div className="info-b mt12"><Icon name="info" size={15} /><div><b>Awaiting reviewer decision.</b> You cannot approve or reject your own request — it is read-only until HR or your reporting manager acts on it.</div></div>
                  )}
                  {r.s === 'Auto-applied' && (
                    <div className="info-b g mt12"><Icon name="check" size={15} /><div><b>Changes applied.</b> These values are already on the employee record — no reviewer decision is pending.</div></div>
                  )}
                  <div className="ffoot">
                    <span className="muted xs">{r.s === 'Pending' ? (r.major ? 'Major change — only HR can approve' : 'Low-risk change — applies on approval') : isFinalized ? 'This request has been finalized.' : ''}</span>
                    <div className="row g8">
                      {isFinalized ? null : isOwnPendingRequest ? (
                      <Btn disabled={acting} onClick={async () => {
                        setActing(true);
                        try {
                          const res = await fetch(apiUrl(`/api/employees/update-requests/${r.id}`), { method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ action: 'cancel', comments: 'Withdrawn by employee' }) });
                          if (!res.ok) { const d = await res.json().catch(() => ({})); toast(`Failed: ${d.error || res.statusText}`, 'red'); return; }
                          toast('Request withdrawn');
                          setRefreshKey(k => k + 1);
                        } catch { toast('Withdraw failed', 'red'); } finally { setActing(false); }
                      }}>Withdraw Request</Btn>
                    ) : <>
                      <Btn disabled={acting} onClick={async () => {
                        setActing(true);
                        try {
                          const res = await fetch(apiUrl(`/api/employees/update-requests/${r.id}`), { method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ action: 'cancel' }) });
                          if (!res.ok) { toast('Cancel failed', 'red'); return; }
                          toast('Request cancelled');
                          setRefreshKey(k => k + 1);
                        } catch { toast('Cancel failed', 'red'); } finally { setActing(false); }
                      }}>Cancel Request</Btn>
                      <Btn variant="primary" icon="check" disabled={acting || !decision} onClick={submitDecision}>{acting ? 'Submitting…' : decision === 'Reject' ? 'Reject' : 'Approve'}</Btn>
                    </>}
                    </div>
                  </div>
                </Card>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
