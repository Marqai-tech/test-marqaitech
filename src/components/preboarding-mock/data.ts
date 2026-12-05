// ─────────────────────────────────────────────────────────────
// PREBOARDING REDESIGN — MOCK DATA (sample only, not real)
// ─────────────────────────────────────────────────────────────

export type InvitationStatus = 'not_sent' | 'sent' | 'accepted' | 'expired' | 'declined';
export type DocFileStatus = 'not_uploaded' | 'uploading' | 'pending_review' | 'approved' | 'rejected';
export type BgvStatus = 'not_initiated' | 'in_process' | 'passed' | 'failed';
export type EmployeeStatus = 'not_created' | 'created';

export interface DocFile {
  name: string;
  required: boolean;
  status: DocFileStatus;
  uploadedAt?: string;
  remarks?: string;
}

export interface MockCandidate {
  id: string;
  name: string;
  initials: string;
  hue: string; // tailwind gradient classes for avatar
  role: string;
  department: string;
  email: string;
  offerAcceptedOn: string;
  joiningDate: string;
  joiningInDays: number | null;
  ctc: string;
  invitation: { status: InvitationStatus; sentOn?: string };
  documents: DocFile[];
  bgv: { status: BgvStatus; vendor?: string; initiatedOn?: string; note?: string };
  employee: { status: EmployeeStatus; empId?: string; officialEmail?: string; fullAccess: boolean };
}

export const DOC_CHECKLIST: { name: string; required: boolean }[] = [
  { name: 'Aadhaar Card', required: true },
  { name: 'PAN Card', required: true },
  { name: 'Passport-size Photograph', required: true },
  { name: 'Educational Certificates', required: true },
  { name: 'Experience Letter (previous employer)', required: false },
];

const files = (statuses: DocFileStatus[]): DocFile[] =>
  DOC_CHECKLIST.map((d, i) => ({ ...d, status: statuses[i] ?? 'not_uploaded' }));

export const CANDIDATES: MockCandidate[] = [
  {
    id: 'c-01',
    name: 'Aarav Sharma',
    initials: 'AS',
    hue: 'from-indigo-500 to-violet-500',
    role: 'Senior Frontend Engineer',
    department: 'Engineering',
    email: 'aarav.sharma@gmail.com',
    offerAcceptedOn: 'Nov 12, 2026',
    joiningDate: 'Dec 7, 2026',
    joiningInDays: 3,
    ctc: '₹24.5 LPA',
    invitation: { status: 'accepted', sentOn: 'Nov 13, 2026' },
    documents: files(['approved', 'approved', 'approved', 'approved', 'approved']),
    bgv: { status: 'passed', vendor: 'AuthBridge', initiatedOn: 'Nov 24, 2026', note: 'All checks cleared' },
    employee: { status: 'created', empId: 'Marq019', officialEmail: 'aarav.sharma@marqaitech.com', fullAccess: true },
  },
  {
    id: 'c-02',
    name: 'Priya Nair',
    initials: 'PN',
    hue: 'from-fuchsia-500 to-pink-500',
    role: 'Product Designer',
    department: 'Design',
    email: 'priya.nair@yahoo.com',
    offerAcceptedOn: 'Nov 15, 2026',
    joiningDate: 'Dec 9, 2026',
    joiningInDays: 5,
    ctc: '₹18 LPA',
    invitation: { status: 'accepted', sentOn: 'Nov 16, 2026' },
    documents: files(['approved', 'approved', 'approved', 'approved', 'approved']),
    bgv: { status: 'in_process', vendor: 'AuthBridge', initiatedOn: 'Nov 28, 2026', note: 'Education verification pending' },
    employee: { status: 'created', empId: 'Marq020', officialEmail: 'priya.nair@marqaitech.com', fullAccess: false },
  },
  {
    id: 'c-03',
    name: 'Arjun Reddy',
    initials: 'AR',
    hue: 'from-emerald-500 to-teal-500',
    role: 'Finance Associate',
    department: 'Finance',
    email: 'arjun.reddy@gmail.com',
    offerAcceptedOn: 'Nov 18, 2026',
    joiningDate: 'Dec 10, 2026',
    joiningInDays: 6,
    ctc: '₹9.6 LPA',
    invitation: { status: 'accepted', sentOn: 'Nov 19, 2026' },
    documents: files(['approved', 'approved', 'approved', 'approved', 'not_uploaded']),
    bgv: { status: 'passed', vendor: 'IDfy', initiatedOn: 'Nov 30, 2026', note: 'All checks cleared' },
    employee: { status: 'not_created', fullAccess: false },
  },
  {
    id: 'c-04',
    name: 'Rohan Mehta',
    initials: 'RM',
    hue: 'from-sky-500 to-cyan-500',
    role: 'Backend Engineer',
    department: 'Engineering',
    email: 'rohan.mehta@gmail.com',
    offerAcceptedOn: 'Nov 20, 2026',
    joiningDate: 'Dec 14, 2026',
    joiningInDays: 10,
    ctc: '₹16 LPA',
    invitation: { status: 'accepted', sentOn: 'Nov 21, 2026' },
    documents: files(['pending_review', 'pending_review', 'pending_review', 'pending_review', 'not_uploaded']),
    bgv: { status: 'not_initiated' },
    employee: { status: 'not_created', fullAccess: false },
  },
  {
    id: 'c-05',
    name: 'Divya Menon',
    initials: 'DM',
    hue: 'from-amber-500 to-orange-500',
    role: 'Marketing Lead',
    department: 'Marketing',
    email: 'divya.menon@outlook.com',
    offerAcceptedOn: 'Nov 22, 2026',
    joiningDate: 'Dec 15, 2026',
    joiningInDays: 11,
    ctc: '₹14 LPA',
    invitation: { status: 'accepted', sentOn: 'Nov 23, 2026' },
    documents: files(['approved', 'approved', 'uploading', 'not_uploaded', 'not_uploaded']),
    bgv: { status: 'not_initiated' },
    employee: { status: 'not_created', fullAccess: false },
  },
  {
    id: 'c-06',
    name: 'Sneha Kulkarni',
    initials: 'SK',
    hue: 'from-rose-500 to-red-500',
    role: 'Data Analyst',
    department: 'Analytics',
    email: 'sneha.kulkarni@gmail.com',
    offerAcceptedOn: 'Nov 24, 2026',
    joiningDate: 'Dec 16, 2026',
    joiningInDays: 12,
    ctc: '₹11 LPA',
    invitation: { status: 'sent', sentOn: 'Nov 25, 2026' },
    documents: files([]),
    bgv: { status: 'not_initiated' },
    employee: { status: 'not_created', fullAccess: false },
  },
  {
    id: 'c-07',
    name: 'Ananya Iyer',
    initials: 'AI',
    hue: 'from-violet-500 to-purple-500',
    role: 'QA Engineer',
    department: 'Engineering',
    email: 'ananya.iyer@gmail.com',
    offerAcceptedOn: 'Nov 19, 2026',
    joiningDate: 'Dec 18, 2026',
    joiningInDays: 14,
    ctc: '₹10.5 LPA',
    invitation: { status: 'accepted', sentOn: 'Nov 20, 2026' },
    documents: files(['approved', 'rejected', 'approved', 'pending_review', 'not_uploaded']),
    bgv: { status: 'not_initiated' },
    employee: { status: 'not_created', fullAccess: false },
  },
  {
    id: 'c-08',
    name: 'Karan Patel',
    initials: 'KP',
    hue: 'from-slate-500 to-slate-600',
    role: 'Sales Manager',
    department: 'Sales',
    email: 'karan.patel@gmail.com',
    offerAcceptedOn: 'Nov 10, 2026',
    joiningDate: 'Dec 21, 2026',
    joiningInDays: 17,
    ctc: '₹15 LPA',
    invitation: { status: 'accepted', sentOn: 'Nov 11, 2026' },
    documents: files(['approved', 'approved', 'approved', 'approved', 'approved']),
    bgv: {
      status: 'failed',
      vendor: 'AuthBridge',
      initiatedOn: 'Nov 18, 2026',
      note: 'Employment tenure mismatch at InfoEdge (2022–24). Discrepancy flagged.',
    },
    employee: { status: 'not_created', fullAccess: false },
  },
  {
    id: 'c-09',
    name: 'Vikram Singh',
    initials: 'VS',
    hue: 'from-teal-500 to-emerald-600',
    role: 'DevOps Engineer',
    department: 'Engineering',
    email: 'vikram.singh@gmail.com',
    offerAcceptedOn: 'Nov 8, 2026',
    joiningDate: 'Dec 28, 2026',
    joiningInDays: 24,
    ctc: '₹19 LPA',
    invitation: { status: 'expired', sentOn: 'Nov 9, 2026' },
    documents: files([]),
    bgv: { status: 'not_initiated' },
    employee: { status: 'not_created', fullAccess: false },
  },
  {
    id: 'c-10',
    name: 'Meera Krishnan',
    initials: 'MK',
    hue: 'from-cyan-500 to-blue-500',
    role: 'HR Executive',
    department: 'Human Resources',
    email: 'meera.krishnan@gmail.com',
    offerAcceptedOn: 'Dec 2, 2026',
    joiningDate: 'Jan 4, 2027',
    joiningInDays: 31,
    ctc: '₹7.5 LPA',
    invitation: { status: 'not_sent' },
    documents: files([]),
    bgv: { status: 'not_initiated' },
    employee: { status: 'not_created', fullAccess: false },
  },
];

// ── Derived helpers ──────────────────────────────────────────

export type StageKey = 'invitation' | 'documents' | 'bgv' | 'employee' | 'done';

export function currentStage(c: MockCandidate): StageKey {
  if (c.employee.status === 'created' && c.bgv.status === 'passed') return 'done';
  if (c.employee.status === 'created') return 'employee'; // created but BGV pending → not full access
  if (c.bgv.status === 'failed') return 'bgv';
  if (c.bgv.status === 'in_process' || c.bgv.status === 'passed') return 'employee';
  if (c.invitation.status !== 'accepted') return 'invitation';
  if (
    c.documents.some((d) => d.required && d.status === 'not_uploaded') ||
    c.documents.some((d) => d.status === 'pending_review' || d.status === 'uploading') ||
    c.documents.some((d) => d.required && d.status === 'rejected')
  ) {
    return 'documents';
  }
  return 'employee';
}

export function docProgress(c: MockCandidate) {
  const uploaded = c.documents.filter((d) => d.status !== 'not_uploaded').length;
  return { uploaded, total: c.documents.length };
}

export function reviewStatus(c: MockCandidate): 'not_uploaded' | 'uploading' | 'in_review' | 'rejected' | 'approved' {
  const docs = c.documents;
  if (!docs.length || docs.every((d) => d.status === 'not_uploaded')) return 'not_uploaded';
  if (docs.some((d) => d.status === 'rejected')) return 'rejected';
  if (docs.some((d) => d.status === 'pending_review')) return 'in_review';
  if (docs.some((d) => d.status === 'uploading')) return 'uploading';
  if (docs.every((d) => d.status === 'approved')) return 'approved';
  if (docs.some((d) => d.status === 'approved')) return 'in_review';
  return 'not_uploaded';
}

export const STAGE_LABEL: Record<StageKey, string> = {
  invitation: 'Invitation',
  documents: 'Documents',
  bgv: 'BGV',
  employee: 'Create Employee',
  done: 'Completed',
};

export const PIPELINE_COUNTS = (() => {
  const counts: Record<StageKey, number> = { invitation: 0, documents: 0, bgv: 0, employee: 0, done: 0 };
  CANDIDATES.forEach((c) => counts[currentStage(c)]++);
  return counts;
})();

export const NEXT_EMP_ID = 'Marq021'; // last used: Marq020 (Priya)
export const LAST_EMP_ID = 'Marq020';

export interface ActivityItem {
  who: string;
  what: string;
  detail?: string;
  when: string;
  kind: 'success' | 'info' | 'warning' | 'danger';
}

export const ACTIVITY: ActivityItem[] = [
  { who: 'Aarav Sharma', what: 'employee login created', detail: 'Marq019 · credentials emailed · full access granted', when: '2h ago', kind: 'success' },
  { who: 'Priya Nair', what: 'BGV update received', detail: 'AuthBridge — education verification in progress', when: '5h ago', kind: 'info' },
  { who: 'Ananya Iyer', what: 're-upload requested', detail: 'PAN Card rejected — image not legible', when: 'Yesterday', kind: 'warning' },
  { who: 'Karan Patel', what: 'BGV failed', detail: 'Employment tenure mismatch at InfoEdge', when: 'Yesterday', kind: 'danger' },
  { who: 'Rohan Mehta', what: 'uploaded 4 documents', detail: 'Awaiting HR review', when: '2 days ago', kind: 'info' },
  { who: 'Vikram Singh', what: 'invitation expired', detail: 'Sent Nov 9 · no response in 14 days', when: '2 days ago', kind: 'warning' },
];
