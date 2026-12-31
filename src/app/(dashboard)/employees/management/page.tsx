'use client';
import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Table, SearchBox, Modal, toast, getAuthHeaders, apiUrl, useCompanyOptions,
} from '@/components/emp-ui';
import '../emp-styles.css';

function fmtName(e: any): string {
  return e.name || `${e.firstName || ''} ${e.lastName || ''}`.trim() || '—';
}

/* BUG_536 — manager cell: PUBLIC Employee ID (TECH-055) under the name, then
 * designation and branch, so two managers with the same name ("Amrutha S")
 * stay distinguishable. Never falls back to the internal row cuid (e.id). */
function MgrCell({ e }: { e: any }) {
  const id = e.employeeId || '';
  return (
    <div className="row g10">
      <Avatar name={e.name} />
      <div>
        <div className="strong">{e.name}</div>
        <div className="muted xs">
          {id ? <span className="mono xs">{id}</span> : <span className="muted">No employee ID</span>}
          {e.desig && e.desig !== '—' ? ` · ${e.desig}` : ''}
          {e.branch && e.branch !== '—' ? ` · ${e.branch}` : ''}
        </div>
      </div>
    </div>
  );
}

export default function ManagementListPage() {
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [all, setAll] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [deptFilter, setDeptFilter] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [levelFilter, setLevelFilter] = useState('');
  const { departments, branches } = useCompanyOptions();

  // BUG_537 — Direct Reports drill-down. The cell used to show only initials
  // plus a count with no way to see WHO actually reports to the manager.
  // Clicking it now opens a modal fed by GET /api/employees/reportees
  // (name, Employee ID, designation, branch) — the same generic API the
  // Transfer module reuses.
  const [reportsFor, setReportsFor] = useState<any>(null);
  const [reportsData, setReportsData] = useState<{ reportees: any[]; reportsTo: any; manager?: any } | null>(null);
  const [reportsLoading, setReportsLoading] = useState(false);
  // BUG_537 — the drill-down list is searchable (name / Employee ID /
  // designation / branch) so large teams stay usable.
  const [reportsQuery, setReportsQuery] = useState('');

  const openReports = (row: any) => {
    setReportsFor(row);
    setReportsData(null);
    setReportsLoading(true);
    setReportsQuery('');
    fetch(apiUrl(`/api/employees/reportees?employeeId=${encodeURIComponent(row.id)}`), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => setReportsData({ reportees: d.reportees || [], reportsTo: d.reportsTo || null, manager: d.manager || null }))
      .catch(() => setReportsData({ reportees: [], reportsTo: null, manager: null }))
      .finally(() => setReportsLoading(false));
  };

  useEffect(() => {
    // BUG_536/537 — the list API caps `limit` at 100, so a single
    // ?limit=200 call silently truncated the roster. Fetch every page so
    // managers/reportees beyond row 100 are never missed.
    const headers = getAuthHeaders();
    (async () => {
      try {
        const first = await fetch(apiUrl('/api/employees?limit=100&page=1'), { headers })
          .then(r => r.json())
          .catch(() => null);
        const firstList: any[] = first?.employees || first?.data || first?.items || [];
        const total = Number(first?.pagination?.total ?? firstList.length) || firstList.length;
        const pages = Math.max(1, Math.ceil(total / 100));
        const rest = pages > 1
          ? await Promise.all(
              Array.from({ length: pages - 1 }, (_, i) =>
                fetch(apiUrl(`/api/employees?limit=100&page=${i + 2}`), { headers })
                  .then(r => r.json())
                  .catch(() => null),
              ),
            )
          : [];
        const merged = [...firstList, ...rest.flatMap((j: any) => j?.employees || j?.data || j?.items || [])];
        const seen = new Set<string>();
        setAll(merged.filter((e: any) => {
          const k = String(e?.id ?? '');
          if (k && seen.has(k)) return false;
          if (k) seen.add(k);
          return true;
        }));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const rows = useMemo(() => {
    const mgmtRoles = ['manager', 'admin', 'tenant_admin', 'ceo', 'hr_admin', 'super_admin'];
    const reportMgrIds = new Set<string>();
    const current = all.filter(e => ['active', 'on_leave', 'Active'].includes(e.status || ''));
    current.forEach(e => { if (e.reportingManagerId) reportMgrIds.add(e.reportingManagerId); });
    let base = current.filter(e => e.isManagement === true || (e.user && mgmtRoles.includes(e.user.role)) || reportMgrIds.has(e.id));
    
    // Apply filters
    if (deptFilter) base = base.filter(e => (e.department?.name || e.department || '') === deptFilter);
    if (branchFilter) base = base.filter(e => (e.branch?.name || e.branch || '') === branchFilter);
    if (levelFilter) base = base.filter(e => {
      const lvl = e.grade || e.level || 'L' + (e.user && mgmtRoles.includes(e.user.role) ? '2' : '3');
      return lvl === levelFilter;
    });
    if (search.trim()) {
      const q = search.toLowerCase();
      base = base.filter(e => {
        const nm = fmtName(e).toLowerCase();
        return nm.includes(q) || (e.employeeId || '').toLowerCase().includes(q) ||
          (e.department?.name || '').toLowerCase().includes(q) ||
          (e.designation?.title || '').toLowerCase().includes(q) || (e.branch?.name || '').toLowerCase().includes(q);
      });
    }
    // BUG_537 — Total span = the manager's whole downstream chain (BFS over
    // reportingManagerId), not just the direct reports.
    const reportsTo = new Map<string, string[]>();
    current.forEach(e => { if (e.reportingManagerId) reportsTo.set(e.reportingManagerId, [...(reportsTo.get(e.reportingManagerId) || []), e.id]); });
    const spanOf = (rootId: string): number => {
      const seen = new Set<string>([rootId]);
      const queue = [...(reportsTo.get(rootId) || [])];
      let n = 0;
      while (queue.length) {
        const id = queue.shift()!;
        if (seen.has(id)) continue;
        seen.add(id);
        n += 1;
        for (const child of (reportsTo.get(id) || [])) if (!seen.has(child)) queue.push(child);
      }
      return n;
    };
    return base.map(e => {
      const reports = current.filter(x => x.reportingManagerId === e.id);
      const mgrName = e.reportingManager ? fmtName(e.reportingManager) : '';
      const mgrCode = (e.reportingManager?.employeeId || '').trim();
      return {
        id: e.id,
        name: fmtName(e),
        // BUG_536 — public employee ID (TECH-055), never the internal cuid.
        employeeId: e.employeeId || e.employeeCode || '',
        desig: e.designation?.title || e.designation || '—',
        dept: e.department?.name || e.department || '—',
        level: e.grade || e.level || 'L' + (e.user && mgmtRoles.includes(e.user.role) ? '2' : '3'),
        branch: e.branch?.name || e.branch || '—',
        // BUG_537 — "Reports To" shows name + Employee ID (was always '—')
        mgr: mgrName ? `${mgrName}${mgrCode ? ` (${mgrCode})` : ''}` : '—',
        reports: reports.length,
        reportees: reports.slice(0, 4).map(r => fmtName(r)),
        totalSpan: spanOf(e.id),
      };
    });
  }, [all, search, deptFilter, branchFilter, levelFilter]);

  const total = rows.length;

  return (
    <div className="content-in">
      <PageHeader icon="briefcase" title="Management List"
        sub="Managers and leadership with team span and reporting structure"
        actions={<>
          <Btn icon="download" onClick={() => toast('Export started')}>Export</Btn>
          <Btn variant="primary" icon="plus" onClick={() => router.push('/employees/add')}>Assign Manager Role</Btn>
        </>} />
      <Card pad={false}>
        <div className="toolbar">
          <SearchBox placeholder="Search by name, ID, email…" value={search} onChange={(e: any) => setSearch(e.target.value)} />
          <div className="sel">
            <select className="inp" value={deptFilter} onChange={(e: any) => setDeptFilter(e.target.value)}>
              <option value="">Department</option>
              {departments.map((d: string) => <option key={d} value={d}>{d}</option>)}
            </select>
            <Icon name="down" size={14} />
          </div>
          <div className="sel">
            <select className="inp" value={branchFilter} onChange={(e: any) => setBranchFilter(e.target.value)}>
              <option value="">Branch</option>
              {branches.map((b: string) => <option key={b} value={b}>{b}</option>)}
            </select>
            <Icon name="down" size={14} />
          </div>
          <div className="sel">
            <select className="inp" value={levelFilter} onChange={(e: any) => setLevelFilter(e.target.value)}>
              <option value="">Level</option>
              {['L1', 'L2', 'L3'].map(l => <option key={l} value={l}>{l}</option>)}
            </select>
            <Icon name="down" size={14} />
          </div>
          {(deptFilter || branchFilter || levelFilter) && (
            <Btn small variant="ghost" icon="x" onClick={() => { setDeptFilter(''); setBranchFilter(''); setLevelFilter(''); }}>Clear</Btn>
          )}
          <div className="f1" />
        </div>
        {loading ? (
          <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
            Loading management list…
          </div>
        ) : total === 0 ? (
          <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
            <Icon name="briefcase" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No management employees found.</div>
            <div className="muted xs">Designate employees as management or assign manager roles.</div>
          </div>
        ) : (
          <Table cols={[
            { k: 'n', h: 'Manager', r: (e: any) => <MgrCell e={e} /> },
            { k: 'dept', h: 'Department' },
            { k: 'level', h: 'Level', r: (e: any) => <Badge tone="purple">{e.level}</Badge> },
            { k: 'reports', h: 'Direct Reports', r: (e: any) => (
              <div
                className="row g4"
                style={{ cursor: 'pointer' }}
                title="View direct reports"
                onClick={(ev: any) => { ev.stopPropagation(); openReports(e); }}
              >
                {e.reportees.map((n: string, i: number) => <Avatar key={i} name={n} size={22} />)}
                <span className="muted xs ml4">{e.reports}</span>
              </div>
           ) },
            { k: 'span', h: 'Total Span', r: (e: any) => <b title="Direct + indirect reports">{e.totalSpan}</b> },
            { k: 'mgr', h: 'Reports To' },
            { k: 'branch', h: 'Branch' },
            { k: 'x', h: '', align: 'right', r: (e: any) => (
              <div className="row g6" onClick={(ev: any) => ev.stopPropagation()}>
                <Btn small variant="ghost" icon="edit" onClick={() => router.push(`/employees/${e.id}`)}>Edit</Btn>
                <Btn small variant="ghost" icon="eye" onClick={() => router.push(`/employees/${e.id}`)}>View</Btn>
              </div>
            )},
          ]} rows={rows} onRow={(e: any) => router.push(`/employees/${e.id}`)} />
        )}
        <div className="pager">
          <span className="muted xs">Showing {total} of {total}</span>
          <div className="row g6">
            <Btn small icon="left" />
            <Btn small variant="primary">1</Btn>
            <Btn small icon="right" />
          </div>
        </div>
      </Card>

      {/* BUG_537 — Direct Reports modal: who actually reports to this manager */}
      <Modal
        open={!!reportsFor}
        onClose={() => { setReportsFor(null); setReportsData(null); }}
        title="Direct Reports"
        sub={reportsFor ? `${reportsFor.name}${reportsFor.employeeId ? ` · ${reportsFor.employeeId}` : ''}` : ''}
        w={620}
        footer={
          <span className="muted xs">
            {reportsData?.reportsTo
              ? <>Reports To: <b>{reportsData.reportsTo.name}</b>{reportsData.reportsTo.employeeId ? ` (${reportsData.reportsTo.employeeId})` : ''}</>
              : 'Reports To: —'}
          </span>
        }
      >
        {reportsLoading ? (
          <div className="muted" style={{ padding: 28, textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
            Loading direct reports…
          </div>
        ) : (reportsData?.reportees.length || 0) === 0 ? (
          <div className="muted" style={{ padding: 28, textAlign: 'center' }}>
            No direct reports.
          </div>
        ) : (
          <>
            {/* BUG_537 — searchable drill-down */}
            <SearchBox
              w="100%"
              placeholder="Search reports by name, ID, designation…"
              value={reportsQuery}
              onChange={(e: any) => setReportsQuery(e.target.value)}
            />
            <div style={{ maxHeight: 380, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
              {reportsData!.reportees
                .filter((r: any) => {
                  const q = reportsQuery.trim().toLowerCase();
                  if (!q) return true;
                  return `${r.name || ''} ${r.employeeId || ''} ${r.designation || ''} ${r.department || ''} ${r.branch || ''}`.toLowerCase().includes(q);
                })
                .map((r: any) => (
                  <div key={r.id} className="row g10" style={{ padding: '9px 6px', borderBottom: '1px solid var(--line-2)', alignItems: 'center' }}>
                    <Avatar name={r.name} size={30} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="strong">{r.name}</div>
                      <div className="muted xs">
                        {r.employeeId || '—'} · {r.designation}{r.department && r.department !== '—' ? ` · ${r.department}` : ''}
                      </div>
                    </div>
                    <span className="muted xs">{r.branch}</span>
                  </div>
                ))}
              {reportsData!.reportees.filter((r: any) => {
                const q = reportsQuery.trim().toLowerCase();
                if (!q) return false;
                return `${r.name || ''} ${r.employeeId || ''} ${r.designation || ''} ${r.department || ''} ${r.branch || ''}`.toLowerCase().includes(q);
              }).length === 0 && reportsQuery.trim() !== '' && (
                <div className="muted" style={{ padding: 18, textAlign: 'center' }}>No matching reports.</div>
              )}
            </div>
          </>
        )}
      </Modal>
    </div>
  );
}
