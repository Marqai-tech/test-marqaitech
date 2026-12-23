'use client'

/**
 * Shared state hook for the Employee Configuration & Settings pages.
 * Owns the /api/employee-module/config round-trip: load, per-section
 * dirty tracking, save (PUT) and reset, plus the legacy localStorage
 * mirror consumed by the Add Employee form.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { getAuthHeaders, mirrorLegacySettings } from './emp-ui'
import type { DeptInfo, SeriesRow, CustomFieldRow } from './sections-config'
import { DEFAULT_EMPLOYEE_CODE, type EmployeeCodeSection, type ProbationNoticeSection } from '@/lib/employee-module-defaults'

export interface ConfigPayload {
  sections: Record<string, any>
  series: SeriesRow[]
  customFields: CustomFieldRow[]
  departments: DeptInfo[]
  companies: any[]
}

export function useEmpModuleConfig() {
  const [sections, setSections] = useState<Record<string, any> | null>(null)
  const [saved, setSaved] = useState<Record<string, any> | null>(null)
  const [series, setSeries] = useState<SeriesRow[]>([])
  // BUG_434 — the Employee Code series are part of the Employee Code section:
  // adding / editing / deleting one marks the section unsaved so the page-level
  // "Save Changes" lights up instead of saying "Nothing to save".
  const [savedSeries, setSavedSeries] = useState<SeriesRow[]>([])
  const [customFields, setCustomFields] = useState<CustomFieldRow[]>([])
  const [departments, setDepartments] = useState<DeptInfo[]>([])
  const [companies, setCompanies] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const load = useCallback(async (silent = false) => {
    try {
      const res = await fetch('/api/employee-module/config', { headers: getAuthHeaders() })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data: ConfigPayload = await res.json()
      const secs = { ...data.sections }
      // Pick a sensible default department for the code preview once
      let ec = secs.employee_code as EmployeeCodeSection
      if (!ec.dept && data.departments.length) {
        ec = { ...ec, dept: (data.departments.find(d => d.code) || data.departments[0]).name }
        secs.employee_code = ec
      }
      // Companies travel with the section state (Map Company table + defaults)
      secs.__companies = data.companies || []
      setSections(secs)
      setSaved(JSON.parse(JSON.stringify(secs)))
      setSeries(data.series || [])
      setSavedSeries(JSON.parse(JSON.stringify(data.series || [])))
      setCustomFields(data.customFields || [])
      setDepartments(data.departments || [])
      setCompanies(data.companies || [])
      setLoadError(null)
    } catch (e: any) {
      if (!silent) setLoadError(e.message || 'Failed to load configuration')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const upd = useCallback((key: string, value: any) => {
    setSections(s => (s ? { ...s, [key]: value } : s))
  }, [])

  const seriesDirty = useMemo(
    () => JSON.stringify(series) !== JSON.stringify(savedSeries),
    [series, savedSeries],
  )

  const sectionDiffers = useCallback((key: string) => {
    if (!sections || !saved) return false
    return JSON.stringify(sections[key]) !== JSON.stringify(saved[key])
  }, [sections, saved])

  // BUG_434 — 'employee_code' is dirty when the format panel changed OR when a
  // series row was added / edited / removed since the last save.
  const isDirty = useCallback((key: string) => {
    if (key === 'employee_code') return sectionDiffers(key) || seriesDirty
    return sectionDiffers(key)
  }, [sectionDiffers, seriesDirty])

  const dirtyKeys = useMemo(() => {
    if (!sections || !saved) return [] as string[]
    const keys = Object.keys(sections)
      .filter(k => !k.startsWith('__'))
      .filter(k => sectionDiffers(k))
    if (seriesDirty && !keys.includes('employee_code')) keys.push('employee_code')
    return keys
  }, [sections, saved, sectionDiffers, seriesDirty])

  /** Mirror the flattened legacy keys so the Add Employee form keeps working. */
  const mirror = useCallback((key: string, value: any) => {
    if (key === 'employee_code' && value) {
      const start = Math.max(1, parseInt(value.start || '1', 10) || 1)
      mirrorLegacySettings({
        employee_code_prefix: value.prefix || DEFAULT_EMPLOYEE_CODE.prefix,
        employee_code_sequence: start,
        employee_code_auto_generation: true,
      })
    }
    if (key === 'probation_notice' && value) {
      const pn = value as ProbationNoticeSection
      mirrorLegacySettings({
        employee_probation_period: pn.probEnabled ? pn.months : 0,
        employee_notice_period: Math.round((pn.noticeRows?.[0]?.noticeAfter || 60) / 30),
      })
    }
  }, [])

  const saveSection = useCallback(async (key: string) => {
    if (!sections || !sections[key]) return
    // BUG_434 — series rows are persisted by their own API; saving the
    // Employee Code section after a series change persists the format panel
    // (and re-syncs the Default series), so the button is never a dead
    // "Nothing to save".
    const onlySeriesChanged = key === 'employee_code' && seriesDirty && !sectionDiffers(key)
    if (!isDirty(key)) { toast('Nothing to save — no changes yet', { icon: 'ℹ️' }); return }
    setSaving(true)
    try {
      const value = JSON.parse(JSON.stringify(sections[key]))
      const res = await fetch('/api/employee-module/config', {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({ section: key, value }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      setSaved(s => (s ? { ...s, [key]: JSON.parse(JSON.stringify(value)) } : s))
      if (key === 'employee_code') setSavedSeries(JSON.parse(JSON.stringify(series)))
      mirror(key, value)
      toast.success(onlySeriesChanged ? 'Settings saved — Employee Code series synced' : 'Settings saved')
    } catch (e: any) {
      toast.error(e.message || 'Failed to save settings')
    } finally {
      setSaving(false)
    }
  }, [sections, series, isDirty, sectionDiffers, seriesDirty, mirror])

  const resetSection = useCallback((key: string) => {
    setSections(s => {
      if (!s || !saved) return s
      const next = { ...s, [key]: JSON.parse(JSON.stringify(saved[key])) }
      return next
    })
    // BUG_434 — series rows are already persisted through their own API, so
    // there is nothing to roll back for them; clearing the flag here keeps the
    // Save button honest (nothing unsaved remains).
    if (key === 'employee_code') setSavedSeries(JSON.parse(JSON.stringify(series)))
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => toast('Restored last saved values', { icon: '↺' }), 50)
  }, [saved, series])

  return {
    sections, saved, series, setSeries, customFields, setCustomFields,
    departments, companies, loading, loadError, saving,
    upd, isDirty, dirtyKeys, saveSection, resetSection, reload: () => load(true),
  }
}
