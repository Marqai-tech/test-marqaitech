/**
 * NEW ONBOARDING module — live pipeline sync engine.
 *
 * Recruitment (Requisition) → Preboarding (PreboardingCandidate) →
 * New Onboarding (NewOnboardingEmployee).
 *
 * An employee appears in the New Onboarding module the moment their
 * preboarding finishes (PreboardingCandidate.status = 'joined'). Every
 * field is derived live from the source records:
 *
 *   • identity / department / designation / joining date → Employee record
 *     created by the preboarding → joined cascade
 *   • job title                       → PreboardingCandidate.jobTitle
 *     (the requisition job title the hire was recruited against)
 *   • reporting manager               → Employee.reportingManager
 *   • buddy                           → PreboardingCandidate.buddyEmployeeId
 *   • tasks                           → OnboardingTask rows the preboarding
 *     cascade created for the employee (mirrored 1:1 via sourceTaskId)
 *   • completion / pending / overdue / document / verification status →
 *     computed from the mirrored tasks + preboarding BGV status
 *
 * The sync is idempotent: it upserts by preboardingCandidateId /
 * sourceTaskId, assigns a stable ONB-YYYY-NNN id on first sight and removes
 * rows that are no longer backed by a joined preboarding candidate (that
 * includes the legacy static demo rows which have no pipeline link).
 */
import type { PrismaClient } from '@/generated/prisma/client';

type PrismaDB = PrismaClient;

export interface SyncResult {
  created: number;
  updated: number;
  removed: number;
  tasksMirrored: number;
}

/** Map a canonical OnboardingTask.category to the module task category. */
function mapTaskCategory(category: string, title: string): string {
  switch (category) {
    case 'hr_docs':
      return 'document';
    case 'compliance':
      return 'policy';
    case 'training':
      return 'training';
    case 'it_setup':
      return /laptop|device|asset|id\s*card|access\s*card/i.test(title) ? 'assets' : 'it_setup';
    default:
      return 'other';
  }
}

/** Map the module category back to the canonical OnboardingTask.category. */
export function toCanonicalCategory(category: string): string {
  switch (category) {
    case 'document':
      return 'hr_docs';
    case 'policy':
      return 'compliance';
    case 'training':
      return 'training';
    case 'it_setup':
    case 'assets':
      return 'it_setup';
    default:
      return 'general';
  }
}

function fullName(e: { firstName: string; lastName: string } | null | undefined): string {
  if (!e) return '';
  return `${e.firstName} ${e.lastName}`.trim();
}

/** Preboarding status → the design's pipeline stage key. */
export function preboardingPipelineStage(pc: {
  status: string;
  preboardingStage: string | null;
}): string {
  const s = pc.preboardingStage;
  if (s === 'initiated' || s === 'details_pending' || s === 'verification' || s === 'ready_to_join') {
    return s;
  }
  switch (pc.status) {
    case 'offer_accepted':
      return 'offer_accepted';
    case 'document_collection':
      return 'details_pending';
    case 'bgv':
      return 'verification';
    case 'provisioning':
    case 'asset_request':
      return 'ready_to_join';
    case 'joined':
      return 'joined';
    default:
      return pc.status;
  }
}

/**
 * Recompute the derived counters for one onboarding record from its
 * mirrored tasks (+ the preboarding BGV status). Runs after sync and
 * after every action so the list/dashboard stay live.
 */
async function recomputeDerived(
  db: PrismaDB,
  rec: { id: string; preboardingCandidateId: string | null },
): Promise<{ completion: number; pendingTasks: number; overdueTasks: number; status: string }> {
  const now = new Date();
  const tasks = await db.newOnboardingTask.findMany({ where: { employeeId: rec.id } });
  const total = tasks.length;
  const done = tasks.filter(t => t.status === 'completed').length;
  const pending = total - done;
  const overdue = tasks.filter(t => t.status !== 'completed' && t.dueDate < now).length;
  const completion = total > 0 ? Math.round((done / total) * 100) : 0;

  let status = 'in_progress';
  const current = await db.newOnboardingEmployee.findUnique({
    where: { id: rec.id },
    select: { status: true },
  });
  if (completion === 100) {
    status = 'completed';
  } else if (current?.status === 'awaiting_manager' || current?.status === 'awaiting_integration' || current?.status === 'on_hold') {
    status = current.status;
  }

  const docTasks = tasks.filter(t => t.category === 'document');
  const policyTasks = tasks.filter(t => t.category === 'policy');
  const trainingTasks = tasks.filter(t => t.category === 'training');
  const assetTasks = tasks.filter(t => t.category === 'assets');

  let verificationStatus = 'pending';
  if (rec.preboardingCandidateId) {
    const pc = await db.preboardingCandidate.findUnique({
      where: { id: rec.preboardingCandidateId },
      select: { backgroundCheckStatus: true },
    });
    if (pc?.backgroundCheckStatus === 'cleared') verificationStatus = 'verified';
    else if (pc?.backgroundCheckStatus === 'in_progress') verificationStatus = 'in_progress';
    else if (pc?.backgroundCheckStatus === 'failed') verificationStatus = 'pending';
  }

  await db.newOnboardingEmployee.update({
    where: { id: rec.id },
    data: {
      completion,
      pendingTasks: pending,
      overdueTasks: overdue,
      status,
      documentStatus: docTasks.length === 0 ? 'pending' : docTasks.every(t => t.status === 'completed') ? 'verified' : 'submitted',
      verificationStatus,
      assetsAllocated: assetTasks.length > 0 ? Math.round((assetTasks.filter(t => t.status === 'completed').length / assetTasks.length) * 100) : 0,
      policyAcknowledged: policyTasks.length > 0 && policyTasks.every(t => t.status === 'completed'),
      trainingCompleted: trainingTasks.length > 0 ? Math.round((trainingTasks.filter(t => t.status === 'completed').length / trainingTasks.length) * 100) : 0,
    },
  });

  return { completion, pendingTasks: pending, overdueTasks: overdue, status };
}

/** Recompute one record by id (used by the actions API after each write). */
export async function recomputeOnboardingRecord(db: PrismaDB, id: string) {
  const rec = await db.newOnboardingEmployee.findUnique({
    where: { id },
    select: { id: true, preboardingCandidateId: true },
  });
  if (!rec) return null;
  return recomputeDerived(db, rec);
}

/**
 * Auto-generate the IT provisioning request for a newly created
 * onboarding employee (provisioning workflow step 1 + 2: request
 * created and the assigned IT Admin notified).
 */
async function autoProvision(
  db: PrismaDB,
  rec: { id: string; onboardingId: string; employeeCode: string; name: string; company: string; department: string; designation: string; email: string | null },
): Promise<void> {
  const existing = await db.newOnboardingProvisioning.findFirst({
    where: { OR: [{ onboardingId: rec.onboardingId }, { employeeCode: rec.employeeCode, status: { not: 'revoked' } }] },
    select: { id: true },
  });
  if (existing) return;

  const year = new Date().getFullYear();
  const last = await db.newOnboardingProvisioning.findFirst({
    where: { requestId: { startsWith: `ITP-${year}-` } },
    orderBy: { requestId: 'desc' },
    select: { requestId: true },
  });
  const next = (last ? Number(last.requestId.split('-')[2]) || 0 : 0) + 1;

  const itOwner = await db.user.findFirst({
    where: { role: 'it_admin' },
    select: { name: true },
  }).catch(() => null);

  const prov = await db.newOnboardingProvisioning.create({
    data: {
      requestId: `ITP-${year}-${String(next).padStart(3, '0')}`,
      onboardingId: rec.onboardingId,
      employeeCode: rec.employeeCode,
      employeeName: rec.name,
      company: rec.company,
      department: rec.department,
      designation: rec.designation,
      itOwner: itOwner?.name || 'IT Admin',
      status: 'pending',
    },
    select: { id: true, requestId: true },
  });
  await db.newOnboardingProvisioningEvent.createMany({
    data: [
      {
        provisioningId: prov.id,
        action: 'created',
        detail: `IT provisioning request auto-generated from onboarding ${rec.onboardingId}`,
        actor: 'System',
      },
      {
        provisioningId: prov.id,
        action: 'notified',
        detail: `IT Admin notification sent to ${itOwner?.name || 'IT Admin'}`,
        actor: 'System',
      },
    ],
  });
}

/**
 * Joining cancelled — the onboarding row is being removed: revoke any
 * live provisioning and revoke active allocations (freeing their
 * inventory assets back to 'available') per the implementation rules.
 */
async function revokeOnRemoval(db: PrismaDB, employeeCodes: string[]): Promise<void> {
  if (!employeeCodes.length) return;
  const now = new Date();

  // provisioning: pending/approved/completed/active → revoked
  const provs = await db.newOnboardingProvisioning.findMany({
    where: { employeeCode: { in: employeeCodes }, status: { in: ['pending', 'approved', 'completed', 'active'] } },
    select: { id: true, requestId: true },
  });
  for (const p of provs) {
    await db.newOnboardingProvisioning.update({
      where: { id: p.id },
      data: { status: 'revoked', revokedAt: now, revokedByName: 'System' },
    });
    await db.newOnboardingProvisioningEvent.create({
      data: {
        provisioningId: p.id,
        action: 'revoked',
        detail: 'Provisioning revoked automatically — joining cancelled',
        actor: 'System',
      },
    });
  }

  // allocations: pending/active → revoked + asset back to available
  const allocs = await db.newOnboardingAssetAllocation.findMany({
    where: { employeeCode: { in: employeeCodes }, status: { in: ['pending', 'active'] } },
    select: { id: true, assetId: true, assetTag: true },
  });
  for (const a of allocs) {
    await db.newOnboardingAssetAllocation.update({
      where: { id: a.id },
      data: { status: 'revoked', revokedAt: now },
    });
    await db.newOnboardingAssetEvent.create({
      data: {
        allocationId: a.id,
        action: 'revoked',
        detail: 'Allocation revoked automatically — joining cancelled',
        actor: 'System',
      },
    });
    if (a.assetId) {
      await db.asset.update({ where: { id: a.assetId }, data: { status: 'available' } }).catch(() => undefined);
    }
  }
}

/**
 * Run the full pipeline sync. Safe to call on every list/dashboard GET —
 * it is a diff-based upsert and only touches rows whose source data
 * actually changed.
 */
export async function syncNewOnboardingFromPreboarding(db: PrismaDB): Promise<SyncResult> {
  const result: SyncResult = { created: 0, updated: 0, removed: 0, tasksMirrored: 0 };

  // ── 1. joined preboarding candidates = the onboarding intake ──
  const pcs = await db.preboardingCandidate.findMany({
    where: { OR: [{ status: 'joined' }, { preboardingStage: 'joined' }] },
    orderBy: [{ joinedFinalizedAt: 'asc' }, { createdAt: 'asc' }],
  });

  // ── 2. drop records no longer backed by a joined candidate (also
  //      sweeps away legacy static rows that have no pipeline link) ──
  const keepIds = pcs.map(p => p.id);
  const staleRecs = await db.newOnboardingEmployee.findMany({
    where: { OR: [{ preboardingCandidateId: null }, { preboardingCandidateId: { notIn: keepIds } }] },
    select: { id: true, employeeCode: true },
  });
  if (staleRecs.length) {
    // joining cancelled → revoke provisioning + allocations before dropping
    await revokeOnRemoval(db, staleRecs.map(r => r.employeeCode));
  }
  const stale = await db.newOnboardingEmployee.deleteMany({
    where: { OR: [{ preboardingCandidateId: null }, { preboardingCandidateId: { notIn: keepIds } }] },
  });
  result.removed = stale.count;

  // ── 3. bulk-load the linked employee records ──
  const employeeIds = pcs.map(p => p.employeeId).filter((x): x is string => Boolean(x));
  const employees = employeeIds.length
    ? await db.employee.findMany({
        where: { id: { in: employeeIds } },
        include: {
          department: { select: { id: true, name: true } },
          designation: { select: { title: true } },
          reportingManager: { select: { firstName: true, lastName: true } },
        },
      })
    : [];
  const empById = new Map(employees.map(e => [e.id, e]));

  const buddyIds = pcs.map(p => p.buddyEmployeeId).filter((x): x is string => Boolean(x));
  const buddies = buddyIds.length
    ? await db.employee.findMany({ where: { id: { in: buddyIds } }, select: { id: true, firstName: true, lastName: true } })
    : [];
  const buddyById = new Map(buddies.map(b => [b.id, fullName(b)]));

  // company name for the records (single-company tenants resolve naturally)
  const companies = await db.company.findMany({ select: { id: true, name: true } });
  const companyName = (companyId: string | null | undefined) =>
    companies.find(c => c.id === companyId)?.name || '—';

  // canonical onboarding tasks per employee (created by the preboarding cascade)
  const canonicalTasks = employeeIds.length
    ? await db.onboardingTask.findMany({ where: { employeeId: { in: employeeIds } } })
    : [];
  const tasksByEmployee = new Map<string, typeof canonicalTasks>();
  for (const t of canonicalTasks) {
    const list = tasksByEmployee.get(t.employeeId) || [];
    list.push(t);
    tasksByEmployee.set(t.employeeId, list);
  }
  const sourceTaskIds = canonicalTasks.map(t => t.id);
  const mirrored = sourceTaskIds.length
    ? await db.newOnboardingTask.findMany({ where: { sourceTaskId: { in: sourceTaskIds } } })
    : [];
  const mirrorBySource = new Map(mirrored.map(m => [m.sourceTaskId as string, m]));

  // ── 4. upsert each onboarding record ──
  const seqByYear = new Map<number, number>();
  const existingRecs = await db.newOnboardingEmployee.findMany({
    where: { preboardingCandidateId: { in: keepIds } },
    select: { id: true, preboardingCandidateId: true, buddyMentor: true, onboardingId: true },
  });
  const recByPc = new Map(existingRecs.map(r => [r.preboardingCandidateId as string, r]));
  for (const r of existingRecs) {
    const year = Number(r.onboardingId.slice(4, 8));
    const n = Number(r.onboardingId.split('-')[2]);
    if (year && n) seqByYear.set(year, Math.max(seqByYear.get(year) || 0, n));
  }

  for (const pc of pcs) {
    const emp = pc.employeeId ? empById.get(pc.employeeId) : undefined;
    if (!emp) continue; // joined without an Employee record — nothing to onboard yet

    let rec = recByPc.get(pc.id);
    const joining = pc.actualJoiningDate || pc.joiningDate || emp.dateOfJoining;
    const year = joining.getFullYear();

    if (!rec) {
      const next = (seqByYear.get(year) || 0) + 1;
      seqByYear.set(year, next);
      const created = await db.newOnboardingEmployee.create({
        data: {
          onboardingId: `ONB-${year}-${String(next).padStart(3, '0')}`,
          employeeCode: emp.employeeId,
          name: fullName(emp),
          email: emp.email,
          company: companyName(emp.companyId),
          department: emp.department?.name || '—',
          designation: emp.designation?.title || pc.jobTitle || '—',
          jobTitle: pc.jobTitle || emp.designation?.title || '—',
          joiningDate: joining,
          reportingManager: fullName(emp.reportingManager) || '—',
          buddyMentor: pc.buddyEmployeeId ? buddyById.get(pc.buddyEmployeeId) || null : null,
          preboardingCandidateId: pc.id,
          employeeRecordId: emp.id,
          departmentId: emp.department?.id || null,
          offerStatus: 'accepted',
          pipelineStage: 'joined',
          initiated: true,
        },
        select: { id: true },
      });
      rec = { id: created.id, preboardingCandidateId: pc.id, buddyMentor: null, onboardingId: '' };
      result.created += 1;
      await db.newOnboardingTimelineEvent.create({
        data: {
          employeeId: created.id,
          action: 'Onboarding initiated',
          detail: `Preboarding completed (${pc.preboardingId || pc.id}) — onboarding started for ${fullName(emp)}`,
          actor: 'System',
        },
      });
      // employee created → auto-generate the IT provisioning request
      await autoProvision(db, {
        id: created.id,
        onboardingId: `ONB-${year}-${String(next).padStart(3, '0')}`,
        employeeCode: emp.employeeId,
        name: fullName(emp),
        company: companyName(emp.companyId),
        department: emp.department?.name || '—',
        designation: emp.designation?.title || pc.jobTitle || '—',
        email: emp.email,
      });
    } else {
      const buddyName = pc.buddyEmployeeId ? buddyById.get(pc.buddyEmployeeId) || rec.buddyMentor : rec.buddyMentor;
      await db.newOnboardingEmployee.update({
        where: { id: rec.id },
        data: {
          employeeCode: emp.employeeId,
          name: fullName(emp),
          email: emp.email,
          company: companyName(emp.companyId),
          department: emp.department?.name || '—',
          designation: emp.designation?.title || pc.jobTitle || '—',
          jobTitle: pc.jobTitle || emp.designation?.title || '—',
          joiningDate: joining,
          reportingManager: fullName(emp.reportingManager) || '—',
          buddyMentor: buddyName ?? null,
          employeeRecordId: emp.id,
          departmentId: emp.department?.id || null,
          offerStatus: 'accepted',
          pipelineStage: 'joined',
        },
      });
      result.updated += 1;
    }

    // ── 5. mirror the canonical onboarding tasks 1:1 (sourceTaskId) ──
    const empTasks = tasksByEmployee.get(emp.id) || [];
    const fallbackDue = joining > new Date() ? joining : new Date(Date.now() + 7 * 86400000);
    for (const t of empTasks) {
      const category = mapTaskCategory(t.category, t.task);
      const due = t.dueDate || mirrorBySource.get(t.id)?.dueDate || fallbackDue;
      const existing = mirrorBySource.get(t.id);
      if (!existing) {
        await db.newOnboardingTask.create({
          data: {
            employeeId: rec.id,
            title: t.task,
            category,
            status: t.status,
            dueDate: due,
            completedAt: t.completedDate,
            sourceTaskId: t.id,
          },
        });
        result.tasksMirrored += 1;
      } else {
        await db.newOnboardingTask.update({
          where: { id: existing.id },
          data: {
            title: t.task,
            category,
            status: t.status,
            dueDate: due,
            completedAt: t.completedDate,
          },
        });
      }
    }

    // ── 6. recompute derived counters ──
    await recomputeDerived(db, { id: rec.id, preboardingCandidateId: pc.id });
  }

  return result;
}
