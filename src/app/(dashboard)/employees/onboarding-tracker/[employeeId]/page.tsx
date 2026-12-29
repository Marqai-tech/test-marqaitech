'use client';
/**
 * HR Onboarding Tracker — joiner detail page.
 *
 * BUG_416/469 — a joiner opens on a FULL page (not the old inline panel or the
 * narrow right-hand drawer that cut content off) with an explicit "Back to
 * list". Everything HR needs for one joiner lives here:
 *   • Profile Sections with per-section View Details / Verify / Needs Correction
 *   • Approve & Activate (gated on verified sections — BUG_422)
 *   • Documents with per-document actions + the full version history (BUG_471/423)
 *   • Employee Summary, Lifecycle Timeline (BUG_473), Remarks & Change History
 *     (BUG_421) and the Activation Approval Chain (BUG_474)
 */
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import type { ReactNode, ChangeEvent } from 'react';
import {
  Icon, Avatar, Badge, Btn, Card, Field, Textarea, Tabs, Timeline, Modal, toast,
  getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
// BUG_427/470 — single source of truth for readable wizard field labels
// (shared with the wizard and the sections API — pure functions, client-safe).
import { fieldLabelFor } from '@/lib/onboarding-validation';
import '../../emp-styles.css';
import {
  type Joiner,
  type LifecycleStatus,
  type SectionStatus,
  type SectionRow,
  type ApprovalRow,
  type LifecycleHistoryRow,
  type VerificationRow,
  type AuditRow,
  type EmployeeSummary,
  type PendingActivationRow,
  type SectionVerificationResponse,
  type ActivationResponse,
  type DocumentRow,
  type DocumentVersionsResponse,
  LIFECYCLE_LABELS,
  LIFECYCLE_TONES,
  SECTION_LABELS,
  SECTION_TONES,
  EMPLOYEE_SECTIONS,
  HR_SECTIONS,
  OPTIONAL_SECTIONS,
  stageToLifecycle,
  fmtDate,
  fmtDateTime,
  getActorName,
} from '../_meta';

// ─── Activation approval status meta ──────────────────────────────────────
const APPROVAL_TONES: Record<string, string> = {
  pending: 'amber',
  approved: 'green',
  rejected: 'red',
  send_back: 'red',
  skipped: 'gray',
  auto_approved: 'green',
};

const APPROVAL_LABELS: Record<string, string> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  send_back: 'Sent Back',
  skipped: 'Skipped',
  auto_approved: 'Auto-approved',
};

const APPROVER_TYPE_LABELS: Record<string, string> = {
  reporting_manager: 'Reporting Manager',
  hr_admin: 'HR Admin',
  hr_head: 'HR Head',
  tenant_admin: 'Tenant Admin',
  ceo: 'CEO',
  specific_user: 'Specific User',
};

/** Pretty-print an approver type key. */
function prettyApproverType(t: string): string {
  return APPROVER_TYPE_LABELS[t] || t || 'Approver';
}

/** Readable action verb for a section / document verification row. */
function verificationVerb(action: string): string {
  switch (action) {
    case 'verify':
    case 'verify_all':
    case 'document_verify':
      return 'Verified';
    case 'needs_correction':
    case 'send_back':
    case 'return_all':
    case 'document_needs_correction':
      return 'Sent back for correction';
    case 'resubmit':
      return 'Resubmitted';
    default:
      return action.replace(/_/g, ' ');
  }
}

// ─── Section data → readable fields (BUG_427 / BUG_470 / BUG_304) ──────────

type Entry = [string, unknown];

/**
 * BUG_304 — labels the shared FIELD_LABELS table (onboarding-validation.ts)
 * does not cover yet. Rendered through localFieldLabel() so no raw camelCase
 * key ("permTaluka", "lastCTC" → "Last C T C") ever reaches the screen.
 */
const LOCAL_FIELD_LABELS: Record<string, string> = {
  permTaluka: 'Taluka', permDistrict: 'District',
  currTaluka: 'Taluka', currDistrict: 'District',
  lastCTC: 'Last CTC',
  notes: 'Notes',
  relieving: 'Relieving Letter',
  achievements: 'Achievements',
  photoName: 'Photo file name',
};

function localFieldLabel(k: string): string {
  return LOCAL_FIELD_LABELS[k] || fieldLabelFor(k);
}

/**
 * BUG_304 — echo / working keys that carry no information of their own:
 * the re-typed account-number confirmation and the in-memory photo preview
 * (a base64 blob — the uploaded file itself lives in the Documents section).
 * They are never printed, so the Bank / Personal sections cannot end with a
 * duplicated account number or a wall of base64 text.
 */
const SKIP_FIELD_KEYS = new Set(['confirmAccountNumber', 'photoPreview']);

/** HRMS_BUG_559 — the one wording for an empty section / empty list / missing entry. */
const NOT_PROVIDED = <span className="muted xs">Not provided</span>;

/** True when a value carries nothing worth printing (BUG_427 — blanks omitted). */
function isBlank(v: unknown): boolean {
  if (v == null) return true;
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' || t === '—';
  }
  if (Array.isArray(v)) return v.every(isBlank);
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).every(isBlank);
  return false;
}

/** Keys holding phone numbers — formatted 98765 43210 / +91 98765 43210. */
const PHONE_KEY = /(phone|mobile|contactno|whatsapp)/i;

function fmtPhone(raw: string): string {
  const s = raw.trim();
  if (!/^\+?[\d\s()\-]+$/.test(s)) return s;
  const digits = s.replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  if (local.length === 10 && /^[6-9]/.test(local)) return `${local.slice(0, 5)} ${local.slice(5)}`;
  if (local.length === 11 && local.startsWith('0')) return `${local.slice(0, 5)} ${local.slice(5)}`;
  return s;
}

/** ISO date values (dob, joinDate…) read as dd Mon yyyy instead of raw ISO. */
const DATE_KEY = /(^dob$|dateofbirth|Date$|ValidUntil$|Until$|Expiry$|^dob)/i;

function fmtIsoDate(v: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (!m) return null;
  // Parse Y/M/D locally — `new Date(iso)` is UTC and shifts a day in
  // negative-offset timezones.
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(dt.getTime())) return null;
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Human value for one field: Yes/No for booleans, formatted dates and phones,
 *  lists joined with commas. */
function displayValue(key: string, v: unknown): ReactNode {
  if (Array.isArray(v)) {
    return v
      .filter((x) => !isBlank(x))
      .map((x) => {
        if (x && typeof x === 'object') return JSON.stringify(x);
        const s = displayValue(key, x);
        return typeof s === 'string' ? s : String(x);
      })
      .join(', ');
  }
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v !== 'string') return String(v);
  if (DATE_KEY.test(key)) {
    const d = fmtIsoDate(v);
    if (d) return d;
  }
  if (PHONE_KEY.test(key)) return fmtPhone(v);
  return v;
}

/** Long free text (addresses, reasons) gets the full row. */
const WIDE_KEY = /(address|reason|details|notes|achievements|description|illness|workPermit|subject)/i;

function isWide(key: string, v: unknown): boolean {
  if (WIDE_KEY.test(key)) return true;
  return typeof v === 'string' && v.length > 60;
}

/** Label inside a Permanent / Current address group — qualifier stripped. */
function groupedAddressLabel(k: string): string {
  return localFieldLabel(k).replace(/^(Permanent|Present|Current)\s+/i, '');
}

const PERM_PREFIX = /^perm[A-Z]/;
const CURR_PREFIX = /^curr[A-Z]/;

function FieldCell({ label, value, wide }: { label: string; value: ReactNode; wide: boolean }) {
  return (
    <div style={{ minWidth: 0, ...(wide ? { gridColumn: '1 / -1' } : {}) }}>
      <div className="muted xs strong" style={{ marginBottom: 2 }}>{label}</div>
      <div className="ot-fv">{value}</div>
    </div>
  );
}

/** Responsive label-over-value grid — no fixed label column, nothing cut off. */
function FieldGrid({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))',
        gap: '10px 16px',
        alignItems: 'start',
      }}
    >
      {children}
    </div>
  );
}

/** Sub-heading + grid (Permanent address, Current address, Contact 1…). */
function FieldGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className="muted xs strong" style={{ marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.3 }}>{title}</div>
      {children}
    </div>
  );
}

/** Label override for nested list rows (contacts / dependents / employers…). */
const LIST_ROW_LABELS: Record<string, string> = {
  name: 'Name',
  relationship: 'Relationship',
  relation: 'Relation',
  phone: 'Phone Number',
  altPhone: 'Alternate Phone',
  gender: 'Gender',
  occupation: 'Occupation',
  dob: 'Date of Birth',
  illness: 'Illness (if any)',
  company: 'Company',
  industry: 'Industry',
  designation: 'Designation',
  joinDate: 'Joining Date',
  resignDate: 'Resignation Date',
  isCurrent: 'Currently working here',
  reason: 'Reason for Leaving',
  lastCTC: 'Last CTC',
  notes: 'Notes',
  relieving: 'Relieving Letter',
  achievements: 'Achievements',
  degree: 'Degree',
  institute: 'Institute / University',
  university: 'University',
  subject: 'Specialization',
  passMonth: 'Passing Month',
  passYear: 'Passing Year',
  percentage: 'Score (% / CGPA)',
  division: 'Division',
};

function listRowLabel(k: string): string {
  return LIST_ROW_LABELS[k] || localFieldLabel(k);
}

/** Singular heading for a list key (contacts → "Contact", dependents → "Dependent"). */
const LIST_SINGULAR: Record<string, string> = {
  contacts: 'Contact',
  dependents: 'Dependent',
  employers: 'Employer',
  education: 'Qualification',
  educationEntries: 'Qualification',
};

/**
 * Recursively render the JSON payload stored in EmployeeProfileSection.data as
 * readable labelled fields (BUG_427 / BUG_470 / BUG_304):
 *   • every field WITH its value, blanks omitted
 *   • booleans as Yes / No, dates as dd Mon yyyy, mobile numbers formatted
 *   • Permanent / Current address groups (incl. Taluka / District)
 *   • arrays (emergency contacts, dependents, employers, education) as
 *     numbered groups — never a bare list of labels
 *   • echo keys (confirm account number, photo preview blob) skipped
 * `empty` is rendered when nothing of substance is left.
 *
 * HRMS_BUG_559 — list keys (contacts / dependents / employers / education) are
 * always shown: an EMPTY list reads "Not provided" instead of disappearing, so
 * HR can tell "no dependants" from "section not opened".
 */
function renderSectionFields(data: unknown, empty: ReactNode): ReactNode {
  if (data == null || data === '' || typeof data !== 'object' || isBlank(data)) return empty;
  if (Array.isArray(data)) return renderList('Item', data, empty);

  const entries = (Object.entries(data as Record<string, unknown>) as Entry[])
    .filter(([k, v]) => !SKIP_FIELD_KEYS.has(k) && (!isBlank(v) || Array.isArray(v)));
  if (entries.length === 0) return empty;

  // BUG_427 — group the perm*/curr* address fields under sub-headings.
  const perm = entries.filter(([k]) => PERM_PREFIX.test(k));
  const curr = entries.filter(([k]) => CURR_PREFIX.test(k));
  const rest = entries.filter(([k]) => !PERM_PREFIX.test(k) && !CURR_PREFIX.test(k));

  const blocks: ReactNode[] = [];
  if (perm.length > 0) {
    blocks.push(
      <FieldGroup key="perm" title="Permanent address">
        <FieldGrid>
          {perm.map(([k, v]) => (
            <FieldCell key={k} label={groupedAddressLabel(k)} value={displayValue(k, v)} wide={isWide(k, v)} />
          ))}
        </FieldGrid>
      </FieldGroup>,
    );
  }
  if (curr.length > 0) {
    blocks.push(
      <FieldGroup key="curr" title="Current address">
        <FieldGrid>
          {curr.map(([k, v]) => (
            <FieldCell key={k} label={groupedAddressLabel(k)} value={displayValue(k, v)} wide={isWide(k, v)} />
          ))}
        </FieldGrid>
      </FieldGroup>,
    );
  }
  if (rest.length > 0) {
    const cells: ReactNode[] = [];
    for (const [k, v] of rest) {
      if (Array.isArray(v)) {
        const isObjectList = v.length > 0 && v.every((item) => item && typeof item === 'object');
        if (isObjectList || v.length === 0) {
          cells.push(
            <div key={k} style={{ gridColumn: '1 / -1' }}>
              <div className="muted xs strong" style={{ marginBottom: 6 }}>{localFieldLabel(k)}</div>
              {isObjectList ? renderList(LIST_SINGULAR[k] || 'Entry', v, NOT_PROVIDED) : NOT_PROVIDED}
            </div>,
          );
          continue;
        }
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        cells.push(
          <div key={k} style={{ gridColumn: '1 / -1' }}>
            <div className="muted xs strong" style={{ marginBottom: 6 }}>{localFieldLabel(k)}</div>
            {renderSectionFields(v, <span className="muted xs">—</span>)}
          </div>,
        );
        continue;
      }
      cells.push(
        <FieldCell key={k} label={localFieldLabel(k)} value={displayValue(k, v)} wide={isWide(k, v)} />,
      );
    }
    if (cells.length > 0) {
      blocks.push(
        <FieldGroup key="rest" title="Details">
          <FieldGrid>{cells}</FieldGrid>
        </FieldGroup>,
      );
    }
  }
  return <div className="stack g12">{blocks}</div>;
}

/** Numbered groups for a list of objects (BUG_470 / BUG_304 — every field with its value). */
function renderList(singular: string, items: unknown[], empty: ReactNode): ReactNode {
  const filled = items.filter((item) => !isBlank(item));
  if (filled.length === 0) return empty;
  return (
    <div className="stack g8">
      {filled.map((item, i) => {
        const obj = item && typeof item === 'object' && !Array.isArray(item)
          ? (Object.entries(item as Record<string, unknown>) as Entry[])
              .filter(([k, v]) => !SKIP_FIELD_KEYS.has(k) && !isBlank(v))
          : [];
        if (obj.length === 0) {
          return (
            <div key={i} className="ot-listrow">{displayValue('', item)}</div>
          );
        }
        return (
          <div key={i} className="ot-listrow">
            <div className="muted xs strong" style={{ marginBottom: 6 }}>{singular} {i + 1}</div>
            <FieldGrid>
              {obj.map(([k, v]) => (
                <FieldCell
                  key={k}
                  label={listRowLabel(k)}
                  value={displayValue(k, v)}
                  wide={isWide(k, v)}
                />
              ))}
            </FieldGrid>
          </div>
        );
      })}
    </div>
  );
}

// ─── Action result banner (BUG_420) ────────────────────────────────────────
// Lives in the page component so it survives the OnboardDetail remount that
// follows every refresh (key = id + refreshKey). Message text is derived from
// the *refreshed* section rows at render time, so counts are never stale.
interface ActionBanner {
  /** Identifies one action — used to scroll the linked section once. */
  at: number;
  tone: 'green' | 'red' | 'amber';
  /** Final text for actions whose counts come from the API response. */
  text?: string;
  /** Section the action touched — enables the "Jump to section" link. */
  sectionKey?: string;
  /** 'verify' | 'needs_correction' | 'send_back' | 'return_all' | 'verify_all' | 'document' | 'blocked' */
  action?: string;
  /** Document label + resulting status for per-document actions. */
  docLabel?: string;
  docStatus?: 'verified' | 'needs_correction';
}

const CORRECTION_ACTIONS = new Set(['needs_correction', 'send_back', 'return_all']);

/** BUG_420 — banner text derived from the CURRENT rows so counts are never stale. */
function describeBanner(b: ActionBanner, sections: SectionRow[]): string {
  if (b.text) return b.text;
  const row = b.sectionKey ? sections.find((s) => s.sectionKey === b.sectionKey) : undefined;
  const label = b.action === 'document' ? b.docLabel || 'Document' : row?.sectionName || b.sectionKey || 'Section';
  const isCorrection =
    CORRECTION_ACTIONS.has(b.action || '') || (b.action === 'document' && b.docStatus === 'needs_correction');
  const verb =
    b.action === 'verify' || (b.action === 'document' && b.docStatus === 'verified')
      ? 'verified'
      : isCorrection
        ? 'sent back for correction'
        : (b.action || '').replace(/_/g, ' ');
  // While the post-action refresh is still in flight the rows are
  // placeholders — printing their counts would read "0/8" for a moment and
  // contradict the refreshed figures that land right after.
  if (sections.length === 0) return `${label} ${verb}.`;
  const total = sections.length;
  const verified = sections.filter((s) => s.status === 'verified').length;
  const needs = sections.filter((s) => s.status === 'needs_correction').length;
  if (isCorrection) {
    // BUG_420 — the headline is the summary HR must not miss ("1 section needs correction").
    const head = `${needs} section${needs === 1 ? '' : 's'} need${needs === 1 ? 's' : ''} correction`;
    return `${head} — ${label} ${verb} · ${verified}/${total} sections verified.`;
  }
  return `${label} ${verb} — ${verified}/${total} sections verified${needs > 0 ? ` · ${needs} need${needs === 1 ? 's' : ''} correction` : ''}.`;
}

/** BUG_415 — "2 needs correction, 1 not started" from the API's skipped list. */
function describeSkipped(skipped: { reason?: string }[]): string {
  const counts = new Map<string, number>();
  for (const s of skipped) {
    // "needs correction — employee must resubmit first" → "needs correction"
    const key = (s.reason || 'not verifiable').split(' — ')[0].trim();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()].map(([r, n]) => `${n} ${r}`).join(', ') || 'nothing left to verify';
}

/** Human "Section (status)" list for tooltips and messages (BUG_422). */
function describePending(pending: { sectionName: string; status: string | null }[]): string {
  return pending.map((p) => `${p.sectionName} (${p.status ? p.status.replace(/_/g, ' ') : 'not started'})`).join(', ');
}

// ─── Page ─────────────────────────────────────────────────────────────────

export default function OnboardingTrackerDetailPage() {
  const params = useParams<{ employeeId?: string }>();
  const router = useRouter();
  const employeeId = typeof params?.employeeId === 'string' ? params.employeeId : '';

  const [joiner, setJoiner] = useState<Joiner | null>(null);
  const [joinerState, setJoinerState] = useState<'loading' | 'ready' | 'missing'>('loading');
  // BUG_420 — banner owned by the page so it survives the detail remount.
  const [actionBanner, setActionBanner] = useState<ActionBanner | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // Header data for the joiner (name, id, photo, DOJ, duplicate flag) comes from
  // the tracker list API in single-employee mode (BUG_416/469). The same effect
  // re-runs after every action (refreshKey) — only a NEW joiner clears the
  // banner, so the BUG_420 result banner survives the refresh.
  const bannerOwnerRef = useRef('');
  useEffect(() => {
    if (bannerOwnerRef.current !== employeeId) {
      bannerOwnerRef.current = employeeId;
      setActionBanner(null);
    }
    if (!employeeId) { setJoinerState('missing'); return; }
    let cancelled = false;
    setJoinerState((s) => (s === 'ready' ? s : 'loading'));
    fetch(apiUrl(`/api/employees/onboarding-tracker?employeeId=${encodeURIComponent(employeeId)}`), { headers: getAuthHeaders() })
      .then((r) => r.json().catch(() => ({})))
      .then((json: { joiners?: Joiner[] }) => {
        if (cancelled) return;
        const j = (json.joiners || [])[0] || null;
        if (j) { setJoiner(j); setJoinerState('ready'); }
        else setJoinerState('missing');
      })
      .catch(() => { if (!cancelled) setJoinerState((s) => (s === 'ready' ? s : 'missing')); });
    return () => { cancelled = true; };
  }, [employeeId, refreshKey]);

  const backToList = () => router.push('/employees/onboarding-tracker');

  if (!employeeId || joinerState === 'missing') {
    return (
      <div className="content-in">
        <div className="empty-st" style={{ marginTop: 40 }}>
          <Icon name="userCheck" size={28} style={{ opacity: 0.4, marginBottom: 8 }} />
          <div>{employeeId ? 'This joiner could not be found.' : 'No joiner selected.'}</div>
          <div className="muted xs mb12">The employee may have been removed or belongs to another tenant.</div>
          <Btn icon="left" onClick={backToList}>Back to list</Btn>
        </div>
      </div>
    );
  }

  const lc: LifecycleStatus = joiner
    ? ((joiner.lifecycleStatus as LifecycleStatus | undefined) ||
      stageToLifecycle(joiner.stage, typeof joiner.invited === 'string' ? joiner.invited : undefined))
    : 'pending_joining';
  const dup = joiner?.duplicateOf || null;

  return (
    <div className="content-in">
      {/* BUG_416/469 — page header with an explicit "Back to list" */}
      <div className="ot-pagehead">
        <div className="row g10 wrap" style={{ minWidth: 0 }}>
          {joiner ? (
            <Avatar name={joiner.name} size={40} photo={typeof joiner.photoUrl === 'string' ? joiner.photoUrl : undefined} />
          ) : (
            <div style={{ width: 40, height: 40, borderRadius: '50%', background: '#eef2f0' }} />
          )}
          <div style={{ minWidth: 0 }}>
            <div className="strong" style={{ fontSize: 16 }}>
              {joiner ? joiner.name : 'Loading joiner…'}
            </div>
            <div className="muted xs mono">
              {joiner ? `${joiner.employeeId} · ${joiner.desig || joiner.dept || 'Onboarding'}` : employeeId}
            </div>
          </div>
          {joiner && (
            <Badge tone={LIFECYCLE_TONES[lc]}>{LIFECYCLE_LABELS[lc]}</Badge>
          )}
        </div>
        <Btn icon="left" onClick={backToList}>Back to list</Btn>
      </div>

      {/* BUG_428 — the list API flags a joiner sharing a mobile / email / name */}
      {dup && (
        <div className="warn" style={{ marginBottom: 12 }}>
          <Icon name="alert" size={15} />
          <div>
            <b>Possible duplicate.</b> This joiner shares the same{' '}
            {dup.field === 'name' ? 'name' : dup.field === 'email' ? 'email' : 'mobile number'} as{' '}
            <b>{dup.name}</b> ({dup.employeeId}). Compare both records and remove the duplicate.
          </div>
          <Btn
            small
            icon="right"
            onClick={() => router.push(`/employees/onboarding-tracker/${encodeURIComponent(dup.id)}`)}
          >
            Open other record
          </Btn>
        </div>
      )}

      {joiner ? (
        <OnboardDetail
          key={joiner.id + '-' + refreshKey}
          joiner={joiner}
          banner={actionBanner}
          setBanner={setActionBanner}
          onRefresh={() => setRefreshKey((k) => k + 1)}
          go={(p: string) => router.push(p)}
        />
      ) : (
        <div className="center muted" style={{ padding: 60, textAlign: 'center' }}>
          <div
            style={{
              width: 36,
              height: 36,
              border: '3px solid #eef2f0',
              borderTopColor: '#16a34a',
              borderRadius: '50%',
              animation: 'spin 1s linear infinite',
              margin: '0 auto 12px',
            }}
          />
          Loading profile sections…
        </div>
      )}
    </div>
  );
}

// ─── Detail view ──────────────────────────────────────────────────────────

interface OnboardDetailProps {
  joiner: Joiner;
  /** BUG_420 — result banner owned by the page so it survives remounts. */
  banner: ActionBanner | null;
  setBanner: (b: ActionBanner | null) => void;
  onRefresh: () => void;
  go: (p: string) => void;
}

function OnboardDetail({ joiner, banner, setBanner, onRefresh, go }: OnboardDetailProps) {
  // section-verification response
  const [detail, setDetail] = useState<SectionVerificationResponse | null>(null);
  // activation response
  const [activation, setActivation] = useState<ActivationResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);

  // Correction modal (single section)
  const [correctionModal, setCorrectionModal] = useState<{
    sectionKey: string;
    sectionName: string;
  } | null>(null);
  const [correctionRemarks, setCorrectionRemarks] = useState('');
  const [correctionErr, setCorrectionErr] = useState('');

  // BUG_471 — per-document correction modal (one uploaded version)
  const [docCorrectionModal, setDocCorrectionModal] = useState<{
    docId: string;
    versionId: string;
    label: string;
  } | null>(null);
  const [docRemarks, setDocRemarks] = useState('');
  const [docErr, setDocErr] = useState('');

  // Return-all modal (entire profile)
  const [returnAllModal, setReturnAllModal] = useState(false);
  const [returnAllRemarks, setReturnAllRemarks] = useState('');
  const [returnAllErr, setReturnAllErr] = useState('');

  // Activation action modal (approve / reject / send_back)
  const [approvalModal, setApprovalModal] = useState<{
    tier: number;
    action: 'approve' | 'reject' | 'send_back';
  } | null>(null);
  const [approvalComments, setApprovalComments] = useState('');

  // Document versions modal (BUG_423/471) — the same payload feeds the
  // per-document list inside the Documents section card.
  const [docsModal, setDocsModal] = useState(false);
  const [docsData, setDocsData] = useState<DocumentVersionsResponse | null>(null);
  const [docsLoading, setDocsLoading] = useState(true);
  const [docsErr, setDocsErr] = useState('');
  // Bumped after a per-document action so the list reloads at once (without
  // waiting for the full remount).
  const [refreshDocsKey, setRefreshDocsKey] = useState(0);

  // Track which sections are expanded to show submitted data
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  // BUG_420 — status tabs + counts (update after every refresh)
  const [statusTab, setStatusTab] = useState('All');

  // ─── Data fetching ────────────────────────────────────────────────────

  // Sections + activation chain. OnboardDetail is remounted after every
  // action (page key = joiner.id + refreshKey), so a mount-time fetch is also
  // the post-action refresh — loadingDetail starts true and is only cleared
  // here, never set synchronously inside the effect.
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch(apiUrl(`/api/employees/section-verification?employeeId=${joiner.id}`), { headers: getAuthHeaders() })
        .then((r) => r.json().catch(() => ({}))) as Promise<SectionVerificationResponse>,
      fetch(apiUrl(`/api/employees/activation/${joiner.id}`), { headers: getAuthHeaders() })
        .then((r) => r.json().catch(() => ({}))) as Promise<ActivationResponse>,
    ])
      .then(([sv, ac]) => {
        if (cancelled) return;
        setDetail(sv);
        setActivation(ac);
      })
      .catch(() => { /* leave empty */ })
      .finally(() => { if (!cancelled) setLoadingDetail(false); });
    return () => { cancelled = true; };
  }, [joiner.id]);

  // BUG_471 — the employee's documents (with version history) drive the
  // per-document Verify / Needs Correction rows and the Document Versions
  // modal. The payload is stripped of file bytes (see document-versions GET),
  // so this is a light request; it is deliberately NOT awaited by the section
  // load above.
  useEffect(() => {
    let cancelled = false;
    setDocsLoading(true);
    fetch(apiUrl(`/api/employees/${joiner.id}/document-versions`), { headers: getAuthHeaders() })
      .then((r) => r.json().catch(() => ({})))
      .then((json: DocumentVersionsResponse & { error?: string }) => {
        if (cancelled) return;
        if (json.error) { setDocsErr(json.error); return; }
        setDocsData(json);
        setDocsErr('');
      })
      .catch((e: unknown) => {
        if (!cancelled) setDocsErr(e instanceof Error ? e.message : 'Could not load documents');
      })
      .finally(() => { if (!cancelled) setDocsLoading(false); });
    return () => { cancelled = true; };
  }, [joiner.id, refreshDocsKey]);

  // ─── Derived data ─────────────────────────────────────────────────────

  // BUG_418/419 — verify only employee-filled sections; HR-owned and legacy
  // sections render separately below (never dropped silently if rows exist).
  const sections: SectionRow[] = useMemo(() => {
    const fromApi = detail?.sections || [];
    const map = new Map(fromApi.map((s) => [s.sectionKey, s]));
    return EMPLOYEE_SECTIONS.map((s) =>
      map.get(s.key) || {
        sectionKey: s.key,
        sectionName: s.name,
        status: 'not_started' as SectionStatus,
        data: null,
        previousData: null,
        remarks: null,
        submittedAt: null,
        verifiedAt: null,
        verifiedByName: null,
        resubmittedAt: null,
        submissionVersion: 0,
      },
    );
  }, [detail]);

  // BUG_419 — HR-owned sections always listed (Not Started when no row exists),
  // plus any legacy / removed section row (overview, health…).
  const hrSections: SectionRow[] = useMemo(() => {
    const fromApi = detail?.sections || [];
    const map = new Map(fromApi.map((s) => [s.sectionKey, s]));
    const known = new Set([...EMPLOYEE_SECTIONS, ...HR_SECTIONS].map((s) => s.key));
    const owned: SectionRow[] = HR_SECTIONS.map((s) =>
      map.get(s.key) || {
        sectionKey: s.key,
        sectionName: s.name,
        status: 'not_started' as SectionStatus,
        data: null,
        previousData: null,
        remarks: null,
        submittedAt: null,
        verifiedAt: null,
        verifiedByName: null,
        resubmittedAt: null,
        submissionVersion: 0,
      },
    );
    return [...owned, ...fromApi.filter((s) => !known.has(s.sectionKey))];
  }, [detail]);

  const employee: EmployeeSummary = activation?.employee || detail?.employee || {
    id: joiner.id, employeeId: joiner.employeeId,
  };
  const employeeName =
    `${employee.firstName || ''} ${employee.lastName || ''}`.trim() ||
    joiner.name ||
    'Employee';
  const lifecycleStatus = (
    employee.lifecycleStatus ||
    joiner.lifecycleStatus ||
    stageToLifecycle(joiner.stage, typeof joiner.invited === 'string' ? joiner.invited : undefined)
  ) as LifecycleStatus;

  const approvals: ApprovalRow[] = activation?.approvals || [];
  const lifecycleHistory: LifecycleHistoryRow[] = activation?.lifecycleHistory || [];
  const verificationHistory: VerificationRow[] = detail?.history || [];
  const auditTrail: AuditRow[] = detail?.auditTrail || [];
  const currentTierPending: number | null = activation?.currentTierPending ?? null;
  const allApproved: boolean = !!activation?.allApproved;
  const anyRejected: boolean = !!activation?.anyRejected;

  // Section counts
  const VERIFIABLE = ['submitted', 'under_review', 'resubmitted'];
  const verifiedCount = sections.filter((s) => s.status === 'verified').length;
  const submittedCount = sections.filter((s) =>
    ['submitted', 'under_review', 'verified'].includes(s.status),
  ).length;
  const correctionCount = sections.filter(
    (s) => s.status === 'needs_correction',
  ).length;
  const toVerifyCount = sections.filter((s) => VERIFIABLE.includes(s.status)).length;
  const notStartedCount = sections.filter((s) => s.status === 'not_started' || s.status === 'in_progress').length;

  // BUG_420 — status tabs with live counts; "Jump to section" resets to All.
  const statusTabs: [string, number][] = [
    ['All', sections.length],
    ['To Verify', toVerifyCount],
    ['Verified', verifiedCount],
    ['Needs Correction', correctionCount],
    ['Not Started', notStartedCount],
  ];
  const visibleSections = useMemo(
    () => sections.filter((s) => {
      if (statusTab === 'All') return true;
      if (statusTab === 'To Verify') return VERIFIABLE.includes(s.status);
      if (statusTab === 'Verified') return s.status === 'verified';
      if (statusTab === 'Needs Correction') return s.status === 'needs_correction';
      if (statusTab === 'Not Started') return s.status === 'not_started' || s.status === 'in_progress';
      return true;
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sections, statusTab],
  );

  // Action availability
  // BUG_415 — "Verify All" only applies to sections awaiting HR (submitted /
  // under review / resubmitted). needs_correction rows must be resubmitted by
  // the employee first, so they no longer enable the button (and the API skips
  // them instead of silently verifying them).
  const canVerifyAll = sections.some((s) => VERIFIABLE.includes(s.status));
  const canReturnAll = sections.some((s) => s.status !== 'not_started');
  // Anchor verify_all on the first section that actually needs HR action
  // (BUG_415 — sections[0] is often not_started with no DB row; the API only
  // uses the key for the audit entry, never for a write).
  const verifyAllAnchor = sections.find((s) => VERIFIABLE.includes(s.status)) || sections[0];
  const verifyAllHint = canVerifyAll
    ? `Verify every submitted section at once — Not Started / Needs Correction sections are skipped (${toVerifyCount} to verify)`
    : 'Nothing to verify yet — sections appear here once the employee submits them (Not Started and Needs Correction are skipped)';
  // BUG_422/454 — activation gating uses the SAME computation as the activate
  // API (section-verification GET → activationPending). The local fallback
  // mirrors it: a required section must be verified; the optional Overseas
  // section only blocks when the joiner actually submitted it.
  const pendingForActivation: PendingActivationRow[] =
    detail?.activationPending
      ? detail.activationPending
      : sections.filter((s) =>
          OPTIONAL_SECTIONS.has(s.sectionKey)
            ? s.status !== 'not_started' && s.status !== 'verified'
            : s.status !== 'verified',
        );
  const canActivate = pendingForActivation.length === 0;
  // BUG_422 — tooltip names exactly what is pending (section + status).
  const activationTooltip = canActivate
    ? 'All required sections verified — approve to activate the employee'
    : `Activation pending — waiting for: ${describePending(pendingForActivation)}`;
  const canResendInvitation = ['pending_joining', 'invitation_sent'].includes(
    lifecycleStatus,
  );

  // BUG_420 — the result banner lives in the page (survives the remount that
  // follows every refresh); its text is derived from the refreshed rows, and
  // carries no counts until those rows have loaded (placeholders read 0/8).
  const bannerText = useMemo(
    () => (banner ? describeBanner(banner, loadingDetail ? [] : sections) : null),
    [banner, sections, loadingDetail],
  );
  // "Jump to section": expand + scroll. Auto-scrolls once per banner, after the
  // refreshed rows have rendered (DOM-only — no state is set in the effect).
  const jumpedAtRef = useRef(0);
  const jumpToSection = useCallback((key: string) => {
    setStatusTab('All');
    setExpandedSections((m) => ({ ...m, [key]: true }));
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        document.getElementById(`ot-sec-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  }, []);
  useEffect(() => {
    if (!banner?.sectionKey || banner.at === jumpedAtRef.current || loadingDetail) return;
    jumpedAtRef.current = banner.at;
    jumpToSection(banner.sectionKey);
  }, [banner, loadingDetail, jumpToSection]);

  // BUG_473 — one merged timeline: invitation, section submissions, HR
  // verification decisions, lifecycle transitions and activation.
  const timelineItems = useMemo(() => {
    type Ev = { at: number; label: string; sub: string };
    const evs: Ev[] = [];
    const invitedAt = employee.credentialsInvitedAt;
    if (invitedAt) {
      evs.push({ at: new Date(invitedAt).getTime(), label: 'Invited', sub: 'Onboarding invitation sent to the joiner' });
    }
    for (const s of sections) {
      if (s.submittedAt) {
        evs.push({
          at: new Date(s.submittedAt).getTime(),
          label: `Submitted — ${s.sectionName}`,
          sub: `Filled by the employee · version ${s.submissionVersion || 1}`,
        });
      }
    }
    for (const h of verificationHistory) {
      evs.push({
        at: new Date(h.createdAt).getTime(),
        label: `${verificationVerb(h.action)} — ${h.sectionName || h.sectionKey}`,
        sub: `${h.actorName || 'HR'}${h.fromStatus && h.toStatus ? ` · ${h.fromStatus.replace(/_/g, ' ')} → ${h.toStatus.replace(/_/g, ' ')}` : ''}${h.remarks ? ` · “${h.remarks}”` : ''}`,
      });
    }
    for (const l of lifecycleHistory) {
      const toLabel = LIFECYCLE_LABELS[l.status as LifecycleStatus] || (l.status || '').replace(/_/g, ' ');
      evs.push({
        at: new Date(l.createdAt).getTime(),
        label: toLabel,
        sub: `${l.actorName || 'System'}${l.fromStatus ? ` · ${LIFECYCLE_LABELS[l.fromStatus as LifecycleStatus] || l.fromStatus.replace(/_/g, ' ')} → ${toLabel}` : ''}${l.reason ? ` · ${l.reason}` : ''}`,
      });
    }
    if (employee.activatedAt) {
      evs.push({ at: new Date(employee.activatedAt).getTime(), label: 'Activated', sub: 'ESS access enabled — onboarding complete' });
    }
    evs.sort((a, b) => b.at - a.at);
    const seen = new Set<string>();
    const out: { t: string; s: string; state: 'cur' | 'done' }[] = [];
    for (const e of evs) {
      const key = `${e.at}|${e.label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        t: e.label,
        s: `${fmtDateTime(e.at)} · ${e.sub}`,
        state: out.length === 0 ? 'cur' : 'done',
      });
      if (out.length >= 60) break;
    }
    return out;
  }, [employee.credentialsInvitedAt, employee.activatedAt, sections, verificationHistory, lifecycleHistory]);

  // BUG_421 — remarks & change history: section verification decisions,
  // field-level audit rows (old → new) and lifecycle transitions, newest first.
  const historyItems = useMemo(() => {
    type Item = { at: number; who: string; what: string; change: string | null; remarks: string | null };
    const items: Item[] = [];
    for (const h of verificationHistory) {
      items.push({
        at: new Date(h.createdAt).getTime(),
        who: h.actorName || 'HR',
        what: `${verificationVerb(h.action)} · ${h.sectionName || h.sectionKey}`,
        change: h.fromStatus || h.toStatus ? `${(h.fromStatus || '—').replace(/_/g, ' ')} → ${(h.toStatus || '—').replace(/_/g, ' ')}` : null,
        remarks: h.remarks,
      });
    }
    // HR section / document decisions are already listed through their
    // EmployeeSectionVerification rows (with remarks) — skip the mirrored
    // HR_* audit rows so one action never shows twice.
    for (const a of auditTrail) {
      if ((a.action || '').startsWith('HR_')) continue;
      items.push({
        at: new Date(a.createdAt).getTime(),
        who: a.user?.name || a.user?.email || 'HR',
        what: a.details || (a.action || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()),
        change: a.fieldName
          ? `${fieldLabelFor(a.fieldName)}: ${a.oldValue ?? '—'} → ${a.newValue ?? '—'}`
          : null,
        remarks: a.reason,
      });
    }
    for (const l of lifecycleHistory) {
      const toLabel = LIFECYCLE_LABELS[l.status as LifecycleStatus] || (l.status || '').replace(/_/g, ' ');
      items.push({
        at: new Date(l.createdAt).getTime(),
        who: l.actorName || 'System',
        what: `Status → ${toLabel}`,
        change: l.fromStatus ? `${LIFECYCLE_LABELS[l.fromStatus as LifecycleStatus] || l.fromStatus.replace(/_/g, ' ')} → ${toLabel}` : null,
        remarks: l.reason || l.remarks,
      });
    }
    items.sort((a, b) => b.at - a.at);
    return items.slice(0, 80);
  }, [verificationHistory, auditTrail, lifecycleHistory]);

  // ─── Action handlers ──────────────────────────────────────────────────

  /** PATCH /api/employees/section-verification — verify / needs_correction / send_back / verify_all / return_all */
  const sectionAction = async (
    sectionKey: string,
    action: string,
    remarks?: string,
  ) => {
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl('/api/employees/section-verification'), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: joiner.id,
          sectionKey,
          action,
          remarks: remarks || null,
          actorName: getActorName(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      // BUG_415 — when every section became verified but the tenant has no
      // Active Employee Activation workflow (BUG_513) the API answers 409
      // AFTER applying the verification. That is a partial success, not a
      // failure: tell HR what happened and refresh so the rows read Verified.
      const workflowMissing =
        res.status === 409 && data.code === 'ACTIVATION_WORKFLOW_NOT_CONFIGURED';
      if (!res.ok && !workflowMissing) {
        const err = data.error || `Action failed — nothing was changed (${res.status})`;
        toast(`Failed: ${err}`, 'red');
        setBanner({
          at: Date.now(), tone: 'red', text: err, action: 'blocked',
          sectionKey: action === 'verify_all' || action === 'return_all' ? undefined : sectionKey,
        });
        return;
      }
      const workflowNote = workflowMissing
        ? ' Sections are verified, but the employee stays in the current stage until an Employee Activation workflow is configured in Approval Workflow Settings.'
        : '';
      if (action === 'verify_all') {
        // BUG_415 — the API reports what it verified and what it skipped, so
        // the UI never claims "all verified" when nothing was verifiable.
        const skippedCount = Number(data.skippedCount || 0);
        const verifiedN = Number(data.verifiedCount || 0);
        // Reasons come straight from the API's skipped list (needs correction /
        // not started / already verified) so HR knows exactly what was left.
        const reasons = describeSkipped(Array.isArray(data.skipped) ? data.skipped : []);
        const text =
          `Verified ${verifiedN} section${verifiedN === 1 ? '' : 's'}` +
          (skippedCount > 0 ? ` · skipped ${skippedCount} (${reasons})` : '') +
          `.${workflowNote}`;
        toast(
          `Verified ${verifiedN} section${verifiedN === 1 ? '' : 's'} · skipped ${skippedCount} (${reasons})`,
          skippedCount > 0 || workflowMissing ? 'blue' : 'green',
        );
        setBanner({
          at: Date.now(),
          tone: workflowMissing ? 'amber' : 'green',
          text,
          sectionKey: data.verified?.[0]?.sectionKey,
          action: 'verify_all',
        });
      } else if (action === 'return_all') {
        const returned = Number(data.returnedCount || 0);
        toast(`Returned ${returned} section(s) for correction`, 'green');
        setBanner({ at: Date.now(), tone: 'green', text: `Entire profile returned to employee — ${returned} section${returned === 1 ? '' : 's'} reopened for correction.`, sectionKey: data.returned?.[0]?.sectionKey, action: 'return_all' });
      } else {
        // BUG_420 — success toast + a persistent banner. The banner text is
        // derived from the refreshed rows (describeBanner) and the banner
        // itself survives the remount triggered by onRefresh().
        const row = sections.find((s) => s.sectionKey === sectionKey);
        const verb = action === 'verify' ? 'verified' : 'sent back for correction';
        toast(`${row?.sectionName || sectionKey} ${verb}${workflowMissing ? ' (activation workflow not configured)' : ''}`, 'green');
        setBanner({
          at: Date.now(),
          tone: workflowMissing ? 'amber' : 'green',
          text: workflowMissing
            ? `${row?.sectionName || sectionKey} verified.${workflowNote}`
            : undefined,
          sectionKey,
          action,
        });
      }
      onRefresh();
    } catch {
      toast('Network error', 'red');
    } finally {
      setActionLoading(false);
    }
  };

  /** PATCH /api/employees/section-verification { action: 'document' } —
   *  BUG_471: verify / send back ONE uploaded document version. */
  const documentAction = async (
    docId: string,
    versionId: string,
    docLabel: string,
    status: 'verified' | 'needs_correction',
    remarks?: string,
  ) => {
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl('/api/employees/section-verification'), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          action: 'document',
          employeeId: joiner.id,
          docId,
          versionId,
          status,
          remarks: remarks || null,
          actorName: getActorName(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = data.error || `Could not update ${docLabel} (${res.status})`;
        toast(`Failed: ${err}`, 'red');
        setBanner({ at: Date.now(), tone: 'red', text: err, sectionKey: 'documents', action: 'blocked' });
        return;
      }
      const verb = status === 'verified' ? 'verified' : 'sent back for correction';
      toast(`${docLabel} ${verb}`, 'green');
      setBanner({ at: Date.now(), tone: 'green', sectionKey: 'documents', action: 'document', docLabel, docStatus: status });
      // Per-document status lives on the version row — reload the document
      // list at once, then refresh everything else (sections + summary).
      setRefreshDocsKey((k) => k + 1);
      onRefresh();
    } catch {
      toast('Network error', 'red');
    } finally {
      setActionLoading(false);
    }
  };

  /** PATCH /api/employees/activation/[id] — approve / reject / send_back a tier */
  const activationAction = async (
    tier: number,
    action: 'approve' | 'reject' | 'send_back',
    comments?: string,
  ) => {
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/activation/${joiner.id}`), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          tier,
          action,
          comments: comments || null,
          actorName: getActorName(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(`Failed: ${data.error || res.statusText}`, 'red');
        return;
      }
      toast(
        data.activated
          ? 'Employee activated — ESS access enabled'
          : `Tier ${tier} ${action}d`,
        'green',
      );
      onRefresh();
    } catch {
      toast('Network error', 'red');
    } finally {
      setActionLoading(false);
    }
  };

  /** PATCH /api/employees/onboarding-tracker — direct HR approval.
   *  Activates the joiner: lifecycleStatus → 'active' and ESS access is
   *  enabled immediately (used when HR approves from here).
   *  BUG_422/454 — the server refuses (400 + pendingSections) while any required
   *  profile section is unverified; the banner then links to the first one. */
  const approveAndActivate = async () => {
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl('/api/employees/onboarding-tracker'), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: joiner.id,
          action: 'activate',
          comments: 'HR approved the profile from the Onboarding Tracker',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = data.error || res.statusText;
        toast(`Failed: ${err}`, 'red');
        const pending: PendingActivationRow[] = Array.isArray(data.pendingSections) ? data.pendingSections : [];
        setBanner({
          at: Date.now(), tone: 'red', text: err,
          sectionKey: pending[0]?.sectionKey, action: 'blocked',
        });
        return;
      }
      toast('Profile approved by HR — employee activated, ESS access enabled', 'green');
      onRefresh();
    } catch {
      toast('Network error', 'red');
    } finally {
      setActionLoading(false);
    }
  };

  /** POST /api/employees/invitations — resend the onboarding invitation */
  const resendInvitation = async () => {
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl('/api/employees/invitations'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: joiner.id,
          resend: true,
          actorName: getActorName(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(`Failed: ${data.error || res.statusText}`, 'red');
        return;
      }
      toast('Invitation resent', 'green');
      onRefresh();
    } catch {
      toast('Network error', 'red');
    } finally {
      setActionLoading(false);
    }
  };

  // ─── Modal submit handlers ────────────────────────────────────────────

  const submitCorrection = () => {
    if (!correctionModal) return;
    // BUG_420 — remarks are mandatory.
    if (!correctionRemarks.trim()) {
      setCorrectionErr(
        'Remarks are mandatory when sending a section back for correction (§7.3).',
      );
      return;
    }
    setCorrectionErr('');
    sectionAction(correctionModal.sectionKey, 'needs_correction', correctionRemarks);
    setCorrectionModal(null);
    setCorrectionRemarks('');
  };

  const submitReturnAll = () => {
    if (!returnAllRemarks.trim()) {
      setReturnAllErr(
        'Remarks are mandatory when returning the entire profile (§7.3).',
      );
      return;
    }
    setReturnAllErr('');
    // The API requires a sectionKey for any action. For return_all, the API
    // fans the action out to ALL sections — we pass the first non-verified
    // section as the anchor (or the first section as a fallback).
    const primary: SectionRow =
      sections.find((s) => s.status !== 'verified') || sections[0];
    sectionAction(primary.sectionKey, 'return_all', returnAllRemarks);
    setReturnAllModal(false);
    setReturnAllRemarks('');
  };

  const submitApproval = () => {
    if (!approvalModal) return;
    activationAction(approvalModal.tier, approvalModal.action, approvalComments);
    setApprovalModal(null);
    setApprovalComments('');
  };

  // BUG_471 — remarks are mandatory when sending one document back.
  const submitDocCorrection = () => {
    if (!docCorrectionModal) return;
    if (!docRemarks.trim()) {
      setDocErr('Remarks are mandatory when sending a document back for correction (§7.3).');
      return;
    }
    setDocErr('');
    documentAction(
      docCorrectionModal.docId,
      docCorrectionModal.versionId,
      docCorrectionModal.label,
      'needs_correction',
      docRemarks,
    );
    setDocCorrectionModal(null);
    setDocRemarks('');
  };

  // The banner's section opens by default (BUG_420 — "jump" lands on the data,
  // not a collapsed card); an explicit Hide/View toggle still wins.
  const isExpanded = (key: string): boolean => {
    const explicit = expandedSections[key];
    return explicit === undefined ? banner?.sectionKey === key : explicit;
  };
  const toggleSection = (key: string) =>
    setExpandedSections((m) => ({ ...m, [key]: !isExpanded(key) }));

  // Post-action refresh: the page remounts OnboardDetail (key = joiner.id +
  // refreshKey) so its mount-time effects re-fetch everything.

  // ─── Render ───────────────────────────────────────────────────────────

  // BUG_473 — email / mobile HR entered at Add Employee (personal email is
  // where the invite goes; the official one can stay empty until credentials
  // are issued), plus the manager and joining date.
  const officialEmail = employee.email || (joiner.email as string | null) || null;
  const personalEmail = employee.personalEmail || (joiner.personalEmail as string | null) || null;
  const managerName = employee.reportingManager
    ? `${employee.reportingManager.firstName || ''} ${employee.reportingManager.lastName || ''}`.trim()
    : '';
  const designationName = employee.designation?.title || employee.designation?.name || joiner.desig || '';
  const joiningDate = employee.dateOfJoining || joiner.doj;
  const invitedAt = employee.credentialsInvitedAt || null;

  const bannerBorder = banner?.tone === 'red' ? '#fecaca' : banner?.tone === 'amber' ? '#fde68a' : '#bbf7d0';
  const bannerBg = banner?.tone === 'red' ? '#fef2f2' : banner?.tone === 'amber' ? '#fffbeb' : '#f0fdf4';
  const bannerColor = banner?.tone === 'red' ? '#991b1b' : banner?.tone === 'amber' ? '#78350f' : '#14532d';

  return (
    <div className="ot-detail-grid mt16">
      {/* LEFT: profile sections */}
      <Card
        title={`Profile Sections · ${joiner.name}`}
        sub={`${verifiedCount}/${sections.length} verified · ${submittedCount} submitted · ${correctionCount} needs correction`}
        actions={
          <div className="row g8 wrap">
            {lifecycleStatus !== 'active' && (
              <span title={activationTooltip} style={{ display: 'inline-flex' }}>
                <Btn
                  small
                  variant="primary"
                  icon="shield"
                  disabled={!canActivate || actionLoading}
                  // BUG_422 — a disabled button swallows hover events; let the
                  // wrapper span receive them so its tooltip always shows.
                  style={!canActivate ? { pointerEvents: 'none' } : undefined}
                  onClick={approveAndActivate}
                >
                  {/* BUG_417/422 — business label; the old "Active" read as a
                      status and "(Flag 0 → 1)" exposed the internal flag. */}
                  Approve &amp; Activate
                </Btn>
              </span>
            )}
            {/* BUG_423 — opens instantly on the payload already loaded at mount
                (stripped of file bytes); no request on click. */}
            <Btn small icon="file" onClick={() => setDocsModal(true)}>
              Document Versions
            </Btn>
            <Btn
              small
              icon="x"
              disabled={!canReturnAll || actionLoading}
              onClick={() => setReturnAllModal(true)}
            >
              Return Entire Profile
            </Btn>
            <span title={verifyAllHint} style={{ display: 'inline-flex' }}>
              <Btn
                small
                variant="primary"
                icon="check"
                disabled={!canVerifyAll || actionLoading}
                style={!canVerifyAll ? { pointerEvents: 'none' } : undefined}
                onClick={() => verifyAllAnchor && sectionAction(verifyAllAnchor.sectionKey, 'verify_all')}
              >
                Verify All Sections
              </Btn>
            </span>
          </div>
        }
      >
        {/* BUG_420 — the result banner sits ABOVE the loading/section switch, so
            it survives the post-action reload; its text comes from the refreshed
            rows (describeBanner) and links straight to the affected section. */}
        {banner && bannerText && (
          <div
            className="info-b"
            style={{ marginBottom: 12, borderColor: bannerBorder, background: bannerBg, color: bannerColor }}
          >
            <Icon name={banner.tone === 'red' ? 'x' : banner.tone === 'amber' ? 'alert' : 'check'} size={15} />
            <div style={{ flex: 1 }}>{bannerText}</div>
            {banner.sectionKey && sections.some((s) => s.sectionKey === banner.sectionKey) && (
              <Btn small icon="right" onClick={() => banner.sectionKey && jumpToSection(banner.sectionKey)}>
                Jump to section
              </Btn>
            )}
            <Btn small onClick={() => setBanner(null)}>Dismiss</Btn>
          </div>
        )}
        {loadingDetail ? (
          <div className="center muted" style={{ padding: 60, textAlign: 'center' }}>
            <div
              style={{
                width: 36,
                height: 36,
                border: '3px solid #eef2f0',
                borderTopColor: '#16a34a',
                borderRadius: '50%',
                animation: 'spin 1s linear infinite',
                margin: '0 auto 12px',
              }}
            />
            Loading profile sections…
          </div>
        ) : (
          <div className="stack g10">
            {/* BUG_420 — status tabs with live counts */}
            <div style={{ margin: '0 -18px' }}>
              <Tabs tabs={statusTabs} value={statusTab} onChange={setStatusTab} />
            </div>

            {visibleSections.map((s) => {
              const status = s.status;
              const expanded = isExpanded(s.sectionKey);
              const hasData =
                s.data &&
                typeof s.data === 'object' &&
                !isBlank(s.data);
              // HRMS_BUG_559 — View Details opens for every section the joiner
              // touched (not only non-blank data): an empty section reads
              // "Not provided" so HR sees every submitted field, blanks included.
              const showDetails = !!hasData || status !== 'not_started';
              const canVerify = [
                'submitted',
                'under_review',
                'resubmitted',
                'needs_correction',
              ].includes(status);
              const canCorrect = [
                'submitted',
                'under_review',
                'resubmitted',
                'verified',
              ].includes(status);
              const isDocuments = s.sectionKey === 'documents';
              return (
                <div
                  key={s.sectionKey}
                  id={`ot-sec-${s.sectionKey}`}
                  className="ot-seccard"
                  data-status={status}
                  style={{ scrollMarginTop: 12 }}
                >
                  {/* Header row */}
                  <div className="ot-sechead">
                    <div className="row g10">
                      <span className={`ot-secic s-${status}`}>
                        {status === 'verified' && <Icon name="check" size={11} stroke={3} />}
                        {status === 'needs_correction' && <Icon name="x" size={11} stroke={3} />}
                      </span>
                      <div>
                        <div className="strong">{s.sectionName}</div>
                        <div className="muted xs">
                          {s.submittedAt
                            ? `Submitted ${fmtDateTime(s.submittedAt)}`
                            : 'Not yet submitted'}
                          {s.verifiedAt && ` · Verified ${fmtDateTime(s.verifiedAt)}`}
                          {s.resubmittedAt &&
                            ` · Resubmitted ${fmtDateTime(s.resubmittedAt)}`}
                          {s.submissionVersion > 0 && ` · v${s.submissionVersion}`}
                        </div>
                      </div>
                    </div>
                    <div className="row g8">
                      <Badge tone={SECTION_TONES[status]}>
                        {SECTION_LABELS[status]}
                      </Badge>
                      {showDetails && (
                        <Btn
                          small
                          variant="ghost"
                          icon={expanded ? 'down' : 'right'}
                          onClick={() => toggleSection(s.sectionKey)}
                        >
                          {expanded ? 'Hide Details' : 'View Details'}
                        </Btn>
                      )}
                      {isDocuments && (
                        <Btn small variant="ghost" icon="file" onClick={() => setDocsModal(true)}>
                          Version History
                        </Btn>
                      )}
                    </div>
                  </div>

                  {/* BUG_471 — every uploaded document with per-document View /
                      Verify / Needs Correction (status + remarks live on the
                      version row — §8). */}
                  {isDocuments && (
                    <DocumentsSectionList
                      employeeId={joiner.id}
                      loading={docsLoading}
                      error={docsErr}
                      documents={docsData?.documents || null}
                      actionLoading={actionLoading}
                      onVerify={(docId, versionId, label) =>
                        documentAction(docId, versionId, label, 'verified')
                      }
                      onCorrect={(docId, versionId, label) =>
                        setDocCorrectionModal({ docId, versionId, label })
                      }
                      onHistory={() => setDocsModal(true)}
                    />
                  )}

                  {/* HR remarks (red) for needs_correction */}
                  {s.remarks && status === 'needs_correction' && (
                    <div className="warn ot-secremarks">
                      <Icon name="alert" size={15} />
                      <div>
                        <b>HR remarks:</b> {s.remarks}
                      </div>
                    </div>
                  )}

                  {/* Verifier info for verified sections */}
                  {s.verifiedByName && status === 'verified' && (
                    <div className="info-b g ot-secremarks">
                      <Icon name="check" size={15} />
                      <div>
                        Verified by <b>{s.verifiedByName}</b>
                        {s.verifiedAt && ` on ${fmtDateTime(s.verifiedAt)}`}
                      </div>
                    </div>
                  )}

                  {/* Submitted data (expandable) — BUG_427/470 readable layout;
                      HRMS_BUG_559 — every submitted field with a readable label, "Not provided" when empty */}
                  {expanded && showDetails && (
                    <div className="ot-secbody">
                      <div className="muted xs strong" style={{ marginBottom: 8 }}>
                        Submitted data
                      </div>
                      {renderSectionFields(s.data, NOT_PROVIDED)}
                    </div>
                  )}

                  {/* Action footer */}
                  {(canVerify || canCorrect) && (
                    <div className="ot-secfoot">
                      <span className="muted xs">HR verification actions</span>
                      <div className="row g8">
                        <Btn
                          small
                          icon="x"
                          disabled={!canCorrect || actionLoading}
                          onClick={() =>
                            setCorrectionModal({
                              sectionKey: s.sectionKey,
                              sectionName: s.sectionName,
                            })
                          }
                        >
                          Needs Correction
                        </Btn>
                        <Btn
                          small
                          variant="primary"
                          icon="check"
                          disabled={!canVerify || actionLoading || status === 'verified'}
                          onClick={() => sectionAction(s.sectionKey, 'verify')}
                        >
                          Verify
                        </Btn>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {/* BUG_418/419 — HR-owned + legacy/removed sections shown separately,
                read-only: they are not part of employee verification. */}
            <div className="ot-seccard" style={{ background: '#f8fafc' }}>
              <div className="ot-sechead">
                <div className="row g10">
                  <div>
                    <div className="strong xs">HR-owned &amp; legacy sections</div>
                    <div className="muted xs">
                      Managed by HR or removed from onboarding — not part of the employee&apos;s verification list. Overview appears only after the employee is activated.
                    </div>
                  </div>
                </div>
              </div>
              <div style={{ padding: '4px 12px 10px' }}>
                {hrSections.map((s) => (
                  <div
                    key={s.sectionKey}
                    className="row g10"
                    style={{ alignItems: 'center', justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid var(--bd2)' }}
                  >
                    <div className="strong xs">{s.sectionName}</div>
                    <div className="row g10" style={{ alignItems: 'center' }}>
                      <Badge tone={SECTION_TONES[s.status]}>{SECTION_LABELS[s.status]}</Badge>
                      {s.submittedAt && <span className="muted xs">Submitted {fmtDateTime(s.submittedAt)}</span>}
                      {s.verifiedAt && <span className="muted xs">Verified {fmtDateTime(s.verifiedAt)}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* RIGHT: sidebar */}
      <div className="stack">
        {/* Employee summary — BUG_473 */}
        <Card title="Employee Summary">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="row g10">
              <Avatar name={employeeName} size={44} photo={typeof joiner.photoUrl === 'string' ? joiner.photoUrl : undefined} />
              <div style={{ minWidth: 0 }}>
                <div className="strong" style={{ fontSize: 14 }}>
                  {employeeName}
                </div>
                <div className="muted xs mono">
                  {employee.employeeId || joiner.employeeId}
                </div>
                <div style={{ marginTop: 4 }}>
                  <Badge tone={LIFECYCLE_TONES[lifecycleStatus]}>
                    {LIFECYCLE_LABELS[lifecycleStatus]}
                  </Badge>
                </div>
              </div>
            </div>

            <SectionRows
              rows={[
                { label: 'Department', value: employee.department?.name || joiner.dept || '—' },
                { label: 'Designation', value: designationName || '—' },
                {
                  label: 'Manager',
                  // BUG_473 — the reporting manager HR entered at Add Employee
                  value: managerName || (joiner.mgr && joiner.mgr !== '—' ? joiner.mgr : '') || '—',
                  empty: !managerName && !(joiner.mgr && joiner.mgr !== '—'),
                },
                { label: 'Email', value: officialEmail || '', empty: !officialEmail },
                { label: 'Personal Email', value: personalEmail || '', empty: !personalEmail },
                { label: 'Mobile', value: employee.phone ? displayValue('phone', employee.phone) : '', empty: !employee.phone },
                { label: 'Joining', value: joiningDate ? fmtDate(joiningDate) : '—' },
                { label: 'Invited', value: invitedAt ? fmtDateTime(invitedAt) : '—' },
              ]}
            />

            <div className="row g8 wrap">
              <Btn small icon="eye" onClick={() => go(`/employees/${joiner.id}`)}>
                Open Employee View
              </Btn>
              {canResendInvitation && (
                <Btn
                  small
                  variant="primary"
                  icon="send"
                  disabled={actionLoading}
                  onClick={resendInvitation}
                >
                  Resend Invitation
                </Btn>
              )}
            </div>
          </div>
        </Card>

        {/* Activation status banner */}
        {allApproved && (
          <div className="info-b g">
            <Icon name="check" size={15} />
            <div>
              <b>Employee Activated.</b> ESS access enabled. Onboarding complete.
            </div>
          </div>
        )}
        {anyRejected && !allApproved && (
          <div className="warn">
            <Icon name="alert" size={15} />
            <div>
              <b>Activation rejected.</b> Review the approval chain below.
            </div>
          </div>
        )}

        {/* Activation approval chain (BUG_474) */}
        <Card
          title="Activation Approval Chain"
          sub={
            approvals.length > 0
              ? `${approvals.filter((a) => a.status === 'approved').length}/${approvals.length} tiers approved`
              : `${verifiedCount}/${sections.length} sections verified`
          }
        >
          {approvals.length === 0 ? (
            <div className="muted xs">
              {/* BUG_474 — real employee-section count (the sections HR verifies). */}
              The approval chain is created automatically once all {sections.length} profile sections
              ({verifiedCount} verified so far) are verified. The employee will then move to
              <b> Pending Approval</b>.
            </div>
          ) : (
            <div className="stack g10">
              {approvals.map((a, i) => (
                <div
                  key={a.id || i}
                  className="ot-tier"
                  data-status={a.status}
                >
                  <div className="row jb">
                    <div>
                      <div className="strong sm">
                        Tier {a.tier} · {prettyApproverType(a.approverType)}
                      </div>
                      <div className="muted xs">
                        {a.approverName || 'Pending assignment'}
                      </div>
                    </div>
                    <Badge tone={APPROVAL_TONES[a.status] || 'gray'}>
                      {APPROVAL_LABELS[a.status] || a.status}
                    </Badge>
                  </div>
                  {a.comments && (
                    <div className="muted xs mt8" style={{ fontStyle: 'italic' }}>
                      &ldquo;{a.comments}&rdquo;
                    </div>
                  )}
                  {a.actedAt && (
                    <div className="muted xs mt4">Acted {fmtDateTime(a.actedAt)}</div>
                  )}
                  {a.slaAt && a.status === 'pending' && (
                    <div className="muted xs">SLA: {fmtDate(a.slaAt)}</div>
                  )}
                </div>
              ))}
              {currentTierPending && !allApproved && !anyRejected && (
                <div className="ffoot" style={{ padding: '8px 0 0', marginTop: 4 }}>
                  <span className="muted xs">
                    Acting on Tier {currentTierPending}
                  </span>
                  <div className="row g8 wrap">
                    <Btn
                      small
                      icon="left"
                      disabled={actionLoading}
                      onClick={() =>
                        setApprovalModal({
                          tier: currentTierPending,
                          action: 'send_back',
                        })
                      }
                    >
                      Send Back
                    </Btn>
                    <Btn
                      small
                      icon="x"
                      disabled={actionLoading}
                      onClick={() =>
                        setApprovalModal({
                          tier: currentTierPending,
                          action: 'reject',
                        })
                      }
                    >
                      Reject
                    </Btn>
                    <Btn
                      small
                      variant="primary"
                      icon="check"
                      disabled={actionLoading}
                      onClick={() =>
                        setApprovalModal({
                          tier: currentTierPending,
                          action: 'approve',
                        })
                      }
                    >
                      Approve
                    </Btn>
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>

        {/* Lifecycle timeline — BUG_473: invited → submitted → verified → … */}
        <Card
          title="Lifecycle Timeline"
          sub={`${timelineItems.length} events`}
        >
          {timelineItems.length === 0 ? (
            <div className="muted xs">No lifecycle events recorded yet.</div>
          ) : (
            <Timeline items={timelineItems} />
          )}
        </Card>

        {/* BUG_421 — remarks & change history with date, HR name, old/new value */}
        <Card
          title="Remarks & Change History"
          sub={`${historyItems.length} entries`}
        >
          {historyItems.length === 0 ? (
            <div className="muted xs">No remarks or changes recorded yet.</div>
          ) : (
            <div className="stack g8">
              {historyItems.map((h, i) => (
                <div key={i} className="ot-histrow">
                  <div className="muted xs mono">{fmtDateTime(h.at)}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="sm">
                      <b>{h.what}</b>
                      {h.change && <span className="muted"> · {h.change}</span>}
                    </div>
                    {h.remarks && (
                      <div className="muted xs" style={{ fontStyle: 'italic' }}>&ldquo;{h.remarks}&rdquo;</div>
                    )}
                  </div>
                  <Badge tone="gray">{h.who}</Badge>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* ─── Modals ──────────────────────────────────────────────────── */}

      {/* Needs Correction (single section) */}
      <Modal
        open={!!correctionModal}
        onClose={() => {
          setCorrectionModal(null);
          setCorrectionRemarks('');
          setCorrectionErr('');
        }}
        w={520}
        title="Needs Correction"
        sub={
          correctionModal
            ? `${correctionModal.sectionName} · ${joiner.name} will see these remarks in ESS`
            : ''
        }
        footer={
          <>
            <Btn
              onClick={() => {
                setCorrectionModal(null);
                setCorrectionRemarks('');
                setCorrectionErr('');
              }}
            >
              Cancel
            </Btn>
            <Btn
              variant="primary"
              icon="send"
              disabled={actionLoading || !correctionRemarks.trim()}
              onClick={submitCorrection}
            >
              Send Back for Correction
            </Btn>
          </>
        }
      >
        <Field
          label="HR Remarks"
          req
          hint="Mandatory — the employee will see these remarks in their onboarding portal (§7.3)"
        >
          <Textarea
            value={correctionRemarks}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) => {
              setCorrectionRemarks(e.target.value);
              setCorrectionErr('');
            }}
            placeholder="e.g. The PAN card copy is blurry. Please re-upload a clear scan."
            rows={4}
          />
        </Field>
        {correctionErr && (
          <div className="warn" style={{ marginTop: 8 }}>
            <Icon name="alert" size={14} />
            <div>{correctionErr}</div>
          </div>
        )}
      </Modal>

      {/* Return Entire Profile */}
      <Modal
        open={returnAllModal}
        onClose={() => {
          setReturnAllModal(false);
          setReturnAllRemarks('');
          setReturnAllErr('');
        }}
        w={520}
        title="Return Entire Profile"
        sub={`${joiner.name} will see these remarks against every section. All verified sections will be reopened.`}
        footer={
          <>
            <Btn
              onClick={() => {
                setReturnAllModal(false);
                setReturnAllRemarks('');
                setReturnAllErr('');
              }}
            >
              Cancel
            </Btn>
            <Btn
              variant="primary"
              icon="send"
              disabled={actionLoading || !returnAllRemarks.trim()}
              onClick={submitReturnAll}
            >
              Return All Sections
            </Btn>
          </>
        }
      >
        <Field
          label="HR Remarks"
          req
          hint={`Mandatory — applies to all ${sections.length} sections (§7.3)`}
        >
          <Textarea
            value={returnAllRemarks}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) => {
              setReturnAllRemarks(e.target.value);
              setReturnAllErr('');
            }}
            placeholder="e.g. Multiple sections need rework — please review the entire profile."
            rows={4}
          />
        </Field>
        {returnAllErr && (
          <div className="warn" style={{ marginTop: 8 }}>
            <Icon name="alert" size={14} />
            <div>{returnAllErr}</div>
          </div>
        )}
      </Modal>

      {/* Activation approval action */}
      <Modal
        open={!!approvalModal}
        onClose={() => {
          setApprovalModal(null);
          setApprovalComments('');
        }}
        w={500}
        title={
          approvalModal
            ? `Tier ${approvalModal.tier} · ${
                approvalModal.action === 'approve'
                  ? 'Approve'
                  : approvalModal.action === 'reject'
                    ? 'Reject'
                    : 'Send Back'
              }`
            : ''
        }
        sub={
          approvalModal?.action === 'approve'
            ? 'If this is the last pending tier, the employee will be activated immediately.'
            : approvalModal?.action === 'reject'
              ? 'The employee will remain in pending approval. HR will need to decide next steps.'
              : 'The employee will be moved back to needs_correction.'
        }
        footer={
          <>
            <Btn
              onClick={() => {
                setApprovalModal(null);
                setApprovalComments('');
              }}
            >
              Cancel
            </Btn>
            <Btn
              variant="primary"
              icon="check"
              disabled={actionLoading}
              onClick={submitApproval}
            >
              Confirm {approvalModal?.action}
            </Btn>
          </>
        }
      >
        <Field
          label="Comments"
          hint="Optional for approve, recommended for reject / send_back (recorded in the audit log)"
        >
          <Textarea
            value={approvalComments}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setApprovalComments(e.target.value)}
            placeholder="Add any comments for the audit log…"
            rows={4}
          />
        </Field>
      </Modal>

      {/* BUG_471 — Needs Correction for ONE uploaded document */}
      <Modal
        open={!!docCorrectionModal}
        onClose={() => {
          setDocCorrectionModal(null);
          setDocRemarks('');
          setDocErr('');
        }}
        w={520}
        title="Needs Correction — Document"
        sub={
          docCorrectionModal
            ? `${docCorrectionModal.label} · ${joiner.name} will see these remarks in ESS`
            : ''
        }
        footer={
          <>
            <Btn
              onClick={() => {
                setDocCorrectionModal(null);
                setDocRemarks('');
                setDocErr('');
              }}
            >
              Cancel
            </Btn>
            <Btn
              variant="primary"
              icon="send"
              disabled={actionLoading || !docRemarks.trim()}
              onClick={submitDocCorrection}
            >
              Send Back for Correction
            </Btn>
          </>
        }
      >
        <Field
          label="HR Remarks"
          req
          hint="Mandatory — the employee will see these remarks against the document in their onboarding portal (§7.3)"
        >
          <Textarea
            value={docRemarks}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) => {
              setDocRemarks(e.target.value);
              setDocErr('');
            }}
            placeholder="e.g. The PAN card copy is blurry. Please re-upload a clear scan."
            rows={4}
          />
        </Field>
        {docErr && (
          <div className="warn" style={{ marginTop: 8 }}>
            <Icon name="alert" size={14} />
            <div>{docErr}</div>
          </div>
        )}
      </Modal>

      {/* Document Versions — BUG_423: opens on the payload loaded at mount
          (file bytes stripped server-side), full history per document:
          file name, version, uploaded by, date, status, remarks. */}
      <Modal
        open={docsModal}
        onClose={() => setDocsModal(false)}
        w={980}
        title="Document Versions"
        sub={`${joiner.name} · ${docsData?.documents?.length || 0} documents · full history of every upload`}
        footer={<Btn onClick={() => setDocsModal(false)}>Close</Btn>}
      >
        {/* BUG_424 — status legend so HR never has to guess what a version state means */}
        <div className="ot-doclegend">
          <span><DocStatus s="active" /> <b>Active</b> = current file in use</span>
          <span><DocStatus s="superseded" /> <b>Superseded</b> = replaced by a newer upload (kept for audit)</span>
          <span><DocStatus s="needs_correction" /> rejected by HR — re-upload needed</span>
          <span><DocStatus s="verified" /> checked and accepted by HR</span>
        </div>
        {docsErr ? (
          <div className="warn" style={{ marginBottom: 10 }}>
            <Icon name="alert" size={14} />
            <div>{docsErr}</div>
          </div>
        ) : null}
        {docsLoading ? (
          <div className="center muted" style={{ padding: 40, textAlign: 'center' }}>
            <div
              style={{
                width: 30,
                height: 30,
                border: '3px solid #eef2f0',
                borderTopColor: '#16a34a',
                borderRadius: '50%',
                animation: 'spin 1s linear infinite',
                margin: '0 auto 10px',
              }}
            />
            Loading documents…
          </div>
        ) : !docsData?.documents || docsData.documents.length === 0 ? (
          <div className="empty-st">
            <Icon name="file" size={24} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No documents uploaded yet.</div>
          </div>
        ) : (
          <div className="stack g12">
            {docsData.documents.map((d) => (
              <div
                key={d.id}
                className="ot-doccard"
              >
                <div className="ot-doccard-h">
                  <div className="row jb wrap g8">
                    <div>
                      <div className="strong">{d.name}</div>
                      <div className="muted xs row g6 wrap">
                        <span>{docTypeLabel(d.type)}</span>
                        <span>·</span>
                        <span>{docCategoryLabel(d.category)}</span>
                        <span>·</span>
                        <DocStatus s={d.status || 'active'} />
                      </div>
                    </div>
                    {(d.fileUrl || d.hasFile) && (
                      <ViewDocButton
                        employeeId={joiner.id}
                        docId={d.id}
                        versionId=""
                        externalUrl={d.fileUrl}
                        label="View Current"
                      />
                    )}
                  </div>
                </div>
                {d.versions && d.versions.length > 0 ? (
                  <div className="tbl-wrap">
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th>Version</th>
                          <th>File Name</th>
                          <th>Uploaded By</th>
                          <th>Date</th>
                          <th>Status</th>
                          <th>Remarks</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.versions.map((v) => (
                          <tr key={v.id}>
                            <td className="mono">v{v.versionNumber}</td>
                            <td className="xs">{v.fileName || '—'}</td>
                            <td className="xs">{v.uploadedByName || '—'}</td>
                            <td className="xs">{fmtDateTime(v.createdAt)}</td>
                            <td><DocStatus s={v.status} /></td>
                            <td className="xs">{v.remarks || '—'}</td>
                            <td>
                              {(v.fileUrl || v.hasFile) && (
                                <ViewDocButton
                                  employeeId={joiner.id}
                                  docId={d.id}
                                  versionId={v.id}
                                  externalUrl={v.fileUrl}
                                />
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="muted xs" style={{ padding: 14 }}>
                    No version history available.
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Modal>

      {/* ─── Page-specific styles (responsive + section card layout) ─── */}
      <style>{`
        .ot-pagehead{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 0 4px}
        .ot-fv{font-size:12.5px;font-weight:500;overflow-wrap:anywhere;word-break:break-word;line-height:1.45}
        .ot-listrow{border:1px solid var(--bd2);border-radius:8px;padding:10px 12px;background:#fafcfb}
        .ot-histrow{display:flex;gap:10px;align-items:flex-start;border-bottom:1px solid var(--bd2);padding:8px 0}
        .ot-histrow:last-child{border-bottom:0}
        .ot-doclegend{display:flex;gap:14px;flex-wrap:wrap;font-size:11.5px;color:var(--mu);margin-bottom:12px;padding:8px 12px;background:#fafcfb;border:1px solid var(--bd2);border-radius:8px}
        .ot-doclegend .badge{vertical-align:middle;margin-right:4px}
        .ot-doclegend b{color:#334155;font-weight:600}
        .ot-doccard{border:1px solid var(--bd);border-radius:10px;overflow:hidden}
        .ot-doccard-h{padding:10px 14px;background:#fafcfb;border-bottom:1px solid var(--bd2)}
        .ot-doclegend-inline{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--mu);padding:8px 14px 0}
        .ot-detail-grid {
          display: grid;
          grid-template-columns: minmax(0, 1fr) 340px;
          gap: 16px;
          margin-bottom: 16px;
          align-items: start;
        }
        @media (max-width: 1024px) {
          .ot-detail-grid {
            grid-template-columns: 1fr;
          }
        }
        .ot-seccard {
          border: 1px solid var(--bd);
          border-radius: 10px;
          overflow: hidden;
          background: #fff;
        }
        .ot-seccard[data-status="verified"] {
          border-color: #bbf7d0;
          background: #fafffd;
        }
        .ot-seccard[data-status="needs_correction"] {
          border-color: #fecaca;
          background: #fefcfc;
        }
        .ot-sechead {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 12px 14px;
          background: #fafcfb;
          gap: 10px;
          flex-wrap: wrap;
        }
        .ot-seccard[data-status="verified"] .ot-sechead {
          background: #f0fdf4;
        }
        .ot-seccard[data-status="needs_correction"] .ot-sechead {
          background: #fef2f2;
        }
        .ot-secic {
          width: 18px;
          height: 18px;
          border-radius: 50%;
          border: 1.5px solid #cbd5d1;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex: none;
          color: #fff;
        }
        .ot-secic.s-not_started { border-color: #cbd5d1; background: #fff; color: transparent; }
        .ot-secic.s-in_progress { border-color: var(--blue); background: #eff6ff; color: var(--blue); }
        /* HRMS_BUG_556 — Submitted / Resubmitted read GREEN (completed states);
           amber is reserved for the waiting state (under review) only. */
        .ot-secic.s-submitted { border-color: var(--g); background: #f0fdf4; color: var(--g); }
        .ot-secic.s-under_review { border-color: var(--amber); background: #fffbeb; color: var(--amber); }
        .ot-secic.s-verified { background: var(--g); border-color: var(--g); color: #fff; }
        .ot-secic.s-needs_correction { background: var(--red); border-color: var(--red); color: #fff; }
        .ot-secic.s-resubmitted { border-color: var(--g); background: #f0fdf4; color: var(--g); }
        .ot-secremarks {
          margin: 0 14px 12px;
        }
        .ot-secbody {
          padding: 0 14px 14px;
          border-top: 1px solid var(--bd2);
          padding-top: 12px;
        }
        .ot-secfoot {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 10px 14px;
          border-top: 1px solid var(--bd2);
          background: #fafcfb;
          gap: 8px;
          flex-wrap: wrap;
        }
        /* BUG_471 — per-document rows inside the Documents section card */
        .ot-doclist {
          border-top: 1px solid var(--bd2);
        }
        .ot-docrow {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 10px;
          padding: 9px 14px;
          border-bottom: 1px solid var(--bd2);
          flex-wrap: wrap;
        }
        .ot-docrow:last-child { border-bottom: 0; }
        .ot-docmain { min-width: 0; flex: 1 1 240px; }
        .ot-doclist-note { padding: 10px 14px 0; }
        .ot-tier {
          border: 1px solid var(--bd2);
          border-radius: 8px;
          padding: 10px;
          background: #fafcfb;
        }
        .ot-tier[data-status="pending"] { background: #fffbeb; border-color: #fde68a; }
        .ot-tier[data-status="approved"] { background: #f0fdf4; border-color: #bbf7d0; }
        .ot-tier[data-status="rejected"], .ot-tier[data-status="send_back"] {
          background: #fef2f2;
          border-color: #fecaca;
        }
        @media (max-width: 760px) {
          .stats4 { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
          .ot-sechead { flex-direction: column; align-items: flex-start; }
          .ot-secfoot { flex-direction: column; align-items: stretch; }
          .ot-secfoot .row { justify-content: flex-end; }
          .ot-docrow { flex-direction: column; align-items: stretch; }
          .ot-docrow .row { justify-content: flex-end; }
          .ot-histrow { flex-wrap: wrap; }
        }
      `}</style>
    </div>
  );
}

/** Definition-list rows for the Employee Summary card (BUG_473). */
function SectionRows({ rows }: { rows: { label: string; value: ReactNode; empty?: boolean }[] }) {
  return (
    <div>
      {rows.map((r) => (
        <div key={r.label} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '5px 0', borderBottom: '1px solid var(--bd2)' }}>
          <span className="muted xs" style={{ flex: 'none' }}>{r.label}</span>
          <span className="xs" style={{ textAlign: 'right', minWidth: 0, overflowWrap: 'anywhere', color: r.empty ? 'var(--mu)' : undefined }}>
            {r.empty ? '—' : r.value}
          </span>
        </div>
      ))}
    </div>
  );
}

// ─── Document status pill (BUG_424) ────────────────────────────────────────

const DOC_STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  superseded: 'Superseded',
  needs_correction: 'Needs Correction',
  verified: 'Verified',
};
const DOC_STATUS_TONES: Record<string, string> = {
  active: 'green',
  superseded: 'gray',
  needs_correction: 'red',
  verified: 'green',
};

/** Capitalised document-version status — the shared <Status> prints the raw key. */
function DocStatus({ s }: { s: string }) {
  const key = (s || '').toLowerCase();
  const label =
    DOC_STATUS_LABELS[key] ||
    (s ? s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '—');
  return <Badge tone={DOC_STATUS_TONES[key] || 'gray'}>{label}</Badge>;
}

// Readable document type / category labels (BUG_471/423 — no raw aadhaar_front).
const DOC_TYPE_LABELS: Record<string, string> = {
  pan_card: 'PAN Card',
  aadhaar: 'Aadhaar Card',
  aadhaar_front: 'Aadhaar — front',
  aadhaar_back: 'Aadhaar — back',
  bank_proof: 'Bank proof / cancelled cheque',
  payslip: 'Payslip',
  passport: 'Passport',
  visa: 'Visa',
  education: 'Education certificate',
  experience: 'Experience / relieving letter',
  resume: 'Resume',
  medical: 'Medical certificate',
  offer_letter: 'Offer letter',
  id_proof: 'ID proof / photo',
  contract: 'Signed contract / offer letter',
  certificate: 'Certificate',
  policy: 'Policy acknowledgement',
  other: 'Other',
};
const DOC_CATEGORY_LABELS: Record<string, string> = {
  identification: 'Identification',
  onboarding: 'Onboarding',
  qualifications: 'Qualifications',
  financial: 'Financial',
  lifecycle: 'Lifecycle',
  other: 'Other',
};

function docTypeLabel(t: string): string {
  if (!t) return 'Document';
  return DOC_TYPE_LABELS[t] || t.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function docCategoryLabel(c: string): string {
  return DOC_CATEGORY_LABELS[c] || (c ? c.replace(/_/g, ' ').replace(/\b\w/g, (x) => x.toUpperCase()) : 'Other');
}

/**
 * BUG_425/472 — open a document in a new tab through the opaque signed-link
 * endpoint. The raw file URL answered {"error":"Unauthorized"} in a browser tab
 * (no Authorization header there); the link endpoint mints a short-lived opaque
 * token URL on click, which the tab then loads. External http(s) files open
 * directly.
 */
function ViewDocButton({
  employeeId,
  docId,
  versionId,
  externalUrl,
  label = 'View',
}: {
  employeeId: string;
  docId: string;
  versionId: string;
  externalUrl?: string | null;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    if (externalUrl && !externalUrl.startsWith('/api/')) {
      window.open(externalUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    // The tab must be opened synchronously inside the click (popup blockers only
    // honour user gestures); it is navigated once the signed link arrives.
    const win = window.open('', '_blank');
    if (!win) {
      toast('Popup blocked — allow popups for this site to view documents', 'red');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(
        apiUrl(`/api/employees/${employeeId}/documents/${docId}/file/link?version=${encodeURIComponent(versionId)}`),
        { headers: getAuthHeaders() },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) {
        win.close();
        toast(`Could not open document — ${data.error || res.statusText}`, 'red');
        return;
      }
      // data.url is a relative path scoped to this tenant (apiUrl carried the
      // super-admin switcher scope) — resolve it against the current origin.
      win.location.href = new URL(data.url, window.location.origin).href;
    } catch {
      win.close();
      toast('Could not open document — network error', 'red');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Btn small icon="eye" onClick={open} disabled={busy} title="Opens in a new tab">
      {busy ? 'Opening…' : label}
    </Btn>
  );
}

/** BUG_471 — every uploaded document with per-document actions, rendered inside
 *  the Documents section card. Actions target the current (latest) version. */
function DocumentsSectionList({
  employeeId,
  loading,
  error,
  documents,
  actionLoading,
  onVerify,
  onCorrect,
  onHistory,
}: {
  employeeId: string;
  loading: boolean;
  error: string;
  documents: DocumentRow[] | null;
  actionLoading: boolean;
  onVerify: (docId: string, versionId: string, label: string) => void;
  onCorrect: (docId: string, versionId: string, label: string) => void;
  onHistory: () => void;
}) {
  if (loading && !documents) {
    return <div className="muted xs ot-doclist-note">Loading documents…</div>;
  }
  if (error) {
    return (
      <div className="warn ot-secremarks">
        <Icon name="alert" size={14} />
        <div>{error}</div>
      </div>
    );
  }
  if (!documents || documents.length === 0) {
    return (
      <div className="muted xs ot-doclist-note">
        No documents uploaded yet — files the joiner uploads in ESS appear here for verification.
      </div>
    );
  }
  // BUG_424 — compact legend next to the per-document status pills.
  const legend = (
    <div className="ot-doclegend-inline">
      <span><b>Active</b> = current file</span>
      <span><b>Superseded</b> = replaced by a newer upload</span>
      <span><b>Verified</b> / <b>Needs Correction</b> = HR decision</span>
    </div>
  );
  return (
    <div className="ot-doclist">
      {legend}
      {documents.map((d) => {
        // document-versions GET orders versions newest-first.
        const v = d.versions[0] || null;
        const versionId = v?.id || '';
        const label = `${d.name}${v ? ` (v${v.versionNumber})` : ''}`;
        const status = (v?.status || d.status || 'active').toLowerCase();
        const hasFile = !!(v?.fileUrl || v?.hasFile || d.fileUrl || d.hasFile);
        const external = v?.fileUrl || d.fileUrl || null;
        const canAct = !!v && status !== 'superseded';
        const uploader = v?.uploadedByName || d.uploadedByName || null;
        return (
          <div key={d.id} className="ot-docrow">
            <div className="ot-docmain">
              <div className="row g6 wrap" style={{ alignItems: 'center' }}>
                <span className="strong xs">{d.name}</span>
                <span className="muted xs">{docTypeLabel(d.type)}</span>
                {v && <span className="muted xs mono">v{v.versionNumber}{d.versions.length > 1 ? ` of ${d.versions.length}` : ''}</span>}
                <DocStatus s={status} />
              </div>
              <div className="muted xs">
                {v?.fileName && v.fileName !== d.name ? `${v.fileName} · ` : ''}
                Uploaded {fmtDateTime(v?.createdAt || d.uploadedAt)}
                {uploader ? ` by ${uploader}` : ''}
              </div>
              {v?.remarks && status === 'needs_correction' && (
                <div className="xs" style={{ color: '#b91c1c', marginTop: 2 }}>
                  <b>HR remarks:</b> {v.remarks}
                </div>
              )}
            </div>
            <div className="row g6 wrap" style={{ justifyContent: 'flex-end' }}>
              {hasFile && (
                <ViewDocButton employeeId={employeeId} docId={d.id} versionId={versionId} externalUrl={external} />
              )}
              {canAct && (
                <>
                  <Btn
                    small
                    icon="x"
                    disabled={actionLoading}
                    onClick={() => onCorrect(d.id, versionId, label)}
                  >
                    Needs Correction
                  </Btn>
                  <Btn
                    small
                    variant="primary"
                    icon="check"
                    disabled={actionLoading || status === 'verified'}
                    onClick={() => onVerify(d.id, versionId, label)}
                  >
                    Verify
                  </Btn>
                </>
              )}
            </div>
          </div>
        );
      })}
      <div className="ot-doclist-note" style={{ paddingBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span className="muted xs">
          Actions apply to the current version. Older versions are kept for audit.
        </span>
        <Btn small variant="ghost" icon="file" onClick={onHistory}>
          Full Version History
        </Btn>
      </div>
    </div>
  );
}
