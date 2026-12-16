/**
 * Duty-rule-resolution DB loader — server-side companion of
 * src/lib/duty-rule-resolution.ts (the pure engine).
 *
 * Loads the plain row shapes the engine consumes from the tenant DB:
 *  - ShiftAssignment rows (raw table — created by /api/shift-assignments)
 *  - ShiftRotation rows (raw table — created by /api/shift-rotation)
 *  - EmployeeRosterAssignment + RotationalRoster (the legacy machinery)
 *  - Shift rows with the Shift Master rule fields
 *  - the employee's effective Attendance Policy (wizard version), for the
 *    fallback rules + the "Attendance Policy" indicator
 *
 * Kept as a lib (not inside a route) so BOTH duty-roster APIs share one
 * loader and stay consistent; route files cannot export helpers.
 */
import { resolveAttendanceRulesForEmployee } from "@/lib/attendance-policy-resolution";
import {
  type DutyRuleAssignmentRow,
  type DutyRuleRotationRow,
  type DutyRuleRosterAssignmentRow,
  type DutyRuleShiftRow,
  type DutyRulePolicy,
} from "@/lib/duty-rule-resolution";

/* Employee grade label from the Designation level (1..5) — the same five
   labels the Shift Assignment wizard's grade scope offers. */
const GRADE_BY_LEVEL: Record<number, string> = {
  1: "Grade 1 — Junior",
  2: "Grade 2 — Associate",
  3: "Grade 3 — Executive",
  4: "Grade 4 — Manager",
  5: "Grade 5 — Senior Manager",
};

export function gradeFromDesignationLevel(level: number | null | undefined): string | null {
  if (level == null || !Number.isFinite(Number(level))) return null;
  return GRADE_BY_LEVEL[Number(level)] ?? null;
}

interface EmployeeContextRow {
  id: string;
  branchId: string | null;
  departmentId: string | null;
  designationId: string | null;
  companyId: string | null;
}

export interface DutyRuleContext {
  employee: {
    employeeId: string;
    branchId: string | null;
    departmentId: string | null;
    grade: string | null;
  };
  assignments: DutyRuleAssignmentRow[];
  rotations: DutyRuleRotationRow[];
  rosterAssignments: DutyRuleRosterAssignmentRow[];
  shifts: DutyRuleShiftRow[];
  policy: DutyRulePolicy | null;
}

/** ShiftRotation/ShiftAssignment tables may not exist in older tenant DBs —
 *  tolerate their absence (empty lists → policy fallback), never throw. */
async function safeRaw(db: any, sql: string): Promise<Array<Record<string, unknown>>> {
  try {
    return (await db.$queryRawUnsafe(sql)) as Array<Record<string, unknown>>;
  } catch {
    return [];
  }
}

/** Parse an AttendancePolicyVersion into the engine's policy shape. */
function dutyPolicyFromResolution(resolved: { policy: any; phase: string } | null): DutyRulePolicy | null {
  const p = resolved?.policy;
  if (!p) return null;
  return {
    id: String(p.id ?? ""),
    name: String(p.name ?? "Attendance Policy"),
    gracePeriodMinutes: Number(p.graceLate?.gracePeriodMinutes ?? 5),
    allowedLateCount: Number(p.graceLate?.allowedLateCount ?? 4),
    halfDayIfLateBeyondMinutes: Number(p.graceLate?.halfDayIfLateBeyondMinutes ?? 21),
    minFullDayMinutes: Number(p.workingHours?.minFullDayMinutes ?? 480),
    halfDayMinutes: Number(p.workingHours?.halfDayMinutes ?? 240),
    dailyOtThresholdMinutes: Number(p.overtime?.dailyThresholdMinutes ?? 480),
    weeklyOtThresholdMinutes: Number(p.overtime?.weeklyThresholdMinutes ?? 2880),
    offDays: Array.isArray(p.weekend?.offDays) ? p.weekend.offDays.map(String) : ["Saturday", "Sunday"],
    shiftStartDefault: String(p.workingHours?.shiftStartDefault ?? "09:30"),
    shiftEndDefault: String(p.workingHours?.shiftEndDefault ?? "18:30"),
  };
}

/**
 * Build the engine context for one employee: their scope + grade, every
 * active ShiftAssignment row of their company, every active ShiftRotation
 * row of their company, their roster assignments, the company's shifts and
 * their effective attendance policy.
 */
export async function loadDutyRuleContext(
  db: any,
  employee: EmployeeContextRow,
): Promise<DutyRuleContext> {
  const companyId = employee.companyId || null;

  // 1. ShiftAssignment rows for the employee's company (scoped resolution
  //    happens in the engine — employee > dept > grade > branch).
  const assignmentRows = companyId
    ? await safeRaw(
        db,
        `SELECT "id", "shiftId", "scopeType", "employeeId", "branchId", "departmentId", "grade",
                "effectiveFrom", "effectiveTo", "priority", "weekOffPattern", "status"
         FROM "ShiftAssignment"
         WHERE "companyId" = '${String(companyId).replace(/'/g, "''")}' AND "status" = 'active'`,
      )
    : [];
  const assignments: DutyRuleAssignmentRow[] = assignmentRows.map(r => ({
    id: String(r.id),
    shiftId: String(r.shiftId),
    scopeType: String(r.scopeType),
    employeeId: r.employeeId ? String(r.employeeId) : null,
    branchId: r.branchId ? String(r.branchId) : null,
    departmentId: r.departmentId ? String(r.departmentId) : null,
    grade: r.grade ? String(r.grade) : null,
    effectiveFrom: r.effectiveFrom ? String(r.effectiveFrom).slice(0, 10) : "",
    effectiveTo: r.effectiveTo ? String(r.effectiveTo).slice(0, 10) : null,
    priority: r.priority ? String(r.priority) : null,
    weekOffPattern: r.weekOffPattern ? String(r.weekOffPattern) : null,
    status: String(r.status ?? "active"),
  }));

  // 2. ShiftRotation rows (CSV columns parsed to arrays).
  const rotationRows = companyId
    ? await safeRaw(
        db,
        `SELECT "id", "shiftIds", "rotateEvery", "effectiveFrom", "effectiveTo", "workingDays",
                "applyTo", "employeeIds", "branchId", "departmentId", "grade", "status"
         FROM "ShiftRotation"
         WHERE "companyId" = '${String(companyId).replace(/'/g, "''")}' AND "status" = 'active'`,
      )
    : [];
  const csv = (v: unknown): string[] =>
    v ? String(v).split(",").map(s => s.trim()).filter(Boolean) : [];
  const rotations: DutyRuleRotationRow[] = rotationRows.map(r => ({
    id: String(r.id),
    shiftIds: csv(r.shiftIds),
    rotateEvery: String(r.rotateEvery ?? "Weekly"),
    effectiveFrom: r.effectiveFrom ? String(r.effectiveFrom).slice(0, 10) : null,
    effectiveTo: r.effectiveTo ? String(r.effectiveTo).slice(0, 10) : null,
    workingDays: csv(r.workingDays),
    applyTo: String(r.applyTo ?? "all"),
    employeeIds: csv(r.employeeIds),
    branchId: r.branchId ? String(r.branchId) : null,
    departmentId: r.departmentId ? String(r.departmentId) : null,
    grade: r.grade ? String(r.grade) : null,
    status: String(r.status ?? "active"),
  }));

  // 3. Legacy roster assignments (employeeId-scoped).
  let rosterAssignments: DutyRuleRosterAssignmentRow[] = [];
  try {
    const rows = (await db.employeeRosterAssignment.findMany({
      where: { employeeId: employee.id },
      include: { roster: true },
    })) as Array<{
      employeeId: string;
      currentOffset: number;
      startDate: Date | string;
      endDate: Date | string | null;
      roster: { id: string; pattern: unknown; rotationUnit: string; startDate: Date | string; isActive: boolean } | null;
    }>;
    rosterAssignments = rows.map(a => ({
      employeeId: a.employeeId,
      currentOffset: a.currentOffset ?? 0,
      startDate: new Date(a.startDate).toISOString().slice(0, 10),
      endDate: a.endDate ? new Date(a.endDate).toISOString().slice(0, 10) : null,
      roster: a.roster
        ? {
            id: a.roster.id,
            pattern: Array.isArray(a.roster.pattern) ? (a.roster.pattern as string[]).map(String) : [],
            rotationUnit: String(a.roster.rotationUnit ?? "day"),
            startDate: new Date(a.roster.startDate).toISOString().slice(0, 10),
            isActive: a.roster.isActive !== false,
          }
        : null,
    }));
  } catch {
    rosterAssignments = [];
  }

  // 4. Shifts with the Shift Master rule fields.
  let shifts: DutyRuleShiftRow[] = [];
  try {
    const rows = (await db.shift.findMany({
      where: companyId ? { companyId } : {},
    })) as Array<Record<string, unknown>>;
    shifts = rows.map(s => ({
      id: String(s.id),
      name: String(s.name ?? ""),
      code: s.code ? String(s.code) : null,
      startTime: String(s.startTime ?? "09:30"),
      endTime: String(s.endTime ?? "18:30"),
      breakDuration: Number(s.breakDuration ?? 60),
      graceTime: Number(s.graceTime ?? 15),
      minimumDailyHours: String(s.minimumDailyHours ?? "08:00"),
      lateMarkWindow: Number(s.lateMarkWindow ?? 15),
      allowedLateCount: Number(s.allowedLateCount ?? 3),
      halfDayIfLateBeyond: Number(s.halfDayIfLateBeyond ?? 30),
      otEnabled: s.otEnabled === true,
      otThresholdMinutes: Number(s.otThresholdMinutes ?? 480),
      otMultiplier: Number(s.otMultiplier ?? 1.5),
      status: String(s.status ?? "active"),
    }));
  } catch {
    shifts = [];
  }

  // 5. The employee's effective attendance policy (wizard version), with the
  //    tenant AttendancePolicyConfig's default shift timings (the same source
  //    the auto-present engine's policy-default fallback uses).
  let policy: DutyRulePolicy | null = null;
  try {
    const res = await resolveAttendanceRulesForEmployee(db, employee.id, { includeScheduled: false });
    policy = res?.resolved && res.resolved.phase === "effective" ? dutyPolicyFromResolution(res.resolved) : null;
  } catch {
    policy = null;
  }
  if (!policy) {
    // no wizard version effective — the tenant config's default shift is the
    // policy-default window employees see
    policy = {
      id: "policy-config",
      name: "Attendance Policy",
      gracePeriodMinutes: 5,
      allowedLateCount: 4,
      halfDayIfLateBeyondMinutes: 21,
      minFullDayMinutes: 480,
      halfDayMinutes: 240,
      dailyOtThresholdMinutes: 480,
      offDays: ["Saturday", "Sunday"],
      shiftStartDefault: "09:30",
      shiftEndDefault: "18:30",
    };
  }
  try {
    const cfg = (await db.attendancePolicyConfig.findFirst({
      where: employee.companyId ? { companyId: employee.companyId } : {},
      orderBy: { createdAt: "desc" },
    })) as { shiftStartDefault?: string; shiftEndDefault?: string } | null;
    if (cfg) {
      if (cfg.shiftStartDefault) policy.shiftStartDefault = String(cfg.shiftStartDefault);
      if (cfg.shiftEndDefault) policy.shiftEndDefault = String(cfg.shiftEndDefault);
    }
  } catch {
    /* config table missing — keep defaults */
  }

  // 6. Employee scope + grade (designation level → grade label).
  let grade: string | null = null;
  try {
    if (employee.designationId) {
      const des = (await db.designation.findUnique({
        where: { id: employee.designationId },
        select: { level: true },
      })) as { level: number | null } | null;
      grade = gradeFromDesignationLevel(des?.level);
    }
  } catch {
    grade = null;
  }

  return {
    employee: {
      employeeId: employee.id,
      branchId: employee.branchId,
      departmentId: employee.departmentId,
      grade,
    },
    assignments,
    rotations,
    rosterAssignments,
    shifts,
    policy,
  };
}
