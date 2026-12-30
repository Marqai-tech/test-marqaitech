/* eslint-disable @typescript-eslint/no-explicit-any -- shared engine takes a loosely-typed tenant Prisma handle (Record<string, any>), matching every caller */
/**
 * Employee profile-change request engine (shared).
 *
 * Used by:
 *  - POST /api/employees/update-requests   ("Request Change" modal)
 *  - PATCH /api/users/profile              (ESS My Profile "Edit Profile")
 *
 * Field sensitivity:
 *   'low'        — direct update (phone, address, emergency contact, health info)
 *   'high'       — requires approval (names, DOB, bank details, KYC, PF/ESI)
 *   'restricted' — never editable by employee (salary, employeeId, userId, status)
 *
 * Task 86: high-risk changes route through the ACTIVE EmployeeWorkflowConfig
 * (workflowType='update_profile') when configured; otherwise the 2-tier
 * default (Reporting Manager → HR Admin) applies. A tier that resolves to no
 * concrete approver (e.g. a reporting manager without a login account) falls
 * back to active HR/admin accounts so a request can never end up invisible
 * in every "My Approvals" inbox.
 */
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { ensureWorkflowConfig, resolveTierApprovers, type WorkflowTier } from '@/lib/approverResolve';
import { loadEmployeeFieldRules } from '@/lib/employee-config';
import { writeAuditLog } from '@/lib/employee-lifecycle';
import { EXTRA_PROFILE_KEYS, ensureEmployeeProfileColumns, ensureEmployeeWriteColumns } from '@/lib/employee-profile-columns';
import { profilePhotoPayloadError } from '@/lib/profile-photo';
import { invalidateMeCacheForUser } from '@/lib/me-response-cache';
import { broadcastAvatarUpdate } from '@/lib/chat-avatar';
import type { PrismaClient } from '@prisma/client';

export type FieldSensitivity = 'low' | 'high' | 'restricted';

/**
 * BUG_409 — profile-photo change requests (`fieldName === 'profilePhoto'`).
 * The photo itself is the value (a base64 data URL or an image URL): it is
 * parked in Employee.avatarPending at submission time — the same flow the
 * My Profile header widget uses — and promoted to Employee.avatar when HR
 * approves. Category for the request row: 'profile_photo'.
 */
export const PROFILE_PHOTO_FIELD = 'profilePhoto';
export const PROFILE_PHOTO_CATEGORY = 'profile_photo';

/** True when a request row is a profile-photo request (both legacy and new rows). */
export function isProfilePhotoField(fieldName: string | null | undefined): boolean {
  return fieldName === PROFILE_PHOTO_FIELD || fieldName === 'avatar';
}

/** True when a stored request value is an inline image (base64 data URL). */
export function isImageValue(value: unknown): boolean {
  return typeof value === 'string' && /^data:image\//.test(value);
}

/**
 * BUG_404 — EmployeeUpdateRequest has no relation to User, so list/detail GETs
 * resolve the reviewer here: `reviewedBy` ({ id, name, email } | null) and
 * `reviewedAt` (approvedAt — the decision date — else appliedAt for low-risk
 * changes that were applied straight away). `finalized` tells the UI that the
 * request reached a terminal state (approved / rejected / cancelled / applied).
 */
export async function attachUpdateRequestReviewer(
  db: Record<string, unknown>,
  rows: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  const ids = [...new Set(rows.map((r) => (typeof r.approverUserId === 'string' && r.approverUserId ? r.approverUserId : '')).filter(Boolean))] as string[];
  const users: Array<{ id: string; name: string | null; email: string | null }> = ids.length
    ? await engineDb(db).user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } })
    : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  for (const r of rows) {
    const u = typeof r.approverUserId === 'string' ? byId.get(r.approverUserId) : undefined;
    r.reviewedBy = u ? { id: u.id, name: u.name, email: u.email } : null;
    r.reviewedAt = r.approvedAt || r.appliedAt || null;
    r.finalized = ['approved', 'rejected', 'cancelled', 'applied'].includes(String(r.status || ''));
  }
  return rows;
}

/**
 * Task 137 — fields an employee can NEVER change via self-service (the My
 * Profile editor renders them locked/read-only and the server rejects any
 * attempt, even when a tenant's saved field-rules still mark them 'high').
 * HR/Admin edits through /api/employees/[id] are NOT affected.
 * BUG_382 — dateOfBirth is requestable again (proof + HR approval required,
 * sensitivity stays 'high'); first/last name remain locked.
 */
export const SELF_SERVICE_LOCKED_FIELDS = new Set(['firstName', 'lastName']);

/**
 * BUG_382/413 — onboarding fields that have NO Employee column: they are
 * stored inside an EmployeeProfileSection JSON block (section key → JSON key).
 * Approved requests for these field names are merged back into that section
 * (see PATCH /api/employees/update-requests/[id] apply step →
 * writeSectionJsonValue). `key` is the JSON key inside the section data.
 */
export const SECTION_JSON_FIELDS: Record<string, { section: string; key: string }> = {
  // Personal section — Additional Details
  suffix:      { section: 'personal', key: 'suffix' },
  alias:       { section: 'personal', key: 'alias' },
  placeOfBirth: { section: 'personal', key: 'placeOfBirth' },
  // BUG_381/382 — Identification details captured on the onboarding Personal
  // step (Name as on Aadhaar / Name as on PAN / Voter ID) are requestable
  // exactly like the other onboarding fields instead of "include in remarks".
  aadhaarName: { section: 'personal', key: 'aadhaarName' },
  panName:     { section: 'personal', key: 'panName' },
  voterId:     { section: 'personal', key: 'voterId' },
  // Overseas section — visa / work permit details
  visaType:          { section: 'overseas', key: 'visaType' },
  workPermitDetails: { section: 'overseas', key: 'workPermitDetails' },
  // Bank section — branch of the salary account
  bankBranch: { section: 'bank', key: 'branch' },
  // BUG_560 — Emergency section: Contact 1's alternate phone. The onboarding
  // Emergency step stores it ONLY inside the contact row (contacts[0].altPhone),
  // never on the Employee column, so it is addressed by a dotted JSON path.
  emergencyAltPhone: { section: 'emergency', key: 'contacts.0.altPhone' },
};
/** Field names that live in the onboarding Personal section JSON. */
export const PERSONAL_SECTION_JSON_FIELDS: readonly string[] = Object.entries(SECTION_JSON_FIELDS)
  .filter(([, v]) => v.section === 'personal')
  .map(([k]) => k);
export function isSectionJsonField(fieldName: string): boolean {
  return fieldName in SECTION_JSON_FIELDS;
}

/**
 * BUG_560 — a section key may address a NESTED value with a dotted path
 * ('contacts.0.altPhone'): numeric segments index arrays, the rest are keys.
 */
function sectionPathGet(data: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) => {
    if (node === null || node === undefined || typeof node !== 'object') return undefined;
    return (node as Record<string, unknown>)[key];
  }, data);
}

/** Immutable write of `value` at `path` inside the section JSON (creates missing objects / arrays). */
export function sectionPathSet(root: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const keys = path.split('.');
  const cloneNode = (node: unknown): unknown => (Array.isArray(node) ? [...node] : node && typeof node === 'object' ? { ...(node as Record<string, unknown>) } : node);
  const out: Record<string, unknown> = { ...root };
  let ref: Record<string, unknown> = out;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (i === keys.length - 1) { ref[key] = value; break; }
    const next = cloneNode(ref[key]) ?? (/^\d+$/.test(keys[i + 1]) ? [] : {});
    ref[key] = next;
    ref = next as Record<string, unknown>;
  }
  return out;
}

/**
 * BUG_382/385/413 — requestable fields the engine knows about that are NOT in
 * @/lib/employee-config's default rules (which also live in every tenant's
 * saved `employee_field_rules` setting): the section-JSON fields above plus
 * Grade (a raw Employee column HR sets in Add Employee, requestable through a
 * dropdown derived from the designation levels). Served from here so the
 * Update Request form and the engine stay in step without touching tenant data.
 */
export const EXTRA_REQUESTABLE_FIELD_RULES: Record<string, { sensitivity: FieldSensitivity; category: string; label: string }> = {
  aadhaarName:        { sensitivity: 'high', category: 'kyc',        label: 'Name as on Aadhaar' },
  panName:            { sensitivity: 'high', category: 'kyc',        label: 'Name as on PAN' },
  voterId:            { sensitivity: 'high', category: 'kyc',        label: 'Voter ID' },
  visaType:           { sensitivity: 'high', category: 'kyc',        label: 'Visa / Work Permit Type' },
  workPermitDetails:  { sensitivity: 'high', category: 'kyc',        label: 'Work Permit Details' },
  bankBranch:         { sensitivity: 'high', category: 'financial',   label: 'Bank Branch' },
  grade:              { sensitivity: 'high', category: 'employment',  label: 'Grade' },
  // BUG_560 — the Emergency Contact's alternate phone (onboarding row key altPhone) is
  // a real captured field: low-risk like the rest of the Emergency section.
  emergencyAltPhone:   { sensitivity: 'low',  category: 'contact',    label: 'Alternate Phone' },
};

/**
 * BUG_379/380/448/560 — Health and Statutory were removed from onboarding, so
 * they are not part of the Update Request form either. A direct API call
 * with one of these field names is refused with a clear reason (label shown).
 * BUG_560 — Driving Licence, UPI ID and Domicile of Gujarat were removed from
 * onboarding too (employee-config strips them from the rules); they are refused
 * with the same explanation instead of a bare "Unknown field".
 */
export const REMOVED_REQUEST_FIELDS: Record<string, string> = {
  bloodGroup: 'Blood Group', height: 'Height', weight: 'Weight',
  uan: 'UAN', pfNumber: 'PF Number', pfUAN: 'PF UAN',
  pfNomineeName: 'PF Nominee Name', pfNomineeRelation: 'PF Nominee Relationship', pfNomineePercentage: 'PF Nominee Share',
  esiNumber: 'ESI Number', esi: 'ESI Number', esiDispensary: 'ESI Dispensary', esiNomineeName: 'ESI Nominee Name', esiNomineeRelation: 'ESI Nominee Relationship',
  professionalTaxNumber: 'Professional Tax Number', lwfNumber: 'LWF Number',
  drivingLicenceNumber: 'Driving Licence Number', drivingLicence: 'Driving Licence Number',
  upiId: 'UPI ID', domicileOfGujarat: 'Domicile of Gujarat',
};
export const REMOVED_SECTION_REQUESTS: Record<string, string> = { health: 'Health' };

/**
 * BUG_305 — fields NEITHER Add Employee nor the onboarding portal ever
 * captures. The New Request form does not offer them (the client owns the
 * field lists); this map makes a direct API call fail with the same clear
 * refusal so a legacy caller cannot sneak them back in.
 */
export const NEVER_CAPTURED_REQUEST_FIELDS: Record<string, string> = {
  alternatePhone: 'Alternate Phone',
  spouseName: 'Spouse Name',
};

export const FIELD_SENSITIVITY: Record<string, { sensitivity: FieldSensitivity; category: string; label: string }> = {
  // Contact (low-risk — direct update)
  phone:               { sensitivity: 'low',  category: 'contact',    label: 'Phone Number' },
  address:             { sensitivity: 'low',  category: 'contact',    label: 'Address' },
  city:                { sensitivity: 'low',  category: 'contact',    label: 'City' },
  state:               { sensitivity: 'low',  category: 'contact',    label: 'State' },
  zipCode:             { sensitivity: 'low',  category: 'contact',    label: 'ZIP Code' },
  country:             { sensitivity: 'low',  category: 'contact',    label: 'Country' },
  currentAddress:      { sensitivity: 'low',  category: 'contact',    label: 'Current Address' },
  currentCity:         { sensitivity: 'low',  category: 'contact',    label: 'Current City' },
  currentState:        { sensitivity: 'low',  category: 'contact',    label: 'Current State' },
  currentZipCode:      { sensitivity: 'low',  category: 'contact',    label: 'Current ZIP Code' },
  currentCountry:      { sensitivity: 'low',  category: 'contact',    label: 'Current Country' },
  emergencyContactName: { sensitivity: 'low', category: 'contact',    label: 'Emergency Contact Name' },
  emergencyContactPhone: { sensitivity: 'low', category: 'contact',   label: 'Emergency Contact Phone' },
  emergencyContactRelation: { sensitivity: 'low', category: 'contact', label: 'Emergency Contact Relation' },
  // BUG_560 — Contact 1's alternate phone (onboarding Emergency row, section JSON)
  emergencyAltPhone:    { sensitivity: 'low',  category: 'contact',    label: 'Alternate Phone' },
  personalEmail:       { sensitivity: 'low',  category: 'contact',    label: 'Personal Email' },

  // Personal (high-risk — approval required)
  firstName:           { sensitivity: 'high', category: 'personal',   label: 'First Name' },
  lastName:            { sensitivity: 'high', category: 'personal',   label: 'Last Name' },
  dateOfBirth:         { sensitivity: 'high', category: 'personal',   label: 'Date of Birth' },
  originalBirthday:    { sensitivity: 'high', category: 'personal',   label: 'Original Birthday' }, // Task 139 — requestable date field
  gender:              { sensitivity: 'high', category: 'personal',   label: 'Gender' },
  maritalStatus:       { sensitivity: 'high', category: 'personal',   label: 'Marital Status' },
  nationality:         { sensitivity: 'high', category: 'personal',   label: 'Nationality' },
  // BUG_382 — the remaining onboarding Personal fields are requestable
  suffix:              { sensitivity: 'high', category: 'personal',   label: 'Suffix' },
  alias:               { sensitivity: 'high', category: 'personal',   label: 'Alias' },
  placeOfBirth:        { sensitivity: 'high', category: 'personal',   label: 'Place of Birth' },

  // Employment (high-risk)
  departmentId:        { sensitivity: 'high', category: 'employment', label: 'Department' },
  designationId:       { sensitivity: 'high', category: 'employment', label: 'Designation' },
  branchId:            { sensitivity: 'high', category: 'employment', label: 'Branch' },
  reportingManagerId:  { sensitivity: 'high', category: 'employment', label: 'Reporting Manager' },
  employeeType:        { sensitivity: 'high', category: 'employment', label: 'Employee Type' },
  employeeStatus:      { sensitivity: 'high', category: 'employment', label: 'Employee Status' },

  // Financial / KYC (high-risk — definitely approval-required)
  bankName:            { sensitivity: 'high', category: 'financial',  label: 'Bank Name' },
  bankAccountNo:       { sensitivity: 'high', category: 'financial',  label: 'Bank Account Number' },
  bankIfscCode:        { sensitivity: 'high', category: 'financial',  label: 'Bank IFSC Code' },
  accountHolderName:   { sensitivity: 'high', category: 'financial',  label: 'Account Holder Name' },
  accountType:         { sensitivity: 'high', category: 'financial',  label: 'Account Type' },
  // Bug-sheet BUG_382/386 — remaining onboarding Personal / Contact / KYC columns
  middleName:          { sensitivity: 'high', category: 'personal',   label: 'Middle Name' },
  fatherName:          { sensitivity: 'high', category: 'personal',   label: 'Father / Husband Name' },
  motherName:          { sensitivity: 'high', category: 'personal',   label: 'Mother Name' },
  childrenCount:       { sensitivity: 'high', category: 'personal',   label: 'No. of Children' },
  religion:            { sensitivity: 'high', category: 'personal',   label: 'Religion' },
  bloodGroup:          { sensitivity: 'high', category: 'personal',   label: 'Blood Group' },
  // BUG_305 — spouseName / alternatePhone removed: neither Add Employee nor
  // the onboarding portal ever captures them (the portal stores an alternate
  // phone only inside an emergency-contact row), so they are not requestable.
  // They are refused explicitly in applyEmployeeFieldChange (NEVER_CAPTURED_REQUEST_FIELDS).
  // (emergencyContactRelation / currentAddress / currentCity / currentState /
  // currentZipCode / currentCountry are defined in the Contact block above —
  // duplicate object keys are a TS1117 error and the later labels were dead.)
  physicallyChallenged: { sensitivity: 'high', category: 'personal',  label: 'Physically Challenged' },
  passportNumber:      { sensitivity: 'high', category: 'kyc',        label: 'Passport Number' },
  passportExpiry:      { sensitivity: 'high', category: 'kyc',        label: 'Passport Expiry Date' },
  panNumber:           { sensitivity: 'high', category: 'kyc',        label: 'PAN Number' },
  aadhaarNumber:       { sensitivity: 'high', category: 'kyc',        label: 'Aadhaar Number' },
  taxId:               { sensitivity: 'high', category: 'kyc',        label: 'Tax ID' },
  pfNumber:            { sensitivity: 'high', category: 'kyc',        label: 'PF Number' },
  pfUAN:               { sensitivity: 'high', category: 'kyc',        label: 'PF UAN' },
  pfNomineeName:       { sensitivity: 'high', category: 'kyc',        label: 'PF Nominee Name' },
  pfNomineeRelation:   { sensitivity: 'high', category: 'kyc',        label: 'PF Nominee Relation' },
  pfNomineePercentage: { sensitivity: 'high', category: 'kyc',        label: 'PF Nominee Percentage' },
  esiNumber:           { sensitivity: 'high', category: 'kyc',        label: 'ESI Number' },
  esiDispensary:       { sensitivity: 'high', category: 'kyc',        label: 'ESI Dispensary' },
  esiNomineeName:      { sensitivity: 'high', category: 'kyc',        label: 'ESI Nominee Name' },
  esiNomineeRelation:  { sensitivity: 'high', category: 'kyc',        label: 'ESI Nominee Relation' },
  professionalTaxNumber: { sensitivity: 'high', category: 'kyc',      label: 'Professional Tax Number' },
  lwfNumber:           { sensitivity: 'high', category: 'kyc',        label: 'LWF Number' },

  // Restricted (never editable by employee)
  email:               { sensitivity: 'restricted', category: 'system', label: 'Official Email' },
  employeeId:          { sensitivity: 'restricted', category: 'system', label: 'Employee ID' },
  userId:              { sensitivity: 'restricted', category: 'system', label: 'User ID' },
  salary:              { sensitivity: 'restricted', category: 'system', label: 'Salary' },
  salaryCurrency:      { sensitivity: 'restricted', category: 'system', label: 'Salary Currency' },
  salaryStructureId:   { sensitivity: 'restricted', category: 'system', label: 'Salary Structure' },
  dateOfJoining:       { sensitivity: 'restricted', category: 'system', label: 'Date of Joining' },
  status:              { sensitivity: 'restricted', category: 'system', label: 'Employee Status' },
  // BUG_385 — master-data field requestable through a company-masters dropdown
  companyId:           { sensitivity: 'high', category: 'employment', label: 'Company / Legal Entity' },
  grade:               { sensitivity: 'high', category: 'employment', label: 'Grade' },
  // BUG_382/413 — onboarding fields stored in a profile-section JSON block
  aadhaarName:         { sensitivity: 'high', category: 'kyc',        label: 'Name as on Aadhaar' },
  panName:             { sensitivity: 'high', category: 'kyc',        label: 'Name as on PAN' },
  voterId:             { sensitivity: 'high', category: 'kyc',        label: 'Voter ID' },
  visaType:            { sensitivity: 'high', category: 'kyc',        label: 'Visa / Work Permit Type' },
  workPermitDetails:   { sensitivity: 'high', category: 'kyc',        label: 'Work Permit Details' },
  bankBranch:          { sensitivity: 'high', category: 'financial',  label: 'Bank Branch' },
};

/**
 * Master-data (relation) fields — the employee sends the requested value as
 * the master NAME (readable in the diff/emails); the approve step resolves
 * the name back to the real foreign-key ID before writing.
 */
export const RELATION_FIELD_LABELS: Record<string, { model: string; labelColumn: string }> = {
  departmentId: { model: 'department', labelColumn: 'name' },
  designationId: { model: 'designation', labelColumn: 'title' },
  branchId: { model: 'branch', labelColumn: 'name' },
  companyId: { model: 'company', labelColumn: 'name' },
};

/**
 * Resolve the current foreign-key ID of a relation field into the master's
 * readable name. reportingManagerId resolves through the Employee row.
 */
export async function relationValueToLabel(
  db: Record<string, any>,
  fieldName: string,
  value: string,
): Promise<string> {
  if (!value) return '';
  try {
    if (fieldName === 'reportingManagerId') {
      const mgr = await db.employee.findUnique({ where: { id: value }, select: { firstName: true, lastName: true } });
      return mgr ? `${mgr.firstName || ''} ${mgr.lastName || ''}`.trim() : value;
    }
    const rel = RELATION_FIELD_LABELS[fieldName];
    if (!rel) return value;
    const row = await (db as any)[rel.model].findUnique({ where: { id: value }, select: { [rel.labelColumn]: true } });
    return row?.[rel.labelColumn] ? String(row[rel.labelColumn]) : value;
  } catch {
    return value;
  }
}

/**
 * Resolve a requested master value (an ID or a NAME) into the real
 * foreign-key ID for a relation field. Exact ID match first, then exact
 * name, then a case-insensitive prefix match. reportingManagerId resolves
 * against Employee firstName + lastName.
 */
export async function resolveRelationValueToId(
  db: Record<string, any>,
  fieldName: string,
  value: string,
): Promise<string | null> {
  const v = String(value || '').trim();
  if (!v) return null;
  try {
    if (fieldName === 'reportingManagerId') {
      const byId = await db.employee.findUnique({ where: { id: v }, select: { id: true } });
      if (byId) return v;
      const employees = await db.employee.findMany({
        where: { status: 'active' },
        select: { id: true, firstName: true, lastName: true },
        take: 500,
      });
      const lower = v.toLowerCase();
      const exact = employees.find((e: any) => `${e.firstName || ''} ${e.lastName || ''}`.trim().toLowerCase() === lower);
      const partial = exact || employees.find((e: any) => `${e.firstName || ''} ${e.lastName || ''}`.trim().toLowerCase().startsWith(lower));
      return partial?.id || null;
    }
    const rel = RELATION_FIELD_LABELS[fieldName];
    if (!rel) return v;
    const model = (db as any)[rel.model];
    const byId = await model.findUnique({ where: { id: v }, select: { id: true } });
    if (byId) return v;
    const byName = await model.findFirst({ where: { [rel.labelColumn]: v }, select: { id: true } });
    if (byName) return byName.id;
    const byPrefix = await model.findFirst({
      where: { [rel.labelColumn]: { contains: v, mode: 'insensitive' as const } },
      select: { id: true },
    });
    return byPrefix?.id || null;
  } catch {
    return null;
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * BUG_406 — column accessors for requestable fields.
 *
 * Several requestable fields (Current Address Line 1 / City / State / PIN /
 * Country, PF / ESI ids, the Health fields…) exist ONLY as runtime ALTER TABLE
 * columns (EXTRA_PROFILE_KEYS) and are absent from the generated Prisma model,
 * so `findUnique({ select: { currentAddress } })` / `employee.update({ data:
 * { currentAddress } })` throw and both the request creation and the approve
 * step answered 500. Suffix / Alias / Place of Birth have no column at all —
 * they live in the onboarding Personal section JSON.
 *
 * Every read/write below therefore goes through one helper: raw columns via
 * parameterised SQL (columns ensured on the write path), section-JSON fields
 * via EmployeeProfileSection, everything else via Prisma.
 * ═══════════════════════════════════════════════════════════════════════════ */

/** Minimal raw-SQL surface used by the accessors (the engine's db handle is loosely typed). */
type RawSqlDb = {
  $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>;
  $executeRawUnsafe: (sql: string, ...params: unknown[]) => Promise<number>;
};

/** The Prisma model surface the engine's helpers touch (typed instead of `any`). */
type EngineDb = RawSqlDb & {
  employee: {
    findUnique: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
    update: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  employeeProfileSection: { findFirst: (args: Record<string, unknown>) => Promise<{ id?: string; data?: string | null } | null> };
  employeeUpdateRequest: {
    create: (args: Record<string, unknown>) => Promise<{ id: string; oldValue?: string | null; newValue?: string }>;
    update: (args: Record<string, unknown>) => Promise<{ id: string; oldValue?: string | null; newValue?: string }>;
  };
  user: {
    findMany: (args: Record<string, unknown>) => Promise<Array<{ id: string; name: string | null; email: string | null }>>;
    update: (args: Record<string, unknown>) => Promise<unknown>;
  };
};

/** EXTRA_PROFILE_KEYS entries that ARE real Prisma model fields — Prisma handles them. */
const RAW_COLUMN_PRISMA_FIELDS = new Set(['emergencyContactRelation']);

function rawDb(db: Record<string, unknown>): RawSqlDb {
  return db as unknown as RawSqlDb;
}

function engineDb(db: Record<string, unknown>): EngineDb {
  return db as unknown as EngineDb;
}

/** Does this requestable field live in a runtime column (not in the Prisma model)? */
export function isRawProfileColumn(fieldName: string): boolean {
  return (EXTRA_PROFILE_KEYS as readonly string[]).includes(fieldName) && !RAW_COLUMN_PRISMA_FIELDS.has(fieldName);
}

function asStoredString(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

/** Current JSON of the profile section that stores a section-JSON field (suffix / voterId / visaType / bank branch…). */
async function readSectionJson(db: Record<string, unknown>, employeeId: string, sectionKey: string): Promise<Record<string, unknown>> {
  let row: { data?: string | null } | null = null;
  try {
    row = await engineDb(db).employeeProfileSection.findFirst({ where: { employeeId, sectionKey }, select: { data: true } });
  } catch {
    return {};
  }
  if (!row?.data) return {};
  try {
    const parsed: unknown = JSON.parse(row.data);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * BUG_382/413 — write an APPROVED section-JSON field (a field with no
 * Employee column) back into the onboarding profile-section row, creating the
 * row when it does not exist yet. An empty value clears the key.
 */
export async function writeSectionJsonValue(
  db: Record<string, unknown>,
  employeeId: string,
  fieldName: string,
  value: unknown,
): Promise<void> {
  const meta = SECTION_JSON_FIELDS[fieldName];
  if (!meta) throw new Error(`${fieldName} is not a profile-section field`);
  const sectionKey = meta.section;
  const row = await engineDb(db).employeeProfileSection.findFirst({ where: { employeeId, sectionKey }, select: { id: true, data: true } });
  let data: Record<string, unknown> = {};
  try { data = row?.data ? (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) : {}; } catch { data = {}; }
  // BUG_560 — dotted keys (contacts.0.altPhone) address a nested value.
  data = meta.key.includes('.') ? sectionPathSet(data, meta.key, value) : { ...data, [meta.key]: value };
  const json = JSON.stringify(data);
  if (row?.id) {
    await (db as any).employeeProfileSection.update({ where: { id: row.id }, data: { data: json } });
    return;
  }
  await (db as any).employeeProfileSection.create({
    data: {
      employeeId,
      sectionKey,
      sectionName: sectionKey.charAt(0).toUpperCase() + sectionKey.slice(1),
      status: 'in_progress',
      data: json,
    },
  });
}

/**
 * BUG_306 — the onboarding Bank section stores the employee-entered salary
 * account under these JSON keys. When the matching Employee column is empty
 * (a joiner onboarded before the bank write-back existed, or a tenant where
 * the write-back did not run), the current-value reader falls back to the
 * section JSON so "Value on record" shows what the employee actually entered
 * instead of "Not provided". Mirrors hydrateEmployeeFromSections' bank case.
 */
const BANK_SECTION_COLUMN_FALLBACK: Record<string, string> = {
  accountHolderName: 'accountHolderName',
  bankName: 'bankName',
  accountType: 'accountType',
  bankAccountNo: 'accountNumber',
  bankIfscCode: 'ifsc',
};

/**
 * Read the value currently on record for a requestable field. Returns
 * `found: false` only when the employee row itself does not exist.
 */
export async function readEmployeeColumnValue(
  db: Record<string, unknown>,
  employeeId: string,
  fieldName: string,
): Promise<{ found: boolean; value: string }> {
  try {
    const sectionMeta = SECTION_JSON_FIELDS[fieldName];
    if (sectionMeta) {
      const emp = await engineDb(db).employee.findUnique({ where: { id: employeeId }, select: { id: true } });
      if (!emp) return { found: false, value: '' };
      const data = await readSectionJson(db, employeeId, sectionMeta.section);
      // BUG_560 — dotted keys read the nested value (contacts.0.altPhone).
      return { found: true, value: asStoredString(sectionMeta.key.includes('.') ? sectionPathGet(data, sectionMeta.key) : data[sectionMeta.key]) };
    }
    if (isRawProfileColumn(fieldName)) {
      try {
        const rows = (await rawDb(db).$queryRawUnsafe(
          `SELECT "${fieldName}" AS value FROM "Employee" WHERE "id" = $1 LIMIT 1`,
          employeeId,
        )) as Array<{ value: unknown }>;
        const row = rows?.[0];
        return row ? { found: true, value: asStoredString(row.value) } : { found: false, value: '' };
      } catch {
        // Column not created yet on this tenant — the write path creates it; the
        // employee may still exist, so fall back to an existence check.
        const emp = await engineDb(db).employee.findUnique({ where: { id: employeeId }, select: { id: true } });
        return emp ? { found: true, value: '' } : { found: false, value: '' };
      }
    }
    const emp = await engineDb(db).employee.findUnique({ where: { id: employeeId }, select: { [fieldName]: true } });
    if (!emp) return { found: false, value: '' };
    const value = asStoredString(emp[fieldName]);
    if (value !== '' || !BANK_SECTION_COLUMN_FALLBACK[fieldName]) {
      return { found: true, value };
    }
    // BUG_306 — empty bank column: fall back to what the employee entered in
    // the onboarding Bank section (the write-back copies it to the Employee
    // columns on submit, so this only matters for older / partially-migrated rows).
    const bankData = await readSectionJson(db, employeeId, 'bank');
    return { found: true, value: asStoredString(bankData[BANK_SECTION_COLUMN_FALLBACK[fieldName]]) };
  } catch {
    return { found: false, value: '' };
  }
}

/**
 * Write a requestable field to the employee record (low-risk self-apply and
 * the approve step). Raw extra columns go through SQL after
 * ensureEmployeeProfileColumns(); everything else through Prisma.
 */
export async function writeEmployeeColumnValue(
  db: Record<string, unknown>,
  employeeId: string,
  fieldName: string,
  value: unknown,
): Promise<void> {
  if (isProfilePhotoField(fieldName)) {
    throw new Error('Profile photo requests are applied through applyApprovedProfilePhoto()');
  }
  if (isSectionJsonField(fieldName)) {
    // BUG_382/413 — no Employee column: merge into the onboarding section JSON.
    await writeSectionJsonValue(db, employeeId, fieldName, value);
    return;
  }
  if (isRawProfileColumn(fieldName)) {
    await ensureEmployeeProfileColumns(db as unknown as PrismaClient);
    await rawDb(db).$executeRawUnsafe(
      `UPDATE "Employee" SET "${fieldName}" = $1, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = $2`,
      value === undefined ? null : value,
      employeeId,
    );
    return;
  }
  await engineDb(db).employee.update({
    where: { id: employeeId },
    data: { [fieldName]: value },
  });
}

export interface RequesterAuth {
  userId: string;
  role: string;
  tenantId: string | null;
}

export interface FieldChangeResult {
  ok: boolean;
  status?: number;
  error?: string;
  applied: boolean;
  request?: Record<string, unknown>;
  message?: string;
}

/** Admins / HR roles that may act as a fallback approver for orphaned tiers. */
const FALLBACK_ROLES = ['hr_admin', 'admin', 'tenant_admin', 'ceo', 'super_admin', 'company_hr_admin'];

/**
 * QA cycle B — role audiences of the role-based workflow tiers (mirrors
 * resolveTierApprovers in approverResolve.ts). A step stores ONE approverUserId
 * (the first resolved user — needed for notifications / next-tier routing), but
 * every member of the tier's role audience is a legitimate approver. The inbox
 * and the decision gates use this so a request routed to a `tenant_admin` tier
 * is visible to the tenant admin even when the super admin was the first
 * resolved user (and vice versa).
 */
const TIER_ROLE_AUDIENCE: Record<string, string[]> = {
  hr_admin: ['admin', 'hr_admin', 'company_hr_admin', 'tenant_admin', 'ceo'],
  hr_head: ['admin', 'hr_admin', 'company_hr_admin', 'tenant_admin', 'ceo'],
  tenant_admin: ['super_admin', 'tenant_admin', 'ceo'],
  ceo: ['super_admin', 'tenant_admin', 'ceo'],
  finance: ['finance', 'finance_admin'],
};

/** Role-based tier types whose audience includes `role` (empty for employees / unknown roles). */
export function updateStepApproverTypesForRole(role: string | null | undefined): string[] {
  const r = String(role || '').toLowerCase();
  return Object.keys(TIER_ROLE_AUDIENCE).filter((t) => TIER_ROLE_AUDIENCE[t].includes(r));
}

/** True when the caller may act on this approval step: the stored approver, or a member of a role-based tier's audience. */
export function isUpdateStepAssignedToMe(
  step: { approverUserId?: string | null; approverType?: string | null } | null | undefined,
  me: { userId: string; role?: string | null },
): boolean {
  if (!step || !me?.userId) return false;
  if (step.approverUserId && step.approverUserId === me.userId) return true;
  const audience = TIER_ROLE_AUDIENCE[String(step.approverType || '')] || [];
  return audience.includes(String(me.role || '').toLowerCase());
}

/**
 * QA cycle B — pick the stored approver of a role-based tier deterministically:
 * prefer a user whose role IS the tier's approverType (a `tenant_admin` tier is
 * assigned to a tenant admin when one exists), then the first other resolved
 * user. The requester is never assigned (BUG_443/444).
 */
export function pickTierApproverUserId(resolvedIds: string[], approverType: string | null | undefined, usersById: Map<string, string>, requesterId?: string | null): string | null {
  const candidates = [...new Set(resolvedIds || [])].filter((id) => !!id && id !== requesterId);
  if (!candidates.length) return null;
  const wantRole = String(approverType || '').toLowerCase();
  const roleMatch = wantRole === 'hr_head' ? 'hr_admin' : wantRole;
  const preferred = candidates.find((id) => String(usersById.get(id) || '').toLowerCase() === roleMatch)
    || (wantRole === 'hr_admin' ? candidates.find((id) => String(usersById.get(id) || '').toLowerCase() === 'hr_head') : undefined);
  return preferred || candidates[0];
}

/** id → role for the resolved tier users (best-effort; an empty map keeps the old first-user behaviour). */
async function userRolesById(db: Record<string, any>, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const rows = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, role: true } });
    for (const r of rows || []) out.set(String(r.id), String(r.role || ''));
  } catch { /* role lookup unavailable */ }
  return out;
}

/**
 * Resolve a fallback approver when a tier's own resolution comes up empty
 * (reporting manager without a login, empty HR role set, etc.). Returns the
 * first active admin userId, preferring HR admins.
 * BUG_443/444 — `excludeUserId` is the requester: they can never approve their
 * own request (PATCH answers 403), so they must not be assigned as approver.
 */
async function fallbackApproverUserId(db: Record<string, any>, excludeUserId?: string | null): Promise<string | null> {
  try {
    const admins = await db.user.findMany({
      where: { role: { in: FALLBACK_ROLES }, status: 'active', ...(excludeUserId ? { id: { not: excludeUserId } } : {}) },
      select: { id: true, role: true },
      take: 50,
    });
    if (!admins.length) return null;
    const preferred = admins.find((a: { role: string }) => a.role === 'hr_admin' || a.role === 'company_hr_admin')
      || admins.find((a: { role: string }) => a.role === 'admin')
      || admins.find((a: { role: string }) => (a.role === 'tenant_admin' || a.role === 'ceo'))
      || admins[0];
    return preferred?.id || null;
  } catch {
    return null;
  }
}

/**
 * Apply one employee profile-field change on behalf of a requester:
 *  - low sensitivity        → applied directly (+ audit row, status 'applied', tier 0)
 *  - high sensitivity       → pending EmployeeUpdateRequest + approval steps +
 *                             tier-1 approver notification (email + in-app)
 *  - restricted / unchanged → rejected with an explanatory error
 */
export async function applyEmployeeFieldChange(
  db: Record<string, any>,
  opts: {
    auth: RequesterAuth;
    employeeId: string;
    fieldName: string;
    newValue: string;
    reason?: string;
    documentId?: string | null;
    origin?: string | null;
    req?: Request;
    /** §10.3 — submit an existing draft row instead of creating a new request. */
    existingRequestId?: string;
  },
): Promise<FieldChangeResult> {
  const { auth, employeeId, fieldName } = opts;

  // BUG_379/380/448 — Health and Statutory were removed from onboarding, so
  // they are not part of the Update Request form either. Refuse them with a
  // clear reason instead of silently creating a request nobody can review.
  const removedSection = REMOVED_SECTION_REQUESTS[fieldName];
  if (removedSection) {
    return { ok: false, status: 400, applied: false, error: `The ${removedSection} section is no longer part of the profile form (it was removed from onboarding). Contact HR if a ${removedSection.toLowerCase()} detail on record needs a correction.` };
  }
  const removedField = REMOVED_REQUEST_FIELDS[fieldName];
  if (removedField) {
    return { ok: false, status: 400, applied: false, error: `${removedField} is no longer part of the profile form (its section was removed from onboarding). Contact HR if the value on record needs a correction.` };
  }
  // BUG_305 — fields nobody ever captures (Alternate Phone, Spouse Name).
  const neverCaptured = NEVER_CAPTURED_REQUEST_FIELDS[fieldName];
  if (neverCaptured) {
    return { ok: false, status: 400, applied: false, error: `${neverCaptured} is not captured by Add Employee or the onboarding profile, so it cannot be requested here. Contact HR if the value on record needs a correction.` };
  }

  // Task 158 — SECTION requests (Experience / Achievements / Documents /
  // Verification / Health) carry a JSON payload instead of a single column
  // value. They always route through the HR approval chain — never applied
  // directly — and reuse the same request rows / tiers / notifications.
  if (fieldName in PROFILE_SECTION_REQUESTS) {
    return submitProfileSectionChange(db, {
      auth,
      employeeId,
      section: fieldName as ProfileSectionKey,
      payloadText: opts.newValue,
      reason: opts.reason,
      origin: opts.origin || null,
      req: opts.req,
    });
  }

  // BUG_409 — profile-photo requests carry the image itself and follow the
  // dedicated photo approval flow (avatarPending → HR/Admin approval), so they
  // have their own submission path below.
  if (isProfilePhotoField(fieldName)) {
    return submitProfilePhotoChange(db, {
      auth,
      employeeId,
      newValue: opts.newValue,
      reason: opts.reason,
      origin: opts.origin || null,
      req: opts.req,
      documentId: opts.documentId || null,
    });
  }

  // Saved tenant settings are the authority. The default is persisted only
  // for first-time tenants so all subsequent requests read configuration.
  const fieldRules = await loadEmployeeFieldRules(db, opts.req || new Request('http://local/'));
  // BUG_382/385/413 — onboarding fields missing from the tenant's saved rules
  // (Aadhaar/PAN names, Voter ID, visa, bank branch, Grade) resolve from the
  // engine's own rule table so a request never fails as "Unknown field".
  const fieldConfig = fieldRules[fieldName] ?? EXTRA_REQUESTABLE_FIELD_RULES[fieldName];
  if (!fieldConfig) return { ok: false, status: 400, error: `Unknown field: ${fieldName}`, applied: false };
  if (SELF_SERVICE_LOCKED_FIELDS.has(fieldName)) {
    return { ok: false, status: 403, error: `${fieldConfig.label} is locked for self-service — contact HR/Admin to change it.`, applied: false };
  }
  if (fieldConfig.sensitivity === 'restricted') {
    return { ok: false, status: 403, error: `Field "${fieldConfig.label}" is restricted and cannot be changed via self-service.`, applied: false };
  }

  // BUG_406 — read through the shared accessor: runtime columns (current
  // address, PF/ESI, health…) and section-JSON fields (suffix/alias/place of
  // birth) cannot be selected through Prisma and threw a 500 before.
  const current = await readEmployeeColumnValue(db, employeeId, fieldName);
  if (!current.found) return { ok: false, status: 404, error: 'Employee not found', applied: false };
  // Relation (master-data) fields store the OLD value as the readable master
  // NAME so request rows, diff tables and emails stay human-readable — the
  // approve step resolves the requested NAME back to the foreign-key ID.
  let oldValue = current.value;
  if (RELATION_FIELD_LABELS[fieldName]) {
    oldValue = await relationValueToLabel(db, fieldName, oldValue);
  }
  if (oldValue === String(opts.newValue)) {
    return { ok: false, status: 400, error: 'The new value is the same as the current value.', applied: false };
  }

  const cleanReason = sanitizeMultiLineText(opts.reason, 500);
  const cleanNewValue = sanitizeMultiLineText(opts.newValue, 2000);

  // ─── LOW-risk: apply directly, keep an audit row ───
  if (fieldConfig.sensitivity === 'low') {
    // BUG_406 — same accessor as the read: runtime columns via SQL.
    await writeEmployeeColumnValue(db, employeeId, fieldName, cleanNewValue);
    // §10.3 — a submitted draft reuses its own row (no second request entry).
    const rowData = {
      employeeId, fieldName, fieldLabel: fieldConfig.label, category: fieldConfig.category,
      oldValue, newValue: cleanNewValue, reason: cleanReason,
      status: 'applied', currentTier: 0,
      requestedById: auth.userId, requestedAt: new Date(),
      appliedAt: new Date(),
      documentId: opts.documentId || null,
    };
    const request = opts.existingRequestId
      ? await engineDb(db).employeeUpdateRequest.update({ where: { id: opts.existingRequestId }, data: rowData })
      : await engineDb(db).employeeUpdateRequest.create({ data: rowData });

    // BUG_450 — a self-applied change never passes an approver, so it needs
    // its own structured audit row (who, what, old → new) to be visible in the
    // employee Edit Log alongside request-based changes.
    try {
      await writeAuditLog(db as unknown as PrismaClient, {
        userId: auth.userId,
        action: 'self_service_applied',
        module: 'employees',
        details: `Self-applied (low-risk): ${fieldConfig.label} (${oldValue || 'empty'} → ${cleanNewValue || 'empty'})`,
        targetEmployeeId: employeeId,
        section: fieldConfig.category,
        fieldName,
        oldValue: oldValue || null,
        newValue: cleanNewValue || null,
        reason: cleanReason || null,
        requestId: (request?.id as string | undefined) ?? null,
        approvalStatus: 'applied',
      });
    } catch { /* non-fatal */ }

    // Task 137 — the employee's own record changed without an approval step,
    // so HR/Admin must still SEE it: bell + email to every active admin/HR
    // account (the actor themselves is skipped). Failures are non-fatal —
    // the field change itself already succeeded.
    try {
      if (auth.tenantId) {
        const { dispatchNotification } = await import('@/lib/notification-center');
        const admins = await (db as any).user.findMany({
          where: { role: { in: FALLBACK_ROLES }, status: 'active', id: { not: auth.userId } },
          select: { id: true },
          take: 100,
        });
        if (admins.length) {
          const empRow = await db.employee.findUnique({ where: { id: employeeId }, select: { firstName: true, lastName: true } });
          const employeeName = empRow ? `${empRow.firstName || ''} ${empRow.lastName || ''}`.trim() : 'An employee';
          const when = new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
          await dispatchNotification({
            tenantId: auth.tenantId,
            module: 'core_hr',
            eventKey: 'core_hr.profile.self_updated',
            recipients: admins.map((a: { id: string }) => ({ userId: a.id })),
            vars: {
              Employee_Name: employeeName,
              Field_Name: fieldConfig.label || fieldName,
              Old_Value: oldValue || '—',
              New_Value: cleanNewValue || '—',
              Updated_At: when,
            },
            entity: { type: 'employee_profile', id: employeeId, link: `/employees/${employeeId}` },
            origin: opts.origin || undefined,
          });
        }
      }
    } catch (e) {
      console.warn('[employee-update-request] self-update HR alert failed (non-fatal):', (e as Error).message);
    }

    return { ok: true, applied: true, request, message: 'Field updated directly (low-risk)' };
  }

  // ─── HIGH-risk: pending approval chain ───

  // Task 88 (spec rule 8 — duplicate requests): block a second pending
  // request for the same employee+field so approvers never see stacked
  // identical entries and the employee gets a clear message instead.
  const existingPending = await (db as any).employeeUpdateRequest.findFirst({
    where: { employeeId, fieldName, status: 'pending' },
    orderBy: { requestedAt: 'desc' },
  }).catch(() => null);
  if (existingPending) {
    const submittedOn = existingPending.requestedAt
      ? new Date(existingPending.requestedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
      : 'recently';
    return {
      ok: false, status: 409, applied: false,
      error: `A change for "${fieldConfig.label}" is already pending approval (submitted ${submittedOn}). Your existing details remain unchanged until it is approved — cancel it from Update Requests if you want to submit a new value.`,
    };
  }

  const wfConfig = await ensureWorkflowConfig(db, opts.req || new Request('http://local/'), 'update_profile');
  if (!wfConfig?.tiers?.length) {
    return { ok: false, status: 409, error: 'Employee profile workflow is not configured for this tenant', applied: false };
  }
  const tiers: WorkflowTier[] = wfConfig.tiers;

  const configSnapshot = JSON.stringify({
    fieldSensitivity: fieldConfig,
    workflowConfigId: wfConfig?.id || null,
    tiers,
  });

  // §10.3 — a submitted draft reuses its own row (no second request entry).
  const requestData = {
    employeeId, fieldName, fieldLabel: fieldConfig.label, category: fieldConfig.category,
    oldValue, newValue: cleanNewValue, reason: cleanReason,
    status: 'pending', currentTier: 1,
    configSnapshot,
    requestedById: auth.userId,
    requestedAt: new Date(),
    documentId: opts.documentId || null,
  };
  const updateRequest = opts.existingRequestId
    ? await engineDb(db).employeeUpdateRequest.update({ where: { id: opts.existingRequestId }, data: requestData })
    : await engineDb(db).employeeUpdateRequest.create({ data: requestData });

  // Create approval steps (configured chain or 2-tier default). Task 86:
  // every tier MUST resolve to a concrete approver — an orphaned step is
  // invisible in every My Approvals inbox, which read as "requests not
  // coming for approval".
  for (let i = 0; i < tiers.length; i++) {
    const step = tiers[i];
    let approverUserId: string | null = null;
    try {
      const resolved = await resolveTierApprovers(db, step, employeeId);
      // BUG_443/444 — never assign the requester as an approver of their own request
      // QA cycle B — a role-based tier is assigned to a user holding that role first
      approverUserId = pickTierApproverUserId(resolved.userIds, step.approverType, await userRolesById(db, resolved.userIds), auth.userId);
    } catch { approverUserId = null; }
    if (!approverUserId && step.approverType === 'reporting_manager') {
      // legacy fallback: resolve RM directly
      try {
        const mgr = await db.employee.findUnique({ where: { id: employeeId }, select: { reportingManagerId: true } });
        if (mgr?.reportingManagerId) {
          const mgrUser = await db.employee.findUnique({ where: { id: mgr.reportingManagerId }, select: { userId: true } });
          approverUserId = mgrUser?.userId && mgrUser.userId !== auth.userId ? mgrUser.userId : null;
        }
      } catch { approverUserId = null; }
    }
    if (!approverUserId) approverUserId = await fallbackApproverUserId(db, auth.userId);
    await (db as any).employeeUpdateApprovalStep.create({
      data: {
        updateRequestId: updateRequest.id,
        tier: i + 1,
        approverType: step.approverType,
        approverName: step.approverName || step.approverType,
        approverUserId,
        status: 'pending',
      },
    });
  }

  // ─── Notifications (multi-channel, email + in-app; failures are non-fatal) ───
  try {
    const empRow = await db.employee.findUnique({ where: { id: employeeId }, select: { firstName: true, lastName: true } });
    const employeeName = empRow ? `${empRow.firstName || ''} ${empRow.lastName || ''}`.trim() : 'An employee';
    const critical = ['bank', 'account', 'salary', 'pan', 'aadhaar', 'ssn', 'tax', 'pf', 'esi'].some((k) => fieldName.toLowerCase().includes(k));

    if (auth.tenantId) {
      const { dispatchNotification } = await import('@/lib/notification-center');
      const entity = { type: 'employee_update_request', id: updateRequest.id, link: '/employees/update-requests' };
      const submittedAt = new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

      // Notify the tier-1 approver — actionable (email + in-app)
      const firstStep = await (db as any).employeeUpdateApprovalStep.findFirst({
        where: { updateRequestId: updateRequest.id, tier: 1 },
      });
      if (firstStep?.approverUserId) {
        await dispatchNotification({
          tenantId: auth.tenantId,
          module: 'core_hr',
          eventKey: 'core_hr.profile.update_requested',
          recipients: [{ userId: firstStep.approverUserId }],
          vars: {
            Employee_Name: employeeName,
            Field_Name: fieldConfig.label || fieldName,
            New_Value: cleanNewValue,
            Critical: critical ? ' This is a PAYROLL-CRITICAL change.' : '',
          },
          entity,
          origin: opts.origin || undefined,
        });
      }

      // Task 88 (spec Workflow 1): submission confirmation to the requesting
      // employee — in-app + email. Their details stay unchanged until approval.
      await dispatchNotification({
        tenantId: auth.tenantId,
        module: 'core_hr',
        eventKey: 'core_hr.profile.update_submitted',
        recipients: [{ userId: auth.userId }],
        vars: {
          Employee_Name: employeeName,
          Field_Name: fieldConfig.label || fieldName,
          New_Value: cleanNewValue,
          Requested_At: submittedAt,
        },
        entity,
        origin: opts.origin || undefined,
      });
    }
  } catch (e) {
    console.warn('[employee-update-request] notification failed (non-fatal):', (e as Error).message);
  }

  return { ok: true, applied: false, request: updateRequest, message: 'Update request submitted for approval' };
}

/* ═══════════════════════════════════════════════════════════════════════════
 * BUG_409 — Profile-photo change requests.
 *
 * The New Request form (ESS Update Requests → "Profile Photo") uploads a
 * JPG/PNG (≤ 5 MB, compressed client-side) and posts it as the request's
 * newValue. Submission mirrors the My Profile header widget: the photo is
 * parked in Employee.avatarPending (so the HR Photos queue shows it next to
 * the current photo) and a pending EmployeeUpdateRequest row stores the OLD
 * photo URL and the NEW image so the request detail can render both
 * thumbnails. HR/Admin approve or reject from either the Update Requests
 * queue (PATCH /api/employees/update-requests/[id]) or the Photos tab
 * (/api/employees/avatar-approvals).
 * ═══════════════════════════════════════════════════════════════════════════ */

type PhotoRequestRow = { id?: string; oldValue?: string | null; newValue?: string } | null;

/** Live + pending photo state of an employee (avatarPending is a runtime column → raw SQL). */
async function readEmployeePhotoState(db: Record<string, unknown>, employeeId: string): Promise<{ currentAvatar: string; pendingAvatar: string } | null> {
  try {
    await ensureEmployeeWriteColumns(db as unknown as PrismaClient);
    const rows = (await rawDb(db).$queryRawUnsafe(
      `SELECT "avatar", "avatarPending" FROM "Employee" WHERE "id" = $1 LIMIT 1`,
      employeeId,
    )) as Array<{ avatar?: string | null; avatarPending?: string | null }>;
    const row = rows?.[0];
    if (!row) return null;
    return { currentAvatar: asStoredString(row.avatar), pendingAvatar: asStoredString(row.avatarPending) };
  } catch {
    return null;
  }
}

/** Cancel any older pending photo request for the employee (one at a time, like the header-widget flow). */
async function cancelPendingPhotoRequests(db: Record<string, unknown>, employeeId: string): Promise<void> {
  try {
    await rawDb(db).$executeRawUnsafe(
      `UPDATE "EmployeeUpdateRequest" SET "status" = 'cancelled', "updatedAt" = NOW()
       WHERE "employeeId" = $1 AND "fieldName" = $2 AND "status" = 'pending'`,
      employeeId,
      PROFILE_PHOTO_FIELD,
    );
  } catch { /* non-fatal */ }
}

/** Bell + email every active HR/Admin so the photo lands in the Photos queue immediately. */
async function notifyPhotoSubmitted(
  db: Record<string, unknown>,
  opts: { auth: RequesterAuth; employeeId: string; employeeName: string; origin?: string | null },
): Promise<void> {
  if (!opts.auth.tenantId) return;
  try {
    const { dispatchNotification } = await import('@/lib/notification-center');
    const admins = (await rawDb(db).$queryRawUnsafe(
      `SELECT "id" FROM "User" WHERE role IN ('super_admin','tenant_admin','ceo','admin','hr_admin','company_hr_admin') AND status = 'active' AND id <> $1 LIMIT 100`,
      opts.auth.userId,
    )) as Array<{ id: string }>;
    if (!admins.length) return;
    await dispatchNotification({
      tenantId: opts.auth.tenantId,
      module: 'core_hr',
      eventKey: 'core_hr.profile.photo_submitted',
      recipients: admins.map((a) => ({ userId: String(a.id) })),
      vars: {
        Employee_Name: opts.employeeName,
        Submitted_At: new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }),
        Review_Link: '/employees/update-requests?tab=photos',
      },
      entity: { type: 'employee_profile', id: opts.employeeId, link: '/employees/update-requests?tab=photos' },
      origin: opts.origin || undefined,
    });
  } catch (e) {
    console.warn('[employee-update-request] photo_submitted alert failed (non-fatal):', (e as Error).message);
  }
}

/**
 * Submit a profile-photo change request: validate the image, park it in
 * avatarPending, create the pending request row (old photo URL → new image).
 */
export async function submitProfilePhotoChange(
  db: Record<string, unknown>,
  opts: {
    auth: RequesterAuth;
    employeeId: string;
    newValue: string;
    reason?: string;
    origin?: string | null;
    req?: Request;
    documentId?: string | null;
  },
): Promise<FieldChangeResult> {
  const { auth, employeeId } = opts;
  const nextPhoto = String(opts.newValue || '');
  const avatarError = profilePhotoPayloadError(nextPhoto);
  if (avatarError) return { ok: false, status: 400, error: avatarError, applied: false };

  const emp = await engineDb(db).employee.findUnique({ where: { id: employeeId }, select: { id: true, firstName: true, lastName: true } });
  if (!emp) return { ok: false, status: 404, error: 'Employee not found', applied: false };

  const photo = await readEmployeePhotoState(db, employeeId);
  const currentAvatar = photo?.currentAvatar || '';
  if (nextPhoto === currentAvatar) {
    return { ok: false, status: 400, error: 'The new photo is the same as the current photo.', applied: false };
  }
  if (nextPhoto === photo?.pendingAvatar) {
    return { ok: false, status: 409, error: 'This photo is already waiting for HR approval.', applied: false };
  }

  // Park the photo — the same write the My Profile header widget performs.
  try {
    await rawDb(db).$executeRawUnsafe(
      `UPDATE "Employee" SET "avatarPending" = $1, "avatarPendingAt" = NOW(), "updatedAt" = NOW() WHERE "id" = $2`,
      nextPhoto, employeeId,
    );
  } catch (e) {
    console.error('[employee-update-request] photo park failed:', (e as Error).message);
    return { ok: false, status: 500, error: 'Could not store the new photo', applied: false };
  }

  await cancelPendingPhotoRequests(db, employeeId);

  const cleanReason = sanitizeMultiLineText(opts.reason || 'Profile photo update requested', 500) || 'Profile photo update requested';
  let request: PhotoRequestRow = null;
  try {
    request = await engineDb(db).employeeUpdateRequest.create({
      data: {
        employeeId,
        fieldName: PROFILE_PHOTO_FIELD,
        fieldLabel: 'Profile Photo',
        category: PROFILE_PHOTO_CATEGORY,
        oldValue: currentAvatar || null,
        newValue: nextPhoto,
        reason: cleanReason,
        status: 'pending',
        currentTier: 0,
        requestedById: auth.userId,
        documentId: opts.documentId || null,
      },
    });
  } catch (e) {
    console.error('[employee-update-request] photo request row failed:', (e as Error).message);
    return { ok: false, status: 500, error: 'Could not create the photo request', applied: false };
  }

  const employeeName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || 'An employee';
  await notifyPhotoSubmitted(db, { auth, employeeId, employeeName, origin: opts.origin || null });

  return { ok: true, applied: false, request: request ?? undefined, message: 'Profile photo submitted for HR approval' };
}

/** Drop the parked photo when its request is rejected or withdrawn (the live photo is untouched). */
export async function clearPendingProfilePhoto(db: Record<string, unknown>, employeeId: string): Promise<void> {
  try {
    await rawDb(db).$executeRawUnsafe(
      `UPDATE "Employee" SET "avatarPending" = NULL, "avatarPendingAt" = NULL, "updatedAt" = NOW() WHERE "id" = $1`,
      employeeId,
    );
  } catch { /* non-fatal */ }
}

/**
 * Apply an APPROVED profile-photo request: the request's own image (data URL)
 * wins, otherwise the parked avatarPending is promoted. Keeps User.avatar and
 * the /api/auth/me cache in sync and tells open chat sessions about the new
 * picture — the same post-approval steps as /api/employees/avatar-approvals.
 * Returns the photo that is now live (or null when none could be applied).
 */
export async function applyApprovedProfilePhoto(
  db: Record<string, unknown>,
  employeeId: string,
  requestedValue: string | null | undefined,
): Promise<string | null> {
  const requested = typeof requestedValue === 'string' ? requestedValue : '';
  const inlineImage = isImageValue(requested) ? requested : null;
  const applied = (await rawDb(db).$executeRawUnsafe(
    `UPDATE "Employee"
        SET "avatar" = COALESCE($1, "avatarPending", "avatar"),
            "avatarPending" = NULL, "avatarPendingAt" = NULL, "updatedAt" = NOW()
      WHERE "id" = $2`,
    inlineImage, employeeId,
  )) ?? 0;
  if (!applied) return null;

  let liveAvatar: string | null = null;
  let userId: string | null = null;
  try {
    const emp = await engineDb(db).employee.findUnique({ where: { id: employeeId }, select: { avatar: true, userId: true } });
    liveAvatar = emp?.avatar ? String(emp.avatar) : null;
    userId = emp?.userId ? String(emp.userId) : null;
  } catch { /* best-effort */ }

  if (userId) {
    try { await engineDb(db).user.update({ where: { id: userId }, data: { avatar: liveAvatar } }); } catch { /* non-fatal */ }
    try { invalidateMeCacheForUser(userId); } catch { /* non-fatal */ }
  }
  try { broadcastAvatarUpdate(employeeId, liveAvatar || ''); } catch { /* non-fatal */ }
  return liveAvatar;
}

/* ═══════════════════════════════════════════════════════════════════════════
 * Task 158 — Profile SECTION edit requests (Experience / Achievements /
 * Documents / Verification / Health).
 *
 * Employees submit a whole-section payload from My Profile; every submission
 * routes to the tenant's profile-change approval chain (HR/Admin) and only
 * updates the official record once the final tier approves. Section requests
 * reuse the EmployeeUpdateRequest row (fieldName = section key, newValue =
 * JSON payload) so the existing My Approvals inbox, audit trail and
 * notification events keep working unchanged.
 *
 * The loose `Record<string, any>` DB handle matches the file's existing
 * call-signature style above (no-explicit-any is scoped to this block).
 * ═══════════════════════════════════════════════════════════════════════════ */
/* eslint-disable @typescript-eslint/no-explicit-any */

export const PROFILE_SECTION_REQUESTS = {
  experience:   { label: 'Experience',   category: 'profile_section' },
  achievements: { label: 'Achievements', category: 'profile_section' },
  documents:    { label: 'Documents',    category: 'profile_section' },
  verification: { label: 'Verification', category: 'profile_section' },
  health:       { label: 'Health',       category: 'profile_section' },
  // BUG_386 — Family & Dependents was missing from Update Requests.
  family:       { label: 'Family & Dependents', category: 'profile_section' },
} as const;

export type ProfileSectionKey = keyof typeof PROFILE_SECTION_REQUESTS;

/** Yes/no toggle fields in the Health section (stored as 'yes'/'no' TEXT). */
const HEALTH_YES_NO_FIELDS = ['hasChronicIllness', 'hasAllergies', 'hasDisability', 'isOnMedication', 'hasHadSurgery'] as const;

/** Whitelisted health column names (guards the raw UPDATE identifier list). */
const HEALTH_COLUMN_RE = /^(bloodGroup|emergencyMedicalCondition|hasChronicIllness|chronicIllnessDetails|hasAllergies|allergyDetails|hasDisability|disabilityDetails|isOnMedication|medicationDetails|hasHadSurgery|surgeryDetails|primaryPhysicianName|primaryPhysicianPhone|healthInsuranceProvider|healthInsurancePolicyNo)$/;
/** Free-text / enum Health fields an employee may request changes to. */
const HEALTH_TEXT_FIELDS = [
  'bloodGroup', 'emergencyMedicalCondition',
  'chronicIllnessDetails', 'allergyDetails', 'disabilityDetails', 'medicationDetails', 'surgeryDetails',
  'primaryPhysicianName', 'primaryPhysicianPhone', 'healthInsuranceProvider', 'healthInsurancePolicyNo',
] as const;

/** Verification submission fields (merged into the kycVerification JSON block). */
const VERIFICATION_FIELDS = ['fullName', 'idType', 'idNumber', 'address', 'note'] as const;

const ID_TYPES = new Set(['aadhaar', 'pan', 'passport', 'voter_id', 'driving_license', 'other']);

function asTrimmedString(value: unknown, max = 500): string {
  if (value === null || value === undefined) return '';
  return String(value).trim().slice(0, max);
}

function coerceYesNo(value: unknown): 'yes' | 'no' | null {
  const s = asTrimmedString(value, 10).toLowerCase();
  return s === 'yes' || s === 'true' || s === '1' ? 'yes'
    : s === 'no' || s === 'false' || s === '0' ? 'no'
    : null;
}

function coerceDate(value: unknown): Date | null {
  const s = asTrimmedString(value, 40);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Validate + normalise a section payload coming from the client. */
export function sanitizeSectionPayload(
  section: ProfileSectionKey,
  raw: unknown,
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `${PROFILE_SECTION_REQUESTS[section].label} payload must be an object` };
  }
  const input = raw as Record<string, unknown>;

  if (section === 'experience' || section === 'achievements' || section === 'documents') {
    const list = input.entries;
    if (!Array.isArray(list)) return { ok: false, error: 'entries array is required' };
    if (list.length > 30) return { ok: false, error: 'A section request can include at most 30 entries' };
    const entries: Record<string, unknown>[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') return { ok: false, error: 'Each entry must be an object' };
      const e = item as Record<string, unknown>;
      if (section === 'experience') {
        const company = asTrimmedString(e.company, 120);
        const designation = asTrimmedString(e.designation, 120);
        if (!company || !designation) return { ok: false, error: 'Every experience entry needs a company and designation' };
        const startDate = coerceDate(e.startDate);
        if (!startDate) return { ok: false, error: `Experience entry "${company}" needs a valid start date` };
        const isCurrent = e.isCurrent === true || e.isCurrent === 'true';
        const endDate = isCurrent ? null : coerceDate(e.endDate);
        if (!endDate && !isCurrent) return { ok: false, error: `Experience entry "${company}" needs an end date (or mark it as current)` };
        entries.push({
          company,
          designation,
          startDate: startDate.toISOString(),
          endDate: endDate ? endDate.toISOString() : null,
          isCurrent,
          description: asTrimmedString(e.description, 1000),
        });
      } else if (section === 'achievements') {
        const title = asTrimmedString(e.title, 160);
        if (!title) return { ok: false, error: 'Every achievement entry needs a title' };
        const category = asTrimmedString(e.category, 40) || 'previous_company';
        entries.push({
          title,
          category,
          issuer: asTrimmedString(e.issuer, 120),
          achievedOn: coerceDate(e.achievedOn)?.toISOString() || null,
          description: asTrimmedString(e.description, 1000),
        });
      } else {
        // documents — metadata edits/creates only; rows NOT in the list stay
        // untouched so no file can ever be lost through self-service.
        const name = asTrimmedString(e.name, 160);
        if (!name) return { ok: false, error: 'Every document entry needs a name' };
        const type = asTrimmedString(e.type, 40) || 'other';
        entries.push({
          existingId: asTrimmedString(e.existingId, 40) || null,
          name,
          type,
          category: asTrimmedString(e.category, 40) || 'other',
          description: asTrimmedString(e.description, 500),
          expiryDate: coerceDate(e.expiryDate)?.toISOString() || null,
        });
      }
    }
    // BUG_386 — optional education qualification rows submitted alongside the
    // experience entries (multiple entries supported).
    if (section === 'experience' && Array.isArray((input as Record<string, unknown>).educationEntries)) {
      const eduRaw = (input as Record<string, unknown>).educationEntries as unknown[];
      if (eduRaw.length > 30) return { ok: false, error: 'A section request can include at most 30 entries' };
      const eduEntries: Record<string, unknown>[] = [];
      for (const q of eduRaw) {
        if (!q || typeof q !== 'object') return { ok: false, error: 'Each education entry must be an object' };
        const degree = asTrimmedString((q as Record<string, unknown>).degree, 160);
        if (!degree) return { ok: false, error: 'Every education entry needs a degree / course' };
        eduEntries.push({
          degree,
          institute: asTrimmedString((q as Record<string, unknown>).institute, 160),
          university: asTrimmedString((q as Record<string, unknown>).university, 160),
          // BUG_560 — Specialization (onboarding education row key `subject`)
          subject: asTrimmedString((q as Record<string, unknown>).subject, 160),
          passMonth: asTrimmedString((q as Record<string, unknown>).passMonth, 20),
          passYear: asTrimmedString((q as Record<string, unknown>).passYear, 8),
          percentage: asTrimmedString((q as Record<string, unknown>).percentage, 20),
          division: asTrimmedString((q as Record<string, unknown>).division, 40),
        });
      }
      return { ok: true, payload: { entries, educationEntries: eduEntries } };
    }
    return { ok: true, payload: { entries } };
  }

  if (section === 'verification') {
    const payload: Record<string, unknown> = {};
    for (const key of VERIFICATION_FIELDS) {
      const value = asTrimmedString(input[key], key === 'note' || key === 'address' ? 500 : 120);
      if (value) payload[key] = value;
    }
    if (!payload.fullName) return { ok: false, error: 'Full name (as on the ID) is required' };
    if (!payload.idType) return { ok: false, error: 'ID type is required' };
    else if (!ID_TYPES.has(String(payload.idType))) return { ok: false, error: 'ID type must be one of: aadhaar, pan, passport, voter_id, driving_license, other' };
    if (!payload.idNumber) return { ok: false, error: 'ID number is required' };
    return { ok: true, payload };
  }

  if (section === 'family') {
    const list = input.entries;
    if (!Array.isArray(list)) return { ok: false, error: 'entries array is required' };
    if (list.length > 20) return { ok: false, error: 'A family request can include at most 20 dependants' };
    const entries: Record<string, unknown>[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') return { ok: false, error: 'Each dependant must be an object' };
      const e = item as Record<string, unknown>;
      const name = asTrimmedString(e.name, 120);
      if (!name) return { ok: false, error: 'Every dependant needs a name' };
      const relation = asTrimmedString(e.relation, 60);
      if (!relation) return { ok: false, error: `Dependant "${name}" needs a relationship` };
      entries.push({
        name,
        relation,
        gender: asTrimmedString(e.gender, 20),
        occupation: asTrimmedString(e.occupation, 120),
        dob: coerceDate(e.dob)?.toISOString() || null,
        illness: asTrimmedString(e.illness, 300),
      });
    }
    return { ok: true, payload: { entries } };
  }

  // health
  const payload: Record<string, unknown> = {};
  for (const key of HEALTH_YES_NO_FIELDS) {
    const v = coerceYesNo(input[key]);
    if (v) payload[key] = v;
  }
  for (const key of HEALTH_TEXT_FIELDS) {
    const v = asTrimmedString(input[key], 500);
    if (v) payload[key] = v;
  }
  if (!Object.keys(payload).length) {
    return { ok: false, error: 'No health fields were changed — nothing to submit' };
  }
  return { ok: true, payload };
}

/** Current section state snapshot (stored as the request's oldValue). */
export async function snapshotProfileSection(
  db: Record<string, any>,
  employeeId: string,
  section: ProfileSectionKey,
): Promise<string> {
  try {
    if (section === 'experience') {
      const rows = await db.experience.findMany({ where: { employeeId }, orderBy: { startDate: 'desc' } });
      return JSON.stringify({ entries: rows });
    }
    if (section === 'family') {
      const row = await (db as any).employeeProfileSection.findFirst({ where: { employeeId, sectionKey: 'family' } });
      let dependents: unknown = [];
      try { dependents = row?.data ? JSON.parse(row.data).dependents ?? [] : []; } catch { dependents = []; }
      return JSON.stringify({ entries: dependents });
    }
    if (section === 'achievements') {
      const rows = await db.employeeAchievement.findMany({ where: { employeeId }, orderBy: { createdAt: 'desc' } });
      return JSON.stringify({ entries: rows });
    }
    if (section === 'documents') {
      const rows = await db.document.findMany({ where: { employeeId }, orderBy: { uploadedAt: 'desc' } });
      return JSON.stringify({ entries: rows.map((r: Record<string, unknown>) => ({ ...r })) });
    }
    if (section === 'verification') {
      const emp = await db.employee.findUnique({ where: { id: employeeId }, select: { kycVerification: true } });
      return JSON.stringify({ current: emp?.kycVerification ? JSON.parse(emp.kycVerification) : null });
    }
    // health
    const fields = [...HEALTH_YES_NO_FIELDS, ...HEALTH_TEXT_FIELDS];
    const emp = await db.employee.findUnique({
      where: { id: employeeId },
      select: fields.reduce((acc, f) => ({ ...acc, [f]: true }), {} as Record<string, boolean>),
    });
    return JSON.stringify({ current: emp || {} });
  } catch {
    return JSON.stringify({ current: null });
  }
}

/**
 * Submit a section change — always pending approval (the employee's official
 * record is NEVER touched at submission time). Mirrors the HIGH-risk field
 * flow: duplicate pending check → workflow tiers → approval steps →
 * tier-1 + employee notifications.
 */
export async function submitProfileSectionChange(
  db: Record<string, any>,
  opts: {
    auth: RequesterAuth;
    employeeId: string;
    section: ProfileSectionKey;
    payloadText: string;
    reason?: string;
    origin?: string | null;
    req?: Request;
  },
): Promise<FieldChangeResult> {
  const { auth, employeeId, section } = opts;
  const meta = PROFILE_SECTION_REQUESTS[section];

  let parsed: unknown;
  try { parsed = JSON.parse(opts.payloadText); } catch {
    return { ok: false, status: 400, error: `${meta.label} payload must be valid JSON`, applied: false };
  }
  const clean = sanitizeSectionPayload(section, parsed);
  if (!clean.ok) return { ok: false, status: 400, error: clean.error, applied: false };

  const emp = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, firstName: true, lastName: true } });
  if (!emp) return { ok: false, status: 404, error: 'Employee not found', applied: false };

  // One pending section request at a time keeps the approval inbox clean.
  const existingPending = await (db as any).employeeUpdateRequest.findFirst({
    where: { employeeId, fieldName: section, status: 'pending' },
    orderBy: { requestedAt: 'desc' },
  }).catch(() => null);
  if (existingPending) {
    const submittedOn = existingPending.requestedAt
      ? new Date(existingPending.requestedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
      : 'recently';
    return {
      ok: false, status: 409, applied: false,
      error: `A ${meta.label} edit is already pending approval (submitted ${submittedOn}). Your details remain unchanged until it is approved — you can cancel it from Update Requests and submit a new one.`,
    };
  }

  const oldValue = await snapshotProfileSection(db, employeeId, section);
  const cleanReason = sanitizeMultiLineText(opts.reason, 500);
  const cleanNewValue = JSON.stringify(clean.payload);

  // Task 158 — the REAL request is required: ensureWorkflowConfig resolves the
  // tenant via getAuthInfo(req) (Bearer token), so a synthetic request would
  // report "workflow not configured" even when the tenant has a config row.
  const wfConfig = await ensureWorkflowConfig(db, opts.req || new Request('http://local/'), 'update_profile');
  if (!wfConfig?.tiers?.length) {
    return { ok: false, status: 409, error: 'Employee profile workflow is not configured for this tenant', applied: false };
  }
  const tiers: WorkflowTier[] = wfConfig.tiers;
  const configSnapshot = JSON.stringify({
    fieldSensitivity: { sensitivity: 'high', category: meta.category, label: `${meta.label} (section edit)` },
    workflowConfigId: wfConfig?.id || null,
    tiers,
  });

  const updateRequest = await db.employeeUpdateRequest.create({
    data: {
      employeeId, fieldName: section, fieldLabel: `${meta.label} (section edit)`, category: meta.category,
      oldValue, newValue: cleanNewValue, reason: cleanReason,
      status: 'pending', currentTier: 1,
      configSnapshot,
      requestedById: auth.userId,
      documentId: null,
    },
  });

  for (let i = 0; i < tiers.length; i += 1) {
    const step = tiers[i];
    let approverUserId: string | null = null;
    try {
      const resolved = await resolveTierApprovers(db, step, employeeId);
      // BUG_443/444 — never assign the requester as an approver of their own request
      // QA cycle B — a role-based tier is assigned to a user holding that role first
      approverUserId = pickTierApproverUserId(resolved.userIds, step.approverType, await userRolesById(db, resolved.userIds), auth.userId);
    } catch { approverUserId = null; }
    if (!approverUserId && step.approverType === 'reporting_manager') {
      try {
        const mgr = await db.employee.findUnique({ where: { id: employeeId }, select: { reportingManagerId: true } });
        if (mgr?.reportingManagerId) {
          const mgrUser = await db.employee.findUnique({ where: { id: mgr.reportingManagerId }, select: { userId: true } });
          approverUserId = mgrUser?.userId && mgrUser.userId !== auth.userId ? mgrUser.userId : null;
        }
      } catch { approverUserId = null; }
    }
    if (!approverUserId) approverUserId = await fallbackApproverUserId(db, auth.userId);
    await (db as any).employeeUpdateApprovalStep.create({
      data: {
        updateRequestId: updateRequest.id,
        tier: i + 1,
        approverType: step.approverType,
        approverName: step.approverName || step.approverType,
        approverUserId,
        status: 'pending',
      },
    });
  }

  // Notifications — tier-1 approver (actionable) + submitting employee (receipt).
  try {
    const employeeName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || 'An employee';
    if (auth.tenantId) {
      const { dispatchNotification } = await import('@/lib/notification-center');
      const entity = { type: 'employee_update_request', id: updateRequest.id, link: '/employees/update-requests' };
      const firstStep = await (db as any).employeeUpdateApprovalStep.findFirst({
        where: { updateRequestId: updateRequest.id, tier: 1 },
      });
      if (firstStep?.approverUserId) {
        await dispatchNotification({
          tenantId: auth.tenantId,
          module: 'core_hr',
          eventKey: 'core_hr.profile.update_requested',
          recipients: [{ userId: firstStep.approverUserId }],
          vars: {
            Employee_Name: employeeName,
            Field_Name: `${meta.label} (section edit)`,
            New_Value: `${meta.label} details submitted for review`,
            Critical: '',
          },
          entity,
          origin: opts.origin || undefined,
        });
      }
      await dispatchNotification({
        tenantId: auth.tenantId,
        module: 'core_hr',
        eventKey: 'core_hr.profile.update_submitted',
        recipients: [{ userId: auth.userId }],
        vars: {
          Employee_Name: employeeName,
          Field_Name: `${meta.label} (section edit)`,
          New_Value: `${meta.label} details submitted for review`,
          Requested_At: new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }),
        },
        entity,
        origin: opts.origin || undefined,
      });
    }
  } catch (e) {
    console.warn('[employee-update-request] section notification failed (non-fatal):', (e as Error).message);
  }

  return { ok: true, applied: false, request: updateRequest, message: `${meta.label} edit submitted for HR approval` };
}

/**
 * Apply an APPROVED section request to the official record. Called from the
 * approve route when the last tier signs off. Returns the count of entries
 * written (or fields, for health/verification).
 */
export async function applyProfileSectionChange(
  db: Record<string, any>,
  employeeId: string,
  section: ProfileSectionKey,
  payloadJson: string,
): Promise<{ applied: number }> {
  const parsed: unknown = JSON.parse(payloadJson); // request rows always store valid JSON
  const clean = sanitizeSectionPayload(section, parsed);
  if (!clean.ok) throw new Error(clean.error);
  const payload = clean.payload;

  if (section === 'experience') {
    const entries = payload.entries as Array<Record<string, unknown>>;
    const statements: Array<Promise<unknown>> = [];
    if (entries.length) {
      statements.push(
        db.experience.deleteMany({ where: { employeeId } }),
        db.experience.createMany({
          data: entries.map((e) => ({
            employeeId,
            company: String(e.company),
            designation: String(e.designation),
            startDate: new Date(String(e.startDate)),
            endDate: e.endDate ? new Date(String(e.endDate)) : null,
            isCurrent: Boolean(e.isCurrent),
            description: (e.description as string) || null,
          })),
        }),
      );
    }
    // BUG_386 — education qualifications are stored on the onboarding
    // 'experience' section row (no dedicated table), so merge them there.
    // BUG_560 — …AND in the Qualification table: the onboarding sync (BUG_467)
    // and GET /api/my-profile read the live rows first ("live rows win"), so an
    // approved request that only touched the JSON never reached My Profile.
    // Specialization (onboarding key `subject`) lands on Qualification.certificate.
    const eduEntries = payload.educationEntries as Array<Record<string, unknown>> | undefined;
    if (Array.isArray(eduEntries)) {
      const qualRows = eduEntries
        .map((q) => {
          const year = Number(String(q.passYear ?? '').trim());
          const pct = Number(String(q.percentage ?? '').trim());
          return {
            employeeId,
            degree: String(q.degree),
            institution: String(q.institute || q.university || ''),
            year: Number.isInteger(year) && year > 0 ? year : null,
            percentage: q.percentage !== undefined && q.percentage !== null && q.percentage !== '' && !Number.isNaN(pct) ? pct : null,
            certificate: (q.subject as string) || null,
          };
        })
        .filter((q) => q.year !== null)
        .map((q) => ({ ...q, year: q.year as number }));
      if (qualRows.length) {
        statements.push(
          db.qualification.deleteMany({ where: { employeeId } }),
          db.qualification.createMany({ data: qualRows }),
        );
      }
    }
    if (statements.length) await db.$transaction(statements);
    if (Array.isArray(eduEntries)) {
      const row = await (db as any).employeeProfileSection.findFirst({ where: { employeeId, sectionKey: 'experience' } });
      let current: Record<string, unknown> = {};
      try { current = row?.data ? JSON.parse(row.data) : {}; } catch { current = {}; }
      const merged = { ...current, education: eduEntries };
      if (row) {
        await (db as any).employeeProfileSection.update({
          where: { id: row.id },
          data: { data: JSON.stringify(merged), previousData: row.data || null, submissionVersion: { increment: 1 }, resubmittedAt: new Date() },
        });
      } else {
        await (db as any).employeeProfileSection.create({
          data: {
            employeeId,
            sectionKey: 'experience',
            sectionName: 'Experience',
            status: 'resubmitted',
            data: JSON.stringify(merged),
            submissionVersion: 1,
          },
        });
      }
    }
    return { applied: (payload.entries as Array<Record<string, unknown>>).length || (eduEntries?.length || 0) };
  }

  if (section === 'achievements') {
    const entries = payload.entries as Array<Record<string, unknown>>;
    await db.$transaction([
      db.employeeAchievement.deleteMany({ where: { employeeId } }),
      db.employeeAchievement.createMany({
        data: entries.map((e) => ({
          employeeId,
          title: String(e.title),
          category: String(e.category || 'previous_company'),
          issuer: (e.issuer as string) || null,
          achievedOn: e.achievedOn ? new Date(String(e.achievedOn)) : null,
          description: (e.description as string) || null,
        })),
      }),
    ]);
    return { applied: entries.length };
  }

  if (section === 'documents') {
    // Non-destructive: existing rows referenced in the payload are UPDATED,
    // new rows are CREATED, and rows the employee did not mention are left
    // untouched — files can never be lost through self-service.
    const entries = payload.entries as Array<Record<string, unknown>>;
    let applied = 0;
    for (const e of entries) {
      const data = {
        name: String(e.name),
        type: String(e.type || 'other'),
        category: String(e.category || 'other'),
        description: (e.description as string) || null,
        expiryDate: e.expiryDate ? new Date(String(e.expiryDate)) : null,
      };
      if (e.existingId) {
        const owned = await db.document.findFirst({ where: { id: String(e.existingId), employeeId }, select: { id: true } });
        if (owned) {
          await db.document.update({ where: { id: owned.id }, data });
          applied += 1;
        }
      } else {
        await db.document.create({ data: { employeeId, ...data, status: 'active' } });
        applied += 1;
      }
    }
    return { applied };
  }

  if (section === 'family') {
    // BUG_386 — replace the onboarding 'family' section's dependents list.
    // The EmployeeProfileSection row is the onboarding source of truth that
    // My Profile renders, so both stay in sync after HR approves.
    const entries = payload.entries as Array<Record<string, unknown>>;
    const row = await (db as any).employeeProfileSection.findFirst({ where: { employeeId, sectionKey: 'family' } });
    let current: Record<string, unknown> = {};
    try { current = row?.data ? JSON.parse(row.data) : {}; } catch { current = {}; }
    const merged = { ...current, dependents: entries };
    if (row) {
      await (db as any).employeeProfileSection.update({
        where: { id: row.id },
        data: {
          data: JSON.stringify(merged),
          previousData: row.data || null,
          submissionVersion: { increment: 1 },
          resubmittedAt: new Date(),
        },
      });
    } else {
      await (db as any).employeeProfileSection.create({
        data: {
          employeeId,
          sectionKey: 'family',
          sectionName: 'Family',
          status: 'resubmitted',
          data: JSON.stringify(merged),
          submissionVersion: 1,
        },
      });
    }
    return { applied: entries.length };
  }

  if (section === 'verification') {
    const emp = await db.employee.findUnique({ where: { id: employeeId }, select: { kycVerification: true } });
    let current: Record<string, unknown> = {};
    try { current = emp?.kycVerification ? JSON.parse(emp.kycVerification) : {}; } catch { current = {}; }
    const merged = {
      ...current,
      ...payload,
      status: 'pending',
      submittedBy: 'employee',
      submittedAt: new Date().toISOString(),
    };
    await db.employee.update({ where: { id: employeeId }, data: { kycVerification: JSON.stringify(merged) } });
    return { applied: Object.keys(payload).length };
  }

  // health — only the whitelisted keys the employee actually submitted.
  // Task 158: these fields are runtime-added TEXT columns that are NOT in the
  // generated Prisma schema — the app reads/writes them via raw SQL
  // (loadEmployeeProfileExtras / saveEmployeeProfileExtras). Ensure the
  // columns exist, then UPDATE through the same raw pattern.
  const { ensureEmployeeProfileColumns } = await import('@/lib/employee-profile-columns');
  await ensureEmployeeProfileColumns(db as unknown as Parameters<typeof ensureEmployeeProfileColumns>[0]);
  const data: Record<string, unknown> = { ...payload };
  const keys = Object.keys(data).filter((k) => HEALTH_COLUMN_RE.test(k));
  if (keys.length) {
    const sets = keys.map((k, i) => `"${k}" = $${i + 2}`).join(', ');
    const params: unknown[] = [employeeId, ...keys.map((k) => String(data[k] ?? null))];
    await db.$queryRawUnsafe(`UPDATE "Employee" SET ${sets}, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = $1`, ...params);
  }
  return { applied: keys.length };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
