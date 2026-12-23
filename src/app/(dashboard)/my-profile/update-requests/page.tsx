/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: employee / API payloads are consumed as any (kept surgical; no runtime change) */
'use client';
/**
 * Update Requests (ESS) — bug-sheet fixes HRMS_BUG_379–389.
 *
 *  • BUG_379/380 — Health and Statutory sections are REMOVED (they were
 *    removed from onboarding, so they are not editable here either).
 *  • BUG_381 — Driving Licence removed from Identification; Voter ID stays
 *    because it is part of the onboarding Identification block.
 *  • BUG_382 — Personal Details now lists exactly the editable onboarding
 *    Personal fields (Middle Name, DOB, Gender, Marital Status, Suffix, Alias,
 *    Nationality, Place of Birth, Religion, Father/Husband Name, Mother Name,
 *    No. of Children). Mobile moved to the Contact section; Spouse to Family.
 *  • BUG_383 — "Value on record" shows the ACTUAL saved value from the
 *    employee record / onboarding sections ('Not provided' when empty).
 *  • BUG_384 — "Set by HR" lists every HR-entered value (Employee ID,
 *    Salutation, DOJ, Manager, Company, Branch, Grade…) exactly as in Add
 *    Employee, read-only where HR owns the field.
 *  • BUG_385 — master-data fields (Department, Designation, Reporting
 *    Manager, Company / Legal Entity, Branch) are dropdowns fed live from the
 *    company masters — free text can no longer be requested.
 *  • BUG_386 — Family & Dependents, Contact and Documents sections are now
 *    available; Experience & Education support multiple entries.
 *  • BUG_387 — every section shows a consistent approval badge
 *    (HR approval vs auto-applied).
 *  • BUG_388 — the proof-document rule is explicit per section and Submit is
 *    blocked (with a message) when a required proof is not uploaded.
 *  • BUG_389 — dates are entered/displayed as dd/mm/yyyy.
 */
import { useState, useEffect, useMemo, type SyntheticEvent, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Icon, Avatar, Status, Btn, PageHeader, Card, Field, Textarea,
  Section, Grid, Tabs, Timeline, Dropzone, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { gradeCode } from '@/components/company/useCompanyData';
import { fileToProfilePhotoDataUrl } from '@/lib/profile-photo';
import { validatePhone } from '@/lib/validators';
import '../portal-me-styles.css';
import '../portal-styles.css';

// ─── Helpers ───────────────────────────────────────────────────────────────

function fmtDMY(d: any): string {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(dt.getDate())}/${p(dt.getMonth() + 1)}/${dt.getFullYear()}`;
}

function isoFromDMY(s: string): string | null {
  const str = String(s || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10); // already ISO (onboarding saved dates)
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(str);
  if (!m) return null;
  const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

// Display helper: shows dd/mm/yyyy whether the stored value is ISO or already d/m/y
function dispDate(v: any): string {
  if (!v) return '';
  return /^\d{2}\/\d{2}\/\d{4}$/.test(String(v)) ? String(v) : fmtDMY(v);
}

// ─── BUG_441 — client-side validation for the New Request form ─────────────
const MISSING = 'Not provided';

/** 10-digit Indian mobile (accepts +91 / leading 0); returns the local 10 digits or an error. */
function mobileTenDigits(raw: string): { ok: true; digits: string } | { ok: false; error: string } {
  const checked = validatePhone(raw);
  if (!checked.valid) return { ok: false, error: checked.error || 'Mobile number must be 10 digits' };
  const local = (checked.normalized || '').replace('+91', '');
  if (!/^\d{10}$/.test(local)) return { ok: false, error: 'Mobile number must be 10 digits' };
  return { ok: true, digits: local };
}

/** Date of birth must be in the past, at least 18 years ago and before the Date of Joining. */
function dateOfBirthError(iso: string | null, dateOfJoining: unknown): string | null {
  if (!iso) return 'Enter the date of birth as dd/mm/yyyy';
  const dob = new Date(iso);
  if (isNaN(dob.getTime())) return 'Enter the date of birth as dd/mm/yyyy';
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  if (dob >= today) return 'Date of birth must be a date in the past';
  const eighteenYearsAgo = new Date(today.getFullYear() - 18, today.getMonth(), today.getDate());
  if (dob > eighteenYearsAgo) return 'Date of birth must be at least 18 years before today';
  const doj = dateOfJoining ? new Date(String(dateOfJoining)) : null;
  if (doj && !isNaN(doj.getTime()) && dob >= doj) return 'Date of birth must be before your Date of Joining';
  return null;
}

// Photo request rows store the image itself; only these are rendered as thumbnails.
const PHOTO_FIELD = 'profilePhoto';
function isPhotoRequest(r: { fieldName?: string | null }): boolean {
  return r.fieldName === PHOTO_FIELD;
}

// BUG_445 — request statuses as the ESS lists them. 'applied' is ONLY produced
// by the low-risk self-service path, so it reads "Auto-applied"; a reviewer
// decision stays 'approved' and lists under the Approved tab.
const STATUS_LABEL: Record<string, string> = {
  pending: 'Pending', approved: 'Approved', applied: 'Auto-applied', rejected: 'Rejected',
  cancelled: 'Withdrawn', needs_correction: 'Needs correction', draft: 'Draft',
};

const EMP_TYPE_LABELS: Record<string, string> = {
  full_time: 'Permanent (Full-time)', permanent: 'Permanent', probation: 'Probation',
  part_time: 'Part-time', contract: 'Contract', casual: 'Casual', apprentice: 'Apprentice',
  intern: 'Intern', trainee: 'Trainee', consultant: 'Consultant',
};

const CATEGORY_POST: Record<string, string> = {
  set_by_hr: 'employment',
  personal: 'personal',
  identification: 'kyc',
  contact: 'contact',
  address: 'contact',
  emergency: 'contact',
  bank: 'financial',
  overseas: 'kyc',
};

const CATEGORY_LABELS: Record<string, string> = {
  contact: 'Contact & Address',
  personal: 'Personal Details',
  employment: 'Job & Employment',
  financial: 'Bank Details',
  kyc: 'Identification & KYC',
  system: 'HR-owned record',
  profile_section: 'Profile section edit',
  profile_photo: 'Profile Photo',
};

// ─── Field / category model ────────────────────────────────────────────────

type Opt = { value: string; label: string };
type FieldDef = {
  label: string;          // display label
  col: string | null;     // real Employee column key — null ⇒ display-only row
  v: string;              // value on record (already formatted)
  major?: boolean;        // change needs HR approval + proof
  opts?: Opt[];           // dropdown options (value = what is sent)
  type?: 'text' | 'date' | 'number';
  lockNote?: string;      // shown when the field is intentionally not requestable
};
type CatDef = {
  k: string;              // internal key
  name: string;           // display name
  ic: string;
  by: 'HR' | 'You';
  src: string;
  note?: string;
  doc?: { text: string; requiredFor: 'any' | 'major' | 'none' };
  section?: 'family' | 'experience' | 'documents';   // section-request categories
  photo?: boolean;                     // BUG_409 — profile-photo upload category
  fields: FieldDef[];
};

const PROVIDER = (v: unknown): string => {
  const s = v === undefined || v === null ? '' : String(v).trim();
  return s === '' ? 'Not provided' : s;
};

function buildCats(me: any, secMap: Record<string, any>, masters: any): CatDef[] {
  const personal = secMap.personal || {};
  const address = secMap.address || {};
  const bank = secMap.bank || {};
  const emergency = secMap.emergency || {};
  const overseas = secMap.overseas || {};

  const deptName = me?.department?.name || PROVIDER(null);
  const desigTitle = me?.designation?.title || PROVIDER(null);
  const branchName = me?.branch?.name || PROVIDER(null);
  const mgrName = me?.reportingManager
    ? `${me.reportingManager.firstName || ''} ${me.reportingManager.lastName || ''}`.trim() || 'Not provided'
    : 'Not provided';
  // BUG_384 — Company / Legal Entity comes from Employee.companyId first (what
  // HR picked in Add Employee); the company mapping is only a fallback, so
  // companyId-only entries no longer show "Not provided".
  const companyName = me?.company?.name || me?.companyMappings?.[0]?.company?.name || PROVIDER(null);
  const desigLevel = Number(me?.designation?.level ?? me?.designation?.lvl ?? NaN);
  // BUG_384 — Grade is whatever HR entered in Add Employee (raw column);
  // the designation-level code is only a fallback when no grade was set.
  const grade = String(me?.grade || '').trim() || (!isNaN(desigLevel) ? gradeCode(desigLevel) : '');
  // BUG_368/453 — Skill and Employee Sub Type are Add-Employee fields (raw columns).
  const skill = PROVIDER(me?.skill);
  const subType = PROVIDER(me?.employeeSubType || me?.subType);

  const empTypeVal = String(me?.employeeType || 'full_time');

  const cats: CatDef[] = [
    {
      k: 'set_by_hr', name: 'Set by HR', ic: 'briefcase', by: 'HR',
      src: `Add Employee · entered by HR · Employee ID ${PROVIDER(me?.employeeId)}`,
      note: 'Corrections only — HR checks the change against your offer letter and appointment records.',
      doc: { text: 'Offer letter or supporting proof (optional)', requiredFor: 'major' },
      fields: [
        { label: 'Employee ID', col: null, v: PROVIDER(me?.employeeId), lockNote: 'Assigned by HR from the employee ID series' },
        { label: 'Salutation', col: null, v: PROVIDER(me?.salutation || personal.salutation), lockNote: 'Part of your HR record' },
        { label: 'First Name', col: null, v: PROVIDER(me?.firstName), lockNote: 'Locked for self-service — contact HR to change' },
        { label: 'Last Name', col: null, v: PROVIDER(me?.lastName), lockNote: 'Locked for self-service — contact HR to change' },
        { label: 'Date of Joining', col: null, v: fmtDMY(me?.dateOfJoining) || 'Not provided', lockNote: 'Owned by HR' },
        { label: 'Work Email ID', col: null, v: PROVIDER(me?.email), lockNote: 'Managed by IT/HR' },
        { label: 'Grade', col: null, v: grade || 'Not provided', lockNote: 'As set by HR in Add Employee' },
        { label: 'Skill', col: null, v: skill, lockNote: 'As set by HR in Add Employee' },
        { label: 'Employee Sub Type', col: null, v: subType, lockNote: 'As set by HR in Add Employee' },
        {
          label: 'Employment Type', col: 'employeeType', v: EMP_TYPE_LABELS[empTypeVal] || empTypeVal, major: true,
          opts: Object.entries(EMP_TYPE_LABELS).filter(([k]) => k !== empTypeVal).map(([value, label]) => ({ value, label })),
        },
        {
          label: 'Department', col: 'departmentId', v: deptName, major: true,
          opts: (masters.departments || []).filter((d: any) => d.name !== deptName).map((d: any) => ({ value: d.name, label: d.name })),
        },
        {
          label: 'Designation', col: 'designationId', v: desigTitle, major: true,
          opts: (masters.designations || []).filter((d: any) => (d.title || d.name) !== desigTitle).map((d: any) => ({ value: d.title || d.name, label: d.title || d.name })),
        },
        {
          label: 'Reporting Manager', col: 'reportingManagerId', v: mgrName, major: true,
          opts: (masters.employees || [])
            .filter((e: any) => e.id !== me?.id)
            .map((e: any) => ({ value: `${e.firstName || ''} ${e.lastName || ''}`.trim(), label: `${e.firstName || ''} ${e.lastName || ''}`.trim() }))
            .filter((o: Opt) => o.value && o.value !== mgrName),
        },
        {
          label: 'Company / Legal Entity', col: 'companyId', v: companyName, major: true,
          opts: (masters.companies || []).filter((c: any) => c.name !== companyName).map((c: any) => ({ value: c.name, label: c.name })),
        },
        {
          label: 'Branch / Work Location', col: 'branchId', v: branchName, major: true,
          opts: (masters.branches || []).filter((b: any) => b.name !== branchName).map((b: any) => ({ value: b.name, label: b.name })),
        },
      ],
    },
    {
      k: 'profile_photo', name: 'Profile Photo', ic: 'camera', by: 'You',
      src: 'My Profile · profile photo',
      note: 'Pick a JPG or PNG up to 5 MB. The new photo is shown to HR next to your current one and goes live only after approval.',
      doc: { text: 'No proof needed — the photo itself is the request', requiredFor: 'none' },
      photo: true,
      fields: [],
    },
    {
      k: 'personal', name: 'Personal Details', ic: 'user', by: 'You',
      src: 'ESS onboarding · Personal section',
      doc: { text: 'Proof for DOB / marital status / nationality changes (required if those are changed)', requiredFor: 'major' },
      fields: [
        { label: 'Middle Name', col: 'middleName', v: PROVIDER(me?.middleName || personal.middleName) },
        { label: 'Date of Birth', col: 'dateOfBirth', v: fmtDMY(me?.dateOfBirth || personal.dob) || 'Not provided', major: true, type: 'date' },
        {
          label: 'Gender', col: 'gender', v: PROVIDER(me?.gender || personal.gender), major: true,
          opts: ['Female', 'Male', 'Other'].filter(x => x !== PROVIDER(me?.gender || personal.gender)).map(x => ({ value: x, label: x })),
        },
        {
          label: 'Marital Status', col: 'maritalStatus', v: PROVIDER(me?.maritalStatus || personal.maritalStatus), major: true,
          opts: ['Single', 'Married', 'Divorced', 'Widowed'].filter(x => x !== PROVIDER(me?.maritalStatus || personal.maritalStatus)).map(x => ({ value: x, label: x })),
        },
        { label: 'Suffix', col: 'suffix', v: PROVIDER(personal.suffix) },
        { label: 'Alias', col: 'alias', v: PROVIDER(personal.alias) },
        {
          label: 'Nationality', col: 'nationality', v: PROVIDER(me?.nationality || personal.nationality), major: true,
          opts: ['Indian', 'Other'].filter(x => x !== PROVIDER(me?.nationality || personal.nationality)).map(x => ({ value: x, label: x })),
        },
        { label: 'Place of Birth', col: 'placeOfBirth', v: PROVIDER(personal.placeOfBirth) },
        {
          label: 'Religion', col: 'religion', v: PROVIDER(me?.religion || personal.religion),
          opts: ['Hinduism', 'Islam', 'Christianity', 'Sikhism', 'Buddhism', 'Jainism', 'Other', 'Prefer not to say'].filter(x => x !== PROVIDER(me?.religion || personal.religion)).map(x => ({ value: x, label: x })),
        },
        { label: 'Father / Husband Name', col: 'fatherName', v: PROVIDER(me?.fatherName || personal.fatherName) },
        { label: 'Mother Name', col: 'motherName', v: PROVIDER(me?.motherName || personal.motherName) },
        { label: 'No. of Children', col: 'childrenCount', v: PROVIDER(me?.childrenCount ?? personal.childrenCount), type: 'number' },
      ],
    },
    {
      k: 'identification', name: 'Identification', ic: 'idcard', by: 'You',
      src: 'ESS onboarding · Personal section · Identification details',
      doc: { text: 'Updated Aadhaar / PAN card copy — REQUIRED for Aadhaar / PAN changes', requiredFor: 'any' },
      fields: [
        { label: 'Aadhaar Number', col: 'aadhaarNumber', v: PROVIDER(me?.aadhaarNumber || personal.aadhaar), major: true },
        { label: 'Name as on Aadhaar', col: null, v: PROVIDER(personal.aadhaarName), lockNote: 'Stored with your onboarding profile — include it in Remarks' },
        { label: 'PAN Number', col: 'panNumber', v: PROVIDER(me?.panNumber || personal.pan), major: true },
        { label: 'Name as on PAN', col: null, v: PROVIDER(personal.panName), lockNote: 'Stored with your onboarding profile — include it in Remarks' },
        { label: 'Voter ID', col: null, v: PROVIDER(personal.voterId), lockNote: 'Stored with your onboarding profile — include it in Remarks' },
      ],
    },
    {
      k: 'contact', name: 'Contact', ic: 'phone', by: 'You',
      src: 'ESS onboarding · Address section · Contact fields',
      fields: [
        { label: 'Mobile Number', col: 'phone', v: PROVIDER(me?.phone || address.mobile) },
        { label: 'Alternate Phone', col: 'alternatePhone', v: PROVIDER(me?.alternatePhone) },
        { label: 'Personal Email ID', col: 'personalEmail', v: PROVIDER(me?.personalEmail || address.personalEmail) },
      ],
    },
    {
      k: 'address', name: 'Address', ic: 'building', by: 'You',
      src: 'ESS onboarding · Address section',
      doc: { text: 'Address proof — rent agreement / utility bill (optional)', requiredFor: 'none' },
      fields: [
        { label: 'Current Address Line 1', col: 'currentAddress', v: PROVIDER(me?.currentAddress || address.currAddress1) },
        { label: 'Current City', col: 'currentCity', v: PROVIDER(me?.currentCity || address.currCity) },
        { label: 'Current State', col: 'currentState', v: PROVIDER(me?.currentState || address.currState) },
        { label: 'Current PIN Code', col: 'currentZipCode', v: PROVIDER(me?.currentZipCode || address.currPincode), type: 'number' },
        { label: 'Current Country', col: 'currentCountry', v: PROVIDER(me?.currentCountry || address.currCountry) },
        { label: 'Permanent Address', col: null, v: PROVIDER([address.permAddress1, address.permAddress2, address.permAddress3].filter(Boolean).join(', ') || me?.address), lockNote: 'Stored with your onboarding profile — include the corrected address in Remarks' },
      ],
    },
    {
      k: 'bank', name: 'Bank Details', ic: 'briefcase', by: 'You',
      src: 'ESS onboarding · Bank section',
      doc: { text: 'Cancelled cheque / passbook — REQUIRED for any bank change', requiredFor: 'any' },
      fields: [
        { label: 'Account Holder Name', col: 'accountHolderName', v: PROVIDER(me?.accountHolderName || bank.accountHolderName).toUpperCase(), major: true },
        { label: 'Bank Name', col: 'bankName', v: PROVIDER(me?.bankName || bank.bankName), major: true },
        {
          label: 'Account Type', col: 'accountType', v: PROVIDER(me?.accountType || bank.accountType), major: true,
          opts: ['Savings', 'Current', 'Salary'].filter(x => x.toLowerCase() !== PROVIDER(me?.accountType || bank.accountType).toLowerCase()).map(x => ({ value: x, label: x })),
        },
        { label: 'Account Number', col: 'bankAccountNo', v: PROVIDER(me?.bankAccountNo || bank.accountNumber), major: true },
        { label: 'IFSC Code', col: 'bankIfscCode', v: PROVIDER(me?.bankIfscCode || bank.ifsc).toUpperCase(), major: true },
      ],
    },
    {
      k: 'emergency', name: 'Emergency Contact', ic: 'phone', by: 'You',
      src: 'ESS onboarding · Emergency section',
      fields: [
        { label: 'Contact Name', col: 'emergencyContactName', v: PROVIDER(me?.emergencyContactName || emergency.contacts?.[0]?.name) },
        {
          label: 'Relationship', col: 'emergencyContactRelation', v: PROVIDER(me?.emergencyContactRelation || emergency.contacts?.[0]?.relationship),
          opts: ['Father', 'Mother', 'Spouse', 'Sibling', 'Son', 'Daughter', 'Friend', 'Other'].filter(x => x !== PROVIDER(me?.emergencyContactRelation || emergency.contacts?.[0]?.relationship)).map(x => ({ value: x, label: x })),
        },
        { label: 'Phone Number', col: 'emergencyContactPhone', v: PROVIDER(me?.emergencyContactPhone || emergency.contacts?.[0]?.phone) },
      ],
    },
    {
      k: 'family', name: 'Family & Dependents', ic: 'users', by: 'You',
      src: 'ESS onboarding · Family section · multiple entries supported',
      note: 'Edit your spouse and dependants — add, remove or correct each entry.',
      doc: { text: 'Marriage / birth certificate for Spouse & dependant changes (optional)', requiredFor: 'none' },
      section: 'family',
      fields: [
        { label: 'Spouse Name', col: 'spouseName', v: PROVIDER(me?.spouseName || personal.spouseName) },
      ],
    },
    {
      k: 'overseas', name: 'Overseas', ic: 'link', by: 'You',
      src: 'ESS onboarding · Overseas section (optional)',
      doc: { text: 'Passport first & last page (optional)', requiredFor: 'none' },
      fields: [
        { label: 'Passport Number', col: 'passportNumber', v: PROVIDER(me?.passportNumber || overseas.passportNumber), major: true },
        { label: 'Passport Expiry Date', col: 'passportExpiry', v: fmtDMY(me?.passportExpiry || overseas.passportValidUntil), type: 'date', major: true },
        { label: 'Visa / Work Permit', col: null, v: PROVIDER(overseas.visaType || 'None on record'), lockNote: 'Stored with your onboarding profile — include it in Remarks' },
      ],
    },
    {
      k: 'experience', name: 'Experience & Education', ic: 'clock', by: 'You',
      src: 'ESS onboarding · Experience section · multiple entries supported',
      note: 'Employment history and education qualifications support multiple entries — add, remove or correct each row.',
      doc: { text: 'Relieving letter / degree certificate (optional)', requiredFor: 'none' },
      section: 'experience',
      fields: [],
    },
    {
      k: 'documents', name: 'Documents', ic: 'file', by: 'You',
      src: 'ESS onboarding · Documents section',
      note: 'Request a re-upload, a metadata correction (name / expiry) or add a missing document. Existing files are never deleted by a request.',
      doc: { text: 'The corrected document file itself (optional — HR may ask for it)', requiredFor: 'none' },
      section: 'documents',
      fields: [],
    },
  ];
  // BUG_412 — "Set by HR" lists only the fields HR actually entered, with
  // the values HR entered. Fields HR left empty are hidden, not shown as '—'.
  for (const c of cats) {
    if (c.k === 'set_by_hr') {
      c.fields = c.fields.filter(f => (String(f.v).trim() !== '' && String(f.v) !== 'Not provided') || f.label === 'Employee ID');
    }
  }
  return cats;
}

const EMPTY_MASTERS = { departments: [], designations: [], companies: [], branches: [], employees: [] };

// ─── Section editors (multi-entry) ─────────────────────────────────────────

function FamilyEditor({ initial, setEntries }: { initial: any[]; setEntries: (rows: any[]) => void }) {
  const rows: any[] = Array.isArray(initial) && initial.length ? initial : [{ name: '', relation: '', gender: '', occupation: '', dob: '', illness: '' }];
  const upd = (i: number, k: string, v: string) => setEntries(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <div className="req-entries">
      {rows.map((r, i) => (
        <div key={i} className="req-entry">
          <div className="req-entry-head">
            <b className="sm">Dependant {i + 1}</b>
            {rows.length > 1 && <Btn small variant="ghost" icon="trash" onClick={() => setEntries(rows.filter((_, j) => j !== i))} />}
          </div>
          <div className="obw-fgrid">
            <Field label="Name" req><input className="inp" value={r.name || ''} onChange={e => upd(i, 'name', e.target.value)} /></Field>
            <Field label="Relationship" req><input className="inp" value={r.relation || ''} onChange={e => upd(i, 'relation', e.target.value)} placeholder="Father / Mother / Spouse / Son…" /></Field>
            <Field label="Gender"><input className="inp" value={r.gender || ''} onChange={e => upd(i, 'gender', e.target.value)} /></Field>
            <Field label="Occupation"><input className="inp" value={r.occupation || ''} onChange={e => upd(i, 'occupation', e.target.value)} /></Field>
            <Field label="Date of birth" hint="dd/mm/yyyy"><input className="inp" value={dispDate(r.dob)} onChange={e => upd(i, 'dob', e.target.value)} placeholder="dd/mm/yyyy" /></Field>
            <Field label="Known illness (optional)"><input className="inp" value={r.illness || ''} onChange={e => upd(i, 'illness', e.target.value)} /></Field>
          </div>
        </div>
      ))}
      <Btn small variant="ghost" icon="plus" onClick={() => setEntries([...rows, { name: '', relation: '', gender: '', occupation: '', dob: '', illness: '' }])}>Add dependant</Btn>
    </div>
  );
}

function ExperienceEditor({ initial, setEntries }: { initial: any; setEntries: (val: any) => void }) {
  const employers: any[] = Array.isArray(initial?.employers) && initial.employers.length ? initial.employers : [{ company: '', designation: '', joinDate: '', resignDate: '', isCurrent: false }];
  const education: any[] = Array.isArray(initial?.education) && initial.education.length ? initial.education : [{ degree: '', institute: '', university: '', passMonth: '', passYear: '', percentage: '', division: '' }];
  const updEmp = (i: number, k: string, v: any) => setEntries({ ...initial, employers: employers.map((r, j) => (j === i ? { ...r, [k]: v } : r)) });
  const updEdu = (i: number, k: string, v: any) => setEntries({ ...initial, education: education.map((r, j) => (j === i ? { ...r, [k]: v } : r)) });
  return (
    <div className="req-entries">
      <div className="obw-subhead" style={{ gridColumn: '1/-1', margin: '4px 0 8px' }}>Employment history</div>
      {employers.map((r, i) => (
        <div key={i} className="req-entry">
          <div className="req-entry-head">
            <b className="sm">Employer {i + 1}</b>
            <label className="chk"><input type="checkbox" checked={!!r.isCurrent} onChange={e => updEmp(i, 'isCurrent', e.target.checked)} /> Currently working here</label>
            {employers.length > 1 && <Btn small variant="ghost" icon="trash" onClick={() => setEntries({ ...initial, employers: employers.filter((_, j) => j !== i) })} />}
          </div>
          <div className="obw-fgrid">
            <Field label="Company" req><input className="inp" value={r.company || ''} onChange={e => updEmp(i, 'company', e.target.value)} /></Field>
            <Field label="Designation" req><input className="inp" value={r.designation || ''} onChange={e => updEmp(i, 'designation', e.target.value)} /></Field>
            <Field label="Joining date" hint="dd/mm/yyyy"><input className="inp" value={dispDate(r.joinDate)} onChange={e => updEmp(i, 'joinDate', e.target.value)} placeholder="dd/mm/yyyy" /></Field>
            {!r.isCurrent && <Field label="Resignation date" hint="dd/mm/yyyy"><input className="inp" value={dispDate(r.resignDate)} onChange={e => updEmp(i, 'resignDate', e.target.value)} placeholder="dd/mm/yyyy" /></Field>}
          </div>
        </div>
      ))}
      <Btn small variant="ghost" icon="plus" onClick={() => setEntries({ ...initial, employers: [...employers, { company: '', designation: '', joinDate: '', resignDate: '', isCurrent: false }] })}>Add employer</Btn>

      <div className="obw-subhead" style={{ gridColumn: '1/-1', margin: '16px 0 8px' }}>Education qualifications</div>
      {education.map((r, i) => (
        <div key={i} className="req-entry">
          <div className="req-entry-head">
            <b className="sm">Qualification {i + 1}</b>
            {education.length > 1 && <Btn small variant="ghost" icon="trash" onClick={() => setEntries({ ...initial, education: education.filter((_, j) => j !== i) })} />}
          </div>
          <div className="obw-fgrid">
            <Field label="Degree / Course" req><input className="inp" value={r.degree || ''} onChange={e => updEdu(i, 'degree', e.target.value)} /></Field>
            <Field label="Institute" req><input className="inp" value={r.institute || ''} onChange={e => updEdu(i, 'institute', e.target.value)} /></Field>
            <Field label="University / Board"><input className="inp" value={r.university || ''} onChange={e => updEdu(i, 'university', e.target.value)} /></Field>
            <Field label="Passing month / year"><input className="inp" value={`${r.passMonth || ''} ${r.passYear || ''}`.trim()} onChange={e => { const parts = e.target.value.split(' '); updEdu(i, 'passMonth', parts[0] || ''); updEdu(i, 'passYear', (parts[1] || '').replace(/\D/g, '').slice(0, 4)); }} placeholder="May 2020" /></Field>
            <Field label="Percentage / CGPA" req><input className="inp" value={r.percentage || ''} onChange={e => updEdu(i, 'percentage', e.target.value)} /></Field>
            <Field label="Division / Class"><input className="inp" value={r.division || ''} onChange={e => updEdu(i, 'division', e.target.value)} /></Field>
          </div>
        </div>
      ))}
      <Btn small variant="ghost" icon="plus" onClick={() => setEntries({ ...initial, education: [...education, { degree: '', institute: '', university: '', passMonth: '', passYear: '', percentage: '', division: '' }] })}>Add qualification</Btn>
    </div>
  );
}

// ─── NewRequest ────────────────────────────────────────────────────────────

// BUG_409 — thumbnails for photo requests; click to enlarge in a lightbox.
function PhotoThumb({ src, label, size = 56, onOpen }: { src: string | null | undefined; label: string; size?: number; onOpen: (src: string) => void }) {
  if (!src) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
        <div style={{ width: size, height: size, borderRadius: '50%', background: '#eef2f0', color: '#94a3b8', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="user" size={Math.round(size * 0.45)} />
        </div>
        <span className="muted xs">{label}</span>
      </div>
    );
  }
  const full = src.startsWith('data:') || /^https?:\/\//.test(src) ? src : apiUrl(src);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
      <button type="button" title="Click to enlarge" onClick={() => onOpen(full)} style={{ padding: 0, border: '2px solid #fff', borderRadius: '50%', overflow: 'hidden', width: size, height: size, boxShadow: '0 2px 8px rgba(15,31,26,.18)', cursor: 'zoom-in', background: '#eef2f0', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'inherit' }}>
        <img src={full} alt={label} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
      </button>
      <span className="muted xs">{label}</span>
    </div>
  );
}

function PhotoLightbox({ src, onClose }: { src: string | null; onClose: () => void }) {
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [src, onClose]);
  if (!src) return null;
  return (
    <div role="dialog" aria-modal="true" aria-label="Photo preview" onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, cursor: 'zoom-out' }}>
      <div onClick={(e: SyntheticEvent) => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, padding: 10, boxShadow: '0 20px 60px rgba(0,0,0,.35)', maxWidth: 'min(92vw, 640px)' }}>
        <div className="row jb" style={{ marginBottom: 6 }}><b className="sm">Photo preview</b><Btn small variant="ghost" icon="x" onClick={onClose} /></div>
        <img src={src} alt="Photo preview" style={{ display: 'block', maxWidth: '100%', maxHeight: '78vh', borderRadius: 8, objectFit: 'contain' }} />
        <div className="muted xs" style={{ marginTop: 6 }}>Click outside or press Esc to close</div>
      </div>
    </div>
  );
}

function NewRequest({
  cats, employeeId, documents, sectionInitial, currentPhoto, pendingPhoto, dateOfJoining, initialCat, onCancel, onSubmitted,
}: {
  cats: CatDef[]; employeeId: string; documents: any[];
  sectionInitial: { family: any[]; employers: any[]; education: any[]; documents: any[] };
  currentPhoto?: string | null; pendingPhoto?: string | null; dateOfJoining?: unknown;
  initialCat?: string | null;
  onCancel: () => void; onSubmitted: () => void;
}) {
  const [cat, setCat] = useState(
    initialCat && cats.some(x => x.k === initialCat) ? initialCat : (cats[0]?.k || 'personal'),
  );
  const c = cats.find(x => x.k === cat) || cats[0];
  const [vals, setVals] = useState<Record<string, { on?: boolean; v?: string }>>({});
  const [familyRows, setFamilyRows] = useState<any[] | null>(null);
  const [expVal, setExpVal] = useState<any>(null);
  const [docId, setDocId] = useState<string | null>(null);
  const [docName, setDocName] = useState<string | null>(null);
  const [docErr, setDocErr] = useState('');
  const [rem, setRem] = useState('');
  const [ack, setAck] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [docUploading, setDocUploading] = useState(false);
  // BUG_409 — profile-photo upload (compressed data URL, preview before submit)
  const [photoData, setPhotoData] = useState<string | null>(null);
  const [photoName, setPhotoName] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoErr, setPhotoErr] = useState('');
  const [lightbox, setLightbox] = useState<string | null>(null);
  // BUG_441 — per-field inline errors (DOB rules, 10-digit mobile), cleared on edit.
  const [fieldErrs, setFieldErrs] = useState<Record<string, string>>({});

  // Category switch resets every in-progress value. Done in the click handler
  // (not an effect) so no setState runs synchronously inside an effect body.
  const chooseCat = (k: string) => {
    setCat(k);
    setVals({}); setDocId(null); setDocName(null); setDocErr('');
    setPhotoData(null); setPhotoName(null); setPhotoErr(''); setFieldErrs({});
  };

  const picked = c.fields.filter(x => x.col && vals[x.label]?.on && (vals[x.label]?.v || '').trim());
  const sectionMode = !!c.section;
  const photoMode = !!c.photo;
  const sectionChanged =
    (c.section === 'family' && familyRows !== null && familyRows.some(r => (r.name || '').trim())) ||
    (c.section === 'experience' && expVal !== null) ||
    (c.section === 'documents' && expVal?.entries?.some((r: any) => (r.name || '').trim()));
  // Photo requests always need HR approval (they never auto-apply).
  const major = picked.some(x => x.major) || c.by === 'HR' || photoMode;
  const docRequired = sectionMode || photoMode
    ? false
    : !!c.doc && (c.doc.requiredFor === 'any' || (c.doc.requiredFor === 'major' && picked.some(x => x.major)));
  const ok = photoMode
    ? (!!photoData && ack)
    : (sectionMode ? sectionChanged : (picked.length > 0 && (!docRequired || docId))) && ack;

  const set = (label: string, patch: any) => {
    setVals(v => ({ ...v, [label]: { ...v[label], ...patch } }));
    if ('v' in patch) setFieldErrs(prev => (prev[label] ? { ...prev, [label]: '' } : prev));
  };

  /** BUG_441 — inline validation for a single field value (DOB / mobile); returns the error text or ''. */
  const fieldError = (x: FieldDef, raw: string): string => {
    if (x.col === 'dateOfBirth') return dateOfBirthError(isoFromDMY(raw), dateOfJoining) || '';
    if (x.col && ['phone', 'alternatePhone', 'emergencyContactPhone'].includes(x.col)) {
      const m = mobileTenDigits(raw);
      return m.ok ? '' : m.error;
    }
    if (x.type === 'date' && raw && !isoFromDMY(raw)) return 'Enter the date as dd/mm/yyyy';
    return '';
  };

  // Mirrors the My Profile header widget: ≤ 5 MB JPG/PNG, compressed client-side.
  const pickPhoto = async (file: File | undefined) => {
    if (!file) return;
    setPhotoErr('');
    setPhotoBusy(true);
    try {
      if (!/\.(jpe?g|png)$/i.test(file.name) && !/^image\/(jpeg|png)$/.test(file.type)) {
        setPhotoErr('Please pick a JPG or PNG image');
        return;
      }
      if (file.size > 5 * 1024 * 1024) { setPhotoErr('Image too large — maximum 5MB'); return; }
      const res = await fileToProfilePhotoDataUrl(file);
      if (!res.ok) { setPhotoErr(res.error); return; }
      setPhotoData(res.dataUrl);
      setPhotoName(file.name);
    } catch (e) {
      setPhotoErr(e instanceof Error ? e.message : 'Could not read the image');
    } finally {
      setPhotoBusy(false);
    }
  };

  const uploadProof = async (file: File) => {
    setDocUploading(true);
    setDocErr('');
    try {
      if (file.size > 5 * 1024 * 1024) {
        setDocErr('File is larger than 5 MB — please upload a smaller file.');
        return;
      }
      const dataUrl: string = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not read the file'));
        reader.readAsDataURL(file);
      });
      const res = await fetch(apiUrl(`/api/employees/${employeeId}/documents`), {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({
          name: `Update request proof · ${c.name}`,
          category: 'other', type: 'other',
          fileUrl: dataUrl,
          description: `Supporting document for a ${c.name} change request`,
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setDocErr(d.error || 'Upload failed'); return; }
      setDocId(d.document?.id || d.id || null);
      setDocName(file.name);
      toast('Proof uploaded', 'green');
    } catch (e: any) {
      setDocErr(e?.message || 'Upload failed');
    } finally {
      setDocUploading(false);
    }
  };

  const submit = async () => {
    if (!ok || submitting) return;
    setSubmitting(true);
    try {
      const headers = getAuthHeaders();
      let posts: Promise<any>[] = [];
      if (photoMode) {
        // BUG_409 — the photo itself is the request value (data URL); HR
        // approves it from the Photos tab / Update Requests queue.
        if (!photoData) { setSubmitting(false); return; }
        posts = [fetch(apiUrl('/api/employees/update-requests'), {
          method: 'POST', headers,
          body: JSON.stringify({
            employeeId, fieldName: PHOTO_FIELD, fieldLabel: 'Profile Photo', newValue: photoData,
            reason: rem || 'Profile photo update requested', category: 'profile_photo',
          }),
        })];
      } else if (sectionMode) {
        if (c.section === 'family' && familyRows) {
          const entries = familyRows
            .filter(r => (r.name || '').trim())
            .map(r => ({ ...r, dob: isoFromDMY(r.dob) || null }));
          if (!entries.length) { toast('Add at least one dependant with a name', 'red'); setSubmitting(false); return; }
          posts = [fetch(apiUrl('/api/employees/update-requests'), {
            method: 'POST', headers,
            body: JSON.stringify({ employeeId, fieldName: 'family', fieldLabel: 'Family & Dependents', newValue: JSON.stringify({ entries }), reason: rem || '—', category: 'profile_section', documentId: docId || undefined }),
          })];
        } else if (c.section === 'documents' && expVal) {
          // documents — metadata corrections / additions
          const entries = (expVal?.entries || []).filter((r: any) => (r.name || '').trim());
          if (!entries.length) { toast('List at least one document', 'red'); setSubmitting(false); return; }
          posts = [fetch(apiUrl('/api/employees/update-requests'), {
            method: 'POST', headers,
            body: JSON.stringify({ employeeId, fieldName: 'documents', fieldLabel: 'Documents', newValue: JSON.stringify({ entries }), reason: rem || '—', category: 'profile_section', documentId: docId || undefined }),
          })];
        } else if (c.section === 'experience' && expVal) {
          const employers = (expVal.employers || []).filter((r: any) => (r.company || '').trim());
          const education = (expVal.education || []).filter((r: any) => (r.degree || '').trim());
          if (!employers.length && !education.length) { toast('Add at least one employer or qualification', 'red'); setSubmitting(false); return; }
          const toIso = (s: string) => isoFromDMY(s);
          const badDate = employers.find((r: any) => !r.isCurrent && (!toIso(r.joinDate || '') || !toIso(r.resignDate || '')));
          if (badDate) { toast('Employment dates must be dd/mm/yyyy — e.g. 15/01/2030', 'red'); setSubmitting(false); return; }
          posts = [fetch(apiUrl('/api/employees/update-requests'), {
            method: 'POST', headers,
            body: JSON.stringify({
              employeeId, fieldName: 'experience', fieldLabel: 'Experience & Education',
              newValue: JSON.stringify({
                entries: employers.map((r: any) => ({
                  company: r.company, designation: r.designation,
                  startDate: toIso(r.joinDate) || new Date().toISOString(),
                  endDate: r.isCurrent ? null : toIso(r.resignDate),
                  isCurrent: !!r.isCurrent,
                })),
                educationEntries: education.map((r: any) => ({
                  degree: r.degree, institute: r.institute, university: r.university,
                  passMonth: r.passMonth, passYear: r.passYear, percentage: r.percentage, division: r.division,
                })),
              }),
              reason: rem || '—', category: 'profile_section', documentId: docId || undefined,
            }),
          })];
        }
      } else {
        // Block invalid values before any POST goes out (BUG_389 / BUG_441).
        // Every problem is shown INLINE under its field (and summarised once).
        const errs: Record<string, string> = {};
        for (const x of picked) {
          const e = fieldError(x, vals[x.label]?.v || '');
          if (e) errs[x.label] = e;
        }
        const keys = Object.keys(errs);
        if (keys.length) {
          setFieldErrs(errs);
          toast(`${keys[0]}: ${errs[keys[0]]}${keys.length > 1 ? ` (+${keys.length - 1} more field${keys.length > 2 ? 's' : ''})` : ''}`, 'red');
          setSubmitting(false);
          return;
        }
        const mobileValues: Record<string, string> = {};
        for (const f of picked.filter(x => ['phone', 'alternatePhone', 'emergencyContactPhone'].includes(String(x.col)))) {
          // Already validated above — keep the normalised local 10 digits.
          const m = mobileTenDigits(vals[f.label].v || '');
          if (m.ok) mobileValues[f.label] = m.digits;
        }
        posts = picked.map(x => fetch(apiUrl('/api/employees/update-requests'), {
          method: 'POST', headers,
          body: JSON.stringify({
            employeeId,
            fieldName: x.col,
            fieldLabel: x.label,
            newValue: x.type === 'date' ? isoFromDMY(vals[x.label].v || '') || vals[x.label].v : (mobileValues[x.label] ?? vals[x.label].v ?? ''),
            reason: rem || '—',
            category: CATEGORY_POST[c.k] || 'personal',
            documentId: docId || undefined,
          }),
        }));
      }
      const results = await Promise.all(posts.map(p => p.then(r => r.json().catch(() => ({}))).catch(() => ({}))));
      const okCount = results.filter((r: any) => r.request || r.id || r.applied).length;
      if (okCount > 0) {
        toast(`Request submitted · ${okCount} change${okCount > 1 ? 's' : ''} · sent for HR approval`);
        onSubmitted();
      } else {
        toast((results[0]?.error) || 'Could not submit request', 'red');
      }
    } catch {
      toast('Network error — please try again', 'red');
    } finally {
      setSubmitting(false);
    }
  };

  const hrCats = cats.filter(x => x.by === 'HR');
  const youCats = cats.filter(x => x.by === 'You');

  return (
    <Card title="New update request" sub="Only the details captured during your onboarding are shown — pick a section, tick the fields to change and enter the new value">
      <Section title="1 · What do you want to change?">
        <div className="src-h"><span className="src-tag hr">HR</span>Entered by HR when your record was created</div>
        <div className="req-pick" style={{ marginBottom: 14 }}>{hrCats.map(x => (
          <button key={x.k} className={cat === x.k ? 'on' : ''} onClick={() => chooseCat(x.k)}>
            <div className="row jb"><Icon name={x.ic} size={17} /><span className="appr-badge"><Icon name="shield" size={10} />HR approval</span></div>
            <b>{x.name}</b><span>{x.section ? 'Multi-entry section' : `${x.fields.length} fields · ${x.fields.slice(0, 2).map(f => f.label).join(', ')}…`}</span>
          </button>
        ))}</div>
        <div className="src-h"><span className="src-tag you">You</span>Filled by you in the onboarding profile (ESS)</div>
        <div className="req-pick">{youCats.map(x => (
          <button key={x.k} className={cat === x.k ? 'on' : ''} onClick={() => chooseCat(x.k)}>
            <div className="row jb"><Icon name={x.ic} size={17} />
              {/* BUG_387 — a consistent badge on EVERY section: multi-entry
                  section requests, major fields and photo uploads need HR
                  approval; only genuinely low-risk field sets are auto-applied. */}
              <span className={'appr-badge ' + (x.section || x.photo || x.fields.some(f => f.major) || x.doc?.requiredFor !== 'none' ? '' : 'auto')}>
                {x.section || x.photo || x.fields.some(f => f.major) ? <><Icon name="shield" size={10} />HR approval</> : <>Auto-applied</>}
              </span>
            </div>
            <b>{x.name}</b><span>{x.section ? 'Multi-entry section' : x.photo ? 'Upload a new photo' : `${x.fields.length} fields · ${x.fields.slice(0, 2).map(f => f.label).join(', ')}…`}</span>
          </button>
        ))}</div>
      </Section>

      <Section title={'2 · ' + c.name} sub={c.src}
        right={<span className={'src-tag ' + (c.by === 'HR' ? 'hr' : 'you')}>{c.by === 'HR' ? 'Entered by HR' : 'Filled by you'}</span>}>
        {c.by === 'HR' && c.note && <div className="info-b a mb12"><Icon name="shield" size={15} /><div><b>These were set by HR during onboarding.</b> {c.note}</div></div>}
        {c.by !== 'HR' && c.note && <div className="info-b mb12"><Icon name="info" size={15} /><div>{c.note}</div></div>}

        {photoMode ? (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 28, flexWrap: 'wrap', padding: '8px 0 4px' }}>
              <PhotoThumb src={currentPhoto || null} label="Current photo" size={96} onOpen={setLightbox} />
              <Icon name="right" size={20} style={{ color: '#94a3b8' }} />
              <PhotoThumb src={photoData || pendingPhoto || null} label={photoData ? 'New photo · preview' : pendingPhoto ? 'Waiting for HR approval' : 'New photo'} size={96} onOpen={setLightbox} />
              <div style={{ flex: 1, minWidth: 220 }}>
                <div className="obw-photo-btn" role="button" tabIndex={0} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: photoBusy ? 'wait' : 'pointer', height: 34, padding: '0 12px', fontSize: 12 }}
                  onClick={(e: SyntheticEvent) => { e.preventDefault(); if (photoBusy) return; const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.jpg,.jpeg,.png,image/jpeg,image/png'; inp.onchange = () => { const f = inp.files?.[0]; if (f) pickPhoto(f); }; inp.click(); }}
                  onKeyDown={(e: ReactKeyboardEvent<HTMLDivElement>) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); (e.currentTarget as HTMLElement).click(); } }}>
                  <Icon name={photoBusy ? 'refresh' : 'camera'} size={13} />{photoBusy ? 'Processing…' : photoData ? 'Choose a different photo' : 'Upload new photo'}
                </div>
                <div className="muted xs" style={{ marginTop: 6 }}>{photoName ? `Selected: ${photoName}` : 'JPG or PNG, up to 5 MB — compressed automatically'}</div>
                {photoErr && <div className="warn mt8" style={{ color: '#b91c1c', fontSize: 12 }}><Icon name="alert" size={13} /> {photoErr}</div>}
                {pendingPhoto && !photoData && <div className="info-b mt12"><Icon name="clock" size={14} /><div>A photo is already waiting for HR approval. Submitting a new one replaces that pending request.</div></div>}
              </div>
            </div>
            <PhotoLightbox src={lightbox} onClose={() => setLightbox(null)} />
          </div>
        ) : sectionMode ? (
          c.section === 'family'
            ? <FamilyEditor initial={familyRows || sectionInitial.family} setEntries={setFamilyRows} />
            : c.section === 'experience'
              ? <ExperienceEditor initial={expVal || { employers: sectionInitial.employers, education: sectionInitial.education }} setEntries={setExpVal} />
              : <DocumentsEditor documents={documents} onChange={setExpVal} initial={expVal?.entries || sectionInitial.documents} />
        ) : (
          <div className="chg-wrap">
            <div className="chg-row h"><span /><span>Field</span><span>Value on record</span><span>Requested Value</span></div>
            {c.fields.map(x => {
              const s = vals[x.label] || {};
              const dmy = x.type === 'date';
              // BUG_441 — inline error under the field; re-checked on blur.
              const err = fieldErrs[x.label] || '';
              const onBlur = (e: ReactFocusEvent<HTMLInputElement>) => {
                const msg = s.on && e.target.value ? fieldError(x, e.target.value) : '';
                setFieldErrs(prev => (prev[x.label] === msg ? prev : { ...prev, [x.label]: msg }));
              };
              return (
                <div key={x.label} className={'chg-row ' + (s.on ? 'on' : '')}>
                  <span className={'cbx ' + (s.on ? 'on' : '')} onClick={() => !x.lockNote && set(x.label, { on: !s.on })} style={{ cursor: x.lockNote ? 'not-allowed' : 'pointer' }}>{s.on && <Icon name="check" size={11} stroke={3} />}</span>
                  <b className="sm row g6">{x.label}{x.major && <span className="hr-tag" title="Change needs HR approval"><Icon name="shield" size={9} />HR</span>}</b>
                  <span className="cur">{x.v}</span>
                  {x.lockNote
                    ? <span className="muted xs" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Icon name="lock" size={12} />{x.lockNote}</span>
                    : x.opts
                      ? <div className="sel"><select className="inp" value={s.v || ''} disabled={!s.on} onChange={e => set(x.label, { v: e.target.value })}><option value="" disabled>Select</option>{x.opts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select><Icon name="down" size={14} /></div>
                      : <input
                          className="inp"
                          disabled={!s.on}
                          type={x.type === 'number' ? 'number' : 'text'}
                          value={s.v || ''}
                          placeholder={s.on ? (dmy ? 'dd/mm/yyyy' : 'New value') : '—'}
                          aria-invalid={!!err}
                          aria-describedby={err ? `ferr-${x.col}` : undefined}
                          style={err ? { borderColor: '#dc2626' } : undefined}
                          onChange={e => set(x.label, { v: /IFSC|PAN Number/i.test(x.label) ? e.target.value.toUpperCase() : e.target.value })}
                          onBlur={onBlur}
                        />}
                  {err && (
                    <div id={`ferr-${x.col}`} role="alert" className="warn" style={{ gridColumn: '1 / -1', margin: '0 0 4px 34px', color: '#b91c1c', fontSize: 12 }}>
                      <Icon name="alert" size={13} /> {err}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {c.k === 'bank' && <div className="info-b mt12"><Icon name="info" size={15} /><div>Enter the full account number — it&apos;s masked after submission. Account holder name must match your PAN. Requests approved after the 25th apply from next month&apos;s payroll.</div></div>}
      </Section>

      <Section title="3 · Supporting document"
        sub={photoMode
          ? 'No proof needed — the photo itself is the request'
          : sectionMode
          ? (c.doc?.text || 'Optional for this section')
          : docRequired
            ? `${c.doc?.text || 'Proof required'} — required for: ${picked.filter(x => x.major || c.doc?.requiredFor === 'any').map(x => x.label).join(', ') || '—'}`
            : 'Optional for the fields you picked'}>
        {photoMode ? (
          <div className="info-b"><Icon name="shield" size={15} /><div>HR compares the new photo with your current one before approving it. Nothing else is needed.</div></div>
        ) : docId && docName ? (
          <div className="att" style={{ marginTop: 0 }}><Icon name="paperclip" size={14} /><a>{docName}</a><span className="muted xs">Uploaded</span><div className="f1" /><Btn small variant="ghost" icon="trash" onClick={() => { setDocId(null); setDocName(null); }} /></div>
        ) : (
          <div onClick={(e: any) => { const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.pdf,.jpg,.jpeg,.png'; inp.onchange = () => { const f = inp.files?.[0]; if (f) uploadProof(f); }; inp.click(); e.preventDefault(); }}>
            <Dropzone label={docUploading ? 'Uploading…' : 'Upload proof'} sub="PDF, JPG, PNG up to 5 MB — uploaded to your Documents" />
          </div>
        )}
        {docErr && <div className="warn mt8" style={{ color: '#b91c1c', fontSize: 12 }}><Icon name="alert" size={13} /> {docErr}</div>}
        {!photoMode && docRequired && !docId && <div className="warn mt8" style={{ color: '#b45309', fontSize: 12 }}><Icon name="alert" size={13} /> Submit stays blocked until the required proof is uploaded.</div>}
      </Section>

      <Section title="4 · Remarks for the reviewer">
        <Grid cols={2}>
          <Field label="Remarks" span={2}><Textarea value={rem} onChange={(e: any) => setRem(e.target.value)} placeholder="Why is this change needed?" /></Field>
        </Grid>
        <div style={{ marginTop: 12 }}><span className="chk" onClick={() => setAck(!ack)}><span className={'cbx ' + (ack ? 'on' : '')}>{ack && <Icon name="check" size={11} stroke={3} />}</span>I confirm the new details are correct and match my documents.</span></div>
      </Section>

      <div className="ffoot">
        <span className="muted xs">{photoMode ? <><b>Profile photo</b> · goes to HR for approval</> : sectionMode ? <><b>Multi-entry section</b> · goes to HR for approval</> : <>{picked.length ? <><b>{picked.length}</b> field{picked.length > 1 ? 's' : ''} selected · </> : ''}{major ? <><b>Goes to:</b> Manager (advisory) → HR (approver)</> : <><b>Goes to:</b> applied on approval</>}</>}</span>
        <div className="row g8">
          <Btn onClick={onCancel}>Cancel</Btn>
          <Btn variant="primary" icon="send" disabled={!ok || submitting} onClick={submit}>
            {submitting ? 'Submitting…' : 'Submit Request'}
          </Btn>
        </div>
      </div>
    </Card>
  );
}

// Family / experience / document section initial values are passed in from
// the main page via the `sectionInitial` prop (see Main page below).

function DocumentsEditor({ documents, initial, onChange }: { documents: any[]; initial: any[] | null; onChange: (v: any) => void }) {
  const rows: any[] = initial && initial.length ? initial : [{ name: '', type: 'other', category: 'other', description: '', existingId: null }];
  const upd = (i: number, k: string, v: any) => onChange({ entries: rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)) });
  return (
    <div className="req-entries">
      {documents.length > 0 && (
        <div className="info-b mb12"><Icon name="file" size={14} /><div><b>On record:</b> {documents.slice(0, 6).map(d => d.name).join(', ')}{documents.length > 6 ? ` +${documents.length - 6} more` : ''}</div></div>
      )}
      {rows.map((r, i) => (
        <div key={i} className="req-entry">
          <div className="req-entry-head">
            <b className="sm">Document {i + 1}</b>
            {rows.length > 1 && <Btn small variant="ghost" icon="trash" onClick={() => onChange({ entries: rows.filter((_, j) => j !== i) })} />}
          </div>
          <div className="obw-fgrid">
            <Field label="Document name" req><input className="inp" value={r.name || ''} onChange={e => upd(i, 'name', e.target.value)} /></Field>
            <Field label="Correction / action"><input className="inp" value={r.description || ''} onChange={e => upd(i, 'description', e.target.value)} placeholder="Re-upload with corrected name / new expiry…" /></Field>
          </div>
        </div>
      ))}
      <Btn small variant="ghost" icon="plus" onClick={() => onChange({ entries: [...rows, { name: '', type: 'other', category: 'other', description: '', existingId: null }] })}>Add document request</Btn>
    </div>
  );
}

// ─── Main page ─────────────────────────────────────────────────────────────

export default function UpdateRequestsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [me, setMe] = useState<any>(null);
  const [secMap, setSecMap] = useState<Record<string, any>>({});
  const [documents, setDocuments] = useState<any[]>([]);
  const [masters, setMasters] = useState<any>(EMPTY_MASTERS);
  const [reqs, setReqs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<'list' | 'new'>(searchParams.get('mode') === 'new' ? 'new' : 'list');
  const [tab, setTab] = useState('All');
  const [sel, setSel] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const headers = getAuthHeaders();
        const mpRes = await fetch(apiUrl('/api/my-profile'), { headers });
        const mp = mpRes.ok ? await mpRes.json().catch(() => ({})) : {};
        if (cancelled) return;
        const emp = mp.employee || null;
        setMe(emp);
        const map: Record<string, any> = {};
        for (const s of mp.sections || []) {
          try { map[s.sectionKey] = typeof s.data === 'string' ? JSON.parse(s.data) : (s.data || {}); } catch { map[s.sectionKey] = {}; }
        }
        setSecMap(map);
        setDocuments(mp.documents || []);

        // BUG_385 — company masters for the master-data dropdowns
        const [dep, des, com, br, emps] = await Promise.all([
          fetch(apiUrl('/api/departments?limit=200'), { headers }).then(r => r.json()).catch(() => ({})),
          fetch(apiUrl('/api/designations?limit=500'), { headers }).then(r => r.json()).catch(() => ({})),
          fetch(apiUrl('/api/companies?limit=200'), { headers }).then(r => r.json()).catch(() => ({})),
          fetch(apiUrl('/api/branches?limit=200'), { headers }).then(r => r.json()).catch(() => ({})),
          fetch(apiUrl('/api/employees?limit=500'), { headers }).then(r => r.json()).catch(() => ({})),
        ]);
        if (cancelled) return;
        setMasters({
          departments: dep.departments || dep.data || [],
          designations: des.designations || des.data || [],
          companies: com.companies || com.data || [],
          branches: br.branches || br.data || [],
          employees: emps.employees || emps.data || [],
        });

        const reqRes = await fetch(apiUrl('/api/employees/update-requests?scope=mine&limit=50'), { headers });
        const reqJson = reqRes.ok ? await reqRes.json().catch(() => ({})) : {};
        if (cancelled) return;
        setReqs(reqJson.requests || reqJson.data || []);
      } catch {
        // leave empty
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [refreshKey]);

  const cats = useMemo(() => me ? buildCats(me, secMap, masters) : [], [me, secMap, masters]);

  // Normalize requests for display — read fieldLabel (human) and resolve
  // section-edit payloads into readable change rows.
  // BUG_383 — missing values read "Not provided" (old AND new).
  // BUG_404 — reviewer + decision date come from the API (reviewedBy / reviewedAt).
  // BUG_445 — 'approved' (reviewer decision) and 'applied' (low-risk auto-apply)
  // are different labels, so HR-approved requests list under "Approved".
  const norm = useMemo(() => reqs.map((r: any) => {
    const SECTION_KEYS = ['experience', 'family', 'documents', 'achievements', 'verification', 'health'];
    const photo = isPhotoRequest(r);
    let changes: [string, string, string][] = [];
    if (photo) {
      changes = [[r.fieldLabel || 'Profile Photo', r.oldValue || MISSING, r.newValue || MISSING]];
    } else if (SECTION_KEYS.includes(String(r.fieldName))) {
      const parseEntries = (raw: any, label: string): [string, string, string][] => {
        try {
          const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
          const entries = parsed?.entries || [];
          if (Array.isArray(entries) && entries.length) {
            return [[label, `${entries.length} entr${entries.length > 1 ? 'ies' : 'y'} on record`, entries.map((e: any) => e.name || e.title || e.company || '?').join(', ')]];
          }
          return [[label, MISSING, 'Submitted (see request)']];
        } catch { return [[label, MISSING, MISSING]]; }
      };
      changes = parseEntries(r.newValue, r.fieldLabel || r.fieldName);
    } else {
      changes = [[r.fieldLabel || r.fieldName, r.oldValue || MISSING, r.newValue || MISSING]];
    }
    const rawStatus = String(r.status || 'pending');
    // BUG_445 — 'applied' means "auto-applied by the employee (no reviewer)".
    // A reviewer-decided row (approverUserId set, e.g. a photo approved from the
    // Photos tab) reads "Approved" whatever the stored status.
    const effectiveStatus = rawStatus === 'applied' && (r.approverUserId || r.reviewedBy) ? 'approved' : rawStatus;
    const s = STATUS_LABEL[effectiveStatus] || effectiveStatus.charAt(0).toUpperCase() + effectiveStatus.slice(1);
    const reviewer = r.reviewedBy
      ? (r.reviewedBy.name || `${r.reviewedBy.firstName || ''} ${r.reviewedBy.lastName || ''}`.trim() || r.reviewedBy.email || null)
      : null;
    return {
      id: r.id,
      cat: photo ? 'Profile Photo' : (CATEGORY_LABELS[r.category] || r.fieldLabel || r.fieldName || 'Profile Update'),
      date: fmtDMY(r.requestedAt || r.createdAt),
      s,
      major: photo || r.currentTier > 0 || false,
      changes,
      isPhoto: photo,
      photoOld: r.oldValue || null,
      photoNew: r.newValue || null,
      doc: r.documentId || '',
      remarks: r.reason || r.remarks || '',
      reviewer,
      comment: r.approverComments || r.comment || '',
      decisionAt: r.reviewedAt ? fmtDMY(r.reviewedAt) : '',
      eff: r.appliedAt ? fmtDMY(r.appliedAt) : '',
      flow: r.flow || [],
    };
  }), [reqs]);

  const cnt = (s: string) => s === 'All' ? norm.length : norm.filter(r => r.s.toLowerCase() === s.toLowerCase()).length;
  const photoItems = useMemo(() => norm.filter(r => r.isPhoto), [norm]);
  const photoPendingCount = photoItems.filter(r => r.s === 'Pending').length + ((me?.avatarPending && !photoItems.some(r => r.s === 'Pending')) ? 1 : 0);
  const list = tab === 'Photos' ? [] : norm.filter(r => tab === 'All' || r.s.toLowerCase() === tab.toLowerCase());
  const r = list[sel] || list[0];
  const [lightbox, setLightbox] = useState<string | null>(null);

  if (loading) {
    return (
      <div className="content-in" style={{ padding: '40px 0' }}>
        <div className="center muted" style={{ textAlign: 'center', padding: 60 }}>
          <div style={{ width: 36, height: 36, border: '3px solid #eef2f0', borderTopColor: '#16a34a', borderRadius: '50%', animation: 'spin 1s linear infinite', margin: '0 auto 12px' }} />
          Loading your update requests…
        </div>
      </div>
    );
  }

  if (!me) {
    return (
      <div className="content-in">
        <PageHeader icon="inbox" title="Update Requests" sub="Ask HR to change your profile details and track each request" />
        <Card><div className="empty-st">We couldn&apos;t load your employee record. Please contact HR if this looks wrong.</div></Card>
      </div>
    );
  }

  const newRequestProps = {
    cats, employeeId: me.id, documents,
    currentPhoto: me.avatar || null,
    pendingPhoto: me.avatarPending || null,
    dateOfJoining: me.dateOfJoining,
    initialCat: searchParams.get('cat'),
    sectionInitial: {
      family: Array.isArray(secMap.family?.dependents) ? secMap.family.dependents : [],
      employers: Array.isArray(secMap.experience?.employers) ? secMap.experience.employers : [],
      education: Array.isArray(secMap.experience?.education) ? secMap.experience.education : [],
      documents: [],
    },
    onCancel: () => { setMode('list'); router.replace('/my-profile/update-requests'); },
    onSubmitted: () => { setMode('list'); setRefreshKey(k => k + 1); router.replace('/my-profile/update-requests'); },
  };

  return (
    <div className="content-in">
      {mode === 'new' ? (
        <NewRequest {...newRequestProps} />
      ) : (
        <>
          <PageHeader icon="inbox" title="Update Requests"
            sub="Ask HR to change your profile details and track each request"
            actions={<>
              <Btn icon="refresh" onClick={() => setRefreshKey(k => k + 1)}>Refresh</Btn>
              <Btn variant="primary" icon="plus" onClick={() => { setMode('new'); router.replace('/my-profile/update-requests?mode=new'); }}>New Request</Btn>
            </>} />
          <div className="info-b a mb12">
            <Icon name="shield" size={15} />
            <div><b>You can request changes only to details captured at onboarding.</b> Fields marked HR need proof and HR approval — e.g. DOB, ID numbers, bank and anything HR entered for you.</div>
          </div>
          {/* BUG_445 — reviewer-approved requests keep the status 'approved' and
              list under "Approved"; only low-risk self-service changes are
              "Auto-applied". BUG_411 — Photos tab with its own count. */}
          <Tabs tabs={[['All', cnt('All')], ['Pending', cnt('Pending')], ['Photos', photoPendingCount], ['Auto-applied', cnt('Auto-applied')], ['Approved', cnt('Approved')], ['Rejected', cnt('Rejected')], ['Withdrawn', cnt('Withdrawn')]]} value={tab} onChange={(t: string) => { setTab(t); setSel(0); }} />
          {tab === 'Photos' ? (
            <PhotosTab
              me={me}
              items={photoItems}
              pendingCount={photoPendingCount}
              onOpen={(src: string) => setLightbox(src)}
              onNew={() => { setMode('new'); router.replace('/my-profile/update-requests?mode=new&cat=profile_photo'); }}
            />
          ) : !r ? (
            <Card><div className="empty-st">No requests here. Click &quot;New Request&quot; to ask HR to change your profile details.</div></Card>
          ) : (
            <div className="cols-split">
              <Card pad={false}>
                <div style={{ maxHeight: 520, overflowY: 'auto' }}>
                  {list.map((q, i) => (
                    <div key={q.id || i} className={`my-req ${r === q ? 'on' : ''}`} onClick={() => setSel(i)} style={{ cursor: 'pointer' }}>
                      <span className="ic-sq"><Icon name={q.isPhoto ? 'camera' : 'edit'} size={14} /></span>
                      <div className="f1">
                        <div className="row jb"><b>{q.cat}</b><span className="muted xs">{q.date}</span></div>
                        <div className="row jb mt4">
                          <span className="muted xs mono">{q.id} · {q.changes.length} change{q.changes.length > 1 ? 's' : ''}</span>
                          <div className="row g6">{q.major && <span className="appr-badge"><Icon name="shield" size={10} />HR</span>}<Status s={q.s} /></div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
              <Card title={`${r.cat} change request`} sub={`${r.id} · raised ${r.date}`}
                actions={<div className="row g6">{r.major && <span className="appr-badge"><Icon name="shield" size={10} />Requires HR approval</span>}<Status s={r.s} /></div>}>
                {r.isPhoto ? (
                  /* BUG_410 — old / new photo thumbnails, click to enlarge */
                  <table className="diff">
                    <thead><tr><th>Field</th><th>Value on record</th><th>Requested Value</th></tr></thead>
                    <tbody>
                      <tr>
                        <td className="strong">Profile Photo</td>
                        <td><PhotoThumb src={r.photoOld} label={r.photoOld ? 'Current photo' : 'No photo on record'} size={72} onOpen={setLightbox} /></td>
                        <td className="new"><PhotoThumb src={r.photoNew} label={r.photoNew ? 'Submitted photo' : MISSING} size={72} onOpen={setLightbox} /></td>
                      </tr>
                    </tbody>
                  </table>
                ) : (
                  <table className="diff">
                    <thead><tr><th>Field</th><th>Value on record</th><th>Requested Value</th></tr></thead>
                    <tbody>
                      {r.changes.length > 0 ? r.changes.map((c: [string, string, string], i: number) => (
                        <tr key={i}><td className="strong">{c[0]}</td><td>{c[1]}</td><td className="new">{c[2]}</td></tr>
                      )) : <tr><td colSpan={3} className="muted center">No field-level changes recorded.</td></tr>}
                    </tbody>
                  </table>
                )}
                {r.doc && <div className="att"><Icon name="paperclip" size={14} />Supporting document attached</div>}
                <Section title="Your remarks"><div className="quote">{r.remarks || 'No remarks provided.'}</div></Section>
                {/* BUG_404 — reviewer name + decision date (reviewedAt, else appliedAt) */}
                {(r.reviewer || r.decisionAt) && (
                  <Section title="Reviewer response" right={r.decisionAt && <span className="muted xs">Decision on <b>{r.decisionAt}</b>{r.s === 'Approved' && r.eff ? ` · applied ${r.eff}` : ''}</span>}>
                    <div className={`info-b ${r.s === 'Rejected' ? 'a' : 'g'}`}>
                      {r.reviewer && <Avatar name={r.reviewer} size={24} />}
                      <div><b>{r.reviewer || 'System'}</b> · {r.s}<div>{r.comment || 'No comments recorded.'}</div></div>
                    </div>
                  </Section>
                )}
                {r.s === 'Auto-applied' && !r.reviewer && (
                  <div className="info-b g mt12"><Icon name="check" size={15} /><div><b>Auto-applied.</b> This was a low-risk change, so no reviewer decision was needed{r.eff ? ` — applied on ${r.eff}` : ''}.</div></div>
                )}
                <Section title="Approval progress">
                  <Timeline items={[
                    { t: 'Submitted by you', s: r.date, state: 'done' },
                    { t: 'Manager review', s: r.s === 'Pending' ? 'Pending' : 'Reviewed', state: r.s === 'Pending' ? 'cur' : 'done' },
                    ...(r.major ? [{ t: 'HR approval', s: r.s === 'Pending' ? 'Pending' : r.s, state: r.s === 'Pending' ? '' : 'done' }] : []),
                    { t: 'Applied to your profile', s: ['Approved', 'Auto-applied'].includes(r.s) ? 'Applied' : 'On approval', state: ['Approved', 'Auto-applied'].includes(r.s) ? 'done' : '' },
                  ]} />
                </Section>
                <div className="ffoot">
                  <span className="muted xs">{r.s === 'Pending' ? 'You can withdraw until a reviewer acts on it' : r.s === 'Rejected' ? 'Fix the issue and raise a fresh request' : r.s === 'Withdrawn' ? 'You withdrew this request — raise a fresh one any time' : 'Changes are now on your profile and in your edit log'}</span>
                  <div className="row g8">
                    {r.s === 'Pending' && (
                      <Btn icon="x" onClick={async () => {
                        try {
                          const res = await fetch(apiUrl(`/api/employees/update-requests/${r.id}`), {
                            method: 'PATCH', headers: getAuthHeaders(),
                            body: JSON.stringify({ action: 'cancel', comments: 'Withdrawn by employee' }),
                          });
                          if (res.ok) { toast('Request withdrawn', 'blue'); setRefreshKey(k => k + 1); }
                          else { const d = await res.json().catch(() => ({})); toast(`Failed: ${d.error || res.statusText}`, 'red'); }
                        } catch { toast('Network error', 'red'); }
                      }}>Withdraw</Btn>
                    )}
                    {r.s === 'Rejected' && <Btn variant="primary" icon="refresh" onClick={() => { setMode('new'); router.replace('/my-profile/update-requests?mode=new'); }}>Raise again</Btn>}
                  </div>
                </div>
              </Card>
            </div>
          )}
        </>
      )}
      <PhotoLightbox src={lightbox} onClose={() => setLightbox(null)} />
    </div>
  );
}

// ─── BUG_411 — ESS Photos tab: pending photo vs current + every photo request ──
type PhotoRequestItem = { id?: string; photoOld?: string | null; photoNew?: string | null; date?: string; s?: string; reviewer?: string | null; decisionAt?: string; comment?: string };
type PhotosTabProps = {
  me: { avatar?: string | null; avatarPending?: string | null; avatarPendingAt?: string | null };
  items: PhotoRequestItem[]; pendingCount: number; onOpen: (src: string) => void; onNew: () => void;
};
function PhotosTab({ me, items, pendingCount, onOpen, onNew }: PhotosTabProps) {
  const current = me?.avatar || null;
  const pending = me?.avatarPending || null;
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <Card title="Your profile photo" sub="A new photo is visible to others only after HR approves it">
        {pending ? (
          <div className="info-b a mb12"><Icon name="clock" size={15} /><div><b>A new photo is waiting for HR approval.</b> It is visible to you but not to others until approved.</div></div>
        ) : (
          <div className="info-b mb12"><Icon name="info" size={15} /><div>No photo is waiting for approval. Your current photo is the one everyone sees.</div></div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 28, flexWrap: 'wrap' }}>
          <PhotoThumb src={current} label="Current photo" size={96} onOpen={onOpen} />
          {pending && <Icon name="right" size={20} style={{ color: '#94a3b8' }} />}
          {pending && <PhotoThumb src={pending} label={me?.avatarPendingAt ? `Submitted ${fmtDMY(me.avatarPendingAt)}` : 'Waiting for HR approval'} size={96} onOpen={onOpen} />}
          <div style={{ flex: 1, minWidth: 200 }}>
            <Btn variant="primary" icon="camera" onClick={onNew}>Request a new photo</Btn>
          </div>
        </div>
      </Card>
      <Card pad={false} title="Photo requests" sub={`${items.length} photo request${items.length === 1 ? '' : 's'} · ${pendingCount} pending`}>
        {items.length === 0 ? (
          <div className="empty-st" style={{ padding: 24 }}>No photo requests yet. Use <b>Request a new photo</b> to submit one.</div>
        ) : (
          <div style={{ maxHeight: 360, overflowY: 'auto' }}>
            {items.map((q, i) => (
              <div key={q.id || i} className="my-req" style={{ alignItems: 'center' }}>
                <PhotoThumb src={q.photoOld} label="Current" size={44} onOpen={onOpen} />
                <Icon name="right" size={16} style={{ color: '#94a3b8' }} />
                <PhotoThumb src={q.photoNew} label="Submitted" size={44} onOpen={onOpen} />
                <div className="f1">
                  <div className="row jb"><b className="sm">Profile photo change</b><span className="muted xs">{q.date}</span></div>
                  <div className="row jb mt4">
                    <span className="muted xs mono">{q.id}</span>
                    <Status s={q.s} />
                  </div>
                  {q.reviewer && <div className="muted xs mt4">Reviewed by {q.reviewer}{q.decisionAt ? ` on ${q.decisionAt}` : ''}{q.comment ? ` · ${q.comment}` : ''}</div>}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
