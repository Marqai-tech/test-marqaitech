'use client';

import { useEffect, useState, useCallback, useMemo } from 'react';
import { FiClock, FiPlus, FiRefreshCw, FiZap, FiCheckCircle, FiXCircle, FiInfo, FiEye, FiX, FiEdit2, FiCalendar, FiSearch, FiUser } from 'react-icons/fi';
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

interface Permission {
  id: string;
  date: string;
  startTime: string;
  endTime: string;
  hours: number;
  reason: string;
  adjustedCheckOut: string | null;
  status: string;
  autoApproved: boolean;
  employee?: { id: string; firstName: string; lastName: string; employeeId: string };
}

export default function PermissionPage() {
  const { user } = useAuthStore();
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery);
  const selectedTenantId = useCompanyContextStore(s => s.selectedTenantId);
  const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(user?.role || '');

  const [items, setItems] = useState<Permission[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [viewTarget, setViewTarget] = useState<Permission | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  // ─── 2026-12-28 list rework: status filter + search over a clean card list ───
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [search, setSearch] = useState('');

  // ─── QR passes for hourly permissions (scenario 1) + the tenant's
  // configured punch-validation channel, shown on the apply form ───
  const [qrPasses, setQrPasses] = useState<QrPassLite[]>([]);
  const [permPunchType, setPermPunchType] = useState('web');
  const [permSelfieMandatory, setPermSelfieMandatory] = useState(false);

  const fetchQrPasses = useCallback(async () => {
    try {
      const r = await fetch('/api/qr-pass?sourceType=hourly_permission', { headers: getAuthHeaders() });
      const d = await r.json();
      if (r.ok) setQrPasses(d.passes || []);
    } catch { /* non-fatal */ }
  }, []);
  useEffect(() => { fetchQrPasses(); }, [fetchQrPasses]);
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

  const passesFor = useCallback((permissionId: string) =>
    qrPasses.filter(p => p.requestId === permissionId), [qrPasses]);

  const today = new Date().toISOString().split('T')[0];
  const [form, setForm] = useState({
    date: today,
    startTime: '',
    endTime: '',
    reason: '',
  });

  const fetchItems = useCallback(async () => {
    setLoading(true);
    try {
      const sq = scopeQuery();
      const r = await fetch(`/api/attendance/permission?limit=100${sq ? `&${sq}` : ''}`, { headers: getAuthHeaders() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      setItems(d.permissions || []);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [scopeQuery, selectedTenantId]);

  useEffect(() => { fetchItems(); }, [fetchItems]);

  // Live preview of duration
  const computedHours = (() => {
    if (!form.startTime || !form.endTime) return 0;
    const s = new Date(`${form.date}T${form.startTime}`);
    const e = new Date(`${form.date}T${form.endTime}`);
    const diff = (e.getTime() - s.getTime()) / (1000 * 60 * 60);
    if (diff <= 0) return 0;
    return Math.max(0.25, Math.round(diff * 4) / 4);
  })();

  const handleSubmit = async () => {
    if (!form.date || !form.startTime || !form.endTime || !form.reason) {
      toast.error('All fields are required');
      return;
    }
    setSubmitting(true);
    try {
      const startTime = new Date(`${form.date}T${form.startTime}`);
      const endTime = new Date(`${form.date}T${form.endTime}`);
      const r = await fetch(editingId ? `/api/attendance/permission/${editingId}` : '/api/attendance/permission', {
        method: editingId ? 'PUT' : 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ date: form.date, startTime, endTime, reason: form.reason }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      toast.success(editingId ? 'Permission request updated' : (d.permission?.autoApproved ? 'Permission auto-approved!' : 'Permission request submitted'));
      setShowForm(false);
      setEditingId(null);
      setForm({ date: today, startTime: '', endTime: '', reason: '' });
      fetchItems();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed');
    } finally {
      setSubmitting(false);
    }
  };

  const startEdit = (r: Permission) => {
    if (r.status !== 'pending') return;
    setEditingId(r.id);
    setForm({ date: new Date(r.date).toISOString().slice(0, 10), startTime: new Date(r.startTime).toISOString().slice(11, 16), endTime: new Date(r.endTime).toISOString().slice(11, 16), reason: r.reason || '' });
    setShowForm(true);
  };

  const cancelRequest = async (id: string) => {
    if (!confirm('Cancel this pending permission request? This cannot be undone.')) return;
    try {
      const r = await fetch(`/api/attendance/permission/${id}`, { method: 'DELETE', headers: getAuthHeaders() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to cancel request');
      toast.success('Permission request cancelled');
      fetchItems();
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : 'Failed to cancel request'); }
  };

  const handleAction = async (id: string, action: 'approved' | 'rejected') => {
    try {
      const r = await fetch(`/api/attendance/permission/${id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ status: action }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      toast.success(`Permission ${action}`);
      fetchItems();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed');
    }
  };

  const fmtDate = (d: string) => new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  const fmtTime = (d: string) => new Date(d).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

  /* Filtered + searched list (newest first — the API sorts by date desc). */
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items
      .filter(r => statusFilter === 'all' || r.status === statusFilter)
      .filter(r => !q
        || (r.employee ? `${r.employee.firstName} ${r.employee.lastName}`.toLowerCase().includes(q) : false)
        || (r.reason || '').toLowerCase().includes(q)
        || fmtDate(r.date).toLowerCase().includes(q))
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
        || new Date(b.startTime).getTime() - new Date(a.startTime).getTime());
  }, [items, statusFilter, search]);
  const counts = useMemo(() => ({
    all: items.length,
    pending: items.filter(r => r.status === 'pending').length,
    approved: items.filter(r => r.status === 'approved').length,
    rejected: items.filter(r => r.status === 'rejected').length,
  }), [items]);

  const STATUS_STYLE: Record<string, { chip: string; bar: string; label: string }> = {
    approved: { chip: 'bg-emerald-100 text-emerald-700 border-emerald-200', bar: 'border-l-emerald-500', label: 'Approved' },
    rejected: { chip: 'bg-rose-100 text-rose-700 border-rose-200', bar: 'border-l-rose-500', label: 'Rejected' },
    pending: { chip: 'bg-amber-100 text-amber-700 border-amber-200', bar: 'border-l-amber-400', label: 'Pending' },
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
            <FiClock className="w-6 h-6 text-amber-500" />
            Hourly Permission / Short-Leave
          </h1>
          <p className="text-sm text-slate-500 mt-1">Apply for time off in 15-min increments · AI auto-approval enabled</p>
        </div>
        <button onClick={() => setShowForm(!showForm)} className="3boxes-btn-primary flex items-center gap-2">
          <FiPlus className="w-4 h-4" /> Apply Permission
        </button>
      </div>

      <ModuleTips moduleKey="attendance-permission">
        <p><strong>REQ-PERM-01/02 + REQ-AI-ATT-04:</strong> Apply for short leave in 15- or 30-min increments. Permission hours are automatically deducted from the daily target, extending your required check-out time. The AI auto-approves permissions under the configured threshold (e.g. ≤ 30 min) when your attendance is &gt;90%.</p>
      </ModuleTips>

      {showForm && (
        <div className="thb-card p-6 border-l-4 border-l-amber-500">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-slate-800">New Permission Request</h2>
            <button onClick={() => setShowForm(false)} className="text-slate-400 hover:text-slate-700">✕</button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Date <span className="text-red-500 font-bold">*</span></label>
              <input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} className="3boxes-input w-full" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Start Time <span className="text-red-500 font-bold">*</span></label>
              <input type="time" value={form.startTime} onChange={e => setForm({ ...form, startTime: e.target.value })} className="3boxes-input w-full" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">End Time <span className="text-red-500 font-bold">*</span></label>
              <input type="time" value={form.endTime} onChange={e => setForm({ ...form, endTime: e.target.value })} className="3boxes-input w-full" />
            </div>
          </div>
          <div className="mt-4">
            <label className="block text-xs font-medium text-slate-600 mb-1">Reason <span className="text-red-500 font-bold">*</span></label>
            <input type="text" value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} className="3boxes-input w-full" placeholder="e.g. Bank visit, personal errand" />
          </div>
          <div className="mt-4 p-3 bg-violet-50 border border-violet-100 rounded-lg">
            <p className="text-xs text-violet-700">
              <strong>Gate validation:</strong> approved hourly permissions are validated at the gate via{' '}
              <b className="uppercase">{permPunchType}</b>
              {permPunchType === 'qr'
                ? permSelfieMandatory
                  ? ' — the admin will issue a QR pass beside your approved request (selfie verification mandatory: only you can use it).'
                  : ' — the admin will issue a QR pass beside your approved request.'
                : ' punch — no QR pass is issued for this type.'}
            </p>
          </div>
          {computedHours > 0 && (
            <div className="mt-4 p-3 bg-green-50 border border-green-100 rounded-lg">
              <p className="text-sm text-green-700 font-medium">
                <FiInfo className="w-4 h-4 inline mr-1" />
                Duration: <strong>{computedHours} hour(s)</strong> — your required check-out time today will be extended by {computedHours}h.
              </p>
            </div>
          )}
          <ApproverChainPreview module="permission" compact />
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
           * (replaces the wide 9-column table with interleaved QR sub-rows —
           * the same data, readable at a glance, QR panel inside the card) ─── */}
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
              placeholder="Search employee, reason, date…"
              className="w-full sm:w-64 rounded-full border border-slate-200 pl-9 pr-3 py-1.5 text-xs bg-white"
            />
          </div>
        </div>

        {/* the list */}
        {loading ? (
          <p className="text-center py-10 text-sm text-slate-400">Loading…</p>
        ) : visible.length === 0 ? (
          <div className="text-center py-12">
            <FiCalendar className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="text-sm text-slate-500">
              {items.length === 0 ? 'No permission requests yet' : 'No requests match this filter or search'}
            </p>
          </div>
        ) : (
          <ul className="space-y-3">
            {visible.map(r => {
              const st = STATUS_STYLE[r.status] || STATUS_STYLE.pending;
              const hasQr = r.status === 'approved' || qrPasses.some(qp => qp.requestId === r.id);
              return (
                <li key={r.id} className={`rounded-xl border border-slate-200 border-l-4 ${st.bar} bg-white overflow-hidden`}>
                  {/* card header: employee + status */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 pb-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="grid place-items-center w-9 h-9 rounded-full bg-amber-50 border border-amber-200 text-amber-600 shrink-0">
                        <FiUser className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-800 truncate">
                          {isAdmin && r.employee ? `${r.employee.firstName} ${r.employee.lastName}` : 'Permission request'}
                        </p>
                        <p className="text-[11px] text-slate-400 flex items-center gap-1">
                          <FiClock className="w-3 h-3" /> {fmtTime(r.startTime)} → {fmtTime(r.endTime)} · {r.hours}h
                        </p>
                      </div>
                    </div>
                    <span className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full border ${st.chip}`}>
                      {st.label}
                      {r.autoApproved && <span className="text-[9px]"><FiZap className="inline w-2.5 h-2.5" /> AI</span>}
                    </span>
                  </div>

                  {/* info grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 px-4 pb-2">
                    {[
                      { label: 'Date', value: fmtDate(r.date) },
                      { label: 'Hours', value: `${r.hours}h` },
                      { label: 'Adjusted C/O', value: r.adjustedCheckOut ? fmtTime(r.adjustedCheckOut) : '—' },
                    ].map(cell => (
                      <div key={cell.label} className="rounded-lg bg-slate-50 border border-slate-100 px-3 py-1.5">
                        <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">{cell.label}</p>
                        <p className="text-xs font-semibold text-slate-700">{cell.value}</p>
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
                    {!isAdmin && r.status === 'pending' && (
                      <>
                        <button onClick={() => startEdit(r)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-amber-600 hover:bg-amber-50">
                          <FiEdit2 className="w-3.5 h-3.5" /> Edit
                        </button>
                        <button onClick={() => cancelRequest(r.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-rose-600 hover:bg-rose-50">
                          <FiX className="w-3.5 h-3.5" /> Cancel
                        </button>
                      </>
                    )}
                    {isAdmin && r.status === 'pending' && (
                      <>
                        <button onClick={() => handleAction(r.id, 'approved')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100">
                          <FiCheckCircle className="w-3.5 h-3.5" /> Approve
                        </button>
                        <button onClick={() => handleAction(r.id, 'rejected')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 hover:bg-rose-100">
                          <FiXCircle className="w-3.5 h-3.5" /> Reject
                        </button>
                      </>
                    )}
                  </div>

                  {/* QR passes inside the card (approved / issued) */}
                  {hasQr && (
                    <div className="px-4 pb-3">
                      <SourceQrPanel
                        sourceId={r.id}
                        sourceType="hourly_permission"
                        mode="permission"
                        isAdmin={isAdmin}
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

      {/* ─── View Permission Application Modal ─── */}
      {viewTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50" onClick={() => setViewTarget(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            {/* Header */}
            <div className="flex items-start justify-between p-5 border-b border-slate-100">
              <div>
                <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                  <FiClock className="w-5 h-5 text-amber-500" /> Hourly Permission Application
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
                {isAdmin && (
                  <div className="col-span-2 sm:col-span-1">
                    <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Employee</p>
                    <p className="text-sm font-medium text-slate-800">{viewTarget.employee ? `${viewTarget.employee.firstName} ${viewTarget.employee.lastName}` : '—'}</p>
                    <p className="text-xs text-slate-400">{viewTarget.employee?.employeeId || '—'}</p>
                  </div>
                )}
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Date</p>
                  <p className="text-sm text-slate-700">{fmtDate(viewTarget.date)}</p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">From</p>
                  <p className="text-sm text-slate-700">{fmtTime(viewTarget.startTime)}</p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">To</p>
                  <p className="text-sm text-slate-700">{fmtTime(viewTarget.endTime)}</p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Duration</p>
                  <p className="text-sm text-slate-700">{viewTarget.hours} hour(s)</p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Adjusted Check-Out</p>
                  <p className="text-sm text-slate-700">{viewTarget.adjustedCheckOut ? fmtTime(viewTarget.adjustedCheckOut) : '—'}</p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Status</p>
                  <span className={`thb-badge ${
                    viewTarget.status === 'approved' ? 'thb-badge-success' :
                    viewTarget.status === 'rejected' ? 'thb-badge-error' : 'thb-badge-warning'
                  }`}>
                    {viewTarget.status}
                    {viewTarget.autoApproved && <span className="ml-1 text-[9px]"><FiZap className="inline w-2.5 h-2.5" /> AI</span>}
                  </span>
                </div>
              </div>

              {viewTarget.autoApproved && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg">
                  <p className="text-xs text-emerald-700 flex items-center gap-1">
                    <FiZap className="w-3.5 h-3.5" />
                    <strong>AI Auto-Approved:</strong> This permission met the auto-approval threshold based on your attendance history.
                  </p>
                </div>
              )}

              {/* Reason */}
              <div>
                <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">Reason</p>
                <p className="text-sm text-slate-700 bg-slate-50 rounded-lg px-3 py-2 border border-slate-100 min-h-[38px]">{viewTarget.reason || '—'}</p>
              </div>

              {/* QR pass — generate (admin) / view + extend (employee) */}
              {(viewTarget.status === 'approved' || qrPasses.some(qp => qp.requestId === viewTarget.id)) && (
                <SourceQrPanel
                  sourceId={viewTarget.id}
                  sourceType="hourly_permission"
                  mode="permission"
                  isAdmin={isAdmin}
                  passes={passesFor(viewTarget.id)}
                  onRefresh={() => void fetchQrPasses()}
                />
              )}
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
