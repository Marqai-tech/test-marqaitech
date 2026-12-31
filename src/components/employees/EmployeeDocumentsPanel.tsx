'use client';

/**
 * Employee Documents panel — the document upload list OUTSIDE the onboarding
 * wizard: My Profile → Documents (the employee uploads their own documents) and
 * Employees → [employee] → Documents (HR uploads on behalf of the employee and
 * verifies uploads).
 *
 * QA issue: "When I add a document type in Employee Settings (Document
 * Requirements), that type must show to the employee when he is uploading
 * documents." Both pages used to list only the built-in required slots, so a
 * document HR added never reached the employee here.
 *
 * The list is driven by the tenant's Document Requirements (Settings > Employee
 * Settings > Document Requirements — `configured`, null → built-in list), the
 * SAME list the wizard's Documents step renders (effectiveDocumentSlots):
 *   • every ACTIVE slot is shown with its label — mandatory ones (for this
 *     employee) carry the red *, the others an "Optional" chip. A custom row HR
 *     added appears with the next load; a slot HR switched off disappears.
 *   • an upload satisfies its slot by the validator's rule (documentFillsSlot /
 *     missingDocumentSlots), so the "X of Y required" count moves with it.
 *   • "Add document" offers exactly the configured types (slotTypeOptions): the
 *     identity-document slot as Aadhaar / PAN / Passport, Voter ID and every
 *     custom type as its own option.
 *   • View / Replace / Remove go through the documents API (version history
 *     kept, removal archives); HR additionally verifies, asks for a re-upload
 *     or requests a missing document.
 */

import { useMemo, useRef, useState } from 'react';
import { Badge, Btn, Icon, toast, getAuthHeaders, apiUrl } from '@/components/emp-ui';
import {
  documentFillsSlot,
  documentSlotIsDemanded,
  documentSlotTag,
  effectiveDocumentSlots,
  hrVerificationStatus,
  missingDocumentSlots,
  IDENTITY_DOCUMENT_TYPES,
  type DocumentRequirement,
  type DocumentRowLike,
  type DocumentSlot,
  type RequiredSlotsOptions,
} from '@/lib/onboarding-validation';
import { slotTypeOptions } from '@/lib/document-requirements';

/** A document row as returned by /api/my-profile (hasFile summary) or /api/employees/[id] (full row). */
export type EmployeeDocumentRow = DocumentRowLike & {
  id?: string;
  name?: string;
  createdAt?: string;
  uploadedAt?: string;
  currentVersion?: number | null;
  versionNumber?: number | null;
  versions?: Array<{ versionNumber: number; status?: string }>;
  description?: string | null;
  fileUrl?: string | null;
};

export interface EmployeeDocumentsPanelProps {
  employeeId: string;
  /** The employee's document rows (any non-archived status; HR-requested placeholders included). */
  documents: EmployeeDocumentRow[];
  /** Document Requirements — the HR-configured slot list (Settings); null / undefined → built-in list. */
  configured: DocumentRequirement[] | null | undefined;
  experienced: boolean;
  salaryAccountNotCreated: boolean;
  /**
   * HR: upload on behalf of the employee, Verify / Ask re-upload / Request upload.
   * The documents API re-checks the role server-side.
   */
  canManage?: boolean;
  /** Reloads the parent's employee payload after an upload / removal / verification. */
  onChanged?: () => void | Promise<void>;
}

/** Document Requirements — "X of Y required" for the page headers (same rule as the panel rows). */
export function documentProgress(
  documents: DocumentRowLike[] | undefined,
  configured: DocumentRequirement[] | null | undefined,
  opts: RequiredSlotsOptions,
): { slots: DocumentSlot[]; required: number; uploaded: number; missing: DocumentSlot[] } {
  const slots = effectiveDocumentSlots(configured);
  const required = slots.filter((s) => documentSlotIsDemanded(s, opts));
  const missing = missingDocumentSlots(documents, { ...opts, configured });
  return { slots, required: required.length, uploaded: required.length - missing.length, missing };
}

/** Opens one uploaded document in a new tab through the signed-link endpoint (no auth header needed there). */
export function openEmployeeDocument(employeeId: string, d: { id?: string; name?: string; fileUrl?: string | null }): void {
  const url = String(d?.fileUrl || '');
  if (!d?.id && !url) { toast('This document has no file attached', 'red'); return; }
  const w = window.open('', '_blank');
  if (!w) { toast('Your browser blocked the preview — allow pop-ups for this site', 'red'); return; }
  w.opener = null;
  (async () => {
    try {
      if (d.id) {
        const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents/${encodeURIComponent(d.id)}/file/link`), {
          headers: getAuthHeaders(), cache: 'no-store',
        });
        if (res.ok) {
          const j = await res.json();
          if (j?.url) { w.location.href = apiUrl(String(j.url)); return; }
        }
      }
      if (url.startsWith('data:')) {
        const blob = dataUrlToBlob(url);
        if (blob) { w.location.href = URL.createObjectURL(blob); return; }
      } else if (url) {
        w.location.href = url;
        return;
      }
      w.close();
      toast('Could not open the file', 'red');
    } catch {
      w.close();
      toast('Could not open the file', 'red');
    }
  })();
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(dataUrl);
  if (!match) return null;
  try {
    if (match[2]) {
      const bytes = atob(match[3]);
      const buf = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) buf[i] = bytes.charCodeAt(i);
      return new Blob([buf], { type: match[1] || 'application/octet-stream' });
    }
    return new Blob([decodeURIComponent(match[3])], { type: match[1] || 'text/plain' });
  } catch {
    return null;
  }
}

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/** Same limits as the wizard's Documents step: PDF / JPG / PNG up to 5MB (extension AND MIME type). */
function fileProblem(file: File): string | null {
  if (file.size > MAX_UPLOAD_BYTES) return 'File too large — maximum 5MB';
  const extOk = /\.(pdf|jpe?g|png)$/i.test(file.name || '');
  const mimeOk = !file.type || /^(image\/(png|jpe?g)|application\/pdf)$/i.test(file.type);
  return extOk && mimeOk ? null : 'Only PDF, JPG or PNG files are accepted';
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function fmtDate(d: unknown): string {
  if (!d) return '';
  const dt = new Date(String(d));
  return isNaN(dt.getTime()) ? String(d) : dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

const identityLabel = (type: string | null | undefined): string | null =>
  IDENTITY_DOCUMENT_TYPES.find((c) => c.value === String(type || '').toLowerCase())?.label || null;

const toneOf = (status: string | null | undefined): 'green' | 'red' | 'blue' | 'amber' | 'gray' => {
  const v = hrVerificationStatus(status);
  return v === 'verified' ? 'green' : v === 'needs_correction' ? 'red' : 'blue';
};

export function EmployeeDocumentsPanel({
  employeeId, documents, configured, experienced, salaryAccountNotCreated, canManage = false, onChanged,
}: EmployeeDocumentsPanelProps) {
  const demandedOpts = useMemo<RequiredSlotsOptions>(() => ({ experienced, salaryAccountNotCreated }), [experienced, salaryAccountNotCreated]);
  // Document Requirements — every active slot HR configured (built-in list when
  // the tenant never saved the section); the mandatory ones still without a
  // file come from the shared validator so the panel agrees with the wizard.
  const slots = useMemo(() => effectiveDocumentSlots(configured), [configured]);
  const missing = useMemo(() => missingDocumentSlots(documents, { ...demandedOpts, configured }), [documents, demandedOpts, configured]);
  const typeOptions = useMemo(() => slotTypeOptions(configured), [configured]);
  const rowsFor = (slot: DocumentSlot): EmployeeDocumentRow[] => documents.filter((d) => documentFillsSlot(d, slot));
  const filedIds = new Set<string>();
  for (const s of slots) for (const d of rowsFor(s)) if (d.id) filedIds.add(d.id);

  const [uploading, setUploading] = useState<string | null>(null);
  // HRMS_BUG_294 — chosen type of the identity-document slot (Aadhaar / PAN / Passport).
  const [identityType, setIdentityType] = useState<string>(IDENTITY_DOCUMENT_TYPES[0]?.value || 'aadhaar');
  const [addType, setAddType] = useState<string>('');
  // Replace on a specific row re-uploads THAT row's type (identity rows keep their chosen type).
  const replaceRef = useRef<{ id: string; category: string; type: string; label: string } | null>(null);
  const [addBusy, setAddBusy] = useState(false);

  const addOption = typeOptions.find((o) => o.value === addType) || typeOptions[0] || null;

  const refresh = async () => { try { await onChanged?.(); } catch { /* the parent surfaces its own load errors */ } };

  const upload = async (file: File, target: { category: string; type: string; label: string }, busyKey?: string) => {
    const problem = fileProblem(file);
    if (problem) { toast(problem, 'red'); return; }
    const key = busyKey || `${target.category}/${target.type}`;
    setUploading(key);
    try {
      const fileUrl = await fileToDataUrl(file);
      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents`), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ name: file.name, fileUrl, category: target.category, type: target.type }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast(json.error || 'Failed to upload', 'red'); return; }
      toast(`${target.label} uploaded`);
      await refresh();
    } catch {
      toast('Upload failed', 'red');
    } finally {
      setUploading(null);
    }
  };

  const remove = async (d: EmployeeDocumentRow, label: string) => {
    if (!d.id) return;
    if (!window.confirm(`Remove "${label}"? The earlier versions stay on record.`)) return;
    try {
      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents?docId=${encodeURIComponent(d.id)}`), {
        method: 'DELETE', headers: getAuthHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast(json.error || 'Failed to remove the document', 'red'); return; }
      toast('Document removed');
      await refresh();
    } catch {
      toast('Network error', 'red');
    }
  };

  const setVerification = async (docId: string, action: 'verify' | 'needs_correction') => {
    const remarks = action === 'needs_correction' ? window.prompt('What should the employee re-upload?', '') : '';
    if (action === 'needs_correction' && remarks === null) return;
    try {
      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents?docId=${encodeURIComponent(docId)}`), {
        method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ action, remarks: remarks || undefined }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast(json.error || 'Could not update the document', 'red'); return; }
      toast(action === 'verify' ? 'Document marked as verified' : 'Document sent back for re-upload');
      await refresh();
    } catch {
      toast('Network error', 'red');
    }
  };

  /** HR asks the employee for a document that is not uploaded yet (documents API `action: 'request'`). */
  const requestUpload = async (slot: DocumentSlot) => {
    try {
      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents`), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'request', category: slot.category, type: slot.type, name: slot.label, description: slot.note || undefined }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast(json.error || 'Could not request the document', 'red'); return; }
      toast(`Upload of "${slot.label}" requested from the employee`);
      await refresh();
    } catch {
      toast('Network error', 'red');
    }
  };

  const requestedByHr = documents.filter((d) => d.status === 'requested');
  const otherDocs = documents.filter((d) => d.status !== 'requested' && d.status !== 'archived' && !(d.id && filedIds.has(d.id)));
  const demandedCount = slots.filter((s) => documentSlotIsDemanded(s, demandedOpts)).length;
  const uploadedDemanded = demandedCount - missing.length;
  const fileHint = 'PDF / JPG / PNG · max 5MB';

  const renderRow = (d: EmployeeDocumentRow, slot: DocumentSlot) => {
    const version = d.currentVersion ?? d.versions?.[0]?.versionNumber ?? d.versionNumber ?? 1;
    const v = hrVerificationStatus(d.status);
    const isIdentity = !!slot.identityChoice;
    const rowType = String(d.type || slot.type);
    const label = isIdentity && identityLabel(rowType) ? identityLabel(rowType) || slot.label : String(d.name || slot.label);
    const replaceKey = d.id ? `doc:${d.id}` : undefined;
    const replacing = !!replaceKey && uploading === replaceKey;
    return (
      <div key={d.id || `${slot.key}-${d.name}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 6, padding: '6px 10px', background: '#fbfdfc', border: '1px solid var(--bd2)', borderRadius: 8 }}>
        <div style={{ minWidth: 0 }}>
          <div className="row g8" style={{ flexWrap: 'wrap', fontSize: 12, alignItems: 'center' }}>
            <Icon name="file" size={14} />
            <b style={{ fontSize: 12.5, overflowWrap: 'anywhere' }}>{d.name || label}</b>
            <Badge tone="blue">v{version}</Badge>
            <Badge tone={toneOf(d.status)}>{v === 'verified' ? 'Verified by HR' : v === 'needs_correction' ? 'HR asked for a re-upload' : 'Submitted'}</Badge>
            {d.hasFile === false && !d.fileUrl ? <Badge tone="amber">No file attached</Badge> : null}
          </div>
          <div className="muted xs" style={{ marginTop: 2 }}>
            Uploaded {fmtDate(d.uploadedAt || d.createdAt)}
            {isIdentity && identityLabel(rowType) ? ` · ${identityLabel(rowType)}` : ''}
            {d.description && v === 'needs_correction' ? ` · ${d.description}` : ''}
          </div>
          {/* BUG_468 — the version history stays visible: every replace is a new version row. */}
          {Array.isArray(d.versions) && d.versions.length > 1 ? (
            <div className="muted xs" style={{ marginTop: 2 }}>
              versions: {d.versions.map((x) => `v${x.versionNumber}${x.status === 'superseded' ? ' (superseded)' : x.status === 'needs_correction' ? ' (needs re-upload)' : ''}`).join(', ')}
            </div>
          ) : null}
        </div>
        <div className="row g8" style={{ flex: 'none', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <Btn small variant="ghost" icon="eye" onClick={() => openEmployeeDocument(employeeId, d)}>View</Btn>
          <label
            className="btn btn-ghost btn-sm"
            htmlFor={`emp-doc-${employeeId}-${slot.key}`}
            style={{ cursor: replacing ? 'wait' : 'pointer', opacity: replacing ? 0.6 : 1, pointerEvents: replacing ? 'none' : undefined }}
            onClick={() => { replaceRef.current = { id: String(d.id), category: String(d.category || slot.category), type: rowType, label }; }}
          >
            <Icon name="upload" size={13} /> {replacing ? 'Uploading…' : 'Replace'}
          </label>
          <Btn small variant="ghost" icon="trash" style={{ color: 'var(--red)' }} onClick={() => remove(d, String(d.name || label))}>Remove</Btn>
          {canManage && v !== 'verified' ? <Btn small icon="check" onClick={() => setVerification(String(d.id), 'verify')}>Verify</Btn> : null}
          {canManage && v !== 'needs_correction' ? <Btn small variant="ghost" icon="alert" onClick={() => setVerification(String(d.id), 'needs_correction')}>Ask re-upload</Btn> : null}
        </div>
      </div>
    );
  };

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div className="info-b">
        <Icon name="info" size={15} />
        <div>
          Documents HR requires are marked <span style={{ color: 'var(--red)', fontWeight: 700 }}>*</span> and must be uploaded{canManage ? ' by the employee or on their behalf' : ''};
          the other documents are optional. The list follows Settings → Employee Settings → Document Requirements.
        </div>
      </div>
      {missing.length > 0 ? (
        <div className="warn">
          <Icon name="alert" size={15} />
          <div><b>Mandatory documents still to upload:</b> {missing.map((m) => m.label).join(', ')}</div>
        </div>
      ) : null}
      {slots.length === 0 ? (
        <div className="info-b"><Icon name="file" size={15} /><div>No documents are required for this profile — nothing to upload here.</div></div>
      ) : (
        <div style={{ display: 'grid', gap: 8 }} role="list" aria-label="Documents">
          {slots.map((slot) => {
            const rows = rowsFor(slot);
            const tag = documentSlotTag(slot, demandedOpts);
            const inputId = `emp-doc-${employeeId}-${slot.key}`;
            const isIdentity = !!slot.identityChoice;
            const uploadType = isIdentity ? identityType : slot.type;
            const uploadKey = `${slot.category}/${uploadType}`;
            const isUploading = uploading === uploadKey;
            const hasFile = rows.some((d) => !!d.fileUrl || d.hasFile === true);
            const requested = !hasFile && requestedByHr.some((d) => String(d.category || '') === slot.category && (String(d.type || '') === slot.type || (isIdentity && (slot.identityChoice || []).some((c) => c.value === String(d.type || '')))));
            const needsCorrection = rows.some((d) => hrVerificationStatus(d.status) === 'needs_correction');
            const verified = hasFile && rows.every((d) => hrVerificationStatus(d.status) === 'verified');
            const target = { category: slot.category, type: uploadType, label: isIdentity ? (identityLabel(uploadType) || slot.label) : slot.label };
            return (
              <div key={slot.key} role="listitem" style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                  <div style={{ minWidth: 0 }}>
                    <b style={{ fontSize: 13 }}>
                      {slot.label}
                      {tag.mandatory ? <span style={{ color: 'var(--red)', fontWeight: 800 }} aria-label="Mandatory"> *</span> : null}
                    </b>
                    <span style={{ marginLeft: 6 }}><Badge tone={tag.mandatory ? 'amber' : 'gray'}>{tag.text}</Badge></span>
                    {slot.note ? <div className="muted xs">{slot.note}</div> : null}
                  </div>
                  {!hasFile ? (
                    <Badge tone={tag.mandatory ? 'red' : 'gray'}>{requested ? 'Upload requested by HR' : tag.mandatory ? 'Not uploaded' : 'Not uploaded — optional'}</Badge>
                  ) : needsCorrection ? <Badge tone="red">HR asked for a re-upload</Badge>
                    : verified ? <Badge tone="green">Verified</Badge>
                    : <Badge tone="blue">Submitted</Badge>}
                </div>
                {rows.map((d) => renderRow(d, slot))}
                {/* One hidden picker per slot: "Upload" while the slot is empty, "Replace" on a specific
                    row (replaceRef → that row's type, so the documents API adds a version to it). */}
                <input
                  id={inputId}
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = (e.target as HTMLInputElement).files?.[0];
                    const replaceTarget = replaceRef.current;
                    replaceRef.current = null;
                    if (f) void upload(f, replaceTarget || target, replaceTarget?.id ? `doc:${replaceTarget.id}` : undefined);
                    (e.target as HTMLInputElement).value = '';
                  }}
                />
                {!hasFile ? (
                  <div className="row g8" style={{ marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    {isIdentity ? (
                      <span className="sel" style={{ width: 160 }}>
                        <select className="inp" style={{ height: 30, fontSize: 12 }} aria-label={`Identity document type for ${slot.label}`} value={identityType} onChange={(e) => setIdentityType(e.target.value)}>
                          {IDENTITY_DOCUMENT_TYPES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                        </select>
                        <Icon name="down" size={14} />
                      </span>
                    ) : null}
                    <label className="btn btn-primary btn-sm" htmlFor={inputId} style={{ cursor: isUploading ? 'wait' : 'pointer', opacity: isUploading ? 0.6 : 1, pointerEvents: isUploading ? 'none' : undefined }}>
                      <Icon name="upload" size={13} /> {isUploading ? 'Uploading…' : 'Upload'}
                    </label>
                    <span className="muted xs">{fileHint}</span>
                    {canManage && !requested ? <Btn small variant="ghost" icon="send" onClick={() => requestUpload(slot)}>Request upload</Btn> : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* Add document — Document Requirements: exactly the configured types (custom HR-added ones included). */}
      {typeOptions.length > 0 ? (
        <div style={{ border: '1px dashed var(--bd)', borderRadius: 10, padding: '10px 12px', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="dcat" style={{ margin: 0 }}>Add document</span>
          <span className="sel" style={{ width: 220 }}>
            <select
              className="inp"
              style={{ height: 30, fontSize: 12 }}
              aria-label="Document type"
              value={addOption?.value || ''}
              onChange={(e) => setAddType(e.target.value)}
            >
              {typeOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <Icon name="down" size={14} />
          </span>
          <input
            id={`emp-doc-add-${employeeId}`}
            type="file"
            accept=".pdf,.jpg,.jpeg,.png"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = (e.target as HTMLInputElement).files?.[0];
              (e.target as HTMLInputElement).value = '';
              if (!f || !addOption) return;
              setAddBusy(true);
              void upload(f, { category: addOption.category, type: addOption.type, label: addOption.label })
                .finally(() => setAddBusy(false));
            }}
          />
          <label className="btn btn-sm" htmlFor={`emp-doc-add-${employeeId}`} style={{ cursor: addBusy ? 'wait' : 'pointer', opacity: addBusy ? 0.6 : 1, pointerEvents: addBusy ? 'none' : undefined }}>
            <Icon name="upload" size={13} /> {addBusy ? 'Uploading…' : 'Choose file & upload'}
          </label>
          <span className="muted xs">{fileHint}{addOption ? ` · filed as ${addOption.label}` : ''}</span>
        </div>
      ) : null}

      {requestedByHr.length > 0 ? (
        <div style={{ marginTop: 4 }}>
          <div className="dcat">Requested by HR</div>
          <div style={{ display: 'grid', gap: 8 }}>
            {requestedByHr.map((d) => (
              <div key={d.id || d.name} style={{ border: '1px solid #f3e8c8', background: '#fdf7e7', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <div style={{ minWidth: 0 }}>
                  <b style={{ fontSize: 13 }}>{d.name}</b>
                  {d.description ? <div className="muted xs">{d.description}</div> : null}
                </div>
                <div className="row g8" style={{ flexWrap: 'wrap' }}>
                  <Badge tone="amber">Upload requested</Badge>
                  <input
                    id={`emp-doc-req-${d.id}`}
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = (e.target as HTMLInputElement).files?.[0];
                      (e.target as HTMLInputElement).value = '';
                      if (f) void upload(f, { category: String(d.category || 'other'), type: String(d.type || 'other'), label: String(d.name || 'document') });
                    }}
                  />
                  <label className="btn btn-primary btn-sm" htmlFor={`emp-doc-req-${d.id}`} style={{ cursor: 'pointer' }}>
                    <Icon name="upload" size={13} /> Upload
                  </label>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {otherDocs.length > 0 ? (
        <div style={{ marginTop: 4 }}>
          <div className="dcat">Other uploaded documents</div>
          <div style={{ display: 'grid', gap: 8 }}>
            {otherDocs.map((d) => (
              <div key={d.id || d.name} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <div style={{ minWidth: 0 }}>
                  <b style={{ fontSize: 13 }}>{identityLabel(d.type) ? `Identity document — ${identityLabel(d.type)}` : String(d.type || '').replace(/_/g, ' ')}</b>
                  <div className="muted xs">{d.name} · {fmtDate(d.uploadedAt || d.createdAt)}{d.description ? ` · ${d.description}` : ''}</div>
                </div>
                <div className="row g8" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <Badge tone={toneOf(d.status)}>{hrVerificationStatus(d.status) === 'verified' ? 'Verified by HR' : hrVerificationStatus(d.status) === 'needs_correction' ? 'HR asked for a re-upload' : 'Submitted'}</Badge>
                  <Btn small variant="ghost" icon="eye" onClick={() => openEmployeeDocument(employeeId, d)}>View</Btn>
                  <Btn small variant="ghost" icon="trash" style={{ color: 'var(--red)' }} onClick={() => remove(d, String(d.name || d.type || 'document'))}>Remove</Btn>
                  {canManage ? (
                    <>
                      <Btn small icon="check" onClick={() => setVerification(String(d.id), 'verify')}>Verify</Btn>
                      <Btn small variant="ghost" icon="alert" onClick={() => setVerification(String(d.id), 'needs_correction')}>Ask re-upload</Btn>
                    </>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="muted xs" aria-live="polite">
        {demandedCount > 0
          ? `${uploadedDemanded} of ${demandedCount} required document${demandedCount !== 1 ? 's' : ''} uploaded · ${slots.length - demandedCount} optional document${slots.length - demandedCount !== 1 ? 's' : ''} listed`
          : `No mandatory documents · ${slots.length} optional document${slots.length !== 1 ? 's' : ''} listed`}
      </div>
    </div>
  );
}
