'use client';
/**
 * New Joiners & Invites — REAL invite flow (bug sheet HRMS_BUG_400/401/402).
 *
 * Previous version simulated account creation with setTimeout. This version:
 *   • lists upcoming/recent joiners from /api/employees with their REAL
 *     employee ID (auto-generated from the Employee Settings series), photo,
 *     credentials status and lifecycle stage;
 *   • "Send Invites" calls POST /api/employees/invite (creates the login
 *     account with a policy-compliant password and emails the login details
 *     per the Access & Invitation settings — Send-now behaviour);
 *   • "Resend" re-invites an already-invited joiner (new password is issued);
 *   • invitation status badges: Not invited / Invited (sent) / Accepted
 *     (credentials active) / Activated (ESS access enabled), driven by the
 *     credentialsStatus + lifecycleStatus fields returned by the API.
 */
import { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Modal, Stat, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../emp-styles.css';

function fmtDate(d: string | Date | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

type InviteState = 'not_invited' | 'invited' | 'failed' | 'active';

/** Employee row as returned by /api/employees (only the keys this page reads). */
type EmployeeRow = {
  id: string; employeeId?: string; name?: string; firstName?: string; lastName?: string; avatar?: string | null;
  department?: { name: string } | string; designation?: { title: string } | string; branch?: { name: string } | string;
  dateOfJoining?: string | null; personalEmail?: string | null; email?: string | null;
  credentialsStatus?: string | null; credentialsInvitedAt?: string | null; lifecycleStatus?: string | null;
};

/** BUG_483 — latest EmployeeInvitation delivery info per employee (GET /api/employees/invitations). */
type DeliveryInfo = {
  status?: string | null;
  deliveryStatus?: string | null;
  deliveryError?: string | null;
  inviteCount?: number;
};

function inviteStateOf(e: EmployeeRow): InviteState {
  const cs = String(e.credentialsStatus || 'not_invited');
  if (cs === 'active' || cs === 'inactive') return 'active';
  if (cs === 'invite_failed') return 'failed';
  if (cs === 'invited') return 'invited';
  return 'not_invited';
}

function inviteBadge(s: InviteState, e: EmployeeRow) {
  if (e.lifecycleStatus === 'active' && s === 'active') return <Badge tone="green">Activated</Badge>;
  if (s === 'active') return <Badge tone="green">Accepted</Badge>;
  // BUG_483 — an honest failure state: the email did NOT go out, so the
  // joiner must not read as "Sent". Red badge + the delivery error below.
  if (s === 'failed') return <Badge tone="red">Invite failed</Badge>;
  if (s === 'invited') return <Badge tone="blue">Sent</Badge>;
  return <Badge tone="gray">Not invited</Badge>;
}

/** The list API returns relations as objects; a few callers pass plain names. */
const relName = (v: { name: string } | { title: string } | string | undefined): string =>
  (typeof v === 'object' && v ? ('name' in v ? v.name : v.title) : v) || '—';

export default function JoinersPage() {
  const [emps, setEmps] = useState<EmployeeRow[]>([]);
  const [deliveryMap, setDeliveryMap] = useState<Record<string, DeliveryInfo>>({});
  const [loading, setLoading] = useState(true);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [refreshKey, setRefreshKey] = useState(0);
  const [fetchedAt, setFetchedAt] = useState(0);
  const [window, setWindow] = useState<'upcoming' | 'recent' | 'all'>('upcoming');

  // Re-fetch the list. `loading` flips here (an event handler), not
  // synchronously inside the effect body — the initial state is already true.
  const refresh = useCallback(() => { setLoading(true); setRefreshKey(k => k + 1); }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/api/employees?limit=100&sort=dateOfJoining:desc'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        if (cancelled) return;
        const list = d.employees || d.data || d.items || [];
        setEmps(list);
        // Reference time for the Upcoming / Last-30-days windows.
        setFetchedAt(Date.now());
      })
      .catch(() => { if (!cancelled) setEmps([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    // BUG_483 — fetch the latest invitation delivery per employee so a failed
    // send can surface its deliveryError next to the red badge (best-effort:
    // the employees list above remains the primary payload).
    fetch(apiUrl('/api/employees/invitations'), { headers: getAuthHeaders() })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled && d && d.byEmployee) setDeliveryMap(d.byEmployee as Record<string, DeliveryInfo>); })
      .catch(() => { /* best-effort only */ });
    return () => { cancelled = true; };
  }, [refreshKey]);

  const joiners = useMemo(() => {
    const now = fetchedAt || 0;
    const mapped = emps.map((e) => {
      const name = e.name || `${e.firstName || ''} ${e.lastName || ''}`.trim() || '—';
      const dojMs = e.dateOfJoining ? new Date(e.dateOfJoining).getTime() : NaN;
      return {
        id: e.id,
        empCode: e.employeeId || '—',
        name,
        photo: e.avatar || null,
        dept: relName(e.department),
        desig: relName(e.designation),
        dojMs,
        doj: fmtDate(e.dateOfJoining),
        branch: relName(e.branch),
        personal: e.personalEmail || e.email || '—',
        official: e.email || '—',
        state: inviteStateOf(e),
        lifecycle: e.lifecycleStatus || 'pending_joining',
        invitedAt: e.credentialsInvitedAt ? fmtDate(e.credentialsInvitedAt) : null,
        // BUG_483 — honest delivery info for failed invites.
        deliveryStatus: deliveryMap[e.id]?.deliveryStatus || null,
        deliveryError: deliveryMap[e.id]?.deliveryError || null,
      };
    });
    const withDoj = mapped.filter(j => !isNaN(j.dojMs));
    if (window === 'upcoming') {
      const list = withDoj.filter(j => j.dojMs >= now - 7 * 86400000);
      return list.length > 0 ? list : withDoj.slice(0, 8);
    }
    if (window === 'recent') {
      const list = withDoj.filter(j => j.dojMs >= now - 30 * 86400000);
      return list.length > 0 ? list : withDoj.slice(0, 8);
    }
    return withDoj.length > 0 ? withDoj : mapped.slice(0, 8);
  }, [emps, window, fetchedAt, deliveryMap]);

  const stats = useMemo(() => ({
    total: joiners.length,
    invited: joiners.filter(j => j.state === 'invited').length,
    failed: joiners.filter(j => j.state === 'failed').length,
    accepted: joiners.filter(j => j.state === 'active').length,
    pending: joiners.filter(j => j.state === 'not_invited').length,
  }), [joiners]);

  const allSel = sel.size > 0 && joiners.every(j => sel.has(j.id));
  const toggle = (id: string) => setSel(s => {
    const n = new Set(s);
    if (n.has(id)) { n.delete(id); } else { n.add(id); }
    return n;
  });

  const sendInvites = useCallback(async (ids: string[]) => {
    if (!ids.length) return;
    setBusyIds(new Set(ids));
    try {
      const res = await fetch(apiUrl('/api/employees/invite'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ employeeIds: ids, mode: 'selected' }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(`Failed: ${d.error || res.statusText}`, 'red');
        return;
      }
      const sum = d.summary || {};
      if (d.adminWarning) toast(d.adminWarning, 'red');
      if (sum.succeeded > 0) {
        toast(`${d.message || `Invites sent to ${sum.succeeded} joiner(s)`}`, 'green');
        setSel(new Set());
        refresh();
      } else {
        const firstErr = (d.results || []).find((r: { error?: string }) => r.error)?.error;
        toast(firstErr || d.error || 'No invites could be sent', 'red');
      }
    } catch {
      toast('Network error — please try again', 'red');
    } finally {
      setBusyIds(new Set());
    }
  }, [refresh]);

  const sendSelected = () => {
    setPreview(false);
    sendInvites([...sel]);
  };

  const first = [...sel][0];
  const J = joiners.find(j => j.id === first) || joiners[0];

  return (
    <div className="content-in">
      <PageHeader icon="send" title="New Joiners & Invites"
        sub="Send invitation emails with ESS login details to new joiners — statuses, resend and onboarding access in one place"
        actions={<>
          <Btn icon="refresh" onClick={refresh}>Refresh</Btn>
          <Btn variant="primary" icon="send" disabled={!sel.size} onClick={() => setPreview(true)}>
            Send Invites{sel.size ? ` (${sel.size})` : ''}
          </Btn>
        </>} />
      <div className="stats4">
        <Stat label="Joiners" value={stats.total} sub={window === 'upcoming' ? 'Joining in the next period' : window === 'recent' ? 'Joined last 30 days' : 'All employees'} />
        <Stat label="Invites sent" value={stats.invited} tone="blue" sub="Login details emailed" />
        <Stat label="Accepted" value={stats.accepted} tone="green" sub="Credentials active" />
        <Stat label="Pending invites" value={stats.pending} tone="amber" sub={stats.failed ? `${stats.failed} invite${stats.failed > 1 ? 's' : ''} failed — resend needed` : undefined} />
      </div>
      <div className="cols-2-1">
        <Card pad={false} title="New joiners"
          sub="Select joiners and send invites — each person receives their own login credentials by email"
          actions={
            <div className="row g10">
              {(['upcoming', 'recent', 'all'] as const).map(w => (
                <button key={w} className={`pill ${window === w ? 'on' : ''}`} onClick={() => { setWindow(w); setSel(new Set()); }}
                  style={{ fontSize: 12, padding: '3px 10px', borderRadius: 999, border: '1px solid #dbe3df', background: window === w ? '#16a34a' : '#fff', color: window === w ? '#fff' : '#475569', cursor: 'pointer' }}>
                  {w === 'upcoming' ? 'Upcoming' : w === 'recent' ? 'Last 30 days' : 'All'}
                </button>
              ))}
              <span className="chk" onClick={() => setSel(allSel ? new Set() : new Set(joiners.map(j => j.id)))}>
                <span className={`cbx ${allSel ? 'on' : ''}`}>{allSel && <Icon name="check" size={11} stroke={3} />}</span>
                Select all
              </span>
            </div>
          }>
          {loading ? (
            <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
              <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading joiners…
            </div>
          ) : joiners.length === 0 ? (
            <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
              <Icon name="send" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
              <div>No new joiners in this window.</div>
            </div>
          ) : (
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th style={{ width: 30 }} />
                    <th>Joiner</th>
                    <th>Employee ID</th>
                    <th>Email</th>
                    <th>Joining</th>
                    <th>Invite status</th>
                    <th style={{ width: 90 }} />
                  </tr>
                </thead>
                <tbody>
                  {joiners.map(j => {
                    const busy = busyIds.has(j.id);
                    return (
                      <tr key={j.id} className={`click ${sel.has(j.id) ? 'sel' : ''}`} onClick={() => toggle(j.id)}>
                        <td><span className={`cbx ${sel.has(j.id) ? 'on' : ''}`}>{sel.has(j.id) && <Icon name="check" size={11} stroke={3} />}</span></td>
                        <td>
                          <div className="row g10">
                            <Avatar name={j.name} photo={j.photo} />
                            <div>
                              <div className="strong">{j.name}</div>
                              <div className="muted xs">{j.desig} · {j.dept}</div>
                            </div>
                          </div>
                        </td>
                        <td><span className="mono strong">{j.empCode}</span></td>
                        <td><span className="mono xs">{j.personal}</span></td>
                        <td className="xs">{j.doj}</td>
                        <td>
                          {busy
                            ? <span className="row g6 xs muted"><span className="spin" />Sending…</span>
                            : <div>
                                <div className="row g6">{inviteBadge(j.state, j)}{j.invitedAt && <span className="muted xs">{j.invitedAt}</span>}</div>
                                {j.state === 'failed' && j.deliveryError && (
                                  <div className="xs" title={j.deliveryError} style={{ maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#b91c1c', marginTop: 2 }}>
                                    {j.deliveryError}
                                  </div>
                                )}
                              </div>}
                        </td>
                        <td onClick={ev => ev.stopPropagation()}>
                          {j.state === 'not_invited'
                            ? <Btn small variant="ghost" icon="send" disabled={busy} onClick={() => sendInvites([j.id])}>Invite</Btn>
                            : <Btn small variant="ghost" icon="refresh" disabled={busy} onClick={() => sendInvites([j.id])}>Resend</Btn>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <div className="stack">
          <Card title="How invites work"
            sub="Per the Access & Invitation settings on Employee Settings">
            <dl className="mini" style={{ marginTop: 0 }}>
              <dt>Login account</dt><dd>Created with a policy-compliant temporary password</dd>
              <dt>Email</dt><dd>Invitation sent to the login email (personal email first) with onboarding link + temporary password</dd>
              <dt>Onboarding</dt><dd>Joiner completes their profile, then HR approves</dd>
              <dt>After approval</dt><dd>Marked for activation (not activated → activated) · full ESS access enabled</dd>
              <dt>Status</dt><dd>Not invited → Sent → Accepted → Activated · a send that did not deliver shows <b>Invite failed</b> — use Resend to retry</dd>
            </dl>
            <div className="info-b mt12">
              <Icon name="shield" size={15} />
              <div>Passwords are generated per employee and never shown to HR. Only the invite event is recorded.</div>
            </div>
          </Card>
          <Card title="ID series">
            <dl className="mini" style={{ marginTop: 0 }}>
              <dt>Employee IDs</dt><dd>Auto-generated from the Employee Settings series when the record is created</dd>
              <dt>Shown here</dt><dd>The real ID stored on the employee record</dd>
            </dl>
          </Card>
        </div>
      </div>

      <Modal open={preview} onClose={() => setPreview(false)} w={620}
        title={`Send invite email to ${sel.size} joiner${sel.size > 1 ? 's' : ''}`}
        sub="Each email is personalised with the joiner's own login details"
        footer={<>
          <Btn onClick={() => setPreview(false)}>Cancel</Btn>
          <Btn variant="primary" icon="send" onClick={sendSelected}>Create accounts &amp; send</Btn>
        </>}>
        {J && (
          <div className="mail-prev">
            <div className="mail-top">
              <span>To</span><b>{J.personal}</b>
              <span>Cc</span><span>{J.official}</span>
              <span>Subject</span><b>Welcome to Marqaitech, {J.name.split(' ')[0]}! Your login details inside</b>
            </div>
            <div className="mail-hero">
              <span className="logo sm"><i /><i /><i /></span>
              <h2>Welcome aboard, {J.name.split(' ')[0]}</h2>
              <p>We&apos;re excited to have you join {J.dept} on {J.doj}.</p>
            </div>
            <div className="mail-body">
              Your employee account has been created. Use the credentials below to sign in to the Employee Self-Service portal and complete your onboarding before Day 1.
              <dl className="cred">
                <div><dt>Employee ID</dt><dd>{J.empCode}</dd></div>
                <div><dt>Official email</dt><dd>{J.official}</dd></div>
                <div><dt>ESS username</dt><dd>{J.personal}</dd></div>
                <div><dt>Temporary password</dt><dd>•••••••••• <span className="muted">(auto-generated, reset on first login)</span></dd></div>
              </dl>
              Your reporting location is <b>{J.branch}</b>. Please carry original documents for verification.
            </div>
          </div>
        )}
        <div className="info-b mt16">
          <Icon name="shield" size={15} />Sending is real: the API creates each login account and emails the credentials per your invitation settings.
        </div>
      </Modal>
    </div>
  );
}
