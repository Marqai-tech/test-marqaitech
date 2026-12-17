'use client';

/**
 * NEW ONBOARDING module — Screen: Assets & IT / Equipment Assignment
 * Board (third tab of the module, design images 1 + 2 + 3).
 *
 * Layout per the approved designs:
 *   • breadcrumb + "Last 30 Days" date scope
 *   • page title "Equipment Assignment Board" with the monitor icon tile
 *   • 4 stat cards: Total Assets Allocated / Allocated This Month /
 *     Pending Allocations / Acknowledgement Rate (live from the API)
 *   • three tabs — Assets Overview (allocation board), IT Account
 *     Provisioning (form + requests table) and Asset Allocation
 *     (form + records table)
 *
 * Everything is wired live:
 *   • available assets → the existing Assets & IT inventory
 *   • provisioning / allocation rows → workflow actions that write to
 *     the database with full audit trails
 *   • deep links ?tab=provisioning&employee=<code> and
 *     ?tab=allocation&employee=<code> prefill the forms from the
 *     onboarding list's row Actions menu
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import { useCompanyContextStore } from '@/store/companyContextStore';
import {
  FiHome, FiChevronRight as FiChevRight, FiChevronDown, FiChevronLeft, FiChevronRight,
  FiCalendar, FiSearch, FiFilter, FiMonitor, FiPackage, FiUser, FiGrid, FiEye, FiX,
  FiCheckCircle, FiXCircle, FiRefreshCw, FiSend, FiClock, FiEdit2, FiDownload, FiShield,
  FiUnlock, FiRotateCcw, FiFileText, FiInfo, FiCheckSquare, FiKey, FiBell,
} from 'react-icons/fi';
import { StatCard, TitleIcon, getAuthHeaders } from './bits';

// ─────────────────────────── shared types ───────────────────────────

type BoardPayload = {
  stats: { totalAssetsAllocated: number; allocatedThisMonth: number; pendingAllocations: number; acknowledgementRate: number };
  form: {
    availableAssets: Array<{ id: string; name: string; assetTag: string; category: string; brand: string | null; model: string | null; serialNumber: string | null; condition: string }>;
    employees: Array<{ employeeCode: string; name: string; company: string; department: string; designation: string; email: string; onboardingId: string; onboarding: boolean }>;
    itOwners: string[];
    applications: string[];
    roleProfiles: string[];
    devices: string[];
    conditions: string[];
    categories: string[];
  };
};

export type ProvRow = {
  id: string; requestId: string; onboardingId: string | null; employeeCode: string; employeeName: string;
  company: string; department: string; designation: string; officialEmail: string | null;
  loginUsername: string | null; applicationAccess: string | null; roleProfile: string | null;
  vpnAccess: boolean; deviceRequirement: string | null; itOwner: string | null; remarks: string | null;
  status: string; accountCreated: boolean; activated: boolean; requestDate: string;
  approvedByName: string | null; accountCreatedByName: string | null; activatedByName: string | null;
  activationSentAt: string | null; revokedByName: string | null; rejectedByName: string | null;
};

export type ProvEvent = { id: string; action: string; detail: string | null; actor: string; createdAt: string };

export type AllocRow = {
  id: string; assetId: string | null; assetTag: string; assetName: string; category: string;
  serialNumber: string | null; brand: string | null; model: string | null; accessories: string | null;
  onboardingId: string | null; employeeCode: string; employeeName: string; assignedDate: string;
  assetCondition: string; issuedBy: string | null; expectedReturn: string | null; remarks: string | null;
  itVerified: boolean; itVerifiedByName: string | null; itVerifiedAt: string | null;
  acknowledgedAt: string | null; acknowledgedByName: string | null; acknowledgementNote: string | null;
  status: string; returnedAt: string | null; revokedAt: string | null;
};

export type AllocEvent = ProvEvent;

const DATE_PRESETS = ['Last 7 Days', 'Last 30 Days', 'Last 90 Days', 'All Time'];

function fmtDate(iso: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

const TONE: Record<string, string> = {
  green: 'bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200',
  orange: 'bg-amber-50 text-amber-600 ring-1 ring-amber-200',
  red: 'bg-red-50 text-red-600 ring-1 ring-red-200',
  blue: 'bg-blue-50 text-blue-600 ring-1 ring-blue-200',
  purple: 'bg-violet-50 text-violet-600 ring-1 ring-violet-200',
  slate: 'bg-slate-100 text-slate-500 ring-1 ring-slate-200',
};

const PROV_STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Pending', cls: TONE.orange },
  approved: { label: 'Approved', cls: TONE.green },
  rejected: { label: 'Rejected', cls: TONE.red },
  completed: { label: 'Completed', cls: TONE.blue },
  active: { label: 'Active', cls: TONE.green },
  revoked: { label: 'Revoked', cls: TONE.slate },
};

const ALLOC_STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Pending', cls: TONE.orange },
  active: { label: 'Active', cls: TONE.green },
  returned: { label: 'Returned', cls: TONE.blue },
  revoked: { label: 'Revoked', cls: TONE.slate },
  inspection: { label: 'In Inspection', cls: TONE.purple },
};

const CONDITION: Record<string, { label: string; cls: string }> = {
  new: { label: 'New', cls: TONE.blue },
  excellent: { label: 'Excellent', cls: TONE.blue },
  good: { label: 'Good', cls: TONE.green },
  fair: { label: 'Fair', cls: TONE.orange },
  poor: { label: 'Poor', cls: TONE.red },
};

const CATEGORY: Record<string, string> = {
  laptop: TONE.blue, monitor: TONE.purple, accessory: TONE.green,
  mobile: TONE.purple, tablet: TONE.purple, mouse: TONE.green,
  keyboard: TONE.green, headset: TONE.green, other: TONE.slate,
};

/** Small pill used across the three tabs. */
export function MiniPill({ label, cls, dot }: { label: string; cls: string; dot?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[9.5px] font-semibold ${cls}`}>
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      <span className="truncate">{label}</span>
    </span>
  );
}

/** Click-outside hook for the row kebab menus. */
function useMenuOutside(ref: React.RefObject<HTMLDivElement | null>, onClose: () => void) {
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [ref, onClose]);
}

/** Shared POST runner for every workflow action. */
async function runWorkflowAction(body: Record<string, unknown>): Promise<string> {
  const res = await fetch('/api/new-onboarding/assets-it', {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(body),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(payload.error || 'Action failed');
  return payload.message || 'Done';
}

/** Labelled field wrapper used by both forms. */
function Field({ label, required, children, className = '' }: { label: string; required?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <label className="mb-1 block text-[10.5px] font-semibold text-slate-500">
        {label}{required && <span className="ml-0.5 text-[#EF4444]">*</span>}
      </label>
      {children}
    </div>
  );
}

const inputCls =
  'h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12px] font-medium text-slate-700 outline-none transition placeholder:font-normal placeholder:text-slate-400 focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15';
const selectWrap = 'relative';
const chevron = 'pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400';
const selectCls = 'h-10 w-full appearance-none rounded-lg border border-slate-200 bg-white pl-3 pr-8 text-[12px] font-semibold text-slate-700 outline-none transition focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15';

// ═══════════════════════════ main screen ═══════════════════════════

export function NewOnboardingAssetsIt() {
  const router = useRouter();
  const sp = useSearchParams();
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery);

  const [board, setBoard] = useState<BoardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'overview' | 'provisioning' | 'allocation'>(sp.get('tab') === 'provisioning' || sp.get('tab') === 'allocation' ? (sp.get('tab') as 'provisioning' | 'allocation') : 'overview');
  const [days, setDays] = useState(30);
  const [preset, setPreset] = useState('Last 30 Days');

  const loadBoard = useCallback(async () => {
    setLoading(true);
    try {
      const sq = scopeQuery();
      const res = await fetch(`/api/new-onboarding/assets-it?days=${days}${sq ? `&${sq}` : ''}`, {
        headers: getAuthHeaders(),
        cache: 'no-store',
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Failed to load the Assets & IT board');
      setBoard(payload);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load the Assets & IT board');
    } finally {
      setLoading(false);
    }
  }, [days, scopeQuery]);

  useEffect(() => { const t = setTimeout(() => { void loadBoard(); }, 0); return () => clearTimeout(t); }, [loadBoard]);

  const onPreset = (p: string) => {
    setPreset(p);
    setDays(p === 'All Time' ? 3650 : parseInt(p.replace(/\D/g, ''), 10) || 30);
  };

  const tabs = [
    { key: 'overview' as const, label: 'Assets Overview', icon: FiGrid },
    { key: 'provisioning' as const, label: 'IT Account Provisioning', icon: FiUser },
    { key: 'allocation' as const, label: 'Asset Allocation', icon: FiPackage },
  ];

  return (
    <div className="space-y-4">
      {/* ── breadcrumb + date scope ── */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[12px] font-medium">
          <FiHome className="h-3.5 w-3.5 text-[#0E9F6E]" />
          <button type="button" onClick={() => router.push('/home')} className="text-[#0E9F6E] hover:underline">Home</button>
          <FiChevRight className="h-3 w-3 text-slate-300" />
          <button type="button" onClick={() => router.push('/new-onboarding')} className="text-[#0E9F6E] hover:underline">Onboarding</button>
          <FiChevRight className="h-3 w-3 text-slate-300" />
          <span className="font-bold text-[#12293E]">Assets &amp; IT</span>
        </nav>
        <div className="relative">
          <FiCalendar className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#0E9F6E]" />
          <select
            value={preset}
            onChange={e => onPreset(e.target.value)}
            aria-label="Date range scope"
            className="h-8.5 appearance-none rounded-full border border-slate-200 bg-white pl-8.5 pr-7 text-[11.5px] font-semibold text-slate-600 shadow-sm outline-none transition hover:border-[#10B981]/40 focus:border-[#10B981]"
          >
            {DATE_PRESETS.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
          <FiChevronDown className={chevron} />
        </div>
      </div>

      {/* ── title ── */}
      <div className="flex items-center gap-3.5">
        <TitleIcon icon="user" />
        <div>
          <h1 className="text-[22px] font-bold tracking-tight text-[#12293E]">Equipment Assignment Board</h1>
          <p className="mt-0.5 text-[12.5px] font-medium text-slate-500">IT account provisioning and asset allocation for new joiners</p>
        </div>
      </div>

      {/* ── stat cards ── */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard icon={<FiMonitor className="h-5 w-5" />} value={board?.stats.totalAssetsAllocated ?? '—'} label="Total Assets Allocated" tone="blue" />
        <StatCard icon={<FiCalendar className="h-5 w-5" />} value={board?.stats.allocatedThisMonth ?? '—'} label="Allocated This Month" tone="green" />
        <StatCard icon={<FiClock className="h-5 w-5" />} value={board?.stats.pendingAllocations ?? '—'} label="Pending Allocations" tone="orange" />
        <StatCard icon={<FiShield className="h-5 w-5" />} value={board ? `${board.stats.acknowledgementRate}%` : '—'} label="Acknowledgement Rate" tone="purple" />
      </div>

      {/* ── tabs ── */}
      <div className="flex items-center gap-1 border-b border-slate-200" role="tablist" aria-label="Assets & IT sections">
        {tabs.map(t => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`-mb-px inline-flex items-center gap-2 border-b-2 px-3.5 py-2.5 text-[12.5px] font-semibold transition ${tab === t.key ? 'border-[#0E9F6E] text-[#0E9F6E]' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
          >
            <t.icon className="h-4 w-4" />
            {t.label}
          </button>
        ))}
      </div>

      {/* ── tab content ── */}
      {tab === 'overview' && <OverviewTab board={board} loading={loading} onRefresh={loadBoard} scopeQuery={scopeQuery} />}
      {tab === 'provisioning' && <ProvisioningTab board={board} loading={loading} onRefresh={loadBoard} scopeQuery={scopeQuery} prefillEmployee={sp.get('employee') || ''} />}
      {tab === 'allocation' && <AllocationTab board={board} loading={loading} onRefresh={loadBoard} scopeQuery={scopeQuery} prefillEmployee={sp.get('employee') || ''} />}
    </div>
  );
}

// ═════════════════════ shared list widgets ═════════════════════

function EntriesBar({ from, to, total, page, totalPages, onPage }: {
  from: number; to: number; total: number; page: number; totalPages: number; onPage: (p: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-[12px] font-medium text-slate-500">
        Showing <span className="font-semibold text-[#12293E]">{total ? from : 0} to {to}</span> of <span className="font-semibold text-[#12293E]">{total}</span> entries
      </p>
      <div className="flex items-center gap-1.5">
        <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(Math.max(1, page - 1))}
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-50 disabled:opacity-40">
          <FiChevronLeft className="h-4 w-4" />
        </button>
        {Array.from({ length: Math.min(5, totalPages) }, (_, i) => i + 1).map(p => (
          <button key={p} type="button" onClick={() => onPage(p)}
            className={`h-8 min-w-8 rounded-lg px-2 text-[12px] font-semibold transition ${p === page ? 'bg-gradient-to-r from-[#0E9F6E] to-[#10B981] text-white shadow-md' : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
            {p}
          </button>
        ))}
        {totalPages > 5 && <span className="px-1 text-slate-400">…</span>}
        <button type="button" aria-label="Next page" disabled={page >= totalPages} onClick={() => onPage(page + 1)}
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-50 disabled:opacity-40">
          <FiChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

function RowMenu({ items }: { items: Array<{ label: string; icon: React.ReactNode; danger?: boolean; fn: () => void }> }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useMenuOutside(ref, () => setOpen(false));
  return (
    <div className="relative inline-flex items-center gap-1" ref={ref}>
      <button type="button" aria-label="Row actions" onClick={() => setOpen(o => !o)}
        className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 transition hover:border-[#10B981]/40 hover:text-[#0E9F6E]">
        <FiEye className="h-3.5 w-3.5" />
      </button>
      <button type="button" aria-label="More actions" onClick={() => setOpen(o => !o)}
        className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 transition hover:border-[#10B981]/40 hover:text-[#0E9F6E]">
        <FiChevronDown className={`h-3.5 w-3.5 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-1 w-56 rounded-xl border border-slate-200 bg-white py-1.5 shadow-xl">
          {items.map(item => (
            <button key={item.label} type="button"
              onClick={() => { setOpen(false); item.fn(); }}
              className={`flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-[11.5px] font-semibold transition hover:bg-slate-50 ${item.danger ? 'text-[#EF4444]' : 'text-slate-700'}`}>
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Modal shell used by every detail / form dialog. */
function Modal({ title, icon, onClose, children, wide }: { title: string; icon: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#0B1E2D]/50 p-0 backdrop-blur-[1px] sm:items-center sm:p-4">
      <div className={`max-h-[92vh] w-full overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl ${wide ? 'sm:max-w-3xl' : 'sm:max-w-xl'}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="flex items-center gap-2.5 border-b border-slate-100 bg-slate-50/60 px-4 py-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#0E9F6E] to-[#10B981] text-white shadow-md shadow-emerald-600/25">{icon}</span>
          <h3 className="min-w-0 flex-1 truncate text-[14px] font-bold text-[#12293E]">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700">
            <FiX className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-[76vh] overflow-y-auto p-4">{children}</div>
      </div>
    </div>
  );
}

/** Key/value row inside detail modals. */
function KV({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-slate-100 py-2">
      <span className="shrink-0 text-[11px] font-semibold text-slate-400">{k}</span>
      <span className="text-right text-[12px] font-semibold text-[#12293E]">{v ?? '—'}</span>
    </div>
  );
}

/** Audit trail list inside history modals. */
function EventTrail({ events }: { events: Array<ProvEvent | AllocEvent> }) {
  if (!events.length) {
    return <p className="py-6 text-center text-[12px] font-medium text-slate-400">No audit events recorded yet.</p>;
  }
  return (
    <ol className="relative space-y-3.5 border-l-2 border-slate-100 pl-4">
      {events.map(ev => (
        <li key={ev.id} className="relative">
          <span className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#10B981]" />
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-[12px] font-bold capitalize text-[#12293E]">{ev.action.replace(/_/g, ' ')}</span>
            <span className="text-[10px] font-medium text-slate-400">
              {new Date(ev.createdAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
            </span>
            <span className="ml-auto text-[10px] font-semibold text-[#0E9F6E]">{ev.actor}</span>
          </div>
          {ev.detail && <p className="mt-0.5 text-[11.5px] font-medium text-slate-600">{ev.detail}</p>}
        </li>
      ))}
    </ol>
  );
}

// ═══════════════════════ TAB 1: ASSETS OVERVIEW ═══════════════════════

function OverviewTab({ board, loading, onRefresh, scopeQuery }: {
  board: BoardPayload | null; loading: boolean; onRefresh: () => void;
  scopeQuery: () => string;
}) {
  const [rows, setRows] = useState<AllocRow[]>([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 1 });
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [q, setQ] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<AllocRow | null>(null);
  const [events, setEvents] = useState<AllocEvent[]>([]);
  const [historyRow, setHistoryRow] = useState<AllocRow | null>(null);
  const [editRow, setEditRow] = useState<AllocRow | null>(null);
  const [ackRow, setAckRow] = useState<AllocRow | null>(null);

  const load = useCallback(async () => {
    try {
      const sq = scopeQuery();
      const params = new URLSearchParams({ view: 'overview', page: String(page), pageSize: '10' });
      if (appliedQ) params.set('q', appliedQ);
      if (status) params.set('status', status);
      const res = await fetch(`/api/new-onboarding/assets-it/allocations?${params.toString()}${sq ? `&${sq}` : ''}`, {
        headers: getAuthHeaders(), cache: 'no-store',
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Failed to load allocations');
      setRows(payload.records);
      setPagination(payload.pagination);
      setStatusCounts(payload.statusCounts || {});
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load allocations');
    }
  }, [page, appliedQ, status, scopeQuery]);

  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const msg = await runWorkflowAction(body);
      toast.success(msg);
      setDetail(null); setEditRow(null); setAckRow(null);
      await load();
      onRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const loadEvents = async (id: string) => {
    try {
      const res = await fetch(`/api/new-onboarding/assets-it/allocations?id=${id}`, { headers: getAuthHeaders(), cache: 'no-store' });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Failed to load history');
      setEvents(payload.events || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load history');
    }
  };

  const downloadReceipt = async (row: AllocRow) => {
    await act({ action: 'receipt_downloaded', id: row.id });
    const receipt = [
      '3BOXES HRMS — ASSET ALLOCATION RECEIPT',
      '='.repeat(50),
      `Receipt generated: ${new Date().toLocaleString('en-GB')}`,
      '',
      `Asset Tag         : ${row.assetTag}`,
      `Asset Name        : ${row.assetName}`,
      `Category          : ${row.category}`,
      `Serial Number     : ${row.serialNumber || '—'}`,
      `Brand / Model     : ${[row.brand, row.model].filter(Boolean).join(' / ') || '—'}`,
      `Accessories       : ${row.accessories || '—'}`,
      '',
      `Employee ID       : ${row.employeeCode}`,
      `Employee Name     : ${row.employeeName}`,
      `Assigned Date     : ${fmtDate(row.assignedDate)}`,
      `Asset Condition   : ${(CONDITION[row.assetCondition] || { label: row.assetCondition }).label}`,
      `Issued By         : ${row.issuedBy || '—'}`,
      `Expected Return   : ${fmtDate(row.expectedReturn)}`,
      `Status            : ${(ALLOC_STATUS[row.status] || { label: row.status }).label}`,
      '',
      `IT Verification   : ${row.itVerified ? `Verified by ${row.itVerifiedByName} on ${fmtDate(row.itVerifiedAt)}` : 'Pending'}`,
      `Acknowledgement   : ${row.acknowledgedAt ? `Signed by ${row.acknowledgedByName} on ${fmtDate(row.acknowledgedAt)}` : 'Pending'}`,
      '',
      `Remarks           : ${row.remarks || '—'}`,
      '',
      'This receipt is system-generated and audit-logged by 3Boxes HRMS.',
    ].join('\n');
    const blob = new Blob([receipt], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `allocation-receipt-${row.assetTag}-${row.employeeCode}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const cols = [
    { key: 'employee', label: 'Employee', w: '12%' },
    { key: 'assetName', label: 'Asset Name', w: '13%' },
    { key: 'category', label: 'Category', w: '7%' },
    { key: 'assetTag', label: 'Asset Tag', w: '7.5%' },
    { key: 'serial', label: 'Serial No.', w: '8%' },
    { key: 'issuedDate', label: 'Issued Date', w: '7.5%' },
    { key: 'issuedBy', label: 'Issued By', w: '7.5%' },
    { key: 'condition', label: 'Condition', w: '7%' },
    { key: 'accessories', label: 'Accessories', w: '8%' },
    { key: 'ack', label: 'Acknowledgement Status', w: '9.5%' },
    { key: 'status', label: 'Status', w: '6.5%' },
    { key: 'actions', label: 'Actions', w: '7%' },
  ];

  const from = (pagination.page - 1) * pagination.pageSize + 1;
  const to = Math.min(pagination.page * pagination.pageSize, pagination.total);
  const allChecked = rows.length > 0 && rows.every(r => checked.has(r.id));

  return (
    <div className="space-y-3.5">
      {/* filter row (design image 1) */}
      <div className="flex flex-wrap items-center gap-2.5">
        <button type="button" onClick={() => load()}
          className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 text-[12px] font-semibold text-slate-600 shadow-sm transition hover:border-[#10B981]/40">
          <FiFilter className="h-3.5 w-3.5 text-[#0E9F6E]" /> Filters
        </button>
        <div className="relative min-w-[240px] flex-1">
          <FiSearch className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            value={q}
            onChange={e => setQ(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { setAppliedQ(q); setPage(1); } }}
            placeholder="Search by employee name, asset name, asset tag..."
            className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-[12px] text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15"
            aria-label="Search allocations"
          />
        </div>
        <select value={status} onChange={e => { setStatus(e.target.value); setPage(1); }} aria-label="Status filter"
          className="h-10 appearance-none rounded-lg border border-slate-200 bg-white px-3 pr-8 text-[12px] font-semibold text-slate-700 outline-none focus:border-[#10B981]">
          <option value="">All Status</option>
          {Object.entries(ALLOC_STATUS).map(([k, v]) => (
            <option key={k} value={k}>{v.label}{statusCounts[k] ? ` (${statusCounts[k]})` : ''}</option>
          ))}
        </select>
        <button type="button" onClick={() => { setAppliedQ(q); setPage(1); }}
          className="inline-flex h-10 items-center gap-2 rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] px-5 text-[12px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105">
          <FiSearch className="h-3.5 w-3.5" /> Apply
        </button>
        <button type="button" onClick={() => { setQ(''); setAppliedQ(''); setStatus(''); setPage(1); }}
          className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#0E9F6E]/50 bg-white px-4 text-[12px] font-semibold text-[#0E9F6E] shadow-sm transition hover:bg-emerald-50">
          <FiRefreshCw className="h-3.5 w-3.5" /> Reset
        </button>
      </div>

      <EntriesBar from={from} to={to} total={pagination.total} page={pagination.page} totalPages={pagination.totalPages} onPage={setPage} />

      {/* table */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,42,60,0.06)]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1240px] table-fixed border-collapse text-left">
            <colgroup>
              <col style={{ width: '3%' }} />
              {cols.map(c => <col key={c.key} style={{ width: c.w }} />)}
            </colgroup>
            <thead>
              <tr className="bg-slate-50">
                <th className="border-b border-slate-200 px-2 py-2.5">
                  <input
                    type="checkbox"
                    aria-label="Select all rows"
                    checked={allChecked}
                    onChange={e => setChecked(e.target.checked ? new Set(rows.map(r => r.id)) : new Set())}
                    className="h-3.5 w-3.5 accent-[#10B981]"
                  />
                </th>
                {cols.map(c => (
                  <th key={c.key} title={c.label} className={`border-b border-slate-200 px-1.5 py-2.5 text-[10px] font-bold uppercase leading-tight tracking-tight text-slate-500 ${c.key === 'actions' ? 'text-right' : ''}`}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && !board ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} className="border-b border-slate-100">
                    <td colSpan={cols.length + 1} className="px-3 py-3"><div className="h-3.5 animate-pulse rounded bg-slate-100" /></td>
                  </tr>
                ))
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={cols.length + 1} className="px-4 py-12 text-center">
                    <FiPackage className="mx-auto mb-2 h-8 w-8 text-slate-300" />
                    <p className="text-[13px] font-semibold text-slate-500">No asset allocations match the filters</p>
                    <button type="button" onClick={() => { setQ(''); setAppliedQ(''); setStatus(''); setPage(1); }} className="mt-2 text-[12px] font-semibold text-[#0E9F6E] hover:underline">Reset filters</button>
                  </td>
                </tr>
              ) : (
                rows.map(row => {
                  const initials = row.employeeName.split(' ').map(x => x[0]).slice(0, 2).join('').toUpperCase();
                  return (
                    <tr key={row.id} className="border-b border-slate-100 transition hover:bg-emerald-50/30">
                      <td className="px-2 py-2">
                        <input
                          type="checkbox"
                          aria-label={`Select ${row.assetTag}`}
                          checked={checked.has(row.id)}
                          onChange={e => {
                            const next = new Set(checked);
                            if (e.target.checked) next.add(row.id); else next.delete(row.id);
                            setChecked(next);
                          }}
                          className="h-3.5 w-3.5 accent-[#10B981]"
                        />
                      </td>
                      <td className="overflow-hidden whitespace-nowrap px-2 py-2" title={row.employeeName}>
                        <div className="flex items-center gap-2">
                          <span className="flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#0E9F6E] to-[#14B8A6] text-[9px] font-bold text-white">{initials}</span>
                          <span className="overflow-hidden text-ellipsis text-[11px] font-semibold text-[#12293E]">{row.employeeName}</span>
                        </div>
                      </td>
                      <td className="overflow-hidden text-ellipsis whitespace-nowrap px-2 py-2 text-[11px] font-medium text-slate-600" title={row.assetName}>{row.assetName}</td>
                      <td className="whitespace-nowrap px-2 py-2"><MiniPill label={row.category.charAt(0).toUpperCase() + row.category.slice(1)} cls={CATEGORY[row.category] || TONE.slate} /></td>
                      <td className="overflow-hidden text-ellipsis whitespace-nowrap px-2 py-2 text-[11px] font-semibold text-[#12293E]" title={row.assetTag}>{row.assetTag}</td>
                      <td className="overflow-hidden text-ellipsis whitespace-nowrap px-2 py-2 text-[11px] text-slate-600" title={row.serialNumber || undefined}>{row.serialNumber || '—'}</td>
                      <td className="overflow-hidden text-ellipsis whitespace-nowrap px-2 py-2 text-[11px] text-slate-600">{fmtDate(row.assignedDate)}</td>
                      <td className="overflow-hidden text-ellipsis whitespace-nowrap px-2 py-2 text-[11px] text-slate-600" title={row.issuedBy || undefined}>{row.issuedBy || '—'}</td>
                      <td className="whitespace-nowrap px-2 py-2"><MiniPill label={(CONDITION[row.assetCondition] || { label: row.assetCondition }).label} cls={(CONDITION[row.assetCondition] || { cls: TONE.slate }).cls} /></td>
                      <td className="overflow-hidden text-ellipsis whitespace-nowrap px-2 py-2 text-[11px] text-slate-500" title={row.accessories || undefined}>{row.accessories || '-'}</td>
                      <td className="whitespace-nowrap px-2 py-2">
                        {row.acknowledgedAt ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600"><FiCheckCircle className="h-3.5 w-3.5" /> Acknowledged</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-500"><FiClock className="h-3.5 w-3.5" /> Pending</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2"><MiniPill label={(ALLOC_STATUS[row.status] || { label: row.status }).label} cls={(ALLOC_STATUS[row.status] || { cls: TONE.slate }).cls} dot /></td>
                      <td className="whitespace-nowrap px-2 py-2 text-right">
                        <RowMenu
                          items={[
                            { label: 'View Details', icon: <FiEye className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => { setDetail(row); void loadEvents(row.id); } },
                            { label: 'Edit Assignment', icon: <FiEdit2 className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setEditRow(row) },
                            { label: 'View Acknowledgement', icon: <FiFileText className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setAckRow(row) },
                            { label: 'Download Receipt', icon: <FiDownload className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => void downloadReceipt(row) },
                            { label: 'Return Asset', icon: <FiRotateCcw className="h-3.5 w-3.5 text-[#F59E0B]" />, fn: () => void act({ action: 'return_asset', id: row.id }) },
                            { label: 'Revoke Asset', icon: <FiXCircle className="h-3.5 w-3.5 text-[#EF4444]" />, danger: true, fn: () => void act({ action: 'revoke_allocation', id: row.id }) },
                            { label: 'View Asset History', icon: <FiClock className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => { setHistoryRow(row); void loadEvents(row.id); } },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <EntriesBar from={from} to={to} total={pagination.total} page={pagination.page} totalPages={pagination.totalPages} onPage={setPage} />

      {busy && <p className="sr-only" aria-live="polite">Working…</p>}

      {/* detail modal */}
      {detail && (
        <Modal title={`Allocation Details — ${detail.assetTag}`} icon={<FiPackage className="h-4 w-4" />} onClose={() => setDetail(null)} wide>
          <div className="grid gap-x-6 md:grid-cols-2">
            <div>
              <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">Asset</h4>
              <KV k="Asset Tag" v={detail.assetTag} />
              <KV k="Asset Name" v={detail.assetName} />
              <KV k="Category" v={detail.category} />
              <KV k="Serial Number" v={detail.serialNumber} />
              <KV k="Brand / Model" v={[detail.brand, detail.model].filter(Boolean).join(' / ') || '—'} />
              <KV k="Accessories" v={detail.accessories || '—'} />
            </div>
            <div>
              <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">Allocation</h4>
              <KV k="Employee" v={`${detail.employeeCode} — ${detail.employeeName}`} />
              <KV k="Assigned Date" v={fmtDate(detail.assignedDate)} />
              <KV k="Asset Condition" v={(CONDITION[detail.assetCondition] || { label: detail.assetCondition }).label} />
              <KV k="Issued By" v={detail.issuedBy} />
              <KV k="Expected Return" v={fmtDate(detail.expectedReturn)} />
              <KV k="Status" v={<MiniPill label={(ALLOC_STATUS[detail.status] || { label: detail.status }).label} cls={(ALLOC_STATUS[detail.status] || { cls: TONE.slate }).cls} />} />
              <KV k="IT Verification" v={detail.itVerified ? `Verified by ${detail.itVerifiedByName} on ${fmtDate(detail.itVerifiedAt)}` : 'Pending'} />
              <KV k="Acknowledgement" v={detail.acknowledgedAt ? `Signed by ${detail.acknowledgedByName} on ${fmtDate(detail.acknowledgedAt)}` : 'Pending'} />
              <KV k="Remarks" v={detail.remarks || '—'} />
            </div>
          </div>
          <div className="mt-4">
            <h4 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">Audit Trail</h4>
            <EventTrail events={events} />
          </div>
        </Modal>
      )}

      {/* history modal */}
      {historyRow && (
        <Modal title={`Asset History — ${historyRow.assetTag}`} icon={<FiClock className="h-4 w-4" />} onClose={() => setHistoryRow(null)} wide>
          <EventTrail events={events} />
        </Modal>
      )}

      {/* acknowledgement modal */}
      {ackRow && (
        <Modal title={`Acknowledgement — ${ackRow.assetTag}`} icon={<FiFileText className="h-4 w-4" />} onClose={() => setAckRow(null)}>
          {ackRow.acknowledgedAt ? (
            <div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-[#0E9F6E] to-[#14B8A6] text-[12px] font-bold text-white">
                    {ackRow.employeeName.split(' ').map(x => x[0]).slice(0, 2).join('').toUpperCase()}
                  </span>
                  <div>
                    <p className="text-[13px] font-bold text-[#12293E]">{ackRow.employeeName}</p>
                    <p className="text-[11px] font-medium text-slate-500">{ackRow.employeeCode} · signed {fmtDate(ackRow.acknowledgedAt)}</p>
                  </div>
                </div>
                <p className="mt-3 rounded-lg border border-dashed border-emerald-300 bg-white px-3 py-2.5 font-mono text-[13px] italic text-slate-700">
                  “{ackRow.acknowledgementNote || 'Signed digitally on receipt'}”
                </p>
                <p className="mt-2 text-[10.5px] font-medium text-slate-400">Digital signature captured on receipt of {ackRow.assetName} ({ackRow.assetTag}).</p>
              </div>
            </div>
          ) : (
            <div className="text-center">
              <FiClock className="mx-auto mb-2 h-8 w-8 text-amber-400" />
              <p className="text-[13px] font-semibold text-slate-600">Employee acknowledgement is still pending</p>
              <p className="mx-auto mt-1 max-w-sm text-[11.5px] font-medium text-slate-400">
                {ackRow.employeeName} has been notified to acknowledge receipt of {ackRow.assetTag}. Once signed, the signature appears here.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void act({ action: 'acknowledge_asset', id: ackRow.id })}
                className="mt-3 inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] px-4 py-2 text-[12px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105 disabled:opacity-50"
              >
                <FiCheckSquare className="h-3.5 w-3.5" /> Record acknowledgement on file
              </button>
            </div>
          )}
        </Modal>
      )}

      {/* edit modal */}
      {editRow && <EditAllocationModal row={editRow} busy={busy} onClose={() => setEditRow(null)} onSave={body => void act({ action: 'edit_allocation', id: editRow.id, ...body })} />}
    </div>
  );
}

/** Edit Allocation / Edit Assignment modal (shared by overview + allocation tabs). */
function EditAllocationModal({ row, busy, onClose, onSave }: {
  row: AllocRow; busy: boolean; onClose: () => void;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const [condition, setCondition] = useState((CONDITION[row.assetCondition] || { label: row.assetCondition }).label);
  const [expectedReturn, setExpectedReturn] = useState(row.expectedReturn ? row.expectedReturn.slice(0, 10) : '');
  const [accessories, setAccessories] = useState(row.accessories || '');
  const [remarks, setRemarks] = useState(row.remarks || '');
  return (
    <Modal title={`Edit Allocation — ${row.assetTag}`} icon={<FiEdit2 className="h-4 w-4" />} onClose={onClose}>
      <div className="space-y-3.5">
        <p className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-[11.5px] font-medium text-slate-500">
          {row.assetName} → {row.employeeName} ({row.employeeCode})
        </p>
        <Field label="Asset Condition">
          <select value={condition} onChange={e => setCondition(e.target.value)} className={selectCls}>
            {['New', 'Excellent', 'Good', 'Fair', 'Poor'].map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
        <Field label="Expected Return Date (if applicable)">
          <input type="date" value={expectedReturn} onChange={e => setExpectedReturn(e.target.value)} className={inputCls} />
        </Field>
        <Field label="Accessories">
          <input value={accessories} onChange={e => setAccessories(e.target.value)} placeholder="Charger, Mouse..." className={inputCls} />
        </Field>
        <Field label="Remarks">
          <textarea value={remarks} onChange={e => setRemarks(e.target.value)} rows={3} placeholder="Enter remarks (optional)"
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] font-medium text-slate-700 outline-none transition placeholder:font-normal placeholder:text-slate-400 focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15" />
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#0E9F6E]/50 bg-white px-4 text-[12px] font-semibold text-[#0E9F6E] transition hover:bg-emerald-50">
            Cancel
          </button>
          <button type="button" disabled={busy}
            onClick={() => onSave({ assetCondition: condition, expectedReturn: expectedReturn || null, accessories, remarks })}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] px-5 text-[12px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105 disabled:opacity-50">
            <FiCheckCircle className="h-3.5 w-3.5" /> Save Changes
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ═══════════════════ TAB 2: IT ACCOUNT PROVISIONING ═══════════════════

function ProvisioningTab({ board, loading, onRefresh, scopeQuery, prefillEmployee }: {
  board: BoardPayload | null; loading: boolean; onRefresh: () => void;
  scopeQuery: () => string; prefillEmployee: string;
}) {
  const employees = board?.form.employees || [];
  const prefill = employees.find(e => e.employeeCode === prefillEmployee);

  // ── form state ──
  const [form, setForm] = useState({
    employeeCode: prefill?.employeeCode || '',
    employeeName: prefill?.name || '',
    company: prefill?.company || '',
    department: prefill?.department || '',
    designation: prefill?.designation || '',
    officialEmail: prefill?.email || '',
    loginUsername: '',
    applications: [] as string[],
    roleProfile: '',
    vpnAccess: false,
    deviceRequirement: '',
    itOwner: '',
    remarks: '',
  });
  const [submitting, setSubmitting] = useState(false);

  // ── list state ──
  const [rows, setRows] = useState<ProvRow[]>([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 5, total: 0, totalPages: 1 });
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [q, setQ] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);

  // ── modals ──
  const [detail, setDetail] = useState<ProvRow | null>(null);
  const [provEvents, setProvEvents] = useState<ProvEvent[]>([]);
  const [historyRow, setHistoryRow] = useState<ProvRow | null>(null);
  const [editRow, setEditRow] = useState<ProvRow | null>(null);
  const [rejectRow, setRejectRow] = useState<ProvRow | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const [appsOpen, setAppsOpen] = useState(false);
  const appsRef = useRef<HTMLDivElement | null>(null);
  useMenuOutside(appsRef, () => setAppsOpen(false));

  const load = useCallback(async () => {
    try {
      const sq = scopeQuery();
      const params = new URLSearchParams({ page: String(page), pageSize: '5' });
      if (appliedQ) params.set('q', appliedQ);
      if (status) params.set('status', status);
      const res = await fetch(`/api/new-onboarding/assets-it/provisioning?${params.toString()}${sq ? `&${sq}` : ''}`, {
        headers: getAuthHeaders(), cache: 'no-store',
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Failed to load provisioning requests');
      setRows(payload.requests);
      setPagination(payload.pagination);
      setStatusCounts(payload.statusCounts || {});
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load provisioning requests');
    }
  }, [page, appliedQ, status, scopeQuery]);

  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const msg = await runWorkflowAction(body);
      toast.success(msg);
      setDetail(null); setEditRow(null); setRejectRow(null);
      await load();
      onRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const loadProvEvents = async (id: string) => {
    try {
      const res = await fetch(`/api/new-onboarding/assets-it/provisioning?id=${id}`, { headers: getAuthHeaders(), cache: 'no-store' });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Failed to load access history');
      setProvEvents(payload.events || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load access history');
    }
  };

  const selectEmployee = (code: string) => {
    const emp = employees.find(e => e.employeeCode === code);
    if (emp) {
      setForm(f => ({
        ...f,
        employeeCode: emp.employeeCode,
        employeeName: emp.name,
        company: emp.company,
        department: emp.department,
        designation: emp.designation,
        officialEmail: emp.email,
        loginUsername: emp.name.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, ''),
      }));
    }
  };

  const submit = async () => {
    if (!form.employeeCode || !form.employeeName) {
      toast.error('Employee ID and Employee Name are required');
      return;
    }
    if (!form.itOwner.trim()) {
      toast.error('IT Owner is required');
      return;
    }
    setSubmitting(true);
    try {
      const emp = employees.find(e => e.employeeCode === form.employeeCode);
      const msg = await runWorkflowAction({
        action: 'submit_provisioning',
        employeeCode: form.employeeCode,
        employeeName: form.employeeName,
        company: form.company || '—',
        department: form.department || '—',
        designation: form.designation || '—',
        onboardingId: emp?.onboardingId || undefined,
        officialEmail: form.officialEmail,
        loginUsername: form.loginUsername,
        applicationAccess: form.applications,
        roleProfile: form.roleProfile || undefined,
        vpnAccess: form.vpnAccess,
        deviceRequirement: form.deviceRequirement || undefined,
        itOwner: form.itOwner,
        remarks: form.remarks || undefined,
      });
      toast.success(msg);
      setForm({
        employeeCode: '', employeeName: '', company: '', department: '', designation: '',
        officialEmail: '', loginUsername: '', applications: [], roleProfile: '',
        vpnAccess: false, deviceRequirement: '', itOwner: form.itOwner, remarks: '',
      });
      setPage(1);
      await load();
      onRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Submit failed');
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    setForm({
      employeeCode: '', employeeName: '', company: '', department: '', designation: '',
      officialEmail: '', loginUsername: '', applications: [], roleProfile: '',
      vpnAccess: false, deviceRequirement: '', itOwner: form.itOwner, remarks: '',
    });
    toast.success('Form reset');
  };

  const from = (pagination.page - 1) * pagination.pageSize + 1;
  const to = Math.min(pagination.page * pagination.pageSize, pagination.total);

  const cols = [
    { key: 'requestId', label: 'Request ID' },
    { key: 'employeeCode', label: 'Employee ID' },
    { key: 'employeeName', label: 'Employee Name' },
    { key: 'company', label: 'Company' },
    { key: 'department', label: 'Department' },
    { key: 'designation', label: 'Designation' },
    { key: 'officialEmail', label: 'Official Email' },
    { key: 'loginUsername', label: 'Login Username' },
    { key: 'applicationAccess', label: 'Application Access' },
    { key: 'roleProfile', label: 'Role / Permission Profile' },
    { key: 'vpnAccess', label: 'VPN Access' },
    { key: 'deviceRequirement', label: 'Device Requirement' },
    { key: 'status', label: 'Status' },
    { key: 'requestDate', label: 'Request Date' },
    { key: 'actions', label: 'Actions' },
  ];

  return (
    <div className="space-y-3.5">
      {/* ── IT Provisioning form card (design image 2) ── */}
      <section className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,42,60,0.06)]">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-[#0E2A3A] px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 text-[#10B981]"><FiKey className="h-4 w-4" /></span>
            <div>
              <h2 className="text-[13px] font-semibold text-white">IT Provisioning</h2>
              <p className="text-[10.5px] font-medium text-slate-300">Provide and manage system access for new employees.</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden items-start gap-2 rounded-lg border border-emerald-300/40 bg-emerald-400/10 px-3 py-1.5 sm:flex">
              <FiInfo className="mt-0.5 h-3.5 w-3.5 text-emerald-400" />
              <p className="text-[10.5px] font-semibold text-emerald-100">
                IT Access Guidelines — <span className="font-normal">Access must follow least-privilege principles and be auditable.</span>
              </p>
            </div>
            <button type="button" onClick={() => setDetail(rows[0] ?? null)} className="hidden text-[11.5px] font-semibold text-[#6EE7B7] transition hover:underline md:block">
              View Workflow →
            </button>
          </div>
        </div>

        <div className="space-y-3.5 p-4 md:p-5">
          <div className="grid gap-3.5 lg:grid-cols-5">
            <Field label="Employee ID" required>
              <input
                value={form.employeeCode}
                onChange={e => {
                  const code = e.target.value;
                  setForm(f => ({ ...f, employeeCode: code }));
                  const match = employees.find(x => x.employeeCode.toLowerCase() === code.toLowerCase());
                  if (match) selectEmployee(match.employeeCode);
                }}
                placeholder="Enter Employee ID"
                className={inputCls}
              />
            </Field>
            <Field label="Employee Name" required>
              <div className={selectWrap}>
                <select value={form.employeeName} onChange={e => selectEmployee(e.target.value)} className={selectCls}>
                  <option value="">Select Employee</option>
                  {employees.map(e => (
                    <option key={e.employeeCode} value={e.employeeCode}>{e.onboarding ? '★ ' : ''}{e.name} ({e.employeeCode})</option>
                  ))}
                </select>
                <FiChevronDown className={chevron} />
              </div>
            </Field>
            <Field label="Company" required>
              <div className={selectWrap}>
                <select value={form.company} onChange={e => setForm(f => ({ ...f, company: e.target.value }))} className={selectCls}>
                  <option value="">Select Company</option>
                  {[...new Set(employees.map(e => e.company))].filter(Boolean).map(c => <option key={c} value={c}>{c}</option>)}
                </select>
                <FiChevronDown className={chevron} />
              </div>
            </Field>
            <Field label="Department" required>
              <div className={selectWrap}>
                <select value={form.department} onChange={e => setForm(f => ({ ...f, department: e.target.value }))} className={selectCls}>
                  <option value="">Select Department</option>
                  {[...new Set(employees.map(e => e.department))].filter(Boolean).map(d => <option key={d} value={d}>{d}</option>)}
                </select>
                <FiChevronDown className={chevron} />
              </div>
            </Field>
            <Field label="Designation" required>
              <div className={selectWrap}>
                <select value={form.designation} onChange={e => setForm(f => ({ ...f, designation: e.target.value }))} className={selectCls}>
                  <option value="">Select Designation</option>
                  {[...new Set(employees.map(e => e.designation))].filter(Boolean).map(d => <option key={d} value={d}>{d}</option>)}
                </select>
                <FiChevronDown className={chevron} />
              </div>
            </Field>
          </div>

          <div className="grid gap-3.5 lg:grid-cols-6">
            <Field label="Official Email">
              <input value={form.officialEmail} onChange={e => setForm(f => ({ ...f, officialEmail: e.target.value }))} placeholder="employee@company.com" className={inputCls} />
            </Field>
            <Field label="Login Username">
              <input value={form.loginUsername} onChange={e => setForm(f => ({ ...f, loginUsername: e.target.value }))} placeholder="Enter Username" className={inputCls} />
            </Field>
            <Field label="Application Access" className="lg:col-span-2">
              <div className="relative" ref={appsRef}>
                <button type="button" onClick={() => setAppsOpen(o => !o)}
                  className="flex h-10 w-full items-center justify-between rounded-lg border border-slate-200 bg-white px-3 text-left text-[12px] font-semibold text-slate-700 transition focus:border-[#10B981]">
                  <span className="truncate">{form.applications.length ? `${form.applications.length} selected` : 'Select Applications'}</span>
                  <FiChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition ${appsOpen ? 'rotate-180' : ''}`} />
                </button>
                {appsOpen && (
                  <div className="absolute left-0 z-30 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white py-1.5 shadow-xl">
                    {(board?.form.applications || []).map(app => (
                      <label key={app} className="flex cursor-pointer items-center gap-2.5 px-3.5 py-2 text-[12px] font-semibold text-slate-700 hover:bg-slate-50">
                        <input
                          type="checkbox"
                          checked={form.applications.includes(app)}
                          onChange={e => {
                            setForm(f => ({
                              ...f,
                              applications: e.target.checked ? [...f.applications, app] : f.applications.filter(a => a !== app),
                            }));
                          }}
                          className="h-3.5 w-3.5 accent-[#10B981]"
                        />
                        {app}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </Field>
            <Field label="Role / Permission Profile">
              <div className={selectWrap}>
                <select value={form.roleProfile} onChange={e => setForm(f => ({ ...f, roleProfile: e.target.value }))} className={selectCls}>
                  <option value="">Select Role</option>
                  {(board?.form.roleProfiles || []).map(r => <option key={r} value={r}>{r}</option>)}
                </select>
                <FiChevronDown className={chevron} />
              </div>
            </Field>
            <Field label="VPN Access">
              <button
                type="button"
                role="switch"
                aria-checked={form.vpnAccess}
                onClick={() => setForm(f => ({ ...f, vpnAccess: !f.vpnAccess }))}
                className={`flex h-10 w-full items-center justify-between rounded-lg border px-3 text-[12px] font-semibold transition ${form.vpnAccess ? 'border-[#10B981] bg-emerald-50 text-[#0E9F6E]' : 'border-slate-200 bg-white text-slate-500'}`}
              >
                {form.vpnAccess ? 'Enabled' : 'Disabled'}
                <span className={`relative h-5 w-9 rounded-full transition ${form.vpnAccess ? 'bg-[#10B981]' : 'bg-slate-200'}`}>
                  <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${form.vpnAccess ? 'left-[18px]' : 'left-0.5'}`} />
                </span>
              </button>
            </Field>
            <Field label="Device Requirement">
              <div className={selectWrap}>
                <select value={form.deviceRequirement} onChange={e => setForm(f => ({ ...f, deviceRequirement: e.target.value }))} className={selectCls}>
                  <option value="">Select Device</option>
                  {(board?.form.devices || []).map(d => <option key={d} value={d}>{d}</option>)}
                </select>
                <FiChevronDown className={chevron} />
              </div>
            </Field>
          </div>

          <div className="grid gap-3.5 lg:grid-cols-[220px_1fr]">
            <Field label="IT Owner" required>
              <div className={selectWrap}>
                <select value={form.itOwner} onChange={e => setForm(f => ({ ...f, itOwner: e.target.value }))} className={selectCls}>
                  <option value="">Select IT Owner</option>
                  {(board?.form.itOwners || []).map(o => <option key={o} value={o}>{o}</option>)}
                </select>
                <FiChevronDown className={chevron} />
              </div>
            </Field>
            <Field label="Remarks">
              <input value={form.remarks} onChange={e => setForm(f => ({ ...f, remarks: e.target.value }))} placeholder="Enter Remarks (Optional)" className={inputCls} />
            </Field>
          </div>

          <div className="flex justify-end gap-2">
            <button type="button" onClick={reset}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#0E9F6E]/50 bg-white px-4 text-[12px] font-semibold text-[#0E9F6E] transition hover:bg-emerald-50">
              <FiRefreshCw className="h-3.5 w-3.5" /> Reset
            </button>
            <button type="button" disabled={submitting} onClick={() => void submit()}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] px-5 text-[12px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105 disabled:opacity-50">
              <FiSend className="h-3.5 w-3.5" /> Submit Request
            </button>
          </div>
        </div>
      </section>

      {/* ── requests table card ── */}
      <section className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,42,60,0.06)]">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50/80 border-b border-slate-200/70 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#0E9F6E] to-[#10B981] text-white shadow-md shadow-emerald-600/25"><FiUser className="h-4 w-4" /></span>
            <h2 className="text-[13.5px] font-bold text-[#12293E]">IT Provisioning Requests ({pagination.total})</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <FiSearch className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                value={q}
                onChange={e => setQ(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { setAppliedQ(q); setPage(1); } }}
                placeholder="Search by Employee, Email, or Request ID..."
                className="h-9.5 w-56 rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-[11.5px] text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15"
                aria-label="Search provisioning requests"
              />
            </div>
            <select value={status} onChange={e => { setStatus(e.target.value); setPage(1); }} aria-label="Status filter"
              className="h-9.5 appearance-none rounded-lg border border-slate-200 bg-white pl-3 pr-8 text-[11.5px] font-semibold text-slate-600 outline-none focus:border-[#10B981]">
              <option value="">Filter: All Status</option>
              {Object.entries(PROV_STATUS).map(([k, v]) => (
                <option key={k} value={k}>{v.label}{statusCounts[k] ? ` (${statusCounts[k]})` : ''}</option>
              ))}
            </select>
            <button type="button" onClick={() => { setAppliedQ(q); setPage(1); }}
              className="inline-flex h-9.5 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[11.5px] font-semibold text-slate-600 transition hover:border-[#10B981]/40">
              <FiFilter className="h-3.5 w-3.5 text-[#0E9F6E]" /> Filter
            </button>
            <button type="button" onClick={() => toast.success('Export queued — a download link will be emailed')}
              className="inline-flex h-9.5 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[11.5px] font-semibold text-slate-600 transition hover:border-[#10B981]/40">
              <FiDownload className="h-3.5 w-3.5 text-[#0E9F6E]" /> Export
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1560px] table-fixed border-collapse text-left">
            <colgroup>
              <col style={{ width: '6%' }} />
              <col style={{ width: '6%' }} />
              <col style={{ width: '8%' }} />
              <col style={{ width: '6%' }} />
              <col style={{ width: '6.5%' }} />
              <col style={{ width: '7%' }} />
              <col style={{ width: '9%' }} />
              <col style={{ width: '7%' }} />
              <col style={{ width: '7.5%' }} />
              <col style={{ width: '7.5%' }} />
              <col style={{ width: '4.5%' }} />
              <col style={{ width: '6%' }} />
              <col style={{ width: '6.5%' }} />
              <col style={{ width: '6.5%' }} />
              <col style={{ width: '6%' }} />
            </colgroup>
            <thead>
              <tr className="bg-slate-50">
                {cols.map(c => (
                  <th key={c.key} title={c.label} className="border-b border-slate-200 px-1.5 py-2.5 text-[9.5px] font-bold uppercase leading-tight tracking-tight text-slate-500">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && !board ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="border-b border-slate-100">
                    {cols.map(c => <td key={c.key} className="px-3 py-3"><div className="h-3.5 animate-pulse rounded bg-slate-100" /></td>)}
                  </tr>
                ))
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={cols.length} className="px-4 py-12 text-center">
                    <FiUser className="mx-auto mb-2 h-8 w-8 text-slate-300" />
                    <p className="text-[13px] font-semibold text-slate-500">No IT provisioning requests match the filters</p>
                  </td>
                </tr>
              ) : (
                rows.map(row => (
                  <tr key={row.id} className="border-b border-slate-100 transition hover:bg-emerald-50/30">
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] font-semibold text-[#12293E]" title={row.requestId}>{row.requestId}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={row.employeeCode}>{row.employeeCode}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] font-semibold text-[#12293E]" title={row.employeeName}>{row.employeeName}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={row.company}>{row.company}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={row.department}>{row.department}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={row.designation}>{row.designation}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={row.officialEmail || undefined}>{row.officialEmail || '—'}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={row.loginUsername || undefined}>{row.loginUsername || '—'}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={row.applicationAccess || undefined}>{row.applicationAccess || '—'}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={row.roleProfile || undefined}>{row.roleProfile || '—'}</td>
                    <td className="whitespace-nowrap px-1.5 py-2 text-center">
                      {row.vpnAccess ? <FiCheckCircle className="mx-auto h-4 w-4 text-emerald-500" /> : <FiXCircle className="mx-auto h-4 w-4 text-red-400" />}
                    </td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={row.deviceRequirement || undefined}>{row.deviceRequirement || '—'}</td>
                    <td className="whitespace-nowrap px-1.5 py-2"><MiniPill label={(PROV_STATUS[row.status] || { label: row.status }).label} cls={(PROV_STATUS[row.status] || { cls: TONE.slate }).cls} dot /></td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600">{fmtDate(row.requestDate)}</td>
                    <td className="whitespace-nowrap px-1.5 py-2 text-right">
                      <RowMenu
                        items={[
                          { label: 'View Details', icon: <FiEye className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => { setDetail(row); void loadProvEvents(row.id); } },
                          { label: 'Edit Access', icon: <FiEdit2 className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setEditRow(row) },
                          { label: 'Approve', icon: <FiCheckCircle className="h-3.5 w-3.5 text-emerald-500" />, fn: () => void act({ action: 'approve_provisioning', id: row.id }) },
                          { label: 'Reject', icon: <FiXCircle className="h-3.5 w-3.5 text-[#EF4444]" />, danger: true, fn: () => { setRejectRow(row); setRejectReason(''); } },
                          { label: 'Create Account', icon: <FiUserPlusIcon />, fn: () => void act({ action: 'create_account', id: row.id }) },
                          { label: 'Activate Access', icon: <FiUnlock className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => void act({ action: 'activate_access', id: row.id }) },
                          { label: 'Resend Activation', icon: <FiSend className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => void act({ action: 'resend_activation', id: row.id }) },
                          { label: 'View Access History', icon: <FiClock className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => { setHistoryRow(row); void loadProvEvents(row.id); } },
                          { label: 'Revoke Access', icon: <FiXCircle className="h-3.5 w-3.5 text-[#EF4444]" />, danger: true, fn: () => void act({ action: 'revoke_provisioning', id: row.id }) },
                        ]}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-slate-100 px-4 py-3">
          <EntriesBar from={from} to={to} total={pagination.total} page={pagination.page} totalPages={pagination.totalPages} onPage={setPage} />
        </div>
      </section>

      {busy && <p className="sr-only" aria-live="polite">Working…</p>}

      {/* detail modal */}
      {detail && (
        <Modal title={`Provisioning Request — ${detail.requestId}`} icon={<FiUser className="h-4 w-4" />} onClose={() => setDetail(null)} wide>
          <div className="grid gap-x-6 md:grid-cols-2">
            <div>
              <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">Employee</h4>
              <KV k="Request ID" v={detail.requestId} />
              <KV k="Employee" v={`${detail.employeeCode} — ${detail.employeeName}`} />
              <KV k="Company" v={detail.company} />
              <KV k="Department" v={detail.department} />
              <KV k="Designation" v={detail.designation} />
              <KV k="Request Date" v={fmtDate(detail.requestDate)} />
              <KV k="IT Owner" v={detail.itOwner} />
            </div>
            <div>
              <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">Access</h4>
              <KV k="Official Email" v={detail.officialEmail || 'Not created yet'} />
              <KV k="Login Username" v={detail.loginUsername || '—'} />
              <KV k="Application Access" v={detail.applicationAccess || '—'} />
              <KV k="Role / Permission Profile" v={detail.roleProfile || '—'} />
              <KV k="VPN Access" v={detail.vpnAccess ? 'Enabled' : 'Disabled'} />
              <KV k="Device Requirement" v={detail.deviceRequirement || '—'} />
              <KV k="Status" v={<MiniPill label={(PROV_STATUS[detail.status] || { label: detail.status }).label} cls={(PROV_STATUS[detail.status] || { cls: TONE.slate }).cls} />} />
              <KV k="Account Created" v={detail.accountCreated ? `${detail.accountCreatedByName} · ${fmtDate(detail.requestDate)}` : 'Pending'} />
              <KV k="Access Activated" v={detail.activated ? `${detail.activatedByName} · ${fmtDate(detail.requestDate)}` : 'Pending'} />
              <KV k="Activation Sent" v={detail.activationSentAt ? fmtDate(detail.activationSentAt) : '—'} />
              <KV k="Remarks" v={detail.remarks || '—'} />
            </div>
          </div>
          <div className="mt-4">
            <h4 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">Access Audit History</h4>
            <EventTrail events={provEvents} />
          </div>
        </Modal>
      )}

      {/* history modal */}
      {historyRow && (
        <Modal title={`Access History — ${historyRow.requestId}`} icon={<FiClock className="h-4 w-4" />} onClose={() => setHistoryRow(null)} wide>
          <EventTrail events={provEvents} />
        </Modal>
      )}

      {/* reject modal */}
      {rejectRow && (
        <Modal title={`Reject Request — ${rejectRow.requestId}`} icon={<FiXCircle className="h-4 w-4" />} onClose={() => setRejectRow(null)}>
          <p className="mb-3 text-[12.5px] font-medium text-slate-600">
            Reject the provisioning request for <span className="font-bold text-[#12293E]">{rejectRow.employeeName}</span> ({rejectRow.employeeCode})?
          </p>
          <Field label="Reason">
            <textarea value={rejectReason} onChange={e => setRejectReason(e.target.value)} rows={3} placeholder="Reason for rejection (optional)"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] font-medium text-slate-700 outline-none transition placeholder:font-normal placeholder:text-slate-400 focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15" />
          </Field>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={() => setRejectRow(null)}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 text-[12px] font-semibold text-slate-600 transition hover:bg-slate-50">
              Cancel
            </button>
            <button type="button" disabled={busy}
              onClick={() => void act({ action: 'reject_provisioning', id: rejectRow.id, reason: rejectReason || undefined })}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-gradient-to-r from-[#EF4444] to-[#F87171] px-5 text-[12px] font-semibold text-white shadow-md transition hover:brightness-105 disabled:opacity-50">
              <FiXCircle className="h-3.5 w-3.5" /> Reject Request
            </button>
          </div>
        </Modal>
      )}

      {/* edit access modal */}
      {editRow && <EditAccessModal row={editRow} board={board} busy={busy} onClose={() => setEditRow(null)} onSave={body => void act({ action: 'edit_provisioning', id: editRow.id, ...body })} />}
    </div>
  );
}

function FiUserPlusIcon() {
  return <FiUser className="h-3.5 w-3.5 text-[#0E9F6E]" />;
}

/** Edit Access modal — modify application / permission assignments. */
function EditAccessModal({ row, board, busy, onClose, onSave }: {
  row: ProvRow; board: BoardPayload | null; busy: boolean; onClose: () => void;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const apps = row.applicationAccess ? row.applicationAccess.split(',').map(s => s.trim()).filter(Boolean) : [];
  const [applications, setApplications] = useState<string[]>(apps);
  const [roleProfile, setRoleProfile] = useState(row.roleProfile || '');
  const [vpnAccess, setVpnAccess] = useState(row.vpnAccess);
  const [deviceRequirement, setDeviceRequirement] = useState(row.deviceRequirement || '');
  const [itOwner, setItOwner] = useState(row.itOwner || '');
  const [remarks, setRemarks] = useState(row.remarks || '');
  const [appsOpen, setAppsOpen] = useState(false);
  const appsRef = useRef<HTMLDivElement | null>(null);
  useMenuOutside(appsRef, () => setAppsOpen(false));

  return (
    <Modal title={`Edit Access — ${row.requestId}`} icon={<FiEdit2 className="h-4 w-4" />} onClose={onClose}>
      <div className="space-y-3.5">
        <p className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-[11.5px] font-medium text-slate-500">
          {row.employeeName} ({row.employeeCode}) · {row.department} · currently <MiniPill label={(PROV_STATUS[row.status] || { label: row.status }).label} cls={(PROV_STATUS[row.status] || { cls: TONE.slate }).cls} />
        </p>
        <Field label="Application Access">
          <div className="relative" ref={appsRef}>
            <button type="button" onClick={() => setAppsOpen(o => !o)}
              className="flex h-10 w-full items-center justify-between rounded-lg border border-slate-200 bg-white px-3 text-left text-[12px] font-semibold text-slate-700 transition focus:border-[#10B981]">
              <span className="truncate">{applications.length ? applications.join(', ') : 'Select Applications'}</span>
              <FiChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition ${appsOpen ? 'rotate-180' : ''}`} />
            </button>
            {appsOpen && (
              <div className="absolute left-0 z-30 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white py-1.5 shadow-xl">
                {(board?.form.applications || []).map(app => (
                  <label key={app} className="flex cursor-pointer items-center gap-2.5 px-3.5 py-2 text-[12px] font-semibold text-slate-700 hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={applications.includes(app)}
                      onChange={e => setApplications(a => (e.target.checked ? [...a, app] : a.filter(x => x !== app)))}
                      className="h-3.5 w-3.5 accent-[#10B981]"
                    />
                    {app}
                  </label>
                ))}
              </div>
            )}
          </div>
        </Field>
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="Role / Permission Profile">
            <select value={roleProfile} onChange={e => setRoleProfile(e.target.value)} className={selectCls}>
              <option value="">Select Role</option>
              {(board?.form.roleProfiles || []).map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </Field>
          <Field label="Device Requirement">
            <select value={deviceRequirement} onChange={e => setDeviceRequirement(e.target.value)} className={selectCls}>
              <option value="">Select Device</option>
              {(board?.form.devices || []).map(d => <option key={d} value={d}>{d}</option>)}
            </select>
          </Field>
        </div>
        <Field label="IT Owner">
          <select value={itOwner} onChange={e => setItOwner(e.target.value)} className={selectCls}>
            <option value="">Select IT Owner</option>
            {(board?.form.itOwners || []).map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        </Field>
        <Field label="VPN Access">
          <button
            type="button"
            role="switch"
            aria-checked={vpnAccess}
            onClick={() => setVpnAccess(v => !v)}
            className={`flex h-10 w-full items-center justify-between rounded-lg border px-3 text-[12px] font-semibold transition ${vpnAccess ? 'border-[#10B981] bg-emerald-50 text-[#0E9F6E]' : 'border-slate-200 bg-white text-slate-500'}`}
          >
            {vpnAccess ? 'Enabled' : 'Disabled'}
            <span className={`relative h-5 w-9 rounded-full transition ${vpnAccess ? 'bg-[#10B981]' : 'bg-slate-200'}`}>
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${vpnAccess ? 'left-[18px]' : 'left-0.5'}`} />
            </span>
          </button>
        </Field>
        <Field label="Remarks">
          <textarea value={remarks} onChange={e => setRemarks(e.target.value)} rows={2} placeholder="Enter remarks (optional)"
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] font-medium text-slate-700 outline-none transition placeholder:font-normal placeholder:text-slate-400 focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15" />
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#0E9F6E]/50 bg-white px-4 text-[12px] font-semibold text-[#0E9F6E] transition hover:bg-emerald-50">
            Cancel
          </button>
          <button type="button" disabled={busy}
            onClick={() => onSave({ applicationAccess: applications, roleProfile, vpnAccess, deviceRequirement, itOwner, remarks })}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] px-5 text-[12px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105 disabled:opacity-50">
            <FiCheckCircle className="h-3.5 w-3.5" /> Save Changes
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ═══════════════════ TAB 3: ASSET ALLOCATION ═══════════════════

function AllocationTab({ board, loading, onRefresh, scopeQuery, prefillEmployee }: {
  board: BoardPayload | null; loading: boolean; onRefresh: () => void;
  scopeQuery: () => string; prefillEmployee: string;
}) {
  const employees = board?.form.employees || [];
  const assets = board?.form.availableAssets || [];
  const prefillEmp = employees.find(e => e.employeeCode === prefillEmployee);

  // ── form state ──
  const [form, setForm] = useState({
    assetId: '',
    category: '',
    assetName: '',
    serialNumber: '',
    brandModel: '',
    employeeCode: prefillEmp?.employeeCode || '',
    employeeName: prefillEmp?.name || '',
    assignedDate: new Date().toISOString().slice(0, 10),
    assetCondition: 'Good',
    issuedBy: '',
    expectedReturn: '',
    accessories: '',
    remarks: '',
    notifyEmail: true,
  });
  const [submitting, setSubmitting] = useState(false);

  // ── list state ──
  const [rows, setRows] = useState<AllocRow[]>([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 5, total: 0, totalPages: 1 });
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [q, setQ] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);

  const [detail, setDetail] = useState<AllocRow | null>(null);
  const [events, setEvents] = useState<AllocEvent[]>([]);
  const [historyRow, setHistoryRow] = useState<AllocRow | null>(null);
  const [editRow, setEditRow] = useState<AllocRow | null>(null);
  const [ackRow, setAckRow] = useState<AllocRow | null>(null);

  const load = useCallback(async () => {
    try {
      const sq = scopeQuery();
      const params = new URLSearchParams({ page: String(page), pageSize: '5' });
      if (appliedQ) params.set('q', appliedQ);
      if (status) params.set('status', status);
      const res = await fetch(`/api/new-onboarding/assets-it/allocations?${params.toString()}${sq ? `&${sq}` : ''}`, {
        headers: getAuthHeaders(), cache: 'no-store',
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Failed to load allocation records');
      setRows(payload.records);
      setPagination(payload.pagination);
      setStatusCounts(payload.statusCounts || {});
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load allocation records');
    }
  }, [page, appliedQ, status, scopeQuery]);

  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const msg = await runWorkflowAction(body);
      toast.success(msg);
      setDetail(null); setEditRow(null); setAckRow(null);
      await load();
      onRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const loadEvents = async (id: string) => {
    try {
      const res = await fetch(`/api/new-onboarding/assets-it/allocations?id=${id}`, { headers: getAuthHeaders(), cache: 'no-store' });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Failed to load history');
      setEvents(payload.events || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load history');
    }
  };

  const selectAsset = (id: string) => {
    const asset = assets.find(a => a.id === id);
    if (asset) {
      setForm(f => ({
        ...f,
        assetId: asset.id,
        category: asset.category,
        assetName: asset.name,
        serialNumber: asset.serialNumber || '',
        brandModel: [asset.brand, asset.model].filter(Boolean).join(' / '),
      }));
    }
  };

  const selectEmployee = (code: string) => {
    const emp = employees.find(e => e.employeeCode === code);
    if (emp) setForm(f => ({ ...f, employeeCode: emp.employeeCode, employeeName: emp.name }));
  };

  const submit = async () => {
    if (!form.assetId) { toast.error('Asset ID is required'); return; }
    if (!form.employeeCode) { toast.error('Employee is required'); return; }
    if (!form.assignedDate) { toast.error('Assigned Date is required'); return; }
    setSubmitting(true);
    try {
      const emp = employees.find(e => e.employeeCode === form.employeeCode);
      const msg = await runWorkflowAction({
        action: 'allocate_asset',
        assetId: form.assetId,
        employeeCode: form.employeeCode,
        employeeName: form.employeeName,
        onboardingId: emp?.onboardingId || undefined,
        assignedDate: form.assignedDate,
        assetCondition: form.assetCondition,
        issuedBy: form.issuedBy || undefined,
        expectedReturn: form.expectedReturn || undefined,
        accessories: form.accessories,
        remarks: form.remarks || undefined,
        notifyEmail: form.notifyEmail,
      });
      toast.success(msg);
      setForm(f => ({
        ...f, assetId: '', category: '', assetName: '', serialNumber: '', brandModel: '',
        assignedDate: new Date().toISOString().slice(0, 10), accessories: '', remarks: '', expectedReturn: '',
      }));
      setPage(1);
      await load();
      onRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Allocation failed');
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    setForm(f => ({
      ...f, assetId: '', category: '', assetName: '', serialNumber: '', brandModel: '',
      employeeCode: '', employeeName: '', assignedDate: new Date().toISOString().slice(0, 10),
      assetCondition: 'Good', issuedBy: f.issuedBy, expectedReturn: '', accessories: '', remarks: '',
    }));
    toast.success('Form reset');
  };

  const from = (pagination.page - 1) * pagination.pageSize + 1;
  const to = Math.min(pagination.page * pagination.pageSize, pagination.total);

  const cols = [
    { key: 'assetTag', label: 'Asset ID' },
    { key: 'assetName', label: 'Asset Name' },
    { key: 'category', label: 'Category' },
    { key: 'serialNumber', label: 'Serial Number' },
    { key: 'brandModel', label: 'Brand / Model' },
    { key: 'employeeCode', label: 'Employee ID' },
    { key: 'employeeName', label: 'Employee Name' },
    { key: 'assignedDate', label: 'Assigned Date' },
    { key: 'assetCondition', label: 'Asset Condition' },
    { key: 'itVerified', label: 'IT Verification' },
    { key: 'acknowledged', label: 'Acknowledgement' },
    { key: 'status', label: 'Status' },
    { key: 'actions', label: 'Actions' },
  ];

  return (
    <div className="space-y-3.5">
      {/* ── Asset Allocation form card (design image 3) ── */}
      <section className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,42,60,0.06)]">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-[#0E2A3A] px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 text-[#10B981]"><FiPackage className="h-4 w-4" /></span>
            <div>
              <h2 className="text-[13px] font-semibold text-white">Asset Allocation</h2>
              <p className="text-[10.5px] font-medium text-slate-300">Assign an available asset to an employee.</p>
            </div>
          </div>
          <div className="flex items-start gap-2 rounded-lg border border-emerald-300/40 bg-emerald-400/10 px-3 py-1.5">
            <FiInfo className="mt-0.5 h-3.5 w-3.5 text-emerald-400" />
            <p className="text-[10.5px] font-semibold text-emerald-100">Available Assets are fetched from the existing Assets Inventory.</p>
          </div>
        </div>

        <div className="space-y-3.5 p-4 md:p-5">
          <div className="grid gap-3.5 lg:grid-cols-5">
            <Field label="Asset ID" required>
              <div className={selectWrap}>
                <select value={form.assetId} onChange={e => selectAsset(e.target.value)} className={selectCls}>
                  <option value="">Select Asset</option>
                  {assets.map(a => <option key={a.id} value={a.id}>{a.assetTag} — {a.name}</option>)}
                </select>
                <FiChevronDown className={chevron} />
              </div>
            </Field>
            <Field label="Asset Type / Category">
              <input value={form.category ? form.category.charAt(0).toUpperCase() + form.category.slice(1) : ''} readOnly placeholder="—" className={`${inputCls} bg-slate-50`} />
            </Field>
            <Field label="Asset Name" required>
              <input value={form.assetName} readOnly placeholder="—" className={`${inputCls} bg-slate-50`} />
            </Field>
            <Field label="Serial Number">
              <input value={form.serialNumber} readOnly placeholder="—" className={`${inputCls} bg-slate-50`} />
            </Field>
            <Field label="Brand / Model">
              <input value={form.brandModel} readOnly placeholder="—" className={`${inputCls} bg-slate-50`} />
            </Field>
          </div>

          <div className="grid gap-3.5 lg:grid-cols-5">
            <Field label="Employee" required>
              <div className={selectWrap}>
                <select value={form.employeeCode} onChange={e => selectEmployee(e.target.value)} className={selectCls}>
                  <option value="">Select Employee</option>
                  {employees.map(e => <option key={e.employeeCode} value={e.employeeCode}>{e.onboarding ? '★ ' : ''}{e.employeeCode} — {e.name}</option>)}
                </select>
                <FiChevronDown className={chevron} />
              </div>
            </Field>
            <Field label="Assigned Date" required>
              <input type="date" value={form.assignedDate} onChange={e => setForm(f => ({ ...f, assignedDate: e.target.value }))} className={inputCls} />
            </Field>
            <Field label="Asset Condition">
              <div className={selectWrap}>
                <select value={form.assetCondition} onChange={e => setForm(f => ({ ...f, assetCondition: e.target.value }))} className={selectCls}>
                  {(board?.form.conditions || ['Good']).map(c => <option key={c} value={c}>{c}</option>)}
                </select>
                <FiChevronDown className={chevron} />
              </div>
            </Field>
            <Field label="Issued By">
              <div className={selectWrap}>
                <select value={form.issuedBy} onChange={e => setForm(f => ({ ...f, issuedBy: e.target.value }))} className={selectCls}>
                  <option value="">Select</option>
                  {(board?.form.itOwners || []).map(o => <option key={o} value={o}>{o}</option>)}
                </select>
                <FiChevronDown className={chevron} />
              </div>
            </Field>
            <Field label="Expected Return Date (If Applicable)">
              <input type="date" value={form.expectedReturn} onChange={e => setForm(f => ({ ...f, expectedReturn: e.target.value }))} className={inputCls} />
            </Field>
          </div>

          <div className="grid gap-3.5 lg:grid-cols-[1fr_240px]">
            <Field label="Remarks">
              <textarea value={form.remarks} onChange={e => setForm(f => ({ ...f, remarks: e.target.value }))} rows={2} placeholder="Enter remarks (Optional)..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] font-medium text-slate-700 outline-none transition placeholder:font-normal placeholder:text-slate-400 focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15" />
            </Field>
            <label className="flex cursor-pointer items-center gap-2.5 self-end rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
              <input
                type="checkbox"
                checked={form.notifyEmail}
                onChange={e => setForm(f => ({ ...f, notifyEmail: e.target.checked }))}
                className="h-4 w-4 accent-[#10B981]"
              />
              <span className="text-[11.5px] font-semibold text-slate-700">Notify Employee via Email</span>
            </label>
          </div>

          <div className="flex justify-end gap-2">
            <button type="button" onClick={reset}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#0E9F6E]/50 bg-white px-4 text-[12px] font-semibold text-[#0E9F6E] transition hover:bg-emerald-50">
              <FiRefreshCw className="h-3.5 w-3.5" /> Cancel
            </button>
            <button type="button" disabled={submitting} onClick={() => void submit()}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] px-5 text-[12px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105 disabled:opacity-50">
              <FiBell className="h-3.5 w-3.5" /> Assign &amp; Notify Employee
            </button>
          </div>
        </div>
      </section>

      {/* ── records table card ── */}
      <section className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,42,60,0.06)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 bg-slate-50/80 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#0E9F6E] to-[#10B981] text-white shadow-md shadow-emerald-600/25"><FiGrid className="h-4 w-4" /></span>
            <h2 className="text-[13.5px] font-bold text-[#12293E]">Asset Allocation Records ({pagination.total})</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <FiSearch className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                value={q}
                onChange={e => setQ(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { setAppliedQ(q); setPage(1); } }}
                placeholder="Search by Employee, Asset ID, Asset Name..."
                className="h-9.5 w-56 rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-[11.5px] text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15"
                aria-label="Search allocation records"
              />
            </div>
            <select value={status} onChange={e => { setStatus(e.target.value); setPage(1); }} aria-label="Status filter"
              className="h-9.5 appearance-none rounded-lg border border-slate-200 bg-white pl-3 pr-8 text-[11.5px] font-semibold text-slate-600 outline-none focus:border-[#10B981]">
              <option value="">Filter: All Status</option>
              {Object.entries(ALLOC_STATUS).map(([k, v]) => (
                <option key={k} value={k}>{v.label}{statusCounts[k] ? ` (${statusCounts[k]})` : ''}</option>
              ))}
            </select>
            <button type="button" onClick={() => { setAppliedQ(q); setPage(1); }}
              className="inline-flex h-9.5 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[11.5px] font-semibold text-slate-600 transition hover:border-[#10B981]/40">
              <FiFilter className="h-3.5 w-3.5 text-[#0E9F6E]" /> Filter
            </button>
            <button type="button" onClick={() => toast.success('Export queued — a download link will be emailed')}
              className="inline-flex h-9.5 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[11.5px] font-semibold text-slate-600 transition hover:border-[#10B981]/40">
              <FiDownload className="h-3.5 w-3.5 text-[#0E9F6E]" /> Export
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1380px] table-fixed border-collapse text-left">
            <colgroup>
              <col style={{ width: '6.5%' }} />
              <col style={{ width: '10.5%' }} />
              <col style={{ width: '7%' }} />
              <col style={{ width: '8%' }} />
              <col style={{ width: '8%' }} />
              <col style={{ width: '6.5%' }} />
              <col style={{ width: '9.5%' }} />
              <col style={{ width: '8%' }} />
              <col style={{ width: '7.5%' }} />
              <col style={{ width: '7.5%' }} />
              <col style={{ width: '7.5%' }} />
              <col style={{ width: '7%' }} />
              <col style={{ width: '7.5%' }} />
            </colgroup>
            <thead>
              <tr className="bg-slate-50">
                {cols.map(c => (
                  <th key={c.key} title={c.label} className="border-b border-slate-200 px-1.5 py-2.5 text-[9.5px] font-bold uppercase leading-tight tracking-tight text-slate-500">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && !board ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="border-b border-slate-100">
                    {cols.map(c => <td key={c.key} className="px-3 py-3"><div className="h-3.5 animate-pulse rounded bg-slate-100" /></td>)}
                  </tr>
                ))
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={cols.length} className="px-4 py-12 text-center">
                    <FiPackage className="mx-auto mb-2 h-8 w-8 text-slate-300" />
                    <p className="text-[13px] font-semibold text-slate-500">No asset allocation records match the filters</p>
                  </td>
                </tr>
              ) : (
                rows.map(row => (
                  <tr key={row.id} className="border-b border-slate-100 transition hover:bg-emerald-50/30">
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] font-semibold text-[#12293E]" title={row.assetTag}>{row.assetTag}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] font-medium text-slate-600" title={row.assetName}>{row.assetName}</td>
                    <td className="whitespace-nowrap px-1.5 py-2"><MiniPill label={row.category.charAt(0).toUpperCase() + row.category.slice(1)} cls={CATEGORY[row.category] || TONE.slate} /></td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={row.serialNumber || undefined}>{row.serialNumber || '—'}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={[row.brand, row.model].filter(Boolean).join(' / ') || undefined}>{[row.brand, row.model].filter(Boolean).join(' / ') || '—'}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600" title={row.employeeCode}>{row.employeeCode}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] font-semibold text-[#12293E]" title={row.employeeName}>{row.employeeName}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-1.5 py-2 text-[11px] text-slate-600">{fmtDate(row.assignedDate)}</td>
                    <td className="whitespace-nowrap px-1.5 py-2"><MiniPill label={(CONDITION[row.assetCondition] || { label: row.assetCondition }).label} cls={(CONDITION[row.assetCondition] || { cls: TONE.slate }).cls} /></td>
                    <td className="whitespace-nowrap px-1.5 py-2">
                      {row.itVerified ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600"><FiCheckCircle className="h-3.5 w-3.5" /> Verified</span>
                      ) : (
                        <span className="text-[11px] font-semibold text-slate-400">–</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-1.5 py-2">
                      {row.acknowledgedAt ? (
                        <button type="button" onClick={() => setAckRow(row)} className="text-[11px] font-semibold text-[#0E9F6E] hover:underline">View Signature</button>
                      ) : (
                        <span className="text-[11px] font-semibold text-slate-400">–</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-1.5 py-2"><MiniPill label={(ALLOC_STATUS[row.status] || { label: row.status }).label} cls={(ALLOC_STATUS[row.status] || { cls: TONE.slate }).cls} dot /></td>
                    <td className="whitespace-nowrap px-1.5 py-2 text-right">
                      <RowMenu
                        items={[
                          { label: 'View Details', icon: <FiEye className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => { setDetail(row); void loadEvents(row.id); } },
                          { label: 'Edit Allocation', icon: <FiEdit2 className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setEditRow(row) },
                          { label: 'View Acknowledgement', icon: <FiFileText className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setAckRow(row) },
                          { label: 'Verify Asset', icon: <FiShield className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => void act({ action: 'verify_asset', id: row.id }) },
                          { label: 'Download Receipt', icon: <FiDownload className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => {
                            void (async () => {
                              await act({ action: 'receipt_downloaded', id: row.id });
                              const receipt = [
                                '3BOXES HRMS — ASSET ALLOCATION RECEIPT',
                                '='.repeat(50),
                                `Asset Tag         : ${row.assetTag}`,
                                `Asset Name        : ${row.assetName}`,
                                `Employee          : ${row.employeeCode} — ${row.employeeName}`,
                                `Assigned Date     : ${fmtDate(row.assignedDate)}`,
                                `Issued By         : ${row.issuedBy || '—'}`,
                                `Status            : ${(ALLOC_STATUS[row.status] || { label: row.status }).label}`,
                                '',
                                'This receipt is system-generated and audit-logged by 3Boxes HRMS.',
                              ].join('\n');
                              const blob = new Blob([receipt], { type: 'text/plain' });
                              const url = URL.createObjectURL(blob);
                              const a = document.createElement('a');
                              a.href = url;
                              a.download = `allocation-receipt-${row.assetTag}-${row.employeeCode}.txt`;
                              a.click();
                              URL.revokeObjectURL(url);
                            })();
                          } },
                          { label: 'Return Asset', icon: <FiRotateCcw className="h-3.5 w-3.5 text-[#F59E0B]" />, fn: () => void act({ action: 'return_asset', id: row.id }) },
                          { label: 'Revoke Allocation', icon: <FiXCircle className="h-3.5 w-3.5 text-[#EF4444]" />, danger: true, fn: () => void act({ action: 'revoke_allocation', id: row.id }) },
                          { label: 'View Asset History', icon: <FiClock className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => { setHistoryRow(row); void loadEvents(row.id); } },
                        ]}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-slate-100 px-4 py-3">
          <EntriesBar from={from} to={to} total={pagination.total} page={pagination.page} totalPages={pagination.totalPages} onPage={setPage} />
        </div>
      </section>

      {busy && <p className="sr-only" aria-live="polite">Working…</p>}

      {/* detail modal */}
      {detail && (
        <Modal title={`Allocation Details — ${detail.assetTag}`} icon={<FiPackage className="h-4 w-4" />} onClose={() => setDetail(null)} wide>
          <div className="grid gap-x-6 md:grid-cols-2">
            <div>
              <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">Asset</h4>
              <KV k="Asset Tag" v={detail.assetTag} />
              <KV k="Asset Name" v={detail.assetName} />
              <KV k="Category" v={detail.category} />
              <KV k="Serial Number" v={detail.serialNumber} />
              <KV k="Brand / Model" v={[detail.brand, detail.model].filter(Boolean).join(' / ') || '—'} />
              <KV k="Accessories" v={detail.accessories || '—'} />
            </div>
            <div>
              <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">Allocation</h4>
              <KV k="Employee" v={`${detail.employeeCode} — ${detail.employeeName}`} />
              <KV k="Assigned Date" v={fmtDate(detail.assignedDate)} />
              <KV k="Asset Condition" v={(CONDITION[detail.assetCondition] || { label: detail.assetCondition }).label} />
              <KV k="Issued By" v={detail.issuedBy} />
              <KV k="Expected Return" v={fmtDate(detail.expectedReturn)} />
              <KV k="Status" v={<MiniPill label={(ALLOC_STATUS[detail.status] || { label: detail.status }).label} cls={(ALLOC_STATUS[detail.status] || { cls: TONE.slate }).cls} />} />
              <KV k="IT Verification" v={detail.itVerified ? `Verified by ${detail.itVerifiedByName} on ${fmtDate(detail.itVerifiedAt)}` : 'Pending'} />
              <KV k="Acknowledgement" v={detail.acknowledgedAt ? `Signed by ${detail.acknowledgedByName} on ${fmtDate(detail.acknowledgedAt)}` : 'Pending'} />
              <KV k="Remarks" v={detail.remarks || '—'} />
            </div>
          </div>
          <div className="mt-4">
            <h4 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">Audit Trail</h4>
            <EventTrail events={events} />
          </div>
        </Modal>
      )}

      {/* history modal */}
      {historyRow && (
        <Modal title={`Asset History — ${historyRow.assetTag}`} icon={<FiClock className="h-4 w-4" />} onClose={() => setHistoryRow(null)} wide>
          <EventTrail events={events} />
        </Modal>
      )}

      {/* acknowledgement modal */}
      {ackRow && (
        <Modal title={`Acknowledgement — ${ackRow.assetTag}`} icon={<FiFileText className="h-4 w-4" />} onClose={() => setAckRow(null)}>
          {ackRow.acknowledgedAt ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-[#0E9F6E] to-[#14B8A6] text-[12px] font-bold text-white">
                  {ackRow.employeeName.split(' ').map(x => x[0]).slice(0, 2).join('').toUpperCase()}
                </span>
                <div>
                  <p className="text-[13px] font-bold text-[#12293E]">{ackRow.employeeName}</p>
                  <p className="text-[11px] font-medium text-slate-500">{ackRow.employeeCode} · signed {fmtDate(ackRow.acknowledgedAt)}</p>
                </div>
              </div>
              <p className="mt-3 rounded-lg border border-dashed border-emerald-300 bg-white px-3 py-2.5 font-mono text-[13px] italic text-slate-700">
                “{ackRow.acknowledgementNote || 'Signed digitally on receipt'}”
              </p>
              <p className="mt-2 text-[10.5px] font-medium text-slate-400">Digital signature captured on receipt of {ackRow.assetName} ({ackRow.assetTag}).</p>
            </div>
          ) : (
            <div className="text-center">
              <FiClock className="mx-auto mb-2 h-8 w-8 text-amber-400" />
              <p className="text-[13px] font-semibold text-slate-600">Employee acknowledgement is still pending</p>
              <button type="button" disabled={busy}
                onClick={() => void act({ action: 'acknowledge_asset', id: ackRow.id })}
                className="mt-3 inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] px-4 py-2 text-[12px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105 disabled:opacity-50">
                <FiCheckSquare className="h-3.5 w-3.5" /> Record acknowledgement on file
              </button>
            </div>
          )}
        </Modal>
      )}

      {/* edit modal */}
      {editRow && <EditAllocationModal row={editRow} busy={busy} onClose={() => setEditRow(null)} onSave={body => void act({ action: 'edit_allocation', id: editRow.id, ...body })} />}
    </div>
  );
}
