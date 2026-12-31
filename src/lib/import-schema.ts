/**
 * Employee Bulk Import — field registry (single source of truth).
 *
 * Mirrors the reference design (Genspark Employee Module — emp/bi-schema.js):
 * the SAME field registry drives the Add Employee form, the import template
 * (Employee Details / Instructions / Dropdown Values sheets), the column
 * auto-mapping, server-side validation and the final import.
 *
 * The tenant's Employee Settings (/employees/configuration + /employees/settings)
 * override the base registry through buildImportSchema() below (shared by
 * /api/import/schema, the template and the existing-employees export), which
 * merges the stored EmployeeModuleSetting profile_fields config (mandatory /
 * enabled) over BASE_SECTIONS and adds the LIVE masters + Bulk Operations
 * settings flags (BUG_399).
 */

import { getEmpModuleRules, bulkOpConfig, type SeriesRow } from './employee-module-rules';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ImportField {
  key: string;
  label: string;
  type: 'text' | 'select' | 'date' | 'number' | 'email' | 'mobile' | 'employee' | 'pin' | 'pan' | 'aadhaar' | 'uan' | 'esi' | 'passport' | 'ifsc' | 'account' | 'empid';
  req: boolean;
  /**
   * Field ownership (BUG_390–399):
   *  • 'hr'       — fields HR enters in Add Employee; ONLY these appear in the
   *                 bulk-import template, sample file, existing-employees export
   *                 and the Map Fields step.
   *  • 'employee' — employee-owned details the employee fills in onboarding
   *                 (DOB, gender, family, addresses, bank details, passport,
   *                 experience & education, documents, PAN/Aadhaar…).
   */
  owner?: 'hr' | 'employee';
  /** section title the field belongs to (filled by fieldByKey / baseFields) */
  section?: string;
  /** master list key (DEFAULT_MASTERS / DB-sourced) for select fields */
  src?: string | null;
  /** conditional requirement — required only when the condition is met */
  cond?: { f: string; in?: string[]; filled?: boolean };
  aliases?: string[];
  example?: string;
  desc?: string;
  min?: number;
  max?: number;
  digits?: boolean;
  up?: boolean;
}

export interface ImportSection {
  title: string;
  fields: ImportField[];
}

// ─── Static master lists (fields NOT sourced from DB tables) ────────────────

export const DEFAULT_MASTERS: Record<string, string[]> = {
  salutations: ['Mr.', 'Ms.', 'Mrs.', 'Dr.'],
  genders: ['Female', 'Male', 'Non-binary', 'Prefer not to say'],
  employeeTypes: ['Full-time', 'Part-time', 'Contract', 'Intern', 'Consultant'],
  employeeSubtypes: ['Permanent', 'Fixed-term', 'Trainee', 'Apprentice'],
  bloodGroups: ['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'],
  maritalStatus: ['Single', 'Married', 'Divorced', 'Widowed'],
  nationalities: ['Indian', 'Other'],
  religions: ['Prefer not to say', 'Hindu', 'Muslim', 'Christian', 'Sikh', 'Other'],
  states: ['Andhra Pradesh', 'Delhi', 'Karnataka', 'Kerala', 'Maharashtra', 'Tamil Nadu', 'Telangana'],
  countries: ['India'],
  workModes: ['Office', 'Hybrid', 'Remote'],
  employmentStatus: ['Pending Joining', 'Probation', 'Confirmed', 'Contract'],
  probationPeriods: ['3 months', '6 months', 'No probation'],
  weeklyOffs: ['Sat, Sun', 'Sun', 'Alternate Sat, Sun'],
  paymentModes: ['Bank Transfer', 'Cheque', 'Cash'],
  taxRegimes: ['New Regime', 'Old Regime'],
  accountTypes: ['Savings', 'Current', 'Salary'],
  relationships: ['Father', 'Mother', 'Spouse', 'Sibling', 'Child', 'Friend', 'Other'],
  ptStates: ['Telangana', 'Karnataka', 'Maharashtra', 'Tamil Nadu', 'Andhra Pradesh'],
  visaTypes: ['Not applicable', 'H-1B', 'L-1', 'Schengen', 'UK Skilled Worker', 'Business'],
  qualifications: ['10th', '12th', 'Diploma', "Bachelor's", "Master's", 'PhD'],
  bgvStatus: ['Not initiated', 'Initiated', 'Cleared', 'Discrepancy'],
  idProofTypes: ['Aadhaar', 'Passport', 'Voter ID'],
  yesNo: ['Yes', 'No'],
};

/** Masters resolved from live DB tables (companies / departments / designations / branches / grades / policies / employees). */
export const DB_MASTERS = [
  'legalEntities', 'departments', 'designations', 'grades', 'branches',
  'employees', 'leavePolicies', 'attendancePolicies', 'subdepartments',
] as const;

// ─── Base sections (17) — mirrors Add Employee ──────────────────────────────

const S = (title: string, fields: ImportField[]): ImportSection => ({ title, fields });

const F = (
  key: string, label: string, type: ImportField['type'], req: 0 | 1,
  src: string | null = null, extra: Partial<ImportField> = {},
): ImportField => ({ key, label, type, req: !!req, src, ...extra });

export const BASE_SECTIONS: ImportSection[] = [
  S('Basic Information', [
    // BUG_395/396 — Employee ID is OPTIONAL in the HR template: a blank (or
    // "Auto") cell auto-generates the next ID from the Employee Settings series
    // (see isAutoEmployeeId). It is mandatory only in UPDATE mode, where it is
    // the match key (enforced by /api/import/validate), so the template header
    // carries no asterisk.
    F('employeeId', 'Employee ID', 'empid', 0, null, { aliases: ['emp code', 'emp id', 'employee code', 'staff id', 'id'], example: 'MARQ-001', desc: 'Leave blank to auto-generate the next ID from the Employee ID series in Employee Settings (required only for Update Existing Employees).' }),
    F('salutation', 'Salutation', 'select', 0, 'salutations', { aliases: ['title', 'prefix'] }),
    F('firstName', 'First Name', 'text', 1, null, { aliases: ['fname', 'given name'], example: 'Sneha' }),
    F('middleName', 'Middle Name', 'text', 0),
    F('lastName', 'Last Name', 'text', 1, null, { aliases: ['surname', 'lname', 'family name'], example: 'Reddy' }),
    // BUG_512 — 'Alias / Display Name' removed from the import registry (banned
    // column: not part of the HR bulk template / export / mapping).
    // BUG_390/397 — ONE employment-type column, named like Add Employee
    // ("Employment Type"), mapped to the Employee.employeeType column. The
    // old registry also carried a phantom "Employment Type" field with no DB
    // column (a duplicate dropdown that was validated but never saved).
    F('employeeType', 'Employment Type', 'select', 1, 'employeeTypes', { aliases: ['employee type', 'employment category', 'category', 'emp type', 'type'], example: 'Full-time' }),
    F('personalEmail', 'Personal Email', 'email', 1, null, { aliases: ['personal mail', 'email personal', 'private email', 'personal email id'], example: 'sneha.reddy@gmail.com', desc: 'Invitation & password setup link are sent here.' }),
    // BUG_397 — only fields HR is REQUIRED to enter in Add Employee are
    // mandatory in bulk import; mobile is optional there, so req = 0.
    F('mobile', 'Mobile Number', 'mobile', 0, null, { aliases: ['mobile', 'phone', 'contact number', 'mobile no'], example: '9876543210' }),
    // BUG_390/500 — Add Employee's optional "Company Email ID" lives in Basic
    // Information. Optional here too (BUG_397/499): the login falls back to the
    // personal email when it is blank. The rest of the old "Company Email &
    // Work Information" section (work phone, LinkedIn) is not part of Add
    // Employee any more (BUG_498) and is retired from the HR template.
    F('officialEmail', 'Company Email ID', 'email', 0, null, { aliases: ['mail', 'work email', 'company email', 'company email id', 'office email', 'official email', 'email'], example: 'sneha.r@marqaitech.com', desc: 'Optional company email — used as the login email when present, otherwise the personal email is used.' }),
    // BUG_397 — DOB and Gender are filled by the EMPLOYEE in onboarding. They
    // stay in the registry so a file that contains them is still validated and
    // imported, but they are never mandatory in the HR bulk import.
    F('dob', 'Date of Birth', 'date', 0, null, { aliases: ['dob', 'birth date'], example: '2001-04-14' }),
    F('gender', 'Gender', 'select', 0, 'genders', { aliases: ['sex'] }),
  ]),
  S('Personal Information', [
    F('bloodGroup', 'Blood Group', 'select', 0, 'bloodGroups', { aliases: ['blood'] }),
    F('maritalStatus', 'Marital Status', 'select', 0, 'maritalStatus'),
    F('anniversary', 'Marriage Anniversary', 'date', 0, null, { cond: { f: 'maritalStatus', in: ['Married'] } }),
    F('nationality', 'Nationality', 'select', 0, 'nationalities'),
    F('religion', 'Religion', 'select', 0, 'religions'),
    F('fatherName', "Father's Name", 'text', 0, null, { aliases: ['father name', 'father'] }),
    F('physicallyChallenged', 'Physically Challenged', 'select', 0, 'yesNo'),
    F('languages', 'Languages Known', 'text', 0, null, { example: 'English, Hindi, Telugu' }),
  ]),
  S('Address Information', [
    F('curAddress1', 'Current Address Line 1', 'text', 0, null, { aliases: ['address', 'address line 1', 'current address'] }),
    F('curAddress2', 'Current Address Line 2', 'text', 0, null, { aliases: ['address line 2'] }),
    F('curCity', 'Current City', 'text', 0, null, { aliases: ['city'] }),
    F('curState', 'Current State', 'select', 0, 'states', { aliases: ['state'] }),
    F('curPin', 'Current PIN Code', 'pin', 0, null, { aliases: ['pin', 'pincode', 'zip', 'postal code'], example: '500081' }),
    F('curCountry', 'Current Country', 'select', 0, 'countries', { aliases: ['country'] }),
    F('permAddress1', 'Permanent Address Line 1', 'text', 0, null, { aliases: ['permanent address'] }),
    F('permCity', 'Permanent City', 'text', 0),
    F('permState', 'Permanent State', 'select', 0, 'states'),
    F('permPin', 'Permanent PIN Code', 'pin', 0),
  ]),
  S('Employment Information', [
    F('doj', 'Date of Joining', 'date', 1, null, { aliases: ['joining', 'joining date', 'doj', 'start date'], example: '2027-01-05' }),
    // (Employment Type lives in Basic Information — see BUG_390 note above.)
    // BUG_390/397 — labels follow Add Employee: "Employee Sub Type" and
    // "Branch / Work Location". Branch and Reporting Manager are required
    // there, so they are required in the HR bulk import too.
    F('employeeSubtype', 'Employee Sub Type', 'select', 0, 'employeeSubtypes', { aliases: ['employee subtype', 'employee sub-type', 'sub type', 'subtype'], desc: 'Optional — sub type of the selected Employment Type (from Employee Configuration masters).' }),
    // BUG_512 — 'Legal Entity' removed from the import registry (banned
    // column): every imported row lands in the default company resolved on
    // the server (the importing admin's company, else the tenant's first).
    F('department', 'Department', 'select', 1, 'departments', { aliases: ['dept', 'department name'] }),
    F('subdepartment', 'Sub Department', 'select', 0, 'subdepartments', { aliases: ['sub department', 'subdept', 'team', 'sub-department'] }),
    F('designation', 'Designation', 'select', 1, 'designations', { aliases: ['role', 'job title', 'position', 'designation title'], desc: 'Must be mapped to the selected Department.' }),
    F('grade', 'Grade', 'select', 0, 'grades', { aliases: ['level', 'band'], desc: 'From Company → Grades (designation levels).' }),
    F('shift', 'Shift', 'select', 0, 'shifts'),
    F('reportingManager', 'Reporting Manager', 'employee', 1, 'employees', { aliases: ['manager', 'reporting to', 'reports to', 'reporting manager name'], example: 'Rohan Kulkarni (MARQ-001)', desc: 'Existing employee — name or Employee ID.' }),
    F('workLocation', 'Branch / Work Location', 'select', 1, 'branches', { aliases: ['location', 'branch', 'office', 'work location', 'branch/location', 'work location / branch', 'branch / location'] }),
    // BUG_390 — Work Mode and Source of Hire are not Add Employee fields and
    // are retired from the HR template (Employee-owned details stay out too).
    F('skill', 'Skill', 'text', 0, null, { aliases: ['primary skill', 'skills'], example: 'Java' }),
    F('employeeRole', 'Employee Role', 'select', 0, 'employeeRoles', { aliases: ['role', 'user role', 'login role'], desc: 'Login role for the new account — a role name or key from Tenant Management → Roles (blank = Employee).' }),
    // BUG_512 — 'Employment Status' removed from the import registry (banned
    // column): employee status is derived server-side from Employee
    // Configuration → Probation & Notice on create.
    F('costCenter', 'Cost Centre', 'text', 0, null, { aliases: ['cost center', 'cost centre', 'cost ctr'] }),
  ]),
  S('Tenure, Probation & Contract', [
    F('probationPeriod', 'Probation Period', 'select', 0, 'probationPeriods', { desc: 'Auto-assigned from Employee Configuration → Probation & Notice when left blank.' }),
    F('confirmationDate', 'Confirmation Date', 'date', 0, null, { desc: 'Auto-calculated from the configured probation months when left blank.' }),
    F('contractStart', 'Contract Start Date', 'date', 0, null, { cond: { f: 'employeeType', in: ['Contract', 'Intern', 'Consultant'] } }),
    F('contractEnd', 'Contract End Date', 'date', 0, null, { cond: { f: 'employeeType', in: ['Contract', 'Intern', 'Consultant'] } }),
    F('noticePeriod', 'Notice Period (days)', 'number', 0, null, { example: '30', min: 0, max: 180, desc: 'Auto-assigned from the Probation & Notice notice table when left blank.' }),
  ]),
  // BUG_390/512 — the old "Company Email & Work Information", "Attendance,
  // Transport & Facilities", "Payroll & Company Statutory" sections carried
  // fields that are NOT part of Add Employee (work phone, LinkedIn, biometric
  // ID, transport, weekly off, pay group, salary template, CTC, tax regime…).
  // Only what HR really maintains in Add Employee stays in the HR template.
  S('Attendance, Payroll & Assets', [
    F('attendancePolicy', 'Attendance Policy', 'select', 0, 'attendancePolicies'),
    F('paymentMode', 'Payment Mode', 'select', 0, 'paymentModes'),
    F('assets', 'Asset Allocation', 'text', 0, null, { aliases: ['assets', 'assets to issue'], example: 'Laptop, ID card' }),
  ]),
  S('Policies & Assignments', [
    F('leavePolicy', 'Leave Policy', 'select', 0, 'leavePolicies'),
  ]),
  // ── Employee-owned sections below are kept in the registry so a file that
  // still carries them is validated and (API-level) imported — they never
  // appear in the HR template / export / Map Fields (owner = 'employee').
  S('Bank Details', [
    // BUG_397 — bank details are filled by the employee in onboarding; in bulk
    // import they are OPTIONAL (never conditionally required on Payment Mode).
    F('accountHolder', 'Account Holder Name', 'text', 0, null, { aliases: ['account holder'] }),
    F('bankName', 'Bank Name', 'select', 0, 'banks', { aliases: ['bank'] }),
    F('accountType', 'Account Type', 'select', 0, 'accountTypes'),
    F('accountNumber', 'Account Number', 'account', 0, null, { aliases: ['bank account', 'account no', 'a/c no'], example: '50100234567890' }),
    F('ifsc', 'IFSC Code', 'ifsc', 0, null, { aliases: ['ifsc'], example: 'HDFC0001234' }),
    // BUG_360/393 — UPI ID removed from the import registry (removed from
    // onboarding; not an HR field).
  ]),
  S('Emergency Contact', [
    F('ecName', 'Emergency Contact Name', 'text', 0, null, { aliases: ['emergency contact', 'emergency name'] }),
    F('ecRelation', 'Emergency Contact Relationship', 'select', 0, 'relationships', { aliases: ['emergency relation'] }),
    F('ecPhone', 'Emergency Contact Phone', 'mobile', 0, null, { aliases: ['emergency phone', 'emergency number'] }),
    F('ecEmail', 'Emergency Contact Email', 'email', 0),
  ]),
  S('Family & Dependents', [
    F('motherName', "Mother's Name", 'text', 0),
    F('spouseName', 'Spouse Name', 'text', 0, null, { cond: { f: 'maritalStatus', in: ['Married'] } }),
    F('childrenCount', 'No. of Children', 'number', 0, null, { min: 0, max: 15 }),
    F('dep1Name', 'Dependent 1 Name', 'text', 0),
    F('dep1Relation', 'Dependent 1 Relationship', 'select', 0, 'relationships'),
    F('dep1Dob', 'Dependent 1 Date of Birth', 'date', 0),
  ]),
  // BUG_362/393 — the Nominees section was removed from onboarding and does
  // not appear in the HR import registry.
  // BUG_363/392/397 — the Statutory (PF / ESI / UAN / Professional Tax)
  // section was removed from onboarding; PAN / Aadhaar / UAN / ESI are
  // employee-owned identity data and must not be in the HR bulk template,
  // sample, export or mapping (privacy).
  S('Overseas / Passport Information', [
    F('passportNumber', 'Passport Number', 'passport', 0, null, { example: 'N1234567' }),
    F('passportExpiry', 'Passport Expiry', 'date', 0, null, { cond: { f: 'passportNumber', filled: true } }),
    F('passportCountry', 'Passport Issuing Country', 'text', 0),
    F('visaType', 'Visa Type', 'select', 0, 'visaTypes'),
    F('visaExpiry', 'Visa Expiry', 'date', 0),
  ]),
  S('Experience & Education', [
    F('qualification', 'Highest Qualification', 'select', 0, 'qualifications', { aliases: ['qualification', 'education'] }),
    F('specialization', 'Specialization', 'text', 0),
    F('institute', 'Institute / University', 'text', 0),
    F('yearOfPassing', 'Year of Passing', 'number', 0, null, { min: 1960, max: 2027 }),
    F('score', 'Score (% / CGPA)', 'text', 0),
    F('prevCompany', 'Previous Company', 'text', 0),
    F('prevDesignation', 'Previous Designation', 'text', 0),
    F('prevFrom', 'Previous Employment From', 'date', 0),
    F('prevTo', 'Previous Employment To', 'date', 0),
    F('totalExperience', 'Total Experience (yrs)', 'number', 0, null, { min: 0, max: 50 }),
    F('bgvStatus', 'Background Verification', 'select', 0, 'bgvStatus'),
  ]),
  S('Documents', [
    F('idProofType', 'ID Proof Type', 'select', 0, 'idProofTypes'),
    F('idProofNumber', 'ID Proof Number', 'text', 0),
    F('offerLetterRef', 'Offer Letter Reference', 'text', 0),
    F('documentsLink', 'Documents Folder Link', 'text', 0, null, { desc: 'Shared drive link; files are attached after creation.' }),
  ]),
  // BUG_390 — Expense Policy / HR Business Partner / Onboarding Workflow are
  // not Add Employee fields and are retired from the HR import registry.
];

// ─── Field ownership (BUG_390–399) ──────────────────────────────────────────
// Employee-owned keys are tagged 'employee'; every other registry field is
// HR-owned ('hr'). Employee-owned fields stay in the registry — validate and
// bulk still ACCEPT them when a file contains them — but they are excluded
// from the HR template, sample, existing-employees export and Map Fields.
const EMPLOYEE_OWNER_KEYS = new Set([
  'dob', 'gender', 'bloodGroup', 'maritalStatus', 'anniversary', 'nationality', 'religion',
  'fatherName', 'physicallyChallenged', 'languages',
  'curAddress1', 'curAddress2', 'curCity', 'curState', 'curPin', 'curCountry',
  'permAddress1', 'permCity', 'permState', 'permPin',
  'accountHolder', 'bankName', 'accountType', 'accountNumber', 'ifsc',
  'ecName', 'ecRelation', 'ecPhone', 'ecEmail',
  'motherName', 'spouseName', 'childrenCount', 'dep1Name', 'dep1Relation', 'dep1Dob',
  'passportNumber', 'passportExpiry', 'passportCountry', 'visaType', 'visaExpiry',
  'qualification', 'specialization', 'institute', 'yearOfPassing', 'score',
  'prevCompany', 'prevDesignation', 'prevFrom', 'prevTo', 'totalExperience', 'bgvStatus',
  'idProofType', 'idProofNumber', 'offerLetterRef', 'documentsLink',
]);

for (const s of BASE_SECTIONS) {
  for (const f of s.fields) {
    f.owner = EMPLOYEE_OWNER_KEYS.has(f.key) ? 'employee' : 'hr';
  }
}

// ─── Registry helpers ────────────────────────────────────────────────────────

export function baseSections(): ImportSection[] {
  return BASE_SECTIONS.map((s) => ({ title: s.title, fields: s.fields.map((f) => ({ ...f })) }));
}

export function baseFields(): ImportField[] {
  return BASE_SECTIONS.flatMap((s) => s.fields.map((f) => ({ ...f, section: s.title }))) as ImportField[];
}

/**
 * HR-owned sections (BUG_390–399) — deep-copied like baseSections().
 * These are the ONLY fields exposed to HR in the bulk-import template,
 * sample file, existing-employees export and the Map Fields step.
 */
export function hrSections(): ImportSection[] {
  return BASE_SECTIONS
    .map((s) => ({
      title: s.title,
      fields: s.fields.filter((f) => f.owner === 'hr').map((f) => ({ ...f, section: s.title })),
    }))
    .filter((s) => s.fields.length > 0);
}

/** Flat HR-owned field list, section titles set (BUG_390–399). */
export function hrFields(): ImportField[] {
  return BASE_SECTIONS.flatMap((s) =>
    s.fields.filter((f) => f.owner === 'hr').map((f) => ({ ...f, section: s.title })),
  );
}

/** Registry ownership of a field key — 'employee' for employee-owned keys, 'hr' otherwise. */
export function fieldOwner(key: string): 'hr' | 'employee' {
  return EMPLOYEE_OWNER_KEYS.has(key) ? 'employee' : 'hr'
}

/** True when the key belongs to an employee-owned (onboarding) field. */
export function isEmployeeOwnedField(key: string): boolean {
  return fieldOwner(key) === 'employee'
}

export function fieldByKey(key: string): ImportField | undefined {
  for (const s of BASE_SECTIONS) {
    const f = s.fields.find((x) => x.key === key);
    if (f) return { ...f, section: s.title } as ImportField;
  }
  return undefined;
}

// ─── Header → field auto-mapping (dice coefficient on bigrams) ─────────────

const norm = (s: unknown) => String(s == null ? '' : s).toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]/g, '');
const normFull = (s: unknown) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');

export function cleanHeader(h: unknown): string {
  return String(h || '').replace(/\*+\s*$/, '').replace(/\s*\*\s*/g, ' ').trim();
}

function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const bg = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const k = s.slice(i, i + 2);
      m.set(k, (m.get(k) || 0) + 1);
    }
    return m;
  };
  const A = bg(a), B = bg(b);
  let inter = 0;
  A.forEach((v, k) => { if (B.has(k)) inter += Math.min(v, B.get(k) as number); });
  return (2 * inter) / (a.length + b.length - 2 || 1);
}

export function matchHeader(
  header: string,
  fields: ImportField[],
): { key: string; status: 'matched' | 'attention'; how: string } | null {
  const h = cleanHeader(header), hn = norm(h), hf = normFull(h);
  if (!hn) return null;
  for (const f of fields) {
    if (normFull(f.label) === hf || norm(f.label) === hn || norm(f.key) === hn) {
      return { key: f.key, status: 'matched', how: 'Exact field name' };
    }
  }
  for (const f of fields) {
    if ((f.aliases || []).some((a) => norm(a) === hn)) return { key: f.key, status: 'matched', how: 'Known alias' };
  }
  let best: ImportField | null = null, score = 0;
  for (const f of fields) {
    const s = Math.max(similarity(hn, norm(f.label)), ...(f.aliases || []).map((a) => similarity(hn, norm(a))));
    if (s > score) { score = s; best = f; }
  }
  if (best && score >= 0.62) {
    return { key: best.key, status: 'attention', how: `Closest match (${Math.round(score * 100)}%) — please confirm` };
  }
  return null;
}

export interface MappingRow {
  col: number;
  header: string;
  key: string;
  status: 'matched' | 'attention' | 'unmatched' | 'skipped';
  how: string;
}

export function autoMap(headers: string[], fields: ImportField[], preset?: Record<string, string> | null): MappingRow[] {
  const used = new Set<string>();
  const out: MappingRow[] = [];
  headers.forEach((h, i) => {
    let m: { key: string; status: 'matched' | 'attention'; how: string } | null = null;
    if (preset && preset[cleanHeader(h)] !== undefined) {
      const k = preset[cleanHeader(h)];
      m = k === '__skip'
        ? { key: '__skip', status: 'matched', how: 'From saved preset' }
        : fields.find((f) => f.key === k)
          ? { key: k, status: 'matched', how: 'From saved preset' }
          : null;
    }
    if (!m) m = matchHeader(h, fields);
    if (m && m.key !== '__skip' && used.has(m.key)) {
      const other = fields.find((f) => f.key === m!.key);
      m = { key: '', status: 'attention', how: `Also looks like "${other?.label || m.key}" — already mapped to another column` };
    }
    if (m && m.key && m.key !== '__skip') used.add(m.key);
    out.push({
      col: i,
      header: cleanHeader(h) || `Column ${i + 1}`,
      key: m ? m.key : '',
      status: m ? (m.status === 'attention' ? 'attention' : m.key === '__skip' ? 'skipped' : 'matched') : 'unmatched',
      how: m ? m.how : 'No matching HRMS field found',
    });
  });
  return out;
}

// ─── Field key → Employee DB column mapping ─────────────────────────────────
// Used by /api/import/validate (diff for update mode) and /api/import/bulk.
//
// Every `col` below is a VERIFIED Employee model column (prisma/schema.prisma).
// Fields without a direct column are validated + reviewed but persisted only
// through a related-table writer (`rel`) or an existing EmployeeCustomField
// definition (key match) — never silently dropped from validation.

export interface DbFieldMap {
  /** direct Employee column */
  col?: string;
  /** related-table writer: qualification | experience | dependent */
  rel?: 'qualification' | 'experience' | 'dependent';
  /**
   * Raw (non-Prisma) Employee column — BUG_390/509: Grade, Sub Department and
   * Skill live in raw columns that Add Employee writes with raw SQL (the
   * Prisma model does not declare them). Same best-effort write here.
   */
  raw?: 'grade' | 'subDept' | 'skill';
  date?: boolean;                   // parse as date
  number?: boolean;
  upper?: boolean;                  // uppercase before save
  digitsOnly?: boolean;             // strip non-digits
  reference?: 'department' | 'designation' | 'branch' | 'company' | 'manager' | 'leavePolicy' | 'attendancePolicy';
}

export const FIELD_TO_DB: Record<string, DbFieldMap> = {
  employeeId: { col: 'employeeId' },
  salutation: { col: 'salutation' },
  firstName: { col: 'firstName' },
  middleName: { col: 'middleName' },
  lastName: { col: 'lastName' },
  // BUG_512 — displayName removed from the import registry (banned column).
  personalEmail: { col: 'personalEmail' },
  mobile: { col: 'phone', digitsOnly: true },
  dob: { col: 'dateOfBirth', date: true },
  gender: { col: 'gender' },
  bloodGroup: { col: 'bloodGroup' },
  maritalStatus: { col: 'maritalStatus' },
  anniversary: { col: 'marriageAnniversary', date: true },
  nationality: { col: 'nationality' },
  religion: { col: 'religion' },
  fatherName: { col: 'fatherName' },
  motherName: { col: 'motherName' },
  spouseName: { col: 'spouseName' },
  childrenCount: { col: 'childrenCount', number: true },
  physicallyChallenged: { col: 'physicallyChallenged' },
  languages: { col: 'languagesKnown' },
  curAddress1: { col: 'address' },
  curCity: { col: 'city' },
  curState: { col: 'state' },
  curPin: { col: 'zipCode', digitsOnly: true },
  curCountry: { col: 'country' },
  doj: { col: 'dateOfJoining', date: true },
  employeeType: { col: 'employeeType' },
  department: { col: 'departmentId', reference: 'department' },
  designation: { col: 'designationId', reference: 'designation' },
  shift: { col: 'shift' },
  reportingManager: { col: 'reportingManagerId', reference: 'manager' },
  workLocation: { col: 'branchId', reference: 'branch' },
  // BUG_390 — workMode / sourceOfHire / workPhone / linkedin / CTC / tax
  // regime / pay group… are not Add Employee fields and were retired from the
  // import registry, so they are no longer written by the import either.
  // BUG_512 — employmentStatus removed from the import registry (banned
  // column; the Employee.employeeStatus column is derived server-side).
  costCenter: { col: 'costCenter' },
  noticePeriod: { col: 'noticePeriodDays', number: true },
  officialEmail: { col: 'email' },
  attendancePolicy: { col: 'attendancePolicyId', reference: 'attendancePolicy' },
  accountHolder: { col: 'accountHolderName' },
  bankName: { col: 'bankName' },
  accountType: { col: 'accountType' },
  accountNumber: { col: 'bankAccountNo', digitsOnly: true },
  ifsc: { col: 'bankIfscCode', upper: true },
  upi: { col: 'upiId' },
  ecName: { col: 'emergencyContactName' },
  ecRelation: { col: 'emergencyContactRelation' },
  ecPhone: { col: 'emergencyContactPhone', digitsOnly: true },
  passportNumber: { col: 'passportNumber', upper: true },
  passportExpiry: { col: 'passportExpiry', date: true },
  pan: { col: 'panNumber', upper: true },
  aadhaar: { col: 'aadhaarNumber', digitsOnly: true },
  leavePolicy: { col: 'leavePolicyId', reference: 'leavePolicy' },
  // ── Raw (non-Prisma) Employee column writers — BUG_390/509 (Add Employee parity) ──
  subdepartment: { raw: 'subDept' },
  grade: { raw: 'grade' },
  skill: { raw: 'skill' },
  // ── Related-table writers ──
  qualification: { rel: 'qualification' },
  institute: { rel: 'qualification' },
  yearOfPassing: { rel: 'qualification', number: true },
  score: { rel: 'qualification' },
  prevCompany: { rel: 'experience' },
  prevDesignation: { rel: 'experience' },
  prevFrom: { rel: 'experience', date: true },
  prevTo: { rel: 'experience', date: true },
  dep1Name: { rel: 'dependent' },
  dep1Relation: { rel: 'dependent' },
  dep1Dob: { rel: 'dependent', date: true },
  // ── Validated / reviewed only (no dedicated Employee column) ──
  // (subdepartment / grade moved to the raw-column writers above)
  employeeSubtype: {},
  probationPeriod: {},
  confirmationDate: {},
  contractStart: {},
  contractEnd: {},
  paymentMode: {},
  assets: {},
  ecEmail: {},
  nameAsAadhaar: {},
  pfApplicable: {},
  uan: {},
  prevPf: {},
  esiApplicable: {},
  esiNumber: {},
  ptApplicable: {},
  ptState: {},
  passportCountry: {},
  visaType: {},
  visaExpiry: {},
  specialization: {},
  totalExperience: {},
  bgvStatus: {},
  idProofType: {},
  idProofNumber: {},
  offerLetterRef: {},
  documentsLink: {},
  // BUG_390/402 — Employee Role is the LOGIN role of the new account (User.role
  // key resolved from Tenant Management roles); it is not an Employee column.
  // (expensePolicy / hrbp / onboardingWorkflow are not Add Employee fields —
  // retired from the registry, BUG_390.)
  employeeRole: {},
};

// ─── Format validators (mirrors the reference engine) ───────────────────────

export const FORMAT: Record<string, { re: RegExp; exp: string; fix: string; up?: boolean; digits?: boolean }> = {
  // BUG_629 — the negative lookahead also rejects the reserved / test TLDs
  // (.example, .test, .invalid, .localhost, .local, .none): joiners with such
  // addresses can never receive the invitation, so the row fails validation.
  email: { re: /^(?!.*\.(?:example|test|invalid|localhost|local|none)$)[^\s@]+@[^\s@]+\.[a-z]{2,}$/i, exp: 'name@domain.com', fix: 'Enter a valid email address, e.g. name@domain.com' },
  pan: { re: /^[A-Z]{5}[0-9]{4}[A-Z]$/, exp: '5 letters + 4 digits + 1 letter (ABCDE1234F)', fix: 'Correct the PAN to the 10-character format ABCDE1234F', up: true },
  aadhaar: { re: /^[2-9][0-9]{11}$/, exp: '12 digits, not starting with 0 or 1', fix: 'Enter the 12-digit Aadhaar number', digits: true },
  uan: { re: /^[0-9]{12}$/, exp: '12 digits', fix: 'Enter the 12-digit UAN', digits: true },
  ifsc: { re: /^[A-Z]{4}0[A-Z0-9]{6}$/, exp: '4 letters + 0 + 6 characters (HDFC0001234)', fix: 'Enter the 11-character IFSC code of the branch', up: true },
  pin: { re: /^[1-9][0-9]{5}$/, exp: '6 digits', fix: 'Enter a 6-digit PIN code', digits: true },
  esi: { re: /^[0-9]{17}$/, exp: '17 digits', fix: 'Enter the 17-digit ESI IP number', digits: true },
  passport: { re: /^[A-Z][0-9]{7}$/, exp: '1 letter + 7 digits (N1234567)', fix: 'Enter the passport number as printed', up: true },
  account: { re: /^[0-9]{9,18}$/, exp: '9–18 digits', fix: 'Enter the bank account number without spaces', digits: true },
  mobile: { re: /^(\+91[ -]?)?[0-9]{10}$/, exp: '10-digit mobile (optionally +91)', fix: 'Enter a 10-digit Indian mobile number' },
  // BUG_507 — relaxed for legacy IDs: any sane 2–19 character code built from
  // letters / digits / dot / underscore / dash is accepted for MANUAL ids in
  // NEW mode (e.g. MARQ-001, RQA001, TECH-078, EMP-MXMXU70J). Blank ids are
  // auto-generated from the configured series and are never format-checked.
  empid: { re: /^[A-Z0-9][A-Z0-9._-]{1,18}$/i, exp: '2–19 characters: letters, digits, dot, underscore or dash (e.g. MARQ-001)', fix: 'Leave blank to auto-generate from the Employee ID series, or use the configured format' },
};

// ─── Employee ID cell helpers (BUG_395/396) ──────────────────────────────────

const AUTO_ID_RE = /^(auto|automatic|automatically|auto[\s-]*generat(e|ed|ion)?|auto[\s-]*assign(ed)?|auto[\s-]*id|generate|generated|system[\s-]*generated|-{1,2}|na|null|none)$/i;

/**
 * True for an Employee ID cell that means "let the system assign the next ID
 * from the Employee Settings series": blank, "Auto", "Auto-generate",
 * "Automatic", "System generated"… Add Employee's Auto mode is the same idea.
 * BUG_395 — "Auto" used to pass the format check and was then saved as a
 * literal Employee ID ("Auto", "Auto-1"…) instead of a real series code.
 */
export function isAutoEmployeeId(v: unknown): boolean {
  const s = String(v == null ? '' : v).trim();
  return !s || AUTO_ID_RE.test(s);
}

/**
 * Normalised Employee ID cell: '' when the cell means auto-generate, else the
 * trimmed manual ID (upper-case, like Add Employee's manual mode).
 */
export function normalizeEmployeeIdCell(v: unknown): string {
  const s = String(v == null ? '' : v).trim();
  return isAutoEmployeeId(s) ? '' : s.toUpperCase();
}

/** Employment-type vocabulary: dropdown label ("Full-time") → DB value ("full_time"). */
export const EMPLOYEE_TYPE_DB: Record<string, string> = {
  'full-time': 'full_time', fulltime: 'full_time', 'part-time': 'part_time', parttime: 'part_time',
  contract: 'contract', intern: 'intern', consultant: 'consultant', temporary: 'temporary',
};

export function employeeTypeToDb(v: unknown): string {
  const raw = String(v == null ? '' : v).trim();
  const low = raw.toLowerCase();
  return EMPLOYEE_TYPE_DB[low] || low.replace(/\s+/g, '_');
}

/** DB employment-type value → the dropdown label used in the template / export. */
const EMPLOYEE_TYPE_LABEL: Record<string, string> = {
  full_time: 'Full-time', part_time: 'Part-time', contract: 'Contract', intern: 'Intern',
  consultant: 'Consultant', temporary: 'Temporary',
};

export function employeeTypeToLabel(v: unknown): string {
  const low = String(v == null ? '' : v).toLowerCase();
  return EMPLOYEE_TYPE_LABEL[EMPLOYEE_TYPE_DB[low] || low] || String(v ?? '');
}

// ─── Date helpers (shared by validate + bulk routes) ────────────────────────

export function parseImportDate(v: unknown): Date | null | 'bad' {
  if (v == null || String(v).trim() === '') return null;
  if (v instanceof Date && !isNaN(v.getTime())) return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  const s = String(v).trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 864e5);
    return isNaN(d.getTime()) ? 'bad' : d;
  }
  let m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) {
    const d = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])));
    return d.getUTCDate() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 ? d : 'bad';
  }
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) {
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return d.getUTCDate() === Number(m[3]) ? d : 'bad';
  }
  m = s.match(/^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -](\d{4})$/);
  if (m) {
    const mi = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase());
    if (mi >= 0) return new Date(Date.UTC(Number(m[3]), mi, Number(m[1])));
  }
  const d2 = new Date(s);
  return isNaN(d2.getTime()) ? 'bad' : d2;
}

export function fmtImportDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()}`;
}

export function condMet(f: ImportField, rec: Record<string, string>): boolean {
  if (!f.cond) return true;
  const v = rec[f.cond.f];
  if (f.cond.filled) return v != null && String(v).trim() !== '';
  return (f.cond.in || []).includes(String(v || ''));
}

export function condText(f: ImportField): string {
  if (!f.cond) return '';
  const p = fieldByKey(f.cond.f);
  const l = p ? p.label : f.cond.f;
  return f.cond.filled ? `when ${l} is provided` : `when ${l} = ${(f.cond.in || []).join(' / ')}`;
}

/** Count summary used by the template card ("127 fields in 17 sections · 41 mandatory · 13 conditional"). */
export function schemaCounts(sections: ImportSection[]) {
  const fields = sections.flatMap((s) => s.fields);
  return {
    fields: fields.length,
    sections: sections.length,
    mandatory: fields.filter((f) => f.req && !f.cond).length,
    conditional: fields.filter((f) => f.req && f.cond).length,
  };
}

// ─── Employee ID policies from Employee Settings (BUG_395/396/399) ───────────

/** Fixed policy text — shared by /api/import/validate (report) and /api/import/bulk (row error). */
export const AUTO_CODES_OFF_ERROR = 'Employee ID is required — "Auto-generate employee codes for blank rows" is OFF in Employee Settings → Bulk Operations';
export const AUTO_CODES_OFF_FIX = 'Fill the Employee ID column, or switch "Auto-generate employee codes for blank rows" ON in Employee Settings → Bulk Operations';

/** True when Bulk Operations lets blank Employee ID cells take the next series code. */
export function autoCodesEnabled(bulk: { autoCodes?: boolean } | null | undefined): boolean {
  return !bulk || bulk.autoCodes !== false;
}

/**
 * BUG_395/399 — a TYPED (manual) Employee ID is reported (as a WARNING, never
 * a blocker — BUG_395: only a malformed ID is an error) when Employee Settings
 * → Employee Code does not allow manual IDs: the section's "Allow manual
 * override" switch hides the option in Add Employee, and the series' own
 * "Allow manual override" flag is what Add Employee's create API enforces.
 * Returns the message when the typed ID is outside the settings, else null.
 * Blank cells and update-mode match keys are never checked.
 */
export function manualEmployeeIdNotice(
  sectionManualAllowed: boolean,
  series: Pick<SeriesRow, 'name' | 'allowManual'> | null,
  manualId: string | null | undefined,
): string | null {
  const id = String(manualId || '').trim();
  if (!id) return null;
  if (!sectionManualAllowed) {
    return `Manual Employee ID "${id}" — "Allow manual override" is OFF in Employee Settings → Employee Code, so Add Employee would not let HR type an ID`;
  }
  if (series && series.allowManual !== true) {
    return `Manual Employee ID "${id}" — the "${series.name}" series has "Allow manual override" OFF (Employee Settings → Employee Code), so Add Employee would not let HR type an ID`;
  }
  return null;
}
export const MANUAL_ID_FIX = 'Leave the Employee ID cell blank to auto-generate the next code from the series, or enable "Allow manual override" in Employee Settings → Employee Code';

// ─── Settings-aware schema bundle (BUG_390–399) ───────────────────────────────
// Shared by /api/import/schema (Map Fields + validation overrides), the
// template workbook (columns / Required flags / Dropdown Values) and the
// existing-employees export, so the three never drift apart.

/** Grade code from a designation level — same rule as Company → Grades / Add Employee. */
const gradeCodeOf = (level: number): string => (level <= 1 ? 'E1' : level === 2 ? 'E2' : level === 3 ? 'E3' : level >= 4 ? 'M1' : `L${level}`);

/** Shift names shown when the tenant has no shift master rows yet (Attendance → Shifts is the source otherwise). */
export const DEMO_SHIFTS = ['General (9:30-18:30)', 'Morning (6-15)', 'Night (21-6)', 'Flexible'];

/**
 * Minimal structural view of the tenant DB this builder reads. The real
 * PrismaClient is structurally compatible (method parameters are bivariant), so
 * no cast is needed at the call sites; the module stays free of generated-client
 * imports.
 */
type ReadDelegate = { findMany(args: unknown): Promise<unknown[]> };
export type ImportSchemaDb = {
  company: ReadDelegate;
  branch: ReadDelegate;
  department: ReadDelegate;
  designation: ReadDelegate;
  employee: ReadDelegate;
  leavePolicyRule: ReadDelegate;
  attendancePolicyConfig: ReadDelegate;
  employeeMasterItem: ReadDelegate;
  role: ReadDelegate;
  shift: ReadDelegate;
  employeeCodeSeries: ReadDelegate;
  employeeModuleSetting: { findMany(args: unknown): Promise<{ section: string; value: string }[]> };
};

/** Employee Settings flags the Bulk Import UI / routes act on (BUG_399). */
export interface ImportSettings {
  /** Bulk Operations → Auto-generate employee codes for blank rows (BUG_395) */
  autoCodes: boolean;
  /** Bulk Operations → Send invites automatically after import (BUG_402) */
  autoInvite: boolean;
  /** Bulk Operations → Validate all rows before committing (UI surfaces it as a warning on partial imports) */
  validateFirst: boolean;
  /** Bulk Operations card: Import enabled + max rows per batch */
  importEnabled: boolean;
  importMaxRows: number;
  /** Bulk Operations card: Update enabled + max rows per batch */
  updateEnabled: boolean;
  updateMaxRows: number;
  /** Employee Code → Allow manual override (typed IDs in Add Employee) */
  manualIds: boolean;
}

export interface ImportSchemaBundle {
  /** Full registry with the tenant's profile_fields overrides (HR + employee-owned keys) */
  sections: ImportSection[];
  counts: ReturnType<typeof schemaCounts>;
  /** Same counts over the HR-owned subset only (the template / Map Fields) */
  hrCounts: ReturnType<typeof schemaCounts>;
  masters: Record<string, string[]>;
  settings: ImportSettings;
}

/** Apply the Employee Settings profile_fields overrides over the HR-owned registry fields. */
export function applyProfileFieldOverrides(
  overrides: Record<string, { req?: boolean; vis?: boolean; lock?: boolean; stage?: string }>,
): ImportSection[] {
  return BASE_SECTIONS.map((s) => ({
    title: s.title,
    fields: s.fields
      .map((f): ImportField & { enabled?: boolean } => {
        // BUG_397 — overrides drive the HR BULK IMPORT, so they apply ONLY to
        // HR-owned fields; employee-owned details keep the registry defaults
        // (their "mandatory" belongs to onboarding, not to the HR file).
        const o = f.owner === 'hr' ? overrides[f.label] : undefined;
        if (!o) return { ...f, enabled: true };
        const out: ImportField & { enabled?: boolean } = { ...f, enabled: true };
        // A system-locked row, or one staged outside "At Creation (HR)", is not
        // an at-creation requirement — its req override is ignored.
        const atCreation = !o.lock && (!o.stage || o.stage === 'At Creation (HR)');
        if (atCreation && o.req !== undefined) out.req = !!o.req;
        if (o.vis === false) out.enabled = false;
        return out;
      })
      .filter((f) => f.enabled !== false),
  })).filter((s) => s.fields.length > 0);
}

/** Override rows keyed by field LABEL from the merged Employee Module rules (profile_fields). */
export function profileFieldOverrides(rules: { profileFields?: unknown } | null): Record<string, { req?: boolean; vis?: boolean; lock?: boolean; stage?: string }> {
  const overrides: Record<string, { req?: boolean; vis?: boolean; lock?: boolean; stage?: string }> = {};
  const pf = rules?.profileFields as { sections?: Record<string, { n: string; req?: boolean; vis?: boolean; lock?: boolean; stage?: string }[]> } | undefined;
  if (pf?.sections) {
    for (const rows of Object.values(pf.sections)) {
      for (const row of rows || []) {
        if (row?.n && !overrides[row.n]) overrides[row.n] = row;
      }
    }
  }
  return overrides;
}

/**
 * Build the settings-aware schema bundle for a tenant (BUG_390–399):
 *   • registry + profile_fields overrides (required / visible at creation)
 *   • LIVE masters (Company module departments / designations / branches, grades,
 *     Employee Configuration employment types / sub types / sub departments /
 *     grades, Tenant Management roles, Attendance shifts, policies)
 *   • Bulk Operations / Employee Code flags the import acts on
 * `db === null` (no token) → base registry + static masters, default settings.
 */
export async function buildImportSchema(db: ImportSchemaDb | null, tenantId: string | null): Promise<ImportSchemaBundle> {
  // Company → CompanyGroup.tenantId; company-scoped masters go through their `company` relation
  const TENANT_GROUP = { companyGroup: { tenantId } };
  const TENANT_COMPANY = { company: { companyGroup: { tenantId } } };
  const settings: ImportSettings = {
    autoCodes: true, autoInvite: false, validateFirst: true,
    importEnabled: true, importMaxRows: 0, updateEnabled: true, updateMaxRows: 0,
    manualIds: false,
  };
  const masters: Record<string, string[]> = { ...DEFAULT_MASTERS, shifts: [...DEMO_SHIFTS] };

  if (db && tenantId) {
    // ── Employee Settings (cached, merged over defaults) ──
    let rules: Awaited<ReturnType<typeof getEmpModuleRules>> | null = null;
    try {
      rules = await getEmpModuleRules(db as unknown as Parameters<typeof getEmpModuleRules>[0], tenantId);
    } catch { /* config optional — defaults stand */ }
    const overrides = profileFieldOverrides(rules);
    if (rules) {
      const bulk = rules.bulkOperations;
      settings.autoCodes = bulk?.autoCodes !== false;
      settings.autoInvite = !!bulk?.autoInvite;
      settings.validateFirst = bulk?.validateFirst !== false;
      const importOp = bulkOpConfig(bulk, 'import');
      settings.importEnabled = !!importOp?.enabled;
      settings.importMaxRows = Number(importOp?.maxRows) || 0;
      const updateOp = bulkOpConfig(bulk, 'update');
      settings.updateEnabled = !!updateOp?.enabled;
      settings.updateMaxRows = Number(updateOp?.maxRows) || 0;
      settings.manualIds = rules.employeeCode?.manual !== false;
    }

    // ── LIVE masters (Company module is the source; Employee Configuration
    //    masters + Tenant Management roles complete the Add Employee set) ──
    // Structural delegates return unknown[]; each live list is typed once here.
    const rows = async <T>(p: Promise<unknown>): Promise<T[]> => (await p.catch(() => [])) as T[];
    const [companies, branches, departments, designations, employees, leavePolicies, attendancePolicies, configEmpTypes, configSubTypes, configSubDepts, configGrades, tenantRoles, shifts] = await Promise.all([
      rows<{ name: string }>(db.company.findMany({ where: TENANT_GROUP, select: { name: true }, orderBy: { name: 'asc' } })),
      rows<{ name: string }>(db.branch.findMany({ where: { company: { companyGroup: { tenantId } }, status: 'active' }, select: { name: true }, orderBy: { name: 'asc' } })),
      rows<{ name: string }>(db.department.findMany({ where: { company: { companyGroup: { tenantId } }, status: 'active' }, select: { name: true }, orderBy: { name: 'asc' } })),
      rows<{ title: string; level: number; department: { name: string } }>(db.designation.findMany({
        where: { department: { company: { companyGroup: { tenantId } } }, status: 'active' },
        select: { title: true, level: true, department: { select: { name: true } } },
        orderBy: { title: 'asc' },
      })),
      rows<{ firstName: string; lastName: string; employeeId: string }>(db.employee.findMany({ select: { firstName: true, lastName: true, employeeId: true }, orderBy: { firstName: 'asc' }, take: 2000 })),
      rows<{ name: string }>(db.leavePolicyRule.findMany({ where: TENANT_COMPANY, select: { name: true }, orderBy: { name: 'asc' } })),
      rows<{ name: string }>(db.attendancePolicyConfig.findMany({ where: TENANT_COMPANY, select: { name: true }, orderBy: { name: 'asc' } })),
      configMasterNames(db, 'employment_type'),
      configMasterNames(db, 'employee_sub_type'),
      configMasterNames(db, 'sub_department'),
      configMasterNames(db, 'grade'),
      rows<{ key: string; name: string }>(db.role.findMany({
        where: { OR: [{ tenantId }, { tenantId: null }], status: 'active' },
        select: { key: true, name: true },
        orderBy: { level: 'asc' },
        take: 300,
      })),
      rows<{ name: string }>(db.shift.findMany({ where: { company: { companyGroup: { tenantId } }, status: 'active' }, select: { name: true }, orderBy: { name: 'asc' }, take: 300 })),
    ]);
    const union = (base: string[], extra: string[]): string[] => [...new Set([...base, ...extra].map((s) => String(s || '').trim()).filter(Boolean))];
    // Grades page (/company/grades) derives the grade master from designation
    // levels — mirror that here (same E1/E2/E3/M1 codes as Company → Grades and
    // the Add Employee form) so Import dropdowns match the Company module.
    const grades = union([...new Set(designations.map((d) => gradeCodeOf(Number(d.level) || 1)))].sort(), configGrades);
    const subdepartments = union([...new Set(designations.map((d) => d.department?.name).filter(Boolean))] as string[], configSubDepts);
    const liveShifts = shifts.map((s) => s.name).filter(Boolean);
    Object.assign(masters, {
      legalEntities: companies.map((c) => c.name),
      branches: branches.map((b) => b.name),
      departments: departments.map((d) => d.name),
      designations: designations.map((d) => d.title),
      grades,
      subdepartments,
      employees: employees.map((e) => `${e.firstName} ${e.lastName} (${e.employeeId})`.trim()),
      leavePolicies: leavePolicies.map((p) => p.name),
      attendancePolicies: attendancePolicies.map((p) => p.name),
      // Attendance → Shifts is the source; the demo list only while none exist
      shifts: liveShifts.length ? liveShifts : [...DEMO_SHIFTS],
      // BUG_390/399 — Employee Configuration masters + Tenant Management roles
      employeeTypes: union(DEFAULT_MASTERS.employeeTypes, configEmpTypes),
      employeeSubtypes: union(DEFAULT_MASTERS.employeeSubtypes, configSubTypes),
      // role NAMES and KEYS from Tenant Management; the import resolves a cell by
      // role name OR role key
      employeeRoles: union(tenantRoles.map((r) => r.name || ''), tenantRoles.map((r) => r.key)),
    });

    const sections = applyProfileFieldOverrides(overrides);
    return { sections, counts: schemaCounts(sections), hrCounts: schemaCounts(hrSectionsOf(sections)), masters, settings };
  }

  const sections = baseSections();
  return { sections, counts: schemaCounts(sections), hrCounts: schemaCounts(hrSectionsOf(sections)), masters, settings };
}

/** Active names of an Employee Configuration master type (all company scopes + tenant-wide). */
async function configMasterNames(db: Pick<ImportSchemaDb, 'employeeMasterItem'>, type: string): Promise<string[]> {
  try {
    const rows = await db.employeeMasterItem.findMany({
      where: { type, status: 'active' },
      select: { name: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      take: 500,
    }) as { name: string }[];
    return [...new Set(rows.map((r) => r.name).filter(Boolean))];
  } catch {
    return []; // table / model not available in this DB — static defaults stand
  }
}

/** HR-owned subset of already-merged sections (empty sections dropped). */
export function hrSectionsOf(sections: ImportSection[]): ImportSection[] {
  return sections
    .map((s) => ({ title: s.title, fields: s.fields.filter((f) => (f.owner || fieldOwner(f.key)) === 'hr').map((f) => ({ ...f, section: s.title })) }))
    .filter((s) => s.fields.length > 0);
}
