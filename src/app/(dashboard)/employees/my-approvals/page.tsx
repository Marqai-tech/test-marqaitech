/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: employee / API payloads are consumed as any (kept surgical; no runtime change) */
'use client';
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Field, Textarea,
  Section, Tabs, Stat, SearchBox, Timeline, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../emp-styles.css';
// HRMS_BUG_285 — shared exit-survey questions + answer formatting for the Exit Survey section
import { EXIT_SURVEY_QUESTIONS, exitSurveyAnswerText } from '@/lib/exit-survey';
// HRMS_BUG_299 — promotion parameter ratings label
import { RATING_LABELS } from '@/lib/promotion-rating';

// ─── BUG_408 — readable summary rows for profile-update requests ─────────────
const SECTION_REQUEST_KEYS = ['experience', 'family', 'documents', 'achievements', 'verification', 'health'];

function humanizeKey(k: string): string {
  const spaced = String(k || '').replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : '—';
}

/** Section payloads / photos are summarised instead of dumping raw JSON or data URLs. */
function requestValueText(r: { fieldName?: string | null }, v: string | null | undefined): string {
  if (r.fieldName === 'profilePhoto') return v ? 'Photo' : 'No photo';
  if (SECTION_REQUEST_KEYS.includes(String(r.fieldName))) {
    try {
      const parsed = typeof v === 'string' ? JSON.parse(v) : v;
      const n = Array.isArray(parsed?.entries) ? parsed.entries.length : 0;
      return n ? `${n} entr${n > 1 ? 'ies' : 'y'}` : 'Not provided';
    } catch { return 'Not provided'; }
  }
  return v ? String(v) : 'Not provided';
}

function categoryText(c: string): string {
  if (!c) return 'Profile Update';
  const known: Record<string, string> = {
    personal: 'Personal Details', contact: 'Contact & Address', employment: 'Job & Employment', financial: 'Bank Details',
    kyc: 'Identification & KYC', system: 'HR-owned record', profile_section: 'Profile section', profile_photo: 'Profile Photo',
  };
  return known[c] || humanizeKey(c);
}

const TYPE_META: Record<string, { ic: string; tone: string }> = {
  'Resignation': { ic: 'logout', tone: 'red' },
  'Transfer': { ic: 'transfer', tone: 'blue' },
  'Termination': { ic: 'userX', tone: 'red' },
  'Probation Confirmation': { ic: 'userCheck', tone: 'green' },
  'Probation Extension': { ic: 'clock', tone: 'amber' },
  'Employee Activation': { ic: 'userCheck', tone: 'green' },
  'Profile Update': { ic: 'edit', tone: 'gray' },
  'Leave Request': { ic: 'calendar', tone: 'blue' },
};
const LIFECYCLE_TYPES = ['Resignation', 'Transfer', 'Termination', 'Probation Confirmation', 'Probation Extension', 'Employee Activation', 'Profile Update'];

/* HRMS_BUG_268 — the proxy's "On behalf of others" tab (requests routed to the user as proxy). */
const ON_BEHALF_TAB = 'On behalf of others';

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtDateTime(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/* BUG_523 — engine request type → display label (mirrors the API's typeLabel). */
const ENGINE_LABELS: Record<string, string> = {
  transfer: 'Transfer',
  update_profile: 'Profile Update',
  probation_confirmation: 'Probation Confirmation',
  termination: 'Termination',
  resignation: 'Resignation',
  employee_activation: 'Employee Activation',
  // HRMS_BUG_575 — Promotion chains run on the engine.
  promotion: 'Promotion',
};

/* BUG_527 — History tab status chips (engine status → label + badge tone). */
const HIST_STATUS: Record<string, [string, string]> = {
  in_progress: ['Pending', 'amber'],
  approved: ['Approved', 'green'],
  rejected: ['Rejected', 'red'],
  cancelled: ['Cancelled', 'gray'],
};

/* HRMS_BUG_566 — tier snapshot (approvalTiers JSONB) → chain rows when the
   server sent no `chain` (legacy rows); never a fabricated "HR Admin" level. */
function asTiers(raw: unknown): any[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((t) => Boolean(t) && typeof t === "object" && typeof (t as any).approverType === "string");
}

/* BUG_527 — per-step status label + chip colour. */
const STEP_STATUS: Record<string, [string, string]> = {
  pending: ['Awaiting decision', '#16a34a'],
  waiting: ['Waiting', '#94a3b8'],
  approved: ['Approved', '#16a34a'],
  rejected: ['Rejected', '#dc2626'],
  skipped: ['Skipped', '#f59e0b'],
};

export default function MyApprovalsPage() {
  const router = useRouter();
  // Assignment-driven access: the consolidated endpoint decides whether the
  // logged-in user is an approver in any active approval workflow and returns
  // ONLY the request types assigned to them (src/lib/approvalScopes.ts).
  const [access, setAccess] = useState<'loading' | 'allowed' | 'restricted'>('loading');
  // HRMS_BUG_268 — proxy-only visitors (no workflow assignment) still get the "On behalf of others" tab
  const [proxyOnly, setProxyOnly] = useState(false);
  const searchParams = useSearchParams();
  const [assignedTypes, setAssignedTypes] = useState<string[]>(LIFECYCLE_TYPES);
  // HRMS_BUG_268 — the proxy notification deep-links to ?tab=on-behalf; the tab
  // is derived from the URL until the user picks another one (no effect needed).
  const [tabChoice, setTabChoice] = useState<string | null>(null);
  const tab = tabChoice ?? (searchParams?.get('tab') === 'on-behalf' ? ON_BEHALF_TAB : 'Assigned to me');
  const setTab = setTabChoice;
  const [typeFilter, setTypeFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [selId, setSelId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<any[]>([]);
  // BUG_312 — decision in flight: disables the action buttons + prevents double submits
  const [decidingId, setDecidingId] = useState<string | null>(null);
  // BUG_527 — History tab state (engine-driven approval history)
  const [histItems, setHistItems] = useState<any[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [histLoaded, setHistLoaded] = useState(false);
  const [histType, setHistType] = useState('All');
  const [histStatus, setHistStatus] = useState('All');
  const [histSel, setHistSel] = useState<string | null>(null);

  const loadInbox = useCallback(() => {
    const h = getAuthHeaders();
    fetch(apiUrl('/api/employees/my-approvals'), { headers: h })
      .then(r => r.json())
      .then((d) => {
        if (!d || d.allowed !== true) { setAccess('restricted'); setLoading(false); return; }
        setAccess('allowed');
        setProxyOnly(!!d.proxyOnly);
        if (d.proxyOnly) setTab(ON_BEHALF_TAB);
        const labels = (d.types || []).map((t: { label?: string }) => t.label).filter(Boolean) as string[];
        // Probation rows can surface as 'Probation Confirmation' OR 'Probation
        // Extension' — both belong to the probation_confirmation workflow.
        if (labels.includes('Probation Confirmation') && !labels.includes('Probation Extension')) labels.push('Probation Extension');
        if (labels.length) setAssignedTypes(labels);
        const all: any[] = [];
        // Profile Update Requests — only the ones on MY current approval turn
        // (later-tier steps are pre-created pending; the endpoint filters those
        // into Upcoming via curLevel, decided ones land in Completed)
        (d.updateRequests || []).forEach((r: any) => {
          const emp = r.employee || {};
          const pend = (r.approvalSteps || []).filter((s: any) => s.status === 'pending').sort((a: any, b: any) => (a.tier || 0) - (b.tier || 0));
          all.push({
            // BUG_527 — readable REQ-nnn reference; the raw id stays on raw.id for the decision call
            id: r.requestNo || r.id || 'UR-' + Math.random().toString(36).slice(2, 8),
            type: 'Profile Update',
            // BUG_445/446 — one status vocabulary: a withdrawn request reads
            // "Withdrawn" in the Completed tab too (never the raw 'cancelled').
            status: r.status === 'cancelled' ? 'Withdrawn' : r.status === 'applied' ? 'Auto-applied' : r.status === 'needs_correction' ? 'Needs correction' : r.status === 'draft' ? 'Draft' : (r.status || 'Pending'),
            empName: `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || '—',
            empId: emp.employeeId || '',
            empDesig: emp.designation?.title || '—',
            empDept: emp.department?.name || '—',
            raisedBy: r.submittedBy || r.employee?.firstName || '—',
            raisedOn: fmtDate(r.createdAt),
            // BUG_408 — field LABEL and old → new instead of the raw column name
            summary: [
              ['Category', categoryText(r.category)],
              ['Field', r.fieldLabel || humanizeKey(r.fieldName)],
              ['Change', `${requestValueText(r, r.oldValue)} → ${requestValueText(r, r.newValue)}`],
            ],
            reason: r.reason || '—',
            stages: (r.approvalSteps || []).map((s: any) => ({
              name: s.approverName || s.approverType || 'Approver',
              approvers: [{ name: s.approverName || '—', status: s.status || 'pending', at: s.actedAt ? fmtDate(s.actedAt) : '', comment: s.comments || '' }],
            })),
            curLevel: pend.length ? (pend[0].tier || 1) - 1 : 0,
            raw: r,
            apiType: 'update-request',
          });
        });
        // Probation
        (d.probations || []).forEach((r: any) => {
          const emp = r.employee || {};
          all.push({
            id: r.requestNo || r.id || 'PB-' + Math.random().toString(36).slice(2, 8),
            type: r.status === 'extended' ? 'Probation Extension' : 'Probation Confirmation',
            // HRMS_BUG_595 — server bucket: 'acted' = I decided at an earlier level and the
            // request now waits at a later level → Completed tab as In Progress (no action buttons)
            // QA cycle E — the API writes 'completed' for a confirmed review (never 'confirmed');
            // without that branch a decided review fell to 'Pending' and stayed in "Assigned to me".
            status: r.status === 'pending' ? (r._bucket === 'acted' ? 'In Progress' : 'Pending') : r.status === 'completed' || r.status === 'confirmed' ? 'Approved' : r.status === 'rejected' ? 'Rejected' : 'Pending',
            empName: `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || r.employeeName || '—',
            empId: emp.employeeId || r.employeeCode || '',
            empDesig: emp.designation?.title || r.designation || '—',
            empDept: emp.department?.name || r.department || '—',
            raisedBy: r.submittedBy || '—',
            raisedOn: fmtDate(r.createdAt),
            summary: [['Start', fmtDate(r.startDate || r.probationStart)], ['End', fmtDate(r.endDate || r.probationEnd)], ['Period', (r.probationPeriod ? r.probationPeriod + ' months' : '—')]],
            reason: r.recommendation || r.notes || '—',
            stages: (r.chain || [{ tier: 1, approverName: 'HR Admin', status: r.status === 'pending' ? 'pending' : 'approved' }]).map((c: any) => ({
              // ApprovalDetail prefixes the timeline with "Level N:" itself
              name: c.approverName || 'Approver',
              approvers: [{ name: c.approverName || '—', status: c.status || 'pending', at: '', comment: '' }],
            })),
            // BUG_523 — the queue bucket comes from the server (current tier audience)
            curLevel: (r.status === 'pending' || r.status === 'in_progress') ? (r._bucket === 'upcoming' ? 1 : 0) : 0,
            bucket: r._bucket,
            raw: r,
            apiType: 'probation',
          });
        });
        // Transfer
        (d.transfers || []).forEach((r: any) => {
          all.push({
            id: r.requestNo || r.id || 'TR-' + Math.random().toString(36).slice(2, 8),
            type: 'Transfer',
            // HRMS_BUG_595 — server bucket: 'acted' = I decided at an earlier level and the request now
            // waits at a later level → Completed tab as In Progress (no action buttons); 'upcoming' → Upcoming
            status: r.status === 'pending' ? (r._bucket === 'acted' ? 'In Progress' : 'Pending') : r.status === 'approved' ? 'Approved' : r.status === 'rejected' ? 'Rejected' : 'Pending',
            empName: r.employeeName || `${r.employee?.firstName || ''} ${r.employee?.lastName || ''}`.trim() || '—',
            empId: r.employeeCode || r.employee?.employeeId || '',
            empDesig: r.newDesignation || r.designation || '—',
            empDept: r.newDepartment || r.department || '—',
            raisedBy: r.submittedBy || '—',
            raisedOn: fmtDate(r.createdAt || r.transferDate),
            summary: [['From', r.currentDepartment || r.department || '—'], ['To', r.newDepartment || '—'], ['Effective', fmtDate(r.transferDate || r.effectiveDate)]],
            reason: r.reason || r.transferReason || '—',
            stages: (r.chain || [{ tier: 1, approverName: 'HR Admin', status: r.status === 'pending' ? 'pending' : 'approved' }]).map((c: any) => ({
              name: c.approverName || 'Approver',
              approvers: [{ name: c.approverName || '—', status: c.status || 'pending', at: '', comment: '' }],
            })),
            // BUG_523 — the queue bucket comes from the server (current tier audience)
            curLevel: r.status === 'pending' ? (r._bucket === 'upcoming' ? 1 : 0) : 0,
            bucket: r._bucket,
            raw: r,
            apiType: 'transfer',
          });
        });
        // Termination
        // HRMS_BUG_566 — full detail: requester, employee ID, department, designation, type,
        // effective / last working day, notice served, justification text + attachment, and the
        // configured chain with each level's status (waiting / awaiting decision / approved / rejected).
        (d.terminations || []).forEach((r: any) => {
          all.push({
            id: r.requestNo || r.id || 'TM-' + Math.random().toString(36).slice(2, 8),
            type: 'Termination',
// HRMS_BUG_595 — server bucket: 'acted' = I decided at an earlier level and the request now
// waits at a later level → Completed tab as In Progress (no action buttons); 'upcoming' → Upcoming
            status: r.status === 'pending' ? (r._bucket === 'acted' ? 'In Progress' : 'Pending') : r.status === 'approved' ? 'Approved' : r.status === 'rejected' ? 'Rejected' : r.status === 'completed' ? 'Approved' : r.status === 'revoked' ? 'Revoked' : 'Pending',
            empName: r.employeeName || `${r.employee?.firstName || ''} ${r.employee?.lastName || ''}`.trim() || '—',
            empId: r.employeeCode || r.employee?.employeeId || '—',
            empDesig: r.designation || '—',
            empDept: r.department || '—',
            // BUG_311 — raised-by name resolved from submittedById (join User)
            raisedBy: r.submittedBy || 'HR / administrator',
            raisedOn: fmtDate(r.createdAt || r.terminationDate),
            summary: [
              ['Type', r.terminationType || '—'],
              // termination: remove Last Working Day field + revoke flow — the request carries ONE
              // date; show it once (legacy rows with a distinct last working day still show both)
              ...(fmtDate(r.lastWorkingDate || r.terminationDate) === fmtDate(r.terminationDate)
                ? [['Termination date', fmtDate(r.terminationDate)]]
                : [['Effective date', fmtDate(r.terminationDate)], ['Last working day', fmtDate(r.lastWorkingDate)]]),
              ['Notice served', r.noticePeriodServed ? 'Yes' : 'No'],
              ['Attachment', r.attachmentName || '—'],
            ],
            reason: r.detailedReason ? `${r.reasonCategory ? `${r.reasonCategory} — ` : ''}${r.detailedReason}` : (r.reasonCategory || '—'),
            stages: (r.chain || asTiers(r.approvalTiers) || []).map((c: any) => ({
              name: c.approverName || 'Approver',
              status: c.status || 'pending',
              actedAt: c.actedAt ? fmtDateTime(c.actedAt) : '',
              comment: c.comment || '',
              approvers: [{ name: c.approverName || '—', status: c.status || 'pending', at: c.actedAt ? fmtDate(c.actedAt) : '', comment: c.comment || '' }],
            })),
            // BUG_523 — the queue bucket comes from the server (current tier audience)
            curLevel: r.status === 'pending' ? (r._bucket === 'upcoming' ? 1 : 0) : 0,
            bucket: r._bucket,
            raw: r,
            apiType: 'termination',
          });
        });
        // Resignation
        (d.resignations || []).forEach((r: any) => {
          all.push({
            id: r.requestNo || r.id || 'RS-' + Math.random().toString(36).slice(2, 8),
            type: 'Resignation',
// HRMS_BUG_595 — server bucket: 'acted' = I decided at an earlier level and the request now
// waits at a later level → Completed tab as In Progress (no action buttons); 'upcoming' → Upcoming
            status: r.status === 'pending' || r.status === 'pending_approval' ? (r._bucket === 'acted' ? 'In Progress' : 'Pending') : r.status === 'approved' || r.status === 'notice_period' ? 'Approved' : r.status === 'rejected' ? 'Rejected' : 'Pending',
            empName: r.employeeName || `${r.employee?.firstName || ''} ${r.employee?.lastName || ''}`.trim() || '—',
            empId: r.employeeCode || r.employee?.employeeId || '—',
            empDesig: r.designation || '—',
            empDept: r.department || '—',
            // BUG_311 — raised-by: the submitter when HR filed it, else the employee
            raisedBy: r.submittedBy || r.employeeName || '—',
            raisedOn: fmtDate(r.createdAt || r.resignationDate),
            summary: [['Resignation date', fmtDate(r.resignationDate)], ['Notice', (r.noticePeriodDays || 30) + ' days'], ['Last working day', fmtDate(r.lastWorkingDate)], ['Reason', r.reasonCategory || '—'], ['Attachment', r.attachmentName || '—']],
            reason: r.detailedReason || r.reasonCategory || '—',
            // HRMS_BUG_285 — Exit Survey (answers, detailed reason, attachment) rendered in the detail panel
            survey: r.exitSurvey || null,
            stages: (r.chain || asTiers(r.approvalTiers) || []).map((c: any) => ({
              name: c.approverName || 'Approver',
              status: c.status || 'pending',
              // HRMS_BUG_282 — who decided this level (name), when, and their remarks
              actedBy: c.actedBy || '',
              actedAt: c.actedAt ? fmtDateTime(c.actedAt) : '',
              comment: c.comment || '',
              approvers: [{ name: c.approverName || '—', status: c.status || 'pending', at: c.actedAt ? fmtDate(c.actedAt) : '', comment: c.comment || '' }],
            })),
            // BUG_523 — the queue bucket comes from the server (current tier audience)
            curLevel: (r.status === 'pending' || r.status === 'pending_approval') ? (r._bucket === 'upcoming' ? 1 : 0) : 0,
            bucket: r._bucket,
            raw: r,
            apiType: 'resignation',
          });
        });
        // Employee Activation (BUG_513) — per-tier rows; the PATCH endpoint is
        // keyed by the EMPLOYEE id and expects { tier, action, comments }.
        (d.activations || []).forEach((r: any) => {
          const emp = r.employee || {};
          const status = r.status === 'approved' ? 'Approved' : r.status === 'rejected' ? 'Rejected' : 'Pending';
          all.push({
            id: r.requestNo || r.id || 'ACT-' + Math.random().toString(36).slice(2, 8),
            type: 'Employee Activation',
            status,
            empName: r.employeeName || `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || '—',
            empId: r.employeeCode || emp.employeeId || '',
            empDesig: emp.designation?.title || '—',
            empDept: emp.department?.name || '—',
            raisedBy: 'Onboarding',
            raisedOn: fmtDate(r.createdAt),
            summary: [['Tier', `Level ${r.tier}`], ['Approver', r.approverName || r.approverType || '—'], ['Lifecycle', emp.lifecycleStatus || '—']],
            reason: 'All onboarding sections verified — activation approval required',
            stages: (r.chain || [{ tier: r.tier, approverName: r.approverName || 'Approver', status: r.status }]).map((c: any) => ({
              name: `Level ${c.tier}: ${c.approverName}`,
              approvers: [{ name: c.approverName || '—', status: c.status || 'pending', at: '', comment: '' }],
            })),
            curLevel: status === 'Pending' ? Math.max(0, Number(r.currentTierIndex || 0)) : 0,
            raw: r,
            apiType: 'activation',
          });
        });
        // ─── Sequential approval engine requests (BUG_523) ────────────
        // listPendingForApprover returns only requests waiting at their
        // CURRENT level for me (or for my active proxy) — they are always
        // actionable now, so curLevel stays 0 ("Assigned to me").
        (d.engineRequests || []).forEach((q: any) => {
          const label = q.typeLabel || ENGINE_LABELS[q.requestType] || q.requestType;
          // BUG_524 — the current level may have been moved to a proxy (timeout / leave)
          const curStep = (q.steps || []).find((s: any) => s.levelNo === q.currentLevel) || null;
          const escalation = curStep?.escalatedToProxyAt
            ? `Moved to proxy at ${fmtDateTime(curStep.escalatedToProxyAt)}${curStep.escalationReason ? ` — ${curStep.escalationReason}` : ''}`
            : null;
          all.push({
            id: q.requestNo,
            type: label,
            status: q.status === 'in_progress' ? 'Pending' : HIST_STATUS[q.status]?.[0] || q.status,
            empName: q.subject || label,
            empId: q.subjectSub || '',
            empDesig: '—',
            empDept: `Level ${q.currentLevel} of ${q.totalLevels}`,
            raisedBy: q.requesterName || '—',
            raisedOn: fmtDate(q.createdAt),
            summary: [
              ['Request', q.requestNo],
              ['Level', `Level ${q.currentLevel} of ${q.totalLevels}`],
              ['Type', label],
              ['Started', fmtDate(q.createdAt)],
            ],
            reason: [escalation, (q.meta && (q.meta.reason || q.meta.label)) || '—'].filter(Boolean).join(' · '),
            actingAsProxy: !!q.viaProxyInbox,
            ratings: q.ratings ?? null, // HRMS_BUG_299 — promotion parameter ratings
            stages: (q.steps || []).map((s: any) => ({
              // ApprovalDetail prefixes the timeline with "Level N:" itself
              name: s.approverLabel || 'Approver',
              approvers: [{ name: s.approverLabel, status: s.status, at: s.decidedAt ? fmtDateTime(s.decidedAt) : '', comment: s.comments || '', viaProxy: !!s.viaProxy, escalation: s.escalatedToProxyAt ? `moved to proxy · ${fmtDateTime(s.escalatedToProxyAt)}` : '' }],
            })),
            curLevel: 0,
            bucket: q._bucket,
            raw: q,
            apiType: 'engine',
          });
        });
        // HRMS_BUG_595 — engine requests whose current level is NOT mine yet (I am assigned
        // to a later level) land in Upcoming; the chain reaches my level before they are actionable.
        (d.engineUpcoming || []).forEach((q: any) => {
          const label = q.typeLabel || ENGINE_LABELS[q.requestType] || q.requestType;
          all.push({
            id: q.requestNo,
            type: label,
            status: q.status === 'in_progress' ? 'Pending' : HIST_STATUS[q.status]?.[0] || q.status,
            empName: q.subject || label,
            empId: q.subjectSub || '',
            empDesig: '—',
            empDept: `Level ${q.currentLevel} of ${q.totalLevels}`,
            raisedBy: q.requesterName || '—',
            raisedOn: fmtDate(q.createdAt),
            summary: [
              ['Request', q.requestNo],
              ['Now at', `Level ${q.currentLevel} of ${q.totalLevels}`],
              ['My level', `Level ${q._laterLevel || '—'}`],
              ['Type', label],
            ],
            reason: (q.meta && (q.meta.reason || q.meta.label)) || '—',
            ratings: q.ratings ?? null, // HRMS_BUG_299 — promotion parameter ratings
            stages: (q.steps || []).map((s: any) => ({
              name: s.approverLabel || 'Approver',
              approvers: [{ name: s.approverLabel, status: s.status, at: s.decidedAt ? fmtDateTime(s.decidedAt) : '', comment: s.comments || '' }],
            })),
            curLevel: q._laterLevel || 1,
            bucket: 'upcoming',
            raw: q,
            apiType: 'engine',
          });
        });
        // HRMS_BUG_268 — leave requests the user decides ON BEHALF of another approver
        // (routed to them as proxy). Decision endpoint: PATCH /api/leave/{id}.
        (d.onBehalf?.leave || []).forEach((q: any) => {
          all.push({
            id: q.requestNo || q.id,
            type: 'Leave Request',
            status: 'Pending',
            empName: q.employeeName || '—',
            empId: q.employeeCode || '',
            empDesig: q.leaveTypeName || '—',
            empDept: `On behalf of ${q.approverName || 'the approver'}`,
            raisedBy: q.employeeName || '—',
            raisedOn: fmtDate(q.assignedAt),
            summary: [
              ['Leave type', q.leaveTypeName || '—'],
              ['Days', String(q.days)],
              ['From', fmtDate(q.startDate)],
              ['To', fmtDate(q.endDate)],
              ['Request ID', q.requestNo || q.id],
            ],
            reason: q.reason || '—',
            stages: [{ name: q.approverName || 'Approver', approvers: [{ name: q.approverName || '—', status: 'pending', at: '', comment: '' }] }],
            curLevel: 0,
            bucket: 'mine',
            actingAsProxy: true,
            proxyForName: q.approverName || 'the approver',
            hoursWaiting: q.hoursWaiting,
            permissions: q.permissions || {},
            raw: q,
            apiType: 'leave',
          });
        });
        setItems(all);
        setLoading(false);
      })
      .catch(() => { setAccess('restricted'); setLoading(false); });
  }, []);

  useEffect(() => { loadInbox(); }, [loadInbox]);

  // BUG_527 — engine approval history (REQ-xxx) for the History tab.
  const loadHistory = useCallback(() => {
    setHistLoading(true);
    fetch(apiUrl('/api/employees/approval-requests?view=history&limit=200'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then((d) => {
        if (d && d.error) { toast(d.error, 'red'); setHistItems([]); }
        else setHistItems(d.requests || []);
        setHistLoaded(true);
        setHistLoading(false);
      })
      .catch(() => { setHistLoaded(true); setHistLoading(false); });
  }, []);

  const buckets = useMemo(() => {
    const pending = items.filter(r => r.status === 'Pending');
    const completed = items.filter(r => r.status !== 'Pending');
    return {
      'Assigned to me': pending.filter(r => r.curLevel === 0 && !r.actingAsProxy),
      'Upcoming': pending.filter(r => r.curLevel > 0),
      'All pending': pending.filter(r => !r.actingAsProxy),
      'Completed': completed,
      // HRMS_BUG_268 — everything the user decides as a proxy (engine levels + leave requests)
      [ON_BEHALF_TAB]: pending.filter(r => r.actingAsProxy),
    };
  }, [items]);

  const typeCounts = assignedTypes.map(t => [t, (buckets[tab as keyof typeof buckets] || []).filter((r: any) => r.type === t).length]);

  let rows = (buckets[tab as keyof typeof buckets] || []) as any[];
  if (typeFilter !== 'All') rows = rows.filter(r => r.type === typeFilter);
  if (search.trim()) {
    const q = search.toLowerCase();
    rows = rows.filter(r => `${r.empName} ${r.empId} ${r.id}`.toLowerCase().includes(q));
  }

  const sel = rows.find(r => r.id === selId) || rows[0];

  // Decision routing — each lifecycle type has its own decision endpoint:
  //   update-request → PATCH /api/employees/update-requests/[id] {action, comments}
  //   probation      → PATCH /api/employees/probation/[id]          {action, comments}
  //   transfer       → PATCH /api/employees/transfer                {transferId, action, rejectionReason}
  //   termination    → PATCH /api/employees/termination/[id]        {action, rejectionReason}
  //   resignation    → PATCH /api/employees/resignation/[id]        {action, comments}
  //   activation     → PATCH /api/employees/activation/[employeeId] {tier, action, comments}
  //   engine         → POST  /api/employees/approval-requests        {action:'decide', requestNo, decision, comments}
  // Multi-tier chains: the API returns status 'pending'/'pending_approval' +
  // finalized:false when an intermediate tier approved — the row then moves to
  // "Upcoming" (curLevel++) instead of leaving the queue. Activation returns
  // { ok, activated } instead, so an intermediate approve (activated:false)
  // advances the row the same way. Engine rows (BUG_523) go through the
  // sequential approval engine: approve advances to the next level, reject
  // stops the chain — the inbox is refreshed from the server afterwards.
  const decide = async (item: { id?: string; apiType?: string; raw?: any; curLevel?: number }, action: 'approve' | 'reject' | 'sendBack', comments: string) => {
    // BUG_312 — a decision is already in flight; ignore repeated clicks
    if (decidingId) return;
    const rid = String(item.raw?.id ?? item.id ?? '');
    let url = '';
    let method: string = 'PATCH';
    let body: Record<string, unknown> = {};
    switch (item.apiType) {
      // HRMS_BUG_268 — leave request decided on behalf of the approver: approve /
      // reject advance the leave workflow, "send back" holds it for clarification.
      case 'leave':
        url = `/api/leave/${rid}`;
        body = { status: action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'on_hold', comments };
        break;
      case 'engine':
        url = '/api/employees/approval-requests';
        method = 'POST';
        body = { action: 'decide', requestNo: item.raw?.requestNo || item.id, decision: action === 'approve' ? 'approved' : 'rejected', comments };
        break;
      case 'update-request':
        url = `/api/employees/update-requests/${rid}`;
        body = { action, comments };
        break;
      case 'probation':
        url = `/api/employees/probation/${rid}`;
        body = { action, comments };
        break;
      case 'transfer':
        url = '/api/employees/transfer';
        body = { transferId: rid, action, rejectionReason: action === 'reject' ? comments : undefined };
        break;
      case 'termination':
        url = `/api/employees/termination/${rid}`;
        // HRMS_BUG_566 — the approver's comments travel with BOTH decisions (recorded in the approval history)
        body = { action, comments, rejectionReason: action === 'reject' ? comments : undefined };
        break;
      case 'resignation':
        url = `/api/employees/resignation/${rid}`;
        body = { action, comments };
        break;
      case 'activation':
        url = `/api/employees/activation/${item.raw?.employeeId || ''}`;
        body = { tier: item.raw?.tier, action, comments };
        break;
      default:
        toast('Unknown request type', 'red');
        return;
    }
    if (item.apiType === 'activation' && !item.raw?.employeeId) { toast('Activation request is missing the employee reference', 'red'); return; }
    if (item.apiType === 'engine' && !item.raw?.requestNo) { toast('Engine request is missing its request number', 'red'); return; }
    setDecidingId(String(item.id || rid));
    try {
      const res = await fetch(apiUrl(url), { method, headers: getAuthHeaders(), body: JSON.stringify(body) });
      const d = await res.json();
      if (item.apiType === 'leave') {
        if (!res.ok || d.error) { toast(d.error || 'Decision failed', 'red'); return; }
        toast(action === 'approve' ? `Approved on behalf of ${item.raw?.approverName || 'the approver'}` : action === 'reject' ? 'Rejected — the employee has been notified' : 'Sent back for clarification — the employee has been notified', action === 'reject' ? 'blue' : 'green');
        loadInbox();
        return;
      }
      if (item.apiType === 'engine') {
        // Engine decision — the request row is authoritative; reload the inbox
        // (approved rows advanced or completed, rejected rows left the queue)
        // and the History tab when it has been opened.
        if (d.error || d.ok === false) { toast(d.error || 'Decision failed', 'red'); return; }
        toast(d.message || `${item.id} ${action === 'approve' ? 'approved' : 'rejected'}`, action === 'approve' ? 'green' : 'blue');
        loadInbox();
        if (histLoaded) loadHistory();
        return;
      }
      if (d.error) { toast(d.error, 'red'); }
      else if (d.status === 'pending' || d.status === 'pending_approval' || d.finalized === false || (item.apiType === 'activation' && action === 'approve' && d.activated === false)) {
        // Intermediate tier approved — the record advances to the next approver
        toast(d.message || 'Approved — moved to the next approver', 'blue');
        setItems(prev => prev.map(r => r.id === item.id ? { ...r, curLevel: Math.max(0, Number(r.curLevel ?? 0)) + 1 } : r));
        // HRMS_BUG_566 — reload so the chain shows the recorded decision (date, comment) and the next level
        loadInbox();
        if (histLoaded) loadHistory();
      }
      else {
        toast(`${item.id} ${action === 'approve' ? 'approved' : 'rejected'}`, action === 'approve' ? 'green' : 'blue');
        setItems(prev => prev.filter(r => r.id !== item.id));
        loadInbox();
        if (histLoaded) loadHistory();
      }
    } catch (e: unknown) { toast('Failed: ' + (e instanceof Error ? e.message : ''), 'red'); }
    finally { setDecidingId(null); }
  };

  // HRMS_BUG_566 — approval comments typed by the approver are recorded, not replaced by a canned 'Approved'
  const approve = (item: { id?: string; apiType?: string; raw?: any; curLevel?: number }, comments: string) => decide(item, 'approve', comments && comments.trim() ? comments.trim() : 'Approved');
  const reject = (item: { id?: string; apiType?: string; raw?: any; curLevel?: number }, comments: string) => decide(item, 'reject', comments);
  const sendBack = (item: { id?: string; apiType?: string; raw?: any; curLevel?: number }, comments: string) => decide(item, 'sendBack', comments);

  return (
    <div className="content-in">
      <PageHeader icon="inbox" title="My Approvals"
        sub="One queue for every employee lifecycle request routed to you"
        actions={<>
          <Btn icon="list" onClick={() => router.push('/employees/approval-history')}>Approval History</Btn>
          <SearchBox placeholder="Search request ID, employee…" w={250} value={search} onChange={(e: any) => setSearch(e.target.value)} />
        </>} />
      {access === 'restricted' ? (
        <Card>
          <div style={{ padding: 60, textAlign: 'center' }}>
            <Icon name="lock" size={28} style={{ color: '#dc2626', marginBottom: 8 }} />
            <h2 style={{ fontSize: 18, marginBottom: 4 }}>My Approvals is not available for your account</h2>
            <p className="muted xs" style={{ maxWidth: 520, margin: '0 auto' }}>
              Access is granted dynamically from the approval workflows: only employees or roles assigned as
              approvers in <b>Employees &gt; Approval Config</b> can view and decide requests. If you should be an
              approver, ask HR to add you to the relevant workflow.
            </p>
          </div>
        </Card>
      ) : (<>
      <div className="stats4">
        <Stat label="Awaiting my action" value={buckets['Assigned to me'].length} tone="amber" sub="Current approver" />
        <Stat label="All pending" value={buckets['All pending'].length} tone="red" />
        <Stat label="Completed" value={buckets['Completed'].length} tone="green" />
        <Stat label="Coming my way" value={buckets['Upcoming'].length + buckets[ON_BEHALF_TAB].length} tone="blue" sub="Later levels + as proxy" />
      </div>
      <Tabs tabs={[...Object.keys(buckets).map(k => [k, buckets[k as keyof typeof buckets].length]), ['History', histItems.length]]} value={tab} onChange={(t: any) => { setTab(t); setSelId(null); if (t === 'History' && !histLoaded) loadHistory(); }} />
      {/* HRMS_BUG_268 — the proxy's decision list: the notification deep-links here */}
      {tab === ON_BEHALF_TAB && (
        <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#92400e', display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
          <Icon name="info" size={14} />
          <span><b>On behalf of others</b> — requests routed to you as proxy while the approver is away or past the SLA. Your decision is recorded on behalf of the approver and logged in the approval history.</span>
        </div>
      )}
      {/* Type filter chips */}
      {proxyOnly && tab !== ON_BEHALF_TAB && (<p className="muted xs" style={{ marginBottom: 10 }}>You are not an assigned approver in any employee workflow — the requests you decide as a proxy are listed under &quot;{ON_BEHALF_TAB}&quot;.</p>)}
      {tab !== 'History' && !proxyOnly && (<div className="tchips" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        <span className={`chip ${typeFilter === 'All' ? 'on' : ''}`} style={{ cursor: 'pointer', padding: '4px 12px', borderRadius: 6, fontSize: 12, border: '1px solid #e2e8f0', background: typeFilter === 'All' ? '#16a34a' : '#fff', color: typeFilter === 'All' ? '#fff' : '#475569' }} onClick={() => setTypeFilter('All')}>All types</span>
        {typeCounts.map(([t, n]: any) => (
          <span key={t} style={{ cursor: 'pointer', padding: '4px 12px', borderRadius: 6, fontSize: 12, border: '1px solid #e2e8f0', background: typeFilter === t ? '#16a34a' : '#fff', color: typeFilter === t ? '#fff' : '#475569', opacity: n === 0 ? 0.5 : 1 }} onClick={() => setTypeFilter(t)}>
            {t} <b style={{ marginLeft: 4 }}>{n}</b>
          </span>
        ))}
      </div>) }
      {loading ? (
        <Card><div className="p4 center muted" style={{ padding: 40, textAlign: 'center' }}>
          <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading approval requests…
        </div></Card>
      ) : tab === 'History' ? (
        <HistoryPanel
          items={histItems} loading={histLoading}
          typeFilter={histType} onType={setHistType}
          statusFilter={histStatus} onStatus={setHistStatus}
          selId={histSel} onSelect={setHistSel}
          onRefresh={loadHistory} />
      ) : rows.length === 0 ? (
        <Card><div style={{ padding: 60, textAlign: 'center' }}>
          <Icon name="check" size={28} style={{ color: '#16a34a', marginBottom: 8 }} />
          <h2 style={{ fontSize: 18, marginBottom: 4 }}>Nothing here</h2>
          <p className="muted xs">No {typeFilter !== 'All' ? typeFilter.toLowerCase() + ' ' : ''}requests in &quot;{tab}&quot;.</p>
        </div></Card>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: '380px 1fr', gap: 16 }}>
          {/* Left: request list */}
          <Card pad={false}>
            <div style={{ maxHeight: 600, overflowY: 'auto' }}>
              {rows.map((r: any) => (
                <div key={r.id} onClick={() => setSelId(r.id)} style={{ display: 'flex', gap: 10, padding: '12px 16px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', background: sel && sel.id === r.id ? '#f0fdf4' : 'transparent', borderLeft: sel && sel.id === r.id ? '3px solid #16a34a' : '3px solid transparent' }}>
                  <Avatar name={r.empName} size={34} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <b style={{ fontSize: 13 }}>{r.empName}</b>
                      <span style={{ fontSize: 10, color: '#94a3b8', fontFamily: 'monospace' }}>{r.id}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                      <Badge tone={TYPE_META[r.type]?.tone || 'gray'}>{r.type}</Badge>
                      <Status s={r.status} />
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4 }}>{r.empId} · {r.raisedOn}</div>
                  </div>
                </div>
              ))}
            </div>
          </Card>
          {/* Right: detail */}
          {sel && (
            <ApprovalDetail key={sel.id} item={sel} busy={decidingId === sel.id} onApprove={(c: string) => approve(sel, c)} onReject={(c: string) => reject(sel, c)} onSendBack={sel.apiType === 'leave' ? (c: string) => sendBack(sel, c) : undefined} />
          )}
        </div>
      )}
      </>) }
    </div>
  );
}

/* HRMS_BUG_285 — Exit Survey section for a resignation request: every question
   with the employee's answer, the detailed reason and the attachment. The
   question labels come from the shared exit-survey module (same list the
   employee answered on the resignation form). */
function ExitSurveySection({ survey }: { survey: { answers?: Record<string, string | number | null>; answered?: number; total?: number; detailedReason?: string; attachmentName?: string | null } }) {
  const answers = survey.answers || {};
  return (
    <Section title="Exit Survey" sub={typeof survey.answered === 'number' ? `${survey.answered} of ${survey.total || EXIT_SURVEY_QUESTIONS.length} questions answered` : undefined}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
        {EXIT_SURVEY_QUESTIONS.map((q) => {
          const text = exitSurveyAnswerText(q, answers[q.key]);
          const missing = text === 'Not answered';
          return (
            <div key={q.key} style={{ padding: 10, background: '#f8fafc', borderRadius: 8 }}>
              <small style={{ color: '#94a3b8', fontSize: 11 }}>{q.q}</small>
              <b style={{ display: 'block', fontSize: 13, color: missing ? '#94a3b8' : undefined }}>{text}</b>
            </div>
          );
        })}
      </div>
      {survey.detailedReason && (
        <div style={{ marginTop: 12 }}>
          <div style={{ color: '#94a3b8', fontSize: 11, marginBottom: 4 }}>Detailed reason</div>
          <div style={{ padding: 12, background: '#f8fafc', borderRadius: 8, whiteSpace: 'pre-wrap', fontSize: 13, color: '#475569' }}>{survey.detailedReason}</div>
        </div>
      )}
      <div style={{ marginTop: 12, display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: '#475569' }}>
        <Icon name="file" size={14} />
        <span>Attachment: <b>{survey.attachmentName || 'Not provided'}</b></span>
      </div>
    </Section>
  );
}

function ApprovalDetail({ item, busy, onApprove, onReject, onSendBack }: any) {
  const [mode, setMode] = useState<string | null>(null);
  const [comments, setComments] = useState('');
  const r = item;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center', marginBottom: 16 }}>
          <Avatar name={r.empName} size={46} />
          <div style={{ flex: 1 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <h2 style={{ fontSize: 18, margin: 0 }}>{r.empName}</h2>
              <Badge tone={TYPE_META[r.type]?.tone || 'gray'}>{r.type}</Badge>
            </div>
            <div style={{ fontSize: 12, color: '#94a3b8' }}>{r.empId} · {r.empDesig} · {r.empDept}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontFamily: 'monospace', fontSize: 13, fontWeight: 700 }}>{r.id}</div>
            <div style={{ fontSize: 11, color: '#94a3b8' }}>Raised {r.raisedOn} by {r.raisedBy}</div>
          </div>
        </div>
        {/* Summary */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginBottom: 16 }}>
          {r.summary.map(([k, v]: any) => (
            <div key={k} style={{ padding: 10, background: '#f8fafc', borderRadius: 8 }}>
              <small style={{ color: '#94a3b8', fontSize: 11 }}>{k}</small>
              <b style={{ display: 'block', fontSize: 13 }}>{v}</b>
            </div>
          ))}
        </div>
        <Section title="Reason / Justification">
          <div style={{ padding: 12, background: '#f8fafc', borderRadius: 8, fontStyle: 'italic', fontSize: 13, color: '#475569' }}>{r.reason}</div>
        </Section>
        {/* HRMS_BUG_285 — Exit Survey: every question with the employee's answer, the detailed reason and the attachment */}
        {r.apiType === 'resignation' && r.survey && (
          <ExitSurveySection survey={r.survey} />
        )}
        {/* BUG_524 — the pending level was moved to a proxy (timeout / approver on leave) */}
        {r.actingAsProxy && (
          <div style={{ marginTop: 12, background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#92400e', display: 'flex', gap: 8, alignItems: 'center' }}>
            <Icon name="info" size={14} />
            <span><b>Routed to you as proxy</b> — the assigned approver did not act in time or is on leave. Your decision is recorded as made via proxy and logged in Approval History.</span>
          </div>
        )}
        {/* Actions */}
        {/* HRMS_BUG_595 — only the CURRENT level's approver gets the buttons: an upcoming
            row (my level comes later) and a row I already acted on are read-only here */}
        {r.bucket === 'upcoming' && (
          <div style={{ marginTop: 12, background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#1e40af', display: 'flex', gap: 8, alignItems: 'center' }}>
            <Icon name="info" size={14} />
            <span><b>Upcoming for you</b> — the earlier level must approve first; the request becomes actionable for you once it reaches your level.</span>
          </div>
        )}
        {r.bucket === 'acted' && (
          <div style={{ marginTop: 12, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#475569', display: 'flex', gap: 8, alignItems: 'center' }}>
            <Icon name="info" size={14} />
            <span><b>Decision recorded</b> — you already acted on this request; it now awaits approval from the next level.</span>
          </div>
        )}
        {/* termination revoke flow — a revoked request is read-only: no Approve / Reject buttons */}
        {r.status === 'Revoked' && (
          <div style={{ marginTop: 12, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#475569', display: 'flex', gap: 8, alignItems: 'center' }}>
            <Icon name="info" size={14} />
            <span><b>Revoked</b> — the requester withdrew this termination before it took effect; no decision is required.</span>
          </div>
        )}
        {r.status === 'Pending' && r.bucket !== 'upcoming' && (
          <div style={{ marginTop: 16 }}>
            {!mode ? (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                {/* BUG_524 — proxy rows say whose approval is being acted on */}
                <span className="muted xs">{r.actingAsProxy ? `You are acting as proxy for ${r.proxyForName || (r.raw?.steps || []).find((s: any) => s.levelNo === r.raw?.currentLevel)?.approverLabel || 'the assigned approver'}${r.hoursWaiting != null ? ` · waiting ${r.hoursWaiting}h` : ''}` : 'You are the current approver'}</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  {/* BUG_312 — disabled while a decision is in flight */}
                  {onSendBack && r.permissions?.canReturnForClarification !== false && (
                    <Btn icon="transfer" disabled={busy} onClick={() => setMode('sendBack')}>Send back</Btn>
                  )}
                  <Btn icon="x" disabled={busy || r.permissions?.canReject === false} onClick={() => setMode('reject')}>Reject</Btn>
                  <Btn variant="primary" icon="check" disabled={busy || r.permissions?.canApprove === false} onClick={() => setMode('approve')}>Approve</Btn>
                </div>
              </div>
            ) : (
              <div style={{ padding: 16, border: '1px solid #e2e8f0', borderRadius: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
                  <b style={{ fontSize: 14 }}>{mode === 'approve' ? 'Approve request' : mode === 'sendBack' ? 'Send back for clarification' : 'Reject request'}</b>
                  <Btn small variant="ghost" icon="x" onClick={() => { setMode(null); setComments(''); }} />
                </div>
                <Field label={mode === 'approve' ? 'Comments (optional)' : mode === 'sendBack' ? 'What needs clarifying (mandatory)' : 'Rejection remarks (mandatory)'} req={mode !== 'approve'}>
                  <Textarea rows={3} value={comments} onChange={(e: any) => setComments(e.target.value)} placeholder={mode === 'approve' ? 'Visible in approval history' : mode === 'sendBack' ? 'Explain what the employee should clarify — the request is held and the employee is notified' : 'Explain why — shared with employee and logged'} />
                </Field>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 12 }}>
                  <span className="muted xs">{mode === 'approve' ? 'Request moves to next level or completes' : mode === 'sendBack' ? 'Request is held; the employee is notified and can clarify or withdraw' : 'Request closes and employee is notified'}</span>
                  {/* BUG_312 — busy spinner + disabled button while the decide call is in flight */}
                  <Btn variant={mode === 'reject' ? 'default' : 'primary'} icon={mode === 'approve' ? 'check' : mode === 'sendBack' ? 'transfer' : 'x'} disabled={busy || (mode !== 'approve' && comments.trim().length < 5)} onClick={() => {
                    if (busy) return;
                    if (mode !== 'approve' && comments.trim().length < 5) { toast(mode === 'sendBack' ? 'Describe what needs clarifying (at least 5 characters)' : 'Rejection remarks need at least 5 characters', 'red'); return; }
                    if (mode === 'approve') onApprove(comments);
                    else if (mode === 'sendBack') onSendBack?.(comments);
                    else onReject(comments);
                    setMode(null); setComments('');
                  }}>{busy ? <><span className="spin" style={{ display: 'inline-block', marginRight: 6, verticalAlign: 'middle' }} />Saving…</> : mode === 'approve' ? 'Confirm approval' : mode === 'sendBack' ? 'Send back' : 'Confirm rejection'}</Btn>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>
      {/* Approval chain — HRMS_BUG_566: every configured level with its own status; HRMS_BUG_595: the current level is the first stage still awaiting a decision */}
      <Card title="Approval chain" sub={r.stages.length ? `${r.stages.length} level${r.stages.length !== 1 ? 's' : ''} from the configured workflow` : 'No workflow chain recorded on this request'}>
        {r.stages.length === 0 ? (
          <div className="muted xs" style={{ padding: 8 }}>This request has no saved approval chain. Ask HR to configure the workflow in Approval Config; decisions fall back to the admin role gate.</div>
        ) : (
          <Timeline items={r.stages.map((s: any, i: number) => {
            // Termination / resignation rows carry the level status on the stage
            // itself (server `chain`); the other request types keep it on their
            // single approver entry — read both shapes.
            const a0 = Array.isArray(s.approvers) ? s.approvers[0] : null;
            const status = String(s.status || a0?.status || 'pending').toLowerCase();
            const label = STEP_STATUS[status]?.[0] || String(status);
            const actedAt = s.actedAt || a0?.at || '';
            // HRMS_BUG_282 — the acting approver's name (server chain `actedBy`)
            const actedBy = String(s.actedBy || a0?.actedBy || '').trim();
            const notes = [s.comment || a0?.comment, a0?.viaProxy ? 'via proxy' : '', a0?.escalation].filter(Boolean).filter((v: unknown) => typeof v === 'string' && v.trim());
            // HRMS_BUG_595 — the CURRENT level is the first stage still awaiting a decision
            const curIdx = r.stages.findIndex((st: any) => (Array.isArray(st.approvers) && st.approvers.length ? st.approvers.some((a: any) => a.status === 'pending') : String(st.status || 'pending').toLowerCase() === 'pending'));
            return {
              t: `Level ${i + 1}: ${s.name}`,
              s: `${label}${actedBy ? ` · by ${actedBy}` : ''}${actedAt ? ` · ${actedAt}` : ''}${notes.length ? ` — ${notes.join(' · ')}` : ''}${status === 'waiting' ? ' (later level)' : ''}`,
              state: status === 'pending' ? (i === curIdx ? 'cur' : '') : (status === 'approved' || status === 'rejected' ? 'done' : ''),
            };
          })} />
        )}
      </Card>
    </div>
  );
}

/* ─── BUG_527 — History tab: every engine approval request (REQ-xxx) with
       per-step rows. Human-readable labels only — request numbers, employee
       names and approver labels; never raw database ids or JSON blobs. ─── */
function HistoryPanel({ items, loading, typeFilter, onType, statusFilter, onStatus, selId, onSelect, onRefresh }: any) {
  const typeOptions = useMemo(
    () => ['All', ...Array.from(new Set<string>(items.map((r: any) => String(r.requestType || '')).filter(Boolean)))],
    [items],
  );
  const filtered: any[] = items.filter((r: any) => {
    if (typeFilter !== 'All' && r.requestType !== typeFilter) return false;
    if (statusFilter !== 'All' && r.status !== statusFilter) return false;
    return true;
  });
  const sel = filtered.find((r: any) => r.requestNo === selId) || filtered[0];
  const typeLabel = (r: any) => r.typeLabel || ENGINE_LABELS[r.requestType] || r.requestType || 'Request';

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '380px 1fr', gap: 16 }}>
      {/* Left: history list */}
      <Card pad={false}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '10px 12px', borderBottom: '1px solid #f1f5f9', flexWrap: 'wrap' }}>
          <div className="sel" style={{ flex: 1, minWidth: 130 }}>
            <select className="inp" style={{ height: 34, fontSize: 12 }} value={typeFilter} onChange={(e: any) => onType(e.target.value)} aria-label="Filter history by request type">
              {typeOptions.map((t: string) => <option key={t} value={t}>{t === 'All' ? 'All types' : ENGINE_LABELS[t] || t}</option>)}
            </select>
            <Icon name="down" size={13} />
          </div>
          <div className="sel" style={{ flex: 1, minWidth: 110 }}>
            <select className="inp" style={{ height: 34, fontSize: 12 }} value={statusFilter} onChange={(e: any) => onStatus(e.target.value)} aria-label="Filter history by status">
              {['All', 'in_progress', 'approved', 'rejected', 'cancelled'].map(s => <option key={s} value={s}>{s === 'All' ? 'All statuses' : HIST_STATUS[s]?.[0] || s}</option>)}
            </select>
            <Icon name="down" size={13} />
          </div>
          <Btn small variant="ghost" icon="refresh" onClick={onRefresh} aria-label="Refresh history" />
        </div>
        <div style={{ maxHeight: 560, overflowY: 'auto' }}>
          {loading ? (
            <div style={{ padding: 36, textAlign: 'center' }} className="muted xs">
              <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading history…
            </div>
          ) : filtered.length === 0 ? (
            <div style={{ padding: 36, textAlign: 'center' }}>
              <Icon name="list" size={24} style={{ opacity: 0.3, marginBottom: 8 }} />
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>No approval requests</div>
              <div className="muted xs">Requests started through the configured approval workflows will appear here as REQ-001, REQ-002…</div>
            </div>
          ) : filtered.map((r: any) => {
            const st = HIST_STATUS[r.status] || [r.status, 'gray'];
            return (
              <div key={r.requestNo || r.id} onClick={() => onSelect(r.requestNo)} style={{ display: 'flex', gap: 10, padding: '12px 16px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', background: sel && sel.requestNo === r.requestNo ? '#f0fdf4' : 'transparent', borderLeft: sel && sel.requestNo === r.requestNo ? '3px solid #16a34a' : '3px solid transparent' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <b style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.subject || typeLabel(r)}</b>
                    <span style={{ fontSize: 10, color: '#94a3b8', fontFamily: 'monospace' }}>{r.requestNo}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                    <Badge tone={TYPE_META[typeLabel(r)]?.tone || 'gray'}>{typeLabel(r)}</Badge>
                    <Badge tone={st[1]}>{st[0]}</Badge>
                  </div>
                  <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4 }}>
                    Level {r.currentLevel} of {r.totalLevels} · started {fmtDate(r.createdAt)}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {/* Right: per-step detail */}
      {sel ? (
        <Card>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <h2 style={{ fontSize: 17, margin: 0 }}>{sel.subject || typeLabel(sel)}</h2>
                <Badge tone={TYPE_META[typeLabel(sel)]?.tone || 'gray'}>{typeLabel(sel)}</Badge>
                {(() => { const st = HIST_STATUS[sel.status] || [sel.status, 'gray']; return <Badge tone={st[1]}>{st[0]}</Badge>; })()}
              </div>
              <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                {sel.subjectSub ? `${sel.subjectSub} · ` : ''}Requested by {sel.requesterName || '—'} · started {fmtDate(sel.createdAt)}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontFamily: 'monospace', fontSize: 13, fontWeight: 700 }}>{sel.requestNo}</div>
              <div style={{ fontSize: 11, color: '#94a3b8' }}>Level {sel.currentLevel} of {sel.totalLevels}</div>
            </div>
          </div>

          {/* HRMS_BUG_299 — promotion parameter ratings (Behaviour, Attitude, …) + average / overall */}
          {(() => {
            const rt = (sel as any).ratings as { parameters?: Array<{ name: string; score: number | null }>; average?: number | null; overall?: number | null; overridden?: boolean } | null | undefined;
            if (!rt || !Array.isArray(rt.parameters) || !rt.parameters.some((p) => p.score !== null)) return null;
            return (
              <Section title="Ratings" sub="Parameter ratings recorded with this promotion">
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '6px 16px', marginBottom: 8 }}>
                  {rt.parameters.map((p) => (
                    <div key={p.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, borderBottom: '1px solid #f1f5f9', padding: '4px 0' }}>
                      <span>{p.name}</span>
                      <span style={{ whiteSpace: 'nowrap' }}>{p.score === null ? <span className="muted xs">Not rated</span> : <>{'★'.repeat(p.score)}{'☆'.repeat(5 - p.score)} <b>{p.score}/5</b></>}</span>
                    </div>
                  ))}
                </div>
                <div style={{ fontSize: 13, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                  {rt.average !== null && rt.average !== undefined && <span>Average <b>{rt.average}</b></span>}
                  {rt.overall !== null && rt.overall !== undefined && <span>Overall <b>{'★'.repeat(rt.overall)}{'☆'.repeat(5 - rt.overall)} {RATING_LABELS[rt.overall]} ({rt.overall}/5)</b>{rt.overridden ? <span className="muted xs"> · set by HR</span> : <span className="muted xs"> · average of the parameters</span>}</span>}
                </div>
              </Section>
            );
          })()}

          <Section title="Approval trail" sub={`${(sel.steps || []).length} level${(sel.steps || []).length !== 1 ? 's' : ''} — decisions in order`}>
            {(sel.steps || []).map((s: any) => {
              const st = STEP_STATUS[s.status] || [s.status, '#94a3b8'];
              return (
                <div key={s.levelNo} style={{ display: 'flex', gap: 10, padding: '11px 0', borderBottom: '1px solid #f1f5f9', alignItems: 'flex-start' }}>
                  <span style={{ background: st[1], color: '#fff', borderRadius: 6, padding: '2px 8px', fontSize: 11, fontWeight: 700, flex: 'none' }}>L{s.levelNo}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{s.approverLabel || 'Approver'}</div>
                    <div className="muted xs" style={{ marginTop: 2 }}>
                      {st[0]}
                      {s.decidedAt ? ` · ${fmtDateTime(s.decidedAt)}` : ''}
                      {s.decidedByName ? ` · by ${s.decidedByName}` : ''}
                    </div>
                    {s.comments && <div className="muted xs" style={{ marginTop: 4, fontStyle: 'italic' }}>{s.comments}</div>}
                  </div>
                  {s.viaProxy && <Badge tone="blue">via proxy</Badge>}
                </div>
              );
            })}
          </Section>
        </Card>
      ) : (
        <Card>
          <div style={{ padding: 40, textAlign: 'center' }} className="muted xs">Select a request to see its approval trail</div>
        </Card>
      )}
    </div>
  );
}
