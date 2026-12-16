'use client'

import {
  Activity, Boxes, Eye, LayoutDashboard, Rocket, RotateCcw, Users,
} from 'lucide-react'
import { toast } from 'react-hot-toast'
import { cn } from '@/lib/utils'
import { useOnboarding } from '@/lib/onboarding2/store'
import DashboardView from '@/components/onboarding2/DashboardView'
import HomeView from '@/components/onboarding2/HomeView'
import WizardView from '@/components/onboarding2/WizardView'
import TrackingView from '@/components/onboarding2/TrackingView'
import EmployeeView from '@/components/onboarding2/EmployeeView'

const TABS = [
  { id: 'dashboard', label: 'Onboarding Dashboard', icon: LayoutDashboard },
  { id: 'home', label: 'Pipeline', icon: Users },
  { id: 'wizard', label: 'New Onboarding', icon: Rocket },
  { id: 'tracking', label: 'Tracking', icon: Activity },
  { id: 'employee', label: 'Employee View', icon: Eye },
] as const

export default function Onboarding2Page() {
  const view = useOnboarding((s) => s.view)
  const setView = useOnboarding((s) => s.setView)
  const activeHireId = useOnboarding((s) => s.activeHireId)
  const openTracking = useOnboarding((s) => s.openTracking)
  const startWizard = useOnboarding((s) => s.startWizard)
  const hires = useOnboarding((s) => s.hires)
  const resetDemo = useOnboarding((s) => s.resetDemo)

  const goTrackingTab = () => {
    if (activeHireId) {
      openTracking(activeHireId)
      return
    }
    const first = hires.find((h) => h.status === 'launched') ?? hires[0]
    if (first) openTracking(first.id)
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      {/* top bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-white">
              <Boxes className="h-5 w-5" />
            </span>
            <div className="leading-tight">
              <p className="text-sm font-bold text-slate-900">Onboarding 2.0</p>
              <p className="text-[10px] font-medium uppercase tracking-wide text-slate-400">MarqAI HRMS · guided workflow</p>
            </div>
            <span className="ml-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">MOCK DATA</span>
          </div>

          <nav className="ml-auto flex items-center gap-1 overflow-x-auto" aria-label="Onboarding views">
            {TABS.map((t) => {
              const Icon = t.icon
              const active = view === t.id
              return (
                <button
                  key={t.id}
                  type="button"
                  data-testid={`nav-${t.id}`}
                  onClick={() => {
                    if (t.id === 'dashboard') setView('dashboard')
                    else if (t.id === 'home') setView('home')
                    else if (t.id === 'wizard') startWizard()
                    else if (t.id === 'tracking') goTrackingTab()
                    else {
                      if (activeHireId) setView('employee')
                      else goTrackingTab()
                    }
                  }}
                  className={cn(
                    'inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition-colors',
                    active ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800',
                  )}
                >
                  <Icon className="h-4 w-4" /> {t.label}
                </button>
              )
            })}
            <button
              type="button"
              onClick={() => { resetDemo(); toast('Demo reset — pipeline restored', { icon: '↺' }) }}
              className="ml-1 inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-semibold text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </button>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        {view === 'dashboard' ? (
          <DashboardView />
        ) : (
          <div className="mx-auto max-w-6xl px-4 py-6">
            {view === 'home' && <HomeView />}
            {view === 'wizard' && <WizardView />}
            {view === 'tracking' && <TrackingView />}
            {view === 'employee' && <EmployeeView />}
          </div>
        )}
      </main>

      <footer className="mt-auto border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-[11px] text-slate-400">
          <span>Onboarding 2.0 — dashboard + guided redesign · the classic onboarding screens remain available</span>
          <span>Dashboard → Pipeline → Wizard → Details → Template → People → Documents → Policies → Induction → Trainings → Tasks → Launch</span>
        </div>
      </footer>
    </div>
  )
}
