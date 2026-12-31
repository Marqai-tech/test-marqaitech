/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: employee / API payloads are consumed as any (kept surgical; no runtime change) */
'use client';
import { useState, useEffect, useMemo } from 'react';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Select, Table, SearchBox, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import '../emp-styles.css';

// BUG_450 / BUG_451 — the Edit Log reads a role-scoped employee audit API
// (employees see only their own record; admins see the tenant) so the page
// never 403s for HR/admin tenants. It now consumes /api/employees/edit-log,
// whose server-side formatter resolves ids to names (BUG_528), detects
// role-change rows (BUG_529) and sanitizes photo payloads (BUG_531) before
// anything reaches the table — no raw JSON or database ids are rendered.
// BUG_530 (TC-185) — the Reference column is REMOVED from the Edit Log: it
// printed internal reference ids (e.g. cmxzo6grv0). The API still returns
// `reference` (used for search) but no column renders it.

// BUG_481 — source values include 'HR Admin edit', 'Bulk Import',
// 'Update Request', 'Self Service', 'Onboarding', 'Employee', 'HR',
// 'Lifecycle', 'Manual' and 'System'; the badge prints the raw value, these
// entries only pick the tone.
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

// BUG_531 — a real image URL (file URL kept by the API sanitizer) can be
// rendered as a thumbnail; data:/base64 payloads never reach this page.
function isImgSrc(v: string): boolean {
  return /^https?:\/\/\S+$/i.test(v) || /^\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?$/i.test(v);
}

function norm(v: any): string {
  return v === null || v === undefined || String(v).trim() === '' ? MISSING : String(v);
}

/** One "Change" cell — renders the per-kind entry cleanly (BUG_528/529/531). */
function ChangeCell({ r }: { r: any }) {
  if (r.kind === 'transfer') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 230 }}>
        <div className="row g8 wrap"><Badge tone="purple">Transfer</Badge><span className="strong sm">{r.summary || 'Transfer update'}</span></div>
        {(r.changes || []).map((c: any, i: number) => (
          <div key={i} className="row g8 xs" style={{ paddingLeft: 2 }}>
            <span className="muted" style={{ minWidth: 96 }}>{c.field || 'Change'}</span>
            <s className="muted">{c.from || MISSING}</s>
            <span aria-hidden="true">→</span>
            <span className="new-v">{c.to || MISSING}</span>
          </div>
        ))}
        {(!r.changes || r.changes.length === 0) && <span className="muted xs">No field values recorded on this entry</span>}
      </div>
    );
  }
  if (r.kind === 'role_change') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 230 }}>
        <div className="row g8 wrap"><Badge tone="red">Role change</Badge><Badge tone="amber">Privilege change</Badge></div>
        <span className="strong sm">{r.summary || 'Role changed'}</span>
        <div className="row g8 wrap">
          <Badge tone="gray">{r.oldRole}</Badge>
          <span aria-hidden="true">→</span>
          <Badge tone="blue">{r.newRole}</Badge>
        </div>
        <span className="muted xs">Privilege change — role updates take effect only after approval.</span>
      </div>
    );
  }
  if (r.kind === 'photo') {
    // photoUrl is the server-built /api/employees/<id>/photo endpoint (always
    // an image); raw newValue URLs are shown only when they look like images.
    const thumb = r.photoUrl || (r.newVal !== MISSING && isImgSrc(r.newVal) ? r.newVal : '');
    return (
      <div className="row g10 wrap" style={{ minWidth: 230 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="strong sm">{r.summary || 'Profile photo updated'}</span>
          {!thumb && <Badge tone="green">Photo updated</Badge>}
        </div>
        {thumb && (
          // eslint-disable-next-line @next/next/no-img-element -- audit-log thumbnails use the token-query photo endpoint (see /api/employees/[id]/photo)
          <img src={thumb} alt="Profile photo thumbnail" width={36} height={36} style={{ width: 36, height: 36, borderRadius: 8, objectFit: 'cover', border: '1px solid var(--bd)' }} />
        )}
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 180 }}>
      <span className="strong sm">{r.field}</span>
      {r.summary ? <span className="muted xs">{r.summary}</span> : null}
      <div className="row g8 wrap xs">
        <s className="muted">{r.old}</s>
        <span aria-hidden="true">→</span>
        <span className="new-v">{r.newVal}</span>
      </div>
    </div>
  );
}

export default function EditLogPage() {
  const me = useAuthStore((s) => s.user);
  const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead'].includes((me as { role?: string } | null)?.role || '');
  const [search, setSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [employeeIdFilter, setEmployeeIdFilter] = useState('');
  // BUG_451 (TC-098) — admin filters by employee, date, section AND user
  // (who made the change).
  const [actorFilter, setActorFilter] = useState('');
  const [daysFilter, setDaysFilter] = useState('All time');
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const q = new URLSearchParams({ limit: '200' });
    if (employeeIdFilter) q.set('employeeId', employeeIdFilter);
    if (daysFilter === 'Last 7 days') q.set('days', '7');
    if (daysFilter === 'Last 30 days') q.set('days', '30');
    if (daysFilter === 'Last 90 days') q.set('days', '90');
    // Filter change → reload: the loading flag must be raised before the fetch.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    fetch(apiUrl(`/api/employees/edit-log?${q.toString()}`), { headers: getAuthHeaders() })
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
    kind: l.kind || 'change',
    field: l.field || '—',
    summary: l.summary || '',
    changes: Array.isArray(l.changes) ? l.changes : [],
    old: norm(l.oldValue),
    newVal: norm(l.newValue),
    oldRole: norm(l.oldRole),
    newRole: norm(l.newRole),
    photoUrl: l.photoUrl || '',
    src: l.source || 'System',
    status: l.approvalStatus || '',
    reason: l.reason || '—',
    // BUG_530 — the API's reference stays searchable but is never rendered
    // as a column (internal record ids must not reach the table).
    ref: l.reference ? String(l.reference) : '',
  })), [logs]);

  const filtered = useMemo(() => {
    let r = rows;
    if (search.trim()) { const q = search.toLowerCase(); r = r.filter(x => `${x.by} ${x.emp} ${x.field} ${x.sec} ${x.summary} ${x.old} ${x.newVal} ${x.ref}`.toLowerCase().includes(q)); }
    if (sectionFilter) r = r.filter(x => x.sec === sectionFilter);
    if (sourceFilter) r = r.filter(x => x.src === sourceFilter);
    if (actorFilter) r = r.filter(x => x.by === actorFilter);
    return r;
  }, [rows, search, sectionFilter, sourceFilter, actorFilter]);

  const sections = useMemo(() => [...new Set(rows.map(r => r.sec))].filter(Boolean).sort(), [rows]);
  const sources = useMemo(() => [...new Set(rows.map(r => r.src))].filter(Boolean).sort(), [rows]);
  // BUG_451 — "who made the change" filter options (Changed By values).
  const actors = useMemo(() => [...new Set(rows.map(r => r.by))].filter(Boolean).sort(), [rows]);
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

  // CSV export — the change column composes the per-kind rendering as text;
  // BUG_530 — Reference is not exported (the column is removed from the log).
  const changeText = (r: any): string => {
    if (r.kind === 'transfer') return [r.summary, ...r.changes.map((c: any) => `${c.field}: ${c.from} → ${c.to}`)].filter(Boolean).join(' | ');
    if (r.kind === 'role_change') return `${r.summary} (${r.oldRole} → ${r.newRole})`;
    if (r.kind === 'photo') return r.summary || 'Profile photo updated';
    return `${r.field}: ${r.old} → ${r.newVal}`;
  };

  const downloadCsv = () => {
    try {
      const head = ['Timestamp', 'Changed By', 'Employee', 'Section', 'Field', 'Old Value', 'New Value', 'Change', 'Source', 'Status', 'Reason'];
      const lines = [head.join(',')].concat(filtered.map(r => [r.ts, r.by, r.emp, r.sec, r.field, r.old, r.newVal, changeText(r), r.src, r.status, r.reason].map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')));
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
          {isAdmin && <Select options={actors} placeholder="All users" value={actorFilter} onChange={(e: any) => setActorFilter(e.target.value)} />}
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
            { k: 'ts', h: 'Timestamp', w: 150, r: (r: any) => <span className="mono xs">{r.ts}</span> },
            { k: 'by', h: 'Changed By', r: (r: any) => <div className="row g8"><Avatar name={r.by} size={24} />{r.by}</div> },
            ...(isAdmin ? [{ k: 'emp', h: 'Employee', r: (r: any) => <span className="strong">{r.emp}</span> }] : []),
            { k: 'sec', h: 'Section', r: (r: any) => <Badge>{r.sec}</Badge> },
            // HRMS_BUG_279 — design columns: Field / Old Value / New Value are
            // explicit columns again (they used to be folded into "Change" only).
            { k: 'field', h: 'Field', r: (r: any) => <span className="strong sm">{r.field}</span> },
            { k: 'old', h: 'Old Value', r: (r: any) => <s className="muted" style={{ wordBreak: 'break-word' }}>{r.old}</s> },
            { k: 'newVal', h: 'New Value', r: (r: any) => <span className="new-v" style={{ wordBreak: 'break-word' }}>{r.newVal}</span> },
            { k: 'chg', h: 'Change', r: (r: any) => <ChangeCell r={r} /> },
            { k: 'src', h: 'Source', r: (r: any) => <Badge tone={SRC_TONE[r.src] || 'gray'}>{r.src}</Badge> },
            // BUG_451 — Status (approvalStatus) and Reason columns
            { k: 'status', h: 'Status', r: (r: { status: string }) => r.status ? <Badge tone={STATUS_TONE[r.status] || 'gray'}>{statusLabel(r.status)}</Badge> : <span className="muted">—</span> },
            { k: 'reason', h: 'Reason', r: (r: { reason: string }) => <span className="xs">{r.reason}</span> },
            // BUG_530 (TC-185) — no Reference column: internal record ids must
            // not reach the Edit Log table.
          ]} rows={filtered} />
        )}
        <div className="pager">
          <span className="muted xs">Showing {filtered.length} of {filtered.length} entries · read-only</span>
          {/* BUG_529 — role changes are privilege changes and follow the approval workflow (note only; the approval flow itself is out of scope here) */}
          <span className="muted xs">Role changes are privilege changes and require approval before they take effect.</span>
        </div>
      </Card>
    </div>
  );
}
