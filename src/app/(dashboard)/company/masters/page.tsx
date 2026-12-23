'use client';

/**
 * Company Masters hub — /company/masters
 *
 * The "All masters" grid from the reference Company Dashboard's Masters tab:
 * 15 cards (3 entities + 3 real-table masters + 9 generic masters) with live
 * counts, search and group filter chips. Entity cards link to their pages;
 * generic masters open /company/masters/[type].
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { apiFetch, useCompanyData } from '@/components/company/useCompanyData';
import { COMPANY_MASTERS, ENTITY_CARDS, REAL_TABLE_MASTERS, MASTER_GROUPS } from '@/components/company/masters-config';
import { CoIcon } from '@/components/company/co-icons';

type Card = { key: string; title: string; description: string; icon: string; color: string; bg: string; href: string; count: number | null; generic?: boolean };

export default function MastersHubPage() {
  const router = useRouter();
  const { companies, plants, branches, departments, designations } = useCompanyData({
    modules: ['companies', 'plants', 'branches', 'departments', 'designations'],
  });

  const [q, setQ] = useState('');
  const [group, setGroup] = useState<string>('All');
  const [masterCounts, setMasterCounts] = useState<Record<string, number | null>>({});

  // Generic master counts via /api/employee-masters (items are small lists)
  const loadCounts = useCallback(async () => {
    const out: Record<string, number | null> = {};
    await Promise.all(COMPANY_MASTERS.map(async (m) => {
      try {
        const res = await apiFetch<{ items: Array<{ id: string }> }>(`/api/employee-masters?type=${m.apiType}`);
        // The API returns full items; count them client-side.
        out[m.key] = (res.items || []).length;
      } catch {
        out[m.key] = null;
      }
    }));
    setMasterCounts(out);
  }, []);

  useEffect(() => { loadCounts(); }, [loadCounts]);

  const cards: Card[] = useMemo(() => [
    ...ENTITY_CARDS.map((c) => ({
      ...c,
      count: c.key === 'companies' ? companies.length : c.key === 'plants' ? plants.length : branches.length,
    })),
    ...REAL_TABLE_MASTERS.map((c) => ({
      ...c,
      count: c.key === 'departments' ? departments.length : designations.length,
    })),
    ...COMPANY_MASTERS.map((m) => ({
      key: m.key, title: m.title, description: m.description, icon: m.icon, color: m.color, bg: m.bg,
      href: `/company/masters/${m.key}`, count: masterCounts[m.key] ?? null, generic: true,
    })),
  ], [companies.length, plants.length, branches.length, departments.length, designations.length, masterCounts]);

  const groupOf = (c: Card): string => {
    if (ENTITY_CARDS.some((e) => e.key === c.key)) return 'Entities';
    if (REAL_TABLE_MASTERS.some((e) => e.key === c.key)) {
      return c.key === 'departments' || c.key === 'designations' ? 'Organisation' : 'Organisation';
    }
    const gm = COMPANY_MASTERS.find((m) => m.key === c.key);
    return gm?.group || 'Organisation';
  };

  const ql = q.toLowerCase();
  const list = cards.filter((c) => (group === 'All' || groupOf(c) === group) && c.title.toLowerCase().includes(ql));
  const counted = cards.filter((c) => typeof c.count === 'number' && c.count >= 0).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center shadow-sm ring-1 ring-teal-100">
            <CoIcon name="database" className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-thb-text-primary">All Masters</h1>
            <p className="text-sm text-thb-text-secondary">{counted} of {cards.length} masters · open one to create, view or edit records</p>
          </div>
        </div>
        <button onClick={() => router.push('/company/settings')} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-thb-border text-sm font-medium text-thb-text-secondary hover:bg-slate-50">
          <CoIcon name="settings" className="w-4 h-4" /> Company Settings
        </button>
      </div>

      <div className="thb-card overflow-hidden">
        <div className="px-4 py-3 border-b border-thb-border bg-slate-50/50 flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <CoIcon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-thb-text-muted" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search masters" className="w-full pl-10 pr-4 py-2 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-400" />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {MASTER_GROUPS.map((g) => (
              <button key={g} onClick={() => setGroup(g)} className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${group === g ? 'bg-teal-500 text-white shadow-sm' : 'bg-slate-100 text-thb-text-secondary hover:bg-slate-200'}`}>
                {g}<em className={`ml-1 not-italic font-bold ${group === g ? 'text-white/80' : 'text-thb-text-muted'}`}>{g === 'All' ? cards.length : cards.filter((c) => groupOf(c) === g).length}</em>
              </button>
            ))}
          </div>
        </div>

        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {list.map((c) => (
            <Link key={c.key} href={c.href} className="relative rounded-xl border border-thb-border bg-white p-4 hover:border-teal-300 hover:shadow-md transition-all group">
              <div className="flex items-start justify-between">
                <span className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: c.bg, color: c.color }}>
                  <CoIcon name={c.icon} className="w-4 h-4" />
                </span>
                <span className="text-xl font-extrabold text-thb-text-primary/80">{c.count ?? '…'}</span>
              </div>
              <h5 className="mt-2.5 text-[13.5px] font-bold text-thb-text-primary">{c.title}</h5>
              <p className="mt-0.5 text-[11.5px] text-thb-text-muted leading-relaxed min-h-[33px]">{c.description}</p>
              <div className="mt-2.5 pt-2.5 border-t border-dashed border-thb-border flex items-center justify-between text-[11px] text-thb-text-muted">
                <span>{typeof c.count === 'number' ? `${c.count} record${c.count === 1 ? '' : 's'}` : 'Loading…'}</span>
                <span className="font-semibold text-teal-600 inline-flex items-center gap-0.5">Open <CoIcon name="chevRight" className="w-3 h-3 group-hover:translate-x-0.5 transition-transform" /></span>
              </div>
            </Link>
          ))}
          {list.length === 0 && (
            <div className="col-span-full text-center py-12 text-sm text-thb-text-muted">No masters match &quot;{q}&quot;.</div>
          )}
        </div>
      </div>

      <div className="thb-card border-l-4 border-l-teal-500">
        <div className="p-4 flex items-start gap-3">
          <CoIcon name="info" className="w-5 h-5 text-teal-500 flex-shrink-0 mt-0.5" />
          <div className="text-sm text-slate-700 flex-1">
            <p className="font-semibold text-slate-900 mb-0.5">Company masters feed every other module</p>
            <p className="text-xs text-slate-600">Departments, designations, grades, branches, employee types and roles appear on every employee profile; cost centers, banks and currencies are used by payroll; plants and branches drive attendance &amp; leave locations. Changes here apply everywhere — instantly.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
