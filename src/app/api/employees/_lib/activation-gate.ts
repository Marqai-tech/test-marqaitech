/**
 * §9 / BUG_422/454 — server-side activation gate.
 *
 * "Approve & Activate" (Onboarding Tracker) must never flip an employee to
 * Active while profile sections are still unverified. The gate is computed
 * directly from EmployeeProfileSection rows — allSectionsVerified() in
 * employee-lifecycle only inspects rows that exist, so a section the joiner
 * never opened would silently pass.
 *
 * Required sections = the employee-filled sections HR enabled in
 * Settings › Invite (the same source the onboarding portal enforces at
 * submit — BUG_340/353), intersected with the 8 employee sections the tracker
 * verifies. HR-owned (overview / employment / policies / company mapping) and
 * removed (health / nominees / statutory) sections never count. When the
 * tenant setting cannot be read, every employee section except the optional
 * Overseas section is required.
 */
import type { PrismaClient } from '@/generated/prisma/client';
import { portalSectionsFromInvite } from '@/lib/employee-module-defaults';

// Mirrors EMPLOYEE_SECTIONS in the Onboarding Tracker page.
export const EMPLOYEE_SECTION_DEFS: { key: string; name: string }[] = [
  { key: 'personal', name: 'Personal Details' },
  { key: 'address', name: 'Address' },
  { key: 'bank', name: 'Bank Details' },
  { key: 'emergency', name: 'Emergency Contact' },
  { key: 'family', name: 'Family & Dependents' },
  { key: 'overseas', name: 'Overseas' },
  { key: 'experience', name: 'Experience & Education' },
  { key: 'documents', name: 'Documents' },
];

export const EMPLOYEE_SECTION_KEYS = EMPLOYEE_SECTION_DEFS.map((s) => s.key);

/** Sections the joiner may legitimately leave untouched (BUG_422 — the
 *  portal marks Overseas "fill only if applicable"). */
export const OPTIONAL_ACTIVATION_SECTIONS = new Set(['overseas']);

export function employeeSectionName(key: string): string {
  return EMPLOYEE_SECTION_DEFS.find((s) => s.key === key)?.name || key;
}

/**
 * Employee-section keys this tenant requires before activation. Optional
 * sections are included so that a row the joiner DID submit (and HR then sent
 * back) still blocks — a missing optional row is forgiven in
 * pendingActivationSections() below.
 */
export async function requiredSectionKeysForTenant(
  db: PrismaClient,
  tenantId: string | null | undefined,
): Promise<string[]> {
  const fallback = EMPLOYEE_SECTION_KEYS.filter((k) => !OPTIONAL_ACTIVATION_SECTIONS.has(k));
  if (!tenantId) return fallback;
  try {
    const row = await db.employeeModuleSetting.findUnique({
      where: { tenantId_section: { tenantId, section: 'invite' } },
    });
    const invite = row ? JSON.parse(row.value) : null;
    const enabled = portalSectionsFromInvite(invite);
    const required = EMPLOYEE_SECTION_KEYS.filter((k) => enabled.includes(k));
    return required.length ? required : fallback;
  } catch {
    return fallback;
  }
}

export interface PendingActivationSection {
  sectionKey: string;
  sectionName: string;
  /** Current EmployeeProfileSection status, or null when no row exists. */
  status: string | null;
}

/**
 * Required sections that are not yet verified. Empty array = safe to activate.
 */
export async function pendingActivationSections(
  db: PrismaClient,
  employeeId: string,
  tenantId: string | null | undefined,
): Promise<PendingActivationSection[]> {
  const requiredKeys = await requiredSectionKeysForTenant(db, tenantId);
  const rows = await db.employeeProfileSection.findMany({
    where: { employeeId, sectionKey: { in: requiredKeys } },
    select: { sectionKey: true, status: true },
  });
  const statusByKey = new Map(rows.map((r) => [r.sectionKey, r.status]));
  const pending: PendingActivationSection[] = [];
  for (const key of requiredKeys) {
    const status = statusByKey.get(key) ?? null;
    if (status === 'verified') continue;
    if (status === null && OPTIONAL_ACTIVATION_SECTIONS.has(key)) continue;
    pending.push({ sectionKey: key, sectionName: employeeSectionName(key), status });
  }
  return pending;
}

/** Human-readable list for the 400 message ("Personal Details (not started), Bank Details (needs correction)"). */
export function describePendingSections(pending: PendingActivationSection[]): string {
  return pending
    .map((p) => `${p.sectionName} (${p.status ? p.status.replace(/_/g, ' ') : 'not started'})`)
    .join(', ');
}
