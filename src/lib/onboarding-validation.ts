/* eslint-disable @typescript-eslint/no-explicit-any -- section payloads are free-form wizard JSON by design */

/**
 * Onboarding wizard validation + field write-back mapping (BUG_366 / BUG_378).
 *
 * Single source of truth shared by:
 *   • the client wizard (/onboarding-portal) — inline "This field is required"
 *     errors on Save & Continue
 *   • the server sections API (/api/employees/onboarding-portal/sections) —
 *     mirrored validation so submitted sections always carry complete data
 *
 * BUG_356: Father/Husband Name, Mother Name, No. of Children are OPTIONAL.
 * The removed fields (Domicile of Gujarat, Driving Licence, UPI ID, Height /
 * Weight, Nominees, Statutory) are never required and never written back.
 *
 * BUG_459/460/429 — the Documents step has mandatory upload slots (DOCUMENT_SLOTS
 * below). The validator receives the joiner's LIVE document rows through the
 * context argument, so client and server check exactly the same thing.
 *
 * BUG_461/468 — the wizard loads a LIGHT document summary (no file bytes) from
 * /api/employees/onboarding-portal/documents; those rows carry `hasFile`
 * instead of the data-URL `fileUrl`, and the slot rule below accepts either.
 */

// ─── Validation context ────────────────────────────────────────────────────
export type DocumentRowLike = {
  category?: string | null;
  type?: string | null;
  status?: string | null;
  fileUrl?: string | null;
  /** Summary-list rows (BUG_461): true when the Document has a stored file. */
  hasFile?: boolean;
};

export interface SectionValidationContext {
  /**
   * Live Document rows of the employee (category / type / status / fileUrl).
   * `undefined` means the caller could not load them — the documents step is
   * then skipped instead of reporting a misleading "missing" list.
   */
  documents?: DocumentRowLike[];
  /** Joiner has previous employment (Experience rows or a filled employer) → relieving letter + payslips mandatory. */
  experienced?: boolean;
  /** Bank step answered "No" to "Salary account created?" → a cancelled cheque cannot exist yet. */
  salaryAccountNotCreated?: boolean;
  /** Employee date of joining (HR-owned) — BUG_441: DOB must be before it. */
  dateOfJoining?: string | null;
  /**
   * Document Requirements — HR-defined upload slots (Settings > Document
   * Requirements, section 'document_requirements'). `null` / `undefined` → the
   * built-in DOCUMENT_SLOTS list applies.
   */
  configured?: DocumentRequirement[] | null;
}

// ─── Documents step — upload slots (BUG_459/460/429) ──────────────────────

/** HRMS_BUG_294 — identity document types offered by the identity slot's selector (Document.type values). */
export const IDENTITY_DOCUMENT_TYPES: Array<{ value: string; label: string }> = [
  { value: 'aadhaar', label: 'Aadhaar' },
  { value: 'pan_card', label: 'PAN' },
  { value: 'passport', label: 'Passport' },
];

/** HRMS_BUG_294 — HR verification status of an uploaded document (Document.status). */
export type HrVerificationStatus = 'pending' | 'verified' | 'needs_correction';

export function hrVerificationStatus(status?: string | null): HrVerificationStatus {
  const s = String(status || '').toLowerCase();
  if (s === 'verified') return 'verified';
  if (s === 'needs_correction') return 'needs_correction';
  return 'pending';
}

export const HR_VERIFICATION_LABELS: Record<HrVerificationStatus, string> = {
  pending: 'Pending HR verification',
  verified: 'Verified by HR',
  needs_correction: 'HR asked for a re-upload',
};

export interface DocumentSlot {
  /** Stable slot key — used for the inline error keys (doc-<key>) and the missing list. */
  key: string;
  /** Document.category as stored by /api/employees/[id]/documents */
  category: string;
  /** Document.type as stored by /api/employees/[id]/documents */
  type: string;
  label: string;
  note: string;
  /** Mandatory for every joiner. */
  required: boolean;
  /** Mandatory only for experienced joiners (previous employment on record). */
  experiencedOnly?: boolean;
  /** Two-sided document — which side this slot represents (Aadhaar front / back). */
  side?: 'front' | 'back';
  /** Only expected once the joiner has a salary account (cancelled cheque). */
  needsSalaryAccount?: boolean;
  /**
   * HRMS_BUG_294 — identity slot with a document-type selector: the joiner
   * picks one of these types before uploading; the chosen `value` is stored
   * as Document.type (every value is valid for the `identification` category).
   */
  identityChoice?: Array<{ value: string; label: string }>;
}

/**
 * Document Requirements — one HR-defined upload slot of Settings > Employee
 * Settings > Document Requirements (settings section `document_requirements`,
 * value `{ slots: DocumentRequirement[] }`).
 *
 * `mandatory` → the portal marks the document with a red * and blocks Save &
 * Continue / the final submit until it is uploaded; optional documents can be
 * skipped. `appliesTo: 'experienced'` narrows a slot to joiners with previous
 * employment. `active: false` hides a built-in slot (custom rows are removed).
 * `effectiveDocumentSlots` turns the list into DocumentSlots for the validator.
 */
export interface DocumentRequirement {
  /** Stable slot key — inline error keys (`doc-<key>`) and the missing list. */
  key: string;
  label: string;
  /** Document.category as stored by /api/employees/[id]/documents */
  category: string;
  /** Document.type as stored by /api/employees/[id]/documents */
  type: string;
  note?: string;
  mandatory: boolean;
  active: boolean;
  appliesTo: 'all' | 'experienced';
  /** true for the shipped slots (deactivated, never deleted); false for HR-added rows. */
  builtin: boolean;
}

/** A slot definition before expansion: two-sided documents declare `sides` and produce one slot per side. */
type DocumentSlotSpec = Omit<DocumentSlot, 'key' | 'side'> & { key?: string; sides?: Array<'front' | 'back'> };

const DOCUMENT_SLOT_SPECS: DocumentSlotSpec[] = [
  { category: 'identification', type: 'pan_card', label: 'PAN card', note: 'Clear photo of both sides', required: true },
  // BUG_460 — Aadhaar is two-sided: one upload slot for the front, one for the back
  // (stored as types aadhaar_front / aadhaar_back).
  { category: 'identification', type: 'aadhaar', label: 'Aadhaar card', note: 'Masked copy accepted', required: true, sides: ['front', 'back'] },
  // HRMS_BUG_294 — identity document with a type selector (Aadhaar / PAN /
  // Passport). Optional: the mandatory PAN + Aadhaar slots above keep their
  // validation; this slot lets the joiner file another identity document and
  // tells HR which one it is. Default type = passport (the only one of the
  // three without a mandatory slot of its own).
  { key: 'identity_document', category: 'identification', type: 'passport', label: 'Identity document', note: 'Aadhaar, PAN or Passport — choose the type, then upload', required: false, identityChoice: IDENTITY_DOCUMENT_TYPES },
  { key: 'cancelled_cheque', category: 'financial', type: 'bank_proof', label: 'Cancelled cheque or passbook first page', note: 'Proof of your salary account', required: true, needsSalaryAccount: true },
  // HRMS_BUG_295 — education documents: 10th and 12th marks cards are
  // mandatory; for 12th / Diploma and the degree ONLY the final-year
  // consolidated marks card is accepted (HRMS_BUG_611 — never individual
  // year-wise or semester-wise marks cards). The rule travels in the slot
  // note, which the Documents step renders right beside the upload picker.
  { key: 'tenth_marks_card', category: 'qualifications', type: 'tenth_marks_card', label: '10th marks card', note: 'Secondary school marks statement', required: true },
  { key: 'twelfth_marks_card', category: 'qualifications', type: 'twelfth_marks_card', label: '12th / Diploma — final-year consolidated marks card', note: 'Final-year consolidated marks card only — year-wise or semester-wise marks cards are not accepted', required: true },
  { key: 'degree_certificate', category: 'qualifications', type: 'education', label: 'Degree — final-year consolidated marks card', note: 'Final-year consolidated marks card only — year-wise or semester-wise marks cards are not accepted', required: true },
  { key: 'photo', category: 'identification', type: 'id_proof', label: 'Passport-size photo', note: 'Recent, white background', required: true },
  { key: 'offer_letter', category: 'onboarding', type: 'contract', label: 'Signed offer letter', note: 'Signed copy of the offer letter', required: true },
  // Document Requirements — experienced-only slots carry required: true: the
  // slot is DEMANDED (mandatory *) for experienced joiners only — the demanded
  // filter below narrows it through experiencedOnly (same behaviour as before,
  // now expressed the way Settings > Document Requirements stores it:
  // mandatory + appliesTo 'experienced').
  { key: 'relieving_letter', category: 'qualifications', type: 'experience', label: 'Relieving letter', note: 'From your most recent employer', required: true, experiencedOnly: true },
  { key: 'payslips', category: 'financial', type: 'payslip', label: 'Payslips', note: 'Last three months salary slips', required: true, experiencedOnly: true },
  { key: 'other', category: 'lifecycle', type: 'other', label: 'Other document', note: 'Anything HR requested', required: false },
  // Document Requirements — Voter ID ships as an optional built-in slot.
  { key: 'voter_id', category: 'identification', type: 'voter_id', label: 'Voter ID', note: 'Election Commission photo identity card', required: false },
];

function expandSlots(specs: DocumentSlotSpec[]): DocumentSlot[] {
  const out: DocumentSlot[] = [];
  for (const spec of specs) {
    const { key, sides, ...rest } = spec;
    if (sides && sides.length) {
      for (const side of sides) {
        const base = key || rest.type;
        out.push({ ...rest, key: `${base}_${side}`, type: `${rest.type}_${side}`, label: `${rest.label} — ${side}`, side });
      }
    } else {
      out.push({ ...rest, key: key || rest.type });
    }
  }
  return out;
}

export const DOCUMENT_SLOTS: DocumentSlot[] = expandSlots(DOCUMENT_SLOT_SPECS);

/** Index of the built-in slots by key — behaviour flags (two-sided, identity selector, salary-account gate) survive a configured list. */
const BUILTIN_SLOT_BY_KEY: Map<string, DocumentSlot> = new Map(DOCUMENT_SLOTS.map((s) => [s.key, s]));

/**
 * Document Requirements — the upload slots that apply for a tenant: the ACTIVE
 * entries of the HR-configured list (Settings > Document Requirements), or the
 * built-in DOCUMENT_SLOTS when the tenant has no configuration (`configured`
 * is null / undefined / not an array). An empty configured list is honoured as
 * "HR deactivated every document".
 *
 * `required = mandatory`, `experiencedOnly = appliesTo === 'experienced'`;
 * well-formed built-in keys keep their behaviour flags (side, identityChoice,
 * needsSalaryAccount) and default note; malformed rows and duplicate keys are
 * skipped.
 */
export function effectiveDocumentSlots(configured?: DocumentRequirement[] | null): DocumentSlot[] {
  if (!Array.isArray(configured)) return DOCUMENT_SLOTS;
  const out: DocumentSlot[] = [];
  const seen = new Set<string>();
  for (const c of configured) {
    if (!c || typeof c !== 'object') continue;
    const key = String(c.key ?? '').trim();
    const label = String(c.label ?? '').trim();
    const category = String(c.category ?? '').trim();
    const type = String(c.type ?? '').trim();
    if (!key || !label || !category || !type) continue;
    if (c.active === false || seen.has(key)) continue;
    seen.add(key);
    const builtin = BUILTIN_SLOT_BY_KEY.get(key);
    const slot: DocumentSlot = {
      key,
      label,
      category,
      type,
      note: String(c.note ?? builtin?.note ?? ''),
      required: c.mandatory === true,
    };
    if (c.appliesTo === 'experienced' || builtin?.experiencedOnly) slot.experiencedOnly = true;
    if (builtin?.side) slot.side = builtin.side;
    if (builtin?.needsSalaryAccount) slot.needsSalaryAccount = true;
    if (builtin?.identityChoice) slot.identityChoice = builtin.identityChoice;
    out.push(slot);
  }
  return out;
}

export interface RequiredSlotsOptions {
  experienced?: boolean;
  salaryAccountNotCreated?: boolean;
  /** Document Requirements — HR-configured slots (see effectiveDocumentSlots); omitted → built-in list. */
  configured?: DocumentRequirement[] | null;
}

/**
 * Whether a slot is DEMANDED from the joiner (red * on the Documents step):
 * mandatory, narrowed to experienced joiners when it applies to them only, and
 * not demanded while the salary account does not exist yet (cancelled cheque).
 */
export function documentSlotIsDemanded(slot: DocumentSlot, opts: RequiredSlotsOptions = {}): boolean {
  if (!slot.required) return false;
  if (slot.experiencedOnly && !opts.experienced) return false;
  if (opts.salaryAccountNotCreated && slot.needsSalaryAccount) return false;
  return true;
}

/** The slots the joiner must upload before the Documents step can be submitted. */
export function requiredDocumentSlots(opts: RequiredSlotsOptions = {}): DocumentSlot[] {
  return effectiveDocumentSlots(opts.configured).filter(s => documentSlotIsDemanded(s, opts));
}

/** Document Requirements — how a slot is tagged on the employee-facing upload lists. */
export interface DocumentSlotTag {
  /** true → the red `*` (HR made the document mandatory and it applies to this employee). */
  mandatory: boolean;
  /** Chip text: Required / Required — experienced hire / Optional / Experienced hires / Later — no salary account yet. */
  text: string;
}

/**
 * Document Requirements — the tag of a slot on the upload lists outside the
 * wizard (My Profile → Documents, HR employee view → Documents): exactly the
 * wizard's rule — demanded slots get the red * and a "Required" chip, every
 * other active slot an "Optional" chip (experienced-only and salary-account
 * gated slots say so). Custom documents HR added are tagged the same way.
 */
export function documentSlotTag(slot: DocumentSlot, opts: RequiredSlotsOptions = {}): DocumentSlotTag {
  if (documentSlotIsDemanded(slot, opts)) {
    return { mandatory: true, text: slot.experiencedOnly ? 'Required — experienced hire' : 'Required' };
  }
  if (slot.experiencedOnly) return { mandatory: false, text: 'Experienced hires' };
  if (slot.needsSalaryAccount) {
    return { mandatory: false, text: opts.salaryAccountNotCreated ? 'Later — no salary account yet' : 'Optional' };
  }
  return { mandatory: false, text: 'Optional' };
}

/**
 * BUG_476/475 — tolerant doc-type aliases per slot key. Pages that consume
 * document lists which do NOT carry the strict category+type pair written by
 * the upload API (ESS dashboard via /api/my-profile, HR employee view) still
 * count a slot as satisfied when a document of a sensible alias type exists.
 * A single combined 'aadhaar' upload satisfies both sides (legacy rows).
 */
const DOC_TYPE_ALIASES: Record<string, string[]> = {
  pan_card: ['pan_card', 'pancard', 'pan'],
  aadhaar_front: ['aadhaar_front', 'aadhaar'],
  aadhaar_back: ['aadhaar_back', 'aadhaar'],
  cancelled_cheque: ['bank_proof', 'cancelled_cheque', 'bank_details', 'passbook'],
  // HRMS_BUG_295 — 10th / 12th marks cards; the degree slot keeps accepting
  // legacy degree / education uploads (final-year consolidated card).
  tenth_marks_card: ['tenth_marks_card', 'tenth_marksheet', 'ssc', 'matriculation'],
  twelfth_marks_card: ['twelfth_marks_card', 'twelfth_marksheet', 'hsc', 'intermediate'],
  degree_certificate: ['education', 'education_certificate', 'degree_certificate', 'degree', 'qualification', 'consolidated_marks_card'],
  photo: ['id_proof', 'photo', 'passport_photo', 'photograph'],
  offer_letter: ['contract', 'offer_letter', 'offer'],
  relieving_letter: ['relieving_letter', 'relieving', 'experience'],
  payslips: ['payslips', 'payslip', 'salary_slip'],
  // Document Requirements — Voter ID built-in slot ('voter' accepted as a legacy alias).
  voter_id: ['voter_id', 'voter'],
};

export interface SatisfiedSlotSummary {
  /** Required slots that have at least one matching document row. */
  uploaded: number;
  /** Number of required slots for the given options. */
  required: number;
  /** Required slots still to upload (same tolerance rules). */
  missing: DocumentSlot[];
}

/**
 * BUG_476/475 — "Documents X/Y uploaded" for read-only pages. Unlike
 * missingDocumentSlots (strict category+type+fileUrl match against the live
 * Document table), this accepts alias doc types and rows without a fileUrl —
 * /api/my-profile returns { category, type, status } summaries only.
 */
export function summarizeRequiredDocumentSlots(
  docs: DocumentRowLike[] | undefined,
  opts: RequiredSlotsOptions = {},
): SatisfiedSlotSummary {
  const required = requiredDocumentSlots(opts);
  if (required.length === 0) return { uploaded: 0, required: 0, missing: [] };
  const rows = (docs || []).filter((d): d is DocumentRowLike => !!d
    && d.status !== 'archived'
    && d.status !== 'requested');
  const types = new Set(rows.map((d) => String(d.type ?? '').trim().toLowerCase()).filter(Boolean));
  const missing = required.filter((slot) => {
    const aliases = DOC_TYPE_ALIASES[slot.key] || [slot.type.toLowerCase()];
    return !aliases.some((a) => types.has(a));
  });
  return { uploaded: required.length - missing.length, required: required.length, missing };
}

/**
 * Document Requirements — whether ONE document row files under a slot: same
 * category, the slot's type or one of its alias types (BUG_476/475), or — for the
 * identity-document slot (HRMS_BUG_294) — any of the types its selector offers;
 * archived and HR-requested placeholder rows never count. Shared by the
 * validator (slotIsUploaded) and the employee-facing upload lists (My Profile →
 * Documents, HR employee view → Documents) so every surface shows the same
 * uploads under the same slot — including the custom documents HR added in
 * Settings > Document Requirements (type = slug of the label).
 */
export function documentFillsSlot(d: DocumentRowLike | null | undefined, slot: DocumentSlot): boolean {
  if (!d || d.status === 'archived' || d.status === 'requested') return false;
  if (String(d.category ?? '') !== slot.category) return false;
  const type = String(d.type || '');
  const identityTypes = (slot.identityChoice || []).map((c) => c.value);
  if (identityTypes.length) return identityTypes.includes(type.toLowerCase());
  const aliases = DOC_TYPE_ALIASES[slot.key] || [slot.type];
  return type === slot.type || aliases.includes(type);
}

function slotIsUploaded(docs: DocumentRowLike[], slot: DocumentSlot): boolean {
  // QA cycle A — a slot is satisfied by its exact type OR any alias type: the
  // offer-letter slot is typed 'contract' while the upload API / picker writes
  // 'offer_letter', so an exact-only match reported "Signed offer letter
  // is required" forever. Same category is still required.
  // Document Requirements — the identity slot is satisfied by ANY of its chosen
  // types (aadhaar / pan_card / passport), not only its default type.
  // Live rows carry the data-URL fileUrl; summary rows (BUG_461) carry hasFile.
  return docs.some(d => documentFillsSlot(d, slot) && (!!d.fileUrl || d.hasFile === true));
}

/** Required slots without an uploaded file — empty list means the Documents step is complete. */
export function missingDocumentSlots(
  docs: DocumentRowLike[] | undefined,
  opts: RequiredSlotsOptions = {},
): DocumentSlot[] {
  return requiredDocumentSlots(opts).filter(s => !slotIsUploaded(docs || [], s));
}

/** "Experienced" joiner = a filled employer declared in the Experience section (and the fresher box not ticked). */
export function experiencedFromSectionData(experienceData: Record<string, any> | null | undefined): boolean {
  const employers = Array.isArray(experienceData?.employers) ? experienceData.employers : [];
  const filled = employers.filter((r: any) => r && String(r?.company ?? '').trim() !== '');
  if (filled.length === 0) return false;
  return !(experienceData?.isFresher === true || experienceData?.isFresher === 'Yes');
}

/**
 * BUG_441/456/506 — normalise a mobile number to the 10-digit Indian form
 * (strips +91 / 0 prefixes, spaces, dashes). '09187963682' and
 * '+91 91879 63682' both become '9187963682' so the stored Employee.phone is
 * what the duplicate check and My Profile show. Returns '' when nothing is left.
 */
export function normalizeMobile(v: unknown): string {
  const digits = String(v ?? '').replace(/\D/g, '');
  if (/^\d{12}$/.test(digits) && digits.startsWith('91')) return digits.slice(2);
  if (/^\d{11}$/.test(digits) && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

// ─── Field labels (BUG_481 — structured audit rows) ────────────────────────
/**
 * Human labels for the wizard's section-JSON field keys, used by the
 * field-level audit trail written on every section submission (one
 * EMPLOYEE_PROFILE_FIELD_UPDATED row per changed field). Unknown keys fall
 * back to a camelCase pretty-print by the caller.
 */
export const FIELD_LABELS: Record<string, string> = {
  // personal
  salutation: 'Salutation', firstName: 'First Name', middleName: 'Middle Name', lastName: 'Last Name',
  companyEmail: 'Company Email', dob: 'Date of Birth', gender: 'Gender', maritalStatus: 'Marital Status',
  nationality: 'Nationality', religion: 'Religion', fatherName: 'Father / Husband Name',
  motherName: 'Mother Name', childrenCount: 'No. of Children', bloodGroupQuick: 'Blood Group',
  aadhaar: 'Aadhaar Number', aadhaarName: 'Name as on Aadhaar', pan: 'PAN Number', panName: 'Name as on PAN',
  // address
  sameAsPermanent: 'Current address same as permanent',
  permAddress1: 'Permanent Address Line 1', permAddress2: 'Permanent Address Line 2', permAddress3: 'Permanent Address Line 3',
  permPincode: 'Permanent PIN Code', permCity: 'Permanent City', permState: 'Permanent State', permCountry: 'Permanent Country',
  currAddress1: 'Present Address Line 1', currAddress2: 'Present Address Line 2', currAddress3: 'Present Address Line 3',
  currPincode: 'Present PIN Code', currCity: 'Present City', currState: 'Present State', currCountry: 'Present Country',
  mobile: 'Mobile Number', personalEmail: 'Personal Email',
  // bank
  salaryAccountCreated: 'Salary account created', accountHolderName: 'Account Holder Name',
  bankName: 'Bank Name', accountType: 'Account Type', accountNumber: 'Account Number',
  confirmAccountNumber: 'Confirm Account Number', ifsc: 'IFSC Code',
  // emergency / family row keys (contacts / dependents are diffed as whole lists)
  contacts: 'Emergency Contacts', name: 'Name', relationship: 'Relationship', phone: 'Phone Number',
  altPhone: 'Alternate Phone', dependents: 'Dependents', relation: 'Relation', occupation: 'Occupation',
  illness: 'Illness (if any)',
  // experience
  isFresher: 'Fresher declaration', employers: 'Previous Employers', education: 'Education',
  company: 'Company', industry: 'Industry', designation: 'Designation', joinDate: 'Joining Date',
  resignDate: 'Resignation Date', isCurrent: 'Currently working here', reason: 'Reason for leaving',
  uan: 'UAN', esi: 'ESI Number', degree: 'Degree', institute: 'Institute', university: 'University',
  subject: 'Specialization', passMonth: 'Passing Month', passYear: 'Passing Year',
  percentage: 'Percentage / CGPA', division: 'Division',
  // overseas
  holdsPassport: 'Holds Passport', passportNumber: 'Passport Number', passportValidUntil: 'Passport Valid Until',
  visaType: 'Visa / Work Permit Type', workPermitDetails: 'Work Permit Details',
};

/** Pretty-print a wizard field key when FIELD_LABELS has no entry. */
export function fieldLabelFor(key: string): string {
  const direct = FIELD_LABELS[key];
  if (direct) return direct;
  const spaced = key.replace(/_/g, ' ').replace(/([A-Z])/g, ' $1').replace(/\s+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

// ─── Structured field diff (BUG_481 — audit rows on section submit) ───────

export interface SectionFieldChange {
  /** Top-level key of the section JSON. */
  field: string;
  /** Human label via FIELD_LABELS / fieldLabelFor. */
  label: string;
  oldValue: string | null;
  newValue: string | null;
}

/** Audit values: primitives as-is, empty as null (nothing provided), objects/arrays as JSON. */
function stringifyAuditValue(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') { const t = v.trim(); return t === '' ? null : t; }
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString();
  try { return JSON.stringify(v); } catch { return String(v); }
}

/**
 * BUG_481 (sections part) — per-field diff between the previous submitted
 * version of a section and the new submission. Only CHANGED top-level fields
 * are returned, capped at `cap` entries so a runaway submission cannot flood
 * the AuditLog. Empty-vs-missing is normalised (both → null) to avoid noise.
 */
export function collectSectionFieldChanges(
  previous: Record<string, unknown> | null | undefined,
  next: Record<string, unknown> | null | undefined,
  cap = 40,
): SectionFieldChange[] {
  if (!next || typeof next !== 'object') return [];
  const prevObj = previous && typeof previous === 'object' ? previous : {};
  const out: SectionFieldChange[] = [];
  const keys = Array.from(new Set([...Object.keys(prevObj), ...Object.keys(next)]));
  for (const key of keys) {
    if (out.length >= cap) break;
    const before = stringifyAuditValue(prevObj[key]);
    const after = stringifyAuditValue(next[key]);
    if (before === after) continue;
    out.push({ field: key, label: fieldLabelFor(key), oldValue: before, newValue: after });
  }
  return out;
}

/** The Bank step answered "No" (or false) to "Salary account created?" — BUG_457: the section is complete without bank details. */
export function bankSalaryAccountNotCreated(bankData: Record<string, any> | null | undefined): boolean {
  return bankData?.salaryAccountCreated === 'No' || bankData?.salaryAccountCreated === false;
}

// ─── Validation ────────────────────────────────────────────────────────────

/** Parse a date-ish value ('YYYY-MM-DD' from the wizard, ISO from the server) as local midnight. */
function parseYmd(v: unknown): Date | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Institute / university (BUG_464): min 2 chars, must start with a letter, letters / digits / spaces / basic punctuation only. */
const INSTITUTION_RE = /^[A-Za-z][A-Za-z0-9\s.,'’()&\-/]{1,}$/;
const isInstitutionName = (v: unknown): boolean => INSTITUTION_RE.test(String(v ?? '').trim());

/**
 * BUG_307 — dependant name rule: minimum 2 characters, letters / spaces /
 * dots / hyphens only ('Rao', 'S.K. Rao' and 'Anne-Marie' pass; '' and 'R' do
 * not). Mirrors the institution rule's intent, tuned for people's names.
 */
const PERSON_NAME_RE = /^[A-Za-z][A-Za-z\s.'\-]{1,}$/;
const isPersonName = (v: unknown): boolean => PERSON_NAME_RE.test(String(v ?? '').trim());

/**
 * BUG_307 — relations with an unambiguous gender (keys lowercase, values the
 * wizard's Gender options lowercased). The Relation dropdown feeds
 * Father / Mother / Son / Daughter / Brother / Sister and HR-seeded rows may
 * carry Wife / Husband. Spouse and Other are gender-neutral and are NOT
 * checked, so a legitimate entry is never blocked.
 */
const RELATION_GENDER: Record<string, 'male' | 'female'> = {
  father: 'male', husband: 'male', son: 'male', brother: 'male',
  mother: 'female', wife: 'female', daughter: 'female', sister: 'female',
};

export function validateSectionData(
  sectionKey: string,
  data: Record<string, any>,
  ctx: SectionValidationContext = {},
): Record<string, string> {
  const e: Record<string, string> = {};
  const REQ = 'This field is required';
  const req = (k: string, v: any, msg?: string) => {
    if (v === undefined || v === null || String(v).trim() === '') e[k] = msg || REQ;
  };
  const filledRow = (r: any) => r && Object.values(r).some((v) => String(v ?? '').trim() !== '');
  // BUG_441 — Indian mobile numbers: strip +91 / 0 prefix, then require 10
  // digits starting 6-9. Accepts '09187963682' and '+91 91879 63682'.
  const isPhone = (v: string) => /^[+\d][\d\s\-()]{7,15}$/.test(String(v).trim());
  const isValidMobile = (v: string) => {
    const digits = String(v).replace(/[\s\-()]/g, '').replace(/^\+?91/, '').replace(/^0+/, '');
    return /^[6-9]\d{9}$/.test(digits);
  };
  const isEmail = (v: string) => /^\S+@\S+\.\S+$/.test(String(v).trim());

  switch (sectionKey) {
    case 'personal': {
      req('dob', data.dob);
      // BUG_441 — DOB must be in the past, at least 18 years ago, and before
      // the joining date (QA found DOB 16-Dec-2026 for a 20-Nov-2026 joiner).
      if (data.dob) {
        const dob = parseYmd(data.dob);
        if (dob) {
          const today = new Date();
          if (dob > today) e.dob = 'Date of Birth cannot be in the future';
          else {
            const age = (today.getFullYear() - dob.getFullYear())
              - ((today.getMonth() < dob.getMonth()) || (today.getMonth() === dob.getMonth() && today.getDate() < dob.getDate()) ? 1 : 0);
            if (age < 18) e.dob = 'Employee must be at least 18 years old';
          }
          // Date of joining is HR-owned (Set by HR rail) — passed in through
          // the context by both the wizard and the sections API.
          const doj = parseYmd(ctx.dateOfJoining);
          if (!e.dob && doj && dob >= doj) e.dob = 'Date of Birth must be before the Date of Joining';
        }
      }
      req('gender', data.gender);
      req('maritalStatus', data.maritalStatus);
      req('nationality', data.nationality);
      // BUG_506 — Mobile Number moved to Personal (from Address): same
      // 10-digit Indian mobile rule; uniqueness stays server-side only.
      req('mobile', data.mobile);
      if (data.mobile && !isValidMobile(String(data.mobile))) e.mobile = 'Enter a valid 10-digit mobile number';
      // BUG_464 — Aadhaar number + name as on card and PAN + name as on card are mandatory.
      req('aadhaar', data.aadhaar);
      if (data.aadhaar && !/^\d{12}$/.test(String(data.aadhaar).trim())) e.aadhaar = 'Aadhaar must be 12 digits';
      req('aadhaarName', data.aadhaarName, 'Enter the name exactly as printed on your Aadhaar card');
      req('pan', data.pan);
      if (data.pan && !/^[A-Za-z]{5}[0-9]{4}[A-Za-z]$/.test(String(data.pan).trim())) e.pan = 'PAN must look like ABCDE1234F';
      req('panName', data.panName, 'Enter the name exactly as printed on your PAN card');
      break;
    }
    case 'address': {
      req('permAddress1', data.permAddress1);
      req('permPincode', data.permPincode);
      if (data.permPincode && !/^\d{6}$/.test(String(data.permPincode).trim())) e.permPincode = 'PIN must be 6 digits';
      req('permCity', data.permCity);
      req('permState', data.permState);
      req('permCountry', data.permCountry);
      // "Same as permanent" is CHECKED by default (undefined counts as same) —
      // only require the present-address fields when it is explicitly false.
      if (data.sameAsPermanent === false) {
        req('currAddress1', data.currAddress1);
        req('currPincode', data.currPincode);
        if (data.currPincode && !/^\d{6}$/.test(String(data.currPincode).trim())) e.currPincode = 'PIN must be 6 digits';
        req('currCity', data.currCity);
        req('currState', data.currState);
        req('currCountry', data.currCountry);
      }
      // BUG_506 — the Mobile Number moved to the Personal step; the address
      // step only requires the personal email now.
      req('personalEmail', data.personalEmail);
      if (data.personalEmail && !isEmail(String(data.personalEmail))) e.personalEmail = 'Enter a valid email address';
      break;
    }
    case 'bank': {
      // BUG_457 — "Salary account created?" gates the whole section. Without
      // the answer nothing else is judged; with "No" the bank fields are
      // optional (formats are still checked for whatever was entered).
      const answer = String(data.salaryAccountCreated ?? '').trim();
      if (!answer) e.salaryAccountCreated = 'Select Yes or No';
      const salaryCreated = answer === 'Yes' || data.salaryAccountCreated === true;
      if (salaryCreated) {
        req('accountHolderName', data.accountHolderName);
        req('bankName', data.bankName);
        req('accountType', data.accountType);
        req('accountNumber', data.accountNumber);
        req('confirmAccountNumber', data.confirmAccountNumber);
        req('ifsc', data.ifsc);
      } else if (data.accountNumber && String(data.accountNumber).trim() !== '' && !data.confirmAccountNumber) {
        e.confirmAccountNumber = 'Re-enter the account number to confirm it';
      }
      if (data.accountNumber && data.confirmAccountNumber && String(data.accountNumber) !== String(data.confirmAccountNumber)) {
        e.confirmAccountNumber = 'Account numbers do not match';
      }
      if (data.ifsc && !/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(String(data.ifsc).trim())) e.ifsc = 'IFSC must look like HDFC0001234';
      // HRMS_BUG_458 — "Yes" also makes the cancelled cheque mandatory at the
      // Bank step itself (its Proof picker sits right on the step): checked
      // against the live Document rows exactly like the Documents step. The
      // wizard passes ctx.documents; the sections API loads them on 'submit'.
      // With "No" nothing here applies — the step never blocks the submission.
      if (salaryCreated && ctx.documents !== undefined) {
        const missingProof = missingDocumentSlots(ctx.documents, { experienced: !!ctx.experienced, configured: ctx.configured })
          .filter((s) => s.needsSalaryAccount);
        for (const slot of missingProof) e.bankProof = `${slot.label} is required`;
      }
      break;
    }
    case 'emergency': {
      const contacts = Array.isArray(data.contacts) ? data.contacts : [];
      if (!contacts.length) { e.contacts = 'At least one emergency contact is required'; break; }
      contacts.forEach((c: any, i: number) => {
        req(`c${i}-name`, c.name);
        req(`c${i}-relationship`, c.relationship);
        req(`c${i}-phone`, c.phone);
        if (c.phone && !isPhone(String(c.phone))) e[`c${i}-phone`] = 'Enter a valid phone number';
      });
      break;
    }
    case 'family': {
      // Indexes follow the ORIGINAL array (the wizard keys its inline errors by
      // the row position), so a blank leading row never shifts the messages.
      (Array.isArray(data.dependents) ? data.dependents : []).forEach((d: any, i: number) => {
        if (!filledRow(d)) return;
        req(`d${i}-name`, d.name);
        // BUG_307 — sensible name rule: min 2 characters, letters / spaces /
        // dots / hyphens only.
        if (d.name && !isPersonName(d.name)) {
          e[`d${i}-name`] = 'Enter a valid name (at least 2 characters — letters, spaces, dots and hyphens only)';
        }
        req(`d${i}-gender`, d.gender);
        req(`d${i}-relation`, d.relation);
        // BUG_307 — relationship must match gender (Mother/Wife = Female,
        // Father/Husband = Male; Son/Daughter/Brother/Sister likewise). The
        // error lands on the relation field so the wizard shows it inline
        // next to the Relationship dropdown.
        if (d.gender && d.relation) {
          const expected = RELATION_GENDER[String(d.relation).trim().toLowerCase()];
          if (expected && String(d.gender).trim().toLowerCase() !== expected) {
            e[`d${i}-relation`] = 'Relationship and gender do not match';
          }
        }
        req(`d${i}-occupation`, d.occupation);
        // BUG_307 — Date of Birth is REQUIRED for every dependent. Company
        // Settings carries no per-section mandatory-field config for the
        // wizard's family step (settings-config has no such key), so it is
        // always mandatory, and a future date is rejected as well.
        req(`d${i}-dob`, d.dob, 'Date of Birth is required for each dependent');
        if (d.dob) {
          const ddob = parseYmd(d.dob);
          if (ddob && ddob > new Date()) e[`d${i}-dob`] = 'Date of Birth cannot be in the future';
        }
      });
      break;
    }
    case 'experience': {
      const isFresher = data.isFresher === true || data.isFresher === 'Yes';
      // BUG_464/367 — a fresher skips the EMPLOYER rows only; education is
      // still mandatory (previously the fresher box switched off every check
      // and the section was ticked with no qualification at all).
      const employers = Array.isArray(data.employers) ? data.employers : [];
      if (!isFresher) {
        if (!employers.some(filledRow)) {
          e.employers = 'Add at least one employer, or tick "I am a fresher"';
        } else {
          employers.forEach((r: any, i: number) => {
            if (!filledRow(r)) return;
            req(`e${i}-company`, r.company);
            req(`e${i}-industry`, r.industry);
            req(`e${i}-designation`, r.designation);
            req(`e${i}-joinDate`, r.joinDate);
            req(`e${i}-resignDate`, r.resignDate);
          });
        }
      }
      // Fresher → the (hidden) employer rows are ignored, exactly like
      // experiencedFromSectionData / buildEmployeeWriteBack do.
      const education = Array.isArray(data.education) ? data.education : [];
      if (!education.some(filledRow)) { e.education = 'Add at least one qualification'; break; }
      const now = new Date();
      education.forEach((q: any, i: number) => {
        if (!filledRow(q)) return;
        req(`q${i}-degree`, q.degree);
        req(`q${i}-institute`, q.institute);
        if (q.institute && !isInstitutionName(q.institute)) {
          e[`q${i}-institute`] = 'Enter a valid institute name (at least 2 characters, letters and basic punctuation)';
        }
        req(`q${i}-university`, q.university);
        if (q.university && !isInstitutionName(q.university)) {
          e[`q${i}-university`] = 'Enter a valid university name (at least 2 characters, letters and basic punctuation)';
        }
        req(`q${i}-passMonth`, q.passMonth);
        req(`q${i}-passYear`, q.passYear);
        // BUG_464 — the qualification must already be awarded: month / year
        // cannot be in the future (compared with the current month).
        if (q.passYear) {
          const yearText = String(q.passYear).trim();
          const year = Number(yearText);
          if (!/^\d{4}$/.test(yearText) || year < 1900) {
            e[`q${i}-passYear`] = 'Enter a valid 4-digit passing year';
          } else {
            const monthIdx = MONTH_NAMES.indexOf(String(q.passMonth ?? '').trim());
            const inFuture = year > now.getFullYear()
              || (year === now.getFullYear() && monthIdx >= 0 && monthIdx > now.getMonth());
            if (inFuture) e[`q${i}-passYear`] = 'Passing month / year cannot be in the future';
          }
        }
        req(`q${i}-percentage`, q.percentage);
        req(`q${i}-division`, q.division);
      });
      break;
    }
    case 'overseas': {
      // BUG_367 — optional by nature: nothing is mandatory, only the format of
      // whatever the joiner actually entered is checked.
      if (data.passportNumber && !/^[A-Za-z0-9]{6,20}$/.test(String(data.passportNumber).trim())) {
        e.passportNumber = 'Enter a valid passport number (6–20 letters / digits)';
      }
      if (data.passportValidUntil && !parseYmd(data.passportValidUntil)) {
        e.passportValidUntil = 'Enter a valid date';
      }
      break;
    }
    case 'documents': {
      // BUG_459 — every mandatory slot needs at least one uploaded file. The
      // live Document rows arrive through the context (client: wizard state,
      // server: Document table) — the section JSON alone proves nothing.
      if (ctx.documents === undefined) break;
      const missing = missingDocumentSlots(ctx.documents, {
        experienced: !!ctx.experienced,
        salaryAccountNotCreated: !!ctx.salaryAccountNotCreated,
        // Document Requirements — the HR-configured slot list decides what is mandatory.
        configured: ctx.configured,
      });
      for (const slot of missing) e[`doc-${slot.key}`] = `${slot.label} is required`;
      break;
    }
  }
  return e;
}

// ─── Family write-back row shapes (BUG_475) ────────────────────────────────
/** A dependent row as typed in the wizard's family step (section JSON). */
export interface FamilyDependentRow {
  name?: unknown;
  gender?: unknown;
  relation?: unknown;
  occupation?: unknown;
  dob?: unknown;
  illness?: unknown;
  [key: string]: unknown;
}

/** A Dependent-table row produced by the 'family' write-back op. */
export interface DependentWriteRow {
  name: string;
  relation: string;
  dateOfBirth: Date | null;
  gender: string | null;
}

/** An Experience-table row produced by the 'experience' write-back op (BUG_467). */
export interface ExperienceWriteRow {
  company: string;
  designation: string;
  startDate: Date;
  endDate: Date | null;
  isCurrent: boolean;
  description: string | null;
}

/** A Qualification-table row produced by the 'experience' write-back op (BUG_467). */
export interface QualificationWriteRow {
  degree: string;
  institution: string;
  year: number;
  percentage: number | null;
}

/**
 * BUG_378 — map submitted onboarding section data onto the Employee record so
 * everything the employee fills shows up in My Profile (HR-side fields stay
 * authoritative for HR-owned columns; employee-entered values fill the rest).
 * Returns a Prisma update patch — undefined values are ignored by Prisma.
 *
 * BUG_475 (family) — the 'family' case carries ONE extra op the caller must
 * strip before db.employee.update (Prisma rejects unknown arguments, P2009):
 * `{ dependents: DependentWriteRow[] }` — rows to sync into the Dependent
 * table (delete-existing-then-recreate by the sections route). The op is only
 * included when the submission holds at least one filled row, so a blank /
 * "no dependents" submission can never wipe rows HR added by hand.
 *
 * BUG_467 (experience) — the 'experience' case carries the same kind of ops:
 * `{ experiences: ExperienceWriteRow[], qualifications: QualificationWriteRow[] }`
 * for the Experience / Qualification tables (same strip-then-sync contract).
 */
export function buildEmployeeWriteBack(sectionKey: string, data: Record<string, any>): Record<string, unknown> {
  const str = (v: unknown): string | undefined => {
    if (v === undefined || v === null || String(v).trim() === '') return undefined;
    return String(v).trim();
  };
  const dt = (v: unknown): Date | undefined => {
    const s = str(v);
    if (!s) return undefined;
    const d = new Date(s);
    return isNaN(d.getTime()) ? undefined : d;
  };
  const num = (v: unknown): number | undefined => {
    const s = str(v);
    if (!s) return undefined;
    const n = Number(s);
    return isNaN(n) ? undefined : n;
  };

  switch (sectionKey) {
    case 'personal': {
      const patch: Record<string, unknown> = {
        salutation: str(data.salutation),
        middleName: str(data.middleName),
        dateOfBirth: dt(data.dob),
        gender: str(data.gender),
        maritalStatus: str(data.maritalStatus),
        nationality: str(data.nationality),
        religion: str(data.religion),
        fatherName: str(data.fatherName),   // optional — BUG_356
        motherName: str(data.motherName),   // optional — BUG_356
        childrenCount: num(data.childrenCount),
        aadhaarNumber: str(data.aadhaar),
        panNumber: str(data.pan),
        // BUG_506 — the Personal step now owns the mobile number; BUG_441/456 —
        // stored in the normalised 10-digit form (no leading 0 / +91).
        phone: (() => { const m = normalizeMobile(data.mobile); return m ? m : undefined; })(),
      };
      const bg = str(data.bloodGroupQuick);
      if (bg) patch.bloodGroup = bg;
      return patch;
    }
    case 'address': {
      const addr = [str(data.permAddress1), str(data.permAddress2), str(data.permAddress3)]
        .filter(Boolean).join(', ');
      return {
        address: addr || undefined,
        city: str(data.permCity),
        state: str(data.permState),
        zipCode: str(data.permPincode),
        country: str(data.permCountry),
        // BUG_506 — phone moved to the Personal write-back (data.mobile no
        // longer lives on the address step)
        personalEmail: str(data.personalEmail),
      };
    }
    case 'bank': {
      // BUG_457/458 — "No" on "Salary account created?" leaves the Employee bank
      // columns untouched (every value below becomes undefined → Prisma skips).
      // The answer is persisted in the section JSON (salaryAccountCreated) and
      // read back by bankSalaryAccountNotCreated for the mandatory-slot rules.
      if (bankSalaryAccountNotCreated(data)) return {};
      return {
        accountHolderName: str(data.accountHolderName),
        bankName: str(data.bankName),
        accountType: str(data.accountType),
        bankAccountNo: str(data.accountNumber),
        bankIfscCode: str(data.ifsc),
      };
    }
    case 'emergency': {
      const first = Array.isArray(data.contacts) ? data.contacts[0] : null;
      if (!first) return {};
      return {
        emergencyContactName: str(first.name),
        emergencyContactPhone: str(first.phone),
        emergencyContactRelation: str(first.relationship),
      };
    }
    case 'family': {
      // BUG_475 — the wizard's family block stores dependents ONLY in the
      // section JSON (EmployeeProfileSection.data), so the Dependent table —
      // what the HR-side employee view and mediclaim exports read — stayed
      // empty. Map the wizard row keys (name/gender/relation/dob) to the
      // Dependent columns (name/relation/dateOfBirth/gender) and hand the
      // rows to the caller as the `dependents` op documented above.
      const rows: FamilyDependentRow[] = Array.isArray(data.dependents) ? data.dependents : [];
      const mapped: DependentWriteRow[] = rows
        .filter((d) => !!d && Object.values(d).some((v) => String(v ?? '').trim() !== ''))
        .map((d) => ({
          name: str(d.name) ?? '',
          relation: str(d.relation) ?? '',
          dateOfBirth: dt(d.dob) ?? null,
          gender: str(d.gender) ?? null,
        }))
        .filter((d) => d.name !== '' && d.relation !== '');
      return mapped.length > 0 ? { dependents: mapped } : {};
    }
    case 'experience': {
      // BUG_467 — previous employers and qualifications must live in their
      // dedicated tables (Experience / Qualification, linked to the Employee
      // with created/updated time), not only in the section JSON. Same contract
      // as `dependents`: two extra ops the sections route strips before
      // db.employee.update and syncs delete-existing-then-recreate. Only
      // non-empty submissions carry them, so a fresher's blank "no employer"
      // submission can never wipe rows HR added by hand.
      const isFresher = data.isFresher === true || data.isFresher === 'Yes';
      const experiences: ExperienceWriteRow[] = isFresher ? [] : (Array.isArray(data.employers) ? data.employers : [])
        .map((r) => {
          const start = dt(r?.joinDate) ?? null;
          const end = dt(r?.resignDate) ?? null;
          return {
            company: str(r?.company) ?? '',
            designation: str(r?.designation) ?? '',
            startDate: start,
            endDate: end,
            isCurrent: !end,
            description: [str(r?.industry) ? `Industry: ${str(r?.industry)}` : null, str(r?.reason) ? `Reason: ${str(r?.reason)}` : null, str(r?.notes)]
              .filter(Boolean).join(' · ') || null,
          };
        })
        .filter((x): x is ExperienceWriteRow => x.company !== '' && x.startDate !== null);
      const qualifications: QualificationWriteRow[] = (Array.isArray(data.education) ? data.education : [])
        .map((q) => ({
          degree: str(q?.degree) ?? '',
          institution: str(q?.institute) ?? str(q?.university) ?? '',
          year: num(q?.passYear) ?? null,
          percentage: num(q?.percentage) ?? null,
        }))
        .filter((q): q is QualificationWriteRow => q.degree !== '' && q.year !== null);
      const ops: Record<string, unknown> = {};
      if (experiences.length > 0) ops.experiences = experiences;
      if (qualifications.length > 0) ops.qualifications = qualifications;
      return ops;
    }
    case 'overseas': {
      return {
        passportNumber: str(data.passportNumber),
        passportExpiry: dt(data.passportValidUntil),
      };
    }
    default:
      return {};
  }
}

/**
 * RAW-column write-back (2026-12-21) — the counterpart of buildEmployeeWriteBack
 * for fields that live in runtime ALTER TABLE columns (EXTRA_PROFILE_KEYS) and
 * therefore CANNOT go through db.employee.update (Prisma would reject the whole
 * patch with P2009 "Unknown argument"). Apply the returned pairs with
 * $executeRawUnsafe (ADD COLUMN IF NOT EXISTS guards first).
 *
 * Covers what BUG_378's write-back missed and what made HR see '—' on the
 * employee detail page even though the joiner had filled everything:
 *   • address → current-address raw columns (when "same as permanent" is off)
 *   • experience → previous-company / total-experience / UAN / ESI summaries
 *     and the education summary (highest qualification, institute, year, score)
 * BUG_365/474: the Statutory and Health sections were removed from onboarding
 * (BUG_361/363) — their cases are gone here too, so a ghost row can never be
 * written back. UAN / ESI still come in through the Experience employer rows.
 */
export function buildEmployeeExtraWriteBack(sectionKey: string, data: Record<string, any>): Record<string, string | null> {
  const s = (v: unknown): string | null => {
    const t = String(v ?? '').trim();
    return t === '' ? null : t;
  };

  switch (sectionKey) {
    case 'address': {
      if (data.sameAsPermanent !== false) return {}; // current = permanent → nothing to store
      const cur = [s(data.currAddress1), s(data.currAddress2), s(data.currAddress3)]
        .filter(Boolean).join(', ');
      return {
        currentAddress: cur || null,
        currentCity: s(data.currCity),
        currentState: s(data.currState),
        currentZipCode: s(data.currPincode),
        currentCountry: s(data.currCountry),
      };
    }
    case 'experience': {
      const out: Record<string, string | null> = {};
      const employers: any[] = Array.isArray(data.employers) ? data.employers : [];
      const filled = employers.filter((r) => s(r?.company));
      if (filled.length > 0) {
        const dated = filled
          .map((r) => ({ ...r, _j: r.joinDate ? new Date(String(r.joinDate)).getTime() : 0 }))
          .sort((a, b) => b._j - a._j);
        const latest = dated[0];
        out.previousCompany = s(latest.company);
        out.previousDesignation = s(latest.designation);
        const j = latest.joinDate ? new Date(String(latest.joinDate)) : null;
        const rs = latest.resignDate ? new Date(String(latest.resignDate)) : null;
        if (j && !isNaN(j.getTime())) {
          const jt = `${String(j.getMonth() + 1).padStart(2, '0')}/${j.getFullYear()}`;
          const rt = rs && !isNaN(rs.getTime())
            ? `${String(rs.getMonth() + 1).padStart(2, '0')}/${rs.getFullYear()}`
            : 'Present';
          out.previousEmploymentPeriod = `${jt} – ${rt}`;
        }
        let months = 0;
        for (const r of filled) {
          const a = r.joinDate ? new Date(String(r.joinDate)) : null;
          const b = r.resignDate ? new Date(String(r.resignDate)) : null;
          if (!a || !b || isNaN(a.getTime()) || isNaN(b.getTime()) || b < a) continue;
          months += (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
        }
        out.totalExperience = months > 0 ? `${Math.floor(months / 12)} yrs ${months % 12} mos` : null;
        out.uan = s(latest.uan);
        out.esiNumber = s(latest.esi);
      }
      const edu: any[] = (Array.isArray(data.education) ? data.education : []).filter((r) => s(r?.degree));
      if (edu.length > 0) {
        const rank: Record<string, number> = {
          'phd': 10, 'mba / pgdm': 9, 'm.e / m.tech': 8, 'm.sc': 8, 'm.com': 8, 'm.a': 8,
          'b.e / b.tech': 6, 'b.sc': 6, 'b.com': 6, 'b.a': 6, 'diploma': 4, 'other': 3,
        };
        const top = edu
          .map((r) => ({ r, sc: (rank[String(r.degree).toLowerCase()] ?? 0) * 100 + (Number(r.passYear) || 0) }))
          .sort((a, b) => b.sc - a.sc)[0].r;
        out.highestQualification = s(top.degree);
        out.specialization = s(top.subject);
        out.institute = s(top.institute) || s(top.university);
        out.yearOfPassing = s(top.passYear);
        out.score = s(top.percentage);
      }
      return out;
    }
    default:
      return {};
  }
}
