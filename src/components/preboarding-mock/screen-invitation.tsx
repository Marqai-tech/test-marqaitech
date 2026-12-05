'use client';

// ─────────────────────────────────────────────────────────────
// SCREEN 2 — SEND INVITATION (mock, rq design system)
// ─────────────────────────────────────────────────────────────

import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { CANDIDATES, type MockCandidate } from './data';
import { Card, CardHead, StatusChip, Who, Th, Row, Btn, FilterChips, cx, Empty } from './ui';

const INV_LABEL: Record<string, string> = {
  not_sent: 'Not invited',
  sent: 'Invitation sent',
  accepted: 'Accepted',
  expired: 'Expired',
  declined: 'Declined',
};
const INV_TONE: Record<string, 'mut' | 'info' | 'ok' | 'warn' | 'bad'> = {
  not_sent: 'mut',
  sent: 'info',
  accepted: 'ok',
  expired: 'warn',
  declined: 'bad',
};

export function InvitationScreen({ selectedId }: { selectedId: string | null }) {
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<MockCandidate | null>(
    CANDIDATES.find((c) => c.id === selectedId) ?? CANDIDATES.find((c) => c.invitation.status === 'not_sent') ?? null
  );

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: CANDIDATES.length, not_sent: 0, sent: 0, accepted: 0, expired: 0, declined: 0 };
    CANDIDATES.forEach((x) => c[x.invitation.status]++);
    return c;
  }, []);
  const rows = filter === 'all' ? CANDIDATES : CANDIDATES.filter((c) => c.invitation.status === filter);

  return (
    <div>
      <div className="pb-onb">
        <span className="ic">✉️</span>
        <div>
          <b>Step 1 — Send Invitation</b>
          <p>A simple email with a personal link — candidate completes My Profile and uploads documents. No template needed.</p>
        </div>
      </div>

      <FilterChips
        chips={[
          { key: 'all', label: 'All', count: counts.all },
          { key: 'not_sent', label: 'Not invited', count: counts.not_sent },
          { key: 'sent', label: 'Sent', count: counts.sent },
          { key: 'accepted', label: 'Accepted', count: counts.accepted },
          { key: 'expired', label: 'Expired', count: counts.expired },
          { key: 'declined', label: 'Declined', count: counts.declined },
        ]}
        value={filter}
        onChange={setFilter}
      />

      <div className="pb-split">
        <Card>
          <CardHead title="Candidates — invitation status" sub={`${rows.length} shown · click a row to preview the email`} />
          <div className="pb-twrap">
            <table className="pb-tbl">
              <thead>
                <tr>
                  <Th>Candidate</Th>
                  <Th>Department</Th>
                  <Th>Offer Accepted</Th>
                  <Th>Joining Date</Th>
                  <Th>Invitation</Th>
                  <Th right>Action</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const st = c.invitation.status;
                  return (
                    <Row key={c.id} sel={selected?.id === c.id} onClick={() => setSelected(c)}>
                      <td><Who c={c} /></td>
                      <td>{c.department}</td>
                      <td>{c.offerAcceptedOn}</td>
                      <td>
                        {c.joiningDate}
                        <span className="pb-sub">{c.joiningInDays !== null ? `in ${c.joiningInDays}d` : ''}</span>
                      </td>
                      <td><StatusChip tone={INV_TONE[st]}>{INV_LABEL[st]}</StatusChip></td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {st === 'not_sent' || st === 'expired' || st === 'declined' ? (
                          <Btn variant={st === 'not_sent' ? 'pri' : ''} size="row" onClick={() => toast.success(`Invitation sent to ${c.name} (mock)`)}>
                            {st === 'expired' ? '↻ Resend' : 'Send →'}
                          </Btn>
                        ) : st === 'sent' ? (
                          <Btn size="row" onClick={() => toast.success(`Reminder sent to ${c.name} (mock)`)}>⏰ Remind</Btn>
                        ) : (
                          <span style={{ fontSize: 11, color: 'var(--pbok)', fontWeight: 600 }}>✔ Done</span>
                        )}
                      </td>
                    </Row>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="pb-panel">
          {selected ? <InvitePanel key={selected.id} c={selected} onClose={() => setSelected(null)} /> : (
            <Card>
              <Empty icon="✉️" title="Select a candidate" text="Pick any row to preview the invitation email and send or resend it." />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function InvitePanel({ c, onClose }: { c: MockCandidate; onClose: () => void }) {
  const [joining, setJoining] = useState(c.joiningDate);
  const [attach, setAttach] = useState(true);
  const st = c.invitation.status;
  const canSend = st === 'not_sent' || st === 'expired' || st === 'declined';

  return (
    <Card>
      <CardHead title={`Invite ${c.name}`} sub={`${c.role} · joining ${c.joiningDate}`} ml={<button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--pbmut)', fontSize: 15 }}>✕</button>} />
      <div className="pb-cbody">
        {/* To */}
        <div style={{ background: '#faf9fe', border: '1px solid var(--pbline)', borderRadius: 10, padding: '9px 12px', marginBottom: 14 }}>
          <div style={{ fontSize: 9, fontWeight: 800, letterSpacing: '.5px', textTransform: 'uppercase', color: 'var(--pbmut)' }}>To</div>
          <div style={{ fontSize: 12.5, fontWeight: 600, marginTop: 2 }}>{c.email}</div>
        </div>

        {/* Joining date */}
        <div className="pb-f" style={{ marginBottom: 12 }}>
          <label>Joining date</label>
          <input className="pb-inp" value={joining} onChange={(e) => setJoining(e.target.value)} />
        </div>

        {/* Attach checklist */}
        <button
          type="button"
          onClick={() => setAttach(!attach)}
          className={cx('pb-doc', attach && 'appr')}
          style={{ width: '100%', cursor: 'pointer', textAlign: 'left', marginBottom: 14 }}
        >
          <div>
            <span className="nm">📎 Attach document checklist</span>
            <span className="st">Aadhaar · PAN · Photo · Certificates · Experience letter</span>
          </div>
          <span className="ac">{attach ? <StatusChip tone="ok">attached</StatusChip> : <StatusChip tone="mut">off</StatusChip>}</span>
        </button>

        {/* Email preview */}
        <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--pbmut)', marginBottom: 6 }}>Email preview</div>
        <div className="pb-mail">
          <div className="mh">
            <div className="s">Subject</div>
            <div className="t">Welcome to Marq AI Tech — complete your pre-joining formalities</div>
          </div>
          <div className="mb">
            <p style={{ margin: '0 0 10px' }}>Hi {c.name.split(' ')[0]},</p>
            <p style={{ margin: '0 0 10px' }}>
              We&apos;re excited to have you join us as <b>{c.role}</b> on <b>{joining}</b>.
            </p>
            <p style={{ margin: '0 0 12px' }}>Please click below to complete your profile and upload your pre-joining documents{attach ? ' (checklist attached)' : ''}.</p>
            <p style={{ margin: '0 0 12px' }}><span className="pb-cta">Complete My Profile</span></p>
            <p style={{ margin: 0, fontSize: 11, color: 'var(--pbmut)' }}>This link is personal to you. — Team Marq AI Tech · HR</p>
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 18px', borderTop: '1px solid var(--pbline)', background: '#faf9fe' }}>
        <span style={{ fontSize: 11, color: 'var(--pbmut)' }}>Simple email · no template</span>
        {canSend ? (
          <Btn variant="pri" onClick={() => toast.success(`Invitation sent to ${c.email} (mock)`)}>{st === 'expired' ? '↻ Resend invitation' : 'Send invitation →'}</Btn>
        ) : (
          <Btn onClick={() => toast.success('Reminder sent (mock)')}>⏰ Send reminder</Btn>
        )}
      </div>
    </Card>
  );
}
