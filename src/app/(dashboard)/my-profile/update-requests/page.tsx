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
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Field, Textarea,
  Section, Grid, Tabs, Timeline, Dropzone, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { gradeCode } from '@/components/company/useCompanyData';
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

function isDateField(col: string): boolean {
  return ['dateOfBirth', 'passportExpiry', 'originalBirthday', 'dateOfJoining'].includes(col);
}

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
  section?: 'family' | 'experience';   // section-request categories
  fields: FieldDef[];
};

const PROVIDER = (v: unknown): string => {
  const s = v === undefined || v === null ? '' : String(v).trim();
  return s === '' ? 'Not provided' : s;
};

function buildCats(me: any, secMap: Record<string, any>, masters: any): CatDef[] {
  const fullName = `${me?.firstName || ''} ${me?.lastName || ''}`.trim();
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
  const companyName = me?.companyMappings?.[0]?.company?.name || PROVIDER(null);
  const desigLevel = Number(me?.designation?.level ?? me?.designation?.lvl ?? NaN);
  // BUG_384 — Grade is whatever HR entered in Add Employee (raw column);
  // the designation-level code is only a fallback when no grade was set.
  const grade = String(me?.grade || '').trim() || (!isNaN(desigLevel) ? gradeCode(desigLevel) : '');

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

function NewRequest({
  cats, employeeId, documents, sectionInitial, onCancel, onSubmitted,
}: {
  cats: CatDef[]; employeeId: string; documents: any[];
  sectionInitial: { family: any[]; employers: any[]; education: any[]; documents: any[] };
  onCancel: () => void; onSubmitted: () => void;
}) {
  const [cat, setCat] = useState(cats[0]?.k || 'personal');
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

  useEffect(() => { setVals({}); setDocId(null); setDocName(null); setDocErr(''); }, [cat]);

  const picked = c.fields.filter(x => x.col && vals[x.label]?.on && (vals[x.label]?.v || '').trim());
  const sectionMode = !!c.section;
  const sectionChanged =
    (c.section === 'family' && familyRows !== null && familyRows.some(r => (r.name || '').trim())) ||
    (c.section === 'experience' && expVal !== null) ||
    (c.section === 'documents' && expVal?.entries?.some((r: any) => (r.name || '').trim()));
  const major = picked.some(x => x.major) || c.by === 'HR';
  const docRequired = sectionMode
    ? false
    : !!c.doc && (c.doc.requiredFor === 'any' || (c.doc.requiredFor === 'major' && picked.some(x => x.major)));
  const ok = (sectionMode ? sectionChanged : (picked.length > 0 && (!docRequired || docId))) && ack;

  const set = (label: string, patch: any) => setVals(v => ({ ...v, [label]: { ...v[label], ...patch } }));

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
      if (sectionMode) {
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
        // Block invalid dates before any POST goes out (BUG_389)
        const badDateField = picked.find(x => x.type === 'date' && !isoFromDMY(vals[x.label].v || ''));
        if (badDateField) { toast(`${badDateField.label} must be dd/mm/yyyy — e.g. 15/01/2030`, 'red'); setSubmitting(false); return; }
        posts = picked.map(x => fetch(apiUrl('/api/employees/update-requests'), {
          method: 'POST', headers,
          body: JSON.stringify({
            employeeId,
            fieldName: x.col,
            fieldLabel: x.label,
            newValue: x.type === 'date' ? isoFromDMY(vals[x.label].v || '') || vals[x.label].v : (vals[x.label].v || ''),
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
          <button key={x.k} className={cat === x.k ? 'on' : ''} onClick={() => setCat(x.k)}>
            <div className="row jb"><Icon name={x.ic} size={17} /><span className="appr-badge"><Icon name="shield" size={10} />HR approval</span></div>
            <b>{x.name}</b><span>{x.section ? 'Multi-entry section' : `${x.fields.length} fields · ${x.fields.slice(0, 2).map(f => f.label).join(', ')}…`}</span>
          </button>
        ))}</div>
        <div className="src-h"><span className="src-tag you">You</span>Filled by you in the onboarding profile (ESS)</div>
        <div className="req-pick">{youCats.map(x => (
          <button key={x.k} className={cat === x.k ? 'on' : ''} onClick={() => setCat(x.k)}>
            <div className="row jb"><Icon name={x.ic} size={17} />
              {/* BUG_387 — a consistent badge on EVERY section: multi-entry
                  section requests and major fields need HR approval; only
                  genuinely low-risk field sets are auto-applied. */}
              <span className={'appr-badge ' + (x.section || x.fields.some(f => f.major) || x.doc?.requiredFor !== 'none' ? '' : 'auto')}>
                {x.section || x.fields.some(f => f.major) ? <><Icon name="shield" size={10} />HR approval</> : <>Auto-applied</>}
              </span>
            </div>
            <b>{x.name}</b><span>{x.section ? 'Multi-entry section' : `${x.fields.length} fields · ${x.fields.slice(0, 2).map(f => f.label).join(', ')}…`}</span>
          </button>
        ))}</div>
      </Section>

      <Section title={'2 · ' + c.name} sub={c.src}
        right={<span className={'src-tag ' + (c.by === 'HR' ? 'hr' : 'you')}>{c.by === 'HR' ? 'Entered by HR' : 'Filled by you'}</span>}>
        {c.by === 'HR' && c.note && <div className="info-b a mb12"><Icon name="shield" size={15} /><div><b>These were set by HR during onboarding.</b> {c.note}</div></div>}
        {c.by !== 'HR' && c.note && <div className="info-b mb12"><Icon name="info" size={15} /><div>{c.note}</div></div>}

        {sectionMode ? (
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
                          onChange={e => set(x.label, { v: /IFSC|PAN Number/i.test(x.label) ? e.target.value.toUpperCase() : e.target.value })}
                          onBlur={e => { if (dmy && e.target.value && !isoFromDMY(e.target.value)) toast('Enter the date as dd/mm/yyyy', 'red'); }}
                        />}
                </div>
              );
            })}
          </div>
        )}
        {c.k === 'bank' && <div className="info-b mt12"><Icon name="info" size={15} /><div>Enter the full account number — it&apos;s masked after submission. Account holder name must match your PAN. Requests approved after the 25th apply from next month&apos;s payroll.</div></div>}
      </Section>

      <Section title="3 · Supporting document"
        sub={sectionMode
          ? (c.doc?.text || 'Optional for this section')
          : docRequired
            ? `${c.doc?.text || 'Proof required'} — required for: ${picked.filter(x => x.major || c.doc?.requiredFor === 'any').map(x => x.label).join(', ') || '—'}`
            : 'Optional for the fields you picked'}>
        {docId && docName ? (
          <div className="att" style={{ marginTop: 0 }}><Icon name="paperclip" size={14} /><a>{docName}</a><span className="muted xs">Uploaded</span><div className="f1" /><Btn small variant="ghost" icon="trash" onClick={() => { setDocId(null); setDocName(null); }} /></div>
        ) : (
          <div onClick={(e: any) => { const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.pdf,.jpg,.jpeg,.png'; inp.onchange = () => { const f = inp.files?.[0]; if (f) uploadProof(f); }; inp.click(); e.preventDefault(); }}>
            <Dropzone label={docUploading ? 'Uploading…' : 'Upload proof'} sub="PDF, JPG, PNG up to 5 MB — uploaded to your Documents" />
          </div>
        )}
        {docErr && <div className="warn mt8" style={{ color: '#b91c1c', fontSize: 12 }}><Icon name="alert" size={13} /> {docErr}</div>}
        {docRequired && !docId && <div className="warn mt8" style={{ color: '#b45309', fontSize: 12 }}><Icon name="alert" size={13} /> Submit stays blocked until the required proof is uploaded.</div>}
      </Section>

      <Section title="4 · Remarks for the reviewer">
        <Grid cols={2}>
          <Field label="Remarks" span={2}><Textarea value={rem} onChange={(e: any) => setRem(e.target.value)} placeholder="Why is this change needed?" /></Field>
        </Grid>
        <div style={{ marginTop: 12 }}><span className="chk" onClick={() => setAck(!ack)}><span className={'cbx ' + (ack ? 'on' : '')}>{ack && <Icon name="check" size={11} stroke={3} />}</span>I confirm the new details are correct and match my documents.</span></div>
      </Section>

      <div className="ffoot">
        <span className="muted xs">{sectionMode ? <><b>Multi-entry section</b> · goes to HR for approval</> : <>{picked.length ? <><b>{picked.length}</b> field{picked.length > 1 ? 's' : ''} selected · </> : ''}{major ? <><b>Goes to:</b> Manager (advisory) → HR (approver)</> : <><b>Goes to:</b> applied on approval</>}</>}</span>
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
  const norm = useMemo(() => reqs.map((r: any) => {
    const SECTION_KEYS = ['experience', 'family', 'documents', 'achievements', 'verification', 'health'];
    let changes: [string, string, string][] = [];
    if (SECTION_KEYS.includes(String(r.fieldName))) {
      const parseEntries = (raw: any, label: string): [string, string, string][] => {
        try {
          const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
          const entries = parsed?.entries || [];
          if (Array.isArray(entries) && entries.length) {
            return [[label, `${entries.length} entr${entries.length > 1 ? 'ies' : 'y'} on record`, entries.map((e: any) => e.name || e.title || e.company || '?').join(', ')]];
          }
          return [[label, 'No entries on record', 'Submitted (see request)']];
        } catch { return [[label, '—', '—']]; }
      };
      changes = parseEntries(r.newValue, r.fieldLabel || r.fieldName);
    } else {
      changes = [[r.fieldLabel || r.fieldName, r.oldValue || 'Not provided', r.newValue || '—']];
    }
    const s = r.status === 'applied' ? 'Auto-applied' : r.status === 'cancelled' ? 'Withdrawn' : (r.status || 'Pending').charAt(0).toUpperCase() + (r.status || 'Pending').slice(1);
    return {
      id: r.id,
      cat: CATEGORY_LABELS[r.category] || r.fieldLabel || r.fieldName || 'Profile Update',
      date: fmtDMY(r.requestedAt || r.createdAt),
      s,
      major: r.currentTier > 0 || false,
      changes,
      doc: r.documentId || '',
      remarks: r.reason || r.remarks || '',
      reviewer: r.reviewedBy ? `${r.reviewedBy.firstName || ''} ${r.reviewedBy.lastName || ''}`.trim() : null,
      comment: r.approverComments || r.comment || '',
      eff: r.appliedAt ? fmtDMY(r.appliedAt) : '',
      flow: r.flow || [],
    };
  }), [reqs]);

  const cnt = (s: string) => s === 'All' ? norm.length : norm.filter(r => r.s.toLowerCase() === s.toLowerCase()).length;
  const list = norm.filter(r => tab === 'All' || r.s.toLowerCase() === tab.toLowerCase());
  const r = list[sel] || list[0];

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

  return (
    <div className="content-in">
      {mode === 'new' ? (
        <NewRequest
          cats={cats}
          employeeId={me.id}
          documents={documents}
          sectionInitial={{
            family: Array.isArray(secMap.family?.dependents) ? secMap.family.dependents : [],
            employers: Array.isArray(secMap.experience?.employers) ? secMap.experience.employers : [],
            education: Array.isArray(secMap.experience?.education) ? secMap.experience.education : [],
            documents: [],
          }}
          onCancel={() => { setMode('list'); router.replace('/my-profile/update-requests'); }}
          onSubmitted={() => { setMode('list'); setRefreshKey(k => k + 1); router.replace('/my-profile/update-requests'); }}
        />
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
          <Tabs tabs={[['All', cnt('All')], ['Pending', cnt('Pending')], ['Auto-applied', cnt('Auto-applied')], ['Approved', cnt('Approved')], ['Rejected', cnt('Rejected')], ['Withdrawn', cnt('Withdrawn')]]} value={tab} onChange={(t: string) => { setTab(t); setSel(0); }} />
          {!r ? (
            <Card><div className="empty-st">No requests here. Click &quot;New Request&quot; to ask HR to change your profile details.</div></Card>
          ) : (
            <div className="cols-split">
              <Card pad={false}>
                <div>
                  {list.map((q, i) => (
                    <div key={q.id || i} className={`my-req ${r === q ? 'on' : ''}`} onClick={() => setSel(i)} style={{ cursor: 'pointer' }}>
                      <span className="ic-sq"><Icon name="edit" size={14} /></span>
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
                <table className="diff">
                  <thead><tr><th>Field</th><th>Value on record</th><th>Requested Value</th></tr></thead>
                  <tbody>
                    {r.changes.length > 0 ? r.changes.map((c: any, i: number) => (
                      <tr key={i}><td className="strong">{c[0]}</td><td>{c[1]}</td><td className="new">{c[2]}</td></tr>
                    )) : <tr><td colSpan={3} className="muted center">No field-level changes recorded.</td></tr>}
                  </tbody>
                </table>
                {r.doc && <div className="att"><Icon name="paperclip" size={14} />Supporting document attached</div>}
                <Section title="Your remarks"><div className="quote">{r.remarks || 'No remarks provided.'}</div></Section>
                {r.reviewer && (
                  <Section title="Reviewer response" right={r.eff && <span className="muted xs">Applied on <b>{r.eff}</b></span>}>
                    <div className={`info-b ${r.s === 'Rejected' ? 'a' : 'g'}`}><Avatar name={r.reviewer} size={24} /><div><b>{r.reviewer}</b> · {r.s}<div>{r.comment}</div></div></div>
                  </Section>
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
    </div>
  );
}
