/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: employee / API payloads are consumed as any (kept surgical; no runtime change) */
'use client';
import { useState, useEffect, useMemo } from 'react';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Select, Table, SearchBox, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import '../emp-styles.css';

// BUG_450 / BUG_451 — the Edit Log reads the role-scoped employee audit API
// (not the super-admin-only endpoint that 403'd for HR/admin tenants and
// rendered the page blank). Admins see every employee change with filters
// (employee / section / source / date range); employees see their own record.

// BUG_481 — source values now include 'Onboarding', 'Employee', 'HR' and
// 'Lifecycle' (the audit API maps unmapped system actions to 'System' too);
// the badge prints the raw value, these entries only pick the tone.
const SRC_TONE: Record<string, string> = { 'HR Admin edit': 'blue', 'Bulk Import': 'purple', 'Update Request': 'green', 'Self Service': 'green', 'Onboarding Tracker': 'amber', 'Onboarding': 'amber', 'Employee': 'green', 'HR': 'blue', 'Lifecycle': 'purple', Manual: 'blue', System: 'gray' };
// BUG_451 — approval status as shown in the Status column (raw keys → words)
const STATUS_TONE: Record<string, string> = { applied: 'blue', approved: 'green', rejected: 'red', withdrawn: 'gray', cancelled: 'gray', pending: 'amber', needs_correction: 'red' };
// BUG_383 — a missing old / new value reads "Not provided" (never '—').
const MISSING = 'Not provided';
function statusLabel(v: string): string {
  if (!v) return '—';
  const spaced = v.replace(/_/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' + dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

export default function EditLogPage() {
  const me = useAuthStore((s) => s.user);
  const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead'].includes((me as { role?: string } | null)?.role || '');
  const [search, setSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [employeeIdFilter, setEmployeeIdFilter] = useState('');
  const [daysFilter, setDaysFilter] = useState('All time');
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const q = new URLSearchParams({ module: 'employees', limit: '300' });
    if (employeeIdFilter) q.set('employeeId', employeeIdFilter);
    if (daysFilter === 'Last 7 days') q.set('days', '7');
    if (daysFilter === 'Last 30 days') q.set('days', '30');
    if (daysFilter === 'Last 90 days') q.set('days', '90');
    // Filter change → reload: the loading flag must be raised before the fetch.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    fetch(apiUrl(`/api/employees/audit-log?${q.toString()}`), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { setLogs(d.logs || []); setLoading(false); })
      .catch(() => setLoading(false));
  }, [employeeIdFilter, daysFilter]);

  const rows = useMemo(() => logs.map((l: any) => ({
    id: l.id,
    ts: fmtDate(l.timestamp),
    by: l.changedBy || 'System',
    emp: l.employeeName ? `${l.employeeName}${l.employeeCode ? ` · ${l.employeeCode}` : ''}` : '—',
    sec: l.section || 'Employee',
    field: l.fieldLabel || l.fieldName || l.details || '—',
    old: l.oldValue === null || l.oldValue === undefined || String(l.oldValue).trim() === '' ? MISSING : String(l.oldValue),
    newVal: l.newValue === null || l.newValue === undefined || String(l.newValue).trim() === '' ? MISSING : String(l.newValue),
    src: l.source || 'Manual',
    status: l.approvalStatus || '',
    reason: l.reason || '—',
    ref: l.requestId || l.id || '—',
  })), [logs]);

  const filtered = useMemo(() => {
    let r = rows;
    if (search.trim()) { const q = search.toLowerCase(); r = r.filter(x => `${x.by} ${x.emp} ${x.field} ${x.sec}`.toLowerCase().includes(q)); }
    if (sectionFilter) r = r.filter(x => x.sec === sectionFilter);
    if (sourceFilter) r = r.filter(x => x.src === sourceFilter);
    return r;
  }, [rows, search, sectionFilter, sourceFilter]);

  const sections = useMemo(() => [...new Set(rows.map(r => r.sec))].filter(Boolean).sort(), [rows]);
  const sources = useMemo(() => [...new Set(rows.map(r => r.src))].filter(Boolean).sort(), [rows]);
  const employees = useMemo(() => {
    if (!isAdmin) return [] as string[];
    const seen = new Set<string>();
    for (const l of logs) {
      if (l.employeeId && l.employeeName) seen.add(`${l.employeeName}${l.employeeCode ? ` · ${l.employeeCode}` : ''}`);
    }
    return [...seen].sort();
  }, [logs, isAdmin]);

  const applyEmployeeFilter = (label: string) => {
    setEmployeeFilter(label);
    const hit = logs.find((l: any) => l.employeeId && l.employeeName && `${l.employeeName}${l.employeeCode ? ` · ${l.employeeCode}` : ''}` === label);
    setEmployeeIdFilter(hit ? hit.employeeId : '');
  };

  const downloadCsv = () => {
    try {
      const head = ['Timestamp', 'Changed By', 'Employee', 'Section', 'Field', 'Old Value', 'New Value', 'Source', 'Status', 'Reason'];
      const lines = [head.join(',')].concat(filtered.map(r => [r.ts, r.by, r.emp, r.sec, r.field, r.old, r.newVal, r.src, r.status, r.reason].map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')));
      const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'employee_edit_log.csv';
      a.click();
      toast('Edit log downloaded', 'green');
    } catch { toast('Download failed', 'red'); }
  };

  return (
    <div className="content-in">
      <PageHeader icon="edit" title="Edit Log"
        sub={isAdmin ? 'Every change made to any employee record — who changed it, when, and why' : 'Every change made to your employee record — who changed it, when, and why'}
        actions={<Btn icon="download" onClick={downloadCsv}>Download</Btn>} />
      <Card pad={false}>
        <div className="toolbar">
          <SearchBox placeholder="Search field, employee, changed by…" value={search} onChange={(e: any) => setSearch(e.target.value)} />
          {isAdmin && <Select options={employees} placeholder="All employees" value={employeeFilter} onChange={(e: any) => applyEmployeeFilter(e.target.value)} />}
          <Select options={sections} placeholder="All sections" value={sectionFilter} onChange={(e: any) => setSectionFilter(e.target.value)} />
          <Select options={sources} placeholder="All sources" value={sourceFilter} onChange={(e: any) => setSourceFilter(e.target.value)} />
          <Select options={['All time', 'Last 7 days', 'Last 30 days', 'Last 90 days']} value={daysFilter} onChange={(e: any) => setDaysFilter(e.target.value)} placeholder="All time" />
        </div>
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading edit log…</div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><Icon name="edit" size={26} style={{ opacity: 0.4, marginBottom: 8 }} /><div>No audit entries found.</div><div style={{ fontSize: 11 }}>Employee record changes — HR edits, approved update requests, tracker actions — will be logged here.</div></div>
        ) : (
          <Table cols={[
            { k: 'ts', h: 'Timestamp', r: (r: any) => <span className="mono xs">{r.ts}</span> },
            { k: 'by', h: 'Changed By', r: (r: any) => <div className="row g8"><Avatar name={r.by} size={24} />{r.by}</div> },
            ...(isAdmin ? [{ k: 'emp', h: 'Employee', r: (r: any) => <span className="strong">{r.emp}</span> }] : []),
            { k: 'sec', h: 'Section', r: (r: any) => <Badge>{r.sec}</Badge> },
            { k: 'field', h: 'Field' },
            { k: 'old', h: 'Old Value', r: (r: any) => <s className="muted">{r.old}</s> },
            { k: 'newVal', h: 'New Value', r: (r: any) => <span className="new-v">{r.newVal}</span> },
            { k: 'src', h: 'Source', r: (r: any) => <Badge tone={SRC_TONE[r.src] || 'gray'}>{r.src}</Badge> },
            // BUG_451 — Status (approvalStatus) and Reason columns were never rendered
            { k: 'status', h: 'Status', r: (r: { status: string }) => r.status ? <Badge tone={STATUS_TONE[r.status] || 'gray'}>{statusLabel(r.status)}</Badge> : <span className="muted">—</span> },
            { k: 'reason', h: 'Reason', r: (r: { reason: string }) => <span className="xs">{r.reason}</span> },
            { k: 'ref', h: 'Reference', r: (r: any) => <span className="muted xs mono">{String(r.ref).slice(0, 10)}</span> },
          ]} rows={filtered} />
        )}
        <div className="pager">
          <span className="muted xs">Showing {filtered.length} of {filtered.length} entries · read-only</span>
        </div>
      </Card>
    </div>
  );
}
