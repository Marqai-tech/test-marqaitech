/**
 * Onboarding 2 module — shared server helpers.
 *
 * Role matrix (enforced server-side in every /api/onboarding-2 route):
 *   HR Admin tier  → super_admin, tenant_admin, ceo, admin
 *                    Assign assets, manage manager/buddy + meetings,
 *                    assign policies, BGV hold/revoke access actions.
 *   HR (view-only) → hr_admin, company_hr_admin, hrhead
 *                    Read-only visibility across all employees/assignments.
 *   IT Admin       → it_admin
 *                    Assets only: assigns and works ONLY items assigned by
 *                    them (own queue); read-only BGV cases; no manager/buddy
 *                    or policy management.
 *
 * Employee set (2026-12-16, owner request "i should see all employees"): the
 * directory covers ALL active employees with a login account (Employee.userId).
 * Employees who came through the Preboarding → employee-account handoff
 * (preboardingCandidateId set) are additionally flagged as onboarding-journey
 * members so the UI can badge them. No sample data is invented here.
 *
 * BGV stays parallel: pending/in-progress checks never block onboarding.
 * Hold / revoke-portal actions are allowed ONLY when the linked BGV status
 * resolves to FAILED and are validated server-side (not just in the UI).
 */
import type PrismaClient from '@/generated/prisma/client';

// ─── Role tiers ────────────────────────────────────────────────────────────
// 2026-12-17: 'hr_admin' / 'company_hr_admin' moved into the managing tier —
// the screens promise "HR Admin: assign and view every employee's assets" and
// the owner tests the two-way flows as hr@3boxeshrms.com (role hr_admin), so
// HR Admin must be able to assign assets/policies, run meetings and hold/revoke
// BGV portal access. 'manager' and employees stay view-free.
export const ONB2_HR_ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead'];
export const ONB2_HR_VIEW_ONLY_ROLES: string[] = [];
export const ONB2_HR_ALL_ROLES = [...ONB2_HR_ADMIN_ROLES, ...ONB2_HR_VIEW_ONLY_ROLES];
export const ONB2_IT_ROLE = 'it_admin';

export function isOnb2HrAdmin(role: string): boolean {
  return ONB2_HR_ADMIN_ROLES.includes(String(role || '').toLowerCase());
}

/** HR view of everything (HR Admin tier + HR read-only roles). */
export function canViewOnb2Hr(role: string): boolean {
  return ONB2_HR_ALL_ROLES.includes(String(role || '').toLowerCase());
}

/** Assets: HR Admin tier and IT Admin may create/update assignments. */
export function canAssignOnb2Assets(role: string): boolean {
  const r = String(role || '').toLowerCase();
  return isOnb2HrAdmin(r) || r === ONB2_IT_ROLE;
}

/** Manager/buddy/meetings/policies management: HR Admin tier + hrhead. */
export function canManageOnb2(role: string): boolean {
  const r = String(role || '').toLowerCase();
  return isOnb2HrAdmin(r) || r === 'hrhead';
}

/** BGV hold / revoke portal access: HR Admin tier only (highest consequence). */
export function canPerformBgvAccessAction(role: string): boolean {
  return isOnb2HrAdmin(role);
}

/** Anything visible in the module (HR all + IT Admin). */
export function canViewOnb2Module(role: string): boolean {
  const r = String(role || '').toLowerCase();
  return canViewOnb2Hr(r) || r === ONB2_IT_ROLE;
}

// ─── Schema guard (idempotent DDL — mirrors prisma/schema.prisma) ─────────
const DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS "Onboarding2AssetAssignment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "employeeId" TEXT NOT NULL,
    "assetId" TEXT,
    "itemType" TEXT NOT NULL DEFAULT 'device',
    "name" TEXT NOT NULL,
    "identifier" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "handoverStatus" TEXT NOT NULL DEFAULT 'pending',
    "dueDate" TIMESTAMP(3),
    "handoverAt" TIMESTAMP(3),
    "handoverNotes" TEXT,
    "assignedByUserId" TEXT NOT NULL,
    "assignedByName" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedByName" TEXT,
    "acknowledgementNote" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Onboarding2AssetAssignment_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "Onboarding2AssetAssignment_employeeId_idx" ON "Onboarding2AssetAssignment"("employeeId")`,
  `CREATE INDEX IF NOT EXISTS "Onboarding2AssetAssignment_assignedByUserId_idx" ON "Onboarding2AssetAssignment"("assignedByUserId")`,

  `CREATE TABLE IF NOT EXISTS "Onboarding2Meeting" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "employeeId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'video',
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "videoLink" TEXT,
    "location" TEXT,
    "agenda" TEXT,
    "attendees" TEXT,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "cancelReason" TEXT,
    "rescheduleHistory" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Onboarding2Meeting_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "Onboarding2Meeting_employeeId_idx" ON "Onboarding2Meeting"("employeeId")`,

  `CREATE TABLE IF NOT EXISTS "Onboarding2PolicyAssignment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "employeeId" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "policyVersion" TEXT,
    "sourceModule" TEXT NOT NULL DEFAULT 'employee',
    "status" TEXT NOT NULL DEFAULT 'awaiting_ack',
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedVia" TEXT,
    "reminderCount" INTEGER NOT NULL DEFAULT 0,
    "reminderSentAt" TIMESTAMP(3),
    "assignedByUserId" TEXT,
    "assignedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Onboarding2PolicyAssignment_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Onboarding2PolicyAssignment_employeeId_policyId_key" ON "Onboarding2PolicyAssignment"("employeeId","policyId")`,
  `CREATE INDEX IF NOT EXISTS "Onboarding2PolicyAssignment_policyId_idx" ON "Onboarding2PolicyAssignment"("policyId")`,

  `CREATE TABLE IF NOT EXISTS "Onboarding2BgvAction" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "employeeId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "bgvStatusAtAction" TEXT NOT NULL,
    "actorUserId" TEXT,
    "actorName" TEXT,
    "actorRole" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Onboarding2BgvAction_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "Onboarding2BgvAction_employeeId_idx" ON "Onboarding2BgvAction"("employeeId")`,
  // QA onboarding 5.11 — approval workflow columns for BGV Result requests.
  `ALTER TABLE "Onboarding2BgvAction" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'applied'`,
  `ALTER TABLE "Onboarding2BgvAction" ADD COLUMN IF NOT EXISTS "currentTier" INTEGER`,
  `ALTER TABLE "Onboarding2BgvAction" ADD COLUMN IF NOT EXISTS "decidedByUserId" TEXT`,
  `ALTER TABLE "Onboarding2BgvAction" ADD COLUMN IF NOT EXISTS "decidedByName" TEXT`,
  `ALTER TABLE "Onboarding2BgvAction" ADD COLUMN IF NOT EXISTS "decidedAt" TIMESTAMP(3)`,
  `ALTER TABLE "Onboarding2BgvAction" ADD COLUMN IF NOT EXISTS "decisionReason" TEXT`,
  `ALTER TABLE "Onboarding2BgvAction" ADD COLUMN IF NOT EXISTS "appliedAt" TIMESTAMP(3)`,
  `CREATE INDEX IF NOT EXISTS "Onboarding2BgvAction_status_idx" ON "Onboarding2BgvAction"("status")`,
];

const g = globalThis as unknown as { __onb2SchemaReady?: Promise<void> };

/** Ensures the Onboarding 2 tables exist in whichever DB the tenant routes to. */
export async function ensureOnboarding2Schema(db: PrismaClient): Promise<void> {
  if (!g.__onb2SchemaReady) {
    g.__onb2SchemaReady = (async () => {
      for (const sql of DDL) {
        await db.$executeRawUnsafe(sql).catch((err: unknown) => {
          console.warn('[onboarding2] schema DDL failed:', err instanceof Error ? err.message : String(err));
        });
      }
    })();
  }
  await g.__onb2SchemaReady;
}

// ─── Shared query helpers ─────────────────────────────────────────────────

/**
 * Employee directory for every Onboarding 2 screen — ALL active employees with
 * a login account (owner request: assets/policies must be visible for every
 * employee, not only the preboarding handoff set).
 */
export function onboarding2EmployeeWhere() {
  return {
    userId: { not: null },
    status: { notIn: ['terminated', 'resigned'] },
  } as const;
}

/**
 * ONBOARDING-ONLY employee scope (owner request for the Policies screen:
 * "it is showing all the employess it should show only onboarding employess").
 *
 * An employee is considered IN ONBOARDING when any of:
 *   1. They came through the Preboarding → employee handoff (preboardingCandidateId set).
 *   2. Their onboardingStatus is explicitly active (not_started / in_progress /
 *      provisional / on_hold).
 *   3. They joined within the last 90 days and onboarding has not been marked
 *      completed (new-hire onboarding window).
 *   4. They already have Onboarding 2 work in flight (assets, policy
 *      assignments, or meetings) — actively being onboarded.
 *
 * Completed-onboarding employees and tenured staff are excluded, while the
 * Assets screen keeps showing ALL employees per the owner's separate request.
 */
export const ONB2_ACTIVE_ONBOARDING_STATUSES = ['not_started', 'in_progress', 'provisional', 'on_hold'] as const;

export function onboardingWindowStart(days = 90): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

export function onboarding2ScopedEmployeeWhere() {
  return {
    userId: { not: null },
    status: { notIn: ['terminated', 'resigned'] },
    OR: [
      { preboardingCandidateId: { not: null } },
      { onboardingStatus: { in: [...ONB2_ACTIVE_ONBOARDING_STATUSES] } },
      { onboardingStatus: null, dateOfJoining: { gte: onboardingWindowStart() } },
      { onboarding2Assets: { some: {} } },
      { onboarding2PolicyAssignments: { some: {} } },
      { onboarding2Meetings: { some: {} } },
    ],
  } as const;
}

export const ONB2_EMPLOYEE_SELECT = {
  id: true,
  employeeId: true,
  firstName: true,
  lastName: true,
  email: true,
  dateOfJoining: true,
  status: true,
  onboardingStatus: true,
  credentialsStatus: true,
  userId: true,
  preboardingCandidateId: true,
  reportingManagerId: true,
  buddyEmployeeId: true,
  designation: { select: { title: true } },
  department: { select: { name: true } },
} as const;

export type Onb2EmployeeRow = {
  id: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  email: string;
  dateOfJoining: Date | null;
  status: string;
  onboardingStatus: string | null;
  credentialsStatus: string | null;
  userId: string | null;
  preboardingCandidateId: string | null;
  reportingManagerId: string | null;
  buddyEmployeeId: string | null;
  designation: { name: string } | null;
  department: { name: string } | null;
};

// ─── BGV resolution (parallel process — never blocks onboarding) ──────────

export type Onb2BgvStatus = 'pending' | 'in_progress' | 'passed' | 'failed';

/** Map a BgvRequest state-machine status to the module's four statuses. */
export function mapBgvRequestStatus(status: string | null | undefined): Onb2BgvStatus | null {
  const s = String(status || '').toLowerCase();
  if (s === 'approved_by_hr') return 'passed';
  if (s === 'rejected_by_hr') return 'failed';
  if (['assigned', 'in_progress', 'submitted_for_hr_review'].includes(s)) return 'in_progress';
  if (['awaiting_assignment'].includes(s)) return 'pending';
  return null; // cancelled / unknown → fall through
}

function mapPreboardingBgv(status: string | null | undefined): Onb2BgvStatus {
  const s = String(status || '').toLowerCase();
  if (s === 'cleared') return 'passed';
  if (s === 'failed') return 'failed';
  if (s === 'in_progress') return 'in_progress';
  return 'pending';
}

export type ResolvedBgv = {
  status: Onb2BgvStatus;
  source: 'bgv_request' | 'preboarding' | 'none';
  caseNumber: string | null;
  updatedAt: string | null;
};

/**
 * Resolve BGV for a set of employees in one round-trip:
 * latest BgvRequest by preboardingCandidateId or candidateEmail wins;
 * otherwise fall back to PreboardingCandidate.backgroundCheckStatus.
 */
export async function resolveBgvForEmployees(
  db: PrismaClient,
  employees: Onb2EmployeeRow[],
): Promise<Map<string, ResolvedBgv>> {
  type BgvRequestRow = { id: string; preboardingCandidateId: string | null; candidateEmail: string; status: string; caseNumber: string | null; updatedAt: Date | string };
  type PbRow = { id: string; backgroundCheckStatus: string };
  const result = new Map<string, ResolvedBgv>();
  const pbIds = employees.map((e) => e.preboardingCandidateId).filter(Boolean) as string[];
  const emails = Array.from(new Set(employees.map((e) => String(e.email || '').toLowerCase()).filter(Boolean)));

  const [requests, preboardings] = await Promise.all([
    pbIds.length || emails.length
      ? db.$queryRawUnsafe<BgvRequestRow[]>(
          // NOTE: both $1 and $2 must ALWAYS be referenced in the SQL — an
          // unused parameter makes Postgres fail with "could not determine
          // data type of parameter $N" (the .catch then silently swallowed
          // the error and every employee resolved to pending/none).
          `SELECT "id", "preboardingCandidateId", "candidateEmail", "status", "caseNumber", "updatedAt"
             FROM "BgvRequest"
            WHERE "preboardingCandidateId" = ANY($1::text[])
               OR LOWER("candidateEmail") = ANY($2::text[])
            ORDER BY "createdAt" DESC`,
          pbIds, emails,
        ).catch(() => [] as BgvRequestRow[])
      : Promise.resolve([] as BgvRequestRow[]),
    pbIds.length
      ? db.$queryRawUnsafe<PbRow[]>(
          `SELECT "id", "backgroundCheckStatus" FROM "PreboardingCandidate" WHERE "id" = ANY($1::text[])`,
          pbIds,
        ).catch(() => [] as PbRow[])
      : Promise.resolve([] as PbRow[]),
  ]);

  const pbStatusById = new Map<string, string>();
  for (const pb of preboardings) {
    pbStatusById.set(String(pb.id), String(pb.backgroundCheckStatus || 'pending'));
  }

  // Latest request per (preboardingCandidateId | email) — rows are newest first.
  const reqByPbId = new Map<string, BgvRequestRow>();
  const reqByEmail = new Map<string, BgvRequestRow>();
  for (const req of requests) {
    const pbKey = req.preboardingCandidateId ? String(req.preboardingCandidateId) : '';
    const emailKey = String(req.candidateEmail || '').toLowerCase();
    if (pbKey && !reqByPbId.has(pbKey)) reqByPbId.set(pbKey, req);
    if (emailKey && !reqByEmail.has(emailKey)) reqByEmail.set(emailKey, req);
  }

  for (const emp of employees) {
    const pbId = emp.preboardingCandidateId || '';
    const email = String(emp.email || '').toLowerCase();
    const req = (pbId && reqByPbId.get(pbId)) || reqByEmail.get(email) || null;
    if (req) {
      const mapped = mapBgvRequestStatus(req.status);
      if (mapped) {
        result.set(emp.id, {
          status: mapped,
          source: 'bgv_request',
          caseNumber: req.caseNumber ? String(req.caseNumber) : null,
          updatedAt: req.updatedAt ? new Date(req.updatedAt).toISOString() : null,
        });
        continue;
      }
    }
    const pbStatus = pbId ? pbStatusById.get(pbId) : undefined;
    result.set(emp.id, {
      status: mapPreboardingBgv(pbStatus),
      source: pbStatus ? 'preboarding' : 'none',
      caseNumber: null,
      updatedAt: null,
    });
  }
  return result;
}

// ─── Progress + next action ───────────────────────────────────────────────

export type Onb2ProgressInput = {
  hasManager: boolean;
  hasBuddy: boolean;
  hasMeeting: boolean;
  assetsTotal: number;
  assetsCompleted: number;
  policiesTotal: number;
  policiesAcknowledged: number;
};

const ONB2_PART_WEIGHTS = { manager: 20, buddy: 20, meeting: 20, assets: 20, policies: 20 };

export function computeOnb2Progress(input: Onb2ProgressInput) {
  const part = (done: boolean, total: number, completed: number) => {
    if (done) return ONB2_PART_WEIGHTS.manager;
    if (total <= 0) return 0;
    return Math.round((completed / total) * ONB2_PART_WEIGHTS.assets);
  };
  const parts = {
    manager: input.hasManager ? 20 : 0,
    buddy: input.hasBuddy ? 20 : 0,
    meeting: input.hasMeeting ? 20 : 0,
    assets: part(input.assetsTotal > 0 && input.assetsCompleted >= input.assetsTotal, input.assetsTotal, input.assetsCompleted),
    policies: part(input.policiesTotal > 0 && input.policiesAcknowledged >= input.policiesTotal, input.policiesTotal, input.policiesAcknowledged),
  };
  const percent = Math.min(100, Object.values(parts).reduce((a, b) => a + b, 0));
  return { percent, parts };
}

export function deriveOnb2NextAction(
  emp: { onboardingStatus: string | null },
  progressInput: Onb2ProgressInput,
  pendingAssets: number,
  awaitingPolicies: number,
): { label: string; href: string } {
  if (emp.onboardingStatus === 'on_hold') return { label: 'On hold — review in BGV Cases', href: '/onboarding-2/bgv' };
  if (!progressInput.hasManager || !progressInput.hasBuddy) return { label: 'Assign manager & buddy', href: '/onboarding-2/manager-buddy' };
  if (!progressInput.hasMeeting) return { label: 'Schedule welcome meeting', href: '/onboarding-2/manager-buddy' };
  if (pendingAssets > 0) return { label: `${pendingAssets} asset item${pendingAssets === 1 ? '' : 's'} pending`, href: '/onboarding-2/assets' };
  if (awaitingPolicies > 0) return { label: `${awaitingPolicies} polic${awaitingPolicies === 1 ? 'y' : 'ies'} awaiting acknowledgement`, href: '/onboarding-2/policies' };
  if (progressInput.assetsTotal === 0) return { label: 'Assign assets & IT', href: '/onboarding-2/assets' };
  if (progressInput.policiesTotal === 0) return { label: 'Assign policies', href: '/onboarding-2/policies' };
  return { label: 'Onboarding complete', href: '/onboarding-2' };
}

// ─── Notifications (in-app + email via the project's existing channels) ───

export function onb2EmailHtml(title: string, intro: string, rows: [string, string][]): string {
  const trs = rows
    .map(([k, v]) => `<tr><td style="padding:6px 12px;color:#64748b;font-size:12px;border-bottom:1px solid #e2e8f0">${k}</td><td style="padding:6px 12px;color:#0f172a;font-size:12px;font-weight:600;border-bottom:1px solid #e2e8f0">${v}</td></tr>`)
    .join('');
  return `<div style="font-family:Inter,system-ui,'Segoe UI',sans-serif;max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden">
    <div style="background:#11213a;padding:16px 20px"><span style="color:#ffffff;font-weight:800;font-size:16px">3boxes <span style="color:#45d3a8">HRMS</span></span></div>
    <div style="padding:20px">
      <p style="margin:0 0 6px;color:#07966f;font-size:10px;font-weight:800;letter-spacing:0.12em;text-transform:uppercase">Onboarding 2</p>
      <h2 style="margin:0 0 10px;color:#1c2a42;font-size:18px">${title}</h2>
      <p style="margin:0 0 14px;color:#64748b;font-size:13px;line-height:1.5">${intro}</p>
      <table style="width:100%;border-collapse:collapse;background:#f8fafc;border-radius:8px;overflow:hidden">${trs}</table>
      <p style="margin:16px 0 0;color:#94a3b8;font-size:11px">Sent by 3boxes HRMS · Onboarding 2 module</p>
    </div></div>`;
}
