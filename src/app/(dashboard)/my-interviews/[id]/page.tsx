'use client';

/* ═══════════════════════════════════════════════════════════════════════════
   My Interview — the interviewer's LIVE interview session page.

   The missing "next process after accepting the invite" — one page for the
   assigned panel member:
     • Full interview details (candidate, role, round, mode, join link,
       instructions, evaluation areas, panel + acceptance, both deadlines)
     • Session lifecycle stepper:
         Invited → Accepted → In progress → Completed → Feedback submitted
     • Lifecycle actions:
         Accept invite        (pending confirmation)
         Start interview      (status scheduled/rescheduled + time arrived)
         End interview        (status in_progress) → completed
         Open feedback form   (completed, feedback not yet submitted)
     • The Start/End buttons call PATCH /api/interviews with the new
       start_interview / end_interview actions — the status moves
       scheduled → in_progress → completed and HR sees each stage live.

   Endpoints:
     GET  /api/interviews?scope=mine          interview + panel + my row
     POST /api/interviews/[id]/accept-decline  accept / decline
     PATCH /api/interviews { id, action: 'start_interview' | 'end_interview' }
     →    /my-interviews/feedback/[id]         the feedback form
   ═══════════════════════════════════════════════════════════════════════════ */

import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  FiChevronRight, FiLoader, FiAlertCircle, FiCalendar, FiClock, FiVideo,
  FiMapPin, FiPhone, FiUsers, FiPlay, FiSquare, FiFileText, FiCheckCircle,
  FiRefreshCw, FiUser, FiList, FiLock,
} from 'react-icons/fi';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { BackButton } from '@/components/hrms/BackButton';
import '../../interviews/interview-mocks.css';

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

interface PanelMember {
  id: string; userId: string; name: string; email: string; designation: string;
  confirmationStatus: 'pending' | 'accepted' | 'declined' | 'requested_reschedule' | string;
  reason?: string | null; hasFeedback?: boolean;
  feedbackRating?: number | null; feedbackRecommendation?: string | null; isMe?: boolean;
}
interface MyInterview {
  id: string; jobApplicationId: string; type: string; date: string; time: string | null;
  duration: number | null; location: string | null; meetingUrl: string | null;
  status: string; candidateName: string | null; candidateEmail: string | null;
  jobTitle: string | null; round?: number | null; planTotal?: number | null; mode?: string | null;
  panelMembers?: PanelMember[]; instructions?: string | null; evaluationAreas?: string | null;
  confirmationDeadline?: string | null; feedbackDeadline?: string | null;
  startedAt?: string | null; endedAt?: string | null;
}

const CARD_CLS = 'block rounded-xl border border-slate-200 bg-white shadow-sm';
const BTN_PRI = 'inline-flex items-center justify-center gap-1.5 h-[34px] px-4 rounded-[8px] bg-green-600 text-white text-[12px] font-bold hover:bg-green-700 transition disabled:opacity-50';
const BTN_DANGER = 'inline-flex items-center justify-center gap-1.5 h-[34px] px-4 rounded-[8px] bg-rose-600 text-white text-[12px] font-bold hover:bg-rose-700 transition disabled:opacity-50';
const BTN_GHOST = 'inline-flex items-center justify-center gap-1.5 h-[34px] px-3.5 rounded-[8px] border border-slate-300 bg-white text-slate-600 text-[12px] font-bold hover:bg-slate-50 transition disabled:opacity-50';

const INTERVIEW_EARLY_GRACE_MS = 2 * 60 * 1000;
const timeArrived = (i: MyInterview): boolean => {
  if (!i.date || !i.time || !/^\d{1,2}:\d{2}/.test(i.time)) return false;
  const isoDay = i.date.slice(0, 10);
  const [y, mo, da] = isoDay.split('-').map(Number);
  const [h, m] = i.time.split(':').map(Number);
  if (!y || !mo || !da || Number.isNaN(h) || Number.isNaN(m)) return false;
  const start = new Date(Date.UTC(y, mo - 1, da, h, m, 0, 0));
  if (Number.isNaN(start.getTime())) return false;
  return start.getTime() - Date.now() <= INTERVIEW_EARLY_GRACE_MS;
};

const fmtDate = (d?: string | null) => d ? new Date(d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const fmtTime = (t?: string | null) => {
  if (!t) return '—';
  const [h, m] = t.split(':').map(Number);
  if (Number.isNaN(h)) return t;
  const ampm = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m || 0).padStart(2, '0')} ${ampm}`;
};
const fmtDateTime = (d?: string | null) => d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

const STATUS_META: Record<string, { label: string; cls: string }> = {
  scheduled: { label: 'Scheduled', cls: 'bg-blue-50 text-blue-700 ring-1 ring-blue-200' },
  rescheduled: { label: 'Rescheduled', cls: 'bg-blue-50 text-blue-700 ring-1 ring-blue-200' },
  in_progress: { label: 'In progress', cls: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200' },
  completed: { label: 'Completed', cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' },
  cancelled: { label: 'Cancelled', cls: 'bg-slate-100 text-slate-500 ring-1 ring-slate-200' },
};

export default function MyInterviewDetailPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const interviewId = params?.id || '';
  const { user } = useAuthStore();

  const [iv, setIv] = useState<MyInterview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/interviews?scope=mine&limit=200', { headers: getAuthHeaders() });
      if (res.ok) {
        const d = await res.json();
        const row = (d.data || []).find((x: MyInterview) => x.id === interviewId) || null;
        setIv(row);
        if (!row) toast.error('This interview is not in your assignments');
      } else { toast.error('Failed to load the interview'); }
    } catch { toast.error('Failed to load the interview'); }
    finally { setLoading(false); }
  }, [interviewId]);

  useEffect(() => { queueMicrotask(() => load()); }, [load]);

  const myRow = (iv?.panelMembers || []).find(p => p.email === user?.email || p.userId === user?.id || p.isMe);
  const myStatus = String(myRow?.confirmationStatus || 'pending');

  /* ─── Actions ─── */
  const respond = async (action: 'accept' | 'decline', reason?: string) => {
    if (!iv) return;
    if (action === 'decline' && !(reason || '').trim()) { toast.error('A reason is required when declining'); return; }
    setBusy('respond');
    try {
      const res = await fetch(`/api/interviews/${iv.id}/accept-decline`, {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ action, reason: reason || undefined, userId: user?.id }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Action failed');
      toast.success(action === 'accept' ? 'Invite accepted' : 'Invite declined');
      await load();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Action failed'); }
    finally { setBusy(null); }
  };

  const lifecycle = async (action: 'start_interview' | 'end_interview') => {
    if (!iv) return;
    setBusy(action);
    try {
      const res = await fetch('/api/interviews', {
        method: 'PATCH', headers: getAuthHeaders(),
        body: JSON.stringify({ id: iv.id, action }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Action failed');
      toast.success(action === 'start_interview' ? 'Interview started — it is now in progress' : 'Interview ended — complete your feedback form');
      await load();
      if (action === 'end_interview') router.push(`/my-interviews/feedback/${iv.id}`);
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Action failed'); }
    finally { setBusy(null); }
  };

  if (loading) {
    return <div className="flex items-center gap-2 py-16 text-slate-400"><FiLoader className="h-4 w-4 animate-spin" /> <span className="text-[12px] font-semibold">Loading the interview…</span></div>;
  }

  if (!iv) {
    return (
      <div className="min-w-0 flex-1">
        <div className="mb-3 flex items-center gap-2 text-[11px] font-semibold text-slate-400"><BackButton fallbackHref="/my-interviews" /> Recruitment <FiChevronRight className="h-3 w-3" /> My Interviews</div>
        <div className={`${CARD_CLS} p-8 text-center`}>
          <FiAlertCircle className="mx-auto h-8 w-8 text-amber-400" />
          <p className="mt-2 text-[13px] font-bold text-amber-700">This interview is not in your assignments</p>
          <button className={`${BTN_GHOST} mt-4`} onClick={() => router.push('/my-interviews')}>Back to My Interviews</button>
        </div>
      </div>
    );
  }

  const status = String(iv.status);
  const statusMeta = STATUS_META[status] || { label: status, cls: 'bg-slate-100 text-slate-500 ring-1 ring-slate-200' };
  const typeLabel = iv.type === 'technical' ? 'Technical Interview' : iv.type === 'hr' ? 'HR Interview' : iv.type === 'ai' ? 'AI Interview' : 'Panel Interview';
  const evalAreas: string[] = (() => {
    try {
      const raw = iv.evaluationAreas;
      if (!raw) return [];
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch { return []; }
  })();

  /* Lifecycle stage for the stepper: 1 invited · 2 accepted · 3 in progress · 4 completed · 5 feedback submitted */
  const accepted = ['accepted', 'tentative'].includes(myStatus);
  const stage = myRow?.hasFeedback ? 5
    : status === 'completed' ? 4
    : status === 'in_progress' ? 3
    : accepted ? 2
    : 1;

  const canStart = (status === 'scheduled' || status === 'rescheduled') && accepted && timeArrived(iv);
  const canEnd = status === 'in_progress';
  // USER RULE: feedback unlocks ONLY after the interview call ends (status 'completed').
  const canFeedback = status === 'completed'
    && !myRow?.hasFeedback && !['declined', 'replaced', 'requested_reschedule'].includes(myStatus);
  const feedbackLocked = !['declined', 'replaced', 'requested_reschedule'].includes(myStatus)
    && ['scheduled', 'rescheduled', 'in_progress'].includes(status) && !myRow?.hasFeedback;

  const modeTxt = iv.mode === 'onsite' ? 'In-Person' : iv.mode === 'phone' ? 'Phone call' : 'Video (online)';

  return (
    <div className="interview-mock fullmain">
      {/* header */}
      <div className="pagecrumb"><span>Recruitment &nbsp;›&nbsp; My Interviews &nbsp;›&nbsp; Interview session</span><BackButton fallbackHref="/my-interviews" /></div>
      <div className="fulltitle">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-extrabold tracking-tight text-slate-900">{typeLabel} — Round {iv.round}{iv.planTotal ? ` of ${iv.planTotal}` : ''}</h1>
            <p className="mt-1 text-[12px] text-slate-500">{iv.candidateName} · {iv.jobTitle} · {fmtDate(iv.date)} at {fmtTime(iv.time)}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[10.5px] font-extrabold ${statusMeta.cls}`}>
              {status === 'in_progress' && <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" /><span className="relative inline-flex h-2 w-2 rounded-full bg-amber-500" /></span>}
              {statusMeta.label}
            </span>
            <button onClick={() => load()} className={BTN_GHOST} title="Reload"><FiRefreshCw className={loading ? 'animate-spin' : ''} /> Refresh</button>
          </div>
        </div>
      </div>

      <div className="fullgrid">
        <div className="min-w-0 space-y-5">
          {/* Lifecycle stepper */}
          <section className={CARD_CLS}>
            <header className="border-b border-slate-100 px-4 py-3">
              <h2 className="text-[13px] font-extrabold text-slate-900">Session lifecycle</h2>
              <p className="text-[10.5px] text-slate-500">Accept the invite → start the interview at its time → end it → submit your feedback to HR.</p>
            </header>
            <div className="px-4 py-4">
              <ol className="flex flex-wrap items-center gap-1">
                {[
                  { n: 1, label: 'Invited' },
                  { n: 2, label: 'Accepted' },
                  { n: 3, label: 'In progress' },
                  { n: 4, label: 'Completed' },
                  { n: 5, label: 'Feedback submitted' },
                ].map((s, i) => (
                  <li key={s.n} className="flex items-center gap-1">
                    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10.5px] font-bold ${stage >= s.n ? 'bg-green-600 text-white' : 'bg-slate-100 text-slate-500'}`}>
                      {stage > s.n ? <FiCheckCircle className="h-3 w-3" /> : <span>{s.n}</span>}{s.label}
                    </span>
                    {i < 4 && <FiChevronRight className="h-3 w-3 text-slate-300" />}
                  </li>
                ))}
              </ol>
              {(iv.startedAt || iv.endedAt) && (
                <p className="mt-2.5 text-[10.5px] text-slate-500">
                  {iv.startedAt && <>Started {fmtDateTime(iv.startedAt)}</>}{iv.startedAt && iv.endedAt && ' · '}{iv.endedAt && <>Ended {fmtDateTime(iv.endedAt)}</>}
                </p>
              )}
            </div>
          </section>

          {/* Action bar — what the interviewer does next */}
          <section className={CARD_CLS}>
            <header className="border-b border-slate-100 px-4 py-3">
              <h2 className="text-[13px] font-extrabold text-slate-900">Your next action</h2>
              <p className="text-[10.5px] text-slate-500">Based on the interview stage and your acceptance.</p>
            </header>
            <div className="flex flex-wrap items-center gap-2 px-4 py-4">
              {myStatus === 'pending' && (
                <>
                  <button className={BTN_PRI} disabled={busy === 'respond'} onClick={() => respond('accept')}>
                    {busy === 'respond' ? 'Saving…' : <><FiCheckCircle className="h-3.5 w-3.5" /> Accept interview invite</>}
                  </button>
                  <button className={BTN_DANGER} disabled={busy === 'respond'}
                    onClick={() => { const r = window.prompt('Decline reason (required):') || ''; respond('decline', r); }}>
                    Decline
                  </button>
                  <button className={BTN_GHOST} onClick={() => router.push(`/interviews/${iv.id}/request-time`)}>Request new time</button>
                </>
              )}
              {myStatus === 'requested_reschedule' && (
                <p className="text-[11.5px] font-semibold text-amber-700">You requested a new time — HR will reschedule the interview.</p>
              )}
              {myStatus === 'declined' && (
                <p className="text-[11.5px] font-semibold text-slate-500">You declined this interview — no further action needed.</p>
              )}
              {accepted && canStart && (
                <button className={BTN_PRI} disabled={busy === 'start_interview'} onClick={() => lifecycle('start_interview')}>
                  {busy === 'start_interview' ? 'Starting…' : <><FiPlay className="h-3.5 w-3.5" /> Start interview</>}
                </button>
              )}
              {accepted && canEnd && (
                <button className={BTN_DANGER} disabled={busy === 'end_interview'} onClick={() => lifecycle('end_interview')}>
                  {busy === 'end_interview' ? 'Ending…' : <><FiSquare className="h-3.5 w-3.5" /> End interview</>}
                </button>
              )}
              {accepted && status === 'in_progress' && (
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold text-amber-700">
                  <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" /><span className="relative inline-flex h-2 w-2 rounded-full bg-amber-500" /></span>
                  Interview is live — end it when the session finishes, then fill your feedback form.
                </span>
              )}
              {accepted && (status === 'scheduled' || status === 'rescheduled') && !timeArrived(iv) && (
                <p className="text-[11.5px] text-slate-500"><FiClock className="mr-1 inline h-3.5 w-3.5" /> The interview opens at its scheduled time ({fmtDate(iv.date)} {fmtTime(iv.time)}) — come back here to start it.</p>
              )}
              {canFeedback && (
                <button className={BTN_PRI} onClick={() => router.push(`/my-interviews/feedback/${iv.id}`)}>
                  <FiFileText className="h-3.5 w-3.5" /> Open feedback form →
                </button>
              )}
              {myRow?.hasFeedback && (
                <button className={BTN_GHOST} onClick={() => router.push(`/my-interviews/feedback/${iv.id}`)}>
                  <FiFileText className="h-3.5 w-3.5" /> View submitted feedback
                </button>
              )}
              {feedbackLocked && (
                <button
                  disabled
                  title="Locked — feedback unlocks when the interview call ends"
                  className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-[11.5px] font-bold text-slate-400 opacity-60 blur-[0.5px]"
                >
                  <FiFileText className="h-3.5 w-3.5" /> Open feedback form →
                </button>
              )}
              {myRow?.hasFeedback && (
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold text-emerald-700"><FiCheckCircle className="h-3.5 w-3.5" /> Your feedback is with HR for review.</span>
              )}
            </div>
          </section>

          {/* Interview details */}
          <section className={CARD_CLS}>
            <header className="border-b border-slate-100 px-4 py-3">
              <h2 className="text-[13px] font-extrabold text-slate-900">Interview details</h2>
              <p className="text-[10.5px] text-slate-500">Everything about this session.</p>
            </header>
            <div className="grid grid-cols-1 gap-2.5 p-4 sm:grid-cols-2 lg:grid-cols-3">
              {[
                { l: 'Candidate', v: iv.candidateName || '—' },
                { l: 'Role', v: iv.jobTitle || '—' },
                { l: 'Round', v: `Round ${iv.round}${iv.planTotal ? ` of ${iv.planTotal}` : ''}` },
                { l: 'Type', v: typeLabel },
                { l: 'Mode', v: modeTxt },
                { l: 'Date & time', v: `${fmtDate(iv.date)} · ${fmtTime(iv.time)}` },
                { l: 'Duration', v: iv.duration ? `${iv.duration} minutes` : '—' },
                { l: 'Panel confirm by', v: fmtDateTime(iv.confirmationDeadline) },
                { l: 'Feedback due by', v: fmtDateTime(iv.feedbackDeadline) },
              ].map(x => (
                <div key={x.l} className="rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2">
                  <p className="text-[9px] font-extrabold uppercase tracking-wide text-slate-400">{x.l}</p>
                  <p className="text-[11.5px] font-bold text-slate-800">{x.v}</p>
                </div>
              ))}
            </div>
            <div className="space-y-2 border-t border-slate-100 px-4 py-3">
              {iv.mode !== 'onsite' && iv.meetingUrl && (
                <p className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-slate-700"><FiVideo className="h-3.5 w-3.5 shrink-0 text-green-600" />
                  Join link: <a href={iv.meetingUrl} target="_blank" rel="noreferrer" className="font-bold text-green-700 underline">{iv.meetingUrl}</a>
                </p>
              )}
              {iv.mode === 'onsite' && iv.location && (
                <p className="flex items-center gap-1.5 text-[11.5px] text-slate-700"><FiMapPin className="h-3.5 w-3.5 text-green-600" /> Location: <b>{iv.location}</b></p>
              )}
              {iv.mode === 'phone' && (
                <p className="flex items-center gap-1.5 text-[11.5px] text-slate-700"><FiPhone className="h-3.5 w-3.5 text-green-600" /> You will call the candidate on their registered mobile number.</p>
              )}
              {iv.instructions && (
                <p className="text-[11.5px] leading-relaxed text-slate-600"><b className="text-slate-800">Instructions:</b> {iv.instructions}</p>
              )}
              {evalAreas.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-extrabold uppercase tracking-wide text-slate-400">Evaluate on</span>
                  {evalAreas.map(a => <span key={a} className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10.5px] font-bold text-slate-600">{a}</span>)}
                </div>
              )}
            </div>
          </section>

          {/* Panel */}
          <section className={CARD_CLS}>
            <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <div><h2 className="text-[13px] font-extrabold text-slate-900">Panel & acceptance</h2>
                <p className="text-[10.5px] text-slate-500"><FiLock className="mr-0.5 inline h-3 w-3" /> Feedback stays private to HR and the panel lead.</p></div>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-500"><FiUsers className="h-3.5 w-3.5" /> {(iv.panelMembers || []).length} member{(iv.panelMembers || []).length === 1 ? '' : 's'}</span>
            </header>
            <div className="divide-y divide-slate-50">
              {(iv.panelMembers || []).map(p => {
                const st = String(p.confirmationStatus);
                const stMeta = st === 'accepted' ? { l: 'Accepted', c: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' }
                  : st === 'declined' ? { l: 'Declined', c: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200' }
                  : st === 'requested_reschedule' ? { l: 'Reschedule requested', c: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200' }
                  : { l: 'Pending', c: 'bg-slate-100 text-slate-500 ring-1 ring-slate-200' };
                const isMeRow = (p.email || '').toLowerCase() === String(user?.email || '').toLowerCase() || p.isMe;
                return (
                  <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                    <div>
                      <p className="text-[12px] font-bold text-slate-800">{p.name}{isMeRow ? ' (you)' : ''}</p>
                      <p className="text-[10.5px] text-slate-500">{p.designation || '—'}{p.email ? ` · ${p.email}` : ''}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {p.hasFeedback && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-emerald-200">Feedback {p.feedbackRating ? `· ${p.feedbackRating}/5` : 'submitted'}</span>}
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${stMeta.c}`}>{stMeta.l}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        {/* rails */}
        <aside className="space-y-4 xl:sticky xl:top-4 xl:self-start">
          <div className={CARD_CLS}>
            <div className="border-b border-slate-100 px-4 py-3"><h3 className="text-[12.5px] font-extrabold text-slate-900">How the flow works</h3></div>
            <div className="space-y-2 px-4 py-3 text-[10.5px] leading-relaxed text-slate-500">
              <p className="flex gap-1.5"><FiList className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" /><span><b className="text-slate-700">1.</b> HR schedules the interview and invites the panel.</span></p>
              <p className="flex gap-1.5"><FiList className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" /><span><b className="text-slate-700">2.</b> You accept the invite here.</span></p>
              <p className="flex gap-1.5"><FiList className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" /><span><b className="text-slate-700">3.</b> At the scheduled time, press <b className="text-slate-700">Start interview</b> — the session is marked in progress.</span></p>
              <p className="flex gap-1.5"><FiList className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" /><span><b className="text-slate-700">4.</b> When it finishes, press <b className="text-slate-700">End interview</b> — the round is completed.</span></p>
              <p className="flex gap-1.5"><FiList className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" /><span><b className="text-slate-700">5.</b> Fill the <b className="text-slate-700">feedback form</b> — it goes to HR, who reviews it and decides the next round or the offer.</span></p>
            </div>
          </div>
          <div className={CARD_CLS}>
            <div className="border-b border-slate-100 px-4 py-3"><h3 className="text-[12.5px] font-extrabold text-slate-900">Shortcuts</h3></div>
            <div className="divide-y divide-slate-50">
              <button className="flex w-full items-center justify-between px-4 py-2.5 text-[11.5px] font-bold text-green-700 hover:underline" onClick={() => router.push('/my-interviews')}>
                <span className="inline-flex items-center gap-1.5"><FiCalendar className="h-3.5 w-3.5" /> My Interviews board</span> <FiChevronRight className="h-3.5 w-3.5" />
              </button>
              <button className="flex w-full items-center justify-between px-4 py-2.5 text-[11.5px] font-bold text-green-700 hover:underline" onClick={() => router.push(`/interviews/candidate/${iv.jobApplicationId}`)}>
                <span className="inline-flex items-center gap-1.5"><FiUser className="h-3.5 w-3.5" /> Candidate profile</span> <FiChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
