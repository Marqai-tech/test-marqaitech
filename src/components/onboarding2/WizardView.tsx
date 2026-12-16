'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  Compass,
  FileText,
  GraduationCap,
  LayoutTemplate,
  Plus,
  Rocket,
  Save,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useOnboarding } from '@/lib/onboarding2/store';
import {
  EMPLOYEES,
  TEMPLATES,
  employeeById,
  templateById,
  type Employee,
  type NewHire,
  type OwnerRole,
  type SessionType,
} from '@/lib/onboarding2/mockData';
import Stepper from './Stepper';
import { Avatar, inputCls } from './bits';

const STEP_META = [
  { title: 'New hire details', hint: 'Tell us who is joining. This creates their profile.' },
  { title: 'Choose a template', hint: 'A template pre-fills documents, policies, sessions, trainings and tasks. You can customize everything in the next steps.' },
  { title: 'Assign manager & buddy', hint: 'The manager approves work and runs goal setting. The buddy is the go-to person for day-to-day questions.' },
  { title: 'Documents to collect', hint: 'The new hire will be asked to upload these. You verify them later in Tracking.' },
  { title: 'Policies & acknowledgement', hint: 'Every policy must be read and acknowledged by the new hire. Acknowledgements are tracked in real time.' },
  { title: 'Induction & orientation', hint: 'Orientation introduces the company. Induction covers the team, tools and role. Owners are assigned automatically.' },
  { title: 'Trainings', hint: 'Assign self-paced or live trainings. Completion progress is tracked per training.' },
  { title: 'Tasks & owners', hint: 'Every task needs a clear owner so nothing falls through the cracks.' },
  { title: 'Review & launch', hint: 'Double-check everything, then launch. The new hire instantly receives their personal checklist.' },
];

const OWNER_OPTIONS: OwnerRole[] = ['HR Admin', 'Manager', 'Buddy', 'IT Admin', 'Finance Admin', 'Recruiter'];

function validateStep(i: number, d: NewHire): string | null {
  if (i === 0) {
    if (!d.name.trim()) return 'Full name is required';
    if (!d.email.includes('@')) return 'A valid work email is required';
    if (!d.position.trim()) return 'Position is required';
    if (!d.department.trim()) return 'Department is required';
    if (!d.startDate) return 'Start date is required';
    return null;
  }
  if (i === 1) return d.templateId ? null : 'Pick a template to continue';
  if (i === 2) return d.managerId ? null : 'Assign a manager to continue';
  if (i === 7 || i === 8) {
    if (!d.templateId) return 'Pick a template first';
    const missing = d.tasks.filter((t) => t.ownerId === '').length;
    if (missing > 0) return `${missing} task${missing > 1 ? 's' : ''} still need${missing > 1 ? '' : 's'} an owner`;
    return null;
  }
  return null;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-slate-600">{label}</span>
      {children}
    </label>
  );
}

/* ---------------- Step 1: details ---------------- */

function StepDetails() {
  const draft = useOnboarding((s) => s.draft)!;
  const updateDraft = useOnboarding((s) => s.updateDraft);
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Field label="Full name *">
        <input className={inputCls} placeholder="e.g. Kiran Kumar" value={draft.name} onChange={(e) => updateDraft({ name: e.target.value })} />
      </Field>
      <Field label="Work email *">
        <input className={inputCls} type="email" placeholder="kiran@marqaitech.com" value={draft.email} onChange={(e) => updateDraft({ email: e.target.value })} />
      </Field>
      <Field label="Position *">
        <input className={inputCls} placeholder="e.g. Backend Engineer" value={draft.position} onChange={(e) => updateDraft({ position: e.target.value })} />
      </Field>
      <Field label="Department *">
        <input className={inputCls} placeholder="e.g. Engineering" value={draft.department} onChange={(e) => updateDraft({ department: e.target.value })} />
      </Field>
      <Field label="Start date *">
        <input className={inputCls} type="date" value={draft.startDate} onChange={(e) => updateDraft({ startDate: e.target.value })} />
      </Field>
      <Field label="Employment type">
        <select className={inputCls} value={draft.employmentType} onChange={(e) => updateDraft({ employmentType: e.target.value as NewHire['employmentType'] })}>
          <option>Full-time</option>
          <option>Part-time</option>
          <option>Contract</option>
          <option>Intern</option>
        </select>
      </Field>
      <Field label="Work mode">
        <select className={inputCls} value={draft.workMode} onChange={(e) => updateDraft({ workMode: e.target.value as NewHire['workMode'] })}>
          <option>Office</option>
          <option>Hybrid</option>
          <option>Remote</option>
        </select>
      </Field>
    </div>
  );
}

/* ---------------- Step 2: template ---------------- */

function StepTemplate() {
  const draft = useOnboarding((s) => s.draft)!;
  const applyTemplateToDraft = useOnboarding((s) => s.applyTemplateToDraft);
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        {TEMPLATES.map((t) => {
          const selected = draft.templateId === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => applyTemplateToDraft(t.id)}
              className={`rounded-xl border p-4 text-left transition-all ${
                selected ? 'border-emerald-500 bg-emerald-50 ring-2 ring-emerald-500' : 'border-slate-200 bg-white hover:border-emerald-300'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900">{t.name}</h3>
                {selected && <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />}
              </div>
              <p className="mt-1 text-xs text-slate-500">{t.tagline}</p>
              <ul className="mt-3 space-y-1 text-xs text-slate-600">
                <li className="flex items-center gap-1.5"><FileText className="h-3.5 w-3.5 text-emerald-600" /> {t.documents.length} documents</li>
                <li className="flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /> {t.policies.length} policies</li>
                <li className="flex items-center gap-1.5"><Compass className="h-3.5 w-3.5 text-emerald-600" /> {t.sessions.length} induction & orientation sessions</li>
                <li className="flex items-center gap-1.5"><GraduationCap className="h-3.5 w-3.5 text-emerald-600" /> {t.trainings.length} trainings</li>
                <li className="flex items-center gap-1.5"><ClipboardList className="h-3.5 w-3.5 text-emerald-600" /> {t.tasks.length} tasks with owners</li>
              </ul>
            </button>
          );
        })}
      </div>
      <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
        The template pre-fills the next 5 steps (documents, policies, induction & orientation, trainings, tasks) — you can add or
        remove items in each step before launching.
      </p>
    </div>
  );
}

/* ---------------- Step 3: manager & buddy ---------------- */

function EmployeePicker({ emp, selected, onClick }: { emp: Employee; selected: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-3 rounded-lg border p-3 text-left transition-all ${
        selected ? 'border-emerald-500 bg-emerald-50 ring-1 ring-emerald-500' : 'border-slate-200 bg-white hover:border-emerald-300'
      }`}
    >
      <Avatar name={emp.name} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-slate-900">{emp.name}</span>
        <span className="block truncate text-xs text-slate-500">{emp.email}</span>
      </span>
      <Badge variant="outline" className="shrink-0 text-[10px]">{emp.role}</Badge>
      {selected && <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />}
    </button>
  );
}

function StepPeople() {
  const draft = useOnboarding((s) => s.draft)!;
  const updateDraft = useOnboarding((s) => s.updateDraft);
  const manager = employeeById(draft.managerId);
  const buddy = employeeById(draft.buddyId);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-slate-900">
            <UserPlus className="h-4 w-4 text-emerald-600" /> Manager <span className="text-xs font-normal text-rose-500">(required)</span>
          </h3>
          <div className="space-y-2">
            {EMPLOYEES.map((e) => (
              <EmployeePicker key={e.id} emp={e} selected={draft.managerId === e.id} onClick={() => updateDraft({ managerId: e.id })} />
            ))}
          </div>
        </div>
        <div>
          <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-slate-900">
            <Users className="h-4 w-4 text-emerald-600" /> Buddy <span className="text-xs font-normal text-slate-400">(recommended)</span>
          </h3>
          <div className="space-y-2">
            {EMPLOYEES.filter((e) => e.id !== draft.managerId).map((e) => (
              <EmployeePicker key={e.id} emp={e} selected={draft.buddyId === e.id} onClick={() => updateDraft({ buddyId: e.id })} />
            ))}
          </div>
        </div>
      </div>
      {(manager || buddy) && (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
          {manager ? `${manager.name} will approve tasks and run inductions.` : null}
          {manager && buddy ? ' ' : null}
          {buddy ? `${buddy.name} will guide ${draft.name || 'the new hire'} through day-to-day questions.` : null}
        </p>
      )}
    </div>
  );
}

/* ---------------- Step 4: documents ---------------- */

function StepDocuments() {
  const draft = useOnboarding((s) => s.draft)!;
  const addDraftDocument = useOnboarding((s) => s.addDraftDocument);
  const removeDraftDocument = useOnboarding((s) => s.removeDraftDocument);
  const toggleDraftDocRequired = useOnboarding((s) => s.toggleDraftDocRequired);
  const [name, setName] = useState('');

  return (
    <div className="space-y-3">
      <div className="max-h-64 space-y-2 overflow-y-auto pr-1 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-300">
        {draft.documents.length === 0 && <p className="text-sm text-slate-400">No documents yet — pick a template in step 2 or add one below.</p>}
        {draft.documents.map((d) => (
          <div key={d.id} className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2">
            <FileText className="h-4 w-4 shrink-0 text-slate-400" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{d.name}</span>
            <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-slate-500">
              <input type="checkbox" checked={d.required} onChange={() => toggleDraftDocRequired(d.id)} className="accent-emerald-600" />
              Required
            </label>
            <button type="button" aria-label={`Remove ${d.name}`} onClick={() => removeDraftDocument(d.id)} className="shrink-0 rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <input
          className={inputCls}
          placeholder="Add a document, e.g. Passport photo"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              addDraftDocument(name);
              setName('');
            }
          }}
        />
        <Button
          className="shrink-0 bg-emerald-600 hover:bg-emerald-700"
          onClick={() => {
            addDraftDocument(name);
            setName('');
          }}
        >
          <Plus className="h-4 w-4" /> Add
        </Button>
      </div>
    </div>
  );
}

/* ---------------- Step 5: policies ---------------- */

function StepPolicies() {
  const draft = useOnboarding((s) => s.draft)!;
  const addDraftPolicy = useOnboarding((s) => s.addDraftPolicy);
  const removeDraftPolicy = useOnboarding((s) => s.removeDraftPolicy);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
        <ShieldCheck className="h-4 w-4 shrink-0" />
        Acknowledgement tracking is ON — each policy below must be read and signed by {draft.name || 'the new hire'}, and you will
        see exactly who acknowledged what and when.
      </div>
      <div className="max-h-64 space-y-2 overflow-y-auto pr-1 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-300">
        {draft.policies.length === 0 && <p className="text-sm text-slate-400">No policies yet — pick a template in step 2 or add one below.</p>}
        {draft.policies.map((p) => (
          <div key={p.id} className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-slate-400" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{p.name}</span>
            <Badge variant="outline" className="shrink-0 text-[10px]">{p.category}</Badge>
            <button type="button" aria-label={`Remove ${p.name}`} onClick={() => removeDraftPolicy(p.id)} className="shrink-0 rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <input className={`${inputCls} flex-1 min-w-40`} placeholder="Policy name, e.g. Travel Policy" value={name} onChange={(e) => setName(e.target.value)} />
        <input className={`${inputCls} w-40`} placeholder="Category" value={category} onChange={(e) => setCategory(e.target.value)} />
        <Button
          className="shrink-0 bg-emerald-600 hover:bg-emerald-700"
          onClick={() => {
            addDraftPolicy(name, category);
            setName('');
            setCategory('');
          }}
        >
          <Plus className="h-4 w-4" /> Add
        </Button>
      </div>
    </div>
  );
}

/* ---------------- Step 6: induction & orientation ---------------- */

function StepSessions() {
  const draft = useOnboarding((s) => s.draft)!;
  const addDraftSession = useOnboarding((s) => s.addDraftSession);
  const removeDraftSession = useOnboarding((s) => s.removeDraftSession);
  const [title, setTitle] = useState('');
  const [type, setType] = useState<SessionType>('induction');
  const [day, setDay] = useState('');
  const [time, setTime] = useState('');
  const [ownerRole, setOwnerRole] = useState<OwnerRole>('HR Admin');

  const add = () => {
    addDraftSession({ title, type, day, time, ownerRole });
    setTitle('');
    setDay('');
    setTime('');
  };

  const renderGroup = (group: SessionType, heading: string, sub: string) => {
    const items = draft.sessions.filter((s) => s.type === group);
    return (
      <div>
        <h3 className="mb-2 text-sm font-bold text-slate-900">
          {heading} <span className="ml-1 text-xs font-normal text-slate-400">{sub}</span>
        </h3>
        <div className="space-y-2">
          {items.length === 0 && <p className="text-sm text-slate-400">Nothing here yet.</p>}
          {items.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-3 py-2">
              {group === 'orientation' ? <Compass className="h-4 w-4 shrink-0 text-slate-400" /> : <Users className="h-4 w-4 shrink-0 text-slate-400" />}
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{s.title}</span>
              <Badge variant="outline" className="shrink-0 text-[10px]">{s.day}</Badge>
              <Badge variant="outline" className="shrink-0 text-[10px]">{s.time}</Badge>
              <Badge variant="outline" className="shrink-0 text-[10px]">{s.ownerRole}</Badge>
              <button type="button" aria-label={`Remove ${s.title}`} onClick={() => removeDraftSession(s.id)} className="shrink-0 rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {renderGroup('orientation', 'Orientation', '— who we are: company, culture, values')}
      {renderGroup('induction', 'Induction', '— how work happens: team, tools, role')}
      <div className="rounded-lg border border-dashed border-slate-300 p-3">
        <p className="mb-2 text-xs font-semibold text-slate-500">Add a session</p>
        <div className="flex flex-wrap gap-2">
          <input className={`${inputCls} flex-1 min-w-40`} placeholder="Session title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <select className={`${inputCls} w-36`} value={type} onChange={(e) => setType(e.target.value as SessionType)}>
            <option value="orientation">Orientation</option>
            <option value="induction">Induction</option>
          </select>
          <input className={`${inputCls} w-24`} placeholder="Day 1" value={day} onChange={(e) => setDay(e.target.value)} />
          <input className={`${inputCls} w-28`} placeholder="10:00 AM" value={time} onChange={(e) => setTime(e.target.value)} />
          <select className={`${inputCls} w-36`} value={ownerRole} onChange={(e) => setOwnerRole(e.target.value as OwnerRole)}>
            {OWNER_OPTIONS.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
          <Button className="shrink-0 bg-emerald-600 hover:bg-emerald-700" onClick={add}>
            <Plus className="h-4 w-4" /> Add
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Step 7: trainings ---------------- */

function StepTrainings() {
  const draft = useOnboarding((s) => s.draft)!;
  const addDraftTraining = useOnboarding((s) => s.addDraftTraining);
  const removeDraftTraining = useOnboarding((s) => s.removeDraftTraining);
  const [name, setName] = useState('');
  const [duration, setDuration] = useState('');

  return (
    <div className="space-y-3">
      <div className="max-h-64 space-y-2 overflow-y-auto pr-1 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-300">
        {draft.trainings.length === 0 && <p className="text-sm text-slate-400">No trainings yet — pick a template in step 2 or add one below.</p>}
        {draft.trainings.map((t) => (
          <div key={t.id} className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2">
            <GraduationCap className="h-4 w-4 shrink-0 text-slate-400" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{t.name}</span>
            <Badge variant="outline" className="shrink-0 text-[10px]">{t.duration}</Badge>
            <Badge variant="outline" className="shrink-0 text-[10px]">{t.mode}</Badge>
            <button type="button" aria-label={`Remove ${t.name}`} onClick={() => removeDraftTraining(t.id)} className="shrink-0 rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <input className={`${inputCls} flex-1 min-w-40`} placeholder="Training name" value={name} onChange={(e) => setName(e.target.value)} />
        <input className={`${inputCls} w-32`} placeholder="45 min" value={duration} onChange={(e) => setDuration(e.target.value)} />
        <select className={`${inputCls} w-36`} defaultValue="Self-paced" id="trn-mode" aria-label="Training mode">
          <option>Self-paced</option>
          <option>Live session</option>
        </select>
        <Button
          className="shrink-0 bg-emerald-600 hover:bg-emerald-700"
          onClick={() => {
            const el = document.getElementById('trn-mode') as HTMLSelectElement | null;
            addDraftTraining(name, duration, (el?.value as 'Self-paced' | 'Live session') ?? 'Self-paced');
            setName('');
            setDuration('');
          }}
        >
          <Plus className="h-4 w-4" /> Add
        </Button>
      </div>
    </div>
  );
}

/* ---------------- Step 8: tasks & owners ---------------- */

function StepTasks() {
  const draft = useOnboarding((s) => s.draft)!;
  const addDraftTask = useOnboarding((s) => s.addDraftTask);
  const setDraftTaskOwner = useOnboarding((s) => s.setDraftTaskOwner);
  const removeDraftTask = useOnboarding((s) => s.removeDraftTask);
  const [title, setTitle] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [due, setDue] = useState('');

  const missing = draft.tasks.filter((t) => t.ownerId === '').length;

  return (
    <div className="space-y-3">
      {missing > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {missing} task{missing > 1 ? 's' : ''} need{missing > 1 ? '' : 's'} an owner before you can continue.
        </div>
      )}
      <div className="max-h-72 space-y-2 overflow-y-auto pr-1 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-300">
        {draft.tasks.length === 0 && <p className="text-sm text-slate-400">No tasks yet — pick a template in step 2 or add one below.</p>}
        {draft.tasks.map((t) => {
          const owner = employeeById(t.ownerId);
          return (
            <div key={t.id} className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 ${t.ownerId === '' ? 'border-amber-300 bg-amber-50/50' : 'border-slate-200'}`}>
              <ClipboardList className="h-4 w-4 shrink-0 text-slate-400" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{t.title}</span>
              <Badge variant="outline" className="shrink-0 text-[10px]">{t.due}</Badge>
              <select
                aria-label={`Owner for ${t.title}`}
                className={`h-8 rounded-md border px-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                  t.ownerId === '' ? 'border-amber-400 text-amber-700' : 'border-slate-300 text-slate-700'
                }`}
                value={t.ownerId}
                onChange={(e) => setDraftTaskOwner(t.id, e.target.value)}
              >
                <option value="">Pick an owner…</option>
                {EMPLOYEES.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} — {e.role}
                  </option>
                ))}
              </select>
              {owner && <Avatar name={owner.name} className="h-6 w-6 text-[10px]" />}
              <button type="button" aria-label={`Remove ${t.title}`} onClick={() => removeDraftTask(t.id)} className="shrink-0 rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>
      <div className="rounded-lg border border-dashed border-slate-300 p-3">
        <p className="mb-2 text-xs font-semibold text-slate-500">Add a task</p>
        <div className="flex flex-wrap gap-2">
          <input className={`${inputCls} flex-1 min-w-40`} placeholder="Task title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <select className={`${inputCls} w-44`} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
            <option value="">Pick an owner…</option>
            {EMPLOYEES.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} — {e.role}
              </option>
            ))}
          </select>
          <input className={`${inputCls} w-24`} placeholder="Day 1" value={due} onChange={(e) => setDue(e.target.value)} />
          <Button
            className="shrink-0 bg-emerald-600 hover:bg-emerald-700"
            onClick={() => {
              addDraftTask(title, ownerId, due);
              setTitle('');
              setOwnerId('');
              setDue('');
            }}
          >
            <Plus className="h-4 w-4" /> Add
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Step 9: review & launch ---------------- */

function ReviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 text-sm">
      <span className="shrink-0 text-slate-500">{label}</span>
      <span className="text-right font-medium text-slate-800">{value || '—'}</span>
    </div>
  );
}

function StepReview() {
  const draft = useOnboarding((s) => s.draft)!;
  const template = templateById(draft.templateId);
  const manager = employeeById(draft.managerId);
  const buddy = employeeById(draft.buddyId);
  const missing = draft.tasks.filter((t) => t.ownerId === '').length;
  const induction = draft.sessions.filter((s) => s.type === 'induction').length;
  const orientation = draft.sessions.filter((s) => s.type === 'orientation').length;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-slate-200 p-4">
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">New hire</h4>
          <ReviewRow label="Name" value={draft.name} />
          <ReviewRow label="Email" value={draft.email} />
          <ReviewRow label="Role" value={`${draft.position} · ${draft.department}`} />
          <ReviewRow label="Starts" value={draft.startDate} />
          <ReviewRow label="Employment" value={`${draft.employmentType} · ${draft.workMode}`} />
        </div>
        <div className="rounded-xl border border-slate-200 p-4">
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Template & people</h4>
          <ReviewRow label="Template" value={template?.name ?? '—'} />
          <ReviewRow label="Manager" value={manager ? `${manager.name} (${manager.role})` : '—'} />
          <ReviewRow label="Buddy" value={buddy ? `${buddy.name} (${buddy.role})` : '—'} />
        </div>
      </div>
      <div className="rounded-xl border border-slate-200 p-4">
        <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">What gets launched</h4>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {[
            { icon: FileText, n: draft.documents.length, label: 'Documents' },
            { icon: ShieldCheck, n: draft.policies.length, label: 'Policies' },
            { icon: Compass, n: orientation, label: 'Orientation' },
            { icon: Users, n: induction, label: 'Induction' },
            { icon: GraduationCap, n: draft.trainings.length, label: 'Trainings' },
            { icon: ClipboardList, n: draft.tasks.length, label: 'Tasks' },
          ].map((x) => (
            <div key={x.label} className="rounded-lg bg-slate-50 p-3 text-center">
              <x.icon className="mx-auto h-4 w-4 text-emerald-600" />
              <p className="mt-1 text-lg font-bold leading-none text-slate-900">{x.n}</p>
              <p className="mt-1 text-[11px] text-slate-500">{x.label}</p>
            </div>
          ))}
        </div>
        <p className={`mt-3 flex items-center gap-1.5 text-xs font-medium ${missing === 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
          {missing === 0 ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
          {missing === 0 ? 'All tasks have a clear owner — nothing will fall through the cracks.' : `${missing} task${missing > 1 ? 's' : ''} still need${missing > 1 ? '' : 's'} an owner (fix in step 8).`}
        </p>
      </div>
    </div>
  );
}

/* ---------------- Wizard shell ---------------- */

const STEP_COMPONENTS = [StepDetails, StepTemplate, StepPeople, StepDocuments, StepPolicies, StepSessions, StepTrainings, StepTasks, StepReview];

export default function WizardView() {
  const draft = useOnboarding((s) => s.draft);
  const wizardStep = useOnboarding((s) => s.wizardStep);
  const setWizardStep = useOnboarding((s) => s.setWizardStep);
  const setView = useOnboarding((s) => s.setView);
  const launchDraft = useOnboarding((s) => s.launchDraft);
  const startWizard = useOnboarding((s) => s.startWizard);

  if (!draft) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-4 p-10 text-center">
          <Rocket className="h-10 w-10 text-emerald-600" />
          <p className="text-sm text-slate-500">No setup in progress. Start the guided onboarding flow.</p>
          <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={startWizard}>
            <UserPlus className="h-4 w-4" /> Start new onboarding
          </Button>
        </CardContent>
      </Card>
    );
  }

  const meta = STEP_META[wizardStep];
  const StepBody = STEP_COMPONENTS[wizardStep];
  const invalid = validateStep(wizardStep, draft);
  const isLast = wizardStep === STEP_META.length - 1;
  const nextMeta = !isLast ? STEP_META[wizardStep + 1] : null;

  const goNext = () => {
    if (validateStep(wizardStep, draft)) return;
    setWizardStep(Math.min(wizardStep + 1, STEP_META.length - 1));
  };

  const launch = () => {
    if (validateStep(wizardStep, draft)) return;
    const name = draft.name;
    launchDraft();
    toast.success(`Onboarding launched — ${name} just received their personal checklist`);
  };

  return (
    <div>
      <Stepper current={wizardStep} onGo={(i) => i < wizardStep && setWizardStep(i)} />

      <div className="mt-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-emerald-600">
          Step {wizardStep + 1} of {STEP_META.length}
        </p>
        <h2 className="text-xl font-bold text-slate-900">{meta.title}</h2>
        <p className="mt-0.5 max-w-2xl text-sm text-slate-500">{meta.hint}</p>
      </div>

      <Card className="mt-4">
        <CardContent className="p-5">
          <StepBody />
        </CardContent>
      </Card>

      <div className="mt-5 flex flex-wrap items-end justify-between gap-3">
        <div className="flex gap-2">
          {wizardStep > 0 && (
            <Button variant="outline" onClick={() => setWizardStep(wizardStep - 1)}>
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
          )}
          <Button
            variant="ghost"
            className="text-slate-500"
            onClick={() => {
              setView('home');
              toast('Draft saved — continue anytime from the pipeline', { icon: '💾' });
            }}
          >
            <Save className="h-4 w-4" /> Save & exit
          </Button>
        </div>
        <div className="text-right">
          {nextMeta && <p className="mb-1 text-xs text-slate-400">Next up: Step {wizardStep + 2} — {nextMeta.title}</p>}
          {isLast ? (
            <Button size="lg" disabled={!!invalid} className="bg-emerald-600 hover:bg-emerald-700" onClick={launch}>
              <Rocket className="h-5 w-5" /> Launch onboarding
            </Button>
          ) : (
            <Button size="lg" disabled={!!invalid} className="bg-emerald-600 hover:bg-emerald-700" onClick={goNext}>
              Continue <ArrowRight className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
      {invalid && <p className="mt-2 text-right text-xs font-medium text-amber-600">{invalid}</p>}
    </div>
  );
}
