/* TDD — tests for the Duty Roster rule-source resolution engine
 * (src/lib/duty-rule-resolution.ts).
 * Run: node --test src/lib/duty-rule-resolution.test.ts
 *
 * Covers the user-reviewed behaviour:
 *  - Shift Assignment rows (branch/department/grade/employee scopes) resolve
 *    the shift + rules an employee's duty-roster day uses.
 *  - Shift Rotation patterns (ShiftRotation table rows) rotate shifts for
 *    the employees they cover.
 *  - The existing roster machinery (EmployeeRosterAssignment) keeps working
 *    side by side — shift-assignment beats it (newer admin intent), then
 *    rotation, then roster.
 *  - When NO shift source applies → the Attendance Policy rules drive the
 *    day (source 'attendance-policy') with the policy's own default
 *    timings / weekend.
 *  - Rules NOT configured on the winning shift/assignment come from the
 *    Attendance Policy (per-field fallback) — the merged ruleset the API
 *    surfaces for the duty-roster indicator.
 *  - weekOffPattern on the winning assignment marks the day off.
 *  - employee > department > grade > branch specificity + priority.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveDutyRules,
  resolveDutyRulesForRange,
  mergeShiftRulesWithPolicy,
  DUTY_RULE_SOURCES,
  type DutyRuleAssignmentRow,
  type DutyRuleRotationRow,
  type DutyRuleShiftRow,
  type DutyRulePolicy,
  type DutyRuleRosterAssignmentRow,
  type ResolvedDutyRules,
} from "./duty-rule-resolution.ts";

/* ───────────── fixtures ───────────── */

const POLICY: DutyRulePolicy = {
  id: "pol1",
  name: "Standard Policy",
  gracePeriodMinutes: 5,
  allowedLateCount: 4,
  halfDayIfLateBeyondMinutes: 21,
  minFullDayMinutes: 480,
  halfDayMinutes: 240,
  dailyOtThresholdMinutes: 480,
  weeklyOtThresholdMinutes: 2880,
  offDays: ["Saturday", "Sunday"],
  shiftStartDefault: "09:30",
  shiftEndDefault: "18:30",
};

const SHIFTS: DutyRuleShiftRow[] = [
  { id: "sN", name: "Night", code: "NTG", startTime: "23:00", endTime: "08:00", breakDuration: 30, graceTime: 15, minimumDailyHours: "08:00", lateMarkWindow: 15, allowedLateCount: 3, halfDayIfLateBeyond: 30, otEnabled: true, otThresholdMinutes: 480, otMultiplier: 1.5, status: "active" },
  { id: "sM", name: "Morning", code: "MOR", startTime: "09:00", endTime: "18:00", breakDuration: 60, graceTime: 10, minimumDailyHours: "08:00", lateMarkWindow: 10, allowedLateCount: 2, halfDayIfLateBeyond: 20, otEnabled: false, otThresholdMinutes: 480, otMultiplier: 1.5, status: "active" },
  { id: "sG", name: "General", code: "GEN", startTime: "09:30", endTime: "18:30", breakDuration: 60, graceTime: 15, minimumDailyHours: "08:00", lateMarkWindow: 15, allowedLateCount: 3, halfDayIfLateBeyond: 30, otEnabled: false, otThresholdMinutes: 480, otMultiplier: 1.5, status: "active" },
];

const EMP = {
  employeeId: "e1",
  branchId: "b1",
  departmentId: "d1",
  grade: "Grade 3 — Executive",
};

function assignmentRow(over: Partial<DutyRuleAssignmentRow>): DutyRuleAssignmentRow {
  return {
    id: "sa1",
    shiftId: "sM",
    scopeType: "employee",
    employeeId: "e1",
    branchId: null,
    departmentId: null,
    grade: null,
    effectiveFrom: "2026-12-01",
    effectiveTo: null,
    priority: "Normal",
    weekOffPattern: null,
    status: "active",
    ...over,
  };
}

function rotationRow(over: Partial<DutyRuleRotationRow>): DutyRuleRotationRow {
  return {
    id: "rot1",
    shiftIds: ["sN", "sM"],
    rotateEvery: "Daily",
    effectiveFrom: "2026-12-01",
    effectiveTo: null,
    workingDays: ["Mon", "Tue", "Wed", "Thu", "Fri"],
    applyTo: "all",
    employeeIds: [],
    branchId: null,
    departmentId: null,
    grade: null,
    status: "active",
    ...over,
  };
}

function rosterRow(over: Partial<DutyRuleRosterAssignmentRow> = {}): DutyRuleRosterAssignmentRow {
  return {
    employeeId: "e1",
    currentOffset: 0,
    startDate: "2026-12-01",
    endDate: null,
    roster: { id: "r1", pattern: ["sG"], rotationUnit: "day", startDate: "2026-12-01", isActive: true },
    ...over,
  };
}

/* ───────────── 1. no shift source → attendance policy rules ───────────── */

test("no assignment/rotation/roster → attendance-policy drives the day", () => {
  const r = resolveDutyRules({
    date: "2026-12-14", // Monday
    employee: EMP,
    assignments: [], rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "attendance-policy");
  assert.equal(r.shift, null);
  assert.equal(r.isWeekOff, false); // Monday — policy weekend is Sat/Sun
});

test("policy weekend marks Sat/Sun off; Mon is a working policy day", () => {
  const sat = resolveDutyRules({ date: "2026-12-12", employee: EMP, assignments: [], rotations: [], rosterAssignments: [], shifts: SHIFTS, policy: POLICY });
  const mon = resolveDutyRules({ date: "2026-12-14", employee: EMP, assignments: [], rotations: [], rosterAssignments: [], shifts: SHIFTS, policy: POLICY });
  assert.equal(sat.source, "attendance-policy");
  assert.equal(sat.isWeekOff, true);
  assert.equal(mon.isWeekOff, false);
  assert.deepEqual(mon.policyWindow, { startMinutes: 9 * 60 + 30, endMinutes: 18 * 60 + 30 });
});

/* ───────────── 2. shift assignment wins — full ruleset from the shift ───────────── */

test("employee-scope shift assignment resolves its shift + rules", () => {
  const r = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [assignmentRow({ shiftId: "sN", scopeType: "employee", employeeId: "e1" })],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "shift-assignment");
  assert.equal(r.shift?.id, "sN");
  assert.equal(r.assignmentId, "sa1");
  assert.equal(r.isWeekOff, false);
  // cross-midnight window: 23:00 → 08:00 (+1440)
  assert.deepEqual(r.window, { startMinutes: 23 * 60, endMinutes: 8 * 60 + 1440, breakMinutes: 30, graceMinutes: 15 });
});

test("department-scope assignment applies to employees of that department", () => {
  const r = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [assignmentRow({ shiftId: "sM", scopeType: "department", departmentId: "d1", employeeId: null })],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "shift-assignment");
  assert.equal(r.shift?.id, "sM");
});

test("grade-scope assignment applies company-wide for that grade", () => {
  const r = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [assignmentRow({ shiftId: "sM", scopeType: "grade", grade: "Grade 3 — Executive", employeeId: null })],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "shift-assignment");
  assert.equal(r.shift?.id, "sM");
});

test("branch-scope assignment applies to employees of that branch", () => {
  const r = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [assignmentRow({ shiftId: "sN", scopeType: "branch", branchId: "b1", employeeId: null })],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "shift-assignment");
  assert.equal(r.shift?.id, "sN");
});

test("employee scope beats department beats grade beats branch", () => {
  const r = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [
      assignmentRow({ id: "saB", shiftId: "sG", scopeType: "branch", branchId: "b1", employeeId: null }),
      assignmentRow({ id: "saD", shiftId: "sM", scopeType: "department", departmentId: "d1", employeeId: null }),
      assignmentRow({ id: "saE", shiftId: "sN", scopeType: "employee", employeeId: "e1" }),
      assignmentRow({ id: "saGr", shiftId: "sG", scopeType: "grade", grade: EMP.grade, employeeId: null }),
    ],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "shift-assignment");
  assert.equal(r.assignmentId, "saE");
  assert.equal(r.shift?.id, "sN");
});

test("Critical priority beats Normal at the same scope level", () => {
  const r = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [
      assignmentRow({ id: "saLo", shiftId: "sM", scopeType: "department", departmentId: "d1", priority: "Normal" }),
      assignmentRow({ id: "saHi", shiftId: "sN", scopeType: "department", departmentId: "d1", priority: "Critical" }),
    ],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.assignmentId, "saHi");
  assert.equal(r.shift?.id, "sN");
});

test("effective window respected: future assignment not yet active, expired one not applied", () => {
  const future = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [assignmentRow({ shiftId: "sN", scopeType: "employee", employeeId: "e1", effectiveFrom: "2026-12-20" })],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(future.source, "attendance-policy");

  const expired = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [assignmentRow({ shiftId: "sN", scopeType: "employee", employeeId: "e1", effectiveTo: "2026-12-10" })],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(expired.source, "attendance-policy");
});

test("assignment weekOffPattern marks the matching days off", () => {
  // Saturday 2026-12-19 with 'Saturday - Sunday' week-off pattern
  const sat = resolveDutyRules({
    date: "2026-12-19",
    employee: EMP,
    assignments: [assignmentRow({ shiftId: "sM", scopeType: "employee", employeeId: "e1", weekOffPattern: "Saturday - Sunday" })],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(sat.source, "shift-assignment");
  assert.equal(sat.isWeekOff, true);
  assert.equal(sat.weekOffFrom, "shift-assignment");
});

/* ───────────── 3. rotation pattern ───────────── */

test("rotation pattern rotates Daily across its shift sequence", () => {
  const mon = resolveDutyRules({
    date: "2026-12-14", // Mon, elapsed 13 from 12-01
    employee: EMP,
    assignments: [],
    rotations: [rotationRow({ shiftIds: ["sN", "sM"], rotateEvery: "Daily" })],
    rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(mon.source, "shift-rotation");
  // elapsed 13 → idx 13 % 2 = 1 → sM (Morning)
  assert.equal(mon.shift?.id, "sM");
  // Tue elapsed 14 → idx 0 → sN
  const tue = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [],
    rotations: [rotationRow({ shiftIds: ["sN", "sM"], rotateEvery: "Daily" })],
    rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(tue.shift?.id, "sN");
});

test("rotation workingDays excludes Sat/Sun → those days fall back to policy", () => {
  const sat = resolveDutyRules({
    date: "2026-12-19",
    employee: EMP,
    assignments: [],
    rotations: [rotationRow({ shiftIds: ["sN", "sM"], rotateEvery: "Daily", workingDays: ["Mon", "Tue", "Wed", "Thu", "Fri"] })],
    rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(sat.source, "attendance-policy");
  assert.equal(sat.isWeekOff, true);
});

test("rotation with applyTo specific covers only its employees; branch/department/grade scopes match", () => {
  const covered = resolveDutyRules({
    date: "2026-12-14",
    employee: EMP,
    assignments: [],
    rotations: [rotationRow({ applyTo: "specific", employeeIds: ["e1"] })],
    rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(covered.source, "shift-rotation");

  const notCovered = resolveDutyRules({
    date: "2026-12-14",
    employee: EMP,
    assignments: [],
    rotations: [rotationRow({ applyTo: "specific", employeeIds: ["e9"] })],
    rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(notCovered.source, "attendance-policy");

  const deptScoped = resolveDutyRules({
    date: "2026-12-14",
    employee: EMP,
    assignments: [],
    rotations: [rotationRow({ applyTo: "department", departmentId: "d1" })],
    rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(deptScoped.source, "shift-rotation");
});

test("shift-assignment beats rotation pattern (specific admin intent first)", () => {
  const r = resolveDutyRules({
    date: "2026-12-14",
    employee: EMP,
    assignments: [assignmentRow({ shiftId: "sG", scopeType: "employee", employeeId: "e1" })],
    rotations: [rotationRow({ shiftIds: ["sN", "sM"] })],
    rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "shift-assignment");
  assert.equal(r.shift?.id, "sG");
});

test("rotation beats the legacy roster assignment", () => {
  const r = resolveDutyRules({
    date: "2026-12-14",
    employee: EMP,
    assignments: [],
    rotations: [rotationRow({ shiftIds: ["sN", "sM"] })],
    rosterAssignments: [rosterRow()],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "shift-rotation");
  assert.equal(r.shift?.id, "sM");
});

test("legacy roster assignment still resolves when nothing newer exists", () => {
  const r = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [],
    rotations: [],
    rosterAssignments: [rosterRow()],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "roster");
  assert.equal(r.shift?.id, "sG");
  assert.deepEqual(r.window, { startMinutes: 9 * 60 + 30, endMinutes: 18 * 60 + 30, breakMinutes: 60, graceMinutes: 15 });
});

/* ───────────── 4. merged ruleset (shift fields, policy fallback) ───────────── */

test("mergeShiftRulesWithPolicy: shift-configured fields win; missing ones come from the policy", () => {
  const r = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [assignmentRow({ shiftId: "sN", scopeType: "employee", employeeId: "e1" })],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "shift-assignment");
  assert.ok(r.rules);
  // Night shift's own values (graceTime 15, lateMarkWindow 15, allowedLateCount 3, halfDayIfLateBeyond 30)
  assert.equal(r.rules.gracePeriodMinutes, 15);
  assert.equal(r.rules.lateMarkWindowMinutes, 15);
  assert.equal(r.rules.allowedLateCount, 3);
  assert.equal(r.rules.halfDayIfLateBeyondMinutes, 30);
  // not on the shift → policy value
  assert.equal(r.rules.minFullDayMinutes, 480);
});

test("mergeShiftRulesWithPolicy works standalone for a shift with minimal fields", () => {
  const merged = mergeShiftRulesWithPolicy(SHIFTS[2], POLICY);
  assert.equal(merged.gracePeriodMinutes, 15); // sG graceTime
  assert.equal(merged.allowedLateCount, 3);
  assert.equal(merged.minFullDayMinutes, 480); // from policy
  assert.equal(merged.dailyOtThresholdMinutes, 480); // policy fallback (sG otEnabled=false)
});

test("policy-day merged rules = the policy's own values", () => {
  const r = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [], rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "attendance-policy");
  assert.deepEqual(r.rules, {
    gracePeriodMinutes: 5,
    lateMarkWindowMinutes: 5,
    allowedLateCount: 4,
    halfDayIfLateBeyondMinutes: 21,
    minFullDayMinutes: 480,
    halfDayMinutes: 240,
    dailyOtThresholdMinutes: 480,
  });
});

/* ───────────── 5. range resolution (the week/month payload) ───────────── */

test("resolveDutyRulesForRange resolves every day of the window", () => {
  const days = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];
  const out = resolveDutyRulesForRange({
    employee: EMP,
    days,
    assignments: [assignmentRow({ shiftId: "sM", scopeType: "employee", employeeId: "e1" })],
    rotations: [],
    rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(out.length, 7);
  assert.ok(out.every(d => d.source === "shift-assignment"));
  // Sat + Sun off via the assignment's default week-off pattern (Sunday only
  // when no weekOffPattern is set) — Sunday 12-20 off, Saturday worked
  assert.equal(out[5].isWeekOff, false);
  assert.equal(out[6].isWeekOff, true);
});

test("resolveDutyRulesForRange marks the day off for policy weekend when no shift applies", () => {
  const days = ["2026-12-12", "2026-12-13", "2026-12-14"];
  const out = resolveDutyRulesForRange({
    employee: EMP,
    days,
    assignments: [], rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(out[0].isWeekOff, true); // Sat
  assert.equal(out[1].isWeekOff, true); // Sun
  assert.equal(out[2].isWeekOff, false); // Mon
});

/* ───────────── 6. constants / labels for the UI indicator ───────────── */

test("DUTY_RULE_SOURCES labels exist for the indicator", () => {
  assert.equal(DUTY_RULE_SOURCES["shift-assignment"], "Shift");
  assert.equal(DUTY_RULE_SOURCES["shift-rotation"], "Shift");
  assert.equal(DUTY_RULE_SOURCES.roster, "Shift");
  assert.equal(DUTY_RULE_SOURCES["attendance-policy"], "Attendance Policy");
});

/* ───────────── 7. graceful degradation ───────────── */

test("null policy tolerated (no policy configured at all)", () => {
  const r = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [assignmentRow({ shiftId: "sM", scopeType: "employee", employeeId: "e1" })],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: null,
  });
  assert.equal(r.source, "shift-assignment");
  assert.equal(r.isWeekOff, false);
  assert.equal(r.rules?.gracePeriodMinutes, 10); // from the shift
});

test("missing shift row for an assignment is skipped safely", () => {
  const r = resolveDutyRules({
    date: "2026-12-15",
    employee: EMP,
    assignments: [assignmentRow({ shiftId: "sGONE", scopeType: "employee", employeeId: "e1" })],
    rotations: [], rosterAssignments: [],
    shifts: SHIFTS, policy: POLICY,
  });
  assert.equal(r.source, "attendance-policy");
});
