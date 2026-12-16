// Mock data for the Onboarding 2.0 module.
// Demo-only: no database wiring. All runtime state lives in the zustand store.

export type Role = 'HR Admin' | 'Manager' | 'Finance Admin' | 'Recruiter' | 'IT Admin';
export type OwnerRole = Role | 'Buddy';

export interface Employee {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export const EMPLOYEES: Employee[] = [
  { id: 'e1', name: 'Madhuri', email: 'madhuri@marqaitech.com', role: 'HR Admin' },
  { id: 'e2', name: 'Shaik Siraj', email: 'siraj@marqaitech.com', role: 'Manager' },
  { id: 'e3', name: 'Manoj', email: 'manoj@marqaitech.com', role: 'Finance Admin' },
  { id: 'e4', name: 'Amrutha', email: 'amrutha@marqaitech.com', role: 'Recruiter' },
  { id: 'e5', name: 'Mallesh', email: 'mallesh@marqaitech.com', role: 'HR Admin' },
  { id: 'e6', name: 'Syed Shazeb', email: 'itadmin@marqaitech.com', role: 'IT Admin' },
];

export function employeeById(id: string | null | undefined): Employee | null {
  if (!id) return null;
  return EMPLOYEES.find((e) => e.id === id) ?? null;
}

/** Resolve a template owner role to a concrete employee id. */
export function resolveOwnerRole(
  role: OwnerRole,
  managerId: string | null,
  buddyId: string | null,
): string {
  if (role === 'Buddy') return buddyId ?? '';
  if (role === 'Manager') return managerId ?? '';
  const match = EMPLOYEES.find((e) => e.role === role);
  return match ? match.id : '';
}

// ---------- item shapes attached to a new hire ----------

export type DocStatus = 'pending' | 'submitted' | 'verified';
export interface DocumentItem {
  id: string;
  name: string;
  required: boolean;
  status: DocStatus;
}

export type PolicyStatus = 'sent' | 'acknowledged';
export interface PolicyItem {
  id: string;
  name: string;
  category: string;
  status: PolicyStatus;
  acknowledgedAt?: string;
}

export type SessionType = 'induction' | 'orientation';
export type SessionStatus = 'scheduled' | 'completed';
export interface SessionItem {
  id: string;
  title: string;
  type: SessionType;
  day: string;
  time: string;
  ownerRole: OwnerRole;
  status: SessionStatus;
}

export type TrainingStatus = 'not-started' | 'in-progress' | 'completed';
export interface TrainingItem {
  id: string;
  name: string;
  duration: string;
  mode: 'Self-paced' | 'Live session';
  progress: number; // 0-100
  status: TrainingStatus;
}

export type TaskStatus = 'todo' | 'in-progress' | 'done';
export interface TaskItem {
  id: string;
  title: string;
  ownerRole?: OwnerRole;
  ownerId: string; // '' = owner not picked yet
  due: string;
  status: TaskStatus;
}

export interface NewHire {
  id: string;
  name: string;
  email: string;
  position: string;
  department: string;
  startDate: string;
  workMode: 'Office' | 'Remote' | 'Hybrid';
  employmentType: 'Full-time' | 'Part-time' | 'Contract' | 'Intern';
  templateId: string | null;
  managerId: string | null;
  buddyId: string | null;
  documents: DocumentItem[];
  policies: PolicyItem[];
  sessions: SessionItem[];
  trainings: TrainingItem[];
  tasks: TaskItem[];
  status: 'draft' | 'launched' | 'completed';
  launchedAt?: string;
}

// ---------- templates ----------

export interface OnboardingTemplate {
  id: string;
  name: string;
  tagline: string;
  documents: { name: string; required: boolean }[];
  policies: { name: string; category: string }[];
  sessions: { title: string; type: SessionType; day: string; time: string; ownerRole: OwnerRole }[];
  trainings: { name: string; duration: string; mode: 'Self-paced' | 'Live session' }[];
  tasks: { title: string; ownerRole: OwnerRole; due: string }[];
}

export const TEMPLATES: OnboardingTemplate[] = [
  {
    id: 't1',
    name: 'Engineering Onboarding',
    tagline: 'For engineers joining product and platform teams',
    documents: [
      { name: 'Offer Letter (signed)', required: true },
      { name: 'Aadhaar / ID Proof', required: true },
      { name: 'PAN Card', required: true },
      { name: 'Educational Certificates', required: true },
      { name: 'Address Proof', required: false },
      { name: 'Bank Account Details', required: true },
      { name: 'Relieving Letter (previous employer)', required: false },
    ],
    policies: [
      { name: 'Code of Conduct', category: 'General' },
      { name: 'Leave & Attendance Policy', category: 'HR' },
      { name: 'IT Security & Data Privacy', category: 'IT' },
      { name: 'Anti-Harassment (POSH)', category: 'HR' },
    ],
    sessions: [
      { title: 'Welcome & Company Overview', type: 'orientation', day: 'Day 1', time: '10:00 AM', ownerRole: 'HR Admin' },
      { title: 'Culture, Values & Mission', type: 'orientation', day: 'Day 1', time: '11:30 AM', ownerRole: 'HR Admin' },
      { title: 'Office Tour & Team Introductions', type: 'induction', day: 'Day 1', time: '02:00 PM', ownerRole: 'Manager' },
      { title: 'IT Setup: Laptop, Email & Tools', type: 'induction', day: 'Day 2', time: '10:00 AM', ownerRole: 'IT Admin' },
      { title: 'Team Lunch with Buddy', type: 'induction', day: 'Day 2', time: '01:00 PM', ownerRole: 'Buddy' },
      { title: '30-60-90 Day Goal Setting', type: 'induction', day: 'Day 7', time: '04:00 PM', ownerRole: 'Manager' },
    ],
    trainings: [
      { name: 'Security Awareness 101', duration: '45 min', mode: 'Self-paced' },
      { name: 'Product Fundamentals', duration: '2 hrs', mode: 'Self-paced' },
      { name: 'Codebase Walkthrough', duration: '3 hrs', mode: 'Live session' },
      { name: 'POSH Compliance Training', duration: '1 hr', mode: 'Self-paced' },
    ],
    tasks: [
      { title: 'Create corporate email & Slack account', ownerRole: 'IT Admin', due: 'Day 1' },
      { title: 'Issue laptop & access badges', ownerRole: 'IT Admin', due: 'Day 1' },
      { title: 'Add employee to payroll', ownerRole: 'Finance Admin', due: 'Day 3' },
      { title: 'Ship welcome kit & merch', ownerRole: 'HR Admin', due: 'Day 2' },
      { title: 'Schedule first 1:1 with manager', ownerRole: 'Manager', due: 'Day 1' },
      { title: 'Buddy introduction call', ownerRole: 'Buddy', due: 'Day 1' },
      { title: 'Assign first starter ticket', ownerRole: 'Manager', due: 'Day 5' },
    ],
  },
  {
    id: 't2',
    name: 'Sales Onboarding',
    tagline: 'For sales and customer-facing roles',
    documents: [
      { name: 'Offer Letter (signed)', required: true },
      { name: 'Aadhaar / ID Proof', required: true },
      { name: 'PAN Card', required: true },
      { name: 'Bank Account Details', required: true },
    ],
    policies: [
      { name: 'Code of Conduct', category: 'General' },
      { name: 'Leave & Attendance Policy', category: 'HR' },
      { name: 'Sales Commission Policy', category: 'Compensation' },
      { name: 'Anti-Harassment (POSH)', category: 'HR' },
    ],
    sessions: [
      { title: 'Welcome & Company Overview', type: 'orientation', day: 'Day 1', time: '10:00 AM', ownerRole: 'HR Admin' },
      { title: 'Sales Org Structure & Territories', type: 'orientation', day: 'Day 1', time: '11:30 AM', ownerRole: 'Manager' },
      { title: 'CRM Access & Pipeline Tour', type: 'induction', day: 'Day 2', time: '10:00 AM', ownerRole: 'IT Admin' },
      { title: 'Shadow a Discovery Call', type: 'induction', day: 'Day 3', time: '03:00 PM', ownerRole: 'Buddy' },
      { title: 'Pitch & Demo Certification', type: 'induction', day: 'Day 7', time: '11:00 AM', ownerRole: 'Manager' },
    ],
    trainings: [
      { name: 'Security Awareness 101', duration: '45 min', mode: 'Self-paced' },
      { name: 'CRM Mastery: Basics', duration: '2 hrs', mode: 'Self-paced' },
      { name: 'Sales Pitch Bootcamp', duration: '4 hrs', mode: 'Live session' },
      { name: 'Product 101 for Sales', duration: '2 hrs', mode: 'Self-paced' },
    ],
    tasks: [
      { title: 'Create CRM login & email account', ownerRole: 'IT Admin', due: 'Day 1' },
      { title: 'Add employee to payroll', ownerRole: 'Finance Admin', due: 'Day 3' },
      { title: 'Ship welcome kit & merch', ownerRole: 'HR Admin', due: 'Day 2' },
      { title: 'Schedule first 1:1 with manager', ownerRole: 'Manager', due: 'Day 1' },
      { title: 'Buddy introduction call', ownerRole: 'Buddy', due: 'Day 1' },
      { title: 'Assign first 10 leads', ownerRole: 'Manager', due: 'Day 5' },
    ],
  },
  {
    id: 't3',
    name: 'General Onboarding',
    tagline: 'A light universal flow that fits any role',
    documents: [
      { name: 'Offer Letter (signed)', required: true },
      { name: 'Aadhaar / ID Proof', required: true },
      { name: 'Bank Account Details', required: true },
    ],
    policies: [
      { name: 'Code of Conduct', category: 'General' },
      { name: 'Leave & Attendance Policy', category: 'HR' },
    ],
    sessions: [
      { title: 'Welcome & Company Overview', type: 'orientation', day: 'Day 1', time: '10:00 AM', ownerRole: 'HR Admin' },
      { title: 'Office Tour & Team Introductions', type: 'induction', day: 'Day 1', time: '02:00 PM', ownerRole: 'Manager' },
    ],
    trainings: [{ name: 'Security Awareness 101', duration: '45 min', mode: 'Self-paced' }],
    tasks: [
      { title: 'Create corporate email account', ownerRole: 'IT Admin', due: 'Day 1' },
      { title: 'Add employee to payroll', ownerRole: 'Finance Admin', due: 'Day 3' },
      { title: 'Ship welcome kit', ownerRole: 'HR Admin', due: 'Day 2' },
      { title: 'Schedule first 1:1 with manager', ownerRole: 'Manager', due: 'Day 1' },
    ],
  },
];

export function templateById(id: string | null | undefined): OnboardingTemplate | null {
  if (!id) return null;
  return TEMPLATES.find((t) => t.id === id) ?? null;
}

// ---------- seed hires (demo pipeline) ----------

export const SEED_HIRES: NewHire[] = [
  {
    id: 'h1',
    name: 'Rahul Sharma',
    email: 'rahul.sharma@marqaitech.com',
    position: 'Software Engineer',
    department: 'Engineering',
    startDate: 'Jun 2, 2025',
    workMode: 'Hybrid',
    employmentType: 'Full-time',
    templateId: 't1',
    managerId: 'e2',
    buddyId: 'e6',
    status: 'launched',
    launchedAt: '2 days ago',
    documents: [
      { id: 'd-101', name: 'Offer Letter (signed)', required: true, status: 'verified' },
      { id: 'd-102', name: 'Aadhaar / ID Proof', required: true, status: 'verified' },
      { id: 'd-103', name: 'PAN Card', required: true, status: 'verified' },
      { id: 'd-104', name: 'Educational Certificates', required: true, status: 'submitted' },
      { id: 'd-105', name: 'Address Proof', required: false, status: 'pending' },
      { id: 'd-106', name: 'Bank Account Details', required: true, status: 'verified' },
      { id: 'd-107', name: 'Relieving Letter (previous employer)', required: false, status: 'pending' },
    ],
    policies: [
      { id: 'p-101', name: 'Code of Conduct', category: 'General', status: 'acknowledged', acknowledgedAt: '2 days ago' },
      { id: 'p-102', name: 'Leave & Attendance Policy', category: 'HR', status: 'acknowledged', acknowledgedAt: '2 days ago' },
      { id: 'p-103', name: 'IT Security & Data Privacy', category: 'IT', status: 'sent' },
      { id: 'p-104', name: 'Anti-Harassment (POSH)', category: 'HR', status: 'sent' },
    ],
    sessions: [
      { id: 's-101', title: 'Welcome & Company Overview', type: 'orientation', day: 'Day 1', time: '10:00 AM', ownerRole: 'HR Admin', status: 'completed' },
      { id: 's-102', title: 'Culture, Values & Mission', type: 'orientation', day: 'Day 1', time: '11:30 AM', ownerRole: 'HR Admin', status: 'completed' },
      { id: 's-103', title: 'Office Tour & Team Introductions', type: 'induction', day: 'Day 1', time: '02:00 PM', ownerRole: 'Manager', status: 'completed' },
      { id: 's-104', title: 'IT Setup: Laptop, Email & Tools', type: 'induction', day: 'Day 2', time: '10:00 AM', ownerRole: 'IT Admin', status: 'scheduled' },
      { id: 's-105', title: 'Team Lunch with Buddy', type: 'induction', day: 'Day 2', time: '01:00 PM', ownerRole: 'Buddy', status: 'scheduled' },
      { id: 's-106', title: '30-60-90 Day Goal Setting', type: 'induction', day: 'Day 7', time: '04:00 PM', ownerRole: 'Manager', status: 'scheduled' },
    ],
    trainings: [
      { id: 'tr-101', name: 'Security Awareness 101', duration: '45 min', mode: 'Self-paced', progress: 100, status: 'completed' },
      { id: 'tr-102', name: 'Product Fundamentals', duration: '2 hrs', mode: 'Self-paced', progress: 45, status: 'in-progress' },
      { id: 'tr-103', name: 'Codebase Walkthrough', duration: '3 hrs', mode: 'Live session', progress: 0, status: 'not-started' },
      { id: 'tr-104', name: 'POSH Compliance Training', duration: '1 hr', mode: 'Self-paced', progress: 0, status: 'not-started' },
    ],
    tasks: [
      { id: 'k-101', title: 'Create corporate email & Slack account', ownerRole: 'IT Admin', ownerId: 'e6', due: 'Day 1', status: 'done' },
      { id: 'k-102', title: 'Issue laptop & access badges', ownerRole: 'IT Admin', ownerId: 'e6', due: 'Day 1', status: 'done' },
      { id: 'k-103', title: 'Add employee to payroll', ownerRole: 'Finance Admin', ownerId: 'e3', due: 'Day 3', status: 'done' },
      { id: 'k-104', title: 'Ship welcome kit & merch', ownerRole: 'HR Admin', ownerId: 'e1', due: 'Day 2', status: 'done' },
      { id: 'k-105', title: 'Schedule first 1:1 with manager', ownerRole: 'Manager', ownerId: 'e2', due: 'Day 1', status: 'done' },
      { id: 'k-106', title: 'Buddy introduction call', ownerRole: 'Buddy', ownerId: 'e6', due: 'Day 1', status: 'done' },
      { id: 'k-107', title: 'Assign first starter ticket', ownerRole: 'Manager', ownerId: 'e2', due: 'Day 5', status: 'in-progress' },
    ],
  },
  {
    id: 'h2',
    name: 'Priya Nair',
    email: 'priya.nair@marqaitech.com',
    position: 'QA Engineer',
    department: 'Engineering',
    startDate: 'Jun 16, 2025',
    workMode: 'Hybrid',
    employmentType: 'Full-time',
    templateId: 't1',
    managerId: 'e2',
    buddyId: 'e4',
    status: 'launched',
    launchedAt: 'today',
    documents: [
      { id: 'd-201', name: 'Offer Letter (signed)', required: true, status: 'verified' },
      { id: 'd-202', name: 'Aadhaar / ID Proof', required: true, status: 'pending' },
      { id: 'd-203', name: 'PAN Card', required: true, status: 'pending' },
      { id: 'd-204', name: 'Educational Certificates', required: true, status: 'pending' },
      { id: 'd-205', name: 'Address Proof', required: false, status: 'pending' },
      { id: 'd-206', name: 'Bank Account Details', required: true, status: 'pending' },
      { id: 'd-207', name: 'Relieving Letter (previous employer)', required: false, status: 'pending' },
    ],
    policies: [
      { id: 'p-201', name: 'Code of Conduct', category: 'General', status: 'sent' },
      { id: 'p-202', name: 'Leave & Attendance Policy', category: 'HR', status: 'sent' },
      { id: 'p-203', name: 'IT Security & Data Privacy', category: 'IT', status: 'sent' },
      { id: 'p-204', name: 'Anti-Harassment (POSH)', category: 'HR', status: 'sent' },
    ],
    sessions: [
      { id: 's-201', title: 'Welcome & Company Overview', type: 'orientation', day: 'Day 1', time: '10:00 AM', ownerRole: 'HR Admin', status: 'scheduled' },
      { id: 's-202', title: 'Culture, Values & Mission', type: 'orientation', day: 'Day 1', time: '11:30 AM', ownerRole: 'HR Admin', status: 'scheduled' },
      { id: 's-203', title: 'Office Tour & Team Introductions', type: 'induction', day: 'Day 1', time: '02:00 PM', ownerRole: 'Manager', status: 'scheduled' },
      { id: 's-204', title: 'IT Setup: Laptop, Email & Tools', type: 'induction', day: 'Day 2', time: '10:00 AM', ownerRole: 'IT Admin', status: 'scheduled' },
      { id: 's-205', title: 'Team Lunch with Buddy', type: 'induction', day: 'Day 2', time: '01:00 PM', ownerRole: 'Buddy', status: 'scheduled' },
      { id: 's-206', title: '30-60-90 Day Goal Setting', type: 'induction', day: 'Day 7', time: '04:00 PM', ownerRole: 'Manager', status: 'scheduled' },
    ],
    trainings: [
      { id: 'tr-201', name: 'Security Awareness 101', duration: '45 min', mode: 'Self-paced', progress: 0, status: 'not-started' },
      { id: 'tr-202', name: 'Product Fundamentals', duration: '2 hrs', mode: 'Self-paced', progress: 0, status: 'not-started' },
      { id: 'tr-203', name: 'Codebase Walkthrough', duration: '3 hrs', mode: 'Live session', progress: 0, status: 'not-started' },
      { id: 'tr-204', name: 'POSH Compliance Training', duration: '1 hr', mode: 'Self-paced', progress: 0, status: 'not-started' },
    ],
    tasks: [
      { id: 'k-201', title: 'Create corporate email & Slack account', ownerRole: 'IT Admin', ownerId: 'e6', due: 'Day 1', status: 'in-progress' },
      { id: 'k-202', title: 'Issue laptop & access badges', ownerRole: 'IT Admin', ownerId: 'e6', due: 'Day 1', status: 'todo' },
      { id: 'k-203', title: 'Add employee to payroll', ownerRole: 'Finance Admin', ownerId: 'e3', due: 'Day 3', status: 'todo' },
      { id: 'k-204', title: 'Ship welcome kit & merch', ownerRole: 'HR Admin', ownerId: 'e1', due: 'Day 2', status: 'todo' },
      { id: 'k-205', title: 'Schedule first 1:1 with manager', ownerRole: 'Manager', ownerId: 'e2', due: 'Day 1', status: 'todo' },
      { id: 'k-206', title: 'Buddy introduction call', ownerRole: 'Buddy', ownerId: 'e4', due: 'Day 1', status: 'todo' },
      { id: 'k-207', title: 'Assign first starter ticket', ownerRole: 'Manager', ownerId: 'e2', due: 'Day 5', status: 'todo' },
    ],
  },
  {
    id: 'h3',
    name: 'Arjun Mehta',
    email: 'arjun.mehta@marqaitech.com',
    position: 'Sales Executive',
    department: 'Sales',
    startDate: 'May 19, 2025',
    workMode: 'Office',
    employmentType: 'Full-time',
    templateId: 't2',
    managerId: 'e2',
    buddyId: 'e5',
    status: 'launched',
    launchedAt: '3 weeks ago',
    documents: [
      { id: 'd-301', name: 'Offer Letter (signed)', required: true, status: 'verified' },
      { id: 'd-302', name: 'Aadhaar / ID Proof', required: true, status: 'verified' },
      { id: 'd-303', name: 'PAN Card', required: true, status: 'verified' },
      { id: 'd-304', name: 'Bank Account Details', required: true, status: 'verified' },
    ],
    policies: [
      { id: 'p-301', name: 'Code of Conduct', category: 'General', status: 'acknowledged', acknowledgedAt: '3 weeks ago' },
      { id: 'p-302', name: 'Leave & Attendance Policy', category: 'HR', status: 'acknowledged', acknowledgedAt: '3 weeks ago' },
      { id: 'p-303', name: 'Sales Commission Policy', category: 'Compensation', status: 'acknowledged', acknowledgedAt: '2 weeks ago' },
      { id: 'p-304', name: 'Anti-Harassment (POSH)', category: 'HR', status: 'acknowledged', acknowledgedAt: '2 weeks ago' },
    ],
    sessions: [
      { id: 's-301', title: 'Welcome & Company Overview', type: 'orientation', day: 'Day 1', time: '10:00 AM', ownerRole: 'HR Admin', status: 'completed' },
      { id: 's-302', title: 'Sales Org Structure & Territories', type: 'orientation', day: 'Day 1', time: '11:30 AM', ownerRole: 'Manager', status: 'completed' },
      { id: 's-303', title: 'CRM Access & Pipeline Tour', type: 'induction', day: 'Day 2', time: '10:00 AM', ownerRole: 'IT Admin', status: 'completed' },
      { id: 's-304', title: 'Shadow a Discovery Call', type: 'induction', day: 'Day 3', time: '03:00 PM', ownerRole: 'Buddy', status: 'completed' },
      { id: 's-305', title: 'Pitch & Demo Certification', type: 'induction', day: 'Day 7', time: '11:00 AM', ownerRole: 'Manager', status: 'scheduled' },
    ],
    trainings: [
      { id: 'tr-301', name: 'Security Awareness 101', duration: '45 min', mode: 'Self-paced', progress: 100, status: 'completed' },
      { id: 'tr-302', name: 'CRM Mastery: Basics', duration: '2 hrs', mode: 'Self-paced', progress: 100, status: 'completed' },
      { id: 'tr-303', name: 'Sales Pitch Bootcamp', duration: '4 hrs', mode: 'Live session', progress: 75, status: 'in-progress' },
      { id: 'tr-304', name: 'Product 101 for Sales', duration: '2 hrs', mode: 'Self-paced', progress: 100, status: 'completed' },
    ],
    tasks: [
      { id: 'k-301', title: 'Create CRM login & email account', ownerRole: 'IT Admin', ownerId: 'e6', due: 'Day 1', status: 'done' },
      { id: 'k-302', title: 'Add employee to payroll', ownerRole: 'Finance Admin', ownerId: 'e3', due: 'Day 3', status: 'done' },
      { id: 'k-303', title: 'Ship welcome kit & merch', ownerRole: 'HR Admin', ownerId: 'e1', due: 'Day 2', status: 'done' },
      { id: 'k-304', title: 'Schedule first 1:1 with manager', ownerRole: 'Manager', ownerId: 'e2', due: 'Day 1', status: 'done' },
      { id: 'k-305', title: 'Buddy introduction call', ownerRole: 'Buddy', ownerId: 'e5', due: 'Day 1', status: 'done' },
      { id: 'k-306', title: 'Assign first 10 leads', ownerRole: 'Manager', ownerId: 'e2', due: 'Day 5', status: 'in-progress' },
    ],
  },
  {
    id: 'h4',
    name: 'Sneha Reddy',
    email: 'sneha.reddy@marqaitech.com',
    position: 'Marketing Associate',
    department: 'Marketing',
    startDate: 'Apr 7, 2025',
    workMode: 'Remote',
    employmentType: 'Full-time',
    templateId: 't3',
    managerId: 'e2',
    buddyId: 'e4',
    status: 'completed',
    launchedAt: '4 weeks ago',
    documents: [
      { id: 'd-401', name: 'Offer Letter (signed)', required: true, status: 'verified' },
      { id: 'd-402', name: 'Aadhaar / ID Proof', required: true, status: 'verified' },
      { id: 'd-403', name: 'Bank Account Details', required: true, status: 'verified' },
    ],
    policies: [
      { id: 'p-401', name: 'Code of Conduct', category: 'General', status: 'acknowledged', acknowledgedAt: '4 weeks ago' },
      { id: 'p-402', name: 'Leave & Attendance Policy', category: 'HR', status: 'acknowledged', acknowledgedAt: '4 weeks ago' },
    ],
    sessions: [
      { id: 's-401', title: 'Welcome & Company Overview', type: 'orientation', day: 'Day 1', time: '10:00 AM', ownerRole: 'HR Admin', status: 'completed' },
      { id: 's-402', title: 'Office Tour & Team Introductions', type: 'induction', day: 'Day 1', time: '02:00 PM', ownerRole: 'Manager', status: 'completed' },
    ],
    trainings: [
      { id: 'tr-401', name: 'Security Awareness 101', duration: '45 min', mode: 'Self-paced', progress: 100, status: 'completed' },
    ],
    tasks: [
      { id: 'k-401', title: 'Create corporate email account', ownerRole: 'IT Admin', ownerId: 'e6', due: 'Day 1', status: 'done' },
      { id: 'k-402', title: 'Add employee to payroll', ownerRole: 'Finance Admin', ownerId: 'e3', due: 'Day 3', status: 'done' },
      { id: 'k-403', title: 'Ship welcome kit', ownerRole: 'HR Admin', ownerId: 'e1', due: 'Day 2', status: 'done' },
      { id: 'k-404', title: 'Schedule first 1:1 with manager', ownerRole: 'Manager', ownerId: 'e2', due: 'Day 1', status: 'done' },
    ],
  },
];
