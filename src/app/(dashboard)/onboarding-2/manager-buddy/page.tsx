'use client';

/**
 * Onboarding 2 — Screen 3: Manager & Buddy.
 * HR assigns manager + buddy (saved to the existing Employee fields), then
 * schedules a welcome meeting (video with optional link, or in-person with
 * room/location). Saving and scheduling send email + in-app notifications
 * to manager, buddy and employee (server-side).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { FiCalendar, FiSave, FiVideo, FiXCircle, FiRefreshCw } from 'react-icons/fi';
import { getAuthHeaders } from '@/lib/token-storage';
import { Onb2Header, Onb2Journey, Onb2Stat, Onb2Badge, Onb2Panel, Onb2Empty, Onb2Note, Onb2Spinner, initials, fmtDateTime } from '@/components/onboarding2/ui';

type Meeting = { id: string; type: string; scheduledAt: string; videoLink: string | null; location: string | null; agenda: string | null; status: string; cancelReason: string | null };
type Row = {
  id: string; code: string; name: string; department: string | null; joiningDate: string | null;
  reportingManagerId: string | null; buddyEmployeeId: string | null;
  managerName: string | null; buddyName: string | null; meeting: Meeting | null;
};
type Option = { id: string; name: string; code: string; designation: string | null };
type Payload = { employees: Row[]; options: Option[]; viewer: { role: string; canManage: boolean } };

type Draft = { reportingManagerId: string; buddyEmployeeId: string };
const MEETING_TONES: Record<string, 'green' | 'blue' | 'amber' | 'neutral' | 'red'> = { scheduled: 'green', rescheduled: 'blue', completed: 'neutral', cancelled: 'red' };

export default function Onboarding2ManagerBuddyPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [meetingFor, setMeetingFor] = useState<Row | null>(null);
  const [meetingForm, setMeetingForm] = useState({ type: 'video', scheduledAt: '', videoLink: '', location: '', agenda: 'Welcome, role context, and first-week support' });
  const [rescheduleFor, setRescheduleFor] = useState<Meeting | null>(null);
  const [rescheduleAt, setRescheduleAt] = useState('');
  const [rescheduleReason, setRescheduleReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/onboarding-2/manager-buddy', { headers: getAuthHeaders() });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not load assignments');
      setData(payload);
      setDrafts({});
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load assignments');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const rows = data?.employees || [];
  const canManage = Boolean(data?.viewer?.canManage);

  const draftOf = (row: Row): Draft => drafts[row.id] || { reportingManagerId: row.reportingManagerId || '', buddyEmployeeId: row.buddyEmployeeId || '' };
  const isDirty = (row: Row) => {
    const d = draftOf(row);
    return d.reportingManagerId !== (row.reportingManagerId || '') || d.buddyEmployeeId !== (row.buddyEmployeeId || '');
  };
  const dirtyRows = useMemo(() => rows.filter(isDirty), [rows, drafts]); // eslint-disable-line react-hooks/exhaustive-deps

  const setDraft = (row: Row, patch: Partial<Draft>) => {
    setDrafts((prev) => ({ ...prev, [row.id]: { ...draftOf(row), ...patch } }));
  };

  const saveAll = async () => {
    if (!dirtyRows.length) { toast.error('No assignment changes to save'); return; }
    setBusy(true);
    try {
      for (const row of dirtyRows) {
        const d = draftOf(row);
        const res = await fetch('/api/onboarding-2/manager-buddy', {
          method: 'POST', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ employeeId: row.id, reportingManagerId: d.reportingManagerId || null, buddyEmployeeId: d.buddyEmployeeId || null }),
        });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || `Could not save assignments for ${row.name}`);
      }
      toast.success('Assignments saved. Email and in-app notifications sent.');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save assignments');
    } finally { setBusy(false); }
  };

  const openMeeting = (row: Row) => {
    setMeetingForm({ type: 'video', scheduledAt: '', videoLink: '', location: '', agenda: 'Welcome, role context, and first-week support' });
    setMeetingFor(row);
  };

  const submitMeeting = async () => {
    if (!meetingFor) return;
    if (!meetingForm.scheduledAt) { toast.error('Pick a date and time'); return; }
    if (meetingForm.type === 'in_person' && !meetingForm.location.trim()) { toast.error('Room / location is required for in-person meetings'); return; }
    setBusy(true);
    try {
      const res = await fetch('/api/onboarding-2/meetings', {
        method: 'POST', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: meetingFor.id,
          type: meetingForm.type,
          scheduledAt: new Date(meetingForm.scheduledAt).toISOString(),
          videoLink: meetingForm.type === 'video' ? (meetingForm.videoLink.trim() || undefined) : undefined,
          location: meetingForm.type === 'in_person' ? meetingForm.location.trim() : undefined,
          agenda: meetingForm.agenda.trim() || undefined,
        }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not schedule the meeting');
      toast.success(payload.message || 'Meeting scheduled; attendees notified');
      setMeetingFor(null);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not schedule the meeting');
    } finally { setBusy(false); }
  };

  const reschedule = async () => {
    if (!rescheduleFor) return;
    if (!rescheduleAt) { toast.error('Pick the new date and time'); return; }
    setBusy(true);
    try {
      const res = await fetch('/api/onboarding-2/meetings', {
        method: 'PATCH', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: rescheduleFor.id, action: 'reschedule', scheduledAt: new Date(rescheduleAt).toISOString(), reason: rescheduleReason.trim() || undefined }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not reschedule');
      toast.success(payload.message || 'Meeting rescheduled');
      setRescheduleFor(null); setRescheduleAt(''); setRescheduleReason('');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not reschedule');
    } finally { setBusy(false); }
  };

  const cancelMeeting = async (meeting: Meeting) => {
    const reason = window.prompt('Cancellation reason (required):');
    if (!reason || !reason.trim()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/onboarding-2/meetings', {
        method: 'PATCH', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: meeting.id, action: 'cancel', reason: reason.trim() }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not cancel');
      toast.success(payload.message || 'Meeting cancelled');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not cancel');
    } finally { setBusy(false); }
  };

  const managerCount = rows.filter((r) => r.reportingManagerId).length;
  const buddyCount = rows.filter((r) => r.buddyEmployeeId).length;
  const meetingCount = rows.filter((r) => r.meeting && ['scheduled', 'rescheduled', 'completed'].includes(r.meeting.status)).length;

  return <main className="space-y-5 pb-10">
    <Onb2Header title="Manager & Buddy" description="Assign support owners, save, then schedule a welcome meeting. Assigned manager, buddy and the employee are notified by email and in-app." />
    <Onb2Journey current="manager-buddy" />

    <section aria-label="Assignment summary" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <Onb2Stat label="Manager assigned" value={`${managerCount} / ${rows.length}`} detail={rows.length - managerCount > 0 ? `${rows.length - managerCount} need an owner` : 'All assigned'} tone={managerCount === rows.length && rows.length ? 'emerald' : 'amber'} />
      <Onb2Stat label="Buddy assigned" value={`${buddyCount} / ${rows.length}`} detail={rows.length - buddyCount > 0 ? `${rows.length - buddyCount} need support` : 'All assigned'} tone={buddyCount === rows.length && rows.length ? 'emerald' : 'amber'} />
      <Onb2Stat label="Meetings scheduled" value={meetingCount} detail="Upcoming welcome meetings" tone="blue" />
      <Onb2Stat label="Notifications" value="On save" detail="Email + in-app" />
    </section>

    {!canManage ? <Onb2Note tone="blue">You have read-only access to manager & buddy assignments. Only HR Admin can change them.</Onb2Note> : null}

    <Onb2Panel
      title="Manager & Buddy assignments"
      subtitle="Assign support owners from the live employee directory, save, then schedule a welcome meeting."
      headerExtra={canManage ? <button type="button" onClick={() => void saveAll()} disabled={busy || !dirtyRows.length} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"><FiSave className="h-4 w-4" />Save assignments{dirtyRows.length ? ` (${dirtyRows.length})` : ''}</button> : null}
    >
      {loading ? <Onb2Spinner /> : rows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left text-xs">
        <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
          <tr><th className="px-4 py-3">Employee</th><th className="px-4 py-3">Manager</th><th className="px-4 py-3">Buddy</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Meeting</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row) => {
            const d = draftOf(row);
            const dirty = isDirty(row);
            const complete = Boolean(row.reportingManagerId && row.buddyEmployeeId);
            return <tr key={row.id} className={dirty ? 'bg-amber-50/40' : 'hover:bg-slate-50/70'}>
              <td className="px-4 py-3.5">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-[9px] font-bold text-emerald-700">{initials(row.name)}</span>
                  <div><b className="block text-[12px] font-semibold text-slate-900">{row.name}</b><small className="block text-[10px] text-slate-500">{row.code} · {row.department || '—'}</small></div>
                </div>
              </td>
              <td className="px-4 py-3.5">
                {canManage ? <select aria-label={`Manager for ${row.name}`} value={d.reportingManagerId} onChange={(e) => setDraft(row, { reportingManagerId: e.target.value })} className="w-[180px] rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px] text-slate-700">
                  <option value="">Choose manager</option>
                  {(data?.options || []).filter((o) => o.id !== row.id).map((o) => <option key={o.id} value={o.id}>{o.name}{o.designation ? ` — ${o.designation}` : ''}</option>)}
                </select> : <span className="text-slate-700">{row.managerName || '—'}</span>}
              </td>
              <td className="px-4 py-3.5">
                {canManage ? <select aria-label={`Buddy for ${row.name}`} value={d.buddyEmployeeId} onChange={(e) => setDraft(row, { buddyEmployeeId: e.target.value })} className="w-[180px] rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px] text-slate-700">
                  <option value="">Choose buddy</option>
                  {(data?.options || []).filter((o) => o.id !== row.id).map((o) => <option key={o.id} value={o.id}>{o.name}{o.designation ? ` — ${o.designation}` : ''}</option>)}
                </select> : <span className="text-slate-700">{row.buddyName || '—'}</span>}
              </td>
              <td className="px-4 py-3.5"><Onb2Badge tone={complete ? 'green' : 'amber'}>{complete ? 'Assigned' : dirty ? 'Unsaved changes' : row.reportingManagerId ? 'Buddy needed' : 'Manager needed'}</Onb2Badge></td>
              <td className="px-4 py-3.5">
                {row.meeting ? <div className="space-y-1">
                  <div className="flex items-center gap-1.5"><Onb2Badge tone={MEETING_TONES[row.meeting.status] || 'neutral'}>{row.meeting.status === 'rescheduled' ? `Rescheduled · ${fmtDateTime(row.meeting.scheduledAt)}` : row.meeting.status === 'completed' ? 'Completed' : row.meeting.status === 'cancelled' ? 'Cancelled' : fmtDateTime(row.meeting.scheduledAt)}</Onb2Badge></div>
                  <small className="block text-[10px] text-slate-500">{row.meeting.type === 'video' ? `Video${row.meeting.videoLink ? ' · link saved' : ' · link pending'}` : `In person · ${row.meeting.location || '—'}`}</small>
                  {canManage && row.meeting.status !== 'cancelled' && row.meeting.status !== 'completed' ? <div className="flex gap-1.5">
                    <button type="button" onClick={() => { setRescheduleFor(row.meeting); setRescheduleAt(''); setRescheduleReason(''); }} className="inline-flex min-h-7 items-center gap-1 rounded-lg bg-blue-50 px-2 text-[10px] font-semibold text-blue-700 hover:bg-blue-100"><FiCalendar className="h-3 w-3" />Reschedule</button>
                    <button type="button" disabled={busy} onClick={() => void cancelMeeting(row.meeting)} className="inline-flex min-h-7 items-center gap-1 rounded-lg bg-rose-50 px-2 text-[10px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"><FiXCircle className="h-3 w-3" />Cancel</button>
                  </div> : null}
                </div> : canManage ? <button type="button" onClick={() => openMeeting(row)} className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-blue-50 px-3 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"><FiVideo className="h-3.5 w-3.5" />Schedule meeting</button> : <small className="text-[10px] italic text-slate-400">Not scheduled</small>}
              </td>
            </tr>;
          })}
        </tbody>
      </table></div> : <Onb2Empty icon={<FiRefreshCw className="h-4 w-4" />} title="No onboarding employees yet" hint="Employees appear here after the Preboarding → Create Employee handoff." />}
    </Onb2Panel>

    <div className="grid gap-3 lg:grid-cols-2">
      <Onb2Note tone="blue">
        <b>Meeting options.</b> Video meetings: the link is optional — paste a link from your meeting tool or leave it blank. In-person meetings capture a room / location. Date, time, attendees and agenda are required.
      </Onb2Note>
      <Onb2Note tone="green">
        <b>Who receives notifications?</b> The assigned manager, buddy, and the employee receive email and in-app notifications with the date, format, link or location, and agenda. Reschedules and cancellations notify the same people.
      </Onb2Note>
    </div>

    {meetingFor ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-label="Schedule welcome meeting">
      <div className="w-full max-w-[560px] overflow-hidden rounded-xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5"><b className="text-sm text-slate-900">Schedule welcome meeting — {meetingFor.name}</b><button type="button" onClick={() => setMeetingFor(null)} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">Close</button></div>
        <div className="grid gap-3 px-5 py-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-[11px] font-bold text-slate-600">Meeting format
              <select value={meetingForm.type} onChange={(e) => setMeetingForm({ ...meetingForm, type: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal text-slate-800">
                <option value="video">Video</option>
                <option value="in_person">In person</option>
              </select>
            </label>
            <label className="text-[11px] font-bold text-slate-600">Date & time
              <input type="datetime-local" value={meetingForm.scheduledAt} onChange={(e) => setMeetingForm({ ...meetingForm, scheduledAt: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
            </label>
          </div>
          {meetingForm.type === 'video' ? (
            <label className="text-[11px] font-bold text-slate-600">Video meeting link (optional)
              <input value={meetingForm.videoLink} onChange={(e) => setMeetingForm({ ...meetingForm, videoLink: e.target.value })} placeholder="Add video link, or leave blank" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
            </label>
          ) : (
            <label className="text-[11px] font-bold text-slate-600">Room / location
              <input value={meetingForm.location} onChange={(e) => setMeetingForm({ ...meetingForm, location: e.target.value })} placeholder="e.g. Conference Room 2" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
            </label>
          )}
          <label className="text-[11px] font-bold text-slate-600">Agenda
            <input value={meetingForm.agenda} onChange={(e) => setMeetingForm({ ...meetingForm, agenda: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
          </label>
          <Onb2Note tone="green">Email and in-app notifications go to the manager, buddy, and employee when scheduled.</Onb2Note>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          <button type="button" onClick={() => setMeetingFor(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
          <button type="button" onClick={() => void submitMeeting()} disabled={busy} className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50">{busy ? 'Scheduling…' : 'Schedule & notify'}</button>
        </div>
      </div>
    </div> : null}

    {rescheduleFor ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-label="Reschedule meeting">
      <div className="w-full max-w-[480px] overflow-hidden rounded-xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5"><b className="text-sm text-slate-900">Reschedule meeting</b><button type="button" onClick={() => setRescheduleFor(null)} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">Close</button></div>
        <div className="grid gap-3 px-5 py-4">
          <label className="text-[11px] font-bold text-slate-600">New date & time
            <input type="datetime-local" value={rescheduleAt} onChange={(e) => setRescheduleAt(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
          </label>
          <label className="text-[11px] font-bold text-slate-600">Reason (optional)
            <input value={rescheduleReason} onChange={(e) => setRescheduleReason(e.target.value)} placeholder="Why is this moving?" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
          </label>
          <Onb2Note tone="blue">Attendees are notified of the new slot.</Onb2Note>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          <button type="button" onClick={() => setRescheduleFor(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">Keep current slot</button>
          <button type="button" onClick={() => void reschedule()} disabled={busy} className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50">{busy ? 'Rescheduling…' : 'Reschedule & notify'}</button>
        </div>
      </div>
    </div> : null}
  </main>;
}
