/* TDD — tests for the Attendance Policy Rules wizard field model.
 * WRITTEN FIRST (red), implementation in ./model.ts (green).
 * Run: node --test src/lib/attendance-policy-wizard/model.test.ts
 *
 * Revision 2 (user change list 1-8):
 *  1. Policy Information: "Status" (versionStatus) field REMOVED; policy
 *     document upload MANDATORY.
 *  2. Applicability: "Organisation / company" field REMOVED (companyId no
 *     longer user-facing); Branch/Location + Department + Grade get per-field
 *     required-toggles (on = mandatory + applied, off = disabled); Employment
 *     type + Shift mandatory.
 *  3. Grace/Late renamed "Grace, Late and Early Logs"; Work Timing unit added;
 *     new "Early login and out" section.
 *  4. Working Hours: break renamed "Lunch Break(Minutes)" with
 *     Included/Excluded radio; early-checkout field REMOVED.
 *  5. Overtime: second-meal deduction REMOVED; comp-off conversion loses
 *     "Split by grade", gains "Discuss with Management".
 *  6. Weekend: free day-selection for weekly offs (rotational) + week start.
 *  7. Auto-Present: unchanged (model level).
 *  8. Review summary reflects all of the above.
 * Plus: the menu lands on a LIST screen (policy table with view/edit/delete).
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  WIZARD_STEPS,
  WEEK_DAYS,
  createDefaultPolicyDraft,
  OPTION_SETS,
  validateStep,
  validateAll,
  minutesToHoursDisplay,
  hoursInputToMinutes,
  nextVersion,
  nextPolicyCode,
  buildSavePayload,
  summarizeForReview,
  draftFromSaved,
  SCOPE_ALL,
  reviewNameLookupsFromOptions,
  policyContentMatchesRow,
  isScopeWildcard,
} from "./model.ts";

/* ─── step inventory: the 8-step wizard ─── */
test("wizard has the 8 steps; step 3 is renamed 'Grace, Late and Early Logs'", () => {
  assert.equal(WIZARD_STEPS.length, 8);
  assert.deepEqual(
    WIZARD_STEPS.map((s) => s.key),
    [
      "policy-info",
      "applicability",
      "grace-late",
      "working-hours",
      "overtime",
      "weekend",
      "auto-present",
      "review",
    ]
  );
  assert.equal(WIZARD_STEPS[0].title, "Policy Information");
  assert.equal(WIZARD_STEPS[2].title, "Grace, Late and Early Logs"); // change 3
  assert.equal(WIZARD_STEPS[4].title, "Overtime");
  assert.equal(WIZARD_STEPS[6].title, "Auto-Present");
  assert.equal(WIZARD_STEPS[7].title, "Review & configure");
});

test("WEEK_DAYS exports all 7 day names in Monday-first order", () => {
  assert.deepEqual(WEEK_DAYS, [
    "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  ]);
});

/* ─── change 1: Policy Information ─── */
test("step 1 defaults: no versionStatus field; document starts unattached", () => {
  const d = createDefaultPolicyDraft();
  assert.equal("versionStatus" in d, false, "versionStatus removed from draft");
  assert.equal(d.version, "v1");
  assert.equal(d.policyStatus, "Active");
  assert.equal(d.effectiveTo, "");
  assert.equal(d.document, null);
});

/* ─── BUG-003 (confirm row): policy status options + persistence ─── */
test("policy status: every designed option is listed (Active / Inactive)", () => {
  assert.deepEqual(OPTION_SETS.policyStatus, ["Active", "Inactive"]);
});

test("policy status: the chosen status survives draft → payload → saved row → draft", () => {
  for (const status of OPTION_SETS.policyStatus) {
    const d = createDefaultPolicyDraft();
    d.name = "P";
    d.effectiveFrom = "2026-12-01";
    d.document = { name: "policy.pdf", size: 1024 };
    d.policyStatus = status;
    const payload = buildSavePayload(d);
    assert.equal(payload.policyStatus, status, `${status} must be sent to the save payload`);
    const reloaded = draftFromSaved({ ...payload, scope: payload.scope });
    assert.equal(reloaded.policyStatus, status, `${status} must round-trip from a saved row`);
  }
});

/* ─── BUG_011 (confirm row): special approval outcome ─── */
test("BUG_011: special approval outcome options are listed and the choice round-trips", () => {
  assert.deepEqual(OPTION_SETS.specialApprovalOutcome, [
    "Cover all late marks as full day",
    "Leave as late marks",
  ]);
  for (const option of OPTION_SETS.specialApprovalOutcome) {
    const d = createDefaultPolicyDraft();
    d.name = "P";
    d.effectiveFrom = "2026-12-01";
    d.document = { name: "policy.pdf", size: 1024 };
    d.graceLate.specialApprovalOutcome = option;
    const payload = buildSavePayload(d);
    assert.equal(
      payload.graceLate.specialApprovalOutcome,
      option,
      `${option} must be sent to the save payload (kept)`,
    );
    const reloaded = draftFromSaved({ ...payload, scope: payload.scope });
    assert.equal(
      reloaded.graceLate.specialApprovalOutcome,
      option,
      `${option} must round-trip from a saved row (saved)`,
    );
  }
});

test("step 1 validation: policy document is mandatory (change 1)", () => {
  const d = createDefaultPolicyDraft();
  d.name = "Late Coming & OT Policy";
  d.effectiveFrom = "2026-12-01";
  let r = validateStep("policy-info", d);
  assert.equal(r.ok, false);
  assert.ok(r.errors.document, "document error expected");

  d.document = { name: "Atul_LateComing_OT_Policy_V2.1.docx", size: 86016 };
  r = validateStep("policy-info", d);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test("step 1 validation: name/effectiveFrom required, date order enforced", () => {
  const d = createDefaultPolicyDraft();
  d.document = { name: "policy.pdf", size: 1024 };
  d.name = "";
  d.effectiveFrom = "";
  let r = validateStep("policy-info", d);
  assert.ok(r.errors.name);
  assert.ok(r.errors.effectiveFrom);

  d.name = "P";
  d.effectiveFrom = "2026-12-01";
  d.effectiveTo = "2026-11-30";
  r = validateStep("policy-info", d);
  assert.ok(r.errors.effectiveTo);

  d.effectiveTo = "";
  d.effectiveFrom = "not-a-date";
  r = validateStep("policy-info", d);
  assert.ok(r.errors.effectiveFrom);
});

/* ─── change 2: Policy applicability ─── */
test("step 2 defaults: wildcard selections start valid (All-option fix)", () => {
  const d = createDefaultPolicyDraft();
  assert.equal(d.scope.branchRequired, false);
  assert.equal(d.scope.departmentRequired, false);
  assert.equal(d.scope.gradeRequired, false);
  // The "All …" first options are genuine selections, not empty placeholders:
  // the draft starts with them selected so validation sees a real value.
  assert.equal(d.scope.employmentType, "All types");
  assert.equal(d.scope.shiftId, SCOPE_ALL);
  assert.equal(d.scope.locationId, SCOPE_ALL);
  assert.equal(d.scope.departmentId, SCOPE_ALL);
  assert.equal(d.scope.gradeCategory, "All grades");
});

test("step 2 defaults validate OK — selecting an All option satisfies the mandatory fields", () => {
  const d = createDefaultPolicyDraft();
  const r = validateStep("applicability", d);
  assert.equal(r.ok, true, "wildcard selections are valid selections (All-option fix)");
});

test("step 2 validation: employment type and shift are still mandatory when cleared", () => {
  const d = createDefaultPolicyDraft();
  d.scope.employmentType = "";
  d.scope.shiftId = "";
  const r = validateStep("applicability", d);
  assert.equal(r.ok, false);
  assert.ok(r.errors.employmentType, "employmentType required");
  assert.ok(r.errors.shiftId, "shiftId required");

  d.scope.employmentType = "Full-time";
  d.scope.shiftId = "shift_1";
  assert.equal(validateStep("applicability", d).ok, true);
});

test("step 2 validation: companyId is NOT required anymore (change 2)", () => {
  const d = createDefaultPolicyDraft();
  d.scope.employmentType = "All types";
  d.scope.shiftId = SCOPE_ALL;
  const r = validateStep("applicability", d);
  assert.equal(r.ok, true);
  assert.ok(!r.errors.companyId, "companyId must not be validated");
});

test("step 2 validation: toggle ON + the All option selected is a valid mandatory value (All-option fix)", () => {
  const d = createDefaultPolicyDraft();
  // every wildcard dimension passes validation while its toggle is ON
  d.scope.branchRequired = true;
  d.scope.departmentRequired = true;
  d.scope.gradeRequired = true;
  assert.equal(validateStep("applicability", d).ok, true, "All selected = mandatory satisfied");

  // but a genuinely cleared field still fails
  d.scope.locationId = "";
  let r = validateStep("applicability", d);
  assert.ok(r.errors.locationId, "branch required when toggle on");

  d.scope.locationId = "br_1";
  r = validateStep("applicability", d);
  assert.equal(r.ok, true);
});

test("step 2 validation: toggle OFF leaves the field optional even when empty", () => {
  const d = createDefaultPolicyDraft();
  d.scope.employmentType = "All types";
  d.scope.shiftId = SCOPE_ALL;
  d.scope.locationId = "";
  d.scope.departmentId = "";
  d.scope.gradeCategory = "";
  const r = validateStep("applicability", d);
  assert.equal(r.ok, true);
});

/* ─── All-option wildcards (scope sentinel) ─── */
test("isScopeWildcard recognises every 'All …' spelling incl. the sentinel", () => {
  assert.ok(isScopeWildcard(SCOPE_ALL));
  assert.ok(isScopeWildcard(""));
  assert.ok(isScopeWildcard(null));
  assert.ok(isScopeWildcard(undefined));
  assert.ok(isScopeWildcard("All types"));
  assert.ok(isScopeWildcard("all grades"));
  assert.ok(isScopeWildcard("ALL BRANCHES"));
  assert.ok(isScopeWildcard("All locations"));
  assert.ok(isScopeWildcard("All departments"));
  assert.ok(isScopeWildcard("All shifts"));
  assert.ok(!isScopeWildcard("Worker"));
  assert.ok(!isScopeWildcard("Full-time"));
  assert.ok(!isScopeWildcard("br_1"));
  assert.ok(!isScopeWildcard("shift_1"));
});

test("buildSavePayload stores the All sentinel (never null) for wildcard scope dims", () => {
  const d = createDefaultPolicyDraft();
  d.name = "P";
  d.effectiveFrom = "2026-12-01";
  const p = buildSavePayload(d);
  assert.equal(p.scope.shiftId, SCOPE_ALL);
  assert.equal(p.scope.locationId, SCOPE_ALL);
  assert.equal(p.scope.departmentId, SCOPE_ALL);
  assert.equal(p.scope.employmentType, "All types");
  assert.equal(p.scope.gradeCategory, "All grades");
});

test("review summary renders wildcard selections with their All labels", () => {
  const d = createDefaultPolicyDraft();
  const sec = summarizeForReview(d).find((s) => s.title === "Policy applicability");
  assert.ok(sec);
  const row = (l: string) => sec!.fields.find((f) => f.label === l)!.value;
  assert.equal(row("Branch/Location"), "All branches");
  assert.equal(row("Employment type"), "All types");
  assert.equal(row("Department"), "All departments");
  assert.equal(row("Grade"), "All grades");
  assert.equal(row("Shift"), "All shifts");
  // a specific branch with the toggle ON keeps the applied-suffix
  d.scope.branchRequired = true;
  d.scope.locationId = "Hyderabad Branch";
  const sec2 = summarizeForReview(d).find((s) => s.title === "Policy applicability")!;
  assert.equal(
    sec2.fields.find((f) => f.label === "Branch/Location")!.value,
    "Hyderabad Branch (applied in rule validation)",
  );
});

/* ─── BUG-005: toggle-OFF scope dimensions show "All …" and are not applied ─── */
test("BUG-005: Grade toggle OFF shows 'All grades' on Review even with a stale value", () => {
  const d = createDefaultPolicyDraft();
  d.name = "P";
  d.effectiveFrom = "2026-12-01";
  d.document = { name: "policy.pdf", size: 1024 };
  d.scope.gradeRequired = false;
  d.scope.gradeCategory = "Worker"; // stale selection from before the toggle went OFF
  const row = summarizeForReview(d)
    .find((s) => s.title === "Policy applicability")!
    .fields.find((f) => f.label === "Grade")!.value;
  assert.equal(row, "All grades");

  // toggle back ON → the specific grade is shown as applied again
  d.scope.gradeRequired = true;
  const rowOn = summarizeForReview(d)
    .find((s) => s.title === "Policy applicability")!
    .fields.find((f) => f.label === "Grade")!.value;
  assert.equal(rowOn, "Worker (applied in rule validation)");
});

test("BUG-005: save payload forces the wildcard for toggle-OFF scope dimensions", () => {
  const d = createDefaultPolicyDraft();
  d.name = "P";
  d.effectiveFrom = "2026-12-01";
  d.document = { name: "policy.pdf", size: 1024 };
  d.scope.gradeRequired = false;
  d.scope.gradeCategory = "Worker"; // stale — must NOT be applied by the saved policy
  d.scope.branchRequired = false;
  d.scope.locationId = "br_stale"; // stale branch with its toggle off
  const p = buildSavePayload(d);
  assert.equal(p.scope.gradeCategory, "All grades", "stale grade must not be saved as applied");
  assert.equal(p.scope.locationId, SCOPE_ALL, "stale branch must not be saved as applied");

  // toggle ON keeps the specific values (no regression)
  d.scope.gradeRequired = true;
  d.scope.branchRequired = true;
  const p2 = buildSavePayload(d);
  assert.equal(p2.scope.gradeCategory, "Worker");
  assert.equal(p2.scope.locationId, "br_stale");
});

test("draftFromSaved normalises legacy empty scope values to the All selections", () => {
  const d = draftFromSaved({
    policyCode: "APR-001",
    version: "v1",
    name: "P",
    scope: {
      locationId: null,
      employmentType: "",
      departmentId: null,
      gradeCategory: "",
      shiftId: null,
      employeeExceptionId: null,
    },
  });
  assert.equal(d.scope.locationId, SCOPE_ALL);
  assert.equal(d.scope.employmentType, "All types");
  assert.equal(d.scope.departmentId, SCOPE_ALL);
  assert.equal(d.scope.gradeCategory, "All grades");
  assert.equal(d.scope.shiftId, SCOPE_ALL);
  // the employee exception 'None' option is NOT an All option — it stays empty
  assert.equal(d.scope.employeeExceptionId, "");
  // and specific saved ids round-trip untouched
  const d2 = draftFromSaved({
    policyCode: "APR-002",
    version: "v2",
    name: "Q",
    scope: { locationId: "br_9", employmentType: "Full-time", shiftId: "sh_2", employeeExceptionId: "emp_5" },
  });
  assert.equal(d2.scope.locationId, "br_9");
  assert.equal(d2.scope.employmentType, "Full-time");
  assert.equal(d2.scope.shiftId, "sh_2");
  assert.equal(d2.scope.employeeExceptionId, "emp_5");
});

/* ─── change 3: Grace, Late and Early Logs ─── */
test("step 3 defaults: Work Timing unit + early login/out section", () => {
  const d = createDefaultPolicyDraft();
  assert.equal(d.graceLate.timeUnit, "minutes");
  assert.equal(d.graceLate.gracePeriodMinutes, 5);
  assert.equal(d.graceLate.lateMarkWindowMinutes, 15);
  assert.equal(d.graceLate.allowedLateCount, 4);
  assert.equal(d.graceLate.deductionAction, "Half day");
  assert.equal(d.graceLate.halfDayIfLateBeyondMinutes, 21);
  assert.equal(d.graceLate.specialApprovalOutcome, "Cover all late marks as full day");
  assert.equal(d.graceLate.notifyEmployee, "Yes — in-app + email");
  assert.equal(d.graceLate.convertAllOnBreach, true);
  assert.equal(d.graceLate.exemptTourOd, true);

  assert.equal(d.early.earlyLoginBufferMinutes, 30);
  assert.equal(d.early.earlyLoginAction, "Ignore — count from shift start");
  assert.equal(d.early.earlyLogoutBufferMinutes, 30);
  assert.equal(d.early.earlyLogoutAction, "Half day");
  assert.equal(d.early.ignoreEarlyPunchForOt, true);
});

test("step 3 validation: grace ranges and the 09:21 rule (unchanged)", () => {
  const d = createDefaultPolicyDraft();
  assert.equal(validateStep("grace-late", d).ok, true);

  d.graceLate.halfDayIfLateBeyondMinutes = 20;
  assert.ok(validateStep("grace-late", d).errors.halfDayIfLateBeyondMinutes);
  d.graceLate.halfDayIfLateBeyondMinutes = 21;

  d.graceLate.gracePeriodMinutes = -1;
  assert.ok(validateStep("grace-late", d).errors.gracePeriodMinutes);
  d.graceLate.gracePeriodMinutes = 5;

  d.graceLate.lateMarkWindowMinutes = 0;
  assert.ok(validateStep("grace-late", d).errors.lateMarkWindowMinutes);
});

/* ─── BUG-007: grace period message states the allowed range ─── */
test("BUG-007: grace period must be a whole number between 0 and 120 minutes", () => {
  const d = createDefaultPolicyDraft();
  for (const bad of [2.5, -1, 9999]) {
    d.graceLate.gracePeriodMinutes = bad;
    assert.match(
      validateStep("grace-late", d).errors.gracePeriodMinutes ?? "",
      /whole number between 0 and 120 minutes/,
      `grace ${bad} must be rejected with the allowed-range message`,
    );
  }
  d.graceLate.gracePeriodMinutes = 5;
  assert.equal(validateStep("grace-late", d).ok, true);
});

/* ─── BUG-009: late mark window must exceed the grace period (client + server) ─── */
test("BUG-009: grace 9 / window 1 is blocked on the step with the exact message", () => {
  const d = createDefaultPolicyDraft();
  d.graceLate.gracePeriodMinutes = 9;
  d.graceLate.lateMarkWindowMinutes = 1;
  d.graceLate.halfDayIfLateBeyondMinutes = 11; // keep the half-day rule satisfied
  const r = validateStep("grace-late", d);
  assert.equal(r.ok, false);
  assert.equal(
    r.errors.lateMarkWindowMinutes,
    "Late mark window must be greater than Grace period",
  );
});

test("BUG-009: the blocked draft is rejected on Save and through the server validation path", () => {
  const d = createDefaultPolicyDraft();
  d.name = "P";
  d.effectiveFrom = "2026-12-01";
  d.document = { name: "policy.pdf", size: 1024 };
  d.graceLate.gracePeriodMinutes = 9;
  d.graceLate.lateMarkWindowMinutes = 1;
  d.graceLate.halfDayIfLateBeyondMinutes = 11;
  // Save gate
  assert.ok(validateAll(d).errors["grace-late.lateMarkWindowMinutes"]);
  // server gate — the POST maps the body via draftFromSaved then validateAll
  const payload = buildSavePayload(d);
  const serverDraft = draftFromSaved({ ...payload, scope: payload.scope });
  assert.ok(validateAll(serverDraft).errors["grace-late.lateMarkWindowMinutes"]);
});

test("BUG-009 + BUG-008: windows above the grace period stay accepted", () => {
  const d = createDefaultPolicyDraft();
  d.graceLate.gracePeriodMinutes = 10;
  d.graceLate.lateMarkWindowMinutes = 20; // > grace — the BUG-008 accepted case
  d.graceLate.halfDayIfLateBeyondMinutes = 31;
  assert.equal(validateStep("grace-late", d).ok, true, JSON.stringify(validateStep("grace-late", d).errors));
});

/* ─── BUG-010: allowed late count — whole numbers with a clear message ─── */
test("BUG-010: allowed late count accepts whole numbers and rejects the rest with a message", () => {
  const d = createDefaultPolicyDraft();
  for (const good of [0, 4, 31]) {
    d.graceLate.allowedLateCount = good;
    assert.equal(
      validateStep("grace-late", d).errors.allowedLateCount,
      undefined,
      `${good} lates per month is a valid whole number`,
    );
  }
  for (const bad of [2.5, 0.5, -1, 45]) {
    d.graceLate.allowedLateCount = bad;
    assert.match(
      validateStep("grace-late", d).errors.allowedLateCount ?? "",
      /whole number between 0 and 31/,
      `allowed late count ${bad} must be rejected with a clear message`,
    );
  }
});

test("step 3 validation: early login/out buffers must be 0-240 minutes (change 3)", () => {
  const d = createDefaultPolicyDraft();
  d.early.earlyLoginBufferMinutes = -5;
  assert.ok(validateStep("grace-late", d).errors.earlyLoginBufferMinutes);
  d.early.earlyLoginBufferMinutes = 300;
  assert.ok(validateStep("grace-late", d).errors.earlyLoginBufferMinutes);
  d.early.earlyLoginBufferMinutes = 30;

  d.early.earlyLogoutBufferMinutes = 300;
  assert.ok(validateStep("grace-late", d).errors.earlyLogoutBufferMinutes);
  d.early.earlyLogoutBufferMinutes = 30;
  assert.equal(validateStep("grace-late", d).ok, true);
});

/* ─── change 4: Working Hours & Evaluation ─── */
test("step 4 defaults: lunch break field with Included/Excluded; no early-checkout field", () => {
  const d = createDefaultPolicyDraft();
  assert.equal(d.workingHours.policyBreakMinutes, 30);
  assert.equal(d.workingHours.breakType, "Excluded");
  assert.equal("earlyCheckoutAction" in d.workingHours, false, "early checkout field removed");
  assert.equal(d.workingHours.minFullDayMinutes, 480);
  assert.equal(d.workingHours.halfDayMinutes, 240);
  assert.equal(d.workingHours.lopWeightHalfDay, 0.5);
  assert.equal(d.workingHours.singlePunchHandling, "Absent");
  assert.equal(d.workingHours.crossMidnightAttribution, "Shift start (business date)");
  assert.equal(d.workingHours.insertBreakWithoutPunch, true);
  assert.equal(d.workingHours.bothPunchesRequired, true);
});

test("step 4 validation: break type must be Included or Excluded", () => {
  const d = createDefaultPolicyDraft();
  (d.workingHours as unknown as { breakType: string }).breakType = "Unpaid";
  assert.ok(validateStep("working-hours", d).errors.breakType);
  d.workingHours.breakType = "Included";
  assert.equal(validateStep("working-hours", d).ok, true);
});

test("step 4 validation: half-day below full-day; LOP weight 0-1", () => {
  const d = createDefaultPolicyDraft();
  d.workingHours.halfDayMinutes = 480;
  assert.ok(validateStep("working-hours", d).errors.halfDayMinutes);
  d.workingHours.halfDayMinutes = 240;
  d.workingHours.lopWeightHalfDay = 1.5;
  assert.ok(validateStep("working-hours", d).errors.lopWeightHalfDay);
});

/* ─── BUG_012: half-day above full-day shows the exact message ─── */
test("BUG_012: full-day 480 + half-day 500 is blocked with the exact message", () => {
  const d = createDefaultPolicyDraft();
  d.workingHours.minFullDayMinutes = 480;
  d.workingHours.halfDayMinutes = 500;
  const r = validateStep("working-hours", d);
  assert.equal(r.ok, false);
  assert.equal(
    r.errors.halfDayMinutes,
    "Half-day threshold must be less than minimum full-day",
  );
});

/* ─── BUG_013: cleared Step-4 fields say "This field is required" ─── */
test("BUG_013: a cleared Step-4 number field reports 'This field is required'", () => {
  const d = createDefaultPolicyDraft();
  for (const field of ["minFullDayMinutes", "halfDayMinutes", "policyBreakMinutes"]) {
    const fresh = createDefaultPolicyDraft();
    fresh.workingHours[field as keyof typeof fresh.workingHours] = Number.NaN as never;
    const r = validateStep("working-hours", fresh);
    assert.equal(
      r.errors[field],
      "This field is required",
      `${field} cleared (NaN committed) must say 'This field is required'`,
    );
  }
  // the draft itself stays untouched
  assert.equal(Number.isNaN(d.workingHours.minFullDayMinutes), false);
});

/* ─── BUG_014: OT buffer — clear message for every wrong value ─── */
test("BUG_014: OT buffer rejects -1 / 2.5 / empty with clear messages", () => {
  const d = createDefaultPolicyDraft();
  for (const bad of [-1, 2.5, 9999]) {
    d.overtime.otBufferMinutes = bad;
    assert.match(
      validateStep("overtime", d).errors.otBufferMinutes ?? "",
      /whole number between 0 and 240 minutes/,
      `OT buffer ${bad} must be rejected with the whole-number message`,
    );
  }
  d.overtime.otBufferMinutes = Number.NaN; // cleared field
  assert.equal(validateStep("overtime", d).errors.otBufferMinutes, "This field is required");
  d.overtime.otBufferMinutes = 60;
  assert.equal(validateStep("overtime", d).errors.otBufferMinutes, undefined);
});

/* ─── BUG_015: daily > weekly OT threshold — exact message ─── */
test("BUG_015: daily 3000 / weekly 2880 shows the exact message", () => {
  const d = createDefaultPolicyDraft();
  d.overtime.dailyThresholdMinutes = 3000;
  d.overtime.weeklyThresholdMinutes = 2880;
  assert.equal(
    validateStep("overtime", d).errors.dailyThresholdMinutes,
    "Daily OT threshold cannot be more than weekly threshold",
  );
});

/* ─── BUG_016: overtime multiplier — message with allowed values ─── */
test("BUG_016: overtime multiplier wrong values get messages, cleared says required", () => {
  const d = createDefaultPolicyDraft();
  for (const bad of [0, -1, 5]) {
    d.overtime.multiplier = bad;
    assert.match(
      validateStep("overtime", d).errors.multiplier ?? "",
      /must be between 0\.5 and 4/,
      `multiplier ${bad} must show the allowed values`,
    );
  }
  d.overtime.multiplier = Number.NaN; // empty / abc
  assert.equal(validateStep("overtime", d).errors.multiplier, "This field is required");
  d.overtime.multiplier = 2;
  assert.equal(validateStep("overtime", d).errors.multiplier, undefined);
});

/* ─── change 5: Overtime ─── */
test("step 5 defaults: no second-meal fields; comp-off conversion option set changed", () => {
  const d = createDefaultPolicyDraft();
  assert.equal("secondMealMinutes" in d.overtime, false, "second-meal minutes removed");
  assert.equal("secondMealDeduction" in d.overtime, false, "second-meal toggle removed");
  assert.equal(d.overtime.otBufferMinutes, 60);
  assert.equal(d.overtime.calculationMethod, "Time beyond shift end (+ buffer)");
  assert.equal(d.overtime.appliesTo, "Workers only (staff get comp-off)");
  assert.equal(d.overtime.dailyThresholdMinutes, 480);
  assert.equal(d.overtime.weeklyThresholdMinutes, 2880);
  assert.equal(d.overtime.multiplier, 2);
  assert.equal(d.overtime.preApprovalRequired, "Yes — OT request before working");
  assert.equal(d.overtime.compOffExpiry, "Same calendar year (no carry forward)");
  assert.equal(d.overtime.compOffConversion, "Convert OT to comp-off (staff)");
  assert.equal(d.overtime.ignorePreShiftWork, true);
});

test("comp-off conversion options: 'Split by grade' out, 'Discuss with Management' in (change 5)", () => {
  assert.ok(!(OPTION_SETS as Record<string, readonly string[]>).compOffConversion.includes("Split by grade"));
  assert.ok(OPTION_SETS.compOffConversion.includes("Discuss with Management"));
  assert.ok(OPTION_SETS.compOffConversion.includes("Convert OT to comp-off (staff)"));
  assert.ok(OPTION_SETS.compOffConversion.includes("Pay all OT"));
});

test("versionStatus option set removed with the field (change 1)", () => {
  assert.equal("versionStatus" in OPTION_SETS, false);
});

test("step 5 validation: daily→weekly rejected; multiplier range", () => {
  const d = createDefaultPolicyDraft();
  d.overtime.dailyThresholdMinutes = 3000;
  let r = validateStep("overtime", d);
  assert.ok(r.errors.dailyThresholdMinutes);
  assert.ok(String(r.errors.dailyThresholdMinutes).includes("weekly"));

  d.overtime.dailyThresholdMinutes = 480;
  d.overtime.multiplier = 5;
  r = validateStep("overtime", d);
  assert.ok(r.errors.multiplier);
});

/* ─── change 6: Weekend rules ─── */
test("step 6 defaults: offDays is a free day-selection array; no fixed pattern field", () => {
  const d = createDefaultPolicyDraft();
  assert.deepEqual(d.weekend.offDays, ["Saturday", "Sunday"]);
  assert.equal("weeklyOffPattern" in d.weekend, false, "fixed pattern field removed");
  assert.equal(d.weekend.weekStartsOn, "Monday");
  assert.equal(d.weekend.worksOnWeekOffAction, "Convert to comp-off");
  assert.equal(d.weekend.weekOffOtMultiplier, 2);
  assert.equal(d.weekend.minMinutesForWeekOffWork, 240);
  assert.equal(d.weekend.compOffCreditFullDay, 1);
  assert.equal(d.weekend.compOffValidity, "Same calendar year (no carry forward)");
  assert.equal(d.weekend.weekOffWorkApproval, "Manager approval before work");
  assert.equal(d.weekend.countTowardWeeklyOt, true);
  assert.equal(d.weekend.showExtraPresentInMuster, true);
  assert.equal(d.weekend.holidayOnWeekOffClaim, false);
});

test("week starts on: every day of the week is selectable (change 6)", () => {
  for (const day of WEEK_DAYS) {
    assert.ok(OPTION_SETS.weekStartsOn.includes(day), `${day} must be selectable`);
  }
});

test("step 6 validation: offDays entries must be real day names; empty (all working) allowed", () => {
  const d = createDefaultPolicyDraft();
  d.weekend.offDays = ["Funday"];
  assert.ok(validateStep("weekend", d).errors.offDays);

  d.weekend.offDays = []; // all days working — valid rotational choice
  assert.equal(validateStep("weekend", d).ok, true);

  d.weekend.offDays = ["Wednesday", "Saturday"]; // rotational mid-week off
  assert.equal(validateStep("weekend", d).ok, true);
});

/* ─── BUG_017: every day cannot be a weekly off ─── */
test("BUG_017: all seven days as weekly off is blocked with a clear message", () => {
  const d = createDefaultPolicyDraft();
  d.weekend.offDays = [...WEEK_DAYS];
  const r = validateStep("weekend", d);
  assert.equal(r.ok, false);
  assert.equal(
    r.errors.offDays,
    "At least one working day is required — every day cannot be a weekly off",
  );

  // one working day left is fine
  d.weekend.offDays = WEEK_DAYS.slice(0, 6);
  assert.equal(validateStep("weekend", d).ok, true);

  // and the block also guards Save / the server (validateAll path)
  d.weekend.offDays = [...WEEK_DAYS];
  d.name = "P";
  d.effectiveFrom = "2026-12-01";
  d.document = { name: "policy.pdf", size: 1024 };
  assert.ok(validateAll(d).errors["weekend.offDays"]);
});

test("step 6 validation: weekStartsOn must be a real day", () => {
  const d = createDefaultPolicyDraft();
  (d.weekend as unknown as { weekStartsOn: string }).weekStartsOn = "Someday";
  assert.ok(validateStep("weekend", d).errors.weekStartsOn);
});

/* ─── BUG_019: wrong Step-6 numbers get messages; cleared says required ─── */
test("BUG_019: Step-6 number fields — required on empty, range on wrong values", () => {
  const d = createDefaultPolicyDraft();
  for (const field of ["weekOffOtMultiplier", "minMinutesForWeekOffWork", "compOffCreditFullDay"] as const) {
    const fresh = createDefaultPolicyDraft();
    fresh.weekend[field] = Number.NaN; // cleared field
    assert.equal(
      validateStep("weekend", fresh).errors[field],
      "This field is required",
      `${field} cleared must say 'This field is required'`,
    );
  }
  d.weekend.weekOffOtMultiplier = -1;
  assert.match(validateStep("weekend", d).errors.weekOffOtMultiplier ?? "", /must be between 0\.5 and 4/);
  d.weekend.weekOffOtMultiplier = 2;
  d.weekend.minMinutesForWeekOffWork = 0;
  assert.match(validateStep("weekend", d).errors.minMinutesForWeekOffWork ?? "", /must be between 1 and 1440/);
});

/* ─── BUG_020: minutes credited per day — only 1 to 1440 minutes ─── */
test("BUG_020: minutes credited per day accepts 1-1440 only, with messages", () => {
  const d = createDefaultPolicyDraft();
  for (const bad of [0, -1, 2000]) {
    d.autoPresent.minutesCreditedPerDay = bad;
    assert.match(
      validateStep("auto-present", d).errors.minutesCreditedPerDay ?? "",
      /must be between 1 and 1440 minutes/,
      `minutes credited ${bad} must be rejected with the range message`,
    );
  }
  d.autoPresent.minutesCreditedPerDay = Number.NaN; // abc / empty
  assert.equal(validateStep("auto-present", d).errors.minutesCreditedPerDay, "This field is required");
  for (const good of [1, 480, 1440]) {
    d.autoPresent.minutesCreditedPerDay = good;
    assert.equal(validateStep("auto-present", d).errors.minutesCreditedPerDay, undefined);
  }
});

/* ─── change 7: Auto-Present (unchanged model) ─── */
test("step 7 defaults and validation unchanged", () => {
  const d = createDefaultPolicyDraft();
  assert.equal(d.autoPresent.minutesCreditedPerDay, 480);
  assert.equal(d.autoPresent.backfillWindowDays, 30);
  assert.equal(d.autoPresent.generationTime, "23:30");
  assert.equal(d.autoPresent.lateMarks, "Exempt from late marks");
  assert.equal(d.autoPresent.overtime, "No overtime");
  assert.equal(d.autoPresent.onLeaveTour, "Leave entry wins over auto-present");
  assert.equal(d.autoPresent.regularisationWindowDays, "7");
  assert.equal(d.autoPresent.notify, "Yes — monthly summary + exceptions");
  assert.equal(d.autoPresent.autoMarkAbsentOnJobFail, true);
  assert.equal(d.autoPresent.skipHolidaysWeekOffs, true);

  d.autoPresent.generationTime = "25:99";
  assert.ok(validateStep("auto-present", d).errors.generationTime);
  d.autoPresent.generationTime = "23:30";
  d.autoPresent.backfillWindowDays = 400;
  assert.ok(validateStep("auto-present", d).errors.backfillWindowDays);
});

/* ─── BUG_021: back-fill window — clear message for -1 / abc / empty ─── */
test("BUG_021: back-fill window rejects -1/abc/empty with clear messages", () => {
  const d = createDefaultPolicyDraft();
  d.autoPresent.backfillWindowDays = -1;
  assert.equal(
    validateStep("auto-present", d).errors.backfillWindowDays,
    "Back-fill window must be between 0 and 365 days",
    "-1 is rejected with the range message",
  );
  d.autoPresent.backfillWindowDays = Number.NaN; // abc / cleared
  assert.equal(
    validateStep("auto-present", d).errors.backfillWindowDays,
    "This field is required",
    "cleared or unparseable input says 'This field is required'",
  );
  for (const good of [0, 30, 365]) {
    d.autoPresent.backfillWindowDays = good;
    assert.equal(validateStep("auto-present", d).errors.backfillWindowDays, undefined);
  }
  d.autoPresent.backfillWindowDays = 366;
  assert.equal(
    validateStep("auto-present", d).errors.backfillWindowDays,
    "Back-fill window must be between 0 and 365 days",
  );
  /* server-side path: validateAll covers the same rule */
  d.autoPresent.backfillWindowDays = -1;
  assert.match(validateAll(d).errors["auto-present.backfillWindowDays"] ?? "", /between 0 and 365/);
});

/* ─── BUG_022: Review shows branch/department/shift/employee names, not IDs ─── */
test("BUG_022: review resolves scope IDs to names via lookups", () => {
  const d = createDefaultPolicyDraft();
  d.scope.branchRequired = true;
  d.scope.departmentRequired = true;
  d.scope.locationId = "cmwvrowy200052cu86yruhlni";
  d.scope.departmentId = "cmwx0aaa00006zu86yruhlni2";
  d.scope.shiftId = "cmwy1bbb00007zu86yruhlni3";
  d.scope.employeeExceptionId = "cmwz2ccc00008zu86yruhlni4";

  const lookups = reviewNameLookupsFromOptions({
    locations: [
      { value: SCOPE_ALL, label: "All locations" },
      { value: "cmwvrowy200052cu86yruhlni", label: "Hyderabad — HITEC City" },
    ],
    departments: [
      { value: SCOPE_ALL, label: "All departments" },
      { value: "cmwx0aaa00006zu86yruhlni2", label: "Engineering" },
    ],
    shifts: [
      { value: SCOPE_ALL, label: "All shifts" },
      { value: "cmwy1bbb00007zu86yruhlni3", label: "General (09:30-18:30)" },
    ],
    employees: [
      { value: "", label: "None — apply to the scope above" },
      { value: "cmwz2ccc00008zu86yruhlni4", label: "Aarav Sharma — EMP001" },
    ],
  });

  const sections = summarizeForReview(d, lookups);
  const applicability = sections.find((s) => s.title === "Policy applicability");
  const row = (label: string) => applicability?.fields.find((f) => f.label === label)?.value;
  assert.equal(row("Branch/Location"), "Hyderabad — HITEC City (applied in rule validation)");
  assert.equal(row("Department"), "Engineering (applied in rule validation)");
  assert.equal(row("Shift"), "General (09:30-18:30)");
  assert.equal(row("Employee exception"), "Aarav Sharma — EMP001");

  /* without lookups the raw id survives (option lists failed to load) */
  const raw = summarizeForReview(d);
  const rawRow = (label: string) =>
    raw.find((s) => s.title === "Policy applicability")?.fields.find((f) => f.label === label)?.value;
  assert.equal(rawRow("Branch/Location"), "cmwvrowy200052cu86yruhlni (applied in rule validation)");

  /* wildcard selections keep their All/None labels */
  const d2 = createDefaultPolicyDraft();
  const wild = summarizeForReview(d2, lookups);
  const wildRow = (label: string) =>
    wild.find((s) => s.title === "Policy applicability")?.fields.find((f) => f.label === label)?.value;
  assert.equal(wildRow("Branch/Location"), "All branches");
  assert.equal(wildRow("Employee exception"), "None — apply to the scope above");
});

/* ─── BUG_023: double-clicked Save must not create a second version ─── */
test("BUG_023: identical save payload matches the stored row — duplicate detectable server-side", () => {
  const draft = createDefaultPolicyDraft();
  draft.name = "Hyderabad Policy";
  const payload = JSON.parse(JSON.stringify(buildSavePayload(draft))) as Record<string, unknown>;

  /* the row exactly as the POST route serializes it */
  const row = {
    name: String(payload.name ?? "").trim(),
    policyStatus: "Active",
    scopeJson: JSON.stringify(payload.scope ?? {}),
    graceLateJson: JSON.stringify({ ...(payload.graceLate as object), early: payload.early ?? {} }),
    workingHoursJson: JSON.stringify(payload.workingHours ?? {}),
    overtimeJson: JSON.stringify(payload.overtime ?? {}),
    weekendJson: JSON.stringify(payload.weekend ?? {}),
    autoPresentJson: JSON.stringify(payload.autoPresent ?? {}),
  };
  assert.equal(policyContentMatchesRow(payload, row), true, "double-clicked identical payload is recognized");

  const edited = { ...payload, name: "Hyderabad Policy (edited)" };
  assert.equal(policyContentMatchesRow(edited, row), false, "edited payload is not a duplicate");

  const reScope = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  (reScope.scope as Record<string, unknown>).locationId = "other-branch";
  assert.equal(policyContentMatchesRow(reScope, row), false, "changed scope is not a duplicate");

  /* round-trip: a save built from an edited draft never matches the old row */
  const draft2 = createDefaultPolicyDraft();
  draft2.name = "Hyderabad Policy";
  draft2.graceLate.gracePeriodMinutes = draft.graceLate.gracePeriodMinutes + 5;
  const payload2 = JSON.parse(JSON.stringify(buildSavePayload(draft2))) as Record<string, unknown>;
  assert.equal(policyContentMatchesRow(payload2, row), false, "changed grace period is not a duplicate");
});

/* ─── whole-draft validation drives the glowing Next button ─── */
test("default draft fails validation on exactly the new mandatory fields", () => {
  const d = createDefaultPolicyDraft();
  const r = validateAll(d);
  assert.deepEqual(
    Object.keys(r.errors).sort(),
    [
      "policy-info.document",
      "policy-info.effectiveFrom",
      "policy-info.name",
    ]
  );

  d.name = "Late Coming & OT Policy";
  d.effectiveFrom = "2026-12-01";
  d.document = { name: "policy.pdf", size: 2048 };
  d.scope.employmentType = "All types";
  d.scope.shiftId = "shift_1";
  assert.equal(validateAll(d).ok, true, JSON.stringify(validateAll(d).errors));
});

test("whole-draft: cleared All selections still block the wizard (All fix)", () => {
  const d = createDefaultPolicyDraft();
  d.name = "P";
  d.effectiveFrom = "2026-12-01";
  d.document = { name: "policy.pdf", size: 2048 };
  d.scope.employmentType = "";
  d.scope.shiftId = "";
  const r = validateAll(d);
  assert.ok(r.errors["applicability.employmentType"]);
  assert.ok(r.errors["applicability.shiftId"]);
});

test("unknown step key validates as ok (defensive)", () => {
  const r = validateStep("nope", createDefaultPolicyDraft());
  assert.equal(r.ok, true);
});

/* ─── unit conversion (unchanged) ─── */
test("minutes <-> hours conversion used by the segmented toggles", () => {
  assert.equal(minutesToHoursDisplay(480), "8");
  assert.equal(minutesToHoursDisplay(90), "1.5");
  assert.equal(hoursInputToMinutes("8"), 480);
  assert.equal(hoursInputToMinutes("4.5"), 270);
  assert.equal(hoursInputToMinutes("bad"), null);
});

/* ─── immutable versioning (unchanged) ─── */
test("nextVersion bumps the numeric suffix", () => {
  assert.equal(nextVersion(null), "v1");
  assert.equal(nextVersion("v1"), "v2");
  assert.equal(nextVersion("v9"), "v10");
});

test("nextPolicyCode auto-assigns the next free APR code", () => {
  assert.equal(nextPolicyCode([]), "APR-001");
  assert.equal(nextPolicyCode(["APR-001", "APR-009"]), "APR-010");
});

/* ─── save payload ─── */
test("buildSavePayload: early section serialises separately; scope carries required-toggles", () => {
  const d = createDefaultPolicyDraft();
  d.name = "P";
  d.effectiveFrom = "2026-12-01";
  d.document = { name: "policy.pdf", size: 2048 };
  d.scope.employmentType = "Full-time";
  d.scope.shiftId = "s1";
  d.scope.locationId = "br_1";
  d.scope.branchRequired = true;
  d.scope.departmentRequired = true;

  const p = buildSavePayload(d);
  assert.deepEqual(p.early, d.early);
  assert.ok(!("early" in p.graceLate), "early lives at payload top level");
  assert.equal((p.scope as Record<string, unknown>).branchRequired, true);
  assert.equal((p.scope as Record<string, unknown>).departmentRequired, true);
  assert.equal((p.scope as Record<string, unknown>).gradeRequired, false);
  assert.equal(p.effectiveTo, null);
  assert.equal(p.documentName, "policy.pdf");
  assert.equal(p.documentSize, 2048);
  assert.deepEqual(p.weekend.offDays, ["Saturday", "Sunday"]);
  assert.equal("versionStatus" in p, false);
});

/* ─── change 8: review summary reflects every change ─── */
test("summarizeForReview: titles, removed fields, renamed labels, new sections", () => {
  const d = createDefaultPolicyDraft();
  d.name = "P";
  d.effectiveFrom = "2026-12-01";
  d.document = { name: "policy.pdf", size: 2048 };
  d.scope.employmentType = "Full-time";
  d.scope.shiftId = "s1";

  const sections = summarizeForReview(d);
  assert.equal(sections.length, 7);

  const s1 = sections[0];
  assert.equal(s1.title, "Policy Information");
  assert.ok(!s1.fields.some((f) => f.label === "Status"), "no Status row (change 1)");
  assert.ok(s1.fields.some((f) => f.label === "Policy document" && f.value.includes("policy.pdf")));

  const s2 = sections[1];
  assert.ok(!s2.fields.some((f) => f.label === "Organisation / company"), "no company row (change 2)");
  assert.ok(s2.fields.some((f) => f.label === "Branch/Location"), "renamed label (change 2)");
  assert.ok(s2.fields.some((f) => f.label === "Grade"), "renamed label (change 2)");
  assert.ok(s2.fields.some((f) => f.label === "Employment type" && f.value === "Full-time"));
  assert.ok(s2.fields.some((f) => f.label === "Shift" && f.value === "s1"));

  const s3 = sections[2];
  assert.equal(s3.title, "Grace, Late and Early Logs"); // change 3
  assert.ok(s3.fields.some((f) => f.label.includes("Early login buffer")));
  assert.ok(s3.fields.some((f) => f.label.includes("Early logout action")));

  const s4 = sections[3];
  assert.ok(s4.fields.some((f) => f.label.includes("Lunch break")), "renamed label (change 4)");
  assert.ok(!s4.fields.some((f) => f.label.includes("Early checkout")), "removed row (change 4)");

  const s5 = sections[4];
  assert.ok(!s5.fields.some((f) => f.label.includes("Second-meal")), "removed rows (change 5)");
  assert.ok(s5.fields.some((f) => f.label === "Comp-off conversion"));

  const s6 = sections[5];
  assert.ok(s6.fields.some((f) => f.label === "Weekly off days"), "free selection row (change 6)");
  assert.ok(s6.fields.some((f) => f.label === "Week starts on"));

  for (const s of sections) for (const f of s.fields) assert.ok(String(f.value).length > 0, f.label);
});

/* ─── load: saved rows map back into the new draft shape ─── */
test("draftFromSaved: new-format row round-trips", () => {
  const saved = {
    policyCode: "APR-001",
    version: "v2",
    name: "Late Coming & OT Policy",
    policyStatus: "Active",
    effectiveFrom: "2026-12-01",
    effectiveTo: null,
    description: "desc",
    documentName: "policy.pdf",
    documentSize: 2048,
    scope: { employmentType: "Full-time", shiftId: "s1", branchRequired: true, locationId: "br_1" },
    graceLate: { gracePeriodMinutes: 7, timeUnit: "hours" },
    early: { earlyLoginBufferMinutes: 45, earlyLogoutAction: "No deduction" },
    workingHours: { breakType: "Included", policyBreakMinutes: 45 },
    overtime: { multiplier: 1.5, compOffConversion: "Discuss with Management" },
    weekend: { offDays: ["Monday", "Thursday"], weekStartsOn: "Sunday" },
    autoPresent: { generationTime: "22:00" },
  };
  const d = draftFromSaved(saved);
  assert.equal(d.policyCode, "APR-001");
  assert.equal(d.document?.name, "policy.pdf");
  assert.equal(d.scope.branchRequired, true);
  assert.equal(d.scope.employmentType, "Full-time");
  assert.equal(d.graceLate.gracePeriodMinutes, 7);
  assert.equal(d.graceLate.timeUnit, "hours");
  assert.equal(d.early.earlyLoginBufferMinutes, 45);
  assert.equal(d.early.earlyLogoutAction, "No deduction");
  assert.equal(d.workingHours.breakType, "Included");
  assert.equal(d.overtime.compOffConversion, "Discuss with Management");
  assert.deepEqual(d.weekend.offDays, ["Monday", "Thursday"]);
  assert.equal(d.weekend.weekStartsOn, "Sunday");
  assert.equal(d.autoPresent.generationTime, "22:00");
});

test("draftFromSaved: GET-row shape (early nested inside graceLate) is lifted out", () => {
  const getRow = {
    policyCode: "APR-002",
    version: "v1",
    name: "Nested",
    policyStatus: "Active",
    effectiveFrom: "2026-12-01",
    effectiveTo: null,
    description: "",
    documentName: "p.pdf",
    documentSize: 10,
    scope: { employmentType: "Contract", shiftId: "s2" },
    /* API stores early inside graceLateJson — no top-level early key */
    graceLate: { gracePeriodMinutes: 10, early: { earlyLoginBufferMinutes: 60 } },
    workingHours: {},
    overtime: {},
    weekend: { offDays: ["Friday"] },
    autoPresent: {},
  };
  const d = draftFromSaved(getRow);
  assert.equal(d.graceLate.gracePeriodMinutes, 10);
  assert.equal("early" in (d.graceLate as unknown as Record<string, unknown>), false, "nested early lifted out");
  assert.equal(d.early.earlyLoginBufferMinutes, 60);
  assert.equal(d.early.earlyLogoutBufferMinutes, 30, "rest stays default");
});

test("draftFromSaved: legacy row (v1 format) maps gracefully", () => {
  const legacy = {
    policyCode: "APR-001",
    version: "v1",
    name: "Old policy",
    policyStatus: "Active",
    versionStatus: "Active",
    effectiveFrom: "2026-11-01",
    effectiveTo: null,
    description: "",
    documentName: null,
    documentSize: null,
    scope: { companyId: "c1" },
    graceLate: { gracePeriodMinutes: 5 }, // no timeUnit, no early
    workingHours: { breakType: "Unpaid" }, // legacy value
    overtime: { secondMealMinutes: 23 },   // legacy key ignored
    weekend: { weeklyOffPattern: "Sunday only" }, // legacy pattern
    autoPresent: {},
  };
  const d = draftFromSaved(legacy);
  assert.equal(d.graceLate.timeUnit, "minutes");
  assert.equal(d.early.earlyLoginBufferMinutes, 30, "early falls back to defaults");
  assert.equal(d.workingHours.breakType, "Excluded", "legacy Unpaid → Excluded");
  assert.equal("secondMealMinutes" in d.overtime, false, "legacy key dropped");
  assert.deepEqual(d.weekend.offDays, ["Sunday"], "legacy pattern derived to offDays");
  // legacy row is missing the new mandatory fields → validation flags them
  const r = validateAll(d);
  assert.ok(r.errors["policy-info.document"]);
  // legacy empty scope normalises to the All selections (All-option fix),
  // so applicability no longer blocks editing a legacy row
  assert.equal(d.scope.employmentType, "All types");
  assert.equal(d.scope.shiftId, SCOPE_ALL);
  assert.ok(!r.errors["applicability.employmentType"]);
  assert.ok(!r.errors["applicability.shiftId"]);
});
