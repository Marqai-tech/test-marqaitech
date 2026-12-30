/**
 * Document Requirements — HR-defined upload slots of the onboarding portal's
 * Documents step (Settings > Employee Settings > Document Requirements).
 *
 * Storage: EmployeeModuleSetting row `{ tenantId, section: 'document_requirements',
 * value: JSON.stringify({ slots: DocumentRequirement[] }) }` — the same table
 * every Employee Module settings section uses (/api/employee-module/config).
 *
 * Readers:
 *   • the portal routes (sections / documents / submit) through
 *     src/app/api/employees/onboarding-portal/_lib/mandatory-docs.ts;
 *   • the HR employee view + My Profile "X of Y required documents" counts;
 *   • the upload API, which accepts the type of every active configured slot.
 *
 * Pure module (no Prisma import) — the loaders take a minimal `db` shape so
 * they stay testable and never pull the client into a server bundle.
 */

import {
  effectiveDocumentSlots,
  type DocumentRequirement,
  type DocumentSlot,
} from './onboarding-validation';
import { SECTION_DEFAULTS } from './employee-module-defaults';

/** Settings section key (employee-module-defaults SECTION_KEYS). */
export const DOCUMENT_REQUIREMENTS_SECTION = 'document_requirements';

/** Minimal shape of the Prisma client the loader needs. */
export type DocumentRequirementsDb = {
  employeeModuleSetting: { findFirst(args: unknown): Promise<unknown | null> };
};

/** The built-in slot list as Document Requirements (all active, mandatory as shipped). */
export function builtinDocumentRequirements(): DocumentRequirement[] {
  return (SECTION_DEFAULTS.document_requirements as { slots: DocumentRequirement[] }).slots;
}

/** Custom rows HR added (type = slug of the label) carry this key prefix. */
export function slugifyDocumentType(label: string): string {
  const slug = String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return slug || 'document';
}

/**
 * Normalise a stored `{ slots }` payload into a DocumentRequirement list.
 * Built-in slots shipped AFTER the list was saved (missing by key) are appended
 * so the Settings page and every reader agree on the same list. Returns null
 * when the payload carries no slot array (= "not configured" → built-in list).
 */
export function parseDocumentRequirements(raw: string | null | undefined): DocumentRequirement[] | null {
  if (!raw) return null;
  let slots: unknown = null;
  try {
    const parsed = JSON.parse(raw);
    slots = parsed && typeof parsed === 'object' ? (parsed as { slots?: unknown }).slots : null;
  } catch {
    return null;
  }
  if (!Array.isArray(slots)) return null;
  const list = slots.filter(
    (s): s is DocumentRequirement => !!s && typeof s === 'object' && typeof (s as DocumentRequirement).key === 'string' && (s as DocumentRequirement).key !== '',
  );
  const known = new Set(list.map((s) => s.key));
  return [...list, ...builtinDocumentRequirements().filter((b) => !known.has(b.key))];
}

/**
 * The tenant's HR-configured slot list, or null when the tenant never saved
 * the section (callers then fall back to the built-in DOCUMENT_SLOTS through
 * effectiveDocumentSlots). Unreadable rows are treated as "not configured" —
 * never a hard failure of the portal.
 */
export async function loadDocumentRequirements(
  db: DocumentRequirementsDb,
  tenantId: string | null | undefined,
): Promise<DocumentRequirement[] | null> {
  if (!tenantId) return null;
  try {
    const row = await db.employeeModuleSetting.findFirst({
      where: { tenantId, section: DOCUMENT_REQUIREMENTS_SECTION },
      select: { value: true },
    });
    if (!row) return null;
    return parseDocumentRequirements((row as { value?: string | null }).value);
  } catch {
    return null;
  }
}

/**
 * The effective upload slots for a configured list — convenience over
 * effectiveDocumentSlots for the server routes that also expose the raw list.
 */
export function configuredDocumentSlots(configured?: DocumentRequirement[] | null): DocumentSlot[] {
  return effectiveDocumentSlots(configured);
}

/** `category/type` keys of every ACTIVE configured slot — the upload API's per-tenant type whitelist. */
export function activeDocumentTypeKeys(configured?: DocumentRequirement[] | null): Set<string> {
  const keys = new Set<string>();
  if (!Array.isArray(configured)) return keys;
  for (const s of configured) {
    if (!s || s.active === false) continue;
    const category = String(s.category ?? '').trim();
    const type = String(s.type ?? '').trim();
    if (category && type) keys.add(`${category}/${type}`);
  }
  return keys;
}
