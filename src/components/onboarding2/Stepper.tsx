'use client';

import {
  Check,
  ClipboardList,
  Compass,
  FileText,
  GraduationCap,
  LayoutTemplate,
  Rocket,
  ShieldCheck,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react';

const STEPS: { label: string; icon: LucideIcon }[] = [
  { label: 'Details', icon: UserPlus },
  { label: 'Template', icon: LayoutTemplate },
  { label: 'People', icon: Users },
  { label: 'Documents', icon: FileText },
  { label: 'Policies', icon: ShieldCheck },
  { label: 'Induction', icon: Compass },
  { label: 'Trainings', icon: GraduationCap },
  { label: 'Tasks', icon: ClipboardList },
  { label: 'Launch', icon: Rocket },
];

export default function Stepper({ current, onGo }: { current: number; onGo: (i: number) => void }) {
  return (
    <nav aria-label="Onboarding setup steps" className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-3">
      <ol className="flex min-w-max items-start">
        {STEPS.map((s, i) => {
          const done = i < current;
          const active = i === current;
          const Icon = s.icon;
          return (
            <li key={s.label} className="flex items-center">
              <button
                type="button"
                disabled={i >= current}
                onClick={() => onGo(i)}
                className={`flex flex-col items-center gap-1 rounded-lg px-2 py-1.5 disabled:cursor-default ${
                  active ? 'bg-emerald-50' : ''
                } ${done ? 'cursor-pointer hover:bg-slate-50' : ''}`}
              >
                <span
                  className={`flex h-8 w-8 items-center justify-center rounded-full border-2 text-xs font-semibold transition-colors ${
                    done
                      ? 'border-emerald-600 bg-emerald-600 text-white'
                      : active
                        ? 'border-emerald-600 bg-white text-emerald-700'
                        : 'border-slate-200 bg-white text-slate-400'
                  }`}
                >
                  {done ? <Check className="h-4 w-4" /> : <Icon className="h-4 w-4" />}
                </span>
                <span
                  className={`whitespace-nowrap text-[11px] font-medium ${
                    active ? 'text-emerald-700' : done ? 'text-slate-600' : 'text-slate-400'
                  }`}
                >
                  {i + 1}. {s.label}
                </span>
              </button>
              {i < STEPS.length - 1 && (
                <span aria-hidden="true" className={`mx-0.5 mt-4 h-0.5 w-4 sm:w-6 ${i < current ? 'bg-emerald-500' : 'bg-slate-200'}`} />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
