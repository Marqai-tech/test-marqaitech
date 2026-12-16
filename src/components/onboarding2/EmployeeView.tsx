'use client';

import toast from 'react-hot-toast';
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  ClipboardList,
  FileText,
  GraduationCap,
  Info,
  ShieldCheck,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { overallProgress, useOnboarding } from '@/lib/onboarding2/store';
import { employeeById, type NewHire } from '@/lib/onboarding2/mockData';
import { Avatar, Chip, ProgressBar, Row, scrollbarCls } from './bits';

interface EmpNext {
  text: string;
  cta: string;
  run: () => void;
}

function computeEmployeeNext(
  hire: NewHire,
  api: {
    submitDocument: (hireId: string, docId: string) => void;
    acknowledgePolicy: (hireId: string, policyId: string) => void;
    completeSession: (hireId: string, sessionId: string) => void;
    advanceTraining: (hireId: string, trainingId: string) => void;
  },
): EmpNext | null {
  const doc = hire.documents.find((d) => d.status === 'pending');
  if (doc) {
    return {
      text: `Upload & submit: ${doc.name}`,
      cta: 'Submit document',
      run: () => {
        api.submitDocument(hire.id, doc.id);
        toast.success(`${doc.name} submitted — HR will verify it`);
      },
    };
  }
  const pol = hire.policies.find((p) => p.status === 'sent');
  if (pol) {
    return {
      text: `Read & acknowledge: ${pol.name}`,
      cta: 'Acknowledge policy',
      run: () => {
        api.acknowledgePolicy(hire.id, pol.id);
        toast.success(`${pol.name} acknowledged`);
      },
    };
  }
  const ses = hire.sessions.find((s) => s.status === 'scheduled');
  if (ses) {
    return {
      text: `Attend: ${ses.title} (${ses.day}, ${ses.time})`,
      cta: 'Mark attended',
      run: () => {
        api.completeSession(hire.id, ses.id);
        toast.success(`${ses.title} marked as attended`);
      },
    };
  }
  const trn = hire.trainings.find((t) => t.status !== 'completed');
  if (trn) {
    return {
      text: `${trn.status === 'not-started' ? 'Start' : 'Continue'} training: ${trn.name} (${trn.duration})`,
      cta: trn.status === 'not-started' ? 'Start training' : 'Continue training',
      run: () => {
        api.advanceTraining(hire.id, trn.id);
        toast.success(`Progress saved on ${trn.name}`);
      },
    };
  }
  return null;
}

function EmpSection({
  title,
  icon: Icon,
  children,
  className,
}: {
  title: string;
  icon: LucideIcon;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white p-4 ${className ?? ''}`}>
      <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900">
        <Icon className="h-4 w-4 text-emerald-600" /> {title}
      </h3>
      <div className={`space-y-2 ${scrollbarCls()}`}>{children}</div>
    </section>
  );
}

export default function EmployeeView() {
  const hires = useOnboarding((s) => s.hires);
  const activeHireId = useOnboarding((s) => s.activeHireId);
  const setView = useOnboarding((s) => s.setView);
  const submitDocument = useOnboarding((s) => s.submitDocument);
  const acknowledgePolicy = useOnboarding((s) => s.acknowledgePolicy);
  const completeSession = useOnboarding((s) => s.completeSession);
  const advanceTraining = useOnboarding((s) => s.advanceTraining);
  const setTaskStatus = useOnboarding((s) => s.setTaskStatus);

  const hire = hires.find((h) => h.id === activeHireId);

  if (!hire) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-4 p-10 text-center">
          <Info className="h-10 w-10 text-slate-300" />
          <p className="text-sm text-slate-500">No hire selected. Pick someone from the pipeline to open their employee view.</p>
          <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={() => setView('home')}>
            Go to pipeline
          </Button>
        </CardContent>
      </Card>
    );
  }

  const api = { submitDocument, acknowledgePolicy, completeSession, advanceTraining };
  const next = computeEmployeeNext(hire, api);
  const pct = overallProgress(hire);
  const first = hire.name.split(' ')[0];
  const manager = employeeById(hire.managerId);
  const buddy = employeeById(hire.buddyId);
  const openTasks = hire.tasks.filter((t) => t.status !== 'done').length;
  const pendingDocs = hire.documents.filter((d) => d.status !== 'verified').length;
  const pendingPolicies = hire.policies.filter((p) => p.status === 'sent').length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" className="text-slate-500" onClick={() => setView('tracking')}>
          <ArrowLeft className="h-4 w-4" /> Back to tracking
        </Button>
        <p className="text-xs text-slate-400">This is exactly what {first} sees after login — one clear next action at a time.</p>
      </div>

      {/* hero */}
      <section className="rounded-2xl bg-gradient-to-br from-emerald-600 to-emerald-500 p-6 text-white shadow">
        <div className="flex items-center gap-2">
          <Avatar name={hire.name} className="h-10 w-10 bg-white/20 text-white" />
          <div>
            <p className="text-xs text-emerald-100">Employee view · logged in as {hire.name}</p>
            <p className="text-lg font-bold leading-tight">Welcome aboard, {first}!</p>
          </div>
        </div>

        <div className="mt-4 rounded-xl bg-white/10 p-4 backdrop-blur">
          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-100">
            <Sparkles className="h-3.5 w-3.5" /> Your next action
          </p>
          {next ? (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <p className="text-lg font-semibold">{next.text}</p>
              <Button className="bg-white text-emerald-700 hover:bg-emerald-50" onClick={next.run}>
                {next.cta} <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          ) : (
            <p className="mt-2 text-lg font-semibold">All done — your onboarding is complete. Welcome to the team!</p>
          )}
        </div>

        <div className="mt-4 flex items-center gap-3">
          <ProgressBar value={pct} className="flex-1 bg-white/25 [&>div]:bg-white" />
          <span className="shrink-0 text-sm font-semibold">{pct}% done</span>
        </div>
        <p className="mt-1 text-xs text-emerald-100">
          {pendingDocs + pendingPolicies + openTasks} item(s) left · manager: {manager?.name ?? '—'} · buddy: {buddy?.name ?? '—'}
        </p>
      </section>

      {/* checklist sections */}
      <div className="grid gap-4 lg:grid-cols-2">
        <EmpSection title="My documents" icon={FileText}>
          {hire.documents.map((d) => (
            <Row key={d.id}>
              <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800">
                {d.name}
                {d.required && <span className="ml-1 text-[10px] font-semibold text-amber-600">required</span>}
              </span>
              <Chip status={d.status} />
              {d.status === 'pending' ? (
                <Button
                  size="sm"
                  className="h-7 bg-emerald-600 px-2 text-xs hover:bg-emerald-700"
                  onClick={() => {
                    submitDocument(hire.id, d.id);
                    toast.success(`${d.name} submitted`);
                  }}
                >
                  Submit
                </Button>
              ) : d.status === 'submitted' ? (
                <span className="shrink-0 text-[10px] text-slate-400">waiting for HR verification</span>
              ) : null}
            </Row>
          ))}
        </EmpSection>

        <EmpSection title="Policies to acknowledge" icon={ShieldCheck}>
          {hire.policies.map((p) => (
            <Row key={p.id}>
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800">
                {p.name}
                <span className="ml-1 text-[10px] text-slate-400">{p.category}</span>
              </span>
              <Chip status={p.status} />
              {p.status === 'sent' && (
                <Button
                  size="sm"
                  className="h-7 bg-emerald-600 px-2 text-xs hover:bg-emerald-700"
                  onClick={() => {
                    acknowledgePolicy(hire.id, p.id);
                    toast.success(`${p.name} acknowledged`);
                  }}
                >
                  Read & acknowledge
                </Button>
              )}
            </Row>
          ))}
        </EmpSection>

        <EmpSection title="My schedule" icon={CalendarDays}>
          {hire.sessions.map((s) => (
            <Row key={s.id}>
              {s.type === 'orientation' ? (
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              ) : (
                <Users className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              )}
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800">
                {s.title}
                <span className="ml-1 text-[10px] text-slate-400">{s.day} · {s.time}</span>
              </span>
              <Badge variant="outline" className="shrink-0 text-[10px]">{s.type}</Badge>
              <Chip status={s.status} />
              {s.status === 'scheduled' && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    completeSession(hire.id, s.id);
                    toast.success(`${s.title} marked as attended`);
                  }}
                >
                  Attend
                </Button>
              )}
            </Row>
          ))}
        </EmpSection>

        <EmpSection title="My trainings" icon={GraduationCap}>
          {hire.trainings.map((t) => (
            <Row key={t.id}>
              <GraduationCap className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800">
                {t.name}
                <span className="ml-1 text-[10px] text-slate-400">{t.duration} · {t.mode}</span>
              </span>
              <span className="w-16 shrink-0">
                <ProgressBar value={t.progress} className="h-1.5" />
              </span>
              <span className="shrink-0 text-[10px] font-semibold text-slate-500">{t.progress}%</span>
              <Chip status={t.status} />
              {t.status !== 'completed' && (
                <Button
                  size="sm"
                  className="h-7 bg-emerald-600 px-2 text-xs hover:bg-emerald-700"
                  onClick={() => {
                    advanceTraining(hire.id, t.id);
                    toast.success(`Progress saved on ${t.name}`);
                  }}
                >
                  {t.status === 'not-started' ? 'Start' : 'Continue'}
                </Button>
              )}
            </Row>
          ))}
        </EmpSection>

        <EmpSection title="Team tasks handled for me" icon={ClipboardList} className="lg:col-span-2">
          {hire.tasks.map((t) => {
            const owner = employeeById(t.ownerId);
            return (
              <Row key={t.id}>
                <ClipboardList className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800">
                  {t.title}
                  <span className="ml-1 text-[10px] text-slate-400">{t.due}</span>
                </span>
                {owner ? (
                  <span className="flex shrink-0 items-center gap-1">
                    <Avatar name={owner.name} className="h-5 w-5 text-[9px]" />
                    <span className="text-[10px] font-medium text-slate-600">{owner.name}</span>
                    <span className="text-[10px] text-slate-400">({owner.role})</span>
                  </span>
                ) : null}
                <Chip status={t.status} />
                {t.status === 'todo' && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      setTaskStatus(hire.id, t.id, 'in-progress');
                      toast.success(`${t.title} started`);
                    }}
                  >
                    Start
                  </Button>
                )}
                {t.status === 'in-progress' && (
                  <Button
                    size="sm"
                    className="h-7 bg-emerald-600 px-2 text-xs hover:bg-emerald-700"
                    onClick={() => {
                      setTaskStatus(hire.id, t.id, 'done');
                      toast.success(`${t.title} completed`);
                    }}
                  >
                    Mark done
                  </Button>
                )}
              </Row>
            );
          })}
          <p className="text-[11px] text-slate-400">Your manager, buddy and other owners are handling these — you can watch the status live.</p>
        </EmpSection>
      </div>
    </div>
  );
}
