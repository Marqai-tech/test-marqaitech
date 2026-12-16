/**
 * Creates isolated Recruitment workflow test accounts in a dedicated Neon DB.
 *
 * Safety: requires RECRUITMENT_TEST_DATABASE_URL (never falls back to the app's
 * DATABASE_URL) and a RECRUITMENT_TEST_PASSWORD. The target must be a Neon DB
 * whose project name/branch is dedicated to testing.
 *
 * Run: npm run db:seed:recruitment-test
 */
import 'dotenv/config';
import bcryptjs from 'bcryptjs';
import { PrismaClient } from '../src/generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString = process.env.RECRUITMENT_TEST_DATABASE_URL;
const password = process.env.RECRUITMENT_TEST_PASSWORD;

if (!connectionString) {
  throw new Error('Set RECRUITMENT_TEST_DATABASE_URL to the dedicated test Neon database.');
}
if (!password || password.length < 8) {
  throw new Error('Set RECRUITMENT_TEST_PASSWORD to a test password of at least 8 characters.');
}
if (!/neon\.tech/i.test(new URL(connectionString).hostname)) {
  throw new Error('Refusing to seed: RECRUITMENT_TEST_DATABASE_URL must point to Neon.');
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const tenantSlug = '3boxes-recruitment-qa';
const testAccounts = [
  { email: 'madhuri@marqaitech.com', name: 'Madhuri', role: 'tenant_admin', firstName: 'Madhuri', lastName: 'Marqaitech', employeeId: 'RQA001', title: 'Tenant Admin', level: 1, isInterviewer: false },
  { email: 'amrutha@marqaitech.com', name: 'Amrutha', role: 'recruiter', firstName: 'Amrutha', lastName: 'Marqaitech', employeeId: 'RQA002', title: 'Recruiter', level: 3, isInterviewer: false },
  { email: 'manoj@marqaitech.com', name: 'Manoj', role: 'hr_admin', firstName: 'Manoj', lastName: 'Marqaitech', employeeId: 'RQA003', title: 'HR Manager', level: 2, isInterviewer: false },
  { email: 'shaiksiraj@marqaitech.com', name: 'Shaik Siraj', role: 'manager', firstName: 'Shaik', lastName: 'Siraj', employeeId: 'RQA004', title: 'Hiring Manager', level: 3, isInterviewer: false },
  { email: 'itadmin@marqaitech.com', name: 'IT Admin', role: 'it_admin', firstName: 'IT', lastName: 'Admin', employeeId: 'RQA005', title: 'IT Administrator', level: 3, isInterviewer: false },
  { email: 'mohith@marqaitech.com', name: 'Mohith', role: 'employee', firstName: 'Mohith', lastName: 'Marqaitech', employeeId: 'RQA006', title: 'Technical Interviewer', level: 4, isInterviewer: true },
  { email: 'mallesh@marqaitech.com', name: 'Mallesh', role: 'employee', firstName: 'Mallesh', lastName: 'Marqaitech', employeeId: 'RQA007', title: 'Technical Interviewer', level: 4, isInterviewer: true },
] as const;

async function main() {
  const passwordHash = await bcryptjs.hash(password!, 10);
  const tenant = await prisma.tenant.upsert({
    where: { slug: tenantSlug },
    update: { name: '3Boxes', status: 'active' },
    create: { name: '3Boxes', slug: tenantSlug, status: 'active', plan: 'professional', currency: 'INR', timezone: 'Asia/Kolkata' },
  });
  const group = await prisma.companyGroup.findFirst({ where: { tenantId: tenant.id } });
  const savedGroup = group
    ? await prisma.companyGroup.update({ where: { id: group.id }, data: { name: '3Boxes Group' } })
    : await prisma.companyGroup.create({ data: { name: '3Boxes Group', tenantId: tenant.id } });
  const company = await prisma.company.findFirst({ where: { companyGroupId: savedGroup.id } });
  const savedCompany = company
    ? await prisma.company.update({ where: { id: company.id }, data: { name: '3Boxes', code: 'RQA' } })
    : await prisma.company.create({ data: { name: '3Boxes', code: 'RQA', companyGroupId: savedGroup.id, country: 'IN', currency: 'INR', timezone: 'Asia/Kolkata', status: 'active' } });
  const department = await prisma.department.findFirst({ where: { companyId: savedCompany.id, code: 'REC' } })
    ?? await prisma.department.create({ data: { name: 'Recruitment', code: 'REC', companyId: savedCompany.id, status: 'active' } });

  for (const [key, label] of [
    ['module_super-admin', 'Super Admin'],
    ['module_tenant', 'Tenant Management'],
    ['module_company', 'Company'],
    ['module_employee', 'Employee'],
    ['module_employees', 'Employees'],
    ['module_leave', 'Leave'],
    ['module_attendance', 'Attendance'],
    ['module_payroll', 'Payroll'],
    ['module_recruitment', 'Recruitment'],
    ['module_onboarding', 'Onboarding'],
    ['module_preboarding', 'Preboarding'],
    ['module_appraisal', 'Appraisal & Performance'],
    ['module_learning', 'Learning & Development'],
    ['module_project', 'Project Management'],
    ['module_travel-expense', 'Travel & Expense'],
    ['module_assets', 'Assets & IT'],
    ['module_it_admin_module', 'IT Administration'],
    ['module_accounts', 'Accounts & Finance'],
    ['module_crm', 'CRM & Sales'],
    ['module_external', 'External Relations'],
    ['module_vendor-management', 'Vendor Management'],
    ['module_marketplace', 'Marketplace & Wellness'],
    ['module_support', 'Support & AI'],
    ['module_collaboration', 'Collaboration Hub'],
    ['module_knowledge', 'Knowledge Base'],
    ['module_governance', 'Governance'],
    ['module_ai-insights', 'AI Insights'],
    ['module_hr-letters', 'HR Letters'],
    ['module_dashboard', 'Dashboard'],
    ['module_requisitions', 'Requisitions'],
  ] as const) {
    await prisma.featureFlag.upsert({
      where: { tenantId_key: { tenantId: tenant.id, key } },
      update: { enabled: true, label, source: 'override' },
      create: { tenantId: tenant.id, key, label, enabled: true, source: 'override' },
    });
  }

  for (const spec of testAccounts) {
    const designation = await prisma.designation.findFirst({ where: { departmentId: department.id, title: spec.title } })
      ?? await prisma.designation.create({ data: { title: spec.title, departmentId: department.id, level: spec.level, status: 'active' } });
    const user = await prisma.user.upsert({
      where: { email: spec.email },
      update: { name: spec.name, role: spec.role, status: 'active', tenantId: tenant.id, password: passwordHash, isInterviewer: spec.isInterviewer },
      create: { email: spec.email, name: spec.name, role: spec.role, status: 'active', tenantId: tenant.id, password: passwordHash, isInterviewer: spec.isInterviewer },
    });
    await prisma.employee.upsert({
      where: { employeeId: spec.employeeId },
      update: { firstName: spec.firstName, lastName: spec.lastName, email: spec.email, userId: user.id, companyId: savedCompany.id, departmentId: department.id, designationId: designation.id, status: 'active' },
      create: { employeeId: spec.employeeId, firstName: spec.firstName, lastName: spec.lastName, email: spec.email, userId: user.id, companyId: savedCompany.id, departmentId: department.id, designationId: designation.id, dateOfJoining: new Date('2026-01-05'), status: 'active', credentialsStatus: 'active' },
    });
  }

  const candidateEmail = 'qa.candidate@example.com';
  await prisma.candidate.upsert({
    where: { tenantId_email: { tenantId: tenant.id, email: candidateEmail } },
    update: { firstName: 'QA', lastName: 'Candidate', companyId: savedCompany.id, status: 'new' },
    create: { tenantId: tenant.id, companyId: savedCompany.id, firstName: 'QA', lastName: 'Candidate', email: candidateEmail, currentJobTitle: 'Software Developer', currentLocation: 'Bengaluru', totalExperience: 2, skills: 'TypeScript, React, SQL', status: 'new', source: 'direct' },
  });
  await prisma.candidatePortalUser.upsert({
    where: { candidateEmail },
    update: { candidateName: 'QA Candidate', passwordHash, passwordSetAt: new Date() },
    create: { candidateEmail, candidateName: 'QA Candidate', passwordHash, passwordSetAt: new Date() },
  });

  console.log(`Test accounts ready for tenant ${tenant.name}.`);
  for (const account of testAccounts) console.log(`${account.role}: ${account.email}`);
  console.log(`candidate portal: ${candidateEmail}`);
  console.log('All accounts use RECRUITMENT_TEST_PASSWORD.');
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Recruitment test seed failed.');
    await prisma.$disconnect();
    process.exit(1);
  });
