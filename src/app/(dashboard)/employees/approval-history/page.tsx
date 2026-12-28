/* eslint-disable @typescript-eslint/no-explicit-any -- loosely-typed dashboard page: engine history payloads are consumed as any (mirrors the sibling employees pages) */
'use client';
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Table, SearchBox, Tabs, Stat, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../emp-styles.css';

/* BUG_527 — Approval History reads the approval engine's history view
   (GET /api/employees/approval-requests?view=history): EVERY request of the
   tenant — engine-driven transfers plus the lifecycle records (profile
   update, probation, termination, resignation, activation) — with its
   REQ-001, REQ-002 … number, status, current level, approver, decision,
   comments and dates. Human-readable labels only; raw ids/JSON never shown. */

const TYPE_LABEL: Record<string, string> = {
  transfer: 'Transfer',
  update_profile: 'Profile Update',
  probation_confirmation: 'Probation Confirmation',
  termination: 'Termination',
  resignation: 'Resignation',
  employee_activation: 'Employee Activation',
};

const TYPE_TONE: Record<string, string> = {
  Transfer: 'blue',
  'Profile Update': 'gray',
  'Probation Confirmation': 'green',
  Termination: 'red',
  Resignation: 'red',
  'Employee Activation': 'green',
};

/* status chips (engine status → label + badge tone) */
const HIST_STATUS: Record<string, [string, string]> = {
  in_progress: ['Pending', 'amber'],
  approved: ['Approved', 'green'],
  rejected: ['Rejected', 'red'],
  cancelled: ['Cancelled', 'gray'],
};

/* per-step status label + chip colour */
const STEP_STATUS: Record<string, [string, string]> = {
  pending: ['Awaiting decision', '#16a34a'],
  waiting: ['Waiting', '#94a3b8'],
  approved: ['Approved', '#16a34a'],
  rejected: ['Rejected', '#dc2626'],
  skipped: ['Skipped', '#f59e0b'],
};

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtDateTime(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const typeLabel = (r: any) => r.typeLabel || TYPE_LABEL[r.requestType] || r.requestType || 'Request';

export default function ApprovalHistoryPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState('All');
  const [typeFilter, setTypeFilter] = useState('All');
  const [selId, setSelId] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    // Never stuck on "Loading…": a watchdog clears the spinner even when the
    // request hangs, and the failure is shown with a retry.
    const watchdog = setTimeout(() => { setLoading(false); setError((e) => e || 'The approval history is taking too long to load. Retry in a moment.'); }, 25000);
    fetch(apiUrl('/api/employees/approval-requests?view=history&limit=300'), { headers: getAuthHeaders() })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}) as any);
        if (!r.ok || d.error) {
          const msg = r.status === 403
            ? 'Approval History is available to approvers and HR / admin roles only.'
            : (d.error || `Failed to load approval history (HTTP ${r.status})`);
          setError(msg);
          setItems([]);
          return;
        }
        setItems(Array.isArray(d.requests) ? d.requests : []);
      })
      .catch((e) => setError('Failed: ' + (e?.message || 'network error')))
      .finally(() => { clearTimeout(watchdog); setLoading(false); });
  }, []);

  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => ({
    All: items.length,
    Pending: items.filter((r) => r.status === 'in_progress').length,
    Approved: items.filter((r) => r.status === 'approved').length,
    Rejected: items.filter((r) => r.status === 'rejected').length,
  }), [items]);

  const types = useMemo(() => ['All', ...Array.from(new Set(items.map((r) => typeLabel(r))))], [items]);

  const filtered = useMemo(() => {
    let r = items;
    if (tab !== 'All') r = r.filter((x) => x.status === ({ Pending: 'in_progress', Approved: 'approved', Rejected: 'rejected' } as Record<string, string>)[tab]);
    if (typeFilter !== 'All') r = r.filter((x) => typeLabel(x) === typeFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      r = r.filter((x) => `${x.requestNo} ${x.subject || ''} ${x.subjectSub || ''} ${x.requesterName || ''} ${typeLabel(x)} ${x.requesterEmployeeId || ''}`.toLowerCase().includes(q));
    }
    return r;
  }, [items, tab, typeFilter, search]);

  const sel = filtered.find((r) => r.id === selId) || filtered[0];

  /** Latest recorded decision (approved / rejected) with who / when / comments. */
  const lastDecision = (r: any) => {
    const decided = (r.steps || []).filter((s: any) => s.status === 'approved' || s.status === 'rejected');
    return decided.length ? decided[decided.length - 1] : null;
  };
  const currentApprover = (r: any) => (r.steps || []).find((s: any) => s.levelNo === r.currentLevel) || null;

  const exportCsv = () => {
    const head = ['Request ID', 'Type', 'Employee / Subject', 'Detail', 'Requested by', 'Raised on', 'Status', 'Level', 'Current approver', 'Decision', 'Decided by', 'Decided on', 'Comments'];
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = filtered.map((r) => {
      const d = lastDecision(r);
      const cur = currentApprover(r);
      return [
        r.requestNo, typeLabel(r), r.subject || '', r.subjectSub || '', r.requesterName || '', fmtDateTime(r.createdAt),
        (HIST_STATUS[r.status] || [r.status])[0], `Level ${r.currentLevel} of ${r.totalLevels}`, cur?.status === 'pending' ? (cur.approverLabel || '') : '',
        d ? (d.status === 'approved' ? 'Approved' : 'Rejected') : '', d ? (d.decidedByName || '') : '', d ? fmtDateTime(d.decidedAt) : '', d?.comments || '',
      ].map(esc).join(',');
    });
    const blob = new Blob([[head.map(esc).join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `approval-history-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`Exported ${filtered.length} approval record${filtered.length === 1 ? '' : 's'}`);
  };

  return (
    <div className="content-in">
      <PageHeader icon="list" title="Approval History"
        sub="Complete audit trail of every approval request — status, current level, approver, decision, comments and dates"
        actions={<>
          <Btn icon="download" onClick={exportCsv} disabled={loading || !filtered.length}>Export</Btn>
          <Btn icon="refresh" onClick={load} disabled={loading}>Refresh</Btn>
          <Btn icon="inbox" onClick={() => router.push('/employees/my-approvals')}>Back to My Approvals</Btn>
        </>} />

      <div className="stats4">
        <Stat label="Total Requests" value={counts.All} />
        <Stat label="Pending" value={counts.Pending} tone="amber" />
        <Stat label="Approved" value={counts.Approved} tone="green" />
        <Stat label="Rejected" value={counts.Rejected} tone="red" />
      </div>

      <Tabs tabs={[
        ['All', counts.All],
        ['Pending', counts.Pending],
        ['Approved', counts.Approved],
        ['Rejected', counts.Rejected],
      ]} value={tab} onChange={(t: any) => { setTab(t); setSelId(null); }} />

      <Card pad={false}>
        <div className="toolbar">
          <SearchBox placeholder="Search REQ number, employee, approver…" value={search} onChange={(e: any) => setSearch(e.target.value)} />
          <div className="sel">
            <select className="inp" value={typeFilter} onChange={(e: any) => setTypeFilter(e.target.value)} aria-label="Filter by request type">
              {types.map(t => <option key={t} value={t}>{t === 'All' ? 'All types' : t}</option>)}
            </select>
            <Icon name="down" size={14} />
          </div>
          <div className="f1" />
        </div>

        {loading ? (
          <div style={{ padding: 40, textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading approval history…
          </div>
        ) : error ? (
          <div style={{ padding: 60, textAlign: 'center' }}>
            <Icon name="alert" size={28} style={{ opacity: 0.5, marginBottom: 8, color: '#dc2626' }} />
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>Approval history could not be loaded</div>
            <div className="muted xs" style={{ maxWidth: 520, margin: '0 auto 12px' }}>{error}</div>
            <Btn icon="refresh" onClick={load}>Retry</Btn>
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: 60, textAlign: 'center' }}>
            <Icon name="list" size={28} style={{ opacity: 0.3, marginBottom: 8 }} />
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>No approval requests</div>
            <div className="muted xs">Requests started through the configured approval workflows appear here as REQ-001, REQ-002… with every level and decision.</div>
          </div>
        ) : (
          <>
            <Table cols={[
              { k: 'requestNo', h: 'Request ID', w: 110, r: (r: any) => <span className="mono xs strong">{r.requestNo || '—'}</span> },
              { k: 'type', h: 'Type', r: (r: any) => <Badge tone={TYPE_TONE[typeLabel(r)] || 'gray'}>{typeLabel(r)}</Badge> },
              { k: 'subject', h: 'Employee / Subject', r: (r: any) => (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Avatar name={r.subject || typeLabel(r)} size={24} />
                  <div>
                    <div className="strong sm">{r.subject || typeLabel(r)}</div>
                    {r.subjectSub && <div className="muted xs">{r.subjectSub}</div>}
                  </div>
                </div>
              ) },
              { k: 'requester', h: 'Requested By', r: (r: any) => <span className="xs">{r.requesterName || (r.requestType === 'employee_activation' ? 'Onboarding' : '—')}</span> },
              { k: 'createdAt', h: 'Raised On', r: (r: any) => <span className="mono xs">{fmtDate(r.createdAt)}</span> },
              { k: 'level', h: 'Level', r: (r: any) => <span className="xs">Level {Math.min(r.currentLevel, r.totalLevels || 1)} of {r.totalLevels || 1}</span> },
              { k: 'approver', h: 'Approver', r: (r: any) => {
                const cur = currentApprover(r);
                if (!cur || cur.status !== 'pending') return <span className="muted xs">—</span>;
                return (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="xs">{cur.approverLabel || '—'}</span>
                    {cur.escalatedToProxyAt && <Badge tone="amber">proxy</Badge>}
                  </div>
                );
              } },
              { k: 'status', h: 'Status', r: (r: any) => { const st = HIST_STATUS[r.status] || [r.status, 'gray']; return <Badge tone={st[1]}>{st[0]}</Badge>; } },
              { k: 'decision', h: 'Decision', r: (r: any) => {
                const d = lastDecision(r);
                if (!d) return <Badge tone="gray">Pending</Badge>;
                return <Badge tone={d.status === 'approved' ? 'green' : 'red'}>{d.status === 'approved' ? 'Approved' : 'Rejected'}</Badge>;
              } },
              { k: 'decidedBy', h: 'Decided By', r: (r: any) => { const d = lastDecision(r); return <span className="xs">{d ? (d.decidedByName || '—') : '—'}</span>; } },
              { k: 'decidedAt', h: 'Decided On', r: (r: any) => { const d = lastDecision(r); return <span className="mono xs">{d ? fmtDateTime(d.decidedAt) : '—'}</span>; } },
              { k: 'comments', h: 'Comments', r: (r: any) => { const d = lastDecision(r); return <span className="muted xs" style={{ maxWidth: 220, display: 'inline-block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d?.comments || '—'}</span>; } },
            ]} rows={filtered} onRow={(r: any) => setSelId(r.id)} />
            <div className="pager">
              <span className="muted xs">Showing {filtered.length} of {items.length} requests · click a row for the full approval trail</span>
            </div>
          </>
        )}
      </Card>

      {/* Approval trail of the selected request */}
      {!loading && !error && sel && (
        <Card style={{ marginTop: 16 }} title={`${sel.requestNo || ''} · ${sel.subject || typeLabel(sel)}`}
          sub={`${typeLabel(sel)} · Level ${Math.min(sel.currentLevel, sel.totalLevels || 1)} of ${sel.totalLevels || 1} · requested by ${sel.requesterName || (sel.requestType === 'employee_activation' ? 'Onboarding' : '—')} on ${fmtDateTime(sel.createdAt)}`}
          actions={<div style={{ display: 'flex', gap: 6 }}>{(() => { const st = HIST_STATUS[sel.status] || [sel.status, 'gray']; return <Badge tone={st[1]}>{st[0]}</Badge>; })()}</div>}>
          <SectionTrail sel={sel} />
        </Card>
      )}
    </div>
  );
}

/* Per-level trail: approver, status, decision date, decider, comments, via-proxy. */
function SectionTrail({ sel }: { sel: any }) {
  const steps: any[] = sel.steps || [];
  return (
    <div>
      {steps.length === 0 ? (
        <div className="muted xs" style={{ padding: 20, textAlign: 'center' }}>No approval levels recorded for this request.</div>
      ) : steps.map((s) => {
        const st = STEP_STATUS[s.status] || [s.status, '#94a3b8'];
        const isCurrent = s.levelNo === sel.currentLevel && sel.status === 'in_progress';
        return (
          <div key={s.levelNo} style={{ display: 'flex', gap: 12, padding: '12px 0', borderBottom: '1px solid #f1f5f9', alignItems: 'flex-start', background: isCurrent ? '#f0fdf4' : undefined, borderRadius: isCurrent ? 8 : undefined, paddingLeft: isCurrent ? 8 : undefined, paddingRight: isCurrent ? 8 : undefined }}>
            <span style={{ background: st[1], color: '#fff', borderRadius: 6, padding: '2px 8px', fontSize: 11, fontWeight: 700, flex: 'none', marginTop: 2 }}>L{s.levelNo}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{s.approverLabel || 'Approver'}</span>
                <Badge tone={s.status === 'pending' ? 'green' : s.status === 'approved' ? 'green' : s.status === 'rejected' ? 'red' : s.status === 'skipped' ? 'amber' : 'gray'}>{st[0]}</Badge>
                {s.viaProxy && <Badge tone="amber">via proxy</Badge>}
                {isCurrent && <Badge tone="amber">current level</Badge>}
              </div>
              <div className="muted xs" style={{ marginTop: 2 }}>
                {s.decidedAt ? `Decided ${fmtDateTime(s.decidedAt)}` : (s.pendingSince ? `Pending since ${fmtDateTime(s.pendingSince)}` : 'No decision yet')}
                {s.decidedByName ? ` · by ${s.decidedByName}` : ''}
              </div>
              {/* BUG_524 — level moved to a proxy (timeout / approver on leave) */}
              {s.escalatedToProxyAt && (
                <div className="muted xs" style={{ marginTop: 4, color: '#92400e' }}>
                  Moved to proxy at {fmtDateTime(s.escalatedToProxyAt)}{s.escalationReason ? ` — ${s.escalationReason}` : ''}
                </div>
              )}
              {s.comments && <div className="muted xs" style={{ marginTop: 4, fontStyle: 'italic' }}>{s.comments}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
