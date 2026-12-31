'use client'

/**
 * Employee Configuration page sections (reference design: set/emp-config.jsx
 * + the shared EmpCodeSettings from set/emp-settings.jsx).
 *
 * All components are CONTROLLED — the page owns the section state
 * (from /api/employee-module/config) and passes `value` + `u` (update key).
 */

import React, { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import {
  Ic, Icon, Btn, Card, Field, Input, Select, Grid, Table, Sw, Seg, SRow, SwRow,
  Chips, Drawer, Note, getAuthHeaders, type Col,
} from './emp-ui'
import {
  STAGES, type EmployeeCodeSection, type ProfileFieldsSection, type ProfileField,
  type ProbationNoticeSection, type AccessPermissionsSection, type LoginSecuritySection,
  type OnboardingSeparationSection, ACCESS_ROLES, ACCESS_ACTS, ACCESS_MODS,
} from '@/lib/employee-module-defaults'
// BUG_436 — ONE list of employment types for Add Employee and the series
// "Applies To" picker (pure module — safe to import from a client component).
import { EMPLOYMENT_TYPE_OPTIONS } from '@/lib/employee-module-rules'

/* ── shared prop types ── */
export interface DeptInfo { id: string; name: string; code: string | null }
export interface SeriesRow {
  id: string; name: string; prefix: string; suffix: string | null; startNumber: number;
  digits: number; separator: string; includeDepartmentCode: boolean; appliesTo: string;
  scope: string; resetPolicy: string; allowManual: boolean; lastIssuedNumber: number;
  lastIssuedCode: string | null; isActive: boolean; sortOrder: number;
}
export interface CustomFieldRow {
  id: string; label: string; key: string; fieldType: string; options: string | null;
  isRequired: boolean; isSystemLocked: boolean; profileSection: string;
  requiredAtCreation: boolean; employeeCanEdit: boolean; helpText?: string | null; displayOrder: number;
}
export interface SectionCtx {
  sections: Record<string, unknown>
  upd: (key: string, value: unknown) => void
  departments: DeptInfo[]
  series: SeriesRow[]
  setSeries: (s: SeriesRow[]) => void
  customFields: CustomFieldRow[]
  setCustomFields: (f: CustomFieldRow[]) => void
}

/** Department code lookup — real code from the Department master, else initials. */
export function deptCodeOf(name: string, departments: DeptInfo[]): string {
  if (!name) return 'DEP'
  const hit = departments.find(d => d.name === name)
  if (hit?.code) return hit.code.toUpperCase()
  return name.split(/\s+/).map(w => w[0]).join('').toUpperCase().slice(0, 3) || 'DEP'
}

const pad = (n: number, digits: number) => String(n).padStart(digits, '0')
export function buildCode(c: { prefix: string; sep: string; digits: number; suffix: string; incDept: boolean }, dept: string, n: number, departments: DeptInfo[]) {
  return [c.prefix, c.incDept ? deptCodeOf(dept, departments) : null, pad(n, c.digits), c.suffix || null].filter(Boolean).join(c.sep)
}
function seriesFormat(s: { prefix: string; suffix: string | null; digits: number; separator: string; includeDepartmentCode: boolean }) {
  return [s.prefix, s.includeDepartmentCode ? 'DEPT' : null, '#'.repeat(s.digits), s.suffix || null].filter(Boolean).join(s.separator)
}
function seriesLastIssued(s: SeriesRow) {
  if (s.includeDepartmentCode) return [s.prefix, 'DEPT', pad(s.lastIssuedNumber, s.digits), s.suffix || null].filter(Boolean).join(s.separator)
  return [s.prefix, pad(s.lastIssuedNumber, s.digits), s.suffix || null].filter(Boolean).join(s.separator)
}

/* ════════════════ Employee Code ════════════════ */
export function EmpCodeSettings({ ctx }: { ctx: SectionCtx }) {
  const c = ctx.sections.employee_code as EmployeeCodeSection
  const u = (k: keyof EmployeeCodeSection, v: unknown) => ctx.upd('employee_code', { ...c, [k]: v })
  const departments = ctx.departments
  // WP-D (Task 4-d) — the series "Applies To" picker is driven by the
  // employment_type master; EMPLOYMENT_TYPE_OPTIONS stays as the fallback
  // while the master loads / is empty. "All employees" (the pickSeries
  // wildcard) is always kept selectable.
  const [masterEmpTypes, setMasterEmpTypes] = useState<string[]>([])
  useEffect(() => {
    let cancelled = false
    fetch('/api/employee-masters?type=employment_type&limit=500', { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        if (cancelled) return
        const list: Array<{ name?: unknown; status?: unknown }> = d.items || []
        setMasterEmpTypes(
          list
            .filter(x => !!x.name && (!x.status || String(x.status).toLowerCase() === 'active'))
            .map(x => String(x.name)),
        )
      })
      .catch(() => { /* fallback list stays */ })
    return () => { cancelled = true }
  }, [])
  const appliesToBase: string[] = masterEmpTypes.length
    ? Array.from(new Set([...masterEmpTypes, 'All employees']))
    : [...EMPLOYMENT_TYPE_OPTIONS]
  const dcode = deptCodeOf(c.dept, departments)
  // BUG_343: the "Live preview · next code" must continue from the LAST ISSUED
  // number of the active series (Existing Series shows e.g. Last Issued
  // MQ-048 → the preview's next code must be MQ-049), not restart from the
  // configured Starting Number.
  const activeSeries: SeriesRow | undefined = ctx.series.find(s => s.isActive) || ctx.series[0]
  const startN = Math.max(
    parseInt(c.start || '1', 10) || 1,
    (activeSeries?.lastIssuedNumber ?? 0) + 1,
    1,
  )
  const tooLong = String(c.start).length > c.digits

  const build = (n: number) => buildCode(c, c.dept, n, departments)
  // Render helper (a plain function, not a component created during render).
  const parts = (n: number) => {
    const p: Array<[string, string]> = [
      [c.prefix, 'seg-pre'],
      ...(c.incDept ? [[dcode, 'seg-dep'] as [string, string]] : []),
      [pad(n, c.digits), 'seg-num'],
      ...(c.suffix ? [[c.suffix, 'seg-suf'] as [string, string]] : []),
    ]
    return <>{p.map(([t, cl], i) => (
      <React.Fragment key={i}>{i > 0 && <span className="sep">{c.sep}</span>}<span className={cl}>{t}</span></React.Fragment>
    ))}</>
  }

  /* series drawer */
  const [sdOpen, setSdOpen] = useState(false)
  const [sdEdit, setSdEdit] = useState<SeriesRow | null>(null)
  const [sd, setSd] = useState({ name: '', prefix: '', startNumber: '1', digits: 4, suffix: '', separator: '-', includeDepartmentCode: false, appliesTo: 'All employees', scope: 'Per company', resetPolicy: 'Never', allowManual: false, lastIssuedNumber: '0' })
  const [sdBusy, setSdBusy] = useState(false)
  const openSeries = (row?: SeriesRow) => {
    if (row) {
      setSdEdit(row)
      setSd({ name: row.name, prefix: row.prefix, startNumber: String(row.startNumber), digits: row.digits, suffix: row.suffix || '', separator: row.separator, includeDepartmentCode: row.includeDepartmentCode, appliesTo: row.appliesTo, scope: row.scope, resetPolicy: row.resetPolicy, allowManual: row.allowManual, lastIssuedNumber: String(row.lastIssuedNumber) })
    } else {
      setSdEdit(null)
      setSd({ name: '', prefix: '', startNumber: '1', digits: 4, suffix: '', separator: '-', includeDepartmentCode: false, appliesTo: 'All employees', scope: 'Per company', resetPolicy: 'Never', allowManual: false, lastIssuedNumber: '0' })
    }
    setSdOpen(true)
  }
  const saveSeries = async () => {
    if (!sd.name.trim() || !sd.prefix.trim()) { toast.error('Series Name and Prefix are required'); return }
    // BUG_433 — the counter can only move forward, and never below a code that
    // already exists: the server also checks, but the drawer must explain it
    // BEFORE the request. Compare against the highest running number an
    // existing employee code already carries for this prefix (read-only peek).
    const parsedLast = parseInt(sd.lastIssuedNumber, 10)
    if (sdEdit && !Number.isFinite(parsedLast)) { toast.error('Last Issued Number must be a number'); return }
    if (sdEdit && parsedLast < (sdEdit.lastIssuedNumber || 0)) {
      toast.error(`Last Issued Number must stay at ${sdEdit.lastIssuedNumber || 0} or higher — the counter never goes backwards (duplicate-ID protection)`)
      return
    }
    const newPrefix = sd.prefix.trim().toUpperCase()
    if (sdEdit || parsedLast > 0) {
      try {
        const res = await fetch(`/api/employee-module/series?highestFor=${encodeURIComponent(newPrefix)}&sep=${encodeURIComponent(sd.separator || '-')}`, { headers: getAuthHeaders() })
        const d = await res.json().catch(() => ({}))
        const maxIssued = Number(d?.maxIssuedNumber) || 0
        const floor = Math.max(sdEdit?.lastIssuedNumber || 0, maxIssued)
        // A new series may sit above the issued codes through its Starting
        // Number as well; an edited series is judged on its counter alone.
        const covered = sdEdit ? parsedLast : Math.max(parsedLast, (parseInt(sd.startNumber, 10) || 1) - 1)
        if (covered < floor) {
          toast.error(`Employee codes with prefix "${newPrefix}" already exist up to running number ${maxIssued}. Last Issued Number${sdEdit ? '' : ' or Starting Number'} must stay above ${maxIssued} (duplicate-ID protection)`)
          return
        }
      } catch { /* the server guard still applies */ }
    }
    // BUG_433 — changing the counter or the reset policy re-issues numbers:
    // confirm before saving so it is never done by accident.
    if (sdEdit && (parsedLast !== (sdEdit.lastIssuedNumber || 0) || sd.resetPolicy !== sdEdit.resetPolicy)) {
      const ok = confirm(
        `Change the running counter of series "${sdEdit.name}"?\n\n` +
        `Last Issued Number: ${sdEdit.lastIssuedNumber || 0} → ${parsedLast}\n` +
        `Reset Policy: ${sdEdit.resetPolicy} → ${sd.resetPolicy}\n\n` +
        `New employee IDs continue from the new counter. Existing codes are never re-issued.`
      )
      if (!ok) return
    }
    setSdBusy(true)
    try {
      const payload = { name: sd.name.trim(), prefix: newPrefix, startNumber: parseInt(sd.startNumber) || 1, digits: sd.digits, suffix: sd.suffix.trim().toUpperCase(), separator: sd.separator, includeDepartmentCode: sd.includeDepartmentCode, appliesTo: sd.appliesTo, scope: sd.scope, resetPolicy: sd.resetPolicy, allowManual: sd.allowManual, lastIssuedNumber: Number.isFinite(parsedLast) ? parsedLast : 0 }
      const res = await fetch(sdEdit ? `/api/employee-module/series/${sdEdit.id}` : '/api/employee-module/series', {
        method: sdEdit ? 'PUT' : 'POST', headers: getAuthHeaders(), body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed')
      ctx.setSeries(sdEdit ? ctx.series.map(s => s.id === data.series.id ? data.series : s) : [...ctx.series, data.series])
      // BUG_434 — the series row is persisted right here; the page-level "Save
      // Changes" now lights up (Employee Code marked unsaved) so HR can also
      // persist the format panel, and never sees a dead "Nothing to save" button.
      toast.success(sdEdit ? `Series "${data.series.name}" updated and saved — use Save Changes for the code format panel` : `Series "${data.series.name}" added and saved — use Save Changes for the code format panel`)
      setSdOpen(false)
    } catch (e) { toast.error((e as Error).message || 'Failed to save series') } finally { setSdBusy(false) }
  }
  const deleteSeries = async (row: SeriesRow) => {
    if (!confirm(`Delete series "${row.name}"?`)) return
    try {
      const res = await fetch(`/api/employee-module/series/${row.id}`, { method: 'DELETE', headers: getAuthHeaders() })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed')
      ctx.setSeries(ctx.series.filter(s => s.id !== row.id))
      toast.success(`Series "${row.name}" deleted`)
      setSdOpen(false)
    } catch (e) { toast.error((e as Error).message || 'Failed to delete series') }
  }

  const seriesCols: Col[] = [
    { k: 0, h: 'Series', r: (r: SeriesRow[]) => <b>{r[0].name}</b> },
    { k: 1, h: 'Format', r: (r: SeriesRow[]) => <span className="mono">{seriesFormat(r[0])}</span> },
    { k: 2, h: 'Applies To', r: (r: SeriesRow[]) => r[0].appliesTo },
    { k: 3, h: 'Last Issued', r: (r: SeriesRow[]) => <span className="mono">{seriesLastIssued(r[0])}</span> },
    { k: 4, h: '', align: 'right' as const, r: (r: SeriesRow[]) => <div className="row g8 jr"><span style={{ cursor: 'pointer' }} onClick={() => openSeries(r[0])}><Icon name="edit" size={14} /></span></div> },
  ]

  return <div className="cb">
    <div className="stack">
      <Card title={<span className="row g8"><Ic name="hash" size={16} />Employee Code Format</span>} sub="Auto-generated for every new employee. Fields marked * are mandatory.">
        <Grid cols={2}>
          <Field label="Company Prefix" req hint="2–6 letters, uppercase · e.g. MQ">
            <Input value={c.prefix} maxLength={6} onChange={e => u('prefix', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
          </Field>
          <Field label="Separator" req hint="Placed between each segment">
            <Seg mono value={c.sep} set={v => u('sep', v)} options={[['-', '–  Hyphen'], ['/', '/  Slash']]} />
          </Field>
        </Grid>
        <div className="fsec" style={{ marginTop: 18 }}>
          <SRow label="Include Department Code" sub="Optional — inserts the department's code after the prefix"><Sw on={c.incDept} set={v => u('incDept', v)} /></SRow>
          <div className={c.incDept ? '' : 'dis'} style={{ marginTop: 10 }}>
            <Grid cols={2}>
              <Field label="Department (for preview)" hint="At creation, this comes from the selected department">
                <Select options={departments.map(d => d.name)} value={c.dept} onChange={e => u('dept', e.target.value)} />
              </Field>
              <Field label="Department Code" hint="Fetched automatically from Department Master">
                <div className="deptcode"><Icon name="link" size={13} />Auto-fetched · <b>{dcode}</b></div>
              </Field>
            </Grid>
          </div>
        </div>
        <div className="fsec">
          <Grid cols={2}>
            <Field label="Starting Number" req hint={tooLong ? 'Longer than number of digits' : 'First code issued in the series'}>
              <Input value={c.start} onChange={e => u('start', e.target.value.replace(/\D/g, ''))} style={tooLong ? { borderColor: '#fca5a5' } : undefined} />
            </Field>
            <Field label="Number of Digits" req hint="Zero-padded running number">
              <Seg mono value={c.digits} set={v => u('digits', v)} options={[3, 4, 5, 6]} />
            </Field>
            <Field label="Company Suffix" hint="Optional · e.g. IN, HYD">
              <Input value={c.suffix} maxLength={6} placeholder="None" onChange={e => u('suffix', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
            </Field>
            <Field label="Sequence Scope">
              <Select options={['Per company', 'Per department', 'Global (all companies)']} value={c.scope} onChange={e => u('scope', e.target.value)} />
            </Field>
          </Grid>
        </div>
        <div className="fsec">
          <SRow label="Reset running number" sub="Start the counter again at the chosen interval"><Seg value={c.reset} set={v => u('reset', v)} options={['Never', 'Yearly', 'Fiscal year']} /></SRow>
          <SRow label="Allow manual override" sub="HR can type a custom code while adding an employee (uniqueness still checked)"><Sw on={c.manual} set={v => u('manual', v)} /></SRow>
          <SwRow label="Lock code after activation" sub="Code cannot be changed once the employee is Active" on={c.lockAfterActivation} set={v => u('lockAfterActivation', v)} lock />
          <SwRow label="Regenerate code on department transfer" sub="Only when Department Code is included" on={c.regenerateOnTransfer} set={v => u('regenerateOnTransfer', v)} />
        </div>
      </Card>
      <Card title="Existing Series" pad={false} actions={<Btn small icon="plus" onClick={() => openSeries()}>Add Series</Btn>}>
        <Table cols={seriesCols} rows={ctx.series.map(s => [s])} />
      </Card>
    </div>
    <div className="cprev">
      <div className="lab">Live preview · next code</div>
      <div className="code-big">{parts(startN)}</div>
      <div className="seglegend">
        <span><i style={{ background: '#4ade80' }} />Prefix</span>
        {c.incDept && <span><i style={{ background: '#60a5fa' }} />Dept code</span>}
        <span><i style={{ background: '#fbbf24' }} />Running no.</span>
        {c.suffix && <span><i style={{ background: '#f472b6' }} />Suffix</span>}
      </div>
      <div className="idcard">
        <div className="ph">SR</div>
        <div style={{ flex: 1 }}><b>Sneha Reddy</b><span>{c.dept || '—'} · sample joiner</span></div>
        <span className="mono" style={{ color: '#4ade80' }}>{build(startN)}</span>
      </div>
      <div className="lab" style={{ marginTop: 18 }}>Following codes</div>
      <div className="nextlist">{[1, 2, 3, 4].map(i => <div key={i}>{build(startN + i)}</div>)}</div>
      <div className="cap"><span>Capacity</span><b>{(Math.pow(10, c.digits) - startN).toLocaleString('en-IN')} codes</b></div>
      <div className="cap" style={{ marginTop: 0, borderTop: 0, paddingTop: 6 }}><span>Length</span><b>{build(startN).length} chars</b></div>
    </div>

    <Drawer open={sdOpen} onClose={() => setSdOpen(false)} title={sdEdit ? `Edit Series — ${sdEdit.name}` : 'Add Series'} sub="Employee ID series shown in Existing Series"
      footer={<>
        {sdEdit && sdEdit.name !== 'Default' && <Btn icon="trash" onClick={() => deleteSeries(sdEdit)} disabled={sdBusy}>Delete</Btn>}
        <div className="f1" />
        <Btn onClick={() => setSdOpen(false)} disabled={sdBusy}>Cancel</Btn>
        <Btn variant="primary" icon="check" onClick={saveSeries} disabled={sdBusy}>{sdBusy ? 'Saving…' : sdEdit ? 'Save Series' : 'Add Series'}</Btn>
      </>}>
      <div className="stack">
        <Field label="Series Name" req><Input value={sd.name} maxLength={40} onChange={e => setSd({ ...sd, name: e.target.value })} placeholder="e.g. Default" /></Field>
        <Grid cols={2}>
          {/* BUG_437 — advisory: prefix should match the series name so IDs
              stay recognizable; block saving an empty prefix stays above. */}
          <Field label="Prefix" req hint={sd.name.trim() && sd.prefix.trim() && !sd.name.trim().toUpperCase().startsWith(sd.prefix.trim()) ? `Advisory: "${sd.name.trim()}" series usually uses a matching prefix (e.g. ${sd.name.trim().replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase()})` : undefined}><Input value={sd.prefix} maxLength={6} onChange={e => setSd({ ...sd, prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} /></Field>
          <Field label="Suffix"><Input value={sd.suffix} maxLength={6} placeholder="None" onChange={e => setSd({ ...sd, suffix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} /></Field>
          <Field label="Starting Number" req><Input value={sd.startNumber} onChange={e => setSd({ ...sd, startNumber: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Number of Digits" req><Seg mono value={sd.digits} set={v => setSd({ ...sd, digits: v })} options={[3, 4, 5, 6]} /></Field>
          <Field label="Separator" req><Seg mono value={sd.separator} set={v => setSd({ ...sd, separator: v })} options={[['-', 'Hyphen'], ['/', 'Slash']]} /></Field>
          <Field label="Last Issued Number" hint="Counter of codes already issued"><Input value={sd.lastIssuedNumber} onChange={e => setSd({ ...sd, lastIssuedNumber: e.target.value.replace(/\D/g, '') })} /></Field>
        </Grid>
        <Grid cols={2}>
          {/* BUG_436 — the SAME employment-type list the Add Employee form
              offers drives the series Applies To picker (shared constant), so
              every type HR can select for a joiner can be targeted by a series.
              Types without a dedicated series fall back to Default. A legacy
              stored value (e.g. "Full-time, Part-time") stays selectable so it
              still displays and saves. */}
          <Field label="Applies To" req hint="Types without their own series automatically use the Default series; 'All employees' is the fallback for types with no dedicated series">
            <Select
              options={appliesToBase.includes(sd.appliesTo) ? appliesToBase : [sd.appliesTo, ...appliesToBase]}
              value={sd.appliesTo}
              onChange={e => setSd({ ...sd, appliesTo: e.target.value })}
            />
          </Field>
          <Field label="Sequence Scope" req><Select options={['Per company', 'Per department', 'Global (all companies)']} value={sd.scope} onChange={e => setSd({ ...sd, scope: e.target.value })} /></Field>
          <Field label="Reset Policy" req><Select options={['Never', 'Yearly', 'Fiscal year']} value={sd.resetPolicy} onChange={e => setSd({ ...sd, resetPolicy: e.target.value })} /></Field>
        </Grid>
        <div>
          <SRow label="Include Department Code" sub="Inserts the department's code after the prefix"><Sw on={sd.includeDepartmentCode} set={v => setSd({ ...sd, includeDepartmentCode: v })} /></SRow>
          <SRow label="Allow manual override" sub="HR can type a custom code while adding an employee"><Sw on={sd.allowManual} set={v => setSd({ ...sd, allowManual: v })} /></SRow>
        </div>
      </div>
    </Drawer>
  </div>
}

/* ════════════════ Profile Fields ════════════════ */
export function ProfileFieldsCfg({ ctx, onAddCustomField }: { ctx: SectionCtx; onAddCustomField: () => void }) {
  const d = ctx.sections.profile_fields as ProfileFieldsSection
  const [sec, setSec] = useState('Basic Details')
  const all = Object.values(d.sections).flat()

  const up = (i: number, k: keyof ProfileField, v: unknown) => ctx.upd('profile_fields', {
    ...d,
    sections: {
      ...d.sections,
      [sec]: d.sections[sec].map((f, j) => j === i ? {
        ...f, [k]: v,
        ...(k === 'req' && !v ? { stage: STAGES[3] } : {}),
        ...(k === 'req' && v && f.stage === STAGES[3] ? { stage: STAGES[1] } : {}),
      } : f),
    },
  })

  const applyPreset = (p: string) => ctx.upd('profile_fields', {
    preset: p,
    sections: Object.fromEntries(Object.entries(d.sections).map(([sname, fs]) => [sname, fs.map(f => {
      if (f.lock) return f
      if (p === 'Minimal') return { ...f, req: false, stage: STAGES[3] }
      if (p === 'Strict') return { ...f, req: true, stage: f.stage === STAGES[3] ? STAGES[2] : f.stage }
      // Standard = reference defaults
      return f
    })])),
  })

  const atCreate = Object.entries(d.sections).flatMap(([sname, fs]) => fs.filter(f => f.vis && f.stage === STAGES[0]).map(f => ({ ...f, s: sname })))

  return <div className="pf">
    <Card pad={false}>
      <div style={{ padding: 8 }} className="pf-nav">
        {Object.keys(d.sections).map(s => (
          <a key={s} className={sec === s ? 'on' : ''} onClick={() => setSec(s)}>
            {s}<span>{d.sections[s].filter(f => f.req).length}/{d.sections[s].length}</span>
          </a>
        ))}
        <div style={{ borderTop: '1px solid var(--bd2)', margin: '8px 4px 0', padding: '10px 8px 4px' }}>
          <div className="muted xs">Mandatory overall</div>
          <b style={{ fontSize: 18 }}>{all.filter(f => f.req).length}<span className="muted xs"> / {all.length}</span></b>
          <div className="bar"><i style={{ width: `${all.filter(f => f.req).length / all.length * 100}%` }} /></div>
        </div>
      </div>
    </Card>
    <div className="stack">
      <Card title="Quick presets" sub="Start from a template, then fine-tune field by field">
        <div className="presets">
          {[['Minimal', 'Only system fields required'], ['Standard', 'Recommended for most companies'], ['Strict', 'Everything required before confirmation']].map(([p, s]) => (
            <div key={p} className={`preset ${d.preset === p ? 'on' : ''}`} onClick={() => applyPreset(p)}><b>{p}</b><span>{s}</span></div>
          ))}
        </div>
      </Card>
      <Card title={sec} sub="Visible · Mandatory · When it must be filled · Employee can update" pad={false} actions={<Btn small icon="plus" onClick={onAddCustomField}>Custom Field</Btn>}>
        <div className="tbl-wrap"><table className="tbl fm">
          <thead><tr><th>Field</th><th>Type</th><th>Visible</th><th>Mandatory</th><th>Required At</th><th>ESS Edit</th></tr></thead>
          <tbody>
            {d.sections[sec]?.map((f, i) => (
              <tr key={f.n}>
                <td><span className="fl">{f.lock && <Icon name="lock" size={12} />}{f.n}{f.req && <em className="req">*</em>}</span></td>
                <td><span className="typebadge">{f.t}</span></td>
                <td><Sw on={f.vis} set={v => up(i, 'vis', v)} lock={f.lock} /></td>
                <td><Sw on={f.req} set={v => up(i, 'req', v)} lock={f.lock} /></td>
                <td>
                  <div className="sel" style={{ width: 170 }}>
                    <select className="inp cap-sel" value={f.stage} disabled={f.lock || !f.req} onChange={e => up(i, 'stage', e.target.value)}>
                      {STAGES.map(s => <option key={s}>{s}</option>)}
                    </select>
                    <span className="selarrow"><Icon name="down" size={12} /></span>
                  </div>
                </td>
                <td><Sw on={f.ess} set={v => up(i, 'ess', v)} lock={f.lock} /></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </Card>
    </div>
    <Card className="prev-card" title="Add Employee form" sub={`${atCreate.length} fields HR must fill at creation`}>
      <div style={{ maxHeight: 520, overflow: 'auto' }}>
        {Object.keys(d.sections).map(sname => {
          const fs = atCreate.filter(f => f.s === sname)
          if (!fs.length) return null
          return (
            <div key={sname} style={{ marginBottom: 10 }}>
              <div className="regh">{sname}</div>
              {fs.map(f => <div key={f.n} className="prev-f">{f.n}<em>*</em><span className="ph2" /></div>)}
            </div>
          )
        })}
      </div>
    </Card>
  </div>
}

/* ════════════════ Probation & Notice ════════════════ */
export function ProbationNoticeCfg({ ctx }: { ctx: SectionCtx }) {
  const d = ctx.sections.probation_notice as ProbationNoticeSection
  const u = (k: keyof ProbationNoticeSection, v: unknown) => ctx.upd('probation_notice', { ...d, [k]: v })
  const upRow = (i: number, k: keyof ProbationNoticeSection['noticeRows'][0], v: unknown) => u('noticeRows', d.noticeRows.map((r, j) => j === i ? { ...r, [k]: v } : r))
  return <>
    <Card title="Probation" actions={<Sw on={d.probEnabled} set={v => u('probEnabled', v)} />}>
      <div className={d.probEnabled ? '' : 'dis'}>
        <Grid cols={3}>
          <Field label="Default Probation Period" req><Seg mono value={d.months} set={v => u('months', v)} options={[3, 6, 9, 12].map(m => [m, m + 'm'] as unknown as [string, string])} /></Field>
          <Field label="Maximum Extensions" req><Select options={['0', '1', '2']} value={d.maxExtensions} onChange={e => u('maxExtensions', e.target.value)} /></Field>
          <Field label="Extension Duration" req><Select options={['1 month', '2 months', '3 months']} value={d.extDuration} onChange={e => u('extDuration', e.target.value)} /></Field>
          <Field label="Review Reminder (days before end)" req><Input type="number" value={d.reviewReminder} onChange={e => u('reviewReminder', +e.target.value)} /></Field>
          {/* HRMS_BUG_590 — "Confirmation Done By" removed: who confirms is defined by the
              Probation Confirmation approval workflow (Approval Workflow Settings →
              Probation Confirmation); this screen keeps only the period / date rules.
              The stored confirmBy value is no longer offered or used to override the
              configured workflow (HRMS_BUG_592). */}
          {/* Bug sheet issue 2 — Confirmation Date configuration: 'auto' locks the
              Add Employee form's Confirmation Date (calculated from the probation
              period); 'manual' keeps it editable so HR enters the date. */}
          <Field label="Confirmation Date Mode" req
            hint={d.confirmationMode === 'manual'
              ? 'Manual — HR enters the effective date when confirming'
              : 'Automatic — the date is taken from the probation end date'}><Select options={['Automatic (from probation period)', 'Manual (HR enters date)']} value={d.confirmationMode === 'manual' ? 'Manual (HR enters date)' : 'Automatic (from probation period)'} onChange={e => u('confirmationMode', e.target.value.startsWith('Manual') ? 'manual' : 'auto')} /></Field>
          <Field label="If No Action Taken"><Select options={['Auto-confirm on end date', 'Keep in probation', 'Escalate to HR head']} value={d.noAction} onChange={e => u('noAction', e.target.value)} /></Field>
        </Grid>
        <div className="fsec" style={{ marginTop: 18 }}>
          <SwRow label="Probation review form required" sub="Manager rates performance before confirmation" on={d.reviewFormRequired} set={v => u('reviewFormRequired', v)} />
          <SwRow label="Generate confirmation letter automatically" on={d.autoLetter} set={v => u('autoLetter', v)} />
          <SwRow label="Restrict leave types during probation" sub="Configure in the Leave module" on={d.restrictLeave} set={v => u('restrictLeave', v)} />
        </div>
      </div>
    </Card>
    <Card title="Notice Period by Employee Type" sub="Days · Mandatory for every type" pad={false}>
      <Table
        cols={[
          { k: 'type', h: 'Employee Type', r: (r) => <b>{r.type}</b> },
          { k: 'probationMonths', h: 'Probation (months)', r: (r) => <input className="inp mini-in" type="number" value={r.probationMonths} onChange={e => upRow(d.noticeRows.indexOf(r), 'probationMonths', +e.target.value)} /> },
          { k: 'noticeInProbation', h: 'Notice in Probation *', r: (r) => <input className="inp mini-in" type="number" value={r.noticeInProbation} onChange={e => upRow(d.noticeRows.indexOf(r), 'noticeInProbation', +e.target.value)} /> },
          { k: 'noticeAfter', h: 'Notice after Confirmation *', r: (r) => <input className="inp mini-in" type="number" value={r.noticeAfter} onChange={e => upRow(d.noticeRows.indexOf(r), 'noticeAfter', +e.target.value)} /> },
          { k: 'managersNotice', h: 'Managers & above *', r: (r) => <input className="inp mini-in" type="number" value={r.managersNotice} onChange={e => upRow(d.noticeRows.indexOf(r), 'managersNotice', +e.target.value)} /> },
        ]}
        rows={d.noticeRows}
      />
    </Card>
    <Card title="Notice Rules">
      <SwRow label="Allow notice period buyout" sub="Employee pays shortfall days from final settlement" on={d.buyout} set={v => u('buyout', v)} />
      <SwRow label="Allow early release by manager" on={d.earlyRelease} set={v => u('earlyRelease', v)} />
      <SwRow label="Adjust leave balance against notice" on={d.leaveAdjust} set={v => u('leaveAdjust', v)} />
      <SRow label="Withdrawal of resignation allowed until"><Select options={['Manager approval', 'HR approval', 'Not allowed']} value={d.withdrawalUntil} onChange={e => u('withdrawalUntil', e.target.value)} /></SRow>
    </Card>
  </>
}

/* ════════════════ Access & Permissions ════════════════ */
export function AccessPermCfg({ ctx }: { ctx: SectionCtx }) {
  const d = ctx.sections.access_permissions as AccessPermissionsSection
  const u = (k: keyof AccessPermissionsSection, v: unknown) => ctx.upd('access_permissions', { ...d, [k]: v })
  const [role, setRole] = useState(1)
  const tog = (i: number, j: number) => u('matrix', d.matrix.map((g, r) => r !== role ? g : g.map((row, a) => a !== i ? row : row.map((v, b) => b !== j || v === -1 ? v : v ? 0 : 1))))
  return <>
    <Card title="Roles" sub="Pick a role to edit what it can do in the Employee module">
      <div className="roles">
        {ACCESS_ROLES.map((r, i) => (
          <div key={r[0]} className={`role ${role === i ? 'on' : ''}`} onClick={() => setRole(i)}>
            <span className="av" style={{ width: 28, height: 28, fontSize: 11 }}>{r[0].split(' ').map(x => x[0]).slice(0, 2).join('')}</span>
            <div><b>{r[0]}</b><br /><span>{r[1]}</span></div>
          </div>
        ))}
      </div>
      <div className="tbl-wrap"><table className="tbl pm">
        <thead><tr><th>Feature</th>{ACCESS_ACTS.map(a => <th key={a}>{a}</th>)}</tr></thead>
        <tbody>
          {ACCESS_MODS.map((m, i) => (
            <tr key={m}>
              <td><b>{m}</b></td>
              {ACCESS_ACTS.map((a, j) => {
                const v = d.matrix[role]?.[i]?.[j]
                return (
                  <td key={a}>
                    <span className={`pcell ${v === 1 ? 'on' : ''} ${v === -1 ? 'na' : ''}`} onClick={() => role !== 0 && tog(i, j)}>
                      {v === 1 && <Icon name="check" size={12} stroke={3} />}
                    </span>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table></div>
      {role === 0 && <div style={{ marginTop: 12 }}><Note tone="a" icon="lock">Tenant Admin always has full access and can&apos;t be edited.</Note></div>}
    </Card>
    <Card title="Data Scope">
      <Grid cols={3}>
        <Field label="HR Executive sees" req><Select options={['Assigned branches', 'Assigned departments', 'Assigned company', 'All']} value={d.hrExecScope} onChange={e => u('hrExecScope', e.target.value)} /></Field>
        <Field label="Manager sees" req><Select options={['Direct reports', 'Direct & indirect reports', 'Whole department']} value={d.managerScope} onChange={e => u('managerScope', e.target.value)} /></Field>
        <Field label="Employee directory shows"><Select options={['Name, designation, dept', 'Name + contact', 'Hidden']} value={d.directoryShows} onChange={e => u('directoryShows', e.target.value)} /></Field>
      </Grid>
      <div style={{ marginTop: 14 }}>
        <SwRow label="Mask PAN, Aadhaar & bank numbers for non-HR" on={d.maskStatutory} set={v => u('maskStatutory', v)} />
        <SwRow label="Log every view of salary data" on={d.logSalaryViews} set={v => u('logSalaryViews', v)} />
      </div>
    </Card>
  </>
}

/* ════════════════ Login & Security ════════════════ */
export function LoginSecurityCfg({ ctx }: { ctx: SectionCtx }) {
  const d = ctx.sections.login_security as LoginSecuritySection
  const u = (k: keyof LoginSecuritySection, v: unknown) => ctx.upd('login_security', { ...d, [k]: v })
  const score = Math.min(5, Math.floor((d.minLen - 6) / 2) + d.mustContain.length)
  return <div className="cols-2">
    <Card title="Password Policy">
      <SRow label="Minimum length" sub={`${d.minLen} characters`}>
        <input type="range" min={6} max={16} value={d.minLen} onChange={e => u('minLen', +e.target.value)} className="slider" style={{ width: 150 }} />
        <b className="mono">{d.minLen}</b>
      </SRow>
      <div style={{ padding: '12px 0' }}>
        <div className="lbl" style={{ marginBottom: 8 }}>Must contain</div>
        <Chips options={['Uppercase', 'Lowercase', 'Number', 'Special character']} value={d.mustContain} set={v => u('mustContain', v)} />
      </div>
      <div className="strength">{[0, 1, 2, 3, 4].map(i => <i key={i} className={i < score ? 'on' : ''} />)}</div>
      <div className="muted xs" style={{ marginTop: 6 }}>Policy strength: <b>{['Weak', 'Weak', 'Fair', 'Good', 'Strong', 'Very strong'][score]}</b></div>
      <div className="fsec" style={{ marginTop: 14 }}>
        <SRow label="Password expires every"><Select options={['Never', '60 days', '90 days', '180 days']} value={d.pwExpiry} onChange={e => u('pwExpiry', e.target.value)} /></SRow>
        <SRow label="Prevent reuse of last"><Select options={['3 passwords', '5 passwords', '10 passwords']} value={d.preventReuse} onChange={e => u('preventReuse', e.target.value)} /></SRow>
      </div>
    </Card>
    <div className="stack">
      <Card title="Sign-in Protection">
        <SRow label="Two-factor authentication" sub="OTP via SMS / authenticator"><Seg value={d.mfa} set={v => u('mfa', v)} options={['Off', 'Admins & HR', 'Everyone']} /></SRow>
        <SRow label="Lock account after"><Select options={['3 failed attempts', '5 failed attempts', '10 failed attempts']} value={d.lockAfter} onChange={e => u('lockAfter', e.target.value)} /></SRow>
        <SRow label="Auto-unlock after"><Select options={['15 minutes', '30 minutes', 'Admin unlock only']} value={d.autoUnlock} onChange={e => u('autoUnlock', e.target.value)} /></SRow>
        <SRow label="Session timeout (idle)"><Select options={['15 minutes', '30 minutes', '1 hour', '8 hours']} value={d.sessionTimeout} onChange={e => u('sessionTimeout', e.target.value)} /></SRow>
      </Card>
      <Card title="Access Channels">
        <SwRow label="Mobile app login" on={d.mobileApp} set={v => u('mobileApp', v)} />
        <SwRow label="Single sign-on (Google / Microsoft)" on={d.sso} set={v => u('sso', v)} />
        <SwRow label="Restrict login to office IP range" sub="Applies to web only" on={d.ipRestrict} set={v => u('ipRestrict', v)} />
        <SwRow label="Allow concurrent sessions" on={d.concurrentSessions} set={v => u('concurrentSessions', v)} />
      </Card>
    </div>
  </div>
}

/* ════════════════ Onboarding & Separation ════════════════ */
export function OnbSepCfg({ ctx }: { ctx: SectionCtx }) {
  const d = ctx.sections.onboarding_separation as OnboardingSeparationSection
  const u = (k: keyof OnboardingSeparationSection, v: unknown) => ctx.upd('onboarding_separation', { ...d, [k]: v })
  // Render helper (a plain function, not a component created during render).
  const flow = ({ list, keyName, tone }: { list: OnboardingSeparationSection['onboarding']; keyName: 'onboarding' | 'separation'; tone?: string }) => (
    <div className="flow">
      {list.map((s, i) => (
        <div key={s.name} className={`fstep ${s.enabled ? '' : 'off'} ${tone || ''}`}>
          <span className="num">{i + 1}</span>
          <div><div className="t">{s.name}</div><div className="s">Owner: {s.owner}</div></div>
          <Select options={Array.from(new Set([s.owner, 'HR', 'Manager', 'IT Admin', 'Payroll', 'Joiner', 'Finance, Admin']))} value={s.owner} onChange={e => u(keyName, list.map((x, j) => j === i ? { ...x, owner: e.target.value } : x))} />
          <input className="inp" value={s.when} onChange={e => u(keyName, list.map((x, j) => j === i ? { ...x, when: e.target.value } : x))} />
          <Sw on={!!s.enabled} set={v => u(keyName, list.map((x, j) => j === i ? { ...x, enabled: v } : x))} />
        </div>
      ))}
      <div style={{ paddingTop: 10 }}>
        <Btn small icon="plus" onClick={() => u(keyName, [...list, { name: `New step ${list.length + 1}`, owner: 'HR', when: 'Day 0', enabled: true }])}>Step</Btn>
      </div>
    </div>
  )
  return <>
    <div className="cols-2">
      <Card title={<span className="row g8"><Icon name="userPlus" size={16} />Onboarding Checklist</span>} sub="Steps run automatically from offer accept" pad>
        {flow({ list: d.onboarding, keyName: 'onboarding' })}
      </Card>
      <Card title={<span className="row g8"><Icon name="logout" size={16} />Separation Checklist</span>} sub="Triggered on resignation / termination" pad>
        {flow({ list: d.separation, keyName: 'separation', tone: 'red' })}
      </Card>
    </div>
    <Card title="Rules">
      <Grid cols={3}>
        <Field label="Employee status during onboarding" req><Select options={['Pre-joining', 'Draft', 'Inactive']} value={d.statusDuring} onChange={e => u('statusDuring', e.target.value)} /></Field>
        <Field label="Activate employee when" req><Select options={['All mandatory steps done', 'Documents verified', 'On date of joining']} value={d.activateWhen} onChange={e => u('activateWhen', e.target.value)} /></Field>
        <Field label="Separation Types" req><Select options={['Resignation, Termination, Retirement, Absconding', 'Resignation, Termination']} value={d.sepTypes} onChange={e => u('sepTypes', e.target.value)} /></Field>
        <Field label="Retirement Age" req><Input type="number" value={d.retirementAge} onChange={e => u('retirementAge', +e.target.value)} /></Field>
        <Field label="Exit interview"><Select options={['Mandatory', 'Optional', 'Off']} value={d.exitInterview} onChange={e => u('exitInterview', e.target.value)} /></Field>
        <Field label="Rehire eligibility default"><Select options={['Eligible', 'Not eligible', 'Decide at exit']} value={d.rehireDefault} onChange={e => u('rehireDefault', e.target.value)} /></Field>
        {/* HRMS_BUG_584 — Reinstatement grace period: within N days of the last working day the
            returning employee keeps the same Employee ID and all data (reinstatement); after
            it the Rejoining flow issues a new ID from the series. 0 disables reinstatement. */}
        <Field label="Reinstatement grace period (days)" req span={2}
          hint="Within this many days of the last working day a returning employee is reinstated on the same Employee ID with all data; after it Rejoining issues a new ID from the series. 0 disables reinstatement.">
          <Input type="number" min={0} max={3650} value={d.reinstatementGraceDays ?? 30}
            onChange={e => u('reinstatementGraceDays', Math.max(0, Math.min(3650, Math.floor(Number(e.target.value) || 0))))} />
        </Field>
        {/* HRMS_BUG_281 — rejected request display window: the rejected card stays on
            top of "My Resignation" for N hours after the decision, then moves to the
            page's history section (only the normal application form shows). */}
        <Field label="Rejected request visible for (hours)" req span={2}
          hint="A rejected resignation request stays on top of the employee's My Resignation page for this long after the decision, then moves to history. 0 moves it to history immediately.">
          <Input type="number" min={0} max={8760} value={d.rejectedRequestVisibleHours ?? 48}
            onChange={e => u('rejectedRequestVisibleHours', Math.max(0, Math.min(8760, Math.floor(Number(e.target.value) || 0))))} />
        </Field>
      </Grid>
      <div style={{ marginTop: 14 }}>
        <SwRow label="Block F&F until all clearances complete" on={d.blockFF} set={v => u('blockFF', v)} />
        <SwRow label="Generate relieving & experience letters automatically" on={d.autoLetters} set={v => u('autoLetters', v)} />
      </div>
    </Card>
  </>
}
