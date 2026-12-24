/**
 * GENSPARK ONBOARDING MODULE — seed.
 *
 * Populates the 19 GO* tables with the full 14-screen dataset: onboarding
 * employees, ready-for-onboarding candidates (wired to real Preboarding
 * records), tasks, IT provisioning, asset allocations (linked to real
 * inventory Assets), payroll setups, policies + acknowledgement matrix,
 * training sessions, training library, department standard trainings and
 * role-specific trainings, templates, buddies, reviews and activity log.
 *
 * Departments/companies are resolved LIVE from the company module so the
 * module is wired to real master data — not hardcoded lists.
 *
 * Usage:  DATABASE_URL=<prod url> npx tsx prisma/seed-genspark-onboarding.ts
 * Idempotent: wipes the GO* tables and re-seeds.
 */
import { PrismaClient } from '../src/generated/prisma/client';
import { PrismaNeon } from '@prisma/adapter-neon';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString = process.env.POSTGRES_PRISMA_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('No database connection string found');
}
const adapter = /localhost|127\.0\.0\.1|\[::1\]/i.test(connectionString)
  ? new PrismaPg({ connectionString })
  : new PrismaNeon({ connectionString });
const prisma = new PrismaClient({ adapter });

const D = (s: string) => new Date(s);

async function main() {
  // ── live master data ──
  const company = await prisma.company.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!company) throw new Error('No Company found — run the base seed first');
  const depts = await prisma.department.findMany({ where: { companyId: company.id }, orderBy: { name: 'asc' } });
  const deptId = (name: string) => depts.find(d => d.name === name)?.id ?? null;
  const assets = await prisma.asset.findMany();
  const assetByTag = (tag: string) => assets.find(a => a.assetTag === tag) ?? null;

  const w = await Promise.all([
    prisma.gOActivityLog.deleteMany(),
    prisma.gOReview.deleteMany(),
    prisma.gOBuddy.deleteMany(),
    prisma.gOTemplateTraining.deleteMany(),
    prisma.gOTemplatePolicy.deleteMany(),
    prisma.gOTemplate.deleteMany(),
    prisma.gODeptRoleTraining.deleteMany(),
    prisma.gODeptRole.deleteMany(),
    prisma.gODeptTraining.deleteMany(),
    prisma.gOTrainingItem.deleteMany(),
    prisma.gOTrainingSession.deleteMany(),
    prisma.gOPolicyAck.deleteMany(),
    prisma.gOPolicyItem.deleteMany(),
    prisma.gOPayrollSetup.deleteMany(),
    prisma.gOAssetAllocation.deleteMany(),
    prisma.gOITProvision.deleteMany(),
    prisma.gOCandidate.deleteMany(),
    prisma.gOTask.deleteMany(),
    prisma.gOEmployee.deleteMany(),
  ]);
  console.log('cleared', w.reduce((a, x) => a + x.count, 0), 'GO rows');

  // ─────────────────────────────────────────────────────────────
  // 1. Onboarding employees (12) — department names/ids from company module
  // ─────────────────────────────────────────────────────────────
  const EMP: Array<Partial<{ goId: string; name: string; role: string; department: string; location: string; employmentType: string; manager: string; buddy: string; joinDate: Date; day: number; progress: number; status: string; pendingTasks: number; overdueTasks: number; it: string; asset: string; payroll: string; policy: string; training: string; buddyStage: string; review: string; email: string; template: string }>> = [
    { goId: 'GO-2041', name: 'Priya Raman', role: 'Senior Frontend Engineer', department: 'Software Development', location: 'Bengaluru', employmentType: 'Full-time', manager: 'Arjun Mehta', buddy: 'Kavya Iyer', joinDate: D('2026-12-01'), day: 18, progress: 72, status: 'On track', pendingTasks: 6, overdueTasks: 0, it: 'done', asset: 'done', payroll: 'done', policy: 'progress', training: 'progress', buddyStage: 'done', review: 'scheduled', email: 'priya.raman@techglobe.in', template: 'Software Development · IC · Full-time' },
    { goId: 'GO-2042', name: 'Daniel Okafor', role: 'Account Executive', department: 'Sales/Marketing', location: 'London', employmentType: 'Full-time', manager: 'Sophie Laurent', buddy: 'Marcus Hale', joinDate: D('2026-12-08'), day: 11, progress: 48, status: 'At risk', pendingTasks: 9, overdueTasks: 2, it: 'done', asset: 'progress', payroll: 'done', policy: 'progress', training: 'overdue', buddyStage: 'done', review: 'scheduled', email: 'daniel.okafor@techglobe.in', template: 'Sales/Marketing · Field · Full-time' },
    { goId: 'GO-2043', name: 'Mei Lin Zhou', role: 'Product Designer', department: 'UI/UX Design', location: 'Singapore', employmentType: 'Full-time', manager: 'Hannah Brooks', buddy: 'Tom Ellery', joinDate: D('2026-11-17'), day: 32, progress: 91, status: 'On track', pendingTasks: 2, overdueTasks: 0, it: 'done', asset: 'done', payroll: 'done', policy: 'done', training: 'done', buddyStage: 'done', review: 'progress', email: 'meilin.zhou@techglobe.in', template: 'UI/UX Design · IC · Full-time' },
    { goId: 'GO-2044', name: 'Rahul Verma', role: 'Data Analyst', department: 'Finance', location: 'Mumbai', employmentType: 'Contract', manager: 'Neha Kapoor', buddy: '—', joinDate: D('2026-12-15'), day: 4, progress: 22, status: 'Overdue', pendingTasks: 14, overdueTasks: 3, it: 'overdue', asset: 'pending', payroll: 'progress', policy: 'pending', training: 'pending', buddyStage: 'pending', review: 'pending', email: 'rahul.verma@techglobe.in', template: 'Finance · Contract' },
    { goId: 'GO-2045', name: 'Sara Lindqvist', role: 'HR Business Partner', department: 'Human Resource', location: 'Stockholm', employmentType: 'Full-time', manager: 'Olivia Grant', buddy: 'Ines Duarte', joinDate: D('2026-12-01'), day: 18, progress: 66, status: 'On track', pendingTasks: 7, overdueTasks: 0, it: 'done', asset: 'done', payroll: 'done', policy: 'done', training: 'progress', buddyStage: 'done', review: 'scheduled', email: 'sara.lindqvist@techglobe.in', template: 'Human Resource · Full-time' },
    { goId: 'GO-2046', name: 'Carlos Mendes', role: 'DevOps Engineer', department: 'Software Development', location: 'Lisbon', employmentType: 'Full-time', manager: 'Arjun Mehta', buddy: 'Yusuf Demir', joinDate: D('2026-12-08'), day: 11, progress: 54, status: 'On track', pendingTasks: 8, overdueTasks: 1, it: 'done', asset: 'done', payroll: 'progress', policy: 'progress', training: 'progress', buddyStage: 'done', review: 'pending', email: 'carlos.mendes@techglobe.in', template: 'Software Development · IC · Full-time' },
    { goId: 'GO-2047', name: 'Aisha Bello', role: 'Customer Success Manager', department: 'Customer Support', location: 'Lagos', employmentType: 'Full-time', manager: 'Grace Adeyemi', buddy: 'Femi Ola', joinDate: D('2026-11-24'), day: 25, progress: 83, status: 'On track', pendingTasks: 3, overdueTasks: 0, it: 'done', asset: 'done', payroll: 'done', policy: 'done', training: 'progress', buddyStage: 'done', review: 'scheduled', email: 'aisha.bello@techglobe.in', template: 'Customer Support · Full-time' },
    { goId: 'GO-2048', name: 'Jonas Weber', role: 'Backend Engineer', department: 'Software Development', location: 'Berlin', employmentType: 'Intern', manager: 'Lena Fischer', buddy: 'Kavya Iyer', joinDate: D('2026-12-15'), day: 4, progress: 30, status: 'On track', pendingTasks: 11, overdueTasks: 0, it: 'done', asset: 'progress', payroll: 'progress', policy: 'pending', training: 'pending', buddyStage: 'done', review: 'pending', email: 'jonas.weber@techglobe.in', template: 'Software Development · Intern' },
    { goId: 'GO-2049', name: 'Emily Carter', role: 'Marketing Manager', department: 'Sales/Marketing', location: 'New York', employmentType: 'Full-time', manager: 'Ryan Cole', buddy: 'Jess Patel', joinDate: D('2026-11-10'), day: 39, progress: 96, status: 'Completing', pendingTasks: 1, overdueTasks: 0, it: 'done', asset: 'done', payroll: 'done', policy: 'done', training: 'done', buddyStage: 'done', review: 'progress', email: 'emily.carter@techglobe.in', template: 'Sales/Marketing · Manager' },
    { goId: 'GO-2050', name: 'Hiro Tanaka', role: 'QA Engineer', department: 'Quality Assurance', location: 'Tokyo', employmentType: 'Full-time', manager: 'Lena Fischer', buddy: '—', joinDate: D('2026-12-10'), day: 9, progress: 38, status: 'At risk', pendingTasks: 10, overdueTasks: 2, it: 'done', asset: 'overdue', payroll: 'done', policy: 'progress', training: 'pending', buddyStage: 'pending', review: 'pending', email: 'hiro.tanaka@techglobe.in', template: 'Software Development · IC · Full-time' },
    { goId: 'GO-2051', name: 'Fatima Al-Sayed', role: 'Legal Counsel', department: 'Operations', location: 'Dubai', employmentType: 'Full-time', manager: 'Omar Haddad', buddy: 'Leila Nasser', joinDate: D('2026-12-01'), day: 18, progress: 61, status: 'On track', pendingTasks: 6, overdueTasks: 1, it: 'done', asset: 'done', payroll: 'done', policy: 'progress', training: 'progress', buddyStage: 'done', review: 'scheduled', email: 'fatima.alsayed@techglobe.in', template: 'Operations · Full-time' },
    { goId: 'GO-2052', name: 'Liam O\u2019Connor', role: 'Sales Development Rep', department: 'Sales/Marketing', location: 'Dublin', employmentType: 'Full-time', manager: 'Sophie Laurent', buddy: 'Marcus Hale', joinDate: D('2026-12-17'), day: 2, progress: 12, status: 'On track', pendingTasks: 16, overdueTasks: 0, it: 'progress', asset: 'progress', payroll: 'pending', policy: 'pending', training: 'pending', buddyStage: 'done', review: 'pending', email: 'liam.oconnor@techglobe.in', template: 'Sales/Marketing · Field · Full-time' },
  ];
  for (const e of EMP) {
    await prisma.gOEmployee.create({
      data: {
        goId: e.goId!, name: e.name!, role: e.role!, department: e.department!,
        departmentId: deptId(e.department!), location: e.location!, employmentType: e.employmentType!,
        manager: e.manager!, buddy: e.buddy!, joinDate: e.joinDate!, day: e.day!, progress: e.progress!,
        status: e.status!, pendingTasks: e.pendingTasks!, overdueTasks: e.overdueTasks!,
        stageIt: e.it!, stageAsset: e.asset!, stagePayroll: e.payroll!, stagePolicy: e.policy!,
        stageTraining: e.training!, stageBuddy: e.buddyStage!, stageReview: e.review!,
        email: e.email!, template: e.template!,
      },
    });
  }
  console.log('seeded', EMP.length, 'GO employees');

  // ─────────────────────────────────────────────────────────────
  // 2. Candidates ready for onboarding — first three are REAL
  // preboarding records (Recruitment → Preboarding → Onboarding chain)
  // ─────────────────────────────────────────────────────────────
  const pcs = await prisma.preboardingCandidate.findMany({
    where: { status: { in: ['offer_accepted', 'document_collection', 'bgv', 'provisioning', 'asset_request'] } },
    orderBy: { createdAt: 'asc' },
    take: 6,
  });
  const CAND: Array<{ goId: string; pcId: string | null; name: string; role: string; department: string; location: string; employmentType: string; offerDate: Date; joinDate: Date; bgv: string; docs: string; recruiter: string; manager: string; ctc: string }> = [];
  for (const pc of pcs) {
    const deptName = pc.departmentId ? depts.find(d => d.id === pc.departmentId)?.name ?? 'Software Development' : 'Software Development';
    CAND.push({
      goId: `CAN-${880 + CAND.length + 1}`, pcId: pc.id,
      name: pc.candidateName, role: pc.jobTitle ?? 'Team Member', department: deptName,
      location: pc.branch ?? 'Bengaluru', employmentType: 'Full-time',
      offerDate: pc.offerDate, joinDate: pc.joiningDate ?? D('2027-01-05'),
      bgv: pc.backgroundCheckStatus === 'cleared' ? 'Cleared' : 'In progress',
      docs: pc.status === 'document_collection' ? '2 pending' : 'Complete',
      recruiter: pc.recruiterName ?? 'Kiran Rao', manager: 'Arjun Mehta',
      ctc: pc.offeredSalary ? `₹ ${(pc.offeredSalary / 100000).toFixed(1)} L` : '—',
    });
  }
  const extras = [
    { name: 'Benjamin Hart', role: 'Enterprise Account Executive', department: 'Sales/Marketing', location: 'London', join: '2027-01-05', ctc: '£ 78,000' },
    { name: 'Chloé Martin', role: 'UX Researcher', department: 'UI/UX Design', location: 'Paris', join: '2027-01-12', ctc: '€ 64,000' },
    { name: 'Dev Patel', role: 'Payroll Specialist', department: 'Finance', location: 'Mumbai', join: '2027-01-05', ctc: '₹ 14,50,000' },
  ];
  for (const x of extras) {
    CAND.push({
      goId: `CAN-${880 + CAND.length + 1}`, pcId: null, name: x.name, role: x.role,
      department: x.department, location: x.location, employmentType: 'Full-time',
      offerDate: D('2026-12-10'), joinDate: D(x.join), bgv: 'Cleared', docs: 'Complete',
      recruiter: 'Amy Shaw', manager: 'Sophie Laurent', ctc: x.ctc,
    });
  }
  for (const c of CAND) {
    await prisma.gOCandidate.create({
      data: {
        goId: c.goId, preboardingCandidateId: c.pcId, name: c.name, role: c.role,
        department: c.department, departmentId: deptId(c.department), location: c.location,
        employmentType: c.employmentType, offerDate: c.offerDate, joinDate: c.joinDate,
        bgv: c.bgv, docs: c.docs, recruiter: c.recruiter, manager: c.manager, ctc: c.ctc,
      },
    });
  }
  console.log('seeded', CAND.length, 'candidates (', pcs.length, 'from preboarding )');

  // ─────────────────────────────────────────────────────────────
  // 3. Tasks (14)
  // ─────────────────────────────────────────────────────────────
  const TASKS = [
    ['T-1201', 'Create corporate email & SSO account', 'GO-2044', 'IT', 'IT Helpdesk', '2026-12-15', 'Overdue', 'High'],
    ['T-1202', 'Complete Sales Methodology module', 'GO-2042', 'Training', 'Daniel Okafor', '2026-12-16', 'Overdue', 'Medium'],
    ['T-1203', 'Ship laptop (MacBook Pro 14")', 'GO-2050', 'Asset', 'Facilities · Tokyo', '2026-12-12', 'Overdue', 'High'],
    ['T-1204', 'Submit bank & tax declaration', 'GO-2046', 'Payroll', 'Carlos Mendes', '2026-12-17', 'Overdue', 'High'],
    ['T-1205', 'Acknowledge Code of Conduct', 'GO-2041', 'Policy', 'Priya Raman', '2026-12-20', 'In progress', 'Medium'],
    ['T-1206', '30-day check-in with manager', 'GO-2043', 'Review', 'Hannah Brooks', '2026-12-19', 'Scheduled', 'Medium'],
    ['T-1207', 'Assign onboarding buddy', 'GO-2050', 'Buddy', 'Lena Fischer', '2026-12-13', 'Overdue', 'Medium'],
    ['T-1208', 'Provision GitHub & AWS access', 'GO-2048', 'IT', 'IT Helpdesk', '2026-12-19', 'In progress', 'High'],
    ['T-1209', 'Issue access card — Berlin HQ', 'GO-2048', 'Asset', 'Facilities · Berlin', '2026-12-18', 'Not started', 'Low'],
    ['T-1210', 'Information Security Awareness', 'GO-2051', 'Training', 'Fatima Al-Sayed', '2026-12-22', 'In progress', 'Medium'],
    ['T-1211', 'Set up salary structure', 'GO-2052', 'Payroll', 'Payroll Team', '2026-12-21', 'Not started', 'High'],
    ['T-1212', 'First-week work plan with manager', 'GO-2052', 'Manager', 'Sophie Laurent', '2026-12-19', 'Not started', 'Medium'],
    ['T-1213', 'Data Privacy (GDPR) acknowledgement', 'GO-2045', 'Policy', 'Sara Lindqvist', '2026-12-10', 'Completed', 'Medium'],
    ['T-1214', 'Salesforce licence assignment', 'GO-2042', 'IT', 'IT Helpdesk', '2026-12-09', 'Completed', 'High'],
  ] as const;
  for (const [id, title, emp, cat, owner, due, status, prio] of TASKS) {
    await prisma.gOTask.create({ data: { goTaskId: id, title, employeeGoId: emp, category: cat, owner, dueDate: D(due), status, priority: prio } });
  }
  console.log('seeded', TASKS.length, 'tasks');

  // ─────────────────────────────────────────────────────────────
  // 4. IT provisioning + asset allocations (assets reference the real
  // inventory table by tag whenever the category exists there)
  // ─────────────────────────────────────────────────────────────
  const IT = [
    ['GO-2052', { email: 'In progress', sso: 'In progress', slack: 'Pending', apps: 'Pending', vpn: 'Pending' }, 'Salesforce, Gong, Outreach'],
    ['GO-2048', { email: 'Active', sso: 'Active', slack: 'Active', apps: 'In progress', vpn: 'Active' }, 'GitHub, AWS, Jira, Datadog'],
    ['GO-2044', { email: 'Overdue', sso: 'Overdue', slack: 'Pending', apps: 'Pending', vpn: 'Pending' }, 'Tableau, Snowflake, SAP'],
    ['GO-2050', { email: 'Active', sso: 'Active', slack: 'Active', apps: 'Active', vpn: 'Active' }, 'GitHub, TestRail, Jira'],
    ['GO-2042', { email: 'Active', sso: 'Active', slack: 'Active', apps: 'Active', vpn: 'Active' }, 'Salesforce, Gong'],
    ['GO-2046', { email: 'Active', sso: 'Active', slack: 'Active', apps: 'Active', vpn: 'Active' }, 'GitHub, AWS, Terraform Cloud'],
  ] as const;
  for (const [emp, s, apps] of IT) {
    await prisma.gOITProvision.create({
      data: { employeeGoId: emp, emailStatus: s.email, ssoStatus: s.sso, slackStatus: s.slack, appsStatus: s.apps, vpnStatus: s.vpn, applications: apps },
    });
  }
  const ALLOC = [
    ['AST-00116', 'Laptop', 'Dell Inspiron 15 (15.6")', 'GO-2052', 'In transit', 'DHL 4471 2290'],
    ['AST-C-1208', 'Access card', 'Tech Globe HQ · Floors 2–4', 'GO-2052', 'Requested', '—'],
    ['LT-9012', 'Laptop', 'Dell Latitude 5540 · 16GB', 'GO-2050', 'Overdue', 'Stock shortage · Tokyo'],
    ['AST-00122', 'Monitor', 'HP Monitor 24" · Series 7', 'GO-2048', 'Allocated', 'Desk B-14'],
    ['AST-00123', 'Laptop', 'Dell Inspiron 15 (15.6")', 'GO-2048', 'Allocated', 'Handed over 15 Dec'],
    ['AST-00119', 'Mobile', 'iPhone 15 · Corporate plan', 'GO-2042', 'In transit', 'Royal Mail'],
    ['AST-00120', 'Headset', 'Dell Headset · Dell Pro', 'GO-2042', 'Allocated', '—'],
    ['AST-C-1197', 'Access card', 'Mumbai BKC · All floors', 'GO-2044', 'Requested', '—'],
  ] as const;
  for (const [tag, type, details, emp, status, tracking] of ALLOC) {
    const real = assetByTag(tag);
    await prisma.gOAssetAllocation.create({
      data: { assetTag: tag, assetId: real?.id ?? null, assetType: type, assetDetails: details, employeeGoId: emp, status, tracking },
    });
  }
  console.log('seeded', IT.length, 'IT rows /', ALLOC.length, 'allocations');

  // ─────────────────────────────────────────────────────────────
  // 5. Payroll setups (5)
  // ─────────────────────────────────────────────────────────────
  const COMPONENTS = [
    { component: 'Basic salary', type: 'Fixed', amount: '1,50,000.00' },
    { component: 'Housing allowance (HRA)', type: 'Fixed', amount: '60,000.00' },
    { component: 'Commute allowance', type: 'Fixed', amount: '7,500.00' },
    { component: 'Variable incentive (target)', type: 'Variable', amount: '50,000.00' },
    { component: 'Employer PF (12%)', type: 'Employer', amount: '18,000.00' },
  ];
  const STATUTORY = [
    { item: 'PAN', value: 'ABCDE1234F', status: 'Verified' },
    { item: 'UAN (EPFO)', value: 'Awaiting from EPFO', status: 'Awaiting' },
    { item: 'PF class', value: 'EPF', status: 'Verified' },
    { item: 'ESIC status', value: 'Standard', status: 'Verified' },
    { item: 'Pension auto-enrolment', value: 'Opt-in form pending', status: 'Pending' },
  ];
  const PAYROLL = [
    ['GO-2052', 'Not started'], ['GO-2046', 'In progress'], ['GO-2048', 'In progress'], ['GO-2044', 'In progress'], ['GO-2041', 'Configured'],
  ] as const;
  for (const [emp, status] of PAYROLL) {
    await prisma.gOPayrollSetup.create({
      data: {
        employeeGoId: emp, status, payGroup: 'IN-Monthly', currency: 'INR',
        annualCtc: '₹ 34,20,000', payFrequency: 'Monthly', effectiveFrom: D('2026-12-01'),
        firstPayRun: 'Dec 2026 (pro-rated)', costCentre: 'CC-410 Sales EMEA', paymentMode: 'Bank transfer',
        componentsJson: COMPONENTS,
        bankJson: { holder: '—', account: 'HDFC 5010 1234 5678', ifsc: 'HDFC0001234', bank: 'HDFC Bank' },
        statutoryJson: STATUTORY,
      },
    });
  }
  console.log('seeded', PAYROLL.length, 'payroll setups');

  // ─────────────────────────────────────────────────────────────
  // 6. Policies — source-synced (Leave/Attendance) + onboarding pack
  // ─────────────────────────────────────────────────────────────
  const POLICIES = [
    ['Casual & Earned Leave Policy', 'v1.3', 'All employees', 'Leave', false, 12, 11],
    ['Sick Leave Policy', 'v1.1', 'All employees', 'Leave', false, 12, 9],
    ['Work From Office Policy', 'v2.1', 'All employees', 'Attendance', false, 12, 8],
    ['Shift & Biometric Policy', 'v1.3', 'All employees', 'Attendance', false, 12, 10],
    ['Code of Conduct', 'v4.2', 'All employees', 'HR', true, 12, 9],
    ['Information Security Policy', 'v3.0', 'All employees', 'HR', true, 12, 8],
    ['Data Privacy & GDPR', 'v2.1', 'All employees', 'HR', true, 12, 10],
    ['Anti-bribery & Corruption', 'v1.4', 'Sales, Finance, Legal', 'HR', true, 5, 3],
    ['Remote Work Policy', 'v2.0', 'All employees', 'HR', true, 12, 11],
    ['Acceptable Use of IT Assets', 'v1.8', 'All employees', 'HR', true, 12, 7],
  ] as const;
  const policyIds: Record<string, string> = {};
  for (const [name, version, appliesTo, sourceModule, pack, total, done] of POLICIES) {
    const p = await prisma.gOPolicyItem.create({
      data: {
        name, version, appliesTo, sourceModule, inOnboardingPack: pack,
        totalAck: total, doneAck: done, status: 'Active',
        customFieldsJson: [{ name: 'Acknowledgement window', type: 'days', value: '5' }],
      },
    });
    policyIds[name] = p.id;
  }
  // acknowledgement matrix for the first 8 onboarding employees × pack policies
  const MATRIX_EMP = EMP.slice(0, 8);
  for (let i = 0; i < MATRIX_EMP.length; i++) {
    const e = MATRIX_EMP[i];
    for (const [name, , , , , total, done] of POLICIES.filter(p => p[4])) {
      let status = 'pending';
      if (e.policy === 'done') status = 'acknowledged';
      else if (e.policy === 'progress') status = (i * 7 + name.length) % 3 === 0 ? 'acknowledged' : 'pending';
      if (e.overdueTasks && (i * 5 + name.length) % 7 === 0) status = 'overdue';
      await prisma.gOPolicyAck.create({
        data: {
          employeeGoId: e.goId!, policyId: policyIds[name], status,
          acknowledgedAt: status === 'acknowledged' ? D('2026-12-10') : null,
        },
      });
    }
  }
  console.log('seeded', POLICIES.length, 'policies + matrix');

  // ─────────────────────────────────────────────────────────────
  // 7. Training sessions (5)
  // ─────────────────────────────────────────────────────────────
  const SESSIONS = [
    ['Welcome to Tech Globe', 'CEO & People team', '2027-01-05', '10:00–11:30', 'Virtual · Zoom', 14, 20, 'Scheduled'],
    ['How we build products', 'Product leadership', '2027-01-06', '14:00–15:00', 'Virtual · Zoom', 14, 20, 'Scheduled'],
    ['Security & privacy essentials', 'InfoSec', '2027-01-07', '11:00–12:00', 'Virtual · Zoom', 12, 30, 'Scheduled'],
    ['Office tour & facilities', 'Workplace team', '2027-01-05', '15:00–15:45', 'Bengaluru HQ', 4, 10, 'Scheduled'],
    ['Welcome to Tech Globe', 'CEO & People team', '2026-12-01', '10:00–11:30', 'Virtual · Zoom', 9, 20, 'Completed'],
  ] as const;
  for (const [title, host, date, time, location, enrolled, capacity, status] of SESSIONS) {
    await prisma.gOTrainingSession.create({ data: { title, host, date: D(date), time, location, enrolled, capacity, status } });
  }
  console.log('seeded', SESSIONS.length, 'sessions');

  // ─────────────────────────────────────────────────────────────
  // 8. Training library + department standard + role-specific trainings
  // ─────────────────────────────────────────────────────────────
  const LIB = [
    ['Company Induction Guide', 'Induction', '2h', 'Company induction guide.pdf', ''],
    ['Information Security Basics', 'Compliance', '1.5h', 'Security awareness.pdf', 'https://learning.techglobe.in/security'],
    ['Code of Conduct Essentials', 'Compliance', '1h', '', ''],
    ['Dev Environment Setup', 'Role-specific', '3h', 'Developer learning path.pdf', ''],
    ['Codebase & Git Workflow', 'Role-specific', '2h', '', 'https://learning.techglobe.in/git'],
    ['Architecture Deep-Dive', 'Role-specific', '2h', '', ''],
    ['Code Review & Mentoring', 'Role-specific', '1.5h', '', ''],
    ['Sales Methodology (MEDDICC)', 'Role-specific', '5h', 'MEDDICC playbook.pdf', ''],
    ['CRM for Sales Reps', 'Role-specific', '2h', '', 'https://learning.techglobe.in/crm'],
    ['Advanced Negotiation', 'Role-specific', '3h', '', ''],
    ['Design System Walkthrough', 'Role-specific', '1.5h', '', ''],
    ['Design Research Leadership', 'Role-specific', '2h', '', ''],
    ['QA Automation Foundations', 'Role-specific', '4h', 'QA automation guide.pdf', ''],
    ['Test Case Design', 'Role-specific', '2h', '', ''],
    ['Test Strategy & Automation Pipelines', 'Role-specific', '3h', '', ''],
    ['Finance & SAP Basics', 'Role-specific', '4h', 'Finance onboarding.pdf', ''],
    ['HRIS & People Processes', 'Role-specific', '2h', '', ''],
    ['Support Processes & Escalations', 'Role-specific', '2h', '', ''],
    ['Ops & Vendor Processes', 'Role-specific', '2h', '', ''],
    ['Workplace Safety', 'Safety', '1h', 'Safety handbook.pdf', ''],
  ] as const;
  const itemIds: Record<string, string> = {};
  for (const [name, category, duration, material, videoUrl] of LIB) {
    const it = await prisma.gOTrainingItem.create({
      data: { name, category, duration, material: material || null, videoUrl: videoUrl || null },
    });
    itemIds[name] = it.id;
  }
  // department standard trainings — pattern-matched against the LIVE
  // department list so the module works on any tenant's master data
  // (Tech Globe "Software Development" or TechCorp "Engineering" alike).
  const matches = (name: string, patterns: string[]) => patterns.some(p => name.toLowerCase().includes(p));
  const engLike = (name: string) => matches(name, ['software', 'engineer', 'development', 'technology', 'it ']);
  const qaLike = (name: string) => matches(name, ['quality', 'qa', 'test']);
  const salesLike = (name: string) => matches(name, ['sales', 'marketing', 'business']);
  const designLike = (name: string) => matches(name, ['design', 'ux', 'ui']);
  const finLike = (name: string) => matches(name, ['finance', 'account']);
  const hrLike = (name: string) => matches(name, ['human resource', 'people', 'hr']);
  const supportLike = (name: string) => matches(name, ['support', 'customer', 'success', 'client']);
  const opsLike = (name: string) => matches(name, ['operation', 'admin', 'logistic']);

  for (const d of depts) {
    const items = ['Company Induction Guide'];
    if (engLike(d.name) || qaLike(d.name) || opsLike(d.name) || finLike(d.name) || supportLike(d.name)) {
      items.push('Information Security Basics');
    }
    if (!salesLike(d.name) && !supportLike(d.name) && !opsLike(d.name)) {
      items.push('Code of Conduct Essentials');
    }
    for (const it of items) {
      await prisma.gODeptTraining.create({ data: { departmentId: d.id, departmentName: d.name, trainingItemId: itemIds[it] } });
    }
  }

  // roles + role-specific trainings — the layered model: department → role →
  // trainings. Roles are attached by department-kind so any tenant gets the
  // Junior/Senior structure (e.g. Engineering → Junior/ Senior Developer).
  const rolePlanFor = (name: string): Array<[string, string[]]> => {
    if (engLike(name)) return [
      ['Junior Developer', ['Dev Environment Setup', 'Codebase & Git Workflow']],
      ['Senior Developer', ['Architecture Deep-Dive', 'Code Review & Mentoring']],
    ];
    if (qaLike(name)) return [
      ['Junior QA Engineer', ['QA Automation Foundations', 'Test Case Design']],
      ['Senior QA Engineer', ['QA Automation Foundations', 'Test Strategy & Automation Pipelines']],
    ];
    if (salesLike(name)) return [
      ['Sales Development Rep', ['CRM for Sales Reps', 'Sales Methodology (MEDDICC)']],
      ['Account Executive', ['Sales Methodology (MEDDICC)', 'Advanced Negotiation']],
    ];
    if (designLike(name)) return [
      ['Junior Designer', ['Design System Walkthrough']],
      ['Senior Designer', ['Design System Walkthrough', 'Design Research Leadership']],
    ];
    if (finLike(name)) return [['Payroll Specialist', ['Finance & SAP Basics']]];
    if (hrLike(name)) return [['HR Business Partner', ['HRIS & People Processes']]];
    if (supportLike(name)) return [['Support Specialist', ['Support Processes & Escalations']]];
    if (opsLike(name)) return [['Operations Executive', ['Ops & Vendor Processes']]];
    return [];
  };
  for (const d of depts) {
    for (const [roleName, items] of rolePlanFor(d.name)) {
      const role = await prisma.gODeptRole.create({ data: { departmentId: d.id, roleName } });
      for (const it of items) {
        await prisma.gODeptRoleTraining.create({ data: { roleId: role.id, trainingItemId: itemIds[it] } });
      }
    }
  }
  console.log('seeded', LIB.length, 'library items + dept/role trainings');

  // ─────────────────────────────────────────────────────────────
  // 9. Templates (6) + policy/training selections
  // ─────────────────────────────────────────────────────────────
  const TPLS: Array<[string, string, string, string, string, number, number, string, number, string[], string[]]> = [
    ['Software Development · IC · Full-time', 'Tech Globe (all)', 'Software Development', 'Software / QA / DevOps Engineer', 'Full-time', 34, 90, 'Published', 5,
      ['Code of Conduct', 'Information Security Policy', 'Data Privacy & GDPR', 'Remote Work Policy', 'Casual & Earned Leave Policy', 'Work From Office Policy'],
      ['Company Induction Guide', 'Information Security Basics', 'Dev Environment Setup', 'Architecture Deep-Dive']],
    ['Software Development · Intern', 'Tech Globe', 'Software Development', 'Intern', 'Intern', 18, 30, 'Published', 1,
      ['Code of Conduct', 'Information Security Policy', 'Casual & Earned Leave Policy'],
      ['Company Induction Guide', 'Dev Environment Setup', 'Codebase & Git Workflow']],
    ['Sales/Marketing · Field · Full-time', 'Tech Globe', 'Sales/Marketing', 'AE / SDR', 'Full-time', 29, 90, 'Published', 2,
      ['Code of Conduct', 'Anti-bribery & Corruption', 'Data Privacy & GDPR', 'Remote Work Policy'],
      ['Company Induction Guide', 'Sales Methodology (MEDDICC)', 'CRM for Sales Reps']],
    ['UI/UX Design · IC · Full-time', 'Tech Globe (all)', 'UI/UX Design', 'Product / UX Designer', 'Full-time', 26, 60, 'Published', 1,
      ['Code of Conduct', 'Information Security Policy', 'Remote Work Policy'],
      ['Company Induction Guide', 'Design System Walkthrough']],
    ['Finance · Contract', 'Tech Globe', 'Finance', 'Analyst', 'Contract', 16, 30, 'Published', 1,
      ['Code of Conduct', 'Data Privacy & GDPR', 'Casual & Earned Leave Policy'],
      ['Company Induction Guide', 'Finance & SAP Basics']],
    ['People Manager · Any dept', 'Tech Globe (all)', 'Any', 'Manager and above', 'Full-time', 38, 90, 'Draft', 0,
      ['Code of Conduct', 'Information Security Policy', 'Remote Work Policy'],
      ['Company Induction Guide', 'HRIS & People Processes']],
  ];
  for (const [name, comp, dept, desig, type, tasks, days, status, active, pols, trs] of TPLS) {
    const t = await prisma.gOTemplate.create({
      data: {
        name, status, durationDays: days, priority: 10 + TPLS.indexOf(TPLS[0]) * 0, company: comp,
        department: dept, departmentId: dept === 'Any' ? null : deptId(dept), designation: desig,
        employmentType: type, taskCount: tasks, activeCount: active,
      },
    });
    for (const p of pols) {
      const src = ['Casual & Earned Leave Policy', 'Sick Leave Policy'].includes(p) ? 'Leave'
        : ['Work From Office Policy', 'Shift & Biometric Policy'].includes(p) ? 'Attendance' : 'HR';
      await prisma.gOTemplatePolicy.create({ data: { templateId: t.id, policyName: p, sourceModule: src } });
    }
    for (const tr of trs) {
      await prisma.gOTemplateTraining.create({ data: { templateId: t.id, trainingItemId: itemIds[tr] } });
    }
  }
  console.log('seeded', TPLS.length, 'templates');

  // ─────────────────────────────────────────────────────────────
  // 10. Buddies, reviews, activity log
  // ─────────────────────────────────────────────────────────────
  const BUDDIES = [
    ['Kavya Iyer', 'Staff Engineer · Software Development', 2, 4.9, 258],
    ['Yusuf Demir', 'Senior SRE · Software Development', 1, 4.7, 200],
    ['Tom Ellery', 'Senior Designer · UI/UX Design', 1, 4.8, 300],
    ['Marcus Hale', 'Senior AE · Sales/Marketing', 2, 4.6, 65],
  ] as const;
  for (const [name, title, current, rating, hue] of BUDDIES) {
    await prisma.gOBuddy.create({ data: { name, title, current, rating, hue } });
  }
  const REVIEWS = [
    ['GO-2043', '30-day review', 'Manager', 'Hannah Brooks', '2026-12-19', 'Scheduled'],
    ['GO-2049', '30-day review', 'HR', 'Olivia Grant', '2026-12-10', 'Completed'],
    ['GO-2047', '30-day review', 'Employee self', 'Aisha Bello', '2026-12-24', 'Scheduled'],
    ['GO-2041', '15-day check-in', 'HR', 'Olivia Grant', '2026-12-16', 'Completed'],
    ['GO-2042', '7-day pulse', 'Employee self', 'Daniel Okafor', '2026-12-15', 'Missed'],
    ['GO-2045', '30-day review', 'Manager', 'Olivia Grant', '2026-12-31', 'Scheduled'],
    ['GO-2046', '15-day check-in', 'HR', 'Ines Duarte', '2026-12-23', 'Scheduled'],
    ['GO-2051', '30-day review', 'Manager', 'Omar Haddad', '2026-12-31', 'Scheduled'],
  ] as const;
  for (const [emp, type, rtype, reviewer, date, status] of REVIEWS) {
    await prisma.gOReview.create({ data: { employeeGoId: emp, reviewType: type, reviewerType: rtype, reviewer, date: D(date), status } });
  }
  const LOG = [
    ['Okta account activated', 'Jonas Weber', 'ok', 2],
    ['Salesforce licence assigned', 'Daniel Okafor', 'ok', 5],
    ['Email creation failed — duplicate alias', 'Rahul Verma', 'bad', 26],
    ['GitHub access approved by Lena Fischer', 'Jonas Weber', 'ok', 27],
  ] as const;
  for (const [text, actor, tone, hoursAgo] of LOG) {
    await prisma.gOActivityLog.create({
      data: { text, actor, tone, createdAt: new Date(Date.now() - hoursAgo * 3600 * 1000) },
    });
  }
  console.log('seeded buddies / reviews / activity');

  console.log('\nGENSPARK ONBOARDING seed complete.');
}

main()
  .catch(e => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
