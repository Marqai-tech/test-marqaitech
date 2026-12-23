/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: employee / API payloads are consumed as any (kept surgical; no runtime change) */
'use client';
import { useState, useEffect, useMemo } from 'react';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Select, Table, SearchBox,
  toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../portal-me-styles.css';
import '../portal-styles.css';

// BUG_481 — source values now include 'Onboarding', 'Employee', 'HR' and
// 'Lifecycle' (the audit API maps unmapped system actions to 'System' too);
// the badge prints the raw value, these entries only pick the tone.
const SRC_TONE: Record<string, string> = { 'HR Admin edit': 'blue', 'Bulk Import': 'purple', 'Update Request': 'green', 'Self Service': 'green', 'Onboarding Tracker': 'amber', 'Onboarding': 'amber', 'Employee': 'green', 'HR': 'blue', 'Lifecycle': 'purple', Manual: 'blue', System: 'gray' };
// BUG_451 — approval status as shown in the Status column (raw keys → words)
const STATUS_TONE: Record<string, string> = { applied: 'blue', approved: 'green', rejected: 'red', withdrawn: 'gray', cancelled: 'gray', pending: 'amber', needs_correction: 'red' };
// BUG_383 — a missing old / new value reads "Not provided" (never '—').
const MISSING = 'Not provided';
/** Normalise a stored audit value for display ('Not provided' when blank). */
function auditValue(v: unknown): string {
  return v === null || v === undefined || String(v).trim() === '' ? MISSING : String(v);
}
function statusLabel(v: string): string {
  if (!v) return '—';
  const spaced = v.replace(/_/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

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

  // [timestamp, changedBy, section, field, old, new, source, status, reason]
  const rows = useMemo(() => logs.map((l: any) => [
    fmtTs(l.timestamp),
    l.changedBy || 'System',
    l.section || 'Employee',
    l.fieldLabel || l.fieldName || l.details || '—',
    auditValue(l.oldValue),
    auditValue(l.newValue),
    l.source || 'Manual',
    l.approvalStatus || '',
    l.reason || '—',
  ]), [logs]);

  const filtered = useMemo(() => {
    let r = rows;
    if (sectionFilter) r = r.filter(row => row[2] === sectionFilter);
    if (sourceFilter) r = r.filter(row => row[6] === sourceFilter);
    if (!search.trim()) return r;
    const q = search.toLowerCase();
    return r.filter(row => row.some(c => String(c).toLowerCase().includes(q)));
  }, [rows, search, sectionFilter, sourceFilter]);

  // BUG_451 — a REAL CSV built client-side from the filtered rows (the old
  // button only showed a toast).
  const downloadCsv = () => {
    try {
      const head = ['Timestamp', 'Changed By', 'Section', 'Field', 'Old Value', 'New Value', 'Source', 'Status', 'Reason'];
      const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const lines = [head.map(esc).join(',')].concat(filtered.map(r => r.map(esc).join(',')));
      const blob = new Blob([`\ufeff${lines.join('\n')}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `my_edit_log_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast(`Edit log downloaded · ${filtered.length} entries`, 'green');
    } catch { toast('Download failed', 'red'); }
  };

  return (
    <div className="content-in">
      <PageHeader icon="edit" title="My Edit Log"
        sub="Every change made to your employee record — who changed it, when, and why"
        actions={<Btn icon="download" onClick={downloadCsv} disabled={filtered.length === 0}>Download CSV</Btn>} />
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
            // BUG_451 — Status (approvalStatus) and Reason columns were never rendered
            { k: 7, h: 'Status', r: (r: string[]) => r[7] ? <Badge tone={STATUS_TONE[r[7]] || 'gray'}>{statusLabel(r[7])}</Badge> : <span className="muted">—</span> },
            { k: 8, h: 'Reason', r: (r: string[]) => <span className="xs">{r[8]}</span> },
          ]} rows={filtered} />
        )}
        <div className="pager"><span className="muted xs">Showing {filtered.length} of {filtered.length} entries · read-only</span></div>
      </Card>
    </div>
  );
}
