'use client'

/**
 * useEmpAccess — client-side enforcement of the Access & Permissions
 * matrix configured on /employees/configuration (stored per tenant in
 * EmployeeModuleSetting 'access_permissions').
 *
 * Role → matrix row mapping mirrors the server-side empRoleIndex():
 *   super_admin / tenant_admin / ceo → Tenant Admin
 *   admin / hr_admin / hr_manager    → HR Admin
 *   hr_executive / hr                → HR Executive
 *   manager                          → Manager
 *   everyone else                    → Employee
 *
 * Usage:
 *   const { can, ready, denied } = useEmpAccess()
 *   {can('Employee Profile', 'Create') && <AddEmployeeButton />}
 */

import { useEffect, useMemo, useState } from 'react'
import { useAuthStore } from '@/store/authStore'
import {
  ACCESS_MODS,
  ACCESS_ACTS,
  DEFAULT_ACCESS_PERMISSIONS,
  type AccessPermissionsSection,
} from '@/lib/employee-module-defaults'

export function empRoleIndexClient(role?: string | null): number {
  const r = String(role || 'employee').toLowerCase()
  if (r === 'super_admin' || r === 'tenant_admin' || r === 'ceo') return 0
  if (r === 'admin' || r === 'hr_admin' || r === 'hr_manager') return 1
  if (r === 'hr_executive' || r === 'hr' || r === 'hr_exec') return 2
  if (r === 'manager') return 3
  return 4
}

export interface EmpAccess {
  /** true when the configured matrix allows role × module × action */
  can: (module: string, action: string) => boolean
  /** true once the matrix has loaded (before that can() returns true to avoid flicker) */
  ready: boolean
  matrix: AccessPermissionsSection | null
  roleIndex: number
}

export function useEmpAccess(): EmpAccess {
  const user = useAuthStore(s => s.user)
  const role = user?.role as string | undefined
  const roleIndex = empRoleIndexClient(role)
  const isSuper = String(role || '').toLowerCase() === 'super_admin'

  const [matrix, setMatrix] = useState<AccessPermissionsSection | null>(null)
  const [matrixReady, setMatrixReady] = useState(false)
  // super_admins never fetch the matrix — readiness is derived, not set from
  // inside the effect (setState directly in an effect body breaks the
  // react-hooks rules and can cascade renders).
  const ready = isSuper || matrixReady

  useEffect(() => {
    if (isSuper) return
    let alive = true
    fetch('/api/employee-module/config', { headers: authHeaders() })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (!alive) return
        const sec = data?.sections?.access_permissions as AccessPermissionsSection | undefined
        if (sec?.matrix) setMatrix(sec)
      })
      .catch(() => { /* fetch failed → fall back to the default matrix below, never a blanket deny */ })
      .finally(() => { if (alive) setMatrixReady(true) })
    return () => { alive = false }
  }, [isSuper])

  const can = useMemo(() => {
    return (module: string, action: string) => {
      if (isSuper) return true
      const m = (ACCESS_MODS as readonly string[]).indexOf(module)
      const a = (ACCESS_ACTS as readonly string[]).indexOf(action)
      if (m < 0 || a < 0) return false
      // Fail open only while the matrix is still loading (avoids the whole
      // dashboard flashing away for authorized roles); after load, decide on
      // the matrix.
      if (!ready) return true
      // No saved matrix (fresh tenant that never opened Employee
      // Configuration, API hiccup, legacy shape) → the SAME merged-over-
      // defaults rules the server enforces (Tenant Admin row is all-allow),
      // never a blanket deny that locked admins out of Settings/Configuration.
      const rows = matrix?.matrix?.length ? matrix.matrix : DEFAULT_ACCESS_PERMISSIONS.matrix
      const v = rows?.[roleIndex]?.[m]?.[a]
      return v === 1
    }
  }, [isSuper, ready, matrix, roleIndex])

  return { can, ready, matrix, roleIndex }
}

function authHeaders(): Record<string, string> {
  if (typeof window === 'undefined') return {}
  const t = localStorage.getItem('tb_token')
  return { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }
}
