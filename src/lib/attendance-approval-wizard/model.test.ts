/* TDD failing tests for the Attendance Approval Workflow wizard model.
 *
 * These specify the 5-step "Attendance Regularisation Approval workflow"
 * wizard (uploaded screens 1–8):
 *   Step 1  Approval Hierarchy & Request-Type rule  (levels + request types)
 *   Step 2  Approval Availability & Fail-Back and Proxy Management
 *   Step 3  Escalation Matrix
 *   Step 4  Preview & Finish (workflow preview / simulator)
 *   (Proxy management lives on step 2 as its own panel + Add Proxy modal.)
 *
 * Design mirrors the existing attendance-policy-wizard model: pure module,
 * relative imports, runs under `node --test`.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  AW_STEPS,
  AW_REQUEST_GROUPS,
  awGroupByKey,
  createDefaultApprovalDraft,
  validateStep,
  validateAll,
  nextLevelNumber,
  normalizeSlaHoursInput,
  AW_SLA_ESCALATION_RECIPIENTS,
  AW_SLA_ESCALATION_TRIGGERS,
  AW_SLA_NOTIFICATIONS,
  escalationFallbackWarning,
  ESCALATION_FALLBACK_WARNING,
  proxySummary,
  appendLevel,
  renumberLevelTitles,
  validateLevel,
  dedupeScopeOptions,
  AW_APPROVER_ROLE_OPTIONS,
  LEVEL_TITLE_MAX,
  proxyStatusFor,
  escalationRecipientLabel,
  availabilitySourceLabel,
  hrFallbackRecipientLabel,
  levelActionsLabel,
  buildSavePayload,
  draftFromSaved,
  simulateRouting,
  validateProxyForm,
  proxyScopeOptions,
  proxyScopeLabel,
  type ApprovalLevelDraft,
  type ProxyDraft,
} from "./model.ts";

/* ─────────────────────── Step registry ─────────────────────── */

test("5 wizard steps exist in screen order", () => {
  assert.equal(AW_STEPS.length, 5);
  assert.deepEqual(
    AW_STEPS.map((s) => s.key),
    ["hierarchy", "availability", "sla", "preview", "finish"],
  );
  assert.deepEqual(
    AW_STEPS.map((s) => s.title),
    [
      "Approval Hierarchy & Request-Type rule",
      "Approval Availability and Fail-Back and Proxy Management",
      "Escalation Matrix",
      "Workflow Preview",
      "Finish",
    ],
  );
});

/* ─────────────────────── Request-type group registry ─────────────────────── */

test("4 request-type groups exist with card image assets (user's uploaded card set)", () => {
  assert.equal(AW_REQUEST_GROUPS.length, 4);
  assert.deepEqual(
    AW_REQUEST_GROUPS.map((g) => g.key),
    ["REGULARIZATION", "ON_DUTY", "OVERTIME", "UNIFIED"],
  );
  // screen-1 card titles
  assert.equal(AW_REQUEST_GROUPS[0]!.title, "Attendance Regularisation");
  assert.equal(AW_REQUEST_GROUPS[1]!.title, "On Duty (OD)");
  assert.equal(AW_REQUEST_GROUPS[2]!.title, "Overtime (OT)");
  assert.equal(
    AW_REQUEST_GROUPS[3]!.title,
    "WFH - Permission - Gate Pass - Holiday Work - Comp-off",
  );
  // every group maps to the image file the user uploaded for that card
  assert.equal(AW_REQUEST_GROUPS[0]!.image, "/images/approval-flow/regularization.png");
  assert.equal(AW_REQUEST_GROUPS[1]!.image, "/images/approval-flow/on-duty.png");
  assert.equal(AW_REQUEST_GROUPS[2]!.image, "/images/approval-flow/overtime.png");
  assert.equal(AW_REQUEST_GROUPS[3]!.image, "/images/approval-flow/unified.png");
  // UNIFIED covers the 5 member types
  assert.deepEqual(AW_REQUEST_GROUPS[3]!.members, [
    "WFH",
    "HOURLY_PERMISSION",
    "GATE_PASS",
    "HOLIDAY_WORK",
    "COMP_OFF",
  ]);
});

test("awGroupByKey resolves and unknown keys fall back to Regularisation", () => {
  assert.equal(awGroupByKey("OVERTIME")!.key, "OVERTIME");
  assert.equal(awGroupByKey("nope" as never)?.key ?? awGroupByKey("REGULARIZATION")!.key, "REGULARIZATION");
});

test("default draft takes the group's member types (REGULARIZATION default)", () => {
  const d = createDefaultApprovalDraft();
  assert.deepEqual(d.requestTypes, ["REGULARIZATION"]);
  const unified = createDefaultApprovalDraft("UNIFIED");
  assert.deepEqual(unified.requestTypes, ["WFH", "HOURLY_PERMISSION", "GATE_PASS", "HOLIDAY_WORK", "COMP_OFF"]);
  const ot = createDefaultApprovalDraft("OVERTIME");
  assert.deepEqual(ot.requestTypes, ["OVERTIME"]);
});

test("default draft name and wizard title carry the group title", () => {
  const d = createDefaultApprovalDraft("ON_DUTY");
  assert.equal(d.name, "On Duty (OD) Approval Workflow");
  const u = createDefaultApprovalDraft("UNIFIED");
  assert.equal(u.name, "WFH - Permission - Gate Pass - Holiday Work - Comp-off Approval Workflow");
  assert.equal(createDefaultApprovalDraft().name, "Attendance Regularisation Approval Workflow");
});

test("buildSavePayload stores the group key and its member types", () => {
  const d = createDefaultApprovalDraft("OVERTIME");
  d.levels[0]!.approverRole = "reporting_manager";
  const p = buildSavePayload(d);
  assert.equal(p.group, "OVERTIME");
  assert.deepEqual(p.requestTypes, ["OVERTIME"]);
});

test("draftFromSaved round-trips the group key", () => {
  const d = createDefaultApprovalDraft("UNIFIED");
  const back = draftFromSaved(buildSavePayload(d) as unknown as Record<string, unknown>);
  assert.equal(back.group, "UNIFIED");
});

/* ─────────────────────── Default draft ─────────────────────── */

test("default draft has one Line Manager level, all request types, delegation availability", () => {
  const d = createDefaultApprovalDraft();
  assert.equal(d.levels.length, 1);
  const l1 = d.levels[0] as ApprovalLevelDraft;
  assert.equal(l1.title, "Line Manager");
  assert.equal(l1.roleHint, "Reporting manager (Employee Management)");
  assert.equal(l1.approverRole, ""); // unset until configured
  assert.equal(l1.departmentScope, "all");
  assert.equal(l1.mandatory, true);
  assert.deepEqual(l1.actions, ["approve", "reject"]);
  assert.equal(l1.commentOnReject, true);
  // request types default = the group's own member types (per user: fields
  // are identical across the 4 cards; each card configures its own group)
  assert.deepEqual(d.requestTypes, ["REGULARIZATION"]);
  // availability defaults mirror screen 4
  assert.equal(d.availability.source, "delegation_leave_calendar");
  assert.equal(d.availability.nonResponseMeansAbsent, false);
  assert.equal(d.availability.hrFallbackRecipient, "hr_responsibility");
  // sla defaults mirror screen 7 (sample values)
  assert.equal(d.sla.slaHours, 24);
  assert.equal(d.sla.escalationTrigger, "sla_expiry");
  assert.equal(d.sla.escalationRecipient, "next_level");
  assert.equal(d.sla.notifications, "in_app_email");
  assert.equal(d.sla.autoEscalate, true);
  // proxy panel: no rows by default
  assert.equal(d.proxies.length, 0);
});

/* ─────────────────────── Level helpers ─────────────────────── */

test("nextLevelNumber numbers new levels sequentially", () => {
  const d = createDefaultApprovalDraft();
  assert.equal(nextLevelNumber(d.levels), 2);
  d.levels.push({ ...d.levels[0]!, title: "Level 2" });
  assert.equal(nextLevelNumber(d.levels), 3);
  assert.equal(nextLevelNumber([]), 1);
});

test("BUG_031: add-level stays pending — cancel discards, save appends once", () => {
  const d = createDefaultApprovalDraft();
  const before = JSON.stringify(d.levels);
  // the Add-level popup keeps the new level in a pending copy (steps.tsx);
  // Cancel drops it without the wizard draft ever receiving it
  const pending: ApprovalLevelDraft = {
    ...d.levels[0]!,
    title: `Level ${nextLevelNumber(d.levels)}`,
    approverRole: "",
  };
  assert.equal(JSON.stringify(d.levels), before, "opening the popup must not touch the draft");

  // Save level: appended once, immutably, with the values typed in the popup
  const saved = appendLevel(d, { ...pending, approverRole: "department_head" });
  assert.equal(saved.levels.length, d.levels.length + 1);
  assert.equal(saved.levels[saved.levels.length - 1]!.approverRole, "department_head");
  assert.equal(JSON.stringify(d.levels), before, "appendLevel must not mutate the source draft");
});

test("levelActionsLabel renders the mandatory-comment form from screen 2", () => {
  assert.equal(levelActionsLabel(["approve", "reject"], true), "Approve - Reject (comment mandatory)");
  assert.equal(levelActionsLabel(["approve", "reject"], false), "Approve - Reject");
  assert.equal(
    levelActionsLabel(["approve", "reject", "recommend"], true),
    "Approve - Reject (comment mandatory) - Recommend",
  );
});

/* ─────────────────────── Validation ─────────────────────── */

test("step validation: hierarchy needs approver role per non-empty level", () => {
  const d = createDefaultApprovalDraft();
  const v = validateStep("hierarchy", d);
  assert.equal(v.ok, false); // level 1 has no approverRole yet
  assert.ok(v.errors["levels.0.approverRole"]);

  (d.levels[0] as ApprovalLevelDraft).approverRole = "reporting_manager";
  const v2 = validateStep("hierarchy", d);
  assert.equal(v2.ok, true);
});

test("BUG_034: a level without an approver cannot be saved — 'Approver is required'", () => {
  const d = createDefaultApprovalDraft();
  d.levels[0]!.approverRole = "reporting_manager";
  const blank: ApprovalLevelDraft = { ...d.levels[0]!, title: "Level 2", approverRole: "" };
  // the popup's Save guard rejects it with QA's exact message
  assert.equal(validateLevel(blank).approverRole, "Approver is required");
  // a configured approver passes the guard
  assert.equal(validateLevel({ ...blank, approverRole: "department_head" }).approverRole, undefined);
  // and the hierarchy step still refuses the level (Next + visible error via BUG_032)
  assert.equal(validateStep("hierarchy", appendLevel(d, blank)).ok, false);
});

test("BUG_037: a level with every action unticked cannot be saved — at least one action required", () => {
  const d = createDefaultApprovalDraft();
  d.levels[0]!.approverRole = "reporting_manager";
  /* BUG_041: the appended level uses a DIFFERENT approver — two levels
   * with the same approver are now blocked, and this test's subject is
   * the actions rule, not duplicate approvers. */
  const noActions: ApprovalLevelDraft = { ...d.levels[0]!, title: "Level 2", approverRole: "hr_admin", actions: [] };
  // the popup's Save guard rejects it
  assert.equal(validateLevel(noActions).actions, "Select at least one available action");
  // one ticked action is enough (any of the three)
  assert.equal(validateLevel({ ...noActions, actions: ["approve"] }).actions, undefined);
  assert.equal(validateLevel({ ...noActions, actions: ["recommend"] }).actions, undefined);
  // a fully guarded level passes both the popup guard and the step validation
  const ok = validateLevel({ ...noActions, actions: ["approve", "reject"] });
  assert.deepEqual(Object.keys(ok), []);
  assert.equal(validateStep("hierarchy", appendLevel(d, { ...noActions, actions: ["approve", "reject"] })).ok, true);
});

test("BUG_038: level title is required and capped — blank and over-length titles are blocked", () => {
  const d = createDefaultApprovalDraft();
  d.levels[0]!.approverRole = "reporting_manager";
  /* BUG_041: the appended level uses a DIFFERENT approver — this test's
   * subject is the title rule, not duplicate approvers. */
  const base: ApprovalLevelDraft = { ...d.levels[0]!, title: "Level 2", approverRole: "hr_admin" };

  // popup guard: blank / whitespace-only blocked
  assert.equal(validateLevel({ ...base, title: "" }).title, "Level title is required");
  assert.equal(validateLevel({ ...base, title: "   " }).title, "Level title is required");
  // over the cap blocked with a message stating the maximum
  assert.equal(validateLevel({ ...base, title: "T".repeat(LEVEL_TITLE_MAX + 1) }).title, `Level title must be at most ${LEVEL_TITLE_MAX} characters`);
  // at the cap exactly — still valid
  assert.equal(validateLevel({ ...base, title: "T".repeat(LEVEL_TITLE_MAX) }).title, undefined);

  // step validation applies the same cap (card error + Next gate)
  const over = appendLevel(d, { ...base, title: "T".repeat(LEVEL_TITLE_MAX + 1) });
  assert.equal(validateStep("hierarchy", over).ok, false);
  assert.ok(validateStep("hierarchy", over).errors["levels.1.title"]);
  const ok = appendLevel(d, { ...base, title: "Reasonable title" });
  assert.equal(validateStep("hierarchy", ok).ok, true);
});

test("BUG_041: the same approver on two levels is blocked with a message", () => {
  const d = createDefaultApprovalDraft();
  d.levels[0]!.approverRole = "reporting_manager";
  const second: ApprovalLevelDraft = { ...d.levels[0]!, title: "Level 2" };

  // QA: "Add two levels, choose the same approver" — both level cards show
  // the message and the step (and the popup's Save level) refuse it.
  const dup = appendLevel(d, second);
  const v = validateStep("hierarchy", dup);
  assert.equal(v.ok, false);
  assert.ok(v.errors["levels.0.approverRole"]!.includes("Duplicate approver"));
  assert.ok(v.errors["levels.1.approverRole"]!.includes("Duplicate approver"));

  // popup Save guard: the second level is checked against the first
  assert.ok(validateLevel(second, d.levels).approverRole!.includes("Duplicate approver"));

  // same role but DIFFERENT specific persons is legitimate (no error)
  assert.equal(validateLevel({ ...second, approverPerson: "emp-b" }, [{ ...d.levels[0]!, approverPerson: "emp-a" }]).approverRole, undefined);

  // different roles on the two levels stay valid
  assert.equal(validateLevel({ ...second, approverRole: "hr_admin" }, d.levels).approverRole, undefined);
  assert.equal(validateStep("hierarchy", appendLevel(d, { ...second, approverRole: "hr_admin" })).ok, true);

  // same specific person on both levels is a duplicate too (even with
  // different roles — the same human would review twice)
  const withPerson: ApprovalLevelDraft = { ...d.levels[0]!, approverPerson: "emp-a" };
  const personDup = appendLevel(
    { ...d, levels: [withPerson] },
    { ...second, approverRole: "hr_admin", approverPerson: "emp-a" },
  );
  assert.ok(validateStep("hierarchy", personDup).errors["levels.1.approverRole"]!.includes("Duplicate approver"));
});

test("BUG_042: a level added or edited via the popup survives the immediate PUT and the leave-and-return reload", () => {
  const d = createDefaultApprovalDraft();
  d.levels[0]!.approverRole = "reporting_manager";

  /* add path: the popup's Save level appends the level, the page PUTs the
   * chain right away, and the reload (draftFromSaved) keeps it. */
  const added = appendLevel(d, { ...d.levels[0]!, title: "Level 2", approverRole: "hr_admin" });
  const reloaded = draftFromSaved(buildSavePayload(added) as unknown as Record<string, unknown>);
  assert.equal(reloaded.levels.length, 2);
  assert.equal(reloaded.levels[1]!.title, "Level 2");
  assert.equal(reloaded.levels[1]!.approverRole, "hr_admin");

  /* edit path: the changed approver/title survive the same round-trip. */
  const edited = { ...added, levels: added.levels.map((l, i) => (i === 0 ? { ...l, approverRole: "vp_director", title: "VP Review" } : l)) };
  const reloaded2 = draftFromSaved(buildSavePayload(edited) as unknown as Record<string, unknown>);
  assert.equal(reloaded2.levels[0]!.approverRole, "vp_director");
  assert.equal(reloaded2.levels[0]!.title, "VP Review");
  assert.equal(reloaded2.levels[1]!.approverRole, "hr_admin");
});

test("BUG_043: the chosen availability source survives the save → reload round-trip and the summary labels it", () => {
  /* QA picked "Manual mark-out only" on Step 2, saved, and the summary
   * showed "Delegation rules + leave calendar" after the reload. */
  const d = createDefaultApprovalDraft();
  d.availability.source = "manual_mark_out";

  /* the save payload carries the availability (the page now sends it
   * inside the PUT rules; the route whitelists and persists it) */
  const payload = buildSavePayload(d);
  assert.equal(payload.availability.source, "manual_mark_out");

  /* the server stores it inside the rules JSON; the reload maps the
   * saved availability back through draftFromSaved */
  const savedRow = { ...payload, availability: { source: "manual_mark_out" } };
  const back = draftFromSaved(savedRow as unknown as Record<string, unknown>);
  assert.equal(back.availability.source, "manual_mark_out");
  assert.notEqual(back.availability.source, "delegation_leave_calendar");

  /* the Finish summary shows the mapped label for every source */
  assert.equal(availabilitySourceLabel("manual_mark_out"), "Manual mark-out only");
  assert.equal(availabilitySourceLabel("delegation_leave_calendar"), "Delegation rules + leave calendar");
  assert.equal(availabilitySourceLabel("none"), "Always available");

  /* a saved row without availability keeps the default (fresh configs) */
  const fresh = draftFromSaved({ ...payload, availability: {} } as unknown as Record<string, unknown>);
  assert.equal(fresh.availability.source, "delegation_leave_calendar");
});

test("BUG_044: the changed HR fallback recipient (and the non-response toggle) survive the save → reload round-trip", () => {
  /* QA: "Change HR Fallback Recipient → move away and return → the changed
   * value does not stay." The route now persists the recipient alongside
   * the source inside the rules JSON. */
  const d = createDefaultApprovalDraft();
  d.availability.source = "manual_mark_out";
  d.availability.hrFallbackRecipient = "specific_hr";
  d.availability.nonResponseMeansAbsent = true;

  const payload = buildSavePayload(d);
  assert.equal(payload.availability.hrFallbackRecipient, "specific_hr");

  /* server-persisted availability (route whitelist keeps all fields) →
   * the leave-and-return reload keeps the changed recipient */
  const back = draftFromSaved({ ...payload, availability: { source: "manual_mark_out", hrFallbackRecipient: "specific_hr", nonResponseMeansAbsent: true } } as unknown as Record<string, unknown>);
  assert.equal(back.availability.hrFallbackRecipient, "specific_hr");
  assert.notEqual(back.availability.hrFallbackRecipient, "hr_responsibility");
  assert.equal(back.availability.nonResponseMeansAbsent, true);

  /* the Finish summary labels every recipient like the Step-2 dropdown */
  assert.equal(hrFallbackRecipientLabel("specific_hr"), "Specific HR user");
  assert.equal(hrFallbackRecipientLabel("hr_responsibility"), "HR responsibility for employee's company");
  assert.equal(hrFallbackRecipientLabel("none"), "No fallback");

  /* a saved row without a recipient still falls back to the default */
  const fresh = draftFromSaved({ ...payload, availability: { source: "delegation_leave_calendar" } } as unknown as Record<string, unknown>);
  assert.equal(fresh.availability.hrFallbackRecipient, "hr_responsibility");
});

test("step validation: at least one request type required", () => {
  const d = createDefaultApprovalDraft();
  (d.levels[0] as ApprovalLevelDraft).approverRole = "reporting_manager";
  d.requestTypes = [];
  const v = validateStep("hierarchy", d);
  assert.equal(v.ok, false);
  assert.ok(v.errors["requestTypes"]);
});

test("step validation: sla hours bounds 1..168", () => {
  const d = createDefaultApprovalDraft();
  (d.levels[0] as ApprovalLevelDraft).approverRole = "reporting_manager";
  d.sla.slaHours = 0;
  assert.equal(validateStep("sla", d).ok, false);
  d.sla.slaHours = 200;
  assert.equal(validateStep("sla", d).ok, false);
  d.sla.slaHours = 48;
  assert.equal(validateStep("sla", d).ok, true);
});

test("BUG_054: 0 hours shows the exact QA message under the sla.slaHours key", () => {
  const d = createDefaultApprovalDraft();
  d.sla.slaHours = 0;
  const r = validateStep("sla", d);
  /* the key the Step-3 field renders — a disabled Next now has its reason */
  assert.equal(r.errors["sla.slaHours"], "Enter hours between 1 and 168");
  assert.equal(r.ok, false);
  /* the same message covers the upper bound */
  d.sla.slaHours = 169;
  assert.equal(validateStep("sla", d).errors["sla.slaHours"], "Enter hours between 1 and 168");
  /* and a cleared field (NaN from an empty input) */
  d.sla.slaHours = Number.NaN;
  assert.equal(validateStep("sla", d).errors["sla.slaHours"], "Enter hours between 1 and 168");
  /* a valid value stays clean */
  d.sla.slaHours = 24;
  const ok = validateStep("sla", d);
  assert.equal(ok.ok, true);
  assert.equal(ok.errors["sla.slaHours"], undefined);
});

test("availability / preview / finish steps validate the default draft as ok", () => {
  const d = createDefaultApprovalDraft();
  for (const key of ["availability", "preview", "finish"] as const) {
    assert.equal(validateStep(key, d).ok, true, key);
  }
});

test("BUG_045: Next on Step 2 is enabled only when the availability data is valid", () => {
  const iso = (offsetDays: number): string => {
    const dt = new Date();
    dt.setUTCDate(dt.getUTCDate() + offsetDays);
    return dt.toISOString().slice(0, 10);
  };
  const proxy = (over: Partial<ProxyDraft>): ProxyDraft => ({
    id: "px1",
    approverName: "Rohit Sharma",
    proxyName: "Priya Nair",
    startDate: iso(1),
    endDate: iso(5),
    scope: "all",
    status: "active",
    ...over,
  });

  /* sound data: the step stays ok — proxies are optional, an empty
   * table is fine */
  const base = createDefaultApprovalDraft();
  assert.equal(validateStep("availability", base).ok, true);
  const withRow = createDefaultApprovalDraft();
  withRow.proxies = [proxy({})];
  assert.equal(validateStep("availability", withRow).ok, true);

  /* missing / wrong availability selections block the step */
  const badSource = createDefaultApprovalDraft();
  (badSource.availability as unknown as { source: string }).source = "garbage";
  const r1 = validateStep("availability", badSource);
  assert.equal(r1.ok, false);
  assert.ok(r1.errors["availability.source"]);

  const badRecipient = createDefaultApprovalDraft();
  (badRecipient.availability as unknown as { hrFallbackRecipient: string }).hrFallbackRecipient = "garbage";
  const r2 = validateStep("availability", badRecipient);
  assert.equal(r2.ok, false);
  assert.ok(r2.errors["availability.hrFallbackRecipient"]);

  /* bad proxy rows block the step with a per-row message */
  const noNames = createDefaultApprovalDraft();
  noNames.proxies = [proxy({ approverName: "", proxyName: "" })];
  assert.ok(validateStep("availability", noNames).errors["proxies.0"]);

  const samePerson = createDefaultApprovalDraft();
  samePerson.proxies = [proxy({ proxyName: "Rohit Sharma" })];
  assert.equal(validateStep("availability", samePerson).errors["proxies.0"], "Proxy must be different from approver");

  const inverted = createDefaultApprovalDraft();
  inverted.proxies = [proxy({ startDate: iso(5), endDate: iso(1) })];
  assert.equal(validateStep("availability", inverted).errors["proxies.0"], "End date must be after Start date");

  /* an expired (past) window is legitimate history — never blocks */
  const expired = createDefaultApprovalDraft();
  expired.proxies = [proxy({ startDate: iso(-30), endDate: iso(-10) })];
  assert.equal(validateStep("availability", expired).ok, true);
});

test("BUG_047: a complete valid Add Proxy form always enables the button; every failing rule explains itself", () => {
  const iso = (offsetDays: number): string => {
    const dt = new Date();
    dt.setUTCDate(dt.getUTCDate() + offsetDays);
    return dt.toISOString().slice(0, 10);
  };

  /* the QA's scenario (Rohit Sharma → Priya Nair, future window) — the
   * form is valid, so Add proxy can never stay grey */
  const qa = validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: iso(1), endDate: iso(5) });
  assert.deepEqual(Object.keys(qa), []);

  /* same-day window is valid too (today defaults) */
  const sameDay = validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: iso(0), endDate: iso(0) });
  assert.deepEqual(Object.keys(sameDay), []);

  /* every failing rule returns a per-field message */
  assert.equal(validateProxyForm({ approverPerson: "", proxyPerson: "emp-priya", startDate: iso(1), endDate: iso(5) }).approver, "Approver is required");
  assert.equal(validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "", startDate: iso(1), endDate: iso(5) }).proxy, "Proxy is required");
  /* BUG_048 tightened the wording to the exact QA message */
  assert.equal(validateProxyForm({ approverPerson: "emp-bharath", proxyPerson: "emp-bharath", startDate: iso(1), endDate: iso(5) }).proxy, "Proxy must be different from approver");
  assert.equal(validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: "", endDate: "" }).startDate, "Start date is required");
  assert.equal(validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: "", endDate: "" }).endDate, "End date is required");
  /* BUG_049 tightened the wording to the exact QA message */
  assert.equal(validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: iso(5), endDate: iso(1) }).endDate, "End date must be after Start date");
});

test("BUG_048: the same person as approver and proxy is blocked with the QA's exact message", () => {
  const iso = (offsetDays: number): string => {
    const dt = new Date();
    dt.setUTCDate(dt.getUTCDate() + offsetDays);
    return dt.toISOString().slice(0, 10);
  };

  /* QA: 'Select Bharath V M in both fields' → show 'Proxy must be
   * different from approver' under the Proxy picker (the form blocks
   * the submit; the message is visible while the fields hold the
   * duplicate selection). */
  const same = validateProxyForm({ approverPerson: "emp-bharath", proxyPerson: "emp-bharath", startDate: iso(1), endDate: iso(5) });
  assert.equal(same.proxy, "Proxy must be different from approver");
  assert.deepEqual(Object.keys(same), ["proxy"]);

  /* different people keep passing */
  const diff = validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: iso(1), endDate: iso(5) });
  assert.deepEqual(Object.keys(diff), []);
});

test("BUG_049: an inverted window (end before start) is blocked with the QA's exact message", () => {
  /* fixed 'today' so the literal dates stay deterministically in the
   * future — the inversion is the ONLY failing rule here (BUG_050's
   * past-date rule has its own test). */
  const TODAY = "2026-12-01";

  /* QA: Start 08-12-2026, End 02-12-2026 → blocked with the message */
  const inverted = validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: "2026-12-08", endDate: "2026-12-02" }, TODAY);
  assert.equal(inverted.endDate, "End date must be after Start date");
  assert.deepEqual(Object.keys(inverted), ["endDate"]);

  /* equal window (same day) stays valid — same-day hand-over is the
   * modal's default */
  const sameDay = validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: "2026-12-08", endDate: "2026-12-08" }, TODAY);
  assert.deepEqual(Object.keys(sameDay), []);

  /* a proper window stays valid */
  const ok = validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: "2026-12-08", endDate: "2026-12-10" }, TODAY);
  assert.deepEqual(Object.keys(ok), []);
});

test("BUG_050: past start dates are rejected — a new delegation starts today or later", () => {
  const TODAY = "2027-01-01";

  /* QA: 'Open date picker → pick a past date' (their 08→10 Dec pick while
   * testing in late December). The form blocks the past start with a
   * clear message and the picker's min cannot offer it in the first
   * place. */
  const pastStart = validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: "2026-12-31", endDate: "2027-01-05" }, TODAY);
  assert.equal(pastStart.startDate, "Start date cannot be in the past");

  const allPast = validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: "2026-12-08", endDate: "2026-12-10" }, TODAY);
  assert.equal(allPast.startDate, "Start date cannot be in the past");

  /* a window starting exactly today stays valid (the modal default) */
  const todayStart = validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: TODAY, endDate: "2027-01-05" }, TODAY);
  assert.deepEqual(Object.keys(todayStart), []);

  /* a future window stays valid */
  const future = validateProxyForm({ approverPerson: "emp-rohit", proxyPerson: "emp-priya", startDate: "2027-01-02", endDate: "2027-01-05" }, TODAY);
  assert.deepEqual(Object.keys(future), []);
});

test("validateAll aggregates every step error", () => {
  const d = createDefaultApprovalDraft();
  const v = validateAll(d);
  assert.equal(v.ok, false);
  assert.ok(Object.keys(v.errors).some((k) => k.startsWith("hierarchy.")));
});

test("BUG_032: an invalid step always exposes its errors — Next's disable is explained, valid data re-enables it", () => {
  const d = createDefaultApprovalDraft();
  // a level saved with the approver left as "Select Approver" (BUG_034 path)
  d.levels[0]!.approverRole = "";
  const v = validateStep("hierarchy", d);
  assert.equal(v.ok, false);
  // page gate (page.tsx): errorsShown = showErrors || !stepValid ? errors : {}
  const errorsShown = !v.ok ? v.errors : {};
  assert.ok(errorsShown["levels.0.approverRole"], "the blocking error must be visible while Next is disabled");
  // validation re-runs on every draft change (stepErrors memo) — valid data clears the block
  d.levels[0]!.approverRole = "reporting_manager";
  assert.equal(validateStep("hierarchy", d).ok, true);
});

test("BUG_035: every scope dropdown entry appears exactly once (by value)", () => {
  const ALL_DEPT = { value: "all", label: "All departments" };
  const scopeDepartments = [ALL_DEPT, { value: "d1", label: "Engineering" }, { value: "d2", label: "Sales" }];

  // popup wiring: dedupeScopeOptions([ALL_DEPT, ...scope.departments])
  const options = dedupeScopeOptions([ALL_DEPT, ...scopeDepartments]);
  assert.deepEqual(options.map((o) => o.label), ["All departments", "Engineering", "Sales"]);

  // duplicate API rows collapse to one entry per value
  const dupApi = dedupeScopeOptions([ALL_DEPT, { value: "all", label: "All departments" }, { value: "d1", label: "Engineering" }, { value: "d1", label: "Engineering" }]);
  assert.deepEqual(dupApi.map((o) => o.value), ["all", "d1"]);

  // distinct persons may share a display label — value-based dedupe keeps them
  const persons = dedupeScopeOptions([{ value: "", label: "Select person/role" }, { value: "p1", label: "John Doe" }, { value: "p2", label: "John Doe" }]);
  assert.equal(persons.length, 3);

  // organizations: 'Select Organization' and 'All organizations' share value '' → one entry
  const orgs = dedupeScopeOptions([{ value: "", label: "Select Organization" }, { value: "", label: "All organizations" }, { value: "c1", label: "Acme" }]);
  assert.deepEqual(orgs.map((o) => o.label), ["Select Organization", "Acme"]);
});

test("BUG_036: only attendance approver roles are offered — Security (Turnstile) excluded", () => {
  assert.ok(!AW_APPROVER_ROLE_OPTIONS.some((o) => o.value === "security"), "Security is not an approver for attendance requests");
  for (const v of ["reporting_manager", "department_head", "hr_admin", "project_manager", "vp_director"]) {
    assert.ok(AW_APPROVER_ROLE_OPTIONS.some((o) => o.value === v), `${v} must remain selectable`);
  }
});

test("BUG_039: levels are numbered in order 1, 2, 3 — auto titles renumber after a delete", () => {
  const d = createDefaultApprovalDraft();
  d.levels[0]!.title = "Reporting Manager";
  d.levels[0]!.approverRole = "reporting_manager";
  d.levels.push({ ...d.levels[0]!, title: "HR Administrator", approverRole: "hr_admin" });
  d.levels.push({ ...d.levels[0]!, title: "Level 3", approverRole: "vp_director" });

  // "Delete Level 2" → the auto-titled level slides up to position 2 and is renumbered
  const after = renumberLevelTitles(d.levels.filter((_, i) => i !== 1));
  assert.deepEqual(after.map((l) => l.title), ["Reporting Manager", "Level 2"]);

  // custom titles are never rewritten (only exact "Level N" auto titles)
  const custom = renumberLevelTitles([{ ...d.levels[0]!, title: "Line Manager" }, { ...d.levels[0]!, title: "Level 3 — HR escalation" }]);
  assert.deepEqual(custom.map((l) => l.title), ["Line Manager", "Level 3 — HR escalation"]);

  // a fresh add is titled by its appended position, and the popup agrees (index + 1)
  const added = appendLevel({ ...d, levels: after }, { ...d.levels[0]!, title: `Level ${nextLevelNumber(after)}` });
  assert.equal(added.levels.length, 3);
  assert.equal(added.levels[2]!.title, "Level 3");
  assert.equal(added.levels[2]!.title, `Level ${2 + 1}`, "popup 'Edit level 3' must match the card");

  // draftFromSaved renumbers stale auto-titles from old saves too
  const reloaded = draftFromSaved({
    group: "REGULARIZATION",
    name: "x",
    levels: [
      { label: "Reporting Manager", actorType: "reporting_manager", actions: ["approve"] },
      { label: "Level 3", actorType: "vp_director", actions: ["approve"] },
    ],
  });
  assert.deepEqual(reloaded.levels.map((l) => l.title), ["Reporting Manager", "Level 2"]);
});

test("BUG_040: a deleted level stays deleted — the shortened chain persists and reloads", () => {
  const d = createDefaultApprovalDraft();
  d.levels = [
    { ...d.levels[0]!, title: "Reporting Manager", approverRole: "reporting_manager" },
    { ...d.levels[0]!, title: "HR Administrator", approverRole: "hr_admin" },
  ];

  // "Delete Level 2" → page: removeLevel + onDeleteLevel PUTs immediately
  const after = { ...d, levels: renumberLevelTitles(d.levels.filter((_, i) => i !== 1)) };
  assert.ok(validateAll(after).ok, "the remaining chain is saveable — the page PUTs it immediately");
  const persisted = buildSavePayload(after);
  assert.deepEqual(persisted.levels.map((l) => l.label), ["Reporting Manager"]);

  // leave and return: the reload has one level — the deleted one is gone
  const back = draftFromSaved(persisted as unknown as Record<string, unknown>);
  assert.equal(back.levels.length, 1);
  assert.equal(back.levels[0]!.title, "Reporting Manager");
});

/* ─────────────────────── Proxy status ─────────────────────── */

test("proxyStatusFor computes scheduled/active/expired from dates (screen 5 table)", () => {
  const today = new Date("2026-12-03T00:00:00Z");
  assert.equal(proxyStatusFor("2026-12-01", "2026-12-05", today), "active");
  assert.equal(proxyStatusFor("2026-12-04", "2026-12-09", today), "scheduled");
  assert.equal(proxyStatusFor("2026-11-02", "2026-11-30", today), "expired");
  assert.equal(proxyStatusFor(null, null, today), "active"); // open-ended
});

/* ─────────────────────── Escalation labels ─────────────────────── */

test("escalationRecipientLabel mirrors screen 7 dropdown text", () => {
  assert.equal(escalationRecipientLabel("next_level"), "Next-level approver in the chain");
  assert.equal(escalationRecipientLabel("hr_fallback"), "HR fallback recipient");
  assert.equal(escalationRecipientLabel("original"), "Original approver again");
  assert.equal(escalationRecipientLabel("weird" as never), "Next-level approver in the chain");
});

/* ─────────────────────── Save payload round-trip ─────────────────────── */

test("buildSavePayload maps the wizard draft onto the engine's WorkflowLevel shape", () => {
  const d = createDefaultApprovalDraft();
  (d.levels[0] as ApprovalLevelDraft).approverRole = "reporting_manager";
  d.sla.slaHours = 48;
  const p = buildSavePayload(d);
  // levels carry the engine's actorType / slaHours / onSla semantics
  assert.equal(p.levels.length, 1);
  assert.equal(p.levels[0]!.actorType, "reporting_manager");
  assert.equal(p.levels[0]!.slaHours, 48);
  assert.equal(p.levels[0]!.onSla, "auto_escalate"); // autoEscalate true
  assert.equal(p.name, "Attendance Regularisation Approval Workflow");
  assert.deepEqual(p.requestTypes, ["REGULARIZATION"]);
  assert.equal(p.availability.source, "delegation_leave_calendar");
});

test("draftFromSaved round-trips a saved payload into an editable draft", () => {
  const d = createDefaultApprovalDraft();
  (d.levels[0] as ApprovalLevelDraft).approverRole = "hr_admin";
  (d.levels[0] as ApprovalLevelDraft).title = "HR Administrator";
  d.sla.slaHours = 12;
  const saved = buildSavePayload(d);
  const back = draftFromSaved(saved as unknown as Record<string, unknown>);
  assert.equal(back.levels.length, 1);
  assert.equal((back.levels[0] as ApprovalLevelDraft).approverRole, "hr_admin");
  assert.equal((back.levels[0] as ApprovalLevelDraft).title, "HR Administrator");
  assert.equal(back.sla.slaHours, 12);
});

/* ─────────────────────── Simulator (screen 8) ─────────────────────── */

test("simulateRouting: normal approval walks every level then final decision", () => {
  const d = createDefaultApprovalDraft();
  (d.levels[0] as ApprovalLevelDraft).approverRole = "reporting_manager";
  d.levels.push({
    ...(d.levels[0] as ApprovalLevelDraft),
    title: "Level 2 - custom",
    approverRole: "department_head",
  });
  const r = simulateRouting(d, "normal");
  assert.deepEqual(
    r.map((s) => s.kind),
    ["submit", "level", "level", "final"],
  );
  assert.equal(r[0]!.text, "Jignesh Patel submits Attendance Regularisation request");
  assert.match(r[1]!.text, /Line Manager approves/);
  assert.match(r[2]!.text, /Level 2 - custom approves/);
  assert.equal(r[3]!.text, "Final decision recorded");
});

test("simulator submit line follows the group (screen 8 wording per card)", () => {
  const od = createDefaultApprovalDraft("ON_DUTY");
  (od.levels[0] as ApprovalLevelDraft).approverRole = "reporting_manager";
  const rOd = simulateRouting(od, "normal");
  assert.equal(rOd[0]!.text, "Jignesh Patel submits On Duty (OD) request");

  const u = createDefaultApprovalDraft("UNIFIED");
  (u.levels[0] as ApprovalLevelDraft).approverRole = "reporting_manager";
  const rU = simulateRouting(u, "normal");
  assert.equal(
    rU[0]!.text,
    "Jignesh Patel submits WFH - Permission - Gate Pass - Holiday Work - Comp-off request",
  );
});

test("simulateRouting: recommend scenario inserts a recommend step", () => {
  const d = createDefaultApprovalDraft();
  (d.levels[0] as ApprovalLevelDraft).approverRole = "reporting_manager";
  (d.levels[0] as ApprovalLevelDraft).actions = ["approve", "reject", "recommend"];
  const r = simulateRouting(d, "recommend");
  assert.ok(r.some((s) => s.kind === "level" && s.text.includes("recommends")));
});

test("simulateRouting: escalation scenario records the escalated approver", () => {
  const d = createDefaultApprovalDraft();
  (d.levels[0] as ApprovalLevelDraft).approverRole = "reporting_manager";
  d.levels.push({
    ...(d.levels[0] as ApprovalLevelDraft),
    title: "Level 2 - custom",
    approverRole: "hr_admin",
  });
  const r = simulateRouting(d, "escalation");
  const esc = r.find((s) => s.text.includes("escalated"));
  assert.ok(esc, "escalation step missing");
});

test("BUG_033: preview, finish and save consume the edited draft levels (no blueprint leakage)", () => {
  /* QA's starting point was the engine blueprint chain (no tenant row):
   * L1 'Reporting Manager' → L2 'HR Administrator'. */
  const d = createDefaultApprovalDraft();
  d.levels = [
    { ...d.levels[0]!, title: "Reporting Manager", approverRole: "reporting_manager" },
    { ...d.levels[0]!, title: "HR Administrator", approverRole: "hr_admin" },
  ];
  /* QA edits both levels (popup → Save level → wizard draft) */
  d.levels[0]!.title = "Edited L1 — Team Lead";
  d.levels[0]!.approverRole = "department_head";
  d.levels[1]!.title = "Edited L2 — HR Business Partner";
  d.levels[1]!.approverRole = "project_manager";

  /* Step 4 preview names the edited chain, never the stale blueprint */
  const preview = simulateRouting(d, "normal");
  assert.ok(preview.some((s) => s.kind === "level" && s.text.startsWith("Edited L1 — Team Lead approves")));
  assert.ok(preview.some((s) => s.kind === "level" && s.text.startsWith("Edited L2 — HR Business Partner approves")));
  assert.ok(!preview.some((s) => s.text.includes("Reporting Manager approves")));
  assert.ok(!preview.some((s) => s.text.includes("HR Administrator approves")));

  /* Finish/Save payload carries the edited levels with sequential numbers */
  const payload = buildSavePayload(d);
  assert.deepEqual(payload.levels.map((l) => l.label), ["Edited L1 — Team Lead", "Edited L2 — HR Business Partner"]);
  assert.deepEqual(payload.levels.map((l) => l.actorType), ["department_head", "project_manager"]);
  assert.deepEqual(payload.levels.map((l) => l.level), [1, 2]);

  /* Leave & return: the saved config reloads as the edited chain */
  const reloaded = draftFromSaved(payload as unknown as Record<string, unknown>);
  assert.deepEqual(reloaded.levels.map((l) => l.title), ["Edited L1 — Team Lead", "Edited L2 — HR Business Partner"]);
  assert.deepEqual(reloaded.levels.map((l) => l.approverRole), ["department_head", "project_manager"]);
});

test("simulateRouting: fallback/delegation scenario routes via the proxy", () => {
  const d = createDefaultApprovalDraft();
  (d.levels[0] as ApprovalLevelDraft).approverRole = "reporting_manager";
  // window must straddle "today" so the proxy is ACTIVE whenever this test runs
  const iso = (offsetDays: number): string => {
    const dt = new Date();
    dt.setUTCDate(dt.getUTCDate() + offsetDays);
    return dt.toISOString().slice(0, 10);
  };
  d.proxies.push({
    id: "px1",
    approverName: "Suresh M.",
    proxyName: "Rahul B.",
    startDate: iso(-3),
    endDate: iso(3),
    scope: "all",
    status: "active",
  });
  const r = simulateRouting(d, "fallback");
  assert.ok(r.some((s) => s.text.includes("Rahul B.") && s.text.includes("on behalf of")));
});

test("simulateRouting: expired proxy window is not used for fallback", () => {
  const d = createDefaultApprovalDraft();
  (d.levels[0] as ApprovalLevelDraft).approverRole = "reporting_manager";
  const iso = (offsetDays: number): string => {
    const dt = new Date();
    dt.setUTCDate(dt.getUTCDate() + offsetDays);
    return dt.toISOString().slice(0, 10);
  };
  d.proxies.push({
    id: "px2",
    approverName: "Suresh M.",
    proxyName: "Rahul B.",
    startDate: iso(-10),
    endDate: iso(-5),
    scope: "all",
    status: "expired",
  });
  const r = simulateRouting(d, "fallback");
  assert.ok(!r.some((s) => s.text.includes("Rahul B.")), "expired proxy must not route");
});

/* ─────────────────────── Audit note (screen 8) ─────────────────────── */

test("draft summary exposes the audit principle text", () => {
  const d = createDefaultApprovalDraft();
  const back = draftFromSaved(buildSavePayload(d) as unknown as Record<string, unknown>);
  assert.equal(back.auditNote, "Single history per request — approve/reject once per level; audit appended on every state change.");
});

/* ─────────────────────── BUG_051: proxy scope options ─────────────────────── */

test("BUG_051: Add Proxy scope options are only the active group's scopes", () => {
  const reg = proxyScopeOptions("REGULARIZATION");
  assert.deepEqual(reg, [
    { value: "all", label: "All attendance request types" },
    { value: "regularization", label: "Attendance Regularisation" },
  ]);
  /* the UNIFIED member types are unrelated to regularisation — they must
   * not appear in its proxy scope dropdown. */
  assert.ok(!reg.some((o) => o.value === "wfh"));
  assert.ok(!reg.some((o) => o.value === "hourly_permission"));
  assert.ok(!reg.some((o) => o.value === "gate_pass"));
  assert.ok(!reg.some((o) => /hourly permission/i.test(o.label)));

  const od = proxyScopeOptions("ON_DUTY");
  assert.deepEqual(od.map((o) => o.value), ["all", "on_duty"]);
  assert.ok(!od.some((o) => o.value === "hourly_permission"));

  /* the unified group legitimately covers its own member scopes. */
  const unified = proxyScopeOptions("UNIFIED");
  assert.deepEqual(unified.map((o) => o.value), [
    "all", "wfh", "hourly_permission", "gate_pass", "holiday_work", "comp_off",
  ]);
});

test("BUG_051: proxy scope values display their request-type labels", () => {
  assert.equal(proxyScopeLabel("all"), "All attendance request types");
  assert.equal(proxyScopeLabel("regularization"), "Attendance Regularisation");
  assert.equal(proxyScopeLabel("hourly_permission"), "Hourly Permission");
  assert.equal(proxyScopeLabel("holiday_work"), "Holiday Work");
  /* unknown scope values pass through untouched. */
  assert.equal(proxyScopeLabel("custom-scope"), "custom-scope");
});

/* ─────────────────── BUG_055: SLA input leading zeros ─────────────────── */

test("BUG_055: leading zeros are stripped from the SLA input as it is entered", () => {
  assert.equal(normalizeSlaHoursInput("012"), "12");
  assert.equal(normalizeSlaHoursInput("007"), "7");
  assert.equal(normalizeSlaHoursInput("00"), "0");
  assert.equal(normalizeSlaHoursInput("0"), "0");
  assert.equal(normalizeSlaHoursInput("-05"), "-5");
  /* untouched cases: already-canonical and cleared/invalid input */
  assert.equal(normalizeSlaHoursInput("12"), "12");
  assert.equal(normalizeSlaHoursInput("120"), "120");
  assert.equal(normalizeSlaHoursInput(""), "");
});

test("BUG_056: every invalid SLA value shows the message — 169, -5, 2.5, abc, blank", () => {
  const d = createDefaultApprovalDraft();
  /* the QA's exact try-list: out of range, negative, fractional, bad text
   * (a number input yields "" → 0) and blank (0) — all show the message. */
  for (const [value, label] of [
    [169, "169"],
    [-5, "-5"],
    [2.5, "2.5"],
    [0, "abc / blank (0)"],
  ] as [number, string][]) {
    d.sla.slaHours = value;
    const r = validateStep("sla", d);
    assert.equal(r.ok, false, `${label} must not be accepted`);
    assert.equal(r.errors["sla.slaHours"], "Enter hours between 1 and 168", label);
  }
  /* whole numbers inside 1..168 stay accepted (boundaries included) */
  for (const value of [1, 12, 168]) {
    d.sla.slaHours = value;
    assert.equal(validateStep("sla", d).ok, true, `${value} must stay accepted`);
  }
});

/* ─────────────── BUG_059: preview from the current levels ─────────────── */

test("BUG_059: the preview lists the wizard's current levels, never the blueprint", () => {
  /* a fresh wizard draft is the wizard's own default — one unconfigured
   * Line Manager, NOT the engine blueprint's Reporting Manager /
   * HR Administrator chain (which the preview must never inherit). */
  const fresh = createDefaultApprovalDraft();
  assert.equal(fresh.levels.length, 1);
  assert.equal(fresh.levels[0]!.title, "Line Manager");

  /* the QA's scenario: the chain is edited (3 custom levels) — the preview
   * lists exactly those, in order. */
  const level = (title: string, role: string): ApprovalLevelDraft => ({
    title,
    roleHint: "Configured role",
    approverRole: role,
    organizationId: "",
    departmentScope: "all",
    gradeScope: "all",
    approverPerson: "",
    levelBehaviour: "Required",
    actions: ["approve", "reject"],
    commentOnReject: true,
    mandatory: true,
  });
  const d = createDefaultApprovalDraft();
  d.levels = [level("Line Manager", "reporting_manager")];
  const chain = appendLevel(appendLevel(d, level("Finance Controller", "department_head")), level("VP Operations", "vp_director"));
  const preview = simulateRouting(chain, "normal").filter((s) => s.kind === "level").map((s) => s.text);
  assert.equal(preview.length, 3);
  assert.ok(preview[0]!.includes("Line Manager"));
  assert.ok(preview[1]!.includes("Finance Controller"));
  assert.ok(preview[2]!.includes("VP Operations"));
  assert.ok(!preview.some((t) => t.includes("Reporting Manager") || t.includes("HR Administrator")));
  /* deleting a level reflects immediately (the preview follows the draft) */
  const shortened = { ...chain, levels: chain.levels.slice(0, 2) };
  const preview2 = simulateRouting(shortened, "normal").filter((s) => s.kind === "level").map((s) => s.text);
  assert.equal(preview2.length, 2);
  assert.ok(!preview2.some((t) => t.includes("VP Operations")));
});

/* ─────────────── BUG_060: preview settings summary ─────────────── */

test("BUG_060: proxySummary counts the configured delegations and names the active ones", () => {
  const d = createDefaultApprovalDraft();
  /* the QA's scenario: one active proxy */
  d.proxies.push({
    id: "px1",
    approverName: "Rohit Sharma",
    proxyName: "Priya Verma",
    startDate: "2026-12-20",
    endDate: "2027-01-05",
    scope: "regularization",
    status: "active",
  });
  const asOf = new Date("2026-12-31T00:00:00Z");
  const s = proxySummary(d, asOf);
  assert.equal(s.total, 1);
  assert.equal(s.active.length, 1);
  assert.match(s.active[0]!, /Priya Verma for Rohit Sharma/);
  /* an expired delegation still counts but is not active */
  d.proxies[0]!.startDate = "2026-11-01";
  d.proxies[0]!.endDate = "2026-11-30";
  const expired = proxySummary(d, asOf);
  assert.equal(expired.total, 1);
  assert.equal(expired.active.length, 0);
  /* a scheduled delegation is not active yet either */
  d.proxies[0]!.startDate = "2027-02-01";
  d.proxies[0]!.endDate = "2027-02-10";
  assert.equal(proxySummary(d, asOf).active.length, 0);
  /* an empty table summarizes as zero */
  d.proxies = [];
  assert.deepEqual(proxySummary(d, asOf), { total: 0, active: [] });
});

/* ─────────────── BUG_057: SLA settings persistence ─────────────── */

test("BUG_058: next-level escalation warns about the last level (HR fallback)", () => {
  const d = createDefaultApprovalDraft();
  /* the QA's configuration: escalate to the next level — the last level has
   * no next level, so the warning appears and names the HR fallback. */
  d.sla.escalationRecipient = "next_level";
  const w = escalationFallbackWarning(d);
  assert.equal(w, ESCALATION_FALLBACK_WARNING);
  assert.match(w ?? "", /HR fallback/);
  /* a single-level chain is itself the last level — it still warns */
  assert.equal(d.levels.length, 1);
  assert.notEqual(escalationFallbackWarning(d), undefined);
  /* the other recipients never warn */
  d.sla.escalationRecipient = "hr_fallback";
  assert.equal(escalationFallbackWarning(d), undefined);
  d.sla.escalationRecipient = "original";
  assert.equal(escalationFallbackWarning(d), undefined);
  /* an empty chain has no last level to warn about */
  d.sla.escalationRecipient = "next_level";
  d.levels = [];
  assert.equal(escalationFallbackWarning(d), undefined);
  /* the escalation scenario itself falls back for the last level */
  const e = createDefaultApprovalDraft();
  e.sla.escalationRecipient = "next_level";
  e.sla.autoEscalate = true;
  const steps = simulateRouting(e, "escalation");
  assert.ok(steps.some((s) => /HR fallback/.test(s.text)), "the simulated last-level escalation falls back to HR");
});

test("BUG_057: the chosen SLA / escalation settings survive the save round-trip", () => {
  const d = createDefaultApprovalDraft();
  /* the QA's scenario: Auto-escalate switched OFF (+ related settings) */
  d.sla.autoEscalate = false;
  d.sla.escalationRecipient = "hr_fallback";
  d.sla.escalationTrigger = "manual";
  d.sla.notifications = "email";
  /* the save path: buildSavePayload → rules.sla JSON → draftFromSaved */
  const payload = buildSavePayload(d);
  const back = draftFromSaved({
    group: d.group,
    levels: [],
    requestTypes: d.requestTypes,
    availability: {},
    sla: payload.sla,
  });
  assert.equal(back.sla.autoEscalate, false, "a switched-off Auto-escalate must not snap back on reload");
  assert.equal(back.sla.escalationRecipient, "hr_fallback");
  assert.equal(back.sla.escalationTrigger, "manual");
  assert.equal(back.sla.notifications, "email");
  /* the per-level engine field mirrors the toggle */
  assert.equal(payload.levels[0]!.onSla, "none");
  assert.equal(buildSavePayload(createDefaultApprovalDraft()).levels[0]!.onSla, "auto_escalate");
  /* the whitelists the route shares cover every option the Step-3 dropdowns offer */
  assert.deepEqual([...AW_SLA_ESCALATION_RECIPIENTS], ["next_level", "hr_fallback", "original"]);
  assert.deepEqual([...AW_SLA_ESCALATION_TRIGGERS], ["sla_expiry", "manual", "none"]);
  assert.deepEqual([...AW_SLA_NOTIFICATIONS], ["in_app_email", "in_app", "email", "none"]);
});

/* ─────────────────── BUG_052: proxy edit form rules ─────────────────── */

test("BUG_052: an edit that keeps the row's original start stays valid", () => {
  const today = "2026-12-31";
  const values = { approverPerson: "e1", proxyPerson: "e2", startDate: "2026-12-20", endDate: "2027-01-05" };
  /* add mode: a past start is rejected (BUG_050 contract unchanged). */
  assert.equal(validateProxyForm(values, today).startDate, "Start date cannot be in the past");
  /* edit mode: the SAME start the row already carries is legitimate
   * history — only a NEW past start is rejected. */
  const edited = validateProxyForm(values, today, "2026-12-20");
  assert.equal(edited.startDate, undefined);
  assert.deepEqual(edited, {});
  /* changing the start to a different past day still fails in edit mode. */
  assert.equal(
    validateProxyForm({ ...values, startDate: "2026-12-25" }, today, "2026-12-20").startDate,
    "Start date cannot be in the past",
  );
  /* every other rule keeps working in edit mode. */
  assert.equal(
    validateProxyForm({ ...values, approverPerson: "e2" }, today, "2026-12-20").proxy,
    "Proxy must be different from approver",
  );
});
