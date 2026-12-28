'use client'

/**
 * Employee Configuration — new reference UI (Dec 2026).
 *
 * Full rebuild per the Genspark "Employee Module" design
 * (set/emp-config.jsx): a settings shell with left nav (Profile /
 * Policies groups), Quick presets + the field matrix for Profile
 * Fields.
 *
 * BUG_344: Employee Code is NOT configured here any more — Settings >
 * Employee Code is the single place for the code format & series.
 *
 * Everything is DB-backed through /api/employee-module/config
 * (EmployeeModuleSetting + EmployeeCodeSeries + EmployeeCustomField).
 * The old localStorage-only implementation is gone; saving now also
 * mirrors the flattened keys the Add Employee form reads.
 */

import { useEffect, useMemo, useState } from 'react'
import { useAuthStore } from '@/store/authStore'
import { canAccessEmployeeSettings } from '@/lib/roleAccess'
import { SettingsShell, type ShellGroup } from '../_empui/emp-ui'
import '../_empui/emp-ui.css'
import {
  ProfileFieldsCfg, ProbationNoticeCfg, AccessPermCfg,
  LoginSecurityCfg, OnbSepCfg, type SectionCtx,
} from '../_empui/sections-config'
import { CustomFieldDrawer } from '../_empui/sections-settings'
import { useEmpModuleConfig } from '../_empui/use-emp-module-config'
import { useEmpAccess } from '../_empui/use-emp-access'
import type { CustomFieldRow } from '../_empui/sections-config'

const TAB_KEY = 'emp_cfg_tab'

const GROUPS: ShellGroup[] = [
  {
    g: 'Profile',
    items: [
      // BUG_344: Employee Code removed — it belongs to Settings > Employee Code only.
      { k: 'fields', l: 'Profile Fields', s: 'Mandatory & when to fill', ic: 'fileCheck' },
    ],
  },
  {
    g: 'Policies',
    items: [
      { k: 'prob', l: 'Probation & Notice', s: 'Periods, extensions, buyout', ic: 'hourglass' },
      { k: 'access', l: 'Access & Permissions', s: 'Roles, actions, data scope', ic: 'shield' },
      { k: 'sec', l: 'Login & Security', s: 'Passwords, 2FA, sessions', ic: 'fingerprint' },
      { k: 'onb', l: 'Onboarding & Separation', s: 'Checklists & exit rules', ic: 'workflow' },
    ],
  },
]

/** nav key → settings section key in /api/employee-module/config */
const SECTION_OF: Record<string, string> = {
  fields: 'profile_fields',
  prob: 'probation_notice',
  access: 'access_permissions',
  sec: 'login_security',
  onb: 'onboarding_separation',
}

export default function EmployeeConfigurationPage() {
  const { user, isLoading } = useAuthStore()
  const isAdmin = canAccessEmployeeSettings(user?.role)
  // Access & Permissions matrix — "Settings" → View gates the whole Configuration screen
  const access = useEmpAccess()
  const settingsAllowed = access.can('Settings', 'View')

  const cfg = useEmpModuleConfig()
  // BUG_344: a stale localStorage tab (e.g. 'code' from before the Employee
  // Code tab was removed here) must fall back to a nav item that still exists.
  const validKeys = GROUPS.flatMap(g => g.items.map(i => i.k))
  const [cur, setCur] = useState<string>(() => {
    if (typeof window === 'undefined') return 'fields'
    const saved = localStorage.getItem(TAB_KEY) || 'fields'
    return validKeys.includes(saved) ? saved : 'fields'
  })
  const setTab = (k: string) => { setCur(k); localStorage.setItem(TAB_KEY, k) }

  const [cfOpen, setCfOpen] = useState(false)
  const [cfEdit, setCfEdit] = useState<CustomFieldRow | null>(null)

  useEffect(() => { localStorage.setItem(TAB_KEY, cur) }, [cur])

  const ctx: SectionCtx = useMemo(() => ({
    sections: cfg.sections || {},
    upd: cfg.upd,
    departments: cfg.departments,
    series: cfg.series,
    setSeries: cfg.setSeries,
    customFields: cfg.customFields,
    setCustomFields: cfg.setCustomFields,
  }), [cfg.sections, cfg.upd, cfg.departments, cfg.series, cfg.setSeries, cfg.customFields, cfg.setCustomFields])

  /* ── load state (BEFORE the access gate) — the auth store hydrates on every
     hard load (/auth/me) and the matrix loads from the config API; judging
     access before either lands showed "You do not have access to Employee
     Configuration" to legitimate tenant admins on a plain F5 / direct URL. */
  if (isLoading || !access.ready || cfg.loading) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-3 text-thb-text-muted">
        <span className="w-8 h-8 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
        <p className="text-sm">Loading Employee Configuration…</p>
      </div>
    )
  }

  /* ── access gate ── */
  if (!isAdmin || !settingsAllowed) {
    return (
      <div className="py-16 text-center text-sm text-thb-text-muted">
        You do not have access to Employee Configuration.
      </div>
    )
  }

  if (cfg.loadError || !cfg.sections) {
    return (
      <div className="py-16 text-center space-y-3">
        <p className="text-sm text-red-600">{cfg.loadError || 'Failed to load configuration'}</p>
        <button onClick={() => cfg.reload()} className="px-4 py-2 rounded-lg bg-emerald-500 text-white text-sm font-medium">
          Retry
        </button>
      </div>
    )
  }

  const sectionKey = SECTION_OF[cur] || 'profile_fields'
  const renderBody = () => {
    switch (cur) {
      // BUG_344: 'code' case removed — Employee Code lives in Settings only.
      case 'fields': return <ProfileFieldsCfg ctx={ctx} onAddCustomField={() => { setCfEdit(null); setCfOpen(true) }} />
      case 'prob': return <ProbationNoticeCfg ctx={ctx} />
      case 'access': return <AccessPermCfg ctx={ctx} />
      case 'sec': return <LoginSecurityCfg ctx={ctx} />
      case 'onb': return <OnbSepCfg ctx={ctx} />
      default: return null
    }
  }

  return (
    <div className="empui">
      <SettingsShell
        hero="Employee Configuration"
        heroTone="ink"
        crumb="Employee"
        groups={GROUPS}
        cur={cur}
        setCur={setTab}
        dirty={cfg.isDirty(sectionKey)}
        saving={cfg.saving}
        onSave={() => cfg.saveSection(sectionKey)}
        onReset={() => cfg.resetSection(sectionKey)}
      >
        {renderBody()}

        {/* shared Add Custom Field drawer (Profile Fields → Custom Field) */}
        <CustomFieldDrawer
          open={cfOpen}
          onClose={() => setCfOpen(false)}
          edit={cfEdit}
          onSaved={(f, isNew) => cfg.setCustomFields(isNew ? [...cfg.customFields, f] : cfg.customFields.map(r => r.id === f.id ? f : r))}
          onDeleted={id => cfg.setCustomFields(cfg.customFields.filter(r => r.id !== id))}
        />
      </SettingsShell>
    </div>
  )
}
