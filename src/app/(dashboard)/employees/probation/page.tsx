/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: probation API payloads are consumed as any (kept surgical; no runtime change) */
'use client';
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Status, Badge, Btn, PageHeader, Card, Field, Input, Textarea, Grid,
  Section, Tabs, Stat, Table, EmpCell, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import '../emp-styles.css';

// BUG_491 — the seven evaluation criteria (1 = Poor · 5 = Excellent). The
// same list is enforced server-side (Probation & Notice → reviewFormRequired).
const RATING_CRITERIA = [
  'Job Knowledge',
  'Quality of Work',
  'Productivity',
  'Communication',
  'Teamwork',
  'Attendance and Punctuality',
  'Learning Ability',
];

// BUG_488/494c — Probation & Notice settings (/employees/configuration →
// probation_notice): the probation list API returns them in `config` (merged
// with defaults server-side); the employee-module config API is the fallback.
interface ProbationConfig {
  months: number;
  reviewReminder: number;
  extDuration: string;
  maxExtensions: string;
  confirmBy: string;
  reviewFormRequired: boolean;
  confirmationMode: 'auto' | 'manual';
  autoLetter: boolean;
  noAction: string;
  approvalChain: string;
  tierCount: number;
}

// BUG_494 — roles that act at an HR tier of the confirmation chain (the
// server PATCH gate stays the authority; this only shapes the buttons).
const HR_ACTING_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'company_hr_admin', 'hr_admin'];
const OVERRIDE_ROLES = ['super_admin', 'tenant_admin', 'ceo'];
const TENANT_ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo'];

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

// BUG_489 — the raw signed day difference. A past probation end date yields a
// negative value ("Overdue by N days") instead of being clamped to 0.
function daysTo(d: any): number | null {
  if (!d) return null;
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return null;
  return Math.ceil((dt.getTime() - Date.now()) / 86400000);
}

function daysLabel(days: number | null): string {
  if (days === null) return '—';
  if (days < 0) return `Overdue by ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`;
  return String(days);
}

/** yyyy-mm-dd of today (local) — used for date inputs. */
function todayIsoDate(): string {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

/** yyyy-mm-dd of a date value (local), or ''. */
function isoDateOf(v: any): string {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Tier type from a human label (fallback when the API did not send the type).
function tierTypeFromLabel(label: string | undefined): string | undefined {
  const l = String(label || '').toLowerCase();
  if (!l) return undefined;
  if (l.includes('manager')) return 'reporting_manager';
  if (l.includes('hr')) return 'hr_admin';
  if (l.includes('ceo')) return 'ceo';
  if (l.includes('tenant') || l.includes('md')) return 'tenant_admin';
  if (l.includes('finance')) return 'finance';
  if (l.includes('specific')) return 'specific_user';
  return undefined;
}

// BUG_494 — can the logged-in user act on the review's CURRENT tier? Mirrors the
// server gate: override admins always; HR roles at an HR tier; the assigned
// manager at a reporting-manager tier; a listed specific user.
function canActOnTier(role: string, userId: string | undefined, tierUserIds: string[] | undefined, tierType: string | undefined): boolean {
  if (OVERRIDE_ROLES.includes(role)) return true;
  const type = String(tierType || '');
  if (type === 'hr_admin' || type === 'hr_head') return HR_ACTING_ROLES.includes(role);
  if (type === 'tenant_admin' || type === 'ceo') return TENANT_ADMIN_ROLES.includes(role);
  // BUG_490 — a reporting-manager tier with NO resolvable manager (employee
  // without a reporting manager / manager without a login) falls back to the
  // HR audience, mirroring the server gate — the review never dead-ends.
  if (type === 'reporting_manager' && Array.isArray(tierUserIds) && tierUserIds.length === 0) return HR_ACTING_ROLES.includes(role);
  if (type === 'reporting_manager' || type === 'specific_user' || type === 'specific_employee' || !type) {
    return !!userId && !!tierUserIds && tierUserIds.includes(userId);
  }
  return false;
}

export default function ProbationPage() {
  const [tab, setTab] = useState('Due for Review');
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<any>(null);
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [cfg, setCfg] = useState<ProbationConfig | null>(null);
  // Decision-modal state
  const [mode, setMode] = useState<'post' | 'patch'>('post');
  const [reviewMeta, setReviewMeta] = useState<{ id: string; status: string; createdAt: string } | null>(null);
  const [loadingReview, setLoadingReview] = useState(false);
  const [outcome, setOutcome] = useState('Confirm');
  const [confirmDate, setConfirmDate] = useState('');
  const [extendBy, setExtendBy] = useState('1 month');
  const [strengths, setStrengths] = useState('');
  const [improvements, setImprovements] = useState('');
  const [comments, setComments] = useState('');
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const [probStart, setProbStart] = useState('');
  const [probPeriod, setProbPeriod] = useState('');
  const [revEnd, setRevEnd] = useState('');
  const { user } = useAuthStore();
  // BUG_494 — the "Probation Policy" action opens Employee Configuration →
  // Probation & Notice (reminder window, extension limits, who confirms…).
  const router = useRouter();
  const userRole = (user?.role || '').toLowerCase();
  const myUserId: string | undefined = user?.id;
  // Archive (DELETE) is an HR/Admin-only action — mirror the API's role list.
  const isHrAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'company_hr_admin', 'hr_admin'].includes(userRole);

  // BUG_489/494 — alerts=1 runs the reminder / overdue / escalation pass after
  // the response (same rules as the cron endpoint), so the configured "Review
  // Reminder" and "If No Action Taken: Escalate" settings actually fire.
  const reload = useCallback(() => {
    setLoading(true);
    fetch(apiUrl('/api/employees/probation?limit=50&alerts=1'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.probations || d.data || d.probation || d.items || [];
        setItems(list);
        // BUG_494 — the configuration block the page applies (richer than the
        // standalone config API: includes the resolved approval chain).
        if (d.config && typeof d.config === 'object') setCfg(d.config as ProbationConfig);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  useEffect(() => {
    // Deferred one tick so the initial loading state doesn't cascade renders
    const t = window.setTimeout(reload, 0);
    return () => window.clearTimeout(t);
  }, [reload]);

  // BUG_488/494c — load the Probation & Notice settings once: reviewReminder
  // drives the "Due for Review" window, months the default probation period
  // and extDuration the extension options.
  useEffect(() => {
    fetch(apiUrl('/api/employee-module/config'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const pn = d?.sections?.probation_notice;
        if (pn && typeof pn === 'object') {
          // The list API's config block (with the resolved chain) wins when it
          // already arrived; this is the fallback path.
          setCfg(prev => prev || ({
            months: Number(pn.months) || 6,
            reviewReminder: Math.max(1, Number(pn.reviewReminder) || 15),
            extDuration: String(pn.extDuration || '3 months'),
            maxExtensions: String(pn.maxExtensions ?? '1'),
            confirmBy: String(pn.confirmBy || ''),
            reviewFormRequired: pn.reviewFormRequired !== false,
            confirmationMode: pn.confirmationMode === 'manual' ? 'manual' : 'auto',
            autoLetter: pn.autoLetter !== false,
            noAction: String(pn.noAction || 'Escalate to HR head'),
            // HRMS_BUG_592 — the chain label comes from the list API (configured workflow);
            // the retired "Confirmation Done By" value is never shown as a route.
            approvalChain: 'Not configured',
            tierCount: 1,
          }));
        }
      })
      .catch(() => { /* settings optional — defaults apply */ });
  }, []);

  const reminderDays = cfg?.reviewReminder ?? 15;

  const maxExtensions = Math.max(0, parseInt(String(cfg?.maxExtensions ?? '1'), 10) || 0);
  const rows = useMemo(() => items.map((p: any) => {
    const emp = p.employee || p;
    const startRaw = p.probationStartDate || p.startDate || emp.dateOfJoining || p.createdAt;
    const endRaw = p.endDate || p.probationEnd || null;
    const days = daysTo(endRaw);
    const decision = String(p.decision || '').toLowerCase();
    const st = String(p.status || 'pending').toLowerCase();
    const empStatus = String(p.employeeStatus || '').toLowerCase();
    // HRMS_BUG_581 — separated employees (record status terminated / resigned / inactive / relieved, or lifecycle exited) never count as "on probation":
    // they move to the History tabs with the outcome Terminated / Resigned
    const recStatus = String(p.employeeRecordStatus || '').toLowerCase();
    const resigned = recStatus === 'resigned' || empStatus === 'resigned';
    const separated = resigned || ['terminated', 'inactive', 'relieved', 'exited'].includes(recStatus) || empStatus === 'terminated';
    const overdue = !separated && days !== null && days < 0 && decision !== 'confirm' && empStatus !== 'confirmed' && empStatus !== 'terminated';
    const active = !separated && ['pending', 'in_progress', 'not_started'].includes(st);
    // HRMS_BUG_582 — a Terminate recommendation raised a Termination request (TERM-nnn):
    // the record stays "Termination pending" until that request's final approval applies it.
    const terminationPending = !!p.terminationPending && empStatus !== 'terminated';
    const s = separated ? (resigned ? 'Resigned' : 'Terminated')
      : decision === 'confirm' || empStatus === 'confirmed' ? 'Confirmed'
        : terminationPending ? 'Termination pending'
          : ['rejected', 'terminate', 'terminated'].includes(decision) || empStatus === 'terminated' ? 'Terminated'
            : overdue ? 'Overdue'
          : decision === 'extend' ? 'Extended'
            : st === 'in_progress' || (st === 'pending' && (p.tierDecisions?.length > 0)) ? 'In Review'
              : 'Pending';
    // BUG_494 — extension limit (Probation & Notice → max extensions) is enforced
    // on the row: no "Extend" once the employee used all allowed extensions.
    const extCount = Number(p.extensionCount) || (Number(p.extensionPeriod) > 0 ? 1 : 0);
    const extLimitReached = extCount >= maxExtensions;
    // BUG_494 — who acts now: the CURRENT tier's approvers (Confirmation approval by)
    const tierIndex = Number(p.tierIndex) || 1;
    const tierTotal = Number(p.tierTotal) || cfg?.tierCount || 1;
    const stageLabel = String(p.stageLabel || (active ? 'Awaiting evaluation' : 'Completed'));
    const tierType = p.currentTierType || tierTypeFromLabel(p.currentTierLabel || stageLabel);
    // Open review → the current tier acts; finalized review but the employee is
    // still on probation (e.g. rejected review) → tier 1 of a fresh evaluation.
    const stillOnProbation = empStatus ? empStatus === 'probation' : active;
    // A review awaiting its Termination request's approval is not re-evaluated.
    const canAct = !terminationPending && (active || stillOnProbation && st !== 'in_progress') && !!userRole && canActOnTier(userRole, myUserId, p.currentTierUserIds, tierType);
    return {
      e: {
        name: emp.name || `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || '—',
        id: emp.employeeId || emp.id || '',
        desig: emp.designation?.title || emp.designation || '—',
      },
      start: fmtDate(startRaw),
      end: fmtDate(endRaw),
      days,
      overdue,
      s,
      decision,
      st,
      empStatus,
      separated,
      active,
      terminationPending,
      terminationRequestNo: String(p.terminationRequestNo || ''),
      reviewId: p.id || '',
      synthetic: p.synthetic === true || !p.id,
      stageLabel,
      tierIndex,
      tierTotal,
      canAct,
      extLimitReached,
      escalated: !!p.escalatedAt,
      raw: p,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [items, cfg, userRole, myUserId]);

  // BUG_488 — "Due for Review": probation ends within the configured Review
  // Reminder window (15 days by default) and the review is still open; an
  // overdue probation (end date passed) is due too. Confirmed/terminated rows
  // never count. "All on Probation": everyone whose status is still probation.
  const isDue = (r: any) => r.active && r.days !== null && r.days <= reminderDays && !['Confirmed', 'Terminated', 'Resigned'].includes(r.s);
  const onProbation = (r: any) => !r.separated && (r.empStatus ? r.empStatus === 'probation' && !['Confirmed', 'Terminated', 'Resigned'].includes(r.s) : r.active);

  const counts = {
    due: rows.filter(isDue).length,
    all: rows.filter(onProbation).length,
    confirmed: rows.filter(r => r.s === 'Confirmed').length,
    extended: rows.filter(r => r.s === 'Extended').length,
    // HRMS_BUG_582 — the Terminated view lists both applied terminations and
    // the ones awaiting their Termination request's final approval.
    terminated: rows.filter(r => r.s === 'Terminated' || r.s === 'Termination pending').length,
    resigned: rows.filter(r => r.s === 'Resigned').length,
  };

  // BUG_488 (client half) — the selected tab actually filters the table rows.
  const visible = useMemo(() => {
    if (tab === 'Due for Review') return rows.filter(isDue);
    if (tab === 'All on Probation') return rows.filter(onProbation);
    if (tab === 'Confirmed') return rows.filter(r => r.s === 'Confirmed');
    if (tab === 'Extended') return rows.filter(r => r.s === 'Extended');
    if (tab === 'Terminated') return rows.filter(r => r.s === 'Terminated' || r.s === 'Termination pending');
    if (tab === 'Resigned') return rows.filter(r => r.s === 'Resigned');
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, tab, reminderDays]);

  const empIdOf = (raw: any) => raw?.employeeId || raw?.employee?.id || raw?.id || '';

  // BUG_490 — find an active (pending / in_progress) review for an employee
  // from the already-fetched list; its id + status drive the modal mode.
  const findActiveReview = (raw: any) => items.find((x: any) =>
    empIdOf(x) === empIdOf(raw) && ['pending', 'in_progress'].includes(String(x.status || '').toLowerCase()));

  const loadReview = async (id: string) => {
    setLoadingReview(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/probation/${id}`), { headers: getAuthHeaders() });
      const d = await res.json();
      const p = d?.probation;
      if (p) {
        setReviewMeta({ id: p.id, status: String(p.status || 'pending'), createdAt: p.createdAt || '' });
        setMode('patch');
        const next: Record<string, number> = {};
        const arr = Array.isArray(p.ratings) ? p.ratings : [];
        for (const it of arr) {
          if (it?.criterion) next[String(it.criterion)] = Number(it.score) || 0;
        }
        setRatings(next);
        setStrengths(p.strengths || '');
        setImprovements(p.improvements || '');
        setComments(p.reviewComments || '');
        // BUG_490/494 — an open review that already moved through a tier keeps
        // its stored recommendation; an extended (finalized) review being
        // re-opened starts a FRESH evaluation (Confirm by default — the earlier
        // extension belongs to the previous cycle).
        const dec = String(p.decision || '').toLowerCase();
        const stRaw = String(p.status || '').toLowerCase();
        const reopened = dec === 'pending' || (dec === 'extend' && stRaw === 'in_progress');
        setOutcome(reopened ? 'Confirm' : dec === 'extend' ? 'Extend Probation' : ['rejected', 'terminate', 'terminated'].includes(dec) ? 'Terminate' : 'Confirm');
        // HRMS_BUG_591 — Automatic mode always shows the probation end date; Manual keeps the stored / entered date.
        setConfirmDate(cfg?.confirmationMode === 'manual' ? (p.effectiveDate ? isoDateOf(p.effectiveDate) : '') : (isoDateOf(p.endDate) || todayIsoDate()));
        if (Number(p.extensionPeriod) > 0) setExtendBy(`${Number(p.extensionPeriod)} month${Number(p.extensionPeriod) === 1 ? '' : 's'}`);
        setProbStart(p.probationStartDate || p.startDate || '');
        setProbPeriod(String(Number(p.probationPeriod) || cfg?.months || 6));
        setRevEnd(p.revisedEndDate || p.endDate || '');
      }
    } catch {
      toast('Failed to load the existing probation review', 'red');
    }
    setLoadingReview(false);
  };

  // BUG_490 — row Confirm/Extend/Resolve all funnel through the evaluation
  // modal: when the employee already has an active review it is loaded and
  // submitted via PATCH (the real workflow); a fresh review is POSTed only
  // when none exists.
  // BUG_494 — date mode: 'auto' pre-fills the confirmation date with the
  // probation end date (the system computes it from the probation period);
  // 'manual' leaves the Effective Date for HR to enter.
  const defaultConfirmDate = (r: any) => (cfg?.confirmationMode === 'manual' ? '' : isoDateOf(r.raw?.endDate || r.revEnd) || todayIsoDate());

  const openEvaluation = (r: any, preset?: string) => {
    const active = findActiveReview(r.raw);
    // BUG_494 — extension limit (max extensions): no "Extend" once reached.
    if (preset === 'Extend Probation' && r.extLimitReached) {
      toast(`Extension limit reached — Probation & Notice settings allow ${cfg?.maxExtensions || '1'} extension(s) of ${cfg?.extDuration || '3 months'}. Confirm or terminate instead.`, 'red');
      return;
    }
    setPick(r);
    setRatings({});
    setStrengths('');
    setImprovements('');
    setComments('');
    setConfirmDate(defaultConfirmDate(r));
    setRevEnd('');
    setExtendBy('1 month');
    setOutcome(preset || 'Confirm');
    if (active) {
      setMode('patch');
      setReviewMeta({ id: active.id, status: String(active.status || 'pending'), createdAt: active.createdAt || '' });
      loadReview(active.id);
    } else {
      setMode('post');
      setReviewMeta(null);
      // Prefill the fresh-review fields from the employee's joining date and
      // the configured probation months (BUG_494b contract).
      const raw = r.raw;
      const doj = raw?.employee?.dateOfJoining || raw?.dateOfJoining || raw?.startDate || '';
      setProbStart(doj ? String(doj).slice(0, 10) : '');
      let months = cfg?.months || 6;
      if (doj && raw?.endDate) {
        const s = new Date(doj);
        const e = new Date(raw.endDate);
        if (!isNaN(s.getTime()) && !isNaN(e.getTime())) {
          months = Math.max(1, Math.round((e.getTime() - s.getTime()) / (30.44 * 86400000)));
        }
      }
      setProbPeriod(String(months));
    }
    setOpen(true);
  };

  const pickName = pick?.e?.name || '';
  const pickDesig = pick?.e?.desig || '';
  // BUG_494 — the evaluation is editable only for the CURRENT tier's approvers
  // (the server gate enforces it too); everyone else gets a read-only view.
  const editable = !!pick?.canAct && (mode === 'post' || (!!reviewMeta && ['pending', 'in_progress'].includes(reviewMeta.status.toLowerCase())));

  // BUG_490 — the modal submits to the endpoint that matches the review state:
  //   PATCH /api/employees/probation/[id]  — existing pending review (workflow)
  //   POST /api/employees/probation        — no active review yet (fresh one)
  const submitDecision = async () => {
    if (!pick?.raw) return;
    const prob = pick.raw;
    const empId = empIdOf(prob);
    if (!empId) { toast('Cannot find employee ID', 'red'); return; }
    if (!pick.canAct) { toast('You are not an approver for the current level of this review (see the approval chain above)', 'red'); return; }

    // Client-side mirror of the server's reviewFormRequired validation.
    if (cfg?.reviewFormRequired) {
      const missing = RATING_CRITERIA.filter(c => !ratings[c]);
      if (missing.length) {
        toast(`Please rate all criteria before submitting — missing: ${missing.join(', ')}`, 'red');
        return;
      }
    }
    const ratingArr = RATING_CRITERIA.filter(c => ratings[c]).map(c => ({ criterion: c, score: ratings[c] }));
    const decision = outcome === 'Confirm' ? 'confirm' : outcome === 'Extend Probation' ? 'extend' : 'terminate';

    setActionLoading(true);
    try {
      if (mode === 'patch' && reviewMeta) {
        // Existing review — PATCH workflow contract:
        // { action: 'approve'|'extend'|'reject', comments, extensionPeriod? }
        const action = decision === 'confirm' ? 'approve' : decision === 'extend' ? 'extend' : 'reject';
        const body: any = {
          action,
          comments: comments || undefined,
          effectiveDate: confirmDate || undefined,
          ratings: ratingArr.length ? ratingArr : undefined,
          strengths: strengths || undefined,
          improvements: improvements || undefined,
        };
        if (action === 'extend') body.extensionPeriod = parseInt(extendBy, 10) || 1;
        const res = await fetch(apiUrl(`/api/employees/probation/${reviewMeta.id}`), {
          method: 'PATCH',
          headers: getAuthHeaders(),
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (data.error) {
          toast(data.error, 'red');
        } else {
          toast(data.message || (decision === 'confirm' ? `${pickName} confirmed` : decision === 'extend' ? `Probation extension submitted for ${pickName}` : `Decision submitted for ${pickName}`));
          setOpen(false);
          setPick(null);
          reload();
        }
      } else {
        // Fresh review — include the probation fields the POST requires
        // (start date from the employee's joining date, period in months).
        const body: any = {
          employeeId: empId,
          probationStartDate: probStart || undefined,
          probationPeriod: Number(probPeriod) || cfg?.months || undefined,
          decision,
          effectiveDate: confirmDate || undefined,
          strengths: strengths || undefined,
          improvements: improvements || undefined,
          ratings: ratingArr.length ? ratingArr : undefined,
          performanceRating: ratingArr.length
            ? Math.round((ratingArr.reduce((s, r) => s + r.score, 0) / ratingArr.length) * 10) / 10
            : undefined,
          reviewComments: comments || undefined,
        };
        if (decision === 'extend') body.extensionPeriod = parseInt(extendBy, 10) || 1;
        const res = await fetch(apiUrl('/api/employees/probation'), {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (data.error) {
          // BUG_490 — the server already holds an active review for this employee
          // (created in between): open THAT review instead of a duplicate.
          if (res.status === 409 && data.existingReviewId) {
            toast(data.error, 'blue');
            reload();
            setOpen(false);
            setPick(null);
            return;
          }
          toast(data.error, 'red');
        } else {
          // BUG_490/494 — the POST records the tier-1 decision when the submitter
          // may act, so the message says where the review stands now.
          toast(data.message || 'Probation review submitted — routed to the approval chain', 'blue');
          setOpen(false);
          setPick(null);
          reload();
        }
      }
    } catch (e: any) {
      toast('Failed: ' + (e.message || 'error'), 'red');
    }
    setActionLoading(false);
  };

  // BUG_490 — Archive: HR/Admin deletes a stuck pending review (existing
  // DELETE contract: HR/Admin roles, pending reviews only).
  const archiveReview = async (r: any) => {
    const rid = r.reviewId || r.raw?.id;
    if (!rid) { toast('Cannot find the review to archive', 'red'); return; }
    if (!window.confirm(`Archive the pending probation review for ${r.e.name}? This permanently deletes the stuck review record.`)) return;
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/probation/${rid}`), {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      const data = await res.json();
      if (data.error) {
        toast(data.error, 'red');
      } else {
        toast('Pending probation review archived');
        reload();
      }
    } catch (e: any) {
      toast('Failed: ' + (e.message || 'error'), 'red');
    }
    setActionLoading(false);
  };

  const extMaxMonths = cfg ? Math.max(1, parseInt(cfg.extDuration, 10) || 3) : 3;
  const extOptions = Array.from({ length: extMaxMonths }, (_, i) => `${i + 1} month${i ? 's' : ''}`);

  // Derived end date for the fresh-review form (start + period months)
  const derivedEnd = useMemo(() => {
    if (!probStart || !probPeriod) return '';
    const s = new Date(probStart);
    if (isNaN(s.getTime())) return '';
    const e = new Date(s);
    e.setMonth(e.getMonth() + (parseInt(probPeriod, 10) || 0));
    return e.toISOString();
  }, [probStart, probPeriod]);

  const modalDays = mode === 'patch' ? daysTo(revEnd) : daysTo(derivedEnd);

  return (
    <div className="content-in">
      <PageHeader icon="clock" title="Probation"
        sub="Track probation periods, run evaluations, confirm or extend employees"
        actions={<Btn icon="settings" onClick={() => router.push('/employees/configuration')}>Probation & Notice Settings</Btn>} />
      <div className="stats4">
        <Stat label="On Probation" value={counts.all} />
        <Stat label={`Due in ${reminderDays} days`} value={counts.due} tone="amber" />
        <Stat label="Confirmed (YTD)" value={counts.confirmed} tone="green" />
        <Stat label="Extended" value={counts.extended} tone="purple" />
      </div>
      <Tabs tabs={[
        ['Due for Review', counts.due],
        ['All on Probation', counts.all],
        ['Confirmed', counts.confirmed],
        ['Extended', counts.extended],
        ['Terminated', counts.terminated],
        ['Resigned', counts.resigned],
      ]} value={tab} onChange={setTab} />
      <div className={open ? 'cols-split wide' : ''}>
        <Card pad={false}>
          {loading ? (
            <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
              <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading probation records…
            </div>
          ) : visible.length === 0 ? (
            <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
              <Icon name="clock" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
              <div>No probation records in this view.</div>
              <div className="muted xs">Employees on probation will appear here.</div>
            </div>
          ) : (
            <Table cols={[
              { k: 'e', h: 'Employee', r: (r: any) => <EmpCell e={r.e} /> },
              { k: 'start', h: 'Start' },
              { k: 'end', h: 'End' },
              { k: 'days', h: 'Days Left', r: (r: any) => r.days === null
                ? <span className="muted">—</span>
                : r.days < 0
                  ? <span className="txt-red strong">{daysLabel(r.days)}</span>
                  : <span className={r.days <= reminderDays ? 'txt-red strong' : ''}>{r.days}</span> },
              { k: 's', h: 'Status', r: (r: any) => r.s === 'Overdue' ? <Badge tone="red">Overdue</Badge>
                : r.s === 'Termination pending'
                  ? <div style={{ lineHeight: 1.3 }} title="Termination request raised from this review — the employee status changes on its final approval">
                    <Badge tone="amber">Termination pending</Badge>
                    {r.terminationRequestNo && <div className="muted xs mono">{r.terminationRequestNo}</div>}
                  </div>
                : <Status s={r.s} /> },
              { k: 'stg', h: 'Stage', r: (r: any) => (
                <div style={{ lineHeight: 1.3 }}>
                  <div className={r.escalated ? 'strong' : ''} style={{ fontSize: 12 }}>{r.stageLabel}{r.tierTotal > 1 && r.active ? ` (${r.tierIndex}/${r.tierTotal})` : ''}</div>
                  {r.escalated && <div className="xs" style={{ color: '#b91c1c' }}>Escalated per &quot;{cfg?.noAction || 'Escalate to HR head'}&quot;</div>}
                </div>
              ) },
              // BUG_494 — actions follow the configured chain: only the CURRENT
              // tier's approvers (or override admins) get Confirm / Extend /
              // Resolve; everyone else sees who acts next. BUG_494 — no Extend
              // once the extension limit is used. BUG_490 — Archive for stuck
              // reviews (HR/Admin).
              { k: 'act', h: '', align: 'right', r: (r: any) => (
                <div className="row g6" onClick={(e: any) => e.stopPropagation()}>
                  {isHrAdmin && r.active && r.st !== 'not_started' && <Btn small disabled={actionLoading} onClick={() => archiveReview(r)}>Archive</Btn>}
                  {r.canAct && !r.extLimitReached && ['Pending', 'Overdue', 'Extended'].includes(r.s) && <Btn small disabled={actionLoading} onClick={() => openEvaluation(r, 'Extend Probation')}>Extend</Btn>}
                  {r.canAct && (() => {
                    // A pending review that already carries a tier decision is "resolved"
                    // (the stored recommendation is loaded); a fresh evaluation — or a
                    // re-opened extension (BUG_490) — is "confirmed" from the form.
                    const inChain = r.active && r.st === 'pending' && (r.raw?.tierDecisions?.length > 0 || r.raw?.hrActionDate);
                    return (
                      <Btn small variant="primary" icon="check" disabled={actionLoading}
                        onClick={() => openEvaluation(r, inChain ? undefined : 'Confirm')}>
                        {inChain ? 'Resolve' : 'Confirm'}
                      </Btn>
                    );
                  })()}
                </div>
              )},
            ]} rows={visible} onRow={(r: any) => openEvaluation(r)} />
          )}
        </Card>
        {open && (
          <Card title="Probation Evaluation" sub={pick ? `${pickName} · ${pickDesig}` : 'Select an employee'}
            actions={<Btn small variant="ghost" icon="x" onClick={() => setOpen(false)} />}>
            {pick ? (<>
              {loadingReview ? (
                <div className="muted" style={{ padding: 16, textAlign: 'center' }}>
                  <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading existing review…
                </div>
              ) : null}
              {reviewMeta && !loadingReview && (
                <div style={{ border: '1px solid #f3e8c8', background: '#fdf7e7', color: '#92620a', borderRadius: 10, padding: '9px 12px', fontSize: 12.5, marginBottom: 12 }}>
                  <b>Active review loaded</b> — status <b>{reviewMeta.status}</b>, created {fmtDate(reviewMeta.createdAt)}. Submitting routes this existing review through the approval workflow; no duplicate review is created.
                </div>
              )}
              {/* BUG_494 / HRMS_BUG_592 — the route is the CONFIGURED Probation Confirmation
                  workflow (Approval Workflow Settings); its levels are the approval steps.
                  The tier that acts now is shown next to it; the review form is mandatory
                  when the setting is on. */}
              <div style={{ border: '1px solid var(--bd)', background: '#f6faf8', borderRadius: 10, padding: '9px 12px', fontSize: 12.5, marginBottom: 12 }}>
                <div className="row g8" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="muted">Approval route:</span>
                  <b>{cfg ? cfg.approvalChain : 'Loading configuration…'}</b>
                  {cfg && cfg.approvalChain === 'Not configured' && (
                    <Btn small icon="settings" onClick={() => router.push('/employees/approval-config')}>Configure the Probation Confirmation workflow</Btn>
                  )}
                  {pick?.stageLabel && <span className="muted">· now: <span style={{ color: '#15803d' }}>{pick.stageLabel}</span></span>}
                </div>
                <div className="muted xs" style={{ marginTop: 4 }}>
                  {cfg?.reviewFormRequired !== false ? 'Ratings for all 7 criteria are required before a decision. ' : 'Ratings are optional (review form not required). '}
                  {cfg?.confirmationMode === 'manual' ? 'Confirmation date is entered manually. ' : 'Confirmation date is system-derived from the probation period. '}
                  {cfg?.autoLetter !== false ? 'Confirmation letter is generated and emailed on final approval.' : 'Confirmation letter is issued manually (auto letter off).'}
                  {pick && !pick.canAct && <div style={{ color: '#92620a', marginTop: 4 }}>You are not an approver for the current level — the evaluation is read-only for you.</div>}
                </div>
              </div>
              {mode === 'patch' ? (
                <Grid cols={3}>
                  <Field label="Probation Start"><Input value={fmtDate(probStart)} readOnly className="inp ro" /></Field>
                  <Field label="Probation End"><Input value={fmtDate(revEnd)} readOnly className="inp ro" /></Field>
                  <Field label="Days Left"><Input value={daysLabel(modalDays)} readOnly className="inp ro" /></Field>
                </Grid>
              ) : (
                <Grid cols={3}>
                  <Field label="Probation Start" req>
                    <Input type="date" value={probStart} onChange={(e: any) => setProbStart(e.target.value)} />
                  </Field>
                  <Field label="Probation Period (months)" req hint={cfg ? `Default: ${cfg.months} months (Probation & Notice settings)` : undefined}>
                    <Input type="number" min={1} value={probPeriod} onChange={(e: any) => setProbPeriod(e.target.value)} />
                  </Field>
                  <Field label="Probation End (derived)"><Input value={fmtDate(derivedEnd)} readOnly className="inp ro" /></Field>
                </Grid>
              )}
              <Section title="Performance Ratings" sub="1 = Poor · 5 = Excellent">
                {RATING_CRITERIA.map((c) => (
                  <div key={c} className="rate-row">
                    <span>{c}</span>
                    <div className="rate">
                      {/* BUG_538 — ratings FILL UP to the selected value (1..N
                          highlighted when N is chosen), not only the clicked one. */}
                      {[1, 2, 3, 4, 5].map(n => (
                        <i key={n}
                          className={(ratings[c] ?? 0) >= n ? 'on' : ''}
                          style={{ cursor: editable ? 'pointer' : 'default', opacity: editable ? 1 : 0.55 }}
                          onClick={() => { if (editable) setRatings(prev => ({ ...prev, [c]: n })); }}>
                          {n}
                        </i>
                      ))}
                    </div>
                  </div>
                ))}
              </Section>
              <Section title="Recommendation"><Grid cols={2}>
                <Field label="Outcome" req span={2} hint={pick?.extLimitReached ? `Extension limit reached (${cfg?.maxExtensions || '1'} allowed of ${cfg?.extDuration || '3 months'}) — confirm or terminate` : undefined}>
                  <div className="radios">
                    {['Confirm', 'Extend Probation', 'Terminate'].map(o => (
                      <span key={o} className={`rad ${outcome === o ? 'on' : ''}`} style={o === 'Extend Probation' && pick?.extLimitReached ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
                        onClick={() => { if (editable && !(o === 'Extend Probation' && pick?.extLimitReached)) setOutcome(o); }}><i />{o}</span>
                    ))}
                  </div>
                </Field>
                {/* HRMS_BUG_591 — Confirmation Date Mode (Employee Configuration → Probation & Notice):
                    Automatic → the probation end date (system-derived, not editable); Manual → HR enters it. */}
                <Field label={outcome === 'Confirm' && cfg?.confirmationMode !== 'manual' ? 'Confirmation Date (automatic — probation end date)' : 'Effective Date'} req
                  hint={outcome === 'Confirm' && cfg?.confirmationMode !== 'manual' ? 'Automatic mode — taken from the probation end date (Employee Configuration → Probation & Notice)' : undefined}>
                  <Input type="date" value={confirmDate} readOnly={outcome === 'Confirm' && cfg?.confirmationMode !== 'manual'} className={outcome === 'Confirm' && cfg?.confirmationMode !== 'manual' ? 'inp ro' : 'inp'} onChange={(e: any) => setConfirmDate(e.target.value)} />
                </Field>
                {outcome === 'Extend Probation' && (
                  <Field label="Extend By" hint={cfg ? `Allowed duration: ${cfg.extDuration} (Probation & Notice settings)` : undefined}>
                    <div className="sel">
                      <select className="inp" value={extendBy} onChange={(e: any) => setExtendBy(e.target.value)}>
                        {extOptions.map(o => <option key={o}>{o}</option>)}
                      </select>
                      <Icon name="down" size={14} />
                    </div>
                  </Field>
                )}
                <Field label="Review Comments" span={2}><Textarea value={comments} onChange={(e: any) => setComments(e.target.value)} placeholder="Overall review comments shared with the approver chain" /></Field>
                <Field label="Strengths" span={2}><Textarea value={strengths} onChange={(e: any) => setStrengths(e.target.value)} placeholder="Key strengths observed" /></Field>
                <Field label="Areas of Improvement" span={2}><Textarea value={improvements} onChange={(e: any) => setImprovements(e.target.value)} /></Field>
              </Grid></Section>
              <div className="ffoot">
                <span className="muted xs">
                  {mode === 'patch'
                    ? (outcome === 'Confirm' ? `Routes through: ${cfg?.approvalChain || 'the configured approval workflow'}${cfg?.autoLetter !== false ? ' · letter generated on final approval' : ''}`
                      : outcome === 'Extend Probation' ? `Extension request via the approval workflow (max ${cfg?.maxExtensions || '1'} extension(s), ${cfg?.extDuration || '3 months'} each)`
                        : 'Termination request (TERM-nnn) raised on final approval and routed through the Termination workflow — the employee status changes on its final approval')
                    : (outcome === 'Confirm' ? `Creates the review and routes it through: ${cfg?.approvalChain || 'the configured approval workflow'}` : outcome === 'Extend Probation' ? 'Creates the probation review with an extension recommendation' : 'Creates the review with a termination recommendation — a Termination request is raised at the final approval')}
                </span>
                <div className="row g8">
                  <Btn onClick={() => setOpen(false)}>Cancel</Btn>
                  <Btn variant="primary" icon="check" disabled={actionLoading || loadingReview || !editable || !confirmDate} onClick={submitDecision}>{actionLoading ? 'Submitting...' : 'Submit Decision'}</Btn>
                </div>
              </div>
            </>) : (
              <div className="muted sm empty-note" style={{ padding: 32, textAlign: 'center' }}>
                <Icon name="info" size={18} style={{ opacity: 0.4, marginBottom: 8 }} />
                <div>Select an employee from the list to run their probation evaluation.</div>
              </div>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
