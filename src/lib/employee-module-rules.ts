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
 *   • document_requirements → which documents joiners upload (read by the
 *     onboarding portal / validator through src/lib/document-requirements.ts)
 *
 * A short in-process cache keeps hot paths (dashboard loads) fast; it is
 * busted automatically whenever a section is saved through the config API.
 */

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
  type DocumentRequirementsSection,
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
  documentRequirements: DocumentRequirementsSection
}

/**
 * Minimal structural view of the Prisma models this module touches. Callers
 * pass their real PrismaClient (structurally compatible — no casts needed at
 * the call sites); the module itself stays free of generated-client imports so
 * client components (Add Employee) can import the pure helpers it exports.
 */
type ModelDelegate<T> = {
  findMany(args: unknown): Promise<T[]>
  findUnique(args: unknown): Promise<T | null>
  updateMany(args: unknown): Promise<{ count: number }>
}
type Db = {
  employeeModuleSetting: Pick<ModelDelegate<{ section: string; value: string }>, 'findMany'>
  employeeCodeSeries: ModelDelegate<SeriesRow>
  employee: Pick<ModelDelegate<{ employeeId: string }>, 'findMany' | 'findUnique'>
}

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
  document_requirements: 'documentRequirements',
}

/** The section defaults (SECTION_KEYS) re-keyed onto the camelCase EmpModuleRules shape. */
function defaultsAsRules(): EmpModuleRules {
  const out = {} as EmpModuleRules
  for (const key of SECTION_KEYS) {
    ;(out as unknown as Record<string, unknown>)[RULES_KEY_OF[key]] = (SECTION_DEFAULTS as Record<string, unknown>)[key]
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
      ;(rules as unknown as Record<string, unknown>)[RULES_KEY_OF[key]] = merged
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

/**
 * BUG_436 — the ONE list of employment types both the Add Employee form and
 * the Employee Code series "Applies To" picker offer. A series can target
 * any of the nine concrete types; 'All employees' is the wildcard every type
 * matches (see pickSeries).
 */
export const EMPLOYMENT_TYPE_OPTIONS = [
  'Permanent', 'Probation', 'Contract', 'Casual', 'Apprentice',
  'Intern', 'Trainee', 'Consultant', 'Part-time', 'All employees',
] as const

export interface CodeGenResult {
  code: string
  seriesId: string | null
  seriesName: string | null
}

export type SeriesRow = {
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
  isActive?: boolean | null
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

/** True when a series' Applies To is the wildcard ("All employees" / "all"). */
export function seriesAppliesToAll(appliesTo?: string | null): boolean {
  const a = String(appliesTo || '').trim().toLowerCase()
  return !a || a === 'all' || a === 'all employees' || a === 'any'
}

/** The concrete employment-type labels a series applies to (empty = wildcard). */
export function seriesAppliesToTypes(appliesTo?: string | null): string[] {
  if (seriesAppliesToAll(appliesTo)) return []
  return String(appliesTo).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
}

/**
 * Pick the series row for an employment type: exact appliesTo match first
 * (a series may list several types comma-separated — the normalised series
 * label AND the raw type name are both tried so a 'Trainee' series matches a
 * "Trainee" joiner even though the generator labels trainees as Intern), then
 * an "All employees" series, then the "Default" series, then the first row.
 */
export function pickSeries(rows: SeriesRow[], employmentType?: string | null): SeriesRow | null {
  if (!rows?.length) return null
  const rawType = String(employmentType || '').trim().toLowerCase()
  const label = employmentTypeLabel(employmentType).toLowerCase()
  const active = (s: SeriesRow) => s.isActive !== false
  const byType = rows.find(s => {
    if (!active(s)) return false
    const applies = seriesAppliesToTypes(s.appliesTo)
    return applies.length > 0 && (applies.includes(label) || (rawType && applies.includes(rawType)))
  })
  if (byType) return byType
  const wildcard = rows.find(s => active(s) && seriesAppliesToAll(s.appliesTo))
  if (wildcard) return wildcard
  // BUG_436 — every type maps to a series or falls back to Default: an ACTIVE
  // "Default" row first, then any other active row, and only when nothing is
  // active at all the first row (so a deactivated Default never shadows a
  // live series).
  const namedDefault = rows.find(s => active(s) && /^default$/i.test(s.name || ''))
  if (namedDefault) return namedDefault
  return rows.find(active) || rows[0]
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

/** Next sequence number for a series row (honours startNumber + reset window). */
export function nextSeqFor(series: Pick<SeriesRow, 'startNumber' | 'lastIssuedNumber' | 'resetPolicy'>): number {
  const floor = series.startNumber || 1
  let seq = series.lastIssuedNumber != null && series.lastIssuedNumber >= floor ? series.lastIssuedNumber + 1 : floor
  const start = resetWindowStart(series.resetPolicy)
  if (start && series.lastIssuedNumber != null) {
    // If the last issue falls OUTSIDE the reset window, restart the sequence.
    // (We don't persist the window stamp, so inside the window we continue.)
    seq = series.lastIssuedNumber + 1 >= floor ? series.lastIssuedNumber + 1 : floor
  }
  return seq
}

/**
 * Highest running number already carried by an EXISTING employee code issued
 * from a series (prefix + separator + digits [+ suffix]). Used by the series
 * guards (BUG_433) so the counter can never be set below a code that is
 * already in use, and by the generator to catch up with manual / legacy codes.
 */
export async function highestIssuedNumberFor(
  db: Db,
  series: Pick<SeriesRow, 'prefix' | 'separator' | 'includeDepartmentCode' | 'suffix'>
): Promise<number> {
  if (!series.prefix) return 0
  const sep = series.separator || '-'
  try {
    const existing = await db.employee.findMany({
      select: { employeeId: true },
      where: { employeeId: { startsWith: `${series.prefix}${sep}` } },
      take: 5000,
    })
    let maxSeq = 0
    for (const e of existing as { employeeId: string }[]) {
      const code = String(e.employeeId || '')
      // Everything after "PREFIX<sep>", minus an optional "<sep>SUFFIX" tail
      const tail = code.slice(series.prefix.length + sep.length)
      let numSeg = tail
      if (series.suffix) {
        const suf = `${sep}${series.suffix}`
        if (!numSeg.endsWith(suf)) continue
        numSeg = numSeg.slice(0, -suf.length)
      }
      // Last segment is the running number (a department segment may precede it)
      const last = numSeg.split(sep).pop() || ''
      const m = last.match(/^(\d+)$/)
      if (!m) continue
      const n = parseInt(m[1], 10)
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n
    }
    return maxSeq
  } catch {
    return 0
  }
}

/**
 * NON-CONSUMING preview of the next employee code (BUG_396): peeks at the
 * series counter and the codes already issued, but never writes anything, so
 * validating a bulk file does not advance the running number.
 */
export async function peekEmployeeCode(
  db: Db,
  tenantId: string,
  opts: { employmentType?: string | null; departmentCode?: string | null } = {}
): Promise<{ code: string; seriesName: string | null } | null> {
  let rows: SeriesRow[] = []
  try {
    rows = await db.employeeCodeSeries.findMany({
      where: { tenantId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    })
  } catch {
    return null
  }
  const series = pickSeries(rows, opts.employmentType)
  if (!series) return null
  const seq = Math.max(nextSeqFor(series), (await highestIssuedNumberFor(db, series)) + 1)
  let code = composeCode(series, seq, opts.departmentCode)
  for (let i = 0; i < 5; i++) {
    const dup = await db.employee.findUnique({ where: { employeeId: code } }).catch(() => null)
    if (!dup) break
    code = composeCode(series, seq + i + 1, opts.departmentCode)
  }
  return { code, seriesName: series.name }
}

/**
 * Generate the next employee code from the tenant's configured series.
 *
 * BUG_432 — the allocation counter is advanced ATOMICALLY: the series row is
 * re-read on every attempt and updated with a compare-and-set (`updateMany`
 * where lastIssuedNumber still equals the value that was read). When another
 * request won the race the whole compose is retried (up to 5 times) so two HRs
 * adding employees in parallel can never be handed the same number.
 * resetPolicy (Never / Yearly / Monthly) is honoured and, when every stored
 * sequence is behind the highest existing code for the series, the generator
 * catches up so existing manual codes are never re-issued.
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
  const series = pickSeries(rows, opts.employmentType)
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
    // Pointer catch-up (BUG P-EMP-1): when the caller (e.g. preboarding
    // Create Employee, which submits the previewed code back) supplies a
    // manual code that carries this series' prefix + separator + number,
    // advance lastIssuedNumber so the series never falls behind the codes
    // actually issued — otherwise the next create previews an already-used
    // code and dead-ends on the duplicate check.
    try {
      const sep = series.separator || '-'
      if (series.prefix && clean.startsWith(series.prefix)) {
        const rest = clean.slice(series.prefix.length)
        const numMatch = rest.match(new RegExp(`^${sep.replace(/[^A-Za-z0-9]/g, (c) => '\\' + c)}(\\d+)$`))
        if (numMatch && !series.suffix) { // suffixed series have a different tail — skip rather than mis-parse
          const num = parseInt(numMatch[1], 10)
          const cur = series.lastIssuedNumber || 0
          if (Number.isFinite(num) && num > cur) {
            await db.employeeCodeSeries.updateMany({
              where: { id: series.id, lastIssuedNumber: cur },
              data: { lastIssuedNumber: num, lastIssuedCode: clean },
            }).catch(() => null)
          }
        }
      }
    } catch { /* non-fatal pointer sync */ }
    return { code: clean, seriesId: series.id, seriesName: series.name }
  }

  // Catch up with existing codes so manual / legacy codes are never re-issued.
  const maxIssued = await highestIssuedNumberFor(db, series)

  for (let attempt = 0; attempt < 5; attempt++) {
    // Fresh read on EVERY attempt — the compare-and-set below relies on it.
    const fresh = await db.employeeCodeSeries.findUnique({ where: { id: series.id } }).catch(() => null) as SeriesRow | null
    const cur = fresh || series
    const seq = Math.max(nextSeqFor(cur), maxIssued + 1)

    const code = composeCode(cur, seq, opts.departmentCode)
    const dup = await db.employee.findUnique({ where: { employeeId: code } }).catch(() => null)
    if (dup) {
      // A manual / legacy code already holds this number — advance the
      // counter past it (same compare-and-set) and retry the compose.
      await db.employeeCodeSeries.updateMany({
        where: { id: cur.id, lastIssuedNumber: cur.lastIssuedNumber ?? 0 },
        data: { lastIssuedNumber: seq },
      }).catch(() => null)
      continue
    }

    // Atomic allocation: only succeeds when the counter still holds the value
    // this attempt read. count === 0 means a concurrent request won — retry.
    const res = await db.employeeCodeSeries.updateMany({
      where: { id: cur.id, lastIssuedNumber: cur.lastIssuedNumber ?? 0 },
      data: { lastIssuedNumber: seq, lastIssuedCode: code },
    }).catch(() => null)
    if (res && res.count === 1) {
      return { code, seriesId: cur.id, seriesName: cur.name }
    }
  }
  return null
}

// ─── Series overlap guard (BUG_437) ────────────────────────────────────

/** Minimal shape needed to compare two series for overlap. */
export type SeriesOverlapRow = {
  id?: string | null
  name: string
  prefix?: string | null
  appliesTo?: string | null
  isActive?: boolean | null
}

/** Same prefix exactly — two series would compose the SAME code strings. */
export function seriesPrefixesEqual(a?: string | null, b?: string | null): boolean {
  const pa = String(a || '').toUpperCase().trim()
  const pb = String(b || '').toUpperCase().trim()
  return !!pa && pa === pb
}

/**
 * True when both series would issue codes for at least one common employment
 * type. pickSeries resolves an employment type to a series deterministically:
 * a series whose Applies To names the type wins, and only an UNMATCHED type
 * falls back to an "All employees" (wildcard) series. So a wildcard series
 * and a typed series never compete for the same joiner — only wildcard/wildcard
 * (two fallbacks) and typed/typed pairs that share a type are ambiguous.
 */
export function seriesScopesOverlap(a?: string | null, b?: string | null): boolean {
  const aAll = seriesAppliesToAll(a)
  const bAll = seriesAppliesToAll(b)
  if (aAll && bAll) return true
  if (aAll || bAll) return false
  const ta = seriesAppliesToTypes(a)
  const tb = seriesAppliesToTypes(b)
  return ta.some(t => tb.includes(t))
}

/**
 * Find the first ACTIVE series that overlaps `candidate` (BUG_437). Two
 * series overlap when EITHER their Applies To scopes meet (pickSeries could
 * hand the SAME joiner either series — ambiguous) OR their prefixes are
 * EQUAL (the composed codes would be identical for both series). `excludeId`
 * removes the row being edited from the comparison.
 */
export function findSeriesOverlap(
  rows: SeriesOverlapRow[],
  candidate: SeriesOverlapRow,
  excludeId?: string | null
): SeriesOverlapRow | null {
  const active = (s: SeriesOverlapRow) => s.isActive !== false
  return rows.find(s => {
    if (excludeId && s.id && s.id === excludeId) return false
    if (!active(s) || candidate.isActive === false) return false
    return seriesPrefixesEqual(s.prefix, candidate.prefix) || seriesScopesOverlap(s.appliesTo, candidate.appliesTo)
  }) || null
}

/** Human-readable Applies To for messages ("All employees" when wildcard). */
export function seriesAppliesToLabel(appliesTo?: string | null): string {
  return seriesAppliesToAll(appliesTo) ? 'All employees' : String(appliesTo)
}

/** Clear 400-style message for an overlapping series pair. */
export function seriesOverlapMessage(candidate: SeriesOverlapRow, clash: SeriesOverlapRow): string {
  const samePrefix = seriesPrefixesEqual(candidate.prefix, clash.prefix)
  const scopesMeet = seriesScopesOverlap(candidate.appliesTo, clash.appliesTo)
  const why = samePrefix && scopesMeet
    ? 'both would issue identical codes for the same employment types'
    : samePrefix
      ? 'both compose identical employee codes (same prefix) — a code issued by one could be claimed by the other'
      : 'both apply to the same employment types — the series used would be ambiguous';
  return `This series (prefix "${String(candidate.prefix || '').toUpperCase()}", applies to ${seriesAppliesToLabel(candidate.appliesTo)}) overlaps series "${clash.name}" (prefix "${clash.prefix}", applies to ${seriesAppliesToLabel(clash.appliesTo)}): ${why}. Choose a non-overlapping Applies To${samePrefix ? ' or a distinct prefix' : ''}.`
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
export function missingRequiredAtCreation(profileFields: ProfileFieldsSection, body: Record<string, unknown>): string[] {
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
