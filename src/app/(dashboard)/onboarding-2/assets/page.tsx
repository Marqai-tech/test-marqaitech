'use client';

/**
 * Onboarding 2 — Screen 2: Assets & IT.
 *
 * 2026-12-16 (owner request: "i have to select the employee from dropdown then
 * only it is showing and also no filters there i should see all employees"):
 *   • ALL employees and their assignments are visible immediately — no
 *     employee selection needed before anything renders.
 *   • Filters: employee, provisioning status, item type, handover,
 *     acknowledgement + free-text search across names/tags/assigners.
 *   • "Assign asset" opens a modal with its OWN employee picker (nothing has
 *     to be preselected on screen).
 *
 * IT Admin: works ONLY their own queue (server-enforced). HR: read-only across
 * everyone. HR Admin: assign + view all.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { FiMonitor, FiPlus, FiSearch, FiTrash2, FiCheckCircle, FiClock, FiPackage } from 'react-icons/fi';
import { getAuthHeaders } from '@/lib/token-storage';
import { Onb2Header, Onb2Journey, Onb2Stat, Onb2Badge, Onb2Panel, Onb2Empty, Onb2Note, Onb2Spinner, initials, fmtDate } from '@/components/onboarding2/ui';

type Item = {
  id: string; employeeId: string; employeeName?: string | null; employeeCode?: string | null;
  itemType: string; name: string; identifier: string | null;
  status: string; handoverStatus: string;
  dueDate: string | null; handoverAt: string | null; handoverNotes: string | null;
  assignedByName: string | null; acknowledgedAt: string | null; acknowledgedByName: string | null; acknowledgementNote: string | null;
  notes: string | null;
  asset?: { name: string; assetTag: string; category: string; brand: string | null; model: string | null } | null;
};
type EmployeeMeta = { id: string; code: string; name: string; jobTitle: string | null; department: string | null; onboarding?: boolean };
type InventoryAsset = { id: string; name: string; assetTag: string; category: string; brand: string | null; model: string | null };
type Payload = {
  items: Item[]; employees: EmployeeMeta[];
  stats: { employees: number; assigned: number; inProgress: number; completed: number };
  availableAssets?: InventoryAsset[];
  viewer: { role: string; canAssign: boolean; ownQueueOnly: boolean };
};

const ITEM_TONES: Record<string, 'green' | 'blue' | 'amber' | 'neutral'> = { completed: 'green', in_progress: 'blue', pending: 'amber' };
const ITEM_LABELS: Record<string, string> = { completed: 'Complete', in_progress: 'In progress', pending: 'Pending' };
const TYPE_LABELS: Record<string, string> = { device: 'Device', account: 'Account', access: 'Access', other: 'Other' };

type Filters = { employee: string; status: string; itemType: string; handover: string; ack: string; query: string };
const EMPTY_FILTERS: Filters = { employee: 'all', status: 'all', itemType: 'all', handover: 'all', ack: 'all', query: '' };

export default function Onboarding2AssetsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [assignOpen, setAssignOpen] = useState(false);

  // Assign form state — the employee is chosen INSIDE the modal.
  const [form, setForm] = useState({ employeeId: '', itemType: 'device', assetId: '', name: '', identifier: '', dueDate: '', notes: '' });

  /** Single bulk load: every employee + every assignment (server-scoped). */
  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/onboarding-2/assets', { headers: getAuthHeaders() });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not load assets');
      setData(payload);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load assets');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const items = useMemo(() => data?.items || [], [data]);
  const employees = useMemo(() => data?.employees || [], [data]);

  /** Employees referenced by at least one assignment (used by the picker default). */
  const employeeById = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);

  const filteredItems = useMemo(() => items.filter((i) => {
    if (filters.employee !== 'all' && i.employeeId !== filters.employee) return false;
    if (filters.status !== 'all' && i.status !== filters.status) return false;
    if (filters.itemType !== 'all' && i.itemType !== filters.itemType) return false;
    if (filters.handover === 'handed_over' && i.handoverStatus !== 'handed_over') return false;
    if (filters.handover === 'awaiting' && i.handoverStatus === 'handed_over') return false;
    if (filters.ack === 'acknowledged' && !i.acknowledgedAt) return false;
    if (filters.ack === 'awaiting' && i.acknowledgedAt) return false;
    const term = filters.query.trim().toLowerCase();
    if (term) {
      const emp = `${i.employeeName || ''} ${i.employeeCode || ''}`;
      const hay = `${emp} ${i.name} ${i.identifier || ''} ${i.asset?.assetTag || ''} ${i.asset?.name || ''} ${i.assignedByName || ''}`.toLowerCase();
      if (!hay.includes(term)) return false;
    }
    return true;
  }), [items, filters]);

  /** Group the visible items per employee; when no item-level filter is
      active, employees WITHOUT assignments stay visible as one muted line
      (owner request: "i should see all employees"). */
  const itemFiltersActive = filters.status !== 'all' || filters.itemType !== 'all' || filters.handover !== 'all' || filters.ack !== 'all' || filters.query.trim() !== '';
  const visibleEmployees = useMemo(() => {
    const scoped = filters.employee === 'all' ? employees : employees.filter((e) => e.id === filters.employee);
    const grouped = new Map<string, Item[]>();
    for (const it of filteredItems) {
      const list = grouped.get(it.employeeId) || [];
      list.push(it);
      grouped.set(it.employeeId, list);
    }
    const out: { employee: EmployeeMeta; items: Item[] }[] = [];
    for (const emp of scoped) {
      const empItems = grouped.get(emp.id);
      if (empItems?.length) out.push({ employee: emp, items: empItems });
      else if (!itemFiltersActive) out.push({ employee: emp, items: [] });
    }
    return out;
  }, [employees, filteredItems, filters.employee, itemFiltersActive]);

  const canAssign = Boolean(data?.viewer?.canAssign);
  const isIt = Boolean(data?.viewer?.ownQueueOnly);
  const availableAssets = data?.availableAssets || [];

  const openAssign = () => {
    setForm({ employeeId: '', itemType: 'device', assetId: '', name: '', identifier: '', dueDate: '', notes: '' });
    setAssignOpen(true);
  };

  const submitAssign = async () => {
    if (!form.employeeId) { toast.error('Choose the employee to assign this item to'); return; }
    if (!form.name.trim()) { toast.error('Enter the item name (or pick an inventory device)'); return; }
    setBusy(true);
    try {
      const res = await fetch('/api/onboarding-2/assets', {
        method: 'POST', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: form.employeeId,
          itemType: form.itemType,
          assetId: form.itemType === 'device' && form.assetId ? form.assetId : undefined,
          name: form.name.trim(),
          identifier: form.identifier.trim() || undefined,
          dueDate: form.dueDate || undefined,
          notes: form.notes.trim() || undefined,
        }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not assign');
      toast.success(payload.message || 'Asset assigned');
      setAssignOpen(false);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not assign');
    } finally { setBusy(false); }
  };

  const patch = async (id: string, action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const res = await fetch('/api/onboarding-2/assets', {
        method: 'PATCH', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action, ...extra }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Action failed');
      toast.success(payload.message || 'Updated');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action failed');
    } finally { setBusy(false); }
  };

  const setStatus = (item: Item) => {
    const next = item.status === 'pending' ? 'in_progress' : item.status === 'in_progress' ? 'completed' : 'pending';
    void patch(item.id, 'status', { status: next });
  };

  const removeItem = (item: Item) => {
    if (!window.confirm(`Remove "${item.name}" from ${item.employeeName || 'this employee'}?${item.asset ? ' The inventory device returns to Available.' : ''}`)) return;
    void patch(item.id, 'delete');
  };

  const resetFilters = () => setFilters(EMPTY_FILTERS);
  const filtersDirty = JSON.stringify(filters) !== JSON.stringify(EMPTY_FILTERS);

  const selectCls = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700';

  return <main className="space-y-5 pb-10">
    <Onb2Header title="Assets & IT" description="Every employee and their provisioning items are listed below — no selection needed. IT Admin works only their own assignments; HR views all; HR Admin can assign and view every employee." />
    <Onb2Journey current="assets" />

    <section aria-label="Asset summary" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <Onb2Stat label="Employees in scope" value={data?.stats.employees ?? '—'} detail="All employees with a login" />
      <Onb2Stat label="Open assignments" value={data?.stats.assigned ?? '—'} detail="Across assets and access" tone="amber" />
      <Onb2Stat label="In progress" value={data?.stats.inProgress ?? '—'} detail="Being provisioned" tone="blue" />
      <Onb2Stat label="Completed" value={data?.stats.completed ?? '—'} detail="Provisioning done" tone="emerald" />
    </section>

    <Onb2Note tone="green">
      <b>Role permissions.</b> IT Admin: assign and see only your own assignments. HR: view all assignment status (read-only). HR Admin: assign and view every employee&rsquo;s assets.
      {isIt ? ' You are viewing as IT Admin — this is your queue.' : ''}
    </Onb2Note>

    <Onb2Panel
      title="Employee provisioning tracker"
      subtitle={itemFiltersActive
        ? 'Filtered view — employees without matching assignments are hidden.'
        : 'Showing every employee. Items appear under each employee; use the filters to narrow down.'}
      headerExtra={canAssign ? <button type="button" onClick={openAssign} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 text-xs font-bold text-white hover:bg-emerald-700"><FiPlus className="h-4 w-4" />Assign asset</button> : null}
      toolbar={<>
        <select aria-label="Filter by employee" value={filters.employee} onChange={(e) => setFilters({ ...filters, employee: e.target.value })} className={`min-w-[210px] ${selectCls}`}>
          <option value="all">All employees ({employees.length})</option>
          {employees.map((e) => <option key={e.id} value={e.id}>{e.name} · {e.code}</option>)}
        </select>
        <select aria-label="Filter by status" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })} className={selectCls}>
          <option value="all">All statuses</option>
          <option value="pending">Pending</option>
          <option value="in_progress">In progress</option>
          <option value="completed">Completed</option>
        </select>
        <select aria-label="Filter by item type" value={filters.itemType} onChange={(e) => setFilters({ ...filters, itemType: e.target.value })} className={selectCls}>
          <option value="all">All types</option>
          <option value="device">Device</option>
          <option value="account">Account</option>
          <option value="access">Access</option>
          <option value="other">Other</option>
        </select>
        <select aria-label="Filter by handover" value={filters.handover} onChange={(e) => setFilters({ ...filters, handover: e.target.value })} className={selectCls}>
          <option value="all">Handover: all</option>
          <option value="awaiting">Awaiting handover</option>
          <option value="handed_over">Handed over</option>
        </select>
        <select aria-label="Filter by acknowledgement" value={filters.ack} onChange={(e) => setFilters({ ...filters, ack: e.target.value })} className={selectCls}>
          <option value="all">Acknowledgement: all</option>
          <option value="awaiting">Awaiting acknowledgement</option>
          <option value="acknowledged">Acknowledged</option>
        </select>
        <label className="relative min-w-[170px] flex-1">
          <FiSearch className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={filters.query} onChange={(e) => setFilters({ ...filters, query: e.target.value })} placeholder="Search employee, item, tag…" aria-label="Search assets" className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-xs outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
        </label>
        {filtersDirty ? <button type="button" onClick={resetFilters} className="min-h-8 rounded-lg border border-slate-200 px-2.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50">Reset</button> : null}
        <span className="whitespace-nowrap text-xs text-slate-500">{filteredItems.length} item{filteredItems.length === 1 ? '' : 's'}</span>
      </>}
    >
      {loading ? <Onb2Spinner /> : !visibleEmployees.length ? (
        <Onb2Empty icon={<FiMonitor className="h-4 w-4" />} title="No employees match the current filters" hint="Reset the filters, or assign the first asset with the button above." />
      ) : (
        <div className="grid gap-3 px-4 py-4 sm:px-5">
          {visibleEmployees.map(({ employee, items: empItems }) => (
            <div key={employee.id} className="overflow-hidden rounded-xl border border-slate-200">
              <div className="flex items-center gap-2.5 border-b border-slate-100 bg-slate-50/70 px-3.5 py-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-50 text-[10px] font-bold text-emerald-700">{initials(employee.name)}</span>
                <div className="min-w-0 flex-1">
                  <b className="flex items-center gap-2 truncate text-[13px] font-semibold text-slate-900">
                    {employee.name} · {employee.code}
                    {employee.onboarding ? <span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[9px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-200">Onboarding journey</span> : null}
                  </b>
                  <small className="block truncate text-[11px] text-slate-500">{employee.jobTitle || '—'} · {employee.department || '—'}</small>
                </div>
                {empItems.length ? <span className="whitespace-nowrap rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-slate-600 ring-1 ring-inset ring-slate-200">{empItems.length} item{empItems.length === 1 ? '' : 's'}</span>
                  : <small className="whitespace-nowrap text-[10px] italic text-slate-400">No assets assigned yet</small>}
              </div>
              {empItems.length ? <div className="grid gap-2 p-2.5">
                {empItems.map((item) => (
                  <div key={item.id} className="grid items-center gap-2.5 rounded-lg border border-slate-200 bg-white p-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.9fr)_auto]">
                    <div className="min-w-0"><b className="block truncate text-[12px] font-semibold text-slate-900">{item.name}{item.itemType !== 'other' ? <span className="ml-1.5 text-[9px] font-bold uppercase tracking-wide text-slate-400">{TYPE_LABELS[item.itemType] || item.itemType}</span> : null}</b>
                      <small className="block truncate text-[10px] text-slate-500">{item.identifier || item.asset?.assetTag || (item.itemType === 'account' ? 'Account setup' : item.itemType === 'access' ? 'Access provisioning' : 'Company asset')}{item.dueDate ? ` · due ${fmtDate(item.dueDate)}` : ''}</small></div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Onb2Badge tone={ITEM_TONES[item.status] || 'neutral'}>{ITEM_LABELS[item.status] || item.status}</Onb2Badge>
                      <small className="text-[10px] text-slate-500">{item.handoverStatus === 'handed_over' ? `Handed over ${fmtDate(item.handoverAt)}` : 'Handover pending'}{item.acknowledgedAt ? ' · Acknowledged' : ''}</small>
                    </div>
                    <small className="truncate text-[10px] text-slate-600">{item.assignedByName ? `Owner: ${item.assignedByName}` : 'Owner: —'}</small>
                    {canAssign ? <div className="flex flex-wrap items-center justify-end gap-1.5">
                      {item.status !== 'completed' ? <button type="button" disabled={busy} onClick={() => setStatus(item)} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-blue-50 px-2.5 text-[10px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50">{item.status === 'pending' ? <><FiClock className="h-3 w-3" />Start</> : <><FiCheckCircle className="h-3 w-3" />Complete</>}</button> : null}
                      {item.handoverStatus !== 'handed_over' && item.status === 'completed' ? <button type="button" disabled={busy} onClick={() => void patch(item.id, 'handover')} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-emerald-50 px-2.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"><FiPackage className="h-3 w-3" />Record handover</button> : null}
                      {!item.acknowledgedAt ? <button type="button" disabled={busy} onClick={() => void patch(item.id, 'acknowledge')} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-slate-100 px-2.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50">Mark acknowledged</button> : null}
                      <button type="button" disabled={busy} onClick={() => removeItem(item)} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-rose-50 px-2.5 text-[10px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"><FiTrash2 className="h-3 w-3" /></button>
                    </div> : <small className="text-right text-[10px] italic text-slate-400">Read-only</small>}
                  </div>
                ))}
              </div> : null}
            </div>
          ))}
        </div>
      )}
    </Onb2Panel>

    {assignOpen ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-label="Assign asset">
      <div className="w-full max-w-[560px] overflow-hidden rounded-xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5"><b className="text-sm text-slate-900">Assign asset</b><button type="button" onClick={() => setAssignOpen(false)} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">Close</button></div>
        <div className="grid gap-3 px-5 py-4">
          <label className="text-[11px] font-bold text-slate-600">Employee
            <select value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal text-slate-800">
              <option value="">Select employee…</option>
              {employees.map((e) => <option key={e.id} value={e.id}>{e.name} · {e.code}{e.department ? ` · ${e.department}` : ''}</option>)}
            </select>
          </label>
          <label className="text-[11px] font-bold text-slate-600">Item type
            <select value={form.itemType} onChange={(e) => setForm({ ...form, itemType: e.target.value, assetId: '', name: '' })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal text-slate-800">
              <option value="device">Device (from inventory)</option>
              <option value="account">Account (email, SSO…)</option>
              <option value="access">Access (VPN, tools…)</option>
              <option value="other">Other</option>
            </select>
          </label>
          {form.itemType === 'device' ? (
            availableAssets.length ? <label className="text-[11px] font-bold text-slate-600">Inventory device
              <select value={form.assetId} onChange={(e) => { const a = availableAssets.find((x) => x.id === e.target.value); setForm({ ...form, assetId: e.target.value, name: a ? a.name : form.name, identifier: a ? `${a.assetTag}${a.brand || a.model ? ` · ${[a.brand, a.model].filter(Boolean).join(' ')}` : ''}` : form.identifier }); }} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal text-slate-800">
                <option value="">Select from available assets…</option>
                {availableAssets.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.assetTag}</option>)}
              </select>
            </label> : <Onb2Note tone="blue">No available inventory devices. Pick &ldquo;Other / Account / Access&rdquo; or add devices in the Assets module first.</Onb2Note>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-[11px] font-bold text-slate-600">Item name
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Corporate email, Laptop" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
            </label>
            <label className="text-[11px] font-bold text-slate-600">Identifier (tag / email / label)
              <input value={form.identifier} onChange={(e) => setForm({ ...form, identifier: e.target.value })} placeholder="e.g. LT-2048 · Dell Latitude" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
            </label>
          </div>
          <label className="text-[11px] font-bold text-slate-600">Due / handover date
            <input type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
          </label>
          <label className="text-[11px] font-bold text-slate-600">Notes
            <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} placeholder="Provisioning details (optional)" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
          </label>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          <button type="button" onClick={() => setAssignOpen(false)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
          <button type="button" onClick={() => void submitAssign()} disabled={busy} className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50">{busy ? 'Assigning…' : 'Assign'}</button>
        </div>
      </div>
    </div> : null}
  </main>;
}
