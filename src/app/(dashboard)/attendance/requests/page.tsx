'use client';

/**
 * Unified Attendance Requests — Regularization | WFH | Hourly Permission | Gate Pass
 *  - Employees: apply (dynamic form per type), track status + approval timeline
 *  - Approvers: inbox with approve/reject at the current workflow level
 *  - Admins: all requests + gate-pass QR scan console
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FiPlus, FiRefreshCw, FiClock, FiGitBranch, FiZap, FiShield, FiCheckCircle,
  FiXCircle, FiEye, FiX, FiArrowRight, FiList, FiCalendar, FiAperture, FiCamera,
} from 'react-icons/fi';
import QrLightbox from '@/components/attendance/QrLightbox';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import ModuleTips from '@/components/ModuleTips';

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

type RequestType = 'REGULARIZATION' | 'WFH' | 'HOURLY_PERMISSION' | 'GATE_PASS' | 'HOLIDAY_WORK';

const TYPE_META: Record<RequestType, { label: string; icon: React.ReactNode; color: string }> = {
  REGULARIZATION: { label: 'Regularization', icon: <FiClock className="w-4 h-4" />, color: 'amber' },
  WFH: { label: 'Work From Home', icon: <FiGitBranch className="w-4 h-4" />, color: 'violet' },
  HOURLY_PERMISSION: { label: 'Hourly Permission', icon: <FiZap className="w-4 h-4" />, color: 'emerald' },
  GATE_PASS: { label: 'Gate Pass', icon: <FiShield className="w-4 h-4" />, color: 'cyan' },
  HOLIDAY_WORK: { label: 'Holiday / Weekend Work', icon: <FiCalendar className="w-4 h-4" />, color: 'rose' },
};

interface Approval {
  id: string; level: number; actorType: string; actorName?: string; actorUserId?: string | null;
  status: string; comments?: string | null; slaAt?: string | null; actedAt?: string | null;
  verifiedBy?: string | null; scanLog?: { outAt?: string; inAt?: string } | null;
}
interface AttRequest {
  id: string; requestType: RequestType; subtype?: string | null;
  startDate: string; endDate?: string | null; payload?: Record<string, unknown>;
  reason: string; status: string; currentLevel: number; systemActions?: string | null;
  qrToken?: string | null; createdAt: string;
  employee?: { id: string; firstName: string; lastName: string; employeeId: string; email: string };
  approvals?: Approval[];
}

/** A QrPass row linked to a request (GET /api/qr-pass?requestId=…). */
interface QrPassRow {
  id: string; purpose: string; subjectRef?: string | null; issuedTo?: string | null;
  requestId?: string | null; visitorName?: string | null; selfieRequired: boolean;
  maxUses: number; usedCount: number; expiresAt: string | null; revokedAt?: string | null;
  extensionStatus?: string | null; extensionReason?: string | null; extensionMinutes?: number | null;
  entrySelfieAt?: string | null;
  scans?: { id: string; scanRole: string; verdict: string; byName?: string | null; createdAt: string }[];
}

const STATUS_STYLES: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-700 border-amber-200',
  approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  rejected: 'bg-rose-50 text-rose-700 border-rose-200',
  cancelled: 'bg-slate-100 text-slate-500 border-slate-200',
  completed: 'bg-teal-50 text-teal-700 border-teal-200',
};
const STEP_STYLES: Record<string, { icon: React.ReactNode; cls: string }> = {
  pending: { icon: <FiClock className="w-3.5 h-3.5" />, cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  approved: { icon: <FiCheckCircle className="w-3.5 h-3.5" />, cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  auto_approved: { icon: <FiZap className="w-3.5 h-3.5" />, cls: 'bg-emerald-50 text-emerald-600 border-emerald-200' },
  auto_escalated: { icon: <FiArrowRight className="w-3.5 h-3.5" />, cls: 'bg-violet-50 text-violet-700 border-violet-200' },
  verified: { icon: <FiShield className="w-3.5 h-3.5" />, cls: 'bg-cyan-50 text-cyan-700 border-cyan-200' },
  skipped: { icon: <FiX className="w-3.5 h-3.5" />, cls: 'bg-slate-50 text-slate-400 border-slate-200' },
  rejected: { icon: <FiXCircle className="w-3.5 h-3.5" />, cls: 'bg-rose-50 text-rose-700 border-rose-200' },
};

function fmtD(v?: string | null) {
  if (!v) return '—';
  return new Date(v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
function fmtDT(v?: string | null) {
  if (!v) return '—';
  return new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function AttendanceRequestsPage() {
  const { user } = useAuthStore();
  const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin'].includes(user?.role || '');
  const [scope, setScope] = useState<'mine' | 'inbox' | 'all'>('mine');
  const [items, setItems] = useState<AttRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [detail, setDetail] = useState<AttRequest | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [comments, setComments] = useState('');
  const [scanToken, setScanToken] = useState('');
  const [scanType, setScanType] = useState<'out' | 'in'>('out');

  // ─── QR passes linked to requests (scenarios 1 & 2) ───
  const [qrPasses, setQrPasses] = useState<QrPassRow[]>([]);
  const [nowSec, setNowSec] = useState(Math.floor(Date.now() / 1000));
  useEffect(() => { const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000); return () => clearInterval(t); }, []);

  const fetchQrPasses = useCallback(async () => {
    try {
      const res = await fetch('/api/qr-pass', { headers: getAuthHeaders() });
      const data = await res.json();
      if (res.ok) setQrPasses(data.passes || []);
    } catch { /* non-fatal */ }
  }, []);
  useEffect(() => { fetchQrPasses(); }, [fetchQrPasses, scope, items]);

  const passesByRequest = useMemo(() => {
    const map: Record<string, QrPassRow[]> = {};
    for (const p of qrPasses) {
      if (p.requestId) (map[p.requestId] ||= []).push(p);
    }
    return map;
  }, [qrPasses]);

  const fetchItems = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/attendance/requests?scope=${scope}`, { headers: getAuthHeaders() });
      const data = await res.json();
      if (res.ok) setItems(data.requests || []);
      else toast.error(data.error || 'Failed to load requests');
    } catch { toast.error('Failed to load requests'); }
    finally { setLoading(false); }
  }, [scope]);

  useEffect(() => { fetchItems(); }, [fetchItems]);

  const act = async (id: string, action: 'approve' | 'reject' | 'cancel') => {
    setActionBusy(true);
    try {
      const res = await fetch(`/api/attendance/requests/${id}`, {
        method: 'PATCH', headers: getAuthHeaders(),
        body: JSON.stringify({ action, comments }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success(data.message || 'Done');
        setDetail(null); setComments('');
        fetchItems();
      } else toast.error(data.error || 'Action failed');
    } catch { toast.error('Action failed'); }
    finally { setActionBusy(false); }
  };

  const gateScan = async () => {
    if (!scanToken.trim()) return toast.error('Enter the QR token from the pass');
    setActionBusy(true);
    try {
      const res = await fetch('/api/attendance/requests/gate-scan', {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ token: scanToken.trim(), scanType }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success(data.message || 'Scan logged');
        setScanToken('');
        fetchItems();
      } else toast.error(data.error || 'Scan failed');
    } catch { toast.error('Scan failed'); }
    finally { setActionBusy(false); }
  };

  const isSecurityDesk = isAdmin || ['security', 'it_admin'].includes(user?.role || '');

  return (
    <div className="space-y-5">
      <ModuleTips moduleKey="attendance_requests" />

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-teal-50"><FiList className="w-5 h-5 text-teal-600" /></div>
          <div>
            <h1 className="text-xl font-bold text-thb-text-primary">Attendance Requests & Approvals</h1>
            <p className="text-sm text-thb-text-secondary">Regularization · WFH · Hourly Permission · Gate Pass — multi-level workflow</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={fetchItems} className="p-2.5 rounded-xl border border-thb-border bg-white hover:bg-slate-50"><FiRefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /></button>
          <button onClick={() => setShowForm(true)} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-teal-600 text-white text-sm font-semibold hover:bg-teal-700 shadow-sm">
            <FiPlus className="w-4 h-4" /> New Request
          </button>
        </div>
      </div>

      {/* Scope tabs */}
      <div className="flex gap-1 p-1 bg-slate-100 rounded-xl w-fit">
        {([['mine', 'My Requests'], ['inbox', 'Approvals Inbox'], ...(isAdmin ? [['all', 'All Requests'] as const] : [])] as [string, string][]).map(([key, label]) => (
          <button key={key} onClick={() => setScope(key as 'mine' | 'inbox' | 'all')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${scope === key ? 'bg-white text-teal-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
            {label}
          </button>
        ))}
      </div>

      {/* Gate scan console */}
      {isSecurityDesk && (
        <div className="p-4 rounded-xl border border-cyan-200 bg-cyan-50/50">
          <h3 className="flex items-center gap-2 text-sm font-bold text-cyan-800 mb-2"><FiShield className="w-4 h-4" /> Security Turnstile — Gate Pass QR Scan</h3>
          <div className="flex flex-wrap items-center gap-2">
            <input value={scanToken} onChange={e => setScanToken(e.target.value)} placeholder="GP-XXXX-YYYY"
              className="px-3 py-2 border border-cyan-200 rounded-lg text-sm font-mono w-56 focus:outline-none focus:ring-2 focus:ring-cyan-400/30" />
            <select value={scanType} onChange={e => setScanType(e.target.value as 'out' | 'in')}
              className="px-3 py-2 border border-cyan-200 rounded-lg text-sm bg-white">
              <option value="out">Log EXIT (out)</option>
              <option value="in">Log ENTRY (in)</option>
            </select>
            <button onClick={gateScan} disabled={actionBusy}
              className="px-4 py-2 rounded-lg bg-cyan-600 text-white text-sm font-semibold hover:bg-cyan-700 disabled:opacity-50">
              Verify Scan
            </button>
          </div>
        </div>
      )}

      {/* List */}
      <div className="space-y-3">
        {loading && <div className="text-center py-14 text-sm text-slate-400">Loading requests…</div>}
        {!loading && items.length === 0 && (
          <div className="text-center py-14">
            <FiList className="w-10 h-10 text-slate-200 mx-auto mb-3" />
            <p className="text-sm text-slate-400">{scope === 'inbox' ? 'Nothing waiting for your approval.' : 'No requests yet — raise one with “New Request”.'}</p>
          </div>
        )}
        {items.map(r => {
          const meta = TYPE_META[r.requestType];
          const pendingMine = scope === 'inbox';
          return (
            <div key={r.id} className="p-4 rounded-xl border border-thb-border bg-white hover:shadow-sm transition-shadow">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span className={`p-2 rounded-lg border ${
                    meta.color === 'amber' ? 'bg-amber-50 text-amber-600 border-amber-200' :
                    meta.color === 'violet' ? 'bg-violet-50 text-violet-600 border-violet-200' :
                    meta.color === 'emerald' ? 'bg-emerald-50 text-emerald-600 border-emerald-200' :
                    'bg-cyan-50 text-cyan-600 border-cyan-200'}`}>{meta.icon}</span>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-thb-text-primary">{meta.label}</span>
                      {r.subtype && <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 uppercase font-semibold">{r.subtype}</span>}
                      <span className={`text-[10px] px-2 py-0.5 rounded-full border font-semibold ${STATUS_STYLES[r.status] || 'bg-slate-50 text-slate-500 border-slate-200'}`}>{r.status.replace('_', ' ')}</span>
                      {r.status === 'pending' && r.currentLevel > 0 && <span className="text-[10px] text-slate-400">at Level {r.currentLevel}</span>}
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      {scope !== 'mine' && r.employee && <><b>{r.employee.firstName} {r.employee.lastName}</b> · </>}
                      {fmtD(r.startDate)}{r.endDate && r.endDate !== r.startDate ? ` → ${fmtD(r.endDate)}` : ''}
                      {' · '}{r.reason.length > 70 ? r.reason.slice(0, 70) + '…' : r.reason}
                    </p>
                    {r.qrToken && (r.status === 'approved' || r.status === 'completed') && (
                      <p className="text-[11px] font-mono mt-1 text-cyan-700">QR: {r.qrToken}</p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {pendingMine && (
                    <>
                      <button onClick={() => act(r.id, 'reject')} disabled={actionBusy}
                        className="px-3 py-1.5 rounded-lg border border-rose-200 text-rose-600 text-xs font-semibold hover:bg-rose-50 disabled:opacity-50">Reject</button>
                      <button onClick={() => act(r.id, 'approve')} disabled={actionBusy}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50">Approve</button>
                    </>
                  )}
                  <button onClick={() => setDetail(r)} className="p-2 rounded-lg border border-thb-border text-slate-500 hover:bg-slate-50" title="View details">
                    <FiEye className="w-4 h-4" />
                  </button>
                </div>
              </div>
              {/* QR pass side-panel (scenarios 1 & 2) — shown beside the
                  request when passes exist or an admin can generate one */}
              <RequestQrPanel
                request={r}
                passes={passesByRequest[r.id] || []}
                isAdmin={isAdmin}
                nowSec={nowSec}
                onRefresh={() => void fetchQrPasses()}
              />
            </div>
          );
        })}
      </div>

      {/* New request modal */}
      {showForm && <NewRequestModal onClose={() => setShowForm(false)} onDone={() => { setShowForm(false); fetchItems(); }} />}

      {/* Detail modal */}
      {detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setDetail(null)}>
          <div className="bg-white rounded-2xl max-w-xl w-full max-h-[85vh] overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-thb-text-primary flex items-center gap-2">
                {TYPE_META[detail.requestType].icon} {TYPE_META[detail.requestType].label}
                {detail.subtype && <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 uppercase font-semibold">{detail.subtype}</span>}
              </h3>
              <button onClick={() => setDetail(null)} className="p-1.5 rounded-lg hover:bg-slate-100"><FiX className="w-4 h-4" /></button>
            </div>

            {/* Facts */}
            <div className="grid grid-cols-2 gap-3 text-xs mb-4">
              <div><span className="text-slate-400">Employee</span><p className="font-semibold text-thb-text-primary">{detail.employee ? `${detail.employee.firstName} ${detail.employee.lastName}` : '—'}</p></div>
              <div><span className="text-slate-400">Status</span><p className="font-semibold capitalize">{detail.status.replace('_', ' ')}</p></div>
              <div><span className="text-slate-400">Date</span><p className="font-semibold">{fmtD(detail.startDate)}{detail.endDate && detail.endDate !== detail.startDate ? ` → ${fmtD(detail.endDate)}` : ''}</p></div>
              <div><span className="text-slate-400">Submitted</span><p className="font-semibold">{fmtDT(detail.createdAt)}</p></div>
              {detail.payload?.hours !== undefined && <div><span className="text-slate-400">Hours</span><p className="font-semibold">{String(detail.payload.hours)}h</p></div>}
              {detail.payload?.punchType && <div><span className="text-slate-400">Punch</span><p className="font-semibold">{String(detail.payload.punchType)} at {fmtDT(String(detail.payload.requestedTime))}</p></div>}
              {detail.payload?.destination && <div><span className="text-slate-400">Destination</span><p className="font-semibold">{String(detail.payload.destination)}</p></div>}
              {detail.payload?.remoteLocation && <div><span className="text-slate-400">Remote location</span><p className="font-semibold">{String(detail.payload.remoteLocation)}</p></div>}
            </div>
            <div className="p-3 rounded-lg bg-slate-50 text-xs text-slate-600 mb-4">
              <span className="text-slate-400 font-semibold">Reason: </span>{detail.reason}
            </div>

            {/* QR token for approved gate passes */}
            {detail.requestType === 'GATE_PASS' && detail.qrToken && (
              <div className="p-3 mb-4 rounded-lg bg-cyan-50 border border-cyan-200 text-center">
                <p className="text-[10px] uppercase font-bold text-cyan-700 tracking-wide mb-1">Gate Pass QR Token</p>
                <p className="text-lg font-mono font-bold text-cyan-800 tracking-widest">{detail.qrToken}</p>
                {detail.payload?.actualOutTime && (
                  <p className="text-[11px] text-cyan-700 mt-1">
                    Out: {fmtDT(String(detail.payload.actualOutTime))}
                    {detail.payload.actualInTime ? ` · In: ${fmtDT(String(detail.payload.actualInTime))}` : ' · Entry scan pending'}
                  </p>
                )}
              </div>
            )}

            {/* QR pass panel — generate (admin) / view + extend (employee) */}
            <RequestQrPanel
              request={detail}
              passes={passesByRequest[detail.id] || []}
              isAdmin={isAdmin}
              nowSec={nowSec}
              onRefresh={() => void fetchQrPasses()}
            />

            {/* Approval timeline */}
            <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wide mb-2">Approval Workflow</h4>
            <div className="space-y-2 mb-4">
              {(detail.approvals || []).map(a => {
                const st = STEP_STYLES[a.status] || STEP_STYLES.pending;
                return (
                  <div key={a.id} className={`flex items-start gap-2.5 p-2.5 rounded-lg border ${st.cls}`}>
                    <span className="mt-0.5">{st.icon}</span>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold">L{a.level} · {a.actorName || a.actorType.replace(/_/g, ' ')}</p>
                      <p className="text-[11px] opacity-80">{a.status.replace(/_/g, ' ')}{a.actedAt ? ` · ${fmtDT(a.actedAt)}` : a.slaAt ? ` · SLA ${fmtDT(a.slaAt)}` : ''}</p>
                      {a.comments && <p className="text-[11px] italic opacity-70 mt-0.5">“{a.comments}”</p>}
                      {a.scanLog?.outAt && <p className="text-[11px] mt-0.5">Gate out {fmtDT(a.scanLog.outAt)}{a.scanLog.inAt ? ` · in ${fmtDT(a.scanLog.inAt)}` : ''}</p>}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* System actions log */}
            {detail.systemActions && (
              <div className="p-3 rounded-lg bg-emerald-50/60 border border-emerald-100 text-[11px] text-emerald-800 mb-4">
                <b>System actions:</b> {(() => { try { return JSON.parse(detail.systemActions).actions.join(' · '); } catch { return detail.systemActions; } })()}
              </div>
            )}

            {/* Actions */}
            {detail.status === 'pending' && (
              <div className="space-y-2">
                <textarea rows={2} value={comments} onChange={e => setComments(e.target.value)} placeholder="Comments (optional)"
                  className="w-full px-3 py-2 border border-thb-border rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-teal-500/20" />
                <div className="flex gap-2 justify-end">
                  {scope === 'mine' ? (
                    <button onClick={() => act(detail.id, 'cancel')} disabled={actionBusy}
                      className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50">Cancel Request</button>
                  ) : (
                    <>
                      <button onClick={() => act(detail.id, 'reject')} disabled={actionBusy}
                        className="px-4 py-2 rounded-lg border border-rose-200 text-rose-600 text-xs font-semibold hover:bg-rose-50 disabled:opacity-50">Reject</button>
                      <button onClick={() => act(detail.id, 'approve')} disabled={actionBusy}
                        className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50">Approve & Advance</button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════
//  Request QR Panel — the QR side of a request (scenarios 1 & 2)
//   • Admin, post-approval: generate the QR with an OPTIONAL validity,
//     per visitor for visitor gate passes.
//   • Employee: see the QR beside the request (re-issue on view), live
//     countdown, "expiring soon" alert and the extension request form.
//  ═════════════════════════════════════════════════════════════════════
function RequestQrPanel({ request, passes, isAdmin, nowSec, onRefresh }: {
  request: AttRequest;
  passes: QrPassRow[];
  isAdmin: boolean;
  nowSec: number;
  onRefresh: () => void;
}) {
  const [genMinutes, setGenMinutes] = useState('');
  const [genPunches, setGenPunches] = useState('2'); // 2026-12-28: punches per QR (default 2)
  const [genBusy, setGenBusy] = useState(false);
  const [policyNote, setPolicyNote] = useState<string | null>(null);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [extReason, setExtReason] = useState<Record<string, string>>({});
  const [extBusy, setExtBusy] = useState(false);
  const [lightbox, setLightbox] = useState<{ token: string; title: string; subtitle: string; selfie: boolean } | null>(null);

  const isHourly = request.requestType === 'HOURLY_PERMISSION';
  const isVisitor = request.requestType === 'GATE_PASS' && String(request.subtype || '') === 'visitor';
  const canGenerate = isAdmin && request.status === 'approved' && (isHourly || isVisitor);
  // null expiresAt = no time limit — live until its punches are used up
  const livePasses = passes.filter(p => !p.revokedAt && (!p.expiresAt || Date.parse(p.expiresAt) > nowSec * 1000) && p.usedCount < p.maxUses);
  if (!canGenerate && passes.length === 0) return null;

  const visitors = Array.isArray(request.payload?.visitors)
    ? (request.payload?.visitors as { name: string; company?: string | null; phone?: string | null }[])
    : [];

  const generate = async () => {
    setGenBusy(true);
    try {
      const res = await fetch('/api/qr-pass/issue-for-request', {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({
          requestId: request.id,
          validityMinutes: genMinutes ? Number(genMinutes) : undefined,
          punches: genPunches ? Number(genPunches) : undefined,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success(data.exists
          ? 'A live QR already exists for this request'
          : isVisitor
            ? `Visitor QR passes issued (${(data.passes || []).length})`
            : 'Hourly permission QR issued');
        setPolicyNote(null);
        onRefresh();
      } else {
        setPolicyNote(data.error || 'Could not issue QR');
        toast.error(data.error || 'Could not issue QR');
      }
    } catch { toast.error('Could not issue QR'); }
    finally { setGenBusy(false); }
  };

  const showQr = async (p: QrPassRow) => {
    try {
      const res = await fetch(`/api/qr-pass/reissue?id=${encodeURIComponent(p.id)}`, { headers: getAuthHeaders() });
      const data = await res.json();
      if (res.ok && data.token) {
        setTokens(prev => ({ ...prev, [p.id]: data.token }));
        setLightbox({
          token: data.token,
          title: p.purpose === 'visitor_pass' ? `Visitor — ${p.visitorName || p.issuedTo || 'pass'}` : (p.issuedTo || 'QR pass'),
          subtitle: p.expiresAt ? `expires ${new Date(p.expiresAt).toLocaleString()}` : 'no time limit — expires after both punches',
          selfie: p.selfieRequired,
        });
        onRefresh();
      } else toast.error(data.error || 'Cannot show this QR');
    } catch { toast.error('Cannot show this QR'); }
  };

  const requestExtension = async (passId: string) => {
    const reason = (extReason[passId] || '').trim();
    if (!reason) return toast.error('Add a reason for the extension');
    setExtBusy(true);
    try {
      const res = await fetch('/api/qr-pass/extend', {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ id: passId, reason, minutes: genMinutes ? Number(genMinutes) : undefined }),
      });
      const data = await res.json();
      if (res.ok) { toast.success('Extension requested — an admin will review it'); onRefresh(); }
      else toast.error(data.error || 'Could not request extension');
    } catch { toast.error('Could not request extension'); }
    finally { setExtBusy(false); }
  };

  const reviewExtension = async (passId: string, action: 'approve' | 'reject', addMinutes?: number) => {
    setExtBusy(true);
    try {
      const res = await fetch('/api/qr-pass/extend', {
        method: 'PATCH', headers: getAuthHeaders(),
        body: JSON.stringify({ id: passId, action, ...(addMinutes ? { addMinutes } : {}) }),
      });
      const data = await res.json();
      if (res.ok) { toast.success(action === 'approve' ? `Extended by ${data.addedMinutes} min` : 'Extension rejected'); onRefresh(); }
      else toast.error(data.error || 'Review failed');
    } catch { toast.error('Review failed'); }
    finally { setExtBusy(false); }
  };

  return (
    <div className="mt-3 rounded-xl border border-violet-200 bg-violet-50/50 p-3">
      {lightbox && (
        <QrLightbox
          open
          onClose={() => setLightbox(null)}
          token={lightbox.token}
          title={lightbox.title}
          subtitle={lightbox.subtitle}
          screen="requests"
          selfie={lightbox.selfie}
        />
      )}
      <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-violet-700 mb-2">
        <FiAperture className="w-3.5 h-3.5" /> QR Pass{isVisitor ? 'es (per visitor)' : ''}
      </span>

      {/* Admin: generate beside the request, validity optional */}
      {canGenerate && (
        <div className="flex flex-wrap items-center gap-2 mb-2">
          <input
            type="number" min="5" max="720" value={genMinutes}
            onChange={e => setGenMinutes(e.target.value)}
            placeholder="validity (min) — empty = no time limit"
            className="w-40 px-2.5 py-1.5 rounded-lg border border-violet-200 text-xs font-mono bg-white"
          />
          <input
            type="number" min="1" max="10" value={genPunches}
            onChange={e => setGenPunches(e.target.value)}
            title="How many punches this QR may record (default 2 — first punch captures the selfie, later punches verify against it)"
            placeholder="punches"
            className="w-20 px-2.5 py-1.5 rounded-lg border border-violet-200 text-xs font-mono bg-white"
          />
          <button onClick={generate} disabled={genBusy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-bold disabled:opacity-50">
            <FiAperture className="w-3.5 h-3.5" /> {isVisitor ? 'Generate visitor QRs' : 'Generate QR'}
          </button>
          <span className="text-[11px] text-violet-600/70">
            {isHourly ? 'Selfie verification follows the tenant QR policy.' : isVisitor && visitors.length ? `${visitors.length} visitor(s): ${visitors.map(v => v.name).join(', ')}` : ''}
          </span>
        </div>
      )}
      {policyNote && <p className="text-[11px] text-amber-700 mb-2">{policyNote}</p>}

      {/* Pass cards */}
      {passes.map(p => {
        const timed = !!p.expiresAt;
        const expSec = timed ? Math.floor(Date.parse(p.expiresAt as string) / 1000) : 0;
        const left = expSec - nowSec;
        const dead = !!p.revokedAt || (timed && left <= 0);
        const spent = p.usedCount >= p.maxUses;
        const expiringSoon = timed && !dead && !spent && left <= 10 * 60;
        const tok = tokens[p.id];
        return (
          <div key={p.id} className="flex flex-wrap items-center gap-3 py-2 border-t border-violet-100 first:border-t-0">
            <div className="w-12 h-12 rounded-lg bg-white border border-violet-200 grid place-items-center overflow-hidden shrink-0">
              {dead || spent
                ? <FiClock className="w-4 h-4 text-slate-300" />
                // eslint-disable-next-line @next/next/no-img-element
                : tok
                  ? <img src={`/api/qr-pass/image?t=${encodeURIComponent(tok)}&s=48`} alt="QR" className="w-11 h-11 cursor-zoom-in" onClick={() => void showQr(p)} />
                  : <button aria-label="Show enlarged QR" onClick={() => void showQr(p)} className="text-[9px] font-bold text-violet-600 leading-tight px-1">SHOW<br />QR</button>}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-bold text-violet-800">
                {p.purpose === 'visitor_pass' ? `Visitor — ${p.visitorName || p.issuedTo || '—'}` : p.issuedTo || 'Pass'}
                {p.selfieRequired && <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 border border-amber-200"><FiCamera className="inline w-2.5 h-2.5 -mt-0.5" /> selfie</span>}
              </p>
              <p className="text-[11px] text-slate-500">
                {p.revokedAt ? 'revoked'
                  : spent ? `expired — all ${p.maxUses} punch(es) used (${p.usedCount}/${p.maxUses})`
                  : dead ? 'expired'
                  : timed ? `expires in ${Math.floor(left / 60)}m ${left % 60}s · punches ${p.usedCount}/${p.maxUses}`
                  : `no time limit · punches ${p.usedCount}/${p.maxUses} · closes after ${p.maxUses === 1 ? 'the punch' : `punch ${p.maxUses}`}`}
              </p>
            </div>

            {/* Show QR (re-issue on view — rotates the token) */}
            {!dead && !spent && (
              <button onClick={() => void showQr(p)}
                className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-white text-violet-700 border border-violet-200">
                <FiAperture className="w-3 h-3" /> Show QR
              </button>
            )}

            {/* Expiring-soon alert + extension request (employee side) */}
            {timed && expiringSoon && p.extensionStatus !== 'pending' && (
              <div className="w-full rounded-lg bg-amber-50 border border-amber-200 p-2">
                <p className="text-[11px] font-bold text-amber-800"><FiClock className="inline w-3 h-3 -mt-0.5" /> About to expire — need more time?</p>
                <div className="flex gap-1.5 mt-1.5">
                  <input
                    value={extReason[p.id] || ''} onChange={e => setExtReason(prev => ({ ...prev, [p.id]: e.target.value }))}
                    placeholder="Reason for extension…"
                    className="flex-1 px-2 py-1.5 rounded-lg border border-amber-200 text-[11px] bg-white"
                  />
                  <button onClick={() => void requestExtension(p.id)} disabled={extBusy}
                    className="px-2.5 py-1.5 rounded-lg bg-amber-500 text-white text-[11px] font-bold disabled:opacity-50">Request extension</button>
                </div>
              </div>
            )}
            {p.extensionStatus === 'pending' && (
              <div className="w-full rounded-lg bg-sky-50 border border-sky-200 p-2">
                <p className="text-[11px] font-bold text-sky-800">Extension requested{p.extensionReason ? ` — “${p.extensionReason}”` : ''}{p.extensionMinutes ? ` (${p.extensionMinutes} min)` : ''}</p>
                {isAdmin && (
                  <div className="flex gap-1.5 mt-1.5">
                    <input
                      type="number" min="5" max="720" value={genMinutes}
                      onChange={e => setGenMinutes(e.target.value)} placeholder="add minutes (default 30)"
                      className="w-40 px-2 py-1.5 rounded-lg border border-sky-200 text-[11px] bg-white"
                    />
                    <button onClick={() => void reviewExtension(p.id, 'approve', genMinutes ? Number(genMinutes) : undefined)} disabled={extBusy}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-[11px] font-bold disabled:opacity-50">Approve</button>
                    <button onClick={() => void reviewExtension(p.id, 'reject')} disabled={extBusy}
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-rose-200 text-rose-600 text-[11px] font-bold disabled:opacity-50">Reject</button>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}

      {livePasses.length === 0 && passes.length > 0 && (
        <p className="text-[11px] text-slate-400">No live QR passes — generate a fresh one or contact HR.</p>
      )}
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════
//  New Request Modal — dynamic form per request type
// ═════════════════════════════════════════════════════════════════════
function NewRequestModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [type, setType] = useState<RequestType | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const set = (k: string, v: string) => setForm(p => ({ ...p, [k]: v }));
  // S2: visitor repeater — the employee lists every visiting client/guest
  const [visitors, setVisitors] = useState<{ name: string; company: string; phone: string }[]>([{ name: '', company: '', phone: '' }]);
  const setVisitor = (i: number, k: 'name' | 'company' | 'phone', v: string) =>
    setVisitors(prev => prev.map((row, idx) => idx === i ? { ...row, [k]: v } : row));

  // S1: show the employee how an approved hourly permission gets validated
  // at the gate (QR + selfie / web / selfie / biometric — admin-configured).
  const [permPunchType, setPermPunchType] = useState<string>('');
  const [permSelfieMandatory, setPermSelfieMandatory] = useState<boolean>(false);
  useEffect(() => {
    fetch('/api/attendance/punch-config', { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        if (d?.config) {
          setPermPunchType(String(d.config.permissionPunchType || 'web'));
          setPermSelfieMandatory(!!d.config.permissionQrSelfieMandatory);
        }
      })
      .catch(() => null);
  }, []);

  const submit = async () => {
    if (!type) return;
    setBusy(true);
    try {
      const body: Record<string, unknown> = { requestType: type, reason: form.reason, subtype: form.subtype };
      if (type === 'REGULARIZATION') { body.date = form.date; body.punchType = form.punchType || 'check_in'; body.requestedTime = `${form.date}T${form.requestedTime}`; }
      if (type === 'WFH') { body.startDate = form.startDate; body.endDate = form.endDate || form.startDate; body.remoteLocation = form.remoteLocation; }
      if (type === 'HOURLY_PERMISSION') { body.date = form.date; body.startTime = form.startTime; body.endTime = form.endTime; }
      if (type === 'GATE_PASS') {
        body.date = form.date;
        if (form.subtype === 'visitor') {
          // S2: visitor gate pass — each visitor gets an individual QR after approval
          body.visitors = visitors.map(v => ({ name: v.name, company: v.company || undefined, phone: v.phone || undefined }));
          body.destination = form.destination;
          if (form.expectedReturn) body.expectedReturn = form.expectedReturn;
        } else {
          body.departureTime = form.departureTime;
          body.expectedReturn = form.expectedReturn;
          body.destination = form.destination;
        }
      }
      if (type === 'HOLIDAY_WORK') { body.startDate = form.startDate; body.endDate = form.endDate || form.startDate; if (form.expectedHours) body.expectedHours = Number(form.expectedHours); }
      if (type === 'GATE_PASS' && form.subtype === 'visitor') {
        const named = visitors.filter(v => v.name.trim());
        if (named.length === 0) { toast.error('Add at least one visitor name'); setBusy(false); return; }
        body.visitors = named;
      }
      const res = await fetch('/api/attendance/requests', { method: 'POST', headers: getAuthHeaders(), body: JSON.stringify(body) });
      const data = await res.json();
      if (res.ok) {
        toast.success(data.message || 'Request submitted');
        if (data.systemMessage) toast(data.systemMessage, { icon: '⚙️', duration: 6000 });
        onDone();
      } else toast.error(data.error || 'Submission failed');
    } catch { toast.error('Submission failed'); }
    finally { setBusy(false); }
  };

  const inp = 'w-full px-3 py-2 border border-thb-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl max-w-lg w-full max-h-[85vh] overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-base font-bold text-thb-text-primary">New Attendance Request</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100"><FiX className="w-4 h-4" /></button>
        </div>

        {!type ? (
          <div className="grid grid-cols-2 gap-3">
            {(Object.keys(TYPE_META) as RequestType[]).map(t => {
              const m = TYPE_META[t];
              return (
                <button key={t} onClick={() => setType(t)}
                  className="p-4 rounded-xl border border-thb-border text-left hover:border-teal-300 hover:bg-teal-50/40 transition-colors">
                  <span className={`inline-flex p-2 rounded-lg mb-2 ${
                    m.color === 'amber' ? 'bg-amber-50 text-amber-600' : m.color === 'violet' ? 'bg-violet-50 text-violet-600' :
                    m.color === 'emerald' ? 'bg-emerald-50 text-emerald-600' : m.color === 'rose' ? 'bg-rose-50 text-rose-600' : 'bg-cyan-50 text-cyan-600'}`}>{m.icon}</span>
                  <p className="text-sm font-bold text-thb-text-primary">{m.label}</p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    {t === 'REGULARIZATION' && 'Fix a missed punch / biometric error'}
                    {t === 'WFH' && 'Work from home (full or half day)'}
                    {t === 'HOURLY_PERMISSION' && 'Short leave for 1–4 hours'}
                    {t === 'GATE_PASS' && 'Official or personal OUT pass'}
                    {t === 'HOLIDAY_WORK' && 'Pre-approval to punch on a holiday/weekend'}
                  </p>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="space-y-3">
            <button onClick={() => setType(null)} className="text-xs text-teal-600 hover:text-teal-700 font-medium">← change type</button>

            {type === 'REGULARIZATION' && (
              <>
                <div><label className="text-xs font-semibold text-slate-500">Date of missing punch</label><input type="date" value={form.date || ''} onChange={e => set('date', e.target.value)} className={`${inp} mt-1`} /></div>
                <div className="grid grid-cols-2 gap-2">
                  <div><label className="text-xs font-semibold text-slate-500">Punch type</label>
                    <select value={form.punchType || 'check_in'} onChange={e => set('punchType', e.target.value)} className={`${inp} mt-1`}>
                      <option value="check_in">Check-in</option><option value="check_out">Check-out</option>
                    </select></div>
                  <div><label className="text-xs font-semibold text-slate-500">Actual time</label><input type="time" value={form.requestedTime || ''} onChange={e => set('requestedTime', e.target.value)} className={`${inp} mt-1`} /></div>
                </div>
              </>
            )}

            {type === 'WFH' && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div><label className="text-xs font-semibold text-slate-500">From</label><input type="date" value={form.startDate || ''} onChange={e => set('startDate', e.target.value)} className={`${inp} mt-1`} /></div>
                  <div><label className="text-xs font-semibold text-slate-500">To</label><input type="date" value={form.endDate || ''} onChange={e => set('endDate', e.target.value)} className={`${inp} mt-1`} /></div>
                </div>
                <div><label className="text-xs font-semibold text-slate-500">Remote location (optional)</label><input value={form.remoteLocation || ''} onChange={e => set('remoteLocation', e.target.value)} placeholder="e.g. Home — Hyderabad" className={`${inp} mt-1`} /></div>
              </>
            )}

            {type === 'HOURLY_PERMISSION' && (
              <>
                <div><label className="text-xs font-semibold text-slate-500">Date</label><input type="date" value={form.date || ''} onChange={e => set('date', e.target.value)} className={`${inp} mt-1`} /></div>
                <div className="grid grid-cols-2 gap-2">
                  <div><label className="text-xs font-semibold text-slate-500">From</label><input type="time" value={form.startTime || ''} onChange={e => set('startTime', e.target.value)} className={`${inp} mt-1`} /></div>
                  <div><label className="text-xs font-semibold text-slate-500">To</label><input type="time" value={form.endTime || ''} onChange={e => set('endTime', e.target.value)} className={`${inp} mt-1`} /></div>
                </div>
                <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-2">
                  Gate validation for approved hourly permissions: <b className="uppercase">{permPunchType || 'web'}</b>
                  {permPunchType === 'qr'
                    ? permSelfieMandatory
                      ? ' QR pass with mandatory SELFIE verification — only you can use your pass.'
                      : ' — the admin will issue a QR pass beside your approved request.'
                    : ' punch — no QR pass is issued for this type.'}
                </p>
              </>
            )}

            {type === 'GATE_PASS' && (
              <>
                <div><label className="text-xs font-semibold text-slate-500">Pass type</label>
                  <select value={form.subtype || 'official'} onChange={e => set('subtype', e.target.value)} className={`${inp} mt-1`}>
                    <option value="official">Official (client visit, work errand)</option>
                    <option value="personal">Personal</option>
                    <option value="visitor">Visitor / Client visit (individual QR per visitor)</option>
                  </select></div>
                <div><label className="text-xs font-semibold text-slate-500">Date</label><input type="date" value={form.date || ''} onChange={e => set('date', e.target.value)} className={`${inp} mt-1`} /></div>
                {(form.subtype || 'official') === 'visitor' ? (
                  <>
                    <div className="space-y-2">
                      <label className="text-xs font-semibold text-slate-500">Visitors (each gets an individual QR after approval)</label>
                      {visitors.map((v, i) => (
                        <div key={i} className="flex gap-1.5 items-center">
                          <input value={v.name} onChange={e => setVisitor(i, 'name', e.target.value)} placeholder="Visitor name *" className={`${inp} flex-1`} />
                          <input value={v.company} onChange={e => setVisitor(i, 'company', e.target.value)} placeholder="Company" className={`${inp} w-28`} />
                          <input value={v.phone} onChange={e => setVisitor(i, 'phone', e.target.value)} placeholder="Phone" className={`${inp} w-28`} />
                          {visitors.length > 1 && (
                            <button onClick={() => setVisitors(prev => prev.filter((_, idx) => idx !== i))} className="p-2 rounded-lg border border-slate-200 text-slate-400 hover:text-rose-500" title="Remove">
                              <FiX className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                      <button onClick={() => setVisitors(prev => [...prev, { name: '', company: '', phone: '' }])}
                        className="text-[11px] font-bold text-teal-600 hover:text-teal-700">+ add another visitor</button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div><label className="text-xs font-semibold text-slate-500">Expected end of visit (optional)</label><input type="time" value={form.expectedReturn || ''} onChange={e => set('expectedReturn', e.target.value)} className={`${inp} mt-1`} /></div>
                      <div><label className="text-xs font-semibold text-slate-500">Purpose / destination</label><input value={form.destination || ''} onChange={e => set('destination', e.target.value)} placeholder="e.g. Quarterly review meeting" className={`${inp} mt-1`} /></div>
                    </div>
                    <p className="text-[11px] text-slate-400">After approval, the admin generates an individual QR for each visitor with an optional time validity — visitors scan it at the gate (selfie proof may be required at entry and exit).</p>
                  </>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <div><label className="text-xs font-semibold text-slate-500">Departure</label><input type="time" value={form.departureTime || ''} onChange={e => set('departureTime', e.target.value)} className={`${inp} mt-1`} /></div>
                      <div><label className="text-xs font-semibold text-slate-500">Expected return</label><input type="time" value={form.expectedReturn || ''} onChange={e => set('expectedReturn', e.target.value)} className={`${inp} mt-1`} /></div>
                    </div>
                    <div><label className="text-xs font-semibold text-slate-500">Destination</label><input value={form.destination || ''} onChange={e => set('destination', e.target.value)} placeholder="e.g. Client office — Hitech City" className={`${inp} mt-1`} /></div>
                  </>
                )}
              </>
            )}

            {type === 'HOLIDAY_WORK' && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div><label className="text-xs font-semibold text-slate-500">Holiday / weekend date *</label><input type="date" value={form.startDate || ''} onChange={e => set('startDate', e.target.value)} className={`${inp} mt-1`} /></div>
                  <div><label className="text-xs font-semibold text-slate-500">End date (optional)</label><input type="date" value={form.endDate || ''} onChange={e => set('endDate', e.target.value)} className={`${inp} mt-1`} /></div>
                </div>
                <div><label className="text-xs font-semibold text-slate-500">Expected working hours (optional)</label><input type="number" min="1" max="12" value={form.expectedHours || ''} onChange={e => set('expectedHours', e.target.value)} placeholder="e.g. 4" className={`${inp} mt-1`} /></div>
                <p className="text-[11px] text-slate-400">Approval unlocks mobile-app / web punches for that date. Biometric punches on holidays are always recorded.</p>
              </>
            )}

            <div><label className="text-xs font-semibold text-slate-500">Reason *</label>
              <textarea rows={3} value={form.reason || ''} onChange={e => set('reason', e.target.value)} placeholder="Brief reason for this request…" className={`${inp} mt-1`} /></div>

            <div className="flex justify-end gap-2 pt-2">
              <button onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 text-xs font-semibold hover:bg-slate-50">Cancel</button>
              <button onClick={submit} disabled={busy || !form.reason} className="px-5 py-2 rounded-lg bg-teal-600 text-white text-xs font-semibold hover:bg-teal-700 disabled:opacity-50">
                {busy ? 'Submitting…' : 'Submit Request'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
