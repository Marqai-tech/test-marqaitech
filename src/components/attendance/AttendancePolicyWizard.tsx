'use client';

/**
 * Attendance Policy Wizard — shared embed.
 *
 * The exact 8-step wizard from Attendance → Policy Rules → Add Policy
 * (Policy Information → Applicability → Grace, Late and Early Logs → Working
 * hours and Evaluation → Overtime → Weekend rules → Auto-Present → Review &
 * configure), extracted so OTHER modules can create attendance policies the
 * same way. First consumer: Pre Boarding & Onboarding → Policy
 * Acknowledgement → Add Policy → Attendance ("that entire thing synced here").
 *
 * Same model, same validation, same POST /api/attendance-policy-versions —
 * so a policy created here is a first-class AttendancePolicyVersion that the
 * Attendance module lists and enforces. onSaved fires after the version is
 * persisted so the caller can refresh its own lists.
 */

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  FiChevronLeft, FiChevronRight, FiCheck, FiSave,
} from 'react-icons/fi';
import toast from 'react-hot-toast';
import { getAuthHeaders as getSessionAuthHeaders } from '@/lib/token-storage';
import {
  WIZARD_STEPS,
  createDefaultPolicyDraft,
  validateStep,
  validateAll,
  buildSavePayload,
  SCOPE_ALL,
  type PolicyDraft,
} from '@/lib/attendance-policy-wizard/model';
import {
  StepPolicyInfo,
  StepApplicability,
  StepGraceLate,
  StepWorkingHours,
  StepOvertime,
  StepWeekendRules,
  StepAutoPresent,
  StepReview,
  type ScopeOptions,
} from '@/app/(dashboard)/attendance/policy-rules/steps';

const EMPTY_SCOPE: ScopeOptions = {
  locations: [{ value: SCOPE_ALL, label: 'All locations' }],
  departments: [{ value: SCOPE_ALL, label: 'All departments' }],
  shifts: [{ value: SCOPE_ALL, label: 'All shifts' }],
  employees: [{ value: '', label: 'None — apply to the scope above' }],
};

/* immutable nested set: set(draft, 'graceLate.gracePeriodMinutes', 10) */
function setIn<T>(obj: T, path: string, value: unknown): T {
  const keys = path.split('.');
  const clone: Record<string, unknown> = Array.isArray(obj) ? [...(obj as unknown[])] : { ...(obj as Record<string, unknown>) };
  let cur = clone;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    const nextVal = cur[k];
    cur[k] = Array.isArray(nextVal) ? [...(nextVal as unknown[])] : { ...(nextVal as Record<string, unknown>) };
    cur = cur[k] as Record<string, unknown>;
  }
  cur[keys[keys.length - 1]] = value;
  return clone as unknown as T;
}

const STEP_BODIES: ((p: { draft: PolicyDraft; set: (path: string, value: unknown) => void; errors: Record<string, string>; scope: ScopeOptions }) => JSX.Element)[] = [
  StepPolicyInfo,
  StepApplicability,
  StepGraceLate,
  StepWorkingHours,
  StepOvertime,
  StepWeekendRules,
  StepAutoPresent,
  StepReview,
];

export default function AttendancePolicyWizard({ onCancel, onSaved }: {
  onCancel: () => void;
  /** Called after a policy version is saved on the server. */
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<PolicyDraft>(createDefaultPolicyDraft());
  const [step, setStep] = useState(0);
  const [visited, setVisited] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [scope, setScope] = useState<ScopeOptions>(EMPTY_SCOPE);

  /* live per-step validation — drives the glowing Next button */
  const stepKey = WIZARD_STEPS[step]?.key ?? 'policy-info';
  const stepErrors = useMemo(
    () => (stepKey === 'review' ? { ok: true, errors: {} } : validateStep(stepKey, draft)),
    [stepKey, draft]
  );
  const stepValid = stepKey === 'review' || stepErrors.ok;

  const set = useCallback((path: string, value: unknown) => {
    setDraft((d) => setIn(d, path, value));
  }, []);

  /* same scope options as the Attendance module (branches/departments/shifts/employees) */
  useEffect(() => {
    const headers = getSessionAuthHeaders();
    const safe = async <T,>(url: string): Promise<T | null> => {
      try {
        const res = await fetch(url, { headers });
        if (!res.ok) return null;
        return (await res.json()) as T;
      } catch {
        return null;
      }
    };
    (async () => {
      const [branches, departments, shifts, employees] = await Promise.all([
        safe<{ data: { id: string; name: string }[] }>('/api/branches?limit=100'),
        safe<{ data: { id: string; name: string }[] }>('/api/departments?limit=100'),
        safe<{ data: { id: string; name: string }[] }>('/api/shifts?limit=100'),
        safe<{ employees: { id: string; firstName: string; lastName: string; employeeId?: string }[] }>(
          '/api/employees?limit=100&status=active'
        ),
      ]);
      setScope({
        locations: [
          { value: SCOPE_ALL, label: 'All locations' },
          ...(branches?.data ?? []).map((b) => ({ value: b.id, label: b.name })),
        ],
        departments: [
          { value: SCOPE_ALL, label: 'All departments' },
          ...(departments?.data ?? []).map((d) => ({ value: d.id, label: d.name })),
        ],
        shifts: [
          { value: SCOPE_ALL, label: 'All shifts' },
          ...(shifts?.data ?? []).map((s) => ({ value: s.id, label: s.name ?? 'Shift' })),
        ],
        employees: [
          { value: '', label: 'None — apply to the scope above' },
          ...(employees?.employees ?? []).map((e) => ({
            value: e.id,
            label: `${e.firstName ?? ''} ${e.lastName ?? ''}${e.employeeId ? ' — ' + e.employeeId : ''}`.trim(),
          })),
        ],
      });
      setLoaded(true);
    })();
  }, []);

  const goNext = () => {
    if (!stepValid) {
      setShowErrors(true);
      return;
    }
    setShowErrors(false);
    setStep((s) => Math.min(s + 1, WIZARD_STEPS.length - 1));
    setVisited((v) => Math.max(v, Math.min(step + 1, WIZARD_STEPS.length - 1)));
  };

  const goPrev = () => {
    setShowErrors(false);
    setStep((s) => Math.max(s - 1, 0));
  };

  const jumpTo = (i: number) => {
    if (i <= visited && i !== step) {
      setShowErrors(false);
      setStep(i);
    }
  };

  /* ── save: new immutable version, then hand control back ── */
  const onSave = async () => {
    const v = validateAll(draft);
    if (!v.ok) {
      setShowErrors(true);
      const firstKey = Object.keys(v.errors)[0];
      const firstStep = WIZARD_STEPS.findIndex((s) => firstKey.startsWith(s.key + '.'));
      if (firstStep >= 0) {
        setStep(firstStep);
        setVisited((x) => Math.max(x, firstStep));
      }
      toast.error('Fix the highlighted fields before saving');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/attendance-policy-versions', {
        method: 'POST',
        headers: getSessionAuthHeaders(),
        body: JSON.stringify(buildSavePayload(draft)),
      });
      const j = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) {
        toast.error(j.error || 'Save failed');
        return;
      }
      toast.success(j.message || 'Attendance policy saved — new immutable version created');
      onSaved();
    } catch {
      toast.error('Save failed — network error');
    } finally {
      setSaving(false);
    }
  };

  const errorsShown = showErrors ? stepErrors.errors : {};
  return (
    <div className="space-y-4">
      {/* stepper */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm px-4 py-4 overflow-x-auto">
        <div className="flex items-center min-w-[760px]">
          {WIZARD_STEPS.map((s, i) => {
            const done = i < step;
            const active = i === step;
            return (
              <Fragment key={s.key}>
                <button
                  type="button"
                  onClick={() => jumpTo(i)}
                  disabled={i > visited}
                  className="flex items-center gap-2 group disabled:cursor-default"
                >
                  <span
                    className={
                      'flex items-center justify-center w-8 h-8 rounded-full text-sm font-semibold transition-colors ' +
                      (done
                        ? 'bg-emerald-600 text-white'
                        : active
                          ? 'bg-emerald-600 text-white ring-4 ring-emerald-100'
                          : 'bg-slate-200 text-slate-500 group-hover:bg-slate-300')
                    }
                  >
                    {done ? <FiCheck className="w-4 h-4" /> : i + 1}
                  </span>
                  <span
                    className={
                      'text-xs whitespace-nowrap ' +
                      (active ? 'text-emerald-700 font-semibold' : done ? 'text-slate-600' : 'text-slate-400')
                    }
                  >
                    {s.title}
                  </span>
                </button>
                {i < WIZARD_STEPS.length - 1 ? (
                  <span className={'flex-1 h-0.5 mx-2 ' + (i < step ? 'bg-emerald-500' : 'bg-slate-200')} />
                ) : null}
              </Fragment>
            );
          })}
        </div>
      </div>

      {/* step body */}
      {loaded ? (
        STEP_BODIES[step]({ draft, set, errors: errorsShown, scope })
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-10 text-center text-sm text-slate-400">
          Loading policy wizard…
        </div>
      )}

      {/* footer — Next glows green when the step's mandatory fields are valid */}
      <div className="flex items-center justify-end gap-3">
        <button
          type="button"
          onClick={goPrev}
          disabled={step === 0}
          className={
            'inline-flex items-center gap-1.5 h-10 px-4 rounded-lg text-sm font-medium border border-emerald-300 text-emerald-700 ' +
            'hover:bg-emerald-50 disabled:opacity-40 disabled:cursor-default'
          }
        >
          <FiChevronLeft className="w-4 h-4" /> Previous
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="h-10 px-4 rounded-lg text-sm font-medium bg-slate-900 text-white hover:bg-slate-800"
        >
          Cancel
        </button>
        {step < WIZARD_STEPS.length - 1 ? (
          <button
            type="button"
            onClick={goNext}
            disabled={!stepValid}
            title={stepValid ? 'Continue to the next step' : 'Fill all mandatory fields to continue'}
            className={
              'inline-flex items-center gap-1.5 h-10 px-5 rounded-lg text-sm font-semibold transition-all ' +
              (stepValid
                ? 'bg-emerald-500 text-white shadow-[0_0_16px_rgba(16,185,129,0.55)] hover:bg-emerald-600'
                : 'bg-slate-200 text-slate-400 cursor-not-allowed')
            }
          >
            Next <FiChevronRight className="w-4 h-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onSave}
            disabled={saving || !loaded}
            className="inline-flex items-center gap-1.5 h-10 px-5 rounded-lg text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 shadow-[0_0_16px_rgba(16,185,129,0.55)]"
          >
            <FiSave className="w-4 h-4" /> {saving ? 'Saving…' : 'Save Policy'}
          </button>
        )}
      </div>
    </div>
  );
}
