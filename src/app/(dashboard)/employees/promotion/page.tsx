'use client';

/**
 * Promotion (/employees/promotion) — NEW page built 1:1 on the 3Boxes
 * reference "Promotion" screen:
 *
 *  - stats4 tiles (Promotions this cycle / Pending approval / Avg. hike /
 *    Letters to acknowledge) — live counts from GET /api/employees/promotion;
 *  - Employee + Promotion Type selects; "Current → Proposed" xfer grid
 *    (designation / level / department / branch / reporting manager) with the
 *    current values read from the employee record;
 *  - Compensation — current CTC, hike % slider with the L-band check
 *    (outside 8-25% needs CHRO approval — the approval flow timeline says so),
 *    revised CTC, effective date, arrears, role-probation;
 *  - Justification — reason, performance rating (current rating read from the
 *    latest appraisal, proposed 1–5 rating with remarks for THIS promotion),
 *    time in current role (locked), justification, new responsibilities,
 *    supporting documents dropzone;
 *  - On Approval checks + footer (Save as Draft / Generate Letter / Submit
 *    for Approval);
 *  - right stack — Promotion preview card, Approval flow timeline, In
 *    pipeline card (live approve/reject on pending rows);
 *  - the letter generator modal — Classic / Modern / Celebration styles,
 *    include-checks, signatory, printable paper (Download PDF uses
 *    window.print scoped to the letter).
 *
 * Deep links from the Transfer page (?employeeId=&type=Promotion with
 * transfer) preselect the employee and the promotion type.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  apiUrl,
  Avatar,
  Badge,
  Btn,
  Card,
  Check,
  Dropzone,
  Field,
  getAuthHeaders,
  Grid,
  Icon,
  Input,
  LockedInput,
  Modal,
  PageHeader,
  Radio,
  Section,
  Select,
  Stat,
  Timeline,
  toast,
  useCompanyOptions,
  useEmployeeOptions,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
// BUG_317/516 — move rules shared with the Transfer screen (higher-level
// designations only for promotions; active employees only in the picker).
// Imports the dependency-free client-safe module (employee-promotion pulls the
// server leave/email stack and cannot reach a client bundle).
// HRMS_BUG_572/588 — level ↔ grade mapping of the Designations master.
import { filterDesignationsForMove, isMoveEligibleEmployee, designationGradeName } from '@/lib/transfer-move-rules';
// BUG_318 — CTC helpers: default salary structure + honest ₹ formatting.
import { defaultComponentsFromCtc, formatInrCtc, type CompensationComponent } from '@/lib/employee-compensation';
// feat(promotion rating) — the 1–5 rating scale shared with the appraisals
// (labels, star glyphs, validation) — dependency-free, client-safe.
import { RATING_LABELS, ratingStars, ratingLabel as ratingLabelOf, parseRating, type LatestRating, DEFAULT_RATING_PARAMETERS, RATING_PARAMETER_LIMIT, RATING_PARAMETER_NAME_MAX, cleanRatingParameterName, ratingsAverage, overallFromAverage, type RatingParameter } from '@/lib/promotion-rating';
import '../emp-styles.css';

const ALLOWED_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

const PROMO_TYPES = ['Vertical (role + level)', 'Grade only (same role)', 'Promotion with transfer', 'Acting / interim role', 'Out-of-cycle'];
const LETTER_STYLES = ['Classic', 'Modern', 'Celebration'];
const PROMO_REASONS = ['Consistent high performance', 'Expanded responsibilities', 'Annual appraisal cycle', 'Retention', 'Vacancy / backfill', 'Skill certification'];
// Grade labels follow the master ladder (1 = Junior … 4+ = Manager → E1/E2/E3/M1).
const ALL_GRADE_LABELS = [1, 2, 3, 4].map((l) => designationGradeName(l));

interface PromoStats {
  promotionsThisCycle: number;
  pendingApproval: number;
  avgHike: string;
  lettersToAcknowledge: number;
}

interface PipelineRow {
  id: string;
  requestNo: string | null;
  employeeName: string;
  code: string;
  fromDesignation: string;
  toDesignation: string;
  hikePercent: number | null;
  revisedCtc: number | null;
  status: string;
  effectiveDate: string | null;
  letterStatus: string | null;
  letterSentAt: string | null;
  letterDeliveredAt?: string | null;
  /** HRMS_BUG_575 — live approval-engine chain when a Promotion workflow is configured. */
  approval?: ApprovalView | null;
  /** feat(promotion rating) — the 1–5 rating proposed with this promotion. */
  rating?: number | null;
  ratingLabel?: string | null;
}

/** Same shape as the transfer API's approval view (HRMS_BUG_575). */
interface ApprovalStepView {
  levelNo: number;
  approverLabel: string;
  status: string;
  comments: string | null;
  decidedAt: string | null;
  viaProxy: boolean;
}
interface ApprovalView {
  requestNo: string;
  status: string;
  currentLevel: number;
  totalLevels: number;
  steps: ApprovalStepView[];
}
interface ApprovalFlowConfig {
  configured: boolean;
  tiers: Array<{ label: string; approverType: string }>;
  options: unknown;
}

interface PromoEmployee {
  id: string;
  code: string;
  name: string;
  designation: string | null;
  level: string;
  /** Numeric grade level from the Designation master (BUG_317 — drives the
   *  higher-level-only designation list). */
  designationLevel?: number | null;
  department: string | null;
  /** HRMS_BUG_588 — master department id, so the next rung is preferred from
   *  the employee's own department. */
  departmentId?: string | null;
  branch: string | null;
  managerName: string | null;
  salary: number;
  ctcProvided?: boolean;
  salaryCurrency: string;
  dateOfJoining: string | null;
  status: string;
}

interface HistoryRow {
  id: string;
  requestNo: string | null;
  fromDesignation: string;
  toDesignation: string;
  effectiveDate: string | null;
  salaryChange: number | null;
  reason: string;
  status: string;
  approvedBy: string;
  approvedAt: string | null;
  promotionType: string | null;
  hikePercent: number | null;
  proposedCtc: number | null;
  currentCtc: number | null;
  proposedComponents: CompensationComponent[] | null;
  letterStatus: string | null;
  letterSentAt: string | null;
  /** HRMS_BUG_574 — set when the employee opened the letter. */
  letterDeliveredAt?: string | null;
  /** feat(promotion rating) — rating recorded with the promotion. */
  rating?: number | null;
  ratingLabel?: string | null;
  ratingRemarks?: string | null;
}

interface DesignationRow {
  id: string;
  title: string;
  level: number | null;
  departmentId?: string | null;
  departmentName?: string | null;
}

function inr(n: number): string {
  return `₹ ${Math.round(n).toLocaleString('en-IN')}`;
}

/** BUG_318 — CTC display: 'Not provided' when no CTC exists (never ₹0). */
function ctcLabel(n: number | null | undefined, currency = 'INR'): string {
  if (n === null || n === undefined || !Number.isFinite(Number(n)) || Number(n) <= 0) return 'Not provided';
  return formatInrCtc(Number(n), currency);
}

function fmtDate(v: string | null | undefined): string {
  if (!v) return '—';
  const d = new Date(v);
  return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** HRMS_BUG_588 — the proposed grade follows the selected designation's
 *  master level (Company → Grades derivation: 1 = E1 - Junior … 4+ = M1 -
 *  Manager); '' when the designation is not in the master. */
function gradeForDesignation(designations: DesignationRow[], title: string): string {
  const d = designations.find((x) => x.title.trim().toLowerCase() === String(title || '').trim().toLowerCase());
  return d ? designationGradeName(d.level) : '';
}

/** feat(promotion rating) — '★★★★☆ Excellent' for a 1–5 rating ('' when none). */
function ratingLine(v: number | null | undefined): string {
  const r = parseRating(v);
  return r === null ? '' : `${ratingStars(r)} ${RATING_LABELS[r]}`;
}

/** feat(promotion rating) — five clickable stars (5 → 1) with their labels. */
function StarPicker({ value, onChange }: { value: number | null; onChange: (v: number) => void }) {
  return (
    <div className="pr-stars" role="radiogroup" aria-label="Performance rating for this promotion">
      {[5, 4, 3, 2, 1].map((n) => {
        const filled = value !== null && n <= value;
        const selected = value === n;
        return (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={`${n} — ${RATING_LABELS[n]}`}
            title={`${n} — ${RATING_LABELS[n]}`}
            className={`pr-star${selected ? ' sel' : ''}${filled ? ' fill' : ''}`}
            onClick={() => onChange(n)}
          >
            <Icon name="star" size={22} fill={filled ? 'currentColor' : 'none'} />
            <span><b>{n}</b>{RATING_LABELS[n]}</span>
          </button>
        );
      })}
    </div>
  );
}

/** feat(promotion rating) — read-only star row (latest appraisal). */
function StarReadout({ value }: { value: number }) {
  return (
    <span className="pr-ro" aria-hidden="true">
      {[1, 2, 3, 4, 5].map((n) => <Icon key={n} name="star" size={14} fill={n <= value ? 'currentColor' : 'none'} />)}
    </span>
  );
}

/** HRMS_BUG_299 — compact five-star picker for ONE rating parameter (1 → 5). */
function StarRow({ value, onChange, label }: { value: number | null; onChange: (v: number) => void; label: string }) {
  return (
    <span className="pr-rt-stars" role="radiogroup" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => {
        const filled = value !== null && n <= value;
        return (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={`${n} — ${RATING_LABELS[n]}`}
            title={`${n} — ${RATING_LABELS[n]}`}
            className={`pr-rt-star${filled ? ' fill' : ''}`}
            onClick={() => onChange(n)}
          >
            <Icon name="star" size={18} fill={filled ? 'currentColor' : 'none'} />
          </button>
        );
      })}
    </span>
  );
}

export default function PromotionPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const userRole = useAuthStore((s) => s.user?.role) || '';
  const allowed = ALLOWED_ROLES.includes(userRole);

  const { managers, employees } = useEmployeeOptions();
  const { branches: companyBranches } = useCompanyOptions();
  const [designations, setDesignations] = useState<DesignationRow[]>([]);

  const [stats, setStats] = useState<PromoStats>({ promotionsThisCycle: 0, pendingApproval: 0, avgHike: '—', lettersToAcknowledge: 0 });
  const [pipeline, setPipeline] = useState<PipelineRow[]>([]);
  // HRMS_BUG_575 — the CONFIGURED Promotion workflow (levels) for the Approval flow panel.
  const [flow, setFlow] = useState<ApprovalFlowConfig | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  // BUG_316 — server-filtered promotable employees (active + joined + no
  // pending/approved termination or resignation, NOT EXISTS in the API).
  const [eligible, setEligible] = useState<Array<{ id: string; code: string; name: string; designation: string; designationLevel: number | null; department: string; branch: string; salary: number | null; dateOfJoining: string | null; employeeStatus: string }>>([]);

  // Employee selection — deep links preselect AND LOCK the picker:
  //   ?employee=<id>          (Growth Path History → Start promotion, BUG_321 / HRMS_BUG_576)
  //   ?employeeId=<id>&type=… (Transfer → Promotion with transfer)
  const [empId, setEmpId] = useState(() => searchParams.get('employee') || searchParams.get('employeeId') || '');
  const lockedFromQuery = Boolean(searchParams.get('employee') || searchParams.get('employeeId'));
  const [pickerUnlocked, setPickerUnlocked] = useState(false);
  const [emp, setEmp] = useState<PromoEmployee | null>(null);
  const [empLoading, setEmpLoading] = useState(false);

  // Form — mirrors the reference state
  const [fType, setFType] = useState(() => {
    const t = searchParams.get('type') || '';
    return PROMO_TYPES.includes(t) ? t : PROMO_TYPES[0];
  });
  // HRMS_BUG_588 — the proposed grade is derived from the selected designation's
  // master level; HR may still override it (keyed per employee, reset on role change).
  const [gradeChoice, setGradeChoice] = useState<{ emp: string; grade: string } | null>(null);
  const [fBranch, setFBranch] = useState('');
  const [fMgr, setFMgr] = useState('');
  const [pct, setPct] = useState(15);
  const [eff, setEff] = useState('');
  const [arrears, setArrears] = useState('Not applicable');
  const [probation, setProbation] = useState('None');
  const [reason, setReason] = useState(PROMO_REASONS[0]);
  const [just, setJust] = useState('');
  const [resp, setResp] = useState('');
  // feat(promotion rating) — the employee's latest appraisal rating (read-
  // only, pre-fills the proposed rating) and the 1–5 rating HR gives THIS
  // promotion (required before the letter / the submission) + optional remarks.
  const [latestRating, setLatestRating] = useState<LatestRating | null>(null);
  const [rating, setRating] = useState<number | null>(null);
  const [ratingRemarks, setRatingRemarks] = useState('');
  const [ratingError, setRatingError] = useState<string | null>(null);
  // HRMS_BUG_299 — parameter ratings (editable list); the overall `rating` follows
  // the average of the scores unless HR ticks the override and picks it.
  const [ratings, setRatings] = useState<RatingParameter[]>(() => DEFAULT_RATING_PARAMETERS.map((name) => ({ name, score: null })));
  const [overrideOverall, setOverrideOverall] = useState(false);
  const [newParam, setNewParam] = useState('');

  // BUG_318 — revised CTC: direct ₹/year input OR hike % (each derives the
  // other). The component table is editable; when untouched it is re-prefilled
  // from defaultComponentsFromCtc(revised) and must sum to the revised CTC.
  const [revisedInput, setRevisedInput] = useState('');
  const [comps, setComps] = useState<CompensationComponent[]>([]);
  const [compsDirty, setCompsDirty] = useState(false);
  const [compError, setCompError] = useState<string | null>(null);
  const [ctcError, setCtcError] = useState<string | null>(null);
  // HRMS_BUG_588 — server-side designation rule message (lower level / unknown title).
  const [desigError, setDesigError] = useState<string | null>(null);

  // Letter modal
  const [letter, setLetter] = useState(false);
  const [style, setStyle] = useState('Classic');
  const [opts, setOpts] = useState({ salary: true, resp: true, sign: true, ack: true, rating: true });
  const [signatory, setSignatory] = useState('HR Head');
  const [gen, setGen] = useState(false);
  // BUG_319 — delivery state of the letter (Send to employee).
  const [letterState, setLetterState] = useState<{ status: 'idle' | 'sending' | 'sent' | 'failed'; sentAt?: string | null; error?: string | null }>({ status: 'idle' });
  // The promotion row the letter was generated for (Send persists the form first).
  const [letterPromoId, setLetterPromoId] = useState<string | null>(null);

  // History modal
  const [histOpen, setHistOpen] = useState(false);
  const [hist, setHist] = useState<HistoryRow[]>([]);

  // Decisions on the pipeline
  const [busyId, setBusyId] = useState('');
  const [rejectId, setRejectId] = useState('');
  const [rejectReason, setRejectReason] = useState('');

  const fetchList = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const res = await fetch(apiUrl('/api/employees/promotion'), { headers: getAuthHeaders(), cache: 'no-store' });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'Failed to load promotion data');
      const st = (data.stats || {}) as PromoStats;
      setStats({
        promotionsThisCycle: Number(st.promotionsThisCycle) || 0,
        pendingApproval: Number(st.pendingApproval) || 0,
        avgHike: st.avgHike || '—',
        lettersToAcknowledge: Number(st.lettersToAcknowledge) || 0,
      });
      setPipeline(Array.isArray(data.pipeline) ? (data.pipeline as PipelineRow[]) : []);
      setFlow((data.approvalFlow as ApprovalFlowConfig | undefined) || null);
      // BUG_316 — active employees only in the picker (server NOT EXISTS).
      setEligible(Array.isArray(data.eligibleEmployees) ? (data.eligibleEmployees as typeof eligible) : []);
    } catch (err) {
      console.error('[Promotion] list fetch failed:', err);
      setListError(err instanceof Error ? err.message : 'Failed to load promotion data');
    } finally {
      setListLoading(false);
    }
  }, []);

  // Proposed role — the user's explicit choice for THIS employee, else the
  // level-based suggestion (derive-during-render; no sync setState in effects).
  // Declared before fetchDetail so the callback's setRoleChoice reference is
  // not a use-before-declaration (eslint react-hooks).
  const [roleChoice, setRoleChoice] = useState<{ emp: string; role: string } | null>(null);

  const fetchDetail = useCallback(async (id: string) => {
    setEmpLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/promotion?employeeId=${encodeURIComponent(id)}`), { headers: getAuthHeaders(), cache: 'no-store' });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'Failed to load the employee record');
      const e = data.employee as PromoEmployee;
      setEmp(e);
      setHist(Array.isArray(data.history) ? (data.history as HistoryRow[]) : []);
      setFBranch(e.branch || '');
      setFMgr(e.managerName || '');
      setPct(15);
      setRevisedInput('');
      setCompsDirty(false);
      setRoleChoice(null);
      setGradeChoice(null);
      // feat(promotion rating) — the latest appraisal is shown read-only; HRMS_BUG_299:
      // the parameters start unrated (one click pre-fills them from the appraisal)
      // and the overall rating follows their average.
      const lr = (data.latestRating as LatestRating | null) || null;
      setLatestRating(lr);
      setRatings(DEFAULT_RATING_PARAMETERS.map((name) => ({ name, score: null })));
      setOverrideOverall(false);
      setRating(null);
      setRatingRemarks('');
      setRatingError(null);
    } catch (err) {
      console.error('[Promotion] detail fetch failed:', err);
      setEmp(null);
      setLatestRating(null);
      setRatings(DEFAULT_RATING_PARAMETERS.map((name) => ({ name, score: null })));
      setOverrideOverall(false);
      setRating(null);
      setRatingRemarks('');
      setRatingError(null);
      toast(err instanceof Error ? err.message : 'Failed to load the employee record', 'red');
    } finally {
      setEmpLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      if (allowed) void fetchList();
      else setListLoading(false);
    });
  }, [allowed, fetchList]);

  // Designation master — titles, levels and departments for the proposed-role
  // select. HRMS_BUG_588: /api/designations answers { data } — the old reader
  // looked at `designations`/`items`, so the master never loaded and the
  // proposed-role list was always empty.
  useEffect(() => {
    queueMicrotask(() => {
      fetch(apiUrl('/api/designations?noDedupe=1&limit=500'), { headers: getAuthHeaders(), cache: 'no-store' })
        .then((r) => r.json())
        .then((d) => {
          const list = (d.data || d.designations || d.items || []) as Array<Record<string, unknown>>;
          setDesignations(list
            .filter((x) => x.title)
            .map((x) => ({
              id: String(x.id ?? ''),
              title: String(x.title),
              level: Number(x.level) || null,
              departmentId: x.departmentId ? String(x.departmentId) : null,
              departmentName: (x.department as Record<string, unknown> | undefined)?.name ? String((x.department as Record<string, unknown>).name) : null,
            })));
        })
        .catch(() => { /* master optional */ });
    });
  }, []);

  // Deep link + first-employee fallback + picks ALL flow through activeEmpId:
  // one effect drives every detail fetch (no sync setState in effects).
  const firstEmpId = employees.length ? String((employees[0] as { id?: unknown }).id) : '';
  const activeEmpId = empId || firstEmpId;
  useEffect(() => {
    if (!activeEmpId) return;
    queueMicrotask(() => { void fetchDetail(activeEmpId); });
  }, [activeEmpId, fetchDetail]);

  // BUG_318 (user note: "while adding an emp … we r not entering ctc details …
  // it is showing 0") — the REAL current CTC comes from the compensation
  // service (GET /api/employees/{id}/compensation); the employee payload
  // (already compensation-aware on the API side) is the fallback. Missing CTC
  // stays null → the UI reads 'Not provided', never ₹0.
  const [compCtc, setCompCtc] = useState<number | null>(null);
  const [compCurrency, setCompCurrency] = useState('INR');
  useEffect(() => {
    if (!activeEmpId) {
      // (reset off the synchronous effect body — react-hooks/set-state-in-effect)
      queueMicrotask(() => setCompCtc(null));
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      fetch(apiUrl(`/api/employees/${encodeURIComponent(activeEmpId)}/compensation`), { headers: getAuthHeaders(), cache: 'no-store' })
        .then((r) => r.json())
        .then((c) => {
          if (cancelled) return;
          const eff = c?.effective || c?.active || null;
          const ctcNum = eff && eff.ctc != null && Number(eff.ctc) > 0 ? Number(eff.ctc) : null;
          setCompCtc(ctcNum);
          if (eff?.currency) setCompCurrency(String(eff.currency));
        })
        .catch(() => { if (!cancelled) setCompCtc(null); });
    });
    return () => { cancelled = true; };
  }, [activeEmpId]);

  const pickEmp = (evOrOpt: React.ChangeEvent<HTMLSelectElement> | string) => {
    const opt = typeof evOrOpt === 'string' ? evOrOpt : evOrOpt?.target?.value || '';
    const id = opt.slice(opt.lastIndexOf('·') + 1).trim();
    // BUG_316 — resolve against the eligible list first, the hook list second.
    const row = (eligible.length ? eligible : []).find((e) => String(e.id) === id || String(e.code) === id)
      || employees.find((e: { id?: unknown; employeeId?: unknown }) => String(e.employeeId ?? e.id) === id || String(e.id) === id);
    const realId = String((row as { id?: unknown } | undefined)?.id ?? id);
    setEmpId(realId);
    setRoleChoice(null);
    setGradeChoice(null);
    setLetter(false);
    setLetterPromoId(null);
    setLetterState({ status: 'idle' });
  };

  const empOpt = useMemo(() => {
    if (!emp) return '';
    const code = emp.code || emp.id;
    return `${emp.name} · ${code}`;
  }, [emp]);

  // BUG_316 — picker options are ACTIVE employees only: the server-filtered
  // eligible list when it answered, else the client-side mirror of the rule.
  const empOptionsList = useMemo(() => {
    const source = eligible.length
      ? eligible
      : employees.filter((e: Record<string, unknown>) => isMoveEligibleEmployee(e));
    const opts = source.map((e: Record<string, unknown>) => {
      const name = String(e.name ?? `${String(e.firstName ?? '').trim()} ${String(e.lastName ?? '').trim()}`).trim();
      return `${name} · ${String(e.code ?? e.employeeId ?? e.id ?? '')}`;
    }).filter((x: string) => !x.startsWith(' · '));
    // Keep the preselected employee visible even before the lists settle.
    if (emp && !opts.some((o) => o.endsWith(`· ${emp.code || emp.id}`))) opts.push(`${emp.name} · ${emp.code || emp.id}`);
    return Array.from(new Set(opts));
  }, [eligible, employees, emp]);

  // Suggested next role — the first HIGHER-level designation (BUG_317: the
  // Promotion picker must never list the current role or a lower one).
  // HRMS_BUG_588 — the list is the Designations master filtered by the
  // employee's grade level (strictly higher), own department first.
  const higherDesignations = useMemo(
    () => (emp
      ? filterDesignationsForMove(designations, { title: emp.designation, level: emp.designationLevel ?? null }, 'promotion', { departmentId: emp.departmentId, departmentName: emp.department })
      : []),
    [emp, designations],
  );
  const suggestedRole = useMemo(() => higherDesignations[0]?.title || '', [higherDesignations]);

  const effectiveRole = roleChoice && roleChoice.emp === activeEmpId ? roleChoice.role : suggestedRole;
  // HRMS_BUG_588 — proposed grade set automatically from the chosen designation
  // (designation/grade mapping); the employee's current grade is the fallback.
  const fLevel = useMemo(
    () => (gradeChoice && gradeChoice.emp === activeEmpId ? gradeChoice.grade : (gradeForDesignation(designations, effectiveRole) || emp?.level || '')),
    [gradeChoice, activeEmpId, designations, effectiveRole, emp],
  );
  const gradeOptions = useMemo(() => Array.from(new Set([fLevel, ...ALL_GRADE_LABELS].filter(Boolean))), [fLevel]);

  const roleOptions = useMemo(() => {
    // BUG_317 — HIGHER-level designations only; the user's explicit choice is
    // kept visible so a saved draft's role does not vanish from the select.
    const titles = higherDesignations.map((d) => d.title);
    return Array.from(new Set([effectiveRole, ...titles].filter(Boolean)));
  }, [higherDesignations, effectiveRole]);

  const branchOptions = useMemo(() =>
    Array.from(new Set([fBranch, ...companyBranches].filter(Boolean))),
  [companyBranches, fBranch]);

  const managerOptions = useMemo(() => Array.from(new Set([fMgr, ...managers].filter(Boolean))), [managers, fMgr]);

  // BUG_318 — CTC state: the compensation service is the source of truth; the
  // employee payload (already compensation-aware) is the fallback. null means
  // 'Not provided' — the promotion with salary revision is blocked until HR
  // sets the CTC on the employee profile (inline error + link to the profile).
  const currentCtc: number | null = (() => {
    if (compCtc != null && compCtc > 0) return compCtc;
    const s = Number(emp?.salary);
    return Number.isFinite(s) && s > 0 ? s : null;
  })();
  const curCurrency = emp?.salaryCurrency || compCurrency || 'INR';
  const revisedCtcNum = revisedInput.trim() !== '' ? parseFloat(revisedInput.replace(/[^\d.]/g, '')) : null;
  const safeRevised = revisedCtcNum !== null && Number.isFinite(revisedCtcNum) && revisedCtcNum > 0 ? revisedCtcNum : null;
  const hasRevision = safeRevised !== null;
  // Components: pre-filled from defaultComponentsFromCtc(revised) until HR edits.
  const displayComps: CompensationComponent[] = (() => {
    if (compsDirty && comps.length) return comps;
    if (safeRevised !== null) return defaultComponentsFromCtc(safeRevised);
    return comps;
  })();
  const compsTotal = displayComps.reduce((s, c) => s + (Number(c.annual) || 0), 0);
  const compsMismatch = safeRevised !== null && displayComps.length > 0
    ? Math.abs(compsTotal - safeRevised) > 1 // ±₹1 rounding tolerance
    : false;
  const hikePct = safeRevised !== null && currentCtc
    ? Number((((safeRevised - currentCtc) / currentCtc) * 100).toFixed(1))
    : pct;
  const newCtc: number = safeRevised !== null ? safeRevised : (currentCtc ? currentCtc * (1 + pct / 100) : 0);
  const outOfBand = hikePct < 8 || hikePct > 25;
  const refNo = `MQ/HR/PRM/${new Date().getFullYear()}/${(emp?.code || '0000').replace(/\D/g, '').slice(-4) || '0000'}`;

  // ─── HRMS_BUG_299 — Ratings panel helpers ───
  const syncOverall = (next: RatingParameter[]) => { if (!overrideOverall) setRating(overallFromAverage(ratingsAverage(next))); };
  const setRatingScore = (index: number, score: number) => {
    const next = ratings.map((p, i) => (i === index ? { ...p, score } : p));
    setRatings(next); syncOverall(next); setRatingError(null);
  };
  const removeRatingParameter = (index: number) => {
    const next = ratings.filter((_, i) => i !== index);
    setRatings(next); syncOverall(next);
  };
  const addRatingParameter = () => {
    const name = cleanRatingParameterName(newParam);
    if (!name) return;
    if (ratings.some((p) => p.name.toLowerCase() === name.toLowerCase())) { setRatingError(`"${name}" is already in the ratings list`); return; }
    if (ratings.length >= RATING_PARAMETER_LIMIT) { setRatingError(`At most ${RATING_PARAMETER_LIMIT} rating parameters are allowed`); return; }
    setRatings([...ratings, { name, score: null }]); setNewParam(''); setRatingError(null);
  };
  const useLatestForAll = () => {
    if (!latestRating) return;
    const v = parseRating(latestRating.value);
    const next = ratings.map((p) => ({ ...p, score: v }));
    setRatings(next); setRating(v); setRatingError(null);
  };
  const toggleOverride = (on: boolean) => {
    setOverrideOverall(on);
    if (!on || rating === null) setRating(overallFromAverage(ratingsAverage(ratings)));
  };
  const unratedParameters = ratings.filter((p) => p.score === null).map((p) => p.name);
  const ratingRequiredMessage = () => (unratedParameters.length
    ? `Rate every parameter (1–5) — missing: ${unratedParameters.join(', ')}`
    : 'Set the overall rating (1–5)');

  // ─── Submit paths ───
  const post = async (draft: boolean): Promise<string | null> => {
    if (!emp) { toast('Select an employee first', 'red'); return null; }
    if (!effectiveRole.trim()) { toast('Proposed designation is required', 'red'); return null; }
    if (!draft && !eff) { toast('Pick the effective date', 'red'); return null; }
    if (!draft && !just.trim()) { toast('Add a justification — it is shown to the approvers', 'red'); return null; }
    // feat(promotion rating) + HRMS_BUG_299 — every parameter must be rated (and so
    // the overall rating set) before the promotion is submitted (inline error below
    // the panel, same as the justification check); drafts may stay partial.
    if (!draft && (unratedParameters.length > 0 || rating === null)) {
      const msg = `${ratingRequiredMessage()} before submitting the promotion`;
      setRatingError(msg);
      toast(msg, 'red');
      return null;
    }
    setRatingError(null);
    // BUG_318 — component totals must equal the revised CTC (inline + submit).
    if (hasRevision && compsMismatch) {
      setCompError(`Component total (${inr(compsTotal)}) must equal the revised CTC (${inr(safeRevised ?? 0)}) — adjust the rows or use Auto-balance.`);
      toast('The salary structure does not add up to the revised CTC', 'red');
      return null;
    }
    setCompError(null);
    // BUG_318 / HRMS_BUG_573 — a promotion WITH an explicit salary revision
    // requires the current CTC to exist (never ₹0): block with the exact inline
    // message and a link to the employee profile Compensation section. Without
    // a revision the promotion proceeds (no CTC change is written).
    if (!draft && hasRevision && currentCtc === null) {
      setCtcError('Enter the current CTC first — set it on the employee profile (Compensation)');
      toast('Enter the current CTC first — set it on the employee profile (Compensation)', 'red');
      return null;
    }
    setCtcError(null);
    try {
      const res = await fetch(apiUrl('/api/employees/promotion'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: emp.id,
          draft,
          toDesignation: effectiveRole,
          toLevel: fLevel,
          toDepartment: emp.department,
          toBranch: fBranch,
          toManagerName: fMgr,
          promotionType: fType,
          // HRMS_BUG_573 — the hike % is only a revision when a current CTC exists.
          hikePercent: currentCtc ? hikePct : undefined,
          revisedCtc: safeRevised ?? undefined,
          currentCtc: currentCtc ?? undefined,
          // The salary structure travels with the promotion whenever HR has a
          // revision (edited table, or the default split of the revised CTC).
          components: newCtc > 0 && displayComps.length ? displayComps : undefined,
          effectiveDate: eff || undefined,
          arrears,
          probation,
          reason,
          justification: just,
          responsibilities: resp,
          // feat(promotion rating) — 1–5 integer, its label and optional remarks.
          rating: rating ?? undefined,
          ratingLabel: rating !== null ? RATING_LABELS[rating] : undefined,
          ratingRemarks,
          // HRMS_BUG_299 — parameter ratings [{ name, score }]; `overall` only when HR overrides the average.
          ratings: { parameters: ratings, ...(overrideOverall && rating !== null ? { overall: rating } : {}) },
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data?.error) {
        // HRMS_BUG_588 — server per-field message (e.g. the designation rule) renders inline.
        const fe = data?.fieldErrors as Record<string, string> | undefined;
        setDesigError(fe?.designation || null);
        setRatingError(fe?.rating || null);
        const e = new Error(String(data?.error || 'Failed to save the promotion')) as Error & { fieldErrors?: Record<string, string> };
        e.fieldErrors = fe;
        throw e;
      }
      setDesigError(null);
      toast(draft ? 'Draft saved — find it in the pipeline' : 'Promotion sent for approval');
      void fetchList();
      const promo = data.promotion as { id?: string } | undefined;
      const newId = promo?.id || null;
      if (newId) setLetterPromoId(newId);
      return newId;
    } catch (err) {
      console.error('[Promotion] submit failed:', err);
      toast(err instanceof Error ? err.message : 'Failed to save the promotion', 'red');
      return null;
    }
  };

  /** BUG_319 — Send to employee: persist the promotion (if new), then the API
   *  renders the letter PDF, stores it in the employee's Documents, emails it
   *  and creates the in-app notification. Delivery state is shown in the UI. */
  const sendLetter = async () => {
    let promoId = letterPromoId;
    if (!promoId) {
      promoId = await post(false);
      if (!promoId) return; // post() already surfaced the error
    }
    setLetterState({ status: 'sending' });
    try {
      const res = await fetch(apiUrl('/api/employees/promotion'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          action: 'send_letter',
          id: promoId,
          signatory,
          justification: just,
          responsibilities: resp,
          // feat(promotion rating) — keep the row (and so the letter) on the rating shown.
          rating: rating ?? undefined,
          ratingRemarks,
          // HRMS_BUG_299 — the parameter list travels with the letter too.
          ratings: { parameters: ratings, ...(overrideOverall && rating !== null ? { overall: rating } : {}) },
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      // HRMS_BUG_574 — a partial delivery (in-app only, email failed) answers 200
      // with letterStatus 'sent' and an `error` explaining the failed channel.
      if (!res.ok) throw new Error(String(data?.error || 'Failed to send the letter'));
      const st = String(data.letterStatus || '');
      if (st === 'sent') {
        setLetterState({ status: 'sent', sentAt: String(data.letterSentAt || new Date().toISOString()), error: data.error ? String(data.error) : null });
        // HRMS_BUG_574 — one channel may fail while the other delivered the letter.
        toast(data.error ? String(data.error) : `Promotion letter sent to ${emp?.name || 'the employee'} — a copy is in their Documents`, data.error ? 'blue' : 'green');
      } else {
        setLetterState({ status: 'failed', error: String(data.error || 'The letter could not be emailed') });
        toast(String(data.error || 'The letter could not be emailed'), 'red');
      }
      void fetchList();
    } catch (err) {
      console.error('[Promotion] send letter failed:', err);
      const msg = err instanceof Error ? err.message : 'Failed to send the letter';
      setLetterState({ status: 'failed', error: msg });
      toast(msg, 'red');
    }
  };

  const generate = () => {
    if (!just.trim()) { toast('Add a justification before generating the letter', 'red'); return; }
    // feat(promotion rating) + HRMS_BUG_299 — the letter carries the parameter ratings
    // and the overall rating, so every parameter must be rated first.
    if (rating === null || unratedParameters.length > 0) {
      const msg = `${ratingRequiredMessage()} before generating the letter`;
      setRatingError(msg);
      toast(msg, 'red');
      return;
    }
    setRatingError(null);
    // BUG_319 — every open starts from a clean delivery state.
    setLetterState({ status: 'idle' });
    setGen(true);
    setTimeout(() => { setGen(false); setLetter(true); }, 500);
  };

  /** Print just the letter paper (Download PDF). */
  const printLetter = () => {
    const paper = document.getElementById('lt-paper-print');
    if (!paper) return;
    const w = window.open('', '_blank', 'width=900,height=1100');
    if (!w) { toast('Allow pop-ups to download the PDF', 'red'); return; }
    w.document.write(`<html><head><title>Promotion letter ${refNo}</title><style>
      body{font-family:Georgia,serif;margin:0;padding:24px;background:#fff;color:#2a3a35}
      .lt-paper{background:#fff;max-width:620px;margin:0 auto;font-size:12px;line-height:1.65;color:#2a3a35;position:relative}
      h1,h2,h3,h4{margin:8px 0}
      table{width:100%;border-collapse:collapse;margin:4px 0 12px;font-size:11px}
      th{text-align:left;background:#f6f8f7;padding:6px 10px}
      td{padding:6px 10px;border-bottom:1px solid #eef2f0}
      th:not(:first-child),td:not(:first-child){text-align:right}
      tr.tot td{font-weight:700;border-top:1.5px solid #2a3a35}
      .lt-sign{display:flex;justify-content:space-between;margin-top:22px}
      .lt-ack{width:200px}.lt-line{border-bottom:1px solid #94a39e;height:34px}
      .lt-foot{padding:10px 0;font-size:9px;color:#8aa09a;border-top:1px solid #e6ebe9;text-align:center;margin-top:18px}
      ul{padding-left:18px;margin:0 0 10px}
    </style></head><body>${paper.innerHTML}</body></html>`);
    w.document.close();
    setTimeout(() => { w.print(); }, 400);
  };

  // ─── Pipeline decisions ───
  const decide = async (id: string, action: 'approve' | 'reject', comments?: string) => {
    setBusyId(id);
    try {
      const res = await fetch(apiUrl(`/api/employees/promotion?id=${encodeURIComponent(id)}`), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action, comments }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data?.error) throw new Error(String(data?.error || 'Action failed'));
      toast(action === 'approve'
        ? `Promotion approved — record updated${Array.isArray(data.applied) && data.applied.length ? ` (${(data.applied as string[]).join(', ')})` : ''}`
        : 'Promotion rejected');
      setRejectId('');
      setRejectReason('');
      void fetchList();
      if (empId) void fetchDetail(empId);
    } catch (err) {
      console.error('[Promotion] decision failed:', err);
      toast(err instanceof Error ? err.message : 'Action failed', 'red');
    }
    setBusyId('');
  };

  /* ─── HRMS_BUG_575 — Approval flow timeline from the CONFIGURED levels ───
     The live engine chain of the newest pending request when one runs (status
     per level), else the configured tiers, else the honest unconfigured state. */
  const flowItems = useMemo(() => {
    const live = pipeline.find((p) => p.status === 'pending' && p.approval)?.approval;
    const sub = (s: ApprovalStepView) => {
      const base = s.status === 'approved' ? (s.comments ? `Approved · ${s.comments}` : 'Approved')
        : s.status === 'rejected' ? (s.comments ? `Rejected · ${s.comments}` : 'Rejected')
          : s.status === 'pending' ? 'Awaiting decision'
            : s.status === 'skipped' ? 'Skipped' : 'Not started';
      return s.viaProxy && s.status === 'approved' ? `${base} (via proxy)` : base;
    };
    const tail = [
      { t: 'Applied on final approval', s: 'Employee record, CTC and Growth Path History' },
      { t: 'Letter issued & e-signed', s: 'Employee acknowledgement' },
    ];
    if (live) {
      return [
        { t: 'Proposed by HR', s: `Request ${live.requestNo} · level ${live.currentLevel}/${live.totalLevels}`, state: 'done' },
        ...live.steps.map((s) => ({ t: `Level ${s.levelNo} — ${s.approverLabel || 'Approver'}`, s: sub(s), state: s.status === 'approved' ? 'done' : s.status === 'pending' ? 'cur' : '' })),
        ...tail,
      ];
    }
    if (flow?.configured && flow.tiers.length) {
      return [
        { t: 'Proposed by HR', s: 'You', state: 'done' },
        ...flow.tiers.map((t, i) => ({ t: `Level ${i + 1} — ${t.label}`, s: 'Configured level — decides from My Approvals' })),
        ...tail,
      ];
    }
    return [{ t: 'Not configured', s: 'No Active Promotion workflow — HR decides in-page. Configure levels under Approval Workflow Settings > Promotion.' }, ...tail];
  }, [pipeline, flow]);

  // HRMS_BUG_574 — ?letter=<promotionId>: the employee-facing letter view (also
  // reachable by HR from the pipeline). The API marks the letter 'delivered'
  // with a date when the employee opens it; the letter renders in a sandboxed
  // iframe so the letterhead styles never leak into the app shell.
  const letterLinkId = (searchParams.get('letter') || '').trim();
  const [viewer, setViewer] = useState<{ title: string; content: string; letterStatus: string; deliveredAt: string | null; toDesignation: string; fromDesignation: string } | null>(null);
  const [viewerError, setViewerError] = useState<string | null>(null);
  useEffect(() => {
    if (!letterLinkId) return;
    let cancelled = false;
    queueMicrotask(() => {
      fetch(apiUrl(`/api/employees/promotion?letterOf=${encodeURIComponent(letterLinkId)}`), { headers: getAuthHeaders(), cache: 'no-store' })
        .then((r) => r.json())
        .then((d: Record<string, unknown>) => {
          if (cancelled) return;
          if (!d?.letter) { setViewerError(String(d?.error || 'The letter could not be loaded')); return; }
          setViewer(d.letter as typeof viewer);
        })
        .catch((e) => { if (!cancelled) setViewerError(e instanceof Error ? e.message : 'Could not load the letter'); });
    });
    return () => { cancelled = true; };
  }, [letterLinkId]);

  if (letterLinkId) {
    return (
      <div className="content-in">
        <PageHeader
          icon="file"
          title="Promotion letter"
          sub={viewer ? `${viewer.fromDesignation || '—'} → ${viewer.toDesignation || '—'} · ${viewer.title}` : 'Your promotion letter'}
          actions={allowed ? <Btn icon="left" onClick={() => router.push('/employees/promotion')}>Back to Promotion</Btn> : undefined}
        />
        <Card>
          {viewerError && (
            <div style={{ padding: '32px', textAlign: 'center', color: '#b91c1c' }} role="alert">
              <Icon name="alert" size={26} style={{ opacity: 0.5, marginBottom: 8 }} />
              <div>{viewerError}</div>
            </div>
          )}
          {!viewer && !viewerError && (
            <div style={{ padding: '40px', textAlign: 'center' }}>
              <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
              <span className="muted">Opening the letter…</span>
            </div>
          )}
          {viewer && (
            <>
              <div className="row g8" style={{ marginBottom: 10, alignItems: 'center' }}>
                <Badge tone="green">{viewer.letterStatus === 'delivered' ? 'Delivered' : 'Sent'}{viewer.deliveredAt ? ` · ${fmtDate(viewer.deliveredAt)}` : ''}</Badge>
                <span className="muted xs">A copy of this letter is saved in your Documents.</span>
              </div>
              <div className="lt-stage">
                <iframe
                  title="Promotion letter"
                  srcDoc={viewer.content}
                  sandbox=""
                  style={{ width: '100%', height: '72vh', border: 0, background: '#fff' }}
                />
              </div>
            </>
          )}
        </Card>
      </div>
    );
  }

  if (!allowed) {
    return (
      <div className="content-in">
        <PageHeader icon="trend" title="Promotion" sub="Propose a promotion, route it for approval and issue a branded promotion letter" />
        <Card title="Promotion">
          <div style={{ padding: '28px 0', textAlign: 'center' }}>
            <Icon name="alert" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div className="strong">You do not have permission to view the Promotion module</div>
            <div className="muted xs" style={{ marginTop: 4 }}>
              This page is available to HR and admin roles only
            </div>
          </div>
        </Card>
      </div>
    );
  }

  if (listLoading) {
    return (
      <div className="content-in">
        <PageHeader icon="trend" title="Promotion" sub="Propose a promotion, route it for approval and issue a branded promotion letter" />
        <Card title="Promotion">
          <div style={{ padding: '40px', textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
            <span className="muted">Loading promotion data…</span>
          </div>
        </Card>
      </div>
    );
  }

  if (listError) {
    return (
      <div className="content-in">
        <PageHeader icon="trend" title="Promotion" sub="Propose a promotion, route it for approval and issue a branded promotion letter" />
        <Card title="Promotion">
          <div style={{ padding: '32px', textAlign: 'center' }}>
            <Icon name="alert" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>{listError}</div>
            <div style={{ marginTop: 10 }}>
              <Btn small onClick={() => { void fetchList(); }}>Try again</Btn>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="content-in">
      <PageHeader
        icon="trend"
        title="Promotion"
        sub="Propose a promotion, route it for approval and issue a branded promotion letter"
        actions={
          <>
            <Btn icon="trend" onClick={() => router.push('/employees/growth-path')}>Growth Path</Btn>
            <Btn icon="list" onClick={() => setHistOpen(true)}>Promotion History</Btn>
          </>
        }
      />

      <div className="stats4">
        <Stat label="Promotions this cycle" value={stats.promotionsThisCycle} tone="green" sub={`${new Date().getFullYear()} · approved`} />
        <Stat label="Pending approval" value={stats.pendingApproval} tone="amber" sub="In the pipeline below" />
        <Stat label="Avg. hike" value={stats.avgHike} tone="blue" sub="Approved promotions" />
        <Stat label="Letters to acknowledge" value={stats.lettersToAcknowledge} tone="purple" sub="Approved in the last 45 days" />
      </div>

      <div className="cols-2-1">
        <Card>
          <Section title="Employee"
            sub={lockedFromQuery && !pickerUnlocked ? 'Preselected — opened from another module' : undefined}
            right={lockedFromQuery && !pickerUnlocked ? (
              <span className="row g8" style={{ alignItems: 'center' }}>
                <Badge tone="green">Locked to the preselected employee</Badge>
                <Btn small onClick={() => setPickerUnlocked(true)}>Change employee</Btn>
              </span>
            ) : undefined}>
            <Grid cols={3}>
              <Field label="Select Employee" req span={2}>
                {/* BUG_321 — the query-param preselect locks the picker; BUG_316 —
                    the options are ACTIVE employees only. */}
                <Select
                  value={empOpt}
                  onChange={pickEmp}
                  options={empOptionsList}
                  disabled={lockedFromQuery && !pickerUnlocked}
                  placeholder={empOptionsList.length ? 'Select employee' : 'No active employees found'}
                />
              </Field>
              <Field label="Promotion Type" req>
                <Select value={fType} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setFType(e.target.value)} options={PROMO_TYPES} />
              </Field>
            </Grid>
            {/* BUG_318 (user note) — missing CTC inline error with the profile link. */}
            {ctcError && (
              <div className="xs" style={{ color: '#b91c1c', marginTop: 8 }}>
                {ctcError} — <a href={`/employees/${emp?.id || ''}`} style={{ color: '#b91c1c', textDecoration: 'underline' }}>open the employee view</a>
              </div>
            )}
          </Section>

          <Section title="Current → Proposed" sub="Current values are read from the employee record">
            {emp ? (
              <div className="xfer">
                <div className="xf-h"><span /><b>Current</b><span /><b>Proposed</b></div>
                <div className="xf-r"><span className="lbl">Designation <em>*</em></span><div className="xf-cur">{emp.designation || '—'}</div><Icon name="right" size={14} /><Select value={effectiveRole} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { setRoleChoice({ emp: activeEmpId, role: e.target.value }); setGradeChoice(null); setDesigError(null); }} options={roleOptions} placeholder={roleOptions.length ? 'Select designation' : 'No higher designation'} /></div>
                {/* HRMS_BUG_588 — the grade follows the chosen designation's master level automatically. */}
                <div className="xf-r"><span className="lbl">Grade / Level <em>*</em></span><div className="xf-cur">{emp.level}</div><Icon name="right" size={14} /><Select value={fLevel} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setGradeChoice({ emp: activeEmpId, grade: e.target.value })} options={gradeOptions} /></div>
                <div className="xf-r"><span className="lbl">Department</span><div className="xf-cur">{emp.department || '—'}</div><Icon name="right" size={14} /><div className="xf-cur xf-static">{emp.department || '—'}</div></div>
                <div className="xf-r"><span className="lbl">Branch</span><div className="xf-cur">{emp.branch || '—'}</div><Icon name="right" size={14} /><Select value={fBranch} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setFBranch(e.target.value)} options={branchOptions} /></div>
                <div className="xf-r"><span className="lbl">Reporting Manager</span><div className="xf-cur">{emp.managerName || '—'}</div><Icon name="right" size={14} /><Select value={fMgr} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setFMgr(e.target.value)} options={managerOptions} /></div>
              </div>
            ) : (
              <div className="muted xs" style={{ padding: '10px 0' }}>
                {empLoading ? 'Loading the employee record…' : 'Select an employee to read their current record'}
              </div>
            )}
            {/* BUG_317 / HRMS_BUG_588 — the message shows ONLY when the master
                really has no higher-level designation for this employee. */}
            {emp && higherDesignations.length === 0 && (
              <div className="xs" style={{ color: '#b45309', marginTop: 8 }} role="status">
                No higher-level designation ({emp.level || 'current grade'}) is configured above {emp.designation || 'this role'}{emp.department ? ` for ${emp.department}` : ''} — add the next level in Company → Designations to propose this promotion.
              </div>
            )}
            {/* HRMS_BUG_588 — server-side designation rule (inline, beside the row). */}
            {desigError && (
              <div className="xs" style={{ color: '#b91c1c', marginTop: 8 }} role="alert">{desigError}</div>
            )}
          </Section>

          <Section title="Compensation" right={currentCtc ? <Badge tone="green">+{inr(Math.max(0, newCtc - currentCtc))} / yr</Badge> : <Badge tone="gray">CTC not provided</Badge>}>
            <div className="pr-comp">
              <div className="pr-ctc"><span>Current CTC</span><b>{ctcLabel(currentCtc, curCurrency)}</b></div>
              <div className="pr-slider">
                <div className="row jb"><span className="lbl">Hike %</span><b className="pr-pct">{hikePct}%</b></div>
                <input
                  type="range"
                  min={0}
                  max={40}
                  value={Math.max(0, Math.min(40, hikePct))}
                  onChange={(e) => {
                    // BUG_318 — the slider derives the revised CTC from the
                    // current one (revised = current × (1 + pct / 100)).
                    const p = Number(e.target.value);
                    setPct(p);
                    if (currentCtc) setRevisedInput(String(Math.round(currentCtc * (1 + p / 100))));
                    else setRevisedInput('');
                  }}
                  style={{ '--p': `${(Math.max(0, Math.min(40, hikePct)) / 40) * 100}%` } as React.CSSProperties}
                  aria-label="Hike percentage"
                />
                <div className="pr-band"><span>Band for {fLevel || emp?.level || 'this grade'}: 8% – 25%</span>{outOfBand && <em>Outside band — needs CHRO approval</em>}</div>
              </div>
              <div className="pr-ctc nw"><span>Revised CTC (₹ / year)</span><b>{ctcLabel(newCtc, curCurrency)}</b></div>
            </div>
            {currentCtc === null && (
              <div className="xs" style={{ color: '#b45309', marginTop: 8 }}>
                No CTC on record for this employee — enter it on the employee profile (Compensation) before proposing a salary revision.
              </div>
            )}
            <div className="mt16">
              <Grid cols={3}>
                <Field label="Revised CTC (₹ / year)" hint={hasRevision && currentCtc ? `Increment +${hikePct}%` : 'Enter the new annual CTC, or use the hike slider'}>
                  <Input
                    placeholder={currentCtc ? `e.g. ${Math.round(currentCtc * 1.15)}` : 'Set the current CTC first'}
                    value={revisedInput}
                    disabled={currentCtc === null}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                      // Direct ₹ input — the hike % is derived from it. Clearing
                      // the revised CTC also drops the edited component table.
                      const v = e.target.value.replace(/[^\d.]/g, '');
                      setRevisedInput(v);
                      const n = parseFloat(v);
                      if (!(Number.isFinite(n) && n > 0)) { setComps([]); setCompsDirty(false); }
                      if (currentCtc && Number.isFinite(n) && n > 0) setPct(Number((((n - currentCtc) / currentCtc) * 100).toFixed(1)));
                    }}
                  />
                </Field>
                <Field label="Effective Date" req>
                  <Input type="date" value={eff} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEff(e.target.value)} />
                </Field>
                <Field label="Arrears"><Radio options={['Not applicable', 'Pay with next payroll']} value={arrears} onChange={(v: string) => setArrears(v)} /></Field>
                <Field label="Probation in new role"><Select value={probation} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setProbation(e.target.value)} options={['None', '3 months', '6 months']} /></Field>
              </Grid>
            </div>
            {/* BUG_318 — editable salary-structure table; totals must equal the
                revised CTC (validated inline and on submit). */}
            {hasRevision && (
              <div className="mt16" style={{ border: '1px solid var(--bd)', borderRadius: 10, padding: 14, background: '#fafcfb' }}>
                <div className="row jb" style={{ marginBottom: 8 }}>
                  <b className="sm">Revised salary structure (annual)</b>
                  <Btn small onClick={() => { setComps(defaultComponentsFromCtc(safeRevised ?? 0)); setCompsDirty(true); }}>Reset to default split</Btn>
                </div>
                <div className="tbl-wrap"><table className="tbl">
                  <thead><tr><th>Component</th><th style={{ textAlign: 'right' }}>Annual (₹)</th><th style={{ textAlign: 'right' }}>Monthly (₹)</th></tr></thead>
                  <tbody>
                    {displayComps.map((c, i) => (
                      <tr key={`${c.component}-${i}`}>
                        <td>{c.component}</td>
                        <td style={{ textAlign: 'right' }}>
                          <input
                            className="inp"
                            style={{ width: 140, textAlign: 'right' }}
                            value={String(Math.round(Number(c.annual) || 0))}
                            onChange={(e) => {
                              const v = parseFloat(e.target.value.replace(/[^\d.]/g, '')) || 0;
                              setComps((prev) => {
                                const base = prev.length ? prev : displayComps;
                                const next = base.map((x, xi) => xi === i ? { ...x, annual: v, monthly: Math.round(v / 12) } : x);
                                return next;
                              });
                              setCompsDirty(true);
                            }}
                          />
                        </td>
                        <td style={{ textAlign: 'right' }} className="muted">{Math.round((Number(c.annual) || 0) / 12).toLocaleString('en-IN')}</td>
                      </tr>
                    ))}
                    <tr className="tot"><td><b>Total</b></td><td style={{ textAlign: 'right' }}><b style={{ color: compsMismatch ? '#b91c1c' : undefined }}>{inr(compsTotal)}</b></td><td style={{ textAlign: 'right' }} className="muted">{inr(compsTotal / 12)}</td></tr>
                  </tbody>
                </table></div>
                <div className="row jb" style={{ marginTop: 8 }}>
                  <span className="xs" style={{ color: compsMismatch ? '#b91c1c' : '#15803d' }}>
                    {compsMismatch
                      ? `Components total ${inr(compsTotal)} — must equal the revised CTC ${inr(safeRevised ?? 0)}`
                      : `Components match the revised CTC (${inr(safeRevised ?? 0)})`}
                  </span>
                  {compsMismatch && (
                    <Btn small onClick={() => {
                      // Auto-balance — put the remainder on the last component.
                      setComps((prev) => {
                        const base = prev.length ? prev : displayComps;
                        if (!base.length || safeRevised === null) return base;
                        const head = base.slice(0, -1).map((x) => ({ ...x }));
                        const headSum = head.reduce((s, x) => s + (Number(x.annual) || 0), 0);
                        const last = base[base.length - 1];
                        const lastAnnual = Math.max(0, safeRevised - headSum);
                        return [...head, { ...last, annual: lastAnnual, monthly: Math.round(lastAnnual / 12) }];
                      });
                      setCompsDirty(true);
                    }}>Auto-balance</Btn>
                  )}
                </div>
                {compError && <div className="xs" style={{ color: '#b91c1c', marginTop: 6 }}>{compError}</div>}
              </div>
            )}
          </Section>

          <Section title="Justification">
            <Grid cols={3}>
              <Field label="Reason for Promotion" req><Select value={reason} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setReason(e.target.value)} options={PROMO_REASONS} /></Field>
              {/* feat(promotion rating) — the latest appraisal rating (Performance /
                  Probation reviews, 1–5) is read-only here and pre-fills the rating
                  for this promotion below; 'Not recorded' when no appraisal exists. */}
              <Field
                label="Current rating (latest appraisal)"
                hint={latestRating
                  ? `${latestRating.source}${latestRating.cycle && latestRating.cycle !== 'Probation' ? ` · ${latestRating.cycle}` : ''}${latestRating.period ? ` · ${latestRating.period}` : ''}${latestRating.reviewDate ? ` · ${fmtDate(latestRating.reviewDate)}` : ''}${latestRating.status && !['completed', 'reviewed', 'approved', 'acknowledged'].includes(latestRating.status.toLowerCase()) ? ` · ${latestRating.status} (not final)` : ''}`
                  : 'No appraisal on record — written by the Performance appraisals and the Probation review'}
              >
                {latestRating ? (
                  <div className="pr-cur" title="Latest appraisal rating — read-only" role="img" aria-label={`Current rating ${latestRating.label}, ${latestRating.raw} out of 5`}>
                    <StarReadout value={latestRating.value} />
                    <b>{latestRating.label}</b>
                    <span className="muted xs">{latestRating.raw}/5</span>
                  </div>
                ) : (
                  <LockedInput value="Not recorded" hint="No appraisal rating on record yet" />
                )}
              </Field>
              <Field label="Time in Current Role"><LockedInput value={emp?.dateOfJoining ? `Since ${fmtDate(emp.dateOfJoining)}` : '—'} /></Field>
              <Field label="Justification" req span={3} hint="Shown to approvers; a short version is used in the letter">
                <textarea className="inp" rows={3} value={just} placeholder="Key achievements, impact and why now…" onChange={(e) => setJust(e.target.value)} />
              </Field>
              {/* HRMS_BUG_299 — Ratings panel: an editable list of parameters (default
                  Behaviour, Attitude, Communication, Teamwork, Initiative, Quality of
                  work), each scored 1–5; the average is shown and becomes the overall
                  rating unless HR ticks the override and picks it. Every parameter must
                  be rated before the letter is generated or the promotion is submitted
                  (inline error). A plain div.field (not <label>) so the label never
                  adopts a star button as its control. */}
              <div className="field" style={{ gridColumn: 'span 3' }}>
                <span className="lbl">Ratings<em>*</em></span>
                <div className="pr-ratings">
                  <div className="pr-rt-head" aria-hidden="true"><span>Parameter</span><span>Score (1–5)</span><span>Rating</span><span /></div>
                  {ratings.map((p, i) => (
                    <div className="pr-rt-row" key={p.name}>
                      <span className="pr-rt-name">{p.name}</span>
                      <StarRow label={`Rate ${p.name}`} value={p.score} onChange={(v) => setRatingScore(i, v)} />
                      <span className="pr-rt-val">{p.score === null ? <span className="muted xs">Not rated</span> : <>{ratingStars(p.score)} {RATING_LABELS[p.score]} ({p.score}/5)</>}</span>
                      <Btn small variant="ghost" icon="x" aria-label={`Remove ${p.name} from the ratings`} title={`Remove ${p.name}`} onClick={() => removeRatingParameter(i)} />
                    </div>
                  ))}
                  <div className="row g8" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
                    <Input placeholder="Add a parameter — e.g. Leadership" aria-label="New rating parameter" maxLength={RATING_PARAMETER_NAME_MAX} value={newParam} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewParam(e.target.value)} onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); addRatingParameter(); } }} style={{ maxWidth: 300 }} />
                    <Btn small icon="plus" onClick={addRatingParameter}>Add parameter</Btn>
                    {latestRating && ratings.every((p) => p.score === null) && (
                      <Btn small variant="ghost" icon="star" onClick={useLatestForAll} title="Pre-fill every parameter with the latest appraisal rating">Use latest appraisal ({ratingLine(latestRating.value)}) for all</Btn>
                    )}
                  </div>
                  <div className="pr-rt-avg">
                    <span>Average of the ratings: <b>{ratingsAverage(ratings) ?? '—'}</b></span>
                    <span>Overall rating: <b>{rating !== null ? <>{ratingStars(rating)} {RATING_LABELS[rating]} ({rating}/5)</> : '—'}</b></span>
                    <span className="muted xs">{overrideOverall ? 'set by HR (overrides the average)' : 'average of the parameters, rounded'}</span>
                    <label className="chk" style={{ margin: 0 }}>
                      <input type="checkbox" checked={overrideOverall} onChange={(e) => toggleOverride(e.target.checked)} />
                      Override the overall rating
                    </label>
                    {overrideOverall && (
                      <div style={{ flexBasis: '100%' }}>
                        <StarPicker value={rating} onChange={(v) => { setRating(v); setRatingError(null); }} />
                      </div>
                    )}
                  </div>
                  <textarea
                    className="inp"
                    rows={3}
                    aria-label="Rating remarks"
                    placeholder="Rating remarks (optional) — e.g. exceeded every Q3 target; ready for the next grade"
                    value={ratingRemarks}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setRatingRemarks(e.target.value)}
                  />
                </div>
                <span className="hint">
                  {ratings.some((p) => p.score === null)
                    ? `Rate every parameter (1–5) before the letter is generated or the promotion is submitted — missing: ${ratings.filter((p) => p.score === null).map((p) => p.name).join(', ')}`
                    : `Overall rating ${rating !== null ? `${ratingStars(rating)} ${RATING_LABELS[rating]} (${rating}/5)` : ''} = ${overrideOverall ? 'set by HR' : `the average (${ratingsAverage(ratings)}) of the parameter ratings rounded to the nearest point`}${latestRating && rating === latestRating.value ? ' — same as the latest appraisal' : ''}`}
                </span>
                {ratingError && <div className="xs" style={{ color: '#b91c1c' }} role="alert">{ratingError}</div>}
              </div>
              <Field label="New Key Responsibilities" span={3}>
                <textarea className="inp" rows={2} value={resp} placeholder="e.g. Lead the Pune & Chennai warehouses; own vendor SLAs; mentor 2 team leads" onChange={(e) => setResp(e.target.value)} />
              </Field>
              <Field label="Supporting documents" span={3}><Dropzone label="Appraisal form, manager nomination, certifications" /></Field>
            </Grid>
          </Section>

          <Section title="On Approval">
            <div className="row g24" style={{ flexWrap: 'wrap' }}>
              <Check label="Update designation & level" def />
              <Check label="Revise salary structure in Payroll" def />
              <Check label="Add to Growth Path History" def />
              <Check label="Notify team & manager" def />
              <Check label="Email letter for e-sign" def />
            </div>
          </Section>

          <div className="ffoot">
            <span className="muted xs">Fields marked <em className="req">*</em> are mandatory</span>
            <div className="row g8">
              <Btn onClick={() => { void post(true); }}>Save as Draft</Btn>
              <Btn icon="file" onClick={generate}>{gen ? 'Generating…' : 'Generate Letter'}</Btn>
              <Btn variant="primary" icon="check" onClick={() => { void post(false); }}>Submit for Approval</Btn>
            </div>
          </div>
        </Card>

        <div className="stack">
          <Card title="Promotion preview">
            {emp ? (
              <div className="pr-card">
                <Avatar name={emp.name} size={44} />
                <b>{emp.name}</b>
                <span className="muted xs">{emp.code} · {emp.department}</span>
                <div className="pr-step">
                  <div><small>{emp.level}</small><span>{emp.designation || '—'}</span></div>
                  <Icon name="trend" size={16} />
                  <div className="nw"><small>{fLevel}</small><span>{effectiveRole || '—'}</span></div>
                </div>
                <dl className="mini">
                  <dt>Effective</dt><dd>{fmtDate(eff || null)}</dd>
                  <dt>Hike</dt><dd>{hikePct}% · {inr(newCtc)}</dd>
                  <dt>Reports to</dt><dd>{fMgr || '—'}</dd>
                  {/* feat(promotion rating) — the chosen rating next to the justification. */}
                  <dt>Rating</dt><dd style={{ whiteSpace: 'nowrap' }}>{rating !== null ? <>{ratingStars(rating)} {RATING_LABELS[rating]} <span className="muted xs">({rating}/5){overrideOverall ? ' · set by HR' : ratingsAverage(ratings) !== null ? ` · avg ${ratingsAverage(ratings)}` : ''}</span></> : '—'}</dd>
                  {/* HRMS_BUG_299 — the parameter ratings under the overall rating */}
                  {ratings.some((p) => p.score !== null) && (
                    <>
                      <dt>Ratings</dt>
                      <dd style={{ whiteSpace: 'normal' }}>{ratings.map((p) => `${p.name}: ${p.score === null ? '—' : `${p.score}/5`}`).join(' · ')}</dd>
                    </>
                  )}
                  <dt>Justification</dt><dd title={just} style={{ fontWeight: 500, whiteSpace: 'normal' }}>{just.trim() ? (just.trim().length > 90 ? `${just.trim().slice(0, 88)}…` : just.trim()) : '—'}</dd>
                </dl>
              </div>
            ) : (
              <div className="muted xs" style={{ padding: '12px 0' }}>Select an employee to preview the promotion.</div>
            )}
          </Card>

          <Card title="Approval flow" sub={flow?.configured ? 'Configured Promotion workflow — every level decides from My Approvals' : undefined}>
            <Timeline items={flowItems} />
            {outOfBand && (
              <div className="xs" style={{ color: '#b45309', marginTop: 8 }}>
                Hike {hikePct}% is outside the 8–25% band for {fLevel || emp?.level || 'this grade'} — the approvers see a CHRO sign-off note.
              </div>
            )}
          </Card>

          <Card pad={false} title="In pipeline" sub="Latest proposals — decide right here">
            {pipeline.length ? pipeline.map((p) => {
              const tone = p.status === 'approved' ? 'green' : p.status === 'pending' ? 'amber' : p.status === 'rejected' ? 'red' : 'gray';
              return (
                <div key={p.id} className="ev pad">
                  <Avatar name={p.employeeName} size={28} />
                  <div>
                    <b>{p.employeeName}</b>
                    {/* BUG_310 — readable PRM-xxx number on every pipeline row. */}
                    <span>{p.requestNo ? `${p.requestNo} · ` : ''}{p.fromDesignation || '—'} → {p.toDesignation || '—'}{p.effectiveDate ? ` · ${fmtDate(p.effectiveDate)}` : ''}{p.revisedCtc ? ` · ${inr(p.revisedCtc)}` : ''}{p.rating ? ` · ${ratingStars(p.rating)} ${p.ratingLabel || ratingLabelOf(p.rating)}` : ''}</span>
                    {/* BUG_319 / HRMS_BUG_574 — delivery state of the letter. */}
                    {p.letterStatus === 'sent' && <span className="muted xs">Letter sent ✓ {p.letterSentAt ? fmtDate(p.letterSentAt) : ''}</span>}
                    {p.letterStatus === 'delivered' && <span className="muted xs">Letter delivered ✓ {p.letterDeliveredAt ? fmtDate(p.letterDeliveredAt) : (p.letterSentAt ? fmtDate(p.letterSentAt) : '')}</span>}
                    {p.letterStatus === 'failed' && <span className="xs" style={{ color: '#b91c1c' }}>Letter delivery failed</span>}
                    {p.letterStatus && p.letterStatus !== 'failed' && <a className="lnk" style={{ cursor: 'pointer' }} onClick={() => router.push(`/employees/promotion?letter=${encodeURIComponent(p.id)}`)}>Open letter</a>}
                  </div>
                  <Badge tone={tone}>{p.status === 'pending' ? 'Pending' : p.status === 'approved' ? 'Approved' : p.status === 'rejected' ? 'Rejected' : 'Draft'}</Badge>
                  {p.status === 'pending' && (
                    <div className="row g4">
                      <button className="ib" title="Approve" disabled={busyId === p.id} onClick={() => { void decide(p.id, 'approve'); }}><Icon name="check" size={13} /></button>
                      <button className="ib" title="Reject" disabled={busyId === p.id} onClick={() => { setRejectId(p.id); setRejectReason(''); }}><Icon name="x" size={13} /></button>
                    </div>
                  )}
                </div>
              );
            }) : <div className="muted xs" style={{ padding: '12px 14px' }}>No proposals yet — submit the form to start the pipeline.</div>}
            {rejectId && (
              <div style={{ padding: '10px 14px', borderTop: '1px dashed var(--bd)' }}>
                <Field label="Rejection reason" req>
                  <Input value={rejectReason} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setRejectReason(e.target.value)} placeholder="e.g. Budget frozen for this quarter" />
                </Field>
                <div className="row g8" style={{ marginTop: 8 }}>
                  <Btn small onClick={() => setRejectId('')}>Cancel</Btn>
                  <Btn small variant="primary" icon="check" disabled={!rejectReason.trim() || busyId === rejectId} onClick={() => { void decide(rejectId, 'reject', rejectReason); }}>Reject</Btn>
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>

      {/* ── Promotion history modal ── */}
      <Modal open={histOpen} onClose={() => setHistOpen(false)} w={640} title="Promotion history" sub={emp ? `${emp.name} · ${emp.code}` : 'All recorded promotions for the selected employee'}>
        {hist.length ? (
          <div className="stack g8">
            {hist.map((h) => {
              const tone = h.status === 'approved' ? 'green' : h.status === 'pending' ? 'amber' : h.status === 'rejected' ? 'red' : 'gray';
              return (
                <div key={h.id} className="ev">
                  <span className="ic-sq" style={{ background: '#f5f3ff', color: '#7c3aed' }}><Icon name="trend" size={14} /></span>
                  <div>
                    <b>{h.fromDesignation} → {h.toDesignation}</b>
                    <span>
                      {h.requestNo ? `${h.requestNo} · ` : ''}
                      {fmtDate(h.effectiveDate)}
                      {h.proposedCtc ? ` · ${ctcLabel(h.proposedCtc)}` : (h.hikePercent != null ? ` · +${h.hikePercent}%` : '')}
                      {h.promotionType ? ` · ${h.promotionType}` : ''}
                      {h.rating ? ` · ${ratingStars(h.rating)} ${h.ratingLabel || ratingLabelOf(h.rating)}` : ''}
                      {h.approvedBy ? ` · by ${h.approvedBy}` : ''}
                      {h.letterStatus === 'delivered' ? ' · letter delivered' : h.letterStatus === 'sent' ? ' · letter sent' : ''}
                    </span>
                  </div>
                  <Badge tone={tone}>{h.status === 'pending' ? 'Pending' : h.status === 'approved' ? 'Approved' : h.status === 'rejected' ? 'Rejected' : 'Draft'}</Badge>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="muted xs" style={{ padding: '10px 0' }}>No promotions recorded for this employee yet.</div>
        )}
      </Modal>

      {/* ── Letter generator ── */}
      <Modal
        open={letter}
        onClose={() => setLetter(false)}
        w={980}
        title="Promotion letter"
        sub={`${refNo} · auto-filled from the promotion form`}
        footer={
          <>
            {/* BUG_319 — real delivery state: sending / Sent ✓ with date / failed + retry. */}
            <span className="muted xs f1">
              {letterState.status === 'sent' && <>{letterState.error ? <span style={{ color: '#b45309' }}>{letterState.error} </span> : null}Sent ✓ {fmtDate(letterState.sentAt || null)} — a copy is in the employee&apos;s documents</>}
              {letterState.status === 'sending' && 'Sending the letter to the employee…'}
              {letterState.status === 'failed' && <span style={{ color: '#b91c1c' }}>{letterState.error || 'Delivery failed'} — you can retry</span>}
              {(letterState.status === 'idle') && <>Letter is locked once sent. A copy is stored in the employee&apos;s documents.</>}
            </span>
            {letterState.status === 'failed' && <Btn icon="refresh" onClick={() => { void sendLetter(); }}>Retry</Btn>}
            <Btn icon="download" onClick={printLetter}>Download PDF</Btn>
            <Btn
              variant="primary"
              icon="send"
              disabled={letterState.status === 'sending' || letterState.status === 'sent'}
              onClick={() => { void sendLetter(); }}
            >
              {letterState.status === 'sending' ? 'Sending…' : letterState.status === 'sent' ? 'Sent ✓' : 'Send to employee'}
            </Btn>
          </>
        }
      >
        {emp && (
          <div className="lt-wrap">
            <div className="lt-side">
              <span className="lbl">Letter style</span>
              <div className="lt-styles">
                {LETTER_STYLES.map((s) => (
                  <button key={s} className={`lt-sw ${style === s ? 'on' : ''}`} onClick={() => setStyle(s)}>
                    <i className={`lt-th lt-th-${s}`} /><span>{s}</span>
                  </button>
                ))}
              </div>
              <span className="lbl mt16" style={{ display: 'block' }}>Include</span>
              <div className="stack g8 mt8">
                <span className="chk" onClick={() => setOpts((o) => ({ ...o, salary: !o.salary }))}><span className={`cbx ${opts.salary ? 'on' : ''}`}>{opts.salary && <Icon name="check" size={11} stroke={3} />}</span>Revised salary annexure</span>
                <span className="chk" onClick={() => setOpts((o) => ({ ...o, resp: !o.resp }))}><span className={`cbx ${opts.resp ? 'on' : ''}`}>{opts.resp && <Icon name="check" size={11} stroke={3} />}</span>New responsibilities</span>
                <span className="chk" onClick={() => setOpts((o) => ({ ...o, rating: !o.rating }))}><span className={`cbx ${opts.rating ? 'on' : ''}`}>{opts.rating && <Icon name="check" size={11} stroke={3} />}</span>Performance rating</span>
                <span className="chk" onClick={() => setOpts((o) => ({ ...o, sign: !o.sign }))}><span className={`cbx ${opts.sign ? 'on' : ''}`}>{opts.sign && <Icon name="check" size={11} stroke={3} />}</span>Digital signature</span>
                <span className="chk" onClick={() => setOpts((o) => ({ ...o, ack: !o.ack }))}><span className={`cbx ${opts.ack ? 'on' : ''}`}>{opts.ack && <Icon name="check" size={11} stroke={3} />}</span>Employee acknowledgement</span>
              </div>
              <span className="lbl mt16" style={{ display: 'block' }}>Signatory</span>
              <div className="mt8">
                <Select value={signatory} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setSignatory(e.target.value)} options={['HR Head', 'Department Head', 'CEO']} />
              </div>
              <div className="info-b g mt16"><Icon name="shield" size={15} />Letter is locked once sent. A copy is stored in the employee&apos;s documents.</div>
            </div>
            <div className="lt-stage">
              <div id="lt-paper-print" className={`lt-paper lt-${style}`} key={style}>
                {style === 'Celebration' && <div className="lt-ribbon"><span>Congratulations</span></div>}
                <header className="lt-head">
                  <div className="row g10"><span className="logo"><i /><i /><i /></span><div><b>Marqaitech Group</b><small>People · Process · Technology</small></div></div>
                  <div className="lt-ref"><span>Ref. {refNo}</span><span>Date: {fmtDate(new Date().toISOString())}</span></div>
                </header>
                {style === 'Modern' && (
                  <div className="lt-band"><small>Promotion</small><h1>{effectiveRole || '—'}</h1><span>{emp.level} → {fLevel} · effective {fmtDate(eff || null)}</span></div>
                )}
                {style === 'Celebration' && (
                  <div className="lt-celeb"><Avatar name={emp.name} size={56} /><h1>Congratulations, {emp.name.split(' ')[0]}!</h1><span>You&apos;ve been promoted to <b>{effectiveRole || '—'}</b></span></div>
                )}
                <div className="lt-body">
                  <div className="lt-to"><span className="lt-cf">Private &amp; Confidential</span><b>{emp.name}</b><span>Employee ID: {emp.code}</span></div>
                  {style === 'Classic' && <h3 className="lt-subj">Subject: Letter of Promotion</h3>}
                  <p>Dear {emp.name.split(' ')[0]},</p>
                  <p>
                    We are delighted to inform you that, in recognition of your {reason.toLowerCase()} and contribution to the {emp.department || ''} team,
                    the management has approved your promotion from <b>{emp.designation || '—'} ({emp.level})</b> to <b>{effectiveRole || '—'} ({fLevel})</b>,
                    effective <b>{fmtDate(eff || null)}</b>.
                  </p>
                  {just && <p>{just}</p>}
                  {/* feat(promotion rating) — "Performance rating: ★★★★☆ Excellent" + remarks. */}
                  {opts.rating && rating !== null && (
                    <p><strong>Performance rating:</strong> {ratingStars(rating)} {RATING_LABELS[rating]} ({rating}/5){overrideOverall ? ' · set by HR' : ratingsAverage(ratings) !== null ? ` · average ${ratingsAverage(ratings)}` : ''}</p>
                  )}
                  {/* HRMS_BUG_299 — parameter list under the Performance rating line (same as the letter) */}
                  {opts.rating && ratings.some((p) => p.score !== null) && (
                    <div style={{ margin: '-4px 0 8px 0' }}>
                      {ratings.map((p) => (
                        <p key={p.name} style={{ margin: '2px 0 0 12px', fontSize: 12 }}>{p.name}: {p.score === null ? 'Not rated' : `${ratingStars(p.score)} ${RATING_LABELS[p.score]} (${p.score}/5)`}</p>
                      ))}
                    </div>
                  )}
                  {opts.rating && rating !== null && ratingRemarks.trim() && (
                    <p><strong>Rating remarks:</strong> {ratingRemarks.trim()}</p>
                  )}
                  <p>
                    In your new role you will report to <b>{fMgr || emp.managerName || '—'}</b>
                    {fBranch !== emp.branch ? <>, and your place of work will change to <b>{fBranch}</b></> : <> and continue to be based at <b>{emp.branch}</b></>}
                    {probation !== 'None' && <>. You will be on a {probation} role-probation period</>}.
                  </p>
                  {opts.resp && resp && (
                    <>
                      <h4>Key responsibilities</h4>
                      <ul>{resp.split(/;|\n/).filter((x) => x.trim()).map((r, i) => <li key={i}>{r.trim()}</li>)}</ul>
                    </>
                  )}
                  {opts.salary && newCtc > 0 && (
                    <>
                      {/* BUG_318 — REAL components with the real total (never zeros). */}
                      <p>Your annual Cost to Company has been revised from {ctcLabel(currentCtc, curCurrency)} to <b>{inr(newCtc)}</b>, an increase of {hikePct}%. The revised structure is given below.</p>
                      <table className="lt-tbl">
                        <thead><tr><th>Component</th><th>Annual (₹)</th><th>Monthly (₹)</th></tr></thead>
                        <tbody>
                          {displayComps.map((c, i) => (
                            <tr key={`${c.component}-${i}`}><td>{c.component}</td><td>{Math.round(Number(c.annual) || 0).toLocaleString('en-IN')}</td><td>{Math.round((Number(c.annual) || 0) / 12).toLocaleString('en-IN')}</td></tr>
                          ))}
                          <tr className="tot"><td>Total CTC</td><td>{Math.round(newCtc).toLocaleString('en-IN')}</td><td>{Math.round(newCtc / 12).toLocaleString('en-IN')}</td></tr>
                        </tbody>
                      </table>
                    </>
                  )}
                  <p>All other terms and conditions of your employment remain unchanged. We look forward to your continued success and wish you the very best in this new chapter.</p>
                  <div className="lt-sign">
                    <div><span>Warm regards,</span>{opts.sign && <i className="lt-sig">Signed digitally</i>}<b>{signatory}</b><span>Marqaitech Group</span></div>
                    {opts.ack && <div className="lt-ack"><span>Employee acknowledgement</span><div className="lt-line" /><small>{emp.name} · Signature &amp; date</small></div>}
                  </div>
                </div>
                <footer className="lt-foot">Marqaitech Group (T) Pvt Ltd · Plot 42, HITEC City, Hyderabad 500081 · CIN U72900TG2019PTC000000 · hr@marqaitech.com</footer>
              </div>
            </div>
          </div>
        )}
      </Modal>

      <style>{`
        /* ── Promotion (ported from the 3Boxes reference) ── */
        .pr-comp { display: grid; grid-template-columns: 150px 1fr 150px; gap: 16px; align-items: center; padding: 14px; border: 1px solid var(--bd); border-radius: 10px; background: #fafcfb; }
        .pr-ctc span { display: block; font-size: 11px; color: var(--mu); }
        .pr-ctc b { font-size: 17px; }
        .pr-ctc.nw { text-align: right; }
        .pr-ctc.nw b { color: #15803d; }
        .pr-pct { font-size: 16px; color: var(--g); }
        .pr-slider input { width: 100%; appearance: none; height: 6px; border-radius: 4px; background: linear-gradient(90deg, var(--g) var(--p), #e1e7e4 var(--p)); outline: 0; margin: 10px 0 6px; }
        .pr-slider input::-webkit-slider-thumb { appearance: none; width: 18px; height: 18px; border-radius: 50%; background: #fff; border: 3px solid var(--g); cursor: pointer; box-shadow: 0 1px 4px #0003; }
        .pr-band { display: flex; justify-content: space-between; font-size: 10.5px; color: var(--mu2); }
        .pr-band em { font-style: normal; color: var(--red); font-weight: 600; }
        .pr-card { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 3px; }
        .pr-card > b { margin-top: 6px; }
        .pr-step { display: grid; grid-template-columns: 1fr 24px 1fr; gap: 6px; align-items: center; width: 100%; margin-top: 12px; }
        .pr-step > svg { color: var(--g); }
        .pr-step div { border: 1px solid var(--bd); border-radius: 9px; padding: 8px; background: #fafcfb; }
        .pr-step div.nw { border-color: var(--gbd); background: var(--gbg); }
        .pr-step small { display: block; font-family: 'JetBrains Mono', monospace; font-size: 10px; color: var(--mu); }
        .pr-step span { font-size: 11.5px; font-weight: 600; }
        .pr-step .nw span { color: #15803d; }
        .pr-card .mini { width: 100%; text-align: left; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--bd2); }
        .xf-static { flex: 1; }
        /* feat(promotion rating) — latest appraisal (read-only) + the 5-star picker with remarks */
        .pr-cur { min-height: 36px; border: 1px solid var(--bd); border-radius: 8px; padding: 4px 11px; display: flex; align-items: center; gap: 8px; background: #fafcfb; font-size: 12.5px; }
        .pr-cur b { font-size: 12.5px; }
        .pr-ro { display: inline-flex; gap: 1px; color: #f59e0b; }
        .pr-rate { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 12px 16px; align-items: start; }
        .pr-stars { display: flex; flex-wrap: wrap; gap: 6px; }
        .pr-star { display: flex; flex-direction: column; align-items: center; gap: 3px; min-width: 44px; min-height: 44px; padding: 7px 8px 6px; border: 1px solid var(--bd); border-radius: 9px; background: #fff; cursor: pointer; color: #cbd5d1; transition: .12s; font: inherit; }
        .pr-star svg { color: #cbd5d1; }
        .pr-star span { font-size: 10.5px; color: var(--mu); white-space: nowrap; line-height: 1.2; }
        .pr-star span b { display: block; font-size: 12px; color: var(--tx); }
        .pr-star:hover { border-color: #f59e0b; background: #fffbeb; }
        .pr-star.fill svg { color: #f59e0b; }
        .pr-star.sel { border-color: #f59e0b; background: #fffbeb; box-shadow: 0 0 0 3px #f59e0b22; }
        .pr-star.sel span { color: #92400e; font-weight: 600; }
        .pr-star:focus-visible { outline: 2px solid var(--g2); outline-offset: 2px; }
        /* HRMS_BUG_299 — Ratings panel: parameter rows with compact star pickers */
        .pr-ratings { display: flex; flex-direction: column; gap: 8px; }
        .pr-rt-head, .pr-rt-row { display: grid; grid-template-columns: minmax(0, 1fr) auto 190px 34px; gap: 10px; align-items: center; }
        .pr-rt-head { font-size: 11px; color: var(--mu); text-transform: uppercase; letter-spacing: .04em; padding: 0 0 2px; }
        .pr-rt-row { padding: 5px 0; border-bottom: 1px dashed var(--bd2); }
        .pr-rt-name { font-weight: 600; font-size: 13px; }
        .pr-rt-stars { display: inline-flex; gap: 2px; }
        .pr-rt-star { width: 30px; height: 30px; display: inline-flex; align-items: center; justify-content: center; border: 0; background: transparent; color: #cbd5d1; cursor: pointer; border-radius: 6px; }
        .pr-rt-star svg { color: #cbd5d1; }
        .pr-rt-star.fill svg { color: #f59e0b; }
        .pr-rt-star:hover { background: #fffbeb; }
        .pr-rt-star:focus-visible { outline: 2px solid var(--g2); outline-offset: 1px; }
        .pr-rt-val { font-size: 12px; color: var(--tx); white-space: nowrap; }
        .pr-rt-avg { display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: center; padding: 10px 12px; background: #f8fafc; border: 1px solid var(--bd2); border-radius: 8px; font-size: 13px; }
        .pr-rt-avg b { color: var(--tx); }
        @media (max-width: 720px) { .pr-rt-head { display: none; } .pr-rt-row { grid-template-columns: minmax(0, 1fr) auto 34px; } .pr-rt-val { grid-column: 1 / -1; } }
        /* letter */
        .lt-wrap { display: grid; grid-template-columns: 220px 1fr; gap: 18px; margin: -18px; }
        .lt-side { padding: 18px; border-right: 1px solid var(--bd2); }
        .lt-styles { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; margin-top: 8px; }
        .lt-sw { border: 1.5px solid var(--bd); border-radius: 8px; background: #fff; padding: 5px; cursor: pointer; display: flex; flex-direction: column; gap: 4px; align-items: center; font-size: 10px; font-weight: 600; color: var(--mu); }
        .lt-sw.on { border-color: var(--g); color: var(--g); }
        .lt-th { width: 100%; height: 40px; border-radius: 4px; background: #fff; border: 1px solid var(--bd2); position: relative; overflow: hidden; }
        .lt-th::before { content: ''; position: absolute; left: 5px; right: 5px; top: 6px; height: 3px; background: #cbd5d1; box-shadow: 0 7px 0 #e6ebe9, 0 13px 0 #e6ebe9, 0 19px 0 #e6ebe9; }
        .lt-th-Classic { border-top: 3px solid var(--g); }
        .lt-th-Modern { background: linear-gradient(#0f1a17 0 14px, #fff 14px); }
        .lt-th-Modern::before { top: 18px; }
        .lt-th-Celebration { background: linear-gradient(135deg, #f0fdf4, #fff); }
        .lt-th-Celebration::after { content: ''; position: absolute; right: -6px; top: 4px; width: 30px; height: 6px; background: var(--g); transform: rotate(35deg); }
        .lt-stage { background: #e9eeec; padding: 22px; max-height: 66vh; overflow: auto; }
        .lt-paper { background: #fff; max-width: 620px; margin: 0 auto; box-shadow: 0 10px 30px -10px #0f1f1a40; position: relative; overflow: hidden; font-size: 12px; line-height: 1.65; color: #2a3a35; }
        .lt-head { display: flex; justify-content: space-between; align-items: center; padding: 24px 34px 16px; }
        .lt-head b { display: block; font-size: 14px; }
        .lt-head small { font-size: 10px; color: var(--mu); }
        .lt-ref { display: flex; flex-direction: column; align-items: flex-end; font-size: 10.5px; color: var(--mu); font-family: 'JetBrains Mono', monospace; }
        .lt-body { padding: 6px 34px 22px; }
        .lt-body p { margin: 0 0 10px; }
        .lt-body h4 { margin: 12px 0 4px; font-size: 12px; }
        .lt-body ul { margin: 0 0 10px; padding-left: 18px; }
        .lt-to { display: flex; flex-direction: column; margin-bottom: 14px; font-size: 11.5px; }
        .lt-to b { font-size: 13px; color: var(--tx); }
        .lt-cf { font-size: 9.5px; letter-spacing: .1em; text-transform: uppercase; font-weight: 700; color: var(--red); margin-bottom: 4px; }
        .lt-subj { font-size: 13px; margin: 0 0 12px; text-decoration: underline; text-underline-offset: 3px; }
        .lt-tbl { width: 100%; border-collapse: collapse; margin: 4px 0 12px; font-size: 11px; }
        .lt-tbl th { text-align: left; background: #f6f8f7; padding: 6px 10px; font-weight: 600; color: var(--mu); }
        .lt-tbl td { padding: 6px 10px; border-bottom: 1px solid var(--bd2); }
        .lt-tbl th:not(:first-child), .lt-tbl td:not(:first-child) { text-align: right; font-family: 'JetBrains Mono', monospace; }
        .lt-tbl tr.tot td { font-weight: 700; border-top: 1.5px solid var(--tx); border-bottom: 0; }
        .lt-sign { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 22px; }
        .lt-sign > div { display: flex; flex-direction: column; font-size: 11.5px; }
        .lt-sign b { color: var(--tx); }
        .lt-sig { font-family: 'Brush Script MT', 'Segoe Script', cursive; font-size: 26px; color: #1e3a8a; font-style: normal; line-height: 1.1; margin: 6px 0 2px; }
        .lt-ack { width: 200px; }
        .lt-ack span { font-size: 10.5px; color: var(--mu); }
        .lt-line { border-bottom: 1px solid #94a39e; height: 34px; }
        .lt-ack small { font-size: 10px; color: var(--mu); margin-top: 4px; }
        .lt-foot { padding: 10px 34px; font-size: 9px; color: var(--mu2); border-top: 1px solid var(--bd2); text-align: center; }
        .lt-Classic { border-top: 5px solid var(--g); }
        .lt-Classic .lt-head { border-bottom: 1px solid var(--bd2); margin-bottom: 14px; }
        .lt-Modern .lt-head { background: var(--sb); color: #fff; }
        .lt-Modern .lt-head small, .lt-Modern .lt-ref { color: #a3b3ad; }
        .lt-band { background: var(--sb); color: #fff; padding: 4px 34px 24px; margin-bottom: 18px; position: relative; }
        .lt-band::after { content: ''; position: absolute; left: 34px; bottom: -6px; width: 60px; height: 6px; background: var(--g2); }
        .lt-band small { font-size: 10px; letter-spacing: .14em; text-transform: uppercase; color: #4ade80; font-weight: 700; }
        .lt-band h1 { margin: 2px 0 4px; font-size: 24px; letter-spacing: -.01em; }
        .lt-band span { font-size: 11px; color: #a3b3ad; }
        .lt-Celebration { background: radial-gradient(500px 220px at 50% 0, #ecfdf3, #fff 70%); }
        .lt-ribbon { position: absolute; right: -46px; top: 26px; transform: rotate(40deg); background: var(--g); color: #fff; padding: 5px 50px; font-size: 9.5px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; z-index: 1; }
        .lt-celeb { text-align: center; padding: 8px 34px 18px; display: flex; flex-direction: column; align-items: center; gap: 6px; border-bottom: 1px dashed var(--gbd); margin: 0 34px 16px; }
        .lt-celeb h1 { margin: 4px 0 0; font-size: 22px; color: #14532d; }
        .lt-celeb span { font-size: 12.5px; color: var(--mu); }
        .lt-celeb b { color: #15803d; }
        @media (max-width: 900px) {
          .pr-comp { grid-template-columns: 1fr; }
          .pr-ctc.nw { text-align: left; }
          .pr-rate { grid-template-columns: 1fr; }
          .lt-wrap { grid-template-columns: 1fr; }
          .lt-side { border-right: 0; border-bottom: 1px solid var(--bd2); }
        }
      `}</style>
    </div>
  );
}
