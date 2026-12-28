import { getAuthInfo } from '@/lib/companyScope';

export type EmployeeFieldRule = { sensitivity: 'low' | 'high' | 'restricted'; category: string; label: string };

// BUG_379/448 — Health (Blood Group, Height, Weight), Statutory (UAN, PF, ESI,
// Professional Tax, LWF), Driving Licence, UPI ID and Domicile were removed from
// onboarding, so they can never be requested through Update Requests.
export const REMOVED_REQUEST_FIELDS = [
  'bloodGroup', 'height', 'weight', 'uan', 'pfNumber', 'pfUAN', 'esiNumber', 'esi',
  'professionalTaxNumber', 'lwfNumber', 'drivingLicenceNumber', 'drivingLicence',
  'upiId', 'domicileOfGujarat', 'spouseName', 'alternatePhone',
];

export const DEFAULT_EMPLOYEE_FIELD_RULES: Record<string, EmployeeFieldRule> = {
  phone: { sensitivity: 'low', category: 'contact', label: 'Phone Number' },
  address: { sensitivity: 'low', category: 'contact', label: 'Address' },
  city: { sensitivity: 'low', category: 'contact', label: 'City' },
  state: { sensitivity: 'low', category: 'contact', label: 'State' },
  zipCode: { sensitivity: 'low', category: 'contact', label: 'ZIP Code' },
  country: { sensitivity: 'low', category: 'contact', label: 'Country' },
  emergencyContactName: { sensitivity: 'low', category: 'contact', label: 'Emergency Contact Name' },
  emergencyContactPhone: { sensitivity: 'low', category: 'contact', label: 'Emergency Contact Phone' },
  personalEmail: { sensitivity: 'low', category: 'contact', label: 'Personal Email' },
  firstName: { sensitivity: 'high', category: 'personal', label: 'First Name' },
  lastName: { sensitivity: 'high', category: 'personal', label: 'Last Name' },
  dateOfBirth: { sensitivity: 'high', category: 'personal', label: 'Date of Birth' },
  gender: { sensitivity: 'high', category: 'personal', label: 'Gender' },
  maritalStatus: { sensitivity: 'high', category: 'personal', label: 'Marital Status' },
  nationality: { sensitivity: 'high', category: 'personal', label: 'Nationality' },
  departmentId: { sensitivity: 'high', category: 'employment', label: 'Department' },
  designationId: { sensitivity: 'high', category: 'employment', label: 'Designation' },
  branchId: { sensitivity: 'high', category: 'employment', label: 'Branch' },
  reportingManagerId: { sensitivity: 'high', category: 'employment', label: 'Reporting Manager' },
  employeeType: { sensitivity: 'high', category: 'employment', label: 'Employee Type' },
  employeeStatus: { sensitivity: 'high', category: 'employment', label: 'Employee Status' },
  bankName: { sensitivity: 'high', category: 'financial', label: 'Bank Name' },
  bankAccountNo: { sensitivity: 'high', category: 'financial', label: 'Bank Account Number' },
  bankIfscCode: { sensitivity: 'high', category: 'financial', label: 'Bank IFSC Code' },
  accountHolderName: { sensitivity: 'high', category: 'financial', label: 'Account Holder Name' },
  accountType: { sensitivity: 'high', category: 'financial', label: 'Account Type' },
  // Bug-sheet BUG_382/386 — the remaining onboarding Personal / Contact /
  // Bank / Overseas columns are requestable through Update Requests.
  middleName: { sensitivity: 'high', category: 'personal', label: 'Middle Name' },
  fatherName: { sensitivity: 'high', category: 'personal', label: 'Father / Husband Name' },
  motherName: { sensitivity: 'high', category: 'personal', label: 'Mother Name' },
  childrenCount: { sensitivity: 'high', category: 'personal', label: 'No. of Children' },
  religion: { sensitivity: 'high', category: 'personal', label: 'Religion' },
  // BUG_379/448 — Blood Group (Health) is removed from onboarding and must not
  // be offered as a requestable field. spouseName / alternatePhone were never
  // captured in onboarding either (BUG_382/413), so they are not listed.
  // BUG_382 — Suffix / Alias / Place of Birth are requestable; approved
  // values are written into the onboarding Personal section JSON.
  suffix: { sensitivity: 'high', category: 'personal', label: 'Suffix' },
  alias: { sensitivity: 'high', category: 'personal', label: 'Alias' },
  placeOfBirth: { sensitivity: 'high', category: 'personal', label: 'Place of Birth' },
  emergencyContactRelation: { sensitivity: 'low', category: 'contact', label: 'Emergency Contact Relationship' },
  currentAddress: { sensitivity: 'low', category: 'contact', label: 'Current Address Line 1' },
  currentCity: { sensitivity: 'low', category: 'contact', label: 'Current City' },
  currentState: { sensitivity: 'low', category: 'contact', label: 'Current State' },
  currentZipCode: { sensitivity: 'low', category: 'contact', label: 'Current PIN Code' },
  currentCountry: { sensitivity: 'low', category: 'contact', label: 'Current Country' },
  physicallyChallenged: { sensitivity: 'high', category: 'personal', label: 'Physically Challenged' },
  passportNumber: { sensitivity: 'high', category: 'kyc', label: 'Passport Number' },
  passportExpiry: { sensitivity: 'high', category: 'kyc', label: 'Passport Expiry Date' },
  panNumber: { sensitivity: 'high', category: 'kyc', label: 'PAN Number' },
  aadhaarNumber: { sensitivity: 'high', category: 'kyc', label: 'Aadhaar Number' },
  taxId: { sensitivity: 'high', category: 'kyc', label: 'Tax ID' },
  email: { sensitivity: 'restricted', category: 'system', label: 'Official Email' },
  employeeId: { sensitivity: 'restricted', category: 'system', label: 'Employee ID' },
  userId: { sensitivity: 'restricted', category: 'system', label: 'User ID' },
  salary: { sensitivity: 'restricted', category: 'system', label: 'Salary' },
  salaryCurrency: { sensitivity: 'restricted', category: 'system', label: 'Salary Currency' },
  salaryStructureId: { sensitivity: 'restricted', category: 'system', label: 'Salary Structure' },
  dateOfJoining: { sensitivity: 'restricted', category: 'system', label: 'Date of Joining' },
  status: { sensitivity: 'restricted', category: 'system', label: 'Employee Status' },
  // BUG_385 — Company / Legal Entity is a master-data field the employee can
  // request a change to (dropdown fed from the company masters). It was
  // 'restricted' before the bug sheet; the request still needs HR approval.
  companyId: { sensitivity: 'high', category: 'employment', label: 'Company / Legal Entity' },
};

export async function loadEmployeeFieldRules(db: Record<string, any>, req: Request): Promise<Record<string, EmployeeFieldRule>> {
  try {
    const auth = await getAuthInfo(req);
    if (!auth?.tenantId) return DEFAULT_EMPLOYEE_FIELD_RULES;
    const row = await db.setting.findFirst({ where: { tenantId: auth.tenantId, category: 'employee', key: 'employee_field_rules' } });
    if (!row) {
      await db.setting.create({ data: { tenantId: auth.tenantId, category: 'employee', key: 'employee_field_rules', value: JSON.stringify(DEFAULT_EMPLOYEE_FIELD_RULES), dataType: 'json', description: 'Employee profile field approval rules' } });
      return DEFAULT_EMPLOYEE_FIELD_RULES;
    }
    const parsed = JSON.parse(row.value);
    // Merge so tenants with a saved snapshot still pick up newly added
    // requestable fields (bug-sheet BUG_382/386 additions) — tenant values
    // keep precedence for fields they have explicitly tuned.
    const merged = parsed && typeof parsed === 'object'
      ? { ...DEFAULT_EMPLOYEE_FIELD_RULES, ...(parsed as Record<string, EmployeeFieldRule>) }
      : { ...DEFAULT_EMPLOYEE_FIELD_RULES };
    // BUG_379/448 — a tenant snapshot saved before the Health / Statutory
    // removal must not resurrect those fields as requestable.
    for (const removed of REMOVED_REQUEST_FIELDS) delete merged[removed];
    return merged;
  } catch { return DEFAULT_EMPLOYEE_FIELD_RULES; }
}

export async function loadEmployeeSetting<T>(db: Record<string, any>, req: Request, key: string, seed: T): Promise<T> {
  try {
    const auth = await getAuthInfo(req);
    if (!auth?.tenantId) return seed;
    const row = await db.setting.findFirst({ where: { tenantId: auth.tenantId, category: 'employee', key } });
    if (!row) {
      await db.setting.create({ data: { tenantId: auth.tenantId, category: 'employee', key, value: JSON.stringify(seed), dataType: typeof seed === 'object' ? 'json' : typeof seed, description: `Employee setting: ${key}` } });
      return seed;
    }
    return JSON.parse(row.value) as T;
  } catch { return seed; }
}
