'use client';

import { useState, useEffect } from 'react';
import { FiCalendar, FiClock, FiVideo, FiMapPin, FiCheck, FiX, FiRefreshCw, FiUser, FiAlertCircle, FiAward } from 'react-icons/fi';
import toast from 'react-hot-toast';
import CandidatePortalNav, { fetchPortalState, type PortalState } from '@/components/candidate-portal/CandidatePortalNav';

export default function CandidateInterviewsPage() {
  const [interviews, setInterviews] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [responding, setResponding] = useState<string | null>(null);
  const [portalState, setPortalState] = useState<PortalState | null>(null);

  // Dynamic round label — maps every interview type; falls back to a readable
  // form of the raw type so no round is ever mislabeled as "Panel Interview".
  const typeLabel = (t: string) => {
    const map: Record<string, string> = {
      ai: 'AI Interview', technical: 'Technical Interview', hr: 'HR Interview',
      managerial: 'Managerial Interview', cultural: 'Cultural Interview',
      final: 'Final Interview', offline_panel: 'Panel Interview',
      portfolio: 'Portfolio Review',
    };
    return map[t] || `${String(t || 'Interview').replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase())} Interview`;
  };
  // "Round 2 of 3" when the job's interview plan size is known, else "Round 2".
  const roundLabel = (iv: any) => {
    const r = Number(iv.round) || null;
    const total = Number(iv.planTotal) || null;
    if (!r) return typeLabel(iv.type);
    return `${typeLabel(iv.type)} · Round ${r}${total ? ` of ${total}` : ''}`;
  };

  // Completed-round outcome labels — the same wording HR picks when sending
  // the round feedback (server decision values: cleared | next_round |
  // rejected | on_hold).
  const outcomeLabel = (d?: string | null) =>
    d === 'cleared' ? 'Cleared' :
    d === 'next_round' ? 'Cleared for the Next Round' :
    d === 'rejected' ? 'Not Selected' :
    d === 'on_hold' ? 'On Hold' : 'Result Available';

  const getAuthHeaders = () => {
    // CRITICAL FIX #3: Candidate login stores tb_candidate_token, not candidate_token.
    // Check all possible token keys so the candidate's session works.
    const token = typeof window !== 'undefined'
      ? localStorage.getItem('tb_candidate_token') || localStorage.getItem('candidate_token') || localStorage.getItem('tb_token')
      : null;
    return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  };

  const fetchInterviews = async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/candidate-portal/interviews', { headers: getAuthHeaders() });
      if (res.ok) {
        const data = await res.json();
        setInterviews(data.interviews || []);
      }
    } catch {
      toast.error('Failed to load interviews');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    queueMicrotask(() => { fetchPortalState().then(setPortalState); });
    queueMicrotask(() => { fetchInterviews(); });
  }, []);





  const handleRespond = async (interviewId: string, action: 'confirm' | 'reschedule' | 'withdraw') => {
    let reason = '';
    if (action === 'reschedule') {
      reason = window.prompt('Please provide your preferred date/time for rescheduling:') || '';
      if (!reason.trim()) { toast.error('Please provide a preferred date/time'); return; }
    }
    if (action === 'withdraw') {
      if (!window.confirm('Are you sure you want to withdraw your application? This cannot be undone.')) return;
    }
    setResponding(interviewId);
    try {
      const res = await fetch(`/api/candidate-portal/interviews/${interviewId}/respond`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action, reason: reason || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      toast.success(action === 'confirm' ? 'Interview accepted! You are confirmed.' : action === 'reschedule' ? 'Reschedule requested' : 'Application withdrawn');
      fetchInterviews();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed');
    } finally {
      setResponding(null);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="animate-spin h-8 w-8 border-4 border-slate-200 border-t-emerald-500 rounded-full" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <CandidatePortalNav state={portalState} active="interviews" />
      <div className="py-8 px-4">
        <div className="max-w-3xl mx-auto">
          <div className="mb-6">
            <h1 className="text-2xl font-bold text-slate-900">My Interviews</h1>
            <p className="text-sm text-slate-500 mt-1">View your interview schedule and confirm attendance</p>
          </div>

        {interviews.length === 0 ? (
          <div className="bg-white rounded-2xl shadow-sm border border-slate-100 p-12 text-center">
            <FiCalendar className="w-12 h-12 text-slate-300 mx-auto mb-3" />
            <p className="text-slate-500">No interviews scheduled yet.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {interviews.map((interview) => (
              <div key={interview.id} className="bg-white rounded-2xl shadow-sm border border-slate-100 p-6">
                <div className="flex items-center gap-2 mb-3 flex-wrap">
                  {/* A completed round shows its own status — a stale
                      "Pending Confirmation" pill on an interview that already
                      happened (attendance recorded) is misleading. */}
                  {interview.status === 'completed' ? (
                    <span className="px-3 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Completed
                    </span>
                  ) : (
                  <span className={`px-3 py-1 rounded-full text-xs font-medium ${
                    interview.candidateStatus === 'confirmed' ? 'bg-emerald-50 text-emerald-700' :
                    interview.candidateStatus === 'reschedule_requested' ? 'bg-blue-50 text-blue-700' :
                    interview.candidateStatus === 'withdrawn' ? 'bg-red-50 text-red-700' :
                    'bg-amber-50 text-amber-700'
                  }`}>
                    {interview.candidateStatus === 'confirmed' ? 'Confirmed' :
                     interview.candidateStatus === 'reschedule_requested' ? 'Reschedule Requested' :
                     interview.candidateStatus === 'withdrawn' ? 'Withdrawn' : 'Pending Confirmation'}
                  </span>
                  )}
                  <span className="px-3 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-600">
                    {roundLabel(interview)}
                  </span>
                  {/* Offline interview support: how this interview will take place */}
                  {interview.mode && (
                    <span className={`px-3 py-1 rounded-full text-xs font-medium ${
                      interview.mode === 'onsite' ? 'bg-amber-50 text-amber-700 border border-amber-200' :
                      interview.mode === 'phone' ? 'bg-slate-100 text-slate-600 border border-slate-200' :
                      'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    }`}>
                      {interview.mode === 'onsite' ? 'In-Person Interview' : interview.mode === 'phone' ? 'Phone Interview' : 'Video Interview'}
                    </span>
                  )}
                </div>

                <h3 className="text-lg font-semibold text-slate-900 mb-3">{interview.jobTitle || 'Position'}</h3>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm mb-4">
                  <div className="flex items-center gap-2 text-slate-600">
                    <FiCalendar className="w-4 h-4" />
                    <span>{interview.date ? new Date(interview.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'TBD'}</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-600">
                    <FiClock className="w-4 h-4" />
                    <span>{interview.time || 'TBD'} ({interview.duration || 60} min)</span>
                  </div>
                  {interview.location && interview.mode !== 'onsite' && (
                    <div className="flex items-center gap-2 text-slate-600">
                      <FiMapPin className="w-4 h-4" />
                      <span>{interview.location}</span>
                    </div>
                  )}
                  {interview.meetingUrl && (
                    <div className="flex items-center gap-2 text-slate-600">
                      <FiVideo className="w-4 h-4" />
                      <a href={interview.meetingUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">Join video interview</a>
                    </div>
                  )}
                </div>

                {/* Offline interview support: prominent "where to report" card */}
                {interview.mode === 'onsite' && interview.location && (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-4 flex items-start gap-3">
                    <FiMapPin className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-amber-900">In-person interview — where to report</p>
                      <p className="text-sm text-amber-800 mt-0.5">{interview.location}</p>
                      <p className="text-xs text-amber-700 mt-1">Please arrive 10 minutes early and carry a government ID.</p>
                    </div>
                  </div>
                )}

                {/* Offline interview support: phone-call note */}
                {interview.mode === 'phone' && (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 mb-4 flex items-start gap-3">
                    <FiUser className="w-5 h-5 text-slate-500 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-800">Phone interview</p>
                      <p className="text-sm text-slate-600 mt-0.5">The interviewer will call you on your registered mobile number at the scheduled time. Keep your phone reachable.</p>
                    </div>
                  </div>
                )}

                {interview.instructions && (
                  <div className="bg-blue-50 rounded-lg p-3 mb-4 text-sm text-slate-600">
                    <strong>Instructions:</strong> {interview.instructions}
                  </div>
                )}

                {/* Completed-round result: HR's consolidated round feedback +
                    outcome, delivered to the candidate (portal + email). The
                    API already returns these (LOCKED-3); render them so the
                    candidate can actually read the result of the interview
                    they attended. */}
                {interview.status === 'completed' && (interview.finalFeedback || interview.finalDecision) && (
                  <div className={`rounded-xl p-4 mb-4 border ${
                    interview.finalDecision === 'rejected'
                      ? 'bg-red-50 border-red-200'
                      : 'bg-emerald-50 border-emerald-200'
                  }`}>
                    <div className="flex items-center gap-2">
                      <FiAward className={interview.finalDecision === 'rejected' ? 'w-4 h-4 text-red-600' : 'w-4 h-4 text-emerald-600'} />
                      <p className={`text-sm font-bold ${interview.finalDecision === 'rejected' ? 'text-red-900' : 'text-emerald-900'}`}>
                        Round result — {outcomeLabel(interview.finalDecision)}
                      </p>
                    </div>
                    {interview.finalFeedback && (
                      <p className="text-sm text-slate-700 mt-2 whitespace-pre-line">{interview.finalFeedback}</p>
                    )}
                    {interview.finalFeedbackAt && (
                      <p className="text-xs text-slate-500 mt-2">
                        Feedback from the hiring team · {new Date(interview.finalFeedbackAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                      </p>
                    )}
                  </div>
                )}

                {interview.candidateStatus === 'pending' && interview.status && ['scheduled', 'rescheduled'].includes(interview.status) && (
                  <div className="space-y-2">
                    <div className="bg-amber-50 border border-amber-200 rounded-lg p-2.5 text-xs text-amber-800 flex items-start gap-2">
                      <FiAlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      <span>Action needed: please accept this interview. If you do not accept in time, the interview will be <strong>automatically cancelled</strong> and HR will be notified.</span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        onClick={() => handleRespond(interview.id, 'confirm')}
                        disabled={responding === interview.id}
                        className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-medium hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1.5"
                      >
                        <FiCheck className="w-4 h-4" /> Accept Interview
                      </button>
                      <button
                        onClick={() => handleRespond(interview.id, 'reschedule')}
                        disabled={responding === interview.id}
                        className="px-4 py-2 rounded-lg bg-blue-50 text-blue-600 border border-blue-200 text-sm font-medium hover:bg-blue-100 disabled:opacity-50 flex items-center gap-1.5"
                      >
                        <FiRefreshCw className="w-4 h-4" /> Request Reschedule
                      </button>
                      <button
                        onClick={() => handleRespond(interview.id, 'withdraw')}
                        disabled={responding === interview.id}
                        className="px-4 py-2 rounded-lg bg-red-50 text-red-600 border border-red-200 text-sm font-medium hover:bg-red-100 disabled:opacity-50 flex items-center gap-1.5"
                      >
                        <FiX className="w-4 h-4" /> Withdraw
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
