// ─────────────────────────────────────────────────────────────────────────────
// Onboarding 2.0 — completely new design (MOCK data only, no DB)
// Journey: Details → Template → People → Documents → Policy Acknowledgements
//          → Trainings → Induction & Orientation → Setup Tasks → Review & Launch
// ─────────────────────────────────────────────────────────────────────────────

export type ViewId = 'home' | 'wizard' | 'tracking' | 'employee'

export type StageKey =
  | 'details' | 'template' | 'people' | 'documents' | 'policies'
  | 'trainings' | 'induction' | 'tasks' | 'live' | 'done'

export type Phase = 'Before joining' | 'Week 1' | 'Month 1'
export type OwnerRole = 'HR Admin' | 'Manager' | 'Buddy' | 'IT Admin' | 'Finance Admin' | 'Employee'
export type Priority = 'high' | 'medium' | 'low'

export interface Person {
  id: string
  name: string
  email: string
  role: string
  dept: string
  avatarClass: string
}

export interface DocDef {
  id: string
  name: string
  description: string
  signBy: string
  required: boolean
  default: boolean
}

export interface PolicyDef {
  id: string
  name: string
  version: string
  readTime: string
  description: string
  summary: string[]
  default: boolean
}

export interface TrainingDef {
  id: string
  name: string
  description: string
  format: 'Self-paced' | 'Live session' | 'Workshop'
  duration: string
  mandatory: boolean
  default: boolean
}

export interface InductionDef {
  id: string
  name: string
  description: string
  day: number
  time: string
  hostedBy: string
  default: boolean
}

export interface TaskDef {
  id: string
  title: string
  description: string
  phase: Phase
  ownerRole: OwnerRole
  priority: Priority
  /** days relative to joining date (negative = before joining) */
  dueOffset: number
}

export interface TemplateDef {
  id: string
  name: string
  tagline: string
  forWho: string
  days: number
  popular?: boolean
  docIds: string[]
  policyIds: string[]
  trainingIds: string[]
  inductionIds: string[]
  taskIds: string[]
}

export interface TaskItem {
  id: string
  title: string
  description: string
  phase: Phase
  ownerRole: OwnerRole
  ownerName: string | null
  priority: Priority
  dueOffset: number
}

export interface RecordDoc {
  id: string
  name: string
  signBy: string
  required: boolean
  status: 'pending' | 'sent' | 'signed'
}

export interface RecordPolicy {
  id: string
  name: string
  version: string
  readTime: string
  status: 'pending' | 'acknowledged'
}

export interface RecordTraining {
  id: string
  name: string
  format: string
  duration: string
  mandatory: boolean
  progress: number // 0-100
  status: 'not_started' | 'in_progress' | 'completed'
}

export interface RecordInduction {
  id: string
  name: string
  day: number
  time: string
  hostedBy: string
  status: 'scheduled' | 'attended'
}

export interface RecordTask extends TaskItem {
  status: 'todo' | 'in_progress' | 'done'
}

export interface ActivityEntry {
  ts: string
  text: string
  by: string
}

export interface OnboardingRecord {
  id: string
  stage: StageKey
  firstName: string
  lastName: string
  email: string
  designation: string
  department: string
  employmentType: string
  joiningDate: string
  location: string
  templateName: string | null
  managerId: string | null
  buddyId: string | null
  docs: RecordDoc[]
  policies: RecordPolicy[]
  trainings: RecordTraining[]
  inductions: RecordInduction[]
  tasks: RecordTask[]
  activity: ActivityEntry[]
  completedAt?: string
}

// ─── People (team directory) ────────────────────────────────────────────────

export const PEOPLE: Person[] = [
  { id: 'p-madhuri', name: 'Madhuri', email: 'madhuri@marqaitech.com', role: 'HR Manager', dept: 'Human Resources', avatarClass: 'bg-emerald-100 text-emerald-700' },
  { id: 'p-mallesh', name: 'Mallesh', email: 'mallesh@marqaitech.com', role: 'HR Admin', dept: 'Human Resources', avatarClass: 'bg-teal-100 text-teal-700' },
  { id: 'p-siraj', name: 'Shaik Siraj', email: 'siraj@marqaitech.com', role: 'Manager · Software Development', dept: 'Engineering', avatarClass: 'bg-amber-100 text-amber-700' },
  { id: 'p-priyash', name: 'Priya Sharma', email: 'priya.sharma@marqaitech.com', role: 'Manager · Design', dept: 'Engineering', avatarClass: 'bg-rose-100 text-rose-700' },
  { id: 'p-amrutha', name: 'Amrutha', email: 'amrutha@marqaitech.com', role: 'Recruiter', dept: 'Human Resources', avatarClass: 'bg-orange-100 text-orange-700' },
  { id: 'p-manoj', name: 'Manoj', email: 'manoj@marqaitech.com', role: 'Finance Admin', dept: 'Finance', avatarClass: 'bg-lime-100 text-lime-700' },
  { id: 'p-shazeb', name: 'Syed Shazeb', email: 'itadmin@marqaitech.com', role: 'IT Admin', dept: 'IT', avatarClass: 'bg-fuchsia-100 text-fuchsia-700' },
  { id: 'p-mohith', name: 'Mohith', email: 'mohith@marqaitech.com', role: 'Software Engineer', dept: 'Engineering', avatarClass: 'bg-violet-100 text-violet-700' },
  { id: 'p-kavya', name: 'Kavya Reddy', email: 'kavya@marqaitech.com', role: 'Senior Designer', dept: 'Engineering', avatarClass: 'bg-cyan-100 text-cyan-700' },
]

export const personById = (id: string | null | undefined): Person | undefined =>
  PEOPLE.find((p) => p.id === id)

export const DEPARTMENTS = ['Engineering', 'Finance', 'Human Resources', 'IT', 'Sales', 'Marketing', 'Operations']
export const EMPLOYMENT_TYPES = ['Full-time', 'Part-time', 'Contract', 'Internship']
export const LOCATIONS = ['Hyderabad', 'Bangalore', 'Remote']

/** default person for a task owner role (used when a template is applied) */
export const ROLE_DEFAULT_OWNER: Record<OwnerRole, string | null> = {
  'HR Admin': 'Mallesh',
  Manager: null,
  Buddy: null,
  'IT Admin': 'Syed Shazeb',
  'Finance Admin': 'Manoj',
  Employee: null,
}

// ─── Document library ───────────────────────────────────────────────────────

export const DOCS: DocDef[] = [
  { id: 'd-offer', name: 'Offer Letter', description: 'Signed offer with role, salary and joining date', signBy: 'Employee signs', required: true, default: true },
  { id: 'd-contract', name: 'Employment Contract', description: 'Full employment terms and conditions', signBy: 'Employee signs', required: true, default: true },
  { id: 'd-nda', name: 'Non-Disclosure Agreement', description: 'Confidentiality agreement for company IP', signBy: 'Employee signs', required: true, default: true },
  { id: 'd-id', name: 'ID Proof', description: 'Aadhaar / Passport / Driver licence upload', signBy: 'Employee uploads', required: true, default: true },
  { id: 'd-bank', name: 'Bank Account Details', description: 'Cancelled cheque or bank passbook copy for payroll', signBy: 'Employee uploads', required: true, default: true },
  { id: 'd-address', name: 'Address Proof', description: 'Utility bill / rental agreement upload', signBy: 'Employee uploads', required: false, default: false },
  { id: 'd-prev', name: 'Previous Employment Certificate', description: 'Relieving letter from last employer', signBy: 'Employee uploads', required: false, default: false },
]

// ─── Policy library ─────────────────────────────────────────────────────────

export const POLICIES: PolicyDef[] = [
  {
    id: 'pol-coc', name: 'Code of Conduct', version: 'v2.1', readTime: '5 min', default: true,
    description: 'Expected behaviour, ethics and workplace conduct',
    summary: [
      'Treat colleagues, clients and partners with respect and professionalism at all times.',
      'Report conflicts of interest to your manager and HR within 7 days.',
      'Zero tolerance for discrimination, harassment or retaliation of any kind.',
    ],
  },
  {
    id: 'pol-itsec', name: 'IT & Data Security Policy', version: 'v1.4', readTime: '8 min', default: true,
    description: 'Device usage, password hygiene and data protection rules',
    summary: [
      'Use strong, unique passwords and enable 2FA on all company systems.',
      'Company data must never be stored on personal devices or drives.',
      'Report suspected phishing or data loss to IT Admin within 24 hours.',
    ],
  },
  {
    id: 'pol-posh', name: 'Prevention of Sexual Harassment (POSH)', version: 'v2.0', readTime: '6 min', default: true,
    description: 'POSH Act compliance, reporting channels and ICC process',
    summary: [
      'Any unwelcome behaviour of a sexual nature is a violation of this policy.',
      'Complaints can be raised with the Internal Committee (ICC) anonymously.',
      'The ICC must complete an inquiry within 90 days of receiving a complaint.',
    ],
  },
  {
    id: 'pol-remote', name: 'Remote Work Policy', version: 'v1.0', readTime: '4 min', default: false,
    description: 'Eligibility, core hours and equipment for remote work',
    summary: [
      'Remote work requires manager approval and a minimum 2-day office presence.',
      'Core collaboration hours are 10:00 AM to 4:00 PM.',
      'Employees must maintain a safe and secure home workspace.',
    ],
  },
  {
    id: 'pol-attend', name: 'Attendance & Leave Policy', version: 'v1.2', readTime: '3 min', default: false,
    description: 'Working hours, leave types and approval workflow',
    summary: [
      'Standard working hours are 9:30 AM to 6:30 PM, Monday to Friday.',
      'Apply for planned leave at least 3 working days in advance.',
      'Sick leave beyond 2 consecutive days requires a medical certificate.',
    ],
  },
]

// ─── Training library ───────────────────────────────────────────────────────

export const TRAININGS: TrainingDef[] = [
  { id: 'tr-product', name: 'Product Fundamentals', description: 'End-to-end walkthrough of the 3Boxes HRMS platform', format: 'Self-paced', duration: '2 hr', mandatory: true, default: true },
  { id: 'tr-security', name: 'Security Awareness Training', description: 'Phishing, password hygiene and data handling (mandatory for all)', format: 'Self-paced', duration: '45 min', mandatory: true, default: true },
  { id: 'tr-culture', name: 'Culture & Values Workshop', description: 'Mission, values and how we work at MarqAI', format: 'Workshop', duration: '1 hr', mandatory: false, default: true },
  { id: 'tr-posh', name: 'POSH Compliance Training', description: 'Statutory POSH awareness certification', format: 'Live session', duration: '30 min', mandatory: true, default: false },
  { id: 'tr-sales', name: 'Sales Playbook Training', description: 'ICP, pitch decks and CRM workflows for sales roles', format: 'Self-paced', duration: '3 hr', mandatory: false, default: false },
]

// ─── Induction & Orientation schedule ───────────────────────────────────────

export const INDUCTIONS: InductionDef[] = [
  { id: 'ind-company', name: 'Company Orientation', description: 'History, mission, org structure and products', day: 1, time: '10:00 AM', hostedBy: 'HR Admin', default: true },
  { id: 'ind-office', name: 'Office Tour & Facilities', description: 'Workspaces, meeting rooms, cafeteria, IT desk', day: 1, time: '11:30 AM', hostedBy: 'HR Admin', default: true },
  { id: 'ind-team', name: 'Team Introduction Meet', description: 'Meet your team, manager and buddy', day: 1, time: '2:00 PM', hostedBy: 'Manager', default: true },
  { id: 'ind-culture', name: 'Culture & Values Session', description: 'How we work, rituals, recognition and growth paths', day: 2, time: '11:00 AM', hostedBy: 'HR Admin', default: true },
  { id: 'ind-safety', name: 'Health & Safety Briefing', description: 'Emergency exits, first-aid and reporting incidents', day: 2, time: '3:00 PM', hostedBy: 'Operations', default: true },
  { id: 'ind-dept', name: 'Department Deep-dive', description: 'Your department goals, tools and ways of working', day: 3, time: '10:00 AM', hostedBy: 'Manager', default: true },
]

// ─── Task library ───────────────────────────────────────────────────────────

export const TASKS: TaskDef[] = [
  { id: 't-email', title: 'Send welcome email with first-day guide', description: 'Personalised welcome mail with schedule and parking info', phase: 'Before joining', ownerRole: 'HR Admin', priority: 'medium', dueOffset: -7 },
  { id: 't-laptop', title: 'Prepare & ship laptop', description: 'Image the device and courier to joining location', phase: 'Before joining', ownerRole: 'IT Admin', priority: 'high', dueOffset: -5 },
  { id: 't-accounts', title: 'Create email, Slack & SSO accounts', description: 'Provision all core accounts and group memberships', phase: 'Before joining', ownerRole: 'IT Admin', priority: 'high', dueOffset: -3 },
  { id: 't-payroll', title: 'Add to payroll system', description: 'Salary structure, bank details and statutory records', phase: 'Before joining', ownerRole: 'Finance Admin', priority: 'medium', dueOffset: -2 },
  { id: 't-intro', title: 'Team introduction meeting', description: 'Introduce the new hire in the team standup', phase: 'Week 1', ownerRole: 'Manager', priority: 'high', dueOffset: 1 },
  { id: 't-vpn', title: 'Configure VPN & dev tools', description: 'VPN profile, repos access and required tooling', phase: 'Week 1', ownerRole: 'IT Admin', priority: 'high', dueOffset: 1 },
  { id: 't-hr-orient', title: 'HR orientation session', description: 'Policies, benefits, leave and payroll Q&A', phase: 'Week 1', ownerRole: 'HR Admin', priority: 'medium', dueOffset: 2 },
  { id: 't-buddy', title: 'Buddy meet & greet', description: 'Buddy schedules first informal 1:1', phase: 'Week 1', ownerRole: 'Buddy', priority: 'low', dueOffset: 1 },
  { id: 't-product', title: 'Product walkthrough', description: 'Deep-dive into the product area the hire works on', phase: 'Week 1', ownerRole: 'Manager', priority: 'medium', dueOffset: 3 },
  { id: 't-profile', title: 'Complete personal profile & photo', description: 'Fill profile fields and upload a display photo', phase: 'Week 1', ownerRole: 'Employee', priority: 'low', dueOffset: 2 },
  { id: 't-wiki', title: 'Read team wiki & bookmark key docs', description: 'Team handbook, runbooks and escalation matrix', phase: 'Week 1', ownerRole: 'Employee', priority: 'low', dueOffset: 3 },
  { id: 't-goals', title: 'Set 30-60-90 day goals', description: 'Agree goals with the new hire and record them', phase: 'Month 1', ownerRole: 'Manager', priority: 'high', dueOffset: 7 },
  { id: 't-training', title: 'Role-specific deep training', description: 'Advanced modules for the hire\u2019s specialisation', phase: 'Month 1', ownerRole: 'Buddy', priority: 'medium', dueOffset: 14 },
  { id: 't-checkin', title: '30-day check-in & feedback', description: 'Structured check-in on ramp-up experience', phase: 'Month 1', ownerRole: 'Manager', priority: 'medium', dueOffset: 30 },
]

// ─── Templates ──────────────────────────────────────────────────────────────

export const TEMPLATES: TemplateDef[] = [
  {
    id: 'tpl-eng', name: 'Engineering Onboarding', tagline: 'Full technical ramp-up with IT provisioning and product training',
    forWho: 'Engineers, designers & QA', days: 14, popular: true,
    docIds: ['d-offer', 'd-contract', 'd-nda', 'd-id', 'd-bank'],
    policyIds: ['pol-coc', 'pol-itsec', 'pol-posh'],
    trainingIds: ['tr-product', 'tr-security', 'tr-posh', 'tr-culture'],
    inductionIds: INDUCTIONS.map((i) => i.id),
    taskIds: ['t-email', 't-laptop', 't-accounts', 't-payroll', 't-intro', 't-vpn', 't-hr-orient', 't-buddy', 't-product', 't-profile', 't-wiki', 't-goals', 't-training', 't-checkin'],
  },
  {
    id: 'tpl-general', name: 'General Staff Onboarding', tagline: 'Balanced plan covering HR, payroll, culture and role basics',
    forWho: 'Admin, operations & support roles', days: 10,
    docIds: ['d-offer', 'd-contract', 'd-nda', 'd-id', 'd-bank', 'd-address'],
    policyIds: ['pol-coc', 'pol-posh', 'pol-attend'],
    trainingIds: ['tr-culture', 'tr-security', 'tr-posh'],
    inductionIds: INDUCTIONS.map((i) => i.id),
    taskIds: ['t-email', 't-accounts', 't-payroll', 't-intro', 't-hr-orient', 't-buddy', 't-product', 't-profile', 't-goals', 't-checkin'],
  },
  {
    id: 'tpl-sales', name: 'Sales & Marketing Onboarding', tagline: 'Pitch-ready in 12 days with playbook training and CRM setup',
    forWho: 'Sales, marketing & customer success', days: 12,
    docIds: ['d-offer', 'd-contract', 'd-nda', 'd-id'],
    policyIds: ['pol-coc', 'pol-attend'],
    trainingIds: ['tr-product', 'tr-culture', 'tr-sales'],
    inductionIds: ['ind-company', 'ind-office', 'ind-team', 'ind-culture', 'ind-dept'],
    taskIds: ['t-email', 't-accounts', 't-payroll', 't-intro', 't-hr-orient', 't-buddy', 't-product', 't-profile', 't-wiki', 't-goals', 't-checkin'],
  },
]

// ─── Wizard steps ───────────────────────────────────────────────────────────

export const WIZARD_STEPS = [
  { id: 1, key: 'details', label: 'New Hire Details', hint: 'Tell us who is joining the team' },
  { id: 2, key: 'template', label: 'Template', hint: 'Pick a ready-made plan or start from scratch' },
  { id: 3, key: 'people', label: 'Manager & Buddy', hint: 'Assign the people who will support the new hire' },
  { id: 4, key: 'documents', label: 'Documents', hint: 'Select the documents the new hire must sign or upload' },
  { id: 5, key: 'policies', label: 'Policy Acknowledgements', hint: 'Policies the new hire must read and formally accept' },
  { id: 6, key: 'trainings', label: 'Trainings', hint: 'Assign courses the new hire must complete' },
  { id: 7, key: 'induction', label: 'Induction & Orientation', hint: 'Schedule the Day 1-3 orientation sessions' },
  { id: 8, key: 'tasks', label: 'Setup Tasks', hint: 'Checklist for HR, IT, Finance, Manager & Buddy' },
  { id: 9, key: 'review', label: 'Review & Launch', hint: 'Verify everything and send the onboarding live' },
] as const

export const stageLabel = (stage: StageKey): string => {
  if (stage === 'live') return 'Live · Tracking'
  if (stage === 'done') return 'Completed'
  const s = WIZARD_STEPS.find((w) => w.key === stage)
  return s ? `Step ${s.id} · ${s.label}` : stage
}

export const stageStep = (stage: StageKey): number => {
  const s = WIZARD_STEPS.find((w) => w.key === stage)
  return s ? s.id : 9
}

// ─── Progress + next-action helpers ─────────────────────────────────────────

export function recordProgress(r: OnboardingRecord): number {
  const total = r.docs.length + r.policies.length + r.trainings.length + r.inductions.length + r.tasks.length
  if (total === 0) return 0
  const done =
    r.docs.filter((d) => d.status === 'signed').length +
    r.policies.filter((p) => p.status === 'acknowledged').length +
    r.trainings.filter((t) => t.status === 'completed').length +
    r.inductions.filter((i) => i.status === 'attended').length +
    r.tasks.filter((t) => t.status === 'done').length
  return Math.round((done / total) * 100)
}

export interface NextAction {
  text: string
  cta: string
}

export function nextActionFor(r: OnboardingRecord): NextAction {
  if (r.stage !== 'live' && r.stage !== 'done') {
    return { text: `Setup paused — ${stageLabel(r.stage)}`, cta: 'Resume setup' }
  }
  if (r.stage === 'done') return { text: `Onboarding completed ${r.completedAt ?? ''}`, cta: 'View summary' }

  const doc = r.docs.find((d) => d.status !== 'signed')
  if (doc) return { text: `Next: ${doc.name} awaiting signature`, cta: 'Open tracker' }
  const pol = r.policies.find((p) => p.status !== 'acknowledged')
  if (pol) return { text: `Next: ${pol.name} acknowledgement pending`, cta: 'Open tracker' }
  const tr = r.trainings.find((t) => t.status !== 'completed')
  if (tr) return { text: `Next: ${tr.name} training in progress`, cta: 'Open tracker' }
  const task = r.tasks.find((t) => t.status !== 'done')
  if (task) return { text: `Next task: ${task.title} (${task.ownerName ?? task.ownerRole})`, cta: 'Open tracker' }
  return { text: 'All items complete — ready to mark as done', cta: 'Open tracker' }
}

export function daysUntil(dateStr: string): number {
  const target = new Date(dateStr + 'T00:00:00')
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return Math.round((target.getTime() - today.getTime()) / 86400000)
}

export function nowStamp(): string {
  return new Date().toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
}

export function fmtDate(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00')
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

export const initialsOf = (name: string): string =>
  name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase()
