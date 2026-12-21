/**
 * FENCE ASSIGNMENTS API — Punch Configuration (tenant-admin).
 *
 * Lets the admin scope WHICH geofences validate WHICH employees' punches.
 * Until an employee has an assignment, ALL active fences apply (today's
 * behavior, unchanged). The moment any fence is assigned to them, only the
 * assigned fences validate their punches.
 *
 * Storage: the Setting table (category 'attendance', json dataType) — the
 * same self-healing pattern as punch-config; no Prisma migration.
 *   key 'geofenceAssignments' →
 *     { [employeeId]: { fenceIds: string[], updatedAt } }
 *
 *  GET /api/attendance/geofence-assignments
 *        → { assignments, fences, groups } — fences with assigned counts,
 *          and auto-computed groups (department / designation / grade) for
 *          bulk assignment.
 *  PUT /api/attendance/geofence-assignments
 *        body: { employeeIds: string[], fenceIds: string[] } — sets EXACTLY
 *              these fences for each employee (empty fenceIds = clear).
 *        body: { groupBy: 'department'|'designation'|'grade', groupValue,
 *                fenceIds } — applies to every employee in that group.
 */
import { requireUser, isAdminRole, parseBody, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { safeAuditLog } from '@/lib/audit-safe';

export { OPTIONS };

const CATEGORY = 'attendance';
const KEY = 'geofenceAssignments';

type Assignments = Record<string, { fenceIds: string[]; updatedAt: string }>;

async function readAssignments(db: any, tenantId: string | undefined): Promise<Assignments> {
  const row = await db.setting.findFirst({
    where: { tenantId, companyId: null, category: CATEGORY, key: KEY },
    select: { value: true, dataType: true },
  }).catch(() => null);
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.value) as Assignments;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  } catch { return {}; }
}

async function writeAssignments(db: any, tenantId: string, assignments: Assignments) {
  const serialized = JSON.stringify(assignments);
  const existing = await db.setting.findFirst({
    where: { tenantId, companyId: null, category: CATEGORY, key: KEY },
    select: { id: true },
  }).catch(() => null);
  if (existing) {
    await db.setting.update({ where: { id: existing.id }, data: { value: serialized, dataType: 'json' } });
  } else {
    await db.setting.create({
      data: { tenantId, companyId: null, category: CATEGORY, key: KEY, value: serialized, dataType: 'json' },
    });
  }
}

export async function GET(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  try {
    const tenantId = (user.tenantId as string | undefined) || undefined;
    const [assignments, fences] = await Promise.all([
      readAssignments(db, tenantId),
      db.geofence.findMany({
        where: { isActive: true },
        select: { id: true, name: true, centerLat: true, centerLng: true, radiusMeters: true, polygon: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }).catch(() => []),
    ]);
    // Hide degenerate 0,0 seed rows (same rule as the geofence list route).
    const usable = (fences as Array<Record<string, unknown>>).filter(
      f => Number(f.centerLat) !== 0 || Number(f.centerLng) !== 0,
    );

    /* ── Self-heal stale assignments ─────────────────────────────────
     * Deleting a fence leaves its id behind in the stored assignment JSON
     * (fences cmx* deleted, ids persist). Serving those dead ids back made
     * the Fence Matrix re-send them on every toggle → the PUT validation
     * failed with "Some fences do not exist or are paused" and the employee
     * could no longer be assigned ANY fence. Filter them out here, and if
     * the stored JSON actually contained any, rewrite the cleaned state so
     * the dead ids are purged at the source too. */
    const liveIds = new Set(usable.map((f: Record<string, unknown>) => String(f.id)));
    let hadStale = false;
    const cleaned: Assignments = {};
    for (const [eid, a] of Object.entries(assignments)) {
      const live = (a.fenceIds || []).filter(fid => liveIds.has(fid));
      if (live.length !== (a.fenceIds || []).length) hadStale = true;
      if (live.length > 0) cleaned[eid] = { fenceIds: live, updatedAt: a.updatedAt };
    }
    if (hadStale) {
      await writeAssignments(db, tenantId || '', cleaned).catch(() => null);
    }

    /* assignment counts per fence (for the UI's coverage chips) */
    const fenceCounts: Record<string, number> = {};
    for (const a of Object.values(cleaned)) {
      for (const fid of a.fenceIds || []) fenceCounts[fid] = (fenceCounts[fid] || 0) + 1;
    }

    return ok({ assignments: cleaned, fences: usable, fenceCounts });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to load fence assignments', 500);
  }
}

export async function PUT(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role)) return fail('Admin only — fence assignment is configured by the tenant admin', 403);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const tenantId = (user.tenantId as string | undefined) || undefined;
    if (!tenantId) return fail('Tenant context missing from your session', 422);

    /* resolve the target employee set: explicit ids OR a whole group */
    let employeeIds: string[] = [];
    let groupLabel = '';
    if (typeof body.groupBy === 'string') {
      const validGroups = ['department', 'designation', 'grade'];
      if (!validGroups.includes(body.groupBy)) return fail('groupBy must be department, designation or grade', 422);
      const groupValue = String(body.groupValue || '').trim();
      if (!groupValue) return fail('groupValue is required for group assignment', 422);
      const where: Record<string, unknown> = { status: 'active' };
      if (body.groupBy === 'department') where.department = { name: groupValue };
      if (body.groupBy === 'designation') where.designation = { title: groupValue };
      /* grade = the Designation level (the dataset's grading ladder) */
      if (body.groupBy === 'grade') where.designation = { level: Number(groupValue) };
      const emps = await db.employee.findMany({
        where, select: { id: true, firstName: true, lastName: true, department: { select: { name: true } }, designation: { select: { title: true } } },
        take: 500,
      }).catch(() => [] as { id: string }[]);
      employeeIds = emps.map((e: { id: string }) => e.id);
      groupLabel = `${body.groupBy} "${groupValue}" (${employeeIds.length} employees)`;
      if (employeeIds.length === 0) return fail(`No active employees found for ${groupLabel}`, 422);
    } else if (Array.isArray(body.employeeIds)) {
      employeeIds = body.employeeIds.map(String);
      if (employeeIds.length === 0) return fail('employeeIds cannot be empty', 422);
    } else {
      return fail('Provide employeeIds[] or groupBy + groupValue', 422);
    }

    /* the fence set: empty array clears the assignment (all fences apply again) */
    const fenceIds = Array.isArray(body.fenceIds) ? body.fenceIds.map(String) : [];
    if (fenceIds.length > 0) {
      /* Load the CURRENT assignments first: a fence id the employee already
       * carries may reference a fence that was DELETED after assignment (the
       * id lives on in this JSON). Removing such an id (toggling it off) must
       * succeed — erroring here bricked the whole cell: every PUT for that
       * employee failed with "Some fences do not exist or are paused" and no
       * fence could be assigned anymore. Stale-but-currently-assigned ids are
       * silently dropped; only ids that exist neither in the DB nor in any
       * existing assignment are rejected as genuinely unknown. */
      const priorAssignments = await readAssignments(db, tenantId);
      const previouslyAssigned = new Set<string>();
      for (const a of Object.values(priorAssignments)) {
        for (const fid of a.fenceIds || []) previouslyAssigned.add(fid);
      }
      const fences = await db.geofence.findMany({
        where: { id: { in: fenceIds }, isActive: true },
        select: { id: true },
      }).catch(() => [] as { id: string }[]);
      const foundIds = new Set(fences.map((f: { id: string }) => f.id));
      const missing = fenceIds.filter(f => !foundIds.has(f) && !previouslyAssigned.has(f));
      if (missing.length > 0) return fail(`Some fences do not exist or are paused: ${missing.join(', ')}`, 422);
      /* persist only the ids that are real (drop the stale ones here) */
      const validFenceIds = fenceIds.filter(f => foundIds.has(f));
      if (validFenceIds.length !== fenceIds.length) {
        body.fenceIds = validFenceIds;
      }
    }

    const assignments = await readAssignments(db, tenantId);
    const now = new Date().toISOString();
    /* resolve the final fence set AFTER the stale-id cleanup above */
    const finalFenceIds = Array.isArray(body.fenceIds) ? body.fenceIds.map(String) : fenceIds;
    for (const eid of employeeIds) {
      if (finalFenceIds.length === 0) delete assignments[eid];
      else assignments[eid] = { fenceIds: finalFenceIds, updatedAt: now };
    }
    await writeAssignments(db, tenantId, assignments);

    const target = groupLabel || `${employeeIds.length} employee(s)`;
    await safeAuditLog(db, {
      userId: user.userId || user.id,
      action: 'GEOFENCE_ASSIGNMENT_UPDATED',
      module: 'attendance',
      details: `Fence assignment set for ${target}: ${finalFenceIds.length} fence(s)${finalFenceIds.length ? ` [${finalFenceIds.join(', ')}]` : ' (cleared — all active fences apply)'}`,
    }).catch(() => null);

    return ok({ assignments, appliedTo: employeeIds.length, fenceIds: finalFenceIds });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to update fence assignments', 500);
  }
}
