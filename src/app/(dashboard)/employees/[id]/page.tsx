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
  summarizeRequiredDocumentSlots,
} from '@/lib/onboarding-validation';
import '../emp-styles.css';
import '../emp-me-styles.css';

// BUG_438 — aligned with My Profile: Overseas (section JSON), Emergency and
// Policies & Assignments were missing from the HR view; same details, only
// edit rights differ.
const PF_TABS = [
  'Overview', 'Personal', 'Job & Employment', 'Contact & Family', 'Emergency', 'Bank & Identification',
  'Experience & Education', 'Overseas', 'Documents', 'Policies & Assignments', 'Assets',
];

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
  // Documents tab summary — same slot spec the ESS dashboard uses.
  const docSlotSummary = summarizeRequiredDocumentSlots(
    Array.isArray(emp.documents) ? emp.documents : [],
    {
      experienced: experiencedFromSectionData(profileSectionData('experience')),
      salaryAccountNotCreated: bankSalaryAccountNotCreated(profileSectionData('bank')),
    },
  );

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
            <h1>{fullName}<Badge tone="green">{empStatus}</Badge></h1>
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
              <div><dt>Status</dt><dd><Badge tone="green">{empStatus}</Badge></dd></div>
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
        </div>
      )}

      {/* ─── Personal tab ─── */}
      {tab === 'Personal' && (
        <PS icon="user" title="Personal Details" cols={2}
          onEdit={handleEdit} locked={!canEdit}
          fields={[
            ['First Name', emp.firstName || '—', canEdit ? undefined : 'lock'],
            ['Last Name', emp.lastName || '—', canEdit ? undefined : 'lock'],
            ['Middle Name', emp.middleName || '—'],
            ['Date of Birth', fmtDate(emp.dateOfBirth), canEdit ? 'hr' : 'lock'],
            ['Gender', emp.gender || '—'],
            ['Marital Status', emp.maritalStatus || '—', 'hr'],
            ['Nationality', emp.nationality || '—', 'hr'],
            // BUG_439 — Blood Group is Health data; Health was removed from onboarding
            ['Father\'s Name', emp.fatherName || '—'],
            ['Mother\'s Name', emp.motherName || '—'],
            ['Spouse Name', emp.spouseName || '—'],
            ['Physically Challenged', emp.physicallyChallenged || 'No'],
          ]}
        />
      )}

      {/* ─── Job & Employment tab ─── */}
      {tab === 'Job & Employment' && (
        <>
        <PS icon="briefcase" title="Employment Details" cols={2}
          onEdit={handleEdit} locked={!canEdit}
          fields={[
            ['Employee ID', emp.employeeId || '—', 'lock'],
            ['Date of Joining', fmtDate(emp.dateOfJoining), 'lock'],
            ['Employment Type', emp.employeeType ? String(emp.employeeType).replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()) : '—', 'hr'],
            ['Employment Status', emp.employeeStatus || emp.status || 'active', 'hr'],
            ['Department', dept, 'hr'],
            ['Sub Department', emp.subDept || '—', 'hr'],
            ['Designation', desig, 'hr'],
            ['Branch / Location', branch, 'hr'],
            ['Plant', emp.plant || '—', 'hr'],
            ['Posting At', emp.posting || '—', 'hr'],
            ['Reporting Manager', mgr, 'hr'],
            ['Employee Sub Type', emp.employeeSubType || emp.subType || '—', 'hr'],
            ['Grade / Level', emp.grade || emp.level || '—'],
            ['Skill Level', emp.skill || '—'],
            ['Cost Centre', emp.costCenter || '—'],
            ['Shift', emp.shift || '—'],
            ['Notice Period (days)', emp.noticePeriodDays || '30'],
            ['Login Role', role, 'hr'],
            ['Is Management', emp.isManagement ? 'Yes' : 'No'],
          ]}
        />
        {/* BUG_438 — tenure / probation + reporting & approver info, as on My Profile */}
        <div className="pf-2">
          <PS icon="clock" title="Tenure, Probation & Contract" locked cols={1} sub="Derived from the Date of Joining and employment status on record"
            fields={[
              ['Tenure', tenureFrom(emp.dateOfJoining), 'lock'],
              ['Probation', String(emp.employeeStatus || '').toLowerCase() === 'probation' ? 'In probation' : empStatusLabel(emp.employeeStatus), 'lock'],
              ['Contract type', prettyKey(emp.employeeType), 'lock'],
              ['Source of hire', emp.sourceOfHire || '—', 'lock'],
            ]}
          />
          <PS icon="shield" title="Reporting & Approvers" locked cols={1} sub="Set by HR — drives approvals and escalation">
            {(!(emp.dottedManagers || []).length && !(emp.approvers || []).length && !(emp.directReports || []).length) ? (
              <div className="info-b"><Icon name="info" size={15} /><div>No approver chain configured yet — requests currently go straight to HR.</div></div>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {(emp.dottedManagers || []).map((d: { name?: string; managerType?: string; notes?: string }, i: number) => (
                  <div key={`dm-${i}`} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px' }}>
                    <b style={{ fontSize: 13 }}>{d.name || '—'}</b>
                    <div className="muted xs">{d.managerType === 'dotted' ? 'Dotted-line / functional manager' : (d.managerType || 'Manager')}{d.notes ? ` · ${d.notes}` : ''}</div>
                  </div>
                ))}
                {(emp.approvers || []).map((a: { approverName?: string; approverType?: string }, i: number) => (
                  <div key={`ap-${i}`} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <b style={{ fontSize: 13 }}>Approval tier {i + 1}</b>
                    <div className="muted xs">{a.approverName || '—'} · {String(a.approverType || '').replace(/_/g, ' ')}</div>
                  </div>
                ))}
                {(emp.directReports || []).length > 0 && (
                  <div className="muted xs"><b>Direct reports:</b> {(emp.directReports || []).map((r: { firstName?: string; lastName?: string }) => `${r.firstName || ''} ${r.lastName || ''}`.trim()).filter(Boolean).join(', ')}</div>
                )}
              </div>
            )}
          </PS>
        </div>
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

      {/* ─── Policies & Assignments tab (BUG_438 — same source as My Profile) ─── */}
      {tab === 'Policies & Assignments' && (
        <PS icon="file" title="Policies & Assignments" locked sub="Assigned by HR — read-only">
          <dl className="fv-grid" style={{ gridTemplateColumns: 'repeat(2,minmax(0,1fr))', margin: 0 }}>
            <FV label="Leave Policy" value={emp.policies?.leave?.name || '—'} kind="lock" sub={emp.policies?.leave ? 'Assigned by HR' : 'No policy assigned'} />
            <FV label="Attendance / Shift Policy" value={emp.policies?.attendance?.name || '—'} kind="lock" sub={emp.policies?.attendance ? 'Assigned by HR' : 'No policy assigned'} />
            <FV label="Salary Structure" value={emp.policies?.salaryStructure?.name || '—'} kind="lock" sub={emp.policies?.salaryStructure ? 'Assigned by HR' : 'No structure assigned'} />
            <FV label="Shift" value={emp.shift || '—'} kind="lock" sub="From the employee record" />
          </dl>
        </PS>
      )}

      {/* ─── Contact & Family tab ─── */}
      {tab === 'Contact & Family' && (
        <>
          <PS icon="phone" title="Contact & Address" cols={2}
            onEdit={handleEdit} locked={!canEdit}
            fields={[
              ['Official Email', emp.email || '—', 'lock'],
              ['Personal Email', emp.personalEmail || '—'],
              ['Mobile Number', emp.phone || '—'],
              ['Alternate Mobile', emp.alternatePhone || '—'],
              // BUG_475 — Permanent (emp.address, written back from the
              // onboarding Address section) and Current (emp.currentAddress)
              // are separate rows; the old view merged current||permanent so
              // the permanent address was invisible whenever a current one
              // existed.
              ['Permanent Address', emp.address || '—'],
              ['Current Address', emp.currentAddress || '—'],
              ['Permanent City', emp.city || '—'],
              ['Permanent State', emp.state || '—'],
              ['Permanent PIN Code', emp.zipCode || '—'],
              ['Current City', emp.currentCity || '—'],
              ['Current State', emp.currentState || '—'],
              ['Current PIN Code', emp.currentZipCode || '—'],
              ['Country', emp.country || 'India'],
              ['Emergency Contact Name', emp.emergencyContactName || '—'],
              ['Emergency Contact Phone', emp.emergencyContactPhone || '—'],
              ['Emergency Contact Relation', emp.emergencyContactRelation || '—'],
            ]}
          />
          {/* Family members — the Dependent table first (BUG_475 write-back
              keeps it in sync with the onboarding family section), falling
              back to the section JSON when the rows have not been synced yet
              (existing joiners submitted before the write-back existed).
              Never a placeholder "Dependent 1 —" row. */}
          <PS icon="users" title="Family & Dependents" locked={!canEdit}
            sub="From the onboarding Family section and the employee record">
            {(() => {
              const depRows: Array<{ name: string; relation: string; gender: string; dob: string; occupation: string }> = [];
              const pushDep = (d: DependentLike) => {
                const nm = String(d?.name ?? '').trim();
                if (!nm) return;
                const dobRaw = d.dateOfBirth ?? d.dob;
                depRows.push({
                  name: nm,
                  relation: String(d.relation ?? d.relationship ?? '').trim() || '—',
                  gender: String(d.gender ?? '').trim() || '—',
                  dob: dobRaw ? fmtDate(dobRaw as string) : '—',
                  occupation: String(d.occupation ?? '').trim() || '—',
                });
              };
              if (Array.isArray(emp.dependents) && emp.dependents.length) {
                (emp.dependents as unknown as DependentLike[]).forEach(pushDep);
              } else {
                const fam = profileSectionData('family');
                const deps = fam && Array.isArray(fam.dependents) ? fam.dependents : [];
                (deps as DependentLike[]).forEach(pushDep);
              }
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
                      </div>
                      <span className="xs">DOB {d.dob}</span>
                    </div>
                  ))}
                </div>
              );
            })()}
          </PS>
        </>
      )}

      {/* ─── Bank & Identification tab (BUG_439: statutory fields removed) ─── */}
      {tab === 'Bank & Identification' && (
        <>
          <PS icon="briefcase" title="Bank Account" cols={2}
            onEdit={handleEdit} locked={!canEdit}
            fields={[
              ['Account Holder Name', emp.accountHolderName || emp.bankAccountHolderName || emp.firstName || '—', 'hr'],
              ['Bank Name', emp.bankName || '—', 'hr'],
              ['Account Number', emp.bankAccountNo || '—', 'hr', { mask: emp.bankAccountNo ? 'XXXX XXXX ' + String(emp.bankAccountNo).slice(-4) : undefined }],
              ['IFSC Code', emp.bankIfscCode || '—', 'hr'],
              ['Account Type', emp.accountType || emp.bankAccountType || '—'],
            ]}
          />
          <PS icon="file" title="Identification" cols={2}
            onEdit={handleEdit} locked={!canEdit}
            fields={[
              ['PAN Number', emp.panNumber || '—', 'hr'],
              ['Aadhaar Number', emp.aadhaarNumber || '—', 'hr', { mask: emp.aadhaarNumber ? 'XXXX XXXX ' + String(emp.aadhaarNumber).slice(-4) : undefined }],
            ]}
          />
        </>
      )}

      {/* ─── Experience & Education tab ─── */}
      {tab === 'Experience & Education' && (
        <>
          <PS icon="clock" title="Experience Summary" cols={2}
            onEdit={handleEdit} locked={!canEdit}
            fields={[
              ['Previous Company', emp.previousCompany || emp.previousEmployer1 || '—'],
              ['Previous Designation', emp.previousDesignation || emp.previousDesignation1 || '—'],
              ['Previous Employment Period', emp.previousEmploymentPeriod || emp.previousDuration1 || '—'],
              ['Total Experience (yrs)', emp.totalExperience || '—'],
              ['Highest Qualification', emp.highestQualification || '—'],
              ['Specialization', emp.specialization || '—'],
              ['Institute / University', emp.institute || '—'],
              ['Year of Passing', emp.yearOfPassing || '—'],
              ['Score (% / CGPA)', emp.score || '—'],
              ['Skills', emp.skills || emp.interests || '—'],
            ]}
          />
          {/* Structured rows — the onboarding wizard stores experience &
              education here; previously only the (often empty) summary columns
              were shown, so everything the joiner filled appeared as '—'. */}
          {Array.isArray(emp.experiences) && emp.experiences.length > 0 && (
            <PS icon="briefcase" title="Employment History" cols={1} locked={!canEdit}
              fields={(emp.experiences as any[]).map((x: any, i: number) => [
                x?.company || `Employer ${i + 1}`,
                [x?.designation,
                  [x?.startDate ? fmtDate(x.startDate) : null, (x?.endDate ? fmtDate(x.endDate) : (x?.isCurrent ? 'Present' : null))].filter(Boolean).join(' – ')]
                  .filter(Boolean).join(' · '),
              ]) as any}
            />
          )}
          {Array.isArray(emp.qualifications) && emp.qualifications.length > 0 && (
            <PS icon="list" title="Education History" cols={1} locked={!canEdit}
              fields={(emp.qualifications as any[]).map((q: any, i: number) => [
                q?.degree || `Qualification ${i + 1}`,
                [q?.institution, q?.year != null ? String(q.year) : null, q?.percentage != null ? String(q.percentage) : null]
                  .filter(Boolean).join(' · '),
              ]) as any}
            />
          )}
        </>
      )}

      {/* ─── Documents tab ─── */}
      {tab === 'Documents' && (
        <Card title="Documents" sub={docSlotSummary.required > 0
          ? `Uploaded documents for this employee · Required ${docSlotSummary.required} · Uploaded ${docSlotSummary.uploaded}`
          : 'Uploaded documents for this employee'}>
          {(emp.documents && emp.documents.length > 0) ? (
            <div className="dcards">
              {(emp.documents as any[]).map((d: any) => (
                <div key={d.id} className="dcard">
                  <div className="dcard-t"><span className="dthumb file"><Icon name="file" size={16} /></span>
                    <div><b>{d.name || d.type || 'Document'}</b><span>{fmtDate(d.createdAt || d.uploadedAt)}</span></div></div>
                  <div className="dcard-f"><Badge tone="green">Uploaded</Badge></div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty-st">
              <Icon name="file" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
              <div>No documents uploaded yet.</div>
              <div className="muted xs">Documents uploaded by the employee in ESS appear here.</div>
            </div>
          )}
        </Card>
      )}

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
