'use client';
import React, { useState, useMemo, useEffect, type ChangeEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Field,
  Grid, Modal, ProfileAvatar, toast,
  getAuthHeaders, useCompanyOptions, useCompanyOptionsWithIds, useEmployeeOptions,
  useCompanyInfo, useLeavePolicies, useShifts,
  useHolidayCalendars, useAttendancePolicies, useVendors, useSubDepartments,
  useDesignationsByDepartment, useEmployeeMasters, usePlants, apiUrl,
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
// Invitation delivery honesty — the result card names the REAL outcome and,
// when the email did not arrive, classifies why (no provider / Resend sandbox /
// provider error) so HR can share the invitation manually instead.
import { summarizeInvitationDelivery } from '@/lib/invitation-delivery';
// BUG_554 — PF Member ID preview from the selected plant's PF sub code (pure
// helpers shared with POST /api/employees, which issues the real number).
import { composePfMemberId } from '@/lib/employee-id-format';
import { profileCompletionDueDate, PROFILE_COMPLETION_DUE_OPTIONS } from '@/lib/employee-creation-prefs';
// BUG_318 (CTC capture at Add Employee) — the Annual CTC breakdown is derived
// with the shared compensation lib's default structure (Basic / HRA /
// Employer PF / Special allowance) so the form and the compensation API agree,
// and ₹ formatting matches the rest of the product (Transfer / Promotion).
import { defaultComponentsFromCtc, formatInrCtc } from '@/lib/employee-compensation';
// Company Mapping (BUG_496/632) — the Company / Legal Entity field is REMOVED
// from the form: the tenant admin creates employees only for their own
// company, so the company is taken from the tenant context server-side
// (payload.companyId resolves through the header company switcher / tenant
// default — no company UI, no company wording).
import { useCompanyContextStore } from '@/store/companyContextStore';

// ─── Constants ───
const EMP_TYPES: string[] = EMPLOYMENT_TYPE_OPTIONS.filter(t => t !== 'All employees');
// BUG_547 — the old hard-coded SUB_TYPES map is gone: Employee Sub Type comes
// from the Company > Masters > Employee Sub Types master (filtered by the
// selected Employee Type) — see subTypeOptions below.
// Grades no longer hardcoded — they are derived from the designations the
// Company module returns (same derivation as Company → Grades: level ≤ 1 →
// E1 Junior, 2 → E2 Mid, 3 → E3 Senior, ≥ 4 → M1 Manager).
// WP-A masters wiring — Plant, Cost Centre and Contractor come from the
// tenant's masters (hooks below); the hardcoded dummy lists are removed.
const EMP_CATEGORIES = ['Staff', 'Management', 'Worker', 'Trainee'];
const ASSET_OPTS = ['Laptop', 'ID & Access card', 'Mobile', 'SIM card', 'Headset', 'Monitor'];
const SKILLS = ['Unskilled', 'Semi-skilled', 'Skilled', 'Highly skilled'];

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

// WP-A masters wiring — the label→value INVERSE of employmentTypeLabel(): the
// employment_type master stores display names while f.type must keep storing
// one of the EMPLOYMENT_TYPE_OPTIONS values (the payload contract the server's
// employmentTypeLabel()/pickSeries understand). Each canonical option maps to
// its series label ('Permanent', 'Contract', 'Intern'…) — a master name that
// is not itself canonical resolves through that label back to the canonical
// option ('Intern' and 'Trainee' share the 'Intern' series label; canonical
// names are matched by identity first, so 'Trainee' stays 'Trainee').
const LABEL_TO_EMP_TYPE: Record<string, string> = {};
for (const t of EMP_TYPES) {
  const l = employmentTypeLabel(t);
  if (!LABEL_TO_EMP_TYPE[l]) LABEL_TO_EMP_TYPE[l] = t;
}
function empTypeValueFromMaster(name: string): string {
  if (EMP_TYPES.includes(name)) return name;
  return LABEL_TO_EMP_TYPE[employmentTypeLabel(name)] || name;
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
type DoneInvitation = { username?: string; password?: string; onboardingLink?: string; loginUrl?: string; expiresAt?: string; emailSent?: boolean; emailError?: string; usedFallbackFrom?: boolean; deliveryCode?: string; deliveryNote?: string; status?: string; failed?: boolean };
type DoneState = { id: string; dbId: string | null; mode: string; name: string; email: string; doj: string; inviteMode: string; invitation: DoneInvitation | null; message: string | null; invitationFailed?: boolean; invitationError?: string };

/**
 * Invitation delivery outcome for the Add Employee result card — the ONE
 * source for both the steps banner and the progress rows, so a provider
 * failure reads "Invite failed" (never "Invitation sent") and an unsaved
 * form stays neutral instead of promising an email that may never go out.
 */
function inviteOutcome(done: DoneState | null): { label: string; sub: string; failed: boolean; tone: 'green' | 'red' | 'blue' } {
  if (!done) {
    return { label: 'Invitation', sub: 'Sent by email (or shared manually) — the status shows the real result', failed: false, tone: 'blue' };
  }
  const inv = done.invitation;
  if (done.inviteMode === 'later' || inv?.status === 'not_sent') {
    return {
      label: 'Invitation not sent',
      sub: done.invitationError || inv?.deliveryNote || 'No email was sent ("Don\'t send yet") — share the login details manually',
      failed: !!done.invitationError,
      tone: done.invitationError ? 'red' : 'blue',
    };
  }
  if (done.invitationFailed || inv?.status === 'failed') {
    const note = inv?.deliveryNote
      || done.invitationError || inv?.emailError
      || summarizeInvitationDelivery({ emailSent: false, emailError: null }).note;
    return { label: 'Invite failed - email not delivered', sub: note, failed: true, tone: 'red' };
  }
  if (done.inviteMode === 'schedule' || inv?.status === 'scheduled') {
    return { label: 'Invitation scheduled', sub: 'The email goes out on the chosen date', failed: false, tone: 'blue' };
  }
  if (inv?.emailSent) {
    return { label: 'Invitation sent', sub: `Invitation email delivered to ${done.email || 'the employee'}`, failed: false, tone: 'green' };
  }
  return { label: 'Invitation not delivered', sub: inv?.deliveryNote || inv?.emailError || 'No confirmation from the email provider — share the invitation manually', failed: true, tone: 'red' };
}
// BUG_503 — one row of the Drafts list (GET /api/employees/drafts).
type DraftRow = { id: string; name: string; createdBy?: string; createdByName?: string; createdAt?: string; updatedAt?: string };
// Bug sheet: no dummy/hardcoded defaults for values that come from the
// company's own configuration modules (policies, shifts, holiday calendars,
// roles). They start empty and are populated from live configuration; the
// Notice Period and Confirmation Date follow Settings → Probation & Notice.
const INIT: FormState = {
  salutation: '', first: '', middle: '', last: '',
  // BUG_500 — companyEmail is the optional Company Email ID (Basic
  // Information); loginEmailChoice is the "Send credentials to" radio
  // ('personal' | 'company'). BUG_495/498 — suffix, alias and the Optional
  // Details emails are gone from the form.
  email: '', mobile: '', companyEmail: '', loginEmailChoice: 'personal',
  doj: '', type: '', subType: '', dept: '', subDept: '', desig: '',
  // Company Mapping (BUG_496/632) — NO form-state Company key and NO company
  // field on the form: the tenant is the company, so the bound company
  // id/name is derived from the session context at save time and sent as
  // payload.companyId (server-side mapping only).
  mgr: '', branch: '', plant: '', posting: '', cc: '', category: '',
  grade: '', skill: '', hod: false,
  // BUG_318 (CTC capture at Add Employee) — the Annual CTC (₹ / year) entered
  // in the Employment Information card (optional but recommended). Sent as
  // `ctc` (+ `ctcComponents`) and persisted through upsertCompensation
  // (source 'add_employee') right after the employee row is created. Being an
  // INIT key it flows into Save Draft payloads and back on Resume.
  ctc: '',
  contractor: '', contractStart: '', contractEnd: '', traineeEnd: '', probDays: '',
  punch: true, transport: '', bus: false, pickup: '', stay: false, qtr: '', room: '', entry: '', exit: '',
  canteenFree: 'Yes', afternoonRate: '', eveningRate: '', wcCategory: '',
  // Payroll Currency — value prefers the master's ISO code ('INR'), falling
  // back to the display name.
  salaryCalc: true, currency: 'INR',
  // HRMS_BUG_293 — Payment Mode removed from the form (change request); the
  // API defaults it to Bank Transfer and the joiner adds bank details in ESS.
  pfOn: true, esiOn: false, esiNumber: '', ggci: '', edli: '', gmc: '', gpa: '',
  role: '', login: true, invite: 'now', inviteDate: '', dueDays: '7 days before joining',
  // BUG_505 — typed only when Settings → Login Credentials → Initial password is
  // "HR sets manually" (then it is mandatory for Send now / Schedule).
  tempPassword: '',
  leave: '', attendance: '', shift: '', holiday: '',
  assets: ['Laptop', 'ID & Access card'],
  idMode: 'auto', manualId: '', idReason: '',
  confirmDate: '',
};

// BUG-04/BUG-05: Sub Department, Plant, and Posting At are now OPTIONAL
// Bug sheet issue 4: Employee Role is mandatory — it comes from the
// tenant-configured roles (Company > Masters > Roles), never a dummy default.
// BUG_456 — Mobile number is mandatory (10 digits, unique in the tenant).
const REQ_KEYS = ['salutation', 'first', 'last', 'email', 'mobile', 'doj', 'type', 'subType', 'dept', 'desig', 'mgr', 'branch', 'grade', 'skill', 'role'];

// ESS plan: what the employee fills based on type + branch
// (fallback until Settings > Invite loads — names follow the redesigned
// onboarding wizard, BUG_353)
function essPlan(f: FormState) {
  const intern = f.type === 'Intern' || f.type === 'Trainee';
  const consultant = f.type === 'Consultant';
  const overseas = f.branch && f.branch.toLowerCase().includes('dubai');
  return [
    ['Personal', 'Required'], ['Address', 'Required'],
    ['Bank', 'Required'], ['Emergency', 'Required'], ['Health', 'Required'],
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
  const [showCfg, setShowCfg] = useState(false);
  const [preview, setPreview] = useState(false);
  const [done, setDone] = useState<DoneState | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // BUG_483/400 — the success modal's Resend (New Joiners invite flow) guard
  const [resending, setResending] = useState(false);
  // Share manually block — the temporary password is masked until HR reveals it
  const [showPwd, setShowPwd] = useState(false);
  // "Reset password" (POST /api/employees/credentials) guard for the same block
  const [resetting, setResetting] = useState(false);
  // BUG_503 — Save Draft persists to /api/employees/drafts (Setting-table
  // backed). draftId tracks the draft being edited (null = new draft); the
  // Drafts panel below lists every saved draft for the tenant.
  const [draftId, setDraftId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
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

  // BUG_505 — Settings → Invite → "Invite mode" is read at run time: 'Auto'
  // keeps the default "Send now"; 'Manual' / 'Off' default the Send Invitation
  // radio to "Don't send yet" (HR can still pick Send now — an explicit choice
  // always wins). Applied once when the settings resolve, never after HR
  // touched the radio or resumed a draft.
  const [inviteTouched, setInviteTouched] = useState(false);
  const [inviteModeSeen, setInviteModeSeen] = useState<string | null>(null);
  const inviteMode = inviteCfg ? String(inviteCfg.mode || 'Auto') : null;
  if (inviteMode && inviteModeSeen !== inviteMode) {
    setInviteModeSeen(inviteMode);
    if (inviteMode !== 'Auto' && !inviteTouched && f.invite === 'now') setF(s => (s.invite === 'now' ? { ...s, invite: 'later' } : s));
  }
  // BUG_505 — "Auto-create login for every employee" (Settings → Login
  // Credentials): when ON (default) the POST creates the login account even for
  // "Don't send yet" (no email); when OFF nothing is created until an invite or
  // a password assignment is made.
  const autoCreateLogin = loginCfg ? (loginCfg as Record<string, unknown>).autoCreate !== false : true;

  const { departments: deptNames, branches: branchNames, designations: desigNames } = useCompanyOptions();
  const { departments: deptObjs, branches: branchObjs, designations: desigObjs } = useCompanyOptionsWithIds();
  const leavePolicies = useLeavePolicies();
  const shifts = useShifts();
  const holidayCalendars = useHolidayCalendars();
  const attendancePolicies = useAttendancePolicies();
  const vendors = useVendors();
  const subDeptOptions = useSubDepartments(f.dept, deptObjs);
  const desigOptions = useDesignationsByDepartment(f.dept, deptObjs, desigObjs);
  const { employees: existingEmployees } = useEmployeeOptions();
  const { companyName } = useCompanyInfo();

  // ─── BUG_465 — Reporting Manager candidates ───
  // The old hook derived "managers" from the first page (100 rows) of the
  // employee list and only from management designees, so the dropdown could come
  // up empty — its placeholder was then offered as a selectable option and counted
  // as "filled". The list now comes from a dedicated read endpoint (manager-level
  // employees only since HRMS_BUG_290, "Name · EMP-001" labels the POST resolves by
  // code) and the field is validated as empty until a REAL manager is picked.
  type ManagerOption = { id: string; employeeId: string; label: string; name: string; department?: string; designation?: string };
  const [managerOptions, setManagerOptions] = useState<ManagerOption[]>([]);
  const [managersLoaded, setManagersLoaded] = useState(false);
  // HRMS_BUG_290 — true when the tenant has no manager-level employee yet and the
  // API fell back to all active employees (first-hire case).
  const [managersFallback, setManagersFallback] = useState(false);
  // Bumped after a successful save so a freshly created joiner shows up as a
  // candidate for the next "Save & Add Another".
  const [managerRefreshKey, setManagerRefreshKey] = useState(0);
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/api/employees/settings-config?managers=1'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { if (!cancelled) { setManagerOptions(Array.isArray(d?.managers) ? d.managers : []); setManagersFallback(!!d?.fallback); } })
      .catch(() => { if (!cancelled) setManagerOptions([]); })
      .finally(() => { if (!cancelled) setManagersLoaded(true); });
    return () => { cancelled = true; };
  }, [managerRefreshKey]);
  // BUG_465 — the placeholder text is never a value: a stale draft carrying it
  // is treated as empty.
  const mgrValue = f.mgr === 'Select from employee list' ? '' : f.mgr;
  const mgrOptions = useMemo(() => {
    const opts = managerOptions.map(m => m.label);
    if (mgrValue && !opts.includes(mgrValue)) opts.unshift(mgrValue);
    return opts;
  }, [managerOptions, mgrValue]);

  // ─── BUG_550 — Employee Role from the tenant's RBAC roles ───
  // Company > Masters > Roles is backed by the RBAC Role table; the dropdown
  // lists its ACTIVE roles through GET /api/rbac/roles?activeOnly=1 (never the
  // seeded system-role list of the old hook). The chosen role KEY is what the
  // POST saves on the employee's prefs and resolves onto the User account
  // (resolveEmployeeRole step 1 = exact key), so the selection really controls
  // access. super_admin is never handed out from Add Employee.
  type RoleOption = { key: string; name: string; description?: string | null };
  const [roleOptions, setRoleOptions] = useState<RoleOption[]>([]);
  const [rolesLoading, setRolesLoading] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setRolesLoading(true);
    fetch(apiUrl('/api/rbac/roles?activeOnly=1'), { headers: getAuthHeaders() })
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (cancelled) return;
        const raw: Array<Record<string, unknown>> = Array.isArray(d?.items) ? d.items : Array.isArray(d?.roles) ? d.roles : [];
        const list = raw
          .filter(r => !!r && !!r.key && !!r.name)
          .filter(r => r.status == null || r.isActive === true || String(r.status).toLowerCase() === 'active')
          .filter(r => String(r.key).toLowerCase() !== 'super_admin');
        setRoleOptions(list.map(r => ({ key: String(r.key), name: String(r.name), description: r.description == null ? null : String(r.description) })));
      })
      .catch(() => { if (!cancelled) setRoleOptions([]); })
      .finally(() => { if (!cancelled) setRolesLoading(false); });
    return () => { cancelled = true; };
  }, []);
  // The current value stays selectable when it is not among the loaded roles
  // (older drafts saved a role NAME) so it remains visible and still resolves
  // server-side by name.
  const roleSelectOptions = useMemo(() => {
    const opts = roleOptions.map(r => ({ value: r.key, label: r.name }));
    if (f.role && !opts.some(o => o.value === f.role)) opts.unshift({ value: f.role, label: f.role });
    return opts;
  }, [roleOptions, f.role]);

  // ─── BUG_548 — "Enable sub departments" (Company > Settings) ───
  // When the setting is OFF the Sub Department field is not offered at all.
  const [subDeptsEnabled, setSubDeptsEnabled] = useState(true);
  useEffect(() => {
    fetch(apiUrl('/api/company-settings'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { if (d?.settings && d.settings.enableSubDepartments === false) setSubDeptsEnabled(false); })
      .catch(() => { /* default stays enabled */ });
  }, []);

  // ─── BUG_554 — plants (Company > Plants) drive the PF Number field ───
  // PF Number is generated from the plant's PF sub code, so the field only
  // appears when the tenant has plants; the sub code of the selected plant is
  // what the number is built from.
  const [plantPfSubCode, setPlantPfSubCode] = useState<Record<string, string | null>>({});
  useEffect(() => {
    fetch(apiUrl('/api/plants?limit=500'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list: Array<Record<string, unknown>> = Array.isArray(d?.plants) ? d.plants : [];
        const map: Record<string, string | null> = {};
        for (const p of list) if (p.name) map[String(p.name)] = p.pfSubCode != null ? String(p.pfSubCode) : null;
        setPlantPfSubCode(map);
      })
      .catch(() => { /* hint only */ });
  }, []);

  // ─── Company Mapping (BUG_496/632) — NO company field: the company is the
  // tenant (resolved server-side). boundCompanyId + boundCompany only feed the
  // save payload below so the created employee is mapped to the company the
  // session is scoped to (switcher selection, else the tenant default).
  const companyCtx = useCompanyContextStore();
  const boundCompanyId = companyCtx.effectiveCompanyId();
  const boundCompany = boundCompanyId
    ? companyCtx.availableCompanies.find(c => c.id === boundCompanyId)
      || companyCtx.mappedCompanies.find(c => c.id === boundCompanyId)
      || (companyCtx.ownCompany?.id === boundCompanyId ? companyCtx.ownCompany : null)
    : null;

  // ─── WP-A masters wiring (endpoint task) — the Employment / Company Mapping
  // / Payroll dropdowns read the tenant's Employee Configuration masters and
  // /api/plants; the hardcoded dummy lists (COST_CENTRES, CONTRACTORS,
  // 'Plant 1 — …', 'INR — Indian Rupee') are removed. ───
  const employmentTypeMaster = useEmployeeMasters('employment_type');
  // BUG_547 — Employee Sub Types are read directly from the Company master
  // (/api/employee-masters?type=employee-sub-types) so the parent Employee
  // Type is picked from BOTH shapes the API carries: the master page writes
  // `extra` ("Employee Type Name" column), the typed API exposes
  // `employeeType`. Only ACTIVE rows are offered. The shared hook drops both
  // fields, hence the local read.
  type SubTypeItem = { id: string; name: string; code: string | null; parent: string | null };
  const [subTypeMaster, setSubTypeMaster] = useState<{ items: SubTypeItem[]; loaded: boolean }>({ items: [], loaded: false });
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/api/employee-masters?type=employee-sub-types&limit=500'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        if (cancelled) return;
        const list: Array<Record<string, unknown>> = Array.isArray(d?.items) ? d.items : [];
        setSubTypeMaster({
          loaded: true,
          items: list
            .filter(x => !!x?.name && (x.status == null || String(x.status).toLowerCase() === 'active'))
            .map(x => ({
              id: String(x.id ?? ''),
              name: String(x.name),
              code: x.code != null ? String(x.code) : null,
              parent: String(x.employeeType ?? x.extra ?? '').trim() || null,
            })),
        });
      })
      .catch(() => { if (!cancelled) setSubTypeMaster({ items: [], loaded: true }); });
    return () => { cancelled = true; };
  }, []);
  const subDeptMaster = useEmployeeMasters('sub_department');
  const contractorMaster = useEmployeeMasters('contractor');
  const costCentreMaster = useEmployeeMasters('cost_center');
  const currencyMaster = useEmployeeMasters('currency');
  const { names: plantNames } = usePlants();

  // Employment Type — master names shown as labels; the stored value stays in
  // the canonical EMPLOYMENT_TYPE_OPTIONS set (payload contract). The current
  // selection is always appended so existing values/drafts stay visible.
  const empTypeOptions = useMemo(() => {
    const names = employmentTypeMaster.names.length ? employmentTypeMaster.names : EMP_TYPES;
    const opts = names.map(n => ({ value: empTypeValueFromMaster(n), label: n }));
    if (f.type && !opts.some(o => o.value === f.type)) opts.unshift({ value: f.type, label: f.type });
    return opts;
  }, [employmentTypeMaster.names, f.type]);

  // ─── BUG_547 — Employee Sub Type from the Company master ───
  // Lists the ACTIVE sub types (EmployeeMasterItem type 'employee_sub_type') whose
  // parent Employee Type (stored in `extra` — the "Employee Type Name" column on
  // Company > Masters > Employee Sub Types) matches the type selected above. The
  // match is tried against the displayed master name, the canonical value and the
  // series label so every spelling of a type resolves. No hard-coded fallback:
  // when nothing matches the hint says so and HR adds sub types in the master.
  const selectedTypeLabel = useMemo(
    () => empTypeOptions.find(o => o.value === f.type)?.label || f.type,
    [empTypeOptions, f.type],
  );
  const subTypeOptions = useMemo(() => {
    const norm = (v: string) => v.toLowerCase().replace(/[\s_-]+/g, '');
    // The parent may be stored as the Employee Type NAME, CODE or ID — accept all.
    const parentRefs = employmentTypeMaster.items
      .filter(it => it.name === selectedTypeLabel)
      .flatMap(it => [it.name, it.code || '', it.id || '']);
    const wanted = Array.from(new Set([selectedTypeLabel, f.type, employmentTypeLabel(f.type), ...parentRefs].map(norm).filter(Boolean)));
    const opts = subTypeMaster.items
      .filter(it => !!f.type && !!it.parent && wanted.includes(norm(it.parent)))
      .map(it => it.name);
    // Only the current selection stays selectable across a type change when it
    // is one of the master's names (never a value from outside the master).
    if (f.subType && !opts.includes(f.subType) && subTypeMaster.items.some(it => it.name === f.subType)) opts.unshift(f.subType);
    return opts;
  }, [subTypeMaster.items, employmentTypeMaster.items, selectedTypeLabel, f.type, f.subType]);

  // ─── BUG_548 — Sub Department for the selected department ───
  // All ACTIVE sub departments of the selected department: the department's
  // child departments (parentDepartmentId) plus the sub_department master rows
  // whose "Department Name" (extra) is the selected department. The old union
  // listed every master row regardless of department and padded a 'General'
  // dummy — neither happens now. The chosen value is saved by the POST API
  // (body.subDepartment → Employee.subDept).
  const subDeptUnion = useMemo(() => {
    const masterForDept = subDeptMaster.items
      .filter(it => !!f.dept && !!it.extra && it.extra.trim().toLowerCase() === f.dept.trim().toLowerCase())
      .map(it => it.name);
    const children = subDeptOptions.filter(n => n !== 'General' || masterForDept.includes('General'));
    const merged = Array.from(new Set([...children, ...masterForDept]));
    return merged;
  }, [subDeptOptions, subDeptMaster.items, f.dept]);
  // A sub department belongs to exactly one department, so changing the
  // department clears the pick (set('dept') below) and the DD only ever offers
  // this department's own sub departments.

  // Contractor — contractor master first, vendor list as fallback.
  const contractorOptions = useMemo(() => {
    const opts = contractorMaster.names.length ? [...contractorMaster.names] : vendors.map(v => v.name);
    if (f.contractor && !opts.includes(f.contractor)) opts.unshift(f.contractor);
    return opts;
  }, [contractorMaster.names, vendors, f.contractor]);

  // Cost Centre — cost_center master (dummy list removed).
  const costCentreOptions = useMemo(() => {
    const opts = [...costCentreMaster.names];
    if (f.cc && !opts.includes(f.cc)) opts.unshift(f.cc);
    return opts;
  }, [costCentreMaster.names, f.cc]);

  // Plant — /api/plants (dummy list removed).
  const plantOptions = useMemo(() => {
    const opts = [...plantNames];
    if (f.plant && !opts.includes(f.plant)) opts.unshift(f.plant);
    return opts;
  }, [plantNames, f.plant]);

  // Payroll Currency — display the master name, submit the ISO code when the
  // master provides one (fallback: the name). Existing saved values stay
  // selectable via the append-current-value rule.
  const currencyOptions = useMemo(() => {
    const opts = currencyMaster.items.map(it => ({ value: it.code || it.name, label: it.name }));
    if (!opts.length) opts.push({ value: 'INR', label: 'INR' });
    if (f.currency && !opts.some(o => o.value === f.currency)) opts.unshift({ value: f.currency, label: f.currency });
    return opts;
  }, [currencyMaster.items, f.currency]);

  // BUG_503 — Drafts list: fetched on mount and after every draft save/
  // delete/resume-affecting change.
  const loadDrafts = () => {
    fetch(apiUrl('/api/employees/drafts'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => setDrafts(Array.isArray(d.drafts) ? d.drafts : []))
      .catch(() => setDrafts([]));
  };
  useEffect(() => { loadDrafts(); }, []);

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

  // BUG_626 — Contract End Date: for the tenure types that show contract
  // dates, the end date must be AFTER the contract start date (start defaults
  // to the date of joining, like the field does) and NOT in the past. The
  // inline error + the blocked save mirror the API-side check added to
  // POST /api/employees, so back-dated contracts are rejected in both places.
  const CONTRACT_DATE_TYPES = ['Contract', 'Casual', 'Apprentice', 'Consultant'];
  const isContractDateType = CONTRACT_DATE_TYPES.includes(f.type);
  const contractStartRaw = String(f.contractStart || f.doj || '').trim();
  const contractEndRaw = String(f.contractEnd || '').trim();
  const contractStartD = contractStartRaw && !isNaN(new Date(contractStartRaw).getTime()) ? new Date(contractStartRaw) : null;
  const contractEndD = contractEndRaw && !isNaN(new Date(contractEndRaw).getTime()) ? new Date(contractEndRaw) : null;
  const todayMid = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })();
  const contractEndBeforeStart = !!(contractStartD && contractEndD && contractEndD.getTime() < contractStartD.getTime());
  const contractEndInPast = !!(contractEndD && contractEndD.getTime() < todayMid.getTime());
  const contractDatesInvalid = isContractDateType && (contractEndBeforeStart || contractEndInPast);

  // ─── BUG_318 (CTC capture at Add Employee) — Annual CTC parsing/validation.
  // Optional but recommended: QA's report is that CTC was NOWHERE capturable,
  // so the Transfer / Promotion pages showed ₹0. Employee Configuration →
  // Profile Fields has no CTC/Salary entry that could mandate it, so — like
  // the other unsettable-at-creation optional fields — it never joins the
  // mandatory counter; an INVALID non-empty entry (not a positive number)
  // blocks the save with an inline error. Commas / ₹ pasted in are tolerated.
  // The breakdown is the auto-derived default structure from the shared lib
  // (defaultComponentsFromCtc), so it always sums to the total — exactly what
  // the compensation API validates.
  const [showCtcBreak, setShowCtcBreak] = useState(false);
  const ctcRaw = String(f.ctc || '').trim();
  const ctcNum = Number(ctcRaw.replace(/[\s,₹]/g, ''));
  const ctcInvalid = ctcRaw !== '' && (!Number.isFinite(ctcNum) || ctcNum <= 0);
  const ctcComponents = useMemo(
    () => (Number.isFinite(ctcNum) && ctcNum > 0 ? defaultComponentsFromCtc(ctcNum) : null),
    [ctcNum],
  );

  // BUG_456 — inline server-side error (duplicate mobile number / same-name
  // employee). Shown next to the field it concerns, not only as a toast.
  const [apiError, setApiError] = useState<string | null>(null);
  const set = (k: string) => (v: unknown) => {
    // any edit clears the inline server error
    if (apiError) setApiError(null);
    // BUG_505 — an explicit Send Invitation pick must never be overridden by
    // the Invite-mode default applied when the settings resolve.
    if (k === 'invite') setInviteTouched(true);
    setF(s => ({
      ...s,
      [k]: v,
      ...(k === 'dept' ? { desig: '', subDept: '' } : {}), // BUG-04/548: sub departments belong to one department — reset with it
      ...(k === 'type' ? { subType: '', contractor: '', contractStart: '', contractEnd: '' } : {}),
    }));
  };
  const ev = (k: string) => (e: { target: { value: string } }) => set(k)(e.target.value);

  // BUG_607 — format-only personal email validation (every provider accepted:
  // gmail.com, yahoo.com, outlook.com…). BUG_629 — obviously invalid / test
  // domains (the reserved .example / .test / .invalid / .localhost / .local
  // TLDs, e.g. "joiner@acme.example") are rejected — the same rule the API's
  // validateEmail enforces, so a typo'd test address can never reach the invite.
  const INVALID_EMAIL_TLDS = new Set(['example', 'test', 'invalid', 'localhost', 'local', 'none']);
  const emailRawTrimmed = f.email.trim();
  const emailFmt = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailRawTrimmed)
    && !INVALID_EMAIL_TLDS.has(emailRawTrimmed.split('.').pop()?.toLowerCase() || '');
  // BUG_456 — mobile accepts digits only (non-digits stripped on input) and must
  // be exactly 10 digits; the error shows inline, together with the server's
  // "Mobile number already exists" / same-name duplicate responses.
  const mobileDigits = String(f.mobile || '').replace(/\D/g, '');
  const mobileLenErr = mobileDigits.length > 0 && mobileDigits.length !== 10;
  // BUG_456 — the mobile number is MANDATORY (always, not only for SMS invites):
  // 10 digits, unique in the tenant (the POST API enforces the same rule).
  const mobileMissing = mobileDigits.length === 0;
  const mobileApiError = apiError && /mobile|phone/i.test(apiError) ? apiError : null;
  const mobileInvalid = mobileMissing || mobileLenErr || !!mobileApiError;
  // BUG_465 — "mgr" is validated through mgrValue so the placeholder text can
  // never satisfy the mandatory counter; every other key is read from the form.
  const reqValue = (k: string) => (k === 'mgr' ? mgrValue : String(f[k] || '')).trim();
  const RK = REQ_KEYS;
  const missing = RK.filter(k => !reqValue(k));
  const bad = (k: string) => tried && !reqValue(k);
  const filled = RK.length - missing.length;
  // BUG_500 — inline validation: the company email is required when the
  // credentials go to the company email (blocks submit together with `valid`).
  const companyEmailMissing = f.loginEmailChoice === 'company' && !String(f.companyEmail || '').trim();
  // BUG_505 — Settings → Login Credentials → Initial password "HR sets manually":
  // HR must type the temporary password before Send now / Schedule can proceed.
  const hrManualPassword = String(loginCfg?.initialPassword || '').toLowerCase().includes('manual');
  const tempPasswordRequired = hrManualPassword && f.invite !== 'later';
  const tempPasswordMissing = tempPasswordRequired && !String(f.tempPassword || '').trim();
  // BUG_318 — an invalid (non-positive / non-numeric) Annual CTC blocks the save.
  // BUG_626 — invalid contract dates block the save too.
  const valid = !missing.length && emailFmt && !mobileLenErr && !mobileMissing && !companyEmailMissing && !tempPasswordMissing && !ctcInvalid && !contractDatesInvalid;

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
  const mgrName = mgrValue ? mgrValue.split(' · ')[0] : '—';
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
    // BUG_497 — the series is picked by EMPLOYMENT TYPE only (plus the
    // department code when the series includes it); the Company gate is gone.
    if (!f.type || (s.includeDepartmentCode && !f.dept)) return '';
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
  }, [f.idMode, f.manualId, f.type, f.dept, matchedSeries, idDeptCode, idIssuedCodes]);

  // ─── BUG_466 / BUG_435 / BUG_497 — the preview IS the server's generator ───
  // GET /api/employee-module/series/preview (read-only peekEmployeeCode) picks the
  // series for the selected Employment Type exactly like POST /api/employees does
  // at save time and continues past the highest code ANY existing employee holds.
  // The client-side estimate above only saw the first page of the employee list,
  // so it promised TECH-003 while the server assigned TECH-078. It now serves
  // only as a fallback while the server answer loads.
  const deptObjForPreview = deptObjs.find(d => d.name === f.dept);
  const [serverPreview, setServerPreview] = useState<{ code: string; seriesName: string | null; lastIssuedCodes?: string[] } | null>(null);
  const [previewRefreshKey, setPreviewRefreshKey] = useState(0);
  // Hints: what the series continues from + the last few codes it issued
  // (the server answer lists the newest issued codes of the matched series).
  const idFollowHint = useMemo(() => {
    if (serverPreview?.lastIssuedCodes?.length) return `Following: ${serverPreview.lastIssuedCodes.slice(-3).join(', ')}`;
    if (idIssuedCodes.length) return `Following: ${idIssuedCodes.slice(-3).join(', ')}`;
    if (matchedSeries?.lastIssuedCode) return `Continues after the last issued code (${matchedSeries.lastIssuedCode})`;
    return '';
  }, [serverPreview, idIssuedCodes, matchedSeries]);
  const previewReady = !!f.type && (!matchedSeries?.includeDepartmentCode || !!deptObjForPreview);
  useEffect(() => {
    if (f.idMode !== 'auto' || !cfgLoaded || !matchedSeries || !previewReady) { setServerPreview(null); return; }
    let cancelled = false;
    const qs = new URLSearchParams({ employmentType: f.type, ...(deptObjForPreview?.id ? { departmentId: deptObjForPreview.id } : {}) });
    fetch(apiUrl(`/api/employee-module/series/preview?${qs.toString()}`), { headers: getAuthHeaders() })
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (cancelled) return;
        if (d && typeof d.code === 'string' && d.code) setServerPreview({ code: d.code, seriesName: d.seriesName || null, lastIssuedCodes: Array.isArray(d.lastIssuedCodes) ? d.lastIssuedCodes : [] });
        else setServerPreview(null);
      })
      .catch(() => { if (!cancelled) setServerPreview(null); });
    return () => { cancelled = true; };
  }, [f.idMode, cfgLoaded, matchedSeries, previewReady, f.type, deptObjForPreview?.id, previewRefreshKey]);
  // What the card / rail / email preview show: the server's answer in Auto mode,
  // the client estimate while it loads, the typed ID in Manual mode.
  const shownEmpId = f.idMode === 'manual' ? empId : (serverPreview?.code || empId);

  // App origin for the previewed links. Empty during SSR; the preview modal that
  // shows the links is closed on the server, so there is no hydration mismatch.
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  // BUG_501 — the preview's link validity mirrors the server rule: at most the
  // temporary-password window (Settings → Login Credentials), else the Invite
  // expiry days.
  const previewValidityHours = (() => {
    const m = String(loginCfg?.tempValidity || '').match(/(\d+)\s*(hour|day)/i);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    return m[2].toLowerCase() === 'day' ? n * 24 : n;
  })();
  const previewExpiryDays = previewValidityHours && previewValidityHours > 0
    ? Math.max(1, Math.min(Number(inviteCfg?.expiryDays) || 7, Math.ceil(previewValidityHours / 24)))
    : (Number(inviteCfg?.expiryDays) || 7);
  // BUG_401 — the invitation preview is the REAL template data: the same
  // model builder the server uses for the email (subject, greeting, intro,
  // credential rows, complete-by date from "Profile Completion Due", sections
  // from Settings → Invite, onboarding-link validity, security note).
  const inviteModel = useMemo(() => buildInvitationEmailPreview({
    tenantName: companyName || '3Boxes HRMS',
    firstName: f.first || 'there',
    lastName: f.last || '',
    employeeId: shownEmpId || 'Generated on save', // BUG_466 — the server-previewed ID
    // BUG_500 — the preview mirrors the server username rule:
    // usernameFormat === 'Employee Code' → the current ID preview (or the
    // generated-on-send note when manual/blank); otherwise the login email
    // per the "Send credentials to" choice.
    username: String(loginCfg?.usernameFormat || '') === 'Employee Code'
      ? (shownEmpId || 'Employee ID (generated on send)')
      : (f.loginEmailChoice === 'company' ? (String(f.companyEmail || '').trim() || 'company email') : (f.email || 'personal email')),
    tempPassword: '•••••••• (generated on send)',
    onboardingLink: `${origin}/onboarding-portal?token=<secure token>`,
    loginUrl: `${origin}/login`,
    credentialExpiryDays: previewExpiryDays, // BUG_501 — same rule as the server
    tempValidity: typeof loginCfg?.tempValidity === 'string' ? loginCfg.tempValidity : null,
    completeBy: profileCompletionDueDate(f.dueDays, f.doj)?.label || null,
    sections: inviteSections,
  }), [companyName, f.first, f.last, f.email, f.companyEmail, f.loginEmailChoice, f.dueDays, f.doj, shownEmpId, origin, inviteCfg, loginCfg, inviteSections, previewExpiryDays]);

  // BUG_503 — the serializable draft body: every INIT key (strings, booleans,
  // string arrays). The profile photo (a separate state, not an INIT key) is
  // excluded — drafts never carry File/data-URL payloads.
  const draftPayload = () => {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(INIT)) out[k] = f[k];
    return out;
  };

  // BUG_502 — a draft that was saved as a real employee is redundant: clear
  // the active draft id and DELETE the stored draft (fire-and-forget).
  const discardActiveDraft = () => {
    if (!draftId) return;
    const id = draftId;
    setDraftId(null);
    void fetch(apiUrl(`/api/employees/drafts/${id}`), { method: 'DELETE', headers: getAuthHeaders() }).catch(() => {});
    loadDrafts();
  };

  // BUG_503 — Resume: merge the stored payload into the form (INIT keys only —
  // unknown keys from older drafts are dropped), keep the draft id so a later
  // Save Draft updates the same row, and scroll back to the top.
  const resumeDraft = async (row: DraftRow) => {
    try {
      const res = await fetch(apiUrl(`/api/employees/drafts/${row.id}`), { headers: getAuthHeaders() });
      const data = await res.json().catch(() => ({}));
      const payload = data?.draft?.payload as Record<string, unknown> | undefined;
      if (!res.ok || !payload) {
        toast(`Could not load draft: ${data.error || res.statusText || 'unknown error'}`, 'red');
        return;
      }
      setF(prev => {
        const next: FormState = { ...prev };
        for (const k of Object.keys(INIT)) if (k in payload) next[k] = payload[k];
        return next;
      });
      setDraftId(row.id);
      setTried(false);
      setInviteTouched(true); // the draft's own invitation choice is kept
      window.scrollTo({ top: 0, behavior: 'smooth' });
      toast(`Draft resumed — ${row.name}`, 'blue');
    } catch (e) {
      toast(`Could not load draft: ${(e as Error).message}`, 'red');
    }
  };

  const deleteDraft = async (id: string) => {
    try {
      const res = await fetch(apiUrl(`/api/employees/drafts/${id}`), { method: 'DELETE', headers: getAuthHeaders() });
      if (!res.ok) {
        toast('Draft delete failed', 'red');
        return;
      }
      if (draftId === id) setDraftId(null);
      toast('Draft deleted', 'blue');
      loadDrafts();
    } catch {
      toast('Draft delete failed', 'red');
    }
  };

  const submit = async (mode: string) => {
    // BUG_503 — Save Draft SKIPS all validation: the draft captures the form
    // exactly as it stands (mandatory fields may still be missing) and POSTs
    // to /api/employees/drafts. The old toast-only no-op is gone; the draft id
    // from the response keeps follow-up saves on the same row.
    if (mode === 'draft') {
      setSubmitting(true);
      try {
        const res = await fetch(apiUrl('/api/employees/drafts'), {
          method: 'POST', headers: getAuthHeaders(),
          body: JSON.stringify({ ...(draftId ? { id: draftId } : {}), payload: draftPayload() }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast(`Draft save failed: ${data.error || res.statusText || 'unknown error'}`, 'red');
        } else {
          setDraftId(String(data.id || ''));
          toast('Draft saved', 'blue');
          loadDrafts();
        }
      } catch (e) {
        toast(`Draft save failed: ${(e as Error).message}`, 'red');
      } finally {
        setSubmitting(false);
      }
      return;
    }
    setTried(true);
    if (!valid) {
      // BUG_465/456 — name the blocker so HR knows exactly what to fix.
      const mgrMissing = missing.includes('mgr');
      const mobileBad = missing.includes('mobile') || mobileLenErr || mobileMissing;
      toast(tempPasswordMissing
        ? 'Enter the temporary password (Settings → Login Credentials: HR sets manually)'
        : companyEmailMissing
          ? 'Company email is required when credentials go to the company email'
          : contractDatesInvalid
            ? contractEndBeforeStart
              ? 'Contract End Date must be after the Contract Start Date'
              : 'Contract End Date cannot be in the past'
            : mgrMissing && missing.length === 1
              ? 'Reporting Manager is required'
              : mobileBad
                ? 'Mobile number must be exactly 10 digits'
                : missing.length
                  ? `${missing.length} mandatory field${missing.length > 1 ? 's' : ''} pending${mgrMissing ? ' (Reporting Manager not selected)' : ''}`
                  : 'Enter a valid personal email', 'red');
      return;
    }

    setSubmitting(true);
    try {
      // BUG_499 — no fabricated company email: the official email is the
      // optional Company Email ID when provided, else the personal email
      // (which is mandatory and server-unique-checked).
      // HRMS_BUG_291 — the personal email is no longer sent in the official
      // `email` field (the API fell back to it and ran the company-domain
      // rule on gmail/yahoo addresses). Only a real Company Email ID goes
      // there; the API fills the official column from the personal email.
      const officialEmail = String(f.companyEmail || '').trim();
      // BUG-01 fix: Resolve department/designation/branch IDs from the selected names
      // so the API gets UUIDs directly instead of relying on name resolution.
      const deptObj = deptObjs.find(d => d.name === f.dept);
      const desigObj = desigObjs.find(d => d.title === f.desig);
      const branchObj = branchObjs.find(b => b.name === f.branch);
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
        // BUG_495 — suffix / alias removed from the form and the payload.
        email: officialEmail,
        personalEmail: f.email,
        // BUG_500 — the credentials-target choice; the optional company email
        // is sent only when non-empty (the server whitelist may drop it).
        ...(String(f.companyEmail || '').trim() ? { companyEmail: String(f.companyEmail).trim() } : {}),
        loginEmailChoice: f.loginEmailChoice === 'company' ? 'company' : 'personal',
        phone: f.mobile,
        dateOfJoining: f.doj,
        employmentType: f.type,
        employeeSubType: f.subType,
        department: f.dept,
        departmentId: deptObj?.id, // BUG-01: send UUID directly
        // BUG_548 — saved on the employee (Employee.subDept) by the POST API; omitted when
        // Company > Settings → "Enable sub departments" is OFF.
        subDepartment: subDeptsEnabled ? f.subDept : undefined,
        designation: f.desig,
        designationId: desigObj?.id, // BUG-01: send UUID directly
        reportingManager: mgrValue, // BUG_465 — never the placeholder text
        branch: f.branch,
        branchId: branchObj?.id, // BUG-01: send UUID directly
        // Company Mapping (BUG_496/632) — tenant-bound, no UI field: when a
        // specific company is in scope its id + name are sent so the server
        // maps THIS company to the employee; at an "all companies" scope
        // nothing is sent and the server maps the tenant default company.
        ...(boundCompanyId
          ? { companyId: boundCompanyId, ...(boundCompany ? { company: boundCompany.name } : {}) }
          : {}),
        plant: f.plant,
        posting: f.posting,
        costCentre: f.cc,
        employeeCategory: f.category,
        grade: f.grade,
        skill: f.skill,
        isHOD: f.hod,
        // BUG_318 (CTC capture at Add Employee) — the Annual CTC + its default
        // component breakdown. The POST handler persists them through
        // upsertCompensation (source 'add_employee') after the employee row is
        // created, keeping the legacy Employee.salary column (which Transfer /
        // Promotion and the employee list read) in sync. Omitted entirely when
        // HR left the field empty.
        ...(Number.isFinite(ctcNum) && ctcNum > 0
          ? { ctc: ctcNum, ctcComponents: ctcComponents ?? undefined }
          : {}),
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
        // HRMS_BUG_293 — paymentMode is no longer sent (API default: Bank Transfer).
        pfApplicable: f.pfOn,
        esiApplicable: f.esiOn,
        // Bug sheet issue 8 — ESI Number: digits only, max 17 digits.
        esiNumber: esiDigits || undefined,
        ggciNumber: f.ggci,
        edliNumber: f.edli,
        groupMediclaimNo: f.gmc,
        groupPersonalAccidentNo: f.gpa,
        // BUG_498 — Optional Details section removed (salaryEmail dropped).
        // Access — the role KEY from the tenant-configured roles (bug sheet
        // issue 4): the backend stores it on the User account as-is.
        role: f.role || undefined,
        essLoginAccess: f.login,
        sendInvitation: f.invite,
        // BUG_505 — typed password for Settings → Login Credentials → "HR sets manually"
        ...(String(f.tempPassword || '').trim() ? { password: String(f.tempPassword).trim() } : {}),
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
        // BUG_495 — Status is system-controlled: the server defaults
        // employeeStatus from Settings → Probation & Notice ('probation' /
        // 'confirmed') and starts lifecycleStatus at 'pending_joining'. The
        // client sends no status overrides.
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

      // BUG_318 (CTC capture at Add Employee) — the CTC save is best-effort on
      // the server: when it failed the response carries a warning so HR knows
      // why Transfer / Promotion may still show the old (₹0) value.
      if (data.compensationWarning) toast(data.compensationWarning, 'red');

      // BUG-20: For 'Save & Add Another', confirm the save before resetting
      if (mode === 'another') {
        // BUG_502 — the saved employee makes the active draft redundant:
        // delete it fire-and-forget, clear the draft id, refresh the list.
        discardActiveDraft();
        toast(`Employee saved · ${savedEmployeeId} — now in Employee Management`, 'blue');
        // Reset the form for the next employee (only after the successful save — BUG_502)
        setF(INIT);
        setTried(false);
        setDone(null);
        setAvatar(null);
        // BUG_505 — the reset form re-reads the Invite-mode default (the
        // render-time adjustment runs again for the fresh radio state).
        setInviteTouched(false);
        setInviteModeSeen(null);
        // BUG_466/465 — the series counter moved and the new joiner is now a
        // manager candidate: refresh the server preview + manager list.
        setPreviewRefreshKey(k => k + 1);
        setManagerRefreshKey(k => k + 1);
        setSubmitting(false);
        // Show a brief confirmation that the previous employee was saved
        setTimeout(() => toast('Ready for next employee', 'blue'), 500);
        return;
      }

      // BUG_502 — same for the regular create path: a resumed draft that has
      // now become a real employee is deleted.
      discardActiveDraft();
      // BUG_466/465 — same refresh on the regular create path.
      setPreviewRefreshKey(k => k + 1);
      setManagerRefreshKey(k => k + 1);
      setDone({
        id: savedEmployeeId,
        dbId: savedEmployeeDbId,
        mode,
        name,
        email: f.email,
        doj: f.doj,
        // Snapshot of the radio HR chose — the result card must not re-read
        // the (resettable) form to know whether an email was expected.
        inviteMode: f.invite,
        invitation: data.invitation || null,
        message: data.message || null,
        // BUG_483 — a failed invitation (provider error or one the server could
        // not generate) is shown as a failure, never as "Invitation sent".
        invitationFailed: !!data.invitationFailed || (data.invitation ? !data.invitation.emailSent && !!data.invitation.failed : false),
        invitationError: data.invitationError || data.invitation?.emailError || null,
      });
      setShowPwd(false);
      toast(data.message || `Employee created · ${savedEmployeeId}`, data.invitationFailed || data.invitation?.failed ? 'red' : 'green');
    } catch (e) {
      toast(`Error: ${(e as Error).message || 'Failed to create employee'}`, 'red');
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    setF(INIT); setTried(false); setDone(null); setAvatar(null);
    // BUG_505 — fresh form → the Invite-mode default applies again.
    setInviteTouched(false); setInviteModeSeen(null);
    setShowPwd(false);
  };

  // Invitation delivery honesty — Share manually → "Reset password": the
  // Directory → Login Credentials flow (POST /api/employees/credentials, no
  // email) issues a fresh temporary password for this employee, which the card
  // then shows for HR to share. Used when the create/invite response did not
  // include the account's temporary password.
  const resetPassword = async () => {
    if (!done?.dbId || resetting) return;
    setResetting(true);
    try {
      const res = await fetch(apiUrl('/api/employees/credentials'), {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'selected', employeeIds: [done.dbId], notifyEmail: false, forceChange: true }),
      });
      const data = await res.json().catch(() => ({}));
      const rows: { username?: string; password?: string; success?: boolean; error?: string }[] = Array.isArray(data.results) ? data.results : [];
      const row = rows.find(r => r.success) || rows[0] || null;
      if (!res.ok || !row?.success) {
        toast(`Could not reset the password: ${row?.error || data.error || res.statusText || 'Unknown error'}`, 'red');
        return;
      }
      setShowPwd(false);
      setDone(d => (d ? { ...d, invitation: { ...(d.invitation || {}), username: row.username || d.invitation?.username, password: row.password || '' } } : d));
      toast('New temporary password issued — share it below (no email was sent)', 'blue');
    } catch (e) {
      toast(`Could not reset the password: ${(e as Error).message}`, 'red');
    } finally {
      setResetting(false);
    }
  };

  // BUG_400/483 — Resend goes through the New Joiners invite flow (POST
  // /api/employees/invite, explicit send): it re-issues the temporary password
  // and emails the SAME template with real credentials, reporting the REAL
  // delivery result. The card adopts the fresh credentials (the previous
  // password stops working) and the real outcome — never "delivered" when the
  // provider did not accept the message.
  const resendInvitation = async () => {
    if (!done?.dbId || resending) return;
    setResending(true);
    try {
      const res = await fetch(apiUrl('/api/employees/invite'), {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId: done.dbId, employeeIds: [done.dbId], mode: 'selected', send: true }),
      });
      const data = await res.json().catch(() => ({}));
      type InviteRow = { username?: string; password?: string; onboardingLink?: string; emailSent?: boolean; error?: string; emailWarning?: string; usedFallbackFrom?: boolean; deliveryCode?: string; deliveryNote?: string };
      const row: InviteRow | undefined = Array.isArray(data.results) ? data.results[0] : undefined;
      if (!res.ok) {
        toast(`Resend failed: ${data.error || res.statusText || 'Unknown error'}`, 'red');
        return;
      }
      const fresh = {
        username: row?.username || done.invitation?.username,
        password: row?.password || done.invitation?.password,
        onboardingLink: row?.onboardingLink || done.invitation?.onboardingLink,
      };
      if (row?.emailSent && Number(data.summary?.emailsSent || 0) > 0) {
        setShowPwd(false);
        setDone(d => (d ? {
          ...d,
          // A delivered resend IS a sent invitation — even when the record was
          // first saved with "Don't send yet".
          inviteMode: 'now',
          invitationFailed: false,
          invitationError: undefined,
          invitation: { ...(d.invitation || {}), ...fresh, emailSent: true, failed: false, status: 'sent', emailError: undefined, usedFallbackFrom: false, deliveryCode: 'delivered', deliveryNote: undefined },
        } : d));
        toast(`Invitation email delivered to ${done.email || 'the employee'} — fresh login credentials were sent`, 'green');
        return;
      }
      const reason = row?.error || row?.emailWarning || data.adminWarning || data.settingsNotice || data.autoCreateNotice || data.message || 'unknown reason';
      setDone(d => (d ? {
        ...d,
        inviteMode: 'now',
        invitationFailed: true,
        invitationError: reason,
        invitation: {
          ...(d.invitation || {}), ...fresh,
          emailSent: false, failed: true, status: 'failed', emailError: reason,
          usedFallbackFrom: !!row?.usedFallbackFrom,
          deliveryCode: row?.deliveryCode,
          deliveryNote: row?.deliveryNote || summarizeInvitationDelivery({ emailSent: false, emailError: reason, usedFallbackFrom: !!row?.usedFallbackFrom }).note,
        },
      } : d));
      toast(`Resend did NOT deliver: ${reason}`, 'red');
    } catch (e) {
      toast(`Resend failed: ${(e as Error).message}`, 'red');
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="content-in">
      <PageHeader icon="userPlus" title="Add Employee"
        sub="Enter only what HR needs to create the record — the employee completes personal, statutory and document details in ESS"
        actions={<>
          <Btn icon="upload" onClick={() => router.push('/employees/bulk-import')}>Bulk Import</Btn>
          <Btn icon="file" onClick={() => submit('draft')}>Save Draft</Btn>
        </>} />

      {/* Steps banner — the invitation step reflects the REAL outcome once the
          employee is saved (sent / scheduled / not sent / failed + reason); it
          never promises "Invitation sent" before or after a failed delivery. */}
      <div className="ae-steps">
        {(() => {
          const inv = inviteOutcome(done);
          return [['HR creates employee', done ? 'Saved' : 'You are here'], ['Employee ID generated', done ? done.id : 'Automatic'], [inv.label, inv.sub], ['Employee completes profile', 'In ESS'], ['Documents uploaded', 'In ESS'], ['HR verifies', 'Onboarding tracker →'], ['Employee activated', 'HR Head approval']].map(([t, s], i) => (
            <div key={t} className={`ae-st ${i === 0 && !done ? 'on' : ''}`}><span>{i + 1}</span><div><b style={i === 2 && inv.failed ? { color: '#dc2626' } : i === 2 && inv.tone === 'green' ? { color: '#15803d' } : undefined}>{t}</b><small style={i === 2 && inv.failed ? { color: '#b91c1c' } : undefined}>{s}</small></div></div>
          ));
        })()}
      </div>

      {/* BUG_503 — Drafts panel: shown when the tenant has saved drafts. Each
          row can be resumed back into the form or deleted (creator/admin). */}
      {drafts.length > 0 && (
        <Card title={<><span className="ae-n o"><Icon name="file" size={12} /></span>Drafts</>}
          sub={`${drafts.length} saved employee form${drafts.length === 1 ? '' : 's'} — resume or delete. Saving a real employee clears its draft.`}
          actions={draftId ? <Badge tone="blue">Editing draft {draftId}</Badge> : undefined}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 260, overflowY: 'auto' }}>
            {drafts.map(d => (
              <div key={d.id} className="row jb" style={{ border: '1px solid #e5ece8', borderRadius: 10, padding: '10px 12px', alignItems: 'center', gap: 12 }}>
                <div className="f1" style={{ minWidth: 0 }}>
                  <b className="sm">{d.name || 'Untitled draft'}</b>
                  <div className="muted xs" style={{ marginTop: 2 }}>
                    {d.createdAt ? `Created ${new Date(d.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : ''}
                    {d.createdByName ? ` · by ${d.createdByName}` : ''}
                    {d.updatedAt && d.updatedAt !== d.createdAt ? ` · updated ${new Date(d.updatedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : ''}
                  </div>
                </div>
                <div className="row g8" style={{ flexShrink: 0 }}>
                  <Btn small variant="ghost" icon="edit" onClick={() => resumeDraft(d)}>Resume</Btn>
                  <Btn small variant="ghost" icon="trash" onClick={() => deleteDraft(d.id)}>Delete</Btn>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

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
              {/* BUG_495 — Suffix, Alias and the Employee Status display are
                  removed: Employee Status is system-controlled (the server
                  starts every new record at Pending Joining). */}
              <Field label="Personal Email ID" req span={2}>
                <input className={`inp ${(bad('email') || (f.email && !emailFmt)) ? 'err' : ''}`} value={f.email} onChange={ev('email')} placeholder="name@gmail.com" />
                {f.email && !emailFmt && <span className="ferr"><Icon name="alert" size={11} />Enter a valid email format</span>}
                {f.email && emailFmt && <span className="fok"><Icon name="check" size={11} stroke={3} />Valid · invitation will be sent here</span>}
                {!f.email && <Err show={bad('email')}>Personal email is required to send the invite</Err>}
              </Field>
              <Field label="Mobile Number" req hint={smsInviteOn ? 'Required · 10 digits · SMS invite' : mobileInviteOn ? 'Required · 10 digits · WhatsApp invite' : 'Required · 10 digits · unique in the company'}>
                {/* BUG_456 — digits only (non-digits stripped as typed), max 10;
                    inline error when the number is missing or not exactly 10
                    digits, and for the server's duplicate rejection ("Mobile
                    number already exists"). Mandatory — counts in the counter. */}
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
                      : <Err show={tried}>Mobile number is required (10 digits)</Err>}
              </Field>
              {/* BUG_500 — Send credentials to: Company email / Personal email
                  (default Personal). The optional Company Email ID input sits
                  right next to it; it is required (inline error + submit
                  blocked) when the company choice is selected and left blank. */}
              <Field label="Send credentials to" hint="Who receives the login username / temp password">
                <div className="radios">{[['personal', 'Personal email'], ['company', 'Company email']].map(([k, l]) =>
                  <span key={k} className={`rad ${f.loginEmailChoice === k ? 'on' : ''}`} onClick={() => set('loginEmailChoice')(k)}><i />{l}</span>)}</div>
              </Field>
              <Field label="Company Email ID" hint="Optional · used when credentials go to the company email">
                <input
                  className={`inp ${companyEmailMissing && tried ? 'err' : ''}`}
                  value={f.companyEmail}
                  onChange={ev('companyEmail')}
                  placeholder="name@company-domain.com"
                />
                <Err show={companyEmailMissing && tried}>Company email is required when credentials go to the company email</Err>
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
              <Field label="Employment Type" req hint={employmentTypeMaster.loaded && !employmentTypeMaster.names.length ? 'No employment types configured — add them in Employee Configuration → Masters' : employmentTypeMaster.names.length ? 'From Employee Configuration masters' : undefined}>
                {/* WP-A masters wiring — master names as labels; the stored
                    value stays in the canonical EMPLOYMENT_TYPE_OPTIONS set. */}
                <div className="sel">
                  <select className={`inp ${bad('type') ? 'err' : ''}`} value={f.type} onChange={ev('type')}>
                    <option value="" disabled>Select type</option>
                    {empTypeOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                  <Icon name="down" size={14} />
                </div>
                <Err show={bad('type')}>Required</Err>
              </Field>
              {/* BUG_547 — Employee Sub Type lists the ACTIVE sub types of the
                  selected Employee Type from Company > Masters > Employee Sub
                  Types (parent type stored on each master row). Saved with the
                  employee (Employee.employeeSubType) by the POST API. */}
              <Field label="Employee Sub Type" req hint={!f.type ? 'Select employment type first' : subTypeMaster.loaded && !subTypeOptions.length ? `No active sub types under ${selectedTypeLabel} — add them in Company > Masters > Employee Sub Types` : `Active sub types of ${selectedTypeLabel} (Company > Masters > Employee Sub Types)`}>
                <DD
                  value={f.subType}
                  onChange={set('subType')}
                  options={subTypeOptions}
                  disabled={!f.type || !subTypeOptions.length}
                  err={bad('subType')}
                  placeholder={!f.type ? 'Select employment type first' : subTypeOptions.length ? 'Select sub type' : `No sub types for ${selectedTypeLabel}`}
                />
                {f.type && subTypeMaster.loaded && !subTypeOptions.length && (
                  <span className="ferr"><Icon name="alert" size={11} />Add an active sub type for {selectedTypeLabel} in Company &gt; Masters &gt; Employee Sub Types</span>
                )}
                <Err show={bad('subType')}>Required</Err>
              </Field>
              {/* Company module parity — departments come from the same API as
                  Company → Departments; no hardcoded fallback. */}
              <Field label="Department" req hint={deptNames.length ? undefined : 'No departments configured — add them in Company → Departments'}>
                <DD value={f.dept} onChange={set('dept')} options={deptNames} err={bad('dept')} placeholder={deptNames.length ? 'Select department' : 'No departments configured'} />
                <Err show={bad('dept')}>Required</Err>
              </Field>
              {/* BUG_548 — Sub Department: ALL active sub departments of the
                  selected department (child departments + the sub_department
                  master rows for that department), offered only while Company >
                  Settings → "Enable sub departments" is ON. The chosen one is
                  saved on the employee (Employee.subDept) by the POST API. */}
              {subDeptsEnabled && (
                <Field label="Sub Department" hint={!f.dept ? 'Optional · select a department first' : subDeptUnion.length ? `${subDeptUnion.length} sub department${subDeptUnion.length === 1 ? '' : 's'} of ${f.dept}` : `No sub departments for ${f.dept} — add them in Company > Masters > Sub Departments`}>
                  <DD
                    value={f.subDept}
                    onChange={set('subDept')}
                    options={subDeptUnion}
                    disabled={!f.dept || !subDeptUnion.length}
                    placeholder={!f.dept ? 'Select department first' : subDeptUnion.length ? 'Select if applicable' : 'No sub departments configured'}
                  />
                </Field>
              )}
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
              {/* BUG_318 (CTC capture at Add Employee) — the Annual CTC is
                  captured at creation (optional but recommended — until now it
                  was nowhere capturable, so Transfer / Promotion showed ₹0).
                  The expander shows the auto-derived breakdown (Basic / HRA /
                  Employer PF / Special allowance) that is sent with the
                  payload; it always sums to the total. Editing later happens
                  via the employee's Compensation (PUT /api/employees/{id}/compensation). */}
              <Field
                label="Annual CTC (₹ / year)"
                span={3}
                hint={ctcInvalid
                  ? undefined
                  : ctcNum > 0
                    ? `${formatInrCtc(ctcNum)} per year · breakdown derived automatically — editable later via the employee's Compensation`
                    : 'Recommended — drives Transfer / Promotion and the employee list. Leave empty only when the CTC is not decided yet.'}
              >
                <div className="row g8" style={{ alignItems: 'center' }}>
                  <input
                    className={`inp ${ctcInvalid ? 'err' : ''}`}
                    style={{ maxWidth: 240 }}
                    value={f.ctc}
                    onChange={ev('ctc')}
                    inputMode="numeric"
                    placeholder="e.g. 600000 (₹ / year)"
                  />
                  {ctcNum > 0 && (
                    <Btn small variant="ghost" icon={showCtcBreak ? 'down' : 'right'} onClick={() => setShowCtcBreak(!showCtcBreak)}>
                      {showCtcBreak ? 'Hide breakdown' : 'View breakdown'}
                    </Btn>
                  )}
                </div>
                {ctcInvalid && <span className="ferr"><Icon name="alert" size={11} />Enter a positive number — annual cost to company in ₹ (e.g. 600000 for ₹6,00,000)</span>}
                {ctcNum > 0 && showCtcBreak && ctcComponents && (
                  <div className="cfg-sum" style={{ marginTop: 8 }}>
                    {ctcComponents.map(c => <span key={c.component}><em>{c.component}</em>{formatInrCtc(c.annual)} · {formatInrCtc(c.monthly || 0)}/mo</span>)}
                  </div>
                )}
              </Field>
              {/* BUG_465 — Reporting Manager is mandatory. HRMS_BUG_290 — the picker
                  lists only manager-level employees (dedicated read endpoint, no page
                  limit); the placeholder is NEVER a selectable value, so the mandatory
                  counter and the Create button both require a real pick — an empty
                  field shows the inline error and the POST API rejects it. */}
              <Field label="Reporting Manager" req span={3} hint={managersLoaded && !mgrOptions.length ? 'No employees yet — create the manager first, then this joiner' : managersFallback ? `No manager-level employee yet — showing all ${mgrOptions.length} active employee${mgrOptions.length === 1 ? '' : 's'} so the first manager can be assigned` : `${mgrOptions.length} manager-level employee${mgrOptions.length === 1 ? '' : 's'} to report to · required`}>
                <DD
                  value={mgrValue}
                  onChange={set('mgr')}
                  options={mgrOptions}
                  disabled={!mgrOptions.length}
                  err={bad('mgr') || (!!tried && !mgrValue)}
                  placeholder={managersLoaded ? (mgrOptions.length ? 'Search or select manager' : 'No managers to report to') : 'Loading managers…'}
                />
                <Err show={bad('mgr') || (!!tried && !mgrValue)}>Reporting Manager is required — the joiner must report to an employee</Err>
              </Field>
            </Grid>
          </Card>

          {/* 2b. Tenure, Probation & Contract */}
          <Card title={<><span className="ae-n">2b</span>Tenure, Probation & Contract</>} sub={f.type ? `Rules applied for ${f.type}` : 'Fields switch on or off based on the employment type'}>
            <Grid cols={3}>
              {(f.type === 'Contract' || f.type === 'Casual') && (
                <Field label="Contractor" req>
                  <DD value={f.contractor} onChange={set('contractor')} options={contractorOptions} err={bad('contractor')} placeholder="Select vendor/contractor" />
                </Field>
              )}
              {['Contract', 'Casual', 'Apprentice', 'Consultant'].includes(f.type) && (
                <>
                  {/* BUG_626 — Contract End Date must be after the Contract Start
                      Date and not in the past: inline errors + the save is
                      blocked; POST /api/employees enforces the same rule. */}
                  <Field label="Contract Start Date" req hint="Defaults to the date of joining"><input type="date" className="inp" value={f.contractStart || f.doj} onChange={ev('contractStart')} /></Field>
                  <Field label="Contract End Date" req hint={contractEndBeforeStart ? undefined : 'After the start date · renewal reminder 30 days before'}>
                    <input type="date" className={`inp ${contractDatesInvalid ? 'err' : ''}`} value={f.contractEnd} onChange={ev('contractEnd')} />
                    {contractEndBeforeStart && <span className="ferr"><Icon name="alert" size={11} />Contract End Date must be after the Contract Start Date</span>}
                    {!contractEndBeforeStart && contractEndInPast && <span className="ferr"><Icon name="alert" size={11} />Contract End Date cannot be in the past</span>}
                  </Field>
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

          {/* 3. Company mapping (BUG_496/632) — the Company / Legal Entity
              field and the "auto-bound to your company switcher" wording are
              REMOVED: the tenant is the company, so the created employee is
              mapped to the session's company server-side (payload.companyId).
              Branch, plant, cost centre and posting stay. */}
          <Card title={<><span className="ae-n">3</span>Company Mapping</>} sub="Employees are created for your own company (the tenant) — branch, plant and cost centre drive attendance, payroll and statutory mapping">
            <Grid cols={3}>
              {/* BUG-05: Plant is now OPTIONAL — options from /api/plants */}
              <Field label="Plant" hint={plantNames.length ? 'Optional · from Company → Plants' : 'Optional · no plants configured'}>
                <DD value={f.plant} onChange={set('plant')} options={plantOptions} placeholder="Select if applicable" />
              </Field>
              {/* Company module parity — branches come from the same API as
                  Company → Branches; no hardcoded fallback. */}
              <Field label="Branch / Work Location" req hint={branchNames.length ? undefined : 'No branches configured — add them in Company → Branches'}>
                <DD value={f.branch} onChange={set('branch')} options={branchNames} err={bad('branch')} placeholder={branchNames.length ? 'Select branch' : 'No branches configured'} />
                <Err show={bad('branch')}>Required</Err>
              </Field>
              <Field label="Cost Centre" hint={costCentreOptions.length ? 'Optional · from Employee Configuration masters' : 'Optional'}>
                <DD value={f.cc} onChange={set('cc')} options={costCentreOptions} placeholder="Select if known" />
              </Field>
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
                  <div className="idg-need">{[['Employment type', f.type], ...(matchedSeries?.includeDepartmentCode ? [['Department', f.dept]] : [])].map(([l, v]) =>
                    <span key={l} className={v ? 'ok' : ''}><Icon name={v ? 'check' : 'clock'} size={11} stroke={2.6} />{l}</span>)}</div></div>
              </div>
            ) : f.idMode === 'manual' ? (
              <Grid cols={3}>
                <Field label="Employee ID" req span={2} hint={shownEmpId ? `Suggested from series: ${shownEmpId}` : 'Must follow a configured series format'}>
                  <input className="inp mono" value={f.manualId} onChange={ev('manualId')} placeholder={shownEmpId || 'e.g. MQ-SD-0054'} />
                </Field>
                <Field label="Reason" hint="Logged in edit log"><DD value={f.idReason} onChange={set('idReason')} options={['Rejoining employee', 'Migrated from old HRMS', 'Client-mandated ID', 'Other']} placeholder="Select reason" /></Field>
              </Grid>
            ) : (
              <div className="idg">
                <div className="idg-out">
                  {/* BUG_466 — the ID below is the SERVER's preview (same generator
                      as the save): it is the ID that will be assigned. */}
                  <span className="muted xs">Will be assigned on save{idFollowHint ? ` · ${idFollowHint}` : ''}{empId && previewReady && cfgLoaded && !serverPreview && f.idMode === 'auto' ? ' · confirming with the series…' : ''}</span>
                  <b className="mono">{shownEmpId}</b>
                </div>
              </div>
            )}
              </>
            )}
          </Card>

          {/* BUG_498 — the whole Optional Details section is removed: the
              Company Email ID moved into Basic Information (BUG_500) and the
              Salary Email ID field is gone. */}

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
              <Field label="Payroll Currency" hint={currencyOptions.length ? 'From Employee Configuration masters — the ISO code is saved' : undefined}>
                {/* WP-A masters wiring — display the master name, submit the
                    ISO code when the master provides one (fallback: the name). */}
                <div className="sel">
                  <select className="inp" value={f.currency} onChange={ev('currency')} disabled={!f.salaryCalc}>
                    {currencyOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                  <Icon name="down" size={14} />
                </div>
              </Field>
              {/* HRMS_BUG_293 — Payment Mode field removed (change request): the
                  API defaults to Bank Transfer; bank details are collected in ESS. */}
              <div />
              <div />
              <TglF label="PF Applicable" value={f.pfOn} onChange={set('pfOn')} on="Yes" disabled={f.type === 'Consultant'} hint={f.type === 'Consultant' ? 'Not for consultants' : ''} />
              {/* BUG_554 — PF Number is issued from the PLANT's PF sub code (Company
                  → Plants): the field exists only while the tenant has plants and
                  PF applies, and nothing is fabricated — no plants / no usable
                  sub code → no field. The preview shows the EPFO Member ID prefix
                  the server completes with the next free member number on save. */}
              {plantNames.length > 0 && f.pfOn && (
                <Field label="PF Number" hint="Issued on save from the plant's PF sub code (Company → Plants)">
                  <div className="locked"><Icon name="lock" size={13} /><span>{
                    !f.plant ? 'Select plant — the number follows its PF sub code'
                      : plantPfSubCode[f.plant] == null ? 'Plant has no PF sub code — set it in Company → Plants'
                        : (composePfMemberId(plantPfSubCode[f.plant]) || 'Plant PF sub code is not a usable EPFO code (e.g. APHYD1234567000)') + ' next free member no.'
                  }</span></div>
                </Field>
              )}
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
              {/* BUG_550 — the Employee Role dropdown lists the tenant's ACTIVE
                  roles from Company > Masters > Roles (RBAC Role table, via
                  GET /api/rbac/roles?activeOnly=1), not the seeded system-role
                  registry. The chosen role KEY is saved with the employee and
                  written on the User account, so it really controls access. */}
              <Field label="Employee Role" req hint="Active roles from Company > Masters > Roles">
                <div className="sel">
                  <select className={`inp ${bad('role') ? 'err' : ''}`} value={f.role} onChange={ev('role')}>
                    <option value="" disabled>{rolesLoading ? 'Loading roles…' : roleSelectOptions.length ? 'Select role' : 'No roles configured'}</option>
                    {roleSelectOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                  <Icon name="down" size={14} />
                </div>
                {!rolesLoading && !roleSelectOptions.length && (
                  <span className="ferr"><Icon name="alert" size={11} />No roles configured yet — create them in Company &gt; Masters &gt; Roles, then they appear here.</span>
                )}
                <Err show={bad('role')}>Required</Err>
              </Field>
              <Field label="Profile Completion Due" hint="Complete-by date goes into the invitation email; reminders sent until submitted">
                <DD value={f.dueDays} onChange={set('dueDays')} options={[...PROFILE_COMPLETION_DUE_OPTIONS]} />
              </Field>
              <Field label="ESS Login Access" hint={!autoCreateLogin ? 'Employee Settings → Login Credentials: "Auto-create login for every employee" is OFF — the login is created only when you send an invite or assign a password' : autoCreateLogin && loginCfg ? 'Login account created on save (Employee Settings: auto-create login ON); credentials are emailed only when an invitation is sent' : undefined}>
                <div className="tgl-inline" onClick={() => set('login')(!f.login)}><span className={`tgl ${f.login ? 'on' : ''}`}><i /></span>{f.login ? 'Enabled on creation' : 'Disabled'}</div>
              </Field>
              {/* Bug sheet issue 6 — the invitation follows the selected radio
                  exactly: "Send now" sends immediately; "Schedule" sends on the
                  chosen date (server sweeps due invitations); "Don't send yet"
                  sends nothing. No automatic immediate send. */}
              <Field label="Send Invitation" span={2} hint={!f.login ? 'ESS Login Access is disabled — no login account or invitation is created until it is enabled above' : f.invite === 'now' ? 'Email goes out immediately on save' : f.invite === 'schedule' ? 'Email goes out on the selected date' : autoCreateLogin ? 'No invitation email; the login account is still created (Employee Settings: auto-create login)' : 'No invitation email or login account will be created'}>
                <div className="radios">{[['now', 'Send now'], ['schedule', 'Schedule'], ['later', "Don't send yet"]].map(([k, l]) =>
                  <span key={k} className={`rad ${f.invite === k ? 'on' : ''}`} onClick={() => set('invite')(k)}><i />{l}</span>)}</div>
              </Field>
              {f.invite === 'schedule'
                ? <Field label="Send On" hint={f.inviteDate ? `Scheduled for ${new Date(f.inviteDate).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : 'Pick the exact date & time to send'}>
                  <input type="datetime-local" className="inp" value={f.inviteDate} onChange={ev('inviteDate')} />
                </Field>
                : <Field label="Invitation Email"><Btn icon="eye" onClick={() => setPreview(true)}>Preview email</Btn></Field>}
              {/* BUG_505 — Settings → Login Credentials → Initial password = "HR
                  sets manually": HR types the temporary password here and it goes
                  into the invitation email (validated against the Login &
                  Security policy server-side). Required for Send now / Schedule;
                  with "Don't send yet" it is offered while auto-create login is
                  ON (the account is created from it) and optional otherwise. */}
              {hrManualPassword && (f.invite !== 'later' || autoCreateLogin) && (
                <Field label="Temporary Password" req={f.invite !== 'later'} span={3} hint={f.invite === 'later' ? 'Optional now — with auto-create login ON the account is created from this password; leave empty to skip the account' : 'HR sets the initial password (Settings → Login Credentials) · must satisfy the Login & Security password policy'}>
                  <input
                    className={`inp ${tempPasswordMissing && tried ? 'err' : ''}`}
                    type="text"
                    autoComplete="new-password"
                    value={f.tempPassword}
                    onChange={ev('tempPassword')}
                    placeholder="Initial password for the joiner"
                  />
                  <Err show={tempPasswordMissing}>Temporary password is required — Employee Settings has Initial password = HR sets manually</Err>
                </Field>
              )}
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
              <dt>Employee ID</dt><dd className="mono">{shownEmpId || '—'}</dd>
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
              {['Name & salutation', 'Personal email & mobile', 'Plant, branch, posting', 'Type, sub type, dept, sub dept', 'Designation, grade, skill, HOD', 'Contract / trainee / probation dates', 'Payroll, PF / ESI / GGCI / EDLI / GMC / GPA', 'Notice & confirmation dates (from configuration)'].map(x => <li key={x}><Icon name="briefcase" size={12} />{x}</li>)}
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

      {/* Success — BUG-09/10/11: show credentials + email status. Invitation
          delivery honesty: the card ALWAYS states whether the email really went
          out (with the provider's reason when it did not) and offers everything
          HR needs to share the invitation manually instead. */}
      <Modal open={!!done} onClose={() => setDone(null)} w={620} title="Employee created" sub={done && `${done.name} · ${done.id}`}
        footer={done && <><Btn onClick={reset}>Add another employee</Btn><Btn variant="primary" icon="eye" onClick={() => router.push('/employees/onboarding-tracker')}>Go to Onboarding Tracker</Btn></>}>
        {done && <div className="send-prog">
          {(() => {
            // BUG_483 - the invitation step names the REAL outcome (shared with
            // the steps banner): a provider failure reads "Invite failed" with
            // the classified reason, never "Invitation sent".
            const inv = inviteOutcome(done);
            return [['Employee record created', 'userCheck', 'Status: Pending Joining', false], ['Employee ID generated', 'idcard', done.id, false], [inv.label, inv.failed ? 'alert' : 'send', inv.sub, inv.failed], ['ESS profile assigned', 'list', `${essCardRows.filter(([, r]) => r === 'Required').length} sections required`, false]].map(([l, ic, s, bad], i) =>
              <div key={String(l)} className="sp-row" style={{ animationDelay: `${i * 0.12}s` }}><span className="ic-sq"><Icon name={ic} size={14} /></span><div><b className="sm">{l}</b><div className="muted xs">{s}</div></div><Icon name={bad ? 'alert' : i === 2 && inv.tone === 'blue' ? 'clock' : 'check'} size={14} stroke={2.6} style={{ color: bad ? '#ef4444' : i === 2 && inv.tone === 'blue' ? '#2563eb' : '#16a34a' }} /></div>);
          })()}

          {/* BUG-10/17: email delivery status — shown for EVERY invite mode (sent /
              scheduled / not sent / failed), so the card never implies an email
              went out that the joiner did not receive. */}
          {(() => {
            const inv = inviteOutcome(done);
            const delivered = !!done.invitation?.emailSent;
            const scheduled = !delivered && (done.inviteMode === 'schedule' || done.invitation?.status === 'scheduled');
            const notSent = done.inviteMode === 'later' || done.invitation?.status === 'not_sent';
            const detail = done.invitationError || done.invitation?.emailError;
            const bg = inv.tone === 'green' ? '#f0fdf4' : inv.tone === 'red' ? '#fef2f2' : '#eff6ff';
            const bd = inv.tone === 'green' ? '#10b981' : inv.tone === 'red' ? '#ef4444' : '#bfdbfe';
            const fg = inv.tone === 'green' ? '#16a34a' : inv.tone === 'red' ? '#ef4444' : '#2563eb';
            return (
              <div role="status" style={{ marginTop: 8, padding: '10px 14px', background: bg, border: `1px solid ${bd}`, borderRadius: 8 }}>
                <div className="row g8" style={{ alignItems: 'center' }}>
                  <Icon name={inv.tone === 'green' ? 'check' : inv.tone === 'red' ? 'alert' : 'clock'} size={14} style={{ color: fg }} />
                  <span className="sm strong">
                    {delivered
                      ? `Invitation email delivered to ${done.email || 'the employee'}`
                      : scheduled
                        ? 'Invitation scheduled — the email goes out on the chosen date (not sent yet)'
                        : notSent
                          ? 'No invitation email was sent — "Don\'t send yet" was selected'
                          : 'Invite failed — the email was NOT delivered'}
                  </span>
                </div>
                {!delivered && <div className="xs" style={{ marginTop: 4, color: '#334155' }}>{inv.sub}</div>}
                {detail && detail !== inv.sub && <div className="muted xs" style={{ marginTop: 4 }}>Provider detail: {detail}</div>}
                {inv.tone === 'red' && done.dbId && (
                  <div style={{ marginTop: 8 }}>
                    <Btn small icon="send" disabled={!!resending} onClick={resendInvitation}>{resending ? 'Sending…' : 'Resend Invitation Email'}</Btn>
                  </div>
                )}
              </div>
            );
          })()}

          {/* BUG-09: Share manually — always available: username, masked
              temporary password (reveal + copy) and the links. BUG_505 — with
              "Don't send yet" the account is still auto-created (Employee
              Settings), so the credentials are shown for HR to share securely.
              When the server did not return a password, say so and offer
              "Reset password" (the Directory → Login Credentials flow) instead
              of pretending. */}
          {(() => {
            const inv = done.invitation;
            const username = inv?.username || '';
            const password = inv?.password || '';
            const link = inv?.onboardingLink || '';
            const loginUrl = inv?.loginUrl || '';
            if (!username && !password && !link && !done.dbId) return null;
            const failed = inviteOutcome(done).failed;
            const copy = (value: string, label: string) => { navigator.clipboard?.writeText(value); toast(`${label} copied`, 'blue'); };
            return (
              <div style={{ marginTop: 12, padding: '12px 14px', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8 }}>
                <div className="strong sm" style={{ marginBottom: 4, color: '#92400e' }}>
                  {failed ? 'Share manually — the employee did not receive the email' : 'Share manually (optional)'}
                </div>
                <div className="muted xs" style={{ marginBottom: 10 }}>Share these through a secure channel (not a group chat). The employee must set a new password the first time they sign in.</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: '8px 12px', alignItems: 'center', fontSize: 13 }}>
                  {username && <>
                    <span className="muted">Username</span>
                    <span style={{ fontFamily: 'monospace', fontWeight: 600, wordBreak: 'break-all' }}>{username}</span>
                    <Btn small variant="ghost" icon="copy" onClick={() => copy(username, 'Username')}>Copy</Btn>
                  </>}
                  <span className="muted">Password</span>
                  {password
                    ? <>
                        <span style={{ fontFamily: 'monospace', fontWeight: 700, background: '#d1fae5', padding: '2px 8px', borderRadius: 4, border: '1px solid #10b981', wordBreak: 'break-all' }}>{showPwd ? password : '••••••••••••'}</span>
                        <span className="row g8" style={{ flexWrap: 'nowrap' }}>
                          <Btn small variant="ghost" icon="eye" onClick={() => setShowPwd(v => !v)} aria-label={showPwd ? 'Hide temporary password' : 'Reveal temporary password'}>{showPwd ? 'Hide' : 'Reveal'}</Btn>
                          <Btn small icon="copy" onClick={() => copy(password, 'Temporary password')}>Copy</Btn>
                        </span>
                      </>
                    : <>
                        <span className="xs" style={{ color: '#92400e' }}>Not available — the server did not return the temporary password (it was only ever placed in the invitation email). Reset it to issue a new one.</span>
                        <Btn small icon="key" disabled={!done.dbId || !!resetting} onClick={resetPassword}>{resetting ? 'Resetting…' : 'Reset password'}</Btn>
                      </>}
                  {loginUrl && <>
                    <span className="muted">Sign-in page</span>
                    <span style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all' }}>{loginUrl}</span>
                    <Btn small variant="ghost" icon="copy" onClick={() => copy(loginUrl, 'Sign-in link')}>Copy</Btn>
                  </>}
                  {link && <>
                    <span className="muted">Onboarding link</span>
                    <span style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all' }}>{link}</span>
                    <Btn small variant="ghost" icon="copy" onClick={() => copy(link, 'Invitation link')}>Copy</Btn>
                  </>}
                </div>
                {link && <div className="muted xs" style={{ marginTop: 8 }}>The onboarding link expires on {done.invitation?.expiresAt ? new Date(done.invitation.expiresAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'the date configured in Settings → Invite'} — the employee can also sign in with the username and password above.</div>}
              </div>
            );
          })()}
        </div>}
      </Modal>
    </div>
  );
}
