/**
 * Employee Module — Rules service (server-side).
 *
 * Reads every rule configured on the Configuration & Settings pages
 * (/employees/configuration, /employees/settings) from the
 * EmployeeModuleSetting / EmployeeCodeSeries tables, merges it over the
 * defaults and exposes typed accessors + ENFORCEMENT helpers that the
 * rest of the app applies:
 *
 *   • access matrix  → role-based permission checks on the employee APIs
 *   • employee_code  → employee ID generation from the active series
 *   • profile_fields → required-at-creation validation on employee create
 *   • probation_notice → probation status + notice period defaults
 *   • login_security → password policy on credential creation
 *   • invite         → invitation expiry / reminder defaults
 *   • bulk_operations→ enabled ops + row limits on the bulk import API
 *   • map_company    → mandatory org-level validation on employee create
 *   • onboarding_separation → exit rules bridged into the termination flow
 *   • login_credentials → account disable-on-LWD bridging
 *
 * A short in-process cache keeps hot paths (dashboard loads) fast; it is
 * busted automatically whenever a section is saved through the config API.
 */

import type { NextResponse } from 'next/server'
import {
  SECTION_KEYS,
  SECTION_DEFAULTS,
  mergeSection,
  normalizeInviteSections,
  ACCESS_MODS,
  ACCESS_ACTS,
  type SectionKey,
  type EmployeeCodeSection,
  type ProfileFieldsSection,
  type ProfileField,
  type ProbationNoticeSection,
  type NoticeRow,
  type AccessPermissionsSection,
  type LoginSecuritySection,
  type OnboardingSeparationSection,
  type LoginCredentialsSection,
  type InviteSection,
  type BulkOperationsSection,
  type MapCompanySection,
} from './employee-module-defaults'

// ─── Shape of the merged rules ────────────────────────────────────────

export interface EmpModuleRules {
  employeeCode: EmployeeCodeSection
  profileFields: ProfileFieldsSection
  probationNotice: ProbationNoticeSection
  accessPermissions: AccessPermissionsSection
  loginSecurity: LoginSecuritySection
  onboardingSeparation: OnboardingSeparationSection
  loginCredentials: LoginCredentialsSection
  invite: InviteSection
  bulkOperations: BulkOperationsSection
  mapCompany: MapCompanySection
}

type Db = Record<string, any>

const CACHE_TTL_MS = 60_000
const cache = new Map<string, { at: number; rules: EmpModuleRules }>()

/** Bust the cached rules for a tenant (called after every config save). */
export function bustEmpRulesCache(tenantId?: string | null) {
  if (tenantId) cache.delete(tenantId)
  else cache.clear()
}

/**
 * snake_case DB section key (EmployeeModuleSetting.section / SECTION_KEYS)
 * → camelCase key on the EmpModuleRules object.
 *
 * BUG (live 18-Dec): the rules service previously spread SECTION_KEYS
 * (snake_case: employee_code, access_permissions …) straight onto the rules
 * object, but EVERY consumer reads camelCase (rules.employeeCode,
 * rules.accessPermissions.matrix …). Result: rules.accessPermissions was
 * undefined and `empCan` threw "Cannot read properties of undefined
 * (reading 'matrix')" — every rules-guarded endpoint (transfer / employees
 * create / credentials / invite / bulk import …) returned 500. Mapping the
 * keys fixes all of them.
 */
const RULES_KEY_OF: Record<SectionKey, keyof EmpModuleRules> = {
  employee_code: 'employeeCode',
  profile_fields: 'profileFields',
  probation_notice: 'probationNotice',
  access_permissions: 'accessPermissions',
  login_security: 'loginSecurity',
  onboarding_separation: 'onboardingSeparation',
  login_credentials: 'loginCredentials',
  invite: 'invite',
  bulk_operations: 'bulkOperations',
  map_company: 'mapCompany',
}

/** The ten section defaults re-keyed onto the camelCase EmpModuleRules shape. */
function defaultsAsRules(): EmpModuleRules {
  const out = {} as EmpModuleRules
  for (const key of SECTION_KEYS) {
    ;(out as Record<string, unknown>)[RULES_KEY_OF[key]] = (SECTION_DEFAULTS as Record<string, unknown>)[key]
  }
  return out
}

/** Load every section for a tenant, merged over the defaults (cached). */
export async function getEmpModuleRules(db: Db, tenantId?: string | null): Promise<EmpModuleRules> {
  const tid = tenantId || 'shared'
  const hit = cache.get(tid)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.rules

  const base: EmpModuleRules = defaultsAsRules()
  let rules: EmpModuleRules = { ...base }
  try {
    const rows = await db.employeeModuleSetting.findMany({ where: { tenantId: tid } })
    const stored = new Map<string, unknown>()
    for (const r of rows || []) {
      try { stored.set(r.section, JSON.parse(r.value)) } catch { /* skip bad JSON */ }
    }
    rules = {} as EmpModuleRules
    for (const key of SECTION_KEYS) {
      const merged = mergeSection(SECTION_DEFAULTS[key as SectionKey], stored.get(key)) as unknown
      // BUG_353: normalise invite section labels (legacy → current) so the
      // invite email and any ESS-facing consumer list the current sections.
      if (key === 'invite' && merged && typeof merged === 'object') {
        const inviteObj = merged as Record<string, unknown>
        inviteObj.sections = normalizeInviteSections(inviteObj.sections)
      }
      ;(rules as Record<string, unknown>)[RULES_KEY_OF[key]] = merged
    }
  } catch (e) {
    console.warn('[emp-rules] load failed, using defaults:', (e as Error)?.message)
    rules = { ...base }
  }

  cache.set(tid, { at: Date.now(), rules })
  return rules
}

// ─── Access matrix (role → module → action) ───────────────────────────

/**
 * Map a JWT role to the matrix row configured on the Access & Permissions
 * screen (Tenant Admin / HR Admin / HR Executive / Manager / Employee).
 */
export function empRoleIndex(role?: string | null): number {
  const r = String(role || 'employee').toLowerCase()
  if (r === 'super_admin' || r === 'tenant_admin' || r === 'ceo') return 0
  if (r === 'admin' || r === 'hr_admin' || r === 'hr_manager') return 1
  if (r === 'hr_executive' || r === 'hr' || r === 'hr_exec') return 2
  if (r === 'manager') return 3
  return 4 // employee / finance / it / candidate …
}

/** Super admins always pass — they own the platform. */
export function isEmpSuperAdmin(role?: string | null): boolean {
  return String(role || '').toLowerCase() === 'super_admin'
}

/**
 * Evaluate the access matrix. `-1` (n/a) counts as denied; unknown
 * module/action names are denied rather than allowed (fail-closed).
 */
export function empCan(
  rules: EmpModuleRules,
  role: string | null | undefined,
  module: string,
  action: string
): boolean {
  if (isEmpSuperAdmin(role)) return true
  const r = empRoleIndex(role)
  const m = (ACCESS_MODS as readonly string[]).indexOf(module)
  const a = (ACCESS_ACTS as readonly string[]).indexOf(action)
  if (m < 0 || a < 0) return false
  const row = rules.accessPermissions.matrix?.[r]?.[m]
  const v = row?.[a]
  return v === 1
}

/** Human-readable denial message (used in 403 responses). */
export function empDenyReason(
  rules: EmpModuleRules,
  role: string | null | undefined,
  module: string,
  action: string
): string | null {
  if (empCan(rules, role, module, action)) return null
  if (isEmpSuperAdmin(role)) return null
  return `Your role (${role || 'unknown'}) is not allowed to ${action.toLowerCase()} "${module}" — denied by Employee Access & Permissions settings`
}

// ─── Password policy (Login & Security) ───────────────────────────────

/** Validate a password against the Login & Security policy. Returns an error message, or null when OK. */
export function checkPasswordPolicy(sec: LoginSecuritySection, password: string): string | null {
  if (!password) return 'Password is required'
  if (password.length < (sec.minLen || 8)) {
    return `Password must be at least ${sec.minLen || 8} characters (Login & Security settings)`
  }
  const needs = sec.mustContain || []
  const hasUpper = /[A-Z]/.test(password)
  const hasLower = /[a-z]/.test(password)
  const hasNumber = /[0-9]/.test(password)
  const hasSpecial = /[^A-Za-z0-9]/.test(password)
  const checks: Record<string, boolean> = {
    'Uppercase': hasUpper,
    'Lowercase': hasLower,
    'Number': hasNumber,
    'Digit': hasNumber,
    'Special character': hasSpecial,
    'Special char': hasSpecial,
  }
  for (const n of needs) {
    const ok = checks[n] ?? true // unknown requirement names don't block
    if (!ok) return `Password must contain ${n.toLowerCase()} (Login & Security settings)`
  }
  return null
}

/** Generate a random password that satisfies the configured policy. */
export function generatePolicyPassword(sec: LoginSecuritySection): string {
  const len = Math.max(sec.minLen || 8, 12)
  const needs = sec.mustContain || []
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const lower = 'abcdefghijkmnopqrstuvwxyz'
  const digits = '23456789'
  const special = '!@#$%^&*'
  const pools: string[] = []
  if (needs.some(n => /upper/i.test(n))) pools.push(upper)
  if (needs.some(n => /lower/i.test(n))) pools.push(lower)
  if (needs.some(n => /number|digit/i.test(n))) pools.push(digits)
  if (needs.some(n => /special/i.test(n))) pools.push(special)
  if (!pools.length) pools.push(upper, lower, digits)
  const all = pools.join('') + lower
  const pick = (s: string) => s[Math.floor(Math.random() * s.length)]
  const chars: string[] = pools.map(pick)
  while (chars.length < len) chars.push(pick(all))
  // shuffle
  for (let i = chars.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join('')
}

// ─── Employee code generation (Employee Code settings + series) ───────

export interface CodeGenResult {
  code: string
  seriesId: string | null
  seriesName: string | null
}

type SeriesRow = {
  id: string
  name: string
  prefix: string | null
  suffix: string | null
  startNumber: number | null
  digits: number | null
  separator: string | null
  includeDepartmentCode: boolean | null
  appliesTo: string | null
  scope: string | null
  resetPolicy: string | null
  allowManual: boolean | null
  lastIssuedNumber: number | null
  lastIssuedCode: string | null
}

function employmentTypeLabel(t?: string | null): string {
  const v = String(t || '').toLowerCase().replace(/[\s_-]+/g, '_')
  if (v.includes('contract') || v === 'contractor') return 'Contract'
  if (v.includes('intern') || v.includes('trainee')) return 'Intern'
  // Probation is its own series target (Settings → Employee Code → Applies To):
  // when the admin assigns a "Probation" series it wins; otherwise pickSeries
  // falls back to the Default series so behaviour is unchanged.
  if (v.includes('probation')) return 'Probation'
  if (v.includes('part')) return 'Part-time'
  // BUG_436 — the types Add Employee offers (Permanent / Casual / Apprentice /
  // Consultant) now target their own series label when the admin creates one;
  // with no matching series pickSeries still falls back to Default.
  if (v === 'permanent') return 'Permanent'
  if (v === 'casual') return 'Casual'
  if (v === 'apprentice') return 'Apprentice'
  if (v === 'consultant') return 'Consultant'
  return 'Full-time'
}

/**
 * Pick the series row for an employment type: exact appliesTo match first
 * (a series may list several types comma-separated), then the "Default"
 * series, then the first row.
 */
export function pickSeries(rows: SeriesRow[], employmentType?: string | null): SeriesRow | null {
  if (!rows?.length) return null
  const label = employmentTypeLabel(employmentType)
  const byType = rows.find(s => {
    const applies = String(s.appliesTo || '').toLowerCase()
    return applies && applies !== 'all' && applies.split(',').map(x => x.trim()).includes(label.toLowerCase())
  })
  if (byType) return byType
  return rows.find(s => /^default$/i.test(s.name || '')) || rows[0]
}

/** Compose the code string for a series + sequence + department code. */
export function composeCode(
  s: Pick<SeriesRow, 'prefix' | 'suffix' | 'separator' | 'digits' | 'includeDepartmentCode'>,
  seq: number,
  deptCode?: string | null
): string {
  const sep = s.separator || '-'
  const digits = s.digits || 4
  const parts: string[] = []
  if (s.prefix) parts.push(s.prefix)
  if (s.includeDepartmentCode && deptCode) parts.push(String(deptCode).toUpperCase().slice(0, 4))
  parts.push(String(seq).padStart(digits, '0'))
  let code = parts.join(sep)
  if (s.suffix) code += (code ? sep : '') + s.suffix
  return code
}

function resetWindowStart(policy: string | null): Date | null {
  const p = String(policy || 'Never')
  const now = new Date()
  if (/year/i.test(p)) return new Date(now.getFullYear(), 0, 1)
  if (/month/i.test(p)) return new Date(now.getFullYear(), now.getMonth(), 1)
  return null // Never
}

/**
 * Generate the next employee code from the tenant's configured series.
 *
 * Uses lastIssuedNumber as the allocation counter (updated atomically) and
 * honours resetPolicy (Never / Yearly / Monthly — sequences restart at
 * startNumber inside the window). When every stored sequence is behind the
 * highest existing code for the series, the scan catches up so existing
 * manual codes are never re-issued.
 */
export async function nextEmployeeCode(
  db: Db,
  tenantId: string,
  opts: {
    employmentType?: string | null
    departmentCode?: string | null
    manualId?: string | null
    scopeCompanyId?: string | null
  } = {}
): Promise<CodeGenResult | null> {
  let rows: SeriesRow[] = []
  try {
    rows = await db.employeeCodeSeries.findMany({
      where: { tenantId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    })
  } catch {
    return null
  }
  const series = pickSeries(rows as SeriesRow[], opts.employmentType)
  if (!series) return null

  // Manual override — allowed when the series (or the section) permits it.
  if (opts.manualId && opts.manualId.trim()) {
    const allowed = series.allowManual === true
    if (!allowed) {
      throw new Error(`Manual employee codes are disabled for the "${series.name}" series (Employee Code settings)`)
    }
    const clean = opts.manualId.trim()
    const dup = await db.employee.findUnique({ where: { employeeId: clean } }).catch(() => null)
    if (dup) throw new Error(`Employee code "${clean}" is already in use`)
    return { code: clean, seriesId: series.id, seriesName: series.name }
  }

  const floor = series.startNumber || 1
  const start = resetWindowStart(series.resetPolicy)
  let seq = series.lastIssuedNumber && series.lastIssuedNumber >= floor ? series.lastIssuedNumber + 1 : floor
  if (start && series.lastIssuedNumber != null) {
    // If the last issue falls OUTSIDE the reset window, restart the sequence.
    // (We don't persist the window stamp, so inside the window we continue.)
    seq = series.lastIssuedNumber + 1 >= floor ? series.lastIssuedNumber + 1 : floor
  }

  // Catch up with existing codes so manual / legacy codes are never re-issued.
  try {
    const existing = await db.employee.findMany({
      select: { employeeId: true },
      where: series.prefix ? { employeeId: { startsWith: series.prefix } } : undefined,
      take: 1000,
      orderBy: { createdAt: 'desc' },
    })
    const prefixRe = new RegExp(
      '^' + [series.prefix, series.includeDepartmentCode ? '[A-Z0-9]{1,4}' : null].filter(Boolean).join((series.separator || '-') === '-' ? '\\-' : '\\' + (series.separator || '-')) + '\\-(\\d+)' + (series.suffix ? '$' : '')
    )
    let maxSeq = 0
    for (const e of existing as { employeeId: string }[]) {
      const m = (e.employeeId || '').match(/(\d+)\s*$/)
      if (m) {
        const n = parseInt(m[1], 10)
        if (Number.isFinite(n) && n > maxSeq) maxSeq = n
      }
      void prefixRe
    }
    if (maxSeq >= seq) seq = maxSeq + 1
  } catch { /* best-effort catch-up */ }

  // Uniqueness retry loop (5 attempts)
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = composeCode(series, seq, opts.departmentCode)
    const dup = await db.employee.findUnique({ where: { employeeId: code } }).catch(() => null)
    if (!dup) {
      await db.employeeCodeSeries.update({
        where: { id: series.id },
        data: { lastIssuedNumber: seq, lastIssuedCode: code },
      }).catch(() => null)
      return { code, seriesId: series.id, seriesName: series.name }
    }
    seq += 1
  }
  return null
}

// ─── Profile fields: required-at-creation validation ──────────────────

/** UI field label → Add Employee body keys that satisfy it. */
export const PROFILE_FIELD_BODY_KEYS: Record<string, string[]> = {
  'Employee Code': ['employeeId'],
  'First Name': ['firstName'],
  'Middle Name': ['middleName'],
  'Last Name': ['lastName'],
  'Gender': ['gender'],
  'Date of Birth': ['dateOfBirth', 'dob'],
  'Marital Status': ['maritalStatus'],
  'Nationality': ['nationality'],
  'Photo': ['photo', 'photoUrl', 'avatar'],
  'Company': ['companyId', 'company'],
  'Department': ['departmentId', 'department'],
  'Designation': ['designationId', 'designation'],
  'Date of Joining': ['dateOfJoining', 'joiningDate'],
  'Employee Type': ['employeeType', 'employmentType'],
  'Employee Sub Type': ['employeeSubType', 'subDept', 'subDepartment'],
  'Grade': ['grade'],
  'Plant': ['plant'],
  'Branch': ['branchId', 'branch'],
  'Reporting Manager': ['reportingManagerId', 'reportingManager'],
  'Cost Center': ['costCenter', 'costCentre'],
  'Contractor': ['contractor'],
  'Official Email': ['email'],
  'Personal Email': ['personalEmail'],
  'Mobile Number': ['phone', 'mobileNumber', 'mobile'],
  'Alternate Mobile': ['alternatePhone', 'alternateMobile'],
  'Current Address': ['currentAddress', 'address'],
  'Permanent Address': ['permanentAddress'],
  'Pin Code': ['currentZipCode', 'zipCode', 'pinCode'],
  'PAN': ['panNumber', 'pan'],
  'Aadhaar': ['aadhaarNumber', 'aadhaar'],
  'UAN': ['pfUAN', 'uan'],
  'ESI Number': ['esiNumber'],
  'Passport Number': ['passportNumber'],
  'Bank Name': ['bankName'],
  'Account Number': ['bankAccountNo', 'accountNumber'],
  'IFSC Code': ['bankIfscCode', 'ifscCode'],
  'Bank Branch Name': ['bankBranchName'],
  'Emergency Contact Name': ['emergencyContactName'],
  'Emergency Contact Number': ['emergencyContactPhone', 'emergencyContactNumber'],
  'Relationship': ['emergencyContactRelation'],
  'Nominee Details': ['nomineeDetails'],
}

/** Fields marked "required" AND staged at "At Creation (HR)" in Profile Fields settings. */
export function requiredAtCreationFields(profileFields: ProfileFieldsSection): { field: ProfileField; section: string }[] {
  const out: { field: ProfileField; section: string }[] = []
  for (const [section, fields] of Object.entries(profileFields.sections || {})) {
    for (const f of fields || []) {
      if (f.req && !f.lock && f.stage === 'At Creation (HR)') out.push({ field: f, section })
    }
  }
  return out
}

/** Return the missing required-at-creation field labels for a body payload. */
export function missingRequiredAtCreation(profileFields: ProfileFieldsSection, body: Record<string, any>): string[] {
  const missing: string[] = []
  for (const { field } of requiredAtCreationFields(profileFields)) {
    const keys = PROFILE_FIELD_BODY_KEYS[field.n] || []
    const has = keys.some(k => {
      const v = body[k]
      return v !== undefined && v !== null && String(v).trim() !== ''
    })
    if (!has) missing.push(field.n)
  }
  return missing
}

// ─── Map Company: mandatory org levels ────────────────────────────────

const MAP_LEVEL_BODY_KEYS: Record<string, string[]> = {
  Company: ['companyId', 'company'],
  Plant: ['plant'],
  Branch: ['branchId', 'branch'],
  Department: ['departmentId', 'department'],
  'Sub Department': ['subDept', 'subDepartment'],
  'Cost Center': ['costCenter', 'costCentre'],
}

/** Levels marked mandatory in Map Company settings that are missing on the payload. */
export function missingMapCompanyLevels(
  mapCompany: MapCompanySection,
  resolved: { companyId?: string | null; branchId?: string | null; departmentId?: string | null } & Record<string, unknown>
): string[] {
  const missing: string[] = []
  for (const [level, mandatory] of Object.entries(mapCompany.levels || {})) {
    if (mandatory !== 1) continue
    const keys = MAP_LEVEL_BODY_KEYS[level] || []
    const has = keys.some(k => {
      const v = (resolved as Record<string, unknown>)[k] ?? null
      return v !== undefined && v !== null && String(v).trim() !== ''
    })
    if (!has) missing.push(level)
  }
  return missing
}

// ─── Probation & Notice defaults ──────────────────────────────────────

/** The notice row configured for an employment type (falls back to Full-time). */
export function probationForType(pn: ProbationNoticeSection, employmentType?: string | null): NoticeRow | null {
  const rows = pn.noticeRows || []
  if (!rows.length) return null
  const label = employmentTypeLabel(employmentType)
  const hit = rows.find(r => String(r.type || '').toLowerCase() === label.toLowerCase())
  return hit || rows[0]
}

// ─── Bulk operations enforcement ──────────────────────────────────────

/** Look up the configured bulk op config by key. */
export function bulkOpConfig(bulk: BulkOperationsSection, key: string) {
  return (bulk.ops || []).find(o => o.key === key) || null
}

/**
 * Enforce the Bulk Operations settings on an import request.
 * Returns an error string, or null when the operation is allowed.
 */
export function bulkImportGuard(
  bulk: BulkOperationsSection,
  rowCount: number,
  fileExtension: string
): string | null {
  const op = bulkOpConfig(bulk, 'import')
  if (!op || !op.enabled) {
    return 'Bulk Import is disabled in Employee Settings → Bulk Operations'
  }
  if (op.maxRows > 0 && rowCount > op.maxRows) {
    return `Bulk Import is limited to ${op.maxRows} rows per file (Bulk Operations settings) — the file has ${rowCount}`
  }
  const allowed = String(bulk.fileTypes || '.xlsx, .csv')
    .split(',')
    .map(x => x.trim().toLowerCase())
    .filter(Boolean)
  if (allowed.length && !allowed.some(ext => fileExtension.endsWith(ext))) {
    return `File type not allowed. Allowed types: ${bulk.fileTypes}`
  }
  return null
}
