'use client'

/**
 * Employee Settings → Operations → Document Requirements.
 *
 * HR defines WHICH documents a joiner uploads on the onboarding portal's
 * Documents step (settings section `document_requirements`, value
 * `{ slots: DocumentRequirement[] }` — loader in src/lib/document-requirements.ts).
 *
 *   • Mandatory  → the portal marks the document with a red * and blocks
 *                  "Save & Continue" / the final submit until it is uploaded;
 *   • Optional   → shown without *, can be skipped;
 *   • Applies to → every joiner, or experienced hires only (previous employment);
 *   • Active     → a built-in document can be switched off (kept, not deleted);
 *                  a document HR added can be removed with the trash icon.
 *
 * CONTROLLED like every settings section (LoginCredSettings / MapCompanySettings
 * in ./sections-settings.tsx): the page owns the state through
 * ctx.upd('document_requirements', …) and the shell's sticky "Save Changes"
 * PUTs the section via /api/employee-module/config. The onboarding portal, the
 * sections / submit validation, the upload API and the HR "X of Y required"
 * counts all read the saved list (effectiveDocumentSlots).
 */

import React from 'react'
import { Btn, Card, Ic, Icon, Input, Note, Seg, Select, Sw, Table, type Col } from './emp-ui'
import { type SectionCtx } from './sections-config'
import {
  DEFAULT_DOCUMENT_REQUIREMENTS,
  type DocumentRequirement,
  type DocumentRequirementsSection,
} from '@/lib/employee-module-defaults'
import { slugifyDocumentType } from '@/lib/document-requirements'

/** Categories of the upload API (VALID_CATEGORIES in /api/employees/[id]/documents). */
const DOCUMENT_CATEGORIES: Array<[string, string]> = [
  ['identification', 'Identification'],
  ['onboarding', 'Onboarding'],
  ['qualifications', 'Qualifications'],
  ['financial', 'Financial'],
  ['lifecycle', 'Lifecycle'],
  ['other', 'Other'],
]

/** The current slot list of the section state (default list until the config has loaded). */
export function documentRequirementsOf(sections: Record<string, unknown>): DocumentRequirement[] {
  const d = sections.document_requirements as DocumentRequirementsSection | undefined
  return Array.isArray(d?.slots) ? d.slots : DEFAULT_DOCUMENT_REQUIREMENTS.slots
}

/** First problem that must be fixed before the list can be saved (null = fine). */
export function documentRequirementsIssue(slots: DocumentRequirement[]): string | null {
  const seen = new Set<string>()
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i]
    const label = String(s?.label ?? '').trim()
    if (!label) return `Row ${i + 1}: enter a document name`
    const k = label.toLowerCase()
    if (seen.has(k)) return `"${label}" is listed twice — give each document a unique name`
    seen.add(k)
  }
  return null
}

/** Stable key for a document HR adds — `custom_<n>`, the first n not yet used in the list. */
export function nextCustomDocumentKey(slots: DocumentRequirement[]): string {
  const used = new Set(slots.map((s) => s.key))
  let n = slots.length + 1
  let key = `custom_${n}`
  while (used.has(key)) {
    n += 1
    key = `custom_${n}`
  }
  return key
}

export function DocumentRequirementsSettings({ ctx }: { ctx: SectionCtx }) {
  const slots = documentRequirementsOf(ctx.sections)
  const setSlots = (next: DocumentRequirement[]) => ctx.upd('document_requirements', { slots: next })
  const patch = (key: string, p: Partial<DocumentRequirement>) =>
    setSlots(slots.map((s) => (s.key === key ? { ...s, ...p } : s)))
  const remove = (key: string) => {
    const row = slots.find((s) => s.key === key)
    if (row && !window.confirm(`Remove "${row.label || 'document'}" from the document list?`)) return
    setSlots(slots.filter((s) => s.key !== key))
  }
  const addRow = () => {
    // Opaque, unique key (label stays editable; `type` follows the label).
    const key = nextCustomDocumentKey(slots)
    setSlots([
      ...slots,
      { key, label: '', category: 'identification', type: '', mandatory: true, active: true, appliesTo: 'all', builtin: false },
    ])
  }

  // Live hint — counts follow the list as HR edits it (unsaved changes included).
  const active = slots.filter((s) => s.active !== false)
  const mandatoryCount = active.filter((s) => s.mandatory && s.appliesTo !== 'experienced').length
  const experiencedCount = active.filter((s) => s.mandatory && s.appliesTo === 'experienced').length
  const optionalCount = active.filter((s) => !s.mandatory).length
  const inactiveCount = slots.length - active.length
  const issue = documentRequirementsIssue(slots)
  const dim = (s: DocumentRequirement, node: React.ReactNode) => (
    <div style={{ opacity: s.active !== false ? 1 : 0.55 }}>{node}</div>
  )

  const cols: Col[] = [
    {
      k: 'label', h: 'Document',
      r: (s: DocumentRequirement) => dim(s, s.builtin
        ? <div className="row g8"><b>{s.label}</b><span className="typebadge">Built-in</span></div>
        : (
          <div>
            <Input
              value={s.label}
              autoFocus={!s.label}
              maxLength={60}
              placeholder="Document name, e.g. Driving Licence"
              aria-label="Document name"
              style={{ maxWidth: 280 }}
              onChange={(e) => patch(s.key, { label: e.target.value, type: slugifyDocumentType(e.target.value) })}
            />
            {!String(s.label || '').trim() && <span className="hint" style={{ color: 'var(--red)' }}>Enter a document name</span>}
          </div>
        )),
    },
    {
      k: 'category', h: 'Category',
      r: (s: DocumentRequirement) => dim(s, (
        <div style={{ maxWidth: 170 }}>
          <Select options={DOCUMENT_CATEGORIES} value={s.category} aria-label="Category" onChange={(e) => patch(s.key, { category: e.target.value })} />
        </div>
      )),
    },
    {
      k: 'appliesTo', h: 'Applies to',
      r: (s: DocumentRequirement) => dim(s, (
        <Seg
          value={s.appliesTo}
          set={(v) => patch(s.key, { appliesTo: v === 'experienced' ? 'experienced' : 'all' })}
          options={[['all', 'All employees'], ['experienced', 'Experienced hires']]}
        />
      )),
    },
    {
      k: 'mandatory', h: 'Mandatory',
      r: (s: DocumentRequirement) => (
        <div className="row g8">
          <Sw on={!!s.mandatory} set={(v) => patch(s.key, { mandatory: v })} />
          <span className={`badge ${s.mandatory ? 'b-green' : 'b-gray'}`}>{s.mandatory ? 'Mandatory *' : 'Optional'}</span>
        </div>
      ),
    },
    {
      k: 'active', h: 'Active',
      r: (s: DocumentRequirement) => <Sw on={s.active !== false} set={(v) => patch(s.key, { active: v })} />,
    },
    {
      k: 'x', h: '', align: 'right',
      r: (s: DocumentRequirement) => (s.builtin
        ? <span title="Built-in documents can be deactivated, not removed" style={{ color: 'var(--mu2)', display: 'inline-flex' }}><Ic name="lock" size={14} /></span>
        : (
          <span
            role="button"
            aria-label={`Remove ${s.label || 'document'}`}
            title="Remove document"
            style={{ cursor: 'pointer', color: 'var(--red)', display: 'inline-flex' }}
            onClick={() => remove(s.key)}
          >
            <Icon name="trash" size={14} />
          </span>
        )),
    },
  ]

  return (
    <>
      <Card
        title="Document Requirements"
        sub="Define the documents employees upload during onboarding. Mandatory documents show a * and block submission; optional ones can be skipped."
        actions={<Btn variant="primary" icon="plus" onClick={addRow}>Add Document</Btn>}
        pad={false}
      >
        <Table cols={cols} rows={slots} />
        <div className="card-b" style={{ borderTop: '1px solid var(--bd2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span className="muted xs" aria-live="polite">
            Employees will see <b>{mandatoryCount}</b> mandatory and <b>{optionalCount}</b> optional document{optionalCount === 1 ? '' : 's'}
            {experiencedCount ? <> · <b>{experiencedCount}</b> mandatory only for experienced hires</> : null}
            {inactiveCount ? <> · {inactiveCount} switched off</> : null}.
          </span>
          <span className="legend">
            <span><i style={{ background: 'var(--red)' }} />Mandatory — blocks submission</span>
            <span><i style={{ background: '#cfd9d5' }} />Optional — can be skipped</span>
          </span>
        </div>
      </Card>
      {issue && <Note tone="a" icon="alert">{issue}. Fix it before saving — the portal only shows documents with a name.</Note>}
      <Note>
        <b>Add Document</b> creates a custom row (name, category, who it applies to, mandatory / optional). The upload type follows the name
        (e.g. “Driving Licence” → <span className="typebadge">driving_licence</span>), so renaming a document that employees already uploaded
        changes which uploads count for it. Built-in documents (PAN, Aadhaar, education, Voter ID…) can be switched off but not removed.
        Changes apply to the onboarding portal as soon as you click <b>Save Changes</b>.
      </Note>
    </>
  )
}
