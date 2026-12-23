'use client';

/**
 * Org Structure — /company/structure (reference UI port)
 *
 * Reference screen: co-split with the Company → Plant → Branch hierarchy tree
 * (co-tree / co-node / co-kids, every node clickable to its master page) and
 * the shared Departments card fed by /api/departments + sub departments from
 * /api/employee-masters.
 */
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useCompanyData, apiFetch, MasterItemRecord } from '@/components/company/useCompanyData';
import { CoIcon } from '@/components/company/co-icons';
import { CoPageH, CoStatus, CoMic } from '@/components/company/co-ui';

export default function StructurePage() {
  const router = useRouter();
  const { companies, plants, branches, departments, loading } = useCompanyData({
    modules: ['companies', 'plants', 'branches', 'departments'],
  });
  const [subdepts, setSubdepts] = useState<MasterItemRecord[]>([]);

  useEffect(() => {
    apiFetch<{ items: MasterItemRecord[] }>('/api/employee-masters?type=sub_department')
      .then((j) => setSubdepts(j.items || []))
      .catch(() => null);
  }, []);

  const plantsOf = (companyId: string) => plants.filter((p) => p.companyId === companyId);
  const branchesOfPlant = (plantId: string) => branches.filter((b) => (b as unknown as { plantId?: string }).plantId === plantId);
  const unlinkedBranchesOf = (companyId: string) => branches.filter((b) => b.companyId === companyId && !(b as unknown as { plantId?: string }).plantId);
  const isLoading = loading.companies || loading.plants || loading.branches;
  const subsOf = (deptName: string) => subdepts.filter((s) => s.extra === deptName);

  return (
    <div>
      <CoPageH title="Org Structure" sub="Company → Plant → Branch, with the departments available to every branch">
        <button className="btn" onClick={() => router.push('/company/masters')}><CoIcon name="download" className="w-4 h-4" />All masters</button>
      </CoPageH>

      <div className="co-split">
        <div className="card">
          <div className="co-card-h">
            <div><h4>Hierarchy</h4><p>Click any node to open its master</p></div>
          </div>
          <div className="co-tree">
            {isLoading ? (
              <div className="co-empty">Loading structure…</div>
            ) : companies.length === 0 ? (
              <div className="co-empty">No companies yet — add a company first.</div>
            ) : companies.map((c) => (
              <div key={c.id}>
                <div className="co-node" style={{ cursor: 'pointer' }} onClick={() => router.push('/company/companies')}>
                  <CoMic icon="building" color="#15803d" bg="#dcfce7" />
                  <div className="grow"><b>{c.name}</b><br /><span className="m">{c.industryType || 'Company'} · {c.city || '—'}</span></div>
                  <CoStatus s={c.status === 'inactive' ? 'Inactive' : 'Active'} />
                </div>
                <div className="co-kids">
                  {plantsOf(c.id).map((p) => (
                    <div key={p.id}>
                      <div className="co-node" style={{ cursor: 'pointer' }} onClick={() => router.push('/company/plants')}>
                        <CoMic icon="factory" color="#1d4ed8" bg="#dbeafe" />
                        <div className="grow"><b>{p.name}</b><br /><span className="m">{p.city || '—'}{p.state ? `, ${p.state}` : ''}{p.contactPerson ? ` · Contact ${p.contactPerson}` : ''}</span></div>
                      </div>
                      <div className="co-kids">
                        {branchesOfPlant(p.id).map((b) => (
                          <div key={b.id}>
                            <div className="co-node" style={{ cursor: 'pointer' }} onClick={() => router.push('/company/branches')}>
                              <CoMic icon="pin" color="#b45309" bg="#fef3c7" />
                              <div className="grow">
                                <b>{b.name}</b> <span className="mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>{b.code || ''}</span>
                                <br /><span className="m">{b.city || '—'}{b.phone ? ` · ${b.phone}` : ''}</span>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                  {unlinkedBranchesOf(c.id).map((b) => (
                    <div key={b.id}>
                      <div className="co-node" style={{ cursor: 'pointer' }} onClick={() => router.push('/company/branches')}>
                        <CoMic icon="pin" color="#b45309" bg="#fef3c7" />
                        <div className="grow">
                          <b>{b.name}</b> <span className="mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>{b.code || ''}</span>
                          <br /><span className="m">{b.city || '—'} · not linked to a plant</span>
                        </div>
                      </div>
                    </div>
                  ))}
                  {plantsOf(c.id).length === 0 && unlinkedBranchesOf(c.id).length === 0 && (
                    <div className="co-empty" style={{ padding: '14px 0' }}>No plants or branches under this company yet.</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="co-card-h">
            <div><h4>Departments</h4><p>Shared across all branches</p></div>
            <button className="link" onClick={() => router.push('/company/departments')}>Manage<CoIcon name="chevRight" className="w-3.5 h-3.5" /></button>
          </div>
          <div className="co-card-b co-ml">
            {loading.departments ? (
              <div className="co-empty">Loading departments…</div>
            ) : departments.length === 0 ? (
              <div className="co-empty">No departments yet.</div>
            ) : departments.map((d) => {
              const subs = subsOf(d.name);
              return (
                <div className="r" key={d.id} onClick={() => router.push('/company/departments')} style={{ alignItems: 'flex-start' }}>
                  <CoMic icon="layers" color="#6d28d9" bg="#ede9fe" />
                  <div className="t">
                    <b>{d.name}</b>
                    <span>{d.code ? `${d.code} · ` : ''}{subs.length ? subs.map((s) => s.name).join(', ') : 'No sub departments'}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
