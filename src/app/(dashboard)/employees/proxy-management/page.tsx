/* eslint-disable @typescript-eslint/no-explicit-any -- loosely-typed dashboard page: API payloads and DOM events are consumed as any (mirrors the sibling employees pages) */
'use client';

/* Proxy Management (BUG_524) — approval proxy delegations for the employee
 * approval workflows. Saves through /api/employees/proxies (the ApprovalProxy
 * rows the approval engine reads via activeProxiesFor): while a delegation is
 * active the proxy user receives the principal's pending approvals in their
 * My Approvals inbox and can approve/reject on their behalf — decisions are
 * logged "via proxy".
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Badge, Btn, PageHeader, Card, Field, Input, Grid,
  Section, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import '../emp-styles.css';

const ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

const REQUEST_TYPES: [string, string][] = [
  ['transfer', 'Transfer'],
  ['update_profile', 'Profile Update'],
  ['probation_confirmation', 'Probation Confirmation'],
  ['termination', 'Termination'],
  ['resignation', 'Resignation'],
  ['employee_activation', 'Employee Activation'],
];

const TYPE_LABEL: Record<string, string> = Object.fromEntries(REQUEST_TYPES);

/** Controlled toggle (emp-ui Toggle keeps its own state; delegations must be
    controlled so the Active state reaches the POST body and the list). */
function OptToggle({ on, onChange, label, sub, small }: { on: boolean; onChange: (v: boolean) => void; label: string; sub?: string; small?: boolean }) {
  return (
    <div className="tgl-row" style={small ? { padding: '6px 0' } : undefined}
      onClick={() => onChange(!on)} role="switch" aria-checked={on} aria-label={label}>
      <div><div className="tgl-l">{label}</div>{sub && <div className="tgl-s">{sub}</div>}</div>
      <span className={`tgl ${on ? 'on' : ''}`}><i /></span>
    </div>
  );
}

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

interface ProxyRow {
  id: string;
  principalUserId: string;
  principalName: string | null;
  principalEmail: string | null;
  proxyUserId: string;
  proxyName: string | null;
  proxyEmail: string | null;
  fromDate: string | null;
  toDate: string | null;
  requestTypes: string[];
  active: boolean;
}

interface UserOption { id: string; name: string; email: string; role: string; }

export default function EmployeeProxyManagementPage() {
  const router = useRouter();
  const { user } = useAuthStore();
  const isAdmin = ADMIN_ROLES.includes(user?.role || '');

  const [loading, setLoading] = useState(true);
  const [proxies, setProxies] = useState<ProxyRow[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);

  // Form state
  const [principalUserId, setPrincipalUserId] = useState('');
  const [proxyUserId, setProxyUserId] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/employees/proxies'), { headers: getAuthHeaders() });
      const d = await res.json().catch(() => ({} as any));
      if (!res.ok) { toast(d.error || 'Failed to load proxy delegations', 'red'); }
      setProxies(d.proxies || []);
      setUsers(d.users || []);
    } catch (e: any) {
      toast('Failed: ' + (e.message || ''), 'red');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    // Initial mount — `loading` already starts true; both setStates below run
    // in the async continuation, never synchronously inside the effect.
    if (!isAdmin) return;
    fetch(apiUrl('/api/employees/proxies'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then((d) => {
        setProxies(d.proxies || []);
        setUsers(d.users || []);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [isAdmin]);

  const resetForm = () => {
    setPrincipalUserId(''); setProxyUserId(''); setFromDate(''); setToDate('');
    setTypes([]); setActive(true);
  };

  const userLabel = (u: UserOption) => {
    const role = u.role ? ` · ${u.role.replace(/_/g, ' ')}` : '';
    return `${u.name || u.email}${role}`;
  };

  const save = async () => {
    if (!principalUserId || !proxyUserId) { toast('Select both the approver (principal) and the proxy', 'red'); return; }
    if (principalUserId === proxyUserId) { toast('Principal and proxy must be different users', 'red'); return; }
    if (fromDate && toDate && new Date(toDate) < new Date(fromDate)) { toast('The "to" date must be on or after the "from" date', 'red'); return; }
    setSaving(true);
    try {
      const res = await fetch(apiUrl('/api/employees/proxies'), {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ principalUserId, proxyUserId, fromDate: fromDate || null, toDate: toDate || null, requestTypes: types, active }),
      });
      const d = await res.json().catch(() => ({} as any));
      if (d.error) toast(d.error, 'red');
      else if (!res.ok) toast(`Failed to save the delegation (HTTP ${res.status})`, 'red');
      else { toast(d.message || 'Proxy delegation saved'); resetForm(); load(); }
    } catch (e: any) { toast('Failed: ' + (e.message || ''), 'red'); }
    setSaving(false);
  };

  const toggleActive = async (p: ProxyRow) => {
    try {
      const res = await fetch(apiUrl('/api/employees/proxies'), {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ id: p.id, active: !p.active }),
      });
      const d = await res.json().catch(() => ({} as any));
      if (!res.ok || d.error) { toast(d.error || 'Failed to update the delegation', 'red'); return; }
      setProxies(prev => prev.map(x => x.id === p.id ? { ...x, active: !p.active } : x));
    } catch (e: any) { toast('Failed: ' + (e.message || ''), 'red'); }
  };

  const remove = async (p: ProxyRow) => {
    const who = `${p.principalName || 'approver'} → ${p.proxyName || 'proxy'}`;
    if (!confirm(`Delete the proxy delegation ${who}?`)) return;
    try {
      const res = await fetch(apiUrl(`/api/employees/proxies?id=${encodeURIComponent(p.id)}`), { method: 'DELETE', headers: getAuthHeaders() });
      const d = await res.json().catch(() => ({} as any));
      if (!res.ok || d.error) { toast(d.error || 'Failed to delete the delegation', 'red'); return; }
      toast('Proxy delegation deleted');
      setProxies(prev => prev.filter(x => x.id !== p.id));
    } catch (e: any) { toast('Failed: ' + (e.message || ''), 'red'); }
  };

  if (!isAdmin) {
    return (
      <div className="content-in">
        <Card>
          <div style={{ padding: 60, textAlign: 'center' }}>
            <Icon name="lock" size={28} style={{ color: '#dc2626', marginBottom: 8 }} />
            <h2 style={{ fontSize: 18, marginBottom: 4 }}>Proxy Management is available to HR / Admin roles only</h2>
            <p className="muted xs">Proxy delegations route an approver&apos;s pending approvals to a colleague while they are away.</p>
          </div>
        </Card>
      </div>
    );
  }

  const typeName = (t: string) => TYPE_LABEL[t] || t;

  return (
    <div className="content-in">
      <PageHeader icon="users" title="Proxy Management"
        sub="Delegate approval authority — a proxy decides on behalf of the assigned approver"
        actions={<>
          <Btn icon="inbox" onClick={() => router.push('/employees/my-approvals')}>My Approvals</Btn>
          <Btn icon="refresh" onClick={load}>Refresh</Btn>
        </>} />

      {/* How it works */}
      <Card style={{ marginBottom: 16 }}>
        <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '10px 14px', fontSize: 12.5, color: '#166534', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <Icon name="info" size={14} style={{ marginTop: 2 }} />
          <span>
            <b>When an approver is on approved leave or does not act within the workflow&apos;s proxy timeout</b> (Approval
            Workflow &gt; Options) their pending level <b>moves to the proxy</b>: it appears in the proxy&apos;s <b>My Approvals</b>, the
            hand-over is written to the audit log and the proxy is notified. Every proxy decision is recorded with a
            <b> &quot;via proxy&quot;</b> badge. Leave the request-type selection empty to cover all request types; date bounds are optional.
            Delegations apply only to workflows with <b>Allow delegation</b> switched on.
          </span>
        </div>
      </Card>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 16, alignItems: 'start' }}>
        {/* New delegation */}
        <Card title="New Proxy Delegation" sub="The proxy steps in for the principal's pending approvals">
          <Grid cols={2}>
            <Field label="Approver (principal)" req>
              <div className="sel">
                <select className="inp" value={principalUserId} onChange={(e: any) => setPrincipalUserId(e.target.value)} aria-label="Approver principal">
                  <option value="">— Select user —</option>
                  {users.map(u => <option key={u.id} value={u.id}>{userLabel(u)}</option>)}
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            <Field label="Proxy (acts on their behalf)" req>
              <div className="sel">
                <select className="inp" value={proxyUserId} onChange={(e: any) => setProxyUserId(e.target.value)} aria-label="Proxy user">
                  <option value="">— Select user —</option>
                  {users.filter(u => u.id !== principalUserId).map(u => <option key={u.id} value={u.id}>{userLabel(u)}</option>)}
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            <Field label="From date" hint="Optional — active from this day">
              <Input type="date" value={fromDate} onChange={(e: any) => setFromDate(e.target.value)} />
            </Field>
            <Field label="To date" hint="Optional — active until this day">
              <Input type="date" value={toDate} onChange={(e: any) => setToDate(e.target.value)} />
            </Field>
          </Grid>

          <Field label="Request types" hint="No selection = all request types">
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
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

          <Section title="Status">
            <OptToggle on={active} onChange={setActive} label="Active" sub="Inactive delegations are kept but never route approvals" />
          </Section>

          <div className="ffoot">
            <span className="muted xs">Principal and proxy must be different users</span>
            <div className="row g8">
              <Btn onClick={resetForm}>Clear</Btn>
              <Btn variant="primary" icon="check" disabled={saving} onClick={save}>{saving ? 'Saving...' : 'Save Delegation'}</Btn>
            </div>
          </div>
        </Card>

        {/* Existing delegations */}
        <Card title="Existing Delegations" sub={`${proxies.length} delegation${proxies.length !== 1 ? 's' : ''} configured`} actions={loading ? <span className="spin" style={{ display: 'inline-block' }} /> : undefined}>
          {loading ? (
            <div style={{ padding: 40, textAlign: 'center' }} className="muted">
              <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading delegations…
            </div>
          ) : proxies.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center' }}>
              <Icon name="users" size={26} style={{ opacity: 0.3, marginBottom: 8 }} />
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>No proxy delegations yet</div>
              <div className="muted xs">Create one so an approver&apos;s pending approvals reach a colleague while they are away.</div>
            </div>
          ) : (
            <div style={{ maxHeight: 520, overflowY: 'auto' }}>
              {proxies.map(p => (
                <div key={p.id} style={{ border: '1px solid #e2e8f0', borderRadius: 10, marginBottom: 10, padding: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <b style={{ fontSize: 13 }}>{p.principalName || 'Unknown user'}</b>
                      <Icon name="right" size={13} style={{ color: '#94a3b8' }} />
                      <b style={{ fontSize: 13, color: '#16a34a' }}>{p.proxyName || 'Unknown user'}</b>
                      {p.active ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}
                    </div>
                    <div className="row g8">
                      <Btn small onClick={() => toggleActive(p)}>{p.active ? 'Deactivate' : 'Activate'}</Btn>
                      <Btn small variant="ghost" icon="trash" onClick={() => remove(p)} aria-label="Delete delegation" />
                    </div>
                  </div>
                  <div className="muted xs" style={{ marginTop: 6 }}>
                    {p.principalEmail ? `${p.principalEmail} → ${p.proxyEmail || ''}` : ''} · {p.fromDate ? `${fmtDate(p.fromDate)} → ${fmtDate(p.toDate)}` : 'No date bounds'}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                    {p.requestTypes.length === 0
                      ? <Badge tone="blue">All request types</Badge>
                      : p.requestTypes.map(t => <Badge key={t} tone="gray">{typeName(t)}</Badge>)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
