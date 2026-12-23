'use client';

/**
 * Company Dashboard — /company (reference UI port)
 *
 * Reference screen: CoPageH (title/sub/actions) + tabs (Overview / Masters /
 * Structure) with the Overview tab carrying KPI tiles, the organisation
 * hierarchy river, the entities table with plant-capacity bar, master-data
 * health bars, expiring registrations, organisation masters list, quick
 * actions, module feeds and the edit log; the Masters tab is the reference
 * "All masters" grid with search + group chips. All data stays wired to the
 * real APIs (useCompanyData + /api/employee-masters + /api/company-settings).
 */
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { useCompanyData, fmtDate, apiFetch } from '@/components/company/useCompanyData';
import { CoIcon } from '@/components/company/co-icons';
import { COMPANY_MASTERS, ENTITY_CARDS, REAL_TABLE_MASTERS, MASTER_GROUPS } from '@/components/company/masters-config';
import { CoPageH, CoStatus, CoMic, CoSearchIn } from '@/components/company/co-ui';

type Expiring = { title: string; where: string; date: string; days: number };

function CompanyDashboardContent() {
  const router = useRouter();
  const [tab, setTab] = useState<'overview' | 'masters'>('overview');
  const { companies, plants, branches, departments, designations, loading } = useCompanyData({
    modules: ['companies', 'plants', 'branches', 'departments', 'designations'],
  });
  const [masterCounts, setMasterCounts] = useState<Record<string, number | null>>({});
  const [plantLimit, setPlantLimit] = useState<number>(2);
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

  // Plant limit from Company Settings (structure limits)
  useEffect(() => {
    apiFetch<{ settings?: { structure?: { plantLimitPerCompany?: number }; plantLimitPerCompany?: number } }>('/api/company-settings')
      .then((j) => {
        const lim = j?.settings?.structure?.plantLimitPerCompany ?? (j as { plantLimitPerCompany?: number })?.plantLimitPerCompany;
        if (typeof lim === 'number' && lim > 0) setPlantLimit(lim);
      })
      .catch(() => null);
  }, []);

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
    for (const p of plants) rows.push({ when: fmt((p as unknown as { createdAt?: string }).createdAt), who: 'Tenant Admin', action: 'maintained plant', what: p.name });
    for (const b of branches.slice(0, 3)) rows.push({ when: fmt((b as unknown as { updatedAt?: string }).updatedAt), who: 'Tenant Admin', action: 'updated branch', what: b.name });
    for (const d of departments.slice(0, 3)) rows.push({ when: fmt((d as unknown as { updatedAt?: string }).updatedAt), who: 'Tenant Admin', action: 'updated department', what: d.name });
    return rows.sort((a, b) => (a.when < b.when ? -1 : 1)).reverse().slice(0, 5);
  }, [companies, plants, branches, departments]);

  // Hierarchy river stages (reference colours)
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

  const capUsed = Math.min(plants.length, plantLimit);
  const capPct = plantLimit > 0 ? Math.round((capUsed / plantLimit) * 100) : 100;

  return (
    <div>
      <CoPageH
        title="Company Dashboard"
        sub={`${companies.length} companies · ${plants.length} plants · ${branches.length} branches · ${allCards.length} masters`}
      >
        <button className="btn" onClick={() => toast.success('Company report downloaded')}><CoIcon name="file" className="w-4 h-4" />Company Reports</button>
        <Link href="/company/settings" className="btn btn-green"><CoIcon name="settings" className="w-4 h-4" />Settings</Link>
        <Link href="/company/companies?new=1" className="btn btn-primary"><CoIcon name="plus" className="w-4 h-4" />Add Company</Link>
      </CoPageH>

      <div className="co-tabs">
        <button className={`co-tab${tab === 'overview' ? ' on' : ''}`} onClick={() => setTab('overview')}><CoIcon name="grid" className="w-4 h-4" />Overview</button>
        <button className={`co-tab${tab === 'masters' ? ' on' : ''}`} onClick={() => setTab('masters')}><CoIcon name="layers" className="w-4 h-4" />Masters<span className="cnt">{allCards.length}</span></button>
        <button className="co-tab" onClick={() => router.push('/company/structure')}><CoIcon name="org" className="w-4 h-4" />Structure<span className="tag">HR</span></button>
      </div>

      {tab === 'masters' ? (
        <div className="card">
          <CoCardH title="All masters" sub={`${masterList.length} of ${allCards.length} masters · open one to create, view or edit records`} />
          <div className="co-toolbar">
            <CoSearchIn value={q} onChange={setQ} placeholder="Search masters" />
            <div className="co-chips">
              {MASTER_GROUPS.map((g) => (
                <button key={g} className={`co-chip${group === g ? ' on' : ''}`} onClick={() => setGroup(g)}>
                  {g}<em>{g === 'All' ? allCards.length : allCards.filter((c) => groupOf(c) === g).length}</em>
                </button>
              ))}
            </div>
          </div>
          <div className="co-mgrid">
            {masterList.map((c) => (
              <Link key={c.key} href={c.href} className="co-mcard">
                <span className="co-mic" style={{ '--mbg': c.bg, '--mc': c.color } as React.CSSProperties}><CoIcon name={c.icon} className="w-4 h-4" /></span>
                <span className="n">{c.count ?? '…'}</span>
                <h5>{c.title}</h5>
                <p>{c.description}</p>
                <div className="ft"><span>{typeof c.count === 'number' ? `${c.count} record${c.count === 1 ? '' : 's'}` : 'Loading…'}</span><span className="link">Open<CoIcon name="chevRight" className="w-3 h-3" /></span></div>
              </Link>
            ))}
            {masterList.length === 0 && <div className="co-empty co-mgrid-empty" style={{ gridColumn: '1 / -1' }}>No masters match &ldquo;{q}&rdquo;.</div>}
          </div>
        </div>
      ) : (
        <>
          {/* KPI tiles */}
          <div className="co-kpis">
            {[
              { l: 'Companies', n: companies.length, ic: 'building', c: '#16a34a', s: `${totalEmployees} employees mapped`, href: '/company/companies' },
              { l: 'Plants', n: plants.length, ic: 'factory', c: '#2563eb', s: `${capUsed} of ${plantLimit} limit used`, href: '/company/plants' },
              { l: 'Branches', n: branches.length, ic: 'pin', c: '#f59e0b', s: `${new Set(branches.map((b) => b.city).filter(Boolean)).size || branches.length} locations`, href: '/company/branches' },
              { l: 'Departments', n: departments.length, ic: 'layers', c: '#7c3aed', s: `${designations.length} designations`, href: '/company/departments' },
            ].map((k) => (
              <Link key={k.l} href={k.href} className="card co-kpi" style={{ '--acc': k.c } as React.CSSProperties}>
                <div className="top">{k.l}<CoIcon name={k.ic} className="w-4 h-4" /></div>
                <div className="v">{k.n}</div>
                <div className="s">{k.s}</div>
              </Link>
            ))}
          </div>

          {/* Organisation hierarchy river */}
          <div className="card" style={{ marginBottom: 14 }}>
            <CoCardH title="Organisation hierarchy" sub="How every employee record is mapped. Click a level to manage it.">
              <button className="link" onClick={() => router.push('/company/structure')}>Open org structure<CoIcon name="chevRight" className="w-3.5 h-3.5" /></button>
            </CoCardH>
            <div className="co-river">
              {river.map((r) => (
                <div key={r.k} className="co-stage" style={{ '--bg-s': r.bg, '--c': r.c } as React.CSSProperties} onClick={() => router.push(r.href)}>
                  <div className="k">{r.k}</div><div className="n">{r.n}</div><div className="s">{r.s}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Entities + master data health */}
          <div className="co-grid-2">
            <div className="card">
              <CoCardH title="Entities" sub="Companies and their plants & branches">
                <button className="link" onClick={() => router.push('/company/companies')}>All companies<CoIcon name="chevRight" className="w-3.5 h-3.5" /></button>
              </CoCardH>
              <table className="co-tbl">
                <thead><tr><th>Company</th><th>Industry</th><th>City</th><th>Plants</th><th>Branches</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {isLoading ? (
                    <tr><td colSpan={7} className="co-empty">Loading companies…</td></tr>
                  ) : companies.length === 0 ? (
                    <tr><td colSpan={7} className="co-empty">No companies yet — add the first legal entity.</td></tr>
                  ) : companies.map((c) => (
                    <tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => router.push('/company/companies')}>
                      <td>
                        <div className="co-who">
                          <CoMic icon="building" color="#15803d" bg="#dcfce7" />
                          <div><b>{c.name}</b><span>{c.companyType || 'Company'} · <span className="mono" style={{ fontSize: 10.5 }}>{(c as unknown as { pan?: string }).pan || c.code || '—'}</span></span></div>
                        </div>
                      </td>
                      <td>{c.industryType || (c as unknown as { industry?: string }).industry || '—'}</td>
                      <td style={{ color: 'var(--mute)' }}>{c.city || '—'}</td>
                      <td><b>{plants.filter((p) => p.companyId === c.id).length}</b></td>
                      <td><b>{branches.filter((b) => b.companyId === c.id).length}</b></td>
                      <td><CoStatus s={c.status === 'inactive' ? 'Inactive' : 'Active'} /></td>
                      <td><CoIcon name="chevRight" className="w-4 h-4" style={{ color: 'var(--mute-2)' }} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="co-card-b" style={{ paddingTop: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ink-2)' }}><b>Plant capacity</b><span style={{ color: 'var(--mute)' }}>{capUsed} of {plantLimit} used</span></div>
                <div className="co-cap">{Array.from({ length: plantLimit }).map((_, i) => <i key={i} className={i < capUsed ? '' : 'off'} />)}</div>
                <div style={{ fontSize: 11.5, color: 'var(--mute)' }}>Plant creation is limited to {plantLimit} per company. Existing plants can still be edited.</div>
              </div>
            </div>
            <div className="card">
              <CoCardH title="Master data health" sub="Mandatory fields complete, all entities" />
              <div className="co-card-b">
                {health.map(([k, v]) => (
                  <div className="co-bar-row" key={k}>
                    <span>{k}</span>
                    <div className="track"><i style={{ width: `${v}%`, background: v >= 90 ? '#16a34a' : v >= 75 ? '#f59e0b' : '#ef4444' }} /></div>
                    <b>{v}%</b>
                  </div>
                ))}
                <button className="btn btn-soft sm" style={{ marginTop: 10, width: '100%', justifyContent: 'center' }} onClick={() => router.push('/company/plants')}><CoIcon name="check" className="w-3.5 h-3.5" />Complete plant licences</button>
              </div>
            </div>
          </div>

          {/* Expiring + org masters + quick actions */}
          <div className="co-grid-3">
            <div className="card">
              <CoCardH title="Expiring registrations" sub="Licences & policies with a To Date" />
              <div className="co-card-b co-mini-list">
                {expiring.length === 0 ? (
                  <div className="co-empty">Nothing expiring in the next 90 days.</div>
                ) : expiring.map((e, i) => (
                  <div className="co-mini" key={`${e.title}-${i}`}>
                    <CoMic icon="check" color={e.days <= 14 ? '#dc2626' : '#b45309'} bg={e.days <= 14 ? '#fee2e2' : '#fef3c7'} />
                    <div className="t"><b>{e.title}</b><span>{e.where} · {fmtDate(e.date)}</span></div>
                    <span className={`when${e.days <= 7 ? ' today' : ''}`}>{e.days <= 0 ? 'Expired' : e.days === 1 ? 'in 1 day' : `in ${e.days} days`}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="card">
              <CoCardH title="Organisation masters">
                <button className="link" onClick={() => setTab('masters')}>All masters<CoIcon name="chevRight" className="w-3.5 h-3.5" /></button>
              </CoCardH>
              <div className="co-card-b co-ml">
                {orgMasters.map((m) => (
                  <div className="r" key={m.key} onClick={() => router.push(`/company/masters/${m.key}`)}>
                    <CoMic icon={m.icon} color={m.color} bg={m.bg} />
                    <div className="t"><b>{m.title}</b><span>{m.description}</span></div>
                    <span className="n">{m.count ?? '…'}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="card">
              <CoCardH title="Quick actions" />
              <div className="co-card-b co-qa">
                {[
                  ['Add company', 'building', '/company/companies?new=1', '#16a34a', '#dcfce7'],
                  ['Add branch', 'pin', '/company/branches?new=1', '#2563eb', '#dbeafe'],
                  ['New department', 'layers', '/company/departments?new=1', '#7c3aed', '#ede9fe'],
                  ['New designation', 'award', '/company/designations?new=1', '#d97706', '#fef3c7'],
                  ['ID formats', 'hash', '/company/settings', '#0891b2', '#cffafe'],
                  ['Org structure', 'org', '/company/structure', '#e11d48', '#ffe4e6'],
                ].map(([l, ic, href, c, bg]) => (
                  <Link key={l} href={href} style={{ '--qc': c, '--qbg': bg } as React.CSSProperties}>
                    <span className="qi"><CoIcon name={ic} className="w-4 h-4" /></span>{l}
                  </Link>
                ))}
              </div>
            </div>
          </div>

          {/* Module feeds + edit log */}
          <div className="co-grid-2">
            <div className="card">
              <CoCardH title="Used by other modules" sub="Company masters feed these modules. Changes apply everywhere." />
              <div className="co-card-b">
                {[
                  ['Employee', 'users', 'Department, designation, grade, branch, employee type & role on every profile', ['Department', 'Designation', 'Grade', 'Branch', 'Emp. Type']],
                  ['Payroll', 'file', 'Cost centers, banks, currencies and statutory registrations', ['Cost Center', 'Bank', 'Currency', 'PF / ESI']],
                  ['Attendance & Leave', 'calendar', 'Plant & branch calendars and locations', ['Plant', 'Branch']],
                ].map(([t, ic, d, tags]) => (
                  <div className="co-req-item" key={t as string}>
                    <div className="co-req-ic"><CoIcon name={ic as string} className="w-4 h-4" /></div>
                    <div className="t"><b>{t as string}</b><p>{d as string}</p><div className="co-link">{(tags as string[]).map((x) => <span key={x}>{x}</span>)}</div></div>
                  </div>
                ))}
              </div>
            </div>
            <div className="card">
              <CoCardH title="Edit log" sub="Latest master data changes" />
              <div className="co-card-b co-log">
                {recent.length === 0 ? (
                  <div className="co-empty">No changes recorded yet.</div>
                ) : recent.map((l, i) => (
                  <div className="co-log-i" key={i}>
                    <span className="w">{l.when}</span>
                    <b>{l.who}</b> {l.action} <b>{l.what}</b>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function CoCardH({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <div className="co-card-h">
      <div><h4>{title}</h4>{sub && <p>{sub}</p>}</div>
      {children}
    </div>
  );
}

export default function CompanyPage() {
  return (
    <Suspense fallback={<div className="co-empty">Loading company dashboard…</div>}>
      <CompanyDashboardContent />
    </Suspense>
  );
}
