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
  /**
   * BUG_550 — the role chosen on the form (a Company > Masters > Roles name).
   * Credentials / invite flows resolve it to an RBAC role key through
   * resolveEmployeeRole() so a login created later gets the same role.
   */
  roleName?: string | null;
}

// ─── BUG_550 — role resolution (Company roles master → RBAC Role) ──────────

/** Slug a role display name into an RBAC key ("HR Executive" → hr_executive). */
export function roleKeyFromName(name?: string | null): string {
  const k = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^[^a-z]+/, '');
  return k || 'employee';
}

/** Built-in RBAC keys behind the reference Company roles master names. */
const BUILTIN_ROLE_KEYS: Record<string, string> = {
  superadmin: 'super_admin',
  superadministrator: 'super_admin',
  tenantadmin: 'tenant_admin',
  tenantadministrator: 'tenant_admin',
  administrator: 'admin',
  companyadministrator: 'admin',
  companyhradmin: 'company_hr_admin',
  hradmin: 'hr_admin',
  hrhead: 'hrhead',
  manager: 'manager',
  employee: 'employee',
  ceo: 'ceo',
  recruiter: 'recruiter',
  recruitmentadmin: 'recruiter_admin',
  financeadmin: 'finance_admin',
  finance: 'finance',
  itadmin: 'it_admin',
  traveladmin: 'travel_admin',
  crmadmin: 'crm_admin',
  security: 'security',
};

export interface ResolvedEmployeeRole {
  /** RBAC Role.key written on User.role (always a key the app understands). */
  key: string;
  /** The RBAC Role row the chosen name resolved to (null when none exists). */
  roleId: string | null;
  roleName: string;
  /** True when the RBAC Role row was created for a Company roles master name. */
  created: boolean;
}

type RoleRow = { id: string; key: string; name: string; status?: string | null; tenantId?: string | null };

/** Loose structural view of the Prisma models this resolver touches. */
type RoleDb = {
  role?: {
    findFirst(args: unknown): Promise<RoleRow | null>;
    findMany(args: unknown): Promise<RoleRow[]>;
    create(args: unknown): Promise<RoleRow>;
  };
  userRoleAssignment?: { upsert(args: unknown): Promise<unknown> };
  tenant?: { findUnique(args: unknown): Promise<{ id: string } | null> };
};

/**
 * Resolve the Employee Role picked on Add Employee (a Company > Masters > Roles
 * name, or an RBAC key) to a role that controls access:
 *   1. an active RBAC Role with that exact key → used as-is;
 *   2. an active RBAC Role with the same display name (tenant copy wins) → its key;
 *   3. the built-in key behind the reference master names (Tenant Admin →
 *      tenant_admin, HR Admin → hr_admin, Manager, Employee …);
 *   4. otherwise an RBAC Role row is created for the master name (so the tenant
 *      admin can configure its permissions under Tenant Management → RBAC).
 * A login created for an unmapped custom role keeps the self-service baseline
 * ('employee') and receives a UserRoleAssignment for the exact role, so the
 * chosen role really is on the account without locking the joiner out of ESS.
 * `opts.assignUserId` (when present) writes that assignment for the user.
 */
export async function resolveEmployeeRole(
  db: RoleDb,
  roleName: string | null | undefined,
  tenantId?: string | null,
  opts: { assignUserId?: string | null; assignedBy?: string | null } = {}
): Promise<ResolvedEmployeeRole> {
  const name = String(roleName || '').trim();
  if (!name) return { key: 'employee', roleId: null, roleName: '', created: false };
  const norm = (v: string) => v.toLowerCase().replace(/[\s_-]+/g, '');
  const isActive = (r: RoleRow | null | undefined) => !!r && (!r.status || String(r.status).toLowerCase() === 'active');
  const finish = async (resolved: ResolvedEmployeeRole): Promise<ResolvedEmployeeRole> => {
    // UserRoleAssignment for the resolved role (RBAC matrices apply to the
    // user). Best-effort: never blocks account creation.
    if (opts.assignUserId && resolved.roleId && db.userRoleAssignment) {
      try {
        await db.userRoleAssignment.upsert({
          where: { userId_roleId_companyId: { userId: String(opts.assignUserId), roleId: resolved.roleId, companyId: null } },
          create: { userId: String(opts.assignUserId), roleId: resolved.roleId, companyId: null, assignedBy: opts.assignedBy || null },
          update: {},
        });
      } catch { /* assignment is best-effort */ }
    }
    return resolved;
  };
  const roleModel = (db as RoleDb).role;
  if (!roleModel) return { key: 'employee', roleId: null, roleName: name, created: false };
  try {
    // 1) exact RBAC key
    const byKey = await roleModel.findFirst({ where: { key: name }, orderBy: [{ level: 'asc' }] }).catch(() => null);
    if (isActive(byKey)) return finish({ key: byKey!.key, roleId: byKey!.id, roleName: byKey!.name, created: false });
    // 2) same display name (tenant copy preferred over a global row)
    const candidates = (await roleModel.findMany({ where: { name: { equals: name, mode: 'insensitive' } }, take: 50 }).catch(() => [] as RoleRow[]))
      .filter(isActive);
    const byName = candidates.find(r => r.tenantId && (!tenantId || r.tenantId === tenantId))
      || candidates.find(r => !r.tenantId)
      || candidates[0]
      || null;
    if (byName) return finish({ key: byName.key, roleId: byName.id, roleName: byName.name, created: false });
    // 3) built-in key behind the reference master name
    const builtin = BUILTIN_ROLE_KEYS[norm(name)];
    if (builtin) {
      const b = await roleModel.findFirst({ where: { key: builtin } }).catch(() => null);
      return finish({ key: builtin, roleId: b?.id || null, roleName: name, created: false });
    }
    // 4) create the RBAC Role for the master name
    const key = roleKeyFromName(name);
    const existingKey = await roleModel.findFirst({ where: { key } }).catch(() => null);
    if (existingKey) return finish({ key: existingKey.key, roleId: existingKey.id, roleName: name, created: false });
    let roleTenantId: string | null = tenantId || null;
    if (roleTenantId && db.tenant) {
      const t = await db.tenant.findUnique({ where: { id: roleTenantId } }).catch(() => null);
      if (!t) roleTenantId = null;
    }
    try {
      const created = await roleModel.create({
        data: { name, key, description: 'Company roles master (Employee Module)', isSystem: false, level: 5, status: 'active', tenantId: roleTenantId },
      });
      return finish({ key: 'employee', roleId: created.id, roleName: name, created: true });
    } catch {
      return finish({ key: 'employee', roleId: null, roleName: name, created: false });
    }
  } catch {
    return { key: 'employee', roleId: null, roleName: name, created: false };
  }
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
