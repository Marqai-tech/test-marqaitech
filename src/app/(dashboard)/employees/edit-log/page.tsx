'use client';
import { useState, useEffect, useMemo } from 'react';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Input, Select, Table, SearchBox, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../emp-styles.css';

const SRC_TONE: Record<string, string> = { Manual: 'blue', 'Bulk Import': 'purple', 'Update Request': 'green', 'Self Service': 'green', System: 'gray' };

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' + dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

export default function EditLogPage() {
  const [search, setSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(apiUrl('/api/super-admin/audit-logs?module=employees&limit=100'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { setLogs(d.logs || d.data || d.auditLogs || d.items || []); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  const rows = useMemo(() => logs.map((l: any) => ({
    ts: fmtDate(l.timestamp || l.createdAt || l.date),
    by: l.changedBy || l.actorName || l.actor || l.user?.name || 'System',
    emp: l.employeeName || l.targetName || l.employee || '—',
    sec: l.section || l.module || l.category || 'Employee',
    field: l.field || l.fieldName || '—',
    old: l.oldValue ?? l.old ?? '—',
    newVal: l.newValue ?? l.new ?? '—',
    src: l.source || l.action || l.changeSource || 'Manual',
    ref: l.reference || l.id || l.requestId || '—',
  })), [logs]);

  const filtered = useMemo(() => {
    let r = rows;
    if (search.trim()) { const q = search.toLowerCase(); r = r.filter(x => `${x.by} ${x.emp} ${x.field} ${x.sec}`.toLowerCase().includes(q)); }
    if (sectionFilter) r = r.filter(x => x.sec === sectionFilter);
    if (sourceFilter) r = r.filter(x => x.src === sourceFilter);
    return r;
  }, [rows, search, sectionFilter, sourceFilter]);

  const sections = useMemo(() => [...new Set(rows.map(r => r.sec))].sort(), [rows]);
  const sources = useMemo(() => [...new Set(rows.map(r => r.src))].sort(), [rows]);

  return (
    <div className="content-in">
      <PageHeader icon="edit" title="Edit Log"
        sub="Every change made to your employee record — who changed it, when, and why"
        actions={<Btn icon="download" onClick={() => toast('Downloading edit_log.pdf')}>Download</Btn>} />
      <Card pad={false}>
        <div className="toolbar">
          <SearchBox placeholder="Search field, employee…" value={search} onChange={(e: any) => setSearch(e.target.value)} />
          <Select options={sections} placeholder="All sections" value={sectionFilter} onChange={(e: any) => setSectionFilter(e.target.value)} />
          <Select options={sources} placeholder="All sources" value={sourceFilter} onChange={(e: any) => setSourceFilter(e.target.value)} />
        </div>
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading edit log…</div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><Icon name="edit" size={26} style={{ opacity: 0.4, marginBottom: 8 }} /><div>No audit entries found.</div><div style={{ fontSize: 11 }}>Employee record changes will be logged here.</div></div>
        ) : (
          <Table cols={[
            { k: 'ts', h: 'Timestamp', r: (r: any) => <span className="mono xs">{r.ts}</span> },
            { k: 'by', h: 'Changed By', r: (r: any) => <div className="row g8"><Avatar name={r.by} size={24} />{r.by}</div> },
            { k: 'sec', h: 'Section', r: (r: any) => <Badge>{r.sec}</Badge> },
            { k: 'field', h: 'Field' },
            { k: 'old', h: 'Old Value', r: (r: any) => <s className="muted">{r.old}</s> },
            { k: 'newVal', h: 'New Value', r: (r: any) => <span className="new-v">{r.newVal}</span> },
            { k: 'src', h: 'Source', r: (r: any) => <Badge tone={SRC_TONE[r.src] || 'gray'}>{r.src}</Badge> },
            { k: 'ref', h: 'Reference', r: (r: any) => <span className="muted xs mono">{r.ref}</span> },
          ]} rows={filtered} />
        )}
        <div className="pager">
          <span className="muted xs">Showing {filtered.length} of {filtered.length} entries · read-only</span>
        </div>
      </Card>
    </div>
  );
}
