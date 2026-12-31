'use client';
import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Badge, Btn, PageHeader, Card, Field, Input, Textarea, Grid,
  Section, Timeline, Modal, Status, SearchBox, toast, getAuthHeaders, apiUrl,
  useEmployeeMasters,
} from '@/components/emp-ui';
import '../emp-styles.css';
// HRMS_BUG_564 — clean termination types from the exit-reason master (Involuntary list)
import { splitExitReasons, TERMINATION_TYPES } from '@/lib/exit-reasons';
// termination: remove Last Working Day field + revoke flow — shared revocable rule, HR/admin
// audience and the signed-in user (requester check) for the per-row Revoke button
import { canRevokeTermination } from '@/lib/termination-revoke';
import { canEditEmployeeRecords } from '@/lib/roleAccess';
import { useAuthStore } from '@/store/authStore';

/* ── BUG_487 — approval chain visibility types ── */
interface TermApprovalEntry {
  action?: string;
  userId?: string;
  at?: string;
  reason?: string;
  comments?: string | null;
  tier?: number;
  effective?: boolean;
  /* termination revoke flow — { action:'revoked', by, byName, at, reason } */
  by?: string;
  byName?: string | null;
}
interface TermTier {
  approverType?: string;
  approverUserId?: string;
  approverName?: string;
}
/* BUG_542 — clearance step with the configured owner / due date (same shape as the tracker) */
interface ChecklistItem {
  item: string;
  done: boolean;
  owner?: string | null;
  when?: string | null;
  dueDate?: string | null;
  completedAt?: string | null;
  completedBy?: string | null;
}
interface TerminationRow {
  id: string;
  requestNo?: string | null;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  department?: string;
  designation?: string;
  terminationType?: string | null;
  terminationDate?: string | null;
  lastWorkingDate?: string | null;
  status: string;
  /* termination revoke flow — the requester (creator) of the row; may revoke while revocable */
  submittedById?: string | null;
  rejectionReason?: string | null;
  settlementStatus?: string | null;
  clearanceStatus?: string | null;
  attachmentName?: string | null;
  approvalHistory?: TermApprovalEntry[] | null;
  approvalTiers?: TermTier[] | null;
  exitChecklist?: ChecklistItem[] | null;
  /* HRMS_BUG_298 — the employee's revocation request awaiting HR approval */
  revokeRequest?: { status?: string; reason?: string; requestedAt?: string } | null;
}

/* BUG_314 — eligible employees for termination (server-filtered).
   HRMS_BUG_577 — the row carries the employee snapshot the form shows. */
interface EligibleEmployee {
  id: string;
  employeeId: string;
  name: string;
  status: string;
  employeeStatus?: string | null;
  department: string;
  designation: string;
  branch?: string | null;
  reportingManager?: string | null;
  dateOfJoining?: string | null;
  tenure?: string | null;
  pendingRequests?: number | null;
  assetCount?: number | null;
}

/** HRMS_BUG_577 — Active / Probation / Notice label for the snapshot. */
function snapshotStatusLabel(e: EligibleEmployee | null): string {
  if (!e) return '—';
  const es = String(e.employeeStatus || '').toLowerCase();
  if (es === 'probation') return 'Probation';
  return 'Active';
}

function fmtDoj(d: unknown): string {
  if (!d) return '—';
  const dt = new Date(String(d));
  return isNaN(dt.getTime()) ? '—' : dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function asEntries(raw: unknown): TermApprovalEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((e): e is TermApprovalEntry => Boolean(e) && typeof e === 'object');
}
function asTiers(raw: unknown): TermTier[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((e): e is TermTier => Boolean(e) && typeof e === 'object');
}
function asChecklist(raw: unknown): ChecklistItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is ChecklistItem => Boolean(e) && typeof e === 'object' && typeof (e as ChecklistItem).item === 'string')
    .map((e) => {
      const step: ChecklistItem = { item: e.item, done: Boolean(e.done) };
      for (const key of ['owner', 'when', 'dueDate', 'completedAt', 'completedBy'] as const) {
        const v = (e as unknown as Record<string, unknown>)[key];
        if (typeof v === 'string' && v) step[key] = v;
      }
      return step;
    });
}

function fmtDay(d: string | Date | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function fmtDateTime(d: string | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Badge tone for a raw termination status (pending → amber, decided → green / red, revoked → gray). */
function statusTone(s: string | null | undefined): 'green' | 'amber' | 'red' | 'gray' {
  const v = String(s || '').toLowerCase();
  if (v === 'pending') return 'amber';
  if (v === 'rejected') return 'red';
  if (v === 'approved' || v === 'processing' || v === 'completed') return 'green';
  return 'gray'; // revoked / unknown — closed, neutral
}

/** termination revoke flow — the latest 'revoked' history entry of a row (who / when / why). */
function revokedEntryOf(row: TerminationRow): TermApprovalEntry | undefined {
  return [...asEntries(row.approvalHistory)].reverse().find((h) => h.action === 'revoked');
}

/** BUG_487 — build the read-only approval chain steps for a termination row. */
function chainTimelineItems(row: TerminationRow): Array<{ t: string; s: string; state?: string }> {
  const history = asEntries(row.approvalHistory);
  const tiers = asTiers(row.approvalTiers);
  const items: Array<{ t: string; s: string; state?: string }> = [];
  const submitted = history.find((h) => h.action === 'submitted');
  items.push({ t: 'Submitted', s: `by ${submitted?.userId || 'admin'} · ${fmtDateTime(submitted?.at)}`, state: 'done' });

  if (tiers.length > 0) {
    const tierApprovals = history.filter((h) => h.action === 'approved' && typeof h.tier === 'number');
    const rejected = row.status === 'rejected' || row.status === 'revoked';
    for (let i = 0; i < tiers.length; i++) {
      const tier = tiers[i];
      const label = tier?.approverName || tier?.approverType || `Tier ${i + 1}`;
      // BUG_487 — the API records the zero-based tier index (gate.tierIndex);
      // accept the legacy one-based form as well so the chain never stalls.
      const done = tierApprovals.find((h) => h.tier === i || h.tier === i + 1);
      if (done) {
        items.push({
          t: `${label} — Approved`,
          // BUG_487 — approver comments are shown with every recorded decision
          s: `by ${done.userId || '—'} · ${fmtDateTime(done.at)}${done.effective ? ' · effective (termination date reached)' : ''}${done.comments ? ` · ${done.comments}` : ''}`,
          state: 'done',
        });
      } else if (rejected) {
        items.push({ t: label, s: 'Not reached' });
      } else if (tierApprovals.length === i) {
        items.push({ t: label, s: 'Awaiting decision', state: 'cur' });
      } else {
        items.push({ t: label, s: 'Pending' });
      }
    }
  } else {
    // Legacy rows (created before tiers were persisted) — list recorded decisions.
    for (const h of history) {
      if (h.action === 'submitted') continue;
      const label = h.action === 'rejected' ? 'Rejected' : `Approved${typeof h.tier === 'number' ? ` (level ${h.tier})` : ''}`;
      items.push({ t: label, s: `by ${h.userId || '—'} · ${fmtDateTime(h.at)}${h.reason ? ` · ${h.reason}` : ''}`, state: 'done' });
    }
    if (!items.some((it) => it.t !== 'Submitted' && it.state === 'done')) {
      items.push({ t: 'Approval decision', s: 'Awaiting decision', state: 'cur' });
    }
  }

  if (row.status === 'rejected') {
    const decided = history.find((h) => h.action === 'rejected');
    items.push({ t: 'Termination rejected', s: `${fmtDateTime(decided?.at)}${row.rejectionReason ? ` · ${row.rejectionReason}` : ''}`, state: 'done' });
  }
  // termination revoke flow — the request was withdrawn before it took effect
  if (row.status === 'revoked') {
    const revoked = revokedEntryOf(row);
    items.push({
      t: 'Termination revoked',
      s: `by ${revoked?.byName || revoked?.by || revoked?.userId || '—'} · ${fmtDateTime(revoked?.at)}${revoked?.reason ? ` · ${revoked.reason}` : ''}`,
      state: 'done',
    });
  }
  if (row.status === 'approved' || row.status === 'completed') {
    const decided = history.filter((h) => h.action === 'approved').pop();
    items.push({ t: 'Final approval recorded', s: `by ${decided?.userId || '—'} · ${fmtDateTime(decided?.at)} · exit clearance checklist generated`, state: 'done' });
  }
  return items;
}

export default function TerminationPage() {
  const router = useRouter();
  const [items, setItems] = useState<TerminationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [chainRow, setChainRow] = useState<TerminationRow | null>(null);
  const [busyItem, setBusyItem] = useState('');
  // BUG_314 — the Select Employee list comes from the termination API's
  // eligible-employees mode (active + joined + no open separation), NOT the
  // raw employee directory (which mixes pending joiners, separated staff and
  // test rows into the dropdown).
  const [eligible, setEligible] = useState<EligibleEmployee[]>([]);
  const [empSearch, setEmpSearch] = useState('');
  // WP-D / HRMS_BUG_564 — the termination type AND reason category lists come
  // from the exit_reason master, filtered to the INVOLUNTARY side: Performance,
  // Misconduct, Redundancy / Restructuring, Absconding, Non-performance during
  // probation, Other (+ HR's own involuntary entries). Each entry once; no
  // 'Unknown'; the canonical list is the fallback while the master loads.
  const { items: exitReasonItems } = useEmployeeMasters('exit_reason');
  const exitLists = splitExitReasons(exitReasonItems);
  const TERM_TYPE_OPTIONS = exitLists.termination.length ? exitLists.termination : [...TERMINATION_TYPES];
  const TERM_REASON_OPTIONS = TERM_TYPE_OPTIONS;

  // Form state
  const [selEmpOpt, setSelEmpOpt] = useState('');
  // BUG_291 fix: required selects must start empty with a placeholder —
  // no prefilled default values.
  const [termType, setTermType] = useState('');
  const [termDate, setTermDate] = useState('');
  // termination: remove Last Working Day field + revoke flow — ONE date on the form; the API
  // stores it as both terminationDate and lastWorkingDate so lists / letters / the exit sweep
  // keep working. Revoke dialog state (optional reason) below.
  const [noticeServed, setNoticeServed] = useState(false);
  const [reasonCat, setReasonCat] = useState('');
  const [detailedReason, setDetailedReason] = useState('');
  const [finalSettlement, setFinalSettlement] = useState(true);
  // BUG_285 fix: track the uploaded evidence file.
  const [evidenceFile, setEvidenceFile] = useState<{ name: string; size: number } | null>(null);
  // BUG_293 fix: track compliance checklist completion so Submit stays
  // disabled until all four items are confirmed.
  const [checks, setChecks] = useState<boolean[]>([false, false, false, false]);
  const allChecks = checks.every(Boolean);
  // termination revoke flow — dialog state + the signed-in user (requester / HR-admin rule)
  const authUser = useAuthStore((s) => s.user);
  const [revokeRow, setRevokeRow] = useState<TerminationRow | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [revoking, setRevoking] = useState(false);
  // HRMS_BUG_298 — HR decision on the employee's revocation request
  const [revokeReqRow, setRevokeReqRow] = useState<TerminationRow | null>(null);
  const [revokeReqMode, setRevokeReqMode] = useState<'approve' | 'reject'>('approve');
  const [revokeReqReason, setRevokeReqReason] = useState('');
  const [revokeReqBusy, setRevokeReqBusy] = useState(false);
  const [showAllItems, setShowAllItems] = useState(false);

  // BUG_285 fix: validate evidence uploads — PDF/JPG/PNG only, ≤ 5 MB.
  const onEvidenceChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e?.target?.files?.[0];
    if (!f) { setEvidenceFile(null); return; }
    const okType = /pdf|jpe?g|png/i.test(f.type || '') || /\.(pdf|jpe?g|png)$/i.test(f.name || '');
    if (!okType) { toast('Only PDF, JPG or PNG files are allowed', 'red'); e.target.value = ''; setEvidenceFile(null); return; }
    if (f.size > 5 * 1024 * 1024) { toast('File exceeds the 5 MB limit', 'red'); e.target.value = ''; setEvidenceFile(null); return; }
    setEvidenceFile({ name: f.name, size: f.size });
  };

  // BUG_292 fix: human-friendly date + capitalised status for the recent list.
  const fmtDate = (d: string | Date | null | undefined) => {
    if (!d) return '';
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return String(d);
    return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };
  const capStatus = (s: string | null | undefined) => {
    const str = String(s || 'Pending');
    return str.charAt(0).toUpperCase() + str.slice(1);
  };

  const loadItems = () => {
    fetch(apiUrl('/api/employees/termination?limit=50'), { headers: getAuthHeaders() })
      .then((r) => r.json())
      .then((d) => {
        const list = (d.terminations || d.data || d.items || []) as Array<Record<string, unknown>>;
        setItems(list.map((r) => ({
          ...(r as unknown as TerminationRow),
          id: String(r.id || ''),
          requestNo: (r.requestNo as string | null) || null,
          employeeId: String(r.employeeId || ''),
          status: String(r.status || 'pending'),
          approvalHistory: asEntries(r.approvalHistory),
          approvalTiers: asTiers(r.approvalTiers),
          exitChecklist: asChecklist(r.exitChecklist),
        })));
        setLoading(false);
      })
      .catch(() => setLoading(false));
  };

  /* BUG_314 — eligible Select Employee options (searchable by name / ID) */
  const loadEligible = () => {
    fetch(apiUrl('/api/employees/termination?selectEmployees=1'), { headers: getAuthHeaders() })
      .then((r) => r.json())
      .then((d) => setEligible((d.employees || []) as EligibleEmployee[]))
      .catch(() => setEligible([]));
  };

  useEffect(() => {
    loadItems();
    loadEligible();
  }, []);

  const empOptions = eligible
    .map((e) => `${e.name} · ${e.employeeId}`)
    .filter((label) => {
      if (!empSearch.trim()) return true;
      const q = empSearch.toLowerCase();
      return label.toLowerCase().includes(q);
    });

  /* BUG_487 / BUG_542 — mark an exit clearance step done (owners, HR/admin and
     the reporting manager may toggle; the API enforces the rule and updates
     the clearance status). */
  const toggleTermChecklist = async (row: TerminationRow, item: string, done: boolean) => {
    setBusyItem(`${row.id}:${item}`);
    try {
      const res = await fetch(apiUrl(`/api/employees/termination/${row.id}`), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'checklist', item, done }),
      });
      const data = await res.json();
      if (data.error) {
        toast(String(data.error), 'red');
      } else if (Array.isArray(data.exitChecklist)) {
        const updated = asChecklist(data.exitChecklist);
        setItems((prev) => prev.map((r) => (r.id === row.id ? { ...r, exitChecklist: updated, clearanceStatus: String(data.clearanceStatus || r.clearanceStatus || '') } : r)));
        setChainRow((prev) => (prev && prev.id === row.id ? { ...prev, exitChecklist: updated, clearanceStatus: String(data.clearanceStatus || prev.clearanceStatus || '') } : prev));
      }
    } catch {
      toast('Action failed', 'red');
    }
    setBusyItem('');
  };

  const selEmp = eligible.find((e) => `${e.name} · ${e.employeeId}` === selEmpOpt) || null;

  const submit = async () => {
    if (!selEmp) { toast('Please select an employee', 'red'); return; }
    if (!termType) { toast('Please select termination type', 'red'); return; }
    if (!termDate) { toast('Please enter termination date', 'red'); return; }
    if (!reasonCat) { toast('Please select reason category', 'red'); return; }
    if (!detailedReason.trim()) { toast('Please enter detailed reason', 'red'); return; }
    if (!allChecks) { toast('Please complete the compliance checklist', 'red'); return; }
    setSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/employees/termination'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: selEmp.id,
          terminationType: termType,
          terminationDate: termDate,
          // termination: remove Last Working Day field + revoke flow — no separate LWD on the
          // form; the termination date IS the last working day (the API defaults it too)
          lastWorkingDate: termDate,
          noticePeriodServed: noticeServed,
          reasonCategory: reasonCat,
          detailedReason: detailedReason,
          assetsToReturn: 'Laptop, ID card, Access card',
          finalSettlementRequired: finalSettlement,
          evidenceFileName: evidenceFile?.name || undefined,
        }),
      });
      const data = await res.json();
      if (data.error) {
        toast(data.error, 'red');
      } else {
        toast('Termination submitted for approval');
        // Reset form
        setSelEmpOpt('');
        setTermType('');
        setTermDate('');
        setReasonCat('');
        setDetailedReason('');
        setChecks([false, false, false, false]);
        setEvidenceFile(null);
        // Reload list + the eligible-employee dropdown (the chosen employee now
        // has an open separation and must drop out — BUG_314)
        loadItems();
        loadEligible();
      }
    } catch (e) {
      toast('Failed to submit: ' + (e instanceof Error ? e.message : 'error'), 'red');
    }
    setSubmitting(false);
  };

  /* ── termination revoke flow ──
     Revoke is offered on a row while it is still revocable (pending at any level, or
     approved / processing with a future termination date — the same rule as the API,
     @/lib/termination-revoke) AND the signed-in user may revoke: HR / admin roles or the
     requester who raised it. The server re-checks both and additionally allows the
     employee's reporting manager. */
  const mayRevokeRow = (row: TerminationRow): boolean => {
    if (!canRevokeTermination(row)) return false;
    if (canEditEmployeeRecords(authUser?.role)) return true;
    return Boolean(row.submittedById && authUser?.id && String(row.submittedById) === String(authUser.id));
  };

  /* BUG_614 — Revoke / Reinstate: a COMPLETED termination (already effective —
     the employee was set to terminated and the portal access removed) can be
     revoked by HR / admin (or via the employee's approved revocation request —
     the same Approve revocation button above). The employee goes back to Active
     with the SAME employee ID; the server performs and logs the reinstatement. */
  const mayReinstateRow = (row: TerminationRow): boolean =>
    String(row.status || '').toLowerCase() === 'completed'
    && canEditEmployeeRecords(authUser?.role)
    && row.revokeRequest?.status !== 'pending';

  const openRevoke = (row: TerminationRow) => { setRevokeReason(''); setRevokeRow(row); };

  /* HRMS_BUG_298 — the employee asked HR to revoke this termination (own record,
     still revocable). HR approves → the termination is revoked; HR rejects → the
     employee is told why. Both go through PATCH /api/employees/termination/[id]. */
  const openRevokeRequest = (row: TerminationRow, mode: 'approve' | 'reject') => {
    setRevokeReqMode(mode); setRevokeReqReason(''); setRevokeReqRow(row);
  };
  const decideRevokeRequest = async () => {
    const row = revokeReqRow;
    if (!row) return;
    if (revokeReqMode === 'reject' && !revokeReqReason.trim()) { toast('State why the revocation request is rejected', 'red'); return; }
    setRevokeReqBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/termination/${row.id}`), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: revokeReqMode === 'approve' ? 'approve_revocation' : 'reject_revocation', reason: revokeReqReason.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        toast(String(data.error || 'Could not decide the revocation request'), 'red');
      } else {
        toast(revokeReqMode === 'approve' ? 'Revocation approved — termination revoked' : 'Revocation request rejected');
        setRevokeReqRow(null);
        setRevokeReqReason('');
        setChainRow((prev) => (prev && prev.id === row.id ? { ...prev, status: revokeReqMode === 'approve' ? 'revoked' : prev.status } : prev));
        loadItems();
      }
    } catch {
      toast('Could not decide the revocation request', 'red');
    }
    setRevokeReqBusy(false);
  };

  const doRevoke = async () => {
    const row = revokeRow;
    if (!row) return;
    setRevoking(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/termination/${row.id}`), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'revoke', reason: revokeReason.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        toast(String(data.error || 'Failed to revoke the termination'), 'red');
      } else {
        // BUG_614 — a completed termination reinstates the employee on revoke
        toast(data.reinstated ? 'Termination revoked — employee reinstated (status Active, portal access restored)' : 'Termination revoked');
        setRevokeRow(null);
        setRevokeReason('');
        setChainRow((prev) => (prev && prev.id === row.id ? { ...prev, status: 'revoked' } : prev));
        // the row leaves the pending queues and now shows as Revoked in the history list
        loadItems();
      }
    } catch {
      toast('Failed to revoke the termination', 'red');
    }
    setRevoking(false);
  };

  return (
    <div className="content-in">
      <PageHeader icon="userX" title="Termination"
        sub="Initiate involuntary separation with compliance checks and exit clearance"
        actions={<Btn icon="list" onClick={() => router.push('/employees/termination')}>Separation Records</Btn>} />
      <div className="warn">
        <Icon name="alert" size={16} />Termination is irreversible once approved. Ensure documented warnings and HR review are complete.
      </div>
      <div className="cols-2-1">
        <Card>
          <Section title="Employee"><Grid cols={3}>
            <Field label="Select Employee" req span={2}>
              {/* BUG_314 — searchable by name / ID over the eligible list */}
              <div className="stack g8">
                <SearchBox placeholder="Search by name or employee ID…" w={220} value={empSearch} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEmpSearch(e.target.value)} />
                <div className="sel">
                  <select className="inp" value={selEmpOpt} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setSelEmpOpt(e.target.value)}>
                    <option value="" disabled>Select employee</option>
                    {empOptions.map((o: string) => <option key={o} value={o}>{o}</option>)}
                  </select>
                  <Icon name="down" size={14} />
                </div>
                {selEmp && <span className="muted xs">{selEmp.department} · {selEmp.designation}</span>}
              </div>
            </Field>
            <Field label="Current Status"><Input value={snapshotStatusLabel(selEmp)} readOnly className="inp ro" /></Field>
          </Grid>
          {/* HRMS_BUG_577 — employee snapshot behind the selection: name, ID, department,
              designation, reporting manager, branch, DOJ, tenure, current status,
              pending requests and company assets on record. */}
          {selEmp && (
            <Grid cols={4} gap={12}>
              {[
                ['Name', selEmp.name],
                ['Employee ID', selEmp.employeeId || '—'],
                ['Department', selEmp.department],
                ['Designation', selEmp.designation],
                ['Reporting manager', selEmp.reportingManager || '—'],
                ['Branch', selEmp.branch || '—'],
                ['Date of joining', fmtDoj(selEmp.dateOfJoining)],
                ['Tenure', selEmp.tenure || '—'],
                ['Current status', snapshotStatusLabel(selEmp)],
                ['Pending requests', `${Number(selEmp.pendingRequests || 0)} in flight`],
                ['Assets assigned', `${Number(selEmp.assetCount || 0)} on record`],
              ].map(([k, v]) => (
                <Field key={k} label={k}><Input value={String(v)} readOnly className="inp ro" /></Field>
              ))}
            </Grid>
          )}
          </Section>
          <Section title="Termination Details"><Grid cols={3}>
            <Field label="Termination Type" req>
              <div className="sel">
                <select className="inp" value={termType} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setTermType(e.target.value)}>
                  <option value="" disabled>Select type…</option>
                  {TERM_TYPE_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            <Field label="Termination Date" req hint="Employment ends on this date; it is also recorded as the last working day"><Input type="date" value={termDate} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTermDate(e.target.value)} /></Field>
            <Field label="Notice Period Served">
              <div className="sel">
                <select className="inp" value={noticeServed ? 'Yes' : 'No'} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setNoticeServed(e.target.value === 'Yes')}>
                  <option>No</option><option>Yes</option>
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            <Field label="Reason Category" req>
              <div className="sel">
                <select className="inp" value={reasonCat} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setReasonCat(e.target.value)}>
                  <option value="" disabled>Select category…</option>
                  {TERM_REASON_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            <Field label="Final Settlement Required">
              <div className="sel">
                <select className="inp" value={finalSettlement ? 'Yes' : 'No'} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setFinalSettlement(e.target.value === 'Yes')}>
                  <option>Yes</option><option>No</option>
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            <Field label="Detailed Reason" req span={3}><Textarea rows={4} value={detailedReason} onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setDetailedReason(e.target.value)} placeholder="Describe the grounds for termination" /></Field>
          </Grid></Section>
          <Section title="Compliance Checklist"><div className="stack g10">
            {[
              'Written warning(s) issued and acknowledged',
              'Performance Improvement Plan (PIP) documented',
              'Disciplinary hearing conducted',
              'Legal / HR head review completed',
            ].map((label, i) => (
              // BUG_293 fix: controlled checkbox so Submit can be gated on
              // every item being confirmed.
              <span
                key={i}
                className="chk"
                onClick={() => setChecks(checks.map((c, j) => (j === i ? !c : c)))}
              >
                <span className={`cbx ${checks[i] ? 'on' : ''}`}>{checks[i] && <Icon name="check" size={11} stroke={3} />}</span>
                {label}
              </span>
            ))}
          </div></Section>
          <Section title="Evidence">
            {/* BUG_285 fix: real file input with type + size validation. */}
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              onChange={onEvidenceChange}
              style={{ fontSize: 13 }}
            />
            {evidenceFile && (
              <div className="row g8" style={{ marginTop: 8, alignItems: 'center' }}>
                <Icon name="file" size={14} />
                <b style={{ fontSize: 12.5 }}>{evidenceFile.name}</b>
                <span className="muted xs">· {(evidenceFile.size / 1024).toFixed(0)} KB</span>
              </div>
            )}
            <div className="muted xs" style={{ marginTop: 6 }}>PDF, JPG, PNG up to 5 MB</div>
          </Section>
          <div className="ffoot">
            {/* BUG_286 fix: copy now references the configured approver. */}
            <span className="muted xs">Submits to the configured approver for approval · termination is irreversible once approved</span>
            <div className="row g8">
              <Btn>Cancel</Btn>
              <Btn variant="primary" icon="check" disabled={submitting || !selEmp || !termType || !termDate || !reasonCat || !allChecks} onClick={submit}>{submitting ? 'Submitting...' : 'Submit'}</Btn>
            </div>
          </div>
        </Card>
        <div className="stack">
          <Card title="Exit Clearance" sub="Auto-assigned on approval">
            {[
              ['IT', 'Laptop, email & access revocation'],
              ['Admin', 'ID card, access card, locker'],
              ['Finance', 'Advances, reimbursements'],
              ['Reporting Manager', 'Knowledge transfer'],
              ['HR', 'Exit interview, documents'],
            ].map(([d, s]) => (
              <div key={d} className="ev">
                <span className="ic-sq"><Icon name="shield" size={14} /></span>
                <div><b>{d}</b><span>{s}</span></div>
              </div>
            ))}
          </Card>
          <Card title="Recent Terminations" pad={false}
            /* termination revoke flow — every request row carries its Revoke button; the list
               collapses to the latest 5 unless the user expands it */
            actions={items.length > 5 ? <Btn small variant="ghost" onClick={() => setShowAllItems((v) => !v)}>{showAllItems ? 'Show latest 5' : `Show all (${items.length})`}</Btn> : undefined}
          >
            {loading ? (
              <div className="p4 center muted" style={{ padding: '20px', textAlign: 'center' }}>Loading…</div>
            ) : items.length === 0 ? (
              <div className="p4 center muted" style={{ padding: '20px', textAlign: 'center' }}>No termination records.</div>
            ) : (
              <div style={showAllItems ? { maxHeight: 420, overflowY: 'auto' } : undefined}>
              {(showAllItems ? items : items.slice(0, 5)).map((it) => (
                <div key={it.id} className="ev">
                  <span className="ic-sq"><Icon name="userX" size={14} /></span>
                  <div>
                    <b>{it.employeeName || 'Unknown'}</b>
                    {/* BUG_310 — the readable TERM-nnn reference, never the raw id */}
                    <span>{it.requestNo || it.id} · {it.terminationType || 'Termination'} · {fmtDate(it.lastWorkingDate || it.terminationDate)}</span>
                  </div>
                  {/* termination revoke flow — grey ghost button while the row is still revocable
                      and the signed-in user is the requester / HR-admin (server re-checks) */}
                  <div className="row g8" style={{ alignItems: 'center' }}>
                    <Badge tone={statusTone(it.status)}>{capStatus(it.status)}</Badge>
                    {/* HRMS_BUG_298 — the employee asked for revocation; HR decides */}
                    {it.revokeRequest?.status === 'pending' && (
                      <>
                        <Badge tone="amber" title={it.revokeRequest.reason || 'Revocation requested by the employee'}>Revocation requested</Badge>
                        {canEditEmployeeRecords(authUser?.role) && it.status !== 'revoked' && (
                          <>
                            <Btn small variant="ghost" icon="check" title={it.revokeRequest.reason || 'Approve the employee request'} aria-label={`Approve revocation request ${it.requestNo || it.id}`} style={{ color: '#1b7f4b' }} onClick={() => openRevokeRequest(it, 'approve')}>Approve revocation</Btn>
                            <Btn small variant="ghost" icon="x" aria-label={`Reject revocation request ${it.requestNo || it.id}`} onClick={() => openRevokeRequest(it, 'reject')}>Reject request</Btn>
                          </>
                        )}
                      </>
                    )}
                    {/* direct Revoke stays available unless the employee's own request is waiting for a decision */}
                    {mayRevokeRow(it) && it.revokeRequest?.status !== 'pending' && (
                      <Btn small variant="ghost" icon="x" title="Revoke this termination request" aria-label={`Revoke termination ${it.requestNo || it.id}`} style={{ color: '#b91c1c' }} onClick={() => openRevoke(it)}>Revoke</Btn>
                    )}
                    {/* BUG_614 — completed (already effective) termination: HR / admin reinstates the employee */}
                    {mayReinstateRow(it) && (
                      <Btn small variant="ghost" icon="check" title="Revoke this effective termination and reinstate the employee (status Active, same employee ID)" aria-label={`Reinstate employee after termination ${it.requestNo || it.id}`} style={{ color: '#1b7f4b' }} onClick={() => openRevoke(it)}>Reinstate</Btn>
                    )}
                    <Btn small variant="ghost" icon="list" onClick={() => setChainRow(it)}>Chain</Btn>
                  </div>
                </div>
              ))}
              </div>
            )}
          </Card>
        </div>
      </div>

      {/* ── BUG_487 — read-only approval chain panel ──
          Decisions themselves stay in My Approvals; this modal only shows the
          configured tier chain, who decided, when and with which comments. */}
      <Modal
        open={Boolean(chainRow)}
        onClose={() => setChainRow(null)}
        title="Approval Chain"
        sub={chainRow ? `${chainRow.requestNo || chainRow.id} · ${chainRow.employeeName || 'Unknown'} · ${chainRow.employeeCode || ''}` : ''}
        w={620}
        footer={
          <div className="row g8">
            {/* termination revoke flow — same rule as the list button; opens the reason dialog */}
            {chainRow && mayRevokeRow(chainRow) && (
              <Btn icon="x" style={{ color: '#b91c1c' }} onClick={() => { if (chainRow) openRevoke(chainRow); }}>Revoke termination</Btn>
            )}
            {/* BUG_614 — reinstate an already-effective termination from the chain panel */}
            {chainRow && mayReinstateRow(chainRow) && (
              <Btn icon="check" style={{ color: '#1b7f4b' }} onClick={() => { if (chainRow) openRevoke(chainRow); }}>Reinstate employee</Btn>
            )}
            <Btn variant="primary" onClick={() => setChainRow(null)}>Close</Btn>
          </div>
        }
      >
        {chainRow && (
          <>
            <div className="row g8" style={{ marginBottom: 12, alignItems: 'center' }}>
              <span className="lbl" style={{ margin: 0 }}>Current status:</span>
              <Status s={capStatus(chainRow.status)} />
              {chainRow.settlementStatus && chainRow.settlementStatus !== 'not_required' && (
                <span className="muted xs">· Settlement: {chainRow.settlementStatus.replace(/_/g, ' ')}</span>
              )}
            </div>
            <Timeline items={chainTimelineItems(chainRow)} />
            {chainRow.status === 'rejected' && chainRow.rejectionReason && (
              <div className="warn" style={{ marginTop: 12 }}>
                <Icon name="alert" size={14} />Rejection reason: {chainRow.rejectionReason}
              </div>
            )}
            {chainRow.status === 'revoked' && (
              <div className="warn" style={{ marginTop: 12 }}>
                <Icon name="alert" size={14} />
                Termination revoked{revokedEntryOf(chainRow)?.reason ? ` — reason: ${revokedEntryOf(chainRow)?.reason}` : ''}. No exit clearance or account actions will run for this request.
              </div>
            )}
            {/* termination revoke flow — a revoked request has no live clearance steps to toggle */}
            {chainRow.status !== 'revoked' && (chainRow.exitChecklist || []).length > 0 && (
              <Section title="Exit Clearance & Handover" sub="Generated on final approval — click a status to mark the step done">
                {/* BUG_487 / BUG_542 — clearance status follows the steps */}
                <div className="row g8" style={{ marginBottom: 8, alignItems: 'center' }}>
                  <Badge tone={(chainRow.exitChecklist || []).every((c) => c.done) ? 'green' : 'amber'}>
                    {(chainRow.exitChecklist || []).every((c) => c.done)
                      ? 'Clearance complete'
                      : `${(chainRow.exitChecklist || []).filter((c) => c.done).length}/${(chainRow.exitChecklist || []).length} steps cleared`}
                  </Badge>
                  {chainRow.clearanceStatus ? (
                    <span className="muted xs">Status: {String(chainRow.clearanceStatus).replace('_', ' ')}</span>
                  ) : null}
                </div>
                <div className="stack g10">
                  {chainRow.exitChecklist!.map((c) => {
                    const busy = busyItem === `${chainRow.id}:${c.item}`;
                    const overdue = !c.done && c.dueDate && new Date(c.dueDate).getTime() < Date.now() - 86400000;
                    return (
                      <div key={c.item} className="row g8" style={{ alignItems: 'center', opacity: busy ? 0.5 : 1 }}>
                        <span className={`chk`}>
                          <span className={`cbx ${c.done ? 'on' : ''}`}>{c.done && <Icon name="check" size={11} stroke={3} />}</span>
                        </span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <b style={{ fontSize: 12.5 }}>{c.item}</b>
                          {c.owner ? <span className="muted xs"> · {c.owner}</span> : null}
                          <div className="muted xs">
                            {c.dueDate ? `Due ${fmtDay(c.dueDate)}` : 'No due date set'}
                            {c.done && c.completedAt ? ` · done ${fmtDateTime(c.completedAt)}` : overdue ? ' · overdue' : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`badge b-${c.done ? 'green' : overdue ? 'red' : 'gray'}`}
                          style={{ cursor: 'pointer', font: 'inherit', fontSize: 10.5 }}
                          disabled={busy}
                          aria-pressed={c.done}
                          title={c.done ? 'Click to reopen the step' : 'Click to mark the step done'}
                          onClick={() => { void toggleTermChecklist(chainRow, c.item, !c.done); }}
                        >
                          {c.done ? 'Done' : overdue ? 'Overdue' : 'Pending'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </Section>
            )}
            <div className="muted xs" style={{ marginTop: 10 }}>
              Approve / reject / settlement decisions are made in My Approvals by the configured approvers; the requester or HR can revoke a pending / not-yet-effective request here; clearance steps are updated by their owners.
            </div>
          </>
        )}
      </Modal>

      {/* ── termination revoke flow — confirm dialog with an optional reason ── */}
      <Modal
        open={Boolean(revokeRow)}
        onClose={() => { if (!revoking) { setRevokeRow(null); setRevokeReason(''); } }}
        title={revokeRow?.status === 'completed' ? 'Revoke / Reinstate termination' : 'Revoke termination'}
        sub={revokeRow ? `${revokeRow.requestNo || revokeRow.id} · ${revokeRow.employeeName || 'Unknown'} · ${fmtDate(revokeRow.terminationDate)}` : ''}
        w={520}
        footer={
          <div className="row g8">
            <Btn disabled={revoking} onClick={() => { setRevokeRow(null); setRevokeReason(''); }}>Cancel</Btn>
            <Btn icon="x" disabled={revoking} style={{ background: '#b91c1c', borderColor: '#b91c1c', color: '#fff' }} onClick={() => { void doRevoke(); }}>
              {revoking ? 'Revoking…' : revokeRow?.status === 'completed' ? 'Revoke & reinstate' : 'Revoke termination'}
            </Btn>
          </div>
        }
      >
        {revokeRow && (
          <div className="stack g10">
            {revokeRow.status === 'completed' ? (
              /* BUG_614 — the termination already took effect: the revoke REINSTATES the employee */
              <div className="warn">
                <Icon name="alert" size={14} />
                This termination has already taken effect. Revoking it REINSTATES the employee: status back to <b>Active</b>, same employee ID, portal access restored. The reinstatement is logged in the approval history and the employee is notified.
              </div>
            ) : (
              <div className="warn">
                <Icon name="alert" size={14} />
                This withdraws the termination request{revokeRow.status === 'pending' ? ' before any approval' : ' before its effective date'}. The record is kept as <b>Revoked</b>; the approvers and the employee are notified and no exit clearance or account actions will run.
              </div>
            )}
            <Field label="Reason (optional)" hint="Recorded in the approval history and shared with the approvers">
              <Textarea rows={3} value={revokeReason} onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setRevokeReason(e.target.value)} placeholder="Why is this termination being revoked?" />
            </Field>
          </div>
        )}
      </Modal>
      {/* ── HRMS_BUG_298 — HR decision on the employee's revocation request ── */}
      <Modal
        open={Boolean(revokeReqRow)}
        onClose={() => { if (!revokeReqBusy) { setRevokeReqRow(null); setRevokeReqReason(''); } }}
        title={revokeReqMode === 'approve' ? 'Approve revocation request' : 'Reject revocation request'}
        sub={revokeReqRow ? `${revokeReqRow.requestNo || revokeReqRow.id} · ${revokeReqRow.employeeName || 'Unknown'} · ${fmtDate(revokeReqRow.terminationDate)}` : ''}
        w={520}
        footer={
          <div className="row g8">
            <Btn disabled={revokeReqBusy} onClick={() => { setRevokeReqRow(null); setRevokeReqReason(''); }}>Cancel</Btn>
            <Btn icon={revokeReqMode === 'approve' ? 'check' : 'x'} disabled={revokeReqBusy} style={revokeReqMode === 'approve' ? { background: '#1b7f4b', borderColor: '#1b7f4b', color: '#fff' } : { background: '#b91c1c', borderColor: '#b91c1c', color: '#fff' }} onClick={() => { void decideRevokeRequest(); }}>
              {revokeReqBusy ? 'Saving…' : revokeReqMode === 'approve' ? 'Approve — revoke the termination' : 'Reject request'}
            </Btn>
          </div>
        }
      >
        {revokeReqRow && (
          <div className="stack g10">
            <div className="notice-calc">
              <div><span>Reason given by the employee: </span><b>{revokeReqRow.revokeRequest?.reason || '—'}</b></div>
              {revokeReqRow.revokeRequest?.requestedAt ? <div><span>Requested: </span><b>{fmtDate(revokeReqRow.revokeRequest.requestedAt)}</b></div> : null}
            </div>
            {revokeReqMode === 'approve' ? (
              <div className="warn"><Icon name="alert" size={14} />Approving revokes the termination: the record is kept as <b>Revoked</b>, the approvers and the employee are notified and no exit clearance or account actions will run.</div>
            ) : (
              <Field label="Reason for rejecting" req hint="Shared with the employee">
                <Textarea rows={3} value={revokeReqReason} onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setRevokeReqReason(e.target.value)} placeholder="Why is the revocation request rejected?" />
              </Field>
            )}
          </div>
        )}
      </Modal>
    </div>
 );
}
