/**
 * /api/genspark-onboarding/list-actions — Onboarding List action wiring.
 *
 * Every per-row action on the Onboarding List screen (the genspark module's
 * table) lands here and writes to the REAL HRMS tables, so changes survive a
 * reload (the state endpoint re-reads them on next mount):
 *
 *   GET  /  → picker pool: active employees (id, name, dept, title, isManager)
 *            for the Assign Manager / Buddy modal.
 *
 *   POST    { action, ... }:
 *     add-task       → OnboardingTask.create (+ employee notification)
 *     task-status    → OnboardingTask.status (start / submit / approve /
 *                      return / skip / reopen) + completedDate / submittedAt /
 *                      evidenceNote stamps (Task Management workflow)
 *     task-update    → OnboardingTask edit (title, category, owner role,
 *                      due date, notes) from the Edit-task modal
 *     task-comment   → AuditLog comment on a task (replayed as Activity Log)
 *     hr-review      → Employee.onboardingStatus = 'hr_review' (Submit for
 *                      HR completion review)
 *     hr-close       → approve → onboardingStatus='completed' + open tasks
 *                      closed; return → back to 'in_progress' with reason
 *     remind         → lastRemindedAt on open tasks + in-app notification to
 *                      the joiner & their manager + best-effort reminder email
 *     set-status     → Employee.onboardingStatus (on_hold | in_progress |
 *                      cancelled); cancelled also waives open tasks and
 *                      releases allocated assets back to inventory
 *     extend-target  → shifts every OPEN task's due date so the furthest
 *                      due date becomes the new target (delta days)
 *     assign-team    → Employee.reportingManagerId + buddyEmployeeId (+ the
 *                      PreboardingCandidate link + open buddy_setup tasks),
 *                      notifies both people
 *
 * Every action also writes a structured AuditLog row (targetEmployeeId set)
 * which the state endpoint replays as the onboarding Activity Log history
 * and the On-Hold / Withdrawn reason.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';
import { createNotification } from '@/lib/notifications';
import { sendEmail } from '@/lib/email';

export const dynamic = 'force-dynamic';

const DAY = 86400000;
const iso = (d: unknown) => {
  if (!d) return '';
  const dt = d instanceof Date ? d : new Date(String(d));
  return isNaN(dt.getTime()) ? '' : dt.toISOString().slice(0, 10);
};

/** Genspark category label → OnboardingTask.category (inverse of state catOf). */
const CAT_MAP: Record<string, string> = {
  'General': 'general',
  'Documents': 'hr_docs',
  'BGV': 'bgv',
  'IT & Assets': 'it_setup',
  'Payroll': 'payroll_setup',
  'Policy': 'compliance',
  'Training': 'training',
  'Manager & Buddy': 'buddy_setup',
  'Review': 'follow_up',
};

/** Genspark owner label → OnboardingTask.ownerRole. */
const OWNER_MAP: Record<string, string> = {
  'HR': 'hr',
  'IT': 'it',
  'Payroll': 'finance',
  'Reporting Manager': 'manager',
  'Buddy': 'buddy',
  'New Joiner': 'employee',
  'Facilities': 'hr',
  'Trainer': 'trainer',
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

/* ─────────────────────────── GET: picker pool ─────────────────────────── */
export async function GET(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const rows = (await db.$queryRawUnsafe(
      `SELECT e."id", e."employeeId", e."firstName", e."lastName", e."email",
              d."name" AS dept, dg."title" AS title,
              (SELECT COUNT(*)::int FROM "Employee" r WHERE r."reportingManagerId" = e."id") AS reports
         FROM "Employee" e
         LEFT JOIN "Department" d ON d."id" = e."departmentId"
         LEFT JOIN "Designation" dg ON dg."id" = e."designationId"
        WHERE e."status" = 'active'
        ORDER BY e."firstName", e."lastName" LIMIT 500`,
    ).catch(() => [])) as Array<{ id: string; employeeId: string; firstName: string; lastName: string; email: string; dept: string | null; title: string | null; reports: number }>;

    return Response.json({
      employees: rows.map(r => ({
        id: r.id,
        employeeId: r.employeeId,
        name: [r.firstName, r.lastName].filter(Boolean).join(' ').trim(),
        email: r.email || '',
        dept: r.dept || '',
        title: r.title || '',
        isManager: Number(r.reports || 0) > 0,
      })),
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-list-actions GET]', err);
    return goErr('Failed to load employee pool', 500);
  }
}

/* ─────────────────────────── POST: actions ─────────────────────────── */
export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db, userId } = scope;

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || '');

    /* Caller identity (name for audit + tenant for notifications). */
    const meRows = (await db.$queryRawUnsafe(
      `SELECT u."name", u."tenantId", (e."firstName" || ' ' || e."lastName") AS empname
         FROM "User" u LEFT JOIN "Employee" e ON e."userId" = u."id"
        WHERE u."id" = $1 LIMIT 1`,
      userId,
    ).catch(() => [])) as Array<{ name: string | null; tenantId: string | null; empname: string | null }>;
    const who = (meRows[0]?.empname || meRows[0]?.name || 'HR Admin').trim();
    const tenantId = meRows[0]?.tenantId || null;

    /* Shared: load the onboarding employee (Employee row). */
    const employeeDbId = String(body.employeeDbId || '');
    if (!employeeDbId) return goErr('employeeDbId is required');
    const loadEmp = async () => {
      const rows = (await db.$queryRawUnsafe(
        `SELECT e."id", e."employeeId", e."firstName", e."lastName", e."email", e."userId",
                e."dateOfJoining", e."onboardingStatus", e."preboardingCandidateId",
                d."name" AS dept, dg."title" AS title,
                (m."firstName" || ' ' || m."lastName") AS manager, m."userId" AS managerUserId
           FROM "Employee" e
           LEFT JOIN "Department" d ON d."id" = e."departmentId"
           LEFT JOIN "Designation" dg ON dg."id" = e."designationId"
           LEFT JOIN "Employee" m ON m."id" = e."reportingManagerId"
          WHERE e."id" = $1 LIMIT 1`,
        employeeDbId,
      ).catch(() => [])) as Array<{
        id: string; employeeId: string; firstName: string; lastName: string; email: string;
        userId: string | null; dateOfJoining: Date | null; onboardingStatus: string | null;
        preboardingCandidateId: string | null; dept: string | null; title: string | null;
        manager: string | null; managerUserId: string | null;
      }>;
      if (!rows[0]) return null;
      const r = rows[0];
      return {
        ...r,
        name: [r.firstName, r.lastName].filter(Boolean).join(' ').trim(),
        doj: iso(r.dateOfJoining),
      };
    };

    /* Shared: structured audit row — replayed by /state as Activity Log. */
    const audit = async (act: string, details: Record<string, unknown>) => {
      try {
        await db.auditLog.create({
          data: {
            userId,
            action: act,
            module: 'onboarding',
            targetEmployeeId: employeeDbId,
            details: JSON.stringify({ by: who, at: new Date().toISOString(), ...details }),
          },
        });
      } catch { /* best-effort */ }
    };
    const notifyUser = async (uid: string | null, title: string, message: string, link = '/onboarding/my', type = 'info') => {
      if (!uid || !tenantId) return;
      try {
        await createNotification({ tenantId, userId: uid, title, message, type, category: 'onboarding', link });
      } catch { /* best-effort */ }
      /* ── Internal inbox mirror (BUG-REC-008 pattern) ──
         Serverless runtimes cannot open raw SMTP connections, so outbound
         onboarding mail would silently vanish. Mirror every onboarding
         notification into the recipient's Collaboration → Email inbox
         (EmailMessage row) — the notification is DB-evidenced and visible
         inside the HRMS on ANY provider status. */
      try {
        const emp = (await db.$queryRawUnsafe(
          `SELECT e."id", e."companyId", e."email", u."email" AS "userEmail"
             FROM "User" u LEFT JOIN "Employee" e ON e."userId" = u."id"
            WHERE u."id" = $1 LIMIT 1`,
          uid,
        ).catch(() => [])) as Array<{ id: string | null; companyId: string | null; email: string | null; userEmail: string | null }>;
        const row = emp[0];
        const toAddr = row?.userEmail || row?.email;
        if (row && toAddr) {
          await (db as any).emailMessage.create({
            data: {
              subject: `[Onboarding] ${title}`,
              body: message,
              fromAddress: 'notifications@3boxeshrms.com',
              fromName: '3Boxes HRMS — Onboarding',
              toAddresses: JSON.stringify([toAddr]),
              folder: 'inbox',
              isRead: false,
              labels: JSON.stringify(['Notification', 'onboarding']),
              toEmployeeId: row.id || null,
              companyId: row.companyId || null,
              createdByFlow: 'notification',
            },
          });
        }
      } catch { /* best-effort — the in-app notification already exists */ }
    };

    /* ── 1. ADD TASK ────────────────────────────────────────────────── */
    if (action === 'add-task') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const title = String(body.title || '').trim();
      const dueDate = String(body.dueDate || '');
      if (!title) return goErr('Task title is required');
      const cat = CAT_MAP[String(body.category || 'General')] || 'general';
      const ownerRole = OWNER_MAP[String(body.owner || 'HR')] || 'hr';
      if (!dueDate || isNaN(new Date(dueDate).getTime())) return goErr('A valid dueDate is required');

      const task = await db.onboardingTask.create({
        data: {
          employeeId: emp.id,
          task: title,
          category: cat,
          status: 'pending',
          dueDate: new Date(dueDate),
          assignedBy: who,
          notes: body.notes ? String(body.notes) : null,
          priority: ['low', 'medium', 'high'].includes(String(body.priority)) ? String(body.priority) : 'medium',
          ownerRole,
        },
      });
      await notifyUser(
        emp.userId,
        'New onboarding task assigned',
        `"${title}" has been added to your onboarding checklist${dueDate ? ` — due ${dueDate}` : ''}.`,
      );
      await audit('ONBOARDING_TASK_ADDED', { employeeId: emp.employeeId, name: emp.name, taskId: task.id, title, category: cat, owner: String(body.owner || 'HR'), assignee: String(body.assignee || ''), due: dueDate });
      return Response.json({ ok: true, taskId: task.id }, { headers: GO_CORS });
    }

    /* ── 2. SEND REMINDER ──────────────────────────────────────────── */
    if (action === 'remind') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const open = (await db.$queryRawUnsafe(
        `SELECT t."id", t."task", t."dueDate" FROM "OnboardingTask" t
          WHERE t."employeeId" = $1 AND t."status" NOT IN ('completed','waived','skipped')
          ORDER BY t."dueDate" ASC NULLS LAST LIMIT 20`,
        emp.id,
      ).catch(() => [])) as Array<{ id: string; task: string; dueDate: Date | null }>;

      if (open.length) {
        await db.$executeRawUnsafe(
          `UPDATE "OnboardingTask" SET "lastRemindedAt" = NOW(), "updatedAt" = NOW()
            WHERE "employeeId" = $1 AND "status" NOT IN ('completed','waived','skipped')`,
          emp.id,
        ).catch(() => 0);
      }

      const listTxt = open.slice(0, 8).map(t => `• ${t.task}${t.dueDate ? ` (due ${iso(t.dueDate)})` : ''}`).join('<br/>');
      const summary = open.length
        ? `${open.length} pending item${open.length > 1 ? 's' : ''}`
        : 'your onboarding checklist';

      await notifyUser(emp.userId, 'Onboarding reminder', `This is a friendly reminder to complete ${summary}.`, undefined, 'warning');
      await notifyUser(emp.managerUserId, `Reminder sent to ${emp.name}`, `An onboarding reminder was sent to ${emp.name} for ${summary}.`, '/genspark-onboarding?tab=list');

      /* Best-effort email (Resend first, env SMTP fallback — see lib/email). */
      let emailSent = false;
      if (emp.email) {
        try {
          const res = await sendEmail({
            to: emp.email,
            subject: `Reminder: complete your onboarding (${emp.name || 'onboarding'})`,
            html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1e293b">
<p>Hi ${emp.name || 'there'},</p>
<p>This is a friendly reminder to complete your pending onboarding items:</p>
${open.length ? `<p>${listTxt}</p>` : '<p>Your onboarding checklist is waiting for you in the HRMS portal.</p>'}
<p>Please log in to the HRMS portal to review and submit them.</p>
<p style="color:#64748b;font-size:12px">— 3 Boxes HRMS (Onboarding)</p></div>`,
          });
          emailSent = Boolean(res?.success);
        } catch { /* email is best-effort */ }
      }

      await audit('ONBOARDING_REMINDER_SENT', { employeeId: emp.employeeId, name: emp.name, count: open.length, emailSent });
      return Response.json({ ok: true, tasks: open.length, emailSent }, { headers: GO_CORS });
    }

    /* ── 3. SET STATUS (On Hold / Resume / Withdraw) ───────────────── */
    if (action === 'set-status') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const status = String(body.status || '');
      const reason = String(body.reason || '').trim();
      if (!['on_hold', 'in_progress', 'cancelled'].includes(status)) {
        return goErr('status must be on_hold | in_progress | cancelled');
      }
      if ((status === 'on_hold' || status === 'cancelled') && !reason) {
        return goErr('A reason is required to hold or withdraw an onboarding');
      }

      await db.$executeRawUnsafe(
        `UPDATE "Employee" SET "onboardingStatus" = $2, "updatedAt" = NOW() WHERE "id" = $1`,
        emp.id, status,
      );

      let waived = 0;
      let assetsReleased = 0;
      if (status === 'cancelled') {
        /* Joiner backed out — open tasks are waived so they stop counting as
           pending, and allocated assets return to inventory. */
        waived = await db.$executeRawUnsafe(
          `UPDATE "OnboardingTask"
              SET "status" = 'waived', "waivedReason" = $2, "waivedByName" = $3, "waivedAt" = NOW(), "updatedAt" = NOW()
            WHERE "employeeId" = $1 AND "status" NOT IN ('completed','waived','skipped')`,
          emp.id, `Onboarding withdrawn — ${reason}`, who,
        ).catch(() => 0);
        assetsReleased = await db.$executeRawUnsafe(
          `UPDATE "Asset" SET "status" = 'available', "updatedAt" = NOW()
            WHERE "id" IN (SELECT "assetId" FROM "AssetAssignment" WHERE "employeeId" = $1 AND "returnDate" IS NULL)`,
          emp.id,
        ).catch(() => 0);
        await db.$executeRawUnsafe(
          `UPDATE "AssetAssignment" SET "returnDate" = NOW(), "updatedAt" = NOW()
            WHERE "employeeId" = $1 AND "returnDate" IS NULL`,
          emp.id,
        ).catch(() => 0);
      }

      await audit('ONBOARDING_STATUS_SET', {
        employeeId: emp.employeeId, name: emp.name, status, reason,
        waived: Number(waived), assetsReleased: Number(assetsReleased),
      });
      return Response.json({
        ok: true, status,
        waived: Number(waived), assetsReleased: Number(assetsReleased),
      }, { headers: GO_CORS });
    }

    /* ── 3b. APPROVE / REJECT START (Pending Start Approval tab) ───── */
    if (action === 'approve-start' || action === 'reject-start') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const reason = String(body.reason || '').trim();

      if (action === 'approve-start') {
        /* Approval moves the joiner from pending_approval to in_progress —
           exactly the transition the wizard promised ("invites go out after
           approval"). Persists across reloads / devices via /state. */
        await db.$executeRawUnsafe(
          `UPDATE "Employee" SET "onboardingStatus" = 'in_progress', "updatedAt" = NOW() WHERE "id" = $1`,
          emp.id,
        );
        await audit('ONBOARDING_START_APPROVED', { employeeId: emp.employeeId, name: emp.name });
        await notifyUser(
          emp.userId,
          `Your onboarding has started — ${emp.name}`,
          'Onboarding start approved. Welcome email & joiner portal invite are on their way.',
          '/onboarding/my',
        );
        return Response.json({ ok: true, status: 'in_progress' }, { headers: GO_CORS });
      }

      /* reject-start — the request goes back to the recruiter: the joiner's
         employee record is reverted to cancelled, open tasks are waived and
         the preboarding candidate returns to the Ready-to-Onboard queue. */
      await db.$executeRawUnsafe(
        `UPDATE "Employee" SET "onboardingStatus" = 'rejected', "updatedAt" = NOW() WHERE "id" = $1`,
        emp.id,
      );
      const waived = await db.$executeRawUnsafe(
        `UPDATE "OnboardingTask"
            SET "status" = 'waived', "waivedReason" = $2, "waivedByName" = $3, "waivedAt" = NOW(), "updatedAt" = NOW()
          WHERE "employeeId" = $1 AND "status" NOT IN ('completed','waived','skipped')`,
        emp.id, `Onboarding start rejected — ${reason || 'no reason given'}`, who,
      ).catch(() => 0);
      if (emp.preboardingCandidateId) {
        await db.$executeRawUnsafe(
          `UPDATE "PreboardingCandidate" SET "employeeId" = NULL, "status" = 'offer_accepted', "updatedAt" = NOW() WHERE "id" = $1`,
          emp.preboardingCandidateId,
        ).catch(() => 0);
      }
      await audit('ONBOARDING_STATUS_SET', { employeeId: emp.employeeId, name: emp.name, status: 'rejected', reason, waived: Number(waived) });
      return Response.json({ ok: true, status: 'rejected', waived: Number(waived) }, { headers: GO_CORS });
    }

    /* ── 4. EXTEND TARGET DATE ─────────────────────────────────────── */
    if (action === 'extend-target') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const newTarget = String(body.newTarget || '');
      const reason = String(body.reason || '').trim();
      if (!reason) return goErr('A reason is required to extend the target date');
      const nt = new Date(newTarget);
      if (!newTarget || isNaN(nt.getTime())) return goErr('newTarget must be a valid date');

      /* Current effective target = furthest OPEN due date, or DOJ + 90 days. */
      const openRows = (await db.$queryRawUnsafe(
        `SELECT "dueDate" FROM "OnboardingTask"
          WHERE "employeeId" = $1 AND "status" NOT IN ('completed','waived','skipped') AND "dueDate" IS NOT NULL
          ORDER BY "dueDate" DESC LIMIT 1`,
        emp.id,
      ).catch(() => [])) as Array<{ dueDate: Date | null }>;
      const dojDate = emp.doj ? new Date(emp.doj) : new Date();
      const baseline = new Date(dojDate.getTime() + 90 * DAY);
      const maxDue = openRows[0]?.dueDate ? new Date(openRows[0].dueDate) : null;
      const current = maxDue && maxDue > baseline ? maxDue : baseline;
      if (nt.getTime() <= current.getTime()) {
        return goErr(`New target must be after the current target ${iso(current)}`);
      }
      /* Shift from the FURTHEST OPEN DUE DATE (not the DOJ+90 baseline) so the
         furthest task lands exactly on the new target after the move. When no
         open task carries a due date there is nothing to rebase — fall back to
         the baseline delta (moved will be 0 anyway). */
      const shiftBase = maxDue ? maxDue.getTime() : baseline.getTime();
      const deltaDays = Math.round((nt.getTime() - shiftBase) / DAY);

      const moved = await db.$executeRawUnsafe(
        `UPDATE "OnboardingTask"
            SET "dueDate" = "dueDate" + ($2 || ' days')::interval, "updatedAt" = NOW()
          WHERE "employeeId" = $1 AND "status" NOT IN ('completed','waived','skipped') AND "dueDate" IS NOT NULL`,
        emp.id, String(deltaDays),
      ).catch(() => 0);

      await audit('ONBOARDING_TARGET_EXTENDED', {
        employeeId: emp.employeeId, name: emp.name,
        from: iso(current), to: iso(nt), reason, moved: Number(moved),
      });
      return Response.json({ ok: true, from: iso(current), to: iso(nt), deltaDays, moved: Number(moved) }, { headers: GO_CORS });
    }

    /* ── 5. ASSIGN MANAGER / BUDDY ──────────────────────────────────── */
    if (action === 'assign-team') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const managerDbId = String(body.managerDbId || '');
      const buddyDbId = String(body.buddyDbId || '');
      const note = String(body.note || '').trim();
      if (!managerDbId && !buddyDbId) return goErr('managerDbId or buddyDbId is required');
      if (managerDbId === emp.id || buddyDbId === emp.id) {
        return goErr('An employee cannot be their own manager or buddy');
      }

      const nameOf = async (pid: string) => {
        const rows = (await db.$queryRawUnsafe(
          `SELECT ("firstName" || ' ' || "lastName") AS name, "userId" FROM "Employee" WHERE "id" = $1 LIMIT 1`,
          pid,
        ).catch(() => [])) as Array<{ name: string | null; userId: string | null }>;
        return rows[0] ? { name: (rows[0].name || '').trim(), userId: rows[0].userId } : null;
      };

      const changes: string[] = [];
      if (managerDbId) {
        const m = await nameOf(managerDbId);
        if (!m) return goErr('Manager employee not found', 404);
        await db.$executeRawUnsafe(
          `UPDATE "Employee" SET "reportingManagerId" = $2, "updatedAt" = NOW() WHERE "id" = $1`,
          emp.id, managerDbId,
        );
        changes.push(`manager → ${m.name}`);
        await notifyUser(m.userId, `You are the reporting manager for ${emp.name}`,
          `${emp.name}${emp.title ? ` (${emp.title})` : ''} now reports to you${emp.doj ? ` — joins ${emp.doj}` : ''}.${note ? ` ${note}` : ''}`.trim(),
          '/genspark-onboarding?tab=list');
      }
      if (buddyDbId) {
        const b = await nameOf(buddyDbId);
        if (!b) return goErr('Buddy employee not found', 404);
        await db.$executeRawUnsafe(
          `UPDATE "Employee" SET "buddyEmployeeId" = $2, "updatedAt" = NOW() WHERE "id" = $1`,
          emp.id, buddyDbId,
        );
        if (emp.preboardingCandidateId) {
          await db.$executeRawUnsafe(
            `UPDATE "PreboardingCandidate" SET "buddyEmployeeId" = $2, "updatedAt" = NOW() WHERE "id" = $1`,
            emp.preboardingCandidateId, buddyDbId,
          ).catch(() => 0);
        }
        await db.$executeRawUnsafe(
          `UPDATE "OnboardingTask" SET "buddyEmployeeId" = $2, "updatedAt" = NOW()
            WHERE "employeeId" = $1 AND "category" = 'buddy_setup' AND "status" NOT IN ('completed','waived','skipped')`,
          emp.id, buddyDbId,
        ).catch(() => 0);
        changes.push(`buddy → ${b.name}`);
        await notifyUser(b.userId, `You are the onboarding buddy for ${emp.name}`,
          `${emp.name}${emp.dept ? ` (${emp.dept})` : ''} joins${emp.doj ? ` on ${emp.doj}` : ''} — you are their onboarding buddy.${note ? ` ${note}` : ''}`.trim(),
          '/genspark-onboarding?tab=list');
      }

      await audit('ONBOARDING_TEAM_ASSIGNED', {
        employeeId: emp.employeeId, name: emp.name, changes: changes.join(', '), note,
      });
      return Response.json({ ok: true, message: changes.join(', ') || 'no change' }, { headers: GO_CORS });
    }

    /* ── 6. TASK STATUS (Start / Submit / Approve / Return / Skip / Reopen) ──
       The Task Management board's workflow buttons land here so every
       transition survives a reload and stays consistent for every role.
       status: pending | in_progress | submitted | completed | skipped.
       completed stamps completedDate; submitted stamps submittedAt and keeps
       the submit note as evidenceNote. */
    if (action === 'task-status') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const taskId = String(body.taskId || '');
      const status = String(body.status || '');
      const note = String(body.note || '').trim();
      if (!taskId) return goErr('taskId is required');
      if (!['pending', 'in_progress', 'submitted', 'completed', 'skipped'].includes(status)) {
        return goErr('status must be pending | in_progress | submitted | completed | skipped');
      }
      const rows = (await db.$queryRawUnsafe(
        `SELECT "task" FROM "OnboardingTask" WHERE "id" = $1 AND "employeeId" = $2 LIMIT 1`,
        taskId, emp.id,
      ).catch(() => [])) as Array<{ task: string }>;
      if (!rows[0]) return goErr('Task not found for this employee', 404);
      const upd = await db.$executeRawUnsafe(
        `UPDATE "OnboardingTask" SET
           "status" = $2,
           "completedDate" = CASE WHEN $2 = 'completed' THEN COALESCE("completedDate", NOW()) ELSE "completedDate" END,
           "submittedAt" = CASE WHEN $2 = 'submitted' THEN NOW() ELSE "submittedAt" END,
           "evidenceNote" = CASE WHEN $3 <> '' THEN $3 ELSE "evidenceNote" END,
           "updatedAt" = NOW()
         WHERE "id" = $1 AND "employeeId" = $4`,
        taskId, status, note, emp.id,
      ).catch(() => 0);
      if (!upd) return goErr('Task status update failed', 500);
      await audit('ONBOARDING_TASK_STATUS', { taskId, title: rows[0].task, status, note: note || undefined });
      return Response.json({ ok: true, status }, { headers: GO_CORS });
    }

    /* ── 7. TASK UPDATE (Edit-task modal) ───────────────────────────── */
    if (action === 'task-update') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const taskId = String(body.taskId || '');
      if (!taskId) return goErr('taskId is required');
      const sets: string[] = [];
      const vals: unknown[] = [];
      const push = (col: string, v: unknown) => { vals.push(v); sets.push(`"${col}" = $${vals.length}`); };
      if (body.title !== undefined && String(body.title).trim()) push('task', String(body.title).trim());
      if (body.category !== undefined && CAT_MAP[String(body.category)]) push('category', CAT_MAP[String(body.category)]);
      if (body.owner !== undefined && OWNER_MAP[String(body.owner)]) push('ownerRole', OWNER_MAP[String(body.owner)]);
      if (body.dueDate !== undefined && String(body.dueDate)) {
        const d = new Date(String(body.dueDate));
        if (!isNaN(d.getTime())) push('dueDate', d);
      }
      if (body.notes !== undefined) push('notes', String(body.notes || ''));
      if (!sets.length) return goErr('Nothing to update');
      vals.push(taskId, emp.id);
      const upd = await db.$executeRawUnsafe(
        `UPDATE "OnboardingTask" SET ${sets.join(', ')}, "updatedAt" = NOW()
          WHERE "id" = $${vals.length - 1} AND "employeeId" = $${vals.length}`,
        ...vals,
      ).catch(() => 0);
      if (!upd) return goErr('Task not found for this employee', 404);
      await audit('ONBOARDING_TASK_UPDATED', { taskId, changes: sets.map(s => s.split(' = ')[0]).join(', ') });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    /* ── 8. TASK COMMENT ─────────────────────────────────────────────
       Persists the comment ON the task row (comments JSONB: [{by, ts, text}])
       so the thread survives reloads / re-hydration — plus the audit row the
       Activity Log replays. */
    if (action === 'task-comment') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const taskId = String(body.taskId || '');
      const comment = String(body.comment || '').trim();
      if (!taskId) return goErr('taskId is required');
      if (!comment) return goErr('comment is required');
      await db.$queryRawUnsafe(
        `ALTER TABLE "OnboardingTask" ADD COLUMN IF NOT EXISTS "comments" JSONB`,
      ).catch(() => null);
      const appended = JSON.stringify([{ by: who, ts: new Date().toISOString(), text: comment }]);
      const upd = await db.$executeRawUnsafe(
        `UPDATE "OnboardingTask"
            SET "comments" = COALESCE("comments", '[]'::jsonb) || $2::jsonb,
                "updatedAt" = NOW()
          WHERE "id" = $1`,
        taskId, appended,
      ).catch(() => 0);
      await audit('ONBOARDING_TASK_COMMENT', { taskId, comment, persisted: Number(upd) > 0 });
      return Response.json({ ok: true, persisted: Number(upd) > 0 }, { headers: GO_CORS });
    }

    /* ── 8b. FOLLOW-UP REVIEW: SCHEDULE ────────────────────────────────
       Persists an HR-scheduled 30/60/90-day follow-up review as the SAME
       OnboardingTask row the state endpoint hydrates reviews from
       (task title "<N>-day review", category follow_up). The meeting
       details (date/time/mode/platform/link/notes) ride in the notes
       JSONB so the Reviews tab restores them after reload. Reuses the
       open review task when one already exists (idempotent re-schedule). */
    if (action === 'schedule-review') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const revType = Number(body.type || 0);
      if (![30, 60, 90].includes(revType)) return goErr('type must be 30, 60 or 90');
      const dueDate = String(body.dueDate || body.meeting?.date || '');
      if (!dueDate || isNaN(new Date(dueDate).getTime())) return goErr('A valid dueDate is required');
      const meeting = body.meeting && typeof body.meeting === 'object' ? body.meeting : {};
      const notes = JSON.stringify({ kind: 'review', type: revType, meeting, scheduledBy: who, scheduledAt: new Date().toISOString() });
      const existing = (await db.$queryRawUnsafe(
        `SELECT "id" FROM "OnboardingTask"
          WHERE "employeeId" = $1 AND "category" = 'follow_up' AND LOWER("task") LIKE $2
            AND "status" NOT IN ('completed','waived','skipped')
          ORDER BY "dueDate" ASC NULLS LAST LIMIT 1`,
        emp.id, `${revType}-day%`,
      ).catch(() => [])) as Array<{ id: string }>;
      let taskId: string;
      if (existing[0]?.id) {
        await db.$executeRawUnsafe(
          `UPDATE "OnboardingTask" SET "dueDate" = $2, "notes" = $3, "updatedAt" = NOW() WHERE "id" = $1`,
          existing[0].id, new Date(dueDate), notes,
        ).catch(() => 0);
        taskId = existing[0].id;
      } else {
        const t = await db.onboardingTask.create({
          data: {
            employeeId: emp.id,
            task: `${revType}-day review`,
            category: 'follow_up',
            status: 'pending',
            dueDate: new Date(dueDate),
            assignedBy: who,
            notes,
            ownerRole: 'manager',
          },
        });
        taskId = t.id;
      }
      await notifyUser(
        emp.userId,
        `${revType}-day review scheduled`,
        `Your ${revType}-day review meeting is scheduled for ${dueDate}${meeting.time ? ` at ${String(meeting.time)}` : ''} with ${emp.manager || 'your reporting manager'}.`,
        '/candidate-portal/onboarding?tab=reviews',
      );
      await notifyUser(
        emp.managerUserId,
        `${revType}-day review scheduled — ${emp.name}`,
        `Review ${emp.name} (${emp.title || emp.dept || 'joiner'}) on ${dueDate}${meeting.time ? ` at ${String(meeting.time)}` : ''}.`,
        '/genspark-onboarding?tab=reviews',
      );
      await audit('ONBOARDING_REVIEW_SCHEDULED', { employeeId: emp.employeeId, name: emp.name, type: revType, due: dueDate, taskId });
      return Response.json({ ok: true, taskId }, { headers: GO_CORS });
    }

    /* ── 8c. FOLLOW-UP REVIEW: SUBMIT (manager/HR completes the review) ──
       Marks the "<N>-day review" OnboardingTask completed and stores the
       outcome, ratings, comments and follow-up actions in the notes JSONB,
       so the Reviews tab shows the REAL submitted content after reload
       (previously everything except a hardcoded "On Track" was lost). */
    if (action === 'submit-review') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const revType = Number(body.type || 0);
      if (![30, 60, 90].includes(revType)) return goErr('type must be 30, 60 or 90');
      const rows = (await db.$queryRawUnsafe(
        `SELECT "id", "notes" FROM "OnboardingTask"
          WHERE "employeeId" = $1 AND "category" = 'follow_up' AND LOWER("task") LIKE $2
          ORDER BY ("status" = 'completed') ASC, "dueDate" DESC NULLS LAST LIMIT 1`,
        emp.id, `${revType}-day%`,
      ).catch(() => [])) as Array<{ id: string; notes: string | null }>;
      let prevMeeting: unknown = null;
      const oldNotes = rows[0]?.notes ? (typeof rows[0].notes === 'string' ? JSON.parse(rows[0].notes) : rows[0].notes) : null;
      if (oldNotes && typeof oldNotes === 'object' && (oldNotes as Record<string, unknown>).meeting) prevMeeting = (oldNotes as Record<string, unknown>).meeting;
      const merged = {
        kind: 'review',
        type: revType,
        meeting: prevMeeting,
        outcome: String(body.outcome || 'On Track'),
        ratings: body.ratings && typeof body.ratings === 'object' ? body.ratings : null,
        comments: String(body.comments || ''),
        actions: String(body.actions || ''),
        employeeNote: String(body.emp || ''),
        submittedBy: who,
        submittedAt: new Date().toISOString(),
      };
      let taskId = rows[0]?.id;
      if (!taskId) {
        const t = await db.onboardingTask.create({
          data: {
            employeeId: emp.id,
            task: `${revType}-day review`,
            category: 'follow_up',
            status: 'completed',
            dueDate: new Date(Date.now() - revType * 86400000),
            assignedBy: who,
            notes: JSON.stringify(merged),
            ownerRole: 'manager',
          },
        });
        taskId = t.id;
      } else {
        await db.$executeRawUnsafe(
          `UPDATE "OnboardingTask" SET
             "status" = 'completed',
             "completedDate" = COALESCE("completedDate", NOW()),
             "notes" = $2,
             "updatedAt" = NOW()
           WHERE "id" = $1`,
          taskId, JSON.stringify(merged),
        ).catch(() => 0);
      }
      await notifyUser(
        emp.managerUserId,
        `${revType}-day review submitted — ${emp.name}`,
        `The ${revType}-day review for ${emp.name} was submitted with outcome "${merged.outcome}".`,
        '/genspark-onboarding?tab=reviews',
      );
      await audit('ONBOARDING_REVIEW_SUBMITTED', { employeeId: emp.employeeId, name: emp.name, type: revType, outcome: merged.outcome, taskId });
      return Response.json({ ok: true, taskId }, { headers: GO_CORS });
    }

    /* ── 8d. FOLLOW-UP REVIEW: RESCHEDULE ──────────────────────────────
       Moves the review meeting: updates the task dueDate and the meeting
       block inside the notes JSONB (keeps outcome data if the review was
       already completed). */
    if (action === 'reschedule-review') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const revType = Number(body.type || 0);
      if (![30, 60, 90].includes(revType)) return goErr('type must be 30, 60 or 90');
      const date = String(body.date || '');
      if (!date || isNaN(new Date(date).getTime())) return goErr('A valid date is required');
      const meeting = body.meeting && typeof body.meeting === 'object' ? body.meeting : null;
      const rows = (await db.$queryRawUnsafe(
        `SELECT "id", "notes" FROM "OnboardingTask"
          WHERE "employeeId" = $1 AND "category" = 'follow_up' AND LOWER("task") LIKE $2
          ORDER BY ("status" = 'completed') ASC, "dueDate" DESC NULLS LAST LIMIT 1`,
        emp.id, `${revType}-day%`,
      ).catch(() => [])) as Array<{ id: string; notes: string | null }>;
      if (!rows[0]?.id) return goErr(`No ${revType}-day review task found for this employee`, 404);
      const oldNotes = rows[0].notes ? (typeof rows[0].notes === 'string' ? JSON.parse(rows[0].notes) : rows[0].notes) : null;
      const merged = {
        kind: 'review',
        type: revType,
        meeting: meeting || (oldNotes && typeof oldNotes === 'object' ? (oldNotes as Record<string, unknown>).meeting : null),
        outcome: oldNotes && typeof oldNotes === 'object' ? (oldNotes as Record<string, unknown>).outcome ?? '' : '',
        ratings: oldNotes && typeof oldNotes === 'object' ? (oldNotes as Record<string, unknown>).ratings ?? null : null,
        comments: oldNotes && typeof oldNotes === 'object' ? (oldNotes as Record<string, unknown>).comments ?? '' : '',
        actions: oldNotes && typeof oldNotes === 'object' ? (oldNotes as Record<string, unknown>).actions ?? '' : '',
        rescheduledBy: who,
        rescheduledAt: new Date().toISOString(),
      };
      await db.$executeRawUnsafe(
        `UPDATE "OnboardingTask" SET "dueDate" = $2, "notes" = $3, "updatedAt" = NOW()
          WHERE "id" = $1`,
        rows[0].id, new Date(date), JSON.stringify(merged),
      ).catch(() => 0);
      await notifyUser(
        emp.userId,
        `${revType}-day review rescheduled`,
        `Your ${revType}-day review meeting moved to ${date}${meeting?.time ? ` at ${String(meeting.time)}` : ''}.`,
        '/candidate-portal/onboarding?tab=reviews',
      );
      await notifyUser(
        emp.managerUserId,
        `${revType}-day review rescheduled — ${emp.name}`,
        `Review ${emp.name} now on ${date}${meeting?.time ? ` at ${String(meeting.time)}` : ''}.`,
        '/genspark-onboarding?tab=reviews',
      );
      await audit('ONBOARDING_REVIEW_RESCHEDULED', { employeeId: emp.employeeId, name: emp.name, type: revType, due: date, taskId: rows[0].id });
      return Response.json({ ok: true, taskId: rows[0].id }, { headers: GO_CORS });
    }

    /* ── 9. HR COMPLETION REVIEW SUBMIT ──────────────────────────────
       The joiner / HR flow "Submit for HR completion review" — flips the
       onboarding to hr_review so the Approvals tab tracks it on any device. */
    if (action === 'hr-review') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      await db.$executeRawUnsafe(
        `UPDATE "Employee" SET "onboardingStatus" = 'hr_review', "updatedAt" = NOW() WHERE "id" = $1`,
        emp.id,
      );
      await audit('ONBOARDING_HR_REVIEW_SUBMITTED', { employeeId: emp.employeeId, name: emp.name });
      await notifyUser(emp.userId, 'Onboarding sent for HR review', 'Your onboarding checklist was submitted for HR completion review.', '/genspark-onboarding?tab=tasks');
      return Response.json({ ok: true, status: 'hr_review' }, { headers: GO_CORS });
    }

    /* ── 10. HR CLOSE (Approve & Complete / Return) ──────────────────
       Approve completes the onboarding (Employee.onboardingStatus=completed —
       the state endpoint maps it to Completed) and closes every still-open
       task, mirroring the store's local close behavior. Return sends the
       onboarding back to in_progress with the reviewer's reason. */
    if (action === 'hr-close') {
      const emp = await loadEmp();
      if (!emp) return goErr('Employee not found', 404);
      const approve = Boolean(body.approve);
      const reason = String(body.reason || '').trim();
      if (approve) {
        await db.$executeRawUnsafe(
          `UPDATE "Employee" SET "onboardingStatus" = 'completed', "updatedAt" = NOW() WHERE "id" = $1`,
          emp.id,
        );
        const closed = await db.$executeRawUnsafe(
          `UPDATE "OnboardingTask"
              SET "status" = 'completed', "completedDate" = COALESCE("completedDate", NOW()), "updatedAt" = NOW()
            WHERE "employeeId" = $1 AND "status" NOT IN ('completed','waived','skipped')`,
          emp.id,
        ).catch(() => 0);
        await audit('ONBOARDING_COMPLETED', { employeeId: emp.employeeId, name: emp.name, tasksClosed: Number(closed) });
        await notifyUser(emp.userId, 'Onboarding completed', 'Your onboarding was approved and completed by HR. Welcome aboard!', '/home');
        return Response.json({ ok: true, status: 'completed', tasksClosed: Number(closed) }, { headers: GO_CORS });
      }
      if (!reason) return goErr('A reason is required to return from HR review');
      await db.$executeRawUnsafe(
        `UPDATE "Employee" SET "onboardingStatus" = 'in_progress', "updatedAt" = NOW() WHERE "id" = $1`,
        emp.id,
      );
      await audit('ONBOARDING_HR_REVIEW_RETURNED', { employeeId: emp.employeeId, name: emp.name, reason });
      return Response.json({ ok: true, status: 'in_progress' }, { headers: GO_CORS });
    }

    return goErr(`Unknown action: ${action || '(none)'}`);
  } catch (err) {
    console.error('[go-list-actions POST]', err);
    return goErr('Action failed', 500);
  }
}
