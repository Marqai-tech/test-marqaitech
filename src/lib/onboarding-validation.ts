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
 */

export function validateSectionData(sectionKey: string, data: Record<string, any>): Record<string, string> {
  const e: Record<string, string> = {};
  const REQ = 'This field is required';
  const req = (k: string, v: any, msg?: string) => {
    if (v === undefined || v === null || String(v).trim() === '') e[k] = msg || REQ;
  };
  const filledRow = (r: any) => r && Object.values(r).some((v) => String(v ?? '').trim() !== '');
  const isPhone = (v: string) => /^[+\d][\d\s\-()]{7,15}$/.test(String(v).trim());
  const isEmail = (v: string) => /^\S+@\S+\.\S+$/.test(String(v).trim());

  switch (sectionKey) {
    case 'personal': {
      req('dob', data.dob);
      req('gender', data.gender);
      req('maritalStatus', data.maritalStatus);
      req('nationality', data.nationality);
      req('pan', data.pan);
      if (data.pan && !/^[A-Za-z]{5}[0-9]{4}[A-Za-z]$/.test(String(data.pan).trim())) e.pan = 'PAN must look like ABCDE1234F';
      if (data.aadhaar && !/^\d{12}$/.test(String(data.aadhaar).trim())) e.aadhaar = 'Aadhaar must be 12 digits';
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
      req('mobile', data.mobile);
      if (data.mobile && !isPhone(String(data.mobile))) e.mobile = 'Enter a valid phone number';
      req('personalEmail', data.personalEmail);
      if (data.personalEmail && !isEmail(String(data.personalEmail))) e.personalEmail = 'Enter a valid email address';
      break;
    }
    case 'bank': {
      req('accountHolderName', data.accountHolderName);
      req('bankName', data.bankName);
      req('accountType', data.accountType);
      req('accountNumber', data.accountNumber);
      req('confirmAccountNumber', data.confirmAccountNumber);
      req('ifsc', data.ifsc);
      if (data.accountNumber && data.confirmAccountNumber && String(data.accountNumber) !== String(data.confirmAccountNumber)) {
        e.confirmAccountNumber = 'Account numbers do not match';
      }
      if (data.ifsc && !/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(String(data.ifsc).trim())) e.ifsc = 'IFSC must look like HDFC0001234';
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
      const deps = (Array.isArray(data.dependents) ? data.dependents : []).filter(filledRow);
      deps.forEach((d: any, i: number) => {
        req(`d${i}-name`, d.name);
        req(`d${i}-gender`, d.gender);
        req(`d${i}-relation`, d.relation);
        req(`d${i}-occupation`, d.occupation);
      });
      break;
    }
    case 'experience': {
      if (data.isFresher === true || data.isFresher === 'Yes') break; // fresher → nothing mandatory
      const employers = (Array.isArray(data.employers) ? data.employers : []).filter(filledRow);
      if (!employers.length) { e.employers = 'Add at least one employer, or tick "I am a fresher"'; break; }
      employers.forEach((r: any, i: number) => {
        req(`e${i}-company`, r.company);
        req(`e${i}-industry`, r.industry);
        req(`e${i}-designation`, r.designation);
        req(`e${i}-joinDate`, r.joinDate);
        req(`e${i}-resignDate`, r.resignDate);
      });
      const edu = (Array.isArray(data.education) ? data.education : []).filter(filledRow);
      if (!edu.length) { e.education = 'Add at least one qualification'; break; }
      edu.forEach((q: any, i: number) => {
        req(`q${i}-degree`, q.degree);
        req(`q${i}-institute`, q.institute);
        req(`q${i}-university`, q.university);
        req(`q${i}-passMonth`, q.passMonth);
        req(`q${i}-passYear`, q.passYear);
        req(`q${i}-percentage`, q.percentage);
        req(`q${i}-division`, q.division);
      });
      break;
    }
  }
  return e;
}

/**
 * BUG_378 — map submitted onboarding section data onto the Employee record so
 * everything the employee fills shows up in My Profile (HR-side fields stay
 * authoritative for HR-owned columns; employee-entered values fill the rest).
 * Returns a Prisma update patch — undefined values are ignored by Prisma.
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
        phone: str(data.mobile),
        personalEmail: str(data.personalEmail),
      };
    }
    case 'bank': {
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
