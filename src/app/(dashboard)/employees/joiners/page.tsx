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
  Icon, Avatar, Badge, Btn, PageHeader, Card, Modal, Stat, toast, getAuthHeaders, apiUrl, useCompanyInfo,
} from '@/components/emp-ui';
// BUG_501/400 — the invite preview renders the SAME model the server emails
// (subject, credential rows, validity, complete-by note), never a static mock.
import { buildInvitationEmailPreview } from '@/lib/invitation-email';
import '../emp-styles.css';

function fmtDate(d: string | Date | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** BUG_400/483 — Not invited / Pending (scheduled, not mailed yet) / Sent /
 *  Accepted (credentials active) / Expired (link window over) / Invite failed. */
type InviteState = 'not_invited' | 'invited' | 'failed' | 'active' | 'pending' | 'expired';

/** Employee row as returned by /api/employees (only the keys this page reads). */
type EmployeeRow = {
  id: string; employeeId?: string; name?: string; firstName?: string; lastName?: string; avatar?: string | null;
  department?: { name: string } | string; designation?: { title: string } | string; branch?: { name: string } | string;
  dateOfJoining?: string | null; personalEmail?: string | null; email?: string | null;
  credentialsStatus?: string | null; credentialsInvitedAt?: string | null; lifecycleStatus?: string | null;
};

/** BUG_483/400 — latest EmployeeInvitation delivery info per employee (GET /api/employees/invitations). */
type DeliveryInfo = {
  status?: string | null;
  deliveryStatus?: string | null;
  deliveryError?: string | null;
  inviteCount?: number;
  expiresAt?: string | Date | null;
  scheduledFor?: string | Date | null;
};

function inviteStateOf(e: EmployeeRow, d?: DeliveryInfo | null, now = Date.now()): InviteState {
  const cs = String(e.credentialsStatus || 'not_invited');
  if (cs === 'active' || cs === 'inactive') return 'active';
  if (cs === 'invite_failed') return 'failed';
  if (cs === 'invited') {
    // Scheduled by HR but not mailed yet (Add Employee → "Schedule").
    const scheduled = d?.scheduledFor ? new Date(d.scheduledFor).getTime() : NaN;
    if (d?.status === 'pending' || (Number.isFinite(scheduled) && scheduled > now)) return 'pending';
    // Link window over without the joiner ever logging in.
    const exp = d?.expiresAt ? new Date(d.expiresAt).getTime() : NaN;
    if (Number.isFinite(exp) && exp < now && e.lifecycleStatus !== 'active') return 'expired';
    return 'invited';
  }
  return 'not_invited';
}

function inviteBadge(s: InviteState, e: EmployeeRow) {
  if (e.lifecycleStatus === 'active' && s === 'active') return <Badge tone="green">Activated</Badge>;
  if (s === 'active') return <Badge tone="green">Accepted</Badge>;
  // BUG_483 — an honest failure state: the email did NOT go out, so the
  // joiner must not read as "Sent". Red badge + the delivery error below.
  if (s === 'failed') return <Badge tone="red">Invite failed</Badge>;
  // BUG_400 — scheduled invitations are Pending until the scheduler mails them.
  if (s === 'pending') return <Badge tone="amber">Pending</Badge>;
  if (s === 'expired') return <Badge tone="gray">Expired</Badge>;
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
  // BUG_501 — real tenant name for the preview heading (what the email shows).
  const { companyName } = useCompanyInfo();
  // BUG_501 — the preview follows the SAME settings the invite route reads at
  // run time (Settings → Login Credentials: Username Format, temporary password
  // validity; Settings → Invite: expiry days, sections). Defaults keep the
  // previous preview until the settings resolve.
  const [inviteSettings, setInviteSettings] = useState<{ usernameFormat: string; tempValidity: string | null; expiryDays: number; sections: string[] }>({
    usernameFormat: 'Employee Code', tempValidity: null, expiryDays: 7, sections: [],
  });
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/api/employee-module/config'), { headers: getAuthHeaders() })
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (cancelled || !d?.sections) return;
        const lc = d.sections.login_credentials || {};
        const inv = d.sections.invite || {};
        setInviteSettings({
          usernameFormat: String(lc.usernameFormat || 'Employee Code'),
          tempValidity: lc.tempValidity ? String(lc.tempValidity) : null,
          expiryDays: Number(inv.expiryDays) || 7,
          sections: Array.isArray(inv.sections) ? inv.sections : [],
        });
      })
      .catch(() => { /* keep defaults */ });
    return () => { cancelled = true; };
  }, []);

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
        state: inviteStateOf(e, deliveryMap[e.id], fetchedAt || Date.now()),
        lifecycle: e.lifecycleStatus || 'pending_joining',
        invitedAt: e.credentialsInvitedAt ? fmtDate(e.credentialsInvitedAt) : null,
        // BUG_483 — honest delivery info for failed invites.
        deliveryStatus: deliveryMap[e.id]?.deliveryStatus || null,
        deliveryError: deliveryMap[e.id]?.deliveryError || null,
        // BUG_400 — when a scheduled invite goes out.
        scheduledFor: deliveryMap[e.id]?.scheduledFor ? fmtDate(deliveryMap[e.id]?.scheduledFor) : null,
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
    pending: joiners.filter(j => j.state === 'not_invited' || j.state === 'pending').length,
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
      // BUG_400 — an explicit HR action: `send: true` makes the request an
      // explicit send, so a manual / don't-send-automatically "Send
      // Credentials" setting can never mute the button HR just pressed.
      const res = await fetch(apiUrl('/api/employees/invite'), {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeIds: ids, mode: 'selected', send: true }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(`Failed: ${d.error || res.statusText}`, 'red');
        return;
      }
      const sum = d.summary || {};
      if (d.adminWarning) toast(d.adminWarning, 'red');
      if (d.settingsNotice) toast(d.settingsNotice, 'red');
      // BUG_483/400 — honest outcome: a processed invite whose email did NOT
      // deliver is reported as a failure with the provider reason, never as
      // "sent" (green).
      const emailsSent = Number(sum.emailsSent ?? 0);
      if (emailsSent > 0) {
        toast(
          emailsSent === Number(sum.succeeded)
            ? (d.message || `Invites sent to ${emailsSent} joiner(s) — email delivered`)
            : `Invitation email delivered to ${emailsSent} of ${sum.succeeded} joiner(s) — ${Number(sum.succeeded) - emailsSent} FAILED (use Resend)`,
          emailsSent === Number(sum.succeeded) ? 'green' : 'red',
        );
        setSel(new Set());
        refresh();
      } else {
        const firstErr = (d.results || []).find((r: { error?: string }) => r.error)?.error
          || d.error
          || 'No invitation email could be delivered — check the email provider (Resend / SMTP), then Resend';
        toast(String(firstErr), 'red');
        if ((d.results || []).length) refresh();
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
                                <div className="row g6">{inviteBadge(j.state, j)}{j.invitedAt && j.state !== 'pending' && <span className="muted xs">{j.invitedAt}</span>}</div>
                                {j.state === 'failed' && j.deliveryError && (
                                  <div className="xs" title={j.deliveryError} style={{ maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#b91c1c', marginTop: 2 }}>
                                    {j.deliveryError}
                                  </div>
                                )}
                                {/* BUG_400 — scheduled invites show when the email goes out */}
                                {j.state === 'pending' && (
                                  <div className="xs muted" style={{ marginTop: 2 }}>Scheduled · email goes out {j.scheduledFor && j.scheduledFor !== '—' ? `on ${j.scheduledFor}` : 'on the chosen date'}</div>
                                )}
                                {j.state === 'expired' && (
                                  <div className="xs" style={{ marginTop: 2, color: '#b45309' }}>Link expired — re-invite to issue a new one</div>
                                )}
                              </div>}
                        </td>
                        <td onClick={ev => ev.stopPropagation()}>
                          {j.state === 'not_invited'
                            ? <Btn small variant="ghost" icon="send" disabled={busy} onClick={() => sendInvites([j.id])}>Invite</Btn>
                            : <Btn small variant="ghost" icon="refresh" disabled={busy} onClick={() => sendInvites([j.id])}>{j.state === 'expired' ? 'Re-invite' : 'Resend'}</Btn>}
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
              <dt>Status</dt><dd>Not invited → Pending (scheduled) → Sent → Accepted → Activated · an expired link shows <b>Expired</b> (re-invite) · a send that did not deliver shows <b>Invite failed</b> — use Resend to retry</dd>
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
        {J && (() => {
          // BUG_501 — the preview IS the email: same model builder the invite
          // route uses (subject, greeting, credential rows, validity, note),
          // filled with this joiner's real values.
          const [first, ...rest] = J.name.split(' ');
          // `window` is shadowed by the Upcoming / Last-30-days / All state in
          // this component — read the browser origin from globalThis.
          const origin = typeof globalThis !== 'undefined' && globalThis.location ? globalThis.location.origin : '';
          const tenantName = companyName || '3Boxes HRMS';
          // BUG_504/501 — Username row per the Login Credentials "Username
          // Format" ('Employee Code' → the joiner's ID, else the login email),
          // validity / expiry / sections per the Invite settings — the same
          // values POST /api/employees/invite puts in the real email.
          const loginEmail = J.personal === '—' ? '' : J.personal;
          const model = buildInvitationEmailPreview({
            tenantName,
            firstName: first || 'there',
            lastName: rest.join(' '),
            employeeId: J.empCode === '—' ? '' : J.empCode,
            username: inviteSettings.usernameFormat === 'Employee Code'
              ? (J.empCode !== '—' ? J.empCode : 'Employee ID (generated on send)')
              : (loginEmail || 'Employee ID (generated on send)'),
            tempPassword: '•••••••••• (generated on send)',
            onboardingLink: `${origin}/onboarding-portal?token=<secure token>`,
            loginUrl: `${origin}/login`,
            credentialExpiryDays: inviteSettings.expiryDays,
            tempValidity: inviteSettings.tempValidity,
            sections: inviteSettings.sections,
          });
          return (
            <div className="mail-prev">
              <div className="mail-top">
                <span>To</span><b>{J.personal}</b>
                <span>Cc</span><span>{J.official}</span>
                <span>Subject</span><b>{model.subject}</b>
              </div>
              <div className="mail-hero">
                <span className="logo sm"><i /><i /><i /></span>
                <h2>{model.heading}</h2>
                <p>{model.greeting}</p>
              </div>
              <div className="mail-body">
                {model.intro}
                <dl className="cred">
                  {model.rows.map((r) => (
                    <div key={r.label}><dt>{r.label.replace(/:$/, '')}</dt><dd style={r.highlight ? { fontFamily: 'monospace', background: '#d1fae5', padding: '2px 8px', borderRadius: 4, border: '1px solid #10b981' } : undefined}>{r.mono ? <span className="mono">{r.value}</span> : r.value}</dd></div>
                  ))}
                  {model.sections.length > 0 && <div><dt>Sections</dt><dd>{model.sections.join(', ')}</dd></div>}
                  <div><dt>{model.onboardingLabel.replace(/:$/, '')}</dt><dd>secure token</dd></div>
                  <div><dt>Login URL</dt><dd>{model.loginUrl}</dd></div>
                </dl>
                <div style={{ marginTop: 12, padding: '10px 14px', background: '#fef3c7', border: '1px solid #f59e0b', borderRadius: 8, fontSize: 12, color: '#92400e' }}>
                  {model.note}
                </div>
              </div>
            </div>
          );
        })()}
        <div className="info-b mt16">
          <Icon name="shield" size={15} />Sending is real: the API creates each login account and emails the credentials per your invitation settings.
        </div>
      </Modal>
    </div>
  );
}
