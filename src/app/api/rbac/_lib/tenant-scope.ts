/**
 * RBAC tenant helpers (BUG_545)
 *
 * `resolveAuthenticatedUser().db` follows only the x-tenant-slug header / JWT
 * tenantId, while every other tenant route (and the Company module pages)
 * reads through the canonical getDb(request) router (test-platform isolation,
 * demo domains, Super Admin ?tenantId=). Reading through one and writing
 * through the other made a role created by a Tenant Admin vanish from the
 * list / Add Employee dropdown. All rbac role routes now use getDb(request)
 * for data and resolveAuthenticatedUser only for the user.
 */
import { getPlatformDb } from '@/lib/tenant-db';

/** True when the client is the shared platform DB (no dedicated tenant DB). */
export function isSharedDb(db: unknown): boolean {
  return db === getPlatformDb();
}

/**
 * Tenant boundary for role edits. On a shared platform DB the role's tenantId
 * must match the caller's; on a dedicated tenant DB the database itself is
 * the boundary (JWT tenantIds of legacy / QA accounts may differ from the
 * tenant that owns the database).
 */
export function canManageRoleTenant(userRole: string, roleTenantId: string | null, userTenantId: string | null, shared: boolean): boolean {
  if (userRole === 'super_admin') return true;
  if (!shared) return true;
  return !roleTenantId || roleTenantId === userTenantId;
}

/** Derive a valid role key from the display name (Tenant Admin → tenant_admin). */
export function keyFromName(name: string): string {
  let k = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!k) k = 'role';
  if (!/^[a-z]/.test(k)) k = `r_${k}`;
  return k;
}
