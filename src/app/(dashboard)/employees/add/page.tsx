'use client';
import React, { useState, useMemo, useEffect, type ChangeEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Field,
  Grid, Modal, ProfileAvatar, toast,
  getAuthHeaders, useCompanyOptions, useCompanyOptionsWithIds, useEmployeeOptions,
  useCompanyInfo, useRoles, useLeavePolicies, useCompanies, useShifts,
  useHolidayCalendars, useAttendancePolicies, useVendors, useSubDepartments,
  useDesignationsByDepartment, apiUrl,
} from '@/components/emp-ui';
// Company module parity — Grades derive from designation levels exactly like
// the Company → Grades page (gradeCode/gradeName from useCompanyData).
import { gradeCode, gradeName } from '@/components/company/useCompanyData';
import '../emp-styles.css';
// BUG_436 — the ONE employment-type list shared with the Employee Code series
// "Applies To" picker (Settings → Employee Code). 'All employees' is the series
// wildcard, never an employee type — filtered out here.
import { EMPLOYMENT_TYPE_OPTIONS, seriesAppliesToAll, seriesAppliesToTypes } from '@/lib/employee-module-rules';
// BUG_401 — the preview modal renders the SAME model the server emails.
import { buildInvitationEmailPreview } from '@/lib/invitation-email';
import { profileCompletionDueDate, PROFILE_COMPLETION_DUE_OPTIONS } from '@/lib/employee-creation-prefs';

// ─── Constants ───
// BUG-19: Added 'Probation' employment type
const EMP_TYPES: string[] = EMPLOYMENT_TYPE_OPTIONS.filter(t => t !== 'All employees');
const SUB_TYPES: Record<string, string[]> = {
  Permanent: ['Employee', 'Worker'],
  Probation: ['Employee', 'Worker'], // BUG-19: Probation sub-types
  'Part-time': ['Employee', 'Worker'],
  Contract: ['Employee', 'Apprentice', 'Worker', 'Trainee'], Casual: ['Worker'], Apprentice: ['Apprentice'],
  Trainee: ['Graduate Trainee', 'Diploma Trainee', 'ITI Trainee'], Intern: ['Intern'], Consultant: ['Consultant'],
};
// Grades no longer hardcoded — they are derived from the designations the
// Company module returns (same derivation as Company → Grades: level ≤ 1 →
// E1 Junior, 2 → E2 Mid, 3 → E3 Senior, ≥ 4 → M1 Manager).
const COST_CENTRES = ['CC-100 Corporate', 'CC-200 Engineering', 'CC-300 Operations', 'CC-400 Quality', 'CC-500 People & HR'];
const EMP_CATEGORIES = ['Staff', 'Management', 'Worker', 'Trainee'];
const ASSET_OPTS = ['Laptop', 'ID & Access card', 'Mobile', 'SIM card', 'Headset', 'Monitor'];
const SKILLS = ['Unskilled', 'Semi-skilled', 'Skilled', 'Highly skilled'];
const CONTRACTORS = ['CTR-001 · Sai Manpower Services', 'CTR-002 · Prime Staffing Pvt Ltd', 'CTR-003 · Shree Labour Contractors'];

// Client-side mirror of employmentTypeLabel() in
// src/lib/employee-module-rules.ts — the SAME mapping the server uses when it
// picks the Employee Code series for an employment type: Probation follows
// the "Probation" series when the admin assigned one (else the Default
// series), Intern / Trainee the Intern series, Contract the Contractors
// series. BUG_435 — this MUST mirror the server labeler in
// employee-module-rules.ts exactly (it maps permanent → 'Permanent', casual
// → 'Casual', apprentice → 'Apprentice', consultant → 'Consultant'), or the
// preview promises the wrong series and the saved ID comes out different.
function employmentTypeLabel(t?: string | null): string {
  const v = String(t || '').toLowerCase().replace(/[\s_-]+/g, '_');
  if (v.includes('contract') || v === 'contractor') return 'Contract';
  if (v.includes('intern') || v.includes('trainee')) return 'Intern';
  if (v.includes('probation')) return 'Probation';
  if (v.includes('part')) return 'Part-time';
  if (v === 'permanent') return 'Permanent';
  if (v === 'casual') return 'Casual';
  if (v === 'apprentice') return 'Apprentice';
  if (v === 'consultant') return 'Consultant';
  return 'Full-time';
}

// Heterogeneous form bag (strings, booleans, string arrays) read loosely by this
// 60-field form — a deliberate `any` record.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type FormState = Record<string, any>;
// Loose shapes of the Employee Module config this form reads.
type SectionCfg = Record<string, unknown>;
type SeriesInfo = { id?: string; name: string; prefix?: string | null; separator?: string | null; digits?: number | null; suffix?: string | null; startNumber?: number | null; lastIssuedNumber?: number | null; lastIssuedCode?: string | null; includeDepartmentCode?: boolean | null; appliesTo?: string | null; isActive?: boolean | null };
type ModuleConfig = { sections?: Record<string, SectionCfg | undefined>; series?: SeriesInfo[]; departments?: { name: string; code?: string | null }[] };
type NoticeRowInfo = { type?: string; noticeAfter?: number; noticeInProbation?: number; probationMonths?: number };
type DoneState = { id: string; dbId: string | null; mode: string; name: string; email: string; doj: string; invitation: { username?: string; password?: string; onboardingLink?: string; emailSent?: boolean; emailError?: string } | null; message: string | null };
// Bug sheet: no dummy/hardcoded defaults for values that come from the
// company's own configuration modules (policies, shifts, holiday calendars,
// roles). They start empty and are populated from live configuration; the
// Notice Period and Confirmation Date follow Settings → Probation & Notice.
const INIT: FormState = {
  salutation: '', first: '', middle: '', last: '', suffix: '', alias: '',
  email: '', mobile: '', doj: '', type: '', subType: '', dept: '', subDept: '', desig: '',
  mgr: '', branch: '', entity: '', plant: '', posting: '', cc: '', category: '',
  grade: '', skill: '', hod: false,
  contractor: '', contractStart: '', contractEnd: '', traineeEnd: '', probDays: '',
  punch: true, transport: '', bus: false, pickup: '', stay: false, qtr: '', room: '', entry: '', exit: '',
  canteenFree: 'Yes', afternoonRate: '', eveningRate: '', wcCategory: '',
  salaryCalc: true, currency: 'INR — Indian Rupee', payMode: 'Bank Transfer',
  pfOn: true, esiOn: false, esiNumber: '', ggci: '', edli: '', gmc: '', gpa: '', salaryEmail: '',
  workEmail: '',
  role: '', login: true, invite: 'now', inviteDate: '', dueDays: '7 days before joining',
  leave: '', attendance: '', shift: '', holiday: '',
  assets: ['Laptop', 'ID & Access card'],
  idMode: 'auto', manualId: '', idReason: '',
  confirmDate: '',
};

// BUG-04/BUG-05: Sub Department, Plant, and Posting At are now OPTIONAL
// Bug sheet issue 4: Employee Role is mandatory — it must come from the
// tenant-configured roles (Tenant Management), never a dummy default.
const REQ_KEYS = ['salutation', 'first', 'last', 'email', 'doj', 'type', 'subType', 'dept', 'desig', 'mgr', 'branch', 'entity', 'grade', 'skill', 'role'];

// ESS plan: what the employee fills based on type + branch
// (fallback until Settings > Invite loads — names follow the redesigned
// onboarding wizard, BUG_353)
function essPlan(f: FormState) {
  const intern = f.type === 'Intern' || f.type === 'Trainee';
  const consultant = f.type === 'Consultant';
  const overseas = f.branch && f.branch.toLowerCase().includes('dubai');
  return [
    ['Personal', 'Required'], ['Address', 'Required'],
    ['Bank', f.payMode && f.payMode !== 'Bank Transfer' ? 'N/A' : 'Required'], ['Emergency', 'Required'], ['Health', 'Required'],
    ['Family', 'Required'], ['Nominees', consultant ? 'N/A' : 'Required'],
    ['Statutory', consultant ? 'Optional' : 'Required'],
    ['Overseas', overseas ? 'Required' : 'Optional'],
    ['Experience', intern ? 'Optional' : 'Required'],
    ['Documents', 'Required'],
  ];
}

// Controlled dropdown
function DD({ value, onChange, options, placeholder = 'Select', err, disabled }: { value: string; onChange: (v: string) => void; options: string[]; placeholder?: string; err?: boolean; disabled?: boolean }) {
  return (
    <div className="sel"><select className={`inp ${err ? 'err' : ''}`} value={value} disabled={disabled} onChange={e => onChange(e.target.value)}>
      <option value="" disabled>{placeholder}</option>
      {options.map((o: string) => <option key={o} value={o}>{o}</option>)}
    </select><Icon name="down" size={14} /></div>
  );
}
function Err({ show, children }: { show: boolean; children: React.ReactNode }) { return show ? <span className="ferr"><Icon name="alert" size={11} />{children}</span> : null; }
function Chips({ options, value, onChange }: { options: string[]; value: string[]; onChange: (v: string[]) => void }) {
  return <div className="chips">{options.map((o: string) => {
    const on = value.includes(o);
    return <span key={o} className={`chip ${on ? 'on' : ''}`} onClick={() => onChange(on ? value.filter((x: string) => x !== o) : [...value, o])}>{on && <Icon name="check" size={11} stroke={3} />}{o}</span>;
  })}</div>;
}
function TglF({ label, value, onChange, on = 'Yes', off = 'No', hint, disabled }: { label: string; value: boolean; onChange: (v: boolean) => void; on?: string; off?: string; hint?: string; disabled?: boolean }) {
  return <Field label={label} hint={hint}><div className={`tgl-inline ${disabled ? 'dis' : ''}`} onClick={() => !disabled && onChange(!value)}><span className={`tgl ${value ? 'on' : ''}`}><i /></span>{value ? on : off}</div></Field>;
}

export default function AddEmployeePage() {
  const router = useRouter();
  const [f, setF] = useState<FormState>(INIT);
  const [tried, setTried] = useState(false);
  const [showOpt, setShowOpt] = useState(true);
  const [showCfg, setShowCfg] = useState(false);
  const [preview, setPreview] = useState(false);
  const [done, setDone] = useState<DoneState | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // BUG-08: dynamic asset list — starts with defaults, can be extended by HR
  const [assetOptions, setAssetOptions] = useState<string[]>(ASSET_OPTS);
  const [newAsset, setNewAsset] = useState('');

  // ─── Employee Settings (DB-backed) the Add Employee form must obey ───
  // BUG_341/342: Employee Code settings (manual override + dept code inclusion),
  // BUG_345: Settings > Invite — what the joiner fills,
  // BUG_346: Login Credentials delivery channels for the mobile hint/mandate.
  // Employee profile photo — compressed client-side, stored on the employee
  // record when the employee is created (no approval step for HR creation).
  const [avatar, setAvatar] = useState<string | null>(null);
  const [empCfg, setEmpCfg] = useState<ModuleConfig | null>(null);
  // Until the settings resolve, the Employee ID card shows a loading note
  // instead of options that may contradict the tenant configuration.
  const [cfgLoaded, setCfgLoaded] = useState(false);
  useEffect(() => {
    fetch(apiUrl('/api/employee-module/config'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { if (d?.sections) setEmpCfg(d); })
      .catch(() => { /* keep defaults below */ })
      .finally(() => setCfgLoaded(true));
  }, []);
  const codeCfg = empCfg?.sections?.employee_code;
  const loginCfg = empCfg?.sections?.login_credentials;
  const inviteCfg = empCfg?.sections?.invite;
  const allowManualOverride = codeCfg ? codeCfg.manual !== false : true;
  const deliveryChannels: string[] = Array.isArray(loginCfg?.channels) ? (loginCfg.channels as string[]) : [];
  const mobileInviteOn = deliveryChannels.includes('SMS') || deliveryChannels.includes('WhatsApp');
  const smsInviteOn = deliveryChannels.includes('SMS');
  const inviteSections: string[] = useMemo(() => (Array.isArray(inviteCfg?.sections) ? (inviteCfg.sections as string[]) : []), [inviteCfg]);
  // BUG_341: with manual override OFF the manual entry option must not be
  // reachable — force the form back to Auto (series) mode once the setting is
  // known (state adjustment during render, guarded by the previously seen value).
  const [manualAllowedSeen, setManualAllowedSeen] = useState(true);
  const manualDisabled = codeCfg ? codeCfg.manual === false : false;
  if (manualDisabled && manualAllowedSeen) {
    setManualAllowedSeen(false);
    setF(s => (s.idMode === 'manual' ? { ...s, idMode: 'auto' } : s));
  }

  const { departments: deptNames, branches: branchNames, designations: desigNames } = useCompanyOptions();
  const { departments: deptObjs, branches: branchObjs, designations: desigObjs } = useCompanyOptionsWithIds();
  const leavePolicies = useLeavePolicies();
  const companies = useCompanies();
  const shifts = useShifts();
  const holidayCalendars = useHolidayCalendars();
  const attendancePolicies = useAttendancePolicies();
  const vendors = useVendors();
  const subDeptOptions = useSubDepartments(f.dept, deptObjs);
  const desigOptions = useDesignationsByDepartment(f.dept, deptObjs, desigObjs);
  const { managers, employees: existingEmployees } = useEmployeeOptions();
  const { companyName } = useCompanyInfo();
  const { roles, loading: rolesLoading } = useRoles();

  // ─── Company module parity (Company → Branches / Departments / Designations
  // / Grades): the dropdowns below are fed ONLY by the same APIs those pages
  // read — no hardcoded fallbacks. Grades derive from designation levels
  // exactly like the Company → Grades page. ───
  const gradeOptions = useMemo(() => {
    const seen = new Map<string, number>();
    desigObjs.forEach(d => {
      const lvl = Number(d?.level) || 1;
      const code = gradeCode(lvl);
      if (!seen.has(code)) seen.set(code, lvl);
    });
    return Array.from(seen.entries())
      .sort((a, b) => a[1] - b[1])
      .map(([code, lvl]) => gradeName(lvl) || code);
  }, [desigObjs]);

  // ─── Bug sheet issues 1 + 2: Notice Period & Confirmation Date follow the
  // company's own configuration (Employee Configuration → Probation & Notice)
  // — never a hardcoded default. Client-side mirror of probationForType()
  // from src/lib/employee-module-rules.ts. ───
  const probNoticeCfg = empCfg?.sections?.probation_notice || null;
  const noticeRowForType = useMemo(() => {
    const rows: NoticeRowInfo[] = Array.isArray(probNoticeCfg?.noticeRows) ? (probNoticeCfg.noticeRows as NoticeRowInfo[]) : [];
    if (!rows.length) return null;
    const v = String(f.type || '').toLowerCase();
    const label = v.includes('contract') || v === 'contractor' ? 'Contract'
      : (v.includes('intern') || v.includes('trainee')) ? 'Intern'
        : v.includes('part') ? 'Part-time' : 'Full-time';
    return rows.find(r => String(r.type || '').toLowerCase() === label.toLowerCase()) || rows[0];
  }, [probNoticeCfg, f.type]);

  // Probation months used for the auto confirmation date — the configured
  // per-type probation months when set, else the default probation months.
  const cfgProbMonths = useMemo(() => {
    const m = Number(noticeRowForType?.probationMonths);
    if (m > 0) return m;
    const dm = Number(probNoticeCfg?.months);
    return dm > 0 ? dm : null;
  }, [noticeRowForType, probNoticeCfg]);

  // Issue 2: 'auto' → confirmation date is calculated and locked;
  // 'manual' → the field stays editable so HR can enter the date.
  const confirmMode: 'auto' | 'manual' = probNoticeCfg?.confirmationMode === 'manual' ? 'manual' : 'auto';

  // Auto confirmation date = date of joining + configured probation months.
  const autoConfirmDate = useMemo(() => {
    if (!f.doj || !cfgProbMonths) return '';
    const d = new Date(f.doj);
    if (isNaN(d.getTime())) return '';
    d.setMonth(d.getMonth() + cfgProbMonths);
    return d.toISOString().split('T')[0];
  }, [f.doj, cfgProbMonths]);

  // Issue 1: Notice Period auto-populated from the configured row —
  // days during probation vs days after confirmation, by employment type.
  const noticeLabel = useMemo(() => {
    if (!noticeRowForType) return '';
    const dur = `${noticeRowForType.noticeAfter} days after confirmation`;
    const inp = Number(noticeRowForType.noticeInProbation) > 0 ? `${noticeRowForType.noticeInProbation} days during probation` : '';
    return inp ? `${inp} · ${dur}` : dur;
  }, [noticeRowForType]);

  const fmtConfDate = (iso: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  // Probation Period options — anchored on the configured probation months
  // (90/180/270/360 days for 3/6/9/12 months) instead of a fixed list.
  const probDayOptions = useMemo(() => {
    const opts = new Set<string>(['90', '180', '270', '360']);
    if (cfgProbMonths) opts.add(String(cfgProbMonths * 30));
    return Array.from(opts).sort((a, b) => Number(a) - Number(b));
  }, [cfgProbMonths]);

  // Default the Probation Period to the configured months for the selected
  // employment type (only while HR hasn't picked one). Applied when the config
  // or the type changes — a guarded state adjustment during render.
  const [prevCfgMonths, setPrevCfgMonths] = useState<number | null | undefined>(undefined);
  const [prevType, setPrevType] = useState('');
  if (prevCfgMonths !== cfgProbMonths || prevType !== f.type) {
    setPrevCfgMonths(cfgProbMonths);
    setPrevType(f.type);
    if (cfgProbMonths) {
      const days = String(cfgProbMonths * 30);
      setF(s => (s.type && !s.probDays ? { ...s, probDays: days } : s));
    }
  }

  // Issue 8 — ESI Number: digits only, max 17 characters (the ESIC IP number
  // length), with a visible validation message when the length is exceeded
  // or a non-digit character is entered.
  const esiRaw = String(f.esiNumber || '');
  const esiDigits = esiRaw.replace(/\D/g, '');
  const esiTooLong = esiDigits.length > 17;
  const esiHasNonDigits = esiRaw.length > 0 && esiDigits.length !== esiRaw.length;
  const esiInvalid = esiTooLong || esiHasNonDigits;

  // BUG_456 — inline server-side error (duplicate mobile number / same-name
  // employee). Shown next to the field it concerns, not only as a toast.
  const [apiError, setApiError] = useState<string | null>(null);
  const set = (k: string) => (v: unknown) => {
    // any edit clears the inline server error
    if (apiError) setApiError(null);
    setF(s => ({
      ...s,
      [k]: v,
      ...(k === 'dept' ? { desig: '' } : {}), // BUG-04: don't clear subDept, just reset designation
      ...(k === 'type' ? { subType: '', contractor: '', contractStart: '', contractEnd: '' } : {}),
    }));
  };
  const ev = (k: string) => (e: { target: { value: string } }) => set(k)(e.target.value);

  const emailFmt = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email.trim());
  // BUG_456 — mobile accepts digits only (non-digits stripped on input) and must
  // be exactly 10 digits; the error shows inline, together with the server's
  // "Mobile number already exists" / same-name duplicate responses.
  const mobileDigits = String(f.mobile || '').replace(/\D/g, '');
  const mobileLenErr = mobileDigits.length > 0 && mobileDigits.length !== 10;
  const mobileApiError = apiError && /mobile|phone/i.test(apiError) ? apiError : null;
  const mobileInvalid = mobileLenErr || !!mobileApiError;
  // BUG_346: mobile becomes mandatory when SMS / WhatsApp delivery is enabled
  // in Settings > Login Credentials.
  const RK = useMemo(() => (mobileInviteOn ? [...REQ_KEYS, 'mobile'] : REQ_KEYS), [mobileInviteOn]);
  const missing = RK.filter(k => !String(f[k] || '').trim());
  const bad = (k: string) => tried && !String(f[k] || '').trim();
  const filled = RK.length - missing.length;
  const valid = !missing.length && emailFmt && !mobileLenErr;

  const plan = essPlan(f);
  // BUG_345: "Employee completes in ESS" reflects Settings > Invite — the
  // sections HR ticked there are exactly what the joiner must fill. Fall back
  // to the type/branch rules until the settings load. Overseas is optional.
  const essCardRows: [string, string][] = inviteSections.length
    ? inviteSections.map(s => [s, s === 'Overseas' ? 'Optional' : 'Required'] as [string, string])
    : (plan as [string, string][]);
  const essNotRequested = inviteCfg
    ? ['Personal', 'Address', 'Bank', 'Emergency', 'Health', 'Family', 'Nominees', 'Statutory', 'Overseas', 'Experience', 'Documents'].filter(s => !inviteSections.includes(s))
    : [];
  const mgrName = f.mgr ? f.mgr.split(' · ')[0] : '—';
  const name = `${f.first || 'First'} ${f.last || 'Last'}`;

  // ─── Employee ID preview — acts EXACTLY like the settings-defined series ───
  // Client-side mirror of the server generator (nextEmployeeCode in
  // src/lib/employee-module-rules.ts): pick the series for the employment
  // type, continue the running number after the last issued code, compose
  // prefix [+ department code] + padded number [+ suffix] with the series'
  // separator, and catch up with codes employees already hold so a number is
  // never previewed twice. Department participates only when the series has
  // "Include Department Code" ON (BUG_342).
  const seriesRows: SeriesInfo[] = useMemo(() => (Array.isArray(empCfg?.series) ? empCfg.series : []), [empCfg]);
  // Series picker — EXACT client mirror of pickSeries() on the server
  // (src/lib/employee-module-rules.ts): the employment type is normalised
  // with employmentTypeLabel() first, so Probation/Permanent follow the
  // Full-time series, Intern/Trainee the Intern series and Contract the
  // Contractors series — whatever the admin assigned in
  // /employees/settings → Employee Code. The generated ID the form previews
  // is the one the server keeps.
  const matchedSeries = useMemo(() => {
    if (!seriesRows.length) return null;
    const label = employmentTypeLabel(f.type).toLowerCase();
    const rawType = String(f.type || '').trim().toLowerCase();
    const active = (s: SeriesInfo) => s.isActive !== false;
    const byType = seriesRows.find((s: SeriesInfo) => {
      if (!active(s)) return false;
      const applies = seriesAppliesToTypes(String(s.appliesTo || ''));
      return applies.length > 0 && (applies.includes(label) || applies.includes(rawType));
    });
    if (byType) return byType;
    const wildcard = seriesRows.find(s => active(s) && seriesAppliesToAll(String(s.appliesTo || '')));
    if (wildcard) return wildcard;
    return seriesRows.find(s => /^default$/i.test(s.name || '')) || seriesRows[0];
  }, [seriesRows, f.type]);

  const idDeptCode = useMemo(() => {
    const s = matchedSeries;
    if (!s || !s.includeDepartmentCode || !f.dept) return null;
    const dep = (Array.isArray(empCfg?.departments) ? empCfg.departments : []).find(d => d.name === f.dept);
    return String(dep?.code || String(f.dept).slice(0, 3).toUpperCase()).slice(0, 4);
  }, [matchedSeries, empCfg, f.dept]);

  const idIssuedCodes = useMemo(() => {
    const s = matchedSeries;
    if (!s || !s.prefix) return [] as string[];
    const esc = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const sep = esc(s.separator || '-');
    let re: RegExp;
    try { re = new RegExp('^' + esc(s.prefix) + (s.includeDepartmentCode ? '[A-Z0-9]{0,4}' + sep : sep) + '(\\d+)' + (s.suffix ? esc(s.suffix) : '') + '$'); } catch { return []; }
    return (existingEmployees as { employeeId?: string }[])
      .map(e => String(e.employeeId || '').trim())
      .filter((code: string) => re.test(code))
      .sort();
  }, [matchedSeries, existingEmployees]);

  const empId = useMemo(() => {
    if (f.idMode === 'manual') return f.manualId.trim().toUpperCase();
    const s = matchedSeries;
    if (!s) return ''; // settings not loaded yet → keep the "select inputs" state
    if (!f.entity || !f.type || (s.includeDepartmentCode && !f.dept)) return '';
    // Continue after the series' last issued number (BUG_343)
    const floor = s.startNumber || 1;
    let seq = (s.lastIssuedNumber != null && s.lastIssuedNumber >= floor) ? s.lastIssuedNumber + 1 : floor;
    // Catch up with codes employees already hold (manual/legacy IDs included)
    let maxIssued = 0;
    for (const code of idIssuedCodes) {
      const m = code.match(/(\d+)\s*$/);
      if (m) { const n = parseInt(m[1], 10); if (Number.isFinite(n) && n > maxIssued) maxIssued = n; }
    }
    if (maxIssued >= seq) seq = maxIssued + 1;
    // Compose prefix [+ dept code] + padded number [+ suffix]
    const sep = s.separator || '-';
    const parts: string[] = [];
    if (s.prefix) parts.push(s.prefix);
    if (s.includeDepartmentCode && idDeptCode) parts.push(String(idDeptCode).toUpperCase());
    parts.push(String(seq).padStart(Math.max(1, s.digits || 4), '0'));
    let code = parts.join(sep);
    if (s.suffix) code += (code ? sep : '') + s.suffix;
    return code;
  }, [f.idMode, f.manualId, f.entity, f.type, f.dept, matchedSeries, idDeptCode, idIssuedCodes]);

  // Hints: what the series continues from + the last few codes it issued.
  const idFollowHint = useMemo(() => {
    if (idIssuedCodes.length) return `Following: ${idIssuedCodes.slice(-3).join(', ')}`;
    if (matchedSeries?.lastIssuedCode) return `Continues after the last issued code (${matchedSeries.lastIssuedCode})`;
    return '';
  }, [idIssuedCodes, matchedSeries]);

  // App origin for the previewed links. Empty during SSR; the preview modal that
  // shows the links is closed on the server, so there is no hydration mismatch.
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  // BUG_401 — the invitation preview is the REAL template data: the same
  // model builder the server uses for the email (subject, greeting, intro,
  // credential rows, complete-by date from "Profile Completion Due", sections
  // from Settings → Invite, onboarding-link validity, security note).
  const inviteModel = useMemo(() => buildInvitationEmailPreview({
    tenantName: companyName || '3Boxes HRMS',
    firstName: f.first || 'there',
    lastName: f.last || '',
    employeeId: empId || 'Generated on save',
    username: f.email || 'personal email',
    tempPassword: '•••••••• (generated on send)',
    onboardingLink: `${origin}/onboarding-portal?token=<secure token>`,
    loginUrl: `${origin}/login`,
    credentialExpiryDays: Number(inviteCfg?.expiryDays) || 7,
    tempValidity: typeof loginCfg?.tempValidity === 'string' ? loginCfg.tempValidity : null,
    completeBy: profileCompletionDueDate(f.dueDays, f.doj)?.label || null,
    sections: inviteSections,
  }), [companyName, f.first, f.last, f.email, f.dueDays, f.doj, empId, origin, inviteCfg, loginCfg, inviteSections]);

  const submit = async (mode: string) => {
    setTried(true);
    if (!valid) {
      toast(missing.length ? `${missing.length} mandatory field${missing.length > 1 ? 's' : ''} pending` : 'Enter a valid personal email', 'red');
      return;
    }
    if (mode === 'draft') { toast('Saved as draft — no Employee ID generated yet'); return; }

    setSubmitting(true);
    try {
      const officialEmail = f.workEmail || `${f.first.toLowerCase()}.${f.last.toLowerCase()}@${(companyName || 'marqaitech').toLowerCase().replace(/[^a-z]/g, '')}.com`;
      // BUG-01 fix: Resolve department/designation/branch/company IDs from the selected names
      // so the API gets UUIDs directly instead of relying on name resolution.
      const deptObj = deptObjs.find(d => d.name === f.dept);
      const desigObj = desigObjs.find(d => d.title === f.desig);
      const branchObj = branchObjs.find(b => b.name === f.branch);
      const companyObj = companies.find(c => c.name === f.entity);
      const payload = {
        // DYNAMIC Employee ID assignment (Settings → Employee Code):
        // Auto mode — the SERVER assigns the ID from the series configured for
        // the selected employment type (Probation / Intern / Contract /
        // Full-time) at the moment of creation. The preview shown above is
        // display-only — sending it could collide with a code another HR was
        // just handed. Manual mode — the typed ID is sent and uniqueness-
        // checked server-side.
        ...(f.idMode === 'manual'
          ? { employeeId: f.manualId.trim().toUpperCase() }
          : { employeeIdAuto: true }),
        salutation: f.salutation,
        firstName: f.first,
        middleName: f.middle,
        lastName: f.last,
        suffix: f.suffix,
        alias: f.alias,
        email: officialEmail,
        personalEmail: f.email,
        phone: f.mobile,
        dateOfJoining: f.doj,
        employmentType: f.type,
        employeeSubType: f.subType,
        department: f.dept,
        departmentId: deptObj?.id, // BUG-01: send UUID directly
        subDepartment: f.subDept,
        designation: f.desig,
        designationId: desigObj?.id, // BUG-01: send UUID directly
        reportingManager: f.mgr,
        branch: f.branch,
        branchId: branchObj?.id, // BUG-01: send UUID directly
        company: f.entity,
        companyId: companyObj?.id, // Send company UUID directly
        plant: f.plant,
        posting: f.posting,
        costCentre: f.cc,
        employeeCategory: f.category,
        grade: f.grade,
        skill: f.skill,
        isHOD: f.hod,
        // Bug sheet issue 1 — Notice Period from Employee Configuration
        // (Settings → Probation & Notice), per employment type.
        noticePeriodDays: noticeRowForType ? Number(noticeRowForType.noticeAfter) || undefined : undefined,
        // Contract / tenure
        contractor: f.contractor,
        contractStartDate: f.contractStart,
        contractEndDate: f.contractEnd,
        traineeEndDate: f.traineeEnd,
        probationDays: parseInt(f.probDays) || undefined,
        // Bug sheet issue 2 — Confirmation Date follows the configured mode:
        // 'auto' → calculated from the configured probation period (locked);
        // 'manual' → the date HR entered. Sent as probationEndDate so the
        // auto-created probation review lands on the right date.
        probationEndDate: confirmMode === 'auto' ? (autoConfirmDate || undefined) : (f.confirmDate || undefined),
        // Facilities
        punchApplicable: f.punch,
        transportMode: f.transport,
        busFacility: f.bus,
        pickupPoint: f.pickup,
        stayInCompany: f.stay,
        quarterCategory: f.qtr,
        roomNumber: f.room,
        entryDate: f.entry,
        exitDate: f.exit,
        canteenFree: f.canteenFree === 'Yes',
        afternoonRate: f.afternoonRate,
        eveningRate: f.eveningRate,
        wcCategory: f.wcCategory,
        // Payroll
        salaryCalculate: f.salaryCalc,
        payrollCurrency: f.currency,
        paymentMode: f.payMode,
        pfApplicable: f.pfOn,
        esiApplicable: f.esiOn,
        // Bug sheet issue 8 — ESI Number: digits only, max 17 digits.
        esiNumber: esiDigits || undefined,
        ggciNumber: f.ggci,
        edliNumber: f.edli,
        groupMediclaimNo: f.gmc,
        groupPersonalAccidentNo: f.gpa,
        salaryEmail: f.salaryEmail,
        // Access — the role KEY from the tenant-configured roles (bug sheet
        // issue 4): the backend stores it on the User account as-is.
        role: f.role || undefined,
        essLoginAccess: f.login,
        sendInvitation: f.invite,
        inviteDate: f.inviteDate,
        profileCompletionDue: f.dueDays,
        // Policies — the ID is sent so the policy is really assigned to the
        // employee record (bug sheet issue 9); names are kept for the audit
        // trail and server-side fallback resolution.
        leavePolicy: f.leave || undefined,
        leavePolicyId: (leavePolicies.find(p => p.name === f.leave) || {}).id || undefined,
        attendancePolicy: f.attendance || undefined,
        attendancePolicyId: (attendancePolicies.find(p => p.name === f.attendance) || {}).id || undefined,
        shift: f.shift || undefined,
        holidayCalendar: f.holiday || undefined,
        // Bug sheet issue 10 — the Approval Workflow field was removed from
        // Policies & Assignments; policy assignment happens directly, without
        // an approval workflow step.
        assets: f.assets,
        // Bug sheet issue 3 — Approver Configuration removed from the Add
        // Employee form; each module manages its own approvers in its own
        // configuration module.
        // Profile photo — saved directly with the new record
        avatar: avatar || null,
        // Status
        employeeStatus: 'pending_joining',
        status: 'active',
      };
      const res = await fetch(apiUrl('/api/employees'), {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // BUG_456 — duplicate mobile / same-name errors stay visible inline
        // (next to the field), not only as a transient toast.
        const msg = data.error || res.statusText || 'Failed to create employee';
        toast(`Failed: ${msg}`, 'red');
        setApiError(msg);
        setSubmitting(false);
        return;
      }
      setApiError(null);
      // BUG-15/16: Use the actual saved employee ID from the API response
      const savedEmployeeId = data.employeeId || data.employee?.employeeId || empId;
      const savedEmployeeDbId = data.employeeDbId || data.employee?.id || null;

      // BUG-20: For 'Save & Add Another', confirm the save before resetting
      if (mode === 'another') {
        toast(`Employee saved · ${savedEmployeeId}`, 'blue');
        // Reset the form for the next employee
        setF(INIT);
        setTried(false);
        setDone(null);
        setAvatar(null);
        setSubmitting(false);
        // Show a brief confirmation that the previous employee was saved
        setTimeout(() => toast('Ready for next employee', 'blue'), 500);
        return;
      }

      setDone({
        id: savedEmployeeId,
        dbId: savedEmployeeDbId,
        mode,
        name,
        email: f.email,
        doj: f.doj,
        invitation: data.invitation || null,
        message: data.message || null,
      });
      toast(data.message || `Employee created · ${savedEmployeeId}`);
    } catch (e) {
      toast(`Error: ${(e as Error).message || 'Failed to create employee'}`, 'red');
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => { setF(INIT); setTried(false); setDone(null); setAvatar(null); };

  return (
    <div className="content-in">
      <PageHeader icon="userPlus" title="Add Employee"
        sub="Enter only what HR needs to create the record — the employee completes personal, statutory and document details in ESS"
        actions={<>
          <Btn icon="upload" onClick={() => router.push('/employees/bulk-import')}>Bulk Import</Btn>
          <Btn icon="file" onClick={() => submit('draft')}>Save Draft</Btn>
        </>} />

      {/* Steps banner */}
      <div className="ae-steps">
        {[['HR creates employee', 'You are here'], ['Employee ID generated', 'Automatic'], ['Invitation sent', 'Personal email'], ['Employee completes profile', 'In ESS'], ['Documents uploaded', 'In ESS'], ['HR verifies', 'Onboarding tracker →'], ['Employee activated', 'HR Head approval']].map(([t, s], i) => (
          <div key={t} className={`ae-st ${i === 0 ? 'on' : ''}`}><span>{i + 1}</span><div><b>{t}</b><small>{s}</small></div></div>
        ))}
      </div>

      <div className="cols-2-1 ae">
        <div className="stack">
          {/* 1. Basic */}
          <Card title={<><span className="ae-n">1</span>Basic Information</>} sub="Used to identify the employee and send the onboarding invitation">
            <div className="ae-photo-row">
              <ProfileAvatar
                name={`${f.first || ''} ${f.last || ''}`.trim() || 'New Employee'}
                photo={avatar}
                canEdit
                onUpload={(d: string) => { setAvatar(d); toast('Photo attached — saved with the employee'); }}
                onRemove={() => setAvatar(null)}
                style={{ width: 84, height: 84, borderRadius: 22, fontSize: 26, borderWidth: 3 }}
              />
              <div className="ae-photo-meta">
                <b>Employee photo</b>
                <span className="muted xs">JPG / PNG / GIF up to 5MB — auto-compressed. Optional now; the employee can also upload it in ESS.</span>
                {avatar && <Btn small variant="ghost" icon="trash" onClick={() => setAvatar(null)}>Remove photo</Btn>}
              </div>
            </div>
            <Grid cols={3}>
              <Field label="Salutation" req>
                <DD value={f.salutation} onChange={set('salutation')} options={['Mr.', 'Ms.', 'Mrs.', 'Dr.']} err={bad('salutation')} />
                <Err show={bad('salutation')}>Required</Err>
              </Field>
              <Field label="First Name" req>
                <input className={`inp ${bad('first') ? 'err' : ''}`} value={f.first} onChange={ev('first')} placeholder="e.g. Ananya" maxLength={26} />
                <Err show={bad('first')}>First name is required</Err>
              </Field>
              <Field label="Middle Name" hint="Optional"><input className="inp" value={f.middle} onChange={ev('middle')} maxLength={26} /></Field>
              <Field label="Last Name" req>
                <input className={`inp ${bad('last') ? 'err' : ''}`} value={f.last} onChange={ev('last')} placeholder="e.g. Rao" />
                <Err show={bad('last')}>Last name is required</Err>
              </Field>
              <Field label="Suffix" hint="Optional · e.g. Jr."><input className="inp" value={f.suffix} onChange={ev('suffix')} maxLength={15} /></Field>
              <Field label="Alias" hint="Optional · known as"><input className="inp" value={f.alias} onChange={ev('alias')} maxLength={26} /></Field>
              <Field label="Employee Status" hint="System default"><div className="locked st"><Icon name="clock" size={13} /><span>Pending Joining</span></div></Field>
              <Field label="Personal Email ID" req span={2}>
                <input className={`inp ${(bad('email') || (f.email && !emailFmt)) ? 'err' : ''}`} value={f.email} onChange={ev('email')} placeholder="name@gmail.com" />
                {f.email && !emailFmt && <span className="ferr"><Icon name="alert" size={11} />Enter a valid email format</span>}
                {f.email && emailFmt && <span className="fok"><Icon name="check" size={11} stroke={3} />Valid · invitation will be sent here</span>}
                {!f.email && <Err show={bad('email')}>Personal email is required to send the invite</Err>}
              </Field>
              <Field label="Mobile Number" req={mobileInviteOn} hint={smsInviteOn ? 'Optional · SMS invite' : mobileInviteOn ? 'Required · WhatsApp invite' : 'Optional'}>
                {/* BUG_456 — digits only (non-digits stripped as typed), max 10;
                    inline error when the number is not exactly 10 digits or the
                    server rejected it as a duplicate. */}
                <input
                  className={`inp ${mobileInvalid ? 'err' : ''}`}
                  value={f.mobile}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => set('mobile')(String(e.target.value || '').replace(/\D/g, '').slice(0, 10))}
                  maxLength={10}
                  inputMode="numeric"
                  placeholder="10 digits"
                />
                {mobileApiError
                  ? <span className="ferr"><Icon name="alert" size={11} />{mobileApiError}</span>
                  : mobileLenErr
                    ? <span className="ferr"><Icon name="alert" size={11} />{`Mobile number must be 10 digits (${mobileDigits.length} entered)`}</span>
                    : mobileDigits.length === 10
                      ? <span className="fok"><Icon name="check" size={11} stroke={3} />Valid 10-digit mobile number</span>
                      : (!f.mobile && <Err show={bad('mobile')}>Mobile number is required for SMS / WhatsApp invites</Err>)}
              </Field>
            </Grid>
          </Card>

          {/* 2. Employment */}
          <Card title={<><span className="ae-n">2</span>Employment Information</>} sub="Selected from configured master data">
            <Grid cols={3}>
              <Field label="Date of Joining" req>
                <input type="date" className={`inp ${bad('doj') ? 'err' : ''}`} value={f.doj} onChange={ev('doj')} />
                <Err show={bad('doj')}>Required</Err>
              </Field>
              <Field label="Employment Type" req>
                <DD value={f.type} onChange={set('type')} options={EMP_TYPES} err={bad('type')} placeholder="Select type" />
                <Err show={bad('type')}>Required</Err>
              </Field>
              <Field label="Employee Sub Type" req hint={f.type ? `Sub types of ${f.type}` : 'Select employment type first'}>
                <DD value={f.subType} onChange={set('subType')} options={SUB_TYPES[f.type] || []} disabled={!f.type} err={bad('subType')} />
                <Err show={bad('subType')}>Required</Err>
              </Field>
              {/* Company module parity — departments come from the same API as
                  Company → Departments; no hardcoded fallback. */}
              <Field label="Department" req hint={deptNames.length ? undefined : 'No departments configured — add them in Company → Departments'}>
                <DD value={f.dept} onChange={set('dept')} options={deptNames} err={bad('dept')} placeholder={deptNames.length ? 'Select department' : 'No departments configured'} />
                <Err show={bad('dept')}>Required</Err>
              </Field>
              {/* Sub Department — now loaded from API (child departments) */}
              <Field label="Sub Department" hint="Optional · based on department">
                <DD value={f.subDept} onChange={set('subDept')} options={subDeptOptions.length > 0 ? subDeptOptions : ['General']} disabled={!f.dept} placeholder="Select if applicable" />
              </Field>
              {/* Company module parity — designations come from the same API as
                  Company → Designations, filtered to the selected department. */}
              <Field label="Designation" req hint={!desigNames.length ? 'No designations configured — add them in Company → Designations' : (f.dept ? `Showing roles in ${f.dept}` : 'Select a department first')}>
                <DD value={f.desig} onChange={set('desig')} options={desigOptions} disabled={!f.dept} err={bad('desig')} placeholder={desigOptions.length ? 'Select designation' : 'No designations configured'} />
                <Err show={bad('desig')}>Required</Err>
              </Field>
              {/* Company module parity — Grades derive from designation levels
                  exactly like Company → Grades (E1 Junior / E2 Mid / E3 Senior /
                  M1 Manager). No hardcoded grade list. */}
              <Field label="Grade" req hint={gradeOptions.length ? 'From Company → Grades (designation levels)' : 'No grades yet — grades derive from designation levels in Company → Designations'}>
                <DD value={f.grade} onChange={set('grade')} options={gradeOptions} err={bad('grade')} placeholder={gradeOptions.length ? 'Select grade' : 'No grades derived yet'} />
                <Err show={bad('grade')}>Required</Err>
              </Field>
              <Field label="Skill" req>
                <DD value={f.skill} onChange={set('skill')} options={SKILLS} err={bad('skill')} />
                <Err show={bad('skill')}>Required</Err>
              </Field>
              <TglF label="Head of Department (HOD)" value={f.hod} onChange={set('hod')} on="Yes — HOD" off="No" />
              <Field label="Reporting Manager" req span={3}>
                <DD value={f.mgr} onChange={set('mgr')} options={managers.length ? managers : ['Select from employee list']} err={bad('mgr')} placeholder="Search or select manager" />
                <Err show={bad('mgr')}>Required for reporting hierarchy</Err>
              </Field>
            </Grid>
          </Card>

          {/* 2b. Tenure, Probation & Contract */}
          <Card title={<><span className="ae-n">2b</span>Tenure, Probation & Contract</>} sub={f.type ? `Rules applied for ${f.type}` : 'Fields switch on or off based on the employment type'}>
            <Grid cols={3}>
              {(f.type === 'Contract' || f.type === 'Casual') && (
                <Field label="Contractor" req>
                  <DD value={f.contractor} onChange={set('contractor')} options={vendors.length > 0 ? vendors.map(v => v.name) : CONTRACTORS} err={bad('contractor')} placeholder="Select vendor/contractor" />
                </Field>
              )}
              {['Contract', 'Casual', 'Apprentice', 'Consultant'].includes(f.type) && (
                <>
                  <Field label="Contract Start Date" req><input type="date" className="inp" value={f.contractStart || f.doj} onChange={ev('contractStart')} /></Field>
                  <Field label="Contract End Date" req hint="Renewal reminder 30 days before"><input type="date" className="inp" value={f.contractEnd} onChange={ev('contractEnd')} /></Field>
                </>
              )}
              {['Trainee', 'Apprentice', 'Intern'].includes(f.type) && (
                <Field label="Trainee / Training End Date" req hint="365 days from DOJ (editable)"><input type="date" className="inp" value={f.traineeEnd} onChange={ev('traineeEnd')} /></Field>
              )}
              {/* Bug sheet issue 1 — Notice Period is auto-populated from the
                  company's own configuration (Employee Configuration →
                  Probation & Notice) based on the selected employment type.
                  No hardcoded notice period. */}
              {f.type && noticeLabel && (
                <Field label="Notice Period" hint="Auto-filled from Employee Configuration → Probation & Notice">
                  <div className="locked"><Icon name="hourglass" size={13} /><span>{noticeLabel}</span></div>
                </Field>
              )}
              {/* BUG-19: Probation type also gets probation period fields */}
              {['Permanent', 'Probation', 'Part-time', 'Trainee'].includes(f.type) && (
                <>
                  <Field label="Probation Period" hint="Starts from date of joining"><DD value={f.probDays} onChange={set('probDays')} options={probDayOptions} /></Field>
                  {/* Bug sheet issue 2 — Confirmation Date follows the configured
                      mode: automatic calculation from the configured probation
                      period (locked), or manual entry (editable by HR). */}
                  {confirmMode === 'manual' ? (
                    <Field label="Confirmation Date" hint="Manual mode — enter the confirmation date">
                      <input type="date" className="inp" value={f.confirmDate} onChange={ev('confirmDate')} />
                    </Field>
                  ) : (
                    <Field label="Confirmation Date" hint={`Auto-calculated · DOJ + ${cfgProbMonths || '—'} months (configured probation)`}>
                      <div className="locked"><Icon name="calendar" size={13} /><span>{autoConfirmDate ? fmtConfDate(autoConfirmDate) : (f.doj ? 'Needs configured probation period' : 'Needs date of joining')}</span></div>
                    </Field>
                  )}
                </>
              )}
            </Grid>
          </Card>

          {/* 3. Company mapping */}
          <Card title={<><span className="ae-n">3</span>Company Mapping</>} sub="HR maps the employee to a company — it drives the Employee ID prefix, payroll entity and statutory registration">
            <Grid cols={3}>
              {/* BUG-05: Plant is now OPTIONAL */}
              <Field label="Plant" hint="Optional · defaults to primary plant">
                <DD value={f.plant} onChange={set('plant')} options={['Plant 1 — Hyderabad (Unit I)', 'Plant 2 — Pune (Unit II)']} placeholder="Select if applicable" />
              </Field>
              <Field label="Company / Legal Entity" req hint={!companies.length && !companyName ? 'No companies configured — add them in Company → Companies' : (f.entity ? `ID prefix: ${f.entity.slice(0, 2).toUpperCase()}` : 'No default — HR must select')}>
                <DD value={f.entity} onChange={set('entity')} options={companies.map(c => c.name)} err={bad('entity')} placeholder={companies.length ? 'Select company' : 'No companies configured'} />
                <Err show={bad('entity')}>Map the employee to a company</Err>
              </Field>
              {/* Company module parity — branches come from the same API as
                  Company → Branches; no hardcoded fallback. */}
              <Field label="Branch / Work Location" req hint={branchNames.length ? undefined : 'No branches configured — add them in Company → Branches'}>
                <DD value={f.branch} onChange={set('branch')} options={branchNames} err={bad('branch')} placeholder={branchNames.length ? 'Select branch' : 'No branches configured'} />
                <Err show={bad('branch')}>Required</Err>
              </Field>
              <Field label="Cost Centre" hint="Optional"><DD value={f.cc} onChange={set('cc')} options={COST_CENTRES} placeholder="Select if known" /></Field>
              {/* BUG-05: Posting At is now OPTIONAL */}
              <Field label="Posting At" hint="Optional · shop / line / office within branch">
                <input className="inp" value={f.posting} onChange={ev('posting')} maxLength={26} placeholder="e.g. Assembly Line 2" />
              </Field>
              <Field label="Employment Category"><DD value={f.category} onChange={set('category')} options={EMP_CATEGORIES} placeholder="If applicable" /></Field>
            </Grid>
          </Card>

          {/* Employee ID — 2026-12-18: the preview now follows the series
              defined in Employee Settings (prefix, separator, digits, suffix,
              department code, running number continuing the last issued),
              mirroring the server-side generator exactly. While the settings
              load the card shows a loading note instead of options that may
              contradict the tenant configuration. */}
          <Card title={<><span className="ae-n"><Icon name="idcard" size={12} /></span>Employee ID</>} sub={matchedSeries ? (f.type ? <>Series: {matchedSeries.name} — assigned to &ldquo;{employmentTypeLabel(f.type)}&rdquo; types in Settings &gt; Employee Code · the final ID is assigned by the server on save</> : `Series: ${matchedSeries.name} — from Settings > Employee Code`) : 'Generated from the series configured in Employee Settings'}
            actions={!cfgLoaded ? <span className="muted xs"><span className="spin" style={{ display: 'inline-block', width: 11, height: 11, border: '2px solid #dbe7df', borderTopColor: '#16a34a', borderRadius: '50%', marginRight: 6 }} />Loading Employee Settings…</span>
            : <div className="radios">{(allowManualOverride ? [['auto', 'Auto (series)'], ['manual', 'Enter manually']] : [['auto', 'Auto (series)']]).map(([k, l]) =>
              <span key={k} className={`rad ${f.idMode === k ? 'on' : ''}`} onClick={() => set('idMode')(k)}><i />{l}</span>)}</div>}>
            {!cfgLoaded ? (
              <div className="idg-wait">
                <Icon name="refresh" size={15} />
                <div><b>Reading the Employee ID rules from Settings…</b>
                  <div className="muted xs" style={{ marginTop: 3 }}>The card will follow the series, manual-override and department rules defined in Employee Settings.</div></div>
              </div>
            ) : (
              <>
            {!allowManualOverride && <div className="info-b" style={{ marginBottom: 12 }}><Icon name="lock" size={14} /><div>Manual entry is disabled — Settings &gt; Employee Code has &quot;Allow manual override&quot; OFF.</div></div>}
            {f.idMode === 'auto' && !empId ? (
              <div className="idg-wait">
                <Icon name="info" size={15} />
                <div><b>ID is generated once these are selected</b>
                  <div className="idg-need">{[['Company', f.entity], ['Employment type', f.type], ...(matchedSeries?.includeDepartmentCode ? [['Department', f.dept]] : [])].map(([l, v]) =>
                    <span key={l} className={v ? 'ok' : ''}><Icon name={v ? 'check' : 'clock'} size={11} stroke={2.6} />{l}</span>)}</div></div>
              </div>
            ) : f.idMode === 'manual' ? (
              <Grid cols={3}>
                <Field label="Employee ID" req span={2} hint={empId ? `Suggested from series: ${empId}` : 'Must follow a configured series format'}>
                  <input className="inp mono" value={f.manualId} onChange={ev('manualId')} placeholder={empId || 'e.g. MQ-SD-0054'} />
                </Field>
                <Field label="Reason" hint="Logged in edit log"><DD value={f.idReason} onChange={set('idReason')} options={['Rejoining employee', 'Migrated from old HRMS', 'Client-mandated ID', 'Other']} placeholder="Select reason" /></Field>
              </Grid>
            ) : (
              <div className="idg">
                <div className="idg-out">
                  <span className="muted xs">Will be assigned on save{idFollowHint ? ` · ${idFollowHint}` : ''}</span>
                  <b className="mono">{empId}</b>
                </div>
              </div>
            )}
              </>
            )}
          </Card>

          {/* Optional */}
          <Card title={<><span className="ae-n o">+</span>Optional Details</>} sub="Fill only if already available — can be added later"
            actions={<Btn small variant="ghost" icon={showOpt ? 'down' : 'right'} onClick={() => setShowOpt(!showOpt)}>{showOpt ? 'Hide' : 'Show'}</Btn>}>
            {showOpt ? <Grid cols={4}>
              <Field label="Company Email ID" span={2} hint="Leave blank to auto-create firstname.l@marqaitech.com">
                <input className="inp" value={f.workEmail} onChange={ev('workEmail')} placeholder={f.first ? `${f.first.toLowerCase()}.${(f.last[0] || 'x').toLowerCase()}@marqaitech.com` : 'name@marqaitech.com'} />
              </Field>
              <Field label="Salary Email ID" hint="Payslips sent here"><input className="inp" value={f.salaryEmail} onChange={ev('salaryEmail')} placeholder="Defaults to company email" /></Field>
            </Grid> : <div className="muted xs">Company email and salary email.</div>}
          </Card>

          {/* 5. Attendance, Transport & Facilities */}
          <Card title={<><span className="ae-n">5</span>Attendance, Transport & Facilities</>} sub="Dependent fields enable only when the parent option is switched on">
            <Grid cols={4}>
              <TglF label="Punch Applicable" value={f.punch} onChange={set('punch')} on="Yes — biometric" />
              <Field label="Mode of Transport"><DD value={f.transport} onChange={set('transport')} options={['Own vehicle', 'Company bus', 'Public transport', 'Walk']} /></Field>
              <TglF label="Bus Facility" value={f.bus} onChange={set('bus')} on="Yes" />
              <Field label="Pick-up Point" req={f.bus}>
                <input className="inp" value={f.pickup} onChange={ev('pickup')} placeholder="e.g. Kukatpally stop" disabled={!f.bus} />
              </Field>
              <TglF label="Stay in Company" value={f.stay} onChange={set('stay')} on="Yes — quarters" />
              <Field label="Quarter Category" req={f.stay}><DD value={f.qtr} onChange={set('qtr')} options={['Type A — Family', 'Type B — Single', 'Hostel / Dorm']} disabled={!f.stay} /></Field>
              <Field label="Room Number" req={f.stay}><input className="inp" value={f.room} onChange={ev('room')} maxLength={6} disabled={!f.stay} /></Field>
              {/* Bug sheet issue 7 — both Entry and Exit date pickers are
                  functional: no disabled lock, valid dates selectable. */}
              <Field label="Entry Date" req={f.stay}><input type="date" className="inp" value={f.entry} onChange={ev('entry')} /></Field>
              <Field label="Exit Date" req={f.stay}><input type="date" className="inp" value={f.exit} onChange={ev('exit')} /></Field>
              <TglF label="Canteen Free" value={f.canteenFree === 'Yes'} onChange={(v: boolean) => set('canteenFree')(v ? 'Yes' : 'No')} on="Yes — free" off="No — chargeable" />
              <Field label="Afternoon Rate (₹)"><input type="number" className="inp" value={f.afternoonRate} onChange={ev('afternoonRate')} disabled={f.canteenFree === 'Yes'} /></Field>
              <Field label="Evening Rate (₹)"><input type="number" className="inp" value={f.eveningRate} onChange={ev('eveningRate')} disabled={f.canteenFree === 'Yes'} /></Field>
              <Field label="WC Category"><DD value={f.wcCategory} onChange={set('wcCategory')} options={['WC-1 Shop floor', 'WC-2 Machine operator', 'WC-3 Loading / Driver']} disabled={f.subType !== 'Worker'} /></Field>
            </Grid>
          </Card>

          {/* 6. Payroll & Company Statutory */}
          <Card title={<><span className="ae-n">6</span>Payroll & Company Statutory</>} sub="Company-assigned numbers. PAN, Aadhaar, UAN, bank account are filled by the employee in ESS.">
            <Grid cols={4}>
              <TglF label="Salary Calculate" value={f.salaryCalc} onChange={set('salaryCalc')} on="Include in payroll" off="Excluded" />
              <Field label="Payroll Currency"><DD value={f.currency} onChange={set('currency')} options={['INR — Indian Rupee', 'AED — UAE Dirham', 'USD — US Dollar']} disabled={!f.salaryCalc} /></Field>
              <Field label="Payment Mode" hint={f.payMode === 'Bank Transfer' ? 'Employee adds bank details in ESS' : 'Bank section hidden in ESS'}><DD value={f.payMode} onChange={set('payMode')} options={['Bank Transfer', 'Cash', 'Cheque']} disabled={!f.salaryCalc} /></Field>
              <div />
              <TglF label="PF Applicable" value={f.pfOn} onChange={set('pfOn')} on="Yes" disabled={f.type === 'Consultant'} hint={f.type === 'Consultant' ? 'Not for consultants' : ''} />
              <Field label="PF Number" hint="Generated from plant PF sub code"><div className="locked"><Icon name="lock" size={13} /><span>{f.plant ? `TS/HYD/0045821/000/####` : 'Select plant'}</span></div></Field>
              <TglF label="ESI Applicable" value={f.esiOn} onChange={set('esiOn')} on="Yes" hint="Gross ≤ ₹21,000" />
              {/* Bug sheet issue 8 — ESI Number accepts digits only, never more
                  than 17, with a validation message when exceeded. */}
              <Field label="ESI Number" hint="If new — HR registers on ESIC · 17-digit IP number">
                <input
                  className={`inp ${esiInvalid ? 'err' : ''}`}
                  placeholder="17-digit IP number"
                  inputMode="numeric"
                  value={f.esiNumber}
                  disabled={!f.esiOn}
                  maxLength={17}
                  onChange={(e) => set('esiNumber')(e.target.value.replace(/\D/g, '').slice(0, 17))}
                />
                {esiTooLong && <span className="ferr"><Icon name="alert" size={11} />ESI number cannot exceed 17 digits</span>}
                {!esiTooLong && esiHasNonDigits && <span className="ferr"><Icon name="alert" size={11} />ESI number accepts digits only</span>}
                {f.esiOn && esiDigits.length === 17 && !esiInvalid && <span className="fok"><Icon name="check" size={11} stroke={3} />Valid 17-digit ESI IP number</span>}
              </Field>
              <Field label="GGCI Number"><input className="inp" value={f.ggci} onChange={ev('ggci')} placeholder="Group gratuity" /></Field>
              <Field label="EDLI Number"><input className="inp" value={f.edli} onChange={ev('edli')} /></Field>
              <Field label="Group Mediclaim No."><input className="inp" value={f.gmc} onChange={ev('gmc')} /></Field>
              <Field label="Group Personal Accident No."><input className="inp" value={f.gpa} onChange={ev('gpa')} /></Field>
            </Grid>
          </Card>

          {/* Bug sheet issue 3 — the Approver Configuration section was removed
              completely from Employee Management. Each module manages its own
              approval requirements and approver settings inside its own
              configuration module; there is no common approver dependency here. */}

          {/* 7. Access & Invitation — renumbered 4 → 7 now that Approver
              Configuration is removed (bug sheet issues 3 + 5) */}
          <Card title={<><span className="ae-n">7</span>Access & Invitation</>} sub="Login and welcome email to the personal email ID">
            <Grid cols={3}>
              <Field label="Employee Role" req hint="Roles configured in Tenant Management">
                <div className="sel">
                  <select className={`inp ${bad('role') ? 'err' : ''}`} value={f.role} onChange={ev('role')}>
                    <option value="" disabled>{rolesLoading ? 'Loading roles…' : 'Select role'}</option>
                    {/* Bug sheet issue 4 — only the roles configured under
                        Tenant Management (RBAC Role table) are listed. */}
                    {roles.map((r: { key: string; label?: string; name?: string }) => <option key={r.key} value={r.key}>{r.label || r.name}</option>)}
                  </select>
                  <Icon name="down" size={14} />
                </div>
                {!rolesLoading && roles.length === 0 && (
                  <span className="ferr"><Icon name="alert" size={11} />No roles configured yet — create them in Tenant Management (RBAC Roles), then they appear here.</span>
                )}
                <Err show={bad('role')}>Required</Err>
              </Field>
              <Field label="Profile Completion Due" hint="Complete-by date goes into the invitation email; reminders sent until submitted">
                <DD value={f.dueDays} onChange={set('dueDays')} options={[...PROFILE_COMPLETION_DUE_OPTIONS]} />
              </Field>
              <Field label="ESS Login Access">
                <div className="tgl-inline" onClick={() => set('login')(!f.login)}><span className={`tgl ${f.login ? 'on' : ''}`}><i /></span>{f.login ? 'Enabled on creation' : 'Disabled'}</div>
              </Field>
              {/* Bug sheet issue 6 — the invitation follows the selected radio
                  exactly: "Send now" sends immediately; "Schedule" sends on the
                  chosen date (server sweeps due invitations); "Don't send yet"
                  sends nothing. No automatic immediate send. */}
              <Field label="Send Invitation" span={2} hint={f.invite === 'now' ? 'Email goes out immediately on save' : f.invite === 'schedule' ? 'Email goes out on the selected date' : 'No invitation email will be sent'}>
                <div className="radios">{[['now', 'Send now'], ['schedule', 'Schedule'], ['later', "Don't send yet"]].map(([k, l]) =>
                  <span key={k} className={`rad ${f.invite === k ? 'on' : ''}`} onClick={() => set('invite')(k)}><i />{l}</span>)}</div>
              </Field>
              {f.invite === 'schedule'
                ? <Field label="Send On" hint={f.inviteDate ? `Scheduled for ${new Date(f.inviteDate).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : 'Pick the exact date & time to send'}>
                  <input type="datetime-local" className="inp" value={f.inviteDate} onChange={ev('inviteDate')} />
                </Field>
                : <Field label="Invitation Email"><Btn icon="eye" onClick={() => setPreview(true)}>Preview email</Btn></Field>}
            </Grid>
          </Card>

          {/* Policies & Assignments — bug sheet issues 9 + 10: every dropdown
              fetches the policies actually configured in its own module (Leave
              → /api/leave-policy-rules, Attendance → /api/attendance-policy-rules,
              Shifts → /api/shifts, Holidays → /api/holidays). No dummy/default
              policies. The Approval Workflow requirement is removed — selecting
              a policy assigns it to the employee directly. */}
          <Card title={<><span className="ae-n o"><Icon name="settings" size={12} /></span>Policies & Assignments</>} sub="Policies created in each module — assignment happens directly, no approval workflow"
            actions={<Btn small variant="ghost" icon={showCfg ? 'down' : 'right'} onClick={() => setShowCfg(!showCfg)}>{showCfg ? 'Hide' : 'Review defaults'}</Btn>}>
            {showCfg ? <Grid cols={3}>
              <Field label="Leave Policy" hint={leavePolicies.length ? `${leavePolicies.length} policies from the Leave module` : 'No leave policies configured — create one in Leave → Configuration'}>
                <DD value={f.leave} onChange={set('leave')} options={leavePolicies.map(p => p.name)} placeholder={leavePolicies.length ? 'Select leave policy' : 'No leave policies configured'} />
              </Field>
              <Field label="Attendance Policy" hint={attendancePolicies.length ? `${attendancePolicies.length} policies from the Attendance module` : 'No attendance policies configured — create one in Attendance → Policies'}>
                <DD value={f.attendance} onChange={set('attendance')} options={attendancePolicies.map(p => p.name)} placeholder={attendancePolicies.length ? 'Select attendance policy' : 'No attendance policies configured'} />
              </Field>
              <Field label="Shift" hint={shifts.length ? `${shifts.length} shifts configured` : 'No shifts configured — create one in Attendance → Shifts'}>
                <DD value={f.shift} onChange={set('shift')} options={shifts.map(s => s.name)} placeholder={shifts.length ? 'Select shift' : 'No shifts configured'} />
              </Field>
              <Field label="Holiday Calendar" hint={holidayCalendars.length ? `${holidayCalendars.length} calendars configured` : 'No holiday calendars configured — create one in Attendance → Holidays'}>
                <DD value={f.holiday} onChange={set('holiday')} options={holidayCalendars} placeholder={holidayCalendars.length ? 'Select holiday calendar' : 'No holiday calendars configured'} />
              </Field>
              {/* Bug sheet issue 3 + 10 — no approval workflow dependency here. */}
              {/* BUG-08: Dynamic Asset Allocation — HR can add custom asset types */}
              <Field label="Asset Allocation" span={3} hint="Click assets to allocate · type below to add a new asset type">
                <Chips options={assetOptions} value={f.assets} onChange={set('assets')} />
                <div className="row g8 mt8">
                  <input
                    className="inp"
                    style={{ height: 34, maxWidth: 200 }}
                    value={newAsset}
                    onChange={(e) => setNewAsset(e.target.value)}
                    placeholder="Add custom asset type…"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newAsset.trim()) {
                        e.preventDefault();
                        const v = newAsset.trim();
                        if (!assetOptions.includes(v)) {
                          setAssetOptions([...assetOptions, v]);
                          toast(`Asset type "${v}" added`, 'blue');
                        }
                        setNewAsset('');
                      }
                    }}
                  />
                  <Btn small icon="plus" onClick={() => {
                    if (newAsset.trim()) {
                      const v = newAsset.trim();
                      if (!assetOptions.includes(v)) {
                        setAssetOptions([...assetOptions, v]);
                        toast(`Asset type "${v}" added`, 'blue');
                      }
                      setNewAsset('');
                    }
                  }}>Add Asset Type</Btn>
                </div>
              </Field>
            </Grid> : <div className="cfg-sum">
              {[['Leave', f.leave || '—'], ['Attendance', f.attendance || '—'], ['Shift', f.shift || '—'], ['Holiday', f.holiday || '—'], ['Assets', f.assets.length ? f.assets.join(', ') : 'None']].map(([k, v]) => <span key={k}><em>{k}</em>{v}</span>)}
            </div>}
          </Card>

          {/* BUG_456/428 — server-side rejections that are not about the mobile
              field (same-name employee, duplicate personal email…) stay visible
              here until the form is edited, instead of vanishing with the toast. */}
          {apiError && !mobileApiError && (
            <div style={{ border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', borderRadius: 8, padding: '10px 14px', fontSize: 12, display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              <Icon name="alert" size={14} />
              <div>{apiError}</div>
            </div>
          )}
          <div className="ffoot ae-foot card">
            <span className="muted xs">{filled}/{RK.length} mandatory fields · <em className="req">*</em> required</span>
            <div className="row g8">
              <Btn onClick={reset}>Cancel</Btn>
              <Btn onClick={() => submit('another')}>Save & Add Another</Btn>
              <Btn variant="primary" icon={f.invite === 'later' ? 'check' : 'send'} disabled={submitting} onClick={() => submit('invite')}>
                {submitting ? 'Creating…' : f.invite === 'later' ? 'Create Employee' : f.invite === 'schedule' ? 'Create & Schedule Invite' : 'Create & Send Invite'}
              </Btn>
            </div>
          </div>
        </div>

        {/* Right rail */}
        <div className="stack ae-rail">
          <Card>
            <div className="ae-card-prev">
              <Avatar name={name} size={46} />
              <div className="f1"><b>{name}</b><span>{f.desig || 'Designation'} · {f.dept || 'Department'}</span></div>
            </div>
            <dl className="mini">
              <dt>Employee ID</dt><dd className="mono">{empId || '—'}</dd>
              <dt>Company</dt><dd>{f.entity || '—'}</dd>
              <dt>Joining</dt><dd>{f.doj ? new Date(f.doj).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</dd>
              <dt>Type</dt><dd>{f.type || '—'}{f.subType ? ` · ${f.subType}` : ''}</dd>
              <dt>Manager</dt><dd>{mgrName}</dd>
              <dt>Location</dt><dd>{f.branch || '—'}</dd>
              <dt>Status</dt><dd><Badge tone="amber">Pending Joining</Badge></dd>
            </dl>
            <div className="wz-prog" style={{ padding: '14px 0 0', marginTop: 14 }}>
              <div className="row jb xs muted"><span>Mandatory fields</span><b>{filled}/{RK.length}</b></div>
              <div className="bar"><i style={{ width: `${filled / RK.length * 100}%` }} /></div>
            </div>
          </Card>
          <Card title="Employee completes in ESS" sub={inviteSections.length ? `From Settings > Invite — ${inviteSections.length} section${inviteSections.length === 1 ? '' : 's'} the joiner fills` : (f.type ? `Based on ${f.type}${f.branch ? ' · ' + f.branch : ''}` : 'Rules apply once type & location are set')}>
            <div className="ess-plan">{essCardRows.map(([s, r]: [string, string]) => <div key={s}><span>{s}</span><Badge tone={r === 'Required' ? 'green' : r === 'Optional' ? 'blue' : 'gray'}>{r}</Badge></div>)}</div>
            {inviteSections.length > 0 && essNotRequested.length > 0 && (
              <div className="muted xs" style={{ marginTop: 10 }}>Not requested: {essNotRequested.join(', ')}</div>
            )}
            <div className="info-b mt16"><Icon name="lock" size={15} /><div>Employee ID, joining date, department and reporting manager stay HR-controlled. The employee sees them read-only.</div></div>
          </Card>
          <Card title="Who fills what" sub="Segregated as per the design document">
            <ul className="own-list">
              {['Name, salutation, alias', 'Personal email & mobile', 'Plant, branch, posting', 'Type, sub type, dept, sub dept', 'Designation, grade, skill, HOD', 'Contract / trainee / probation dates', 'Payroll, PF / ESI / GGCI / EDLI / GMC / GPA', 'Notice & confirmation dates (from configuration)'].map(x => <li key={x}><Icon name="briefcase" size={12} />{x}</li>)}
            </ul>
            <div className="muted xs" style={{ marginTop: 8, fontWeight: 600 }}>Employee fills in ESS:</div>
            <ul className="own-list">
              {['DOB, gender, marital status, photo', 'Permanent & present address', 'Bank account & IFSC', 'PAN, Aadhaar, UAN, passport, DL', 'Experience & education', 'Documents'].map(x => <li key={x}><Icon name="user" size={12} />{x}</li>)}
            </ul>
          </Card>
        </div>
      </div>

      {/* Invitation preview — BUG-11: show credentials. BUG_401: rendered from the
          SAME model the server emails (src/lib/invitation-email.ts) — subject,
          wording, credential rows, complete-by date and sections — never a
          static mock. */}
      <Modal open={preview} onClose={() => setPreview(false)} w={600} title="Invitation email preview" sub={`To ${f.email || 'personal email'}`}
        footer={<Btn variant="primary" onClick={() => setPreview(false)}>Close</Btn>}>
        {inviteModel && (
          <div className="mail-prev">
            <div className="mail-top"><span>To</span><b>{f.email || 'personal email'}</b><span>Cc</span><span>{mgrName}</span><span>Subject</span><b>{inviteModel.subject}</b></div>
            <div className="mail-hero"><h2>{inviteModel.heading}</h2><p>{inviteModel.greeting}</p></div>
            <div className="mail-body">
              {inviteModel.intro}
              <dl className="cred">
                {inviteModel.rows.map((r) => (
                  <div key={r.label}><dt>{r.label.replace(/:$/, '')}</dt><dd style={r.highlight ? { fontFamily: 'monospace', background: '#d1fae5', padding: '2px 8px', borderRadius: 4, border: '1px solid #10b981' } : undefined}>{r.mono ? <span className="mono">{r.value}</span> : r.value}</dd></div>
                ))}
                {inviteModel.completeBy && <div><dt>Complete by</dt><dd>{inviteModel.completeBy}</dd></div>}
                {inviteModel.sections.length > 0 && <div><dt>Sections</dt><dd>{inviteModel.sections.join(', ')}</dd></div>}
                <div><dt>Onboarding Link</dt><dd>{inviteModel.onboardingLabel.replace(/:$/, '')} · secure token</dd></div>
                <div><dt>Login URL</dt><dd>{inviteModel.loginUrl}</dd></div>
              </dl>
              <div style={{ marginTop: 12, padding: '10px 14px', background: '#fef3c7', border: '1px solid #f59e0b', borderRadius: 8, fontSize: 12, color: '#92400e' }}>
                {inviteModel.note}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Success — BUG-09/10/11: show credentials + email status */}
      <Modal open={!!done} onClose={() => setDone(null)} w={620} title="Employee created" sub={done && `${done.name} · ${done.id}`}
        footer={done && <><Btn onClick={reset}>Add another employee</Btn><Btn variant="primary" icon="eye" onClick={() => router.push('/employees/onboarding-tracker')}>Go to Onboarding Tracker</Btn></>}>
        {done && <div className="send-prog">
          {[['Employee record created', 'userCheck', `Status: Pending Joining`], ['Employee ID generated', 'idcard', done.id], [f.invite === 'later' ? 'Invitation not sent' : 'Invitation sent', 'send', done.email], ['ESS profile assigned', 'list', `${essCardRows.filter(([, r]) => r === 'Required').length} sections required`]].map(([l, ic, s], i) =>
            <div key={l} className="sp-row" style={{ animationDelay: `${i * 0.12}s` }}><span className="ic-sq"><Icon name={ic} size={14} /></span><div><b className="sm">{l}</b><div className="muted xs">{s}</div></div><Icon name="check" size={14} stroke={2.6} style={{ color: '#16a34a' }} /></div>)}

          {/* BUG-09: Show generated credentials */}
          {done.invitation?.username && done.invitation?.password && (
            <div style={{ marginTop: 16, padding: '14px 16px', background: '#f0fdf4', border: '1px solid #10b981', borderRadius: 8 }}>
              <div className="strong sm" style={{ marginBottom: 10, color: '#065f46' }}>Login Credentials Generated</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 12px', fontSize: 13 }}>
                <span className="muted">Username:</span><span style={{ fontFamily: 'monospace', fontWeight: 600 }}>{done.invitation.username}</span>
                <span className="muted">Password:</span><span style={{ fontFamily: 'monospace', fontWeight: 700, background: '#d1fae5', padding: '2px 8px', borderRadius: 4, border: '1px solid #10b981' }}>{done.invitation.password}</span>
              </div>
              <div className="muted xs" style={{ marginTop: 8 }}>⚠️ Share these securely with the employee. They will be prompted to change the password on first login.</div>
            </div>
          )}

          {/* BUG-10/17: Show email delivery status + resend option */}
          {done.invitation && (
            <div style={{ marginTop: 8, padding: '10px 14px', background: done.invitation.emailSent ? '#f0fdf4' : '#fef2f2', border: `1px solid ${done.invitation.emailSent ? '#10b981' : '#ef4444'}`, borderRadius: 8 }}>
              <div className="row g8" style={{ alignItems: 'center' }}>
                <Icon name={done.invitation.emailSent ? 'check' : 'alert'} size={14} style={{ color: done.invitation.emailSent ? '#16a34a' : '#ef4444' }} />
                <span className="sm strong">
                  {done.invitation.emailSent ? 'Invitation email delivered to personal email' : 'Email delivery failed — credentials generated but email not sent'}
                </span>
              </div>
              {done.invitation.emailError && <div className="muted xs" style={{ marginTop: 4 }}>{done.invitation.emailError}</div>}
              {!done.invitation.emailSent && done.dbId && (
                <div style={{ marginTop: 8 }}>
                  <Btn small icon="send" onClick={async () => {
                    try {
                      const res = await fetch(apiUrl('/api/employees/invitations'), {
                        method: 'POST',
                        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
                        body: JSON.stringify({ employeeId: done.dbId, resend: true }),
                      });
                      const data = await res.json().catch(() => ({}));
                      // EMAIL DELIVERY HONESTY: the resend endpoint now really
                      // sends and reports emailSent/emailError — surface both,
                      // never claim success when the joiner got nothing.
                      if (res.ok && data.emailSent) {
                        toast(`Invitation email delivered to ${data.emailTarget || 'the employee'}`, 'blue');
                      } else if (res.ok) {
                        toast(`Resend did NOT deliver: ${data.emailError || data.message || 'unknown reason'}`, 'red');
                      } else {
                        toast(`Resend failed: ${data.error || data.message || 'Unknown error'}`, 'red');
                      }
                    } catch (e) {
                      toast(`Resend failed: ${(e as Error).message}`, 'red');
                    }
                  }}>Resend Invitation Email</Btn>
                </div>
              )}
            </div>
          )}

          {/* Onboarding link */}
          {done.invitation?.onboardingLink && <div style={{ marginTop: 12, padding: '12px 14px', background: '#f0f7ff', border: '1px solid #bfdbfe', borderRadius: 8 }}>
            <div className="strong sm" style={{ marginBottom: 6, color: '#1e40af' }}>Onboarding Invitation Link</div>
            <div className="muted xs" style={{ marginBottom: 8 }}>Share this secure link with the employee (expires in 7 days):</div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input className="inp" readOnly value={done.invitation.onboardingLink} style={{ flex: 1, fontSize: 12 }} />
              <Btn small icon="copy" onClick={() => { navigator.clipboard?.writeText(done.invitation?.onboardingLink || ''); toast('Invitation link copied', 'blue'); }}>Copy</Btn>
            </div>
          </div>}
        </div>}
      </Modal>
    </div>
  );
}
