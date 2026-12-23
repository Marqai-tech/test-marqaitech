'use client';

/**
 * Company Module — master configuration (Dec 2026 rebuild).
 *
 * Mirrors the reference "Company Module Masters" document: every master that
 * the Company module owns, its field specification, the ID-format prefix and
 * the EmployeeMasterItem `type` it is stored under (via /api/employee-masters).
 *
 * Entities (Company / Plant / Branch) and the three real-table masters
 * (Departments / Designations / Grades) link to their dedicated pages; the
 * remaining nine render through the generic /company/masters/[type] page.
 */

export type MasterFieldType = 'auto' | 'text' | 'num' | 'date' | 'drop';
export type MasterDropSource = 'department' | 'designation' | 'employee_type' | 'level' | 'currency';

export interface MasterFieldSpec {
  label: string;
  mandatory: boolean;
  type: MasterFieldType;
  len?: number;
  dropFrom?: MasterDropSource;
  /** Where the value is persisted on EmployeeMasterItem */
  store: 'code' | 'name' | 'extra' | 'section';
  /** Display column index order (auto ID first, name second …) */
}

export interface MasterConfig {
  key: string;
  /** ?type= value for /api/employee-masters */
  apiType: string;
  title: string;
  one: string;
  icon: string;
  color: string;
  bg: string;
  description: string;
  prefix: string;
  group: 'Organisation' | 'Workforce' | 'Finance & Geo';
  fields: MasterFieldSpec[];
  /** Table columns: which stored fields to show, in order */
  columns: Array<{ label: string; store: MasterFieldSpec['store']; mono?: boolean }>;
}

const f = (
  label: string,
  mandatory: boolean,
  type: MasterFieldType,
  len: number | undefined,
  store: MasterFieldSpec['store'],
  dropFrom?: MasterDropSource
): MasterFieldSpec => ({ label, mandatory, type, len, store, dropFrom });

export const COMPANY_MASTERS: MasterConfig[] = [
  {
    key: 'costcenter', apiType: 'cost_center', title: 'Cost Centers', one: 'Cost Center',
    icon: 'coins', color: '#0ea5e9', bg: '#e0f2fe', prefix: 'CC',
    description: 'Group expenses for payroll costing', group: 'Organisation',
    fields: [f('Cost Center ID', true, 'auto', 10, 'code'), f('Cost Center Name', true, 'text', 26, 'name')],
    columns: [{ label: 'Cost Center ID', store: 'code', mono: true }, { label: 'Cost Center Name', store: 'name' }],
  },
  {
    key: 'subdept', apiType: 'sub_department', title: 'Sub Departments', one: 'Sub Department',
    icon: 'split', color: '#14b8a6', bg: '#ccfbf1', prefix: 'SDP',
    description: 'Teams nested under a department', group: 'Organisation',
    fields: [
      f('Department Name', true, 'drop', 26, 'extra', 'department'),
      f('Sub Department ID', true, 'auto', 10, 'code'),
      f('Sub Department Name', true, 'text', 26, 'name'),
    ],
    columns: [{ label: 'Sub Department ID', store: 'code', mono: true }, { label: 'Sub Department Name', store: 'name' }, { label: 'Department', store: 'extra' }],
  },
  {
    key: 'emptype', apiType: 'employment_type', title: 'Employee Types', one: 'Employee Type',
    icon: 'users', color: '#6366f1', bg: '#e0e7ff', prefix: 'ET',
    description: 'Full-time, contract, intern and more', group: 'Workforce',
    fields: [f('Employee Type ID', true, 'auto', 10, 'code'), f('Employee Type Name', true, 'text', 26, 'name')],
    columns: [{ label: 'Employee Type ID', store: 'code', mono: true }, { label: 'Employee Type Name', store: 'name' }],
  },
  {
    key: 'empsub', apiType: 'employee_sub_type', title: 'Employee Sub Types', one: 'Employee Sub Type',
    icon: 'user', color: '#8b5cf6', bg: '#ede9fe', prefix: 'EST',
    description: 'Finer classification under each type', group: 'Workforce',
    fields: [
      f('Employee Type Name', true, 'drop', 26, 'extra', 'employee_type'),
      f('Employee Sub Type ID', true, 'auto', 10, 'code'),
      f('Employee Sub Type', true, 'text', 26, 'name'),
    ],
    columns: [{ label: 'Sub Type ID', store: 'code', mono: true }, { label: 'Employee Sub Type', store: 'name' }, { label: 'Employee Type', store: 'extra' }],
  },
  {
    key: 'contractor', apiType: 'contractor', title: 'Contractors', one: 'Contractor',
    icon: 'hardhat', color: '#d97706', bg: '#fef3c7', prefix: 'VND',
    description: 'Vendors supplying contract labour', group: 'Workforce',
    fields: [f('Contractor ID', true, 'auto', 10, 'code'), f('Contractor Name', true, 'text', 26, 'name')],
    columns: [{ label: 'Contractor ID', store: 'code', mono: true }, { label: 'Contractor Name', store: 'name' }],
  },
  {
    key: 'role', apiType: 'role', title: 'Roles', one: 'Role',
    icon: 'shield', color: '#0f766e', bg: '#ccfbf1', prefix: 'ROL',
    description: 'Access roles assigned to users', group: 'Workforce',
    fields: [f('Role ID', true, 'auto', 10, 'code'), f('Role Name', true, 'text', 26, 'name'), f('Description', false, 'text', 40, 'extra')],
    columns: [{ label: 'Role ID', store: 'code', mono: true }, { label: 'Role Name', store: 'name' }, { label: 'Description', store: 'extra' }],
  },
  {
    key: 'bank', apiType: 'bank', title: 'Banks', one: 'Bank',
    icon: 'bank', color: '#2563eb', bg: '#dbeafe', prefix: 'BNK',
    description: 'Banks used for salary transfer', group: 'Finance & Geo',
    fields: [
      f('Bank ID', true, 'auto', 10, 'code'),
      f('Bank Name', true, 'text', 26, 'name'),
      f('Bank Branch Name', false, 'text', 15, 'section'),
      f('IFSC Code', true, 'text', 11, 'extra'),
    ],
    columns: [{ label: 'Bank ID', store: 'code', mono: true }, { label: 'Bank Name', store: 'name' }, { label: 'Branch', store: 'section' }, { label: 'IFSC Code', store: 'extra', mono: true }],
  },
  {
    key: 'country', apiType: 'country', title: 'Countries', one: 'Country',
    icon: 'globe', color: '#0891b2', bg: '#cffafe', prefix: 'CTY',
    description: 'Countries of operation', group: 'Finance & Geo',
    fields: [f('Country ID', true, 'auto', 10, 'code'), f('Country Name', true, 'text', 26, 'name'), f('ISO Code', false, 'text', 2, 'extra')],
    columns: [{ label: 'Country ID', store: 'code', mono: true }, { label: 'Country Name', store: 'name' }, { label: 'ISO', store: 'extra' }],
  },
  {
    key: 'currency', apiType: 'currency', title: 'Currencies', one: 'Currency',
    icon: 'wallet', color: '#65a30d', bg: '#ecfccb', prefix: 'CUR',
    description: 'Currencies & conversion to Rupees', group: 'Finance & Geo',
    fields: [f('Currency ID', true, 'auto', 10, 'code'), f('Currency Name', true, 'text', 26, 'name'), f('Conversion Rate for ₹', true, 'num', 8, 'extra')],
    columns: [{ label: 'Currency ID', store: 'code', mono: true }, { label: 'Currency Name', store: 'name' }, { label: '₹ Rate', store: 'extra' }],
  },
];

export const MASTER_BY_KEY: Record<string, MasterConfig> = Object.fromEntries(
  COMPANY_MASTERS.map((m) => [m.key, m])
);

// Entity + real-table masters for the hub / dashboard Masters tab
export const ENTITY_CARDS = [
  { key: 'companies', title: 'Companies', description: 'Company profile, addresses & statutory registrations', icon: 'building', color: '#15803d', bg: '#dcfce7', href: '/company/companies' },
  { key: 'plants', title: 'Plants', description: 'Operating units · max 2 per company (set in Settings)', icon: 'factory', color: '#1d4ed8', bg: '#dbeafe', href: '/company/plants' },
  { key: 'branches', title: 'Branches', description: 'Office locations linked to plants & companies', icon: 'pin', color: '#b45309', bg: '#fef3c7', href: '/company/branches' },
];

export const REAL_TABLE_MASTERS = [
  { key: 'departments', title: 'Departments', description: 'Functional departments within the organisation', icon: 'layers', color: '#16a34a', bg: '#dcfce7', href: '/company/departments' },
  { key: 'designations', title: 'Designations', description: 'Job titles used across employee records', icon: 'award', color: '#f59e0b', bg: '#fef3c7', href: '/company/designations' },
  { key: 'grades', title: 'Grades', description: 'Grades derived from designation and level', icon: 'tag', color: '#ec4899', bg: '#fdf2f8', href: '/company/grades' },
];

export const MASTER_GROUPS = ['All', 'Entities', 'Organisation', 'Workforce', 'Finance & Geo'] as const;

export function masterStoreValue(item: Record<string, unknown>, store: MasterFieldSpec['store']): string {
  if (!item) return '';
  return String(item[store] ?? '');
}

export function buildMasterPayload(config: MasterConfig, v: Record<string, string>, nextId: string): Record<string, unknown> {
  const payload: Record<string, unknown> = { type: config.apiType };
  for (const field of config.fields) {
    const raw = v[field.label] ?? '';
    if (field.type === 'auto') payload[field.store] = nextId;
    else if (raw !== '') payload[field.store] = raw;
    else payload[field.store] = field.store === 'name' ? '' : null;
  }
  return payload;
}

export function typeLabel(t: MasterFieldType): string {
  if (t === 'auto') return 'Auto';
  if (t === 'drop') return 'Drop down';
  if (t === 'num' || t === 'date') return t === 'num' ? 'Number' : 'Date';
  return 'Varchar';
}
