'use client';

/**
 * Onboarding 2 — Screen 4: Policies.
 * Assigns EXISTING published policies from the company catalog (source of
 * truth: the Policy model — categories map to Employee / Leave / Attendance
 * source modules). No onboarding copies are created; the version and content
 * always come from the owning module. Employee acknowledgement reuses the
 * existing PolicyAcknowledgment record.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { FiFileText, FiPlus, FiSearch, FiExternalLink, FiBell, FiCheckCircle, FiEye } from 'react-icons/fi';
import { getAuthHeaders } from '@/lib/token-storage';
import { Onb2Header, Onb2Journey, Onb2Stat, Onb2Badge, Onb2Panel, Onb2Empty, Onb2Note, Onb2Spinner } from '@/components/onboarding2/ui';

type CatalogPolicy = { id: string; title: string; category: string; description: string | null; version: string; effectiveDate: string | null; fileUrl: string | null; fileName: string | null; sourceModule: 'employee' | 'leave' | 'attendance'; myAck?: { acknowledged: boolean; rejected: boolean; method: string; acknowledgedAt: string; version: string | null } | null };
type Assignment = { id: string; policyId: string; policyVersion: string | null; sourceModule: string; status: string; effectiveStatus?: string; acknowledgedOutsideOnb2?: boolean; ackMethod?: string | null; ackAt?: string | null; acknowledgedAt: string | null; acknowledgedVia: string | null; reminderCount: number; reminderSentAt: string | null };
type EmployeeInfo = { id: string; employeeId: string; name: string; email: string };
type Payload = { catalog: CatalogPolicy[]; assignments: Assignment[]; employee: EmployeeInfo | null; viewer: { role: string; canManage: boolean } };

const SOURCE_LABEL: Record<string, string> = { employee: 'Employee module', leave: 'Leave module', attendance: 'Attendance module' };

export default function Onboarding2PoliciesPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [moduleFilter, setModuleFilter] = useState('all');
  const [preview, setPreview] = useState<CatalogPolicy | null>(null);

  const load = useCallback(async (employeeId?: string) => {
    if (!employeeId) { toast.error('Select an employee first'); return; }
    setLoading(true);
    try {
      const res = await fetch(`/api/onboarding-2/policies?employeeId=${encodeURIComponent(employeeId)}`, { headers: getAuthHeaders() });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not load policies');
      setData(payload);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load policies');
    } finally { setLoading(false); }
  }, []);

  // Employee list comes from the dashboard API scoped to ONBOARDING employees
  // only (owner request: the Policies picker must not list the whole company).
  // The first onboarding employee is auto-selected so the catalog is
  // immediately visible.
  const [employees, setEmployees] = useState<{ id: string; code: string; name: string }[]>([]);
  const [employeesLoaded, setEmployeesLoaded] = useState(false);
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/onboarding-2/dashboard?scope=policies', { headers: getAuthHeaders() });
        const payload = await res.json();
        if (res.ok) {
          const list = (payload.employees || []).map((e: { id: string; code: string; name: string }) => ({ id: e.id, code: e.code, name: e.name }));
          setEmployees(list);
          if (list.length) void load(list[0].id);
        }
      } catch { /* the policies screen still renders; picker shows empty state */ }
      finally { setEmployeesLoaded(true); }
    })();
  }, [load]);

  const selectedId = data?.employee?.id || '';
  const selectAndLoad = async (employeeId: string) => { await load(employeeId); };

  const assignmentsByPolicy = useMemo(() => new Map((data?.assignments || []).map((a) => [a.policyId, a])), [data]);
  const filtered = useMemo(() => (data?.catalog || []).filter((p) => {
    const term = query.trim().toLowerCase();
    return (!term || `${p.title} ${p.description || ''}`.toLowerCase().includes(term)) && (moduleFilter === 'all' || p.sourceModule === moduleFilter);
  }), [data, query, moduleFilter]);

  const assignedCount = (data?.assignments || []).length;
  const awaitingCount = (data?.assignments || []).filter((a) => (a.effectiveStatus || a.status) === 'awaiting_ack' || (a.effectiveStatus || a.status) === 'rejected').length;
  const sourceCount = new Set((data?.catalog || []).map((p) => p.sourceModule)).size;
  // Acknowledged ANYWHERE (Onboarding 2 OR the Employee/Leave/Attendance
  // source modules — the read-time merge surfaces both).
  const ackedCount = (data?.assignments || []).filter((a) => (a.effectiveStatus || a.status) === 'acknowledged').length;
  const ackedInSourceOnly = (data?.catalog || []).filter((p) => !assignmentsByPolicy.get(p.id) && p.myAck?.acknowledged).length;

  const canManage = Boolean(data?.viewer?.canManage);

  const assign = async (policy: CatalogPolicy) => {
    if (!selectedId) return;
    setBusy(true);
    try {
      const res = await fetch('/api/onboarding-2/policies', {
        method: 'POST', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId: selectedId, policyId: policy.id }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not assign policy');
      toast.success(payload.message || 'Policy assigned; employee notified');
      await load(selectedId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not assign policy');
    } finally { setBusy(false); }
  };

  const patch = async (id: string, action: 'remind' | 'acknowledge') => {
    setBusy(true);
    try {
      const res = await fetch('/api/onboarding-2/policies', {
        method: 'PATCH', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Action failed');
      toast.success(payload.message || 'Updated');
      await load(selectedId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action failed');
    } finally { setBusy(false); }
  };

  return <main className="space-y-5 pb-10">
    <Onb2Header title="Policies" description="Assign existing policies from the Employee, Leave, and Attendance modules to employees in onboarding. The policy and its version always come from its source module — no onboarding duplicate is created." />
    <Onb2Journey current="policies" />

    <section aria-label="Policy summary" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <Onb2Stat label="Policies available" value={data ? data.catalog.length : '—'} detail={data ? `From ${sourceCount} source module${sourceCount === 1 ? '' : 's'}` : 'Published policies'} tone="emerald" />
      <Onb2Stat label="Assigned" value={data ? assignedCount : '—'} detail={data?.employee ? `To ${data.employee.name}` : 'Selected employee'} tone="blue" />
      <Onb2Stat label="Awaiting acknowledgement" value={data ? awaitingCount : '—'} detail="Employee action needed" tone="amber" />
      <Onb2Stat label="Acknowledged (any module)" value={data ? ackedCount : '—'} detail={ackedInSourceOnly ? `${ackedInSourceOnly} acknowledged in source module` : 'Onboarding 2 + source modules'} tone="green" />
    </section>

    <Onb2Panel
      title="Assign existing company policies"
      subtitle="Use the published policy in its source module; do not create an onboarding duplicate."
      headerExtra={<span className="inline-flex rounded-full bg-emerald-50 px-3 py-1 text-[10px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-200">Onboarding employee: {data?.employee?.name || 'None selected'}</span>}
      toolbar={<>
        <select aria-label="Select onboarding employee" value={selectedId} onChange={(e) => void selectAndLoad(e.target.value)} className="min-w-[240px] rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
          <option value="">Select onboarding employee…</option>
          {employees.map((e) => <option key={e.id} value={e.id}>{e.name} · {e.code}</option>)}
        </select>
        <label className="relative min-w-[190px] flex-1">
          <FiSearch className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search policy" aria-label="Search policies" className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-xs outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
        </label>
        <select aria-label="Filter by source module" value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
          <option value="all">All source modules</option>
          <option value="employee">Employee</option>
          <option value="leave">Leave</option>
          <option value="attendance">Attendance</option>
        </select>
      </>}
    >
      {loading ? <Onb2Spinner /> : !data?.employee ? (employeesLoaded && !employees.length ? <Onb2Empty icon={<FiFileText className="h-4 w-4" />} title="No employees in onboarding right now" hint="Only employees with an active onboarding journey appear here — hires from the Preboarding handoff, an active onboarding status, recent joiners inside the onboarding window, or employees with onboarding work in flight." /> : <Onb2Empty icon={<FiFileText className="h-4 w-4" />} title="Select an onboarding employee" hint="Pick an employee from the onboarding list to view and assign their policies." />) : !filtered.length ? <Onb2Empty icon={<FiFileText className="h-4 w-4" />} title="No published policies found" hint="Policies are created in Company → Policies (Employee module) and in the Leave / Attendance modules." /> : (
        <div className="grid gap-2.5 px-4 py-4 sm:px-5">
          {filtered.map((p) => {
            const assignment = assignmentsByPolicy.get(p.id);
            const state = assignment ? (assignment.effectiveStatus || assignment.status) : (p.myAck?.acknowledged ? 'acknowledged' : p.myAck?.rejected ? 'rejected' : undefined);
            const syncedFromModule = Boolean(assignment?.acknowledgedOutsideOnb2) || (!assignment && p.myAck?.acknowledged);
            const ackAt = assignment?.ackAt || assignment?.acknowledgedAt || (syncedFromModule && p.myAck?.acknowledgedAt);
            return <div key={p.id} className="grid items-center gap-2.5 rounded-lg border border-slate-200 p-3 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,0.7fr)_minmax(0,0.8fr)_auto]">
              <div className="min-w-0">
                <b className="block truncate text-[12px] font-semibold text-slate-900">{p.title}</b>
                <small className="block truncate text-[10px] text-slate-500">{SOURCE_LABEL[p.sourceModule]} · v{p.version}{p.effectiveDate ? ` · published ${new Date(p.effectiveDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}` : ''}</small>
              </div>
              <div>
                {state === 'acknowledged' ? <Onb2Badge tone="green">{syncedFromModule ? 'Acknowledged · synced from source module' : 'Acknowledged'}</Onb2Badge>
                  : state === 'awaiting_ack' ? <Onb2Badge tone="amber">Awaiting</Onb2Badge>
                  : state === 'rejected' ? <Onb2Badge tone="red">Rejected — re-ack needed</Onb2Badge>
                  : <Onb2Badge tone="neutral">Available</Onb2Badge>}
              </div>
              <small className="text-[10px] text-slate-500">{syncedFromModule && !assignment ? 'Not assigned in onboarding — acknowledged in its source module' : assignment ? `${data.employee?.name}${ackAt ? ` · ack ${new Date(ackAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}${assignment.reminderCount ? ` · ${assignment.reminderCount} reminder${assignment.reminderCount === 1 ? '' : 's'}` : ''}${syncedFromModule ? ' · synced' : ''}` : ''}` : 'Unassigned'}</small>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <button type="button" onClick={() => setPreview(p)} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-blue-50 px-2.5 text-[10px] font-semibold text-blue-700 hover:bg-blue-100"><FiEye className="h-3 w-3" />Preview</button>
                <a href="/company/policies" target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50"><FiExternalLink className="h-3 w-3" />View</a>
                {!assignment && canManage ? <button type="button" disabled={busy} onClick={() => void assign(p)} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-[10px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"><FiPlus className="h-3 w-3" />Assign</button> : null}
                {assignment && state !== 'acknowledged' && canManage ? <>
                  <button type="button" disabled={busy} onClick={() => void patch(assignment.id, 'remind')} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-amber-50 px-2.5 text-[10px] font-semibold text-amber-700 hover:bg-amber-100 disabled:opacity-50"><FiBell className="h-3 w-3" />Remind</button>
                  <button type="button" disabled={busy} onClick={() => void patch(assignment.id, 'acknowledge')} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-emerald-50 px-2.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"><FiCheckCircle className="h-3 w-3" />Mark ack</button>
                </> : null}
                {assignment && state !== 'acknowledged' && !canManage ? <small className="text-[10px] italic text-slate-400">Awaiting employee</small> : null}
              </div>
            </div>;
          })}
        </div>
      )}
    </Onb2Panel>

    <div className="grid gap-3 lg:grid-cols-2">
      <Onb2Note tone="blue"><b>Assignment flow.</b> 1 · Choose the source module. 2 · Assign the published policy. 3 · The employee is notified (email + in-app).</Onb2Note>
      <Onb2Note tone="green"><b>Automatic acknowledgement sync.</b> Acknowledgements flow both ways with the source modules: if the employee accepts a policy in the Employee handbook, Leave, or Attendance modules, it shows here automatically (marked &ldquo;synced from source module&rdquo;) — and accepting here writes the same standard acknowledgment record those modules read. One shared record, no duplicates.</Onb2Note>
    </div>

    {preview ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-label={`Preview ${preview.title}`}>
      <div className="w-full max-w-[560px] overflow-hidden rounded-xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5"><b className="text-sm text-slate-900">{preview.title}</b><button type="button" onClick={() => setPreview(null)} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">Close</button></div>
        <div className="px-5 py-4">
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">{SOURCE_LABEL[preview.sourceModule]} · v{preview.version}</p>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">{preview.description || 'No description provided for this policy.'}</p>
          {preview.fileUrl ? <a href={preview.fileUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:text-emerald-800"><FiFileText className="h-3.5 w-3.5" />{preview.fileName || 'Open policy document'}</a> : null}
          <Onb2Note tone="blue">This is the live policy from its source module. Assign it to the selected employee to track acknowledgement here.</Onb2Note>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          <button type="button" onClick={() => setPreview(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">Close</button>
        </div>
      </div>
    </div> : null}
  </main>;
}
