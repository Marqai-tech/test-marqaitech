/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: emp-ui primitives take untyped change handlers (kept surgical; no runtime change) */
'use client';
import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Field, Input, Select, Grid,
  LockedInput, Table, SearchBox, Textarea, toast, getAuthHeaders, apiUrl,
  useCompanyOptionsWithIds, useEmployeeOptions, useEmployeeMasters,
} from '@/components/emp-ui';
import { gradeCode, gradeName } from '@/components/company/useCompanyData';
import '../emp-styles.css';

/*
 * Employee Rejoining — HRMS_BUG_570 / 584 / 585 / 586 / 587 (builds on BUG_315).
 *   1. Find former employee (search + department + rehire-eligible filters, LWD, reason, eligibility)
 *   2. Auto-filled from previous record — "N of N sections restored", editable
 *   3. New joining details (ID from the series, DOJ, department, designation, grade,
 *      employment type, manager, location)
 *   4. Preview + submit → the record is restored, the old ID linked, onboarding
 *      restarted and the invitation sent.
 * Within the Reinstatement grace period (Employee Configuration > Onboarding &
 * Separation) the SAME Employee ID and all data are kept (reinstate); after it a
 * NEW ID is issued from the series and the old ID archived.
 */

/* Former-employee row shape returned by GET /api/employees/rejoin */
interface FormerEmployee {
  id: string;
  employeeId: string;
  name: string;
  status: string;
  lifecycleStatus: string;
  department: string;
  designation: string;
  exitDate: string | null;
  exitType: string;
  exitReason: string;
  rehireEligible: boolean;
  hasLogin: boolean;
  graceDays: number;
  daysSinceExit: number | null;
  withinGrace: boolean;
  mode: 'reinstate' | 'rejoin';
  dateOfBirth: string | null;
  phone: string | null;
  personalEmail: string | null;
  address: string | null;
  pan: string | null;
  aadhaar: string | null;
  uan: string | null;
  bankName: string | null;
  bankAccount: string | null;
  bankIfsc: string | null;
  emergencyContact: string | null;
  previousDateOfJoining: string | null;
  previousTenure: string | null;
  educationCount: number;
  experienceCount: number;
  documentCount: number;
}

type Step = 1 | 2 | 3 | 4;

function fmtDay(d: string | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function todayIso(): string { return isoDay(new Date()); }

/* HRMS_BUG_586 — masked display of the restored statutory / bank values */
function maskTail(v: string | null | undefined, keep = 4): string {
  const s = String(v || '');
  if (!s) return '—';
  const tail = s.replace(/\s+/g, '').slice(-keep);
  return `•••• •••• ${tail}`;
}
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const AADHAAR_RE = /^\d{12}$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Masked-until-revealed editable input (PAN / Aadhaar / bank account). */
function MaskedInput({ value, onChange, mask, placeholder }: { value: string; onChange: (v: string) => void; mask: (v: string) => string; placeholder?: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="row g6" style={{ alignItems: 'center' }}>
      <Input
        style={{ flex: 1 }}
        placeholder={placeholder}
        value={show ? value : (value ? mask(value) : '')}
        onFocus={() => setShow(true)}
        onChange={(e: any) => onChange(e.target.value)}
      />
      <Btn small variant="ghost" icon={show ? 'eye' : 'lock'} onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide value' : 'Reveal value'} />
    </div>
  );
}

/** Select over master rows — shows the name, carries the id (same look as the shared Select). */
function IdSelect({ options, value, onChange, placeholder }: { options: { id: string; name: string }[]; value: string; onChange: (id: string) => void; placeholder?: string }) {
  return (
    <div className="sel">
      <select className="inp" value={value} onChange={(e: any) => onChange(e.target.value)} aria-label={placeholder}>
        <option value="" disabled>{placeholder || 'Select'}</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      <Icon name="down" size={14} />
    </div>
  );
}

export default function RejoinPage() {
  const router = useRouter();
  const [items, setItems] = useState<FormerEmployee[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [rehireFilter, setRehireFilter] = useState('');
  const [graceDays, setGraceDays] = useState<number | null>(null);
  const [pick, setPick] = useState<FormerEmployee | null>(null);
  const [step, setStep] = useState<Step>(1);
  const [filled, setFilled] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ mode: 'reinstate' | 'rejoin'; oldCode: string; newCode: string; invite?: string } | null>(null);
  const [nextCode, setNextCode] = useState<{ code: string | null; series: string | null }>({ code: null, series: null });
  const { departments, branches, designations } = useCompanyOptionsWithIds();
  const { managers } = useEmployeeOptions();
  const { names: employmentTypeNames } = useEmployeeMasters('employment_type');
  const rejoinEmpTypes = employmentTypeNames.length ? employmentTypeNames : ['Full-time', 'Part-time', 'Contract'];

  // Grades derive from designation levels exactly like Add Employee (Company → Grades).
  const gradeOptions = useMemo(() => {
    const seen = new Map<string, number>();
    designations.forEach((d) => { const lvl = Number(d?.level) || 1; const code = gradeCode(lvl); if (!seen.has(code)) seen.set(code, lvl); });
    return Array.from(seen.entries()).sort((a, b) => a[1] - b[1]).map(([code, lvl]) => gradeName(lvl) || code);
  }, [designations]);

  /* Restored personal / statutory / bank values (editable — HRMS_BUG_586) */
  const [fName, setFName] = useState('');
  const [fDob, setFDob] = useState('');
  const [fPan, setFPan] = useState('');
  const [fAadhaar, setFAadhaar] = useState('');
  const [fUan, setFUan] = useState('');
  const [fBankName, setFBankName] = useState('');
  const [fBankAcct, setFBankAcct] = useState('');
  const [fBankIfsc, setFBankIfsc] = useState('');
  const [fAddress, setFAddress] = useState('');
  const [fPhone, setFPhone] = useState('');
  const [fEmail, setFEmail] = useState('');
  const [fEmergency, setFEmergency] = useState('');

  /* New joining details */
  const [rejoinDate, setRejoinDate] = useState(todayIso());
  const [empType, setEmpType] = useState('');
  const [dept, setDept] = useState('');
  const [desig, setDesig] = useState('');
  const [grade, setGrade] = useState('');
  const [branchId, setBranchId] = useState('');
  const [manager, setManager] = useState('');
  const [rejoinReason, setRejoinReason] = useState('');
  const [continuity, setContinuity] = useState('Treat as fresh');
  const [leaveBalance, setLeaveBalance] = useState('Start fresh');
  const [sendInvite, setSendInvite] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // HRMS_BUG_570 — the department filter survives a reload (HR keeps their view between visits)
    let saved = '';
    try { saved = localStorage.getItem('emp_rejoin_dept') || ''; } catch { /* ignore */ }
    if (!saved) return;
    const t = setTimeout(() => setDeptFilter(saved), 0);
    return () => clearTimeout(t);
  }, []);

  /* Toolbar filters map to API params: search, department, rehire (eligible / not) */
  useEffect(() => {
    const t = setTimeout(() => {
      const params = new URLSearchParams({ limit: '50' });
      if (search.trim()) params.set('search', search.trim());
      if (deptFilter) params.set('department', deptFilter);
      if (rehireFilter === 'Yes') params.set('rehire', 'eligible');
      if (rehireFilter === 'No') params.set('rehire', 'not');
      fetch(apiUrl(`/api/employees/rejoin?${params.toString()}`), { headers: getAuthHeaders() })
        .then(r => r.json())
        .then(d => {
          setItems((d.formerEmployees || d.rejoins || d.data || d.items || []) as FormerEmployee[]);
          if (typeof d.graceDays === 'number') setGraceDays(d.graceDays);
          setLoading(false);
        })
        .catch(() => { setItems([]); setLoading(false); });
    }, 250);
    return () => clearTimeout(t);
  }, [search, deptFilter, rehireFilter]);

  /* HRMS_BUG_586 — non-consuming preview of the next Employee ID from the series */
  useEffect(() => {
    if (!pick || pick.mode !== 'rejoin') return;
    let cancelled = false;
    const params = new URLSearchParams({ preview: '1' });
    if (empType) params.set('employmentType', empType);
    fetch(apiUrl(`/api/employees/rejoin?${params.toString()}`), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { if (!cancelled) setNextCode({ code: d.nextEmployeeCode || null, series: d.seriesName || null }); })
      .catch(() => { if (!cancelled) setNextCode({ code: null, series: null }); });
    return () => { cancelled = true; };
  }, [pick, empType]);

  // Sections restored from the previous record (step 2)
  const sections: { label: string; value: string; editable?: boolean }[] = useMemo(() => {
    const p = pick;
    return [
      { label: 'Name as per Aadhaar', value: p?.name || '—', editable: true },
      { label: 'Date of Birth', value: fmtDay(fDob), editable: true },
      { label: 'PAN', value: fPan ? maskTail(fPan, 4) : '—', editable: true },
      { label: 'Aadhaar', value: fAadhaar ? maskTail(fAadhaar, 4) : '—', editable: true },
      { label: 'UAN', value: fUan ? maskTail(fUan, 4) : (p?.uan ? maskTail(p.uan, 4) : '—'), editable: true },
      { label: 'Bank', value: fBankName ? `${fBankName}${fBankAcct ? ' · ' + maskTail(fBankAcct, 4) : ''}` : '—', editable: true },
      { label: 'Address', value: fAddress || '—', editable: true },
      { label: 'Education', value: `${p?.educationCount || 0} qualification(s) restored` },
      { label: 'Experience', value: `${p?.experienceCount || 0} employer record(s) restored` },
      { label: 'Documents', value: `${p?.documentCount || 0} document(s) restored` },
    ];
  }, [pick, fDob, fPan, fAadhaar, fUan, fBankName, fBankAcct, fAddress]);

  const choose = (r: FormerEmployee) => {
    setPick(r);
    setStep(2);
    setDone(null);
    setNextCode({ code: null, series: null });
    // Prefill the editable restored fields from the archived record
    setFName(r.name || '');
    setFDob(r.dateOfBirth ? String(r.dateOfBirth).slice(0, 10) : '');
    setFPan(r.pan || '');
    setFAadhaar(r.aadhaar || '');
    setFUan(r.uan || '');
    setFBankName(r.bankName || '');
    setFBankAcct(r.bankAccount || '');
    setFBankIfsc(r.bankIfsc || '');
    setFAddress(r.address || '');
    setFPhone(r.phone || '');
    setFEmail(r.personalEmail || '');
    setFEmergency(r.emergencyContact || '');
    setRejoinReason('');
    setGrade('');
    setBranchId('');
    setManager('');
    setFilled(0);
    sections.forEach((_, i) => setTimeout(() => setFilled(i + 1), 120 * (i + 1)));
    // The department filter (when used) preselects the department of the rejoin
    const preDept = departments.find((d) => d.name === (deptFilter || r.department));
    setDept(preDept ? preDept.id : '');
    const preDesig = designations.find((d) => d.title === r.designation);
    setDesig(preDesig ? preDesig.id : '');
  };

  const deptName = useMemo(() => departments.find((d) => d.id === dept)?.name || pick?.department || '—', [departments, dept, pick]);
  const desigTitle = useMemo(() => designations.find((d) => d.id === desig)?.title || '—', [designations, desig]);
  const branchName = useMemo(() => branches.find((b) => b.id === branchId)?.name || '—', [branches, branchId]);
  const empTypeLabel = empType || '—';

  /* Client mirror of the server validation */
  const validate = (toStep: Step): boolean => {
    if (toStep >= 3 && fName.trim().length < 2) { toast('Name as per Aadhaar needs at least 2 characters', 'red'); return false; }
    if (toStep >= 3 && fDob && isNaN(new Date(fDob).getTime())) { toast('Date of Birth is not a valid date', 'red'); return false; }
    if (toStep >= 3 && fPan && !PAN_RE.test(fPan.toUpperCase())) { toast('PAN must be in the format ABCDE1234F', 'red'); return false; }
    if (toStep >= 3 && fAadhaar && !AADHAAR_RE.test(fAadhaar.replace(/\s+/g, ''))) { toast('Aadhaar number must be 12 digits', 'red'); return false; }
    if (toStep >= 3 && fUan && !AADHAAR_RE.test(fUan)) { toast('UAN must be 12 digits', 'red'); return false; }
    if (toStep >= 3 && fBankAcct && !/^\d{6,20}$/.test(fBankAcct.replace(/[\s-]/g, ''))) { toast('Bank account number must be 6 to 20 digits', 'red'); return false; }
    if (toStep >= 3 && fBankIfsc && !IFSC_RE.test(fBankIfsc.toUpperCase())) { toast('IFSC code must be in the format HDFC0001234', 'red'); return false; }
    if (toStep >= 3 && fEmail && !EMAIL_RE.test(fEmail)) { toast('Personal email is not a valid address', 'red'); return false; }
    if (toStep === 4) {
      if (!rejoinDate) { toast('Please select the rejoining date', 'red'); return false; }
      if (!dept) { toast('Please select a department', 'red'); return false; }
      if (!desig) { toast('Please select a designation', 'red'); return false; }
      if (rejoinReason.trim().length < 20) { toast('Rejoin reason needs at least 20 characters', 'red'); return false; }
    }
    return true;
  };

  const submit = async () => {
    if (!pick || !validate(4)) return;
    setSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/employees/rejoin'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: pick.id,
          rejoinDate,
          departmentId: dept,
          designationId: desig,
          branchId: branchId || undefined,
          grade: grade || undefined,
          employmentType: empType || undefined,
          reportingManager: manager || undefined,
          rejoinReason,
          serviceContinuity: continuity === 'Continue (bridge service)',
          leaveBalanceCarryForward: leaveBalance === 'Restore previous',
          // HRMS_BUG_586 — the edited restored sections travel with the request (blank keeps the archived value)
          personal: {
            name: fName, dateOfBirth: fDob || null, phone: fPhone || null, personalEmail: fEmail || null, address: fAddress || null,
            panNumber: fPan || null, aadhaarNumber: fAadhaar || null, uan: fUan || null,
            bankName: fBankName || null, bankAccountNo: fBankAcct || null, bankIfscCode: fBankIfsc || null,
          },
        }),
      });
      const d = await res.json();
      if (d.error) { toast(String(d.error), 'red'); setSubmitting(false); return; }
      let invite: string | undefined;
      if (sendInvite && d.employee?.id) {
        // Starts onboarding / invite — the same admin invite API New Joiners uses
        try {
          const inv = await fetch(apiUrl('/api/employees/invite'), {
            method: 'POST', headers: getAuthHeaders(),
            body: JSON.stringify({ employeeIds: [d.employee.id], mode: 'selected', send: true }),
          });
          const ij = await inv.json().catch(() => ({}));
          const r0 = (ij.results || [])[0];
          invite = ij.summary?.sent > 0 || r0?.emailSent ? 'Invitation sent to the employee'
            : r0?.error ? `Invitation not sent — ${r0.error}` : (ij.error ? `Invitation not sent — ${ij.error}` : undefined);
          if (invite && !/Invitation sent/.test(invite)) toast(invite, 'red');
        } catch { invite = 'Invitation could not be sent — use New Joiners → Send Invite'; }
      }
      setDone({ mode: d.rejoin?.mode || (pick.withinGrace ? 'reinstate' : 'rejoin'), oldCode: d.rejoin?.oldEmployeeCode || pick.employeeId, newCode: d.employee?.employeeId || d.rejoin?.newEmployeeCode || '', invite });
      toast(d.message || 'Employee rejoined — onboarding restarted', 'green');
      setItems(prev => prev.filter(r => r.id !== pick.id));
    } catch (e) {
      toast('Failed to submit: ' + (e instanceof Error ? e.message : 'error'), 'red');
    }
    setSubmitting(false);
  };

  const resetAll = () => {
    setPick(null); setStep(1); setDone(null); setNextCode({ code: null, series: null });
    setFName(''); setFDob(''); setFPan(''); setFAadhaar(''); setFUan(''); setFBankName(''); setFBankAcct(''); setFBankIfsc(''); setFAddress(''); setFPhone(''); setFEmail(''); setFEmergency('');
    setRejoinDate(todayIso()); setEmpType(''); setDept(''); setDesig(''); setGrade(''); setBranchId(''); setManager(''); setRejoinReason(''); setContinuity('Treat as fresh'); setLeaveBalance('Start fresh');
  };

  const renderFind = () => (
    <Card title="1. Find former employee" sub="Search by name, old ID, PAN or Aadhaar · terminated, resigned and absconded employees with their last working day" pad={false}>
      <div className="toolbar">
        <SearchBox placeholder="Search ex-employees by name, ID, PAN, Aadhaar…" w={340} value={search} onChange={(e: any) => setSearch(e.target.value)} />
        {/* HRMS_BUG_570/585 — department + rehire-eligible filters map to API params (server-side) */}
        <Select options={departments.map((d) => d.name)} placeholder="Department" value={deptFilter} onChange={(e: any) => { setDeptFilter(e.target.value); try { localStorage.setItem('emp_rejoin_dept', e.target.value); } catch { /* ignore */ } }} />
        <Select options={['Yes', 'No']} placeholder="Rehire eligible" value={rehireFilter} onChange={(e: any) => setRehireFilter(e.target.value)} />
        {(deptFilter || rehireFilter) && (
          <Btn small variant="ghost" icon="x" onClick={() => { setDeptFilter(''); setRehireFilter(''); try { localStorage.setItem('emp_rejoin_dept', ''); } catch { /* ignore */ } }}>Clear</Btn>
        )}
      </div>
      <div className="info-b" style={{ margin: '12px 16px 0' }}>
        <Icon name="hourglass" size={15} />
        <span>Reinstatement grace period: <b>{graceDays ?? '—'} days</b> from the last working day (Employee Configuration → Onboarding &amp; Separation). Within it the employee is reinstated on the same Employee ID; after it a new ID is issued from the series.</span>
      </div>
      {loading ? (
        <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
          <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading former employees…
        </div>
      ) : items.length === 0 ? (
        <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
          <Icon name="rejoin" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
          <div>No former employees found.</div>
          <div className="muted xs" style={{ marginTop: 4 }}>Terminated and resigned employees appear here once their separation is recorded.</div>
        </div>
      ) : (
        <Table cols={[
          { k: 0, h: 'Former Employee', r: (r: FormerEmployee) => (
            <div className="row g10"><Avatar name={r.name} />
              <div><b className="strong">{r.name}</b><div className="muted xs">{r.employeeId} · {r.designation}</div></div>
            </div>
          ) },
          { k: 'dept', h: 'Department', r: (r: FormerEmployee) => r.department },
          { k: 'exitDate', h: 'Last Working Day', r: (r: FormerEmployee) => fmtDay(r.exitDate) },
          { k: 'exitType', h: 'Exit Type', r: (r: FormerEmployee) => <span style={{ textTransform: 'capitalize' }}>{r.exitType}</span> },
          { k: 'exitReason', h: 'Reason', r: (r: FormerEmployee) => r.exitReason },
          { k: 'rehire', h: 'Rehire Eligible', r: (r: FormerEmployee) => <Badge tone={r.rehireEligible ? 'green' : 'red'}>{r.rehireEligible ? 'Yes' : 'No'}</Badge> },
          // HRMS_BUG_584/587 — what the return will do, per the grace policy
          { k: 'mode', h: 'Return', r: (r: FormerEmployee) => (
            <Badge tone={r.mode === 'reinstate' ? 'green' : 'blue'}>{r.mode === 'reinstate' ? `Reinstate · same ID · ${r.daysSinceExit} day(s) since exit` : 'Rejoin · new ID'}</Badge>
          ) },
          { k: 'a', h: '', align: 'right', r: (r: FormerEmployee) => (
            <Btn small variant={pick?.id === r.id ? 'primary' : 'default'} disabled={!r.rehireEligible} onClick={() => choose(r)}>
              {pick?.id === r.id ? 'Selected' : 'Select'}
            </Btn>
          ) },
        ]} rows={items as any} />
      )}
    </Card>
  );

  const newIdLabel = pick?.mode === 'reinstate'
    ? pick.employeeId
    : (nextCode.code || 'Issued from the series on submission');

  return (
    <div className="content-in">
      <PageHeader icon="rejoin" title="Rejoin Employee"
        sub="Re-hire a former employee — their past details are restored automatically; within the grace period the same Employee ID is kept, after it a new ID is issued" />

      {done ? (
        <Card title="Employee rejoined" style={{ marginTop: 16 }}>
          <div className="match">
            <Avatar name={fName || pick?.name || ''} size={46} />
            <div className="f1">
              <b>{fName || pick?.name}</b>
              <div className="muted xs">
                {done.mode === 'reinstate'
                  ? `Reinstated within the grace period — Employee ID ${done.newCode} retained with all data`
                  : `New Employee ID ${done.newCode} issued from the series — previous ID ${done.oldCode} archived and linked`}
              </div>
              <div className="muted xs">{done.invite || 'Onboarding restarted — send the invitation from New Joiners → Send Invite'}</div>
            </div>
            <Badge tone="green">Completed</Badge>
          </div>
          <div className="ffoot" style={{ marginTop: 16 }}>
            <span className="muted xs">The record is back on onboarding-not-started; the joiner fills the portal and HR verifies it in the Onboarding Tracker.</span>
            <div className="row g8">
              <Btn variant="primary" icon="userCheck" onClick={() => router.push('/employees/onboarding-tracker')}>Open Onboarding Tracker</Btn>
              <Btn icon="rejoin" onClick={resetAll}>Rejoin another employee</Btn>
            </div>
          </div>
        </Card>
      ) : (
        <>
          {renderFind()}

          {pick && (
            <>
              {/* HRMS_BUG_585 — employee card after search: name, "Previous record found", old ID → new ID */}
              <div className="match mt16" key={pick.id}>
                <Avatar name={pick.name} size={46} />
                <div className="f1">
                  <b>{pick.name}</b>
                  <div className="muted xs">
                    Previous record found · {pick.designation} · {pick.department} · exited {fmtDay(pick.exitDate)} ({pick.exitType})
                    {pick.previousTenure ? ` · previous tenure ${pick.previousTenure}` : ''}
                  </div>
                  <div className="muted xs">All personal, statutory, bank, education, experience and document records are restored from the archived record.</div>
                </div>
                <div>
                  <div className="muted xs" style={{ marginBottom: 4 }}>Employee ID</div>
                  <div className="idswap">
                    {pick.mode === 'reinstate'
                      ? <><b>{pick.employeeId}</b><span className="muted xs" style={{ marginLeft: 6 }}>(same ID retained)</span></>
                      : <><s>{pick.employeeId}</s><Icon name="right" size={14} /><b>{newIdLabel}</b></>}
                  </div>
                </div>
                <Badge tone={pick.mode === 'reinstate' ? 'green' : 'blue'}>{pick.mode === 'reinstate' ? 'Reinstatement — within grace' : 'Rejoin — new ID issued'}</Badge>
                <Btn small variant="ghost" icon="x" onClick={resetAll} aria-label="Deselect" />
              </div>

              {/* HRMS_BUG_586 — step 2: auto-filled sections, editable */}
              <Card title="2. Auto-filled from previous record" sub={`${Math.min(filled, sections.length)} of ${sections.length} sections restored`}
                style={{ marginTop: 16 }}
                actions={<Badge tone={filled >= sections.length ? 'green' : 'amber'}>{filled >= sections.length ? 'Restored' : 'Restoring…'}</Badge>}>
                <Grid cols={2}>
                  <Field label="Name as per Aadhaar" req><Input value={fName} onChange={(e: any) => setFName(e.target.value)} /></Field>
                  <Field label="Date of Birth"><Input type="date" value={fDob} onChange={(e: any) => setFDob(e.target.value)} /></Field>
                  <Field label="PAN" hint="Masked · click the lock to reveal / edit"><MaskedInput value={fPan} onChange={setFPan} mask={(v) => maskTail(v, 4)} placeholder="AAAAA0000A" /></Field>
                  <Field label="Aadhaar" hint="Masked · click the lock to reveal / edit"><MaskedInput value={fAadhaar} onChange={setFAadhaar} mask={(v) => maskTail(v, 4)} placeholder="0000 0000 0000" /></Field>
                  <Field label="UAN"><MaskedInput value={fUan} onChange={setFUan} mask={(v) => maskTail(v, 4)} placeholder="Not provided" /></Field>
                  <Field label="Bank"><Input value={fBankName} onChange={(e: any) => setFBankName(e.target.value)} placeholder="Bank name" /></Field>
                  <Field label="Bank Account" hint="Masked · click the lock to reveal / edit"><MaskedInput value={fBankAcct} onChange={setFBankAcct} mask={(v) => maskTail(v, 4)} placeholder="Account number" /></Field>
                  <Field label="IFSC"><Input value={fBankIfsc} onChange={(e: any) => setFBankIfsc(e.target.value.toUpperCase())} placeholder="HDFC0001234" /></Field>
                  <Field label="Phone"><Input value={fPhone} onChange={(e: any) => setFPhone(e.target.value)} /></Field>
                  <Field label="Personal Email"><Input value={fEmail} onChange={(e: any) => setFEmail(e.target.value)} /></Field>
                  <Field label="Emergency Contact"><Input value={fEmergency} onChange={(e: any) => setFEmergency(e.target.value)} /></Field>
                  <Field label="Address" span={2}><Textarea rows={2} value={fAddress} onChange={(e: any) => setFAddress(e.target.value)} /></Field>
                </Grid>
                <div className="autofill" style={{ marginTop: 12 }}>
                  {sections.filter((s) => !s.editable).map((s, i) => (
                    <div key={s.label} className={`af ${i + 7 >= filled ? 'filling' : ''}`}>
                      <small>{s.label}</small><b>{s.value}</b>{i + 7 < filled && <Icon name="check" size={13} stroke={3} className="tag" />}
                    </div>
                  ))}
                </div>
                <div className="info-b a mt16"><Icon name="info" size={15} />Blank fields keep the archived value. The employee re-confirms bank and address in the onboarding portal.</div>
              </Card>

              {/* Step 3 — new joining details */}
              <Card title="3. New joining details" sub="Only the new job details need to be entered" style={{ marginTop: 16 }}>
                <Grid cols={4}>
                  <Field label="Employee ID" hint={pick.mode === 'reinstate' ? 'Reinstatement — the same Employee ID is retained' : 'Issued from the configured series · old ID archived, never reused'}>
                    <LockedInput value={newIdLabel} hint={pick.mode === 'reinstate' ? 'Same ID' : 'From series'} />
                  </Field>
                  <Field label="Official Email" hint="Re-activated · not editable"><LockedInput value={pick.personalEmail || 'Existing email'} /></Field>
                  <Field label="Rejoining Date" req><Input type="date" value={rejoinDate} onChange={(e: any) => setRejoinDate(e.target.value)} /></Field>
                  <Field label="Employment Type" req><Select options={rejoinEmpTypes} value={empType} onChange={(e: any) => setEmpType(e.target.value)} /></Field>
                  <Field label="Department" req><IdSelect options={departments} value={dept} onChange={setDept} placeholder={pick.department !== '—' ? `Previous: ${pick.department}` : 'Select department'} /></Field>
                  <Field label="Designation" req><IdSelect options={designations.map((d) => ({ id: d.id, name: d.title }))} value={desig} onChange={setDesig} placeholder={pick.designation !== '—' ? `Previous: ${pick.designation}` : 'Select designation'} /></Field>
                  <Field label="Grade"><Select options={gradeOptions} value={grade} onChange={(e: any) => setGrade(e.target.value)} placeholder={gradeOptions.length ? 'From Company → Grades' : 'No grades derived yet'} /></Field>
                  <Field label="Location" req><IdSelect options={branches} value={branchId} onChange={setBranchId} placeholder="Branch / work location" /></Field>
                  <Field label="Reporting Manager" req><Select options={managers} value={manager} onChange={(e: any) => setManager(e.target.value)} /></Field>
                  <Field label="Previous Service"><Select options={['Continue (bridge service)', 'Treat as fresh']} value={continuity} onChange={(e: any) => setContinuity(e.target.value)} /></Field>
                  <Field label="Leave Balance"><Select options={['Start fresh', 'Restore previous']} value={leaveBalance} onChange={(e: any) => setLeaveBalance(e.target.value)} /></Field>
                  <Field label="Rejoin Reason" req span={4}><Textarea rows={3} value={rejoinReason} onChange={(e: any) => setRejoinReason(e.target.value)} placeholder="Why is this employee being re-hired (min 20 characters)?" /></Field>
                </Grid>
                <div className="ffoot">
                  <Btn onClick={resetAll}>Cancel</Btn>
                  <div className="row g8">
                    <Btn variant="primary" icon="right" onClick={() => { if (validate(3)) setStep(4); }}>Preview</Btn>
                  </div>
                </div>
              </Card>

              {/* Step 4 — preview + submit */}
              {step === 4 && (
                <Card title="4. Preview & submit" sub="Review before the record is restored and onboarding restarted" style={{ marginTop: 16 }}>
                  <div className="rv" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', display: 'grid', gap: 12 }}>
                    <div><dt className="muted xs strong">Outcome</dt><dd><b>{pick.mode === 'reinstate' ? `Reinstatement — same Employee ID ${pick.employeeId}, all data kept` : `Rejoin — new Employee ID from the ${nextCode.series || 'configured'} series`}</b></dd></div>
                    <div><dt className="muted xs strong">Employee ID</dt><dd>{pick.mode === 'reinstate' ? pick.employeeId : <><s className="muted">{pick.employeeId}</s> → <b>{newIdLabel}</b> <span className="muted xs">(old ID archived)</span></>}</dd></div>
                    <div><dt className="muted xs strong">Rejoining date</dt><dd>{fmtDay(rejoinDate)}</dd></div>
                    <div><dt className="muted xs strong">Department · Designation</dt><dd>{deptName} · {desigTitle}</dd></div>
                    <div><dt className="muted xs strong">Grade · Employment type</dt><dd>{grade || '—'} · {empTypeLabel}</dd></div>
                    <div><dt className="muted xs strong">Location · Manager</dt><dd>{branchName} · {manager || '—'}</dd></div>
                    <div><dt className="muted xs strong">Restored sections</dt><dd>{sections.length} of {sections.length} — name, DOB, PAN, Aadhaar, UAN, bank, address, education ({pick.educationCount}), experience ({pick.experienceCount}), documents ({pick.documentCount})</dd></div>
                    <div><dt className="muted xs strong">Previous service · Leave</dt><dd>{continuity} · {leaveBalance}</dd></div>
                    <div><dt className="muted xs strong">Reason</dt><dd>{rejoinReason}</dd></div>
                  </div>
                  <div className="info-b g mt16"><Icon name="info" size={15} />On submit the record is restored, the old ID linked for history, onboarding restarted (pending joining, sections reset) and — when selected — the onboarding invitation sent to the employee.</div>
                  <div className="fsec" style={{ marginTop: 12 }}>
                    <label className="chk" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input type="checkbox" checked={sendInvite} onChange={(e) => setSendInvite(e.target.checked)} /> Send the onboarding invitation to the employee now
                    </label>
                  </div>
                  <div className="ffoot">
                    <Btn icon="left" onClick={() => setStep(3)}>Back</Btn>
                    <Btn variant="primary" icon="check" disabled={submitting} onClick={submit}>{submitting ? 'Submitting…' : 'Rejoin Employee'}</Btn>
                  </div>
                </Card>
              )}
            </>
          )}
          {!pick && (
            <div className="info-b mt16"><Icon name="info" size={15} />Select a former employee above — their personal, statutory, bank, education, experience and document records are restored automatically; only the new job details need to be entered.</div>
          )}
        </>
      )}
    </div>
  );
}
