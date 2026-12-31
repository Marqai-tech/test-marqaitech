'use client';

/* The 5 wizard step bodies for the Attendance Regularisation Approval
 * workflow (uploaded screens 1–8). All field values live in the tested
 * ApprovalWorkflowDraft model (attendance-approval-wizard/model.ts); this
 * file is layout plus event wiring only.
 *
 *  Step 1  Approval Hierarchy & Request-Type rule     (screen 2 + edit modal screen 3)
 *  Step 2  Approval Availability and Fail-Back and Proxy Management (screen 4 + proxy table screen 5 + Add Proxy modal screen 6)
 *  Step 3  Escalation Matrix                        (screen 7)
 *  Step 4  Workflow Preview                           (screen 8 simulator)
 *  Step 5  Finish
 */

import { useState } from 'react';
import {
  FiChevronRight, FiClock, FiEdit2, FiPlus, FiTrash2, FiUser, FiUsers,
  FiAlertTriangle, FiUserCheck, FiUserPlus, FiRefreshCw,
} from 'react-icons/fi';
import {
  AW_REQUEST_TYPES,
  AW_LEVEL_ACTIONS,
  AW_SCENARIOS,
  awGroupByKey,
  appendLevel,
  dedupeScopeOptions,
  renumberLevelTitles,
  levelActionsLabel,
  escalationRecipientLabel,
  availabilitySourceLabel,
  hrFallbackRecipientLabel,
  nextLevelNumber,
  normalizeSlaHoursInput,
  escalationFallbackWarning,
  proxySummary,
  proxyScopeOptions,
  proxyScopeLabel,
  simulateRouting,
  validateLevel,
  validateProxyForm,
  type AwScenario,
  type AwGroupKey,
  type AwStep,
  type ApprovalLevelDraft,
  type ApprovalWorkflowDraft,
  type ProxyDraft,
} from '@/lib/attendance-approval-wizard/model';
import { Card, Field, SelectInput, TextInput, Toggle } from '../policy-rules/fields';

/* scope options fetched once by the page (organizations, departments,
 * grades, approver persons) and passed to every step */
export interface AwScopeOptions {
  organizations: { value: string; label: string }[];
  departments: { value: string; label: string }[];
  grades: { value: string; label: string }[];
  approvers: { value: string; label: string }[];
  /** original approver + proxy person pickers for the Add Proxy modal */
  persons: { value: string; label: string }[];
}

export interface AwStepProps {
  draft: ApprovalWorkflowDraft;
  /** immutable nested set: set('levels.0.approverRole', 'hr_admin') */
  set: (path: string, value: unknown) => void;
  errors: Record<string, string>;
  scope: AwScopeOptions;
  /* proxy panel actions (page owns the fetch cycle) */
  onAddProxy?: (row: { approverPerson: string; proxyPerson: string; startDate: string; endDate: string; scope: string }) => void;
  /* BUG_052: editing a committed proxy row (page owns the fetch cycle). */
  onEditProxy?: (id: string, row: { approverPerson: string; proxyPerson: string; startDate: string; endDate: string; scope: string }) => void;
  onDeleteProxy?: (id: string) => void;
  proxySaving?: boolean;
  /* BUG_040: the page persists a level deletion immediately (workflow-config
   * PUT) so the level does not reappear after leaving. */
  onDeleteLevel?: (nextDraft: ApprovalWorkflowDraft) => void;
  /* BUG_042: the page persists a level add/edit immediately too (same PUT)
   * so the edit survives leaving the page and returning. */
  onSaveLevel?: (nextDraft: ApprovalWorkflowDraft) => void;
}

const ALL_ORG = { value: '', label: 'Select Organization' };
const ALL_DEPT = { value: 'all', label: 'All departments' };
const ALL_GRADE = { value: 'all', label: 'All grades' };

const LEVEL_BEHAVIOURS = [
  { value: 'Required', label: 'Required' },
  { value: 'If previous approved', label: 'If previous approved' },
  { value: 'If previous rejected', label: 'If previous rejected' },
  { value: 'Optional', label: 'Optional' },
];

/* ═══════════════ Step 1 — Approval Hierarchy & Request-Type rule ═══════════════ */

export function StepHierarchy(p: AwStepProps) {
  const { draft, set, errors, scope } = p;
  const [editing, setEditing] = useState<number | null>(null);
  /* BUG_031: the Add-level popup keeps the new level in a pending copy —
   * it enters the wizard draft only through "Save level", so Cancel
   * (and × / overlay) discards it and leaves the draft untouched. */
  const [pendingAdd, setPendingAdd] = useState<ApprovalLevelDraft | null>(null);

  const addLevel = () => {
    const n = nextLevelNumber(draft.levels);
    const level: ApprovalLevelDraft = {
      title: `Level ${n}`,
      /* BUG_034: no fake default — the card must not claim a configured
       * role ("Configured role — Department Head") while the Approver is
       * still "Select Approver"; the popup blocks the save until it is set. */
      roleHint: 'Approver not configured yet',
      approverRole: '',
      organizationId: '',
      departmentScope: 'all',
      gradeScope: 'all',
      approverPerson: '',
      levelBehaviour: 'Required',
      actions: ['approve', 'reject'],
      commentOnReject: true,
      mandatory: true,
    };
    setPendingAdd(level); // open the edit modal for the new (pending) level
  };

  const removeLevel = (i: number) => {
    if (draft.levels.length <= 1) return; // keep at least one level
    /* BUG_040: QA confirms the delete before it happens. */
    if (!window.confirm('Delete this level?')) return;
    const next = draft.levels.filter((_, idx) => idx !== i);
    /* BUG_039: keep auto-titles aligned with positions — a "Level 3"
     * that slid up to position 2 after the delete becomes "Level 2", so
     * the popup ("Edit level {index + 1}") and the card always agree. */
    const renumbered = renumberLevelTitles(next);
    set('levels', renumbered);
    setEditing(null);
    setPendingAdd(null);
    /* BUG_040: persist the shortened chain immediately — leaving and
     * returning must not resurrect the deleted level. The page skips the
     * PUT when the remaining draft is invalid and tells the user to save
     * the workflow once the highlighted fields are fixed. */
    p.onDeleteLevel?.({ ...draft, levels: renumbered });
  };

  return (
    <Card
      title="Approval Hierarchy & Request-Type rule"
      description={`Define who reviews ${awGroupByKey(draft.group).title} requests, set the approval order, and choose which request types each rule applies to.`}
    >
      {/* request-type coverage — chips for the active group's member types
       * (the wizard configures one screen-1 card at a time) */}
      <div className="mb-6">
        <p className="text-sm font-semibold text-slate-800 mb-2">Request types covered</p>
        <div className="flex flex-wrap gap-2">
          {awGroupByKey(draft.group).members.map((value) => {
            const label = AW_REQUEST_TYPES.find((t) => t.value === value)?.label ?? String(value).replace(/_/g, ' ');
            const on = draft.requestTypes.includes(value);
            return (
              <button
                key={value}
                type="button"
                onClick={() => {
                  const next = on
                    ? draft.requestTypes.filter((t) => t !== value)
                    : [...draft.requestTypes, value];
                  set('requestTypes', next);
                }}
                className={
                  'px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ' +
                  (on
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
                    : 'border-slate-200 text-slate-500 hover:bg-slate-50')
                }
              >
                {label}
              </button>
          );
        })}
      </div>
        {errors.requestTypes ? <p className="text-xs text-red-600 mt-1.5">{errors.requestTypes}</p> : null}
      </div>

      {/* level cards (screen 2: Line Manager card) */}
      <div className="space-y-3">
        {draft.levels.map((l, i) => (
          <div
            key={i}
            className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 flex items-start gap-3"
          >
            <span className="flex items-center justify-center w-9 h-9 rounded-full bg-emerald-100 text-emerald-700 text-sm font-bold shrink-0">
              {i + 1}
            </span>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-slate-900">
                {l.title}
                {l.approverPerson ? <span className="text-slate-400 font-normal"> — {l.approverPerson}</span> : null}
              </p>
              <p className="text-xs text-slate-500 mt-0.5">{l.roleHint}</p>
              <div className="flex flex-wrap items-center gap-2 mt-2 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-slate-200">
                  <FiUsers className="w-3 h-3" />
                  {l.departmentScope === 'all' ? 'All departments' : (scope.departments.find((d) => d.value === l.departmentScope)?.label ?? l.departmentScope)}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200">{levelActionsLabel(l.actions, l.commentOnReject)}</span>
                {l.mandatory ? (
                  <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700 font-semibold">Mandatory</span>
                ) : null}
              </div>
              {errors[`levels.${i}.approverRole`] ? (
                <p className="text-xs text-red-600 mt-1.5">{errors[`levels.${i}.approverRole`]}</p>
              ) : null}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setEditing(editing === i ? null : i)}
                className="p-2 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-50"
                title="Edit level"
              >
                <FiEdit2 className="w-4 h-4" />
              </button>
              {draft.levels.length > 1 ? (
                <button
                  type="button"
                  onClick={() => removeLevel(i)}
                  className="p-2 rounded-lg text-slate-500 hover:text-rose-500 hover:bg-rose-50"
                  title="Remove level"
                >
                  <FiTrash2 className="w-4 h-4" />
                </button>
              ) : null}
            </div>
          </div>
        ))}

        <button
          type="button"
          onClick={addLevel}
          className="w-full py-3 rounded-xl border-2 border-dashed border-slate-200 text-sm font-semibold text-slate-500 hover:border-emerald-300 hover:text-emerald-600 flex items-center justify-center gap-1.5"
        >
          <FiPlus className="w-4 h-4" /> Add level
        </button>
      </div>

      {/* edit modal (screen 3: Edit level N — Attendance Regularisation) */}
      {pendingAdd ? (
        <EditLevelModal
          level={pendingAdd}
          index={draft.levels.length}
          /* BUG_041: the new level must not reuse another level's approver. */
          siblings={draft.levels}
          scope={scope}
          errors={errors}
          onChange={(patch) => {
            /* BUG_031: Save level appends the pending copy to the draft;
             * Cancel never reaches this — the copy is simply dropped. */
            const next = appendLevel(draft, { ...pendingAdd, ...patch });
            set('levels', next.levels);
            /* BUG_042: the added level persists immediately so leaving
             * the page and returning does not lose it. */
            p.onSaveLevel?.(next);
          }}
          onClose={() => setPendingAdd(null)}
        />
      ) : editing !== null && draft.levels[editing] ? (
        <EditLevelModal
          level={draft.levels[editing]}
          index={editing}
          /* BUG_041: the edited level is checked against the other
           * levels, not against itself. */
          siblings={draft.levels.filter((_, idx) => idx !== editing)}
          scope={scope}
          errors={errors}
          onChange={(patch) => {
            const merged = { ...draft.levels[editing]!, ...patch };
            set(`levels.${editing}`, merged);
            /* BUG_042: the edited level persists immediately. */
            p.onSaveLevel?.({ ...draft, levels: draft.levels.map((l, idx) => (idx === editing ? merged : l)) });
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Card>
  );
}

/* screen 3 — "Edit level 1 — Attendance Regularisation" modal */
function EditLevelModal({
  level,
  index,
  siblings,
  scope,
  errors,
  onChange,
  onClose,
}: {
  level: ApprovalLevelDraft;
  index: number;
  /* BUG_041: the other levels — the save guard refuses an approver that
   * another level already uses. */
  siblings: ApprovalLevelDraft[];
  scope: AwScopeOptions;
  errors: Record<string, string>;
  onChange: (patch: Partial<ApprovalLevelDraft>) => void;
  onClose: () => void;
}) {
  const err = (k: string) => errors[`levels.${index}.${k}`];
  /* BUG_030: edits stay in a temporary copy — the level card behind the
   * popup must not change while the title is being typed. The copy is
   * applied to the wizard draft only when "Save level" is clicked;
   * Cancel, × and the overlay close without applying anything. */
  const [edited, setEdited] = useState<ApprovalLevelDraft>(level);
  const commit = (patch: Partial<ApprovalLevelDraft>) => setEdited((e) => ({ ...e, ...patch }));
  /* BUG_034: per-level validation runs on the Save attempt and stays live
   * afterwards, so the user sees exactly what blocks the save (and sees
   * it clear as the field is fixed). BUG_041: the other levels join the
   * check so a duplicate approver cannot be saved either. */
  const [saveAttempted, setSaveAttempted] = useState(false);
  const levelErrors = saveAttempted ? validateLevel(edited, siblings) : {};
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40" onClick={onClose}>
      <div
        className="bg-white rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between">
          <div>
            <h3 className="text-lg font-semibold text-slate-900">
              Edit level {index + 1} — Attendance Regularisation
            </h3>
            <p className="text-sm text-slate-500 mt-0.5">Let's configuration for the selected request type.</p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700 text-xl leading-none" title="Close">
            ×
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
          <Field label="Organization / Company" required error={err('organizationId')}>
            <SelectInput
              value={edited.organizationId}
              onChange={(v) => commit({ organizationId: v })}
              /* BUG_035: scope lists already lead with an entry of the same
               * value — dedupe so every dropdown entry appears once. */
              options={dedupeScopeOptions([ALL_ORG, ...scope.organizations])}
              error={!!err('organizationId')}
            />
          </Field>
          <Field label="Department" required>
            <SelectInput
              value={edited.departmentScope}
              onChange={(v) => commit({ departmentScope: v })}
              options={dedupeScopeOptions([ALL_DEPT, ...scope.departments])}
            />
          </Field>
          <Field label="Grade" required>
            <SelectInput
              value={edited.gradeScope}
              onChange={(v) => commit({ gradeScope: v })}
              options={dedupeScopeOptions([ALL_GRADE, ...scope.grades])}
            />
          </Field>
          <Field label="Approver Role / Name" required error={err('approverRole') || levelErrors.approverRole}>
            <SelectInput
              value={edited.approverRole}
              onChange={(v) => commit({ approverRole: v })}
              options={[{ value: '', label: 'Select Approver' }, ...scope.approvers]}
              error={!!(err('approverRole') || levelErrors.approverRole)}
            />
          </Field>
          <Field label="Level behaviour" required>
            <SelectInput
              value={edited.levelBehaviour}
              onChange={(v) => commit({ levelBehaviour: v })}
              options={LEVEL_BEHAVIOURS}
            />
          </Field>
          {/* BUG_038: title is required and capped at LEVEL_TITLE_MAX —
           * the popup guard blocks the save and shows the message. */}
          <Field label="Title" required error={err('title') || levelErrors.title}>
            <TextInput
              value={edited.title}
              onChange={(v) => commit({ title: v })}
              placeholder="Level 2"
              error={!!(err('title') || levelErrors.title)}
            />
          </Field>
        </div>

        {/* available actions (screen 3 checkboxes) */}
        <div className="mt-5">
          <p className="text-sm font-medium text-slate-700 mb-2">Available actions</p>
          <div className="flex flex-wrap items-center gap-4">
            {AW_LEVEL_ACTIONS.map((a) => {
              const on = edited.actions.includes(a);
              return (
                <label key={a} className="inline-flex items-center gap-1.5 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => {
                      const next = on
                        ? edited.actions.filter((x) => x !== a)
                        : [...edited.actions, a];
                      commit({ actions: next });
                    }}
                    className="w-4 h-4 rounded border-slate-300 accent-emerald-600"
                  />
                  {a === 'approve' ? 'Approved' : a === 'reject' ? 'Reject' : 'Recommend'}
                </label>
              );
            })}
            <label className="inline-flex items-center gap-1.5 text-sm text-slate-700 cursor-pointer ml-2">
              <Toggle checked={edited.commentOnReject} onChange={() => commit({ commentOnReject: !edited.commentOnReject })} />
              Comment mandatory on reject
            </label>
            <label className="inline-flex items-center gap-1.5 text-sm text-slate-700 cursor-pointer">
              <Toggle checked={edited.mandatory} onChange={() => commit({ mandatory: !edited.mandatory })} />
              Mandatory level
            </label>
          </div>
          {err('actions') || levelErrors.actions ? (
            <p className="text-xs text-red-600 mt-1.5">{err('actions') || levelErrors.actions}</p>
          ) : null}
        </div>

        <div className="flex items-center justify-end gap-3 mt-6 pt-4 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          {/* BUG_030: the temporary copy is applied to the wizard draft only
           * here — clicking Save level. BUG_034: Save level refuses to apply
           * a level that fails per-level validation (empty Approver) and
           * shows the message. */}
          <button
            type="button"
            onClick={() => {
              /* BUG_041: siblings join the check — the same approver must
               * not review two levels. */
              const errs = validateLevel(edited, siblings);
              if (Object.keys(errs).length > 0) {
                setSaveAttempted(true);
                return;
              }
              onChange(edited);
              onClose();
            }}
            className="h-10 px-5 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700"
          >
            Save level
          </button>
        </div>
      </div>
    </div>
  );
}

/* ═══════════════ Step 2 — Availability & Fail-Back + Proxy Management ═══════════════ */

export function StepAvailability(p: AwStepProps) {
  const { draft, set, scope, errors, onAddProxy, onEditProxy, onDeleteProxy, proxySaving } = p;
  const [showAdd, setShowAdd] = useState(false);
  /* BUG_052: the row being edited — its values prefill the modal and the
   * submit routes to onEditProxy instead of onAddProxy. */
  const [editRow, setEditRow] = useState<ProxyDraft | null>(null);

  return (
    <>
      <Card
        title="Approval Availability & Fail-Back and Proxy Management"
        description="This step configures how the system determines approver availability, routes requests to the next-level approver, and assigns HR fallback when needed."
      >
        {/* 3 info tiles (screen 4) */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <InfoTile icon={<FiUserCheck className="w-4 h-4" />} title="Assigned Approver" text="Current level's resolved approver" />
          <InfoTile icon={<FiChevronRight className="w-4 h-4" />} title="Next-Level Approver" text="Following level in the chain" />
          <InfoTile icon={<FiUser className="w-4 h-4" />} title="HR Fallback" text="Configured HR responsibility" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
          <Field label="Availability Source" helper="Unavailability comes only from leave / delegation / manual mark-out." error={errors['availability.source']}>
            <SelectInput
              value={draft.availability.source}
              onChange={(v) => set('availability.source', v)}
              options={[
                { value: 'delegation_leave_calendar', label: 'Delegation rules + leave calendar' },
                { value: 'manual_mark_out', label: 'Manual mark-out only' },
                { value: 'none', label: 'Always available' },
              ]}
              error={!!errors['availability.source']}
            />
          </Field>
          <Field label="HR Fallback Recipient" error={errors['availability.hrFallbackRecipient']}>
            <SelectInput
              value={draft.availability.hrFallbackRecipient}
              onChange={(v) => set('availability.hrFallbackRecipient', v)}
              options={[
                { value: 'hr_responsibility', label: "HR responsibility for employee's company" },
                { value: 'specific_hr', label: 'Specific HR user' },
                { value: 'none', label: 'No fallback' },
              ]}
              error={!!errors['availability.hrFallbackRecipient']}
            />
          </Field>
        </div>

        <div className="mt-4">
          <label className="flex items-start gap-3 px-4 py-3 rounded-lg border border-slate-200 bg-slate-50/50 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.availability.nonResponseMeansAbsent}
              onChange={(e) => set('availability.nonResponseMeansAbsent', e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 accent-emerald-600 mt-0.5"
            />
            <span>
              <span className="block text-sm font-medium text-slate-800">Non-response never means absent</span>
              <span className="block text-xs text-slate-500 mt-0.5 max-w-2xl">
                An approver who has not replied within any timeframe stays responsible. Unavailability comes only from
                leave / delegation / manual mark-out; SLA expiry is handled separately in the escalation section below.
              </span>
            </span>
          </label>
        </div>
      </Card>

      {/* Proxy Management panel (screen 5) */}
      <Card
        title="Proxy Management"
        description="Manage proxy settings for employee attendance regularisation. You can set a proxy who can approve attendance requests on your behalf."
        badge="Date-based, auditable temporary hand-over of approvals."
      >
        <div className="flex items-center justify-between mb-4">
          <p className="text-sm font-medium text-slate-700">Proxy Management</p>
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="h-9 px-4 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 inline-flex items-center gap-1.5"
          >
            <FiPlus className="w-4 h-4" /> Add Proxy
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/50">
                {['ORIGINAL APPROVER', 'PROXY', 'PERIOD', 'SCOPE', 'STATUS', 'ACTIONS'].map((h) => (
                  <th key={h} className="px-4 py-2.5 text-left text-[11px] font-bold text-slate-500 uppercase">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {draft.proxies.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                    <FiUsers className="w-10 h-10 mx-auto mb-2 text-slate-300" />
                    <p className="text-sm">No proxies yet — add one to hand over approvals temporarily.</p>
                  </td>
                </tr>
              ) : (
                draft.proxies.map((px, i) => (
                  <ProxyRow
                    key={px.id}
                    px={px}
                    error={errors[`proxies.${i}`]}
                    onEdit={() => setEditRow(px)}
                    onDelete={() => onDeleteProxy?.(px.id)}
                  />
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Add Proxy modal (screen 6) — BUG_051: the scope dropdown derives
       * from the active request group, so only that group's scopes appear.
       * BUG_052: the same modal edits a committed row (prefilled). */}
      {showAdd || editRow ? (
        <AddProxyModal
          group={draft.group}
          scope={scope}
          saving={proxySaving}
          mode={editRow ? 'edit' : 'add'}
          initial={
            editRow
              ? {
                  approverPerson: editRow.approverId ?? '',
                  proxyPerson: editRow.proxyId ?? '',
                  startDate: editRow.startDate,
                  endDate: editRow.endDate,
                  scope: editRow.scope,
                }
              : undefined
          }
          onClose={() => {
            setShowAdd(false);
            setEditRow(null);
          }}
          onSubmit={(row) => {
            if (editRow) onEditProxy?.(editRow.id, row);
            else onAddProxy?.(row);
            setShowAdd(false);
            setEditRow(null);
          }}
        />
      ) : null}
    </>
  );
}

function InfoTile({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
      <div className="flex items-center gap-2 text-slate-700">
        <span className="w-8 h-8 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-emerald-600">{icon}</span>
        <p className="text-sm font-semibold">{title}</p>
      </div>
      <p className="text-xs text-slate-500 mt-2">{text}</p>
    </div>
  );
}

function ProxyRow({ px, error, onEdit, onDelete }: { px: ProxyDraft; error?: string; onEdit: () => void; onDelete: () => void }) {
  const color =
    px.status === 'active'
      ? 'bg-emerald-100 text-emerald-700'
      : px.status === 'scheduled'
        ? 'bg-blue-100 text-blue-700'
        : 'bg-amber-100 text-amber-700';
  return (
    <tr className="border-b border-slate-100 hover:bg-slate-50/50">
      <td className="px-4 py-3">
        <p className="font-medium text-slate-800">{px.approverName}</p>
        <p className="text-[11px] text-slate-400">on behalf of</p>
        {/* BUG_045: a structurally broken row explains itself instead of
         * silently letting Next through. */}
        {error ? <p className="text-xs text-red-600 mt-1">{error}</p> : null}
      </td>
      <td className="px-4 py-3">
        <p className="font-medium text-slate-800">{px.proxyName}</p>
        <p className="text-[11px] text-slate-400">on behalf of</p>
      </td>
      <td className="px-4 py-3 text-slate-600">
        {fmtShort(px.startDate)} – {fmtShort(px.endDate)}
      </td>
      <td className="px-4 py-3">
        {/* BUG_051: request-type labels instead of the raw scope value. */}
        <span className="text-xs text-slate-600">{proxyScopeLabel(px.scope)}</span>
      </td>
      <td className="px-4 py-3">
        <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold uppercase ${color}`}>
          {px.status}
        </span>
      </td>
      <td className="px-4 py-3">
        {/* BUG_052: edit the delegation (prefilled modal) + delete. */}
        <div className="flex items-center gap-1">
          <button type="button" onClick={onEdit} className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-600 hover:bg-emerald-50" title="Edit proxy">
            <FiEdit2 className="w-4 h-4" />
          </button>
          <button type="button" onClick={onDelete} className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-50" title="Delete proxy">
            <FiTrash2 className="w-4 h-4" />
          </button>
        </div>
      </td>
    </tr>
  );
}

const fmtShort = (s: string): string => {
  const d = new Date(s + 'T00:00:00Z');
  return isNaN(d.getTime()) ? s : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

/* screen 6 — "Add proxy" modal: approver + proxy details with org/dept/grade
 * scope pickers on both sides, start/end dates and the scope dropdown */
function AddProxyModal({
  group,
  scope,
  saving,
  mode = 'add',
  initial,
  onClose,
  onSubmit,
}: {
  /* BUG_051: the active request group drives the scope options. */
  group: AwGroupKey;
  scope: AwScopeOptions;
  saving?: boolean;
  /* BUG_052: 'edit' prefills the committed row's values and routes the
   * submit to the update path; the heading and button read accordingly. */
  mode?: 'add' | 'edit';
  initial?: { approverPerson: string; proxyPerson: string; startDate: string; endDate: string; scope: string };
  onClose: () => void;
  onSubmit: (row: { approverPerson: string; proxyPerson: string; startDate: string; endDate: string; scope: string }) => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  /* BUG_052: a prefilled edit starts from the row's own values — including
   * its original start date, which stays valid when the edit keeps it. */
  const originalStart = mode === 'edit' ? (initial?.startDate ?? today) : undefined;
  const [approver, setApprover] = useState(initial?.approverPerson ?? '');
  const [proxy, setProxy] = useState(initial?.proxyPerson ?? '');
  const [startDate, setStartDate] = useState(initial?.startDate ?? today);
  const [endDate, setEndDate] = useState(initial?.endDate ?? today);
  const [scopeSel, setScopeSel] = useState(initial?.scope ?? 'all');

  /* BUG_047: the form explains itself — every failing rule shows its
   * message under its field, and a complete valid form always enables
   * the Add proxy button (it can never stay grey for good data).
   * BUG_050: the same `today` drives the picker's min and the validation.
   * BUG_052: in edit mode the row's own original start stays valid (an
   * unchanged start is legitimate history), so the row can be edited
   * without being forced to move a window it already carries. */
  const formErrors = validateProxyForm({ approverPerson: approver, proxyPerson: proxy, startDate, endDate }, today, originalStart);
  const canAdd = Object.keys(formErrors).length === 0;
  /* the pickers can only offer real entries when the directory loaded —
   * otherwise tell the user instead of greying the button silently. */
  const hasPersons = scope.persons.some((p) => p.value !== '');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-semibold text-slate-900">{mode === 'edit' ? 'Edit proxy' : 'Add proxy'}</h3>
        <p className="text-sm text-slate-500 mt-0.5">Select the approver and proxy details for attendance regularisation.</p>

        {!hasPersons ? (
          <p className="mt-4 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            No employee entries loaded — the person pickers are empty. Add employees first, then configure their proxies.
          </p>
        ) : null}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
          <Field label="Approver *" required error={formErrors.approver}>
            {/* BUG_046: scope.persons already leads with the placeholder —
             * dedupe so 'Select person/role' appears exactly once. */}
            <SelectInput value={approver} onChange={setApprover} error={!!formErrors.approver} options={dedupeScopeOptions([{ value: '', label: 'Select person/role' }, ...scope.persons])} />
          </Field>
          <Field label="Proxy *" required error={formErrors.proxy}>
            {/* BUG_046: same dedupe on the Proxy picker. */}
            <SelectInput value={proxy} onChange={setProxy} error={!!formErrors.proxy} options={dedupeScopeOptions([{ value: '', label: 'Select person/role' }, ...scope.persons])} />
          </Field>
          <Field label="Start date *" required error={formErrors.startDate}>
            {/* BUG_050: the picker cannot offer past dates at all. BUG_052:
             * an edit cannot move the start EARLIER than the row's own start
             * (that history stays legitimate), so the min is the original
             * start instead of today when editing. */}
            <TextInput type="date" value={startDate} onChange={setStartDate} min={mode === 'edit' ? (originalStart ?? today) : today} error={!!formErrors.startDate} />
          </Field>
          <Field label="End date *" required error={formErrors.endDate}>
            {/* BUG_049: the End date picker cannot offer dates before the
             * chosen start — the inversion is prevented at entry time. */}
            <TextInput type="date" value={endDate} onChange={setEndDate} min={startDate} error={!!formErrors.endDate} />
          </Field>
        </div>

        <div className="mt-4">
          <Field label="Scope">
            {/* BUG_051: only the active group's scopes — "Hourly Permission"
             * no longer appears while configuring Attendance Regularisation. */}
            <SelectInput
              value={scopeSel}
              onChange={setScopeSel}
              options={proxyScopeOptions(group)}
            />
          </Field>
        </div>

        <div className="flex items-center justify-end gap-3 mt-6 pt-4 border-t border-slate-100">
          <button type="button" onClick={onClose} className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50">
            Cancel
          </button>
          <button
            type="button"
            disabled={!canAdd || saving}
            title={canAdd ? (mode === 'edit' ? 'Save the proxy delegation changes' : 'Add the proxy delegation') : 'Fill all mandatory fields to add the proxy'}
            onClick={() => onSubmit({ approverPerson: approver, proxyPerson: proxy, startDate, endDate, scope: scopeSel })}
            className="h-10 px-5 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 disabled:opacity-40"
          >
            {saving ? (mode === 'edit' ? 'Saving…' : 'Adding…') : mode === 'edit' ? 'Save changes' : 'Add proxy'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ═══════════════ Step 3 — Escalation Matrix (BUG_053) ═══════════════ */

export function StepSla(p: AwStepProps) {
  const { draft, set, errors } = p;
  return (
    <Card
      /* BUG_053: the specification names this step "Escalation Matrix" —
       * the registry title, this heading and the stepper all read the same. */
      title="Escalation Matrix"
      description="Configure SLA timelines and escalation rules for approval requests. Define escalation levels, set escalation time and choose the next approver, in case of delays."
      badge="SAMPLE VALUES"
    >
      <p className="text-xs text-slate-400 -mt-2 mb-4">
        Separate from availability. SLA sweep already exists in the workflow builder.
      </p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* BUG_054: the field reads the same key the sla validator writes
         * (errors.slaHours never existed, so a disabled Next had no reason) —
         * and the message is the QA's exact "Enter hours between 1 and 168". */}
        <Field label="Approval SLA per level *" required error={errors['sla.slaHours']} helper="Hours an approver has before escalation (1–168).">
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={1}
              max={168}
              /* BUG_056: whole numbers only — the stepper moves in 1-hour
               * steps (typing 2.5 is still caught by validation). */
              step={1}
              value={draft.sla.slaHours}
              onChange={(e) => {
                /* BUG_055: remove leading zeros as the value is entered —
                 * the parsed number goes into the draft while the field is
                 * rewritten with the canonical text (React leaves the DOM
                 * text alone when the value prop is unchanged, so a typed
                 * "012" would otherwise stay visible next to a draft of 12). */
                const t = normalizeSlaHoursInput(e.target.value);
                if (t !== e.target.value) e.target.value = t;
                const n = Number(t);
                set('sla.slaHours', Number.isFinite(n) ? n : 0);
              }}
              className="w-24 h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
            />
            <span className="text-sm text-slate-500">hours</span>
          </div>
        </Field>
        <Field label="Escalation Trigger">
          <SelectInput
            value={draft.sla.escalationTrigger}
            onChange={(v) => set('sla.escalationTrigger', v)}
            options={[
              { value: 'sla_expiry', label: 'SLA expiry (existing sweep)' },
              { value: 'manual', label: 'Manual escalation only' },
              { value: 'none', label: 'None' },
            ]}
          />
        </Field>
        <Field label="Escalation Recipient">
          <SelectInput
            value={draft.sla.escalationRecipient}
            onChange={(v) => set('sla.escalationRecipient', v)}
            options={[
              { value: 'next_level', label: escalationRecipientLabel('next_level') },
              { value: 'hr_fallback', label: escalationRecipientLabel('hr_fallback') },
              { value: 'original', label: escalationRecipientLabel('original') },
            ]}
          />
        </Field>
        <Field label="Notifications">
          <SelectInput
            value={draft.sla.notifications}
            onChange={(v) => set('sla.notifications', v)}
            options={[
              { value: 'in_app_email', label: 'In-app + email (client spec)' },
              { value: 'in_app', label: 'In-app only' },
              { value: 'email', label: 'Email only' },
              { value: 'none', label: 'None' },
            ]}
          />
        </Field>
      </div>

      {/* BUG_058: the last level has no next level to escalate to when the
       * recipient is the next level — its escalations fall back to HR, and
       * the warning says so instead of showing nothing. */}
      {escalationFallbackWarning(draft) ? (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-4 flex items-start gap-2">
          <FiAlertTriangle className="w-3.5 h-3.5 mt-0.5 text-amber-500 shrink-0" />
          <span>{escalationFallbackWarning(draft)}</span>
        </p>
      ) : null}

      {/* auto-escalate toggle (screen 7) */}
      <label className="flex items-start gap-3 px-4 py-3 mt-4 rounded-lg border border-slate-200 bg-slate-50/50 cursor-pointer">
        <Toggle checked={draft.sla.autoEscalate} onChange={() => set('sla.autoEscalate', !draft.sla.autoEscalate)} />
        <span>
          <span className="block text-sm font-medium text-slate-800">Auto-escalate on SLA breach</span>
          <span className="block text-xs text-slate-500 mt-0.5 max-w-2xl">
            Escalation re-assigns the pending level; approval history records both the original and the escalated approver
            (documented requirement).
          </span>
        </span>
      </label>
    </Card>
  );
}

/* ═══════════════ Step 4 — Workflow Preview ═══════════════ */

export function StepPreview(p: AwStepProps) {
  const { draft, scope } = p;
  const [scenario, setScenario] = useState<AwScenario>('normal');
  const steps = simulateRouting(draft, scenario);
  /* BUG_060: the real proxy state the preview shows — how many
   * delegations are configured and which are active right now. */
  const proxies = proxySummary(draft);
  const proxySummaryLabel =
    proxies.total === 0
      ? 'None configured'
      : `${proxies.total} configured${proxies.active.length > 0 ? ` — ${proxies.active.join(', ')} (active)` : ' — none active'}`;

  return (
    <Card
      title="Preview & Finish"
      description="Review the configured approval workflow and make sure all details are correct before finishing."
      badge="Prototype simulation — sample data"
    >
      {/* BUG_059: the preview is built from the CURRENT wizard levels — one
       * row per level, each carrying its configured approver and its real
       * scope values (the old summary read only the first level, and the
       * wizard used to seed the engine's blueprint chain — "Reporting
       * Manager" / "HR Administrator" — instead of the configured levels). */}
      <div className="mb-6">
        <p className="text-sm font-semibold text-slate-800 mb-2">Configured approval levels</p>
        {draft.levels.length === 0 ? (
          <p className="text-sm text-slate-400">No levels configured yet — add them on Step 1.</p>
        ) : (
          <div className="space-y-2">
            {draft.levels.map((l, i) => (
              <div key={i} className="rounded-xl border border-slate-200 bg-slate-50/50 px-4 py-3 flex items-start gap-3">
                <span className="flex items-center justify-center w-7 h-7 rounded-full bg-emerald-100 text-emerald-700 text-xs font-bold shrink-0 mt-0.5">
                  {i + 1}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-slate-900">
                    {l.title}
                    {l.approverPerson ? <span className="text-slate-400 font-normal"> — {l.approverPerson}</span> : null}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] text-slate-500">
                    <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200">
                      {l.approverRole
                        ? (scope.approvers.find((a) => a.value === l.approverRole)?.label ?? l.approverRole)
                        : 'Approver not configured'}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200">
                      {l.organizationId
                        ? (scope.organizations.find((o) => o.value === l.organizationId)?.label ?? l.organizationId)
                        : 'All organizations'}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200">
                      {l.departmentScope === 'all'
                        ? 'All departments'
                        : (scope.departments.find((d) => d.value === l.departmentScope)?.label ?? l.departmentScope)}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200">
                      {l.gradeScope === 'all'
                        ? 'All grades'
                        : (scope.grades.find((g) => g.value === l.gradeScope)?.label ?? l.gradeScope)}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200">
                      {levelActionsLabel(l.actions, l.commentOnReject)}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* BUG_060: the preview shows the real configured settings — SLA per
       * level, escalation, availability and the configured proxies (the
       * old preview omitted all of them). */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-1 mb-6">
        <SummaryRow label="SLA per level" value={`${draft.sla.slaHours} hours`} />
        <SummaryRow
          label="Escalation"
          value={`${escalationRecipientLabel(draft.sla.escalationRecipient)}${draft.sla.autoEscalate ? ' (auto)' : ''}`}
        />
        <SummaryRow label="Availability source" value={availabilitySourceLabel(draft.availability.source)} />
        <SummaryRow label="Proxies" value={proxySummaryLabel} />
      </div>

      {/* simulator (screen 8 right panel) */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-5">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <p className="text-sm font-semibold text-slate-800">Workflow Preview / Simulator</p>
            <p className="text-xs text-slate-500 mt-0.5">
              See how a request routes under the current configuration. Simulated with sample employees — not connected to live data.
            </p>
          </div>
          <div className="w-64">
            <Field label="Scenario">
              <SelectInput
                value={scenario}
                onChange={(v) => setScenario(v as AwScenario)}
                options={AW_SCENARIOS.map((s) => ({ value: s.value, label: s.label }))}
              />
            </Field>
          </div>
        </div>

        <div className="mt-5 space-y-2">
          {steps.map((s, i) => (
            <SimRow key={i} step={s} last={i === steps.length - 1} />
          ))}
        </div>

        <div className="mt-4 flex items-start gap-2 text-xs text-slate-500">
          <FiAlertTriangle className="w-3.5 h-3.5 mt-0.5 text-amber-500 shrink-0" />
          <span>{draft.auditNote}</span>
        </div>
      </div>
    </Card>
  );
}

function SimRow({ step, last }: { step: ReturnType<typeof simulateRouting>[number]; last: boolean }) {
  const circle =
    step.kind === 'submit'
      ? 'bg-slate-800 text-white'
      : step.kind === 'final'
        ? 'bg-emerald-600 text-white'
        : 'bg-emerald-100 text-emerald-700';
  return (
    <div className="flex items-center gap-3">
      <span className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${circle}`}>
        {step.kind === 'submit' ? <FiUserPlus className="w-3.5 h-3.5" /> : step.kind === 'final' ? <FiRefreshCw className="w-3.5 h-3.5" /> : <FiClock className="w-3.5 h-3.5" />}
      </span>
      <div className="flex-1 flex items-center justify-between gap-3">
        <p className="text-sm text-slate-700">{step.text}</p>
        {step.badge ? (
          <span className="text-[10px] font-bold tracking-wider text-slate-400 border border-slate-200 rounded px-1.5 py-0.5 shrink-0">
            {step.badge}
          </span>
        ) : null}
      </div>
      {!last ? <FiChevronRight className="w-4 h-4 text-slate-300 shrink-0" /> : null}
    </div>
  );
}

/* ═══════════════ Step 5 — Finish ═══════════════ */

export function StepFinish(p: AwStepProps) {
  const { draft } = p;
  return (
    <Card
      title="Finish"
      description="Review your configuration and run a preview. Saving applies the workflow to the request types selected in step 1."
    >
      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2">
        <SummaryRow label="Workflow name" value={draft.name} />
        <SummaryRow label="Levels" value={String(draft.levels.length)} />
        <SummaryRow label="Request types" value={draft.requestTypes.join(', ')} />
        <SummaryRow label="Availability source" value={availabilitySourceLabel(draft.availability.source)} />
        {/* BUG_044: the kept HR fallback recipient is visible in the summary
         * QA reads after changing it on Step 2. */}
        <SummaryRow label="HR fallback recipient" value={hrFallbackRecipientLabel(draft.availability.hrFallbackRecipient)} />
        <SummaryRow label="SLA per level" value={`${draft.sla.slaHours} hours`} />
        <SummaryRow label="Escalation" value={`${escalationRecipientLabel(draft.sla.escalationRecipient)}${draft.sla.autoEscalate ? ' (auto)' : ''}`} />
        <SummaryRow label="Proxies" value={String(draft.proxies.length)} />
        <SummaryRow label="Notifications" value={draft.sla.notifications.replace(/_/g, ' ')} />
      </div>
      <p className="text-xs text-slate-400 mt-4">{draft.auditNote}</p>
    </Card>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-slate-100 py-1.5">
      <span className="text-sm text-slate-500">{label}</span>
      <span className="text-sm font-medium text-slate-800 text-right">{value}</span>
    </div>
  );
}

/* NOTE: these are rendered as proper JSX elements (<StepHierarchy …/>) so
 * React sees a stable component per step — calling them as functions would
 * reorder hooks between steps and crash ("Rendered more hooks than during
 * the previous render"). Kept exported for reference/step-maps. */
export const AW_STEP_BODIES: ((p: AwStepProps) => JSX.Element)[] = [
  StepHierarchy,
  StepAvailability,
  StepSla,
  StepPreview,
  StepFinish,
];

export type { AwStep };
