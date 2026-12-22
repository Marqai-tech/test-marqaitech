/**
 * Test helper — seed a preboarding-COMPLETE candidate so the genspark
 * onboarding joiner gate can be verified end-to-end locally.
 * Creates a PreboardingCandidate linked to an existing Employee
 * (employeeId set = offer accepted + preboarding done + account created).
 */
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

async function main() {
  const emp = await prisma.employee.findFirst({
    where: { status: 'active' },
    select: { id: true, firstName: true, lastName: true, employeeId: true, departmentId: true, dateOfJoining: true },
  });
  if (!emp) { console.log('No employee found'); return; }

  const existing = await prisma.preboardingCandidate.findFirst({ where: { employeeId: emp.id } });
  if (existing) { console.log('Already seeded:', existing.id, '→', emp.employeeId); return; }

  const pc = await prisma.preboardingCandidate.create({
    data: {
      candidateName: `${emp.firstName} ${emp.lastName}`.trim(),
      candidateEmail: `e2e.preboarding.${Date.now()}@example.com`,
      candidatePhone: '9845012399',
      jobTitle: 'Software Engineer',
      departmentId: emp.departmentId,
      joiningDate: emp.dateOfJoining || new Date('2027-01-10'),
      status: 'joined',
      preboardingStage: 'joined',
      backgroundCheckStatus: 'cleared',
      hrVerified: true,
      accountProvisioned: true,
      employeeId: emp.id,
      preboardingId: 'PRE-2026-E2E1',
    },
  });
  console.log('Seeded PreboardingCandidate:', pc.id, '→ employee', emp.employeeId, emp.firstName, emp.lastName);
}

main().catch(e => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
