'use client';

import { useEffect, useState, useCallback, useMemo } from 'react';
import { FiShield, FiPlus, FiRefreshCw, FiUserCheck, FiEye, FiX, FiSearch, FiUser, FiClock, FiLogOut, FiLogIn, FiArrowRight } from 'react-icons/fi';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { useCompanyContextStore } from '@/store/companyContextStore';
import ModuleTips from '@/components/ModuleTips';
import ApproverChainPreview from '@/components/ApproverChainPreview';
import SourceQrPanel, { type QrPassLite } from '@/components/attendance/SourceQrPanel';

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

interface Gatepass {
  id: string;
  employeeId?: string | null;
  payload?: { visitors?: { name: string; company?: string | null; phone?: string | null }[] } | null;
  type: string;
  reason: string;
  requestedAt: string;
  actualOutTime: string | null;
  actualInTime: string | null;
  visitorName: string | null;
  visitorCompany: string | null;
  visitorPhone: string | null;
  projectId: string | null;
  managerStatus: string;
  securityStatus: string;
  status: string;
  employee?: { id: string; firstName: string; lastName: string; employeeId: string };
}

export default function GatepassPage() {
  const { user } = useAuthStore();
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery);
  const selectedTenantId = useCompanyContextStore(s => s.selectedTenantId);
  const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(user?.role || '');

  const [items, setItems] = useState<Gatepass[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [viewTarget, setViewTarget] = useState<Gatepass | null>(null);
  // ─── 2026-12-28 list rework: status filter + search over a clean card list ───
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [search, setSearch] = useState('');

  const [form, setForm] = useState({
    type: 'early_departure',
    reason: '',
    requestedAt: new Date().toISOString().slice(0, 16),
    visitorName: '',
    visitorCompany: '',
    visitorPhone: '',
  });
  // S2: multi-visitor repeater — every visitor gets an INDIVIDUAL QR after
  // approval. Falls back to the single-visitor fields when one row is used.
  const [visitors, setVisitors] = useState<{ name: string; company: string; phone: string }[]>([{ name: '', company: '', phone: '' }]);
  const setVisitor = (i: number, k: 'name' | 'company' | 'phone', v: string) =>
    setVisitors(prev => prev.map((row, idx) => idx === i ? { ...row, [k]: v } : row));

  // QR passes issued for gatepasses (visitor/contractor)
  const [qrPasses, setQrPasses] = useState<QrPassLite[]>([]);
  const fetchQrPasses = useCallback(async () => {
    try {
      const r = await fetch('/api/qr-pass?sourceType=gatepass', { headers: getAuthHeaders() });
      const d = await r.json();
      if (r.ok) setQrPasses(d.passes || []);
    } catch { /* non-fatal */ }
  }, []);
  useEffect(() => { fetchQrPasses(); }, [fetchQrPasses]);
  const passesFor = useCallback((gatepassId: string) =>
    qrPasses.filter(p => p.requestId === gatepassId), [qrPasses]);

  const fetchItems = useCallback(async () => {
    setLoading(true);
    try {
      const sq = scopeQuery();
      const r = await fetch(`/api/attendance/gatepass?limit=100${sq ? `&${sq}` : ''}`, { headers: getAuthHeaders() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      setItems(d.gatepasses || []);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [scopeQuery, selectedTenantId]);

  useEffect(() => { fetchItems(); }, [fetchItems]);

  const handleSubmit = async () => {
    if (!form.type || !form.reason) {
      toast.error('Type and reason are required');
      return;
    }
    const isVisitorType = form.type === 'visitor' || form.type === 'contractor';
    const namedVisitors = isVisitorType ? visitors.filter(v => v.name.trim()) : [];
    if (isVisitorType && namedVisitors.length === 0) {
      toast.error('Add at least one visitor name');
      return;
    }
    setSubmitting(true);
    try {
      const r = await fetch('/api/attendance/gatepass', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          type: form.type,
          reason: form.reason,
          requestedAt: new Date(form.requestedAt).toISOString(),
          // multi-visitor: repeater rows (each gets an individual QR later)
          visitors: isVisitorType ? namedVisitors : undefined,
          // legacy single-visitor fields (kept for backward compatibility)
          visitorName: (isVisitorType && namedVisitors[0]) ? namedVisitors[0].name : (form.visitorName || null),
          visitorCompany: (isVisitorType && namedVisitors[0]) ? (namedVisitors[0].company || null) : (form.visitorCompany || null),
          visitorPhone: (isVisitorType && namedVisitors[0]) ? (namedVisitors[0].phone || null) : (form.visitorPhone || null),
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      toast.success('Gatepass requested');
      setShowForm(false);
      setForm({ type: 'early_departure', reason: '', requestedAt: new Date().toISOString().slice(0, 16), visitorName: '', visitorCompany: '', visitorPhone: '' });
      setVisitors([{ name: '', company: '', phone: '' }]);
      fetchItems();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTierAction = async (id: string, tier: 'manager' | 'security', action: 'approved' | 'rejected') => {
    try {
      const r = await fetch(`/api/attendance/gatepass/${id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ tier, action }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      toast.success(`${tier} ${action}`);
      fetchItems();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed');
    }
  };

  const fmtDateTime = (d: string | null) => d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

  /* Filtered + searched list (newest first — the API sorts by requestedAt desc). */
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items
      .filter(r => {
        if (statusFilter === 'all') return true;
        if (statusFilter === 'approved') return ['approved', 'completed'].includes(r.status);
        if (statusFilter === 'pending') return r.status === 'pending' || (r.managerStatus === 'pending' && r.securityStatus === 'pending' && r.status !== 'rejected');
        return r.status === 'rejected';
      })
      .filter(r => !q
        || (r.type || '').replace('_', ' ').toLowerCase().includes(q)
        || (r.visitorName || '').toLowerCase().includes(q)
        || (r.visitorCompany || '').toLowerCase().includes(q)
        || (r.reason || '').toLowerCase().includes(q)
        || (r.employee ? `${r.employee.firstName} ${r.employee.lastName}`.toLowerCase().includes(q) : false))
      .sort((a, b) => new Date(b.requestedAt).getTime() - new Date(a.requestedAt).getTime());
  }, [items, statusFilter, search]);
  const counts = useMemo(() => ({
    all: items.length,
    pending: items.filter(r => r.status === 'pending' || (r.managerStatus === 'pending' && r.securityStatus === 'pending' && r.status !== 'rejected')).length,
    approved: items.filter(r => ['approved', 'completed'].includes(r.status)).length,
    rejected: items.filter(r => r.status === 'rejected').length,
  }), [items]);

  const STATUS_STYLE: Record<string, { chip: string; bar: string; label: string }> = {
    approved: { chip: 'bg-emerald-100 text-emerald-700 border-emerald-200', bar: 'border-l-emerald-500', label: 'Approved' },
    completed: { chip: 'bg-emerald-100 text-emerald-700 border-emerald-200', bar: 'border-l-emerald-500', label: 'Completed' },
    rejected: { chip: 'bg-rose-100 text-rose-700 border-rose-200', bar: 'border-l-rose-500', label: 'Rejected' },
    pending: { chip: 'bg-amber-100 text-amber-700 border-amber-200', bar: 'border-l-amber-400', label: 'Pending' },
  };
  const TIER_ICON: Record<string, string> = {
    approved: 'bg-emerald-500', rejected: 'bg-rose-500', pending: 'bg-amber-400',
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
            <FiShield className="w-6 h-6 text-rose-500" />
            Gatepass Management
          </h1>
          <p className="text-sm text-slate-500 mt-1">Physical movement control · Two-tier approval: Manager + Security</p>
        </div>
        <button onClick={() => setShowForm(!showForm)} className="3boxes-btn-primary flex items-center gap-2">
          <FiPlus className="w-4 h-4" /> Request Gatepass
        </button>
      </div>

      <ModuleTips moduleKey="attendance-gatepass">
        <p><strong>REQ-GATE-01/02:</strong> A gatepass is a physical security token distinct from permission. Early-departure / late-arrival gatepasses require both Manager approval (for time loss) AND Security approval (for physical gate opening). Visitor/contractor gatepasses log entry/exit times against specific projects for compliance.</p>
      </ModuleTips>

      {showForm && (
        <div className="thb-card p-6 border-l-4 border-l-rose-500">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-slate-800">New Gatepass Request</h2>
            <button onClick={() => setShowForm(false)} className="text-slate-400 hover:text-slate-700">✕</button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Type <span className="text-red-500 font-bold">*</span></label>
              <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })} className="3boxes-input w-full">
                <option value="early_departure">Early Departure</option>
                <option value="late_arrival">Late Arrival</option>
                <option value="visitor">Visitor</option>
                <option value="contractor">Contractor</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Requested At <span className="text-red-500 font-bold">*</span></label>
              <input type="datetime-local" value={form.requestedAt} onChange={e => setForm({ ...form, requestedAt: e.target.value })} className="3boxes-input w-full" />
            </div>
          </div>
          {(form.type === 'visitor' || form.type === 'contractor') && (
            <div className="mt-4 space-y-2">
              <label className="block text-xs font-semibold text-slate-600">Visitors <span className="text-red-500 font-bold">*</span> — each visitor gets an individual QR after approval</label>
              {visitors.map((v, i) => (
                <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr,1fr,auto,auto] gap-2 items-center">
                  <input type="text" value={v.name} onChange={e => setVisitor(i, 'name', e.target.value)} placeholder={`Visitor ${i + 1} name`} className="3boxes-input w-full" />
                  <input type="text" value={v.company} onChange={e => setVisitor(i, 'company', e.target.value)} placeholder="Company (optional)" className="3boxes-input w-full" />
                  <input type="text" value={v.phone} onChange={e => setVisitor(i, 'phone', e.target.value)} placeholder="Phone" className="3boxes-input w-full sm:w-32" />
                  <div className="flex gap-1">
                    {visitors.length > 1 && (
                      <button type="button" onClick={() => setVisitors(prev => prev.filter((_, idx) => idx !== i))} className="p-2 rounded-lg border border-slate-200 text-slate-400 hover:text-red-500" title="Remove visitor">
                        <FiX className="w-4 h-4" />
                      </button>
                    )}
                    {i === visitors.length - 1 && visitors.length < 10 && (
                      <button type="button" onClick={() => setVisitors(prev => [...prev, { name: '', company: '', phone: '' }])} className="px-3 py-2 rounded-lg border border-slate-200 text-sm font-bold text-teal-600 hover:bg-teal-50" title="Add another visitor">
                        <FiPlus className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              <p className="text-[11px] text-slate-400">After the gate pass is approved (manager + security), the admin generates one QR per visitor with an optional time validity — visitors scan it at the gate (selfie proof may be required at entry and exit).</p>
            </div>
          )}
          <div className="mt-4">
            <label className="block text-xs font-medium text-slate-600 mb-1">Reason <span className="text-red-500 font-bold">*</span></label>
            <textarea rows={2} value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} className="3boxes-input w-full" placeholder="Reason for gatepass" />
          </div>
          <ApproverChainPreview module="gatepass" compact />
          <div className="flex justify-end gap-2 mt-4">
            <button onClick={() => setShowForm(false)} className="3boxes-btn-secondary">Cancel</button>
            <button onClick={handleSubmit} disabled={submitting} className="3boxes-btn-primary flex items-center gap-2">
              {submitting ? <FiRefreshCw className="w-4 h-4 animate-spin" /> : <FiPlus className="w-4 h-4" />}
              Submit Request
            </button>
          </div>
        </div>
      )}

      {/* ─── 2026-12-28 list rework: status tabs + search + clean card list
           * (replaces the wide 10-column table with interleaved QR sub-rows —
           * the same data with a clear two-tier approval progress, QR panel
           * inside the card) ─── */}
      <div className="thb-card p-4">
        {/* toolbar: status filter tabs with counts + search */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              ['all', 'All', counts.all],
              ['pending', 'Pending', counts.pending],
              ['approved', 'Approved', counts.approved],
              ['rejected', 'Rejected', counts.rejected],
            ] as const).map(([key, label, n]) => (
              <button
                key={key}
                onClick={() => setStatusFilter(key)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border transition ${
                  statusFilter === key
                    ? 'bg-slate-800 text-white border-slate-800'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {label}
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                  statusFilter === key ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
                }`}>{n}</span>
              </button>
            ))}
          </div>
          <div className="relative">
            <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 pointer-events-none" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search type, employee, visitor, reason…"
              className="w-full sm:w-72 rounded-full border border-slate-200 pl-9 pr-3 py-1.5 text-xs bg-white"
            />
          </div>
        </div>

        {/* the list */}
        {loading ? (
          <p className="text-center py-10 text-sm text-slate-400">Loading…</p>
        ) : visible.length === 0 ? (
          <div className="text-center py-12">
            <FiShield className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="text-sm text-slate-500">
              {items.length === 0 ? 'No gatepass requests yet' : 'No requests match this filter or search'}
            </p>
          </div>
        ) : (
          <ul className="space-y-3">
            {visible.map(r => {
              const st = STATUS_STYLE[r.status] || STATUS_STYLE.pending;
              const isVisitorType = r.type === 'visitor' || r.type === 'contractor';
              const fullyApproved = (r.managerStatus === 'approved' && r.securityStatus === 'approved')
                || r.status === 'approved' || r.status === 'completed';
              const hasPasses = qrPasses.some(qp => qp.requestId === r.id);
              const showQrZone = isVisitorType && (fullyApproved || hasPasses);
              return (
                <li key={r.id} className={`rounded-xl border border-slate-200 border-l-4 ${st.bar} bg-white overflow-hidden`}>
                  {/* card header: type badge + who + status */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 pb-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="grid place-items-center w-9 h-9 rounded-full bg-rose-50 border border-rose-200 text-rose-500 shrink-0">
                        <FiUser className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-800 truncate">
                          {r.visitorName || (r.employee ? `${r.employee.firstName} ${r.employee.lastName}` : 'Gatepass')}
                          {r.visitorCompany && <span className="ml-1.5 text-[11px] font-medium text-slate-400">· {r.visitorCompany}</span>}
                          {(r.payload?.visitors?.length || 0) > 1 && (
                            <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-600 border border-indigo-100">
                              +{(r.payload?.visitors?.length || 1) - 1} more
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-slate-400 flex items-center gap-1">
                          <FiClock className="w-3 h-3" /> {fmtDateTime(r.requestedAt)}
                        </p>
                      </div>
                      <span className="shrink-0 text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
                        {r.type.replace('_', ' ')}
                      </span>
                    </div>
                    <span className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full border ${st.chip}`}>
                      {st.label}
                    </span>
                  </div>

                  {/* two-tier approval progress: Manager → Security */}
                  <div className="flex items-center gap-2 px-4 pb-2 flex-wrap">
                    <span className="inline-flex items-center gap-1.5">
                      <span className={`w-2 h-2 rounded-full ${TIER_ICON[r.managerStatus] || 'bg-slate-300'}`} />
                      <span className="text-[11px] font-semibold text-slate-600">
                        Manager {r.managerStatus === 'approved' ? '✓' : r.managerStatus === 'rejected' ? '✕' : '…'}
                      </span>
                    </span>
                    <FiArrowRight className="w-3 h-3 text-slate-300" />
                    <span className="inline-flex items-center gap-1.5">
                      <span className={`w-2 h-2 rounded-full ${TIER_ICON[r.securityStatus] || 'bg-slate-300'}`} />
                      <span className="text-[11px] font-semibold text-slate-600">
                        Security {r.securityStatus === 'approved' ? '✓' : r.securityStatus === 'rejected' ? '✕' : '…'}
                      </span>
                    </span>
                  </div>

                  {/* info grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 px-4 pb-2">
                    {[
                      { icon: <FiLogOut className="w-3 h-3" />, label: 'Out', value: fmtDateTime(r.actualOutTime) },
                      { icon: <FiLogIn className="w-3 h-3" />, label: 'In', value: fmtDateTime(r.actualInTime) },
                      { icon: <FiUser className="w-3 h-3" />, label: 'Requested by', value: r.employee ? `${r.employee.firstName} ${r.employee.lastName}`.split(' ')[0] : '—' },
                    ].map(cell => (
                      <div key={cell.label} className="rounded-lg bg-slate-50 border border-slate-100 px-3 py-1.5 min-w-0">
                        <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">{cell.icon} {cell.label}</p>
                        <p className="text-xs font-semibold text-slate-700 truncate">{cell.value}</p>
                      </div>
                    ))}
                  </div>

                  {/* reason */}
                  <p className="px-4 pb-2 text-xs text-slate-600 leading-relaxed break-words">
                    <span className="font-semibold text-slate-500">Reason:</span> {r.reason || '—'}
                  </p>

                  {/* actions */}
                  <div className="flex flex-wrap items-center gap-1.5 px-4 py-2 border-t border-slate-100 bg-slate-50/60">
                    <button onClick={() => setViewTarget(r)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100">
                      <FiEye className="w-3.5 h-3.5" /> View
                    </button>
                    {isAdmin && r.managerStatus === 'pending' && (
                      <button onClick={() => handleTierAction(r.id, 'manager', 'approved')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100">
                        <FiUserCheck className="w-3.5 h-3.5" /> Manager approve
                      </button>
                    )}
                    {isAdmin && r.securityStatus === 'pending' && r.managerStatus === 'approved' && (
                      <button onClick={() => handleTierAction(r.id, 'security', 'approved')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100">
                        <FiShield className="w-3.5 h-3.5" /> Security approve
                      </button>
                    )}
                  </div>

                  {/* QR passes inside the card (visitor / contractor, approved) */}
                  {showQrZone && (
                    <div className="px-4 pb-3">
                      <SourceQrPanel
                        sourceId={r.id}
                        sourceType="gatepass"
                        mode="visitor"
                        isAdmin={isAdmin && fullyApproved}
                        passes={passesFor(r.id)}
                        onRefresh={() => void fetchQrPasses()}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* ─── View Gatepass Modal ─── */}
      {viewTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50" onClick={() => setViewTarget(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            {/* Header */}
            <div className="flex items-start justify-between p-5 border-b border-slate-100">
              <div>
                <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                  <FiShield className="w-5 h-5 text-rose-500" /> Gatepass Application
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">Request ID: {viewTarget.id}</p>
              </div>
              <button onClick={() => setViewTarget(null)} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors" title="Close">
                <FiX className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-5">
              {/* Summary grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Type</p>
                  <p className="text-sm text-slate-700 capitalize">{viewTarget.type.replace('_', ' ')}</p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Employee / Visitor</p>
                  <p className="text-sm font-medium text-slate-800">
                    {viewTarget.visitorName || (viewTarget.employee ? `${viewTarget.employee.firstName} ${viewTarget.employee.lastName}` : '—')}
                  </p>
                  {(viewTarget as Gatepass).employee && <p className="text-xs text-slate-400">{viewTarget.employee?.employeeId || '—'}</p>}
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Requested At</p>
                  <p className="text-sm text-slate-700">{fmtDateTime(viewTarget.requestedAt)}</p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Actual Out Time</p>
                  <p className="text-sm text-slate-700">{fmtDateTime(viewTarget.actualOutTime)}</p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Actual In Time</p>
                  <p className="text-sm text-slate-700">{fmtDateTime(viewTarget.actualInTime)}</p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Overall Status</p>
                  <span className={`thb-badge ${
                    viewTarget.status === 'approved' || viewTarget.status === 'completed' ? 'thb-badge-success' :
                    viewTarget.status === 'rejected' ? 'thb-badge-error' : 'thb-badge-warning'
                  }`}>{viewTarget.status}</span>
                </div>
              </div>

              {/* Two-tier approval status */}
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Manager Approval</p>
                  <span className={`thb-badge ${
                    viewTarget.managerStatus === 'approved' ? 'thb-badge-success' :
                    viewTarget.managerStatus === 'rejected' ? 'thb-badge-error' : 'thb-badge-warning'
                  }`}>{viewTarget.managerStatus}</span>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Security Verification</p>
                  <span className={`thb-badge ${
                    viewTarget.securityStatus === 'approved' ? 'thb-badge-success' :
                    viewTarget.securityStatus === 'rejected' ? 'thb-badge-error' : 'thb-badge-warning'
                  }`}>{viewTarget.securityStatus}</span>
                </div>
              </div>

              {/* Visitor details (multi-visitor payload first, legacy single after) */}
              {(viewTarget.payload?.visitors?.length ? true : !!(viewTarget.visitorName || viewTarget.visitorCompany || viewTarget.visitorPhone)) && (
                <div className="p-3 rounded-lg border border-indigo-100 bg-indigo-50/50">
                  <p className="text-[10px] font-semibold text-indigo-500 uppercase tracking-wider mb-2">Visitor / Contractor Details</p>
                  {(viewTarget.payload?.visitors?.length ? viewTarget.payload.visitors : [{ name: viewTarget.visitorName || '', company: viewTarget.visitorCompany || null, phone: viewTarget.visitorPhone || null }]).map((v, i) => (
                    <div key={i} className="grid grid-cols-3 gap-3 text-sm mb-1 last:mb-0">
                      <div><span className="text-slate-500">Name:</span> <span className="text-slate-800">{v.name || '—'}</span></div>
                      <div><span className="text-slate-500">Company:</span> <span className="text-slate-800">{v.company || '—'}</span></div>
                      <div><span className="text-slate-500">Phone:</span> <span className="text-slate-800">{v.phone || '—'}</span></div>
                    </div>
                  ))}
                </div>
              )}

              {/* QR passes — generate (admin) / view + extend (employee) */}
              {(() => {
                const isVisitorType = viewTarget.type === 'visitor' || viewTarget.type === 'contractor';
                const fullyApproved = (viewTarget.managerStatus === 'approved' && viewTarget.securityStatus === 'approved')
                  || viewTarget.status === 'approved' || viewTarget.status === 'completed';
                const hasPasses = qrPasses.some(qp => qp.requestId === viewTarget.id);
                if (!isVisitorType || (!fullyApproved && !hasPasses)) return null;
                return (
                  <SourceQrPanel
                    sourceId={viewTarget.id}
                    sourceType="gatepass"
                    mode="visitor"
                    isAdmin={isAdmin && fullyApproved}
                    passes={passesFor(viewTarget.id)}
                    onRefresh={() => void fetchQrPasses()}
                  />
                );
              })()}

              {/* Reason */}
              <div>
                <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Reason</p>
                <p className="text-sm text-slate-700 bg-slate-50 rounded-lg px-3 py-2 border border-slate-100 min-h-[38px]">{viewTarget.reason || '—'}</p>
              </div>
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-3 px-5 py-4 border-t border-slate-100">
              <button onClick={() => setViewTarget(null)} className="px-4 py-2 rounded-lg border border-slate-200 text-sm font-medium text-slate-600 hover:bg-slate-50 transition-colors">Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
