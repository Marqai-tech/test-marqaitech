'use client';

import {
  ArrowRight,
  CalendarDays,
  ClipboardList,
  Compass,
  FileText,
  GraduationCap,
  ShieldCheck,
  Sparkles,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { moduleProgress, nextAction, overallProgress, useOnboarding } from '@/lib/onboarding2/store';
import type { NewHire } from '@/lib/onboarding2/mockData';
import { Avatar, ProgressBar, StatusBadge } from './bits';

const MODULE_ICONS: Record<string, LucideIcon> = {
  documents: FileText,
  policies: ShieldCheck,
  orientation: Compass,
  induction: Users,
  trainings: GraduationCap,
  tasks: ClipboardList,
};

function Stat({ label, value, icon: Icon }: { label: string; value: string | number; icon: LucideIcon }) {
  return (
    <Card>
      <CardContent className="flex items-center gap-3 p-4">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
          <Icon className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <p className="text-xl font-bold leading-tight text-slate-900">{value}</p>
          <p className="truncate text-xs text-slate-500">{label}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function HireCard({ hire }: { hire: NewHire }) {
  const setView = useOnboarding((s) => s.setView);
  const openTracking = useOnboarding((s) => s.openTracking);
  const na = nextAction(hire);
  const pct = overallProgress(hire);

  const go = () => {
    if (na.view === 'wizard') setView('wizard');
    else openTracking(hire.id);
  };

  return (
    <Card className="transition-shadow hover:shadow-md">
      <CardContent className="p-5">
        <div className="flex items-start gap-3">
          <Avatar name={hire.name} className="h-11 w-11 text-sm" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate font-semibold text-slate-900">{hire.name}</h3>
              <StatusBadge status={hire.status} />
            </div>
            <p className="truncate text-sm text-slate-500">
              {hire.position} · {hire.department}
            </p>
            <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-400">
              <CalendarDays className="h-3 w-3" /> joins {hire.startDate}
              {hire.launchedAt ? ` · launched ${hire.launchedAt}` : ''}
            </p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-xl font-bold leading-tight text-emerald-600">{pct}%</p>
            <p className="text-[11px] text-slate-400">complete</p>
          </div>
        </div>

        <ProgressBar value={pct} className="mt-3" />

        <div className="mt-3 flex flex-wrap gap-1.5">
          {moduleProgress(hire).map((m) => {
            const Icon = MODULE_ICONS[m.key] ?? FileText;
            const complete = m.total > 0 && m.done === m.total;
            return (
              <span
                key={m.key}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  m.total === 0
                    ? 'border-slate-200 bg-slate-50 text-slate-400'
                    : complete
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                <Icon className="h-3 w-3" />
                {m.label} {m.total > 0 ? `${m.done}/${m.total}` : '—'}
              </span>
            );
          })}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
          <p className="min-w-0 flex-1 text-sm text-slate-600">
            <span className="text-slate-400">Next: </span>
            <span className="font-medium">{na.headline}</span>
          </p>
          <Button onClick={go} className="shrink-0 bg-emerald-600 hover:bg-emerald-700">
            {na.cta} <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function HomeView() {
  const hires = useOnboarding((s) => s.hires);
  const draft = useOnboarding((s) => s.draft);
  const startWizard = useOnboarding((s) => s.startWizard);

  const launched = hires.filter((h) => h.status === 'launched');
  const completed = hires.filter((h) => h.status === 'completed');
  const avg = launched.length ? Math.round(launched.reduce((a, h) => a + overallProgress(h), 0) / launched.length) : 0;

  const rank = (h: NewHire) => (h.status === 'draft' ? 0 : h.status === 'launched' ? 1 : 2);
  const sorted = [...hires].sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.status === 'launched' && b.status === 'launched') return overallProgress(a) - overallProgress(b);
    return 0;
  });

  return (
    <div className="space-y-6">
      {/* hero */}
      <section className="rounded-2xl bg-gradient-to-br from-emerald-600 via-emerald-600 to-emerald-500 p-6 text-white sm:p-8">
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5" />
          <span className="text-xs font-semibold uppercase tracking-wider text-emerald-100">Onboarding 2.0 — new guided workflow</span>
        </div>
        <h1 className="mt-2 max-w-3xl text-2xl font-bold tracking-tight sm:text-3xl">
          Every new hire gets one clear path from offer letter to Day 30.
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-emerald-50">
          Nine guided steps with a clear next action on every screen — documents, policies with acknowledgement, orientation,
          induction, trainings and tasks, all in one flow.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button size="lg" className="bg-white text-emerald-700 hover:bg-emerald-50" onClick={startWizard}>
            <UserPlus className="h-5 w-5" /> {draft ? 'Continue draft setup' : 'Start new onboarding'}
          </Button>
          <span className="text-xs text-emerald-100">9 guided steps · nothing left to guess</span>
        </div>
      </section>

      {/* stats */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="In pipeline" value={hires.length} icon={Users} />
        <Stat label="Launched" value={launched.length} icon={UserPlus} />
        <Stat label="Completed" value={completed.length} icon={GraduationCap} />
        <Stat label="Avg progress" value={`${avg}%`} icon={ShieldCheck} />
      </div>

      {/* pipeline */}
      <section>
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-lg font-bold text-slate-900">Hiring pipeline</h2>
          <p className="text-xs text-slate-400">Sorted by what needs attention first</p>
        </div>
        {sorted.length === 0 ? (
          <Card>
            <CardContent className="p-8 text-center text-sm text-slate-500">
              No new hires yet. Click “Start new onboarding” to begin the guided flow.
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {sorted.map((h) => (
              <HireCard key={h.id} hire={h} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
