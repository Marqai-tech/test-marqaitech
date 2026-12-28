/**
 * §4.2 — Configurable Employee ID format generator.
 *
 * Replaces the three hardcoded strategies (MARQ### / MarqNNN / coCode-deptCode-ts)
 * with a single config-driven generator.  The format is persisted in the
 * Setting table by the Employee Settings UI and loaded at generation time.
 *
 * Supported format tokens (inspired by the Settings UI):
 *   {PREFIX}      — literal prefix (e.g. MARQ, MQ, MQC)
 *   {SEQ}         — zero-padded sequential number, pad length from config
 *   {SUFFIX}      — literal suffix
 *   {YEAR}        — 4-digit year
 *   {YY}          — 2-digit year
 *   {MONTH}       — 2-digit month
 *   {DEPT}        — department code (first 3 chars of department name, uppercased)
 *   {CO}          — company code (first 3 chars of company name, uppercased)
 *
 * Example formats:
 *   "{PREFIX}-{SEQ}"        with prefix=MARQ, pad=3  → MARQ-001, MARQ-002
 *   "{PREFIX}{SEQ}"         with prefix=Marq, pad=3  → Marq001, Marq002
 *   "{CO}-{DEPT}-{SEQ}"     with pad=4               → MAR-IT-0001
 *   "{PREFIX}/{YY}/{SEQ}"   with prefix=EMP, pad=4   → EMP/26/0001
 */

import type { PrismaClient } from '@prisma/client';

export interface EmployeeIdFormatConfig {
  /** Series definitions — multiple series keyed by employment type or "default" */
  series: {
    key: string;          // "default" | "contractor" | "intern" | employment type
    label: string;
    prefix: string;
    startingNumber: number;
    suffix: string;
    padLength: number;    // zero-pad width for {SEQ}
    appliesTo: string;   // "all" | "full_time" | "contract" | "intern" | etc.
    allowManualOverride: boolean;
    departmentMapping?: string; // BUG-03: optional department name for series selection
  }[];
  /** Default format template using {PREFIX}{SEQ}{SUFFIX} tokens */
  format: string;
  /** Whether to use department/company codes in the ID */
  useContextCodes: boolean;
}

const DEFAULT_CONFIG: EmployeeIdFormatConfig = {
  series: [
    { key: 'default', label: 'Default', prefix: 'MARQ', startingNumber: 1, suffix: '', padLength: 3, appliesTo: 'all', allowManualOverride: true },
  ],
  format: '{PREFIX}-{SEQ}',
  useContextCodes: false,
};

/**
 * Load the Employee ID format config from the Setting table.
 * Falls back to DEFAULT_CONFIG if not configured.
 */
export async function loadEmployeeIdFormat(db: PrismaClient, tenantId?: string | null): Promise<EmployeeIdFormatConfig> {
  try {
    const setting = await db.setting.findFirst({
      where: {
        OR: [
          { key: 'employee_id_format' },
          { key: `employee_id_format_${tenantId || ''}` },
        ],
      },
    });
    if (setting?.value) {
      const parsed = JSON.parse(setting.value);
      return { ...DEFAULT_CONFIG, ...parsed };
    }
  } catch (e) {
    console.warn('[employee-id-format] Could not load config:', e);
  }
  return DEFAULT_CONFIG;
}

/**
 * Resolve which series to use for a given employment type + department.
 * BUG-03: If a series has a departmentMapping that matches the employee's
 * department, it takes priority. Otherwise, fall back to employment type
 * matching, then the default "all" series.
 */
function resolveSeries(config: EmployeeIdFormatConfig, employmentType?: string | null, departmentName?: string | null) {
  // BUG-03: First, try to match by department mapping
  if (departmentName) {
    const deptMatch = config.series.find((s) => s.departmentMapping && s.departmentMapping.toLowerCase() === departmentName.toLowerCase());
    if (deptMatch) return deptMatch;
  }

  if (!employmentType) return config.series[0];
  const match = config.series.find((s) => s.appliesTo === employmentType);
  if (match) return match;
  return config.series.find((s) => s.appliesTo === 'all') || config.series[0];
}

/**
 * Extract the sequence number from an existing employee ID using the series format.
 */
function extractSeqFromId(existingId: string, series: EmployeeIdFormatConfig['series'][0]): number | null {
  // Escape regex special chars in prefix/suffix
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prefix = esc(series.prefix);
  const suffix = esc(series.suffix);
  // Try {PREFIX}-{SEQ}{SUFFIX} or {PREFIX}{SEQ}{SUFFIX}
  const patterns = [
    new RegExp(`^${prefix}-(\\d+)${suffix}$`, 'i'),
    new RegExp(`^${prefix}(\\d+)${suffix}$`, 'i'),
    new RegExp(`^${prefix}.*?(\\d{3,})${suffix}$`, 'i'),
  ];
  for (const p of patterns) {
    const m = existingId.match(p);
    if (m) return parseInt(m[1], 10);
  }
  return null;
}

/**
 * Format a sequence number with the configured pad length.
 */
function padSeq(n: number, padLength: number): string {
  return padLength > 0 ? String(n).padStart(padLength, '0') : String(n);
}

/**
 * Generate the next employee ID based on the configured format.
 *
 * @param db Prisma client
 * @param opts.employmentType — used to resolve the series
 * @param opts.departmentName — for {DEPT} token
 * @param opts.companyName — for {CO} token
 * @param opts.tenantId — for loading the config
 * @param opts.manualId — if the HR provided a manual ID (only used if series.allowManualOverride)
 */
export async function generateEmployeeId(
  db: PrismaClient,
  opts: {
    employmentType?: string | null;
    departmentName?: string | null;
    companyName?: string | null;
    tenantId?: string | null;
    manualId?: string | null;
  } = {}
): Promise<string> {
  // BUG_432 — the EmployeeCodeSeries (Employee Settings → Employee Code) are
  // authoritative whenever the tenant has any: this legacy §4.2 generator only
  // serves tenants without series. The conversion / bulk-import paths that call
  // it therefore never issue a code that belongs to no series (the MARQ-005
  // joiners of the bug report), and the atomic allocation keeps the series
  // counter in sync with the codes actually issued.
  if (opts.tenantId) {
    const seriesModel = (db as unknown as { employeeCodeSeries?: { count(args: unknown): Promise<number> } }).employeeCodeSeries;
    const seriesCount = seriesModel ? await seriesModel.count({ where: { tenantId: opts.tenantId } }).catch(() => 0) : 0;
    if (seriesCount > 0) {
      const { nextEmployeeCode } = await import('@/lib/employee-module-rules');
      const gen = await nextEmployeeCode(db as unknown as Parameters<typeof nextEmployeeCode>[0], opts.tenantId, {
        employmentType: opts.employmentType || null,
        // Same department-code derivation as POST /api/employees (name prefix).
        departmentCode: opts.departmentName ? String(opts.departmentName).slice(0, 3).toUpperCase() : null,
        manualId: opts.manualId || null,
      });
      if (gen?.code) return gen.code;
      throw new Error('Employee ID could not be generated from the configured series (Employee Settings → Employee Code)');
    }
  }
  const config = await loadEmployeeIdFormat(db, opts.tenantId);
  const series = resolveSeries(config, opts.employmentType, opts.departmentName);

  // Manual override (§4.2 — Allow Manual Override)
  if (opts.manualId && series.allowManualOverride) {
    // Validate uniqueness
    const existing = await db.employee.findUnique({ where: { employeeId: opts.manualId } }).catch(() => null);
    if (existing) {
      throw new Error(`Employee ID "${opts.manualId}" is already in use`);
    }
    return opts.manualId;
  }

  // Find the highest existing sequence number for this series
  let nextSeq = series.startingNumber;
  try {
    const allEmployees = await db.employee.findMany({
      select: { employeeId: true },
    });
    let maxSeq = 0;
    for (const emp of allEmployees) {
      const seq = extractSeqFromId(emp.employeeId, series);
      if (seq !== null && seq > maxSeq) maxSeq = seq;
    }
    if (maxSeq >= series.startingNumber) {
      nextSeq = maxSeq + 1;
    }
  } catch (e) {
    console.warn('[employee-id-format] Could not query existing IDs:', e);
  }

  // Build the ID from the format template
  const now = new Date();
  const replacements: Record<string, string> = {
    '{PREFIX}': series.prefix,
    '{SEQ}': padSeq(nextSeq, series.padLength),
    '{SUFFIX}': series.suffix,
    '{YEAR}': String(now.getFullYear()),
    '{YY}': String(now.getFullYear()).slice(-2),
    '{MONTH}': String(now.getMonth() + 1).padStart(2, '0'),
    '{DEPT}': (opts.departmentName || 'GEN').slice(0, 3).toUpperCase(),
    '{CO}': (opts.companyName || 'MAR').slice(0, 3).toUpperCase(),
  };

  let id = config.format;
  for (const [token, value] of Object.entries(replacements)) {
    id = id.replace(new RegExp(token.replace(/[{}]/g, '\\$&'), 'g'), value);
  }

  // Final uniqueness check
  const existing = await db.employee.findUnique({ where: { employeeId: id } }).catch(() => null);
  if (existing) {
    // Collision — increment and retry once
    nextSeq += 1;
    replacements['{SEQ}'] = padSeq(nextSeq, series.padLength);
    id = config.format;
    for (const [token, value] of Object.entries(replacements)) {
      id = id.replace(new RegExp(token.replace(/[{}]/g, '\\$&'), 'g'), value);
    }
  }

  return id;
}

/**
 * Validate that an employee ID is unique.  Throws if a duplicate exists.
 */
export async function validateEmployeeIdUnique(db: PrismaClient, employeeId: string, excludeEmployeeId?: string): Promise<void> {
  const existing = await db.employee.findUnique({ where: { employeeId } }).catch(() => null);
  if (existing && existing.id !== excludeEmployeeId) {
    throw new Error(`Employee ID "${employeeId}" is already in use`);
  }
}

// ─── BUG_554 — PF Member ID from the plant's PF sub code ─────────────────
//
// Company → Plants carries a "PF Sub Code" per plant (e.g. APHYD1234567000 =
// region AP · office HYD · establishment 1234567 · extension 000). An EPFO
// Member ID has the form <region 2 letters>/<establishment 3-8 alphanumerics>/
// <member number 3-10 digits> — the format validatePFNumber() enforces. Add
// Employee composes the number as region/establishment/<next free member no>
// continuing after the numbers already issued for the plant.

export interface PfMemberIdParts {
  region: string;
  establishment: string;
}

/**
 * Split a plant PF sub code into the EPFO region + establishment parts.
 * Returns null when the sub code cannot yield a valid Member ID prefix
 * (needs a 2-letter region followed by at least 3 alphanumerics).
 */
export function pfMemberIdParts(pfSubCode?: string | null): PfMemberIdParts | null {
  const raw = String(pfSubCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const m = raw.match(/^([A-Z]{2})([A-Z]*?)(\d{3,})$/);
  let region = '';
  let establishment = '';
  if (m && m[1] && m[3]) {
    // "APHYD1234567000" → region AP, establishment 1234567: the 7-digit
    // establishment code wins over the office-code letters; anything beyond 7
    // digits is the extension and is dropped.
    region = m[1];
    establishment = m[3].length > 7 ? m[3].slice(0, 7) : m[3];
  } else {
    const m2 = raw.match(/^([A-Z]{2})([A-Z0-9]{3,})$/);
    if (!m2) return null;
    region = m2[1];
    establishment = m2[2].slice(0, 8);
  }
  if (!region || establishment.length < 3) return null;
  return { region, establishment };
}

/**
 * Compose the Member ID for a plant sub code and member number
 * (e.g. APHYD1234567000 + 12 → "AP/1234567/0012"). `memberNo` null/undefined
 * yields the empty prefix used by the Add Employee preview ("AP/1234567/…").
 * Returns null when the sub code cannot yield a valid prefix.
 */
export function composePfMemberId(pfSubCode?: string | null, memberNo?: number | null): string | null {
  const parts = pfMemberIdParts(pfSubCode);
  if (!parts) return null;
  const prefix = `${parts.region}/${parts.establishment}/`;
  if (memberNo == null || !Number.isFinite(memberNo) || memberNo <= 0) return `${prefix}…`;
  return `${prefix}${String(Math.floor(memberNo)).padStart(4, '0')}`;
}
