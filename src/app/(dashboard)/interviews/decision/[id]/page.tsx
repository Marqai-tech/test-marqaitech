'use client';

/* ═══════════════════════════════════════════════════════════════════════════
   HR Hiring Decision — per hr-decision.html (2026-12).

   The INTERNAL hiring decision after reviewing completed interview rounds —
   a separate action from both the private panel feedback and HR's
   candidate-facing round feedback. Existing decision choices are PRESERVED:
     Offer · Next Round · Schedule Another · Shortlist · Hold · Reject
   (server: src/lib/interview-decision.ts HR_DECISIONS — unchanged), with:
     • Decision reason → candidate activity timeline
     • Next-round setup (date/time/duration/panel) when a next-round decision
       is chosen — round type stays automatic from the job plan
     • Hold → optional "email the candidate the decision is pending"

   Full-page route inside the existing shell. Endpoint (unchanged):
     PATCH /api/interviews  { id, action: 'hr_decision', decision, reason, nextRound, sendHoldEmail }
   ═══════════════════════════════════════════════════════════════════════════ */

import { useEffect, useState, useCallback, useMemo } from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  FiChevronRight, FiLoader, FiAlertCircle, FiCheckCircle, FiSend,
  FiCalendar, FiClock, FiMail, FiClipboard, FiMessageSquare, FiArrowRight,
  FiStar,
} from 'react-icons/fi';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { BackButton } from '@/components/hrms/BackButton';
import '../../interview-mocks.css';

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

interface PanelMember {
  id: string; userId: string; name: string; designation: string; hasFeedback?: boolean;
  feedbackRating?: number | null; feedbackRecommendation?: string | null;
}
interface PanelFeedback {
  id?: string; userId: string; memberName?: string | null; memberEmail?: string | null;
  rating?: number | null; recommendation?: string | null;
  technicalSkills?: string | null; problemSolving?: string | null; experience?: string | null;
  communication?: string | null; roleSuitability?: string | null; culturalFit?: string | null;
  strengths?: string | null; concerns?: string | null; comments?: string | null;
  customFields?: Array<{ name: string; value: string }> | string | null;
  submittedAt?: string | null;
}
interface InterviewRow {
  id: string; jobApplicationId: string; type: string; date: string;
  status: string; candidateName: string | null; candidateEmail?: string | null;
  jobTitle: string | null; round?: number | null; planTotal?: number | null;
  panelMembers?: PanelMember[]; hrDecision?: string | null;
}

const HR_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'recruiter', 'recruiter_admin'];
const CARD_CLS = 'block rounded-xl border border-slate-200 bg-white shadow-sm';
const INPUT = 'h-[34px] w-full rounded-[8px] border border-slate-300 bg-white px-2.5 text-[12px] text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-green-500 focus:ring-2 focus:ring-green-500/15';
const TEXTAREA = 'w-full rounded-[8px] border border-slate-300 bg-white px-2.5 py-2 text-[12px] text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-green-500 focus:ring-2 focus:ring-green-500/15';
const BTN_PRI = 'inline-flex items-center justify-center gap-1.5 h-[34px] px-4 rounded-[8px] bg-green-600 text-white text-[12px] font-bold hover:bg-green-700 transition disabled:opacity-50';
const BTN_GHOST = 'inline-flex items-center justify-center gap-1.5 h-[34px] px-3.5 rounded-[8px] border border-slate-300 bg-white text-slate-600 text-[12px] font-bold hover:bg-slate-50 transition disabled:opacity-50';

/* EXISTING server choices — preserved verbatim (interview-decision.ts) */
const DECISIONS: Array<{ key: string; label: string; desc: string }> = [
  { key: 'offer', label: 'Offer', desc: 'Advance the candidate to the offer stage.' },
  { key: 'next_round', label: 'Next Round', desc: 'Schedule the next planned interview; type is automatic from the job plan.' },
  { key: 'schedule_another', label: 'Schedule Another', desc: 'Book an additional interview round of the same type.' },
  { key: 'shortlist', label: 'Shortlist', desc: 'Keep the candidate shortlisted for future openings.' },
  { key: 'hold', label: 'Hold', desc: 'Keep the candidate pending. HR can email them that a decision is pending.' },
  { key: 'reject', label: 'Reject', desc: 'Close the application with the recorded reason.' },
];

const fmtDate = (d?: string | null) => d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—';

export default function HRDecisionPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const appId = params?.id || '';
  const { user } = useAuthStore();
  const isHr = HR_ROLES.includes(user?.role || '');

  const [rounds, setRounds] = useState<InterviewRow[]>([]);
  const [panelFeedback, setPanelFeedback] = useState<PanelFeedback[]>([]);
  const [loading, setLoading] = useState(true);
  const [decision, setDecision] = useState('');
  const [reason, setReason] = useState('');
  const [sendHoldEmail, setSendHoldEmail] = useState(false);
  /* next-round setup (used by next_round / schedule_another) */
  const [nextDate, setNextDate] = useState('');
  const [nextTime, setNextTime] = useState('10:00');
  const [nextDuration, setNextDuration] = useState(60);
  const [submitting, setSubmitting] = useState(false);
  /* dynamic feedback approval state (recruiter decisions routed for approval) */
  const [approvalRow, setApprovalRow] = useState<any>(null);

  const loadApproval = useCallback(async () => {
    try {
      const res = await fetch('/api/interviews/feedback-approval', { headers: getAuthHeaders() });
      if (res.ok) {
        const d = await res.json();
        const rows = (d.requests || []).filter((r: any) => (r.tiers || []).length >= 0);
        // match by the LAST round id of this application (the decision target)
        const ids = new Set<string>();
        try {
          const r2 = await fetch('/api/interviews?limit=200', { headers: getAuthHeaders() });
          if (r2.ok) { const dd = await r2.json(); (dd.data || []).filter((x: InterviewRow) => x.jobApplicationId === appId).forEach((x: InterviewRow) => ids.add(x.id)); }
        } catch {}
        const mine = (d.requests || []).filter((r: any) => ids.has(r.interviewId));
        setApprovalRow(mine.find((r: any) => r.status === 'pending') || mine[0] || null);
      }
    } catch { /* non-fatal */ }
  }, [appId]);

  const decideApproval = async (verdict: 'approve' | 'reject') => {
    if (!approvalRow) return;
    const comments = verdict === 'reject' ? (window.prompt('Rejection reason (required):') || '') : (window.prompt('Approval comments (optional):') || '');
    if (verdict === 'reject' && !comments.trim()) return;
    try {
      const res = await fetch('/api/interviews', {
        method: 'PATCH', headers: getAuthHeaders(),
        body: JSON.stringify({
          id: approvalRow.interviewId, action: 'feedback_approval_decide',
          requestId: approvalRow.id, approvalDecision: verdict, comments: comments.trim() || undefined,
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Failed to record approval');
      toast.success(d.message || `Approval recorded (${verdict})`);
      loadApproval(); load();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed to record approval'); }
  };

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/interviews?limit=200', { headers: getAuthHeaders() });
      if (res.ok) {
        const d = await res.json();
        const mine = (d.data || []).filter((x: InterviewRow) => x.jobApplicationId === appId)
          .sort((a: InterviewRow, b: InterviewRow) => (a.round || 0) - (b.round || 0));
        setRounds(mine);
      }
    } catch { toast.error('Failed to load the candidate rounds'); }
    finally { setLoading(false); }
  }, [appId]);

  /* Panel feedback review — the ACTUAL submitted feedback forms for the last
   * round, so HR reads every interviewer's rating + recommendation + notes
   * BEFORE recording the decision (next round loop / offer). */
  const lastRoundId = useMemo(() => rounds[rounds.length - 1]?.id || '', [rounds]);
  useEffect(() => {
    if (!lastRoundId) { setPanelFeedback([]); return; }
    (async () => {
      try {
        const res = await fetch(`/api/interviews/${lastRoundId}/feedback`, { headers: getAuthHeaders() });
        if (res.ok) {
          const d = await res.json();
          setPanelFeedback(Array.isArray(d.feedback) ? d.feedback : []);
        } else setPanelFeedback([]);
      } catch { setPanelFeedback([]); }
    })();
  }, [lastRoundId]);

  useEffect(() => { queueMicrotask(() => load()); queueMicrotask(() => loadApproval()); }, [load, loadApproval]);

  const completed = rounds.filter(r => r.status === 'completed');
  const planTotal = rounds[0]?.planTotal || completed.length;
  const lastRound = completed[completed.length - 1] || rounds[rounds.length - 1];
  const panelOfLast = lastRound?.panelMembers || [];
  const feedbackIn = panelOfLast.filter(p => p.hasFeedback).length;
  const roundFeedbackSent = !!(lastRound as any)?.finalFeedback;
  const candidateName = rounds[0]?.candidateName || 'Candidate';
  const jobTitle = rounds[0]?.jobTitle || '—';

  const needsNextRoundSetup = decision === 'next_round' || decision === 'schedule_another';

  const submit = async () => {
    if (!decision) { toast.error('Choose an HR decision'); return; }
    const nextRound = needsNextRoundSetup
      ? { date: nextDate, time: nextTime, duration: nextDuration }
      : undefined;
    if (needsNextRoundSetup && !nextDate) { toast.error('Pick the next interview date'); return; }
    setSubmitting(true);
    try {
      const res = await fetch('/api/interviews', {
        method: 'PATCH', headers: getAuthHeaders(),
        body: JSON.stringify({
          id: lastRound?.id, action: 'hr_decision',
          decision, reason: reason.trim() || undefined,
          nextRound, sendHoldEmail: decision === 'hold' ? sendHoldEmail : undefined,
        }),
      });
      const d = await res.json();
      if (res.status === 202 && d.code === 'FEEDBACK_APPROVAL_REQUIRED') {
        toast.success('Decision sent for approval — the configured approver chain will sign it. It executes automatically once approved.');
        loadApproval();
        return;
      }
      if (!res.ok) throw new Error(d.error || 'Failed to record decision');
      toast.success(`Decision recorded: ${decision.replace(/_/g, ' ')}${d.newInterviewId ? ' — next round created' : ''}`);
      router.push(`/interviews/candidate/${appId}`);
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed to record decision'); }
    finally { setSubmitting(false); }
  };

  if (loading) {
    return <div className="flex items-center gap-2 py-16 text-slate-400"><FiLoader className="h-4 w-4 animate-spin" /> <span className="text-[12px] font-semibold">Loading the candidate rounds…</span></div>;
  }

  if (rounds.length === 0 || !isHr) {
    return (
      <div className="min-w-0 flex-1">
        <div className="mb-3 flex items-center gap-2 text-[11px] font-semibold text-slate-400"><BackButton fallbackHref="/interviews" /> Recruitment <FiChevronRight className="h-3 w-3" /> Interview Management <FiChevronRight className="h-3 w-3" /> HR decision</div>
        <div className={`${CARD_CLS} p-8 text-center`}>
          <FiAlertCircle className="mx-auto h-8 w-8 text-amber-400" />
          <p className="mt-2 text-[13px] font-bold text-amber-700">{rounds.length === 0 ? 'No interview rounds found for this candidate' : 'Only HR/Admin can record the hiring decision'}</p>
          <button className={`${BTN_GHOST} mt-4`} onClick={() => router.push('/interviews')}>Back to Interview Management</button>
        </div>
      </div>
    );
  }

  return (
    <div className="interview-mock fullmain">
      {/* header */}
      <div className="mb-4">
        <div className="mb-1 flex items-center gap-2 text-[11px] font-semibold text-slate-400">
          <BackButton fallbackHref="/interviews" /> Recruitment <FiChevronRight className="h-3 w-3" /> Interview Management <FiChevronRight className="h-3 w-3" /> HR decision
        </div>
        <h1 className="text-xl font-extrabold tracking-tight text-slate-900">Record HR decision</h1>
        <p className="mt-1 text-[12px] text-slate-500">Set the candidate’s hiring stage after reviewing completed interview rounds.</p>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-5">
          {/* candidate summary */}
          <section className={CARD_CLS}>
            <div className="grid grid-cols-2 gap-2.5 p-4 sm:grid-cols-4">
              {[
                { l: 'Candidate', v: candidateName },
                { l: 'Role', v: jobTitle },
                { l: 'Rounds', v: `${completed.length}${planTotal ? ` of ${planTotal}` : ''} complete` },
                { l: 'Panel feedback', v: `${feedbackIn} of ${panelOfLast.length} received` },
              ].map(x => (
                <div key={x.l} className="rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2">
                  <p className="text-[9px] font-extrabold uppercase tracking-wide text-slate-400">{x.l}</p>
                  <p className="text-[11.5px] font-bold text-slate-800">{x.v}</p>
                </div>
              ))}
            </div>
            {roundFeedbackSent && (
              <p className="border-t border-slate-100 px-4 py-2 text-[10.5px] font-semibold text-green-700">Round feedback sent to the candidate ✓</p>
            )}
            {/* ─── Dynamic feedback approval status (recruiter decisions) ─── */}
            {approvalRow && (
              <div className={`border-t border-slate-100 px-4 py-3 ${approvalRow.status === 'pending' ? 'bg-amber-50/70' : approvalRow.status === 'approved' ? 'bg-emerald-50/70' : 'bg-red-50/70'}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11.5px] font-extrabold text-slate-800">
                      {approvalRow.status === 'pending'
                        ? `Decision "${String(approvalRow.action || '').replace(/_/g, ' ')}" awaiting approval — Tier ${approvalRow.currentTier} (${approvalRow.currentTierLabel})`
                        : approvalRow.status === 'approved'
                          ? `Decision "${String(approvalRow.action || '').replace(/_/g, ' ')}" approved & executed ✓`
                          : `Decision "${String(approvalRow.action || '').replace(/_/g, ' ')}" request rejected ✕`}
                    </p>
                    <p className="text-[10.5px] text-slate-500">
                      Requested by {approvalRow.requestedByName || 'recruiter'} · chain: {(approvalRow.tiers || []).map((t: any, i: number) => `${i + 1}. ${t.label || t.approverType}`).join(' → ')}
                      {approvalRow.status === 'pending' ? ' — nothing is applied until every tier approves.' : ''}
                    </p>
                  </div>
                  {approvalRow.status === 'pending' && approvalRow.canDecide && (
                    <div className="flex items-center gap-2">
                      <button onClick={() => decideApproval('approve')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700">Approve Tier {approvalRow.currentTier}</button>
                      <button onClick={() => decideApproval('reject')} className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-[11px] font-bold text-red-600 hover:bg-red-50">Reject</button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Panel feedback review — read every interviewer's submitted form
              before recording the decision (next round loop / offer) */}
          <section className={CARD_CLS}>
            <header className="border-b border-slate-100 px-4 py-3">
              <h2 className="text-[13px] font-extrabold text-slate-900">Panel feedback review — Round {lastRound?.round || rounds.length}</h2>
              <p className="text-[10.5px] text-slate-500">The interviewers' private assessment forms for the latest round. Review them, then record the decision below.</p>
            </header>
            <div className="divide-y divide-slate-100">
              {panelFeedback.length === 0 && (
                <p className="px-4 py-3 text-[11.5px] text-slate-500">No interviewer feedback submitted yet for this round. Once the interview ends, each panel member fills their feedback form — it lands here for your review.</p>
              )}
              {panelFeedback.map((f, idx) => (
                <article key={f.id || idx} className="px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-[9px] font-extrabold text-slate-600">
                        {(f.memberName || f.memberEmail || 'P').slice(0, 2).toUpperCase()}
                      </span>
                      <div>
                        <p className="text-[12px] font-bold text-slate-800">{f.memberName || f.memberEmail || 'Panel member'}</p>
                        {f.submittedAt && <p className="text-[9.5px] text-slate-400">Submitted {new Date(f.submittedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {f.rating != null && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-extrabold text-amber-700 ring-1 ring-amber-200">
                          <FiStar className="h-3 w-3" /> {f.rating}/5
                        </span>
                      )}
                      {f.recommendation && (
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ring-1 ${
                          ['strong_hire', 'hire', 'next_round'].includes(String(f.recommendation)) ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                          : String(f.recommendation) === 'reject' ? 'bg-rose-50 text-rose-700 ring-rose-200'
                          : 'bg-slate-100 text-slate-600 ring-slate-200'}`}>
                          {String(f.recommendation).replace(/_/g, ' ')}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {([
                      ['Technical', f.technicalSkills], ['Problem solving', f.problemSolving],
                      ['Experience', f.experience], ['Communication', f.communication],
                      ['Role fit', f.roleSuitability], ['Cultural fit', f.culturalFit],
                    ] as Array<[string, string | null | undefined]>).filter(([, v]) => v).map(([label, v]) => (
                      <span key={label} className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold text-slate-600">{label}: {String(v).replace(/_/g, ' ')}</span>
                    ))}
                  </div>
                  {(f.strengths || f.concerns || f.comments) && (
                    <div className="mt-2 space-y-1.5">
                      {f.strengths && <p className="text-[11px] leading-relaxed text-slate-600"><b className="text-emerald-700">Strengths:</b> {f.strengths}</p>}
                      {f.concerns && <p className="text-[11px] leading-relaxed text-slate-600"><b className="text-rose-700">Concerns:</b> {f.concerns}</p>}
                      {f.comments && <p className="text-[11px] leading-relaxed text-slate-600"><b className="text-slate-700">Notes:</b> {f.comments}</p>}
                    </div>
                  )}
                  {Array.isArray(f.customFields) && f.customFields.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {f.customFields.map((cf: { name: string; value: string }) => (
                        <span key={cf.name} className="rounded-full border border-dashed border-slate-300 px-2 py-0.5 text-[10px] font-bold text-slate-500">{cf.name}: {cf.value}</span>
                      ))}
                    </div>
                  )}
                </article>
              ))}
            </div>
          </section>

          {/* decision choices */}
          <section className={CARD_CLS}>
            <header className="border-b border-slate-100 px-4 py-3">
              <h2 className="text-[13px] font-extrabold text-slate-900">Choose an HR decision</h2>
              <p className="text-[10.5px] text-slate-500">This updates the candidate’s recruitment stage.</p>
            </header>
            <div className="grid grid-cols-1 gap-2 p-4 sm:grid-cols-2">
              {DECISIONS.map(d => (
                <button key={d.key} onClick={() => setDecision(d.key)}
                  className={`rounded-lg border p-3 text-left transition ${decision === d.key ? 'border-green-400 bg-green-50/70' : 'border-slate-200 bg-white hover:border-green-300'}`}>
                  <b className="block text-[12px] font-bold text-slate-900">{d.label}</b>
                  <span className="mt-0.5 block text-[10.5px] leading-snug text-slate-500">{d.desc}</span>
                </button>
              ))}
            </div>
          </section>

          {/* reason */}
          <section className={CARD_CLS}>
            <header className="border-b border-slate-100 px-4 py-3"><h2 className="text-[13px] font-extrabold text-slate-900">Decision reason</h2></header>
            <div className="p-4">
              <label className="block">
                <span className="mb-1 block text-[10px] font-extrabold uppercase tracking-wide text-slate-400">Reason · added to candidate activity timeline</span>
                <textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} className={TEXTAREA}
                  placeholder="Why this decision — visible on the candidate’s activity timeline." />
              </label>
            </div>
          </section>

          {/* next round setup */}
          {needsNextRoundSetup && (
            <section className={CARD_CLS}>
              <header className="border-b border-slate-100 px-4 py-3">
                <h2 className="text-[13px] font-extrabold text-slate-900">Next round setup</h2>
                <p className="text-[10.5px] text-slate-500">Round type is inherited from the job’s interview plan.</p>
              </header>
              <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3">
                <label>
                  <span className="mb-1 block text-[10px] font-extrabold uppercase tracking-wide text-slate-400">Next interview date *</span>
                  <input type="date" min={new Date().toISOString().slice(0, 10)} value={nextDate} onChange={e => setNextDate(e.target.value)} className={INPUT} />
                </label>
                <label>
                  <span className="mb-1 block text-[10px] font-extrabold uppercase tracking-wide text-slate-400">Time</span>
                  <input type="time" value={nextTime} onChange={e => setNextTime(e.target.value)} className={INPUT} />
                </label>
                <label>
                  <span className="mb-1 block text-[10px] font-extrabold uppercase tracking-wide text-slate-400">Duration</span>
                  <select value={nextDuration} onChange={e => setNextDuration(Number(e.target.value))} className={INPUT}>
                    {[30, 45, 60, 90].map(x => <option key={x} value={x}>{x} minutes</option>)}
                  </select>
                </label>
              </div>
              <p className="px-4 pb-4 text-[10.5px] text-slate-400">The panel for the next round is confirmed via the scheduling flow — invites go out from here.</p>
            </section>
          )}

          {/* hold email */}
          {decision === 'hold' && (
            <section className={CARD_CLS}>
              <div className="flex items-center gap-3 p-4">
                <FiMail className="h-4 w-4 shrink-0 text-slate-500" />
                <label className="flex items-center gap-2.5 text-[12px] font-semibold text-slate-700">
                  <input type="checkbox" checked={sendHoldEmail} onChange={e => setSendHoldEmail(e.target.checked)} className="h-4 w-4 accent-green-600" />
                  Email the candidate that their decision is pending
                </label>
              </div>
            </section>
          )}

          {/* actions */}
          <div className="flex flex-wrap gap-2">
            <button className={BTN_GHOST} onClick={() => router.push(`/interviews/candidate/${appId}`)}>Cancel</button>
            <button className={BTN_PRI} onClick={submit} disabled={submitting || !decision || (needsNextRoundSetup && !nextDate)}>
              {submitting ? <><FiLoader className="h-3.5 w-3.5 animate-spin" /> Recording…</> : <><FiClipboard className="h-3.5 w-3.5" /> Record decision</>}
            </button>
          </div>
        </div>

        {/* rails */}
        <aside className="space-y-4 xl:sticky xl:top-4 xl:self-start">
          <div className={CARD_CLS}>
            <div className="border-b border-slate-100 px-4 py-3"><h3 className="text-[12.5px] font-extrabold text-slate-900">Decision rules</h3></div>
            <div className="divide-y divide-slate-50">
              {DECISIONS.map(d => (
                <div key={d.key} className="px-4 py-2.5">
                  <p className="text-[11px] font-extrabold text-slate-800">{d.label}</p>
                  <p className="text-[10px] leading-relaxed text-slate-500">{d.desc}</p>
                </div>
              ))}
            </div>
          </div>
          <div className={CARD_CLS}>
            <div className="px-4 py-3">
              <button className="flex w-full items-center justify-between text-[11.5px] font-bold text-green-700 hover:underline"
                onClick={() => lastRound && router.push(`/interviews/feedback/${lastRound.id}`)}>
                <span className="inline-flex items-center gap-1.5"><FiMessageSquare className="h-3.5 w-3.5" /> Open candidate-facing round feedback</span> <FiArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
