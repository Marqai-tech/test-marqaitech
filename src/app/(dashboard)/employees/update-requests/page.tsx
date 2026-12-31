/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: employee / API payloads are consumed as any (kept surgical; no runtime change) */
'use client';
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Field, Input, Textarea,
  Grid, Section, Radio, Tabs, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import '../emp-styles.css';

function fmtName(e: any): string {
  if (!e) return '—';
  return e.name || `${e.firstName || ''} ${e.lastName || ''}`.trim() || '—';
}
function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

// BUG_414 — proper section titles instead of raw lowercase categories
// ('personal change request' → 'Personal Details change request').
const CATEGORY_LABELS: Record<string, string> = {
  personal: 'Personal Details', identification: 'Identification', kyc: 'Identification', address: 'Address',
  bank: 'Bank Details', financial: 'Bank Details', emergency: 'Emergency Contact', contact: 'Contact & Address',
  family: 'Family & Dependents', overseas: 'Overseas', experience: 'Experience & Education',
  documents: 'Documents', profile_photo: 'Profile Photo', profilePhoto: 'Profile Photo',
  employment: 'Job & Employment', education: 'Education', set_by_hr: 'Set by HR', system: 'HR-owned record',
};
// BUG_383 — missing old / new values read "Not provided" (never '—').
const MISSING = 'Not provided';

// BUG_306 — bank account numbers never render in full in the review queue:
// the current and requested values are masked (••••1234). The full number
// stays inside the request payload so approving still applies the real value.
function maskAccountNumber(v: unknown): string {
  const s = String(v ?? '').replace(/\s+/g, '');
  if (!s) return '';
  return `••••${s.slice(-4)}`;
}

/** True when a request row / change tuple is the bank account number. */
function isAccountNumberField(field: unknown, label?: unknown): boolean {
  return String(field ?? '') === 'bankAccountNo' || /account number/i.test(String(label ?? ''));
}

/** Old / new value for a diff row — masked when the field is the account number. */
function diffValue(field: unknown, label: unknown, v: unknown): string {
  if (isAccountNumberField(field, label)) return maskAccountNumber(v) || MISSING;
  return String(v ?? '') || MISSING;
}

// BUG_389 — the reviewer's Effective From is typed dd/mm/yyyy (the HRMS date
// format) and validated before it is sent; '' when blank, null when invalid.
function normalizeDmy(raw: string): string | null {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (!m) return null;
  const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (isNaN(dt.getTime()) || dt.getDate() !== d || dt.getMonth() !== mo - 1 || dt.getFullYear() !== y) return null;
  return `${String(d).padStart(2, '0')}/${String(mo).padStart(2, '0')}/${y}`;
}

// BUG_445 — one status vocabulary for every row: Pending | Approved |
// Rejected | Withdrawn | Auto-applied (+ Draft / Needs correction for the
// two workflow side-states, which never count under Pending).
const STATUS_LABEL: Record<string, string> = {
  pending: 'Pending', approved: 'Approved', applied: 'Auto-applied', rejected: 'Rejected',
  cancelled: 'Withdrawn', needs_correction: 'Needs correction', draft: 'Draft',
};
function statusLabel(r: any): string {
  const raw = String(r?.status || 'pending');
  // 'applied' is "auto-applied" ONLY when no reviewer decided; a row with an
  // approver (e.g. a photo approved from the Photos tab) reads Approved.
  const eff = raw === 'applied' && r?.approverUserId ? 'approved' : raw;
  return STATUS_LABEL[eff] || eff.charAt(0).toUpperCase() + eff.slice(1);
}

// BUG_480 — reviewer page guard. This queue was reachable by direct URL for
// every signed-in user (the nav now routes employees to
// /my-profile/update-requests, but the deep link still landed here).
// Same privileged-role pattern the update-requests API uses for scope=all
// (plus 'manager', matching the notice-period tracker page).
const PRIVILEGED_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead', 'manager'];
// The photo Approve / Reject buttons mirror POST /api/employees/avatar-approvals,
// which requires canEditEmployeeRecords — managers pass the page guard but
// must not see review buttons for photos (their own pending photo shows there).
const PHOTO_REVIEWER_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead'];

// BUG_409/410 — photo requests store the image itself in oldValue / newValue.
function isPhotoRequest(r: { fieldName?: string | null }): boolean {
  return r.fieldName === 'profilePhoto';
}

// Thumbnail + lightbox for photo requests (old / new), click to enlarge.
function PhotoThumb({ src, label, size = 44, onOpen }: { src: string | null | undefined; label: string; size?: number; onOpen: (src: string) => void }) {
  if (!src) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
        <div style={{ width: size, height: size, borderRadius: '50%', background: '#e2e8f0', color: '#94a3b8', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="user" size={Math.round(size * 0.45)} />
        </div>
        <span className="muted xs">{label}</span>
      </div>
    );
  }
  const full = src.startsWith('data:') || /^https?:\/\//.test(src) ? src : apiUrl(src);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
      <button type="button" title="Click to enlarge" onClick={() => onOpen(full)} style={{ padding: 0, border: '2px solid #fff', borderRadius: '50%', overflow: 'hidden', width: size, height: size, boxShadow: '0 2px 8px rgba(15,23,42,.18)', cursor: 'zoom-in', background: '#e2e8f0', fontFamily: 'inherit' }}>
        <img src={full} alt={label} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
      </button>
      <span className="muted xs">{label}</span>
    </div>
  );
}

function PhotoLightbox({ src, onClose }: { src: string | null; onClose: () => void }) {
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [src, onClose]);
  if (!src) return null;
  return (
    <div role="dialog" aria-modal="true" aria-label="Photo preview" onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, cursor: 'zoom-out' }}>
      <div onClick={(e: { stopPropagation: () => void }) => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, padding: 10, boxShadow: '0 20px 60px rgba(0,0,0,.35)', maxWidth: 'min(92vw, 640px)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}><b style={{ fontSize: 13 }}>Photo preview</b><Btn small variant="ghost" icon="x" onClick={onClose} /></div>
        <img src={src} alt="Photo preview" style={{ display: 'block', maxWidth: '100%', maxHeight: '78vh', borderRadius: 8, objectFit: 'contain' }} />
        <div className="muted xs" style={{ marginTop: 6 }}>Click outside or press Esc to close</div>
      </div>
    </div>
  );
}

// BUG_414 — request title from the stored category / label; section-edit rows
// ("Family & Dependents (section edit)") drop the suffix; camelCase keys are humanized.
function catLabel(c: string, fieldLabel?: string | null): string {
  if (c === 'profile_section') {
    const label = String(fieldLabel || '').replace(/\s*\(section edit\)\s*$/i, '').trim();
    if (label) return label;
  }
  if (CATEGORY_LABELS[c]) return CATEGORY_LABELS[c];
  if (fieldLabel && fieldLabel !== c) return fieldLabel;
  // humanize camelCase field-name fallbacks (firstName → First Name)
  const spaced = c.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

// BUG_440/404 — section-edit requests (experience / family / documents…) carry a
// JSON payload in oldValue / newValue, not a single value. The reviewer's diff
// table must read like the employee's own request page ("3 entries: X, Y, Z")
// instead of a raw JSON blob. Returns null when the row is NOT a section request.
const SECTION_REQUEST_KEYS = new Set(['experience', 'family', 'documents', 'achievements', 'verification', 'health']);
function sectionChangeRows(fieldName: unknown, fieldLabel: unknown, rawOld: unknown, rawNew: unknown): [string, string, string][] | null {
  if (!SECTION_REQUEST_KEYS.has(String(fieldName || ''))) return null;
  const label = String(fieldLabel || fieldName || 'Profile section').replace(/\s*\(section edit\)\s*$/i, '').trim() || 'Profile section';
  const summarize = (raw: unknown): string => {
    if (raw === null || raw === undefined || String(raw).trim() === '') return MISSING;
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!parsed || typeof parsed !== 'object') return 'Recorded details on file';
      const parts: string[] = [];
      const entries: any[] = Array.isArray((parsed as any).entries) ? (parsed as any).entries : [];
      if (entries.length) {
        const names = entries.map((e: any) => e?.name || e?.title || e?.company || '?').filter(Boolean).slice(0, 4).join(', ');
        const count = label === 'Experience & Education'
          ? `${entries.length} employer${entries.length > 1 ? 's' : ''}`
          : `${entries.length} entr${entries.length > 1 ? 'ies' : 'y'}`;
        parts.push(`${count}${names ? `: ${names}` : ''}`);
      }
      const edu: any[] = Array.isArray((parsed as any).educationEntries) ? (parsed as any).educationEntries : [];
      if (edu.length) {
        const degrees = edu.map((q: any) => q?.degree || '?').filter(Boolean).slice(0, 4).join(', ');
        parts.push(`${edu.length} qualification${edu.length > 1 ? 's' : ''}${degrees ? `: ${degrees}` : ''}`);
      }
      if (parts.length) return parts.join(' · ');
      if ((parsed as any).current !== undefined) return 'Recorded details on file';
      return 'Submitted for review';
    } catch {
      return 'Submitted for review';
    }
  };
  return [[label, summarize(rawOld), summarize(rawNew)]];
}

// BUG_440 — both entry points open the same live My Profile request form.
function RedirectToProfileForm() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/my-profile/update-requests?mode=new');
  }, [router]);
  return (
    <Card title="Opening the update request form…">
      <div style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>
        <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
        Redirecting to the full request form (live values on record, dropdown masters and document upload)…
      </div>
    </Card>
  );
}

export default function UpdateRequestsPage() {
  const me = useAuthStore((s) => s.user);
  const myUserId = (me as { id?: string } | null)?.id || '';
  // BUG_480 — role guard: employees landing on this reviewer URL directly are
  // redirected to their own request list. The auth store resolves the role
  // asynchronously (fetchUser) — never redirect on the loading state, or a
  // privileged user would be bounced before their role arrives.
  const router = useRouter();
  const authLoading = useAuthStore((s) => s.isLoading);
  const userRole = (me as { role?: string } | null)?.role || '';
  const isPrivileged = PRIVILEGED_ROLES.includes(userRole);
  const canReviewPhotos = PHOTO_REVIEWER_ROLES.includes(userRole);
  useEffect(() => {
    if (!authLoading && !isPrivileged) router.replace('/my-profile/update-requests');
  }, [authLoading, isPrivileged, router]);
  // BUG_410/411 — deep links (?tab=photos, ?mode=new) are read at render time
  // (notification Review_Link) instead of a window.location effect.
  const searchParams = useSearchParams();
  const [tab, setTab] = useState(searchParams.get('tab') === 'photos' ? 'Photos' : 'All');
  const [sel, setSel] = useState(0);
  const [search] = useState('');
  const [reqs, setReqs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [mode] = useState<string | null>(searchParams.get('mode') === 'new' ? 'new' : null);
  const [decision, setDecision] = useState('');
  const [comments, setComments] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [acting, setActing] = useState(false);
  // ─── Photos tab: profile-photo approval queue (Task 163 follow-up — the
  // notification Review_Link points to /employees/update-requests?tab=photos).
  const [photoReqs, setPhotoReqs] = useState<any[]>([]);
  const [photoMine, setPhotoMine] = useState<any>(null);
  const [photoLoading, setPhotoLoading] = useState(false);
  const [photoActing, setPhotoActing] = useState('');
  // BUG_410 — lightbox for photo thumbnails (request detail + Photos tab)
  const [lightbox, setLightbox] = useState<string | null>(null);

  const fetchReqs = useCallback(() => {
    setLoading(true);
    // BUG_407 — only a successful load replaces the queue; a failed response
    // keeps the list the reviewer already has (never "No update requests").
    // BUG_444 — HR/admin reviewer roles see every request (scope=all); other
    // reviewer roles (e.g. a reporting manager) see exactly the requests whose
    // current approval step is theirs (scope=inbox). The API answers 403 for a
    // non-reviewer asking scope=all, so the queue can never be a mislabelled
    // copy of the viewer's OWN requests.
    const scope = canReviewPhotos ? 'all' : 'inbox';
    fetch(apiUrl(`/api/employees/update-requests?scope=${scope}&limit=50`), { headers: getAuthHeaders() })
      .then(async r => {
        if (!r.ok) { toast('Could not refresh the review queue — showing the list you already have', 'red'); return null; }
        return r.json();
      })
      .then(d => { if (d) setReqs(d.requests || d.data || d.items || []); setLoading(false); })
      .catch(() => setLoading(false));
  }, [canReviewPhotos]);

  const fetchPhotos = useCallback(() => {
    setPhotoLoading(true);
    fetch(apiUrl('/api/employees/avatar-approvals'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { setPhotoReqs(d.pending || []); setPhotoMine(d.mine || null); setPhotoLoading(false); })
      .catch(() => setPhotoLoading(false));
  }, []);

  // Data-load on mount / refresh: the loading flags are set by the loaders
  // themselves before the fetch — a legitimate synchronous setState in an effect.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => { fetchReqs(); }, [fetchReqs, refreshKey]);
  // BUG_411 — the Photos tab count showed 0 until the tab was opened; fetch
  // the approval queue on mount so the badge is always accurate.
  useEffect(() => { fetchPhotos(); }, [fetchPhotos, refreshKey]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Selecting a request resets the reviewer form (event handler, not an effect).
  const selectRow = (i: number) => { setSel(i); setDecision(''); setComments(''); setEffectiveFrom(''); };
  // BUG_411 — re-fetch the photo queue whenever the Photos tab is opened.
  const changeTab = (t: string) => { setTab(t); setSel(0); if (t === 'Photos') fetchPhotos(); };

  const reviewPhoto = async (employeeId: string, action: 'approve' | 'reject') => {
    setPhotoActing(`${employeeId}:${action}`);
    try {
      const res = await fetch(apiUrl('/api/employees/avatar-approvals'), {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ employeeId, action, comment: action === 'approve' ? 'Approved from photo queue' : 'Rejected from photo queue' }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${d.error || res.statusText}`, 'red'); return; }
      toast(action === 'approve' ? 'Photo approved · now visible to everyone' : 'Photo rejected · employee notified');
      fetchPhotos();
      setRefreshKey(k => k + 1);
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setPhotoActing(''); }
  };

  const norm = useMemo(() => reqs.map((r: any) => {
    const empName = fmtName(r.employee || r);
    // BUG_414 — employee ID only (never the request UUID as a stand-in); the
    // department is optional and dropped from the sub-text when empty.
    const empId = r.employee?.employeeId || r.employeeId || '';
    const empDept = r.employee?.department?.name || r.department || '';
    const ref = `REQ-${String(r.id || '').slice(-6).toUpperCase()}`;
    // The API stores changes as individual field requests (fieldName + oldValue + newValue)
    // Map them to the [field, oldVal, newVal] tuple format the UI expects
    // BUG_383 — missing values read "Not provided"; BUG_409/410 — photo rows keep
    // the raw image values on photoOld / photoNew so the detail can render thumbnails.
    const photo = isPhotoRequest(r);
    // BUG_306 — mask bank account numbers in every change row.
    // BUG_440 — section-edit rows summarize their JSON payload; photo rows keep
    // friendly labels (the images themselves render as thumbnails in the detail).
    const sectionRows = sectionChangeRows(r.fieldName, r.fieldLabel, r.oldValue, r.newValue);
    const changes = photo
      ? [['Profile Photo', 'Current photo', 'Submitted photo']]
      : sectionRows
        ? sectionRows
        : r.fieldName
          ? [[r.fieldLabel || r.fieldName, diffValue(r.fieldName, r.fieldLabel, r.oldValue), diffValue(r.fieldName, r.fieldLabel, r.newValue)]]
          : Array.isArray(r.changes)
            ? r.changes.map((c: any) => Array.isArray(c)
              ? c
              : [c.field || c.fieldName, diffValue(c.field || c.fieldName, c.fieldLabel, c.oldValue ?? c.old), diffValue(c.field || c.fieldName, c.fieldLabel, c.newValue ?? c.new)])
            : [];
    return {
      id: r.id,
      ref,
      emp: { name: empName, id: empId, dept: empDept },
      cat: photo ? 'Profile Photo' : catLabel(r.category || r.type || r.fieldName || '', r.fieldLabel),
      date: fmtDate(r.requestedAt || r.createdAt || r.date),
      // BUG_445 — one status vocabulary: Pending | Approved | Rejected |
      // Withdrawn | Auto-applied (+ Draft / Needs correction).
      s: statusLabel(r),
      major: photo || r.majorChange || r.requiresApproval || r.currentTier > 0 || false,
      changes,
      isPhoto: photo,
      photoOld: photo ? (r.oldValue || null) : null,
      photoNew: photo ? (r.newValue || null) : null,
      doc: r.documentId || r.supportingDocument || r.document || r.doc || '',
      remarks: r.reason || r.remarks || '',
      // BUG_403: carry the requester so own requests render read-only.
      requestedById: r.requestedById || '',
      // BUG_444 — the approver the CURRENT tier is assigned to (the same step the
      // PATCH API checks): drives the reviewer panel together with the role.
      curTierApproverId: (() => {
        const steps: any[] = Array.isArray(r.approvalSteps) ? r.approvalSteps : [];
        const cur = steps.find((s) => s && s.tier === (Number(r.currentTier) || 1) && s.status === 'pending');
        return cur?.approverUserId || '';
      })(),
      // BUG_404 — reviewer + decision date from the API (reviewedBy / reviewedAt).
      reviewer: r.reviewedBy ? (r.reviewedBy.name || r.reviewedBy.email || null) : null,
      decisionAt: r.reviewedAt ? fmtDate(r.reviewedAt) : '',
      comment: r.approverComments || r.comment || '',
    };
  }), [reqs]);

  const counts = useMemo(() => ({ Pending: norm.filter(r => r.s === 'Pending').length, Applied: norm.filter(r => r.s === 'Auto-applied').length, Approved: norm.filter(r => r.s === 'Approved').length, Rejected: norm.filter(r => r.s === 'Rejected').length, Withdrawn: norm.filter(r => r.s === 'Withdrawn').length, All: norm.length }), [norm]);
  const list = useMemo(() => { let r = norm; if (tab !== 'All') r = r.filter(x => x.s === tab); if (search.trim()) { const q = search.toLowerCase(); r = r.filter(x => `${x.emp.name} ${x.cat}`.toLowerCase().includes(q)); } return r; }, [norm, tab, search]);
  const r = list[sel] || list[0];
  // BUG_403/443/444 — buttons depend ONLY on (a) the signed-in user's
  // relation to THIS request and (b) its status — the same rule for every row:
  //   • the requester (even when they are an admin) sees Withdraw while the
  //     request is Pending / Draft and nothing else — never Approve / Reject;
  //   • anyone else with a reviewer role sees Approve / Reject / Send back with
  //     Effective From + comments while Pending — never Withdraw;
  //   • every other status is read-only.
  const isOwn = !!(r && r.requestedById && myUserId && r.requestedById === myUserId);
  const isOwnOpenRequest = isOwn && ['Pending', 'Draft'].includes(r.s);
  // BUG_444 — the reviewer panel mirrors the PATCH API's eligibility rule exactly:
  // an HR/admin reviewer role, or the approver the CURRENT tier is assigned to
  // (never the requester, whatever their role; photo requests have no steps and
  // are reviewed by HR/admin only). A manager who is not the assigned approver no
  // longer sees Approve / Reject buttons that the API would refuse with 403.
  const isAssignedApprover = !!r && !!myUserId && r.curTierApproverId === myUserId;
  const canReview = !!r && r.s === 'Pending' && !isOwn && (canReviewPhotos || (!r.isPhoto && isAssignedApprover));

  const DECISIONS = ['Approve', 'Reject', 'Send back'];
  const submitDecision = async () => {
    if (!r) return;
    if (!decision) { toast('Please select a decision', 'red'); return; }
    if (decision !== 'Approve' && !comments.trim()) { toast(`${decision === 'Reject' ? 'A rejection reason' : 'Correction remarks'} are required`, 'red'); return; }
    // BUG_389 — Effective From is dd/mm/yyyy (optional, validated).
    const eff = normalizeDmy(effectiveFrom);
    if (eff === null) { toast('Effective From must be a valid date in dd/mm/yyyy format', 'red'); return; }
    const action = decision === 'Approve' ? 'approve' : decision === 'Reject' ? 'reject' : 'send_back';
    setActing(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/update-requests/${r.id}`), { method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ action, comments, effectiveFrom: eff }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); toast(`Failed: ${d.error || res.statusText}`, 'red'); return; }
      toast(decision === 'Approve' ? 'Approved · employee record updated' : decision === 'Reject' ? 'Rejected · employee notified' : 'Sent back for correction · employee notified');
      setDecision(''); setComments(''); setEffectiveFrom(''); setRefreshKey(k => k + 1);
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); } finally { setActing(false); }
  };

  // BUG_480 — non-privileged viewers (and the pre-hydration render) see a
  // neutral placeholder with no reviewer copy. The redirect fires once the
  // session role has resolved (guard effect above).
  if (!isPrivileged) {
    return (
      <div className="content-in">
        <Card>
          <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
            Redirecting to your requests…
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="content-in">
      <PageHeader icon="inbox" title="Update Requests" sub="Review employee profile change requests — approve, reject or send back with comments"
        actions={<Btn icon="refresh" onClick={() => setRefreshKey(k => k + 1)}>Refresh</Btn>} />
      <div className="info-b a mb12"><Icon name="shield" size={15} /><div><b>Review queue.</b> Requests marked HR need proof and approval before they touch the employee master; low-risk details apply automatically. Raise your own changes from My Profile → Update Requests.</div></div>
      {/* BUG_440 — one update-request form for both entry points. The old local
          form showed '—' for every current value, accepted free text for
          master-data fields and posted display labels as fieldName (which the
          API rejected with 'Unknown field', so Submit always failed — BUG_406
          / BUG_407). It is retired: route to the My Profile form which loads
          real values, masters-backed dropdowns and dd/mm/yyyy date inputs. */}
      {mode === 'new' ? (
        <RedirectToProfileForm />
      ) : (
        <>
          <Tabs tabs={[['All', counts.All], ['Pending', counts.Pending], ['Photos', photoReqs.length], ['Auto-applied', counts.Applied], ['Approved', counts.Approved], ['Rejected', counts.Rejected], ['Withdrawn', counts.Withdrawn]]} value={tab} onChange={changeTab} />
          {tab === 'Photos' ? (
            photoLoading ? (
              <Card><div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading photo approvals…</div></Card>
            ) : (
              <>
                {photoMine && photoMine.pending && (
                  <div className="info-b a mb12"><Icon name="clock" size={15} /><div><b>Your new photo is waiting for HR approval.</b> It is visible to you but not to others until approved.</div></div>
                )}
                {photoReqs.length === 0 ? (
                  <Card><div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><Icon name="userCheck" size={26} style={{ opacity: 0.4, marginBottom: 8 }} /><div>No photos waiting for approval.</div><div style={{ fontSize: 11 }}>When an employee submits a new profile photo it appears here.</div></div></Card>
                ) : (
                  <div className="ph-approve-grid">
                    {photoReqs.map((p: any) => (
                      <Card key={p.employeeId} title={p.name || p.email || 'Employee'} sub={`${p.employeeCode || ''}${p.department ? ` · ${p.department}` : ''}${p.designation ? ` · ${p.designation}` : ''}`}
                        actions={<Badge tone="amber">Pending</Badge>}>
                        <div className="ph-cmp">
                          <div className="ph-cmp-c">
                            <span className="ph-lbl">Current</span>
                            {p.currentAvatar
                              ? <img src={p.currentAvatar.startsWith('data:') ? p.currentAvatar : apiUrl(`/api/employees/${p.employeeId}/photo`)} alt="current" title="Click to enlarge" onClick={() => setLightbox(p.currentAvatar.startsWith('data:') ? p.currentAvatar : apiUrl(`/api/employees/${p.employeeId}/photo`))} style={{ cursor: 'zoom-in' }} />
                              : <Avatar name={p.name} size={84} />}
                          </div>
                          <Icon name="right" size={18} style={{ color: '#94a3b8' }} />
                          <div className="ph-cmp-c">
                            <span className="ph-lbl">Submitted</span>
                            <img src={p.pendingAvatar} alt="pending" title="Click to enlarge" onClick={() => setLightbox(p.pendingAvatar)} style={{ cursor: 'zoom-in' }} />
                          </div>
                        </div>
                        <div className="muted xs" style={{ marginBottom: 10 }}>Submitted {fmtDate(p.submittedAt)} · {p.email || '—'}</div>
                        {/* BUG_480 — review buttons only for roles the avatar-approvals
                            POST accepts; the scoped queue can surface the viewer's own
                            pending photo (e.g. a manager), and POST would 403 for them. */}
                        {canReviewPhotos && (
                          <div className="row g8">
                            <Btn icon="x" disabled={!!photoActing} onClick={() => reviewPhoto(p.employeeId, 'reject')}>Reject</Btn>
                            <Btn variant="primary" icon="check" disabled={!!photoActing} onClick={() => reviewPhoto(p.employeeId, 'approve')}>{photoActing === `${p.employeeId}:approve` ? 'Approving…' : 'Approve photo'}</Btn>
                          </div>
                        )}
                      </Card>
                    ))}
                  </div>
                )}
              </>
            )
          ) : loading ? (
            <Card><div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading requests…</div></Card>
          ) : list.length === 0 ? (
            <Card><div style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}><Icon name="inbox" size={26} style={{ opacity: 0.4, marginBottom: 8 }} /><div>No update requests.</div><div style={{ fontSize: 11 }}>Employee-submitted profile changes will appear here.</div></div></Card>
          ) : (
            <div className="cols-split">
              <Card pad={false}>
                <div className="req-list">
                  {list.map((q, i) => (
                    <div key={q.id || i} className={`req ${sel === i ? 'on' : ''}`} onClick={() => selectRow(i)}>
                      <Avatar name={q.emp.name} size={34} />
                      <div className="f1">
                        {/* BUG_414 — employee name, employee ID, section, field count and a short ref — no empty "—" */}
                        <div className="row jb"><b>{q.emp.name}{q.emp.id ? ` · ${q.emp.id}` : ''}</b><span className="muted xs">{q.date}</span></div>
                        <div className="row jb mt4">
                          <span className="muted xs">{q.cat} · {q.changes.length} field{q.changes.length > 1 ? 's' : ''} · {q.ref}</span>
                          <div className="row g6">{q.major && <span className="appr-badge"><Icon name="shield" size={10} />HR</span>}<Status s={q.s} /></div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
              {r && (
                <Card title={`${r.cat} change request`}
                  sub={[r.emp.name, r.emp.id, r.emp.dept, `${r.changes.length} field${r.changes.length > 1 ? 's' : ''}`, `submitted ${r.date}`, r.ref].filter(Boolean).join(' · ')}
                  actions={<div className="row g6">{r.major && <span className="appr-badge"><Icon name="shield" size={10} />Requires HR approval</span>}<Status s={r.s} /></div>}>
                  {r.isPhoto ? (
                    /* BUG_410 — old / new photo thumbnails, click to enlarge */
                    <table className="diff"><thead><tr><th>Field</th><th>Current Value</th><th>Requested Value</th></tr></thead>
                      <tbody>
                        <tr>
                          <td className="strong">Profile Photo</td>
                          <td><PhotoThumb src={r.photoOld} label={r.photoOld ? 'Current photo' : 'No photo on record'} size={72} onOpen={setLightbox} /></td>
                          <td className="new"><PhotoThumb src={r.photoNew} label={r.photoNew ? 'Submitted photo' : MISSING} size={72} onOpen={setLightbox} /></td>
                        </tr>
                      </tbody>
                    </table>
                  ) : (
                    <table className="diff"><thead><tr><th>Field</th><th>Current Value</th><th>Requested Value</th></tr></thead>
                      <tbody>{r.changes.length > 0 ? r.changes.map((c: any, i: number) => <tr key={i}><td className="strong">{c[0]}</td><td><s>{c[1]}</s></td><td className="new">{c[2]}</td></tr>) : <tr><td colSpan={3} style={{ color: '#94a3b8', textAlign: 'center' }}>No field-level changes recorded.</td></tr>}</tbody>
                    </table>
                  )}
                  {r.doc && <div className="att"><Icon name="paperclip" size={14} />Supporting document: <a>{r.doc}</a><Btn small variant="ghost" icon="eye">Preview</Btn></div>}
                  <Section title="Employee remarks"><div className="quote">{r.remarks || 'No remarks provided.'}</div></Section>
                  {/* BUG_404 — who decided and when (reviewedAt = approvedAt, else appliedAt) */}
                  {(r.reviewer || r.decisionAt) && (
                    <Section title="Reviewer decision" right={r.decisionAt && <span className="muted xs">Decided on <b>{r.decisionAt}</b></span>}>
                      <div className="row g10" style={{ alignItems: 'flex-start' }}>
                        {r.reviewer && <Avatar name={r.reviewer} size={28} />}
                        <div>
                          <b style={{ fontSize: 13 }}>{r.reviewer || 'System'}</b> <Status s={r.s} />
                          <div className="muted xs">{r.comment || 'No comments recorded.'}</div>
                        </div>
                      </div>
                    </Section>
                  )}
                  {/* BUG_403/443/444 — reviewer panel ONLY for a non-own Pending
                      request: Approve / Reject / Send back + Effective From +
                      comments. The requester never sees it, whatever their role. */}
                  {canReview && (
                    <Section title="Reviewer action"
                      right={<span className="muted xs">{r.major ? 'Major change — needs HR approval' : 'Applies on approval'}</span>}>
                      <Grid cols={2}>
                        <Field label="Decision" req>
                          {/* Photo requests have no approval steps, so only HR/admin roles may send them back (the API enforces the same rule). */}
                          <Radio options={r.isPhoto && !canReviewPhotos ? ['Approve', 'Reject'] : DECISIONS} def={decision} onChange={(v: string) => setDecision(v)} />
                        </Field>
                        <Field label="Effective From (optional)" hint="dd/mm/yyyy">
                          <Input inputMode="numeric" value={effectiveFrom} onChange={(e: any) => setEffectiveFrom(e.target.value)} placeholder="dd/mm/yyyy" aria-invalid={normalizeDmy(effectiveFrom) === null} style={normalizeDmy(effectiveFrom) === null ? { borderColor: '#dc2626' } : undefined} />
                        </Field>
                        <Field label="Reviewer Comments" span={2} req={decision === 'Reject' || decision === 'Send back'}><Textarea value={comments} onChange={(e: any) => setComments(e.target.value)} placeholder={decision === 'Send back' ? 'What must the employee correct?' : 'Add a comment visible to the employee (required when rejecting)'} /></Field>
                      </Grid>
                    </Section>
                  )}
                  {isOwnOpenRequest && (
                    <div className="info-b a mt12"><Icon name="info" size={15} /><div><b>This is your own request.</b> It is read-only for you — {r.s === 'Draft' ? 'submit it from My update requests' : 'HR or your reporting manager acts on it'}; you can withdraw it below.</div></div>
                  )}
                  {r.s === 'Auto-applied' && (
                    <div className="info-b g mt12"><Icon name="check" size={15} /><div><b>Auto-applied (low-risk).</b> The employee&apos;s own low-risk change was written straight to the employee record — no reviewer decision was pending.</div></div>
                  )}
                  {r.s === 'Approved' && (
                    <div className="info-b g mt12"><Icon name="check" size={15} /><div><b>Approved by a reviewer.</b> The change has been written to the employee record{r.decisionAt ? ` (decision ${r.decisionAt})` : ''}.</div></div>
                  )}
                  {r.s === 'Withdrawn' && (
                    <div className="info-b a mt12"><Icon name="info" size={15} /><div><b>Withdrawn by the requester.</b> It left the pending queue; nothing was changed on the record.</div></div>
                  )}
                  <div className="ffoot">
                    <span className="muted xs">{isOwnOpenRequest ? 'You can withdraw while no reviewer has acted on it' : r.s === 'Pending' ? (r.major ? 'Major change — only HR can approve' : 'Low-risk change — applies on approval') : ['Approved', 'Rejected', 'Withdrawn', 'Auto-applied'].includes(r.s) ? 'This request has been finalized.' : ''}</span>
                    <div className="row g8">
                      {/* BUG_405/446 — Withdraw: requester only, Pending (or draft) only; never on an applied / approved / rejected row. */}
                      {isOwnOpenRequest ? (
                        <Btn disabled={acting} onClick={async () => {
                          setActing(true);
                          try {
                            const res = await fetch(apiUrl(`/api/employees/update-requests/${r.id}`), { method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ action: 'cancel', comments: 'Withdrawn by employee' }) });
                            if (!res.ok) { const d = await res.json().catch(() => ({})); toast(`Could not withdraw: ${d.error || res.statusText}`, 'red'); return; }
                            toast('Request withdrawn — removed from the pending queue');
                            setRefreshKey(k => k + 1);
                          } catch { toast('Withdraw failed — please try again', 'red'); } finally { setActing(false); }
                        }}>Withdraw Request</Btn>
                      ) : canReview ? (
                        <Btn variant="primary" icon="check" disabled={acting || !decision} onClick={submitDecision}>{acting ? 'Submitting…' : decision === 'Reject' ? 'Reject' : decision === 'Send back' ? 'Send back' : 'Approve'}</Btn>
                      ) : null}
                    </div>
                  </div>
                </Card>
              )}
            </div>
          )}
        </>
      )}
      <PhotoLightbox src={lightbox} onClose={() => setLightbox(null)} />
    </div>
  );
}
