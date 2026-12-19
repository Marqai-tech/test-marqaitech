'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  FiCalendar, FiPlus, FiSearch, FiEye, FiEdit2, FiTrash2, FiX,
  FiAlertTriangle, FiCheck, FiChevronRight, FiDownload, FiMapPin,
  FiRefreshCw, FiGlobe, FiClock, FiLayers, FiInfo, FiLoader, FiCheckCircle,
} from 'react-icons/fi'
import toast from 'react-hot-toast'
import { useCompanyData, apiFetch, fmtDate } from '@/components/company/useCompanyData'
import { useCompanyContextStore } from '@/store/companyContextStore'
import StrokeText from '@/components/StrokeText';


/* ════════════════════════════════════════════════════════════════════════
   HOLIDAY MASTER — Attendance module
   Layout per the uploaded prototype (Holiday Calendar Studio): two tabs
   (Calendars / Holiday List), KPI row, calendar packs grid, 12-month year
   grid, table, add/edit + detail drawers, and an import wizard backed by
   the `date-holidays` npm package (country + state pickers → checkbox
   curation → apply). Styling uses the project theme (thb-* tokens, Tailwind,
   react-icons, react-hot-toast). LIVES AT /attendance/holidays so the
   sidebar auto-detects the ATTENDANCE module; the old tenant-admin URL
   redirects here (see the redirect page below).
   ════════════════════════════════════════════════════════════════════════ */

type HolidayRow = {
  id?: string
  name: string
  date: string
  type: string
  country?: string
  description?: string
  isOptional?: boolean
  optionalQuota?: number
}

type SourceRow = {
  name: string
  description: string
  date: string
  weekday: string
  types: string[]
  primaryType: string
  locations: string
  weekend: boolean
  suggestedType: string
}

type ImportRow = {
  row: SourceRow
  include: boolean
  isOptional: boolean
  dup: boolean
}

type Wiz = {
  step: number
  year: string
  countryCode: string
  countryName: string
  stateCode: string
  stateName: string
  fetched: null | {
    source: string
    country: string
    state: string | null
    count: number
    fetchedAt: string
  }
  rows: ImportRow[]
  loading: boolean
  error: string
}

type SourceMeta = {
  countries: Record<string, string>
  states: Record<string, Record<string, string>>
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const TYPE_META: Record<string, { lbl: string; cls: string; dot: string }> = {
  public: { lbl: 'National', cls: 'thb-badge thb-badge-error', dot: '#EF4444' },
  gazetted: { lbl: 'Gazetted', cls: 'thb-badge thb-badge-warning', dot: '#F59E0B' },
  state: { lbl: 'State', cls: 'thb-badge thb-badge-info', dot: '#0EA5E9' },
  festival: { lbl: 'Religious', cls: 'thb-badge thb-badge-purple', dot: '#8B5CF6' },
  company: { lbl: 'Company', cls: 'thb-badge thb-badge-success', dot: '#10B981' },
  observance: { lbl: 'Observance', cls: 'thb-badge', dot: '#64748B' },
}

const typeCls = (t: string) => (TYPE_META[t] || TYPE_META.observance).cls
const typeLbl = (t: string) => (TYPE_META[t] || TYPE_META.observance).lbl
const typeDot = (t: string) => (TYPE_META[t] || TYPE_META.observance).dot

function isoDate(d: string): string {
  return d && d.length >= 10 ? d.slice(0, 10) : d
}
function dowOf(d: string): number {
  return new Date(d + 'T00:00:00').getDay()
}
function isWeekend(d: string): boolean {
  const w = dowOf(d)
  return w === 0 || w === 6
}
function dayNum(d: string): number {
  return +d.slice(8, 10)
}
function monthOf(d: string): number {
  return +d.slice(5, 7)
}

export default function HolidayMasterPage() {
  const { holidays: fetchedHolidays, fetchHolidays, fetchBranches, branches, companies, fetchCompanies, loading } = useCompanyData()
  const companyId = useCompanyContextStore(s => s.effectiveCompanyId())
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery)
  // Tenant admins often browse with "all companies" selected (companyId = null),
  // but /api/holidays POST needs a concrete companyId — fall back to the first
  // company in scope, exactly like the company/holidays page experience.
  const targetCompanyId = companyId || companies[0]?.id || null

  const [tab, setTab] = useState<'calendars' | 'holidays'>('calendars')
  const [year, setYear] = useState<number>(new Date().getFullYear() + 1)
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')

  // form / detail / delete state
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<Record<string, string>>({})
  const [viewing, setViewing] = useState<HolidayRow | null>(null)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [deleteName, setDeleteName] = useState('')
  const [busy, setBusy] = useState(false)

  // import wizard state
  const [wizOpen, setWizOpen] = useState(false)
  const [wiz, setWiz] = useState<Wiz>({ step: 1, year: String(new Date().getFullYear() + 1), countryCode: 'IN', countryName: 'India', stateCode: '', stateName: '', fetched: null, rows: [], loading: false, error: '' })
  const [applying, setApplying] = useState(false)
  // date-holidays country/state lists for the wizard dropdowns (fetched once)
  const [meta, setMeta] = useState<SourceMeta | null>(null)
  const metaLoading = useRef(false)

  const allHolidays: HolidayRow[] = useMemo(() => fetchedHolidays || [], [fetchedHolidays])
  const yearHolidays = useMemo(
    () => allHolidays.filter(h => isoDate(h.date).startsWith(String(year))).sort((a, b) => isoDate(a.date).localeCompare(isoDate(b.date))),
    [allHolidays, year]
  )
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return yearHolidays.filter(h => {
      if (typeFilter !== 'all' && h.type !== typeFilter) return false
      if (q && !h.name.toLowerCase().includes(q) && !isoDate(h.date).includes(q)) return false
      return true
    })
  }, [yearHolidays, search, typeFilter])

  useEffect(() => { fetchHolidays(); fetchBranches(); fetchCompanies?.() }, [companyId])

  /* ── form helpers ──────────────────────────────────────────────── */
  const openAdd = () => {
    setEditingId(null)
    setForm({ name: '', date: `${year}-01-01`, type: 'public', country: 'India', description: '' })
    setShowForm(true); setViewing(null)
  }
  const openEdit = (h: HolidayRow) => {
    setEditingId(h.id || null)
    setForm({ name: h.name, date: isoDate(h.date), type: h.type, country: h.country || 'India', description: h.description || '' })
    setShowForm(true); setViewing(null)
  }
  const submitForm = async () => {
    if (!form.name?.trim()) { toast.error('Holiday name is required'); return }
    if (!form.date) { toast.error('Holiday date is required'); return }
    setBusy(true)
    try {
      const body: Record<string, unknown> = { ...form, companyId: targetCompanyId }
      if (editingId) body.id = editingId
      const sq = scopeQuery()
      const qp = sq ? `?${sq}` : ''
      await apiFetch(`/api/holidays${qp}`, { method: editingId ? 'PUT' : 'POST', body: JSON.stringify(body) })
      toast.success(`Holiday ${editingId ? 'updated' : 'added'} successfully`)
      setShowForm(false); setEditingId(null); setForm({})
      fetchHolidays()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Operation failed')
    } finally { setBusy(false) }
  }
  const confirmDelete = async () => {
    if (!deleteId) return
    setBusy(true)
    try {
      const sq = scopeQuery()
      const qp = sq ? `&${sq}` : ''
      await apiFetch(`/api/holidays?id=${deleteId}${qp}`, { method: 'DELETE' })
      toast.success('Holiday deleted')
      setDeleteId(null); setDeleteName('')
      fetchHolidays()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Delete failed')
    } finally { setBusy(false) }
  }

  /* ── date-holidays import wizard ───────────────────────────────── */
  const openWiz = async () => {
    setWiz({ step: 1, year: String(year), countryCode: 'IN', countryName: 'India', stateCode: '', stateName: '', fetched: null, rows: [], loading: false, error: '' })
    setWizOpen(true)
    // country/state lists come from the same route (meta branch) — fetch once
    if (!meta && !metaLoading.current) {
      metaLoading.current = true
      try {
        const res = await apiFetch<SourceMeta>('/api/holidays/source?meta=1')
        setMeta({ countries: res.countries || {}, states: res.states || {} })
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Could not load country list')
      } finally {
        metaLoading.current = false
      }
    }
  }
  const fetchFromApi = async () => {
    setWiz(w => ({ ...w, loading: true, error: '' }))
    try {
      const res = await apiFetch<{ holidays: SourceRow[]; source: string; country: string; state: string | null; count: number; fetchedAt: string }>(
        `/api/holidays/source?year=${wiz.year}&country=${encodeURIComponent(wiz.countryCode)}${wiz.stateCode ? `&state=${encodeURIComponent(wiz.stateCode)}` : ''}`
      )
      const existingKeys = new Set(allHolidays.map(h => `${h.name.toLowerCase()}|${isoDate(h.date)}`))
      const rows: ImportRow[] = (res.holidays || []).map(row => {
        const dup = existingKeys.has(`${row.name.toLowerCase()}|${row.date}`)
        const include = !dup && row.suggestedType !== 'observance'
        return { row, include, isOptional: row.suggestedType === 'optional', dup }
      })
      setWiz(w => ({
        ...w, loading: false, step: 2, rows,
        fetched: { source: res.source, country: res.country, state: res.state, count: res.count, fetchedAt: res.fetchedAt },
      }))
      toast.success(`Fetched ${rows.length} holidays${res.state ? ` for ${res.state}` : ''}`)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Fetch failed'
      setWiz(w => ({ ...w, loading: false, error: msg }))
      toast.error(msg)
    }
  }
  const applySelected = async () => {
    const sel = wiz.rows.filter(r => r.include && !r.dup)
    if (!sel.length) { toast.error('Select at least one holiday to apply'); return }
    setApplying(true)
    let ok = 0, fail = 0
    for (const r of sel) {
      try {
        const body = {
          name: r.row.name,
          date: r.row.date,
          type: r.isOptional ? 'optional' : r.row.suggestedType === 'observance' ? 'observance' : 'public',
          country: wiz.countryName,
          description: `From date-holidays (${r.row.locations})${r.row.weekend ? ' · falls on weekend' : ''}`,
          companyId: targetCompanyId,
        }
        const sq = scopeQuery()
        const qp = sq ? `?${sq}` : ''
        await apiFetch(`/api/holidays${qp}`, { method: 'POST', body: JSON.stringify(body) })
        ok++
      } catch { fail++ }
    }
    setApplying(false)
    setWizOpen(false)
    fetchHolidays()
    toast.success(`Applied ${ok} holiday${ok === 1 ? '' : 's'} to the ${wiz.year} calendar${fail ? ` · ${fail} failed (duplicates skipped)` : ''}`)
  }

  const exportCsv = () => {
    const hd = 'date,name,type,country,description'
    const rows = yearHolidays.map(h => [isoDate(h.date), `"${h.name.replace(/"/g, '""')}"`, h.type, h.country || 'India', `"${(h.description || '').replace(/"/g, '""')}"`].join(','))
    const blob = new Blob([[hd, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url; a.download = `holidays_${year}.csv`; a.click()
    URL.revokeObjectURL(url)
    toast.success(`Exported ${rows.length} holidays`)
  }

  /* ── derived KPI values ────────────────────────────────────────── */
  const kpi = useMemo(() => ({
    total: yearHolidays.length,
    national: yearHolidays.filter(h => h.type === 'public').length,
    optional: yearHolidays.filter(h => h.type === 'optional').length,
    weekend: yearHolidays.filter(h => isWeekend(isoDate(h.date))).length,
    upcoming: yearHolidays.filter(h => isoDate(h.date) > new Date().toISOString().slice(0, 10)).length,
  }), [yearHolidays])

  const inp = 'w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm bg-white focus:outline-none focus:ring-2 focus:ring-thb-primary/20 focus:border-thb-primary'

  /* ═════════════ RENDER ═════════════ */

  return (
    <div className="space-y-6">
      {/* ── Header row ── */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="stroke-heading-wrap"><StrokeText text={`Holiday Master`} strokeColor="#A78BFA" strokeWidth={1.4} drawDuration={1.6} fillDelay={0.2} stagger={0.05} trigger="mount" fillMode="wipe" wipeFrom="left" fontSize={20} fontWeight={800} letterSpacing={-0.5} hoverRedraw className="!w-auto" /></h1>
          <p className="text-sm text-thb-text-muted mt-0.5">Company holiday calendar · import from date-holidays (country &amp; state) · manage manually</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex bg-slate-100 rounded-lg p-0.5">
            {[year - 1, year, year + 1].map(y => (
              <button key={y} onClick={() => setYear(y)}
                className={`px-3 py-1.5 rounded-md text-xs font-bold ${year === y ? 'bg-white text-thb-primary-dark shadow-sm' : 'text-thb-text-muted'}`}>
                {y}
              </button>
            ))}
          </div>
          <button onClick={exportCsv} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-thb-border bg-white text-sm text-thb-text-secondary hover:bg-slate-50">
            <FiDownload className="w-4 h-4" /> Export CSV
          </button>
          <button onClick={openWiz} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-thb-primary text-white text-sm font-semibold hover:bg-thb-primary-dark shadow-sm">
            <FiGlobe className="w-4 h-4" /> Import from date-holidays
          </button>
          <button onClick={openAdd} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-thb-primary text-thb-primary-dark bg-white text-sm font-semibold hover:bg-emerald-50">
            <FiPlus className="w-4 h-4" /> Add Holiday
          </button>
        </div>
      </div>

      {/* ── Tabs ── */}
      <div className="flex gap-1 bg-slate-100 rounded-xl p-1 w-fit">
        <button onClick={() => setTab('calendars')} className={`px-4 py-2 rounded-lg text-sm font-semibold flex items-center gap-2 ${tab === 'calendars' ? 'bg-white text-thb-primary-dark shadow-sm' : 'text-thb-text-muted hover:text-thb-text-secondary'}`}>
          <FiLayers className="w-4 h-4" /> Calendars
        </button>
        <button onClick={() => setTab('holidays')} className={`px-4 py-2 rounded-lg text-sm font-semibold flex items-center gap-2 ${tab === 'holidays' ? 'bg-white text-thb-primary-dark shadow-sm' : 'text-thb-text-muted hover:text-thb-text-secondary'}`}>
          <FiCalendar className="w-4 h-4" /> Holiday List
          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-thb-error text-white">{yearHolidays.length}</span>
        </button>
      </div>

      {tab === 'calendars' ? <CalendarsTab
        year={year}
        holidays={yearHolidays}
        kpi={kpi}
        branches={branches}
        companies={companies}
        onImport={() => openWiz()}
        onGoList={() => setTab('holidays')}
        onOpenAdd={openAdd}
      /> : <HolidaysTab
        year={year}
        filtered={filtered}
        search={search} setSearch={setSearch}
        typeFilter={typeFilter} setTypeFilter={setTypeFilter}
        onOpenAdd={openAdd}
        onEdit={openEdit}
        onView={setViewing}
        onDelete={(h) => { setDeleteId(h.id || null); setDeleteName(h.name) }}
      />}

      {/* ═══ ADD / EDIT DRAWER ═══ */}
      {showForm && (
        <Drawer title={editingId ? `Edit Holiday` : 'Add Holiday'} sub={`${year} · manual entry`} onClose={() => setShowForm(false)} footer={
          <>
            <button onClick={() => setShowForm(false)} className="px-4 py-2 rounded-lg border border-thb-border bg-white text-sm text-thb-text-secondary hover:bg-slate-50">Cancel</button>
            <button onClick={submitForm} disabled={busy} className="px-4 py-2 rounded-lg bg-thb-primary text-white text-sm font-semibold hover:bg-thb-primary-dark disabled:opacity-50 flex items-center gap-1.5">
              {busy ? <FiLoader className="w-4 h-4 animate-spin" /> : <FiCheck className="w-4 h-4" />} {editingId ? 'Save Changes' : 'Add Holiday'}
            </button>
          </>
        }>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Holiday Name" required full>
              <input className={inp} value={form.name || ''} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Diwali (Lakshmi Puja)" />
            </Field>
            <Field label="Date" required>
              <input type="date" className={inp} value={form.date || ''} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} />
            </Field>
            <Field label="Type">
              <select className={inp} value={form.type || 'public'} onChange={e => setForm(f => ({ ...f, type: e.target.value }))}>
                <option value="public">National / Public</option>
                <option value="gazetted">Gazetted</option>
                <option value="state">State</option>
                <option value="festival">Religious / Festival</option>
                <option value="company">Company</option>
                <option value="observance">Observance</option>
                <option value="optional">Optional (restricted)</option>
              </select>
            </Field>
            <Field label="Country">
              <input className={inp} value={form.country || 'India'} onChange={e => setForm(f => ({ ...f, country: e.target.value }))} />
            </Field>
            <Field label="Description" full>
              <textarea rows={3} className={inp} value={form.description || ''} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} placeholder="Shown to employees in the holiday calendar" />
            </Field>
          </div>
          {form.date && isWeekend(form.date) && (
            <div className="mt-4 flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">
              <FiAlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <div className="text-xs leading-relaxed">
                <b>Falls on a {MDAYS[dowOf(form.date)]} (weekend).</b> Employees would lose this holiday — consider adding a substitute working-day adjustment or skip importing this date.
              </div>
            </div>
          )}
        </Drawer>
      )}

      {/* ═══ DETAIL DRAWER ═══ */}
      {viewing && (
        <Drawer title={viewing.name} sub={`${fmtDate(isoDate(viewing.date))} · ${MDAYS[dowOf(isoDate(viewing.date))]}`} onClose={() => setViewing(null)} footer={
          <>
            <button onClick={() => { setDeleteId(viewing.id || null); setDeleteName(viewing.name); setViewing(null) }} className="px-4 py-2 rounded-lg bg-red-50 border border-red-200 text-red-600 text-sm font-semibold hover:bg-red-100">Delete</button>
            <button onClick={() => openEdit(viewing)} className="px-4 py-2 rounded-lg border border-thb-border bg-white text-sm text-thb-text-secondary hover:bg-slate-50">Edit</button>
          </>
        }>
          <div className="flex flex-wrap gap-2 mb-5">
            <span className={`${typeCls(viewing.type)} px-2.5`}>{typeLbl(viewing.type)}</span>
            {isWeekend(isoDate(viewing.date)) && <span className="thb-badge thb-badge-warning px-2.5">On weekend</span>}
            <span className="thb-badge thb-badge-success px-2.5">Paid</span>
          </div>
          <dl className="grid grid-cols-[130px_1fr] gap-x-4 gap-y-3 text-sm">
            <dt className="text-thb-text-muted">Date</dt><dd className="font-semibold text-thb-text-primary">{fmtDate(isoDate(viewing.date))} ({MDAYS[dowOf(isoDate(viewing.date))]})</dd>
            <dt className="text-thb-text-muted">Country</dt><dd className="font-semibold text-thb-text-primary">{viewing.country || 'India'}</dd>
            <dt className="text-thb-text-muted">Description</dt><dd className="text-thb-text-secondary">{viewing.description || '—'}</dd>
          </dl>
        </Drawer>
      )}

      {/* ═══ DELETE CONFIRM ═══ */}
      {deleteId && (
        <Drawer title="Delete Holiday" sub={deleteName} onClose={() => { setDeleteId(null); setDeleteName('') }} footer={
          <>
            <button onClick={() => { setDeleteId(null); setDeleteName('') }} className="px-4 py-2 rounded-lg border border-thb-border bg-white text-sm text-thb-text-secondary hover:bg-slate-50">Cancel</button>
            <button onClick={confirmDelete} disabled={busy} className="px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-50">{busy ? 'Deleting…' : 'Delete'}</button>
          </>
        }>
          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700">
            <FiAlertTriangle className="w-4 h-4 mt-0.5" />
            <div className="text-sm">This holiday will be removed from the calendar and employee views. This cannot be undone.</div>
          </div>
        </Drawer>
      )}

      {/* ═══ IMPORT WIZARD (date-holidays) ═══ */}
      {wizOpen && (
        <ImportWizard
          wiz={wiz}
          setWiz={setWiz}
          onClose={() => setWizOpen(false)}
          onFetch={fetchFromApi}
          onApply={applySelected}
          applying={applying}
          allCount={allHolidays.length}
          meta={meta}
        />
      )}
    </div>
  )
}

/* ═════════════ SUB-COMPONENTS ═════════════ */

function Field({ label, required, full, children }: { label: string; required?: boolean; full?: boolean; children: React.ReactNode }) {
  return (
    <div className={full ? 'sm:col-span-2' : ''}>
      <label className="block text-xs font-semibold text-thb-text-secondary mb-1.5">
        {label} {required && <span className="text-red-500">*</span>}
      </label>
      {children}
    </div>
  )
}

function Drawer({ title, sub, onClose, children, footer }: { title: string; sub?: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 backdrop-blur-[2px]" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="w-full max-w-[520px] bg-white h-full flex flex-col shadow-2xl animate-[slideIn_.22s_ease]">
        <div className="px-5 py-4 border-b border-thb-border flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-thb-text-primary">{title}</h2>
            {sub && <p className="text-xs text-thb-text-muted mt-0.5">{sub}</p>}
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-thb-text-muted hover:bg-slate-100 hover:text-thb-text-primary"><FiX className="w-4 h-4" /></button>
        </div>
        <div className="px-5 py-4 flex-1 overflow-y-auto">{children}</div>
        {footer && <div className="px-5 py-3 border-t border-thb-border bg-slate-50 flex justify-end gap-2 flex-wrap">{footer}</div>}
      </div>
    </div>
  )
}

function KpiCard({ icon, label, value, sub, tone }: { icon: React.ReactNode; label: string; value: React.ReactNode; sub?: string; tone?: string }) {
  return (
    <div className="thb-card thb-card-hover p-4">
      <div className="flex items-center justify-between mb-2">
        <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${tone || 'bg-emerald-50 text-thb-primary-dark'}`}>{icon}</div>
      </div>
      <div className="text-2xl font-extrabold text-thb-text-primary tracking-tight">{value}</div>
      <div className="text-[11.5px] font-semibold text-thb-text-muted mt-1">{label}</div>
      {sub && <div className="text-[11px] text-thb-text-muted/70 mt-1">{sub}</div>}
    </div>
  )
}

function CalendarsTab({ year, holidays, kpi, branches, companies, onImport, onGoList, onOpenAdd }: {
  year: number
  holidays: HolidayRow[]
  kpi: { total: number; national: number; optional: number; weekend: number; upcoming: number }
  branches: Array<{ id: string; name: string; city?: string | null; state?: string | null }>
  companies: Array<{ id: string; name: string }>
  onImport: () => void
  onGoList: () => void
  onOpenAdd: () => void
}) {
  const byMonth = useMemo(() => {
    const m = Array.from({ length: 12 }, () => [] as HolidayRow[])
    holidays.forEach(h => { m[monthOf(isoDate(h.date)) - 1]?.push(h) })
    return m
  }, [holidays])

  return (
    <>
      {/* KPI row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <KpiCard icon={<FiCalendar className="w-4.5 h-4.5" />} label={`Total Holidays ${year}`} value={kpi.total} sub={`${kpi.national} national · ${kpi.optional} optional`} />
        <KpiCard icon={<FiCheck className="w-4.5 h-4.5" />} label="Upcoming" value={kpi.upcoming} sub="after today" tone="bg-blue-50 text-blue-600" />
        <KpiCard icon={<FiClock className="w-4.5 h-4.5" />} label="On Weekend" value={kpi.weekend} sub="consider substitutes" tone="bg-amber-50 text-amber-600" />
        <KpiCard icon={<FiMapPin className="w-4.5 h-4.5" />} label="Branches Covered" value={branches.length || '—'} sub={companies.length ? `${companies.length} companies in scope` : 'company-wide calendar'} tone="bg-violet-50 text-violet-600" />
      </div>

      {/* Company calendar pack card */}
      <div className="thb-card">
        <div className="px-4 py-3.5 border-b border-thb-border flex items-center justify-between flex-wrap gap-2">
          <div>
            <h2 className="text-sm font-bold text-thb-text-primary">Company Holiday Calendar — {year}</h2>
            <p className="text-xs text-thb-text-muted mt-0.5">Applies company-wide · holidays imported by country/state or added manually</p>
          </div>
          <div className="flex gap-2 flex-wrap">
            <button onClick={onImport} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-thb-border bg-white text-xs font-semibold text-thb-text-secondary hover:bg-slate-50">
              <FiGlobe className="w-3.5 h-3.5" /> Import Country/State Holidays…
            </button>
            <button onClick={onOpenAdd} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-thb-primary text-white text-xs font-semibold hover:bg-thb-primary-dark">
              <FiPlus className="w-3.5 h-3.5" /> Add Holiday
            </button>
          </div>
        </div>

        {/* month strip */}
        <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5 p-4">
          {byMonth.map((list, i) => (
            <button key={i} onClick={onGoList} className="flex flex-col items-center gap-1 py-2 rounded-lg border border-transparent hover:border-emerald-200 hover:bg-emerald-50/60 transition-colors">
              <span className="text-[11px] font-bold text-thb-text-secondary">{MONTHS[i]}</span>
              <span className="flex gap-[3px] min-h-[7px] items-center">
                {list.slice(0, 4).map(h => <span key={h.id || h.date + h.name} className="w-1.5 h-1.5 rounded-full" style={{ background: typeDot(h.type) }} />)}
                {list.length > 4 && <span className="text-[8px] font-bold text-thb-text-muted">+{list.length - 4}</span>}
              </span>
              <span className="text-[9.5px] font-bold text-thb-text-muted">{list.length || '—'}</span>
            </button>
          ))}
        </div>

        {/* branch tags */}
        {branches.length > 0 && (
          <div className="px-4 pb-4 flex flex-wrap gap-2">
            <span className="text-[11px] font-semibold text-thb-text-muted py-1">Applied to all branches:</span>
            {branches.map(b => (
              <span key={b.id} className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-slate-100 border border-thb-border text-thb-text-secondary">
                {b.name}{b.city ? ` · ${b.city}` : ''}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* year grid — 12 month cards */}
      <div className="thb-card">
        <div className="px-4 py-3.5 border-b border-thb-border">
          <h2 className="text-sm font-bold text-thb-text-primary">{year} — Month by Month</h2>
          <p className="text-xs text-thb-text-muted mt-0.5">Click any holiday to view details</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 p-4">
          {byMonth.map((list, i) => (
            <div key={i} className="border border-thb-border rounded-xl p-3 flex flex-col gap-1.5 bg-white">
              <div className="flex justify-between items-center text-[12.5px] font-extrabold text-thb-text-primary pb-1.5 border-b border-thb-border">
                <span>{MONTHS[i]} {year}</span>
                <span className="text-[10px] text-thb-text-muted font-bold">{list.length || '—'}</span>
              </div>
              {list.length === 0 && <div className="text-[11px] text-thb-text-muted py-1">No holidays</div>}
              {list.map(h => (
                <div key={h.id || h.name + h.date} className="flex items-center gap-2 px-1.5 py-1 rounded-lg hover:bg-slate-50 cursor-default text-[11.5px] font-medium">
                  <span className="text-[10px] font-extrabold text-thb-text-muted min-w-[18px]">{dayNum(isoDate(h.date))}</span>
                  <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: typeDot(h.type) }} />
                  <span className="flex-1 truncate" title={h.name}>{h.name}</span>
                  {isWeekend(isoDate(h.date)) && <FiAlertTriangle className="w-3 h-3 text-amber-500 shrink-0" />}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </>
  )
}

function HolidaysTab({ year, filtered, search, setSearch, typeFilter, setTypeFilter, onOpenAdd, onEdit, onView, onDelete }: {
  year: number
  filtered: HolidayRow[]
  search: string
  setSearch: (s: string) => void
  typeFilter: string
  setTypeFilter: (s: string) => void
  onOpenAdd: () => void
  onEdit: (h: HolidayRow) => void
  onView: (h: HolidayRow) => void
  onDelete: (h: HolidayRow) => void
}) {
  return (
    <div className="thb-card overflow-hidden">
      <div className="px-4 py-3.5 border-b border-thb-border flex items-center justify-between flex-wrap gap-2">
        <div>
          <h2 className="text-sm font-bold text-thb-text-primary">Holiday List — {year}</h2>
          <p className="text-xs text-thb-text-muted mt-0.5">{filtered.length} holiday{filtered.length === 1 ? '' : 's'} in {year}</p>
        </div>
        <div className="flex gap-2 flex-wrap items-center">
          <div className="relative">
            <FiSearch className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-thb-text-muted" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name or date…"
              className="pl-8 pr-3 py-1.5 rounded-lg border border-thb-border text-xs w-44 focus:outline-none focus:ring-2 focus:ring-thb-primary/20 focus:border-thb-primary" />
          </div>
          <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border border-thb-border text-xs bg-white focus:outline-none focus:ring-2 focus:ring-thb-primary/20">
            <option value="all">All types</option>
            {Object.entries(TYPE_META).map(([k, v]) => <option key={k} value={k}>{v.lbl}</option>)}
            <option value="optional">Optional (restricted)</option>
          </select>
          <button onClick={onOpenAdd} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-thb-primary text-white text-xs font-semibold hover:bg-thb-primary-dark">
            <FiPlus className="w-3.5 h-3.5" /> Add
          </button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr>
              {['Date', 'Day', 'Holiday', 'Type', 'Country', 'Actions'].map(h => (
                <th key={h} className={`text-left px-4 py-2.5 text-[10px] font-extrabold uppercase tracking-wider text-thb-text-muted border-b border-thb-border bg-slate-50/70 ${h === 'Actions' ? 'text-right' : ''}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-thb-text-muted">
                No holidays for {year} yet — <button onClick={onOpenAdd} className="text-thb-primary-dark font-semibold underline">add one</button> or import from date-holidays.
              </td></tr>
            )}
            {filtered.map(h => {
              const d = isoDate(h.date)
              const wknd = isWeekend(d)
              return (
                <tr key={h.id || h.name + d} className="hover:bg-emerald-50/30">
                  <td className="px-4 py-2.5 text-sm font-semibold text-thb-text-primary whitespace-nowrap">{fmtDate(d)}</td>
                  <td className="px-4 py-2.5">
                    <span className={`thb-badge ${wknd ? 'thb-badge-warning' : ''} px-2`}>{MDAYS[dowOf(d)]}</span>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="text-sm font-semibold text-thb-text-primary">{h.name}</div>
                    {h.description && <div className="text-[11px] text-thb-text-muted mt-0.5 line-clamp-1">{h.description}</div>}
                  </td>
                  <td className="px-4 py-2.5"><span className={`${typeCls(h.type)} px-2`}>{typeLbl(h.type)}</span></td>
                  <td className="px-4 py-2.5 text-sm text-thb-text-secondary">{h.country || 'India'}</td>
                  <td className="px-4 py-2.5">
                    <div className="flex gap-1 justify-end">
                      <button onClick={() => onView(h)} title="View" className="p-1.5 rounded-lg text-thb-text-muted hover:bg-slate-100 hover:text-thb-text-primary"><FiEye className="w-3.5 h-3.5" /></button>
                      <button onClick={() => onEdit(h)} title="Edit" className="p-1.5 rounded-lg text-thb-text-muted hover:bg-slate-100 hover:text-thb-text-primary"><FiEdit2 className="w-3.5 h-3.5" /></button>
                      <button onClick={() => onDelete(h)} title="Delete" className="p-1.5 rounded-lg text-thb-text-muted hover:bg-red-50 hover:text-red-600"><FiTrash2 className="w-3.5 h-3.5" /></button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/* ═════════════ IMPORT WIZARD (date-holidays) ═════════════ */

function ImportWizard({ wiz, setWiz, onClose, onFetch, onApply, applying, allCount, meta }: {
  wiz: Wiz
  setWiz: React.Dispatch<React.SetStateAction<Wiz>>
  onClose: () => void
  onFetch: () => void
  onApply: () => void
  applying: boolean
  allCount: number
  meta: SourceMeta | null
}) {
  const included = wiz.rows.filter(r => r.include && !r.dup).length
  const dups = wiz.rows.filter(r => r.dup).length
  const weekendIncluded = wiz.rows.filter(r => r.include && !r.dup && r.row.weekend).length

  const setRow = (i: number, patch: Partial<ImportRow>) =>
    setWiz(w => ({ ...w, rows: w.rows.map((r, j) => j === i ? { ...r, ...patch } : r) }))

  const countries = meta?.countries || {}
  const countryEntries = Object.entries(countries).sort((a, b) => a[1].localeCompare(b[1]))
  const stateEntries = Object.entries((meta?.states?.[wiz.countryCode] || {})).sort((a, b) => a[1].localeCompare(b[1]))
  const inp = 'w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm bg-white focus:outline-none focus:ring-2 focus:ring-thb-primary/20 focus:border-thb-primary'

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 backdrop-blur-[2px]" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="w-full max-w-[760px] bg-white h-full flex flex-col shadow-2xl">
        <div className="px-5 py-4 border-b border-thb-border flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-thb-text-primary">Import Holidays — date-holidays</h2>
            <p className="text-xs text-thb-text-muted mt-0.5">Pick country &amp; state · curate with checkboxes · apply to your calendar</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-thb-text-muted hover:bg-slate-100 hover:text-thb-text-primary"><FiX className="w-4 h-4" /></button>
        </div>

        {/* stepper */}
        <div className="px-5 py-3 border-b border-thb-border bg-slate-50/60 grid grid-cols-[1fr_auto_1fr_auto_1fr] gap-2 items-center">
          {['Country & Year', 'Curate', 'Apply'].map((s, i) => (
            <div key={s} className="contents">
              <div className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs font-bold ${wiz.step === i + 1 ? 'border-thb-primary bg-emerald-50 text-thb-primary-dark' : wiz.step > i + 1 ? 'border-emerald-200 bg-white text-emerald-700' : 'border-thb-border bg-white text-thb-text-muted'}`}>
                <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] ${wiz.step > i + 1 ? 'bg-emerald-500 text-white' : wiz.step === i + 1 ? 'bg-thb-primary text-white' : 'bg-slate-200 text-slate-500'}`}>
                  {wiz.step > i + 1 ? <FiCheck className="w-3 h-3" /> : i + 1}
                </span>
                {s}
              </div>
              {i < 2 && <FiChevronRight className="w-3.5 h-3.5 text-thb-text-muted/60" />}
            </div>
          ))}
        </div>

        <div className="px-5 py-4 flex-1 overflow-y-auto">
          {wiz.step === 1 && (
            <div className="space-y-5">
              {/* source explainer */}
              <div className="flex items-start gap-3 p-3.5 rounded-xl bg-blue-50 border border-blue-200">
                <FiGlobe className="w-4.5 h-4.5 text-blue-600 mt-0.5 shrink-0" />
                <div className="text-xs leading-relaxed text-blue-800">
                  <b>date-holidays</b> is an open-source npm package with a built-in holiday dataset — <b>207 countries</b>, India covered with all <b>35 states &amp; UTs</b>. No API key, no quota, no external call: the data ships with the app. Pick the country (and state if relevant), then hand-pick which holidays apply.
                </div>
              </div>

              {/* country select */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-thb-text-secondary mb-1.5">Country <span className="text-red-500">*</span></label>
                  <select
                    value={wiz.countryCode}
                    onChange={e => {
                      const code = e.target.value
                      const name = countries[code] || code
                      setWiz(w => ({ ...w, countryCode: code, countryName: name, stateCode: '', stateName: '' }))
                    }}
                    className={inp}
                  >
                    {countryEntries.map(([code, name]) => <option key={code} value={code}>{name} ({code})</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-thb-text-secondary mb-1.5">
                    State / Region {stateEntries.length > 0 && <span className="text-thb-text-muted font-normal">(optional)</span>}
                  </label>
                  <select
                    value={wiz.stateCode}
                    onChange={e => {
                      const code = e.target.value
                      const name = (meta?.states?.[wiz.countryCode] || {})[code] || ''
                      setWiz(w => ({ ...w, stateCode: code, stateName: name }))
                    }}
                    disabled={stateEntries.length === 0}
                    className={`${inp} ${stateEntries.length === 0 ? 'bg-slate-50 text-thb-text-muted' : ''}`}
                  >
                    <option value="">Entire country (national holidays)</option>
                    {stateEntries.map(([code, name]) => <option key={code} value={code}>{name} ({code})</option>)}
                  </select>
                  {stateEntries.length > 0 && (
                    <div className="text-[10.5px] text-thb-text-muted mt-1.5">Popular: {['MH', 'GJ', 'KA', 'DL', 'TN'].filter(c => (meta?.states?.[wiz.countryCode] || {})[c]).slice(0, 4).map(c => (
                      <button key={c} className="text-thb-primary-dark font-semibold hover:underline" onClick={() => setWiz(w => ({ ...w, stateCode: c, stateName: (meta?.states?.[w.countryCode] || {})[c] || c }))}>
                        {(meta?.states?.[wiz.countryCode] || {})[c] || c}
                      </button>
                    )).reduce<React.ReactNode[]>((acc, el, i) => (i === 0 ? [el] : [...acc, ' · ', el]), [])}</div>
                  )}
                </div>
              </div>

              {/* year select */}
              <div>
                <label className="block text-xs font-semibold text-thb-text-secondary mb-1.5">Holiday Year</label>
                <div className="flex gap-1.5 bg-slate-100 rounded-lg p-1 w-fit">
                  {[0, 1, 2].map(off => {
                    const y = new Date().getFullYear() + off
                    return <button key={y} onClick={() => setWiz(w => ({ ...w, year: String(y) }))}
                      className={`px-3.5 py-1.5 rounded-md text-xs font-bold ${wiz.year === String(y) ? 'bg-white text-thb-primary-dark shadow-sm' : 'text-thb-text-muted'}`}>{y}</button>
                  })}
                </div>
              </div>

              {wiz.error && (
                <div className="flex items-start gap-2.5 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs">
                  <FiAlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                  <div>{wiz.error}</div>
                </div>
              )}

              <div className="flex items-center gap-2.5 p-3 rounded-lg bg-slate-50 border border-thb-border text-[11px] text-thb-text-muted">
                <FiInfo className="w-4 h-4 shrink-0" />
                Data resolves locally from the bundled dataset — no network calls, no API key, nothing to configure. Attribution: holiday data by the date-holidays project.
              </div>
            </div>
          )}

          {wiz.step === 2 && (
            <div>
              {/* summary chips */}
              <div className="flex flex-wrap gap-2 mb-3">
                <span className="thb-badge thb-badge-info px-2.5">{wiz.rows.length} fetched{wiz.fetched?.state ? ` · ${wiz.fetched.state}` : ''}</span>
                <span className="thb-badge thb-badge-success px-2.5">{included} to import</span>
                <span className="thb-badge px-2.5 bg-slate-100 text-slate-600">{wiz.rows.length - included} unchecked</span>
                {dups > 0 && <span className="thb-badge thb-badge-error px-2.5">{dups} duplicate — will skip</span>}
                {weekendIncluded > 0 && <span className="thb-badge thb-badge-warning px-2.5">{weekendIncluded} on weekend</span>}
              </div>

              {/* curation note */}
              <div className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs leading-relaxed mb-3">
                <FiAlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <div><b>Curate before applying:</b> the dataset lists observances alongside statutory holidays. <b>Uncheck</b> dates your company does not observe, and mark religious festivals as <b>optional</b> (restricted) so employees can elect them.</div>
              </div>

              {/* bulk toggles */}
              <div className="flex items-center justify-between flex-wrap gap-2 mb-2.5">
                <b className="text-xs text-thb-text-secondary">Preview checklist</b>
                <div className="flex gap-1.5 flex-wrap">
                  <button onClick={() => setWiz(w => ({ ...w, rows: w.rows.map(r => ({ ...r, include: true })) }))} className="px-2.5 py-1 rounded-md border border-thb-border bg-white text-[11px] font-semibold text-thb-text-secondary hover:bg-slate-50">Check all</button>
                  <button onClick={() => setWiz(w => ({ ...w, rows: w.rows.map(r => ({ ...r, include: false })) }))} className="px-2.5 py-1 rounded-md border border-thb-border bg-white text-[11px] font-semibold text-thb-text-secondary hover:bg-slate-50">Uncheck all</button>
                  <button onClick={() => setWiz(w => ({ ...w, rows: w.rows.map(r => ({ ...r, include: r.include && r.row.suggestedType !== 'observance' })) }))} className="px-2.5 py-1 rounded-md border border-thb-border bg-white text-[11px] font-semibold text-thb-text-secondary hover:bg-slate-50">Hide observances</button>
                  <button onClick={() => setWiz(w => ({ ...w, rows: w.rows.map(r => ({ ...r, include: r.include && !r.row.weekend })) }))} className="px-2.5 py-1 rounded-md border border-thb-border bg-white text-[11px] font-semibold text-thb-text-secondary hover:bg-slate-50">Exclude weekends</button>
                </div>
              </div>

              {/* table */}
              <div className="border border-thb-border rounded-xl overflow-hidden">
                <div className="overflow-x-auto max-h-[46vh] overflow-y-auto">
                  <table className="w-full">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        {['✓', 'Date', 'Holiday', 'Category', 'Treatment', 'Notes'].map(h => (
                          <th key={h} className="text-left px-3 py-2 text-[10px] font-extrabold uppercase tracking-wider text-thb-text-muted bg-slate-50 border-b border-thb-border whitespace-nowrap">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {wiz.rows.map((r, i) => (
                        <tr key={r.row.date + r.row.name} className={`${r.include ? '' : 'opacity-40'} hover:bg-emerald-50/30`}>
                          <td className="px-3 py-2">
                            <input type="checkbox" checked={r.include} disabled={r.dup}
                              onChange={e => setRow(i, { include: e.target.checked })}
                              className="w-4 h-4 accent-emerald-500 cursor-pointer" />
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-xs font-semibold text-thb-text-primary">
                            {fmtDate(r.row.date)}
                            <span className={`ml-1.5 thb-badge ${r.row.weekend ? 'thb-badge-warning' : ''} px-1.5 text-[9px]`}>{r.row.weekday}</span>
                          </td>
                          <td className="px-3 py-2">
                            <div className="text-xs font-semibold text-thb-text-primary">{r.row.name}</div>
                            {r.row.description && <div className="text-[10px] text-thb-text-muted line-clamp-1 mt-0.5" title={r.row.description}>{r.row.description}</div>}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap gap-1">
                              {r.row.types.slice(0, 2).map(t => (
                                <span key={t} className={`thb-badge px-1.5 text-[9px] ${t.toLowerCase().includes('public') ? 'thb-badge-error' : t.toLowerCase().includes('state') ? 'thb-badge-info' : t.toLowerCase().includes('bank') ? 'bg-slate-100 text-slate-500' : 'thb-badge-purple'}`}>{t.replace(' holiday', '')}</span>
                              ))}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <select disabled={!r.include || r.dup} value={r.isOptional ? 'optional' : 'mandatory'}
                              onChange={e => setRow(i, { isOptional: e.target.value === 'optional' })}
                              className="px-1.5 py-1 rounded-md border border-thb-border text-[10.5px] font-semibold bg-white focus:outline-none focus:border-thb-primary disabled:bg-slate-50">
                              <option value="mandatory">Mandatory</option>
                              <option value="optional">Optional (restricted)</option>
                            </select>
                          </td>
                          <td className="px-3 py-2 text-[10px]">
                            {r.dup && <span className="thb-badge thb-badge-error px-1.5 text-[9px]">Duplicate</span>}
                            {!r.dup && r.row.weekend && <span className="thb-badge thb-badge-warning px-1.5 text-[9px]">Weekend</span>}
                            {!r.include && !r.dup && <span className="text-thb-text-muted">excluded</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="text-[10.5px] text-thb-text-muted mt-2">
                “Optional (restricted)” holidays become electives — employees pick them against the optional-holiday quota. Mandatory ones apply company-wide.
              </div>
            </div>
          )}

          {wiz.step === 3 && (
            <div>
              <b className="text-sm text-thb-text-primary">Import summary</b>
              <dl className="grid grid-cols-[170px_1fr] gap-x-4 gap-y-2.5 text-sm mt-3">
                <dt className="text-thb-text-muted">Source</dt><dd className="font-semibold">date-holidays · {wiz.countryName}{wiz.stateName ? ` · ${wiz.stateName}` : ''}</dd>
                <dt className="text-thb-text-muted">Year</dt><dd className="font-semibold">{wiz.year}</dd>
                <dt className="text-thb-text-muted">Holidays to apply</dt><dd className="font-semibold">{included}</dd>
                <dt className="text-thb-text-muted">Optional (restricted)</dt><dd className="font-semibold">{wiz.rows.filter(r => r.include && !r.dup && r.isOptional).length}</dd>
                <dt className="text-thb-text-muted">Mandatory</dt><dd className="font-semibold">{wiz.rows.filter(r => r.include && !r.dup && !r.isOptional).length}</dd>
                <dt className="text-thb-text-muted">Duplicates skipped</dt><dd className="font-semibold">{dups}</dd>
              </dl>
              <div className="flex items-start gap-2.5 p-3 mt-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs leading-relaxed">
                <FiCheckCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <div>After applying: review weekend collisions in the Holiday List (flagged ⚠), then announce the calendar to employees. Existing holidays on the same dates are never overwritten — duplicates are skipped automatically.</div>
              </div>
              <div className="text-[10.5px] text-thb-text-muted mt-3 flex items-center gap-1.5">
                <FiRefreshCw className="w-3 h-3" /> Calendar will refresh automatically · {allCount} holidays currently stored
              </div>
            </div>
          )}
        </div>

        {/* footer buttons */}
        <div className="px-5 py-3 border-t border-thb-border bg-slate-50 flex justify-between gap-2 flex-wrap">
          <div className="flex gap-2">
            {wiz.step > 1 && !wiz.loading && (
              <button onClick={() => setWiz(w => ({ ...w, step: w.step - 1 }))} className="px-4 py-2 rounded-lg border border-thb-border bg-white text-sm text-thb-text-secondary hover:bg-slate-50">← Back</button>
            )}
          </div>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-4 py-2 rounded-lg border border-thb-border bg-white text-sm text-thb-text-secondary hover:bg-slate-50">Cancel</button>
            {wiz.step === 1 && (
              <button onClick={onFetch} disabled={wiz.loading} className="px-4 py-2 rounded-lg bg-thb-primary text-white text-sm font-semibold hover:bg-thb-primary-dark disabled:opacity-50 flex items-center gap-1.5">
                {wiz.loading ? <><FiLoader className="w-4 h-4 animate-spin" /> Fetching…</> : <><FiGlobe className="w-4 h-4" /> Fetch Holidays</>}
              </button>
            )}
            {wiz.step === 2 && (
              <button onClick={() => setWiz(w => ({ ...w, step: 3 }))} className="px-4 py-2 rounded-lg bg-thb-primary text-white text-sm font-semibold hover:bg-thb-primary-dark">
                Review {included} rows →
              </button>
            )}
            {wiz.step === 3 && (
              <button onClick={onApply} disabled={applying || included === 0} className="px-4 py-2 rounded-lg bg-thb-primary text-white text-sm font-semibold hover:bg-thb-primary-dark disabled:opacity-50 flex items-center gap-1.5">
                {applying ? <><FiLoader className="w-4 h-4 animate-spin" /> Applying…</> : <><FiCheck className="w-4 h-4" /> Apply {included} Holidays</>}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
