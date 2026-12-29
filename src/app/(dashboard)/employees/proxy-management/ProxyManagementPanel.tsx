/* eslint-disable @typescript-eslint/no-explicit-any -- loosely-typed dashboard panel: API payloads and DOM events are consumed as any (mirrors the sibling employees pages) */
'use client';

/* Proxy Management panel (BUG_524, HRMS_BUG_267-278) — approval proxy
 * delegations. Used by /employees/proxy-management and embedded as the
 * "Proxy Management" tab of Leave > Approval Workflows (HRMS_BUG_277).
 *
 * Saves through /api/employees/proxies — the ApprovalProxy rows the approval
 * engine reads — which mirrors every delegation into the leave store so the
 * leave workflow routes to the proxy too (HRMS_BUG_267). While a delegation
 * is active the proxy receives the principal's pending approvals in their
 * My Approvals "On behalf of others" list and decisions are recorded on
 * behalf of the approver.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Btn, Card, Field, Input, Textarea, Grid,
  Section, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../emp-styles.css';

const REQUEST_TYPES: [string, string][] = [
  ['transfer', 'Transfer'],
  ['update_profile', 'Profile Update'],
  ['probation_confirmation', 'Probation Confirmation'],
  ['termination', 'Termination'],
  ['resignation', 'Resignation'],
  ['employee_activation', 'Employee Activation'],
  ['promotion', 'Promotion'],
];
const TYPE_LABEL: Record<string, string> = Object.fromEntries(REQUEST_TYPES);

/** HRMS_BUG_271 — "Activate when" options (persisted as activationCondition). */
const ACTIVATION_OPTIONS: { value: string; label: string }[] = [
  { value: 'on_leave', label: 'When approver is on leave' },
  { value: 'always', label: 'Always during this period' },
  { value: 'sla_timeout', label: 'After SLA of N hours' },
];

/** HRMS_BUG_275 — permission chips (short labels; full text in the tooltip). */
const PERMISSION_META: { key: string; short: string; label: string }[] = [
  { key: 'canApprove', short: 'Approve', label: 'Approve' },
  { key: 'canReject', short: 'Reject', label: 'Reject (with reason)' },
  { key: 'canReturnForClarification', short: 'Send back', label: 'Send back for clarification' },
  { key: 'canModifyDates', short: 'Modify dates', label: 'Modify dates / duration' },
  { key: 'canChangeLeaveType', short: 'Change type', label: 'Change leave type' },
  { key: 'canPartiallyApprove', short: 'Partial approve', label: 'Partially approve' },
  { key: 'canCancelApproved', short: 'Cancel approved', label: 'Cancel approved leave' },
  { key: 'canRedelegate', short: 'Re-delegate', label: 'Re-delegate to another person' },
];

interface ProxyRow {
  id: string;
  principalUserId: string;
  principalName: string | null;
  principalEmail: string | null;
  principalEmployeeId: string | null;
  principalEmployeeCode: string;
  proxyUserId: string;
  proxyName: string | null;
  proxyEmail: string | null;
  proxyEmployeeId: string | null;
  proxyEmployeeCode: string;
  fromDate: string | null;
  toDate: string | null;
  requestTypes: string[];
  activationCondition: string;
  activationLabel: string;
  slaHours: number;
  maxLeaveDays: number;
  leaveTypeIds: string[];
  permissions: Record<string, boolean>;
  reason: string;
  active: boolean;
  status: 'active' | 'scheduled' | 'expired' | 'disabled';
}

interface UserOption { id: string; name: string; email: string; role: string; employeeId: string; employeeCode: string; }
interface LeaveTypeOption { id: string; name: string; code: string; }

/** HRMS_BUG_269 — a pending leave request waiting on an approver. */
interface AwaitingRow {
  id: string;
  requestNo: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  leaveTypeId: string;
  leaveTypeName: string;
  days: number;
  currentApproverId: string | null;
  approverName: string | null;
  hoursWaiting: number;
  /** SLA that applied to this request (hours) — overdue = hoursWaiting >= slaHours. */
  slaHours: number;
  overdue: boolean;
  proxyUserId: string | null;
  proxyName: string | null;
}

interface PanelProps {
  /** Hide the page header + "How it works" note (embedded in a tab). */
  embedded?: boolean;
  /** Called with { active, overdue } whenever the summary changes (tab badge). */
  onCounts?: (c: { active: number; overdue: number }) => void;
}

/** Controlled toggle (emp-ui Toggle keeps its own state; delegations must be
    controlled so the Enabled state reaches the POST body and the list). */
function OptToggle({ on, onChange, label, sub, small, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; sub?: string; small?: boolean; disabled?: boolean }) {
  return (
    <div className="tgl-row" style={{ ...(small ? { padding: '6px 0' } : {}), ...(disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {}) }}
      onClick={() => { if (!disabled) onChange(!on); }} role="switch" aria-checked={on} aria-label={label} tabIndex={disabled ? -1 : 0}
      onKeyDown={(e: any) => { if (!disabled && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onChange(!on); } }}>
      <div><div className="tgl-l">{label}</div>{sub && <div className="tgl-s">{sub}</div>}</div>
      <span className={`tgl ${on ? 'on' : ''}`}><i /></span>
    </div>
  );
}

/** HRMS_BUG_274 — "28 Nov - 05 Dec"; the year is shown only when it differs. */
export function formatRange(from: string | null | undefined, to: string | null | undefined): string {
  const parse = (v: string | null | undefined) => {
    if (!v) return null;
    const d = new Date(v.length <= 10 ? `${v}T00:00:00` : v);
    return isNaN(d.getTime()) ? null : d;
  };
  const f = parse(from);
  const t = parse(to);
  const fmt = (d: Date, withYear: boolean) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', ...(withYear ? { year: 'numeric' } : {}) });
  if (f && t) {
    const sameYear = f.getFullYear() === t.getFullYear();
    return `${fmt(f, !sameYear)} - ${fmt(t, true)}`;
  }
  if (f) return `From ${fmt(f, true)}`;
  if (t) return `Until ${fmt(t, true)}`;
  return 'No date bounds';
}


export default function ProxyManagementPanel({ embedded, onCounts }: PanelProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [proxies, setProxies] = useState<ProxyRow[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [leaveTypes, setLeaveTypes] = useState<LeaveTypeOption[]>([]);
  const [awaiting, setAwaiting] = useState<AwaitingRow[]>([]);
  const [filter, setFilter] = useState<'all' | 'active' | 'scheduled' | 'expired' | 'disabled'>('all');

  // Form state
  const [editId, setEditId] = useState<string | null>(null);
  const [principalUserId, setPrincipalUserId] = useState('');
  const [proxyUserId, setProxyUserId] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [leaveTypeIds, setLeaveTypeIds] = useState<string[]>([]);
  const [activationCondition, setActivationCondition] = useState('on_leave');
  const [slaHours, setSlaHours] = useState(24);
  const [maxLeaveDays, setMaxLeaveDays] = useState(0);
  const [permissions, setPermissions] = useState<Record<string, boolean>>({
    canApprove: true, canReject: true, canReturnForClarification: true, canModifyDates: false, canChangeLeaveType: false,
    canPartiallyApprove: false, canCancelApproved: false, canRedelegate: false,
  });
  const [reason, setReason] = useState('');
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);
  // HRMS_BUG_270 — proxy chosen per awaiting entry
  const [routeChoice, setRouteChoice] = useState<Record<string, string>>({});
  const [routing, setRouting] = useState<string | null>(null);

  const applyData = useCallback((d: any) => {
    setProxies(d.proxies || []);
    setUsers(d.users || []);
    setLeaveTypes(d.leaveTypes || []);
    setAwaiting(d.awaiting || []);
    onCounts?.({ active: d.counts?.active ?? 0, overdue: d.counts?.overdue ?? 0 });
  }, [onCounts]);

  const fetchData = useCallback(async () => {
    const res = await fetch(apiUrl('/api/employees/proxies'), { headers: getAuthHeaders() });
    const d = await res.json().catch(() => ({} as any));
    if (!res.ok) { toast(d.error || 'Failed to load proxy delegations', 'red'); }
    return d;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try { applyData(await fetchData()); }
    catch (e: any) { toast('Failed: ' + (e.message || ''), 'red'); }
    setLoading(false);
  }, [applyData, fetchData]);

  // Initial mount — the state updates run in the async continuation.
  useEffect(() => {
    let cancelled = false;
    fetchData()
      .then((d) => { if (!cancelled) applyData(d); })
      .catch((e: any) => { toast('Failed: ' + (e.message || ''), 'red'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [fetchData, applyData]);

  const resetForm = () => {
    setEditId(null);
    setPrincipalUserId(''); setProxyUserId(''); setFromDate(''); setToDate('');
    setTypes([]); setLeaveTypeIds([]); setActivationCondition('on_leave'); setSlaHours(24); setMaxLeaveDays(0);
    setPermissions({ canApprove: true, canReject: true, canReturnForClarification: true, canModifyDates: false, canChangeLeaveType: false, canPartiallyApprove: false, canCancelApproved: false, canRedelegate: false });
    setReason(''); setActive(true);
  };

  const startEdit = (p: ProxyRow) => {
    setEditId(p.id);
    setPrincipalUserId(p.principalUserId); setProxyUserId(p.proxyUserId);
    setFromDate(p.fromDate ? p.fromDate.slice(0, 10) : ''); setToDate(p.toDate ? p.toDate.slice(0, 10) : '');
    setTypes(p.requestTypes || []); setLeaveTypeIds(p.leaveTypeIds || []);
    setActivationCondition(p.activationCondition || 'on_leave'); setSlaHours(p.slaHours || 24); setMaxLeaveDays(p.maxLeaveDays || 0);
    setPermissions({ canApprove: true, canReject: true, canReturnForClarification: true, canModifyDates: false, canChangeLeaveType: false, canPartiallyApprove: false, canCancelApproved: false, canRedelegate: false, ...(p.permissions || {}) });
    setReason(p.reason || ''); setActive(p.active);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const userLabel = (u: UserOption) => {
    const role = u.role ? ` · ${u.role.replace(/_/g, ' ')}` : '';
    const code = u.employeeCode ? ` · ${u.employeeCode}` : '';
    return `${u.name || u.email}${code}${role}`;
  };

  const save = async () => {
    if (!principalUserId || !proxyUserId) { toast('Select both the approver and the proxy', 'red'); return; }
    if (principalUserId === proxyUserId) { toast('Approver and proxy must be different users', 'red'); return; }
    if (fromDate && toDate && new Date(toDate) < new Date(fromDate)) { toast('The "to" date must be on or after the "from" date', 'red'); return; }
    if (activationCondition === 'sla_timeout' && (!(slaHours > 0))) { toast('Enter the SLA hours after which the proxy steps in', 'red'); return; }
    setSaving(true);
    try {
      const res = await fetch(apiUrl('/api/employees/proxies'), {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({
          ...(editId ? { id: editId } : {}),
          principalUserId, proxyUserId, fromDate: fromDate || null, toDate: toDate || null,
          requestTypes: types, leaveTypeIds, activationCondition, slaHours, maxLeaveDays, permissions, reason, active,
        }),
      });
      const d = await res.json().catch(() => ({} as any));
      if (d.error) toast(d.error, 'red');
      else if (!res.ok) toast(`Failed to save the delegation (HTTP ${res.status})`, 'red');
      else { toast(d.message || 'Proxy delegation saved'); resetForm(); load(); }
    } catch (e: any) { toast('Failed: ' + (e.message || ''), 'red'); }
    setSaving(false);
  };

  // HRMS_BUG_276 — retire / re-enable through the Enabled toggle; history is kept.
  const toggleActive = async (p: ProxyRow) => {
    try {
      const res = await fetch(apiUrl('/api/employees/proxies'), {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ id: p.id, active: !p.active }),
      });
      const d = await res.json().catch(() => ({} as any));
      if (!res.ok || d.error) { toast(d.error || 'Failed to update the delegation', 'red'); return; }
      toast(p.active ? 'Delegation disabled — kept in the list, no longer routes approvals' : 'Delegation enabled');
      setProxies(prev => prev.map(x => x.id === p.id ? { ...x, active: !p.active } : x));
    } catch (e: any) { toast('Failed: ' + (e.message || ''), 'red'); }
  };

  // HRMS_BUG_270 — route a stuck request to the chosen proxy
  const route = async (a: AwaitingRow) => {
    const proxyId = routeChoice[a.id];
    if (!proxyId) { toast('Choose a proxy first', 'red'); return; }
    setRouting(a.id);
    try {
      const res = await fetch(apiUrl('/api/employees/proxies'), {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'route', leaveRequestId: a.id, proxyUserId: proxyId }),
      });
      const d = await res.json().catch(() => ({} as any));
      if (!res.ok || d.error) { toast(d.error || 'Failed to route the request', 'red'); return; }
      toast(d.message || 'Request routed to the proxy — they have been notified');
      setAwaiting(Array.isArray(d.awaiting) ? d.awaiting : awaiting.filter(x => x.id !== a.id));
      setRouteChoice(prev => { const n = { ...prev }; delete n[a.id]; return n; });
      load();
    } catch (e: any) { toast('Failed: ' + (e.message || ''), 'red'); }
    setRouting(null);
  };

  const filtered = useMemo(() => proxies.filter(p => filter === 'all' || p.status === filter), [proxies, filter]);
  // HRMS_BUG_269/270 — the panel lists requests waiting longer than the SLA; a
  // request routed to a proxy restarts its waiting time and leaves the panel.
  const overdueRows = awaiting.filter(a => a.overdue);
  const overdueCount = overdueRows.length;

  const form = (
    <Card title={editId ? 'Edit Proxy Delegation' : 'New Proxy Delegation'} sub="The proxy steps in for the approver's pending approvals"
      actions={editId ? <Btn small onClick={() => resetForm()}>Cancel edit</Btn> : undefined}>
      <Grid cols={2}>
        <Field label="Approver (principal)" req>
          <div className="sel">
            <select className="inp" value={principalUserId} onChange={(e: any) => setPrincipalUserId(e.target.value)} aria-label="Approver principal">
              <option value="">— Select approver —</option>
              {users.map(u => <option key={u.id} value={u.id}>{userLabel(u)}</option>)}
            </select>
            <Icon name="down" size={14} />
          </div>
        </Field>
        <Field label="Proxy (acts on their behalf)" req>
          <div className="sel">
            <select className="inp" value={proxyUserId} onChange={(e: any) => setProxyUserId(e.target.value)} aria-label="Proxy user">
              <option value="">— Select proxy —</option>
              {users.filter(u => u.id !== principalUserId).map(u => <option key={u.id} value={u.id}>{userLabel(u)}</option>)}
            </select>
            <Icon name="down" size={14} />
          </div>
        </Field>
        <Field label="From date" hint="Optional — active from this day">
          <Input type="date" value={fromDate} onChange={(e: any) => setFromDate(e.target.value)} />
        </Field>
        <Field label="To date" hint="Optional — active until this day">
          <Input type="date" value={toDate} min={fromDate || undefined} onChange={(e: any) => setToDate(e.target.value)} />
        </Field>
      </Grid>

      {/* HRMS_BUG_271 — Activate when */}
      <div className="fgrid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, marginTop: 14 }}>
        <Field label="Activate when" hint="When the proxy steps in for the approver">
          <div className="sel">
            <select className="inp" value={activationCondition} onChange={(e: any) => setActivationCondition(e.target.value)} aria-label="Activate when">
              {ACTIVATION_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <Icon name="down" size={14} />
          </div>
        </Field>
        {activationCondition === 'sla_timeout' && (
          <Field label="SLA hours" hint="Proxy steps in after the approver waits this long">
            <Input type="number" min={1} value={slaHours} onChange={(e: any) => setSlaHours(Math.max(1, parseInt(e.target.value, 10) || 1))} />
          </Field>
        )}
        <Field label="Max leave days the proxy may approve" hint="0 = no limit">
          <Input type="number" min={0} value={maxLeaveDays} onChange={(e: any) => setMaxLeaveDays(Math.max(0, parseInt(e.target.value, 10) || 0))} />
        </Field>
      </div>

      <Field label="Leave types in scope" hint="No selection = all leave types">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
          <span className={`chip ${leaveTypeIds.length === 0 ? 'on' : ''}`} role="button" aria-pressed={leaveTypeIds.length === 0} tabIndex={0}
            onClick={() => setLeaveTypeIds([])} onKeyDown={(e: any) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setLeaveTypeIds([]); } }}>All types</span>
          {leaveTypes.map(l => {
            const on = leaveTypeIds.includes(l.id);
            return (
              <span key={l.id} className={`chip ${on ? 'on' : ''}`} role="button" aria-pressed={on} tabIndex={0}
                onClick={() => setLeaveTypeIds(prev => on ? prev.filter(t => t !== l.id) : [...prev, l.id])}
                onKeyDown={(e: any) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setLeaveTypeIds(prev => on ? prev.filter((t: string) => t !== l.id) : [...prev, l.id]); } }}>
                {l.code || l.name}
              </span>
            );
          })}
        </div>
      </Field>

      <Field label="Employee request types" hint="No selection = all request types (transfer, profile update, …)">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
          {REQUEST_TYPES.map(([k, label]) => {
            const on = types.includes(k);
            return (
              <span key={k} className={`chip ${on ? 'on' : ''}`} role="button" aria-pressed={on} tabIndex={0}
                onClick={() => setTypes(prev => on ? prev.filter(t => t !== k) : [...prev, k])}
                onKeyDown={(e: any) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setTypes(prev => on ? prev.filter((t: string) => t !== k) : [...prev, k]); } }}>
                {label}
              </span>
            );
          })}
        </div>
      </Field>

      {/* HRMS_BUG_275 — permissions */}
      <Section title="Proxy permissions" sub="What the proxy may do with the approver's requests">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
          {PERMISSION_META.map(p => (
            <label key={p.key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
              <input type="checkbox" checked={permissions[p.key] === true} onChange={(e: any) => setPermissions(prev => ({ ...prev, [p.key]: e.target.checked }))} />
              {p.label}
            </label>
          ))}
        </div>
      </Section>

      <Field label="Reason" hint="Optional — shown in the delegation list (e.g. annual leave, business trip)">
        <Textarea rows={2} value={reason} onChange={(e: any) => setReason(e.target.value)} placeholder="Why is this delegation needed?" />
      </Field>

      <Section title="Status">
        <OptToggle on={active} onChange={setActive} label="Enabled" sub="Disabled delegations are kept in the list but never route approvals" />
      </Section>

      <div className="ffoot">
        <span className="muted xs">Approver and proxy must be different users</span>
        <div className="row g8">
          <Btn onClick={resetForm}>Clear</Btn>
          <Btn variant="primary" icon="check" disabled={saving} onClick={save}>{saving ? 'Saving...' : editId ? 'Save Changes' : 'Save Delegation'}</Btn>
        </div>
      </div>
    </Card>
  );

  const statusBadge = (s: string) => s === 'active' ? <Badge tone="green">Active</Badge> : s === 'scheduled' ? <Badge tone="blue">Scheduled</Badge> : s === 'expired' ? <Badge tone="amber">Expired</Badge> : <Badge tone="gray">Disabled</Badge>;

  const delegations = (
    <Card title="Delegations" sub={`${proxies.length} delegation${proxies.length !== 1 ? 's' : ''} configured`}
      actions={<>
        <div className="sel">
          <select className="inp" value={filter} onChange={(e: any) => setFilter(e.target.value)} aria-label="Filter delegations by status">
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="scheduled">Scheduled</option>
            <option value="expired">Expired</option>
            <option value="disabled">Disabled</option>
          </select>
          <Icon name="down" size={14} />
        </div>
        {loading ? <span className="spin" style={{ display: 'inline-block' }} /> : <Btn small icon="refresh" onClick={load}>Refresh</Btn>}
      </>}>
      {loading && proxies.length === 0 ? (
        <div style={{ padding: 40, textAlign: 'center' }} className="muted">
          <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading delegations…
        </div>
      ) : filtered.length === 0 ? (
        <div style={{ padding: 40, textAlign: 'center' }}>
          <Icon name="users" size={26} style={{ opacity: 0.3, marginBottom: 8 }} />
          <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>No proxy delegations{filter !== 'all' ? ` with status "${filter}"` : ' yet'}</div>
          <div className="muted xs">Create one so an approver&apos;s pending approvals reach a colleague while they are away.</div>
        </div>
      ) : (
        <div className="tbl-wrap" style={{ maxHeight: 520, overflowY: 'auto' }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>Approver → Proxy</th>
                <th>Scope</th>
                <th>Date range</th>
                <th>Status</th>
                <th>Permissions</th>
                <th style={{ textAlign: 'center' }}>Enabled</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(p => {
                // HRMS_BUG_275 — chips for the granted permissions, "+n" with the full list in a tooltip
                const granted = PERMISSION_META.filter(m => p.permissions?.[m.key] === true);
                const shown = granted.slice(0, 2);
                const rest = granted.slice(2);
                return (
                  <tr key={p.id}>
                    {/* HRMS_BUG_273 — avatars + name + employee ID + reason */}
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <Avatar name={p.principalName || '?'} size={30} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 600 }}>{p.principalName || 'Unknown user'}</div>
                          <div className="muted xs" style={{ fontSize: 10.5 }}>{p.principalEmployeeCode || p.principalEmail || ''}</div>
                        </div>
                        <Icon name="right" size={13} style={{ color: '#94a3b8', flexShrink: 0 }} />
                        <Avatar name={p.proxyName || '?'} size={30} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 600, color: '#16a34a' }}>{p.proxyName || 'Unknown user'}</div>
                          <div className="muted xs" style={{ fontSize: 10.5 }}>{p.proxyEmployeeCode || p.proxyEmail || ''}</div>
                        </div>
                      </div>
                      {p.reason && <div className="muted xs" style={{ marginTop: 4 }}>{p.reason}</div>}
                    </td>
                    {/* HRMS_BUG_272 — "All types - up to 5 days - when on leave" */}
                    <td style={{ fontSize: 11.5 }}>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 4 }}>
                        {(p.leaveTypeIds.length ? p.leaveTypeIds : []).map(id => <Badge key={id} tone="gray">{leaveTypes.find(l => l.id === id)?.code || leaveTypes.find(l => l.id === id)?.name || id}</Badge>)}
                        {p.leaveTypeIds.length === 0 && <Badge tone="blue">All types</Badge>}
                      </div>
                      <div className="muted xs">{p.maxLeaveDays > 0 ? `up to ${p.maxLeaveDays} day${p.maxLeaveDays === 1 ? '' : 's'}` : 'no day limit'} · {p.activationCondition === 'sla_timeout' ? `after ${p.slaHours}h SLA` : p.activationLabel}</div>
                      <div className="muted xs" style={{ fontSize: 10, marginTop: 2 }}>{p.requestTypes.length ? `Employee requests: ${p.requestTypes.map(t => TYPE_LABEL[t] || t).join(', ')}` : 'Employee requests: all types'}</div>
                    </td>
                    {/* HRMS_BUG_274 — DD MMM range */}
                    <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{formatRange(p.fromDate, p.toDate)}</td>
                    <td>{statusBadge(p.status)}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', maxWidth: 170 }} title={granted.length ? granted.map(g => g.label).join(', ') : 'No permissions granted'}>
                        {shown.map(g => <Badge key={g.key} tone="green">{g.short}</Badge>)}
                        {rest.length > 0 && <Badge tone="gray">+{rest.length}</Badge>}
                        {granted.length === 0 && <span className="muted xs">—</span>}
                      </div>
                    </td>
                    {/* HRMS_BUG_276 — Enabled toggle instead of Delete */}
                    <td style={{ textAlign: 'center' }}>
                      <span role="switch" aria-checked={p.active} aria-label={p.active ? 'Disable delegation' : 'Enable delegation'} tabIndex={0}
                        onClick={() => toggleActive(p)} onKeyDown={(e: any) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleActive(p); } }}
                        style={{ display: 'inline-flex', height: 20, width: 34, borderRadius: 20, background: p.active ? '#16a34a' : '#d5ddda', position: 'relative', cursor: 'pointer', transition: 'background .15s' }}>
                        <i style={{ position: 'absolute', top: 2, left: p.active ? 16 : 2, width: 16, height: 16, borderRadius: '50%', background: '#fff', boxShadow: '0 1px 2px #0003', transition: 'left .15s' }} />
                      </span>
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <Btn small icon="edit" onClick={() => startEdit(p)} aria-label={`Edit delegation ${p.principalName || ''} to ${p.proxyName || ''}`}>Edit</Btn>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );

  // HRMS_BUG_269/270/278 — Awaiting action panel
  const awaitingPanel = (
    <Card title="Awaiting action" sub="Requests stuck with an approver past the SLA"
      actions={<Badge tone={overdueCount ? 'red' : 'green'}>{overdueCount} overdue</Badge>}>
      <p className="muted sm" style={{ marginTop: -6 }}>Requests stuck with an approver past SLA. Route them to the configured proxy, or pick another one.</p>
      {overdueRows.length === 0 ? (
        <div style={{ padding: 28, textAlign: 'center' }} className="muted">
          <Icon name="check" size={24} style={{ color: '#16a34a', marginBottom: 6 }} />
          <div style={{ fontSize: 13, fontWeight: 600 }}>No requests awaiting action</div>
          <div className="xs">Every pending request is within its SLA.</div>
        </div>
      ) : (
        <div style={{ maxHeight: 560, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {overdueRows.map(a => {
            const choice = routeChoice[a.id] || '';
            return (
              <div key={a.id} style={{ border: `1px solid ${a.overdue ? '#fde68a' : '#e2e8f0'}`, background: a.overdue ? '#fffbeb' : '#fff', borderRadius: 10, padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <Avatar name={a.employeeName} size={26} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>{a.employeeName} <span className="muted xs">{a.employeeCode}</span></div>
                      <div className="muted xs" style={{ fontSize: 10.5 }}>Request ID: {a.requestNo}</div>
                    </div>
                  </div>
                  {a.overdue && <Badge tone="red">{Math.max(1, a.hoursWaiting - (a.slaHours || 24))}h overdue</Badge>}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                  <Badge tone="blue">{a.leaveTypeName}</Badge>
                  <span className="sm muted">{a.days} day{a.days === 1 ? '' : 's'}</span>
                  <span className="xs muted">waiting on <b>{a.approverName || 'approver'}</b></span>
                  <span className="xs" style={{ color: a.overdue ? '#b91c1c' : '#475569', fontWeight: 600 }}>{a.hoursWaiting}h waiting</span>
                </div>
                <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                  <div className="sel" style={{ flex: 1, minWidth: 0 }}>
                    <select className="inp" value={choice} onChange={(e: any) => setRouteChoice(prev => ({ ...prev, [a.id]: e.target.value }))} aria-label={`Choose proxy for ${a.employeeName}'s request`}>
                      <option value="">- Choose proxy -</option>
                      {users.filter(u => u.id !== a.currentApproverId).map(u => (
                        <option key={u.id} value={u.id}>{u.name}{u.id === a.proxyUserId ? ' (configured proxy)' : ''}{u.employeeCode ? ` · ${u.employeeCode}` : ''}</option>
                      ))}
                    </select>
                    <Icon name="down" size={14} />
                  </div>
                  <Btn variant="primary" icon="send" disabled={!choice || routing === a.id} onClick={() => route(a)} aria-label={`Route ${a.employeeName}'s request to the chosen proxy`}>{routing === a.id ? 'Routing…' : 'Route'}</Btn>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );

  return (
    <div className={embedded ? '' : 'content-in'}>
      {!embedded && (
        <>
          <div className="ph">
            <div>
              <h1><span className="ph-ic"><Icon name="users" size={20} /></span>Proxy Management</h1>
              <p>Delegate approval authority — a proxy decides on behalf of the assigned approver</p>
            </div>
            <div className="ph-act">
              <Btn icon="inbox" onClick={() => router.push('/employees/my-approvals')}>My Approvals</Btn>
              <Btn icon="refresh" onClick={load}>Refresh</Btn>
            </div>
          </div>
          <Card style={{ marginBottom: 16 }}>
            <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '10px 14px', fontSize: 12.5, color: '#166534', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              <Icon name="info" size={14} style={{ marginTop: 2 }} />
              <span>
                While a delegation is <b>enabled</b> and within its dates the proxy receives the approver&apos;s pending approvals according to <b>Activate when</b>:
                when the approver is on approved leave, always during the period, or after the SLA. Requests appear in the proxy&apos;s <b>My Approvals → On behalf of others</b>,
                the proxy is notified and every decision is recorded <b>on behalf of</b> the approver. Delegations apply to leave and to employee requests (transfer, profile update, …);
                for employee workflows keep <b>Allow delegation</b> switched on.
              </span>
            </div>
          </Card>
        </>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: 16, alignItems: 'start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          {delegations}
          {form}
        </div>
        <div style={{ position: 'sticky', top: 16, minWidth: 0 }}>{awaitingPanel}</div>
      </div>
    </div>
  );
}
