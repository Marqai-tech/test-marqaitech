'use client';

import toast from 'react-hot-toast';
import {
  ArrowLeft,
  Bell,
  ClipboardList,
  Compass,
  Eye,
  FileText,
  GraduationCap,
  Info,
  ShieldCheck,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { moduleProgress, overallProgress, useOnboarding, type ModuleKey } from '@/lib/onboarding2/store';
import { employeeById } from '@/lib/onboarding2/mockData';
import { Avatar, Chip, ProgressBar, Row, StatusBadge, scrollbarCls } from './bits';

const MODULE_INFO: Record<ModuleKey, { title: string; desc: string; icon: LucideIcon }> = {
  documents: { title: 'Documents', desc: 'Collect, verify & store joining documents', icon: FileText },
  policies: { title: 'Policy acknowledgement', desc: 'Policies the new hire must read & sign', icon: ShieldCheck },
  orientation: { title: 'Orientation', desc: 'Company, culture & way of working', icon: Compass },
  induction: { title: 'Induction', desc: 'Team, tools & role onboarding sessions', icon: Users },
  trainings: { title: 'Trainings', desc: 'Assigned learning with completion tracking', icon: GraduationCap },
  tasks: { title: 'Tasks', desc: 'Setup checklist with clear owners', icon: ClipboardList },
};

export default function TrackingView() {
  const hires = useOnboarding((s) => s.hires);
  const activeHireId = useOnboarding((s) => s.activeHireId);
  const setView = useOnboarding((s) => s.setView);
  const submitDocument = useOnboarding((s) => s.submitDocument);
  const verifyDocument = useOnboarding((s) => s.verifyDocument);
  const acknowledgePolicy = useOnboarding((s) => s.acknowledgePolicy);
  const completeSession = useOnboarding((s) => s.completeSession);
  const advanceTraining = useOnboarding((s) => s.advanceTraining);
  const completeTraining = useOnboarding((s) => s.completeTraining);
  const setTaskStatus = useOnboarding((s) => s.setTaskStatus);

  const hire = hires.find((h) => h.id === activeHireId);

  if (!hire) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-4 p-10 text-center">
          <Info className="h-10 w-10 text-slate-300" />
          <p className="text-sm text-slate-500">No hire selected. Pick someone from the pipeline to track their onboarding.</p>
          <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={() => setView('home')}>
            Go to pipeline
          </Button>
        </CardContent>
      </Card>
    );
  }

  const pct = overallProgress(hire);
  const mods = moduleProgress(hire);
  const progressOf = (key: ModuleKey) => {
    const m = mods.find((x) => x.key === key)!;
    return { ...m, pct: m.total === 0 ? 100 : Math.round((m.done / m.total) * 100) };
  };

  const ModuleHeader = ({ k }: { k: ModuleKey }) => {
    const info = MODULE_INFO[k];
    const m = progressOf(k);
    const Icon = info.icon;
    return (
      <>
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
            <Icon className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-bold text-slate-900">{info.title}</h3>
            <p className="truncate text-[11px] text-slate-400">{info.desc}</p>
          </div>
          <span className="shrink-0 text-xs font-semibold text-slate-500">
            {m.done}/{m.total}
          </span>
        </div>
        <ProgressBar value={m.pct} />
      </>
    );
  };

  return (
    <div className="space-y-5">
      {/* header */}
      <Card className="border-emerald-200">
        <CardContent className="flex flex-wrap items-center gap-4 p-5">
          <Button variant="ghost" size="icon" aria-label="Back to pipeline" onClick={() => setView('home')}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <Avatar name={hire.name} className="h-12 w-12" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-lg font-bold text-slate-900">{hire.name}</h2>
              <StatusBadge status={hire.status} />
            </div>
            <p className="truncate text-sm text-slate-500">
              {hire.position} · {hire.department} · joins {hire.startDate}
              {hire.launchedAt ? ` · launched ${hire.launchedAt}` : ''}
            </p>
          </div>
          <div className="w-full sm:w-52">
            <div className="mb-1 flex justify-between text-xs">
              <span className="text-slate-500">Overall progress</span>
              <span className="font-bold text-emerald-600">{pct}%</span>
            </div>
            <ProgressBar value={pct} />
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setView('employee')}>
              <Eye className="h-4 w-4" /> Employee view
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => toast.success(`Nudge sent — ${hire.name} will see it in their employee view`)}
            >
              <Bell className="h-4 w-4" /> Send nudge
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <p>
          Demo mode — the small buttons below simulate the new hire and owners completing items, so you can watch the whole
          workflow move in real time. In production these update automatically as people act.
        </p>
      </div>

      {/* modules */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {/* documents */}
        <Card>
          <CardContent className="space-y-3 p-5">
            <ModuleHeader k="documents" />
            <div className={`max-h-72 space-y-2 overflow-y-auto pr-1 ${scrollbarCls()}`}>
              {hire.documents.map((d) => (
                <Row key={d.id}>
                  <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800">
                    {d.name}
                    {d.required && <span className="ml-1 text-[10px] font-semibold text-amber-600">required</span>}
                  </span>
                  <Chip status={d.status} />
                  {d.status === 'pending' && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      onClick={() => {
                        submitDocument(hire.id, d.id);
                        toast.success(`${d.name} submitted — waiting for verification`);
                      }}
                    >
                      Submit
                    </Button>
                  )}
                  {d.status === 'submitted' && (
                    <Button
                      size="sm"
                      className="h-7 bg-emerald-600 px-2 text-xs hover:bg-emerald-700"
                      onClick={() => {
                        verifyDocument(hire.id, d.id);
                        toast.success(`${d.name} verified`);
                      }}
                    >
                      Verify
                    </Button>
                  )}
                </Row>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* policies */}
        <Card>
          <CardContent className="space-y-3 p-5">
            <ModuleHeader k="policies" />
            <div className={`max-h-60 space-y-2 overflow-y-auto pr-1 ${scrollbarCls()}`}>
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
                      Acknowledge
                    </Button>
                  )}
                </Row>
              ))}
            </div>
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => toast.success(`Reminder sent — ${hire.name} has ${hire.policies.filter((p) => p.status === 'sent').length} policy acknowledgement(s) pending`)}
            >
              <Bell className="h-4 w-4" /> Send acknowledgement reminder
            </Button>
          </CardContent>
        </Card>

        {/* orientation */}
        <Card>
          <CardContent className="space-y-3 p-5">
            <ModuleHeader k="orientation" />
            <div className={`max-h-72 space-y-2 overflow-y-auto pr-1 ${scrollbarCls()}`}>
              {hire.sessions.filter((s) => s.type === 'orientation').map((s) => (
                <Row key={s.id}>
                  <Compass className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800">
                    {s.title}
                    <span className="ml-1 text-[10px] text-slate-400">{s.day} · {s.time}</span>
                  </span>
                  <Badge variant="outline" className="shrink-0 text-[10px]">{s.ownerRole}</Badge>
                  <Chip status={s.status} />
                  {s.status === 'scheduled' && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      onClick={() => {
                        completeSession(hire.id, s.id);
                        toast.success(`${s.title} marked as completed`);
                      }}
                    >
                      Complete
                    </Button>
                  )}
                </Row>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* induction */}
        <Card>
          <CardContent className="space-y-3 p-5">
            <ModuleHeader k="induction" />
            <div className={`max-h-72 space-y-2 overflow-y-auto pr-1 ${scrollbarCls()}`}>
              {hire.sessions.filter((s) => s.type === 'induction').map((s) => (
                <Row key={s.id}>
                  <Users className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800">
                    {s.title}
                    <span className="ml-1 text-[10px] text-slate-400">{s.day} · {s.time}</span>
                  </span>
                  <Badge variant="outline" className="shrink-0 text-[10px]">{s.ownerRole}</Badge>
                  <Chip status={s.status} />
                  {s.status === 'scheduled' && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      onClick={() => {
                        completeSession(hire.id, s.id);
                        toast.success(`${s.title} marked as completed`);
                      }}
                    >
                      Complete
                    </Button>
                  )}
                </Row>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* trainings */}
        <Card>
          <CardContent className="space-y-3 p-5">
            <ModuleHeader k="trainings" />
            <div className={`max-h-72 space-y-2 overflow-y-auto pr-1 ${scrollbarCls()}`}>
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
                  {t.status === 'not-started' && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      onClick={() => {
                        advanceTraining(hire.id, t.id);
                        toast.success(`${t.name} started`);
                      }}
                    >
                      Start
                    </Button>
                  )}
                  {t.status === 'in-progress' && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => {
                          advanceTraining(hire.id, t.id);
                          toast.success(`Progress saved on ${t.name}`);
                        }}
                      >
                        +25%
                      </Button>
                      <Button
                        size="sm"
                        className="h-7 bg-emerald-600 px-2 text-xs hover:bg-emerald-700"
                        onClick={() => {
                          completeTraining(hire.id, t.id);
                          toast.success(`${t.name} completed`);
                        }}
                      >
                        Complete
                      </Button>
                    </>
                  )}
                </Row>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* tasks */}
        <Card>
          <CardContent className="space-y-3 p-5">
            <ModuleHeader k="tasks" />
            <div className={`max-h-72 space-y-2 overflow-y-auto pr-1 ${scrollbarCls()}`}>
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
                      </span>
                    ) : (
                      <span className="shrink-0 text-[10px] font-semibold text-amber-600">no owner</span>
                    )}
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
                    {t.status !== 'done' && (
                      <Button
                        size="sm"
                        className="h-7 bg-emerald-600 px-2 text-xs hover:bg-emerald-700"
                        onClick={() => {
                          setTaskStatus(hire.id, t.id, 'done');
                          toast.success(`${t.title} completed`);
                        }}
                      >
                        Done
                      </Button>
                    )}
                  </Row>
                );
              })}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
