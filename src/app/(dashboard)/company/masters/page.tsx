'use client';

/**
 * Masters hub — /company/masters (reference UI port)
 *
 * The reference "All masters" screen: card with search + group chips and the
 * co-mgrid of master cards (icon chip, live record count, description,
 * "N records · Open" footer). Counts come from /api/employee-masters and the
 * entity pages.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useCompanyData, apiFetch } from '@/components/company/useCompanyData';
import { COMPANY_MASTERS, ENTITY_CARDS, REAL_TABLE_MASTERS, MASTER_GROUPS } from '@/components/company/masters-config';
import { CoIcon } from '@/components/company/co-icons';
import { CoPageH, CoSearchIn } from '@/components/company/co-ui';
import { useAuthStore } from '@/store/authStore';
import { useCompanyContextStore } from '@/store/companyContextStore';

export default function MastersHubPage() {
  const { user } = useAuthStore();
  const isSuperAdmin = (user?.role || 'employee').toLowerCase() === 'super_admin';
  const { selectedTenantId } = useCompanyContextStore();
  const { companies, plants, branches, departments, designations } = useCompanyData({
    modules: ['companies', 'plants', 'branches', 'departments', 'designations'],
  });
  const [masterCounts, setMasterCounts] = useState<Record<string, number | null>>({});
  const [q, setQ] = useState('');
  const [group, setGroup] = useState<string>('All');

  const loadCounts = useCallback(async () => {
    const out: Record<string, number | null> = {};
    await Promise.all(COMPANY_MASTERS.map(async (m) => {
      try {
        // BUG_549/550 — the Roles master is the RBAC Role table (same source as
        // the Add Employee role dropdown), not the generic master list.
        if (m.key === 'role') {
          const q = new URLSearchParams();
          if (isSuperAdmin && selectedTenantId) q.set('tenantId', selectedTenantId);
          const r = await apiFetch<{ roles: unknown[] }>(`/api/rbac/roles?${q}`);
          out[m.key] = (r.roles || []).length;
          return;
        }
        const res = await apiFetch<{ items: Array<{ id: string }> }>(`/api/employee-masters?type=${m.apiType}`);
        out[m.key] = (res.items || []).length;
      } catch { out[m.key] = null; }
    }));
    setMasterCounts(out);
  }, [isSuperAdmin, selectedTenantId]);

  useEffect(() => { loadCounts(); }, [loadCounts]);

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
  const list = allCards.filter((c) => (group === 'All' || groupOf(c) === group) && c.title.toLowerCase().includes(ql));

  return (
    <div>
      <CoPageH title="Company Masters" sub={`${list.length} of ${allCards.length} masters · open one to create, view or edit records`}>
        <Link href="/company/settings" className="btn btn-green"><CoIcon name="settings" className="w-4 h-4" />ID formats</Link>
      </CoPageH>

      <div className="card">
        <div className="co-card-h">
          <div><h4>All masters</h4><p>{list.length} of {allCards.length} masters · open one to create, view or edit records</p></div>
        </div>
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
          {list.map((c) => (
            <Link key={c.key} href={c.href} className="co-mcard">
              <span className="co-mic" style={{ '--mbg': c.bg, '--mc': c.color } as React.CSSProperties}><CoIcon name={c.icon} className="w-4 h-4" /></span>
              <span className="n">{c.count ?? '…'}</span>
              <h5>{c.title}</h5>
              <p>{c.description}</p>
              <div className="ft"><span>{typeof c.count === 'number' ? `${c.count} record${c.count === 1 ? '' : 's'}` : 'Loading…'}</span><span className="link">Open<CoIcon name="chevRight" className="w-3 h-3" /></span></div>
            </Link>
          ))}
          {list.length === 0 && <div className="co-empty" style={{ gridColumn: '1 / -1' }}>No masters match &ldquo;{q}&rdquo;.</div>}
        </div>
      </div>
    </div>
  );
}
