'use client'

import { useState, useEffect } from 'react'
import { FiHome, FiPlus, FiSearch, FiEye, FiEdit2, FiTrash2, FiX, FiLayers, FiInfo, FiAlertTriangle, FiCheckCircle, FiSettings, FiBriefcase, FiAlertCircle } from 'react-icons/fi'
import toast from 'react-hot-toast'
import { useCompanyData, apiFetch, fmtSalary, fmtDate, fmtDay, fmtTime, gradeCode, gradeName, getStatusBadge } from '@/components/company/useCompanyData'
import { CompanyRecord } from '@/components/company/useCompanyData'
import { validatePhone, validateEmail, validateWebsite, validateZipCode, phoneInputFilter, zipInputFilter, onlyDigits } from '@/lib/validators'
import { useCompanyContextStore } from '@/store/companyContextStore'
import { useAuthStore } from '@/store/authStore'

export default function CompaniesPage() {
  const { companies, branches, departments, loading, isAdmin, isSuperAdmin, isTenantAdmin, fetchCompanies } = useCompanyData()
  const { user } = useAuthStore()
  const { availableCompanyGroups, hydrated: ctxHydrated, hydrate } = useCompanyContextStore()

  const [search, setSearch] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<Record<string, string>>({})
  const [viewingRecord, setViewingRecord] = useState<CompanyRecord | null>(null)
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)
  const [deleteName, setDeleteName] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const inputClass = 'w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-400'
  const labelClass = 'block text-xs font-medium text-thb-text-secondary mb-1'
  const q = search.toLowerCase()
  const fCompanies = companies.filter(c =>
    c.name.toLowerCase().includes(q) || (c.code || '').toLowerCase().includes(q) || (c.city || '').toLowerCase().includes(q)
  )

  const getDefaultForm = (): Record<string, string> => ({
    name: '', code: '', companyGroupId: '', country: 'India', currency: 'INR', timezone: 'Asia/Kolkata',
    city: '', state: '', address: '', zipCode: '', phone: '', email: '', website: '', taxId: '', status: 'active',
    // ─── Company Module UI extension (Dec 2026) ───
    companyType: '', industryType: '', natureOfBusiness: '', registrationNo: '', establishmentDate: '',
    address2: '', address3: '', taluka: '', district: '', stdCode: '', faxNo: '',
    pan: '', tan: '', tin: '', pfNumber: '', pfFromDate: '', pfToDate: '', gratuityRegNo: '',
    sameRegAddress: 'true', regAddress1: '', regAddress2: '', regAddress3: '', regPinCode: '', regTaluka: '', regCity: '', regDistrict: '', regState: '', regCountry: 'India',
  })

  const getFormFromRecord = (r: CompanyRecord): Record<string, string> => {
    const f = getDefaultForm()
    Object.keys(f).forEach(k => { if ((r as Record<string, unknown>)[k] !== undefined && (r as Record<string, unknown>)[k] !== null) f[k] = String((r as Record<string, unknown>)[k]) })
    // ISO dates → yyyy-mm-dd for <input type="date">
    for (const dk of ['establishmentDate', 'pfFromDate', 'pfToDate']) {
      const v = (r as Record<string, unknown>)[dk]
      if (v) f[dk] = String(v).slice(0, 10)
    }
    // Registered address JSON block → flat form fields + same-as detection
    const reg = (r as unknown as { regAddress?: Record<string, unknown> | null }).regAddress
    if (reg && typeof reg === 'object') {
      const same = String(reg.address1 || '') === String(r.address || '') && String(reg.pinCode || '') === String(r.zipCode || '') && String(reg.city || '') === String(r.city || '')
      f.sameRegAddress = same ? 'true' : 'false'
      f.regAddress1 = String(reg.address1 ?? ''); f.regAddress2 = String(reg.address2 ?? ''); f.regAddress3 = String(reg.address3 ?? '')
      f.regPinCode = String(reg.pinCode ?? ''); f.regTaluka = String(reg.taluka ?? ''); f.regCity = String(reg.city ?? ''); f.regDistrict = String(reg.district ?? ''); f.regState = String(reg.state ?? ''); f.regCountry = String(reg.country ?? 'India')
    }
    return f
  }

  // PIN → location auto-fill for the corporate address block
  const lookupCompanyPin = async (pin: string) => {
    if (!/^\d{6}$/.test(pin)) return
    try {
      const res = await apiFetch<{ found: boolean; taluka?: string; city?: string; district?: string; state?: string; country?: string }>(`/api/geo/pincode?pin=${pin}`)
      if (res.found) {
        setForm(prev => ({ ...prev, taluka: res.taluka || prev.taluka, city: res.city || prev.city, district: res.district || prev.district, state: res.state || prev.state, country: res.country || prev.country || 'India' }))
        toast.success('Location found — Taluka, City, District, State & Country filled')
      } else {
        toast.error(res.message || 'Pin code not found — enter the location manually')
      }
    } catch {
      toast.error('Pin lookup unavailable — enter the location manually')
    }
  }

  const openAdd = () => {
    setEditingId(null)
    setForm(getDefaultForm())
    setShowForm(true)
    setViewingRecord(null)
    setDeleteConfirmId(null)
  }

  const openEdit = (r: CompanyRecord) => {
    setEditingId(r.id)
    setForm(getFormFromRecord(r))
    setShowForm(true)
    setViewingRecord(null)
    setDeleteConfirmId(null)
  }

  const openView = (r: CompanyRecord) => {
    setViewingRecord(r)
    setShowForm(false)
    setDeleteConfirmId(null)
  }

  const handleCancelForm = () => { setShowForm(false); setEditingId(null); setForm({}) }

  // Hydrate company context to get available groups
  useEffect(() => {
    if (!ctxHydrated) hydrate();
  }, [ctxHydrated, hydrate]);

  // BUG FIX: Auto-select the group company when only one exists.
  // Prevents UX issue where user fills form but forgets to select the only group.
  useEffect(() => {
    if (showForm && !editingId && !form.companyGroupId && availableCompanyGroups.length === 1) {
      setForm(prev => ({ ...prev, companyGroupId: availableCompanyGroups[0].id }));
    }
  }, [showForm, editingId, form.companyGroupId, availableCompanyGroups]);

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault()

    // Phone validation
    if (form.phone) {
      const phoneResult = validatePhone(form.phone)
      if (!phoneResult.valid) { toast.error(phoneResult.error || 'Invalid phone number'); return }
    }

    // Email validation
    if (form.email) {
      const emailResult = validateEmail(form.email)
      if (!emailResult.valid) { toast.error(emailResult.error || 'Invalid email'); return }
    }

    // Website validation
    if (form.website) {
      const websiteResult = validateWebsite(form.website)
      if (!websiteResult.valid) { toast.error(websiteResult.error || 'Invalid website URL'); return }
    }

    // ZIP code validation (Task 63 — was missing entirely)
    if (form.zipCode) {
      const zipResult = validateZipCode(form.zipCode)
      if (!zipResult.valid) { toast.error(zipResult.error || 'Invalid ZIP / postal code'); return }
    }

    // Group company required for tenant_admin (only super_admin can auto-create groups)
    if (!isSuperAdmin && !form.companyGroupId) {
      toast.error(
        availableCompanyGroups.length === 0
          ? 'No group companies exist under your tenant yet. Please ask your super admin to create one first.'
          : 'Please select a group company from the dropdown. Only super admins can create new group companies — if no group is available, ask your super admin to create one under your tenant.'
      );
      return;
    }

    // Duplicate name/code check
    const isEdit = !!editingId
    const duplicateName = companies.find(c => c.name.toLowerCase() === form.name.toLowerCase() && c.id !== editingId)
    if (duplicateName) { toast.error('A company with this name already exists'); return }
    if (form.code) {
      const duplicateCode = companies.find(c => (c.code || '').toLowerCase() === form.code.toLowerCase() && c.id !== editingId)
      if (duplicateCode) { toast.error('A company with this code already exists'); return }
    }

    setSubmitting(true)
    try {
      const url = '/api/companies'
      const method = isEdit ? 'PUT' : 'POST'
      const body: Record<string, unknown> = { ...form }
      if (isEdit) body.id = editingId
      // Registered address: when "same as corporate" is on, build the JSON
      // block from the corporate fields; otherwise send the entered values.
      if (form.sameRegAddress === 'true') {
        body.regAddress = { address1: form.address || '', address2: form.address2 || '', address3: form.address3 || '', pinCode: form.zipCode || '', taluka: form.taluka || '', city: form.city || '', district: form.district || '', state: form.state || '', country: form.country || 'India' }
        delete body.sameRegAddress; delete body.regAddress1; delete body.regAddress2; delete body.regAddress3; delete body.regPinCode; delete body.regTaluka; delete body.regCity; delete body.regDistrict; delete body.regState; delete body.regCountry
      } else {
        body.regAddress = { address1: form.regAddress1 || '', address2: form.regAddress2 || '', address3: form.regAddress3 || '', pinCode: form.regPinCode || '', taluka: form.regTaluka || '', city: form.regCity || '', district: form.regDistrict || '', state: form.regState || '', country: form.regCountry || 'India' }
        delete body.sameRegAddress; delete body.regAddress1; delete body.regAddress2; delete body.regAddress3; delete body.regPinCode; delete body.regTaluka; delete body.regCity; delete body.regDistrict; delete body.regState; delete body.regCountry
      }
      // PAN / TAN / TIN uppercase
      for (const k of ['pan', 'tan', 'tin']) { if (body[k]) body[k] = String(body[k]).toUpperCase() }
      // Ensure companyGroupId is sent as a proper value (not empty string)
      // BUG FIX: Only delete companyGroupId if it's truly empty/falsy AND
      // the user is super_admin (who can auto-create groups). For tenant_admin,
      // the check above guarantees companyGroupId is set, so we keep it.
      if (!body.companyGroupId && isSuperAdmin) delete body.companyGroupId
      await apiFetch(url, { method, body: JSON.stringify(body) })
      toast.success(`Company ${isEdit ? 'updated' : 'created'} successfully`)
      handleCancelForm()
      fetchCompanies()
      // Refresh context so new company appears in the switcher
      hydrate(true)
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Operation failed')
    } finally { setSubmitting(false) }
  }

  const handleDelete = async () => {
    setDeleting(true)
    try {
      await apiFetch(`/api/companies?id=${deleteConfirmId}`, { method: 'DELETE' })
      toast.success('Deleted successfully')
      fetchCompanies()
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Delete failed')
    } finally {
      setDeleting(false)
      setDeleteConfirmId(null)
      setDeleteName('')
    }
  }

  const updateForm = (field: string, value: string) => setForm(prev => ({ ...prev, [field]: value }))

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500 to-green-600 flex items-center justify-center shadow-md">
            <FiHome className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-thb-text-primary">Companies</h1>
            <p className="text-sm text-thb-text-secondary">Manage your organization&apos;s company profiles</p>
          </div>
        </div>
        {isAdmin && (
          <button onClick={openAdd} className="inline-flex items-center gap-2 px-4 py-2.5 bg-teal-500 text-white rounded-lg hover:bg-teal-600 font-medium text-sm shadow-sm shadow-teal-500/25 transition-colors">
            <FiPlus className="w-4 h-4" /> Add Company
          </button>
        )}
      </div>

      {/* Info banner */}
      <div className="thb-card border-l-4 border-l-green-500 bg-gradient-to-r from-green-50/60 to-emerald-50/40">
        <div className="p-4 flex items-start gap-3">
          <FiInfo className="w-5 h-5 text-green-500 flex-shrink-0 mt-0.5" />
          <div className="text-sm text-slate-700 flex-1">
            <p className="font-semibold text-slate-900 mb-0.5">Companies are managed by admins</p>
            <p className="text-xs text-slate-600">
              New companies can only be created from the <b>Super Admin</b> or <b>Tenant Admin</b> modules,
              where the proper group-company parent and tenant-level company quota are enforced. Use this
              page to view existing companies and manage their organizational structure.
            </p>
          </div>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="thb-card thb-card-hover p-5">
          <div className="flex items-start justify-between">
            <div><p className="text-xs font-medium text-thb-text-secondary">Total Companies</p><p className="text-2xl font-bold text-thb-text-primary mt-1">{companies.length}</p></div>
            <div className="w-10 h-10 rounded-xl bg-teal-50 flex items-center justify-center text-teal-600 ring-1 ring-teal-100"><FiHome className="w-5 h-5" /></div>
          </div>
        </div>
        <div className="thb-card thb-card-hover p-5">
          <div className="flex items-start justify-between">
            <div><p className="text-xs font-medium text-thb-text-secondary">Total Branches</p><p className="text-2xl font-bold text-thb-text-primary mt-1">{branches.length}</p></div>
            <div className="w-10 h-10 rounded-xl bg-green-50 flex items-center justify-center text-green-600 ring-1 ring-green-100"><FiLayers className="w-5 h-5" /></div>
          </div>
        </div>
        <div className="thb-card thb-card-hover p-5">
          <div className="flex items-start justify-between">
            <div><p className="text-xs font-medium text-thb-text-secondary">Total Departments</p><p className="text-2xl font-bold text-teal-600 mt-1">{departments.length}</p></div>
            <div className="w-10 h-10 rounded-xl bg-emerald-50 flex items-center justify-center text-emerald-600 ring-1 ring-emerald-100"><FiBriefcase className="w-5 h-5" /></div>
          </div>
        </div>
      </div>

      {/* Search */}
      <div className="relative">
        <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-thb-text-muted" />
        <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, code, city..." className="w-full pl-10 pr-4 py-2.5 rounded-lg border border-thb-border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-400" />
      </div>

      {/* View Detail */}
      {viewingRecord && (
        <div className="thb-card border-l-4 border-l-teal-500">
          <div className="p-6">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-lg font-semibold text-thb-text-primary flex items-center gap-2"><FiEye className="w-5 h-5 text-teal-500" /> Company Details</h2>
              <button onClick={() => setViewingRecord(null)} className="p-2 rounded-lg text-thb-text-muted hover:text-thb-text-primary hover:bg-slate-100 transition-colors"><FiX className="w-5 h-5" /></button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {[
                ['Name', viewingRecord.name], ['Code', viewingRecord.code], ['Status', viewingRecord.status],
                ['Parent Group Company', viewingRecord.companyGroup?.name || '—'],
                ...(isSuperAdmin ? [['Parent Tenant', viewingRecord.companyGroup?.tenant?.name || '—'] as const] : []),
                ['Company Type', (viewingRecord as unknown as Record<string, unknown>).companyType],
                ['Industry Type', (viewingRecord as unknown as Record<string, unknown>).industryType],
                ['Nature of Business', (viewingRecord as unknown as Record<string, unknown>).natureOfBusiness],
                ['Registration No.', (viewingRecord as unknown as Record<string, unknown>).registrationNo],
                ['Establishment Date', (viewingRecord as unknown as Record<string, unknown>).establishmentDate ? String((viewingRecord as unknown as Record<string, unknown>).establishmentDate).slice(0, 10) : ''],
                ['City', viewingRecord.city], ['State', viewingRecord.state], ['Country', viewingRecord.country],
                ['District', (viewingRecord as unknown as Record<string, unknown>).district], ['Taluka', (viewingRecord as unknown as Record<string, unknown>).taluka],
                ['Currency', viewingRecord.currency], ['Phone', viewingRecord.phone], ['Fax', (viewingRecord as unknown as Record<string, unknown>).faxNo],
                ['Email', viewingRecord.email], ['Website', viewingRecord.website], ['Tax ID / GST', viewingRecord.taxId],
                ['PAN', (viewingRecord as unknown as Record<string, unknown>).pan], ['TAN', (viewingRecord as unknown as Record<string, unknown>).tan], ['TIN', (viewingRecord as unknown as Record<string, unknown>).tin],
                ['PF Number', (viewingRecord as unknown as Record<string, unknown>).pfNumber],
                ['Gratuity Reg. No.', (viewingRecord as unknown as Record<string, unknown>).gratuityRegNo],
                ['Address', viewingRecord.address],
                ['ZIP Code', viewingRecord.zipCode],
              ].map(([label, value]) => (
                <div key={String(label)}>
                  <p className="text-xs font-medium text-thb-text-muted mb-1">{label}</p>
                  <p className="text-sm font-medium text-thb-text-primary">{value || '—'}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Inline Add/Edit Form */}
      {showForm && (
        <div className="thb-card border-l-4 border-l-teal-500">
          <div className="p-6">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-lg font-semibold text-thb-text-primary">{editingId ? 'Edit' : 'Add'} Company</h2>
              <button onClick={handleCancelForm} className="p-2 rounded-lg text-thb-text-muted hover:text-thb-text-primary hover:bg-slate-100 transition-colors"><FiX className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-6">
              {/* ─── Company Profile (reference section 1) ─── */}
              <div>
                <h3 className="text-[13px] font-bold uppercase tracking-wider text-thb-text-muted mb-3">Company Profile</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <div><label className={labelClass}>Company Name <span className="text-red-500 font-bold">*</span></label><input type="text" value={form.name || ''} onChange={e => updateForm('name', e.target.value)} required maxLength={45} className={inputClass} placeholder="Company name" /></div>
                  <div><label className={labelClass}>Company Code</label><input type="text" value={form.code || ''} onChange={e => updateForm('code', e.target.value)} className={inputClass} placeholder="e.g. 3BOXES" /></div>
                  <div><label className={labelClass}>Company Type</label><input type="text" value={form.companyType || ''} onChange={e => updateForm('companyType', e.target.value)} maxLength={20} className={inputClass} placeholder="Private Ltd / Public Ltd" /></div>
                  <div><label className={labelClass}>Industry Type</label><input type="text" value={form.industryType || ''} onChange={e => updateForm('industryType', e.target.value)} maxLength={20} className={inputClass} placeholder="IT Services / Consulting" /></div>
                  <div className="sm:col-span-2"><label className={labelClass}>Nature of Business Activity</label><input type="text" value={form.natureOfBusiness || ''} onChange={e => updateForm('natureOfBusiness', e.target.value)} maxLength={30} className={inputClass} /></div>
                  <div><label className={labelClass}>Company Registration No.</label><input type="text" value={form.registrationNo || ''} onChange={e => updateForm('registrationNo', e.target.value)} maxLength={26} className={inputClass} /></div>
                  <div><label className={labelClass}>Establishment Date</label><input type="date" value={form.establishmentDate || ''} onChange={e => updateForm('establishmentDate', e.target.value)} className={inputClass} /></div>
                  <div><label className={labelClass}>Company URL</label><input type="url" value={form.website || ''} onChange={e => updateForm('website', e.target.value)} className={inputClass} placeholder="https://company.com" /></div>
                  <div><label className={labelClass}>Currency</label><select value={form.currency || 'INR'} onChange={e => updateForm('currency', e.target.value)} className={inputClass}><option value="INR">INR (₹)</option><option value="USD">USD ($)</option><option value="EUR">EUR (€)</option></select></div>
                  <div><label className={labelClass}>Status</label><select value={form.status || 'active'} onChange={e => updateForm('status', e.target.value)} className={inputClass}><option value="active">Active</option><option value="inactive">Inactive</option></select></div>
                </div>
              </div>

              {/* Group Company selector — required for tenant_admin */}
              {!isSuperAdmin && (
                <div>
                  <label className="block text-xs font-medium text-thb-text-secondary mb-1">Group Company <span className="text-red-500 font-bold">*</span></label>
                  {availableCompanyGroups.length === 0 ? (
                    <div className="px-3 py-2.5 rounded-lg border border-amber-200 bg-amber-50 flex items-start gap-2 text-xs text-amber-900">
                      <FiAlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold mb-0.5">No group companies available</p>
                        <p>Only your <b>super admin</b> can create group companies. Please ask them to create at least one group under your tenant first.</p>
                      </div>
                    </div>
                  ) : (
                    <select value={form.companyGroupId || ''} onChange={e => updateForm('companyGroupId', e.target.value)} className={inputClass} required={!isSuperAdmin}>
                      <option value="">— Select a group company —</option>
                      {availableCompanyGroups.map(g => (
                        <option key={g.id} value={g.id}>{g.name}</option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              {/* ─── Corporate Address (reference section 2, pin auto-fill) ─── */}
              <div>
                <h3 className="text-[13px] font-bold uppercase tracking-wider text-thb-text-muted mb-3">Corporate Address</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <div className="sm:col-span-2 lg:col-span-3"><label className={labelClass}>Address 1 <span className="text-red-500 font-bold">*</span></label><input type="text" value={form.address || ''} onChange={e => updateForm('address', e.target.value)} maxLength={50} className={inputClass} /></div>
                  <div><label className={labelClass}>Address 2</label><input type="text" value={form.address2 || ''} onChange={e => updateForm('address2', e.target.value)} maxLength={50} className={inputClass} /></div>
                  <div><label className={labelClass}>Address 3</label><input type="text" value={form.address3 || ''} onChange={e => updateForm('address3', e.target.value)} maxLength={50} className={inputClass} /></div>
                  <div>
                    <label className={labelClass}>Pin Code</label>
                    <div className="flex gap-2">
                      <input type="text" inputMode="numeric" value={form.zipCode || ''} onChange={e => updateForm('zipCode', zipInputFilter(e.target.value))} maxLength={6} className={inputClass} placeholder="6-digit PIN" />
                      <button type="button" onClick={() => lookupCompanyPin(form.zipCode || '')} disabled={!/^\d{6}$/.test(form.zipCode || '')} className="px-3 py-2 rounded-lg border border-thb-border text-xs font-semibold text-teal-600 hover:bg-teal-50 disabled:opacity-40 whitespace-nowrap">Auto-fill</button>
                    </div>
                  </div>
                  {[['taluka', 'Taluka'], ['city', 'City'], ['district', 'District'], ['state', 'State'], ['country', 'Country']].map(([k, l]) => (
                    <div key={k}><label className={labelClass}>{l}</label><input type="text" value={form[k] || ''} onChange={e => updateForm(k, e.target.value)} className={`${inputClass} ${form.zipCode && /^\d{6}$/.test(form.zipCode) ? 'bg-emerald-50/50' : ''}`} /></div>
                  ))}
                </div>
              </div>

              {/* ─── Registered Address (reference section 3, same-as toggle) ─── */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-[13px] font-bold uppercase tracking-wider text-thb-text-muted">Registered Address</h3>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-thb-text-secondary cursor-pointer">
                    <input type="checkbox" checked={form.sameRegAddress === 'true'} onChange={e => updateForm('sameRegAddress', e.target.checked ? 'true' : 'false')} className="rounded border-thb-border text-teal-500 focus:ring-teal-500/20" />
                    Same as Corporate Address
                  </label>
                </div>
                {form.sameRegAddress === 'true' ? (
                  <div className="px-3 py-2.5 rounded-lg bg-slate-50 border border-thb-border text-xs text-thb-text-secondary">Copied from the Corporate Address — turn the toggle off to enter a different registered address.</div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <div className="sm:col-span-2 lg:col-span-3"><label className={labelClass}>Address 1</label><input type="text" value={form.regAddress1 || ''} onChange={e => updateForm('regAddress1', e.target.value)} maxLength={50} className={inputClass} /></div>
                    <div><label className={labelClass}>Address 2</label><input type="text" value={form.regAddress2 || ''} onChange={e => updateForm('regAddress2', e.target.value)} maxLength={50} className={inputClass} /></div>
                    <div><label className={labelClass}>Address 3</label><input type="text" value={form.regAddress3 || ''} onChange={e => updateForm('regAddress3', e.target.value)} maxLength={50} className={inputClass} /></div>
                    <div><label className={labelClass}>Pin Code</label><input type="text" inputMode="numeric" value={form.regPinCode || ''} onChange={e => updateForm('regPinCode', zipInputFilter(e.target.value))} maxLength={6} className={inputClass} /></div>
                    {[['regTaluka', 'Taluka'], ['regCity', 'City'], ['regDistrict', 'District'], ['regState', 'State'], ['regCountry', 'Country']].map(([k, l]) => (
                      <div key={k}><label className={labelClass}>{l}</label><input type="text" value={form[k] || ''} onChange={e => updateForm(k, e.target.value)} className={inputClass} /></div>
                    ))}
                  </div>
                )}
              </div>

              {/* ─── Contact Details (reference section 4) ─── */}
              <div>
                <h3 className="text-[13px] font-bold uppercase tracking-wider text-thb-text-muted mb-3">Contact Details</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <div><label className={labelClass}>STD Code</label><input type="text" inputMode="numeric" value={form.stdCode || ''} onChange={e => updateForm('stdCode', e.target.value.replace(/\D/g, ''))} maxLength={7} className={inputClass} /></div>
                  <div><label className={labelClass}>Phone No.</label><input type="tel" value={form.phone || ''} onChange={e => updateForm('phone', phoneInputFilter(e.target.value))} placeholder="10-digit mobile" className={inputClass} /></div>
                  <div><label className={labelClass}>Fax No.</label><input type="text" value={form.faxNo || ''} onChange={e => updateForm('faxNo', e.target.value)} maxLength={13} className={inputClass} /></div>
                  <div><label className={labelClass}>Email Id.</label><input type="email" value={form.email || ''} onChange={e => updateForm('email', e.target.value)} placeholder="info@company.com" className={inputClass} /></div>
                </div>
              </div>

              {/* ─── Statutory & Registrations (reference section 5) ─── */}
              <div>
                <h3 className="text-[13px] font-bold uppercase tracking-wider text-thb-text-muted mb-3">Statutory &amp; Registrations</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <div><label className={labelClass}>PAN</label><input type="text" value={form.pan || ''} onChange={e => updateForm('pan', e.target.value.toUpperCase())} maxLength={10} className={inputClass} placeholder="AAAAA9999A" /></div>
                  <div><label className={labelClass}>TAN</label><input type="text" value={form.tan || ''} onChange={e => updateForm('tan', e.target.value.toUpperCase())} maxLength={12} className={inputClass} /></div>
                  <div><label className={labelClass}>TIN</label><input type="text" value={form.tin || ''} onChange={e => updateForm('tin', e.target.value.toUpperCase())} maxLength={12} className={inputClass} /></div>
                  <div><label className={labelClass}>Tax ID / GST</label><input type="text" value={form.taxId || ''} onChange={e => updateForm('taxId', e.target.value)} className={inputClass} /></div>
                  <div><label className={labelClass}>PF Number</label><input type="text" value={form.pfNumber || ''} onChange={e => updateForm('pfNumber', e.target.value)} maxLength={15} className={inputClass} /></div>
                  <div><label className={labelClass}>Gratuity Reg. No.</label><input type="text" value={form.gratuityRegNo || ''} onChange={e => updateForm('gratuityRegNo', e.target.value)} maxLength={15} className={inputClass} /></div>
                  <div><label className={labelClass}>PF Establishment From Date</label><input type="date" value={form.pfFromDate || ''} onChange={e => updateForm('pfFromDate', e.target.value)} className={inputClass} /></div>
                  <div><label className={labelClass}>PF Establishment To Date</label><input type="date" value={form.pfToDate || ''} onChange={e => updateForm('pfToDate', e.target.value)} className={inputClass} /></div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-thb-border">
                <button type="button" onClick={handleCancelForm} className="px-4 py-2.5 rounded-lg border border-thb-border text-sm font-medium text-thb-text-secondary hover:bg-slate-50 transition-colors">Cancel</button>
                <button type="submit" disabled={submitting} className="px-6 py-2.5 rounded-lg bg-teal-500 text-white text-sm font-medium hover:bg-teal-600 disabled:opacity-50 shadow-sm shadow-teal-500/25 transition-colors">
                  {submitting ? 'Saving...' : editingId ? 'Update' : 'Create'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Company Cards Grid */}
      {loading.companies ? (
        <div className="flex items-center justify-center py-12"><FiSettings className="w-8 h-8 animate-spin text-teal-400" /></div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {fCompanies.length === 0 ? (
            <div className="col-span-full text-center py-12">
              <FiHome className="w-10 h-10 text-thb-text-muted mx-auto mb-3" />
              <p className="text-thb-text-secondary font-medium">No companies found</p>
              <p className="text-xs text-thb-text-muted mt-1 max-w-sm mx-auto">No companies have been created yet. Ask your admin to create one.</p>
            </div>
          ) : fCompanies.map(c => {
            const badge = getStatusBadge(c.status)
            const groupName = c.companyGroup?.name
            const tenantName = c.companyGroup?.tenant?.name
            return (
              <div key={c.id} className={`thb-card thb-card-hover transition-colors ${deleteConfirmId === c.id ? 'bg-red-50 border-l-4 border-l-red-500' : ''}`}>
                <div className="p-5">
                  {deleteConfirmId === c.id ? (
                    <div className="flex items-center justify-between gap-3 p-3">
                      <div className="flex items-center gap-2">
                        <FiAlertTriangle className="w-4 h-4 text-red-500" />
                        <span className="text-sm text-red-600">Delete <b>{c.name}</b>?</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button onClick={() => { setDeleteConfirmId(null); setDeleteName('') }} className="px-3 py-1 text-xs font-medium rounded-lg border border-thb-border hover:bg-slate-50">Cancel</button>
                        <button onClick={handleDelete} disabled={deleting} className="px-3 py-1 text-xs font-medium rounded-lg bg-red-500 text-white hover:bg-red-600 disabled:opacity-50">
                          {deleting ? 'Deleting...' : 'Delete'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-start justify-between mb-3">
                        <div className="w-10 h-10 rounded-lg bg-teal-50 flex items-center justify-center"><FiHome className="w-5 h-5 text-teal-500" /></div>
                        <div className="flex items-center gap-1">
                          <button onClick={() => openView(c)} className="p-1.5 rounded-lg text-thb-text-muted hover:text-teal-500 hover:bg-teal-50 transition-colors" title="View"><FiEye className="w-3.5 h-3.5" /></button>
                          {isAdmin && (
                            <>
                              <button onClick={() => openEdit(c)} className="p-1.5 rounded-lg text-thb-text-muted hover:text-green-500 hover:bg-green-50 transition-colors" title="Edit"><FiEdit2 className="w-3.5 h-3.5" /></button>
                              <button onClick={() => { setDeleteConfirmId(c.id); setDeleteName(c.name) }} className="p-1.5 rounded-lg text-thb-text-muted hover:text-red-500 hover:bg-red-50 transition-colors" title="Delete"><FiTrash2 className="w-3.5 h-3.5" /></button>
                            </>
                          )}
                        </div>
                      </div>
                      <h3 className="text-thb-text-primary font-semibold text-lg">{c.name}</h3>
                      <p className="text-thb-text-muted text-sm mb-1">{c.code || '—'} · {c.city || '—'}, {c.state || ''}</p>
                      <p className="text-thb-text-muted text-xs mb-2">{c.taxId ? `GST: ${c.taxId}` : ''} {c.phone ? `· ${c.phone}` : ''}</p>
                      {(groupName || tenantName) && (
                        <div className="flex items-center gap-1.5 flex-wrap mb-3 text-[10px]">
                          {groupName && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-teal-50 text-teal-700 border border-teal-200 font-semibold" title="Parent group company">
                              <FiLayers className="w-2.5 h-2.5" />{groupName}
                            </span>
                          )}
                          {isSuperAdmin && tenantName && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold" title="Parent tenant">
                              <FiHome className="w-2.5 h-2.5" />{tenantName}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="grid grid-cols-3 gap-2 text-center border-t border-thb-border pt-3">
                        <div><p className="text-lg font-bold text-thb-text-primary">{c._count?.branches || 0}</p><p className="text-xs text-thb-text-muted">Branches</p></div>
                        <div><p className="text-lg font-bold text-thb-text-primary">{c._count?.departments || 0}</p><p className="text-xs text-thb-text-muted">Depts</p></div>
                        <div><span className={badge.className}>{badge.label}</span></div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
