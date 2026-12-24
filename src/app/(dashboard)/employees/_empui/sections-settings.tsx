'use client'

/**
 * Employee Settings page sections (reference design: set/emp-settings.jsx).
 *
 * All components are CONTROLLED — the page owns the section state
 * (from /api/employee-module/config). Custom fields + company mapping
 * hit the real APIs directly (they are row-based, not section JSON).
 */

import React, { useState } from 'react'
import toast from 'react-hot-toast'
import {
  Ic, Icon, Btn, Card, Field, Input, Select, Grid, Table, Sw, Seg, SRow, SwRow,
  Chips, Drawer, Note, Status, getAuthHeaders, type Col,
} from './emp-ui'
import { type SectionCtx, type CustomFieldRow } from './sections-config'
import {
  type LoginCredentialsSection, type InviteSection, type BulkOperationsSection,
  type MapCompanySection, BULK_OPS, MAP_LEVELS,
} from '@/lib/employee-module-defaults'

/* ── custom-field type labels ↔ API fieldType codes ── */
const CF_TYPES: Array<[string, string]> = [
  ['Text', 'text'], ['Number', 'number'], ['Date', 'date'], ['Dropdown', 'select'],
  ['Multi-select', 'multiselect'], ['Yes/No', 'boolean'], ['File', 'file'],
]
const cfTypeLabel = (t: string) => CF_TYPES.find(x => x[1] === t)?.[0] || t
const CF_SECTIONS = ['Personal', 'Contact', 'Job', 'Statutory', 'Bank', 'Education']

/* BUG_353: invite section choices match the redesigned onboarding wizard. */
// BUG_361/362/363 — Health, Nominees and Statutory are removed from the
// onboarding wizard, so HR can no longer ask the joiner to fill them.
const INVITE_SECTION_CHOICES = ['Personal', 'Address', 'Bank', 'Emergency', 'Family', 'Overseas', 'Experience', 'Documents']

/* ════════════════ Add / Edit Custom Field drawer (shared) ════════════════ */
export function CustomFieldDrawer({ open, onClose, edit, onSaved, onDeleted }: {
  open: boolean; onClose: () => void; edit: CustomFieldRow | null;
  onSaved: (f: CustomFieldRow, isNew: boolean) => void; onDeleted: (id: string) => void
}) {
  const [f, setF] = useState({ label: '', type: 'text', section: 'Personal', options: '', m: false, c: false, e: true, help: '' })
  const [busy, setBusy] = useState(false)
  // sync form when opened
  React.useEffect(() => {
    if (!open) return
    if (edit) {
      let opts = ''
      try { opts = edit.options ? (JSON.parse(edit.options) || []).join(', ') : '' } catch { opts = '' }
      setF({ label: edit.label, type: edit.fieldType, section: CF_SECTIONS.find(s => s.toLowerCase() === (edit.profileSection || '').toLowerCase()) || 'Personal', options: opts, m: edit.isRequired, c: edit.requiredAtCreation, e: edit.employeeCanEdit, help: edit.helpText || '' })
    } else {
      setF({ label: '', type: 'text', section: 'Personal', options: '', m: false, c: false, e: true, help: '' })
    }
  }, [open, edit])

  const save = async () => {
    if (!f.label.trim()) { toast.error('Field Label is required'); return }
    if (['select', 'multiselect'].includes(f.type) && !f.options.trim()) { toast.error('Options are required for dropdowns'); return }
    setBusy(true)
    try {
      const body: Record<string, unknown> = {
        scope: 'global',
        label: f.label.trim(),
        fieldType: f.type,
        profileSection: f.section.toLowerCase(),
        isRequired: f.m,
        requiredAtCreation: f.c,
        employeeCanEdit: f.e,
        helpText: f.help.trim() || null,
      }
      if (['select', 'multiselect'].includes(f.type)) body.options = f.options.split(',').map(x => x.trim()).filter(Boolean)
      if (edit) body.id = edit.id
      const res = await fetch('/api/employees/custom-fields', {
        method: edit ? 'PUT' : 'POST', headers: getAuthHeaders(), body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed')
      onSaved(data.field, !edit)
      toast.success(edit ? `Field "${data.field.label}" updated` : `Custom field "${data.field.label}" added`)
      onClose()
    } catch (e: any) { toast.error(e.message || 'Failed to save field') } finally { setBusy(false) }
  }

  const remove = async () => {
    if (!edit || !confirm(`Delete custom field "${edit.label}"?`)) return
    setBusy(true)
    try {
      const res = await fetch(`/api/employees/custom-fields?id=${encodeURIComponent(edit.id)}`, { method: 'DELETE', headers: getAuthHeaders() })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed')
      onDeleted(edit.id)
      toast.success('Custom field deleted')
      onClose()
    } catch (e: any) { toast.error(e.message || 'Failed to delete field') } finally { setBusy(false) }
  }

  return (
    <Drawer open={open} onClose={onClose} title={edit ? `Edit Field — ${edit.label}` : 'New Custom Field'} sub="Appears in the selected profile section"
      footer={<>
        {edit && <Btn icon="trash" onClick={remove} disabled={busy}>Delete</Btn>}
        <div className="f1" />
        <Btn onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn variant="primary" icon="check" onClick={save} disabled={busy}>{busy ? 'Saving…' : edit ? 'Save Field' : 'Add Field'}</Btn>
      </>}>
      <div className="stack">
        <Field label="Field Label" req><Input value={f.label} maxLength={40} onChange={e => setF({ ...f, label: e.target.value })} placeholder="e.g. Blood Group" /></Field>
        <Field label="Field Type" req><Select options={CF_TYPES.map(x => x[0])} value={cfTypeLabel(f.type)} onChange={e => setF({ ...f, type: CF_TYPES.find(x => x[0] === e.target.value)?.[1] || 'text' })} /></Field>
        {['select', 'multiselect'].includes(f.type) && <Field label="Options" req hint="Comma-separated"><Input value={f.options} onChange={e => setF({ ...f, options: e.target.value })} placeholder="A+, A-, B+, B-, O+, O-" /></Field>}
        <Field label="Profile Section" req><Select options={CF_SECTIONS} value={f.section} onChange={e => setF({ ...f, section: e.target.value })} /></Field>
        <Field label="Help Text"><Input value={f.help} placeholder="Shown below the field" onChange={e => setF({ ...f, help: e.target.value })} /></Field>
        <div>
          <SRow label="Mandatory"><Sw on={f.m} set={v => setF({ ...f, m: v })} /></SRow>
          <SRow label="Required at creation"><Sw on={f.c} set={v => setF({ ...f, c: v })} /></SRow>
          <SRow label="Employee can edit (ESS)"><Sw on={f.e} set={v => setF({ ...f, e: v })} /></SRow>
        </div>
      </div>
    </Drawer>
  )
}

/* ════════════════ Login Credentials ════════════════ */
export function LoginCredSettings({ ctx }: { ctx: SectionCtx }) {
  const d = ctx.sections.login_credentials as LoginCredentialsSection
  const u = (k: keyof LoginCredentialsSection, v: any) => ctx.upd('login_credentials', { ...d, [k]: v })
  // BUG_355: the preview username follows the configured Employee Code format
  // and the next number of the active series (no hard-coded MQ-SD-0049).
  const series = (ctx as any).series?.find((s: any) => s.isActive) || (ctx as any).series?.[0] || null
  const codeCfg = ctx.sections.employee_code as Record<string, any> | undefined
  const previewNum = series ? Math.max((series.lastIssuedNumber ?? 0) + 1, series.startNumber ?? 1) : 1
  const previewCode = series
    ? [series.prefix, ...(series.includeDepartmentCode ? [String(codeCfg?.dept || '').replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase() || 'SD'] : []), String(previewNum).padStart(series.digits || 3, '0'), ...(series.suffix ? [series.suffix] : [])].filter(Boolean).join(series.separator || '-')
    : 'MQ-001'
  const user = { 'Employee Code': previewCode, 'Official Email': 'sneha.r@marqaitech.com' }[d.usernameFormat] as string
  const pass = { 'Auto-generate random': 'k7#Qm2@Lx9', 'HR sets manually': '••••••••' }[d.initialPassword] as string
  return <div className="cols-2" style={{ gridTemplateColumns: 'minmax(0,1fr) 380px', alignItems: 'start' }}>
    <Card title="Login Credentials" sub="How usernames and first-time passwords are created">
      {/* BUG_349: Mobile Number is not a valid username — removed from the options. */}
      <Field label="Username Format" req><Seg value={d.usernameFormat} set={v => u('usernameFormat', v === 'Mobile Number' ? 'Employee Code' : v)} options={['Employee Code', 'Official Email']} /></Field>
      <div style={{ height: 16 }} />
      {/* BUG_350: "Pattern (Name + DOB)" is guessable — removed. */}
      <Field label="Initial Password" req><Seg value={d.initialPassword} set={v => u('initialPassword', v === 'Pattern (Name + DOB)' ? 'Auto-generate random' : v)} options={['Auto-generate random', 'HR sets manually']} /></Field>
      <div className="fsec" style={{ marginTop: 18 }}>
        <Grid cols={2}>
          <Field label="Send Credentials" req><Select options={['On employee creation', 'On date of joining', 'After onboarding approved', 'Manually by HR']} value={d.sendWhen} onChange={e => u('sendWhen', e.target.value)} /></Field>
          <Field label="Temporary Password Validity" req><Select options={['24 hours', '48 hours', '7 days']} value={d.tempValidity} onChange={e => u('tempValidity', e.target.value)} /></Field>
        </Grid>
        <div style={{ marginTop: 14 }}>
          <div className="lbl" style={{ marginBottom: 8 }}>Delivery Channel <em className="req">*</em></div>
          {/* BUG_351: Email is the only delivery channel — SMS / WhatsApp / Print slip removed. */}
          <Chips options={['Email']} value={['Email']} set={() => toast.success('Email is the only delivery channel')} />
        </div>
      </div>
      <div className="fsec">
        <SwRow label="Force password change at first login" sub="Always on for security" on={d.forceChange} set={v => u('forceChange', v)} lock />
        <SwRow label="Send copy to reporting manager" sub="Manager receives login confirmation (no password)" on={d.copyToManager} set={v => u('copyToManager', v)} />
        <SwRow label="Auto-create login for every employee" sub="Turn off to create logins only for selected employee types" on={d.autoCreate} set={v => u('autoCreate', v)} />
        <SwRow label="Disable login on Last Working Day" sub="Account deactivated automatically at end of day" on={d.disableOnLWD} set={v => u('disableOnLWD', v)} />
      </div>
    </Card>
    <div className="stack">
      <div className="mail">
        <div className="mail-h"><span>To: <b>sneha.r@gmail.com</b></span><span>Subject: <b>Your 3Boxes HRMS login</b></span></div>
        <div className="mail-hero"><b>Welcome to Marqaitech, Sneha</b><span style={{ fontSize: 11.5, opacity: .9 }}>Your account is ready</span></div>
        <div className="mail-b">
          Use the details below to sign in. You'll be asked to set a new password.
          <div className="cred">Username: {user}<br />Password: {pass}</div>
          <span className="cta">Sign in to HRMS</span><br />
          <span className="muted xs">Temporary password expires in {d.tempValidity.toLowerCase()} · Sent {d.sendWhen.toLowerCase()} via {d.channels.join(', ') || '—'}</span>
        </div>
      </div>
    </div>
  </div>
}

/* ════════════════ Invite ════════════════ */
export function InviteSettings({ ctx }: { ctx: SectionCtx }) {
  const d = ctx.sections.invite as InviteSection
  const u = (k: keyof InviteSection, v: any) => ctx.upd('invite', { ...d, [k]: v })
  return <div className="cols-2" style={{ gridTemplateColumns: 'minmax(0,1fr) 380px', alignItems: 'start' }}>
    <Card title="Employee Invite" sub="Self-onboarding link sent to new joiners">
      <SRow label="Invite mode" sub="Auto sends as soon as HR saves the employee"><Seg value={d.mode} set={v => u('mode', v)} options={['Auto', 'Manual', 'Off']} /></SRow>
      <div className={d.mode === 'Off' ? 'dis' : ''}>
        <SRow label="Link expiry" sub={`Invite link valid for ${d.expiryDays} days`}>
          <input type="range" min={1} max={30} value={d.expiryDays} onChange={e => u('expiryDays', +e.target.value)} className="slider" style={{ width: 160 }} />
          <b className="mono" style={{ width: 34 }}>{d.expiryDays}d</b>
        </SRow>
        <SRow label="Reminders before expiry" sub="Sent every 2 days if not completed"><Seg mono value={d.reminders} set={v => u('reminders', v)} options={[0, 1, 2, 3]} /></SRow>
        <SRow label="Invite sent from"><input className="inp" style={{ maxWidth: 260 }} value={d.sentFrom} onChange={e => u('sentFrom', e.target.value)} /></SRow>
        <div className="fsec" style={{ marginTop: 12 }}>
          <div className="fsec-h">
            <div><h4>What the joiner fills <em className="req">*</em></h4><p>Selected sections appear in the onboarding view; HR verifies afterwards</p></div>
          </div>
          {/* BUG_361/362/363: sections match the current onboarding wizard —
              Health, Nominees and Statutory removed (PAN/Aadhaar now live on
              the Personal step; UAN/ESI on Experience employer rows). */}
          <Chips options={INVITE_SECTION_CHOICES} value={d.sections} set={v => u('sections', v)} />
        </div>
        <div className="fsec">
          {/* BUG_354: save & continue later + OTP verification are always
              applied — system behaviour, shown as locked rows, not toggles. */}
          <SwRow label="Allow joiner to save & continue later" sub="Always on · progress is kept until the link expires" on lock />
          <SwRow label="Require OTP verification to open link" sub="Always on · the joiner verifies the email address before the form opens" on lock />
          <SwRow label="HR can resend / revoke invite" on={d.hrResend} set={v => u('hrResend', v)} />
          <SwRow label="Notify HR when joiner submits" on={d.notifyHr} set={v => u('notifyHr', v)} />
        </div>
      </div>
    </Card>
    <div className="mail">
      <div className="mail-h"><span>From: <b>{d.sentFrom}</b></span><span>Subject: <b>Complete your joining formalities</b></span></div>
      <div className="mail-hero"><b>You're almost on board!</b><span style={{ fontSize: 11.5, opacity: .9 }}>Joining soon · Welcome aboard</span></div>
      <div className="mail-b">
        Hi Sneha, please fill in the following before your first day:
        <ul style={{ margin: '8px 0', paddingLeft: 18 }}>{d.sections.map(s => <li key={s}>{s}</li>)}</ul>
        <span className="cta">Start onboarding</span><br />
        <span className="muted xs">Link expires in {d.expiryDays} days{d.reminders ? ` · ${d.reminders} reminder${d.reminders > 1 ? 's' : ''}` : ''}</span>
      </div>
    </div>
  </div>
}

/* ════════════════ Bulk Operations ════════════════ */
export function BulkOpsSettings({ ctx }: { ctx: SectionCtx }) {
  const d = ctx.sections.bulk_operations as BulkOperationsSection
  const u = (k: keyof BulkOperationsSection, v: any) => ctx.upd('bulk_operations', { ...d, [k]: v })
  const upOp = (key: string, patch: Partial<BulkOperationsSection['ops'][number]>) => u('ops', d.ops.map(o => o.key === key ? { ...o, ...patch } : o))
  const ics: Record<string, string> = { import: 'upload', update: 'edit', invite: 'send', regen: 'hash', transfer: 'transfer', deactivate: 'userX' }
  return <>
    <Card title="Bulk Operations" sub="Choose which bulk actions are available and their safeguards">
      <div className="cols-3" style={{ gap: 12 }}>
        {BULK_OPS.map(op => {
          const st = d.ops.find(o => o.key === op.key)
          if (!st) return null
          return (
            <div key={op.key} className={`opcard ${st.enabled ? '' : 'off'}`}>
              <div className="ttl">
                <span className="ic" style={{ background: op.color + '18', color: op.color }}><Ic name={ics[op.key] || 'layers'} size={16} /></span>
                <b>{op.label}</b>
                <Sw on={st.enabled} set={v => upOp(op.key, { enabled: v })} />
              </div>
              <p>{op.desc}</p>
              <div className="meta"><span className="muted">Max rows / batch</span>
                <input className="inp mini-in" type="number" value={st.maxRows} onChange={e => upOp(op.key, { maxRows: +e.target.value })} />
              </div>
              <div className="meta" style={{ borderTop: 0, paddingTop: 0 }}>
                <span className="muted">Needs approval</span>
                <span className={`pcell ${st.needsApproval ? 'on' : ''}`} style={{ cursor: 'pointer' }} onClick={() => upOp(op.key, { needsApproval: !st.needsApproval })}>{st.needsApproval && <Icon name="check" size={12} stroke={3} />}</span>
              </div>
            </div>
          )
        })}
      </div>
    </Card>
    <Card title="Import Rules">
      <Grid cols={3}>
        <Field label="Duplicate Handling" req><Select options={['Skip duplicate rows', 'Update existing record', 'Stop the whole import']} value={d.duplicateHandling} onChange={e => u('duplicateHandling', e.target.value)} /></Field>
        <Field label="Match Duplicates On" req><Select options={['Employee Code', 'Official Email', 'PAN', 'Mobile Number']} value={d.matchOn} onChange={e => u('matchOn', e.target.value)} /></Field>
        <Field label="Allowed File Types" req><Select options={['.xlsx, .csv', '.xlsx only', '.csv only']} value={d.fileTypes} onChange={e => u('fileTypes', e.target.value)} /></Field>
      </Grid>
      <div style={{ marginTop: 14 }}>
        <SwRow label="Validate all rows before committing" sub="Shows an error report; nothing is saved until all rows pass" on={d.validateFirst} set={v => u('validateFirst', v)} />
        <SwRow label="Auto-generate employee codes for blank rows" on={d.autoCodes} set={v => u('autoCodes', v)} />
        <SwRow label="Send invites automatically after import" on={d.autoInvite} set={v => u('autoInvite', v)} />
        <SwRow label="Who can run bulk operations" sub="Tenant Admin, HR Admin" on={true} set={() => {}} lock />
      </div>
    </Card>
  </>
}

/* ════════════════ Map Company ════════════════ */
export function MapCompanySettings({ ctx }: { ctx: SectionCtx }) {
  const d = ctx.sections.map_company as MapCompanySection
  const u = (k: keyof MapCompanySection, v: any) => ctx.upd('map_company', { ...d, [k]: v })
  const ics: Record<string, string> = { Company: 'building', Plant: 'factory', Branch: 'pin', Department: 'layers', 'Sub Department': 'split', 'Cost Center': 'coins' }
  // BUG_496 — the Company / Legal Entity level is resolved from the tenant
  // itself (Add Employee no longer asks for it and the server auto-satisfies
  // the Company map level), so the editor no longer renders a Company row.
  // The saved payload keeps Company mandatory (1) — the key is still sent so
  // the PUT shape and the runtime map-level check stay valid.
  const levelsUi = MAP_LEVELS.filter(k => k !== 'Company')
  const locked = ['Department']
  const companies = (ctx.sections as any).__companies || []
  const companyCols: Col[] = [
    { k: 'name', h: 'Company', r: (r: any) => <b>{r.name}</b> },
    { k: 'code', h: 'Prefix', r: (r: any) => <span className="typebadge">{r.code || '—'}</span> },
    { k: 'plants', h: 'Plants', r: (r: any) => r.plantCount ?? '—' },
    { k: 'branches', h: 'Branches', r: (r: any) => r.branchCount ?? (r._count?.branches ?? '—') },
    { k: 'employees', h: 'Employees', r: (r: any) => r._count?.employees ?? '—' },
    { k: 'status', h: 'Status', r: (r: any) => <Status s={r.status ? r.status.charAt(0).toUpperCase() + r.status.slice(1) : 'Active'} /> },
  ]
  return <>
    <Card title="Organisation Mapping" sub="Every employee is mapped down this hierarchy. Company comes from your tenant — click a level to make it mandatory or optional.">
      <div className="hmap">
        {levelsUi.map((k, i) => (
          <React.Fragment key={k}>
            {i > 0 && <span className="harrow" />}
            <div className={`hnode ${d.levels[k] ? 'm' : 'o'} ${locked.includes(k) ? 'lk' : ''}`}
              onClick={() => !locked.includes(k) && u('levels', { ...d.levels, Company: 1, [k]: d.levels[k] ? 0 : 1 })}>
              <span className="ic"><Ic name={ics[k]} size={14} /></span>
              <b>{k}</b>
              <span>{locked.includes(k) ? 'Mandatory · locked' : d.levels[k] ? 'Mandatory' : 'Optional'}</span>
            </div>
          </React.Fragment>
        ))}
      </div>
      <div style={{ marginTop: 16 }}>
        <SwRow label="Allow employee to belong to multiple companies" sub="Primary company drives payroll; secondary gives access only" on={d.multiCompany} set={v => u('multiCompany', v)} />
        <SwRow label="Allow cross-company transfer" sub="Generates a new employee code with the target company's prefix" on={d.crossCompany} set={v => u('crossCompany', v)} />
        <SwRow label="Auto-fill branch from plant" on={d.autoFillBranch} set={v => u('autoFillBranch', v)} />
        <SRow label="Default company for new employees">
          <Select options={[...companies.map((c: any) => c.name), 'Ask every time']} value={companies.some((c: any) => c.name === d.defaultCompany) ? d.defaultCompany : 'Ask every time'} onChange={e => u('defaultCompany', e.target.value)} />
        </SRow>
      </div>
    </Card>
    <Card title="Companies & Code Prefixes" pad={false}>
      <Table cols={companyCols} rows={companies} />
    </Card>
  </>
}

/* ════════════════ Custom Fields ════════════════ */
export function CustomFieldSettings({ ctx }: { ctx: SectionCtx }) {
  const [open, setOpen] = useState(false)
  const [editRow, setEditRow] = useState<CustomFieldRow | null>(null)
  const rows = ctx.customFields

  const patchField = async (id: string, patch: Record<string, unknown>) => {
    ctx.setCustomFields(rows.map(r => r.id === id ? { ...r, ...patch } as CustomFieldRow : r))
    try {
      const res = await fetch('/api/employees/custom-fields', { method: 'PUT', headers: getAuthHeaders(), body: JSON.stringify({ id, ...patch }) })
      if (!res.ok) throw new Error()
    } catch {
      toast.error('Failed to update field')
      // revert handled by caller's next full fetch
    }
  }

  const cols: Col[] = [
    { k: 'label', h: 'Field Label', r: (r: CustomFieldRow) => <b>{r.label}</b> },
    { k: 'fieldType', h: 'Type', r: (r: CustomFieldRow) => <span className="typebadge">{cfTypeLabel(r.fieldType)}</span> },
    { k: 'section', h: 'Section', r: (r: CustomFieldRow) => {
      const s = CF_SECTIONS.find(x => x.toLowerCase() === (r.profileSection || '').toLowerCase()) || r.profileSection
      return <span style={{ textTransform: 'capitalize' }}>{s}</span>
    } },
    { k: 'isRequired', h: 'Mandatory', r: (r: CustomFieldRow) => <Sw on={!!r.isRequired} set={v => patchField(r.id, { isRequired: v })} /> },
    { k: 'requiredAtCreation', h: 'At Creation', r: (r: CustomFieldRow) => <Sw on={!!r.requiredAtCreation} set={v => patchField(r.id, { requiredAtCreation: v })} /> },
    { k: 'employeeCanEdit', h: 'Employee Can Edit', r: (r: CustomFieldRow) => <Sw on={!!r.employeeCanEdit} set={v => patchField(r.id, { employeeCanEdit: v })} /> },
    {
      k: 'x', h: '', align: 'right' as const, r: (r: CustomFieldRow) => (
        <div className="row g8 jr">
          <span style={{ cursor: 'pointer' }} onClick={() => { setEditRow(r); setOpen(true) }}><Icon name="edit" size={14} /></span>
        </div>
      ),
    },
  ]

  return <>
    <Card title="Custom Profile Fields" sub="Extra fields added to the employee profile" pad={false}
      actions={<Btn variant="primary" icon="plus" onClick={() => { setEditRow(null); setOpen(true) }}>Add Field</Btn>}>
      <Table cols={cols} rows={rows} />
    </Card>
    <Note>Mandatory = must be filled before the profile is complete. <b>At Creation</b> = HR must fill it on the Add Employee form. Built-in fields are configured in <b>Employee Configuration → Profile Fields</b>.</Note>
    <CustomFieldDrawer
      open={open}
      onClose={() => setOpen(false)}
      edit={editRow}
      onSaved={(f, isNew) => ctx.setCustomFields(isNew ? [...rows, f] : rows.map(r => r.id === f.id ? f : r))}
      onDeleted={id => ctx.setCustomFields(rows.filter(r => r.id !== id))}
    />
  </>
}
