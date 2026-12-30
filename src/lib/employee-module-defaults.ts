/**
 * Employee Module — defaults for the Configuration & Settings pages.
 *
 * Shared between the API (/api/employee-module/*) and the client pages
 * (/employees/configuration, /employees/settings). The API merges stored
 * rows over these defaults so the client always receives a complete
 * section payload; the client uses them for Reset.
 *
 * Mirrors the reference design (Genspark Employee Module — set/emp-config.jsx,
 * set/emp-settings.jsx, set/common.jsx).
 */

// Document Requirements — the default list is derived from the built-in upload
// slots of the onboarding validator (pure module, safe on the client too).
import { DOCUMENT_SLOTS, type DocumentRequirement } from './onboarding-validation'

// ─── Employee Code ────────────────────────────────────────────────────
export interface EmployeeCodeSection {
  prefix: string
  incDept: boolean
  dept: string // department used for the live preview
  sep: string
  start: string
  digits: number
  suffix: string
  scope: string
  reset: string
  manual: boolean
  lockAfterActivation: boolean
  regenerateOnTransfer: boolean
}

export const DEFAULT_EMPLOYEE_CODE: EmployeeCodeSection = {
  prefix: 'MQ',
  incDept: true,
  dept: '',
  sep: '-',
  start: '001',
  digits: 4,
  suffix: '',
  scope: 'Per company',
  reset: 'Never',
  manual: false,
  lockAfterActivation: true,
  regenerateOnTransfer: false,
}

// ─── Profile Fields (Employee Configuration) ─────────────────────────
export const STAGES = ['At Creation (HR)', 'During Onboarding', 'Before Confirmation', 'Optional'] as const
export type Stage = (typeof STAGES)[number]

export interface ProfileField {
  n: string // field label
  t: string // type badge
  lock: boolean // system-locked (always visible+mandatory)
  req: boolean
  stage: string
  ess: boolean
  vis: boolean
}

export interface ProfileFieldsSection {
  preset: string
  sections: Record<string, ProfileField[]>
}

// [name, type, 'L' | 'M' | 'O'] — L = locked/system, M = mandatory, O = optional
const PF_SECTIONS: Record<string, [string, string, string][]> = {
  'Basic Details': [
    ['Employee Code', 'Auto', 'L'],
    ['First Name', 'Text', 'L'],
    ['Middle Name', 'Text', 'O'],
    ['Last Name', 'Text', 'M'],
    ['Gender', 'Dropdown', 'M'],
    ['Date of Birth', 'Date', 'M'],
    ['Marital Status', 'Dropdown', 'O'],
    ['Nationality', 'Dropdown', 'O'],
    ['Photo', 'File', 'O'],
  ],
  'Job Details': [
    ['Company', 'Dropdown', 'L'],
    ['Department', 'Dropdown', 'L'],
    ['Designation', 'Dropdown', 'L'],
    ['Date of Joining', 'Date', 'L'],
    ['Employee Type', 'Dropdown', 'M'],
    ['Employee Sub Type', 'Dropdown', 'O'],
    ['Grade', 'Dropdown', 'M'],
    ['Plant', 'Dropdown', 'O'],
    ['Branch', 'Dropdown', 'M'],
    ['Reporting Manager', 'Dropdown', 'M'],
    ['Cost Center', 'Dropdown', 'O'],
    ['Contractor', 'Dropdown', 'O'],
  ],
  'Contact & Address': [
    ['Official Email', 'Email', 'M'],
    ['Personal Email', 'Email', 'M'],
    ['Mobile Number', 'Number', 'L'],
    ['Alternate Mobile', 'Number', 'O'],
    ['Current Address', 'Text', 'M'],
    ['Permanent Address', 'Text', 'O'],
    ['Pin Code', 'Number', 'M'],
  ],
  Statutory: [
    ['PAN', 'Text', 'M'],
    ['Aadhaar', 'Text', 'M'],
    ['UAN', 'Text', 'O'],
    ['ESI Number', 'Text', 'O'],
    ['Passport Number', 'Text', 'O'],
  ],
  'Bank Details': [
    ['Bank Name', 'Dropdown', 'M'],
    ['Account Number', 'Number', 'M'],
    ['IFSC Code', 'Text', 'M'],
    ['Bank Branch Name', 'Text', 'O'],
  ],
  'Emergency & Family': [
    ['Emergency Contact Name', 'Text', 'M'],
    ['Emergency Contact Number', 'Number', 'M'],
    ['Relationship', 'Dropdown', 'M'],
    ['Nominee Details', 'Text', 'O'],
  ],
}

function initProfileFields(): Record<string, ProfileField[]> {
  return Object.fromEntries(
    Object.entries(PF_SECTIONS).map(([s, fs]) => [
      s,
      fs.map(([n, t, m]) => ({
        n,
        t,
        lock: m === 'L',
        req: m !== 'O',
        stage: m === 'L' ? STAGES[0] : m === 'M' ? (['Job Details'].includes(s) ? STAGES[0] : STAGES[1]) : STAGES[3],
        ess: !['Job Details'].includes(s) && m !== 'L',
        vis: true,
      })),
    ])
  )
}

export const DEFAULT_PROFILE_FIELDS: ProfileFieldsSection = {
  preset: 'Standard',
  sections: initProfileFields(),
}

// ─── Probation & Notice ───────────────────────────────────────────────
export interface NoticeRow {
  type: string
  probationMonths: number
  noticeInProbation: number
  noticeAfter: number
  managersNotice: number
}

export interface ProbationNoticeSection {
  probEnabled: boolean
  months: number
  maxExtensions: string
  extDuration: string
  reviewReminder: number
  confirmBy: string
  /**
   * How the Confirmation Date is set on the Add Employee form (bug sheet
   * issue 2): 'auto' — the system calculates it from the configured
   * probation period (locked field); 'manual' — the field stays editable so
   * HR can enter the confirmation date.
   */
  confirmationMode: 'auto' | 'manual'
  noAction: string
  reviewFormRequired: boolean
  autoLetter: boolean
  restrictLeave: boolean
  noticeRows: NoticeRow[]
  buyout: boolean
  earlyRelease: boolean
  leaveAdjust: boolean
  withdrawalUntil: string
}

export const DEFAULT_PROBATION_NOTICE: ProbationNoticeSection = {
  probEnabled: true,
  months: 6,
  maxExtensions: '1',
  extDuration: '3 months',
  reviewReminder: 15,
  confirmBy: 'Manager + HR',
  confirmationMode: 'auto',
  noAction: 'Escalate to HR head',
  reviewFormRequired: true,
  autoLetter: true,
  restrictLeave: false,
  noticeRows: [
    { type: 'Full-time', probationMonths: 6, noticeInProbation: 30, noticeAfter: 60, managersNotice: 90 },
    { type: 'Part-time', probationMonths: 3, noticeInProbation: 15, noticeAfter: 30, managersNotice: 30 },
    { type: 'Contract', probationMonths: 0, noticeInProbation: 7, noticeAfter: 15, managersNotice: 15 },
    { type: 'Intern', probationMonths: 0, noticeInProbation: 7, noticeAfter: 7, managersNotice: 7 },
  ],
  buyout: true,
  earlyRelease: true,
  leaveAdjust: false,
  withdrawalUntil: 'HR approval',
}

// ─── Access & Permissions ──────────────────────────────────────────────
export const ACCESS_ROLES = [
  ['Tenant Admin', 'Full access'],
  ['HR Admin', 'All employees'],
  ['HR Executive', 'Assigned branches'],
  ['Manager', 'Direct & indirect reports'],
  ['Employee', 'Own profile'],
] as const
export const ACCESS_ACTS = ['View', 'Create', 'Edit', 'Delete', 'Approve', 'Export'] as const
export const ACCESS_MODS = [
  'Employee Profile',
  'Job & Compensation',
  'Bank & Statutory',
  'Documents',
  'Probation',
  'Transfer',
  'Resignation / Exit',
  'Bulk Operations',
  'Settings',
] as const

export interface AccessPermissionsSection {
  matrix: number[][][] // [roleIndex][moduleIndex][actionIndex] — 1 allowed, 0 denied, -1 n/a
  hrExecScope: string
  managerScope: string
  directoryShows: string
  maskStatutory: boolean
  logSalaryViews: boolean
}

function seedMatrix(): number[][][] {
  const seed = (r: number) =>
    ACCESS_MODS.map((_, i) =>
      ACCESS_ACTS.map((_, j) =>
        r === 0
          ? 1
          : r === 1
            ? Number(!(i === 8 && j > 0))
            : r === 2
              ? (j < 3 && i < 7 ? 1 : 0)
              : r === 3
                ? (j === 0 && i < 7) || (j === 4 && [4, 5, 6].includes(i))
                  ? 1
                  : 0
                : (j === 0 && i < 4 ? 1 : j === 2 && i === 0 ? 1 : -1)
      )
    )
  return ACCESS_ROLES.map((_, r) => seed(r))
}

export const DEFAULT_ACCESS_PERMISSIONS: AccessPermissionsSection = {
  matrix: seedMatrix(),
  hrExecScope: 'Assigned branches',
  managerScope: 'Direct & indirect reports',
  directoryShows: 'Name, designation, dept',
  maskStatutory: true,
  logSalaryViews: true,
}

// ─── Login & Security ─────────────────────────────────────────────────
export interface LoginSecuritySection {
  minLen: number
  mustContain: string[]
  pwExpiry: string
  preventReuse: string
  mfa: string
  lockAfter: string
  autoUnlock: string
  sessionTimeout: string
  mobileApp: boolean
  sso: boolean
  ipRestrict: boolean
  concurrentSessions: boolean
}

export const DEFAULT_LOGIN_SECURITY: LoginSecuritySection = {
  minLen: 8,
  mustContain: ['Uppercase', 'Number', 'Special character'],
  pwExpiry: '90 days',
  preventReuse: '5 passwords',
  mfa: 'Admins & HR',
  lockAfter: '5 failed attempts',
  autoUnlock: '30 minutes',
  sessionTimeout: '30 minutes',
  mobileApp: true,
  sso: false,
  ipRestrict: false,
  concurrentSessions: true,
}

// ─── Onboarding & Separation ──────────────────────────────────────────
export interface ChecklistStep {
  name: string
  owner: string
  when: string
  enabled: boolean
}

export interface OnboardingSeparationSection {
  onboarding: ChecklistStep[]
  separation: ChecklistStep[]
  statusDuring: string
  activateWhen: string
  sepTypes: string
  retirementAge: number
  exitInterview: string
  rehireDefault: string
  /**
   * HRMS_BUG_584 — Reinstatement grace period (days). A former employee who
   * returns WITHIN this many days of the last working day is REINSTATED on the
   * same Employee ID with every record kept; after it the Rejoining flow issues
   * a new ID from the Employee Code series (old ID archived, HRMS_BUG_587).
   * 0 disables reinstatement (every return is a rejoin).
   */
  reinstatementGraceDays: number
  /**
   * HRMS_BUG_281 — how long (hours) a REJECTED resignation request stays on
   * top of the employee's "My Resignation" page as a status card. After the
   * window it moves to the page's history section and only the normal
   * application form shows. Measured from the decision date.
   */
  rejectedRequestVisibleHours: number
  blockFF: boolean
  autoLetters: boolean
}

export const DEFAULT_ONBOARDING_SEPARATION: OnboardingSeparationSection = {
  onboarding: [
    { name: 'Send invite & collect details', owner: 'Joiner', when: 'Day -7', enabled: true },
    { name: 'HR verifies documents', owner: 'HR Executive', when: 'Day -3', enabled: true },
    { name: 'IT asset & email setup', owner: 'IT Admin', when: 'Day -1', enabled: true },
    { name: 'Welcome & induction', owner: 'HR', when: 'Day 0', enabled: true },
    { name: 'Buddy assignment', owner: 'Manager', when: 'Day 0', enabled: false },
    { name: '30-day check-in', owner: 'Manager', when: 'Day 30', enabled: true },
  ],
  separation: [
    { name: 'Resignation approval', owner: 'Manager → HR', when: 'Day 0', enabled: true },
    { name: 'Knowledge transfer', owner: 'Manager', when: 'Notice', enabled: true },
    { name: 'Asset return', owner: 'IT Admin', when: 'LWD -2', enabled: true },
    { name: 'Department clearances', owner: 'Finance, Admin', when: 'LWD -1', enabled: true },
    { name: 'Exit interview', owner: 'HR', when: 'LWD', enabled: true },
    { name: 'Full & final settlement', owner: 'Payroll', when: 'LWD +30', enabled: true },
  ],
  statusDuring: 'Pre-joining',
  activateWhen: 'All mandatory steps done',
  sepTypes: 'Resignation, Termination, Retirement, Absconding',
  retirementAge: 58,
  exitInterview: 'Mandatory',
  rehireDefault: 'Decide at exit',
  reinstatementGraceDays: 30,
  rejectedRequestVisibleHours: 48,
  blockFF: true,
  autoLetters: true,
}

// ─── Login Credentials ────────────────────────────────────────────────
export interface LoginCredentialsSection {
  usernameFormat: string
  initialPassword: string
  sendWhen: string
  tempValidity: string
  channels: string[]
  forceChange: boolean
  copyToManager: boolean
  autoCreate: boolean
  disableOnLWD: boolean
}

export const DEFAULT_LOGIN_CREDENTIALS: LoginCredentialsSection = {
  usernameFormat: 'Employee Code',
  initialPassword: 'Auto-generate random',
  sendWhen: 'On employee creation',
  tempValidity: '48 hours',
  channels: ['Email'],
  forceChange: true,
  copyToManager: false,
  autoCreate: true,
  disableOnLWD: true,
}

// ─── Invite ───────────────────────────────────────────────────────────
export interface InviteSection {
  mode: string
  expiryDays: number
  reminders: number
  sentFrom: string
  sections: string[]
  saveLater: boolean
  requireOtp: boolean
  hrResend: boolean
  notifyHr: boolean
}

export const DEFAULT_INVITE: InviteSection = {
  mode: 'Auto',
  expiryDays: 7,
  reminders: 2,
  sentFrom: 'hr@marqaitech.com',
  // BUG_353: sections match the redesigned onboarding wizard exactly —
  // Personal, Address, Bank, Emergency, Health, Family, Nominees, Statutory,
  // Overseas (optional), Experience, Documents. Health and Overseas were
  // missing before; Family and Nominee now have dedicated sections.
  sections: ['Personal', 'Address', 'Bank', 'Emergency', 'Documents'],
  saveLater: true,
  requireOtp: true,
  hrResend: true,
  notifyHr: true,
}

// ─── Invite sections → onboarding portal section keys ────────────────
// BUG_340/BUG_353: the joiner fills ONLY the sections HR ticked in
// Settings > Invite. Keys follow the onboarding wizard's PROFILE_SECTIONS;
// legacy labels tenants saved before the redesign keep mapping so an old
// stored config still opens the right sections.
export const INVITE_SECTION_TO_PORTAL: Record<string, string[]> = {
  // New labels
  'Personal': ['personal'],
  'Address': ['address'],
  'Bank': ['bank'],
  'Emergency': ['emergency'],
  // BUG_361/362/363 — Health, Nominees and Statutory are removed from
  // onboarding entirely: their invite labels intentionally map to no portal
  // section so stored tenant configs that still contain them are ignored.
  'Health': [],
  'Family': ['family'],
  'Nominees': [],
  'Statutory': [],
  'Overseas': ['overseas'],
  'Experience': ['experience'],
  'Documents': ['documents'],
  // Legacy labels (stored tenant configs before the redesign)
  'Personal Details': ['personal'],
  'Contact & Address': ['address'],
  'Bank Details': ['bank'],
  'Statutory (PAN / UAN)': [],
  'Education': ['experience'],
  'Emergency Contact': ['emergency'],
  'Family / Nominee': ['family'], // Nominees removed — BUG_362
  'Photo': ['personal'],
}

/** Portal section keys that no longer exist in the wizard (BUG_361/362/363). */
export const REMOVED_PORTAL_SECTIONS = ['health', 'nominees', 'statutory'];

/** Portal section keys the joiner must fill, from the invite settings. */
export function portalSectionsFromInvite(invite: { sections: string[] } | null | undefined): string[] {
  const selected = (invite && Array.isArray(invite.sections) && invite.sections.length)
    ? invite.sections
    : DEFAULT_INVITE.sections
  const out = new Set<string>()
  for (const name of selected) {
    for (const key of INVITE_SECTION_TO_PORTAL[name] || []) {
      // BUG_361/362/363 — never re-enable removed sections from stored configs
      if (REMOVED_PORTAL_SECTIONS.includes(key)) continue
      out.add(key)
    }
  }
  return out.size ? [...out] : ['personal', 'address', 'bank', 'emergency', 'family', 'experience', 'documents']
}

// Legacy → current invite-section labels. Applied on read so a stored
// config saved before the redesign renders the current chips correctly.
const INVITE_SECTION_RENAMES: Record<string, string> = {
  'Personal Details': 'Personal',
  'Contact & Address': 'Address',
  'Bank Details': 'Bank',
  'Emergency Contact': 'Emergency',
  'Statutory (PAN / UAN)': 'Statutory',
  'Education': 'Experience',
  'Family / Nominee': 'Family', // Nominees is added alongside below
}

/** Normalise stored invite sections (legacy names → current names). */
export function normalizeInviteSections(sections: unknown): string[] {
  const legacy = ['Personal Details', 'Contact & Address', 'Bank Details', 'Statutory (PAN / UAN)', 'Education', 'Experience', 'Documents', 'Emergency Contact', 'Family / Nominee', 'Photo']
  // BUG_361/362/363 — removed sections are stripped from stored configs on read
  const REMOVED = ['Health', 'Nominees', 'Statutory']
  const raw: string[] = (Array.isArray(sections) && sections.length
    ? (sections as string[])
    : ['Personal Details', 'Contact & Address', 'Bank Details', 'Documents', 'Emergency Contact']) // pre-redesign default
    .filter((s) => !REMOVED.includes(s))
  const isNew = raw.some(s => INVITE_SECTION_TO_PORTAL[s] && !legacy.includes(s))
  if (isNew) return raw.filter(s => INVITE_SECTION_TO_PORTAL[s])
  const out: string[] = []
  for (const name of raw) {
    if (name === 'Photo') continue // dropped from the section list (BUG_353: confirm)
    const mapped = INVITE_SECTION_RENAMES[name] || name
    if (!REMOVED.includes(mapped) && !out.includes(mapped)) out.push(mapped)
    // 'Family / Nominee' → Family only; Nominees is removed (BUG_362)
  }
  return out.length ? out : ['Personal', 'Address', 'Bank', 'Documents', 'Emergency']
}

// ─── Bulk Operations ──────────────────────────────────────────────────
export const BULK_OPS = [
  { key: 'import', label: 'Bulk Import', desc: 'Create employees from an Excel / CSV template', color: '#16a34a' },
  { key: 'update', label: 'Bulk Update', desc: 'Update fields (designation, manager, grade) for many employees', color: '#2563eb' },
  { key: 'invite', label: 'Bulk Invite', desc: 'Send onboarding invites or credentials to selected joiners', color: '#7c3aed' },
  { key: 'regen', label: 'Bulk Code Regeneration', desc: 'Re-issue employee codes after a format change', color: '#d97706' },
  { key: 'transfer', label: 'Bulk Transfer', desc: 'Move employees across branch / department / company', color: '#0ea5e9' },
  { key: 'deactivate', label: 'Bulk Deactivate', desc: 'Mark exited employees inactive and revoke access', color: '#dc2626' },
] as const

export interface BulkOp {
  key: string
  enabled: boolean
  maxRows: number
  needsApproval: boolean
}

export interface BulkOperationsSection {
  ops: BulkOp[]
  duplicateHandling: string
  matchOn: string
  fileTypes: string
  validateFirst: boolean
  autoCodes: boolean
  autoInvite: boolean
}

export const DEFAULT_BULK_OPERATIONS: BulkOperationsSection = {
  ops: [
    { key: 'import', enabled: true, maxRows: 1000, needsApproval: false },
    { key: 'update', enabled: true, maxRows: 500, needsApproval: false },
    { key: 'invite', enabled: true, maxRows: 200, needsApproval: false },
    { key: 'regen', enabled: false, maxRows: 1000, needsApproval: true },
    { key: 'transfer', enabled: true, maxRows: 200, needsApproval: false },
    { key: 'deactivate', enabled: false, maxRows: 100, needsApproval: true },
  ],
  duplicateHandling: 'Skip duplicate rows',
  matchOn: 'Employee Code',
  fileTypes: '.xlsx, .csv',
  validateFirst: true,
  autoCodes: true,
  autoInvite: false,
}

// ─── Map Company ──────────────────────────────────────────────────────
export const MAP_LEVELS = ['Company', 'Plant', 'Branch', 'Department', 'Sub Department', 'Cost Center'] as const

export interface MapCompanySection {
  levels: Record<string, number> // 1 = mandatory, 0 = optional
  multiCompany: boolean
  crossCompany: boolean
  autoFillBranch: boolean
  defaultCompany: string
}

export const DEFAULT_MAP_COMPANY: MapCompanySection = {
  levels: { Company: 1, Plant: 0, Branch: 1, Department: 1, 'Sub Department': 0, 'Cost Center': 0 },
  multiCompany: false,
  crossCompany: true,
  autoFillBranch: true,
  defaultCompany: 'Ask every time',
}

// ─── Document Requirements (what joiners must upload) ──────────────────
// HR-defined upload slots of the onboarding portal's Documents step. The
// validator (src/lib/onboarding-validation.ts → effectiveDocumentSlots) reads
// this list: `mandatory` documents show a red * and block submission, optional
// ones can be skipped, `active: false` hides a built-in slot.
export type { DocumentRequirement } from './onboarding-validation'

export interface DocumentRequirementsSection {
  slots: DocumentRequirement[]
}

/** Default list = every built-in Documents-step slot (incl. the optional Voter ID), all active, mandatory as shipped. */
export const DEFAULT_DOCUMENT_REQUIREMENTS: DocumentRequirementsSection = {
  slots: DOCUMENT_SLOTS.map((slot) => ({
    key: slot.key,
    label: slot.label,
    category: slot.category,
    type: slot.type,
    note: slot.note,
    mandatory: slot.required,
    active: true,
    appliesTo: slot.experiencedOnly ? 'experienced' : 'all',
    builtin: true,
  })),
}

// ─── Section registry ─────────────────────────────────────────────────
export const SECTION_KEYS = [
  'employee_code',
  'profile_fields',
  'probation_notice',
  'access_permissions',
  'login_security',
  'onboarding_separation',
  'login_credentials',
  'invite',
  'bulk_operations',
  'map_company',
  'document_requirements',
] as const
export type SectionKey = (typeof SECTION_KEYS)[number]

export const SECTION_DEFAULTS: Record<SectionKey, unknown> = {
  employee_code: DEFAULT_EMPLOYEE_CODE,
  profile_fields: DEFAULT_PROFILE_FIELDS,
  probation_notice: DEFAULT_PROBATION_NOTICE,
  access_permissions: DEFAULT_ACCESS_PERMISSIONS,
  login_security: DEFAULT_LOGIN_SECURITY,
  onboarding_separation: DEFAULT_ONBOARDING_SEPARATION,
  login_credentials: DEFAULT_LOGIN_CREDENTIALS,
  invite: DEFAULT_INVITE,
  bulk_operations: DEFAULT_BULK_OPERATIONS,
  map_company: DEFAULT_MAP_COMPANY,
  document_requirements: DEFAULT_DOCUMENT_REQUIREMENTS,
}

/**
 * Deep-merge stored JSON over a default section. Arrays are REPLACED by the
 * stored value (they are treated as whole values), plain objects are merged
 * key-by-key so newly added default keys survive older stored payloads.
 */
export function mergeSection<T>(base: T, stored: unknown): T {
  if (stored === null || stored === undefined) return base
  if (Array.isArray(base) || Array.isArray(stored)) return (stored as T) ?? base
  if (typeof base === 'object' && typeof stored === 'object') {
    const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
    for (const [k, v] of Object.entries(stored as Record<string, unknown>)) {
      const bk = (base as Record<string, unknown>)[k]
      out[k] = bk !== undefined && typeof bk === 'object' && bk !== null && !Array.isArray(bk) && v && typeof v === 'object' && !Array.isArray(v) ? mergeSection(bk, v) : v
    }
    return out as T
  }
  return (stored as T) ?? base
}
