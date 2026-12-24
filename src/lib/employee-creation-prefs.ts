/**
 * Employee creation preferences (BUG_401) — "ESS Login Access" and
 * "Profile Completion Due" from the Add Employee form.
 *
 * The Employee model has no JSON / extra column for them and the schema is
 * frozen for this fix, so the values are persisted as ONE JSON row per
 * employee in the existing Setting table (the same JSON-value store the
 * import history already uses), keyed by the employee's DB id:
 *
 *   category: 'employee'   key: 'employee_creation_prefs:<employee DB id>'
 *   value  : { essLoginAccess, profileCompletionDue, employeeId, loginEmailChoice }
 *
 * SERVER ONLY (Prisma access).
 */

/** Minimal structural view of the Setting model this module reads/writes (any PrismaClient satisfies it). */
type Db = {
  setting: {
    findFirst(args: unknown): Promise<{ id: string; value: string | null } | null>;
    update(args: unknown): Promise<unknown>;
    create(args: unknown): Promise<unknown>;
  };
};

export const PROFILE_COMPLETION_DUE_OPTIONS = [
  '3 days before joining',
  '7 days before joining',
  'On joining day',
  'Within 7 days of joining',
] as const;

export interface EmployeeCreationPrefs {
  essLoginAccess: boolean;
  /** Label chosen on the form (PROFILE_COMPLETION_DUE_OPTIONS) */
  profileCompletionDue: string;
  employeeId?: string | null;
  /**
   * BUG_500 — who receives the login credentials on the Add Employee form:
   * 'personal' (default) or 'company' (the optional Company Email ID field).
   * Consumers fall back to 'personal' when missing (older rows).
   */
  loginEmailChoice?: 'personal' | 'company' | null;
}

const CATEGORY = 'employee';
const keyFor = (employeeDbId: string) => `employee_creation_prefs:${employeeDbId}`;

export async function saveEmployeeCreationPrefs(
  db: Db,
  tenantId: string | null | undefined,
  employeeDbId: string,
  prefs: EmployeeCreationPrefs
): Promise<boolean> {
  if (!tenantId || !employeeDbId) return false; // demo mode / no tenant row to attach to
  try {
    const key = keyFor(employeeDbId);
    const value = JSON.stringify({ ...prefs, savedAt: new Date().toISOString() });
    const existing = await db.setting.findFirst({ where: { key, tenantId, category: CATEGORY, companyId: null } });
    if (existing) {
      await db.setting.update({ where: { id: existing.id }, data: { value, version: { increment: 1 } } });
    } else {
      await db.setting.create({
        data: { key, value, category: CATEGORY, dataType: 'json', tenantId, description: `Add Employee preferences for ${prefs.employeeId || employeeDbId}` },
      });
    }
    return true;
  } catch (e) {
    console.warn('[employee-creation-prefs] save failed (non-fatal):', (e as Error)?.message);
    return false;
  }
}

export async function loadEmployeeCreationPrefs(
  db: Db,
  employeeDbId: string
): Promise<Partial<EmployeeCreationPrefs> | null> {
  try {
    const row = await db.setting.findFirst({
      where: { key: keyFor(employeeDbId), category: CATEGORY },
      select: { value: true },
    });
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value) as Partial<EmployeeCreationPrefs>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** Day offset (in days, may be negative) for a "Profile Completion Due" option. */
export function profileCompletionDueOffsetDays(option?: string | null): number | null {
  switch (String(option || '')) {
    case '3 days before joining': return -3;
    case '7 days before joining': return -7;
    case 'On joining day': return 0;
    case 'Within 7 days of joining': return 7;
    default: return null;
  }
}

export function formatDueDate(d: Date): string {
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/**
 * "Complete your profile by" date derived from the Profile Completion Due
 * option and the date of joining. Returns the ISO date and a display string,
 * or null when either input is missing.
 */
export function profileCompletionDueDate(
  option?: string | null,
  dateOfJoining?: string | Date | null
): { iso: string; label: string } | null {
  const offset = profileCompletionDueOffsetDays(option);
  if (offset === null || !dateOfJoining) return null;
  const doj = dateOfJoining instanceof Date ? dateOfJoining : new Date(String(dateOfJoining));
  if (isNaN(doj.getTime())) return null;
  const d = new Date(doj.getTime());
  d.setUTCDate(d.getUTCDate() + offset);
  const iso = d.toISOString().slice(0, 10);
  return { iso, label: formatDueDate(d) };
}
