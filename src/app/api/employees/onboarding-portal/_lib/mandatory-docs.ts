/**
 * Mandatory-documents context for the onboarding portal routes
 * (BUG_459/460/429) — shared by
 *   • POST /api/employees/onboarding-portal/sections  (documents step submit)
 *   • POST /api/employees/onboarding-portal/submit     (final submit)
 *
 * The Documents step is validated against the joiner's LIVE Document rows (not
 * the section JSON), plus two facts that change which slots are mandatory:
 *   • experienced joiner (Experience rows or a filled employer in the
 *     Experience section) → relieving letter + payslips are mandatory;
 *   • bank step answered "No" to "Salary account created?" → a cancelled
 *     cheque cannot exist yet, so it is not demanded.
 *
 * Private folder (`_lib`) — never a route of its own.
 */

import {
  bankSalaryAccountNotCreated,
  experiencedFromSectionData,
  missingDocumentSlots,
  type DocumentRowLike,
  type DocumentSlot,
} from '@/lib/onboarding-validation';

export interface DocumentCheckContext {
  /** Live Document rows (category / type / status / fileUrl) of the joiner. */
  documents: DocumentRowLike[];
  experienced: boolean;
  salaryAccountNotCreated: boolean;
  /** Mandatory slots currently without an uploaded file. */
  missing: DocumentSlot[];
}

/** Minimal shape of the Prisma client this helper needs (keeps the file free of `any`). */
type DbLike = {
  document: { findMany(args: unknown): Promise<unknown[]> };
  experience: { count(args: unknown): Promise<number> };
  employeeProfileSection: { findMany(args: unknown): Promise<unknown[]> };
};

export const BANK_ACCOUNT_TAKEN_MESSAGE = 'Bank account number already exists for another employee';

/** Sections whose JSON decides the mandatory-slot set. */
export const DOC_CONTEXT_SECTION_KEYS = ['experience', 'bank'] as const;

function parseSectionJson(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Experienced = Experience rows on record (HR-entered) OR a filled employer declared in the Experience section. */
export async function isExperiencedJoiner(db: DbLike, employeeId: string, experienceData: Record<string, unknown>): Promise<boolean> {
  let rows = 0;
  try {
    rows = await db.experience.count({ where: { employeeId } });
  } catch {
    rows = 0; // table missing on a not-yet-synced schema — fall back to the section data
  }
  return rows > 0 || experiencedFromSectionData(experienceData);
}

/**
 * Build the context from the employee's Document rows and the Experience /
 * Bank section JSON. `sectionRows` is optional — when omitted the rows are read here.
 */
export async function loadDocumentCheckContext(
  db: DbLike,
  employeeId: string,
  sectionRows?: Array<{ sectionKey: string; data: string | null }>,
): Promise<DocumentCheckContext> {
  let documents: DocumentRowLike[] = [];
  try {
    const rows = await db.document.findMany({
      where: { employeeId, status: { notIn: ['archived', 'requested'] } },
      select: { category: true, type: true, status: true, fileUrl: true },
    });
    documents = Array.isArray(rows) ? rows as DocumentRowLike[] : [];
  } catch {
    documents = []; // Document table unavailable → nothing counts as uploaded
  }

  let rows = sectionRows;
  if (!rows) {
    try {
      const found = await db.employeeProfileSection.findMany({
        where: { employeeId, sectionKey: { in: [...DOC_CONTEXT_SECTION_KEYS] } },
        select: { sectionKey: true, data: true },
      });
      rows = found as Array<{ sectionKey: string; data: string | null }>;
    } catch {
      rows = [];
    }
  }
  const dataFor = (key: string) => parseSectionJson(rows?.find((r) => r.sectionKey === key)?.data);
  const experienced = await isExperiencedJoiner(db, employeeId, dataFor('experience'));
  const notCreated = bankSalaryAccountNotCreated(dataFor('bank'));
  const missing = missingDocumentSlots(documents, { experienced, salaryAccountNotCreated: notCreated });
  return { documents, experienced, salaryAccountNotCreated: notCreated, missing };
}

/** Human-readable list for the error responses / audit trail. */
export function describeSlots(slots: DocumentSlot[]): string {
  return slots.map((s) => s.label).join(', ');
}
