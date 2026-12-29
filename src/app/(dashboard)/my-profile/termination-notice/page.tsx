'use client';

/**
 * HRMS_BUG_568 — Termination notice detail page (employee self-service).
 *
 * The employee's "Termination notice" notification (and the
 * `exit.termination_notice` email) opens this page. It lives under
 * /my-profile (a self-service allow-listed prefix) so the employee can reach
 * it, and reads GET /api/employees/termination/[id], which scopes the record
 * server-side (own record for employees, any record for HR / approvers).
 *
 * Shows the same facts as the notice: request number, type, effective / last
 * working date, reason as allowed, exit clearance steps, final settlement and
 * the HR contact.
 */
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  Icon, Btn, PageHeader, Card, Section, Timeline, Badge, Status, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../../employees/emp-styles.css';
// notice-calc / chk / cbx grid styles shared with the other /my-profile screens
import '../portal-styles.css';

interface ChecklistStep {
  item: string;
  done?: boolean;
  owner?: string | null;
  dueDate?: string | null;
}

interface TerminationDetail {
  id: string;
  requestNo: string;
  status: string;
  terminationType: string;
  terminationDateText: string;
  lastWorkingDateText: string;
  reasonCategory: string | null;
  detailedReason: string | null;
  noticePeriodServed: boolean;
  finalSettlementRequired: boolean;
  finalSettlementText: string;
  settlementStatus: string | null;
  clearanceStatus: string | null;
  exitChecklist: ChecklistStep[];
  attachmentName: string | null;
  employee: { name: string; employeeId: string | null; department: string | null; designation: string | null };
  approvalHistory: Array<{ action?: string; at?: string; tier?: number; userId?: string; comments?: string | null }>;
  // HRMS_BUG_298 — employee-requested revocation
  revokeRequest?: { status?: string; reason?: string; requestedAt?: string; decidedAt?: string; decisionReason?: string } | null;
  canRequestRevoke?: boolean;
}

const STATUS_LABEL: Record<string, string> = {
  pending: 'Pending approval',
  approved: 'Approved',
  completed: 'Effective',
  rejected: 'Rejected',
  processing: 'Processing',
  // termination revoke flow — the request was withdrawn before it took effect
  revoked: 'Revoked',
};

function fmtDay(d: string | null | undefined): string {
  if (!d) return '—';
  const s = String(d).slice(0, 10);
  const [y, m, day] = s.split('-').map(Number);
  if (!y || !m || !day) return String(d);
  return new Date(y, m - 1, day).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function asSteps(raw: unknown): ChecklistStep[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((s): s is ChecklistStep => Boolean(s) && typeof s === 'object' && typeof (s as ChecklistStep).item === 'string');
}

export default function TerminationNoticePage() {
  const params = useSearchParams();
  const id = params.get('id') || '';
  const [data, setData] = useState<{ termination: TerminationDetail; hrContact: { name: string; email: string | null } | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // HRMS_BUG_298 — employee-side revocation request (reason + submit); its
  // errors render inside the card, never replacing the loaded notice
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [revokeReason, setRevokeReason] = useState('');
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState('');

  const load = useCallback(() => fetch(apiUrl(`/api/employees/termination/${encodeURIComponent(id)}`), { headers: getAuthHeaders() })
    .then(async (r) => {
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body?.termination) throw new Error(body?.error || 'Termination record not found');
      return body as { termination: TerminationDetail; hrContact: { name: string; email: string | null } | null };
    }), [id]);

  const requestRevoke = async () => {
    if (!revokeReason.trim()) { setRevokeError('Please state why the termination should be revoked.'); return; }
    setRevokeBusy(true); setRevokeError('');
    try {
      const r = await fetch(apiUrl(`/api/employees/termination/${encodeURIComponent(id)}`), {
        method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ action: 'request_revocation', reason: revokeReason.trim() }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body?.error || 'Could not submit the request');
      setRevokeOpen(false); setRevokeReason('');
      setData(await load());
    } catch (e: unknown) {
      setRevokeError(e instanceof Error ? e.message : 'Could not submit the request');
    } finally { setRevokeBusy(false); }
  };

  useEffect(() => {
    // queueMicrotask keeps the synchronous no-id state updates out of the effect body
    queueMicrotask(() => {
      if (!id) { setError('No termination reference was provided.'); setLoading(false); return; }
    });
    if (!id) return;
    load()
      .then((d) => setData(d))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Failed to load the termination notice'))
      .finally(() => setLoading(false));
  }, [id, load]);

  const t = data?.termination || null;
  const checklist = t ? asSteps(t.exitChecklist) : [];
  const doneCount = checklist.filter((c) => c.done).length;
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  // termination: remove Last Working Day field + revoke flow — the request carries ONE date, so
  // the notice shows it once (legacy rows with a distinct last working day keep both steps)
  const sameDay = Boolean(t) && t!.lastWorkingDateText === t!.terminationDateText;

  const timeline = t ? [
    { t: 'Notice issued', s: 'Termination approved by the configured approvers', state: 'done' },
    ...(t.noticePeriodServed ? [{ t: 'Notice period', s: 'Served before the effective date', state: 'done' as const }] : []),
    ...(sameDay
      ? [{ t: `Termination date · ${t.terminationDateText}`, s: 'Last working day — complete the exit clearance formalities; employment ends and final settlement follows', state: t.status === 'completed' ? ('done' as const) : ('cur' as const) }]
      : [
          { t: `Last working day · ${t.lastWorkingDateText}`, s: 'Complete the exit clearance formalities', state: t.status === 'completed' ? ('done' as const) : ('cur' as const) },
          { t: `Effective date · ${t.terminationDateText}`, s: 'Employment ends; final settlement follows', state: t.status === 'completed' ? ('done' as const) : undefined },
        ]),
  ] : [];

  return (
    <div className="content-in" style={{ paddingBottom: 80 }}>
      <PageHeader icon="userX" title="Termination notice" sub="Formal notice of termination — dates, clearance steps, settlement and HR contact" />
      {loading ? (
        <Card><div className="muted" style={{ padding: 40, textAlign: 'center' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading the notice…</div></Card>
      ) : error || !t ? (
        <Card title="Termination notice unavailable">
          <div className="muted" style={{ padding: 12 }}>
            {error || 'The termination record could not be loaded.'}
            <div className="muted xs" style={{ marginTop: 8 }}>If you believe this is an error, contact your HR team.</div>
          </div>
          <div className="ffoot"><Btn icon="left" onClick={() => window.history.back()}>Back</Btn></div>
        </Card>
      ) : (
        <div className="stack">
          <Card
            title={`Termination notice · ${t.requestNo}`}
            sub={`${t.employee.name}${t.employee.employeeId ? ` · ${t.employee.employeeId}` : ''}${t.employee.designation ? ` · ${t.employee.designation}` : ''}`}
            actions={<Status s={STATUS_LABEL[t.status] || cap(t.status)} />}
          >
            <div className="notice-calc">
              <div><span>Termination type: </span><b>{t.terminationType}</b></div>
              {sameDay ? (
                <div><span>Termination date: </span><b>{t.terminationDateText}</b></div>
              ) : (
                <>
                  <div><span>Effective date: </span><b>{t.terminationDateText}</b></div>
                  <div><span>Last working day: </span><b>{t.lastWorkingDateText}</b></div>
                </>
              )}
              <div><span>Notice period served: </span><b>{t.noticePeriodServed ? 'Yes' : 'No'}</b></div>
              {t.employee.department ? <div><span>Department: </span><b>{t.employee.department}</b></div> : null}
            </div>
            <Section title="Reason">
              <div style={{ padding: 12, background: '#f8fafc', borderRadius: 8, fontSize: 13, color: '#475569' }}>
                {t.reasonCategory || 'Recorded by HR'}
                {t.detailedReason ? ` — ${t.detailedReason}` : ''}
              </div>
            </Section>
            <Timeline items={timeline} />
          </Card>

          {/* HRMS_BUG_298 — employee-requested revocation (HR approves / rejects) */}
          {(t.canRequestRevoke || t.revokeRequest) && t.status !== 'revoked' && (
            <Card title="Request revocation"
              sub="Ask HR to revoke this termination. HR reviews the request and decides; the termination stays in force until it is approved."
              actions={t.revokeRequest ? <Badge tone={t.revokeRequest.status === 'pending' ? 'amber' : t.revokeRequest.status === 'approved' ? 'green' : 'red'}>{cap(String(t.revokeRequest.status || ''))}</Badge> : null}>
              {t.revokeRequest ? (
                <div className="notice-calc">
                  <div><span>Your request: </span><b>{t.revokeRequest.reason}</b></div>
                  {t.revokeRequest.requestedAt ? <div><span>Submitted: </span><b>{fmtDay(t.revokeRequest.requestedAt)}</b></div> : null}
                  {t.revokeRequest.status === 'pending' ? (
                    <div className="muted xs" style={{ marginTop: 6 }}>Waiting for HR approval. You will be notified when HR decides.</div>
                  ) : null}
                  {t.revokeRequest.status === 'rejected' ? (
                    <div className="muted xs" style={{ marginTop: 6 }}>HR rejected the request{t.revokeRequest.decisionReason ? ` — ${t.revokeRequest.decisionReason}` : ''}.</div>
                  ) : null}
                  {t.revokeRequest.status === 'rejected' && t.canRequestRevoke && !revokeOpen && (
                    <div className="ffoot"><Btn small icon="refresh" onClick={() => setRevokeOpen(true)}>Request again</Btn></div>
                  )}
                </div>
              ) : null}
              {revokeOpen && (
                <div className="stack g10">
                  <label className="field" style={{ display: 'block' }}>
                    <span className="lbl">Reason for the request</span>
                    <textarea className="inp" rows={3} maxLength={2000} value={revokeReason} onChange={(e) => setRevokeReason(e.target.value)} placeholder="Explain why the termination should be revoked" />
                  </label>
                  <div className="ffoot">
                    <Btn variant="ghost" onClick={() => { setRevokeOpen(false); setRevokeReason(''); setRevokeError(''); }}>Cancel</Btn>
                    <Btn variant="primary" icon="send" disabled={revokeBusy} onClick={requestRevoke}>{revokeBusy ? 'Submitting…' : 'Submit to HR'}</Btn>
                  </div>
                  {revokeError && <div className="xs" style={{ color: '#b91c1c' }} role="alert">{revokeError}</div>}
                </div>
              )}
              {t.canRequestRevoke && !t.revokeRequest && !revokeOpen && (
                <div className="ffoot">
                  <span className="muted xs">Available until the termination takes effect</span>
                  <Btn icon="refresh" onClick={() => { setRevokeError(''); setRevokeOpen(true); }}>Request revocation</Btn>
                </div>
              )}
            </Card>
          )}

          <Card title="Exit clearance" sub="Complete every step before the last working day"
            actions={checklist.length ? <Badge tone={doneCount === checklist.length ? 'green' : 'amber'}>{doneCount}/{checklist.length} cleared</Badge> : null}>
            {checklist.length === 0 ? (
              <div className="muted xs" style={{ padding: 8 }}>The clearance checklist is generated on final approval from Onboarding &amp; Separation. HR will share the steps with you.</div>
            ) : (
              <div className="stack g10">
                {checklist.map((c) => (
                  <span key={c.item} className="chk">
                    <span className={`cbx ${c.done ? 'on' : ''}`}>{c.done && <Icon name="check" size={11} stroke={3} />}</span>
                    {c.item}
                    {c.owner ? <span className="muted xs"> · {c.owner}</span> : null}
                    {c.dueDate ? <span className="muted xs"> · due {fmtDay(c.dueDate)}</span> : null}
                  </span>
                ))}
              </div>
            )}
          </Card>

          <Card title="Final settlement">
            <div className="notice-calc">
              <div><span>Final settlement required: </span><b>{t.finalSettlementRequired ? 'Yes' : 'No'}</b></div>
              <div><span>Details: </span><b>{t.finalSettlementText}</b></div>
              {t.settlementStatus ? <div><span>Status: </span><b style={{ textTransform: 'capitalize' }}>{String(t.settlementStatus).replace(/_/g, ' ')}</b></div> : null}
              {t.attachmentName ? <div><span>Attachment on record: </span><b>{t.attachmentName}</b></div> : null}
            </div>
          </Card>

          <Card title="HR contact">
            {data?.hrContact ? (
              <div className="notice-calc">
                <div><span>HR: </span><b>{data.hrContact.name}</b></div>
                {data.hrContact.email ? <div><span>Email: </span><b>{data.hrContact.email}</b></div> : null}
              </div>
            ) : (
              <div className="muted xs" style={{ padding: 8 }}>Reach out to your HR team for any question about this notice.</div>
            )}
            <div className="ffoot">
              <span className="muted xs">Reference {t.requestNo} · raise questions with HR quoting this number</span>
              <Btn icon="left" onClick={() => window.history.back()}>Back</Btn>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
