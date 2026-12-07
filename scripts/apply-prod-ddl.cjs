const pg = require('pg');
const DDL = [
  `ALTER TABLE "PreboardingCandidate" ADD COLUMN IF NOT EXISTS "bgvConsentAcceptedAt" TIMESTAMP(3)`,
  `ALTER TABLE "PreboardingCandidate" ADD COLUMN IF NOT EXISTS "bgvConsentName" TEXT`,
  `ALTER TABLE "PreboardingCandidate" ADD COLUMN IF NOT EXISTS "bgvConsentSource" TEXT`,
  `ALTER TABLE "PreboardingCandidate" ADD COLUMN IF NOT EXISTS "readinessWaivers" JSONB`,
  `ALTER TABLE "PreboardingCandidate" ADD COLUMN IF NOT EXISTS "joinedFinalizedAt" TIMESTAMP(3)`,
  `ALTER TABLE "PreboardingCandidate" ADD COLUMN IF NOT EXISTS "hiredById" TEXT`,
  `ALTER TABLE "PreboardingCandidate" ADD COLUMN IF NOT EXISTS "activationSentAt" TIMESTAMP(3)`,
  `CREATE TABLE IF NOT EXISTS "OnboardingAgreement" (
    "id" TEXT NOT NULL, "tenantId" TEXT, "employeeId" TEXT NOT NULL, "preboardingCandidateId" TEXT,
    "name" TEXT NOT NULL, "category" TEXT NOT NULL DEFAULT 'joining_document', "version" TEXT NOT NULL DEFAULT 'v1.0',
    "source" TEXT NOT NULL DEFAULT 'generated', "status" TEXT NOT NULL DEFAULT 'pending', "dueDate" TIMESTAMP(3),
    "generatedAt" TIMESTAMP(3), "sentAt" TIMESTAMP(3), "viewedAt" TIMESTAMP(3), "signedAt" TIMESTAMP(3),
    "signedByName" TEXT, "acknowledgedAt" TIMESTAMP(3), "fileUrl" TEXT, "notes" TEXT, "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OnboardingAgreement_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "OnboardingAgreement_employeeId_idx" ON "OnboardingAgreement"("employeeId")`,
  `CREATE TABLE IF NOT EXISTS "OnboardingClosure" (
    "id" TEXT NOT NULL, "tenantId" TEXT, "employeeId" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'open',
    "progressPercent" INTEGER NOT NULL DEFAULT 0, "waivers" JSONB, "note" TEXT, "closedAt" TIMESTAMP(3),
    "closedById" TEXT, "closedByName" TEXT, "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OnboardingClosure_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "OnboardingClosure_employeeId_key" ON "OnboardingClosure"("employeeId")`,
  `ALTER TABLE "OnboardingTask" ADD COLUMN IF NOT EXISTS "rescheduleHistory" JSONB`,
  `ALTER TABLE "OnboardingTask" ADD COLUMN IF NOT EXISTS "originalDueDate" TIMESTAMP(3)`,
  `ALTER TABLE "OnboardingTask" ADD COLUMN IF NOT EXISTS "waivedReason" TEXT`,
  `ALTER TABLE "OnboardingTask" ADD COLUMN IF NOT EXISTS "waivedById" TEXT`,
  `ALTER TABLE "OnboardingTask" ADD COLUMN IF NOT EXISTS "waivedByName" TEXT`,
  `ALTER TABLE "OnboardingTask" ADD COLUMN IF NOT EXISTS "waivedAt" TIMESTAMP(3)`,
  `ALTER TABLE "OnboardingTask" ADD COLUMN IF NOT EXISTS "ownerRole" TEXT`,
  `ALTER TABLE "OnboardingTask" ADD COLUMN IF NOT EXISTS "evidenceNote" TEXT`,
  `ALTER TABLE "OnboardingTask" ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3)`,
  `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "buddyEmployeeId" TEXT`,
  `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "onboardingStatus" TEXT NOT NULL DEFAULT 'not_started'`,
  `ALTER TABLE "CandidateMessage" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP`,
  `ALTER TABLE "OnboardingTaskTemplate" ADD COLUMN IF NOT EXISTS "ownerRole" TEXT`,
];
(async () => {
  const url = require('fs').readFileSync('/tmp/prod-db-url.txt','utf8').trim();
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  let ok = 0, skip = 0;
  for (const stmt of DDL) {
    try { await c.query(stmt); ok++; }
    catch (e) { if (!/already exists|duplicate/i.test(e.message)) console.log('FAIL:', e.message.slice(0, 110)); skip++; }
  }
  console.log(`applied=${ok} skipped=${skip}`);
  await c.end();
})().catch(e => { console.log('ERR', e.message.slice(0, 200)); process.exit(1); });
