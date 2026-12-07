'use client';

/**
 * PB-06 — START PREBOARDING (Step 1).
 *
 * Shows ALL candidates (offer-accepted not yet invited + everyone already in
 * preboarding) with their invitation status. HR starts preboarding with ONE
 * standard mail containing the portal link. An "Email preview" side panel in
 * the dialog shows exactly what the candidate receives (requested profile
 * fields + document checklist + portal path). Idempotent: the server dedupes
 * a second send with 409 "Invitation already sent" — surfaced as
 * "Already started".
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { FiSearch, FiSend, FiX, FiMail, FiCheckCircle, FiClock, FiLock } from 'react-icons/fi';
import {
  PbRow, UnifiedResponse, PbShell, Pill, Avatar, getAuthHeaders, fmtDate, DocOverallPill,
} from '@/components/preboarding/pb-ui';

function slugType(label: string): string {
  return String(label || 'document').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'document';
}

type Filter = 'all' | 'not_sent' | 'sent';

export default function SendInvitationPage() {
  const [data, setData] = useState<UnifiedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [inviteFor, setInviteFor] = useState<PbRow | null>(null);
  const [sending, setSending] = useState(false);

  // invite popup state
  const [joinDate, setJoinDate] = useState('');
  const [deptId, setDeptId] = useState('');
  const [ctc, setCtc] = useState('');
  const [note, setNote] = useState('');
  const [docSel, setDocSel] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/preboarding/brd/unified', { headers: getAuthHeaders() });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load');
      setData(json);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0); // deferred — avoids sync setState in effect
    return () => clearTimeout(t);
  }, [load]);

  const rows = data?.rows || [];
  const filtered = useMemo(() => {
    let out = rows;
    if (filter === 'not_sent') out = out.filter(r => !r.invitationSent);
    if (filter === 'sent') out = out.filter(r => r.invitationSent);
    const s = search.trim().toLowerCase();
    if (s) out = out.filter(r => [r.candidateName, r.candidateEmail, r.preboardingId, r.jobTitle].some(v => String(v || '').toLowerCase().includes(s)));
    return out;
  }, [rows, filter, search]);

  const sentCount = rows.filter(r => r.invitationSent).length;
  const notSentCount = rows.length - sentCount;

  const openInvite = (r: PbRow) => {
    setInviteFor(r);
    setJoinDate(r.joiningDate ? new Date(r.joiningDate).toISOString().slice(0, 10) : '');
    setDeptId(r.suggestedDepartmentId || '');
    setCtc(r.ctc ? String(r.ctc) : '');
    setNote('');
    const sel: Record<string, boolean> = {};
    for (const d of data?.meta.documentChecklist || []) sel[d.label] = d.requirement === 'Required';
    setDocSel(sel);
  };

  const sendInvitation = async () => {
    if (!inviteFor?.offerId) return;
    const joinRequired = data?.meta.joiningDateRequired !== false;
    const ctcReq = data?.meta.ctcRequired !== false;
    if (joinRequired && !joinDate) { toast.error('Joining date is required'); return; }
    if (!deptId) { toast.error('Department is required'); return; }
    if (ctcReq && (!ctc || Number(ctc) <= 0)) { toast.error('CTC is required'); return; }
    const documents = (data?.meta.documentChecklist || [])
      .filter(d => docSel[d.label])
      .map(d => ({ type: slugType(d.label), label: d.label, required: d.requirement !== 'Optional' }));
    setSending(true);
    try {
      const res = await fetch('/api/preboarding/brd/initiation', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          action: 'send-invitation',
          offerId: inviteFor.offerId,
          hrDetails: { joiningDate: joinDate || null, departmentId: deptId, ctc: ctc ? Number(ctc) : null, workLocation: inviteFor.workLocation || null, employmentType: 'full-time' },
          checklist: { documents },
          communication: { sendEmail: true, sendInApp: true },
          remarks: note || null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Idempotency: the server dedupes repeat sends with 409.
        if (res.status === 409) {
          toast.error(`Already started — ${json.error || 'an invitation already exists for this offer'}`);
          setInviteFor(null);
          await load();
          return;
        }
        throw new Error(json.error || 'Failed to start preboarding');
      }
      toast.success(`Preboarding started for ${inviteFor.candidateEmail}${json.emailSent === false ? ' (email delivery pending — link available in portal)' : ''}`);
      setInviteFor(null);
      await load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to start preboarding');
    } finally {
      setSending(false);
    }
  };

  const chip = (key: Filter, label: string, count: number) => (
    <button
      key={key}
      onClick={() => setFilter(key)}
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition
        ${filter === key ? 'bg-indigo-600 text-white shadow-sm' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'}`}
    >
      {label}
      <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${filter === key ? 'bg-white/25' : 'bg-slate-100'}`}>{count}</span>
    </button>
  );

  const deptName = (data?.meta.departments || []).find(d => d.id === deptId)?.name || '—';
  const selectedChecklist = (data?.meta.documentChecklist || []).filter(d => docSel[d.label]);

  return (
    <div className="space-y-4">
      <PbShell
        title="Start Preboarding"
        subtitle="Step 1 — invite the candidate to upload documents & fill My Profile (all candidates shown)"
        current="invitation"
        onRefresh={load}
        refreshing={loading}
      />

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        {chip('all', 'All', rows.length)}
        {chip('not_sent', 'Not Started', notSentCount)}
        {chip('sent', 'Started', sentCount)}
        <div className="relative ml-auto">
          <FiSearch className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search name, email, job…"
            className="w-56 rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100"
          />
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="min-w-full divide-y divide-slate-100 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">Candidate</th>
              <th className="px-4 py-3">Job Title</th>
              <th className="px-4 py-3">Joining Date</th>
              <th className="px-4 py-3">Invitation</th>
              <th className="px-4 py-3">Documents</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr><td colSpan={6} className="px-4 py-10 text-center text-slate-400">Loading…</td></tr>
            ) : !filtered.length ? (
              <tr><td colSpan={6} className="px-4 py-10 text-center text-slate-400">No candidates{filter !== 'all' ? ` in "${filter.replace('_', ' ')}"` : ''}.</td></tr>
            ) : filtered.map(r => (
              <tr key={r.key} className="hover:bg-indigo-50/40">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <Avatar name={r.candidateName} />
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-slate-800">{r.candidateName}</div>
                      <div className="truncate text-xs text-slate-400">{r.candidateEmail}</div>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="text-slate-700">{r.jobTitle || '—'}</div>
                  <div className="text-xs text-slate-400">{r.department || ''}</div>
                </td>
                <td className="px-4 py-3 text-slate-600">{fmtDate(r.joiningDate)}</td>
                <td className="px-4 py-3">
                  {r.invitationSent
                    ? <Pill tone="sent"><FiCheckCircle className="h-3 w-3" /> Sent {fmtDate(r.invitedAt)}</Pill>
                    : <Pill tone="not_sent"><FiClock className="h-3 w-3" /> Not Started</Pill>}
                </td>
                <td className="px-4 py-3">
                  {r.source === 'preboarding'
                    ? <div className="flex items-center gap-2"><span className="text-xs text-slate-500">{r.docsApproved}/{r.docsTotal} approved</span><DocOverallPill r={r} /></div>
                    : <span className="text-xs text-slate-300">—</span>}
                </td>
                <td className="px-4 py-3 text-right">
                  {r.invitationSent ? (
                    <span className="text-xs font-medium text-slate-400">Waiting for candidate</span>
                  ) : (
                    <button
                      onClick={() => openInvite(r)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      <FiSend className="h-3 w-3" /> Start Preboarding
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Invite popup — form (left) + email preview (right) */}
      {inviteFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => !sending && setInviteFor(null)}>
          <div className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-3 flex items-start justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-800">Start Preboarding</h3>
                <p className="text-xs text-slate-500">{inviteFor.candidateName} · {inviteFor.candidateEmail}</p>
              </div>
              <button onClick={() => setInviteFor(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><FiX className="h-4 w-4" /></button>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              {/* Left — form */}
              <div>
                <div className="mb-3 rounded-lg bg-indigo-50 px-3 py-2 text-xs text-indigo-700">
                  <FiMail className="mr-1.5 inline h-3.5 w-3.5" />
                  One standard mail goes to the candidate with the portal link — they upload documents and fill My Profile there.
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <label className="text-xs font-semibold text-slate-600">
                    Joining date {data?.meta.joiningDateRequired !== false && <span className="text-rose-500">*</span>}
                    <input type="date" value={joinDate} onChange={e => setJoinDate(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Department <span className="text-rose-500">*</span>
                    <select value={deptId} onChange={e => setDeptId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none">
                      <option value="">Select…</option>
                      {(data?.meta.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    CTC {data?.meta.ctcRequired !== false && <span className="text-rose-500">*</span>}
                    <input type="number" min="0" value={ctc} onChange={e => setCtc(e.target.value)} placeholder="LPA"
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
                  </label>
                </div>

                <div className="mt-3">
                  <div className="mb-1.5 text-xs font-semibold text-slate-600">Documents to request</div>
                  <div className="grid max-h-36 grid-cols-2 gap-1.5 overflow-y-auto rounded-lg border border-slate-200 p-2.5">
                    {(data?.meta.documentChecklist || []).map(d => (
                      <label key={d.label} className="flex items-center gap-2 text-xs text-slate-600">
                        <input type="checkbox" checked={!!docSel[d.label]} onChange={e => setDocSel(s => ({ ...s, [d.label]: e.target.checked }))}
                          className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-200" />
                        <span className="truncate">{d.label}</span>
                        <span className={`shrink-0 text-[10px] ${d.requirement === 'Required' ? 'text-rose-400' : 'text-slate-400'}`}>{d.requirement}</span>
                      </label>
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">Checklist is managed in Settings — untick anything not needed for this candidate.</p>
                </div>

                <label className="mt-3 block text-xs font-semibold text-slate-600">
                  Note to candidate (optional)
                  <textarea value={note} onChange={e => setNote(e.target.value)} rows={2}
                    placeholder="Anything extra to tell the candidate…"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
                </label>

                <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-700">
                  <FiLock className="mr-1 inline h-3 w-3" />
                  No second account is created and no password is sent — the candidate signs in with their existing candidate login.
                </div>

                <div className="mt-4 flex justify-end gap-2">
                  <button onClick={() => setInviteFor(null)} className="rounded-lg px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100">Cancel</button>
                  <button onClick={sendInvitation} disabled={sending}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
                    <FiSend className="h-3.5 w-3.5" /> {sending ? 'Starting…' : 'Start Preboarding'}
                  </button>
                </div>
              </div>

              {/* Right — email preview */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wide text-slate-500">Email preview</span>
                  <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">what the candidate receives</span>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
                  <div className="border-b border-slate-100 pb-2">
                    <div className="text-[10px] uppercase text-slate-400">Subject</div>
                    <div className="font-semibold text-slate-800">Preboarding started — action required</div>
                  </div>
                  <div className="pt-3 text-xs leading-relaxed text-slate-600">
                    <p>Dear {inviteFor.candidateName},</p>
                    <p className="mt-2">
                      Congratulations on accepting the offer for <b>{inviteFor.jobTitle || 'your role'}</b>.
                      Your preboarding has started — please sign in to the candidate portal and complete
                      the details and uploads below before your joining date.
                    </p>

                    <div className="mt-3 rounded-lg bg-slate-50 p-3">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-indigo-500">Requested profile fields</div>
                      <ul className="mt-1 space-y-0.5">
                        <li>Joining date: <b>{joinDate ? fmtDate(joinDate) : '—'}</b></li>
                        <li>Department: <b>{deptName}</b></li>
                        <li>CTC: <b>{ctc ? `${ctc} LPA` : '—'}</b></li>
                        <li>Employment type: <b>{inviteFor.employmentType || 'full-time'}</b></li>
                        <li>Work location: <b>{inviteFor.workLocation || 'As discussed'}</b></li>
                      </ul>
                    </div>

                    <div className="mt-3 rounded-lg bg-slate-50 p-3">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-indigo-500">Document checklist</div>
                      {selectedChecklist.length ? (
                        <ul className="mt-1 space-y-0.5">
                          {selectedChecklist.map(d => (
                            <li key={d.label} className="flex items-center justify-between gap-2">
                              <span className="truncate">{d.label}</span>
                              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${d.requirement === 'Required' ? 'bg-rose-100 text-rose-700' : 'bg-slate-200 text-slate-600'}`}>
                                {d.requirement}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-slate-400">No documents selected.</p>
                      )}
                    </div>

                    <p className="mt-3">
                      Portal: <b>/candidate-portal/preboarding</b> — use your existing candidate login
                      (the same account you used during recruitment). You will not receive a second account or a password.
                    </p>
                    <p className="mt-2">Joining due date: <b>{joinDate ? fmtDate(joinDate) : 'to be confirmed'}</b>.</p>
                    <p className="mt-2 text-slate-500">Questions? Reply to this email or contact your HR team — we are happy to help.</p>
                    {note && <p className="mt-2 rounded bg-indigo-50 p-2 text-indigo-700">Note from HR: {note}</p>}
                  </div>
                </div>
                <p className="mt-2 text-[11px] text-slate-400">
                  Sending is idempotent — starting twice is rejected server-side and shown as “Already started”.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
