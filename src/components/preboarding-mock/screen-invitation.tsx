'use client';

// ─────────────────────────────────────────────────────────────
// SCREEN 2 — SEND INVITATION (mock)
// ─────────────────────────────────────────────────────────────

import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { FiSend, FiMail, FiCheckCircle, FiClock, FiRefreshCw, FiCalendar, FiPaperclip, FiEye } from 'react-icons/fi';
import { CANDIDATES, type MockCandidate } from './data';
import { Card, TableShell, Th, Td, Tr, CandidateCell, Badge, FilterChips, Btn, SidePanel, DaysChip, ScreenScaffold, cx } from './ui';

const INV_TONE: Record<string, 'slate' | 'sky' | 'emerald' | 'amber' | 'rose'> = {
  not_sent: 'slate',
  sent: 'sky',
  accepted: 'emerald',
  expired: 'amber',
  declined: 'rose',
};
const INV_LABEL: Record<string, string> = {
  not_sent: 'Not invited',
  sent: 'Invitation sent',
  accepted: 'Accepted',
  expired: 'Expired',
  declined: 'Declined',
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

  const chips = [
    { key: 'all', label: 'All', count: counts.all },
    { key: 'not_sent', label: 'Not invited', count: counts.not_sent },
    { key: 'sent', label: 'Sent', count: counts.sent },
    { key: 'accepted', label: 'Accepted', count: counts.accepted },
    { key: 'expired', label: 'Expired', count: counts.expired },
    { key: 'declined', label: 'Declined', count: counts.declined },
  ];

  return (
    <ScreenScaffold
      chips={<FilterChips chips={chips} value={filter} onChange={setFilter} />}
      tableCard={
        <Card className="flex h-full min-h-0 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center justify-between px-5 py-4">
            <div>
              <h3 className="text-sm font-bold tracking-tight text-slate-900">Candidates — invitation status</h3>
              <p className="mt-0.5 text-xs text-slate-500">Step 1 · every hired candidate, sent or not</p>
            </div>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-500">{rows.length} shown</span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto preboarding-scroll border-t border-slate-100">
            <TableShell minWidth={880}>
              <thead className="sticky top-0 z-10">
                <tr>
                  <Th>Candidate</Th>
                  <Th>Department</Th>
                  <Th>Offer Accepted</Th>
                  <Th>Joining Date</Th>
                  <Th>Invitation</Th>
                  <Th className="text-right">Action</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const st = c.invitation.status;
                  return (
                    <Tr key={c.id} active={selected?.id === c.id} onClick={() => setSelected(c)}>
                      <Td>
                        <CandidateCell candidate={c} />
                      </Td>
                      <Td>{c.department}</Td>
                      <Td>{c.offerAcceptedOn}</Td>
                      <Td>
                        <div className="flex items-center gap-2">
                          <span>{c.joiningDate}</span>
                          <DaysChip days={c.joiningInDays} />
                        </div>
                      </Td>
                      <Td>
                        <Badge tone={INV_TONE[st]}>{INV_LABEL[st]}</Badge>
                      </Td>
                      <Td className="text-right">
                        {st === 'not_sent' || st === 'expired' || st === 'declined' ? (
                          <Btn size="sm" variant={st === 'expired' ? 'secondary' : 'primary'} onClick={() => toast.success(`Invitation sent to ${c.name} (mock)`)}>
                            {st === 'expired' ? <><FiRefreshCw className="h-3 w-3" /> Resend</> : <><FiSend className="h-3 w-3" /> Send</>}
                          </Btn>
                        ) : st === 'sent' ? (
                          <Btn size="sm" variant="secondary" onClick={() => toast.success(`Reminder sent to ${c.name} (mock)`)}>
                            <FiClock className="h-3 w-3" /> Remind
                          </Btn>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600">
                            <FiCheckCircle className="h-3.5 w-3.5" /> Done
                          </span>
                        )}
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </TableShell>
          </div>
        </Card>
      }
      panel={
        selected ? (
          <InvitationPanel key={selected.id} candidate={selected} onClose={() => setSelected(null)} />
        ) : (
          <Card className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-500">
              <FiMail className="h-5 w-5" />
            </span>
            <div className="text-sm font-semibold text-slate-700">Select a candidate</div>
            <p className="max-w-[240px] text-xs leading-relaxed text-slate-500">Pick any row to preview the invitation email and send or resend it.</p>
          </Card>
        )
      }
    />
  );
}

function InvitationPanel({ candidate: c, onClose }: { candidate: MockCandidate; onClose: () => void }) {
  const [joiningDate, setJoiningDate] = useState(c.joiningDate);
  const [attachChecklist, setAttachChecklist] = useState(true);
  const st = c.invitation.status;
  const canSend = st === 'not_sent' || st === 'expired' || st === 'declined';

  return (
    <SidePanel
      title={`Invite ${c.name}`}
      subtitle={`${c.role} · joining ${c.joiningDate}`}
      onClose={onClose}
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-slate-400">Simple email · no template needed</span>
          {canSend ? (
            <Btn onClick={() => toast.success(`Invitation sent to ${c.email} (mock)`)}>
              <FiSend className="h-3.5 w-3.5" /> {st === 'expired' ? 'Resend invitation' : 'Send invitation'}
            </Btn>
          ) : (
            <Btn variant="secondary" onClick={() => toast.success(`Reminder sent (mock)`)}>
              <FiClock className="h-3.5 w-3.5" /> Send reminder
            </Btn>
          )}
        </div>
      }
    >
      {/* Recipient */}
      <div className="mb-4 rounded-xl border border-slate-100 bg-slate-50/60 p-3.5">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">To</div>
        <div className="mt-1 flex items-center gap-2">
          <FiMail className="h-3.5 w-3.5 text-slate-400" />
          <span className="text-[13px] font-medium text-slate-700">{c.email}</span>
        </div>
      </div>

      {/* Form bits */}
      <div className="mb-4 space-y-3">
        <label className="block">
          <span className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-600">
            <FiCalendar className="h-3.5 w-3.5 text-indigo-500" /> Joining date
          </span>
          <input
            value={joiningDate}
            onChange={(e) => setJoiningDate(e.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-700 outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15"
          />
        </label>
        <button
          onClick={() => setAttachChecklist(!attachChecklist)}
          className={cx(
            'flex w-full items-center justify-between rounded-xl border px-3.5 py-3 text-left transition-all',
            attachChecklist ? 'border-indigo-200 bg-indigo-50/50' : 'border-slate-200 bg-white hover:border-indigo-200'
          )}
        >
          <div>
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-800">
              <FiPaperclip className="h-3.5 w-3.5 text-indigo-500" /> Attach document checklist
            </div>
            <div className="mt-0.5 text-xs text-slate-500">Aadhaar · PAN · Photo · Certificates · Experience letter</div>
          </div>
          <span className={cx('flex h-5 w-5 items-center justify-center rounded-md border', attachChecklist ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300')}>
            {attachChecklist && <FiCheckCircle className="h-3 w-3" />}
          </span>
        </button>
      </div>

      {/* Email preview */}
      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        <FiEye className="h-3.5 w-3.5" /> Email preview
      </div>
      <div className="overflow-hidden rounded-xl border border-slate-200">
        <div className="border-b border-slate-100 bg-slate-50/80 px-4 py-3">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Subject</div>
          <div className="mt-0.5 text-[13px] font-semibold text-slate-800">Welcome to Marq AI Tech — complete your pre-joining formalities</div>
        </div>
        <div className="space-y-3 bg-white px-4 py-4 text-[13px] leading-relaxed text-slate-600">
          <p>Hi {c.name.split(' ')[0]},</p>
          <p>
            We&apos;re excited to have you join us as <span className="font-semibold text-slate-800">{c.role}</span> on{' '}
            <span className="font-semibold text-slate-800">{joiningDate}</span>.
          </p>
          <p>Please click below to complete your profile and upload your pre-joining documents{attachChecklist ? ' (checklist attached)' : ''}.</p>
          <div className="py-1">
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-indigo-600/25">
              Complete My Profile
            </span>
          </div>
          <p className="text-xs text-slate-400">This link is personal to you. Team Marq AI Tech · HR</p>
        </div>
      </div>
    </SidePanel>
  );
}
