/**
 * NEW ONBOARDING MODULE — Seed
 * Populates the standalone "New Onboarding" module (continuation after
 * Preboarding) with the exact data shown in the approved screen designs:
 *   • 56 employee onboarding records (Employee Onboarding list screen)
 *   • Dashboard aggregate stats, pipeline stages, department-wise counts,
 *     progress donut, weekly trend, upcoming follow-ups
 *
 * Usage:  DATABASE_URL=<neon-url> npx tsx prisma/seed-new-onboarding.ts
 * Idempotent: wipes only NewOnboarding* tables before re-seeding.
 */
import { PrismaClient } from '../src/generated/prisma/client';
import { PrismaNeon } from '@prisma/adapter-neon';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString = process.env.POSTGRES_PRISMA_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('No database connection string found. Set POSTGRES_PRISMA_URL, POSTGRES_URL, or DATABASE_URL');
}
const adapter = /localhost|127\.0\.0\.1|\[::1\]/i.test(connectionString)
  ? new PrismaPg({ connectionString })
  : new PrismaNeon({ connectionString });
const prisma = new PrismaClient({ adapter });

// ─── deterministic pseudo-random for stable re-seeds ───
let seedState = 42;
function rnd(): number {
  seedState = (seedState * 1103515245 + 12345) % 2147483648;
  return seedState / 2147483648;
}
function pick<T>(arr: T[]): T { return arr[Math.floor(rnd() * arr.length)]; }
function randInt(min: number, max: number): number { return Math.floor(min + rnd() * (max - min + 1)); }

const D = (s: string) => new Date(s);

// ─── The 6 exact rows visible in the Employee Onboarding list design ───
type ImgRow = {
  onboardingId: string; employeeCode: string; name: string; department: string;
  designation: string; joiningDate: Date; reportingManager: string; buddyMentor: string;
  completion: number; pendingTasks: number; overdueTasks: number; status: string;
};
const IMAGE_ROWS: ImgRow[] = [
  { onboardingId: 'ONB-2026-001', employeeCode: 'EMP03124', name: 'Priya Sharma',    department: 'Engineering', designation: 'Software Engineer',  joiningDate: D('2026-11-15'), reportingManager: 'Rahul Mehta',   buddyMentor: 'Aman Verma',  completion: 90,  pendingTasks: 4, overdueTasks: 0, status: 'in_progress' },
  { onboardingId: 'ONB-2026-002', employeeCode: 'EMP03125', name: 'Rohan Kumar',     department: 'Product',     designation: 'Product Manager',    joiningDate: D('2026-11-18'), reportingManager: 'Sneha Iyer',    buddyMentor: 'Vikram Singh', completion: 85,  pendingTasks: 4, overdueTasks: 1, status: 'awaiting_manager' },
  { onboardingId: 'ONB-2026-003', employeeCode: 'EMP03126', name: 'Ananya Reddy',    department: 'Marketing',   designation: 'Marketing Executive', joiningDate: D('2026-11-20'), reportingManager: 'Deepak Rao',    buddyMentor: 'Neha Das',    completion: 75,  pendingTasks: 2, overdueTasks: 0, status: 'in_progress' },
  { onboardingId: 'ONB-2026-004', employeeCode: 'EMP03127', name: 'Arjun Nair',      department: 'Sales',       designation: 'Sales Executive',     joiningDate: D('2026-11-22'), reportingManager: 'Karthik Menon',  buddyMentor: 'Riya Kapoor', completion: 60,  pendingTasks: 5, overdueTasks: 2, status: 'awaiting_integration' },
  { onboardingId: 'ONB-2026-005', employeeCode: 'EMP03128', name: 'Sneha Patil',     department: 'HR',          designation: 'HR Executive',        joiningDate: D('2026-11-25'), reportingManager: 'Anil Sharma',    buddyMentor: 'Pooja Singh', completion: 100, pendingTasks: 0, overdueTasks: 0, status: 'completed' },
  { onboardingId: 'ONB-2026-006', employeeCode: 'EMP03129', name: 'Vikram Das',      department: 'Finance',     designation: 'Finance Analyst',     joiningDate: D('2026-11-27'), reportingManager: 'Manish Gupta',   buddyMentor: 'Sakshi Khan', completion: 20,  pendingTasks: 8, overdueTasks: 3, status: 'on_hold' },
];

// ─── Pools for generating the remaining 50 records ───
const FIRST = ['Aarav', 'Ishaan', 'Kabir', 'Advait', 'Vihaan', 'Arnav', 'Aditya', 'Rithvik', 'Sai', 'Dev',
  'Diya', 'Aadhya', 'Myra', 'Anika', 'Navya', 'Aisha', 'Riya', 'Sara', 'Ira', 'Kiara',
  'Nikhil', 'Manav', 'Yash', 'Rudra', 'Krish', 'Om', 'Aryan', 'Dhruv', 'Veer', 'Samaira',
  'Trisha', 'Meera', 'Kavya', 'Shanaya', 'Anaya', 'Fiona', 'Naina', 'Prisha', 'Tara', 'Zara',
  'Harsh', 'Kunal', 'Raj', 'Siddharth', 'Varun', 'Adarsh', 'Nitin', 'Prateek', 'Rohan', 'Sameer'];
const LAST = ['Sharma', 'Verma', 'Gupta', 'Singh', 'Kumar', 'Reddy', 'Nair', 'Menon', 'Iyer', 'Patel',
  'Joshi', 'Rao', 'Das', 'Kapoor', 'Mehta', 'Bansal', 'Chopra', 'Bhatt', 'Desai', 'Kulkarni'];
const DEPT_DESIG: Record<string, string[]> = {
  Engineering: ['Software Engineer', 'Senior Software Engineer', 'QA Engineer', 'DevOps Engineer', 'Data Engineer'],
  Product: ['Product Manager', 'Associate Product Manager', 'Product Analyst'],
  Sales: ['Sales Executive', 'Account Manager', 'Business Development Executive'],
  Marketing: ['Marketing Executive', 'Content Specialist', 'SEO Analyst'],
  HR: ['HR Executive', 'Recruiter', 'People Operations Associate'],
  Finance: ['Finance Analyst', 'Accountant', 'Payroll Specialist'],
  Operations: ['Operations Executive', 'Supply Chain Analyst', 'Facilities Coordinator'],
};
const MANAGERS = ['Rahul Mehta', 'Sneha Iyer', 'Deepak Rao', 'Karthik Menon', 'Anil Sharma', 'Manish Gupta',
  'Pooja Singh', 'Vikram Singh', 'Neha Das', 'Riya Kapoor', 'Aman Verma', 'Sakshi Khan'];
const STATUSES: Array<[string, number]> = [
  ['in_progress', 42], ['awaiting_manager', 3], ['awaiting_integration', 2],
  ['completed', 1], ['on_hold', 2],
];

const TASK_LIBRARY: Record<string, string[]> = {
  document: ['Submit Aadhaar card', 'Submit PAN card', 'Upload educational certificates', 'Sign employment agreement', 'Submit bank details form'],
  training: ['Complete compliance training', 'Complete safety training', 'Finish product induction course', 'Complete POSH training'],
  policy: ['Acknowledge IT policy', 'Acknowledge code of conduct', 'Sign NDA acknowledgement', 'Acknowledge leave policy'],
  it_setup: ['Laptop allocation', 'Email account setup', 'ERP access provisioning', 'Slack & tools setup'],
};

async function main() {
  console.log('[seed-new-onboarding] clearing existing module data…');
  await prisma.newOnboardingTimelineEvent.deleteMany();
  await prisma.newOnboardingTask.deleteMany();
  await prisma.newOnboardingEmployee.deleteMany();
  await prisma.newOnboardingStat.deleteMany();
  await prisma.newOnboardingPipelineStage.deleteMany();
  await prisma.newOnboardingDeptStat.deleteMany();
  await prisma.newOnboardingStatusStat.deleteMany();
  await prisma.newOnboardingTrendPoint.deleteMany();
  await prisma.newOnboardingFollowup.deleteMany();

  // ─── 1. Employee onboarding records (56 total) ───
  const rows: Array<ImgRow & { company: string }> = IMAGE_ROWS.map(r => ({ ...r, company: 'TechNova Solutions' }));

  const used = new Set(IMAGE_ROWS.map(r => r.name));
  for (let i = 7; i <= 56; i++) {
    let name = '';
    do { name = `${pick(FIRST)} ${pick(LAST)}`; } while (used.has(name));
    used.add(name);
    const dept = pick(Object.keys(DEPT_DESIG));
    const [status] = (() => {
      let r = rnd() * STATUSES.reduce((a, [, w]) => a + w, 0);
      for (const [s, w] of STATUSES) { r -= w; if (r <= 0) return [s]; }
      return ['in_progress'];
    })();
    const completion = status === 'completed' ? 100 : randInt(15, 95);
    const pending = status === 'completed' ? 0 : randInt(0, 7);
    const overdue = pending === 0 ? 0 : Math.max(0, Math.min(pending, randInt(0, 3)));
    const manager = pick(MANAGERS);
    let buddy = pick(MANAGERS);
    while (buddy === manager) buddy = pick(MANAGERS);
    rows.push({
      onboardingId: `ONB-2026-${String(i).padStart(3, '0')}`,
      employeeCode: `EMP${3123 + i}`,
      name,
      department: dept,
      designation: pick(DEPT_DESIG[dept]),
      joiningDate: D(`2026-11-${String(10 + (i % 20)).padStart(2, '0')}`),
      reportingManager: manager,
      buddyMentor: buddy,
      completion, pendingTasks: pending, overdueTasks: overdue, status,
      company: 'TechNova Solutions',
    });
  }

  const now = new Date();
  for (const r of rows) {
    const stage = r.status === 'completed' ? 'joined'
      : r.completion >= 85 ? 'ready_to_join'
      : r.completion >= 60 ? 'verification'
      : 'details_pending';
    const emp = await prisma.newOnboardingEmployee.create({
      data: {
        onboardingId: r.onboardingId,
        employeeCode: r.employeeCode,
        name: r.name,
        email: `${r.name.toLowerCase().replace(/[^a-z]+/g, '.')}@technova.example.com`,
        company: r.company,
        department: r.department,
        designation: r.designation,
        jobTitle: r.designation,
        joiningDate: r.joiningDate,
        reportingManager: r.reportingManager,
        buddyMentor: r.buddyMentor,
        completion: r.completion,
        pendingTasks: r.pendingTasks,
        overdueTasks: r.overdueTasks,
        status: r.status,
        offerStatus: 'accepted',
        documentStatus: r.completion >= 90 ? 'verified' : r.completion >= 60 ? 'submitted' : 'pending',
        verificationStatus: r.completion >= 85 ? 'verified' : r.completion >= 60 ? 'in_progress' : 'pending',
        pipelineStage: stage,
        initiated: true,
        assetsAllocated: r.completion >= 75 ? 100 : r.completion >= 50 ? 50 : 0,
        policyAcknowledged: r.completion >= 80,
        trainingCompleted: Math.min(100, r.completion + randInt(-10, 10)),
      },
    });

    // Pending tasks matching the row's counters
    const cats: string[] = [];
    for (let t = 0; t < r.pendingTasks; t++) cats.push(pick(Object.keys(TASK_LIBRARY)));
    let overdueLeft = r.overdueTasks;
    for (let t = 0; t < cats.length; t++) {
      const isOverdue = overdueLeft > 0;
      if (isOverdue) overdueLeft--;
      const titles = TASK_LIBRARY[cats[t]];
      await prisma.newOnboardingTask.create({
        data: {
          employeeId: emp.id,
          title: titles[t % titles.length],
          category: cats[t],
          status: 'pending',
          dueDate: isOverdue
            ? new Date(now.getTime() - randInt(1, 12) * 86400000)
            : new Date(now.getTime() + randInt(1, 15) * 86400000),
        },
      });
    }

    // Timeline events
    await prisma.newOnboardingTimelineEvent.create({
      data: {
        employeeId: emp.id,
        action: 'Onboarding initiated',
        detail: `Onboarding ${r.onboardingId} created after preboarding completion`,
        actor: 'Meera Bansal',
        createdAt: new Date(r.joiningDate.getTime() - 7 * 86400000),
      },
    });
    if (r.status === 'completed') {
      await prisma.newOnboardingTimelineEvent.create({
        data: {
          employeeId: emp.id,
          action: 'Onboarding completed',
          detail: 'All tasks and documents cleared',
          actor: 'Meera Bansal',
          createdAt: new Date(r.joiningDate.getTime() + 14 * 86400000),
        },
      });
    } else if (r.pendingTasks > 0) {
      await prisma.newOnboardingTimelineEvent.create({
        data: {
          employeeId: emp.id,
          action: 'Tasks assigned',
          detail: `${r.pendingTasks} onboarding tasks assigned`,
          actor: 'Meera Bansal',
          createdAt: new Date(r.joiningDate.getTime() - 5 * 86400000),
        },
      });
    }
  }
  console.log(`[seed-new-onboarding] inserted ${rows.length} employees + tasks + timeline`);

  // ─── 2. Dashboard stat cards (Onboarding Dashboard screen) ───
  const dashStats: Array<[string, string, number]> = [
    ['total_onboarding', 'Total Onboarding', 124],
    ['tasks_pending', 'Tasks Pending', 48],
    ['tasks_overdue', 'Tasks Overdue', 22],
    ['documents_pending', 'Documents Pending', 36],
    ['it_setup_pending', 'IT Setup Pending', 18],
    ['training_pending', 'Training Pending', 20],
    ['policy_pending', 'Policy Acknowledgement Pending', 14],
    ['onboarding_completed', 'Onboarding Completed', 102],
    // donut cards
    ['assets_allocated', 'Assets Allocated', 75],
    ['assets_pending', 'Assets Pending', 25],
    ['policy_acknowledged', 'Acknowledged', 82],
    ['policy_acknowledged_pending', 'Pending', 18],
    ['training_completed', 'Completed', 79],
    ['training_pending_pct', 'Pending', 21],
    // overdue categories
    ['overdue_document_submission', 'Document Submission', 8],
    ['overdue_training_completion', 'Training Completion', 7],
    ['overdue_policy_acknowledgement', 'Policy Acknowledgement', 7],
    ['notifications_count', 'Notifications', 3],
  ];
  for (const [key, label, value] of dashStats) {
    await prisma.newOnboardingStat.create({ data: { scope: 'dashboard', key, label, value } });
  }

  // ─── 3. List stat cards (Employee Onboarding screen) ───
  const listStats: Array<[string, string, number]> = [
    ['total_onboardings', 'Total Onboardings', 56],
    ['tasks_pending', 'Tasks Pending', 8],
    ['documents_pending', 'Documents Pending', 14],
    ['it_setup_pending', 'IT Setup Pending', 10],
    ['training_pending', 'Training Pending', 7],
    ['overdue_tasks', 'Overdue Tasks', 5],
  ];
  for (const [key, label, value] of listStats) {
    await prisma.newOnboardingStat.create({ data: { scope: 'list', key, label, value } });
  }

  // ─── 4. Pipeline stages ───
  const stages: Array<[string, string, number, string]> = [
    ['offer_accepted', 'Offer Accepted', 124, 'emerald'],
    ['initiated', 'Onboarding Initiated', 118, 'blue'],
    ['details_pending', 'Details Pending', 56, 'orange'],
    ['verification', 'Verification', 48, 'purple'],
    ['ready_to_join', 'Ready to Join', 22, 'green'],
    ['joined', 'Joined', 102, 'darkgreen'],
  ];
  for (const [stage, label, count, tone] of stages) {
    await prisma.newOnboardingPipelineStage.create({ data: { stage, label, count, tone } });
  }

  // ─── 5. Department-wise onboarding ───
  const depts: Array<[string, number]> = [
    ['Engineering', 52], ['Product', 38], ['Sales', 34], ['Marketing', 28], ['Operations', 24],
  ];
  for (const [department, count] of depts) {
    await prisma.newOnboardingDeptStat.create({ data: { department, count } });
  }

  // ─── 6. Overall progress donut ───
  const donut: Array<[string, string, number, string]> = [
    ['completed', 'Completed', 68, 'green'],
    ['in_progress', 'In Progress', 24, 'blue'],
    ['pending', 'Pending', 8, 'orange'],
  ];
  for (const [key, label, value, tone] of donut) {
    await prisma.newOnboardingStatusStat.create({ data: { key, label, value, tone } });
  }

  // ─── 7. Weekly trend ───
  const trend: Array<[number, string, number]> = [
    [1, 'Week 1', 37], [2, 'Week 2', 52], [3, 'Week 3', 72], [4, 'Week 4', 100],
  ];
  for (const [week, label, value] of trend) {
    await prisma.newOnboardingTrendPoint.create({ data: { week, label, value } });
  }

  // ─── 8. Upcoming follow-ups ───
  const followups: Array<[string, string]> = [
    ['Document Verification', '2026-12-12'],
    ['Training Reminder', '2026-12-13'],
    ['Policy Confirmation', '2026-12-14'],
  ];
  for (const [label, date] of followups) {
    await prisma.newOnboardingFollowup.create({ data: { label, date: D(date), tone: 'orange' } });
  }

  console.log('[seed-new-onboarding] dashboard + list aggregates seeded');
  console.log('[seed-new-onboarding] DONE');
}

main()
  .catch(e => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
