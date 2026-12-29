/**
 * HRMS_BUG_290 — "manager-level" employee definition shared by the Reporting
 * Manager picker (and reusable by other manager lists).
 *
 * Same membership idea as the Management List: an employee is manager-level when
 * designated as management (Employee.isManagement), holding a management-level
 * login role, carrying a manager-level designation TITLE (Manager / Head /
 * Director / Lead …), or already having direct reports. The numeric designation
 * level is deliberately NOT used: tenants differ in how they number levels
 * (QA data has "Data Scientist" at level 4), so a threshold would either include
 * individual contributors or exclude real managers.
 */

const MANAGER_ROLES = new Set(['manager', 'admin', 'hr_admin', 'hr_head', 'company_hr_admin', 'tenant_admin', 'super_admin', 'ceo']);
const MANAGER_TITLE = /\b(manager|head of|head|director|chief|vp|vice president|president|supervisor|team lead|lead)\b/i;

export interface ManagerLevelInput {
  isManagement?: boolean | null;
  designation?: { title?: string | null; level?: number | null } | null;
  user?: { role?: string | null } | null;
  directReports?: number;
}

export function isManagerLevelEmployee(e: ManagerLevelInput): boolean {
  if (e.isManagement === true) return true;
  if (MANAGER_ROLES.has(String(e.user?.role || '').toLowerCase())) return true;
  if (MANAGER_TITLE.test(String(e.designation?.title || ''))) return true;
  if (Number(e.directReports || 0) > 0) return true;
  return false;
}
