/**
 * Employee record hydration from the onboarding wizard's section payloads.
 *
 * WHY THIS EXISTS (user bug report, 2026-12-21):
 *   Mohith filled ALL onboarding sections and HR approved, but when HR opens
 *   his record from the Employee List (View / Edit) the details are empty.
 *   Root causes found in code:
 *     1. The wizard stores each section as JSON in EmployeeProfileSection.data
 *        and write-backs only a subset of columns (BUG_378). Bank holder/type
 *        go to `accountHolderName`/`accountType` while the detail page binds
 *        `bankAccountHolderName`/`bankAccountType` (phantom raw columns) —
 *        mismatch. Experience & Education data lands ONLY in the section JSON
 *        (buildEmployeeWriteBack has no 'experience' case) so the summary
 *        columns stay empty. Current-address fields are likewise never
 *        written back.
 *     2. GET /api/employees/[id] never read the section JSON, so everything
 *        the employee filled but that was not written back showed as '—' in
 *        View mode and bound empty in Edit mode.
 *
 * This helper merges the LATEST submission of every onboarding section onto
 * the employee object, filling ONLY keys whose column value is empty —
 * HR/DB columns always win, the section JSON fills the gaps. It never
 * overwrites a value HR set.
 */

/* eslint-disable @typescript-eslint/no-explicit-any -- mirrors onboarding-validation.ts's Record<string, any> payloads */

type AnyRec = Record<string, any>;

function str(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  return s === '' ? undefined : s;
}

function joinAddr(...parts: unknown[]): string | undefined {
  const s = parts.map((p) => str(p)).filter(Boolean) as string[];
  return s.length ? s.join(', ') : undefined;
}

function period(join?: unknown, resign?: unknown): string | undefined {
  const a = str(join);
  const b = str(resign);
  if (!a) return undefined;
  const fa = new Date(a);
  if (isNaN(fa.getTime())) return undefined;
  const faTxt = `${String(fa.getMonth() + 1).padStart(2, '0')}/${fa.getFullYear()}`;
  if (!b) return `${faTxt} – Present`;
  const fb = new Date(b);
  if (isNaN(fb.getTime())) return `${faTxt} – ?`;
  return `${faTxt} – ${String(fb.getMonth() + 1).padStart(2, '0')}/${fb.getFullYear()}`;
}

function totalExperienceText(employers: AnyRec[]): string | undefined {
  const months = employers.reduce((acc, r) => {
    const a = r?.joinDate ? new Date(String(r.joinDate)) : null;
    const b = r?.resignDate ? new Date(String(r.resignDate)) : null;
    if (!a || !b || isNaN(a.getTime()) || isNaN(b.getTime()) || b < a) return acc;
    return acc + (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
  }, 0);
  if (months <= 0) return undefined;
  return `${Math.floor(months / 12)} yrs ${months % 12} mos`;
}

/**
 * Flatten one section's wizard payload onto the canonical Employee keys.
 * Returns a partial record — the caller decides whether to apply each key
 * (only when the employee's own column is empty).
 */
export function flattenSectionData(sectionKey: string, data: AnyRec): AnyRec {
  if (!data || typeof data !== 'object') return {};
  const out: AnyRec = {};

  switch (sectionKey) {
    case 'personal': {
      const direct: [string, unknown][] = [
        ['salutation', data.salutation],
        ['middleName', data.middleName],
        ['gender', data.gender],
        ['maritalStatus', data.maritalStatus],
        ['nationality', data.nationality],
        ['religion', data.religion],
        ['fatherName', data.fatherName],
        ['motherName', data.motherName],
        ['spouseName', data.spouseName],
        ['aadhaarNumber', data.aadhaar],
        ['panNumber', data.pan],
        // BUG_506/378 — the Personal step owns the mobile number (the Address
        // step no longer carries it); it still backs up the Employee.phone column.
        ['phone', data.mobile],
        ['taxId', data.taxId],
      ];
      for (const [k, v] of direct) { const s = str(v); if (s) out[k] = s; }
      // BUG_376 — bloodGroup (Health) is a removed onboarding field and is never
      // hydrated onto the record; nothing in My Profile / the HR view reads it.
      if (data.dob) { const d = new Date(String(data.dob)); if (!isNaN(d.getTime())) out.dateOfBirth = d.toISOString(); }
      const kids = Number(data.childrenCount);
      if (!isNaN(kids) && kids > 0) out.childrenCount = kids;
      break;
    }
    case 'address': {
      const addr = joinAddr(data.permAddress1, data.permAddress2, data.permAddress3);
      if (addr) out.address = addr;
      const fields: [string, unknown][] = [
        ['city', data.permCity], ['state', data.permState],
        ['zipCode', data.permPincode], ['country', data.permCountry],
        ['phone', data.mobile], ['personalEmail', data.personalEmail],
      ];
      for (const [k, v] of fields) { const s = str(v); if (s) out[k] = s; }
      // Current address — written to the raw extra columns (only when the
      // employee explicitly said "different from permanent").
      if (data.sameAsPermanent === false) {
        const cur = joinAddr(data.currAddress1, data.currAddress2, data.currAddress3);
        const curFields: [string, unknown][] = [
          ['currentAddress', cur],
          ['currentCity', data.currCity], ['currentState', data.currState],
          ['currentZipCode', data.currPincode], ['currentCountry', data.currCountry],
        ];
        for (const [k, v] of curFields) { const s = v === undefined ? undefined : str(v); if (s) out[k] = s; }
      }
      break;
    }
    case 'bank': {
      const fields: [string, unknown][] = [
        ['accountHolderName', data.accountHolderName],
        ['bankName', data.bankName],
        ['accountType', data.accountType],
        ['bankAccountNo', data.accountNumber],
        ['bankIfscCode', data.ifsc],
      ];
      // BUG_376 — upiId is a removed onboarding field (never shown, never hydrated).
      for (const [k, v] of fields) { const s = str(v); if (s) out[k] = s; }
      break;
    }
    case 'emergency': {
      const contacts = Array.isArray(data.contacts) ? data.contacts : [];
      const first = contacts.find((c: AnyRec) => str(c?.name));
      if (first) {
        const n = str(first.name); if (n) out.emergencyContactName = n;
        const p = str(first.phone); if (p) out.emergencyContactPhone = p;
        const r = str(first.relationship); if (r) out.emergencyContactRelation = r;
      }
      break;
    }
    case 'overseas': {
      const pn = str(data.passportNumber); if (pn) out.passportNumber = pn;
      if (data.passportValidUntil) {
        const d = new Date(String(data.passportValidUntil));
        if (!isNaN(d.getTime())) out.passportExpiry = d.toISOString();
      }
      break;
    }
    case 'experience': {
      const employers: AnyRec[] = Array.isArray(data.employers) ? data.employers.filter((r: AnyRec) => str(r?.company)) : [];
      if (employers.length > 0) {
        // Most recent employer = the one with the latest joinDate that is not current.
        // (Explicit AnyRec[] — spreading an `any` row otherwise widens to `{ _j: number }`.)
        const dated: AnyRec[] = employers
          .map((r: AnyRec) => ({ ...r, _j: r.joinDate ? new Date(String(r.joinDate)).getTime() : 0 }))
          .sort((a, b) => b._j - a._j);
        const latest = dated[0];
        const lc = str(latest.company); if (lc) out.previousCompany = lc;
        const ld = str(latest.designation); if (ld) out.previousDesignation = ld;
        const per = period(latest.joinDate, latest.resignDate); if (per) out.previousEmploymentPeriod = per;
        const tot = totalExperienceText(employers); if (tot) out.totalExperience = tot;
        const uan = str(latest.uan); if (uan) out.uan = uan;
        const esi = str(latest.esi); if (esi) out.esiNumber = esi;
      }
      const edu: AnyRec[] = Array.isArray(data.education) ? data.education.filter((r: AnyRec) => str(r?.degree)) : [];
      if (edu.length > 0) {
        // Highest qualification: order by a simple degree rank, tie-break by passYear.
        const rank: Record<string, number> = {
          'phd': 10, 'mba / pgdm': 9, 'm.e / m.tech': 8, 'm.sc': 8, 'm.com': 8, 'm.a': 8,
          'b.e / b.tech': 6, 'b.sc': 6, 'b.com': 6, 'b.a': 6, 'diploma': 4, 'other': 3,
        };
        const scored = edu
          .map((r) => ({ r, s: (rank[String(r.degree).toLowerCase()] ?? 0) * 100 + (Number(r.passYear) || 0) }))
          .sort((a, b) => b.s - a.s);
        const top = scored[0].r;
        const dq = str(top.degree); if (dq) out.highestQualification = dq;
        const dsp = str(top.subject); if (dsp) out.specialization = dsp;
        const dinst = str(top.institute) || str(top.university); if (dinst) out.institute = dinst;
        const dy = str(top.passYear); if (dy) out.yearOfPassing = dy;
        const dsc = str(top.percentage); if (dsc) out.score = dsc;
      }
      break;
    }
    case 'statutory': {
      const fields: [string, unknown][] = [
        ['uan', data.uan ?? data.pfUAN],
        ['esiNumber', data.esiNumber ?? data.esi],
        ['pfNominee', data.pfNominee ?? data.pfNomineeName],
        ['taxRegime', data.taxRegime],
        ['professionalTaxNumber', data.professionalTaxNumber],
      ];
      for (const [k, v] of fields) { const s = str(v); if (s) out[k] = s; }
      break;
    }
    case 'health': {
      // Health section keys mirror the EXTRA_PROFILE_KEYS raw columns.
      const fields: [string, unknown][] = [
        ['hasChronicIllness', data.hasChronicIllness], ['chronicIllnessDetails', data.chronicIllnessDetails],
        ['hasAllergies', data.hasAllergies], ['allergyDetails', data.allergyDetails],
        ['hasDisability', data.hasDisability], ['disabilityDetails', data.disabilityDetails],
        ['isOnMedication', data.isOnMedication], ['medicationDetails', data.medicationDetails],
        ['hasHadSurgery', data.hasHadSurgery], ['surgeryDetails', data.surgeryDetails],
        ['emergencyMedicalCondition', data.emergencyMedicalCondition],
        ['primaryPhysicianName', data.primaryPhysicianName], ['primaryPhysicianPhone', data.primaryPhysicianPhone],
        ['healthInsuranceProvider', data.healthInsuranceProvider], ['healthInsurancePolicyNo', data.healthInsurancePolicyNo],
      ];
      for (const [k, v] of fields) { const s = str(v); if (s) out[k] = s; }
      break;
    }
    default:
      break;
  }
  return out;
}

/**
 * Merge the latest submission of every onboarding section onto the employee.
 * - Column values on `employee` ALWAYS win — section JSON only fills gaps.
 * - Bank holder/type are additionally mirrored across the real columns
 *   (accountHolderName/accountType) and the legacy editor columns
 *   (bankAccountHolderName/bankAccountType) so every consumer binds.
 * Returns a NEW object; the input is not mutated.
 */
export function hydrateEmployeeFromSections<T extends AnyRec>(employee: T, sectionRows: AnyRec[]): T {
  if (!employee || !Array.isArray(sectionRows) || sectionRows.length === 0) return employee;

  // Latest submission per sectionKey (highest submissionVersion wins, then submittedAt).
  const latest = new Map<string, AnyRec>();
  for (const row of sectionRows) {
    if (!row?.sectionKey || !row?.data) continue;
    let parsed: AnyRec | null = null;
    try { parsed = JSON.parse(row.data); } catch { continue; }
    if (!parsed || typeof parsed !== 'object') continue;
    const prev = latest.get(row.sectionKey);
    const v = Number(row.submissionVersion) || 0;
    const pv = prev ? Number(prev.__ver) || 0 : -1;
    if (!prev || v >= pv) latest.set(row.sectionKey, { ...parsed, __ver: v });
  }
  if (latest.size === 0) return employee;

  const flat: AnyRec = {};
  // Flatten lowest→highest version so a higher-version submission wins when
  // the same column is produced by two different sections (e.g. UAN captured
  // in both the Experience employer rows and the Statutory section).
  const ordered = Array.from(latest.entries()).sort((a, b) => (Number(a[1].__ver) || 0) - (Number(b[1].__ver) || 0));
  for (const [key, data] of ordered) {
    const payload: AnyRec = { ...data };
    delete payload.__ver; // internal sort key, not a wizard field
    Object.assign(flat, flattenSectionData(key, payload));
  }

  const out: AnyRec = { ...employee };
  for (const [k, v] of Object.entries(flat)) {
    const cur = out[k];
    const empty = cur === undefined || cur === null || (typeof cur === 'string' && cur.trim() === '');
    if (empty) out[k] = v;
  }

  // Bank holder/type mirror — the detail editor and several consumers read
  // the legacy raw columns while onboarding writes the schema columns.
  const holder = (str(out.accountHolderName) || str(out.bankAccountHolderName));
  if (holder) { out.accountHolderName = holder; out.bankAccountHolderName = holder; }
  const atype = (str(out.accountType) || str(out.bankAccountType));
  if (atype) { out.accountType = atype; out.bankAccountType = atype; }

  return out as T;
}
