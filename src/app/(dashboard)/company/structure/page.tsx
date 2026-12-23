'use client';

/**
 * Org Structure — /company/structure
 *
 * Reference "Org Structure": Company → Plant → Branch tree with the shared
 * departments side card. Every node links to its master page. Data comes from
 * the real /api/companies, /api/plants, /api/branches and /api/departments.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useCompanyData, getStatusBadge } from '@/components/company/useCompanyData';
import { CoIcon } from '@/components/company/co-icons';

export default function StructurePage() {
  const router = useRouter();
  const { companies, plants, branches, departments, loading } = useCompanyData({
    modules: ['companies', 'plants', 'branches', 'departments'],
  });
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const toggle = (id: string) => setCollapsed((c) => ({ ...c, [id]: !c[id] }));
  const plantsOf = (companyId: string) => plants.filter((p) => p.companyId === companyId);
  const branchesOfPlant = (plantId: string) => branches.filter((b) => (b as unknown as { plantId?: string }).plantId === plantId);
  const branchesOfCompany = (companyId: string) => branches.filter((b) => b.companyId === companyId);

  const isLoading = loading.companies || loading.plants || loading.branches;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-teal-500 to-emerald-600 flex items-center justify-center shadow-md">
            <CoIcon name="org" className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-thb-text-primary">Org Structure</h1>
            <p className="text-sm text-thb-text-secondary">Company → Plant → Branch, with the departments available to every location</p>
          </div>
        </div>
        <button onClick={() => router.push('/company/masters')} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-thb-border text-sm font-medium text-thb-text-secondary hover:bg-slate-50">
          <CoIcon name="download" className="w-4 h-4" /> All masters
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
        {/* Hierarchy */}
        <div className="lg:col-span-2 thb-card overflow-hidden">
          <div className="px-4 py-3 border-b border-thb-border bg-slate-50/50 flex items-center gap-2">
            <CoIcon name="org" className="w-4 h-4 text-teal-500" />
            <h3 className="text-sm font-semibold text-thb-text-primary">Hierarchy</h3>
            <span className="text-xs text-thb-text-muted">Click any node to open its master</span>
          </div>
          <div className="p-4">
            {isLoading ? (
              <p className="text-sm text-thb-text-muted py-8 text-center">Loading structure…</p>
            ) : companies.length === 0 ? (
              <div className="text-center py-10">
                <CoIcon name="building" className="w-8 h-8 text-thb-text-muted mx-auto mb-2" />
                <p className="text-sm font-medium text-thb-text-secondary">No companies yet</p>
                <button onClick={() => router.push('/company/companies')} className="mt-3 px-4 py-2 rounded-lg bg-teal-500 text-white text-sm font-medium hover:bg-teal-600">Add Company</button>
              </div>
            ) : (
              companies.map((c) => {
                const cPlants = plantsOf(c.id);
                const cBranches = branchesOfCompany(c.id);
                const badge = getStatusBadge(c.status || 'active');
                return (
                  <div key={c.id} className="mb-3 last:mb-0">
                    {/* Company node */}
                    <div className="flex items-center gap-3 p-3 rounded-xl border border-thb-border bg-white hover:border-teal-300 transition-colors">
                      <button onClick={() => toggle(c.id)} className="w-6 h-6 rounded-full bg-slate-100 text-thb-text-muted flex items-center justify-center flex-shrink-0 hover:bg-slate-200">
                        <CoIcon name={collapsed[c.id] ? 'chevRight' : 'chevLeft'} className="w-3 h-3" />
                      </button>
                      <span className="w-9 h-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center flex-shrink-0"><CoIcon name="building" className="w-4 h-4" /></span>
                      <button onClick={() => router.push('/company/companies')} className="flex-1 min-w-0 text-left">
                        <span className="block text-[13.5px] font-bold text-thb-text-primary truncate">{c.name}</span>
                        <span className="block text-[11.5px] text-thb-text-muted">{c.companyGroup?.name || 'Group company'}{c.city ? ` · ${c.city}` : ''}</span>
                      </button>
                      <span className="hidden sm:inline-flex gap-1.5 text-[11px] font-semibold text-thb-text-muted">
                        <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700">{cPlants.length} plant{cPlants.length === 1 ? '' : 's'}</span>
                        <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700">{cBranches.length} branch{cBranches.length === 1 ? '' : 'es'}</span>
                      </span>
                      <span className={badge.className}>{badge.label}</span>
                    </div>

                    {!collapsed[c.id] && (
                      <div className="ml-6 pl-5 border-l-2 border-thb-border/60 mt-2 space-y-2">
                        {cPlants.length === 0 && cBranches.length === 0 && (
                          <p className="text-[12px] text-thb-text-muted py-2">No plants or branches linked yet.</p>
                        )}
                        {cPlants.map((p) => {
                          const pBranches = branchesOfPlant(p.id);
                          const pAll = branches.filter((b) => b.companyId === c.id);
                          const unlinked = pAll.filter((b) => !(b as unknown as { plantId?: string }).plantId);
                          return (
                            <div key={p.id}>
                              <div className="flex items-center gap-3 p-2.5 rounded-xl border border-thb-border bg-white hover:border-blue-300 transition-colors">
                                <span className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0"><CoIcon name="factory" className="w-4 h-4" /></span>
                                <button onClick={() => router.push('/company/plants')} className="flex-1 min-w-0 text-left">
                                  <span className="block text-[13px] font-semibold text-thb-text-primary truncate">{p.name}</span>
                                  <span className="block text-[11px] text-thb-text-muted">{[p.city, p.state].filter(Boolean).join(', ') || 'Operating unit'}{p.contactPerson ? ` · Contact ${p.contactPerson}` : ''}</span>
                                </button>
                                <span className="text-[11px] font-semibold text-thb-text-muted px-2 py-0.5 rounded-full bg-slate-100">{pBranches.length} linked</span>
                              </div>
                              {pBranches.length > 0 && (
                                <div className="ml-5 pl-5 border-l-2 border-thb-border/40 mt-1.5 space-y-1.5">
                                  {pBranches.map((b) => (
                                    <button key={b.id} onClick={() => router.push('/company/branches')} className="w-full flex items-center gap-2.5 p-2 rounded-lg border border-thb-border bg-white hover:border-amber-300 transition-colors text-left">
                                      <span className="w-7 h-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center flex-shrink-0"><CoIcon name="pin" className="w-3.5 h-3.5" /></span>
                                      <span className="flex-1 min-w-0">
                                        <span className="block text-[12.5px] font-semibold text-thb-text-primary truncate">{b.name}{b.code ? <span className="ml-1.5 font-mono text-[10.5px] text-thb-text-muted">{b.code}</span> : null}</span>
                                        <span className="block text-[11px] text-thb-text-muted">{b.city || '—'}{b.phone ? ` · ${b.phone}` : ''}</span>
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              )}
                              {p === cPlants[cPlants.length - 1] && unlinked.length > 0 && (
                                <p className="text-[11px] text-thb-text-muted mt-1.5 ml-5">{unlinked.length} branch{unlinked.length === 1 ? '' : 'es'} not linked to a plant.</p>
                              )}
                            </div>
                          );
                        })}
                        {/* Branches without plants when company has no plants */}
                        {cPlants.length === 0 && cBranches.map((b) => (
                          <button key={b.id} onClick={() => router.push('/company/branches')} className="w-full flex items-center gap-2.5 p-2 rounded-lg border border-thb-border bg-white hover:border-amber-300 transition-colors text-left">
                            <span className="w-7 h-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center flex-shrink-0"><CoIcon name="pin" className="w-3.5 h-3.5" /></span>
                            <span className="flex-1 min-w-0">
                              <span className="block text-[12.5px] font-semibold text-thb-text-primary truncate">{b.name}</span>
                              <span className="block text-[11px] text-thb-text-muted">{b.city || '—'} · not linked to a plant</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Departments side card */}
        <div className="thb-card overflow-hidden">
          <div className="px-4 py-3 border-b border-thb-border bg-slate-50/50 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-thb-text-primary">Departments</h3>
              <p className="text-[11px] text-thb-text-muted">Shared across all branches</p>
            </div>
            <button onClick={() => router.push('/company/departments')} className="text-xs font-semibold text-teal-600 hover:underline inline-flex items-center gap-0.5">Manage <CoIcon name="chevRight" className="w-3 h-3" /></button>
          </div>
          <div className="p-3">
            {loading.departments ? (
              <p className="text-sm text-thb-text-muted py-6 text-center">Loading…</p>
            ) : departments.length === 0 ? (
              <p className="text-sm text-thb-text-muted py-6 text-center">No departments yet.</p>
            ) : (
              departments.map((d) => (
                <button key={d.id} onClick={() => router.push('/company/departments')} className="w-full flex items-start gap-2.5 p-2 rounded-lg hover:bg-slate-50 text-left">
                  <span className="w-7 h-7 rounded-lg bg-violet-50 text-violet-600 flex items-center justify-center flex-shrink-0"><CoIcon name="layers" className="w-3.5 h-3.5" /></span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[12.5px] font-semibold text-thb-text-primary truncate">{d.name}</span>
                    <span className="block text-[11px] text-thb-text-muted">{d.code ? `${d.code} · ` : ''}{d._count?.employees ?? 0} employee{d._count?.employees === 1 ? '' : 's'}{d._count?.designations ? ` · ${d._count.designations} designations` : ''}</span>
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
