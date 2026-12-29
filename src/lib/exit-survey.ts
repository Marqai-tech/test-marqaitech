/**
 * Exit survey — shared question definitions and helpers (HRMS_BUG_285)
 *
 * The employee answers the "Quick exit survey" on the resignation form
 * (My Resignation); the answers are stored on the Resignation row
 * (`surveyAnswers` JSONB: { reason, satisfaction, managerSupport, recommend,
 * rejoin, additional }). HR / Tenant Admin review the request in My Approvals,
 * where the same questions are listed with the employee's answers.
 *
 * Dependency-free (client-safe): one source of truth for the question labels
 * used by the self-service form AND the approver's Exit Survey section.
 */

export type ExitSurveyKey = 'reason' | 'satisfaction' | 'managerSupport' | 'recommend' | 'rejoin';

export interface ExitSurveyQuestion {
  key: ExitSurveyKey;
  q: string;
  type: 'chips' | 'scale';
  /** Chip options (the main reason's options come from the exit-reason master at runtime). */
  opts?: string[];
  multi?: boolean;
  required?: boolean;
}

export const EXIT_SURVEY_QUESTIONS: ExitSurveyQuestion[] = [
  // HRMS_BUG_593 — the main reason is mandatory (mirrors the Reason category select)
  // BUG_263 — Q1 is single-select (multi: false)
  { key: 'reason', q: 'What is the main reason you are leaving?', type: 'chips', multi: false, required: true },
  { key: 'satisfaction', q: 'How satisfied were you with your role overall?', type: 'scale' },
  { key: 'managerSupport', q: 'How would you rate support from your manager?', type: 'scale' },
  { key: 'recommend', q: 'Would you recommend us as a place to work?', type: 'chips', opts: ['Yes', 'Maybe', 'No'] },
  { key: 'rejoin', q: 'Would you consider rejoining in future?', type: 'chips', opts: ['Yes', 'Maybe', 'No'] },
];

export type ExitSurveyAnswers = Partial<Record<ExitSurveyKey, string | number | null>>;

/** Tolerant reader for the stored JSONB (object, JSON string, legacy array → null). */
export function normalizeExitSurvey(raw: unknown): ExitSurveyAnswers {
  let src: unknown = raw;
  if (typeof src === 'string') {
    try { src = JSON.parse(src); } catch { return {}; }
  }
  if (!src || typeof src !== 'object' || Array.isArray(src)) return {};
  const obj = src as Record<string, unknown>;
  const out: ExitSurveyAnswers = {};
  for (const q of EXIT_SURVEY_QUESTIONS) {
    const v = obj[q.key];
    if (q.type === 'scale') {
      const n = Number(v);
      out[q.key] = v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n;
    } else {
      const s = v === null || v === undefined ? '' : String(v).trim();
      out[q.key] = s || null;
    }
  }
  return out;
}

/** Number of questions with a real answer. */
export function exitSurveyAnsweredCount(answers: ExitSurveyAnswers | null | undefined): number {
  if (!answers) return 0;
  return EXIT_SURVEY_QUESTIONS.filter((q) => {
    const v = answers[q.key];
    return q.type === 'scale' ? typeof v === 'number' : typeof v === 'string' && v.trim() !== '';
  }).length;
}

/** Human-readable answer for the approver's Exit Survey section. */
export function exitSurveyAnswerText(q: ExitSurveyQuestion, v: string | number | null | undefined): string {
  if (q.type === 'scale') return typeof v === 'number' ? `${v} / 5` : 'Not answered';
  const s = typeof v === 'string' ? v.trim() : '';
  return s || 'Not answered';
}

/** Shape sent to the approver UI: answers + progress. */
export function exitSurveySummary(raw: unknown, detailedReason?: string | null, attachmentName?: string | null) {
  const answers = normalizeExitSurvey(raw);
  return {
    answers,
    answered: exitSurveyAnsweredCount(answers),
    total: EXIT_SURVEY_QUESTIONS.length,
    additional: typeof (raw as { additional?: unknown } | null)?.additional === 'string' ? String((raw as { additional: string }).additional) : '',
    detailedReason: detailedReason ? String(detailedReason) : '',
    attachmentName: attachmentName ? String(attachmentName) : null,
  };
}
