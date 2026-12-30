/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: employee / API payloads are consumed as any (kept surgical; no runtime change) */
'use client';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  Icon, Badge, Btn, PageHeader, Card, Field, Input, Select,
  Grid, Section, LockedInput, ProfileAvatar, toast, getAuthHeaders, apiUrl,
  useCompanyOptionsWithIds, useEmployeeOptions, useRoles, useEmployeeMasters,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
// BUG_475 — the shared onboarding document-slot spec + section-data helpers
// drive the Documents tab summary (same numbers the ESS dashboard shows).
import {
  bankSalaryAccountNotCreated,
  experiencedFromSectionData,
  requiredDocumentSlots,
  type DocumentSlot,
} from '@/lib/onboarding-validation';
import '../emp-styles.css';
import '../emp-me-styles.css';

// BUG_438 — the HR Employee view shows the SAME sections as the employee's My
// Profile (Personal, Job & Employment, Contact & Address, Emergency, Family &
// Dependents, Bank, Education, Experience, Overseas, Documents, Policies &
// Assignments, Assets); only edit rights differ.
const PF_TABS = [
  'Overview', 'Personal', 'Job & Employment', 'Contact & Address', 'Emergency', 'Family & Dependents',
  'Bank', 'Education', 'Experience', 'Overseas', 'Documents', 'Policies & Assignments', 'Assets',
];

// BUG_373 — payload of GET /api/employees/[id]/policies (scope-resolved attendance rules + mapped policies)
interface PoliciesApiPayload {
  employee?: { leavePolicyIds?: string | null };
  options?: { leavePolicies?: { id: string; title?: string; name?: string }[] };
  attendanceRules?: { resolved?: { name?: string } | null; source?: string | null } | null;
  mapped?: {
    leavePolicy?: { id: string; title?: string } | null;
    attendancePolicy?: { id: string; title?: string } | null;
    travelPolicy?: { id: string; title?: string } | null;
    salaryStructure?: { id: string; name?: string } | null;
  };
}

/** BUG_476 — the uploaded rows backing a required slot (legacy single 'aadhaar' covers both sides). */
function slotDocs(slot: DocumentSlot, documents: any[]): any[] {
  return (documents || []).filter((d) => {
    if (!d || d.status === 'requested' || d.status === 'archived') return false;
    const t = String(d.type || '').toLowerCase();
    const st = slot.type.toLowerCase();
    if (st === 'aadhaar_front' || st === 'aadhaar_back') return t === st || t === 'aadhaar';
    return t === st || t === slot.key.toLowerCase();
  });
}

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
function dayVal(d: any): string {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  return dt.toISOString().split('T')[0];
}
// ─── BUG_438 — Job-tab helpers shared with My Profile ─────────────────────
function tenureFrom(doj: any): string {
  if (!doj) return '—';
  const d = new Date(doj);
  if (isNaN(d.getTime())) return '—';
  const now = new Date();
  const months = Math.max(0, (now.getFullYear() - d.getFullYear()) * 12 + (now.getMonth() - d.getMonth()));
  if (months <= 0) return 'Joined this month';
  const yrs = Math.floor(months / 12);
  return yrs > 0 ? `${yrs} yr${yrs !== 1 ? 's' : ''} ${months % 12} mo${months % 12 !== 1 ? 's' : ''}` : `${months} mo${months !== 1 ? 's' : ''}`;
}
function empStatusLabel(v: any): string {
  const map: Record<string, string> = { confirmed: 'Confirmed', probation: 'Probation', trainee: 'Trainee', intern: 'Intern', contract: 'Contract', consultant: 'Consultant' };
  if (!v) return '—';
  return map[String(v).toLowerCase()] || v;
}
function prettyKey(v: any): string {
  if (v === undefined || v === null || String(v).trim() === '') return '—';
  return String(v).replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase());
}

// BUG_475 — a dependent row from either source the Family & Dependents block
// reads: the Dependent table (emp.dependents) or the onboarding family
// section JSON (name/relation/gender/dob keys as typed in the wizard).
interface DependentLike {
  name?: unknown;
  relation?: unknown;
  relationship?: unknown;
  gender?: unknown;
  dateOfBirth?: unknown;
  dob?: unknown;
  occupation?: unknown;
}

// Field-Value display component
function FV({ label, value, kind, span, mask, mono, sub }: any) {
  const [show, setShow] = useState(false);
  const masked = mask;
  return (
    <div className={`fv ${span ? 'span2' : ''}`}>
      <dt>{label}
        {kind === 'lock' && <span className="lk" title="Managed by HR"><Icon name="lock" size={11} /></span>}
        {kind === 'hr' && <span className="sh" title="Changes need HR approval"><Icon name="shield" size={11} /></span>}
      </dt>
      <dd className={mono ? 'mono' : ''}>
        {masked && !show ? mask : (value || '—')}
        {masked && <span className="eye" onClick={() => setShow(!show)}><Icon name="eye" size={14} /></span>}
        {sub && <span className="sub">{sub}</span>}
      </dd>
    </div>
  );
}

// Profile Section component
function PS({ icon, title, sub, onEdit, locked, cols = 2, children, fields }: any) {
  return (
    <div className="ps">
      <div className="ps-h">
        <div><h3><span className="ic"><Icon name={icon} size={14} /></span>{title}</h3>{sub && <p>{sub}</p>}</div>
        {locked ? <span className="hrchip"><Icon name="lock" size={11} />Managed by HR</span>
          : onEdit && <Btn small icon="edit" onClick={onEdit}>Edit</Btn>}
      </div>
      <div className="ps-b">
        {fields && <dl className="fv-grid" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, margin: 0 }}>
          {fields.map((f: any, i: number) => {
            // Fields arrive either as positional tuples [label, value, kind, opts]
            // or as pre-mapped {label, value, kind, …} objects — accept BOTH.
            // (Regression: the tab field lists were pre-mapped to objects while
            // PS still indexed f[0]/f[1], so every label rendered empty and
            // every value fell back to '—' even when the record had data.)
            const p: any = Array.isArray(f)
              ? { label: f[0], value: f[1], kind: f[2], span: f[3]?.span, mask: f[3]?.mask, mono: f[3]?.mono, sub: f[3]?.sub }
              : { label: f.label, value: f.value, kind: f.kind, span: f.span, mask: f.mask, mono: f.mono, sub: f.sub };
            return <FV key={i} {...p} />;
          })}
        </dl>}
        {children}
      </div>
    </div>
  );
}

// Keys the Edit Employee form can save through PUT /api/employees/[id]
// (2026-12-21: bank holder/type now bind the REAL schema columns
// accountHolderName/accountType — onboarding, bulk import and My Profile all
// write those; bankAccountHolderName/bankAccountType were phantom raw columns
// nothing else filled, which is why the editor opened with empty fields.)
// BUG_439 — bloodGroup / upiId / uan / esiNumber / pfNominee / taxRegime were
// removed from the form and the keys (Health and Statutory are gone from
// onboarding; the API no longer accepts them either).
const EDITABLE_KEYS = [
  'firstName', 'middleName', 'lastName', 'dateOfBirth', 'gender', 'maritalStatus', 'nationality',
  'fatherName', 'motherName', 'spouseName', 'physicallyChallenged',
  'employeeStatus', 'employeeType', 'dateOfJoining', 'departmentId', 'designationId', 'branchId',
  'reportingManagerId', 'role', 'status', 'grade', 'skill', 'subDept', 'plant', 'posting', 'costCenter',
  'noticePeriodDays', 'salary', 'salaryCurrency',
  'personalEmail', 'phone', 'alternatePhone', 'address', 'city', 'state', 'zipCode', 'country',
  'currentAddress', 'currentCity', 'currentState', 'currentZipCode',
  'emergencyContactName', 'emergencyContactPhone', 'emergencyContactRelation',
  'accountHolderName', 'bankName', 'accountType', 'bankAccountNo', 'bankIfscCode',
  'panNumber', 'aadhaarNumber', 'taxId',
  'previousCompany', 'previousDesignation', 'previousEmploymentPeriod', 'totalExperience',
  'highestQualification', 'specialization', 'institute', 'yearOfPassing', 'score',
] as const;
const DATE_KEYS = ['dateOfBirth', 'dateOfJoining'];

// ID-based <select> for relations (department / designation / branch / manager)
function IdSelect({ value, onChange, options, placeholder = 'Select' }: any) {
  return (
    <div className="sel">
      <select className="inp" value={value || ''} onChange={(e: any) => onChange(e.target.value)}>
        <option value="">{placeholder}</option>
        {options.map((o: any) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
      <Icon name="down" size={14} />
    </div>
  );
}

/* ─── WP-D (Task 4-d) masters wiring helpers ──────────────────────────────

Employment Type: the employment_type master stores HR-facing labels
('Full-time', 'Part-time', 'Contract', …) while the employee record keeps the
employeeType enum — the same label set employmentTypeLabel() in
employee-module-rules.ts targets, inverted (label → enum). */
const EMPLOYEE_TYPE_ENUM_BY_LABEL: Record<string, string> = {
  'full-time': 'full_time',
  permanent: 'permanent',
  probation: 'probation',
  contract: 'contract',
  contractor: 'contract',
  casual: 'casual',
  apprentice: 'apprentice',
  intern: 'intern',
  trainee: 'trainee',
  'part-time': 'part_time',
  consultant: 'consultant',
};
function employeeTypeEnumFor(name: string): string {
  const key = String(name || '').trim().toLowerCase();
  return EMPLOYEE_TYPE_ENUM_BY_LABEL[key] || 'full_time';
}

/** Currency master rows carry the ISO code in the name ('Indian Rupee (INR)')
 *  or the code column — prefer the parenthesised code, then a 3-letter code,
 *  then the raw name. */
function currencyCodeFor(item: { name: string; code: string | null }): string {
  const m = /\(([A-Za-z]{3})\)/.exec(String(item?.name || ''));
  if (m) return m[1].toUpperCase();
  if (item?.code && /^[A-Za-z]{3}$/.test(item.code)) return item.code.toUpperCase();
  return String(item?.name || '').trim().toUpperCase();
}

export default function EmployeeDetailPage() {
  const params = useParams();
  const router = useRouter();
  const { user } = useAuthStore();
  const userRole = (user?.role || '').toLowerCase();
  const canEdit = ['super_admin', 'tenant_admin', 'admin', 'hr_admin', 'ceo'].includes(userRole);

  const [emp, setEmp] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('Overview');
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState<Record<string, any>>({});
  const [saving, setSaving] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  // BUG_373 — Policies & Assignments tab reads the same HR mapping endpoint as
  // the Policies & Assignments page (scope-resolved attendance rule + mapped policies).
  const [policiesApi, setPoliciesApi] = useState<PoliciesApiPayload | null>(null);

  const { departments: deptObjs, branches: branchObjs, designations: desigObjs } = useCompanyOptionsWithIds();
  const { employees: allEmployees } = useEmployeeOptions();
  const { roles } = useRoles();

  // ─── WP-D (Task 4-d) masters wiring — Company Module masters drive the
  // edit form's dropdowns; each keeps the record's current value selectable
  // even when it no longer exists in the master. ───
  const { names: gradeNames } = useEmployeeMasters('grade');
  const { names: subDeptNames } = useEmployeeMasters('sub_department');
  const { names: costCenterNames } = useEmployeeMasters('cost_center');
  const { names: employmentTypeNames } = useEmployeeMasters('employment_type');
  const { items: currencyItems } = useEmployeeMasters('currency');
  const { names: bankNames } = useEmployeeMasters('bank');
  const [plantNames, setPlantNames] = useState<string[]>([]);
  useEffect(() => {
    fetch(apiUrl('/api/plants'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.plants || d.data || [];
        setPlantNames(list.map((p: any) => String(p?.name || '')).filter(Boolean));
      })
      .catch(() => { /* plants master optional — free text stays */ });
  }, []);

  const empId = params?.id as string;

  const fetchEmp = useCallback(async () => {
    if (!empId) return;
    setLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/${empId}`), { headers: getAuthHeaders() });
      const json = await res.json().catch(() => ({}));
      const e = json.employee || json;
      if (e && e.id) setEmp(e);
    } catch { /* leave empty */ }
    finally { setLoading(false); }
  }, [empId]);

  // Mount / id change → load; fetchEmp raises the loading flag before fetching
  // (legitimate synchronous setState from the loader, see react-hooks rule).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { fetchEmp(); }, [fetchEmp]);

  // BUG_373 — policies mapping for this employee (read-only); policiesTick is bumped after a save.
  const [policiesTick, setPoliciesTick] = useState(0);
  useEffect(() => {
    if (!empId) return;
    let cancelled = false;
    fetch(apiUrl(`/api/employees/${empId}/policies`), { headers: getAuthHeaders(), cache: 'no-store' })
      .then(r => r.json())
      .then(d => { if (!cancelled) setPoliciesApi(d?.data || d || null); })
      .catch(() => { if (!cancelled) setPoliciesApi(null); });
    return () => { cancelled = true; };
  }, [empId, policiesTick]);

  // ─── Profile photo: upload parks in avatarPending, then the same
  // admin/HR approves it immediately (audit trail kept, photo goes live
  // in one action). Non-admin viewers never see the camera button.
  const approvePendingPhoto = useCallback(async (employeeId: string) => {
    try {
      const ap = await fetch(apiUrl('/api/employees/avatar-approvals'), {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ employeeId, action: 'approve', comment: 'Photo approved by HR/Admin' }),
      });
      return ap.ok;
    } catch { return false; }
  }, []);

  const uploadPhoto = useCallback(async (dataUrl: string) => {
    if (!emp) return;
    setPhotoBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/${emp.id}`), {
        method: 'PUT', headers: getAuthHeaders(), body: JSON.stringify({ avatar: dataUrl }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${data.error || res.statusText}`, 'red'); return; }
      if (canEdit) {
        const ok = await approvePendingPhoto(emp.id);
        if (ok) { toast('Profile photo updated'); fetchEmp(); return; }
      }
      toast('Photo submitted — visible once approved', 'blue');
      fetchEmp();
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setPhotoBusy(false); }
  }, [emp, canEdit, approvePendingPhoto, fetchEmp]);

  const removePhoto = useCallback(async () => {
    if (!emp) return;
    setPhotoBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/${emp.id}`), {
        method: 'PUT', headers: getAuthHeaders(), body: JSON.stringify({ avatar: null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${data.error || res.statusText}`, 'red'); return; }
      toast('Photo removed');
      fetchEmp();
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setPhotoBusy(false); }
  }, [emp, fetchEmp]);

  // ─── Edit: open the full editor with EVERY detail of the employee ───
  const startEdit = () => {
    if (!emp) return;
    const form: Record<string, any> = {};
    for (const k of EDITABLE_KEYS) {
      const v = (emp as any)[k];
      form[k] = DATE_KEYS.includes(k as any) ? dayVal(v) : (v ?? '');
    }
    // Bank holder/type: prefer the real schema columns; fall back to the
    // legacy raw columns for records saved through the old editor.
    form.accountHolderName = emp.accountHolderName || emp.bankAccountHolderName || '';
    form.accountType = emp.accountType || emp.bankAccountType || '';
    // Experience & education summaries: onboarding stores these as structured
    // rows (experiences / qualifications tables). When the summary columns are
    // empty, prefill from the latest rows so the editor shows what the
    // employee actually filled.
    if (!form.previousCompany && Array.isArray(emp.experiences) && emp.experiences.length) {
      const rows = [...emp.experiences].sort((a: any, b: any) => new Date(b.startDate || 0).getTime() - new Date(a.startDate || 0).getTime());
      const latest = rows[0];
      form.previousCompany = latest?.company || '';
      form.previousDesignation = latest?.designation || '';
      const j = latest?.startDate ? new Date(latest.startDate) : null;
      const r = latest?.endDate ? new Date(latest.endDate) : null;
      if (j && !isNaN(j.getTime())) {
        const jt = `${String(j.getMonth() + 1).padStart(2, '0')}/${j.getFullYear()}`;
        const rt = r && !isNaN(r.getTime()) ? `${String(r.getMonth() + 1).padStart(2, '0')}/${r.getFullYear()}` : 'Present';
        form.previousEmploymentPeriod = `${jt} – ${rt}`;
      }
      if (!form.totalExperience && Array.isArray(emp.experiences)) {
        let months = 0;
        for (const x of emp.experiences as any[]) {
          const a = x?.startDate ? new Date(x.startDate) : null;
          const b = (x?.endDate || (x?.isCurrent ? new Date() : null)) as Date | null;
          if (!a || !b || isNaN(a.getTime()) || isNaN(b.getTime()) || b < a) continue;
          months += (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
        }
        if (months > 0) form.totalExperience = `${Math.floor(months / 12)} yrs ${months % 12} mos`;
      }
    }
    if (!form.highestQualification && Array.isArray(emp.qualifications) && emp.qualifications.length) {
      const rows = [...emp.qualifications].sort((a: any, b: any) => (Number(b.year) || 0) - (Number(a.year) || 0));
      const top = rows[0];
      form.highestQualification = top?.degree || '';
      form.institute = top?.institution || '';
      form.yearOfPassing = top?.year != null ? String(top.year) : '';
      form.score = top?.percentage != null ? String(top.percentage) : '';
    }
    // login role lives on the user record
    form.role = emp.user?.role || 'employee';
    setEditForm(form);
    setEditing(true);
  };
  const cancelEdit = () => { setEditing(false); setEditForm({}); };

  // Only send what actually changed — avoids the employee-data lock 403 on
  // untouched locked fields and keeps the audit log meaningful.
  const buildPayload = useMemo(() => {
    const out: Record<string, any> = {};
    for (const k of EDITABLE_KEYS) {
      const v = editForm[k];
      if (v === undefined) continue;
      const orig = (emp as any)?.[k];
      if (DATE_KEYS.includes(k as any)) {
        const a = v ? new Date(v).toISOString().split('T')[0] : '';
        const b = orig ? new Date(orig).toISOString().split('T')[0] : '';
        if (a !== b) out[k] = v ? new Date(v).toISOString() : null;
        continue;
      }
      const na = v == null ? '' : String(v).trim();
      const nb = orig == null ? '' : String(orig).trim();
      if (na !== nb) out[k] = na === '' ? null : v;
    }
    const roleOrig = emp?.user?.role || 'employee';
    if (String(editForm.role || 'employee') !== String(roleOrig)) out.role = editForm.role || 'employee';
    return out;
  }, [editForm, emp]);

  const saveEdit = async () => {
    if (!emp || !editing) return;
    if (!String(editForm.firstName || '').trim() || !String(editForm.lastName || '').trim()) {
      toast('First name and last name cannot be empty', 'red');
      return;
    }
    const payload = buildPayload;
    if (Object.keys(payload).length === 0) { toast('No changes to save', 'blue'); setEditing(false); return; }
    setSaving(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/${emp.id}`), {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${data.error || res.statusText}`, 'red'); return; }
      toast(`Employee updated · ${Object.keys(payload).length} field${Object.keys(payload).length > 1 ? 's' : ''} saved`);
      setEditing(false);
      setEditForm({});
      fetchEmp(); // refresh
      setPoliciesTick((t) => t + 1); // BUG_373 — policies may have changed
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setSaving(false); }
  };

  // Route employee self-service edit to update-requests
  const handleEdit = () => {
    if (canEdit) { startEdit(); }
    else { router.push(`/my-profile/update-requests?mode=new`); }
  };

  const set = (k: string, v: any) => setEditForm(prev => ({ ...prev, [k]: v }));

  // ─── Masters-driven option lists + PIN auto-fill (WP-D) ───
  const withCurrent = (names: string[], current: string): string[] => {
    const list = names.filter(Boolean);
    if (current && !list.includes(current)) return [current, ...list];
    return list;
  };

  const empTypeOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [];
    const seen = new Set<string>();
    for (const n of employmentTypeNames) {
      const value = employeeTypeEnumFor(n);
      if (seen.has(value)) continue;
      seen.add(value);
      opts.push({ value, label: n });
    }
    // Editing never breaks — the record's current value stays selectable.
    const cur = String(editForm.employeeType || '');
    if (cur && !seen.has(cur)) opts.unshift({ value: cur, label: cur.replace(/_/g, ' ') });
    return opts;
  }, [employmentTypeNames, editForm.employeeType]);

  const currencyOptions = useMemo(() => {
    const codes = Array.from(new Set(currencyItems.map(currencyCodeFor).filter(Boolean)));
    const cur = String(editForm.salaryCurrency || '');
    if (codes.length) {
      if (cur && !codes.includes(cur)) codes.unshift(cur);
      return codes;
    }
    // Master still loading / empty → previous hardcoded list
    const fallback = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'];
    if (cur && !fallback.includes(cur)) fallback.unshift(cur);
    return fallback;
  }, [currencyItems, editForm.salaryCurrency]);

  // PIN auto-fill (Address block): on a 6-digit PIN call /api/geo/pincode and
  // fill city/state/country ONLY when the target field is empty or was
  // previously auto-filled — user-typed values are never overwritten silently
  // (they stay editable after a fill).
  const pinFilledRef = useRef<Set<string>>(new Set());
  const autoFillFromPin = useCallback(async (pin: string, keys: { city: string; state: string; country: string }) => {
    const digits = String(pin || '').replace(/\D/g, '').slice(0, 6);
    if (!/^\d{6}$/.test(digits)) return;
    try {
      const res = await fetch(apiUrl(`/api/geo/pincode?pin=${digits}`), { headers: getAuthHeaders() });
      const j = await res.json().catch(() => null);
      if (!j?.found) return; // not found — keep manual entry untouched
      setEditForm(prev => {
        const next = { ...prev };
        const mark = (k: string, v: unknown) => {
          if (v === undefined || v === null || String(v).trim() === '') return;
          const cur = prev[k];
          const curEmpty = cur === undefined || cur === null || String(cur).trim() === '';
          if (curEmpty || pinFilledRef.current.has(k)) {
            next[k] = String(v);
            pinFilledRef.current.add(k);
          }
        };
        if (j.city) mark(keys.city, j.city);
        if (j.state) mark(keys.state, j.state);
        if (j.country) mark(keys.country, j.country);
        return next;
      });
    } catch { /* lookup failed — manual entry stays */ }
  }, []);
  const CURRENT_PIN_KEYS = { city: 'currentCity', state: 'currentState', country: 'country' };
  const PERM_PIN_KEYS = { city: 'city', state: 'state', country: 'country' };
  const pinFillProps = (keys: { city: string; state: string; country: string }) => ({
    onBlur: (e: any) => { autoFillFromPin(e.target.value, keys); },
  });

  if (loading) {
    return (
      <div className="content-in" style={{ padding: '40px 0' }}>
        <div className="center muted" style={{ textAlign: 'center', padding: 60 }}>
          <div style={{ width: 36, height: 36, border: '3px solid #eef2f0', borderTopColor: '#16a34a', borderRadius: '50%', animation: 'spin 1s linear infinite', margin: '0 auto 12px' }} />
          Loading employee details…
        </div>
      </div>
    );
  }

  if (!emp) {
    return (
      <div className="content-in">
        <PageHeader icon="user" title="Employee Not Found" sub="The employee record could not be loaded." />
        <Card><div className="empty-st">Please go back to the employee list and try again.</div></Card>
      </div>
    );
  }

  const fullName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || 'Employee';
  const dept = emp.department?.name || emp.department || '—';
  const desig = emp.designation?.title || emp.designation || '—';
  const branch = emp.branch?.name || emp.branch || '—';
  const mgr = emp.reportingManager ? `${emp.reportingManager.firstName || ''} ${emp.reportingManager.lastName || ''}`.trim() : '—';
  const empStatus = emp.status === 'active' ? 'Active' : emp.status || 'Active';
  const role = emp.user?.role || 'employee';
  const photo = emp.avatar || null;

  const deptOpts = (deptObjs || []).map((d: any) => ({ id: d.id, label: d.name }));
  const desigOpts = (desigObjs || []).map((d: any) => ({ id: d.id, label: d.title }));
  const branchOpts = (branchObjs || []).map((b: any) => ({ id: b.id, label: b.name }));
  const mgrOpts = (allEmployees || []).map((e: any) => ({
    id: e.id,
    label: `${`${e.firstName || ''} ${e.lastName || ''}`.trim()}${e.employeeId ? ` · ${e.employeeId}` : ''}`,
  })).filter((o: any) => o.label.trim() && o.label !== ' ·');
  const changedCount = Object.keys(buildPayload).length;

  // BUG_475 — onboarding section JSON lookup (family / experience / bank)
  // for the Contact & Family and Documents tabs below.
  const profileSectionData = (key: string): Record<string, unknown> | null => {
    const sec = (emp.profileSections || []).find((x: { sectionKey?: string }) => x.sectionKey === key);
    const d: unknown = sec?.data;
    return d && typeof d === 'object' && !Array.isArray(d) ? d as Record<string, unknown> : null;
  };
  // BUG_475/476 — required-document slots are computed inside the Documents tab (same spec as the ESS dashboard).
  // BUG_370/438 — probation window + finalized outcome (payload built by the API)
  const probation = ((emp as any).probation || null) as Record<string, any> | null;
  // HRMS_BUG_580 — separation (Termination / Resignation) summary from the API; a separated employee reads Terminated / Resigned / Inactive
  const separation = ((emp as any).separation || null) as Record<string, any> | null;
  const SEPARATION_LABELS: Record<string, string> = { terminated: 'Terminated', resigned: 'Resigned', inactive: 'Inactive' };
  const empStatusKey = String(emp.status || '').toLowerCase();
  const empStatusLabel = SEPARATION_LABELS[empStatusKey] || empStatus;
  const empStatusTone = SEPARATION_LABELS[empStatusKey] ? 'gray' : 'green';

  return (
    <div className="content-in">
      {/* Profile header */}
      <div className="pf-head">
        <div className="pf-cover"><span className="chg" onClick={() => toast('Cover image is decorative', 'blue')}><Icon name="camera" size={12} />Change cover</span></div>
        <div className="pf-body">
          <ProfileAvatar
            name={fullName}
            photo={photo}
            canEdit={canEdit}
            uploading={photoBusy}
            onUpload={uploadPhoto}
            onRemove={removePhoto}
          />
          <div className="pf-id">
            <h1>{fullName}<Badge tone={empStatusTone}>{empStatusLabel}</Badge></h1>
            <p>{desig} · {dept}</p>
            <div className="pf-meta">
              <span className="mono" style={{ fontSize: 12 }}><Icon name="idcard" size={13} />{emp.employeeId || emp.id}</span>
              <span><Icon name="building" size={13} />{branch}</span>
              <span><Icon name="user" size={13} />Reports to <b>&nbsp;{mgr}</b></span>
              <span><Icon name="mail" size={13} />{emp.email || '—'}</span>
              <span><Icon name="phone" size={13} />{emp.phone || '—'}</span>
              <span><Icon name="shield" size={13} />Role: <b>&nbsp;{role}</b></span>
            </div>
          </div>
          <div className="pf-act">
            <Btn icon="download" onClick={() => toast('Profile exported as PDF')}>Download</Btn>
            <Btn icon="list" onClick={() => router.push(`/employees/edit-log?employeeId=${emp.id}`)}>Edit Log</Btn>
            {canEdit ? (
              <Btn variant="primary" icon="edit" onClick={() => editing ? saveEdit() : handleEdit()}>
                {editing ? (saving ? 'Saving…' : 'Save Changes') : 'Edit Employee'}
              </Btn>
            ) : (
              <Btn variant="primary" icon="edit" onClick={() => router.push('/my-profile/update-requests?mode=new')}>Request a change</Btn>
            )}
            {editing && <Btn onClick={cancelEdit}>Cancel</Btn>}
          </div>
        </div>
        <div className="pf-tabs">
          {PF_TABS.map(t => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>
          ))}
        </div>
      </div>

      {tab !== 'Overview' && !editing && (
        <div className="pf-legend">
          <span><span className="lk"><Icon name="lock" size={12} /></span>Managed by HR</span>
          <span><span className="sh"><Icon name="shield" size={12} /></span>Change needs HR approval</span>
          <span><span className="ok"><Icon name="edit" size={12} /></span>Edit opens the full employee editor</span>
        </div>
      )}

      {/* ─── Full editor: opens for the header Edit Employee button and every
           section Edit button — shows the ENTIRE employee record ─── */}
      {editing && (
        <Card className="edit-all-card" title="Edit Employee — All Details" sub={`Every field of ${fullName}'s record in one place · ${changedCount} change${changedCount === 1 ? '' : 's'} detected`}
          actions={<>
            <span className="muted xs">{changedCount ? `${changedCount} field${changedCount > 1 ? 's' : ''} changed` : 'No changes yet'}</span>
            <Btn onClick={cancelEdit}>Cancel</Btn>
            <Btn variant="primary" icon="check" disabled={saving || changedCount === 0} onClick={saveEdit}>{saving ? 'Saving…' : 'Save Changes'}</Btn>
          </>}>
          <div className="info-b" style={{ marginBottom: 14 }}><Icon name="info" size={15} />
            <div>Only the fields you change are written. Employee ID, official email and Company stay locked — they are set when the record is created.</div>
          </div>

          <Section title="Personal Details">
            <Grid cols={3}>
              <Field label="First Name"><Input value={editForm.firstName || ''} onChange={(e: any) => set('firstName', e.target.value)} /></Field>
              <Field label="Middle Name"><Input value={editForm.middleName || ''} onChange={(e: any) => set('middleName', e.target.value)} /></Field>
              <Field label="Last Name"><Input value={editForm.lastName || ''} onChange={(e: any) => set('lastName', e.target.value)} /></Field>
              <Field label="Date of Birth"><Input type="date" value={editForm.dateOfBirth || ''} onChange={(e: any) => set('dateOfBirth', e.target.value)} /></Field>
              <Field label="Gender"><Select options={['Female', 'Male', 'Non-binary', 'Prefer not to say']} value={editForm.gender || ''} onChange={(e: any) => set('gender', e.target.value)} /></Field>
              <Field label="Marital Status"><Select options={['Single', 'Married', 'Divorced', 'Widowed']} value={editForm.maritalStatus || ''} onChange={(e: any) => set('maritalStatus', e.target.value)} /></Field>
              <Field label="Nationality"><Input value={editForm.nationality || ''} onChange={(e: any) => set('nationality', e.target.value)} /></Field>
              {/* BUG_439 — Blood Group removed (Health data, no longer collected) */}
              <Field label="Physically Challenged"><Select options={['No', 'Yes']} value={editForm.physicallyChallenged || ''} onChange={(e: any) => set('physicallyChallenged', e.target.value)} /></Field>
              <Field label="Father's Name"><Input value={editForm.fatherName || ''} onChange={(e: any) => set('fatherName', e.target.value)} /></Field>
              <Field label="Mother's Name"><Input value={editForm.motherName || ''} onChange={(e: any) => set('motherName', e.target.value)} /></Field>
              <Field label="Spouse Name"><Input value={editForm.spouseName || ''} onChange={(e: any) => set('spouseName', e.target.value)} /></Field>
            </Grid>
          </Section>

          <Section title="Job & Employment" sub="Department, designation, branch and manager changes notify the employee">
            <Grid cols={3}>
              <Field label="Employee ID"><LockedInput value={emp.employeeId || ''} hint="System-generated · not editable" /></Field>
              <Field label="Official Email"><LockedInput value={emp.email || ''} hint="Set when the record was created" /></Field>
              <Field label="Employment Status"><Select options={['active', 'probation', 'notice_period', 'inactive']} value={editForm.status || ''} onChange={(e: any) => set('status', e.target.value)} /></Field>
              <Field label="Employee Status"><Select options={['confirmed', 'pending_joining', 'probation', 'extended_probation', 'notice_period', 'resigned', 'terminated', 'inactive']} value={editForm.employeeStatus || ''} onChange={(e: any) => set('employeeStatus', e.target.value)} /></Field>
              <Field label="Employment Type">
                {/* WP-D — employment_type master labels mapped back to the
                    employeeType enum (same label set employmentTypeLabel()
                    targets, inverted); the enum value is still what is saved. */}
                <div className="sel">
                  <select className="inp" value={editForm.employeeType || ''} onChange={(e: any) => set('employeeType', e.target.value)}>
                    {empTypeOptions.length ? empTypeOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>) : <option value="">Select…</option>}
                  </select>
                  <Icon name="down" size={14} />
                </div>
              </Field>
              <Field label="Date of Joining"><Input type="date" value={editForm.dateOfJoining || ''} onChange={(e: any) => set('dateOfJoining', e.target.value)} /></Field>
              <Field label="Department"><IdSelect value={editForm.departmentId} onChange={(v: string) => set('departmentId', v)} options={deptOpts} /></Field>
              <Field label="Designation"><IdSelect value={editForm.designationId} onChange={(v: string) => set('designationId', v)} options={desigOpts} /></Field>
              <Field label="Branch / Location"><IdSelect value={editForm.branchId} onChange={(v: string) => set('branchId', v)} options={branchOpts} /></Field>
              <Field label="Reporting Manager"><IdSelect value={editForm.reportingManagerId} onChange={(v: string) => set('reportingManagerId', v)} options={mgrOpts} placeholder="Select manager" /></Field>
              <Field label="Login Role">
                <div className="sel">
                  <select className="inp" value={editForm.role || 'employee'} onChange={(e: any) => set('role', e.target.value)}>
                    {(roles || []).map((r: any) => <option key={r.key} value={r.key}>{r.label}</option>)}
                    <option value="employee">Employee</option>
                  </select>
                  <Icon name="down" size={14} />
                </div>
              </Field>
              <Field label="Notice Period (days)"><Input type="number" value={editForm.noticePeriodDays ?? ''} onChange={(e: any) => set('noticePeriodDays', e.target.value)} /></Field>
              <Field label="Grade / Level"><Select options={withCurrent(gradeNames, String(editForm.grade || ''))} value={editForm.grade || ''} onChange={(e: any) => set('grade', e.target.value)} /></Field>
              <Field label="Skill Level"><Input value={editForm.skill || ''} onChange={(e: any) => set('skill', e.target.value)} /></Field>
              <Field label="Sub Department"><Select options={withCurrent(subDeptNames, String(editForm.subDept || ''))} value={editForm.subDept || ''} onChange={(e: any) => set('subDept', e.target.value)} /></Field>
              <Field label="Plant"><Select options={withCurrent(plantNames, String(editForm.plant || ''))} value={editForm.plant || ''} onChange={(e: any) => set('plant', e.target.value)} /></Field>
              <Field label="Posting At"><Input value={editForm.posting || ''} onChange={(e: any) => set('posting', e.target.value)} /></Field>
              <Field label="Cost Centre"><Select options={withCurrent(costCenterNames, String(editForm.costCenter || ''))} value={editForm.costCenter || ''} onChange={(e: any) => set('costCenter', e.target.value)} /></Field>
              <Field label="Salary (CTC)"><Input type="number" value={editForm.salary ?? ''} onChange={(e: any) => set('salary', e.target.value)} /></Field>
              <Field label="Salary Currency"><Select options={currencyOptions} value={editForm.salaryCurrency || ''} onChange={(e: any) => set('salaryCurrency', e.target.value)} /></Field>
            </Grid>
          </Section>

          <Section title="Contact & Address">
            <Grid cols={3}>
              <Field label="Personal Email"><Input value={editForm.personalEmail || ''} onChange={(e: any) => set('personalEmail', e.target.value)} /></Field>
              <Field label="Mobile Number"><Input value={editForm.phone || ''} onChange={(e: any) => set('phone', e.target.value)} /></Field>
              <Field label="Alternate Mobile"><Input value={editForm.alternatePhone || ''} onChange={(e: any) => set('alternatePhone', e.target.value)} /></Field>
              <Field label="Current Address" span={2}><Input value={editForm.currentAddress || ''} onChange={(e: any) => set('currentAddress', e.target.value)} /></Field>
              <Field label="City"><Input value={editForm.currentCity || ''} onChange={(e: any) => set('currentCity', e.target.value)} /></Field>
              <Field label="State"><Input value={editForm.currentState || ''} onChange={(e: any) => set('currentState', e.target.value)} /></Field>
              <Field label="PIN Code" hint="6 digits — city/state auto-fill from PIN">
                {/* WP-D — /api/geo/pincode auto-fill on 6 digits / blur; only
                    fills empty or previously auto-filled fields. */}
                <Input
                  value={editForm.currentZipCode || ''}
                  onChange={(e: any) => { set('currentZipCode', e.target.value); if (/^\d{6}$/.test(e.target.value)) autoFillFromPin(e.target.value, CURRENT_PIN_KEYS); }}
                  {...pinFillProps(CURRENT_PIN_KEYS)}
                />
              </Field>
              <Field label="Permanent Address" span={2}><Input value={editForm.address || ''} onChange={(e: any) => set('address', e.target.value)} /></Field>
              <Field label="Permanent City"><Input value={editForm.city || ''} onChange={(e: any) => set('city', e.target.value)} /></Field>
              <Field label="Permanent State"><Input value={editForm.state || ''} onChange={(e: any) => set('state', e.target.value)} /></Field>
              <Field label="Permanent PIN Code" hint="6 digits — city/state auto-fill from PIN">
                <Input
                  value={editForm.zipCode || ''}
                  onChange={(e: any) => { set('zipCode', e.target.value); if (/^\d{6}$/.test(e.target.value)) autoFillFromPin(e.target.value, PERM_PIN_KEYS); }}
                  {...pinFillProps(PERM_PIN_KEYS)}
                />
              </Field>
              <Field label="Country"><Input value={editForm.country || ''} onChange={(e: any) => set('country', e.target.value)} /></Field>
              <Field label="Emergency Contact Name"><Input value={editForm.emergencyContactName || ''} onChange={(e: any) => set('emergencyContactName', e.target.value)} /></Field>
              <Field label="Emergency Contact Phone"><Input value={editForm.emergencyContactPhone || ''} onChange={(e: any) => set('emergencyContactPhone', e.target.value)} /></Field>
              <Field label="Emergency Contact Relation"><Input value={editForm.emergencyContactRelation || ''} onChange={(e: any) => set('emergencyContactRelation', e.target.value)} /></Field>
            </Grid>
          </Section>

          {/* BUG_439 — UPI ID / UAN / ESI / PF Nominee / Tax Regime removed (Statutory is gone) */}
          <Section title="Bank & Identification">
            <Grid cols={3}>
              <Field label="Account Holder Name"><Input value={editForm.accountHolderName || ''} onChange={(e: any) => set('accountHolderName', e.target.value)} /></Field>
              <Field label="Bank Name">
                {/* WP-D — bank master dropdown; keeps the current value and
                    falls back to the free-text input while the master loads. */}
                {bankNames.length ? (
                  <div className="sel">
                    <select className="inp" value={editForm.bankName || ''} onChange={(e: any) => set('bankName', e.target.value)}>
                      <option value="">Select bank</option>
                      {withCurrent(bankNames, String(editForm.bankName || '')).map(b => <option key={b} value={b}>{b}</option>)}
                    </select>
                    <Icon name="down" size={14} />
                  </div>
                ) : (
                  <Input value={editForm.bankName || ''} onChange={(e: any) => set('bankName', e.target.value)} />
                )}
              </Field>
              <Field label="Account Type"><Select options={['Savings', 'Salary', 'Current']} value={editForm.accountType || ''} onChange={(e: any) => set('accountType', e.target.value)} /></Field>
              <Field label="Account Number"><Input value={editForm.bankAccountNo || ''} onChange={(e: any) => set('bankAccountNo', e.target.value)} /></Field>
              <Field label="IFSC Code"><Input value={editForm.bankIfscCode || ''} onChange={(e: any) => set('bankIfscCode', e.target.value.toUpperCase())} /></Field>
              <Field label="PAN Number"><Input value={editForm.panNumber || ''} onChange={(e: any) => set('panNumber', e.target.value.toUpperCase())} /></Field>
              <Field label="Aadhaar Number"><Input value={editForm.aadhaarNumber || ''} onChange={(e: any) => set('aadhaarNumber', e.target.value)} /></Field>
              <Field label="Tax ID"><Input value={editForm.taxId || ''} onChange={(e: any) => set('taxId', e.target.value)} /></Field>
            </Grid>
          </Section>

          <Section title="Experience & Education">
            <Grid cols={3}>
              <Field label="Previous Company"><Input value={editForm.previousCompany || ''} onChange={(e: any) => set('previousCompany', e.target.value)} /></Field>
              <Field label="Previous Designation"><Input value={editForm.previousDesignation || ''} onChange={(e: any) => set('previousDesignation', e.target.value)} /></Field>
              <Field label="Previous Employment Period"><Input value={editForm.previousEmploymentPeriod || ''} onChange={(e: any) => set('previousEmploymentPeriod', e.target.value)} placeholder="e.g. 2019 – 2023" /></Field>
              <Field label="Total Experience (yrs)"><Input value={editForm.totalExperience || ''} onChange={(e: any) => set('totalExperience', e.target.value)} /></Field>
              <Field label="Highest Qualification"><Input value={editForm.highestQualification || ''} onChange={(e: any) => set('highestQualification', e.target.value)} /></Field>
              <Field label="Specialization"><Input value={editForm.specialization || ''} onChange={(e: any) => set('specialization', e.target.value)} /></Field>
              <Field label="Institute / University"><Input value={editForm.institute || ''} onChange={(e: any) => set('institute', e.target.value)} /></Field>
              <Field label="Year of Passing"><Input value={editForm.yearOfPassing || ''} onChange={(e: any) => set('yearOfPassing', e.target.value)} /></Field>
              <Field label="Score (% / CGPA)"><Input value={editForm.score || ''} onChange={(e: any) => set('score', e.target.value)} /></Field>
            </Grid>
          </Section>

          <div className="ffoot">
            <span className="muted xs">Direct edit by {canEdit ? 'admin/HR' : 'self-service'} · {changedCount ? `${changedCount} field${changedCount > 1 ? 's' : ''} will be saved` : 'no changes detected'}</span>
            <div className="row g8">
              <Btn onClick={cancelEdit}>Cancel</Btn>
              <Btn variant="primary" icon="check" disabled={saving || changedCount === 0} onClick={saveEdit}>{saving ? 'Saving…' : 'Save Changes'}</Btn>
            </div>
          </div>
        </Card>
      )}

      {/* ─── Overview tab ─── */}
      {tab === 'Overview' && (
        <div className="pf-ov">
          <Card title="About" sub="Employee summary">
            <div className="kv c2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 24px' }}>
              {/* BUG_453 — every field HR entered in Add Employee shows here */}
              <div><dt>Employee ID</dt><dd className="mono">{emp.employeeId || '—'}</dd></div>
              <div><dt>Status</dt><dd><Badge tone={empStatusTone}>{empStatusLabel}</Badge></dd></div>
              <div><dt>Salutation</dt><dd>{emp.salutation || '—'}</dd></div>
              <div><dt>Employment Type</dt><dd>{emp.employeeType ? String(emp.employeeType).replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()) : '—'}</dd></div>
              <div><dt>Employment Status</dt><dd>{emp.employeeStatus || '—'}</dd></div>
              <div><dt>Department</dt><dd>{dept}</dd></div>
              <div><dt>Designation</dt><dd>{desig}</dd></div>
              <div><dt>Grade / Level</dt><dd>{emp.grade || '—'}</dd></div>
              {/* BUG_453 — Add-Employee fields HR entered */}
              <div><dt>Skill</dt><dd>{emp.skill || '—'}</dd></div>
              <div><dt>Employee Sub Type</dt><dd>{emp.employeeSubType || emp.subType || '—'}</dd></div>
              <div><dt>Company / Legal Entity</dt><dd>{(emp as any).company?.name || (emp as any).companyMappings?.[0]?.company?.name || (emp as any).companyName || '—'}</dd></div>
              <div><dt>Sub Department</dt><dd>{emp.subDept || '—'}</dd></div>
              <div><dt>Work Mode</dt><dd>{emp.workMode ? String(emp.workMode).charAt(0).toUpperCase() + String(emp.workMode).slice(1) : '—'}</dd></div>
              <div><dt>Plant / Posting</dt><dd>{[emp.plant, emp.posting].filter(Boolean).join(' · ') || '—'}</dd></div>
              <div><dt>Cost Centre</dt><dd>{emp.costCenter || '—'}</dd></div>
              <div><dt>Shift</dt><dd>{emp.shift || '—'}</dd></div>
              <div><dt>Notice Period (days)</dt><dd>{emp.noticePeriodDays ?? '—'}</dd></div>
              <div><dt>Branch</dt><dd>{branch}</dd></div>
              <div><dt>Reporting Manager</dt><dd>{mgr}</dd></div>
              <div><dt>Date of Joining</dt><dd>{fmtDate(emp.dateOfJoining)}</dd></div>
              <div><dt>Login Role</dt><dd><Badge tone="blue">{role}</Badge></dd></div>
              <div><dt>Work Email</dt><dd>{emp.email || '—'}</dd></div>
              <div><dt>Personal Email</dt><dd>{emp.personalEmail || '—'}</dd></div>
              <div><dt>Phone</dt><dd>{emp.phone || '—'}</dd></div>
              <div><dt>Date of Birth</dt><dd>{fmtDate(emp.dateOfBirth)}</dd></div>
            </div>
          </Card>
          {/* HRMS_BUG_580 — separation date + reason once a Termination / Resignation is approved */}
          {separation && (
            <Card title="Separation" sub={`${separation.typeLabel} request ${separation.requestNo || ''} · ${separation.effective ? 'effective' : 'scheduled'}`.trim()}>
              <div className="kv c2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 24px' }}>
                <div><dt>Separation type</dt><dd>{separation.typeLabel}{separation.terminationType ? ` — ${separation.terminationType}` : ''}</dd></div>
                <div><dt>Request</dt><dd className="mono">{separation.requestNo || '—'} · {String(separation.requestStatus || '').replace(/_/g, ' ')}</dd></div>
                <div><dt>Separation date</dt><dd>{fmtDate(separation.separationDate)}{separation.effective ? ' · effective' : ' · scheduled'}</dd></div>
                {/* termination: remove Last Working Day field + revoke flow — terminations now carry ONE date, so the
                    last working day row is shown only when a record has a distinct one (resignations / legacy rows) */}
                {fmtDate(separation.lastWorkingDate) !== fmtDate(separation.separationDate) && (
                  <div><dt>Last working day</dt><dd>{fmtDate(separation.lastWorkingDate)}</dd></div>
                )}
                <div><dt>Reason category</dt><dd>{separation.reasonCategory || '—'}</dd></div>
                <div><dt>Approved on</dt><dd>{fmtDate(separation.approvedAt)}</dd></div>
                <div style={{ gridColumn: '1 / -1' }}><dt>Reason</dt><dd>{separation.detailedReason || '—'}</dd></div>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* ─── Personal tab (BUG_438 — same blocks as My Profile: Basic, Additional, Identity; BUG_439 — no Blood Group) ─── */}
      {tab === 'Personal' && (
        <>
        <PS icon="user" title="Basic Details" cols={2}
          onEdit={handleEdit} locked={!canEdit}
          fields={[
            ['Salutation', emp.salutation || '—'],
            ['First Name', emp.firstName || '—', canEdit ? undefined : 'lock'],
            ['Middle Name', emp.middleName || '—'],
            ['Last Name', emp.lastName || '—', canEdit ? undefined : 'lock'],
            ['Date of Birth', fmtDate(emp.dateOfBirth), 'hr'],
            ['Gender', emp.gender || '—'],
            ['Marital Status', emp.maritalStatus || '—', 'hr'],
            ['Nationality', emp.nationality || '—', 'hr'],
            ['Religion', emp.religion || '—'],
            // BUG_439 — Blood Group is Health data; Health was removed from onboarding
            ['Physically Challenged', emp.physicallyChallenged || 'No'],
          ]}
        />
        <PS icon="users" title="Additional Details" cols={2}
          onEdit={handleEdit} locked={!canEdit}
          sub="From Add Employee / Edit Employee and the onboarding Personal section"
          fields={[
            ['Father / Husband Name', emp.fatherName || '—'],
            ['Mother\'s Name', emp.motherName || '—'],
            ['Spouse Name', emp.spouseName || '—'],
            ['No. of Children', emp.childrenCount ?? '—'],
            ['Languages Known', emp.languagesKnown || '—'],
            ['Hobbies', emp.hobbies || '—'],
          ]}
        />
        <PS icon="idcard" title="Identity" cols={2}
          onEdit={handleEdit} locked={!canEdit}
          sub="Masked — use the eye icon to reveal"
          fields={[
            ['Aadhaar Number', emp.aadhaarNumber || '—', 'hr', { mask: emp.aadhaarNumber ? 'XXXX XXXX ' + String(emp.aadhaarNumber).slice(-4) : undefined, mono: true }],
            ['PAN Number', emp.panNumber || '—', 'hr', { mono: true }],
            ['Passport Number', emp.passportNumber || '—', 'hr', { mono: true }],
            ['Tax ID', emp.taxId || '—'],
          ]}
        />
        </>
      )}

      {/* ─── Job & Employment tab (BUG_438 — identical blocks to My Profile) ─── */}
      {tab === 'Job & Employment' && (
        <>
        <PS icon="briefcase" title="Employment Details" cols={2}
          onEdit={handleEdit} locked={!canEdit}
          fields={[
            ['Employee ID', emp.employeeId || '—', 'lock', { mono: true }],
            ['Date of Joining', fmtDate(emp.dateOfJoining), 'lock'],
            ['Company / Legal Entity', (emp as any).company?.name || (emp as any).companyMappings?.[0]?.company?.name || '—', 'lock'],
            ['Department', dept, 'hr'],
            ['Sub Department', emp.subDept || '—', 'hr'],
            ['Designation', desig, 'hr'],
            ['Employment Type', emp.employeeType ? String(emp.employeeType).replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()) : '—', 'hr'],
            ['Employment Status', prettyKey(emp.employeeStatus || emp.status || 'active'), 'hr'],
            ['Work Mode', emp.workMode ? String(emp.workMode).charAt(0).toUpperCase() + String(emp.workMode).slice(1) : '—', 'hr'],
            ['Branch / Location', branch, 'hr'],
            ['Plant', emp.plant || '—', 'hr'],
            ['Posting At', emp.posting || '—', 'hr'],
            ['Reporting Manager', mgr, 'hr'],
            ['Employee Sub Type', emp.employeeSubType || emp.subType || '—', 'hr'],
            ['Grade / Level', emp.grade || emp.level || '—'],
            ['Skill Level', emp.skill || '—'],
            ['Cost Centre', emp.costCenter || '—'],
            ['Shift', emp.shift || '—'],
            ['Notice Period (days)', emp.noticePeriodDays ?? '—'],
            ['Login Role', role, 'hr'],
            ['Is Management', emp.isManagement ? 'Yes' : 'No'],
          ]}
        />
        {/* BUG_370/438 — tenure / probation window + finalized outcome + reporting & approver info, as on My Profile */}
        <div className="pf-2">
          <PS icon="clock" title="Tenure, Probation & Contract" locked cols={1} sub="Derived from the Date of Joining, the probation review HR opened and the employment type on record"
            fields={[
              ['Tenure', tenureFrom(emp.dateOfJoining), 'lock'],
              ['Probation', String(emp.employeeStatus || '').toLowerCase() === 'probation' ? 'In probation' : empStatusLabel(emp.employeeStatus), 'lock'],
              ['Probation period', probation?.probationPeriod ? `${probation.probationPeriod} month${Number(probation.probationPeriod) !== 1 ? 's' : ''}${Number(probation?.extensionPeriod) ? ` + ${probation.extensionPeriod} month${Number(probation.extensionPeriod) !== 1 ? 's' : ''} extension` : ''}` : '—', 'lock'],
              ['Probation start date', probation && !probation.outcome ? fmtDate(probation.probationStart || emp.dateOfJoining) : '—', 'lock'],
              ['Probation end / confirmation date', probation && !probation.outcome ? fmtDate(probation.probationEnd || probation.plannedConfirmationDate) : '—', 'lock'],
              ['Contract type', prettyKey(emp.employeeType), 'lock'],
              ['Source of hire', emp.sourceOfHire || '—', 'lock'],
            ]}
          >
            {probation?.outcome && (
              <div style={{ marginTop: 10, border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'grid', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <b style={{ fontSize: 13 }}>Probation outcome</b>
                  <Badge tone={String(probation.outcome) === 'extend' ? 'purple' : ['rejected', 'terminate', 'terminated'].includes(String(probation.outcome)) ? 'red' : 'green'}>
                    {String(probation.outcome) === 'extend' ? 'Extended' : ['rejected', 'terminate', 'terminated'].includes(String(probation.outcome)) ? 'Terminated' : 'Confirmed'}
                  </Badge>
                </div>
                <div className="muted xs">
                  {probation.effectiveDate ? <>Effective {fmtDate(probation.effectiveDate)}</> : null}
                  {probation.confirmedOn ? <> · Confirmed on {fmtDate(probation.confirmedOn)}</> : null}
                  {probation.probationPeriod ? <> · Period {probation.probationPeriod} month{Number(probation.probationPeriod) !== 1 ? 's' : ''}</> : null}
                  {probation.probationEnd ? <> · Ended {fmtDate(probation.probationEnd)}</> : null}
                </div>
                {Array.isArray(probation.ratings) && probation.ratings.length > 0 && (
                  <div style={{ display: 'grid', gap: 4 }}>
                    {probation.ratings.map((r: { criterion: string; score: number }, i: number) => (
                      <div key={`${r.criterion}-${i}`} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                        <span>{r.criterion}</span>
                        <b>{r.score}/5</b>
                      </div>
                    ))}
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, borderTop: '1px solid var(--bd2)', paddingTop: 4 }}>
                      <span className="muted">Average</span>
                      <b>{probation.averageScore || '—'}/5</b>
                    </div>
                  </div>
                )}
                {probation.strengths ? <div style={{ fontSize: 12.5 }}><b>Strengths: </b><span className="muted">{String(probation.strengths)}</span></div> : null}
                {probation.improvements ? <div style={{ fontSize: 12.5 }}><b>Areas of improvement: </b><span className="muted">{String(probation.improvements)}</span></div> : null}
              </div>
            )}
          </PS>
          <PS icon="shield" title="Reporting & Approvers" locked cols={1} sub="Set by HR — drives approvals and escalation">
            {(!(emp.dottedManagers || []).length && !(emp.approvers || []).length && !(emp.directReports || []).length) ? (
              <div className="info-b"><Icon name="info" size={15} /><div>No reporting manager or approver chain assigned yet — requests currently go straight to HR.</div></div>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {/* BUG_372 — the solid-line manager first, exactly like My Profile */}
                <div style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <b style={{ fontSize: 13 }}>{mgr}</b>
                    <div className="muted xs">Reporting manager · {[emp.reportingManager?.designation?.title, emp.reportingManager?.employeeId].filter(Boolean).join(' · ') || 'direct manager on record'}</div>
                  </div>
                  <Badge tone="green">Primary approver</Badge>
                </div>
                {(emp.dottedManagers || []).map((d: { name?: string; managerType?: string; notes?: string }, i: number) => (
                  <div key={`dm-${i}`} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px' }}>
                    <b style={{ fontSize: 13 }}>{d.name || '—'}</b>
                    <div className="muted xs">{d.managerType === 'dotted' ? 'Dotted-line / functional manager' : (d.managerType || 'Manager')}{d.notes ? ` · ${d.notes}` : ''}</div>
                  </div>
                ))}
                {(emp.approvers || []).map((a: { approverName?: string; approverType?: string; approverLabel?: string; resolvedName?: string | null }, i: number) => (
                  <div key={`ap-${i}`} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <b style={{ fontSize: 13 }}>Approval tier {i + 1} · {a.approverLabel || String(a.approverType || '').replace(/_/g, ' ')}</b>
                    <div className="muted xs">{a.resolvedName || a.approverName || '—'}</div>
                  </div>
                ))}
                {(emp.directReports || []).length > 0 && (
                  <div className="muted xs"><b>Direct reports:</b> {(emp.directReports || []).map((r: { name?: string; firstName?: string; lastName?: string }) => r.name || `${r.firstName || ''} ${r.lastName || ''}`.trim()).filter(Boolean).join(', ')}</div>
                )}
              </div>
            )}
          </PS>
        </div>
        {/* BUG_370/438 — company mapping (EmployeeCompanyMapping rows), as on My Profile */}
        <PS icon="building" title="Company Mapping" locked sub="Companies / business units this employee is mapped to">
          {(emp.companyMappings && emp.companyMappings.length > 0) ? (
            <div style={{ display: 'grid', gap: 8 }}>
              {(emp.companyMappings as any[]).map((m: any) => (
                <div key={m.id} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <b style={{ fontSize: 13 }}>{m.company?.name || '—'}</b>
                    <div className="muted xs">{[m.designation?.title, m.department?.name, m.branch?.name, m.employeeCode].filter(Boolean).join(' · ') || '—'}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {m.isPrimary && <Badge tone="green">Primary</Badge>}
                    <Badge tone="blue">{m.status || 'active'}</Badge>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="info-b"><Icon name="info" size={15} /><div>No additional company mappings on record.</div></div>
          )}
        </PS>
        </>
      )}

      {/* ─── Emergency tab (BUG_438 — section JSON contacts + Employee columns) ─── */}
      {tab === 'Emergency' && (() => {
        const sec = (emp.profileSections || []).find((x: { sectionKey?: string }) => x.sectionKey === 'emergency')?.data || {};
        const contacts: any[] = Array.isArray(sec.contacts) && sec.contacts.length
          ? sec.contacts
          : (emp.emergencyContactName || emp.emergencyContactPhone
              ? [{ name: emp.emergencyContactName, relationship: emp.emergencyContactRelation, phone: emp.emergencyContactPhone }]
              : []);
        return (
          <PS icon="phone" title="Emergency Contacts" locked={!canEdit} onEdit={handleEdit} cols={1} sub="From the onboarding Emergency section and the employee record">
            {contacts.length === 0 ? (
              <div className="info-b"><Icon name="info" size={15} /><div>No emergency contacts recorded.</div></div>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {contacts.map((c: any, i: number) => (
                  <div key={i} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div>
                      <b style={{ fontSize: 13 }}>{c.name || '—'}</b>
                      <div className="muted xs">{[c.relationship, c.altPhone ? `Alt ${c.altPhone}` : ''].filter(Boolean).join(' · ') || '—'}</div>
                    </div>
                    <span className="mono xs">{c.phone || '—'}</span>
                    {i === 0 && <Badge tone="green">Primary</Badge>}
                  </div>
                ))}
              </div>
            )}
          </PS>
        );
      })()}

      {/* ─── Overseas tab (BUG_438 — optional section JSON + passport columns) ─── */}
      {tab === 'Overseas' && (() => {
        const sec = (emp.profileSections || []).find((x: { sectionKey?: string }) => x.sectionKey === 'overseas')?.data || {};
        const passportNumber = emp.passportNumber || sec.passportNumber || '—';
        const validUntil = sec.passportValidUntil || emp.passportExpiry;
        // BUG_475 — the Employee columns (passportNumber / passportExpiry) and
        // the section JSON are merged; either source proving a passport means
        // the detail fields render.
        const holds = (sec.holdsPassport === 'Yes') || !!emp.passportNumber || !!sec.passportNumber || !!emp.passportExpiry;
        return (
          <PS icon="globe" title="Overseas Details" locked={!canEdit} onEdit={handleEdit} sub="Optional — passport, visa and work permit">
            {holds ? (
              <dl className="fv-grid" style={{ gridTemplateColumns: 'repeat(2,minmax(0,1fr))', margin: 0 }}>
                <FV label="Passport Number" value={passportNumber} mono />
                <FV label="Valid Until" value={validUntil ? fmtDate(validUntil) : '—'} />
                <FV label="Visa / Work Permit Type" value={sec.visaType || '—'} />
                <FV label="Work Permit Details" value={sec.workPermitDetails || '—'} span />
              </dl>
            ) : (
              <div className="info-b"><Icon name="info" size={15} /><div>No overseas details on record. This section is optional.</div></div>
            )}
          </PS>
        );
      })()}

      {/* ─── Policies & Assignments tab (BUG_438/373 — same rows as My Profile: rule ids + scope-resolved attendance + mapped documents) ─── */}
      {tab === 'Policies & Assignments' && (() => {
        const pol = (emp.policies || {}) as { leave?: { id: string; name: string; kind?: string }[]; attendance?: { name: string; kind?: string } | null; travel?: { name: string } | null; salaryStructure?: { name: string } | null };
        const leaveNames: string[] = (Array.isArray(pol.leave) ? pol.leave : []).map((p) => p?.name).filter(Boolean);
        const docLeave = policiesApi?.mapped?.leavePolicy?.title || null;
        if (docLeave && !leaveNames.includes(docLeave)) leaveNames.push(docLeave);
        try {
          const raw = policiesApi?.employee?.leavePolicyIds;
          const ids: string[] = typeof raw === 'string' ? JSON.parse(raw) : Array.isArray(raw) ? raw : [];
          for (const id of ids) {
            const opt = (policiesApi?.options?.leavePolicies || []).find((p) => p.id === id);
            const nm = opt?.title || opt?.name;
            if (nm && !leaveNames.includes(nm)) leaveNames.push(nm);
          }
        } catch { /* not JSON */ }
        const resolvedAttendance = policiesApi?.attendanceRules?.resolved?.name || null;
        const attendanceRule = pol.attendance?.name || resolvedAttendance || policiesApi?.mapped?.attendancePolicy?.title || null;
        const attendanceSub = pol.attendance?.kind
          || (resolvedAttendance ? (policiesApi?.attendanceRules?.source ? `Resolved from attendance policy scope (${String(policiesApi.attendanceRules.source).replace(/_/g, ' ')})` : 'Resolved from attendance policy scope') : null)
          || (policiesApi?.mapped?.attendancePolicy ? 'Assigned by HR' : null);
        const travel = pol.travel?.name || policiesApi?.mapped?.travelPolicy?.title || null;
        const salary = pol.salaryStructure?.name || policiesApi?.mapped?.salaryStructure?.name || null;
        const rows: [string, string, string][] = [
          ['Leave Policy', leaveNames.length ? leaveNames.join(', ') : '—', leaveNames.length ? 'Assigned by HR' : 'No policy assigned'],
          ['Attendance / Shift Policy', attendanceRule || '—', attendanceSub || 'No policy assigned'],
          ['Travel Policy', travel || '—', travel ? 'Assigned by HR' : 'No policy assigned'],
          ['Salary Structure', salary || '—', salary ? 'Assigned by HR' : 'No structure assigned'],
          ['Shift', emp.shift || '—', 'From the employee record'],
        ];
        return (
          <PS icon="file" title="Policies & Assignments" locked sub="Assigned by HR — read-only">
            <dl className="fv-grid" style={{ gridTemplateColumns: 'repeat(2,minmax(0,1fr))', margin: 0 }}>
              {rows.map(([l, v, sub]) => <FV key={l} label={l} value={v} kind="lock" sub={sub} />)}
            </dl>
          </PS>
        );
      })()}

      {/* ─── Contact & Address tab (BUG_438 — same rows as My Profile) ─── */}
      {tab === 'Contact & Address' && (
        <>
          <PS icon="phone" title="Contact" cols={2}
            onEdit={handleEdit} locked={!canEdit}
            fields={[
              ['Official Email', emp.email || '—', 'lock'],
              ['Personal Email', emp.personalEmail || '—'],
              ['Mobile Number', emp.phone || '—'],
              ['Alternate Mobile', emp.alternatePhone || '—'],
              ['Work Phone', emp.workPhone || '—'],
              ['LinkedIn', emp.linkedinUrl || '—'],
            ]}
          />
          <PS icon="building" title="Address" cols={2}
            onEdit={handleEdit} locked={!canEdit}
            sub="Current address is written back from the onboarding Address section when it differs from the permanent one"
            fields={[
              // BUG_475 — Permanent (emp.address, written back from the
              // onboarding Address section) and Current (emp.currentAddress)
              // are separate rows; the old view merged current||permanent so
              // the permanent address was invisible whenever a current one
              // existed.
              ['Permanent Address', emp.address || '—', null, { span: true }],
              ['Permanent City', emp.city || '—'],
              ['Permanent State', emp.state || '—'],
              ['Permanent PIN Code', emp.zipCode || '—'],
              ['Current Address', emp.currentAddress || (emp.address ? 'Same as permanent address' : '—'), null, { span: true }],
              ['Current City', emp.currentCity || '—'],
              ['Current State', emp.currentState || '—'],
              ['Current PIN Code', emp.currentZipCode || '—'],
              ['Country', emp.country || 'India'],
            ]}
          />
        </>
      )}

      {/* ─── Family & Dependents tab (BUG_438/475 — every dependant, never a placeholder row) ─── */}
      {tab === 'Family & Dependents' && (
          <PS icon="users" title="Family & Dependents" locked={!canEdit}
            sub="Dependent rows HR added or written back from onboarding, plus the onboarding Family section">
            {(() => {
              const depRows: Array<{ name: string; relation: string; gender: string; dob: string; occupation: string; illness: string | null; source: string }> = [];
              const seen = new Set<string>();
              const pushDep = (d: DependentLike, source: string) => {
                const nm = String(d?.name ?? '').trim();
                if (!nm) return;
                const key = `${nm}|${String(d.relation ?? d.relationship ?? '').trim()}`.toLowerCase();
                if (seen.has(key)) return;
                seen.add(key);
                const dobRaw = d.dateOfBirth ?? d.dob;
                depRows.push({
                  name: nm,
                  relation: String(d.relation ?? d.relationship ?? '').trim() || '—',
                  gender: String(d.gender ?? '').trim() || '—',
                  dob: dobRaw ? fmtDate(dobRaw as string) : '—',
                  occupation: String(d.occupation ?? '').trim() || '—',
                  illness: String((d as Record<string, unknown>)?.illness ?? '').trim() || null,
                  source,
                });
              };
              // BUG_475 — BOTH sources: the Dependent table first (write-back keeps it in
              // sync), then the section JSON for rows the table has not synced yet.
              if (Array.isArray(emp.dependents)) {
                (emp.dependents as unknown as DependentLike[]).forEach((d) => pushDep(d, 'record'));
              }
              const fam = profileSectionData('family');
              const deps = fam && Array.isArray(fam.dependents) ? fam.dependents : [];
              (deps as DependentLike[]).forEach((d) => pushDep(d, 'onboarding'));
              if (depRows.length === 0) {
                return (
                  <div className="info-b" style={{ marginTop: 8 }}><Icon name="info" size={15} /><div>No dependents added. Anything recorded in the onboarding Family section or by HR appears here.</div></div>
                );
              }
              return (
                <div style={{ display: 'grid', gap: 8 }}>
                  {depRows.map((d, i) => (
                    <div key={i} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <div>
                        <b style={{ fontSize: 13 }}>{d.name}</b>
                        <div className="muted xs">{[d.relation !== '—' ? d.relation : null, d.gender !== '—' ? d.gender : null, d.occupation !== '—' ? d.occupation : null].filter(Boolean).join(' · ') || '—'}</div>
                        {d.illness ? <div className="muted xs">Major illness: {d.illness}</div> : null}
                      </div>
                      <div className="xs" style={{ textAlign: 'right' }}>
                        <div>DOB {d.dob}</div>
                        <div className="muted xs">{d.source === 'onboarding' ? 'From onboarding' : 'On record'}</div>
                      </div>
                    </div>
                  ))}
                </div>
              );
            })()}
          </PS>
      )}

      {/* ─── Bank tab (BUG_438 — same rows as My Profile; BUG_439/376 — no Statutory, no UPI ID) ─── */}
      {tab === 'Bank' && (
        <>
          <PS icon="briefcase" title="Salary Account" cols={2}
            onEdit={handleEdit} locked={!canEdit}
            sub="Account number is masked — use the eye icon to reveal"
            fields={[
              ['Account Holder Name', emp.accountHolderName || emp.bankAccountHolderName || '—', 'hr'],
              ['Bank Name', emp.bankName || '—', 'hr'],
              ['Account Type', emp.accountType || emp.bankAccountType || '—', 'hr'],
              ['Account Number', emp.bankAccountNo || '—', 'hr', { mask: emp.bankAccountNo ? 'XXXX XXXX ' + String(emp.bankAccountNo).slice(-4) : undefined, mono: true }],
              ['IFSC Code', emp.bankIfscCode || '—', 'hr', { mono: true }],
            ]}
          />
        </>
      )}

      {/* ─── Education tab (BUG_438 — qualification rows + onboarding section, as My Profile) ─── */}
      {tab === 'Education' && (
        <>
          <PS icon="list" title="Highest Qualification (summary)" cols={2}
            onEdit={handleEdit} locked={!canEdit}
            fields={[
              ['Highest Qualification', emp.highestQualification || '—'],
              ['Specialization', emp.specialization || '—'],
              ['Institute / University', emp.institute || '—'],
              ['Year of Passing', emp.yearOfPassing || '—'],
              ['Score (% / CGPA)', emp.score || '—'],
            ]}
          />
          {(() => {
            const rows: any[] = [];
            const seen = new Set<string>();
            (Array.isArray(emp.qualifications) ? emp.qualifications as any[] : []).forEach((q) => {
              const key = `${q?.degree}|${q?.institution}|${q?.year ?? ''}`.toLowerCase();
              if (seen.has(key)) return;
              seen.add(key);
              rows.push({ degree: q?.degree, subject: q?.certificate || '', institute: q?.institution || '', year: q?.year != null ? String(q.year) : '', percentage: q?.percentage != null ? String(q.percentage) : '', source: 'record' });
            });
            const exp = profileSectionData('experience');
            (Array.isArray(exp?.education) ? exp!.education as any[] : []).filter((q) => String(q?.degree ?? '').trim() !== '').forEach((q) => {
              const key = `${q.degree}|${q.institute || q.institution || ''}|${q.passYear || ''}`.toLowerCase();
              if (seen.has(key)) return;
              seen.add(key);
              rows.push({ degree: q.degree, subject: q.subject || '', institute: q.institute || q.university || q.institution || '', year: q.passYear || '', percentage: q.percentage ? `${q.percentage}%` : '', division: q.division || '', month: q.passMonth || '', source: 'onboarding' });
            });
            if (rows.length === 0) {
              return <div className="info-b" style={{ marginTop: 8 }}><Icon name="info" size={15} /><div>No qualifications recorded.</div></div>;
            }
            return (
              <PS icon="idcard" title="Education History" locked={!canEdit} sub="Qualification rows and the onboarding Education entries">
                <div style={{ display: 'grid', gap: 8 }}>
                  {rows.map((q, i) => (
                    <div key={i} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <div>
                        <b style={{ fontSize: 13 }}>{q.degree || '—'}{q.subject ? ` — ${q.subject}` : ''}</b>
                        <div className="muted xs">{q.institute || '—'}{q.source === 'onboarding' ? ' · from onboarding' : ''}</div>
                      </div>
                      <div className="muted xs">{[q.month, q.year, q.division, q.percentage].filter(Boolean).join(' · ') || '—'}</div>
                    </div>
                  ))}
                </div>
              </PS>
            );
          })()}
        </>
      )}

      {/* ─── Experience tab (BUG_438 — experience rows + onboarding section, as My Profile) ─── */}
      {tab === 'Experience' && (
        <>
          <PS icon="clock" title="Experience Summary" cols={2}
            onEdit={handleEdit} locked={!canEdit}
            fields={[
              ['Previous Company', emp.previousCompany || emp.previousEmployer1 || '—'],
              ['Previous Designation', emp.previousDesignation || emp.previousDesignation1 || '—'],
              ['Previous Employment Period', emp.previousEmploymentPeriod || emp.previousDuration1 || '—'],
              ['Total Experience', emp.totalExperience || '—'],
              ['Skills', emp.skills || emp.interests || '—'],
            ]}
          />
          {(() => {
            const exp = profileSectionData('experience');
            const isFresher = exp?.isFresher === true || exp?.isFresher === 'Yes';
            const rows: any[] = [];
            const seen = new Set<string>();
            (Array.isArray(emp.experiences) ? emp.experiences as any[] : []).forEach((x) => {
              const key = `${x?.company}|${x?.designation || ''}|${x?.startDate || ''}`.toLowerCase();
              if (seen.has(key)) return;
              seen.add(key);
              rows.push({ company: x?.company || '', designation: x?.designation || '', industry: '', reason: x?.description || '', joinDate: x?.startDate || null, resignDate: x?.endDate || null, isCurrent: !!x?.isCurrent, source: 'record' });
            });
            (Array.isArray(exp?.employers) ? exp!.employers as any[] : []).filter((r) => String(r?.company ?? '').trim() !== '').forEach((r) => {
              const key = `${r.company}|${r.designation || ''}|${r.joinDate || ''}`.toLowerCase();
              if (seen.has(key)) return;
              seen.add(key);
              rows.push({ company: r.company, designation: r.designation || '', industry: r.industry || '', reason: r.reason || '', joinDate: r.joinDate || null, resignDate: r.resignDate || null, isCurrent: !!r.isCurrent, relieving: r.relieving || '', source: 'onboarding' });
            });
            if (isFresher) {
              return <div className="info-b" style={{ marginTop: 8 }}><Icon name="info" size={15} /><div>Marked as a fresher in onboarding — no previous employment history.</div></div>;
            }
            if (rows.length === 0) {
              return <div className="info-b" style={{ marginTop: 8 }}><Icon name="info" size={15} /><div>No previous employers recorded.</div></div>;
            }
            return (
              <PS icon="briefcase" title="Employment History" locked={!canEdit} sub="Experience rows and the onboarding Employment entries">
                <div style={{ display: 'grid', gap: 8 }}>
                  {rows.map((r, i) => (
                    <div key={i} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <div>
                        <b style={{ fontSize: 13 }}>{r.company || '—'}</b>
                        <div className="muted xs">{[r.designation, r.industry].filter(Boolean).join(' · ')}{r.source === 'onboarding' ? ' · from onboarding' : ''}</div>
                        {r.reason ? <div className="muted xs">Reason for leaving: {r.reason}</div> : null}
                      </div>
                      <div className="muted xs">
                        {[r.joinDate ? fmtDate(r.joinDate) : '', (r.resignDate ? fmtDate(r.resignDate) : (r.isCurrent ? 'Present' : ''))].filter(Boolean).join(' → ') || '—'}
                        {r.relieving ? <div>Relieving letter: {r.relieving}</div> : null}
                      </div>
                    </div>
                  ))}
                </div>
              </PS>
            );
          })()}
        </>
      )}

      {/* ─── Documents tab (BUG_476 — the required checklist with versions, exact X/Y; BUG_438 — same list as My Profile) ─── */}
      {tab === 'Documents' && (() => {
        const docs = Array.isArray(emp.documents) ? emp.documents as any[] : [];
        // Document Requirements — HR-configured slots (Settings); null → built-in list.
        const required = requiredDocumentSlots({
          experienced: experiencedFromSectionData(profileSectionData('experience')),
          salaryAccountNotCreated: bankSalaryAccountNotCreated(profileSectionData('bank')),
          configured: Array.isArray(emp.documentRequirements) ? emp.documentRequirements : null,
        });
        const uploadedCount = required.filter((s) => slotDocs(s, docs).length > 0).length;
        const missingLabels = required.filter((s) => slotDocs(s, docs).length === 0).map((s) => s.label);
        const requestedByHr = docs.filter((d) => d.status === 'requested');
        const toneOf = (s: string) => (s === 'verified' ? 'green' : s === 'needs_correction' ? 'red' : 'blue');
        const statusLabel = (s: string) => (s === 'active' ? 'Submitted' : prettyKey(s || 'active'));
        return (
          <Card title="Required Documents" sub={`${uploadedCount} of ${required.length} required document${required.length !== 1 ? 's' : ''} uploaded${missingLabels.length ? ` · missing: ${missingLabels.join(', ')}` : ''}`}>
            <div style={{ display: 'grid', gap: 8 }}>
              {required.map((slot) => {
                const rows = slotDocs(slot, docs);
                return (
                  <div key={slot.key} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0 }}>
                      <b style={{ fontSize: 13 }}>{slot.label}</b>
                      <div className="muted xs">{slot.note}</div>
                      {rows.map((d) => (
                        <div key={d.id} className="row g8" style={{ marginTop: 6, flexWrap: 'wrap', fontSize: 12, alignItems: 'center' }}>
                          <Icon name="file" size={14} />
                          <span>{d.name}</span>
                          <Badge tone="blue">v{d.versions?.[0]?.versionNumber ?? 1}</Badge>
                          <span className="muted xs">{fmtDate(d.uploadedAt || d.createdAt)}</span>
                          <Badge tone={toneOf(d.status)}>{statusLabel(d.status)}</Badge>
                          {Array.isArray(d.versions) && d.versions.length > 1 && (
                            <span className="muted xs">versions: {d.versions.map((v: any) => `v${v.versionNumber}${v.status === 'superseded' ? ' (superseded)' : v.status === 'needs_correction' ? ' (needs re-upload)' : ''}`).join(', ')}</span>
                          )}
                        </div>
                      ))}
                    </div>
                    {rows.length === 0 ? <Badge tone="red">Not uploaded</Badge> : <Badge tone="green">Uploaded</Badge>}
                  </div>
                );
              })}
            </div>
            {requestedByHr.length > 0 && (
              <div style={{ marginTop: 14 }}>
                <div className="dcat">Requested from employee (awaiting upload)</div>
                <div style={{ display: 'grid', gap: 8 }}>
                  {requestedByHr.map((d) => (
                    <div key={d.id} style={{ border: '1px solid #f3e8c8', background: '#fdf7e7', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <div>
                        <b style={{ fontSize: 13 }}>{d.name}</b>
                        {d.description ? <div className="muted xs">{d.description}</div> : null}
                      </div>
                      <Badge tone="amber">Requested</Badge>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {/* HRMS_BUG_294 — other uploads (identity document with its chosen type: Aadhaar / PAN / Passport, etc.)
                with the HR verification status and Verify / Ask re-upload actions. */}
            {(() => {
              const other = docs.filter((d) => d.status !== 'requested' && d.status !== 'archived'
                && !required.some((s) => slotDocs(s, docs).some((r) => r.id === d.id)));
              const identityLabel = (t: string) => ({ aadhaar: 'Aadhaar', pan_card: 'PAN', passport: 'Passport' } as Record<string, string>)[String(t || '').toLowerCase()];
              const docLabel = (d: any) => (identityLabel(d.type) ? `Identity document — ${identityLabel(d.type)}` : String(d.type || '').replace(/_/g, ' '));
              const setVerification = async (docId: string, action: 'verify' | 'needs_correction') => {
                const remarks = action === 'needs_correction' ? window.prompt('What should the employee re-upload?', '') : '';
                if (action === 'needs_correction' && remarks === null) return;
                try {
                  const res = await fetch(apiUrl(`/api/employees/${emp.id}/documents?docId=${encodeURIComponent(docId)}`), {
                    method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ action, remarks: remarks || undefined }),
                  });
                  const json = await res.json().catch(() => ({}));
                  if (!res.ok) { toast(json.error || 'Could not update the document', 'red'); return; }
                  toast(action === 'verify' ? 'Document marked as verified' : 'Document sent back for re-upload');
                  fetchEmp();
                } catch { toast('Network error', 'red'); }
              };
              return (
                <div style={{ marginTop: 14 }}>
                  <div className="dcat">Other uploaded documents</div>
                  {other.length === 0 ? (
                    <div className="muted xs">No additional documents uploaded.</div>
                  ) : (
                    <div style={{ display: 'grid', gap: 8 }}>
                      {other.map((d) => (
                        <div key={d.id} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                          <div style={{ minWidth: 0 }}>
                            <b style={{ fontSize: 13 }}>{docLabel(d)}</b>
                            <div className="muted xs">{d.name} · {fmtDate(d.uploadedAt || d.createdAt)}{d.description ? ` · ${d.description}` : ''}</div>
                          </div>
                          <div className="row g8" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
                            <Badge tone={toneOf(d.status)}>{statusLabel(d.status)}</Badge>
                            {canEdit && (
                              <>
                                <Btn small icon="check" onClick={() => setVerification(d.id, 'verify')}>Verify</Btn>
                                <Btn small variant="ghost" icon="alert" onClick={() => setVerification(d.id, 'needs_correction')}>Ask re-upload</Btn>
                              </>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </Card>
        );
      })()}

      {/* ─── BUG_421 — Verification & Remarks (EmployeeSectionVerification rows) ─── */}
      {tab === 'Documents' && (
        <Card title="Verification & Remarks" sub="Section verification history — who verified what, when, and the remarks left for the employee">
          {(emp.sectionVerifications || []).length === 0 ? (
            <div className="empty-st" style={{ padding: 16 }}>
              <Icon name="shield" size={22} style={{ opacity: 0.4, marginBottom: 6 }} />
              <div>No verification remarks recorded yet.</div>
              <div className="muted xs">HR verification actions from the Onboarding Tracker appear here.</div>
            </div>
          ) : (
            <div style={{ maxHeight: 360, overflowY: 'auto' }}>
              <table className="diff">
                <thead><tr><th>Section</th><th>Status</th><th>Old → New</th><th>Verified by</th><th>Remarks</th></tr></thead>
                <tbody>
                  {(emp.sectionVerifications || []).map((v: any, i: number) => (
                    <tr key={v.id || i}>
                      <td className="strong">{v.sectionName || prettyKey(v.sectionKey)}</td>
                      <td><Badge tone={v.toStatus === 'verified' ? 'green' : v.toStatus === 'needs_correction' ? 'red' : 'amber'}>{prettyKey(v.toStatus)}</Badge></td>
                      <td className="muted xs">{v.oldValue || v.newValue ? `${v.oldValue || 'Not provided'} → ${v.newValue || 'Not provided'}` : (v.fromStatus ? `${prettyKey(v.fromStatus)} → ${prettyKey(v.toStatus)}` : '—')}</td>
                      <td className="xs">{v.actorName || v.actorRole || '—'}{v.createdAt ? <div className="muted xs">{fmtDate(v.createdAt)}</div> : null}</td>
                      <td className="xs">{v.remarks || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* ─── Assets tab ─── */}
      {tab === 'Assets' && (
        <Card title="Assets" sub="Assets issued to this employee">
          {(emp.assetAssignments && emp.assetAssignments.length > 0) ? (
            <div className="dcards">
              {(emp.assetAssignments as any[]).map((a: any, i: number) => (
                <div key={a.id || i} className="dcard">
                  <div className="dcard-t"><span className="dthumb laptop"><Icon name="laptop" size={16} /></span>
                    <div><b>{a.asset?.name || 'Asset'}</b><span>{a.asset?.assetId || a.asset?.category || '—'}</span></div></div>
                  <div className="dcard-f"><Badge tone={a.status === 'returned' ? 'gray' : 'green'}>{a.status || 'Issued'}</Badge></div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty-st">
              <Icon name="laptop" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
              <div>No assets assigned yet.</div>
              <div className="muted xs">Issue laptops, access cards, and other assets from the Assets module.</div>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
