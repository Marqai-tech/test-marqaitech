'use client';

/**
 * BUG_484 — role-aware Resignation page.
 *
 *   employee (+ any non-admin / non-manager role) → Employee Self-Service view:
 *     own details locked, resignation date picker, notice days + LWD shown from
 *     the server-side config preview (GET ?preview=1), reason + remarks +
 *     attachment + exit survey, real status tracking (GET ?scope=mine) with a
 *     working Withdraw button (PATCH {action:'cancel'}) and a read-only
 *     Clearance & Handover checklist.
 *
 *   admin / hr / ceo  → admin view (today's form + analytics sidebar) with the
 *     notice period no longer hardcoded to 30 — it comes from the config
 *     preview for the selected employee.
 *
 *   manager           → admin-style form for their team data, WITHOUT the
 *     analytics widgets (no fake insights for non-admin roles).
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useAuthStore } from '@/store/authStore';
import {
  Icon, Btn, PageHeader, Card, Field, Input, Textarea, Grid,
  Section, Timeline, LockedInput, toast, getAuthHeaders, apiUrl, useEmployeeOptions, useEmployeeMasters,
} from '@/components/emp-ui';
import '../emp-styles.css';
// HRMS_BUG_564 / HRMS_BUG_593 — clean resignation reasons from the exit-reason master
import { splitExitReasons, RESIGNATION_REASONS } from '@/lib/exit-reasons';
// HRMS_BUG_282 — ESS timeline builder (acting tier shows Rejected with actor, date, remarks)
import { buildResignationTimeline } from '@/lib/resignation-timeline';

const ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

// BUG_263: Q1 is single-select (multi: false), not multi-select
const EXIT_Q: Array<{ q: string; type: 'chips' | 'scale'; opts?: string[]; multi?: boolean; required?: boolean }> = [
  // HRMS_BUG_593 — the main reason is mandatory (mirrors the Reason category select)
  { q: 'What is the main reason you are leaving?', type: 'chips', opts: ['Better opportunity', 'Compensation', 'Career growth', 'Higher studies', 'Relocation', 'Personal / family', 'Work-life balance', 'Manager relationship'], multi: false, required: true },
  { q: 'How satisfied were you with your role overall?', type: 'scale' },
  { q: 'How would you rate support from your manager?', type: 'scale' },
  { q: 'Would you recommend us as a place to work?', type: 'chips', opts: ['Yes', 'Maybe', 'No'] },
  { q: 'Would you consider rejoining in future?', type: 'chips', opts: ['Yes', 'Maybe', 'No'] },
];

/**
 * HRMS_BUG_594 — a personal mobile is prefilled only from a real record
 * value. Obvious sample / placeholder data yields '': fewer than 7 or more
 * than 15 digits, one repeated digit, the classic test numbers
 * (1234567890, 9876543210 / 98765 43210, 9999999999 …) and full-length
 * ascending / descending runs. Real numbers that merely contain a run are kept.
 */
const SAMPLE_PHONE_DIGITS = new Set([
  '1234567890', '0123456789', '9876543210', '987654321', '9999999999', '0000000000', '8888888888',
  '9123456789', '9987654321', '9012345678', '999999999', '000000000', '9876543210',
]);
function isSequentialRun(d: string): boolean {
  if (d.length < 8) return false;
  let asc = true; let desc = true;
  for (let i = 1; i < d.length; i++) {
    const prev = Number(d[i - 1]); const cur = Number(d[i]);
    if (cur !== (prev + 1) % 10) asc = false;
    if (cur !== (prev + 9) % 10) desc = false;
  }
  return asc || desc;
}
function prefillablePhone(raw: unknown): string {
  const text = String(raw ?? '').trim();
  const digits = text.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return '';
  if (/^(\d)\1+$/.test(digits)) return '';
  const local = digits.replace(/^(91|0)(?=\d{10}$)/, '');
  if (SAMPLE_PHONE_DIGITS.has(digits) || SAMPLE_PHONE_DIGITS.has(local)) return '';
  if (isSequentialRun(digits) || isSequentialRun(local)) return '';
  return text;
}

function fmtDate(d: string | Date | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Formats a UTC ISO date by its calendar date-part (no timezone skew). */
function fmtIsoDay(iso: string | null | undefined): string {
  if (!iso) return '—';
  const s = String(iso).slice(0, 10);
  const [y, m, d] = s.split('-').map(Number);
  if (!y || !m || !d) return '—';
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** HRMS_BUG_283 — today as YYYY-MM-DD in the browser's calendar (picker `min`). */
function todayIsoDate(): string {
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

interface ApprovalEntry {
  action?: string;
  actorId?: string;
  // HRMS_BUG_282 — acting tier, actor display name + role and resulting status (new entries)
  actorName?: string | null;
  actorRole?: string | null;
  tier?: number | null;
  status?: string | null;
  comments?: string | null;
  decisionDate?: string;
  buyoutDays?: number;
  lastWorkingDate?: string;
  effectiveDate?: string;
}

interface ChecklistItem {
  item: string;
  done: boolean;
}

interface MineRow {
  id: string;
  // HRMS_BUG_565 — readable RES-nnn reference shown on the status card
  requestNo: string | null;
  employeeName: string;
  employeeCode: string;
  department: string;
  designation: string;
  resignationDate: string | null;
  lastWorkingDate: string | null;
  noticePeriodDays: number;
  reasonCategory: string;
  detailedReason: string;
  status: string;
  rejectionReason: string | null;
  decisionDate: string | null;
  // HRMS_BUG_281 — rejected-request display window (server-computed from Employee Configuration)
  rejectedVisibleUntil: string | null;
  rejectedExpired: boolean;
  createdAt: string;
  updatedAt: string;
  approvalHistory: ApprovalEntry[];
  exitChecklist: ChecklistItem[];
  buyoutDays: number | null;
  earlyRelease: boolean;
  withdrawalReason: string | null;
}

interface PreviewInfo {
  noticeDays: number;
  lastWorkingDay: string;
  buyoutAllowed: boolean;
  earlyReleaseAllowed: boolean;
}

interface OwnEmployee {
  id: string;
  firstName?: string;
  lastName?: string;
  employeeId?: string;
  personalEmail?: string | null;
  phone?: string | null;
  department?: { name?: string } | null;
  designation?: { title?: string } | null;
  reportingManager?: { firstName?: string; lastName?: string } | null;
}

interface ListRow {
  reasonCategory?: string | null;
  detailedReason?: string | null;
  resignationDate?: string | null;
  createdAt?: string | null;
  surveyAnswers?: { rejoin?: string | null; satisfaction?: number | null } | string | null;
}

interface SurveyAnswers {
  reason: string;
  satisfaction: number | null;
  managerSupport: number | null;
  recommend: string | null;
  rejoin: string | null;
  additional: string;
}

function asApprovalEntries(raw: unknown): ApprovalEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((e): e is ApprovalEntry => Boolean(e) && typeof e === 'object');
}

function asChecklist(raw: unknown): ChecklistItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is ChecklistItem => Boolean(e) && typeof e === 'object' && typeof (e as ChecklistItem).item === 'string')
    .map((e) => ({ item: e.item, done: Boolean(e.done) }));
}

/**
 * ESS status timeline: Submitted → configured tiers → Approved/Rejected/Withdrawn.
 * HRMS_BUG_282 — the builder lives in src/lib/resignation-timeline.ts: the tier
 * that rejected the request renders "Rejected · by <name> (<role>) · date ·
 * remarks" (it used to read "Not reached") and the final rejected step names
 * the actor.
 */
function buildTimelineItems(row: MineRow, tiers: string[]): Array<{ t: string; s: string; state?: string }> {
  return buildResignationTimeline(row, tiers, fmtDate);
}

function ExitQuestion({ n, item, val, set }: {
  n: number;
  item: { q: string; type: 'chips' | 'scale'; opts?: string[]; multi?: boolean; required?: boolean };
  val: string | number | (number | string)[] | undefined;
  set: (v: string | number | (number | string)[]) => void;
}) {
  return (
    <div className="q-card">
      <h5><span>{n}</span>{item.q}{item.required ? <b style={{ color: '#dc2626' }}> *</b> : null}</h5>
      {item.type === 'scale' ? (
        <div className="scale">
          {[1, 2, 3, 4, 5].map((x) => (
            <i key={x} className={val === x ? 'on' : ''} onClick={() => set(x)}>{x}</i>
          ))}
        </div>
      ) : (
        <div className="chips">
          {(item.opts || []).map((o) => {
            // BUG_263: respect item.multi flag — Q1 is single-select
            const on = item.multi ? ((val as (number | string)[]) || []).includes(o) : val === o;
            return (
              <span key={o} className={`chip ${on ? 'on' : ''}`} onClick={() =>
                set(item.multi ? (on ? ((val as (number | string)[]) || []).filter((x) => x !== o) : [...((val as (number | string)[]) || []), o]) : o)
              }>{o}</span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Read-only clearance & handover checklist (ESS status area). */
function ReadOnlyChecklist({ items }: { items: ChecklistItem[] }) {
  if (!items.length) return null;
  return (
    <div className="stack g10">
      {items.map((c) => (
        <span key={c.item} className="chk">
          <span className={`cbx ${c.done ? 'on' : ''}`}>{c.done && <Icon name="check" size={11} stroke={3} />}</span>
          {c.item}
        </span>
      ))}
    </div>
  );
}

export default function ResignationPage() {
  // BUG_262: Survey starts blank (0/5 answered)
  const [ans, setAns] = useState<Record<number, string | number | (number | string)[]>>({});
  // BUG_251: No auto-select — empty until user picks an employee
  const [selEmp, setSelEmp] = useState<Record<string, unknown> | null>(null);
  const [resignDate, setResignDate] = useState('');
  const [reasonCat, setReasonCat] = useState('');
  const [detailedReason, setDetailedReason] = useState('');
  const [personalEmail, setPersonalEmail] = useState('');
  const [personalPhone, setPersonalPhone] = useState('');
  const [declaration, setDeclaration] = useState(false); // BUG_265
  const [submitting, setSubmitting] = useState(false);
  const [attachment, setAttachment] = useState<{ name: string; size: number } | null>(null); // BUG_264
  const [exitData, setExitData] = useState<ListRow[]>([]); // BUG_257-260: real exit insights
  const [preview, setPreview] = useState<PreviewInfo | null>(null);
  const [mine, setMine] = useState<MineRow[]>([]);
  const [wfTiers, setWfTiers] = useState<string[]>([]);
  const [mineLoaded, setMineLoaded] = useState(false);
  const [withdrawingId, setWithdrawingId] = useState('');
  const [adminResult, setAdminResult] = useState<{ employeeName: string; noticeDays: number; lastWorkingDay: string | null } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const { empOptions, employees } = useEmployeeOptions();
  // WP-D / HRMS_BUG_564 / HRMS_BUG_593 — the reason chips AND the Reason
  // category select come from the exit_reason master, filtered to the VOLUNTARY
  // (resignation) list: each reason once, no 'Unknown', no involuntary grounds
  // such as 'Performance'. The canonical list is the fallback while loading.
  const { items: exitReasonItems } = useEmployeeMasters('exit_reason');
  const exitLists = useMemo(() => splitExitReasons(exitReasonItems), [exitReasonItems]);
  const resignationReasons = useMemo(
    () => (exitLists.resignation.length ? exitLists.resignation : [...RESIGNATION_REASONS]),
    [exitLists],
  );
  const exitQ = useMemo(() => (
    EXIT_Q.map((q, i) => (i === 0 ? { ...q, opts: resignationReasons } : q))
  ), [resignationReasons]);
  // HRMS_BUG_593 — Q1 and the Reason category select stay in step (one answer, two controls)
  const setAnswer = (k: number, v: string | number | (number | string)[]) => {
    setAns({ ...ans, [k]: v });
    if (k === 0 && typeof v === 'string' && v) setReasonCat(v);
  };
  const { user } = useAuthStore();
  const role = user?.role || 'employee';
  const isAdminView = ADMIN_ROLES.includes(role);
  const isManagerView = !isAdminView && role === 'manager';
  const isEmployeeView = !isAdminView && !isManagerView;

  /* ── Own employee profile for the ESS view ── */
  const [me, setMe] = useState<OwnEmployee | null>(null);
  const [meLoading, setMeLoading] = useState(isEmployeeView);

  /* ── Self-service: lock the employee to the logged-in user's own record ── */
  useEffect(() => {
    if (isAdminView || isManagerView) return;
    // queueMicrotask keeps the state updates out of the synchronous effect body
    queueMicrotask(() => {
      if (!user?.id) { setMeLoading(false); return; }
      fetch(apiUrl('/api/employees?own=1&limit=1'), { headers: getAuthHeaders() })
        .then((r) => r.json())
        .then((d) => {
          setMe((d.employees?.[0] || null) as OwnEmployee | null);
          setPersonalEmail(d.employees?.[0]?.personalEmail || '');
          // HRMS_BUG_594 — prefilled from the employee record only when it is a
          // real number; placeholder / sample values (1234567890, 9876543210,
          // repeated digits, too short) leave the field empty
          setPersonalPhone(prefillablePhone(d.employees?.[0]?.phone));
          setMeLoading(false);
        })
        .catch(() => setMeLoading(false));
    });
  }, [isAdminView, isManagerView, user]);

  /* ── BUG_484: my requests via ?scope=mine — status tracking + real withdraw ── */
  const loadMine = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/employees/resignation?scope=mine&limit=20'), { headers: getAuthHeaders() });
      const data = await res.json();
      const rows = (data.resignations || []) as Array<Record<string, unknown>>;
      setMine(rows.map((r) => ({
        id: String(r.id || ''),
        requestNo: (r.requestNo as string | null) || null,
        employeeName: String(r.employeeName || ''),
        employeeCode: String(r.employeeCode || ''),
        department: String(r.department || ''),
        designation: String(r.designation || ''),
        resignationDate: (r.resignationDate as string) || null,
        lastWorkingDate: (r.lastWorkingDate as string) || null,
        noticePeriodDays: Number(r.noticePeriodDays) || 0,
        reasonCategory: String(r.reasonCategory || ''),
        detailedReason: String(r.detailedReason || ''),
        status: String(r.status || ''),
        rejectionReason: (r.rejectionReason as string) || null,
        decisionDate: (r.decisionDate as string) || null,
        rejectedVisibleUntil: (r.rejectedVisibleUntil as string) || null,
        rejectedExpired: Boolean(r.rejectedExpired),
        createdAt: String(r.createdAt || ''),
        updatedAt: String(r.updatedAt || ''),
        approvalHistory: asApprovalEntries(r.approvalHistory),
        exitChecklist: asChecklist(r.exitChecklist),
        buyoutDays: (r.buyoutDays as number) ?? null,
        earlyRelease: Boolean(r.earlyRelease),
        withdrawalReason: (r.withdrawalReason as string) || null,
      })));
      setWfTiers(Array.isArray(data.workflowTiers) ? (data.workflowTiers as string[]) : []);
    } catch {
      /* status area stays empty on failure */
    } finally {
      setMineLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!isEmployeeView) return;
    queueMicrotask(() => { void loadMine(); });
  }, [isEmployeeView, loadMine]);

  // BUG_257-260: Fetch real exit insights from the resignation API (admins only)
  useEffect(() => {
    if (!isAdminView) return;
    fetch(apiUrl('/api/employees/resignation?limit=100'), { headers: getAuthHeaders() })
      .then((r) => r.json())
      .then((d) => setExitData((d.resignations || d.data || []) as ListRow[]))
      .catch(() => {});
  }, [isAdminView]);

  /* ── Admin view: resolve the selected employee ── */
  const selEmpName = selEmp
    ? `${String((selEmp.firstName as string) || '').trim()} ${String((selEmp.lastName as string) || '').trim()}`.trim()
    : '';
  const selEmpIdStr = String((selEmp?.employeeId as string) || '');
  const empRecordId = String((selEmp?.id as string) || '');
  const empOpt = selEmpName && selEmpIdStr ? `${selEmpName} · ${selEmpIdStr}` : '';
  const dept = String((selEmp?.department as { name?: string } | undefined)?.name || '');
  const desig = String((selEmp?.designation as { title?: string } | undefined)?.title || '');

  /* ── ESS view: own details ── */
  const essName = me ? `${(me.firstName || '').trim()} ${(me.lastName || '').trim()}`.trim() : '';
  const essEmpIdStr = me?.employeeId || '';
  const essRecordId = me?.id || '';
  const essDept = me?.department?.name || '';
  const essDesig = me?.designation?.title || '';
  const essMgr = me?.reportingManager
    ? `${(me.reportingManager.firstName || '').trim()} ${(me.reportingManager.lastName || '').trim()}`.trim()
    : '';

  const formName = isEmployeeView ? essName : selEmpName;
  const formEmpIdStr = isEmployeeView ? essEmpIdStr : selEmpIdStr;
  const formRecordId = isEmployeeView ? essRecordId : empRecordId;
  const formDept = isEmployeeView ? essDept : dept;
  const formDesig = isEmployeeView ? essDesig : desig;
  const formMgr = isEmployeeView
    ? essMgr
    : (() => {
      const rm = selEmp?.reportingManager as { firstName?: string; lastName?: string } | undefined;
      return rm ? `${String(rm.firstName || '').trim()} ${String(rm.lastName || '').trim()}`.trim() : '';
    })();

  /* ── BUG_486: config-driven notice preview — no more hardcoded 30 days ── */
  useEffect(() => {
    if (!resignDate) return;
    if (isEmployeeView && !me) return;
    let cancelled = false;
    const t = setTimeout(() => {
      const q = new URLSearchParams({ preview: '1', resignationDate: resignDate });
      if (!isEmployeeView && empRecordId) q.set('employeeId', empRecordId);
      fetch(apiUrl(`/api/employees/resignation?${q.toString()}`), { headers: getAuthHeaders() })
        .then((r) => r.json())
        .then((d) => {
          if (cancelled) return;
          if (d?.preview) setPreview(d.preview as PreviewInfo);
          else setPreview(null);
        })
        .catch(() => { if (!cancelled) setPreview(null); });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [resignDate, isEmployeeView, empRecordId, me]);

  // BUG_262: Survey starts at 0/5
  const done = Object.keys(ans).filter((k) => ans[Number(k)] && (!Array.isArray(ans[Number(k)]) || (ans[Number(k)] as (number | string)[]).length)).length;

  const handleEmpChange = (opt: string) => {
    const found = employees.find((e: Record<string, unknown>) => {
      const name = `${String(e.firstName || '').trim()} ${String(e.lastName || '').trim()}`.trim();
      const id = String(e.employeeId || '');
      return `${name} · ${id}` === opt;
    });
    if (found) {
      setSelEmp(found);
      // BUG_253: Pre-fill personal email from the selected employee's profile
      setPersonalEmail(String(found.personalEmail || ''));
      setPersonalPhone(prefillablePhone(found.phone));
    }
  };

  // BUG_264: Real file upload with validation (filename only — POST accepts attachmentName)
  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast('File too large (max 5 MB)', 'red'); return; }
    const allowed = ['application/pdf', 'image/jpeg', 'image/png', 'image/jpg'];
    if (!allowed.includes(file.type)) { toast('Only PDF, JPG, PNG allowed', 'red'); return; }
    setAttachment({ name: file.name, size: file.size });
  };

  /* ── Active request for the ESS status view ── */
  const activeRow = useMemo(
    () => mine.find((r) => ['pending', 'pending_approval', 'approved'].includes(r.status)) || null,
    [mine],
  );

  /* ── HRMS_BUG_281 — rejected requests: recent cards vs. history ──
     A rejected request stays a status card on top of the page only for the
     configured window (Employee Configuration → "Rejected request visible for
     (hours)", default 48, server flag rejectedExpired); afterwards it moves to
     the collapsed Past requests section below the form. Withdrawn requests
     keep their card (BUG_484). */
  const recentRows = useMemo(
    () => mine.filter((r) => r.id !== activeRow?.id && (r.status === 'cancelled' || (r.status === 'rejected' && !r.rejectedExpired))),
    [mine, activeRow],
  );
  const historyRows = useMemo(
    () => mine.filter((r) => r.id !== activeRow?.id && r.status === 'rejected' && r.rejectedExpired),
    [mine, activeRow],
  );
  const [histOpenId, setHistOpenId] = useState<string | null>(null);

  /* ── BUG_257-260: Compute exit insights from real resignation data (admins) ── */
  const exitInsights = useMemo(() => {
    const total = exitData.length;
    const reasonMap: Record<string, number> = {};
    exitData.forEach((r) => {
      // HRMS_BUG_593 — the reason is mandatory; rows without one are simply not charted (no 'Unknown' bar)
      const reason = r.reasonCategory || r.detailedReason;
      if (!reason) return;
      reasonMap[reason] = (reasonMap[reason] || 0) + 1;
    });
    const topReasons = Object.entries(reasonMap).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const maxReason = topReasons[0]?.[1] || 1;

    let yesCount = 0, maybeCount = 0, noCount = 0;
    exitData.forEach((r) => {
      const sa = (typeof r.surveyAnswers === 'object' && r.surveyAnswers !== null) ? r.surveyAnswers : null;
      const rejoin = sa?.rejoin;
      if (rejoin === 'Yes') yesCount++;
      else if (rejoin === 'Maybe') maybeCount++;
      else if (rejoin === 'No') noCount++;
    });
    const rejoinTuples: Array<[string, number, string]> = [
      ['Yes', yesCount, '#22c55e'], ['Maybe', maybeCount, '#f59e0b'], ['No', noCount, '#ef4444'],
    ];
    // If no survey data, show 0
    const rejoinData: Array<[string, number, string]> = total > 0 ? rejoinTuples.filter((d) => d[1] > 0) : [];

    const months: [string, number][] = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const m = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const label = m.toLocaleDateString('en', { month: 'short' });
      const count = exitData.filter((r) => {
        const rd = new Date(r.resignationDate || r.createdAt || '');
        return rd.getMonth() === m.getMonth() && rd.getFullYear() === m.getFullYear();
      }).length;
      months.push([label, count]);
    }
    const maxMonth = Math.max(...months.map((m) => m[1]), 1);

    let satSum = 0, satCount = 0;
    exitData.forEach((r) => {
      const sa = (typeof r.surveyAnswers === 'object' && r.surveyAnswers !== null) ? r.surveyAnswers : null;
      const sat = sa?.satisfaction;
      if (typeof sat === 'number') { satSum += sat; satCount++; }
    });
    const avgSat = satCount > 0 ? (satSum / satCount).toFixed(1) : '—';

    return { total, topReasons, maxReason, rejoinData, months, maxMonth, avgSat, responseCount: satCount };
  }, [exitData]);

  /* ── BUG_484: REAL withdraw — PATCH {action:'cancel'} then refresh ── */
  const withdraw = async (row: MineRow) => {
    setWithdrawingId(row.id);
    try {
      const res = await fetch(apiUrl(`/api/employees/resignation/${row.id}`), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'cancel' }),
      });
      const data = await res.json();
      if (data.error) {
        toast(data.error, 'red');
      } else {
        toast('Resignation withdrawn', 'blue');
        await loadMine();
      }
    } catch {
      toast('Failed to withdraw the resignation', 'red');
    }
    setWithdrawingId('');
  };

  const submit = async () => {
    // BUG_265: Block submit until declaration is accepted
    if (!formRecordId) { toast(isEmployeeView ? 'Could not load your employee profile' : 'Please select an employee', 'red'); return; }
    if (!resignDate) { toast('Please enter resignation date', 'red'); return; }
    // HRMS_BUG_283 — a typed past date is stopped here as well (the API returns 400)
    if (resignDate < todayIsoDate()) { toast('Resignation date cannot be in the past — pick today or a later date', 'red'); return; }
    if (!reasonCat) { toast('Please select a reason category', 'red'); return; }
    // HRMS_BUG_593 — the main reason (exit survey Q1) mirrors the reason category
    if (!ans[0]) { toast('Please answer the main reason question', 'red'); return; }
    if (!declaration) { toast('Please accept the declaration before submitting', 'red'); return; }
    setSubmitting(true);
    try {
      // BUG_269: Include survey answers in the POST body
      const surveyAnswers: SurveyAnswers = {
        reason: String(ans[0] || reasonCat),
        satisfaction: typeof ans[1] === 'number' ? ans[1] : null,
        managerSupport: typeof ans[2] === 'number' ? ans[2] : null,
        recommend: typeof ans[3] === 'string' ? ans[3] : null,
        rejoin: typeof ans[4] === 'string' ? ans[4] : null,
        additional: '',
      };
      const res = await fetch(apiUrl('/api/employees/resignation'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: formRecordId,
          employeeName: formName,
          employeeCode: formEmpIdStr,
          department: formDept,
          designation: formDesig,
          resignationDate: resignDate,
          lastWorkingDate: preview?.lastWorkingDay || undefined,
          reasonCategory: reasonCat,
          detailedReason: detailedReason || reasonCat,
          isNoticePeriodWaived: false,
          handoverPlan: '',
          pendingTasks: '',
          personalEmail,
          personalPhone,
          surveyAnswers, // BUG_269: Store survey answers
          attachmentName: attachment?.name || null, // BUG_264: Store attachment info
        }),
      });
      const data = await res.json();
      if (data.error) {
        toast(data.error, 'red');
      } else {
        // BUG_486: server-computed notice days are authoritative
        const noticeDays = Number(data.resignation?.noticeDays) || preview?.noticeDays || 0;
        const lwd = data.resignation?.lastWorkingDay || data.resignation?.lastWorkingDate || preview?.lastWorkingDay || null;
        // HRMS_BUG_565 — the readable RES-nnn reference in the confirmation
        const refNo = String(data.resignation?.requestNo || '');
        if (isEmployeeView) {
          toast(refNo ? `Resignation ${refNo} submitted · pending manager & HR approval` : 'Resignation submitted · pending manager & HR approval');
          setResignDate('');
          setReasonCat('');
          setDetailedReason('');
          setDeclaration(false);
          setAns({});
          setPreview(null);
          await loadMine();
        } else {
          toast(refNo ? `Resignation ${refNo} submitted · pending manager & HR approval` : 'Resignation submitted · pending manager & HR approval');
          setAdminResult({ employeeName: formName, noticeDays, lastWorkingDay: lwd });
        }
      }
    } catch (e) {
      toast('Failed to submit: ' + (e instanceof Error ? e.message : 'error'), 'red');
    }
    setSubmitting(false);
  };

  /* ── Shared form fields ── */
  // Gate the preview display on the picked date so a stale preview is never shown
  const previewShown = resignDate ? preview : null;
  const noticeDaysDisplay = previewShown ? `${previewShown.noticeDays} days` : '—';
  const lwdDisplay = previewShown ? fmtIsoDay(previewShown.lastWorkingDay) : '—';

  const renderFormCard = () => (
    <Card>
      <Section title="Employee Details">
        <Grid cols={3}>
          {/* Self-service: employees see their own name locked; HR/Admin see a dropdown */}
          <Field label="Employee" req span={2}>
            {isEmployeeView ? (
              <LockedInput value={meLoading ? 'Loading your profile…' : (essName || 'No employee record linked to your account')} />
            ) : (
              <div className="sel">
                <select className="inp" value={empOpt} onChange={(e) => handleEmpChange(e.target.value)}>
                  <option value="" disabled>Select employee</option>
                  {empOptions.map((o: string) => <option key={o} value={o}>{o}</option>)}
                </select>
                <Icon name="down" size={14} />
              </div>
            )}
          </Field>
          <Field label="Employee ID"><LockedInput value={formEmpIdStr || '—'} /></Field>
          <Field label="Department"><Input value={formDept || '—'} readOnly className="inp ro" /></Field>
          <Field label="Designation"><Input value={formDesig || '—'} readOnly className="inp ro" /></Field>
          <Field label="Reporting Manager"><Input value={formMgr || '—'} readOnly className="inp ro" /></Field>
        </Grid>
      </Section>
      <Section title="Resignation Details">
        <Grid cols={3}>
          <Field label="Resignation Date" req hint="Today or later — past dates are not accepted">
            {/* HRMS_BUG_283 — past dates are disabled in the picker (the API rejects them with 400 as well) */}
            <Input type="date" min={todayIsoDate()} value={resignDate} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setResignDate(e.target.value)} />
          </Field>
          <Field label="Notice Period (days)" hint="As per Probation & Notice policy"><LockedInput value={resignDate ? noticeDaysDisplay : '—'} /></Field>
          <Field label="Last Working Day" hint="Auto-calculated from the configured notice period"><LockedInput value={lwdDisplay} /></Field>
          <Field label="Reason Category" req span={2}>
            <div className="sel">
              <select className="inp" value={reasonCat} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { setReasonCat(e.target.value); if (e.target.value) setAns({ ...ans, 0: e.target.value }); }}>
                <option value="">Select reason</option>
                {resignationReasons.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
              <Icon name="down" size={14} />
            </div>
          </Field>
          <Field label="Personal Email (post-exit)" req><Input value={personalEmail} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPersonalEmail(e.target.value)} placeholder="your.email@example.com" /></Field>
          <Field label="Personal Mobile" req><Input value={personalPhone} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPersonalPhone(e.target.value)} placeholder="+91 ..." /></Field>
          <Field label="Detailed Reason" span={3}><Textarea rows={3} value={detailedReason} onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setDetailedReason(e.target.value)} placeholder="Please describe your reason for leaving..." /></Field>
        </Grid>
      </Section>
      <Section title="Quick exit survey" sub="5 short questions · takes under a minute · confidential"
        right={<span className="muted xs"><b style={{ color: '#15803d' }}>{done}</b>/5 answered</span>}>
        <div className="bar" style={{ marginBottom: 14 }}><i style={{ width: `${done / 5 * 100}%`, animation: 'none' }} /></div>
        {exitQ.map((q, k) => (
          <ExitQuestion key={k} n={k + 1} item={q} val={ans[k]} set={(v) => setAnswer(k, v)} />
        ))}
      </Section>
      {/* BUG_264: Real file upload with validation */}
      <Section title="Attachments">
        {attachment ? (
          <div className="att"><Icon name="file" size={14} /><b>{attachment.name}</b><span className="muted xs">{(attachment.size / 1024).toFixed(0)} KB</span><div className="f1" /><Btn small variant="ghost" icon="trash" onClick={() => { setAttachment(null); if (fileRef.current) fileRef.current.value = ''; }}>Remove</Btn></div>
        ) : (
          <div onClick={() => fileRef.current?.click()} style={{ cursor: 'pointer' }}>
            <div className="dz"><Icon name="file" size={20} /><div><b>Upload signed resignation letter (optional)</b><span>PDF, JPG, PNG up to 5 MB</span></div></div>
          </div>
        )}
        <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png" style={{ display: 'none' }} onChange={handleFile} />
      </Section>
      <Section title="Declaration">
        {/* BUG_265: Declaration checkbox controls submit button */}
        <span className="chk" onClick={() => setDeclaration(!declaration)}>
          <span className={`cbx ${declaration ? 'on' : ''}`}>{declaration && <Icon name="check" size={11} stroke={3} />}</span>
          I confirm that the information is accurate and I will complete all handover formalities before the last working day.
        </span>
      </Section>
      <div className="ffoot">
        <span className="muted xs">On approval: notice tracker starts · backfill raised on HR approval</span>
        <div className="row g8">
          <Btn onClick={() => { setResignDate(''); setReasonCat(''); setDetailedReason(''); setDeclaration(false); }}>Cancel</Btn>
          {/* BUG_265: Submit disabled until employee resolved, date set, AND declaration checked */}
          <Btn variant="primary" icon="check" disabled={submitting || !formRecordId || !resignDate || !reasonCat || !declaration} onClick={submit}>{submitting ? 'Submitting...' : 'Submit Resignation'}</Btn>
        </div>
      </div>
    </Card>
  );

  /* ── ESS: status tracking card with REAL withdraw ── */
  const renderStatusCard = (row: MineRow, highlight: boolean) => (
    <Card
      key={row.id}
      title={row.requestNo ? `My Resignation · ${row.requestNo}` : 'My Resignation'}
      sub={`${row.employeeName} · ${row.employeeCode}`}
      className={highlight ? '' : 'opacity-80'}
    >
      <div className="notice-calc">
        <div><span>Resignation date: </span><b>{fmtIsoDay(row.resignationDate)}</b></div>
        <div><span>Notice period: </span><b>{row.noticePeriodDays} days</b></div>
        <div><span>Last working day: </span><b>{fmtIsoDay(row.lastWorkingDate)}</b></div>
        <div><span>Status: </span><b style={{ textTransform: 'capitalize' }}>{row.status.replace('_', ' ')}</b></div>
        {row.buyoutDays ? <div><span>Buyout: </span><b>{row.buyoutDays} day(s) purchased</b></div> : null}
        {row.earlyRelease ? <div><span>Early release: </span><b>Granted</b></div> : null}
      </div>
      <Timeline items={buildTimelineItems(row, wfTiers)} />
      {row.exitChecklist.length > 0 && (
        <Section title="Clearance & Handover" sub="Checked off by HR and your reporting manager" >
          <ReadOnlyChecklist items={row.exitChecklist} />
        </Section>
      )}
      <div className="ffoot">
        <span className="muted xs">
          {['pending', 'pending_approval'].includes(row.status)
            ? 'You can withdraw until the configured approval stage is reached'
            : 'This request can no longer be withdrawn'}
        </span>
        {['pending', 'pending_approval'].includes(row.status) && (
          <Btn icon="x" disabled={withdrawingId === row.id} onClick={() => { void withdraw(row); }}>
            {withdrawingId === row.id ? 'Withdrawing...' : 'Withdraw'}
          </Btn>
        )}
      </div>
    </Card>
  );

  /* ── ESS view ── */
  if (isEmployeeView) {
    if (meLoading || !mineLoaded) {
      return (
        <div className="content-in" style={{ paddingBottom: 80 }}>
          <PageHeader icon="logout" title="Apply Resignation" sub="Employee self-service" />
          <Card><div className="muted" style={{ padding: 40, textAlign: 'center' }}>Loading your resignation status…</div></Card>
        </div>
      );
    }
    return (
      <div className="content-in" style={{ paddingBottom: 80 /* BUG_271: prevent chatbot overlap */ }}>
        <PageHeader icon="logout" title="Apply Resignation"
          sub="Submit a resignation and track its approval status"
          actions={<span className="link-chip"><Icon name="link" size={12} />Linked to Recruitment · backfill raised on approval</span>} />
        <div className="stack">
          {activeRow ? renderStatusCard(activeRow, true) : null}
          {/* BUG_484: historical requests (rejected / withdrawn) stay visible.
              HRMS_BUG_281 — rejected cards only for the configured window, then history */}
          {recentRows.map((r) => renderStatusCard(r, false))}
          {activeRow ? (
            <Card>
              <div className="muted xs" style={{ padding: 8 }}>
                You already have an active resignation request. You will be able to apply again once it is decided or withdrawn.
              </div>
            </Card>
          ) : (
            me ? renderFormCard() : (
              <Card title="Employee profile not found">
                <div className="muted" style={{ padding: 12 }}>
                  Your account is not linked to an employee record, so a resignation cannot be filed from self-service.
                  Please contact HR.
                </div>
              </Card>
            )
          )}
          {/* HRMS_BUG_281 — rejected requests past the display window: collapsed history */}
          {historyRows.length > 0 && (
            <Card title={`Past requests (${historyRows.length})`} sub="Rejected requests no longer shown as status cards">
              <div className="stack g10">
                {historyRows.map((r) => (
                  <div key={r.id} style={{ padding: '10px 12px', background: '#f8fafc', borderRadius: 8 }}>
                    <div className="row jb" style={{ gap: 12, flexWrap: 'wrap' }}>
                      <div>
                        <b style={{ fontSize: 13 }}>{r.requestNo ? `My Resignation · ${r.requestNo}` : 'My Resignation'}</b>
                        <div className="muted xs">
                          Resignation date {fmtIsoDay(r.resignationDate)} · Rejected on {fmtDate(r.decisionDate)}
                          {r.rejectionReason ? ` · ${r.rejectionReason}` : ''}
                        </div>
                      </div>
                      <Btn small variant="ghost" icon={histOpenId === r.id ? 'minus' : 'expand'} onClick={() => setHistOpenId(histOpenId === r.id ? null : r.id)}>
                        {histOpenId === r.id ? 'Hide details' : 'Show details'}
                      </Btn>
                    </div>
                    {histOpenId === r.id && <Timeline items={buildTimelineItems(r, wfTiers)} />}
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      </div>
    );
  }

  /* ── Admin / manager view ── */
  return (
    <div className="content-in" style={{ paddingBottom: 80 /* BUG_271: prevent chatbot overlap */ }}>
      <PageHeader icon="logout" title="Apply Resignation"
        sub={isManagerView ? 'File a resignation for a team member' : 'Submit a resignation with a short exit survey'}
        actions={<span className="link-chip"><Icon name="link" size={12} />Linked to Recruitment · backfill raised on approval</span>} />
      <div className="cols-2-1">
        {adminResult ? (
          <Card title="Resignation Submitted" sub={`${adminResult.employeeName}`}>
            {/* BUG_335 fix: label and value separated with a gap and colon */}
            <div className="notice-calc">
              <div><span>Notice period: </span><b>{adminResult.noticeDays} days</b></div>
              <div><span>Last working day (tentative): </span><b>{adminResult.lastWorkingDay ? fmtIsoDay(adminResult.lastWorkingDay) : 'TBD'}</b></div>
              <div><span>Status: </span><b>Pending</b></div>
            </div>
            <Timeline items={[
              { t: 'Submitted', s: `${new Date().toLocaleString()}`, state: 'done' },
              { t: 'Reporting Manager Review', s: 'Pending', state: 'cur' },
              { t: 'HR Review', s: 'Pending' },
              { t: 'Recruitment backfill', s: 'Raised on HR approval' },
              { t: 'Exit Clearance & F&F', s: 'IT, Admin, Finance, Payroll' },
            ]} />
            <div className="ffoot">
              <span className="muted xs">The employee can withdraw from self-service until the configured approval stage · decisions happen in My Approvals</span>
              <Btn icon="plus" onClick={() => { setAdminResult(null); setSelEmp(null); setResignDate(''); setReasonCat(''); setDetailedReason(''); setDeclaration(false); }}>New Request</Btn>
            </div>
          </Card>
        ) : renderFormCard()}
        {/* BUG_484: analytics widgets are admin-only — managers get no fake insights */}
        {isAdminView && (
          <div className="stack">
            {/* BUG_261: Approval flow — all pending until submission */}
            <Card title="Approval Flow">
              <Timeline items={[
                { t: 'Submitted by employee', s: 'Pending submission', state: 'cur' },
                { t: 'Reporting Manager', s: 'Pending submission' },
                { t: 'HR Review', s: 'Pending submission' },
                { t: 'Recruitment backfill', s: 'Raised on HR approval' },
                { t: 'Exit Clearance & F&F', s: 'IT, Admin, Finance, Payroll' },
              ]} />
            </Card>
            {/* BUG_257-260: Real exit insights from API data */}
            <Card title="Exit insights" sub={`Last 6 months · ${exitInsights.total} resignation${exitInsights.total !== 1 ? 's' : ''}${exitInsights.responseCount > 0 ? ` · ${exitInsights.responseCount} survey response${exitInsights.responseCount !== 1 ? 's' : ''}` : ''}`}>
              {exitInsights.topReasons.length > 0 ? (
                <>
                  <div className="muted xs strong" style={{ marginBottom: 8 }}>TOP REASONS</div>
                  {exitInsights.topReasons.map(([l, v]) => (
                    <div key={l} className="hbar"><span>{l}</span><div className="bar"><i style={{ width: `${v / exitInsights.maxReason * 100}%` }} /></div><b>{v}</b></div>
                  ))}
                </>
              ) : <div className="muted xs" style={{ padding: 12 }}>No resignation data yet.</div>}
            </Card>
            {exitInsights.rejoinData.length > 0 && (
              <Card title="Would rejoin?">
                <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                  {exitInsights.rejoinData.map(([l, v, col]) => (
                    <div key={l} style={{ textAlign: 'center' }}>
                      <div style={{ width: 50, height: 50, borderRadius: '50%', background: col, opacity: 0.2, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 4px' }}>
                        <b style={{ color: col }}>{v}</b>
                      </div>
                      <span className="xs muted">{l}</span>
                    </div>
                  ))}
                </div>
              </Card>
            )}
            <Card title="Resignations by month">
              {exitInsights.total > 0 ? (
                <>
                  <div className="vbars" style={{ marginBottom: 8 }}>
                    {exitInsights.months.map(([m, v]) => (
                      <div key={m} className="vbar">
                        <b className="xs">{v}</b>
                        <i style={{ height: `${v / exitInsights.maxMonth * 80}%` }} />
                        <span>{m}</span>
                      </div>
                    ))}
                  </div>
                  <div className="row jb">
                    <span className="muted xs">Avg. satisfaction</span>
                    <b>{exitInsights.avgSat} / 5</b>
                  </div>
                </>
              ) : <div className="muted xs" style={{ padding: 12 }}>No data available.</div>}
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
