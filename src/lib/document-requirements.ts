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
 *   • the upload API, which accepts the type of every active configured slot;
 *   • the upload lists outside the wizard (My Profile → Documents, HR employee
 *     view → Documents) through EmployeeDocumentsPanel — every active slot is
 *     rendered with its * / Optional tag, `slotTypeOptions` feeds their
 *     "Add document" type selector (QA: a document type HR adds in Settings
 *     must show to the employee wherever they upload documents).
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

/** One entry of the "Add document" type selector (see slotTypeOptions). */
export interface DocumentTypeOption {
  /** `category/type` — identifies the option; the upload API receives both parts. */
  value: string;
  label: string;
  /** Document.category the upload is stored under. */
  category: string;
  /** Document.type the upload is stored under. */
  type: string;
  /** The configured slot an upload with this option satisfies. */
  slotKey: string;
}

/**
 * Document Requirements — the document types an "Add document" upload control
 * may offer OUTSIDE the onboarding wizard (My Profile → Documents, HR employee
 * view → Documents): exactly the ACTIVE configured slots — built-in list when
 * the tenant has no configuration, the custom rows HR added included, a slot HR
 * switched off absent. The identity-document slot expands into its own type
 * selector (Aadhaar / PAN / Passport); Voter ID and every other slot are one
 * option each. An upload filed under an option satisfies its slot
 * (documentFillsSlot), so the employee's "X of Y required" count moves with it.
 */
export function slotTypeOptions(configured?: DocumentRequirement[] | null): DocumentTypeOption[] {
  const out: DocumentTypeOption[] = [];
  const seen = new Set<string>();
  for (const slot of effectiveDocumentSlots(configured)) {
    const choices = slot.identityChoice && slot.identityChoice.length
      ? slot.identityChoice.map((c) => ({ type: c.value, label: `${slot.label} — ${c.label}` }))
      : [{ type: slot.type, label: slot.label }];
    for (const choice of choices) {
      const value = `${slot.category}/${choice.type}`;
      if (seen.has(value)) continue; // e.g. PAN via the identity selector = the PAN card slot's type
      seen.add(value);
      out.push({ value, label: choice.label, category: slot.category, type: choice.type, slotKey: slot.key });
    }
  }
  return out;
}
