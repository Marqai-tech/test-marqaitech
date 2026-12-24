'use client';

import { Fragment, useEffect, useState, useCallback } from 'react';
import { FiClock, FiPlus, FiRefreshCw, FiZap, FiCheckCircle, FiXCircle, FiInfo, FiEye, FiX, FiEdit2 } from 'react-icons/fi';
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

      <div className="thb-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>
                {isAdmin && <th className="text-left px-4 py-3 font-semibold text-slate-700">Employee</th>}
                <th className="text-left px-4 py-3 font-semibold text-slate-700">Date</th>
                <th className="text-left px-4 py-3 font-semibold text-slate-700">From</th>
                <th className="text-left px-4 py-3 font-semibold text-slate-700">To</th>
                <th className="text-left px-4 py-3 font-semibold text-slate-700">Hours</th>
                <th className="text-left px-4 py-3 font-semibold text-slate-700">Reason</th>
                <th className="text-left px-4 py-3 font-semibold text-slate-700">Adjusted C/O</th>
                <th className="text-left px-4 py-3 font-semibold text-slate-700">Status</th>
                <th className="text-right px-4 py-3 font-semibold text-slate-700">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={isAdmin ? 9 : 8} className="text-center py-8 text-slate-400">Loading...</td></tr>
              ) : items.length === 0 ? (
                <tr><td colSpan={isAdmin ? 9 : 8} className="text-center py-12 text-slate-500">No permission requests yet</td></tr>
              ) : items.map(r => (
                <Fragment key={r.id}>
                <tr className="hover:bg-slate-50">
                  {isAdmin && <td className="px-4 py-3 text-slate-700">{r.employee ? `${r.employee.firstName} ${r.employee.lastName}` : '—'}</td>}
                  <td className="px-4 py-3 text-slate-700">{fmtDate(r.date)}</td>
                  <td className="px-4 py-3 text-slate-700">{fmtTime(r.startTime)}</td>
                  <td className="px-4 py-3 text-slate-700">{fmtTime(r.endTime)}</td>
                  <td className="px-4 py-3 text-slate-700">{r.hours}h</td>
                  <td className="px-4 py-3 text-slate-600 max-w-xs truncate">{r.reason}</td>
                  <td className="px-4 py-3 text-slate-700">{r.adjustedCheckOut ? fmtTime(r.adjustedCheckOut) : '—'}</td>
                  <td className="px-4 py-3">
                    <span className={`thb-badge ${
                      r.status === 'approved' ? 'thb-badge-success' :
                      r.status === 'rejected' ? 'thb-badge-error' : 'thb-badge-warning'
                    }`}>
                      {r.status}
                      {r.autoApproved && <span className="ml-1 text-[9px]"><FiZap className="inline w-2.5 h-2.5" /> AI</span>}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <button onClick={() => setViewTarget(r)} className="p-1.5 rounded-lg text-slate-400 hover:text-amber-600 hover:bg-amber-50 transition-colors" title="View Permission">
                        <FiEye className="w-4 h-4" />
                      </button>
                      {!isAdmin && r.status === 'pending' && (
                        <>
                          <button onClick={() => startEdit(r)} className="p-1.5 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded" title="Edit pending permission"><FiEdit2 className="w-4 h-4" /></button>
                          <button onClick={() => cancelRequest(r.id)} className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded" title="Cancel pending permission"><FiX className="w-4 h-4" /></button>
                        </>
                      )}
                      {isAdmin && r.status === 'pending' && (
                        <>
                          <button onClick={() => handleAction(r.id, 'approved')} className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded" title="Approve">
                            <FiCheckCircle className="w-4 h-4" />
                          </button>
                          <button onClick={() => handleAction(r.id, 'rejected')} className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded" title="Reject">
                            <FiXCircle className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
                {(r.status === 'approved' || qrPasses.some(qp => qp.requestId === r.id)) && (
                  <tr className="bg-violet-50/30">
                    <td colSpan={isAdmin ? 9 : 8} className="px-4 pb-3">
                      <SourceQrPanel
                        sourceId={r.id}
                        sourceType="hourly_permission"
                        mode="permission"
                        isAdmin={isAdmin}
                        passes={passesFor(r.id)}
                        onRefresh={() => void fetchQrPasses()}
                      />
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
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
