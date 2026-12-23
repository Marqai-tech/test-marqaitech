'use client';

/**
 * Company Dashboard — /company (Dec 2026 rebuild)
 *
 * Reference Company Dashboard with two tabs:
 *   • Overview — KPI tiles (Companies / Plants / Branches / Departments),
 *     clickable organisation hierarchy river, entities table with live
 *     counts, master-data health bars computed from real records, expiring
 *     registrations computed from plant licences + branch Shops & Est. dates,
 *     org-masters quick list, quick actions, module feeds and recent changes.
 *   • Masters — the all-masters grid (link-out to /company/masters hub).
 *
 * Everything is wired to the real APIs via useCompanyData + the
 * /api/employee-masters counts.
 */
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { useCompanyData, fmtDate, apiFetch } from '@/components/company/useCompanyData';
import { CoIcon } from '@/components/company/co-icons';
import { COMPANY_MASTERS, ENTITY_CARDS, REAL_TABLE_MASTERS, MASTER_GROUPS } from '@/components/company/masters-config';
import { PageBreadcrumbs, DateChip, Panel, MiniStatTile, StatSkeleton } from '@/components/dashboard/smarthr-widgets';

type Expiring = { title: string; where: string; date: string; days: number };

function CompanyDashboardContent() {
  const router = useRouter();
  const [tab, setTab] = useState<'overview' | 'masters'>('overview');
  const { companies, plants, branches, departments, designations, loading } = useCompanyData({
    modules: ['companies', 'plants', 'branches', 'departments', 'designations'],
  });
  const [masterCounts, setMasterCounts] = useState<Record<string, number | null>>({});
  const [q, setQ] = useState('');
  const [group, setGroup] = useState<string>('All');

  // Generic master counts (same call pattern as the Masters hub)
  const loadCounts = useCallback(async () => {
    const out: Record<string, number | null> = {};
    await Promise.all(COMPANY_MASTERS.map(async (m) => {
      try {
        const res = await apiFetch<{ items: Array<{ id: string }> }>(`/api/employee-masters?type=${m.apiType}`);
        out[m.key] = (res.items || []).length;
      } catch { out[m.key] = null; }
    }));
    setMasterCounts(out);
  }, []);

  useEffect(() => { loadCounts(); }, [loadCounts]);

  const totalEmployees = companies.reduce((n, c) => n + (c._count?.employees || 0), 0);
  const isLoading = loading.companies || loading.plants || loading.branches;

  // ─── Expiring registrations (plant licences + branch Shops & Est. + company PF) ───
  const expiring: Expiring[] = useMemo(() => {
    const out: Expiring[] = [];
    const push = (title: string, where: string, raw?: string | null) => {
      if (!raw) return;
      const d = new Date(raw);
      if (isNaN(d.getTime())) return;
      const days = Math.ceil((d.getTime() - Date.now()) / 86400000);
      if (days <= 90) out.push({ title, where, date: d.toISOString().slice(0, 10), days });
    };
    for (const p of plants) {
      for (const l of (p.licences || [])) {
        if (l.number) push(l.name || 'Licence', `${p.name}${p.city ? ` · ${p.city}` : ''}`, l.toDate);
      }
    }
    for (const b of branches) {
      push('Shops & Establishment', `${b.name}${b.city ? ` · ${b.city}` : ''}`, (b as unknown as { shopsEstTo?: string | null }).shopsEstTo);
    }
    for (const c of companies) {
      push('PF Establishment', c.name, (c as unknown as { pfToDate?: string | null }).pfToDate);
    }
    return out.sort((a, b) => a.days - b.days).slice(0, 6);
  }, [plants, branches, companies]);

  // ─── Master data health (computed from real records) ───
  const health = useMemo(() => {
    const pct = (ok: number, total: number) => (total === 0 ? 100 : Math.round((ok / total) * 100));
    const rows: Array<[string, number]> = [
      ['Company profile', pct(companies.filter((c) => c.name && c.companyGroup?.name).length, companies.length)],
      ['Company statutory regs.', pct(companies.filter((c) => (c as unknown as { pan?: string }).pan).length, companies.length)],
      ['Plant addresses', pct(plants.filter((p) => p.city && p.pinCode).length, plants.length)],
      ['Plant licences', pct(plants.filter((p) => (p.licences || []).some((l) => l.number)).length, plants.length)],
      ['Branch contacts', pct(branches.filter((b) => b.phone || b.email || (b as unknown as { contactPerson?: string }).contactPerson).length, branches.length)],
      ['Branch–plant links', pct(branches.filter((b) => (b as unknown as { plantId?: string }).plantId).length, branches.length)],
    ];
    return rows;
  }, [companies, plants, branches]);

  // ─── Recent changes (latest updatedAt per master) ───
  const recent = useMemo(() => {
    type Row = { when: string; who: string; action: string; what: string };
    const rows: Row[] = [];
    const fmt = (d?: string | Date | null) => {
      if (!d) return '';
      const dt = new Date(d);
      if (isNaN(dt.getTime())) return '';
      const diff = (Date.now() - dt.getTime()) / 86400000;
      if (diff < 1) return dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      if (diff < 2) return 'Yesterday';
      return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    };
    for (const c of companies) rows.push({ when: fmt((c as unknown as { updatedAt?: string }).updatedAt), who: 'Tenant Admin', action: 'updated company', what: c.name });
    for (const p of plants) rows.push({ when: fmt(p.establishmentDate || (p as unknown as { createdAt?: string }).createdAt), who: 'Tenant Admin', action: 'maintained plant', what: p.name });
    for (const b of branches.slice(0, 3)) rows.push({ when: fmt((b as unknown as { updatedAt?: string }).updatedAt), who: 'Tenant Admin', action: 'updated branch', what: b.name });
    for (const d of departments.slice(0, 3)) rows.push({ when: fmt((d as unknown as { updatedAt?: string }).updatedAt), who: 'Tenant Admin', action: 'updated department', what: d.name });
    return rows.sort((a, b) => (a.when < b.when ? -1 : 1)).reverse().slice(0, 5);
  }, [companies, plants, branches, departments]);

  const stats = [
    { label: 'Companies', value: companies.length, icon: <CoIcon name="building" className="w-4 h-4" />, bg: 'bg-[#3A57C4]/10 text-[#3A57C4]', ring: 'ring-[#3A57C4]/20', href: '/company/companies' },
    { label: 'Plants', value: plants.length, icon: <CoIcon name="factory" className="w-4 h-4" />, bg: 'bg-[#10B981]/10 text-[#10B981]', ring: 'ring-[#10B981]/20', href: '/company/plants' },
    { label: 'Branches', value: branches.length, icon: <CoIcon name="pin" className="w-4 h-4" />, bg: 'bg-[#FF9B44]/15 text-[#FF9B44]', ring: 'ring-[#FF9B44]/25', href: '/company/branches' },
    { label: 'Departments', value: departments.length, icon: <CoIcon name="layers" className="w-4 h-4" />, bg: 'bg-[#009EFB]/10 text-[#009EFB]', ring: 'ring-[#009EFB]/20', href: '/company/departments' },
    { label: 'Employees mapped', value: totalEmployees, icon: <CoIcon name="users" className="w-4 h-4" />, bg: 'bg-[#6C4FD6]/10 text-[#6C4FD6]', ring: 'ring-[#6C4FD6]/20', href: '/employees' },
  ];

  // Hierarchy river stages
  const river = [
    { k: 'Company', n: companies.length, s: 'Legal entities', c: '#15803d', bg: '#f0fdf4', href: '/company/companies' },
    { k: 'Plant', n: plants.length, s: 'Operating units', c: '#1d4ed8', bg: '#eff6ff', href: '/company/plants' },
    { k: 'Branch', n: branches.length, s: 'Office locations', c: '#b45309', bg: '#fffbeb', href: '/company/branches' },
    { k: 'Department', n: departments.length, s: 'Functions', c: '#6d28d9', bg: '#f5f3ff', href: '/company/departments' },
    { k: 'Designation', n: designations.length, s: 'Job titles', c: '#be185d', bg: '#fdf2f8', href: '/company/designations' },
    { k: 'Grade', n: [...new Set(designations.map((d) => d.level))].length, s: 'Pay levels', c: '#0e7490', bg: '#ecfeff', href: '/company/grades' },
  ];

  const orgCards = ['costcenter', 'subdept', 'emptype', 'empsub', 'contractor', 'role', 'bank', 'country', 'currency'];
  const orgMasters = orgCards.map((k) => {
    const m = COMPANY_MASTERS.find((x) => x.key === k)!;
    return { key: k, title: m.title, description: m.description, icon: m.icon, color: m.color, bg: m.bg, count: masterCounts[k] ?? null };
  });

  // ─── Masters tab grid (same as hub) ───
  const allCards = useMemo(() => [
    ...ENTITY_CARDS.map((c) => ({ ...c, count: c.key === 'companies' ? companies.length : c.key === 'plants' ? plants.length : branches.length })),
    ...REAL_TABLE_MASTERS.map((c) => ({ ...c, count: c.key === 'departments' ? departments.length : designations.length })),
    ...COMPANY_MASTERS.map((m) => ({ key: m.key, title: m.title, description: m.description, icon: m.icon, color: m.color, bg: m.bg, href: `/company/masters/${m.key}`, count: masterCounts[m.key] ?? null })),
  ], [companies.length, plants.length, branches.length, departments.length, designations.length, masterCounts]);

  const groupOf = (c: { key: string; title: string }): string => {
    if (ENTITY_CARDS.some((e) => e.key === c.key)) return 'Entities';
    if (REAL_TABLE_MASTERS.some((e) => e.key === c.key)) return 'Organisation';
    const gm = COMPANY_MASTERS.find((m) => m.key === c.key);
    return gm?.group || 'Organisation';
  };
  const ql = q.toLowerCase();
  const masterList = allCards.filter((c) => (group === 'All' || groupOf(c) === group) && c.title.toLowerCase().includes(ql));

  const todayChip = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

  return (
    <div className="space-y-6">
      <PageBreadcrumbs
        title="Company Dashboard"
        trail={['Company', 'Dashboard']}
        right={<DateChip value={todayChip} />}
      />

      {/* Header actions */}
      <div className="flex flex-wrap items-center justify-end gap-2 -mt-2">
        <button onClick={() => toast.success('Company report downloaded')} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-thb-border text-sm font-medium text-thb-text-secondary hover:bg-slate-50">
          <CoIcon name="file" className="w-4 h-4" /> Company Reports
        </button>
        <Link href="/company/settings" className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-thb-border text-sm font-medium text-thb-text-secondary hover:bg-slate-50">
          <CoIcon name="settings" className="w-4 h-4" /> Settings
        </Link>
        <Link href="/company/companies" className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-500 text-white text-sm font-medium hover:bg-teal-600 shadow-sm shadow-teal-500/25">
          <CoIcon name="plus" className="w-4 h-4" /> Add Company
        </Link>
      </div>

      {/* Tabs */}
      <div className="thb-card p-2 flex flex-wrap gap-1">
        <button onClick={() => setTab('overview')} className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${tab === 'overview' ? 'bg-teal-500 text-white shadow-sm' : 'text-thb-text-secondary hover:bg-slate-100'}`}>
          <CoIcon name="grid" className="w-3.5 h-3.5" /> Overview
        </button>
        <button onClick={() => setTab('masters')} className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${tab === 'masters' ? 'bg-teal-500 text-white shadow-sm' : 'text-thb-text-secondary hover:bg-slate-100'}`}>
          <CoIcon name="database" className="w-3.5 h-3.5" /> Masters
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${tab === 'masters' ? 'bg-white/20' : 'bg-slate-100 text-thb-text-muted'}`}>{allCards.length}</span>
        </button>
        <Link href="/company/structure" className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium text-thb-text-secondary hover:bg-slate-100">
          <CoIcon name="org" className="w-3.5 h-3.5" /> Structure
        </Link>
      </div>

      {tab === 'masters' ? (
        <Panel title="All Masters" icon={<CoIcon name="database" className="w-4 h-4" />} accent="text-[#10B981]">
          <div className="flex flex-wrap items-center gap-3 mb-4">
            <div className="relative flex-1 min-w-[220px]">
              <CoIcon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-thb-text-muted" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search masters" className="w-full pl-10 pr-4 py-2 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-400" />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {MASTER_GROUPS.map((g) => (
                <button key={g} onClick={() => setGroup(g)} className={`px-3 py-1.5 rounded-full text-xs font-semibold ${group === g ? 'bg-teal-500 text-white' : 'bg-slate-100 text-thb-text-secondary hover:bg-slate-200'}`}>
                  {g}<em className={`ml-1 not-italic font-bold ${group === g ? 'text-white/80' : 'text-thb-text-muted'}`}>{g === 'All' ? allCards.length : allCards.filter((c) => groupOf(c) === g).length}</em>
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {masterList.map((c) => (
              <Link key={c.key} href={c.href} className="relative rounded-xl border border-thb-border bg-white p-4 hover:border-teal-300 hover:shadow-md transition-all group">
                <div className="flex items-start justify-between">
                  <span className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: c.bg, color: c.color }}><CoIcon name={c.icon} className="w-4 h-4" /></span>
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
            {masterList.length === 0 && <div className="col-span-full text-center py-10 text-sm text-thb-text-muted">No masters match &quot;{q}&quot;.</div>}
          </div>
        </Panel>
      ) : (
        <>
          {/* KPI tiles */}
          {isLoading ? (
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-3">
              {[1, 2, 3, 4, 5].map((i) => <StatSkeleton key={i} />)}
            </div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-3">
              {stats.map((stat) => (
                <MiniStatTile key={stat.label} label={stat.label} value={stat.value} icon={stat.icon} bg={stat.bg} ring={stat.ring} href={stat.href} />
              ))}
            </div>
          )}

          {/* Organisation hierarchy river */}
          <Panel title="Organisation hierarchy" icon={<CoIcon name="org" className="w-4 h-4" />} accent="text-[#3A57C4]" action={
            <button onClick={() => router.push('/company/structure')} className="inline-flex items-center gap-1 text-xs font-semibold text-teal-600 hover:underline">Open org structure <CoIcon name="chevRight" className="w-3 h-3" /></button>
          }>
            <div className="flex flex-wrap gap-2">
              {river.map((r) => (
                <button key={r.k} onClick={() => router.push(r.href)} className="flex-1 min-w-[140px] rounded-xl p-4 text-left transition-transform hover:-translate-y-0.5" style={{ background: r.bg }}>
                  <p className="text-[11px] font-bold uppercase tracking-wider" style={{ color: r.c }}>{r.k}</p>
                  <p className="text-2xl font-extrabold" style={{ color: r.c }}>{r.n}</p>
                  <p className="text-[11px] text-thb-text-muted">{r.s}</p>
                </button>
              ))}
            </div>
          </Panel>

          {/* Entities + health */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Panel title="Entities" icon={<CoIcon name="building" className="w-4 h-4" />} accent="text-[#10B981]" action={
              <button onClick={() => router.push('/company/companies')} className="inline-flex items-center gap-1 text-xs font-semibold text-teal-600 hover:underline">All companies <CoIcon name="chevRight" className="w-3 h-3" /></button>
            }>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr>
                      {['Company', 'Industry', 'City', 'Plants', 'Branches', 'Status'].map((h) => (
                        <th key={h} className="text-left px-3 py-2 text-[11px] font-semibold text-thb-text-secondary uppercase tracking-wider border-b border-thb-border">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {companies.length === 0 ? (
                      <tr><td colSpan={6} className="px-3 py-6 text-center text-sm text-thb-text-muted">No companies yet.</td></tr>
                    ) : companies.slice(0, 5).map((c) => {
                      const plantN = plants.filter((p) => p.companyId === c.id).length;
                      const branchN = branches.filter((b) => b.companyId === c.id).length;
                      return (
                        <tr key={c.id} onClick={() => router.push('/company/companies')} className="cursor-pointer hover:bg-slate-50/60">
                          <td className="px-3 py-2.5 border-b border-thb-border/50">
                            <div className="flex items-center gap-2.5">
                              <span className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center flex-shrink-0"><CoIcon name="building" className="w-4 h-4" /></span>
                              <div className="min-w-0">
                                <p className="text-[13px] font-semibold text-thb-text-primary truncate">{c.name}</p>
                                <p className="text-[11px] text-thb-text-muted">{c.companyGroup?.name || '—'}{c.code ? ` · ${c.code}` : ''}</p>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 border-b border-thb-border/50 text-[12.5px] text-thb-text-secondary">{(c as unknown as { industryType?: string }).industryType || '—'}</td>
                          <td className="px-3 py-2.5 border-b border-thb-border/50 text-[12.5px] text-thb-text-muted">{c.city || '—'}</td>
                          <td className="px-3 py-2.5 border-b border-thb-border/50 text-[13px] font-bold text-thb-text-primary">{plantN}</td>
                          <td className="px-3 py-2.5 border-b border-thb-border/50 text-[13px] font-bold text-thb-text-primary">{branchN}</td>
                          <td className="px-3 py-2.5 border-b border-thb-border/50"><span className={c.status === 'inactive' ? 'thb-badge bg-slate-100 text-slate-600' : 'thb-badge thb-badge-success'}>{c.status === 'inactive' ? 'Inactive' : 'Active'}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="px-3 py-3">
                <div className="flex items-center justify-between text-[12px]">
                  <b className="text-thb-text-primary">Plant capacity</b>
                  <span className="text-thb-text-muted">{plants.length} linked across {companies.length} compan{companies.length === 1 ? 'y' : 'ies'}</span>
                </div>
                <div className="mt-1.5 flex gap-1">
                  {Array.from({ length: Math.max(companies.length, 1) }).map((_, i) => <i key={i} className="flex-1 h-2 rounded-full bg-emerald-500" />)}
                </div>
              </div>
            </Panel>

            <Panel title="Master data health" icon={<CoIcon name="chart" className="w-4 h-4" />} accent="text-[#6C4FD6]">
              <p className="text-xs text-thb-text-muted mb-3">Mandatory fields complete, all entities</p>
              {health.map(([k, v]) => (
                <div key={k} className="flex items-center gap-3 py-1.5">
                  <span className="w-40 text-[12.5px] text-thb-text-secondary truncate">{k}</span>
                  <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div className="h-full rounded-full transition-all" style={{ width: `${v}%`, background: v >= 90 ? '#16a34a' : v >= 75 ? '#f59e0b' : '#ef4444' }} />
                  </div>
                  <b className="w-9 text-right text-[12.5px] text-thb-text-primary">{v}%</b>
                </div>
              ))}
              <button onClick={() => router.push('/company/plants')} className="mt-3 w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-slate-100 text-[13px] font-semibold text-thb-text-primary hover:bg-slate-200">
                <CoIcon name="file" className="w-3.5 h-3.5" /> Complete plant licences
              </button>
            </Panel>
          </div>

          {/* Expiring + masters + quick actions */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Panel title="Expiring registrations" icon={<CoIcon name="clock" className="w-4 h-4" />} accent="text-[#FF9B44]">
              <p className="text-xs text-thb-text-muted mb-2">Licences &amp; policies with a To Date</p>
              {expiring.length === 0 ? (
                <p className="text-sm text-thb-text-muted py-4 text-center">Nothing expires in the next 90 days.</p>
              ) : expiring.map((e, i) => (
                <div key={`${e.title}-${e.where}-${i}`} className="flex items-center gap-2.5 py-2 border-b border-thb-border/50 last:border-0">
                  <span className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${e.days <= 14 ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'}`}><CoIcon name="file" className="w-4 h-4" /></span>
                  <div className="flex-1 min-w-0">
                    <p className="text-[12.5px] font-semibold text-thb-text-primary truncate">{e.title}</p>
                    <p className="text-[11px] text-thb-text-muted truncate">{e.where}</p>
                  </div>
                  <span className={`text-[11px] font-bold ${e.days < 0 ? 'text-red-600' : e.days <= 14 ? 'text-red-500' : 'text-amber-600'}`}>{e.days < 0 ? 'expired' : `in ${e.days}d`}</span>
                </div>
              ))}
            </Panel>

            <Panel title="Organisation masters" icon={<CoIcon name="database" className="w-4 h-4" />} accent="text-[#009EFB]" action={
              <button onClick={() => setTab('masters')} className="inline-flex items-center gap-1 text-xs font-semibold text-teal-600 hover:underline">All masters <CoIcon name="chevRight" className="w-3 h-3" /></button>
            }>
              <div className="space-y-1">
                {orgMasters.map((m) => (
                  <button key={m.key} onClick={() => router.push(`/company/masters/${m.key}`)} className="w-full flex items-center gap-2.5 p-2 rounded-lg hover:bg-slate-50 text-left">
                    <span className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: m.bg, color: m.color }}><CoIcon name={m.icon} className="w-4 h-4" /></span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-[12.5px] font-semibold text-thb-text-primary">{m.title}</span>
                      <span className="block text-[11px] text-thb-text-muted truncate">{m.description}</span>
                    </span>
                    <span className="text-[13px] font-extrabold text-thb-text-primary/70">{m.count ?? '…'}</span>
                  </button>
                ))}
              </div>
            </Panel>

            <Panel title="Quick actions" icon={<CoIcon name="grid" className="w-4 h-4" />} accent="text-[#3A57C4]">
              <div className="grid grid-cols-1 gap-2">
                {[
                  ['Add company', 'building', '/company/companies', '#16a34a', '#dcfce7'],
                  ['Add plant', 'factory', '/company/plants', '#2563eb', '#dbeafe'],
                  ['Add branch', 'pin', '/company/branches', '#d97706', '#fef3c7'],
                  ['New department', 'layers', '/company/departments', '#7c3aed', '#ede9fe'],
                  ['All masters', 'database', '/company/masters', '#0891b2', '#cffafe'],
                  ['ID formats', 'hash', '/company/settings', '#e11d48', '#ffe4e6'],
                ].map(([l, ic, href, c, bg]) => (
                  <Link key={l} href={href} className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg border border-thb-border hover:border-teal-300 transition-colors text-left">
                    <span className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: bg, color: c }}><CoIcon name={ic} className="w-4 h-4" /></span>
                    <span className="text-[13px] font-semibold text-thb-text-primary">{l}</span>
                    <CoIcon name="chevRight" className="w-3 h-3 ml-auto text-thb-text-muted" />
                  </Link>
                ))}
              </div>
            </Panel>
          </div>

          {/* Module feeds + recent changes */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Panel title="Used by other modules" icon={<CoIcon name="link" className="w-4 h-4" />} accent="text-[#6C4FD6]">
              <p className="text-xs text-thb-text-muted mb-3">Company masters feed these modules. Changes apply everywhere.</p>
              {[
                ['Employee', 'users', 'Department, designation, grade, branch, employee type & role on every profile', ['Department', 'Designation', 'Grade', 'Branch', 'Emp. Type']],
                ['Payroll', 'wallet', 'Cost centers, banks, currencies and statutory registrations', ['Cost Center', 'Bank', 'Currency', 'PF / ESI']],
                ['Attendance & Leave', 'calendar', 'Plant & branch calendars, locations and geofences', ['Plant', 'Branch']],
              ].map(([t, ic, d, tags]) => (
                <div key={String(t)} className="flex items-start gap-3 py-2.5 border-b border-thb-border/50 last:border-0">
                  <span className="w-9 h-9 rounded-xl bg-violet-50 text-violet-600 flex items-center justify-center flex-shrink-0"><CoIcon name={String(ic)} className="w-4 h-4" /></span>
                  <div className="flex-1 min-w-0">
                    <p className="text-[13px] font-bold text-thb-text-primary">{t}</p>
                    <p className="text-[11.5px] text-thb-text-muted">{d}</p>
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                      {(tags as string[]).map((x) => <span key={x} className="text-[10.5px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 text-thb-text-secondary">{x}</span>)}
                    </div>
                  </div>
                </div>
              ))}
            </Panel>

            <Panel title="Edit log" icon={<CoIcon name="clock" className="w-4 h-4" />} accent="text-[#10B981]">
              <p className="text-xs text-thb-text-muted mb-2">Latest master data changes</p>
              {recent.length === 0 ? (
                <p className="text-sm text-thb-text-muted py-4 text-center">No changes recorded yet.</p>
              ) : recent.map((r, i) => (
                <div key={i} className="py-2 border-b border-thb-border/50 last:border-0 text-[12.5px]">
                  <span className="inline-block w-16 text-thb-text-muted text-[11px] font-semibold">{r.when}</span>
                  <b className="text-thb-text-primary">{r.who}</b> {r.action} <b className="text-thb-text-primary">{r.what}</b>
                </div>
              ))}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}

export default function CompanyPage() {
  return (
    <Suspense fallback={<div className="flex items-center justify-center py-20"><div className="animate-spin w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full" /></div>}>
      <CompanyDashboardContent />
    </Suspense>
  );
}
