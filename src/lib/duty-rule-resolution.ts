/* Duty Roster rule-source resolution engine — pure logic (no React, no
 * network, no DB), so it runs under `node --test`.
 * See ./duty-rule-resolution.test.ts (TDD).
 *
 * Which rules/calculations drive ONE employee's duty-roster day?
 *   1. ShiftAssignment row (the Shift Assignment module: branch /
 *      department / grade / employee scopes, effective window, priority,
 *      weekOffPattern) — the most specific active one wins
 *      (employee > department > grade > branch; priority Critical > High >
 *      Normal; newest effectiveFrom). Same precedence resolveAssignment
 *      (src/lib/shift-assignment/model.ts) uses for the Work Calendar.
 *   2. ShiftRotation pattern (the Rotation Pattern module) for the
 *      employees/branch/department/grade it covers — rotates Daily/Weekly/
 *      Fortnightly/Monthly across its ordered shift sequence, only on its
 *      workingDays.
 *   3. The legacy roster machinery (EmployeeRosterAssignment →
 *      RotationalRoster.pattern) — kept working: the punch engine reads it,
 *      so employees already rostered keep resolving their shift.
 *   4. NOTHING configured → the Attendance Policy Rules drive the day
 *      (source 'attendance-policy'): the policy's default shift window
 *      (shiftStartDefault/shiftEndDefault) and weekend offDays.
 *
 * Rules actually applied per day: every rule the winning SHIFT configures
 * (grace, late-mark window, late allowance, half-day threshold, OT thresholds
 * …) wins; the ones the shift does NOT configure come from the Attendance
 * Policy (per-field fallback) — mergeShiftRulesWithPolicy. With no shift the
 * policy's own rules apply untouched.
 *
 * Consumers: /api/attendance/my-duty-roster + /api/attendance/my-roster
 * (the employee-access duty-roster screens); the punch engine keeps its own
 * resolution (attendance-shift.ts + resolveAttendanceRulesForEmployee)
 * unchanged.
 */
import { resolveAssignment, weekOffDayIndices } from "./shift-assignment/model.ts";

/** minutes since midnight for "HH:mm" — local copy so this lib stays pure
 *  (relative imports only) and runs under `node --test`. */
function parseHm(value: unknown, fallback: number): number {
  const s = String(value ?? "").trim();
  if (!/^\d{1,2}:\d{2}$/.test(s)) return fallback;
  const [h, m] = s.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return fallback;
  return h * 60 + m;
}

/* ─────────────── types (row shapes handed in by the API routes) ─────────────── */

/** Shift row — the rule fields the Shift Master configures. */
export interface DutyRuleShiftRow {
  id: string;
  name: string;
  code: string | null;
  startTime: string;
  endTime: string;
  breakDuration: number;
  graceTime: number;
  minimumDailyHours: string; // "08:00"
  lateMarkWindow: number;
  allowedLateCount: number;
  halfDayIfLateBeyond: number;
  otEnabled: boolean;
  otThresholdMinutes: number;
  otMultiplier: number;
  status: string;
}

/** Attendance-policy rules (wizard defaults) used for the fallback fields. */
export interface DutyRulePolicy {
  id: string;
  name: string;
  gracePeriodMinutes: number;
  allowedLateCount: number;
  halfDayIfLateBeyondMinutes: number;
  minFullDayMinutes: number;
  halfDayMinutes: number;
  dailyOtThresholdMinutes: number;
  weeklyOtThresholdMinutes?: number;
  offDays: string[]; // ["Saturday","Sunday"] — full weekday names
  shiftStartDefault: string;
  shiftEndDefault: string;
}

/** One ShiftAssignment table row (scope columns as stored). */
export interface DutyRuleAssignmentRow {
  id: string;
  shiftId: string;
  scopeType: string; // branch | department | grade | employee
  employeeId: string | null;
  branchId: string | null;
  departmentId: string | null;
  grade: string | null;
  effectiveFrom: string; // ISO date
  effectiveTo: string | null;
  priority: string | null;
  weekOffPattern: string | null;
  status: string;
}

/** One ShiftRotation table row. */
export interface DutyRuleRotationRow {
  id: string;
  shiftIds: string[]; // ordered sequence (parsed from CSV upstream)
  rotateEvery: "Daily" | "Weekly" | "Fortnightly" | "Monthly" | "Custom" | string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  workingDays: string[]; // ["Mon", …] — empty = every day
  applyTo: string; // all | specific | department
  employeeIds: string[];
  branchId: string | null;
  departmentId: string | null;
  grade: string | null;
  status: string;
}

/** EmployeeRosterAssignment + its RotationalRoster (legacy machinery). */
export interface DutyRuleRosterAssignmentRow {
  employeeId: string;
  currentOffset: number;
  startDate: string;
  endDate: string | null;
  roster: {
    id: string;
    pattern: string[];
    rotationUnit: string;
    startDate: string;
    isActive: boolean;
  } | null;
}

export interface DutyRuleEmployee {
  employeeId: string;
  branchId: string | null;
  departmentId: string | null;
  grade: string | null;
}

/* ─────────────── result shape ─────────────── */

/** Indicator labels the duty-roster UI shows per day. */
export const DUTY_RULE_SOURCES = {
  "shift-assignment": "Shift",
  "shift-rotation": "Shift",
  roster: "Shift",
  "attendance-policy": "Attendance Policy",
} as const;

export type DutyRuleSource = keyof typeof DUTY_RULE_SOURCES;

export interface ResolvedDutyRules {
  date: string;
  /** Which module drove the day — the UI indicator. */
  source: DutyRuleSource;
  shift: DutyRuleShiftRow | null;
  assignmentId: string | null;
  rotationId: string | null;
  isWeekOff: boolean;
  /** 'shift-assignment' when the assignment's weekOffPattern marked it off,
   *  'attendance-policy' when the policy's weekend did. */
  weekOffFrom: DutyRuleSource | null;
  /** Shift window (cross-midnight endMinutes) — null on policy days. */
  window: { startMinutes: number; endMinutes: number; breakMinutes: number; graceMinutes: number } | null;
  /** The default timings the policy prescribes — null when a shift resolved. */
  policyWindow: { startMinutes: number; endMinutes: number } | null;
  /** The MERGED ruleset actually applied (shift-configured fields win, the
   *  rest from the attendance policy) — null only when neither shift nor
   *  policy exist. */
  rules: {
    gracePeriodMinutes: number;
    lateMarkWindowMinutes: number;
    allowedLateCount: number;
    halfDayIfLateBeyondMinutes: number;
    minFullDayMinutes: number;
    halfDayMinutes: number;
    dailyOtThresholdMinutes: number;
  } | null;
}

/* ─────────────── date helpers (UTC-midnight convention) ─────────────── */

function diffDays(fromKey: string, toKey: string): number {
  const a = new Date(`${fromKey}T00:00:00.000Z`).getTime();
  const b = new Date(`${toKey}T00:00:00.000Z`).getTime();
  return Math.round((b - a) / 86400000);
}

/** 0 = Sunday … 6 = Saturday (JS getDay numbering, used by weekOffDayIndices). */
function dayIdx(key: string): number {
  return new Date(`${key}T00:00:00.000Z`).getUTCDay();
}

/** Full weekday name for policy offDays matching ("Saturday", "Sunday"). */
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_ABBREVIATIONS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function policyWeekOff(policy: DutyRulePolicy | null, key: string): boolean {
  if (!policy) return dayIdx(key) === 0; // no policy → plain Sunday off
  if (!policy.offDays?.length) return false;
  const name = DAY_NAMES[dayIdx(key)] ?? "";
  return policy.offDays.includes(name);
}

function rotationCoversDay(rotation: DutyRuleRotationRow, key: string): boolean {
  if (!rotation.workingDays?.length) return true;
  const abbr = DAY_ABBREVIATIONS[dayIdx(key)] ?? "";
  return rotation.workingDays.includes(abbr);
}

function rotationEffectiveOn(rotation: DutyRuleRotationRow, key: string): boolean {
  if (rotation.status !== "active") return false;
  if (rotation.effectiveFrom && key < rotation.effectiveFrom) return false;
  if (rotation.effectiveTo && key > rotation.effectiveTo) return false;
  return true;
}

function rotationCoversEmployee(rotation: DutyRuleRotationRow, emp: DutyRuleEmployee): boolean {
  switch (rotation.applyTo) {
    case "specific":
      return rotation.employeeIds?.includes(emp.employeeId) ?? false;
    case "department":
      return !rotation.departmentId || rotation.departmentId === emp.departmentId;
    default: // 'all' — but a saved branch/grade still narrows it
      if (rotation.branchId && rotation.branchId !== emp.branchId) return false;
      if (rotation.grade && rotation.grade !== emp.grade) return false;
      if (rotation.employeeIds?.length && !rotation.employeeIds.includes(emp.employeeId)) return false;
      return true;
  }
}

function rotationStep(rotateEvery: string): number {
  switch (rotateEvery) {
    case "Daily": return 1;
    case "Weekly": return 7;
    case "Fortnightly": return 14;
    case "Monthly": return 30;
    default: return 7; // Custom — weekly cadence
  }
}

/* ─────────────── merged ruleset (shift fields, policy fallback) ─────────────── */

export function mergeShiftRulesWithPolicy(shift: DutyRuleShiftRow, policy: DutyRulePolicy | null) {
  const hmToMin = (hm: string, fallback: number) => {
    const m = parseHm(hm, NaN);
    return Number.isFinite(m) ? m : fallback;
  };
  return {
    // shift-configured (Shift Master) fields win
    gracePeriodMinutes: Number.isFinite(shift.graceTime) ? shift.graceTime : (policy?.gracePeriodMinutes ?? 15),
    lateMarkWindowMinutes: Number.isFinite(shift.lateMarkWindow) ? shift.lateMarkWindow : (policy?.gracePeriodMinutes ?? 15),
    allowedLateCount: Number.isFinite(shift.allowedLateCount) ? shift.allowedLateCount : (policy?.allowedLateCount ?? 3),
    halfDayIfLateBeyondMinutes: Number.isFinite(shift.halfDayIfLateBeyond) ? shift.halfDayIfLateBeyond : (policy?.halfDayIfLateBeyondMinutes ?? 30),
    minFullDayMinutes: hmToMin(shift.minimumDailyHours, policy?.minFullDayMinutes ?? 480),
    // policy-only fields
    halfDayMinutes: policy?.halfDayMinutes ?? 240,
    dailyOtThresholdMinutes: shift.otEnabled && Number.isFinite(shift.otThresholdMinutes)
      ? shift.otThresholdMinutes
      : (policy?.dailyOtThresholdMinutes ?? 480),
  };
}

function policyRules(policy: DutyRulePolicy | null) {
  if (!policy) return null;
  return {
    gracePeriodMinutes: policy.gracePeriodMinutes,
    lateMarkWindowMinutes: policy.gracePeriodMinutes, // the policy's grace window drives the late-mark cutoff when no shift applies
    allowedLateCount: policy.allowedLateCount,
    halfDayIfLateBeyondMinutes: policy.halfDayIfLateBeyondMinutes,
    minFullDayMinutes: policy.minFullDayMinutes,
    halfDayMinutes: policy.halfDayMinutes,
    dailyOtThresholdMinutes: policy.dailyOtThresholdMinutes,
  };
}

/* ─────────────── the per-day resolver ─────────────── */

function shiftWindow(shift: DutyRuleShiftRow) {
  const startMinutes = parseHm(shift.startTime, 9 * 60 + 30);
  let endMinutes = parseHm(shift.endTime, 18 * 60 + 30);
  if (endMinutes <= startMinutes) endMinutes += 24 * 60; // cross-midnight
  return {
    startMinutes,
    endMinutes,
    breakMinutes: Number.isFinite(shift.breakDuration) ? shift.breakDuration : 60,
    graceMinutes: Number.isFinite(shift.graceTime) ? shift.graceTime : 15,
  };
}

/**
 * Resolve the rules/calculations for ONE employee's duty-roster day.
 * Pure: everything the callers hand in is plain data, so the tests pin the
 * behaviour.
 */
export function resolveDutyRules(input: {
  date: string;
  employee: DutyRuleEmployee;
  assignments: DutyRuleAssignmentRow[];
  rotations: DutyRuleRotationRow[];
  rosterAssignments: DutyRuleRosterAssignmentRow[];
  shifts: DutyRuleShiftRow[];
  policy: DutyRulePolicy | null;
}): ResolvedDutyRules {
  const { date, employee, assignments, rotations, rosterAssignments, shifts, policy } = input;
  const shiftsById = new Map(shifts.map(s => [s.id, s]));

  // 1. ShiftAssignment — the scope-specificity resolver from the module's
  //    own model (employee > department > grade > branch, priority-ranked,
  //    effective-window-checked).
  const winner = resolveAssignment(
    assignments as never,
    {
      employeeId: employee.employeeId,
      departmentId: employee.departmentId,
      branchId: employee.branchId,
      grade: employee.grade,
    } as never,
    date,
  );
  if (winner) {
    const shift = shiftsById.get(String(winner.shiftId));
    if (shift) {
      const weekOff = weekOffDayIndices(winner.weekOffPattern).includes(dayIdx(date));
      return {
        date,
        source: "shift-assignment",
        shift,
        assignmentId: winner.id,
        rotationId: null,
        isWeekOff: weekOff,
        weekOffFrom: weekOff ? "shift-assignment" : null,
        window: shiftWindow(shift),
        policyWindow: null,
        rules: mergeShiftRulesWithPolicy(shift, policy),
      };
    }
  }

  // 2. ShiftRotation — the first active pattern covering this employee
  //    (highest admin intent after assignments). Daily/Weekly/… rotation
  //    across its ordered shift sequence, only on its workingDays.
  const rotation = rotations.find(
    r => rotationEffectiveOn(r, date) && rotationCoversEmployee(r, employee) && rotationCoversDay(r, date) && r.shiftIds?.length,
  );
  if (rotation) {
    const step = rotationStep(rotation.rotateEvery);
    const anchor = rotation.effectiveFrom || date;
    const elapsed = Math.max(0, diffDays(anchor, date));
    const idx = Math.floor(elapsed / step) % rotation.shiftIds.length;
    const shift = shiftsById.get(String(rotation.shiftIds[idx]));
    if (shift) {
      // week-off: the rotation's own workingDays already excluded off days,
      // so an included day is a working day; policy weekend stays the
      // week-off marker for days the rotation does not cover.
      return {
        date,
        source: "shift-rotation",
        shift,
        assignmentId: null,
        rotationId: rotation.id,
        isWeekOff: false,
        weekOffFrom: null,
        window: shiftWindow(shift),
        policyWindow: null,
        rules: mergeShiftRulesWithPolicy(shift, policy),
      };
    }
  }

  // 3. Legacy roster machinery — latest-startDate-wins assignment → anchor
  //    → pattern index (identical math to loadEmployeeShiftWindows).
  const rosterActive = rosterAssignments
    .filter(a => a.roster && a.roster.isActive !== false)
    .filter(a => !a.endDate || a.endDate >= date)
    .filter(a => a.startDate <= date)
    .sort((a, b) => (a.startDate < b.startDate ? 1 : -1));
  const rosterWinner = rosterActive[0];
  if (rosterWinner?.roster) {
    const pattern = Array.isArray(rosterWinner.roster.pattern) ? rosterWinner.roster.pattern : [];
    if (pattern.length) {
      const unit = rosterWinner.roster.rotationUnit === "day" ? "day" : "week";
      const anchor = rosterWinner.roster.startDate || date;
      const elapsed = Math.max(0, diffDays(anchor, date));
      const step = unit === "day" ? elapsed : Math.floor(elapsed / 7);
      const idx = (((rosterWinner.currentOffset || 0) + step) % pattern.length + pattern.length) % pattern.length;
      const shift = shiftsById.get(String(pattern[idx]));
      if (shift) {
        return {
          date,
          source: "roster",
          shift,
          assignmentId: null,
          rotationId: null,
          isWeekOff: false,
          weekOffFrom: null,
          window: shiftWindow(shift),
          policyWindow: null,
          rules: mergeShiftRulesWithPolicy(shift, policy),
        };
      }
    }
  }

  // 4. Nothing shift-shaped applies → the Attendance Policy Rules drive the
  //    day: default window + the policy's weekend.
  const startMinutes = parseHm(policy?.shiftStartDefault ?? "09:30", 9 * 60 + 30);
  let endMinutes = parseHm(policy?.shiftEndDefault ?? "18:30", 18 * 60 + 30);
  if (endMinutes <= startMinutes) endMinutes += 24 * 60;
  const isWeekOff = policyWeekOff(policy, date);
  return {
    date,
    source: "attendance-policy",
    shift: null,
    assignmentId: null,
    rotationId: null,
    isWeekOff,
    weekOffFrom: isWeekOff ? "attendance-policy" : null,
    window: null,
    policyWindow: { startMinutes, endMinutes },
    rules: policyRules(policy),
  };
}

/* ─────────────── range wrapper (week / month payloads) ─────────────── */

export function resolveDutyRulesForRange(input: {
  employee: DutyRuleEmployee;
  days: string[];
  assignments: DutyRuleAssignmentRow[];
  rotations: DutyRuleRotationRow[];
  rosterAssignments: DutyRuleRosterAssignmentRow[];
  shifts: DutyRuleShiftRow[];
  policy: DutyRulePolicy | null;
}): ResolvedDutyRules[] {
  return input.days.map(date =>
    resolveDutyRules({
      date,
      employee: input.employee,
      assignments: input.assignments,
      rotations: input.rotations,
      rosterAssignments: input.rosterAssignments,
      shifts: input.shifts,
      policy: input.policy,
    }),
  );
}
