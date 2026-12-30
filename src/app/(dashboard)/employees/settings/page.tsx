'use client'

/**
 * Employee Settings — new reference UI (Dec 2026).
 *
 * Full rebuild per the Genspark "Employee Module" design
 * (set/emp-settings.jsx): Identity group (Employee Code, Login
 * Credentials, Invite) + Operations group (Bulk Operations, Map
 * Company, Custom Fields), with live previews (next employee code,
 * credential email, invite email) on the right.
 *
 * Everything is DB-backed through /api/employee-module/config
 * (+ /api/employee-module/series and /api/employees/custom-fields).
 * The old tab-based credentials/invite/bulk/map/custom-fields UI is
 * replaced; its management screens live on as the sections below.
 */

import { useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { useAuthStore } from '@/store/authStore'
import { canAccessEmployeeSettings } from '@/lib/roleAccess'
import { SettingsShell, type ShellGroup } from '../_empui/emp-ui'
import '../_empui/emp-ui.css'
import { EmpCodeSettings, type SectionCtx } from '../_empui/sections-config'
import {
  LoginCredSettings, InviteSettings, BulkOpsSettings, MapCompanySettings, CustomFieldSettings,
} from '../_empui/sections-settings'
import { DocumentRequirementsSettings, documentRequirementsIssue, documentRequirementsOf } from '../_empui/section-documents'
import { useEmpModuleConfig } from '../_empui/use-emp-module-config'
import { useEmpAccess } from '../_empui/use-emp-access'

const TAB_KEY = 'emp_set_tab'

const GROUPS: ShellGroup[] = [
  {
    g: 'Identity',
    items: [
      { k: 'code', l: 'Employee Code', s: 'Prefix, dept code, separator, digits', ic: 'hash' },
      { k: 'login', l: 'Login Credentials', s: 'Username, password, delivery', ic: 'key' },
      { k: 'invite', l: 'Invite', s: 'Self-onboarding link & reminders', ic: 'send' },
    ],
  },
  {
    g: 'Operations',
    items: [
      { k: 'bulk', l: 'Bulk Operations', s: 'Import, update, invite, transfer', ic: 'layers' },
      { k: 'map', l: 'Map Company', s: 'Company → plant → branch mapping', ic: 'building' },
      // Document Requirements — which documents joiners must upload (mandatory * / optional)
      { k: 'documents', l: 'Document Requirements', s: 'What joiners must upload', ic: 'file' },
      { k: 'custom', l: 'Custom Fields', s: 'Extra profile fields', ic: 'wand' },
    ],
  },
]

/** nav key → settings section key in /api/employee-module/config */
const SECTION_OF: Record<string, string | null> = {
  code: 'employee_code',
  login: 'login_credentials',
  invite: 'invite',
  bulk: 'bulk_operations',
  map: 'map_company',
  documents: 'document_requirements',
  custom: null, // row-based CRUD — saves immediately
}

export default function EmployeeSettingsPage() {
  const { user, isLoading } = useAuthStore()
  const isAdmin = canAccessEmployeeSettings(user?.role)
  // Access & Permissions matrix (Employee Configuration) — "Settings" → View
  const access = useEmpAccess()
  const settingsAllowed = access.can('Settings', 'View')

  const cfg = useEmpModuleConfig()
  const [cur, setCur] = useState<string>(() =>
    typeof window !== 'undefined' ? (localStorage.getItem(TAB_KEY) || 'code') : 'code'
  )
  const setTab = (k: string) => { setCur(k); localStorage.setItem(TAB_KEY, k) }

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

  /* ── load state (BEFORE the access gate) ──
     The auth store hydrates asynchronously on every hard load (/auth/me),
     and the access matrix loads from /api/employee-module/config. Judging
     access before either lands rendered a permanent-looking "You do not
     have access to Employee Settings" to legitimate tenant admins on a
     plain F5 / direct URL — the reported Settings UI regression. */
  if (isLoading || !access.ready || cfg.loading) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-3 text-thb-text-muted">
        <span className="w-8 h-8 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
        <p className="text-sm">Loading Employee Settings…</p>
      </div>
    )
  }

  /* ── access gate ── */
  if (!isAdmin || !settingsAllowed) {
    return (
      <div className="py-16 text-center text-sm text-thb-text-muted">
        You do not have access to Employee Settings (denied by Access &amp; Permissions).
      </div>
    )
  }

  if (cfg.loadError || !cfg.sections) {
    return (
      <div className="py-16 text-center space-y-3">
        <p className="text-sm text-red-600">{cfg.loadError || 'Failed to load settings'}</p>
        <button onClick={() => cfg.reload()} className="px-4 py-2 rounded-lg bg-emerald-500 text-white text-sm font-medium">
          Retry
        </button>
      </div>
    )
  }

  const renderBody = () => {
    switch (cur) {
      case 'code': return <EmpCodeSettings ctx={ctx} />
      case 'login': return <LoginCredSettings ctx={ctx} />
      case 'invite': return <InviteSettings ctx={ctx} />
      case 'bulk': return <BulkOpsSettings ctx={ctx} />
      case 'map': return <MapCompanySettings ctx={ctx} />
      case 'documents': return <DocumentRequirementsSettings ctx={ctx} />
      case 'custom': return <CustomFieldSettings ctx={ctx} />
      default: return null
    }
  }

  const sectionKey = SECTION_OF[cur]

  // Document Requirements — a nameless / duplicated row would silently vanish
  // from the portal (effectiveDocumentSlots skips it), so the list is checked
  // before the section is saved.
  const saveSection = () => {
    if (!sectionKey) { toast('Custom fields save automatically', { icon: '✓' }); return }
    if (sectionKey === 'document_requirements') {
      const issue = documentRequirementsIssue(documentRequirementsOf(ctx.sections))
      if (issue) { toast.error(issue); return }
    }
    cfg.saveSection(sectionKey)
  }

  return (
    <div className="empui">
      <SettingsShell
        hero="Employee Settings"
        heroTone="green"
        crumb="Employee"
        groups={GROUPS}
        cur={cur}
        setCur={setTab}
        dirty={sectionKey ? cfg.isDirty(sectionKey) : false}
        saving={cfg.saving}
        onSave={saveSection}
        onReset={() => sectionKey && cfg.resetSection(sectionKey)}
      >
        {renderBody()}
      </SettingsShell>
    </div>
  )
}
