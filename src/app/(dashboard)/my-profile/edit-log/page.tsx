'use client';
import { useState, useEffect, useMemo } from 'react';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Input, Select, Table, SearchBox,
  toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../portal-me-styles.css';
import '../portal-styles.css';

const SRC_TONE: Record<string, string> = { 'HR Admin edit': 'blue', 'Bulk Import': 'purple', 'Update Request': 'green', 'Self Service': 'green', 'Onboarding Tracker': 'amber', Manual: 'blue', System: 'gray' };

function fmtTs(d: any): string {
  if (!d) return '—';
  try {
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return '—';
    return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' + dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  } catch { return String(d); }
}

export default function MyEditLogPage() {
  const [search, setSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // BUG_450 — role-scoped audit API (the super-admin-only endpoint 403'd
    // here, which rendered the page permanently blank). The API returns only
    // changes that touch the logged-in employee's own record.
    fetch(apiUrl('/api/employees/audit-log?limit=200'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { setLogs(d.logs || []); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  const rows = useMemo(() => logs.map((l: any) => [
    fmtTs(l.timestamp),
    l.changedBy || 'System',
    l.section || 'Employee',
    l.fieldLabel || l.fieldName || l.details || '—',
    l.oldValue ?? '—',
    l.newValue ?? '—',
    l.source || 'Manual',
    l.approvalStatus || '',
  ]), [logs]);

  const filtered = useMemo(() => {
    let r = rows;
    if (sectionFilter) r = r.filter(row => row[2] === sectionFilter);
    if (sourceFilter) r = r.filter(row => row[6] === sourceFilter);
    if (!search.trim()) return r;
    const q = search.toLowerCase();
    return r.filter(row => row.some(c => String(c).toLowerCase().includes(q)));
  }, [rows, search, sectionFilter, sourceFilter]);

  return (
    <div className="content-in">
      <PageHeader icon="edit" title="My Edit Log"
        sub="Every change made to your employee record — who changed it, when, and why"
        actions={<Btn icon="download" onClick={() => toast('Downloading my_edit_log.pdf')}>Download</Btn>} />
      <Card pad={false}>
        <div className="toolbar">
          <SearchBox placeholder="Search field…" value={search} onChange={(e: any) => setSearch(e.target.value)} />
          <Select options={[...new Set(rows.map(r => String(r[2])).filter(Boolean))]} placeholder="All sections" value={sectionFilter} onChange={(e: any) => setSectionFilter(e.target.value)} />
          <Select options={[...new Set(rows.map(r => String(r[6])).filter(Boolean))]} placeholder="All sources" value={sourceFilter} onChange={(e: any) => setSourceFilter(e.target.value)} />
        </div>
        {loading ? (
          <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading edit log…
          </div>
        ) : filtered.length === 0 ? (
          <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
            <Icon name="edit" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No audit entries found.</div>
            <div className="muted xs">Employee record changes will be logged here.</div>
          </div>
        ) : (
          <Table cols={[
            { k: 0, h: 'Timestamp', r: (r: any) => <span className="mono xs">{r[0]}</span> },
            { k: 1, h: 'Changed By', r: (r: any) => <div className="row g8"><Avatar name={r[1]} size={24} />{r[1]}</div> },
            { k: 2, h: 'Section', r: (r: any) => <Badge>{r[2]}</Badge> },
            { k: 3, h: 'Field' },
            { k: 4, h: 'Old Value', r: (r: any) => <s className="muted">{r[4]}</s> },
            { k: 5, h: 'New Value', r: (r: any) => <span className="new-v">{r[5]}</span> },
            { k: 6, h: 'Source', r: (r: any) => <Badge tone={SRC_TONE[r[6]] || 'gray'}>{r[6]}</Badge> },
          ]} rows={filtered} />
        )}
        <div className="pager"><span className="muted xs">Showing {filtered.length} of {filtered.length} entries · read-only</span></div>
      </Card>
    </div>
  );
}
