/**
 * Onboarding checklist generation — the workflow engine behind
 * Onboarding Settings → General ("checklist is generated from the matching
 * template package when onboarding starts").
 *
 * Called from /api/onboarding/convert-to-employee (the ONE hire path) so every
 * new hire actually receives:
 *   1. Tasks from the best-matching ACTIVE template package
 *      (department > designation > employment type > work mode > first active)
 *      — or, when no package matches, tasks from the active Task Library
 *        templates gated by `autoGenerateFromTemplates`.
 *   2. Compliance tasks for the package's `requiredPolicies`
 *      (kra = policyId — the same shape the Policy Acknowledgement screen and
 *       /api/onboarding/policy-assignments POST produce).
 *   3. Training tasks for the package's `requiredTrainings`
 *      (trainingModule set — surfaced on Training & Induction).
 *   4. "Day N check-in" follow-up tasks per the tenant's `followUpDays`
 *      settings (surfaced on Follow-up Reviews).
 *   5. The basic induction trainings when `autoAssignBasicTrainings` is on.
 *   6. A buddy-setup task + manager notification when `autoAssignBuddy` is on
 *      (notes carry the `buddyDurationDays` window).
 *   7. IT provisioning task when `itProvisioning` + `autoAllocateLaptop` are on
 *      (notes carry the `defaultAssetCategory` and the corporate
 *      `emailPattern` so IT knows what to provision).
 *
 * `defaultDeadlineDays` is the fallback dueOffsetDays for tasks that do not
 * specify one. Everything is idempotent per (employee, task name).
 */
import { readOnboardingSettings } from '@/lib/onboarding-settings';
import { BASIC_TRAININGS, ensureBasicTrainings } from '@/lib/onboarding-basic-trainings';

export interface ChecklistInput {
  employeeRowId: string;
  tenantId: string | null;
  joining: Date;
  departmentId?: string | null;
  designationId?: string | null;
  employmentType?: string | null;
  workMode?: string | null;
  managerEmployeeId?: string | null;
  employeeUserId?: string | null;
  employeeName?: string;
  assignedBy?: string;
}

export interface ChecklistResult {
  tasksCreated: number;
  packageApplied: string | null;
  libraryTasks: number;
  policyTasks: number;
  trainingTasks: number;
  checkins: number[];
  buddyTask: boolean;
  skipped: number;
}

type Db = Record<string, any>;

function daysFrom(base: Date, days: number): Date {
  const d = new Date(base);
  d.setDate(d.getDate() + Number(days || 0));
  return d;
}

export async function generateOnboardingChecklist(db: Db, input: ChecklistInput): Promise<ChecklistResult> {
  const result: ChecklistResult = {
    tasksCreated: 0, packageApplied: null, libraryTasks: 0,
    policyTasks: 0, trainingTasks: 0, checkins: [], buddyTask: false, skipped: 0,
  };
  try {
    const s = await readOnboardingSettings(db, input.tenantId);
    const joining = input.joining instanceof Date && !isNaN(input.joining.getTime()) ? input.joining : new Date();
    const assignedBy = input.assignedBy || 'System (onboarding workflow)';

    // Existing task names for idempotency.
    const existing: any[] = await db.$queryRawUnsafe(
      `SELECT "task" FROM "OnboardingTask" WHERE "employeeId" = $1`,
      input.employeeRowId,
    ).catch(() => []);
    const seen = new Set((existing || []).map((t) => String(t.task).toLowerCase()));

    const rows: Record<string, unknown>[] = [];
    const addTask = (t: {
      task: string; category: string; dueDate: Date; priority?: string;
      ownerRole?: string | null; kra?: string | null; trainingModule?: string | null;
      notes?: string | null; mentorEmployeeId?: string | null;
    }): boolean => {
      const key = String(t.task).toLowerCase();
      if (seen.has(key)) { result.skipped += 1; return false; }
      seen.add(key);
      rows.push({
        employeeId: input.employeeRowId,
        task: t.task,
        category: t.category || 'general',
        status: 'pending',
        dueDate: t.dueDate,
        priority: t.priority || 'medium',
        assignedBy,
        ownerRole: t.ownerRole || null,
        kra: t.kra ?? null,
        trainingModule: t.trainingModule ?? null,
        notes: t.notes || null,
        mentorEmployeeId: t.mentorEmployeeId ?? null,
        preboardingCandidateId: null,
      });
      result.tasksCreated += 1;
      return true;
    };

    // ── 1. Best-matching active template package ──
    let matchedPkg: Record<string, any> | null = null;
    let pkgTasks: any[] = [];
    try {
      const pkgs = await db.onboardingTemplatePackage.findMany({
        where: { status: 'active' },
        include: { tasks: { orderBy: { sortOrder: 'asc' } } },
      }).catch(() => []);
      if (pkgs.length) {
        const [deptNameRow, desigTitleRow] = await Promise.all([
          input.departmentId ? db.$queryRawUnsafe(`SELECT "name" FROM "Department" WHERE "id" = $1 LIMIT 1`, input.departmentId).catch(() => []) as any : Promise.resolve([]),
          input.designationId ? db.$queryRawUnsafe(`SELECT "title" FROM "Designation" WHERE "id" = $1 LIMIT 1`, input.designationId).catch(() => []) as any : Promise.resolve([]),
        ]);
        const deptName = String(deptNameRow[0]?.name || '').toLowerCase();
        const desigTitle = String(desigTitleRow[0]?.title || '').toLowerCase();
        const norm = (v: unknown) => String(v || '').trim().toLowerCase();
        const score = (p: any) => {
          let n = 0;
          if (deptName && norm(p.department) && norm(p.department) === deptName) n += 8;
          if (desigTitle && norm(p.designation) && norm(p.designation) === desigTitle) n += 4;
          if (norm(input.employmentType) && norm(p.employmentType) && norm(p.employmentType) === norm(input.employmentType)) n += 2;
          if (norm(input.workMode) && norm(p.workMode) && norm(p.workMode) === norm(input.workMode)) n += 1;
          return n;
        };
        const ranked = pkgs.map((p: any) => ({ p, n: score(p) })).sort((a, b) => b.n - a.n);
        if (ranked[0]?.n > 0) {
          matchedPkg = ranked[0].p;
        } else if (pkgs.length === 1 || !ranked.some((r) => r.n > 0)) {
          // No contextual match — fall back to the single/first active package
          // only when the tenant has exactly one; otherwise leave unassigned.
          matchedPkg = pkgs.length === 1 ? pkgs[0] : null;
        }
      }
    } catch { /* package match is best-effort */ }

    if (matchedPkg) {
      result.packageApplied = String(matchedPkg.name || '');
      pkgTasks = Array.isArray(matchedPkg.tasks) ? matchedPkg.tasks : [];
      for (const t of pkgTasks) {
        const offset = t.dueOffsetDays === null || t.dueOffsetDays === undefined
          ? Number(s.defaultDeadlineDays || 7)
          : Number(t.dueOffsetDays || 0);
        const created = addTask({
          task: String(t.task || '').trim(),
          category: String(t.category || 'general'),
          dueDate: daysFrom(joining, offset),
          priority: String(t.priority || 'medium'),
          ownerRole: t.ownerRole || null,
          kra: t.kra || null,
          trainingModule: String(t.category || '') === 'training' ? (t.task || null) : null,
          notes: t.description ? String(t.description) : (matchedPkg?.name ? `From template package: ${matchedPkg.name}` : null),
        });
        if (created && String(t.category || '') === 'training') result.trainingTasks += 1;
      }
    }

    // ── 2. No package → Task Library (gated by autoGenerateFromTemplates) ──
    if (!matchedPkg && s.autoGenerateFromTemplates !== false) {
      try {
        const templates = await db.onboardingTaskTemplate.findMany({ where: { isActive: true } }).catch(() => []);
        for (const t of templates) {
          if (t.appliesToDepartment && input.departmentId && String(t.appliesToDepartment) !== String(input.departmentId)) continue;
          const offset = t.dueOffsetDays === null || t.dueOffsetDays === undefined
            ? Number(s.defaultDeadlineDays || 7)
            : Number(t.dueOffsetDays || 0);
          const created = addTask({
            task: String(t.task || t.name || 'Onboarding task').trim(),
            category: String(t.category || 'general'),
            dueDate: daysFrom(joining, offset),
            trainingModule: String(t.category || '') === 'training' ? (t.name || t.task || null) : null,
            notes: 'From active task library templates',
          });
          if (created) result.libraryTasks += 1;
          if (created && String(t.category || '') === 'training') result.trainingTasks += 1;
        }
      } catch { /* templates optional */ }
    }

    // ── 3. Package requiredPolicies → compliance (acknowledgement) tasks ──
    const reqPolicies = Array.isArray(matchedPkg?.requiredPolicies) ? matchedPkg.requiredPolicies : [];
    for (const pol of reqPolicies) {
      const title = String(pol?.title || '').trim();
      if (!title) continue;
      const version = String(pol?.version || '').trim();
      try {
        // Exact title match first, then a substring fallback (a package may say
        // "Code of Conduct" while the catalog holds "Workplace Code of Conduct").
        let policyRows = await db.$queryRawUnsafe(
          `SELECT "id", "title", "version" FROM "Policy" WHERE LOWER("title") = LOWER($1) AND LOWER("status") IN ('active','published') ORDER BY "updatedAt" DESC LIMIT 1`,
          title,
        ).catch(() => []) as any[];
        if (!policyRows.length) {
          policyRows = await db.$queryRawUnsafe(
            `SELECT "id", "title", "version" FROM "Policy" WHERE "title" ILIKE ('%' || $1 || '%') AND LOWER("status") IN ('active','published') ORDER BY "updatedAt" DESC LIMIT 1`,
            title,
          ).catch(() => []) as any[];
        }
        const policy = policyRows[0];
        const label = version ? `${title} policy ${version}` : `${title} policy`;
        const created = addTask({
          task: `Acknowledge ${label}`,
          category: 'compliance',
          dueDate: daysFrom(joining, 1),
          priority: 'high',
          ownerRole: 'employee',
          // Same link shape as /api/onboarding/policy-assignments POST:
          // kra = policy id for the ack lookup, trainingModule = version.
          kra: policy?.id ? String(policy.id) : null,
          trainingModule: version || null,
          notes: policy
            ? `Read the policy in Policies & Handbook and acknowledge. Assigned from template package "${matchedPkg.name}".`
            : `Assigned from template package "${matchedPkg.name}" — the "${title}" policy is not in the Policies catalog yet; create it (status Active) to enable acknowledgement.`,
        });
        if (created) result.policyTasks += 1;
      } catch { /* policy resolution best-effort */ }
    }

    // ── 4. Package requiredTrainings → training tasks ──
    const reqTrainings = Array.isArray(matchedPkg?.requiredTrainings) ? matchedPkg.requiredTrainings : [];
    for (const tr of reqTrainings) {
      const title = String(tr?.title || '').trim();
      if (!title) continue;
      const created = addTask({
        task: `Training: ${title}`,
        category: 'training',
        dueDate: daysFrom(joining, 2),
        priority: 'medium',
        ownerRole: 'employee',
        trainingModule: title,
        notes: `Required training from template package "${matchedPkg?.name}"`,
      });
      if (created) result.trainingTasks += 1;
    }

    // ── 5. Follow-up check-ins per the tenant's followUpDays settings ──
    const followDays: number[] = Array.isArray(s.followUpDays) && s.followUpDays.length ? s.followUpDays : [1, 7, 15, 30, 60, 90];
    for (const day of followDays) {
      const created = addTask({
        task: `Day ${day} check-in`,
        category: 'follow_up',
        dueDate: daysFrom(joining, day),
        priority: day >= 60 ? 'medium' : 'high',
        ownerRole: 'manager',
        mentorEmployeeId: input.managerEmployeeId || null,
        notes: `Scheduled by onboarding settings (Day ${day} check-in).`,
      });
      if (created) result.checkins.push(Number(day));
    }

    // ── 6. Basic induction trainings (autoAssignBasicTrainings) ──
    if (s.autoAssignBasicTrainings !== false) {
      try {
        await ensureBasicTrainings(db, input.tenantId);
        for (const bt of BASIC_TRAININGS) {
          const created = addTask({
            task: `Training: ${bt.title}`,
            category: 'training',
            dueDate: daysFrom(joining, Number(bt.offsetDays || 1)),
            priority: 'medium',
            ownerRole: 'employee',
            trainingModule: bt.title,
            notes: `Basic induction training — ${bt.trainer}. ${bt.description}`,
          });
          if (created) result.trainingTasks += 1;
        }
      } catch { /* basic trainings best-effort */ }
    }

    // ── 7. Buddy assignment (autoAssignBuddy + buddyDurationDays) ──
    if (s.autoAssignBuddy !== false && input.managerEmployeeId) {
      const until = daysFrom(joining, Number(s.buddyDurationDays || 30));
      const created = addTask({
        task: 'Assign onboarding buddy & introduce',
        category: 'buddy_setup',
        dueDate: joining,
        priority: 'high',
        ownerRole: 'manager',
        mentorEmployeeId: input.managerEmployeeId,
        notes: `Pair the new hire with a buddy from the team. Buddy pairing stays active for ${s.buddyDurationDays || 30} days (until ${until.toISOString().slice(0, 10)}).`,
      });
      if (created) result.buddyTask = true;
    }

    // ── 8. IT provisioning (itProvisioning + autoAllocateLaptop + emailPattern) ──
    if (s.itProvisioning !== false && s.autoAllocateLaptop === true) {
      addTask({
        task: `Allocate ${s.defaultAssetCategory || 'laptop'} / device to employee`,
        category: 'it_setup',
        dueDate: joining,
        priority: 'high',
        ownerRole: 'it',
        notes: `Auto-generated from onboarding settings — reserve a ${s.defaultAssetCategory || 'laptop'} from the asset inventory and record acknowledgement.`,
      });
    }
    if (s.itProvisioning !== false && s.emailPattern) {
      addTask({
        task: 'Create corporate email account',
        category: 'it_setup',
        dueDate: joining,
        priority: 'high',
        ownerRole: 'it',
        notes: `Provision corporate email following the configured pattern: ${s.emailPattern}`,
      });
    }

    // ── Persist everything ──
    if (rows.length) {
      try {
        await db.onboardingTask.createMany({ data: rows });
      } catch {
        for (const row of rows) {
          try { await db.onboardingTask.create({ data: row }); } catch { /* skip */ }
        }
      }

      // Notify the new hire (non-fatal).
      if (input.employeeUserId) {
        try {
          await db.notification.create({
            data: {
              userId: input.employeeUserId,
              tenantId: input.tenantId || undefined,
              title: 'Your onboarding checklist is ready',
              message: `${result.tasksCreated} onboarding task(s) were generated${result.packageApplied ? ` from template package "${result.packageApplied}"` : ''}, including ${result.trainingTasks} training and ${result.policyTasks} policy acknowledgement task(s).`,
              type: 'info',
              category: 'onboarding',
              link: '/my/onboarding',
              isRead: false,
              isEmailSent: false,
            },
          }).catch(() => null);
        } catch { /* non-fatal */ }
      }
      // Notify the reporting manager (non-fatal).
      if (input.managerEmployeeId) {
        try {
          const mgrRows = await db.$queryRawUnsafe(
            `SELECT "userId" FROM "Employee" WHERE "id" = $1 LIMIT 1`, input.managerEmployeeId,
          ).catch(() => []) as any[];
          if (mgrRows[0]?.userId) {
            await db.notification.create({
              data: {
                userId: mgrRows[0].userId,
                tenantId: input.tenantId || undefined,
                title: `Onboarding checklist ready — ${input.employeeName || 'new hire'}`,
                message: `${result.tasksCreated} task(s) generated${result.packageApplied ? ` from "${result.packageApplied}"` : ''}. You own the buddy-setup and Day ${followDays.join('/')} check-in tasks.`,
                type: 'info',
                category: 'onboarding',
                link: '/onboarding/tasks',
                isRead: false,
                isEmailSent: false,
              },
            }).catch(() => null);
          }
        } catch { /* non-fatal */ }
      }
    }
  } catch (e) {
    console.error('[onboarding-checklist] generation failed (non-fatal):', e);
  }
  return result;
}
