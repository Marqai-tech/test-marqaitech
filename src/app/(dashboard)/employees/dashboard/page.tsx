'use client';

/**
 * Employee Module Dashboard — HR view (zip2 design).
 *
 * Tabs: Overview | Directory | Structure
 * Real data sources:
 *   - GET /api/employees?limit=100            -> employee directory + DNA
 *   - GET /api/employees/update-requests?scope=all&limit=8  -> pending approvals
 *   - GET /api/super-admin/audit-logs?module=employees&limit=8 -> edit log
 * All KPIs, dept split, lifecycle pipeline, section-health, headcount trend
 * and "coming up" lists are derived from the live employee list.
 */

import '../emp-dashboard-styles.css';
import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon,
  Avatar,
  Pill,
  ProfileDNA,
  Field,
  Input,
  Select,
  Seg,
  Toggle,
  PasswordAssigner,
  Modal,
  Crumb,
  Configuring,
  toast,
  getAuthHeaders, apiUrl,
  SECTION_NAMES,
} from '@/components/emp-dashboard-ui';
import { friendlyEmailError } from '@/lib/email-failure';

// ─── Static config (not from window.EMP_DATA) ──────────────────────────────
// HRMS_BUG_286 — one row of POST /api/employees/credentials (password-save
// result + email-delivery result are separate fields).
type CredentialResult = {
  success: boolean;
  error?: string;
  email?: string;
  emailSent?: boolean;
  emailError?: string;
  username?: string;
  password?: string;
};
const PW_POLICY = { length: 12, upper: true, number: true, symbol: true };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DEPT_COLORS: Record<string, string> = {
  Engineering: '#16a34a',
  Sales: '#2563eb',
  Operations: '#f59e0b',
  Product: '#7c3aed',
  Finance: '#0891b2',
  Support: '#e11d48',
  'Human Resources': '#64748b',
};
const FALLBACK_DEPT_COLORS = ['#475569', '#059669', '#d97706', '#e11d48', '#0891b2', '#7c3aed', '#2563eb'];

// BUG_377/439 — Health (blood group) and Statutory were removed from onboarding,
// so the dashboard's profile-completeness views (section health, "Incomplete"
// filter, the employee drawer checklist) count only the sections that remain.
const DNA_ALL: { name: string; i: number }[] = SECTION_NAMES.map((name: string, i: number) => ({ name, i }));
const DNA_SECTIONS = DNA_ALL.filter((s) => !['Health', 'Statutory'].includes(s.name));
const DNA_REQUIRED = DNA_SECTIONS.filter((s) => s.i < 7);
const DNA_OPTIONAL = DNA_SECTIONS.filter((s) => s.i >= 7);
const dnaIncomplete = (dna: string): boolean => DNA_REQUIRED.some((s) => (dna || '')[s.i] === '0');

// ─── computeDNA: 13-char string from employee fields ───────────────────────
// 0-6 required, 7-12 optional. '1' = section filled, '0' = missing.
function computeDNA(e: any): string {
  const checks: boolean[] = [
    !!(e.firstName && e.lastName && (e.email || e.employeeId)), // 0 Overview
    !!(e.gender || e.maritalStatus || e.phone),                 // 1 Personal
    !!(e.address),                                             // 2 Address
    !!(e.departmentId && e.designationId && e.employeeType),    // 3 Employment
    !!(e.bankName || e.bankAccountNo),                          // 4 Bank
    !!(e.emergencyContactName || e.emergencyContactPhone),      // 5 Emergency
    !!(e.bloodGroup),                                           // 6 Health
    !!(e.panNumber || e.aadhaarNumber),                         // 7 Statutory
    !!(e.passportNumber),                                       // 8 Overseas
    !!((e.experienceYears && e.experienceYears > 0) || (e.experiences && e.experiences.length > 0)), // 9 Experience
    false, // 10 Documents — would need a separate query
    false, // 11 Policies — would need a separate query
    !!(e.companyId),                                            // 12 Company Mapping
  ];
  return checks.map((f) => (f ? '1' : '0')).join('');
}

// ─── mappers: API record -> display object ─────────────────────────────────
const STATUS_MAP: Record<string, string> = {
  active: 'Active',
  probation: 'Probation',
  on_leave: 'Notice',
  notice: 'Notice',
  terminated: 'Inactive',
  resigned: 'Inactive',
  inactive: 'Inactive',
};

// HRMS_BUG_478 — Date of Joining renders as dd/mm/yyyy everywhere. Date-only
// ISO strings ('2026-11-30') are parsed as UTC by `new Date`, so the day and
// month are taken straight from the string (no timezone off-by-one); every
// other shape uses the local getters.
function fmtDoj(iso: any): string {
  if (!iso) return '—';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

// Parse a date WITHOUT timezone drift: date-only ISO strings ('YYYY-MM-DD',
// how the API serialises DOB/DOJ) are treated as LOCAL calendar dates so
// day/month math for anniversaries, birthdays and the trend is exact.
function parseDate(v: any): Date | null {
  if (!v) return null;
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

function mapEmployee(e: any): any {
  const fullName = `${e.firstName || ''} ${e.lastName || ''}`.trim() || e.email || 'Unknown';
  const statusRaw = String(e.status || 'active').toLowerCase();
  // BUG_230 fix: also check employeeStatus for probation/confirmed
  const empStatus = String(e.employeeStatus || '').toLowerCase();
  let status = STATUS_MAP[statusRaw] || 'Active';
  if (empStatus === 'probation') status = 'Probation';
  else if (empStatus === 'notice' || empStatus.includes('notice')) status = 'Notice';
  else if (empStatus === 'confirmed') status = 'Active';
  // BUG_616/620 — Probation/Notice are employment STAGES, not statuses. The
  // Directory keeps a separate stage filter fed by this field (Confirmed is
  // the default stage for an active employee).
  let stage = 'Confirmed';
  if (status === 'Probation') stage = 'Probation';
  else if (status === 'Notice') stage = 'Notice';
  let login = 'None';
  if (e.user && e.user.email) login = 'Active';
  else if (e.loginPending) login = 'None';
  const mgr =
    e.reportingManager && (e.reportingManager.firstName || e.reportingManager.lastName)
      ? `${e.reportingManager.firstName || ''} ${e.reportingManager.lastName || ''}`.trim()
      : '—';
  return {
    id: e.employeeId || e.id,
    name: fullName,
    photo: e.avatar || e._raw?.avatar || null,
    role: e.designation?.title || e.employeeType || '—',
    dept: e.department?.name || '—',
    loc: e.branch?.name || '—',
    doj: fmtDoj(e.dateOfJoining),
    status,
    stage,
    login,
    mgr,
    dna: computeDNA(e),
    _raw: e,
  };
}

// Friendly icon per request category / field
function requestIcon(category: string, fieldName: string): string {
  const hay = `${category || ''} ${fieldName || ''}`.toLowerCase();
  if (hay.includes('bank')) return 'bank';
  if (hay.includes('address')) return 'mapPin';
  if (hay.includes('emergency') || hay.includes('contact')) return 'phone';
  if (hay.includes('name')) return 'user';
  if (hay.includes('health') || hay.includes('blood')) return 'alert';
  if (hay.includes('id') || hay.includes('pan') || hay.includes('aadhaar')) return 'idcard';
  if (hay.includes('document')) return 'file';
  return 'pen';
}

function requestTypeLabel(category: string, fieldName: string): string {
  if (category) return category.charAt(0).toUpperCase() + category.slice(1);
  if (!fieldName) return 'Profile update';
  // BUG_249 fix: prefer the curated label map over camelCase splitting.
  return readableField(fieldName);
}

function isRiskSensitive(category: string, fieldName: string): boolean {
  const hay = `${category || ''} ${fieldName || ''}`.toLowerCase();
  return (
    hay.includes('bank') ||
    hay.includes('pan') ||
    hay.includes('aadhaar') ||
    hay.includes('salary') ||
    hay.includes('legal')
  );
}

// BUG_249 fix: map raw API field names to human-readable labels so the
// update-requests feed never shows camelCase identifiers like
// "profilePhoto" / "bankAccountNo" / "branchId" to HR.
const FIELD_LABEL_MAP: Record<string, string> = {
  profilePhoto: 'Profile photo',
  bankAccountNo: 'Bank account no',
  bankAccountNumber: 'Bank account no',
  bankName: 'Bank name',
  bankIfsc: 'Bank IFSC',
  ifscCode: 'Bank IFSC',
  branchId: 'Branch',
  branchName: 'Branch',
  departmentId: 'Department',
  designationId: 'Designation',
  companyId: 'Company',
  legalEntityId: 'Legal entity',
  reportingManagerId: 'Reporting manager',
  costCenter: 'Cost center',
  panNumber: 'PAN number',
  aadhaarNumber: 'Aadhaar number',
  passportNumber: 'Passport number',
  emergencyContactName: 'Emergency contact name',
  emergencyContactPhone: 'Emergency contact phone',
  dateOfJoining: 'Date of joining',
  dateOfBirth: 'Date of birth',
  gender: 'Gender',
  maritalStatus: 'Marital status',
  phone: 'Phone',
  personalEmail: 'Personal email',
  workEmail: 'Work email',
  email: 'Email',
  address: 'Address',
  bloodGroup: 'Blood group',
  employeeType: 'Employee type',
  employeeStatus: 'Employee status',
  employmentType: 'Employment type',
  location: 'Location',
  jobTitle: 'Job title',
  grade: 'Grade',
  shift: 'Shift',
};

function readableField(fieldName: string): string {
  if (!fieldName) return '';
  if (FIELD_LABEL_MAP[fieldName]) return FIELD_LABEL_MAP[fieldName];
  return fieldName
    .replace(/([A-Z])/g, ' $1')
    .replace(/[_-]/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function mapRequest(r: any): any {
  const emp = r.employee || {};
  const name = `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || emp.email || 'Employee';
  // BUG_248 fix: mask sensitive bank account numbers
  const maskSensitive = (val: string, field: string) => {
    if (!val) return '';
    const f = field.toLowerCase();
    if (f.includes('bankaccount') || f.includes('accountno') || f.includes('account_number') || f.includes('aadhaar')) {
      return val.length > 4 ? '••••' + val.slice(-4) : '••••';
    }
    // HRMS_BUG_624 — embedded/base64 blobs (photo data URIs etc.) are never
    // printed as text in any row.
    if (val.startsWith('data:') || (val.length > 160 && /^[A-Za-z0-9+/=\r\n]+$/.test(val.slice(0, 120)))) {
      return '(embedded data hidden)';
    }
    return val;
  };
  const field = r.fieldName || r.category || '';
  // HRMS_BUG_624 — a profile-photo update printed the whole file path / base64
  // data-URI in the widget row. Photos are never shown as text: the row reads
  // "Profile photo updated" plus a small thumbnail (or a View link).
  const isPhotoField = /photo|avatar/i.test(field);
  const rawNew = r.newValue ? String(r.newValue) : '';
  const looksLikePhotoData = (v: string) =>
    /^data:image[;,]/i.test(v) || /^data:[^,]{0,80};base64,/i.test(v) || /^\/?uploads\//i.test(v) || /\.(jpe?g|png|gif|webp)(\?|$)/i.test(v);
  const photoUrl = isPhotoField && rawNew && looksLikePhotoData(rawNew) ? rawNew : null;
  const oldVal = isPhotoField ? '' : r.oldValue ? maskSensitive(String(r.oldValue), field) : '';
  const newVal = isPhotoField ? '' : r.newValue ? maskSensitive(String(r.newValue), field) : '';
  let change = isPhotoField ? (rawNew ? 'Profile photo updated' : 'Profile photo removed') : newVal;
  if (!isPhotoField) {
    if (oldVal && newVal) change = `${oldVal} → ${newVal}`;
    else if (!newVal) change = r.reason || '—';
  }
  // BUG_249 fix: surface a readable field label (e.g. "Profile photo",
  // "Bank account no", "Branch") instead of the raw camelCase fieldName.
  const fieldLabel = readableField(r.fieldName);
  return {
    id: r.id,
    name,
    type: r.category ? requestTypeLabel(r.category, r.fieldName) : (fieldLabel || 'Profile update'),
    fieldLabel,
    change,
    age: ageFromNow(r.createdAt),
    icon: requestIcon(r.category, r.fieldName),
    risk: isRiskSensitive(r.category, r.fieldName),
    photoUrl,
    status: r.status,
    _raw: r,
  };
}

function ageFromNow(iso: any): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const diff = Date.now() - d.getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day === 1) return 'Yesterday';
  if (day < 7) return `${day} days ago`;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

function timeFromNow(iso: any): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const diff = Date.now() - d.getTime();
  const hr = Math.floor(diff / 3600000);
  if (hr < 12)
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  const day = Math.floor(hr / 24);
  if (day === 1) return 'Yesterday';
  if (day < 7) return `${day} days ago`;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

// Build the edit-log feed. Prefers super-admin audit logs; falls back to a
// synthesized feed from recent hires + pending requests so non-super-admins
// still see meaningful activity.
function buildEditLog(auditLogs: any[], employees: any[], requests: any[]): any[] {
  if (auditLogs && auditLogs.length > 0) {
    return auditLogs.slice(0, 8).map((l: any) => {
      const who = l.user?.name || l.user?.email || 'System';
      const detail = l.details || l.summary || '';
      return {
        who,
        what: `${(l.action || 'updated').replace(/_/g, ' ').toLowerCase()} —`,
        target: '',
        detail,
        when: timeFromNow(l.createdAt),
      };
    });
  }
  // Fallback: recent hires + pending requests
  const out: any[] = [];
  const recent = [...employees]
    .sort((a, b) => {
      const da = parseDate(a._raw?.dateOfJoining || a._raw?.createdAt)?.getTime() || 0;
      const dbv = parseDate(b._raw?.dateOfJoining || b._raw?.createdAt)?.getTime() || 0;
      return dbv - da;
    })
    .slice(0, 4);
  for (const e of recent) {
    out.push({
      who: 'HR',
      what: 'added',
      target: e.name,
      detail: `New joiner · ${e.dept}`,
      when: e.doj,
    });
  }
  for (const r of requests.slice(0, 4)) {
    out.push({
      who: r.name,
      what: 'requested',
      target: r.type,
      detail: r.change,
      when: r.age,
    });
  }
  return out.slice(0, 8);
}

// ─── derivations from the live employee list ───────────────────────────────
function buildDepts(employees: any[]): any[] {
  const counts: Record<string, number> = {};
  for (const e of employees) {
    const k = e.dept || '—';
    counts[k] = (counts[k] || 0) + 1;
  }
  let i = 0;
  return Object.entries(counts)
    .map(([k, n]) => ({
      k,
      n,
      c: DEPT_COLORS[k] || FALLBACK_DEPT_COLORS[i++ % FALLBACK_DEPT_COLORS.length],
    }))
    .sort((a, b) => b.n - a.n);
}

function buildPipeline(employees: any[]): any[] {
  const probation = employees.filter((e) => e.status === 'Probation').length;
  const confirmed = employees.filter((e) => e.status === 'Active').length;
  const notice = employees.filter((e) => e.status === 'Notice').length;
  const exited = employees.filter((e) => e.status === 'Inactive').length;
  return [
    { k: 'Pre-joining', n: 0, c: '#6366f1', bg: '#eef2ff', sub: 'Offer accepted' },
    { k: 'Probation', n: probation, c: '#d97706', bg: '#fffbeb', sub: probation ? `${probation} on probation` : 'No one currently' },
    { k: 'Confirmed', n: confirmed, c: '#16a34a', bg: '#f0fdf4', sub: 'Core workforce' },
    { k: 'Transfer', n: 0, c: '#0284c7', bg: '#f0f9ff', sub: 'In progress' },
    { k: 'Notice period', n: notice, c: '#ea580c', bg: '#fff7ed', sub: notice ? `${notice} serving notice` : 'None currently' },
    { k: 'Exited', n: exited, c: '#dc2626', bg: '#fef2f2', sub: exited ? `${exited} separated (not in headcount)` : 'No exits' },
  ];
}

function buildSectionHealth(employees: any[]): any[] {
  // BUG_377/439 — only the remaining required sections (no Health / Statutory)
  return DNA_REQUIRED.map((s) => {
    const filled = employees.filter((e) => (e.dna || '')[s.i] === '1').length;
    const v = employees.length ? Math.round((filled / employees.length) * 100) : 0;
    return { k: s.name, v };
  });
}

function buildHeadcountTrend(employees: any[]): any {
  const now = new Date();
  const months: string[] = [];
  const headcount: number[] = [];
  const joins: number[] = [];
  const exits: number[] = [];
  for (let i = 11; i >= 0; i--) {
    const m = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const mEnd = new Date(now.getFullYear(), now.getMonth() - i + 1, 0, 23, 59, 59);
    months.push(MONTHS[m.getMonth()]);
    let hc = 0;
    let j = 0;
    for (const e of employees) {
      const doj = parseDate(e._raw?.dateOfJoining);
      // BUG_630 — the trend uses the SAME definition as the Total headcount
      // KPI: current employees only (exited people are never counted — there
      // is no exit date on the record to reconstruct historical headcount).
      const exited =
        e.status === 'Inactive' ||
        ['terminated', 'resigned', 'inactive'].includes(String(e._raw?.status || '').toLowerCase());
      if (doj && doj <= mEnd && !exited) hc += 1;
      if (doj && doj.getMonth() === m.getMonth() && doj.getFullYear() === m.getFullYear() && !exited) j += 1;
    }
    headcount.push(hc);
    joins.push(j);
    exits.push(0); // exit date not carried on the employee record
  }
  return { months, headcount, joins, exits };
}

function buildUpcoming(employees: any[], events: any): any {
  const now = new Date();
  const WINDOW_DAYS = 30;
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  // Probation endings (BUG_621) — ONLY probation employees whose estimated end
  // (DOJ + 6 months) falls inside the window or is already overdue. The widget
  // used to list every probation employee, even people whose probation was not
  // due yet.
  const probation = employees
    .filter((e) => e.status === 'Probation' && e._raw?.dateOfJoining)
    .map((e) => {
      const doj = parseDate(e._raw.dateOfJoining);
      const end = new Date(doj);
      end.setMonth(end.getMonth() + 6);
      const days = Math.round((end.getTime() - startToday.getTime()) / 86400000);
      return { e, end, days };
    })
    .filter((p) => p.days <= WINDOW_DAYS)
    .sort((a, b) => a.days - b.days)
    .slice(0, 6)
    .map(({ e, end, days }) => ({
      name: e.name,
      photo: e.photo,
      meta: `${e.role} · ${e.dept}`,
      when: days < 0 ? 'Overdue' : days === 0 ? 'Today' : days <= 14 ? `${days}d left` : `${String(end.getDate()).padStart(2, '0')}/${String(end.getMonth() + 1).padStart(2, '0')}`,
    }));

  // Birthdays (BUG_622) — the client employee list has NO dateOfBirth, so the
  // birthdays come from GET /api/employees/dashboard (computed from
  // employees.dateOfBirth by DAY+MONTH within the next 30 days).
  const birthdays: any[] = (Array.isArray(events?.birthdays) ? events.birthdays : [])
    .slice(0, 6)
    .map((b: any) => ({
      name: b.name,
      photo: null,
      meta: `${b.designation && b.designation !== '—' ? `${b.designation} · ` : ''}${b.dept || ''}${b.turning ? ` · turns ${b.turning}` : ''}`,
      when: b.daysUntil === 0 ? 'Today' : b.daysUntil <= 14 ? `${b.daysUntil}d` : b.date,
    }));

  // Work anniversaries (BUG_622) — completed years and the exact date come
  // from the real dateOfJoining (server-computed, same 30-day window).
  const anniversaries: any[] = (Array.isArray(events?.anniversaries) ? events.anniversaries : [])
    .slice(0, 6)
    .map((a: any) => ({
      name: a.name,
      photo: null,
      meta: `${a.years} year${a.years === 1 ? '' : 's'} · ${a.dept || ''}`,
      when: a.daysUntil === 0 ? 'Today' : a.daysUntil <= 14 ? `${a.daysUntil}d` : a.date,
    }));

  return { probation, birthdays, anniversaries };
}

// ─── Spark ────────────────────────────────────────────────────────────────
function Spark({ data, color, w = 90, h = 30 }: any) {
  const mx = Math.max(...data),
    mn = Math.min(...data);
  const pts = data.map(
    (v: number, i: number) =>
      [i * (w / (data.length - 1)), h - ((v - mn) / (mx - mn || 1)) * (h - 4) - 2] as [number, number],
  );
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  return (
    <svg className="spark" width={w} height={h}>
      <path d={d + ` L${w} ${h} L0 ${h}Z`} fill={color} opacity=".1" />
      <path d={d} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

// ─── HeadcountChart ────────────────────────────────────────────────────────
function HeadcountChart({ trend }: any) {
  const W = 560,
    H = 190,
    P = { l: 34, r: 10, t: 14, b: 26 };
  const [hov, setHov] = useState(trend.headcount.length - 1);
  const hc = trend.headcount;
  const mx = Math.max(...hc, 1) + 10;
  const mn = Math.max(0, Math.min(...hc) - 10);
  const x = (i: number) => P.l + i * ((W - P.l - P.r) / (hc.length - 1));
  const y = (v: number) => P.t + (1 - (v - mn) / (mx - mn || 1)) * (H - P.t - P.b);
  const line = hc.map((v: number, i: number) => (i ? 'L' : 'M') + x(i) + ' ' + y(v)).join(' ');
  const jMax = Math.max(...trend.joins, ...trend.exits, 1);
  const barH = (n: number) => (n / jMax) * 24;
  const bw = 7;
  const hovSafe = Math.min(hov, hc.length - 1);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: '100%', height: 'auto', display: 'block' }}
      onMouseLeave={() => setHov(hc.length - 1)}
    >
      <defs>
        <linearGradient id="hcg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#16a34a" stopOpacity=".18" />
          <stop offset="1" stopColor="#16a34a" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[mn, (mn + mx) / 2, mx].map((v, i) => (
        <g key={i}>
          <line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} stroke="#f1f5f9" />
          <text x={P.l - 8} y={y(v) + 4} fontSize="10" fill="#94a3b8" textAnchor="end">
            {Math.round(v)}
          </text>
        </g>
      ))}
      {trend.joins.map((j: number, i: number) => (
        <g key={i}>
          <rect x={x(i) - bw - 1} y={H - P.b - barH(j)} width={bw} height={barH(j)} rx="2" fill="#bfdbfe" />
          <rect x={x(i) + 1} y={H - P.b - barH(trend.exits[i])} width={bw} height={barH(trend.exits[i])} rx="2" fill="#fecaca" />
        </g>
      ))}
      <path d={line + ` L${x(hc.length - 1)} ${H - P.b} L${x(0)} ${H - P.b}Z`} fill="url(#hcg)" />
      <path d={line} fill="none" stroke="#16a34a" strokeWidth="2.5" strokeLinejoin="round" />
      {trend.months.map((m: string, i: number) => (
        <text
          key={m + i}
          x={x(i)}
          y={H - 8}
          fontSize="10"
          fill={hovSafe === i ? '#0f172a' : '#94a3b8'}
          fontWeight={hovSafe === i ? 700 : 400}
          textAnchor="middle"
        >
          {m}
        </text>
      ))}
      <line x1={x(hovSafe)} x2={x(hovSafe)} y1={P.t} y2={H - P.b} stroke="#16a34a" strokeDasharray="3 3" opacity=".5" />
      <circle cx={x(hovSafe)} cy={y(hc[hovSafe])} r="5" fill="#fff" stroke="#16a34a" strokeWidth="2.5" />
      <g transform={`translate(${Math.min(x(hovSafe) + 10, W - 130)}, ${Math.max(y(hc[hovSafe]) - 50, 4)})`}>
        <rect width="118" height="44" rx="8" fill="#0f172a" />
        <text x="10" y="18" fontSize="11" fill="#fff" fontWeight="700">
          {trend.months[hovSafe]} · {hc[hovSafe]} staff
        </text>
        <text x="10" y="34" fontSize="10" fill="#93c5fd">
          +{trend.joins[hovSafe]} joined
        </text>
        <text x="66" y="34" fontSize="10" fill="#fca5a5">
          −{trend.exits[hovSafe]} exited
        </text>
      </g>
      {trend.months.map((_m: string, i: number) => (
        <rect
          key={i}
          x={x(i) - 22}
          y={0}
          width={44}
          height={H}
          fill="transparent"
          onMouseEnter={() => setHov(i)}
        />
      ))}
    </svg>
  );
}

// ─── Donut ──────────────────────────────────────────────────────────────────
function Donut({ data, size = 132 }: any) {
  const total = data.reduce((a: number, b: any) => a + b.n, 0) || 1;
  const r = 50,
    c = 2 * Math.PI * r;
  // Precompute each segment's arc length and cumulative offset (pure, no
  // reassignment during render — keeps the React Compiler happy).
  const lens: number[] = data.map((d: any) => (d.n / total) * c);
  const offsets: number[] = lens.map((_: number, i: number) =>
    lens.slice(0, i).reduce((a: number, b: number) => a + b, 0),
  );
  return (
    <svg width={size} height={size} viewBox="0 0 132 132">
      <g transform="rotate(-90 66 66)">
        {data.map((d: any, i: number) => (
          <circle
            key={d.k}
            cx="66"
            cy="66"
            r={r}
            fill="none"
            stroke={d.c}
            strokeWidth="16"
            strokeDasharray={`${Math.max(lens[i] - 2, 0)} ${c}`}
            strokeDashoffset={-offsets[i]}
          />
        ))}
      </g>
      <text x="66" y="64" textAnchor="middle" fontSize="24" fontWeight="800" fill="#0f172a">
        {total}
      </text>
      <text x="66" y="80" textAnchor="middle" fontSize="10" fill="#64748b">
        employees
      </text>
    </svg>
  );
}

// ─── OverviewTab ────────────────────────────────────────────────────────────
function OverviewTab({ go, openEmp, toast, employees, requests, editLog, trend, depts, sectionHealth, pipeline, upcoming }: any) {
  const [up, setUp] = useState('probation');
  // BUG_623 — Profile health "Remind employees" actually SENDS the reminder:
  // POST /api/employees/dashboard persists an in-app notification per employee
  // (and attempts the email), then the toast confirms how many went out.
  const [remindBusy, setRemindBusy] = useState(false);
  const remindIncomplete = async () => {
    if (remindBusy) return;
    setRemindBusy(true);
    try {
      const res = await fetch(apiUrl('/api/employees/dashboard'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'remind-profile' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data?.error || 'Reminder could not be sent. Please try again.', 'red');
        return;
      }
      const bits: string[] = [`${data.notified ?? 0} in-app notification(s)`, `${data.emailSent ?? 0} email(s) delivered`];
      if (data.emailFailed) bits.push(`${data.emailFailed} email(s) failed`);
      if (data.skipped) bits.push(`${data.skipped} skipped (no address/account)`);
      toast(`Reminder sent to ${data.total ?? incomplete.length} employee(s) — ${bits.join(', ')}.`);
    } catch {
      toast('Network error — reminder not sent. Please try again.', 'red');
    } finally {
      setRemindBusy(false);
    }
  };
  const [reqs, setReqs] = useState<any[]>(requests);
  // Adjust local copy when the parent's requests prop changes — done at
  // render time (react.dev "adjusting state when a prop changes" pattern)
  // instead of an effect to avoid the cascading-render lint error.
  const [lastRequests, setLastRequests] = useState<any[]>(requests);
  if (requests !== lastRequests) {
    setLastRequests(requests);
    setReqs(requests);
  }

  const act = (r: any, ok: boolean) => {
    setReqs(reqs.filter((x) => x !== r));
    toast(`${r.type} for ${r.name} ${ok ? 'approved' : 'rejected'}`);
  };
  const upList = upcoming[up === 'probation' ? 'probation' : up === 'bday' ? 'birthdays' : 'anniversaries'] || [];

  // BUG_630 — Total headcount counts only ACTIVE employees (Probation +
  // Confirmed + Notice); exited employees are excluded so the lifecycle stages
  // add up to the headline number.
  const total = employees.filter((e: any) => e.status !== 'Inactive').length;
  const monthAgo = new Date();
  monthAgo.setMonth(monthAgo.getMonth() - 1);
  const newJoiners = employees.filter((e: any) => {
    const doj = parseDate(e._raw?.dateOfJoining);
    return doj && doj >= monthAgo;
  });
  const incomplete = employees.filter((e: any) => dnaIncomplete(e.dna));
  const exited = employees.filter((e: any) => e.status === 'Inactive');
  // Attrition = exits / everyone who has ever been employed here (active +
  // exited) — dividing by the active-only headcount understated it.
  const everEmployed = total + exited.length;
  const attritionRate = everEmployed ? ((exited.length / everEmployed) * 100).toFixed(1) : '0.0';
  const lastMonthCount = trend.headcount[trend.headcount.length - 2] || 0;
  const growthPct = lastMonthCount ? (((total - lastMonthCount) / lastMonthCount) * 100).toFixed(1) : '0.0';

  return (
    <>
      <div className="kpis">
        <div className="card kpi" style={{ '--acc': '#16a34a' } as any}>
          <div className="top">
            Total headcount <Icon name="users" size={16} />
          </div>
          <div className="v">
            {total}
            {lastMonthCount > 0 && <small>{Number(growthPct) >= 0 ? '+' : ''}{growthPct}%</small>}
          </div>
          <div className="s">vs. {lastMonthCount} last month</div>
          <Spark data={trend.headcount} color="#16a34a" />
        </div>
        <div className="card kpi" style={{ '--acc': '#2563eb' } as any}>
          <div className="top">
            New joiners · {new Date().toLocaleDateString('en', { month: 'short' })} <Icon name="userPlus" size={16} />
          </div>
          <div className="v">{newJoiners.length}</div>
          <div className="s">
            {newJoiners.filter((e: any) => e.login === 'None').length} without login set up
          </div>
          <Spark data={trend.joins} color="#2563eb" />
        </div>
        <div className="card kpi" style={{ '--acc': '#f59e0b' } as any}>
          <div className="top">
            Profiles incomplete <Icon name="alert" size={16} />
          </div>
          <div className="v">{incomplete.length}</div>
          <div className="s">Missing a required section</div>
        </div>
        <div className="card kpi" style={{ '--acc': '#dc2626' } as any}>
          <div className="top">
            Attrition <Icon name="userX" size={16} />
          </div>
          <div className="v">{attritionRate}%</div>
          <div className="s">
            {exited.length} exits · {employees.filter((e: any) => e.status === 'Notice').length} on notice
          </div>
          <Spark data={trend.exits.length ? trend.exits : [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]} color="#dc2626" />
        </div>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-h">
          <div>
            <h4>Employee lifecycle</h4>
            <p>Where everyone is today. Click a stage to filter the directory.</p>
          </div>
          <button className="link" onClick={() => go('list')}>
            Open directory <Icon name="chevRight" size={14} />
          </button>
        </div>
        <div className="river">
          {pipeline.map((s: any) => (
            <div
              key={s.k}
              className="stage"
              style={{ '--bg-s': s.bg, '--c': s.c } as any}
              onClick={() => {
                // BUG_237 fix: navigate to the dedicated lifecycle page
                // instead of just flipping to the Directory tab.
                const stageRoute: Record<string, string> = {
                  Probation: 'probation',
                  Transfer: 'transfer',
                  'Notice period': 'notice',
                  Exited: 'termination',
                };
                const route = stageRoute[s.k as string];
                if (route) go(route);
                else go('list');
              }}
            >
              <div className="k">{s.k}</div>
              <div className="n">{s.n}</div>
              <div className="s">{s.sub}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-h">
            <div>
              <h4>Headcount trend · 12 months</h4>
              <p>Net growth with monthly joiners and exits</p>
            </div>
            <div className="dna-legend">
              <span>
                <i style={{ background: '#16a34a' }} />
                Headcount
              </span>
              <span>
                <i style={{ background: '#bfdbfe' }} />
                Joined
              </span>
              <span>
                <i style={{ background: '#fecaca' }} />
                Exited
              </span>
            </div>
          </div>
          <div className="card-b">
            <HeadcountChart trend={trend} />
          </div>
        </div>
        <div className="card">
          <div className="card-h">
            <div>
              <h4>By department</h4>
              <p>Active workforce split</p>
            </div>
          </div>
          <div className="card-b" style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
            <Donut data={depts} />
            <div style={{ flex: 1 }}>
              {depts.map((d: any) => (
                <div
                  key={d.k}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, padding: '3.5px 0' }}
                >
                  <i style={{ width: 8, height: 8, borderRadius: 2, background: d.c }} />
                  <span style={{ flex: 1, color: 'var(--ink-2)' }}>{d.k}</span>
                  <b>{d.n}</b>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="grid-3">
        <div className="card">
          <div className="card-h">
            <div>
              <h4>Profile health</h4>
              <p>Required sections complete, company-wide</p>
            </div>
          </div>
          <div className="card-b">
            {sectionHealth.map((s: any) => (
              <div className="bar-row" key={s.k}>
                <span>{s.k}</span>
                <div className="track">
                  <i
                    style={{
                      width: s.v + '%',
                      background: s.v >= 90 ? '#16a34a' : s.v >= 75 ? '#f59e0b' : '#ef4444',
                    }}
                  />
                </div>
                <b>{s.v}%</b>
              </div>
            ))}
            {/* BUG_623 — real reminder delivery (notification + email) with a
                confirmation that reports the counts, not a fake toast */}
            <button
              className="btn btn-soft sm"
              style={{ marginTop: 10, width: '100%', justifyContent: 'center' }}
              disabled={remindBusy || incomplete.length === 0}
              onClick={remindIncomplete}
            >
              <Icon name={remindBusy ? 'refresh' : 'send'} size={13} />
              {remindBusy ? 'Sending…' : `Remind ${incomplete.length} employees`}
            </button>
          </div>
        </div>

        <div className="card">
          <div className="card-h">
            <div>
              <h4>Coming up</h4>
            </div>
            <div className="subtabs">
              <button className={up === 'probation' ? 'on' : ''} onClick={() => setUp('probation')}>
                <Icon name="hourglass" size={12} />
                Probation
              </button>
              <button className={up === 'bday' ? 'on' : ''} onClick={() => setUp('bday')}>
                <Icon name="cake" size={12} />
                Birthdays
              </button>
              <button className={up === 'anniv' ? 'on' : ''} onClick={() => setUp('anniv')}>
                <Icon name="award" size={12} />
                Work anniv.
              </button>
            </div>
          </div>
          <div className="card-b mini-list">
            {upList.length === 0 && (
              <div style={{ textAlign: 'center', padding: 24, color: 'var(--mute)' }}>
                <Icon name="check" size={22} style={{ color: 'var(--green)' }} />
                <p style={{ margin: '6px 0 0' }}>Nothing scheduled.</p>
              </div>
            )}
            {upList.map((u: any) => (
              <div className="mini" key={u.name + u.when}>
                <Avatar name={u.name} size={30} photo={u.photo} />
                <div className="t">
                  <b>{u.name}</b>
                  <span>{u.meta}</span>
                </div>
                <span className={'when' + (u.when === 'Today' ? ' today' : '')}>{u.when}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="card-h">
            <div>
              <h4>Quick actions</h4>
            </div>
          </div>
          <div className="card-b qa">
            {[
              ['Add employee', 'userPlus', 'add', '#16a34a', '#dcfce7'],
              ['Bulk import', 'upload', 'import', '#2563eb', '#dbeafe'],
              ['Reset password', 'key', 'settings', '#7c3aed', '#ede9fe'],
              ['Transfer', 'arrows', 'transfer', '#0284c7', '#e0f2fe'],
              ['Confirm probation', 'userCheck', 'probation', '#d97706', '#fef3c7'],
              ['Org chart', 'org', 'org', '#475569', '#f1f5f9'],
            ].map(([l, ic, r, c, bg]: any) => (
              <button key={l} onClick={() => go(r)} style={{ '--qc': c, '--qbg': bg } as any}>
                <span className="qi">
                  <Icon name={ic} size={17} />
                </span>
                {l}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-h">
            <div>
              <h4>
                Update requests{' '}
                <span className="pill" style={{ background: '#fef3c7', color: '#b45309', marginLeft: 6 }}>
                  {reqs.length} pending
                </span>
              </h4>
              <p>Changes employees made in self-service, waiting for HR approval</p>
            </div>
            <button className="link" onClick={() => go('requests')}>
              View all <Icon name="chevRight" size={14} />
            </button>
          </div>
          <div className="card-b">
            {reqs.length === 0 && (
              <div style={{ textAlign: 'center', padding: 30, color: 'var(--mute)' }}>
                <Icon name="check" size={28} style={{ color: 'var(--green)' }} />
                <p>All caught up. No pending requests.</p>
              </div>
            )}
            {reqs.slice(0, 8).map((r: any) => (
              <div className="req-item" key={r.id || r.name + r.type}>
                {/* BUG_624 — photo updates show a small clickable thumbnail,
                    never the file path / base64 string */}
                {r.photoUrl ? (
                  <a
                    className="req-thumb"
                    href={r.photoUrl}
                    target="_blank"
                    rel="noreferrer"
                    title="View photo"
                    onClick={(ev: any) => ev.stopPropagation()}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={r.photoUrl} alt="" />
                  </a>
                ) : (
                  <div className={'req-ic' + (r.risk ? ' risk' : '')}>
                    <Icon name={r.icon} size={15} />
                  </div>
                )}
                <div className="t">
                  <b>{r.name}</b>
                  <span className="ty">{r.type}</span>
                  {r.risk && (
                    <span
                      className="pill"
                      style={{ background: '#fef2f2', color: '#dc2626', marginLeft: 6, padding: '1px 7px', fontSize: 10.5 }}
                    >
                      Payroll-sensitive
                    </span>
                  )}
                  <p>{r.change}</p>
                  <small>{r.age}</small>
                </div>
                <div className="req-acts">
                  <button className="no-b" onClick={() => act(r, false)} title="Reject">
                    <Icon name="x" size={14} />
                  </button>
                  <button className="ok-b" onClick={() => act(r, true)} title="Approve">
                    <Icon name="check" size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="card">
          <div className="card-h">
            <div>
              <h4>Edit log</h4>
              <p>Latest profile changes</p>
            </div>
            <button className="link" onClick={() => go('editlog')}>
              Full log <Icon name="chevRight" size={14} />
            </button>
          </div>
          <div className="card-b log">
            {editLog.length === 0 && (
              <div style={{ textAlign: 'center', padding: 24, color: 'var(--mute)' }}>
                <p style={{ margin: 0 }}>No recent activity.</p>
              </div>
            )}
            {editLog.map((l: any, i: number) => (
              <div className="log-i" key={i}>
                <span className="w">{l.when}</span>
                <b>{l.who}</b> {l.what} <b>{l.target}</b>
                <div className="d">{l.detail}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

// ─── copyText — clipboard with fallback ────────────────────────────────────
// navigator.clipboard is unavailable (or rejects) in insecure contexts and
// some browsers — the copy then silently failed while the toast claimed
// success. Try the async clipboard API first, then fall back to a temporary
// textarea + execCommand('copy'). Returns whether a copy actually happened.
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to the legacy path */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// ─── PasswordCell — Directory "view password" ─────────────────────────────
// Shows the employee's CURRENT login password (the plaintext mirror synced by
// every password-issuing flow). Masked by default, per-row reveal toggle, a
// copy button and an Update button that jumps straight into the assign/reset
// password modal. HR can copy the password and log in as that employee — the
// value shown is exactly what the login route verifies.
function PasswordCell({ password, toast, onUpdate }: { password: string | null; toast: (m: string, t?: string) => void; onUpdate?: () => void }) {
  const [show, setShow] = useState(false);
  if (!password) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 11.5, color: 'var(--mute)' }}>Not set</span>
        {onUpdate && (
          <button
            type="button"
            title="Set password"
            onClick={(ev) => { ev.stopPropagation(); onUpdate(); }}
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, display: 'flex', color: 'var(--mute-2)' }}
          >
            <Icon name="key" size={14} />
          </button>
        )}
      </div>
    );
  }
  const copy = async () => {
    const ok = await copyText(password);
    toast(ok ? 'Password copied to clipboard.' : 'Copy failed — select the password text and copy manually.', ok ? 'blue' : 'red');
  };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span
        className="mono"
        style={{ minWidth: 84, fontSize: 12, fontWeight: 600, color: 'var(--ink)', letterSpacing: show ? 0.3 : 1.2 }}
      >
        {show ? password : '•'.repeat(Math.min(password.length, 12))}
      </span>
      <button
        type="button"
        title={show ? 'Hide password' : 'Show password'}
        onClick={(ev) => { ev.stopPropagation(); setShow(!show); }}
        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, display: 'flex', color: 'var(--mute-2)' }}
      >
        <Icon name={show ? 'eyeOff' : 'eye'} size={14} />
      </button>
      <button
        type="button"
        title="Copy password"
        onClick={(ev) => { ev.stopPropagation(); copy(); }}
        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, display: 'flex', color: 'var(--mute-2)' }}
      >
        <Icon name="copy" size={14} />
      </button>
      {onUpdate && (
        <button
          type="button"
          title="Update password"
          onClick={(ev) => { ev.stopPropagation(); onUpdate(); }}
          style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, display: 'flex', color: 'var(--mute-2)' }}
        >
          <Icon name="key" size={14} />
        </button>
      )}
    </div>
  );
}

// ─── DirectoryTab ──────────────────────────────────────────────────────────
function DirectoryTab({ openEmp, openPw, toast, go, employees, onSaved }: any) {
  const [q, setQ] = useState('');
  // BUG_616/620 — Status (Active / Inactive) is separated from the employment
  // STAGE (Probation / Confirmed / Notice) and from the Incomplete / No-login
  // flags, exactly per spec. Probation is no longer a status chip.
  const [f, setF] = useState('All');       // Status
  const [stg, setStg] = useState('All');   // Employment stage
  const [flag, setFlag] = useState('All'); // Flags
  const [view, setView] = useState('table');
  // BUG_619 — the directory used to render at a different size after every
  // refresh. The density/view choice is now STORED (localStorage) and applied
  // on load, so the table is the same size every time.
  const [density, setDensity] = useState('comfortable');
  const [sel, setSel] = useState<any[]>([]);
  // BUG_534/BUG_535 — bulk password generation now really calls the API
  const [bulkBusy, setBulkBusy] = useState(false);
  const statusFilters = ['All', 'Active', 'Inactive'];
  const stageFilters = ['All', 'Probation', 'Confirmed', 'Notice'];
  const flagFilters = ['All', 'Incomplete', 'No login'];

  useEffect(() => {
    try {
      const d = localStorage.getItem('emp_dir_density');
      if (d === 'compact' || d === 'comfortable') setDensity(d);
      const v = localStorage.getItem('emp_dir_view');
      if (v === 'cards' || v === 'table') setView(v);
    } catch { /* storage unavailable */ }
  }, []);
  const storePref = (key: string, value: string) => {
    try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
  };

  function match(e: any, statusK: string, stageK: string, flagK: string) {
    if (statusK !== 'All' && e.status !== statusK) return false;
    if (stageK !== 'All' && e.stage !== stageK) return false;
    if (flagK === 'Incomplete' && !dnaIncomplete(e.dna)) return false;
    if (flagK === 'No login' && !(e.login === 'None' || e.login === 'Expired')) return false;
    return true;
  }
  // Chip counts apply the OTHER filter groups, so each group shows how many
  // rows its selection would yield together with the active filters.
  const countFor = (group: 'status' | 'stage' | 'flag', k: string) =>
    employees.filter((e: any) => match(e, group === 'status' ? k : f, group === 'stage' ? k : stg, group === 'flag' ? k : flag)).length;
  const list = employees.filter(
    (e: any) =>
      match(e, f, stg, flag) &&
      (e.name + e.id + e.role + e.dept).toLowerCase().includes(q.toLowerCase()),
  );
  const all = list.length > 0 && list.every((e: any) => sel.includes(e.id));
  const tog = (id: any) =>
    setSel(sel.includes(id) ? sel.filter((x: any) => x !== id) : [...sel, id]);

  return (
    <div className="card">
      <div className="card-h">
        <div>
          <h4>Employee directory</h4>
          <p>
            {list.length} of {employees.length} shown · Profile DNA: green = required sections, blue =
            optional
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn sm">
            <Icon name="download" size={14} />
            Export
          </button>
          <button className="btn btn-primary sm" onClick={() => go('add')}>
            <Icon name="plus" size={14} />
            Add employee
          </button>
        </div>
      </div>
      <div className="toolbar">
        <div className="search-in">
          <Icon name="search" size={15} />
          <input
            placeholder="Search name, ID, role…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="chips">
          <span className="chip-lbl">Status</span>
          {statusFilters.map((k) => (
            <button key={'s' + k} className={'chip' + (f === k ? ' on' : '')} onClick={() => setF(k)}>
              {k}
              <em>{countFor('status', k)}</em>
            </button>
          ))}
          <span className="chip-lbl">Stage</span>
          {stageFilters.map((k) => (
            <button key={'g' + k} className={'chip' + (stg === k ? ' on' : '')} onClick={() => setStg(k)}>
              {k}
              <em>{countFor('stage', k)}</em>
            </button>
          ))}
          <span className="chip-lbl">Flags</span>
          {flagFilters.map((k) => (
            <button key={'f' + k} className={'chip' + (flag === k ? ' on' : '')} onClick={() => setFlag(k)}>
              {k}
              <em>{countFor('flag', k)}</em>
            </button>
          ))}
        </div>
        {/* BUG_619 — persisted density so the directory renders the same size
            on every load (comfortable / compact) */}
        <button
          className={'btn sm' + (density === 'compact' ? ' btn-soft' : '')}
          title="Row density (remembered on this device)"
          onClick={() => {
            const v = density === 'compact' ? 'comfortable' : 'compact';
            setDensity(v);
            storePref('emp_dir_density', v);
          }}
        >
          <Icon name="sliders" size={13} />
          {density === 'compact' ? 'Compact' : 'Comfortable'}
        </button>
        <div className="view-t">
          <button className={view === 'table' ? 'on' : ''} onClick={() => { setView('table'); storePref('emp_dir_view', 'table'); }}>
            <Icon name="list" />
          </button>
          <button className={view === 'cards' ? 'on' : ''} onClick={() => { setView('cards'); storePref('emp_dir_view', 'cards'); }}>
            <Icon name="grid" />
          </button>
        </div>
      </div>
      {sel.length > 0 && (
        <div className="bulkbar">
          <b>{sel.length} selected</b>
          <span className="grow" />
          <button
            disabled={bulkBusy}
            onClick={async () => {
              // BUG_534/BUG_535 — generate + persist passwords via the
              // credentials API (this button previously only toasted).
              const ids = sel
                .map((sid: any) => employees.find((x: any) => x.id === sid)?._raw?.id || sid)
                .filter(Boolean);
              if (ids.length === 0 || bulkBusy) return;
              setBulkBusy(true);
              try {
                const res = await fetch(apiUrl('/api/employees/credentials'), {
                  method: 'POST',
                  headers: getAuthHeaders(),
                  body: JSON.stringify({ mode: 'selected', employeeIds: ids, notifyEmail: true, forceChange: true }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                  toast(data?.error || 'Password generation failed', 'red');
                  return;
                }
                const s = data?.summary || {};
                const rows: CredentialResult[] = Array.isArray(data?.results) ? data.results : [];
                const failedRows: CredentialResult[] = rows.filter((r) => !r.success);
                const emailFailRows: CredentialResult[] = rows.filter((r) => r.success && r.emailSent === false);
                const emailFailCount: number = s.emailsFailed ?? emailFailRows.length;
                const firstEmailError: string | undefined = emailFailRows[0]?.emailError;
                const savedCount: number = s.succeeded ?? (ids.length - failedRows.length);
                if (failedRows.length > 0) {
                  toast(`Password save FAILED for ${failedRows.length} employee(s): ${failedRows[0]?.error || 'unknown error'}`, 'red');
                }
                // HRMS_BUG_286 — password-save result and email result are reported
                // separately; an undelivered email is an ERROR toast (not a green
                // success) and never shows the raw provider text or addresses.
                if (emailFailCount > 0) {
                  toast(
                    `Passwords saved for ${savedCount} employee(s), but the credentials email was not delivered for ${emailFailCount}. ${friendlyEmailError(firstEmailError)}`,
                    'red',
                  );
                } else {
                  toast(`Passwords saved for ${savedCount} employees — credentials emailed for ${s.emailsSent ?? 0}.`);
                }
                setSel([]);
                if (onSaved) onSaved();
              } catch {
                toast('Network error — passwords were not generated. Please try again.', 'red');
              } finally {
                setBulkBusy(false);
              }
            }}
          >
            <Icon name="key" size={13} />
            {bulkBusy ? 'Generating…' : 'Generate passwords'}
          </button>
          <button
            onClick={() => {
              toast(`Reminder sent to ${sel.length} employees`);
              setSel([]);
            }}
          >
            <Icon name="send" size={13} />
            Remind to complete
          </button>
          <button>
            <Icon name="download" size={13} />
            Export
          </button>
          <button onClick={() => setSel([])}>
            <Icon name="x" size={13} />
          </button>
        </div>
      )}
      {view === 'table' ? (
        <table className={'tbl' + (density === 'compact' ? ' tbl-compact' : '')}>
          <thead>
            <tr>
              <th style={{ width: 36 }}>
                <input
                  type="checkbox"
                  className="cb"
                  checked={all}
                  onChange={() => setSel(all ? [] : list.map((e: any) => e.id))}
                />
              </th>
              <th>Employee</th>
              <th>Department</th>
              <th>Location</th>
              <th>Joined</th>
              <th>Status</th>
              <th>Profile DNA</th>
              <th>Login</th>
              <th>Password</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {list.map((e: any) => (
              <tr
                key={e.id}
                className={sel.includes(e.id) ? 'sel' : ''}
                onClick={() => openEmp(e)}
              >
                <td onClick={(ev) => ev.stopPropagation()}>
                  <input
                    type="checkbox"
                    className="cb"
                    checked={sel.includes(e.id)}
                    onChange={() => tog(e.id)}
                  />
                </td>
                <td>
                  <div className="who">
                    <Avatar name={e.name} size={32} photo={e.photo} />
                    <div>
                      <b>{e.name}</b>
                      <span>
                        {e.role} · <span className="mono" style={{ fontSize: 10.5 }}>{e.id}</span>
                      </span>
                    </div>
                  </div>
                </td>
                <td>{e.dept}</td>
                <td style={{ color: 'var(--mute)' }}>{e.loc}</td>
                <td style={{ color: 'var(--mute)', whiteSpace: 'nowrap' }}>{e.doj}</td>
                <td>
                  <Pill label={e.status} />
                </td>
                <td>
                  <ProfileDNA dna={e.dna} />
                </td>
                <td>
                  {e.login === 'Active' ? (
                    <span
                      style={{
                        color: 'var(--green-d)',
                        fontSize: 12,
                        fontWeight: 600,
                        display: 'flex',
                        gap: 5,
                        alignItems: 'center',
                      }}
                    >
                      <Icon name="shield" size={13} />
                      Active
                    </span>
                  ) : (
                    <Pill label={e.login === 'None' ? 'Not set' : e.login} tone={e.login} />
                  )}
                </td>
                <td onClick={(ev) => ev.stopPropagation()}>
                  <PasswordCell password={e.password || null} toast={toast} onUpdate={openPw ? () => openPw(e) : undefined} />
                </td>
                <td>
                  <Icon name="chevRight" size={15} style={{ color: 'var(--mute-2)' }} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="ecards">
          {list.map((e: any) => (
            <div className="ecard" key={e.id} onClick={() => openEmp(e)}>
              <span className="id">{e.id}</span>
              <Avatar name={e.name} size={44} ring photo={e.photo} />
              <h5>{e.name}</h5>
              <p>{e.role}</p>
              <p style={{ marginTop: 2 }}>
                {e.dept} · {e.loc}
              </p>
              <div className="row">
                <Pill label={e.status} />
                <ProfileDNA dna={e.dna} />
              </div>
              <div onClick={(ev) => ev.stopPropagation()} style={{ marginTop: 6 }}>
                <PasswordCell password={e.password || null} toast={toast} onUpdate={openPw ? () => openPw(e) : undefined} />
              </div>
            </div>
          ))}
        </div>
      )}
      {list.length === 0 && (
        <div style={{ textAlign: 'center', padding: 40, color: 'var(--mute)' }}>
          No employees match this filter.
        </div>
      )}
    </div>
  );
}

// ─── DrawerPasswordRow — password row inside the drawer's Login & access card ─
function DrawerPasswordRow({ password, toast }: { password: string | null; toast: (m: string, t?: string) => void }) {
  const [show, setShow] = useState(false);
  if (!password) {
    return (
      <div style={{ fontSize: 11.5, color: 'var(--mute)', marginTop: 3 }}>
        Password · <span className="mono">Not set — use Assign</span>
      </div>
    );
  }
  const copy = async () => {
    const ok = await copyText(password);
    toast(ok ? 'Password copied to clipboard.' : 'Copy failed — select the password text and copy manually.', ok ? 'blue' : 'red');
  };
  return (
    <div style={{ fontSize: 11.5, color: 'var(--mute)', display: 'flex', alignItems: 'center', gap: 6, marginTop: 3 }}>
      <span>Password ·</span>
      <span className="mono" style={{ color: 'var(--ink)', fontWeight: 600, letterSpacing: show ? 0.3 : 1.2 }}>
        {show ? password : '•'.repeat(Math.min(password.length, 12))}
      </span>
      <button
        type="button"
        title={show ? 'Hide password' : 'Show password'}
        onClick={() => setShow(!show)}
        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, display: 'flex', color: 'var(--mute-2)' }}
      >
        <Icon name={show ? 'eyeOff' : 'eye'} size={13} />
      </button>
      <button
        type="button"
        title="Copy password"
        onClick={copy}
        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, display: 'flex', color: 'var(--mute-2)' }}
      >
        <Icon name="copy" size={13} />
      </button>
    </div>
  );
}

// ─── EmployeeDrawer ──────────────────────────────────────────────────────────
function EmployeeDrawer({ emp, onClose, toast, policy, onSaved, autoOpenPw }: any) {
  const router = useRouter();
  const [pwOpen, setPwOpen] = useState(false);
  const [pwState, setPwState] = useState<any>({});
  // BUG_534/BUG_535 — real credential-assignment state. The modal used to be
  // a mock: the "Save & notify" button only showed a toast and NEVER called
  // the credentials API, so no password was written and login always failed.
  const [pwBusy, setPwBusy] = useState(false);
  const [emailNotify, setEmailNotify] = useState(true);
  const [forceChange, setForceChange] = useState(true);
  // HRMS_BUG_286 — when the password is saved but the credentials email is NOT
  // delivered, keep the new credentials visible here so HR can share them with
  // the employee directly (the modal used to close and the password was lost).
  const [pwOutcome, setPwOutcome] = useState<{ username: string; password: string; error: string } | null>(null);
  // Directory password fix — the Directory rows carry a key icon that opens
  // the drawer with the assign/reset password modal already up, so HR can
  // update a password in one click without hunting through the drawer.
  useEffect(() => {
    if (emp && autoOpenPw) {
      setPwOutcome(null);
      setPwOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emp, autoOpenPw]);
  if (!emp) return null;
  // BUG_377/439 — completeness over the remaining sections only (no Health / Statutory)
  const names = DNA_SECTIONS;
  const req = DNA_REQUIRED.filter((s) => (emp.dna || '')[s.i] === '1').length;
  const opt = DNA_OPTIONAL.filter((s) => (emp.dna || '')[s.i] === '1').length;
  const requiredIdx = new Set(DNA_REQUIRED.map((s) => s.i));
  // BUG_534 — show the username the employee will actually log in with. The
  // old value was a fabricated `firstname@techcorp.com`. Login accepts the
  // employee code OR the official email (per the Username Format setting),
  // so surface the employee code when one exists, else the official email.
  const username = emp._raw?.employeeId || emp._raw?.email || emp.id || '';

  // BUG_534/BUG_535 — persist the password via POST /api/employees/credentials
  // (bcrypt-hashed on the server, written to the correct tenant DB) and report
  // the REAL email delivery result in the toast:
  //   email ok    -> "Password saved for <name>. Credentials emailed."
  //   email failed-> "Password saved — email FAILED: <reason>"
  const savePassword = async () => {
    if (!pwState?.valid || pwBusy) return;
    const dbId = emp._raw?.id || emp.id;
    setPwBusy(true);
    try {
      const res = await fetch(apiUrl('/api/employees/credentials'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          mode: 'single',
          employeeIds: [dbId],
          password: pwState.mode === 'manual' ? pwState.value : undefined,
          notifyEmail: emailNotify,
          forceChange,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data?.error || 'Failed to save the password. Please try again.', 'red');
        return;
      }
      const r: CredentialResult | null = Array.isArray(data?.results) ? data.results[0] : null;
      if (!r || r.success === false) {
        toast(r?.error || data?.error || 'Failed to save the password. Please try again.', 'red');
        return;
      }
      if (onSaved) onSaved();
      // HRMS_BUG_286 — password-save result and email result are distinct. An
      // undelivered email is reported as an ERROR (red toast, no raw provider
      // text or addresses) and the modal stays open with the credentials so HR
      // can hand them to the employee instead of losing the new password.
      if (emailNotify && !r.emailSent) {
        const reason = friendlyEmailError(r.emailError);
        setPwOutcome({ username: r.username || username, password: r.password || pwState.value || '', error: reason });
        toast(`Password saved for ${emp.name}, but the credentials email was not delivered. ${reason}`, 'red');
        return;
      }
      setPwOpen(false);
      setPwOutcome(null);
      if (emailNotify && r.emailSent) {
        toast(`Password saved for ${emp.name}. Credentials emailed to ${r.email || username}.`);
      } else {
        toast(`Password saved for ${emp.name}. Log in with ${r.username || username}.`);
      }
    } catch {
      toast('Network error — the password was not saved. Please try again.', 'red');
    } finally {
      setPwBusy(false);
    }
  };
  return (
    <>
      <div className="drawer-bg" onClick={onClose} />
      <div className="drawer">
        <div className="dr-hero">
          <button className="close" onClick={onClose}>
            <Icon name="x" />
          </button>
          <div style={{ display: 'flex', gap: 14, alignItems: 'center', position: 'relative', zIndex: 1 }}>
            <Avatar name={emp.name} size={56} photo={emp.photo} />
            <div>
              <h3 style={{ margin: 0 }}>{emp.name}</h3>
              <p>
                {emp.role} · {emp.dept}
              </p>
              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <Pill label={emp.status} />
                <span
                  className="pill mono"
                  style={{ background: 'rgba(255,255,255,.1)', color: '#cbd5e1' }}
                >
                  {emp.id}
                </span>
              </div>
            </div>
          </div>
        </div>
        <div className="dr-body">
          <div className="kv">
            <div>
              <span>Reporting to</span>
              <b>{emp.mgr}</b>
            </div>
            <div>
              <span>Location</span>
              <b>{emp.loc}</b>
            </div>
            <div>
              <span>Date of joining</span>
              <b>{emp.doj}</b>
            </div>
            <div>
              <span>Work email</span>
              <b>{emp._raw?.email || '—'}</b>
            </div>
          </div>

          <div className="fsec-t" style={{ marginTop: 22 }}>
            Profile completeness
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 12 }}>
            <ProfileDNA dna={emp.dna} big />
            <div style={{ fontSize: 12, color: 'var(--mute)' }}>
              <b style={{ color: 'var(--ink)', fontSize: 15 }}>{req}/{DNA_REQUIRED.length}</b> required
              <br />
              <b style={{ color: 'var(--ink)' }}>{opt}/{DNA_OPTIONAL.length}</b> optional
            </div>
          </div>
          <div className="sec-list">
            {names.map(({ name, i }) => {
              const ok = emp.dna[i] === '1';
              const isReq = requiredIdx.has(i);
              return (
                <div
                  key={name}
                  className={'sec-chip ' + (ok ? 'ok' : 'miss' + (isReq ? ' req' : ''))}
                >
                  <Icon name={ok ? 'check' : isReq ? 'alert' : 'plus'} size={13} />
                  {name}
                  {!isReq && (
                    <span style={{ marginLeft: 'auto', fontSize: 10, opacity: 0.7 }}>opt</span>
                  )}
                </div>
              );
            })}
          </div>

          <div className="fsec-t">Login &amp; access</div>
          <div className="card" style={{ padding: 14, display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              className="req-ic"
              style={{
                background: emp.login === 'Active' ? '#dcfce7' : '#fef3c7',
                color: emp.login === 'Active' ? '#15803d' : '#b45309',
              }}
            >
              <Icon name={emp.login === 'Active' ? 'shield' : 'lock'} size={16} />
            </div>
            <div style={{ flex: 1 }}>
              <b style={{ fontSize: 13 }}>
                {emp.login === 'Active'
                  ? 'Login active'
                  : emp.login === 'None'
                    ? 'No password assigned'
                    : 'Login ' + emp.login.toLowerCase()}
              </b>
              <div style={{ fontSize: 11.5, color: 'var(--mute)' }}>
                Username · <span className="mono">{username}</span>
              </div>
              {/* Directory "view password" — HR sees/copies the CURRENT password
                  (the plaintext mirror). Copy it and log in as this employee. */}
              <DrawerPasswordRow key={emp.id} password={emp.password || null} toast={toast} />
            </div>
            <button className="btn btn-primary sm" onClick={() => { setPwOutcome(null); setPwOpen(true); }}>
              <Icon name="key" size={13} />
              {emp.login === 'None' ? 'Assign' : 'Reset'}
            </button>
          </div>
        </div>
        {/* BUG_242/243/244 fix: pass employee ID in Transfer URL, add bottom padding
            so chatbot icon doesn't overlap the Edit profile button */}
        <div className="modal-f" style={{ borderRadius: 0, paddingBottom: 80 }}>
          <button className="btn" onClick={() => router.push(`/employees/transfer?empId=${emp._raw?.id || emp.id}`)}>
            <Icon name="arrows" size={14} />
            Transfer
          </button>
          <button className="btn btn-green" style={{ marginLeft: 'auto' }} onClick={() => router.push(`/employees/${emp._raw?.id || emp.id}`)}>
            <Icon name="pen" size={14} />
            Edit profile
          </button>
        </div>
      </div>
      <Modal
        open={pwOpen}
        onClose={() => { setPwOpen(false); setPwOutcome(null); }}
        title={(emp.login === 'None' ? 'Assign' : 'Reset') + ' password'}
        sub={`Set login credentials for ${emp.name}`}
        width={540}
        footer={
          <>
            <button className="btn" onClick={() => { setPwOpen(false); setPwOutcome(null); }} disabled={pwBusy}>
              {pwOutcome ? 'Close' : 'Cancel'}
            </button>
            {!pwOutcome && (
              <button
                className="btn btn-primary"
                disabled={!pwState.valid || pwBusy}
                onClick={savePassword}
              >
                <Icon name={pwBusy ? 'refresh' : 'check'} size={14} />
                {pwBusy ? 'Saving…' : 'Save & notify'}
              </button>
            )}
          </>
        }
      >
        {/* HRMS_BUG_286 — password saved but email NOT delivered: keep the new
            credentials on screen (copyable) so HR can share them directly. */}
        {pwOutcome && (
          <div
            role="alert"
            style={{
              marginBottom: 14,
              padding: 12,
              borderRadius: 8,
              background: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#991b1b',
              fontSize: 12.5,
              lineHeight: 1.5,
            }}
          >
            <b>Password saved — the credentials email was not delivered.</b>
            <p style={{ margin: '6px 0 8px' }}>{pwOutcome.error}</p>
            <div>
              Username · <span className="mono">{pwOutcome.username}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>
                Password · <span className="mono">{pwOutcome.password}</span>
              </span>
              <button
                type="button"
                className="btn btn-soft sm"
                onClick={async () => {
                  const text = `Username: ${pwOutcome.username}\nPassword: ${pwOutcome.password}`;
                  const ok = await copyText(text);
                  toast(ok ? 'Credentials copied — share them with the employee directly.' : 'Copy failed — select the credentials text and copy manually.', ok ? 'blue' : 'red');
                }}
              >
                <Icon name="copy" size={13} />
                Copy credentials
              </button>
            </div>
          </div>
        )}
        {!pwOutcome && (
          <PasswordAssigner
            policy={policy}
            username={username}
            onChange={setPwState}
          />
        )}
        {!pwOutcome && (
          <div style={{ marginTop: 14, borderTop: '1px solid var(--line-2)' }}>
            <Toggle
              on={forceChange}
              onChange={(v: boolean) => setForceChange(v)}
              label="Ask for a new password at first login"
              sub="Recommended"
            />
            <Toggle
              on={emailNotify}
              onChange={(v: boolean) => setEmailNotify(v)}
              label="Email credentials to employee"
              sub={emp._raw?.email || username}
            />
          </div>
        )}
      </Modal>
    </>
  );
}

// ─── Dashboard ──────────────────────────────────────────────────────────────
function Dashboard({ go, toast, policy, employees, requests, editLog, events, canSettings, onSaved }: any) {
  const [tab, setTab] = useState('overview');
  const [emp, setEmp] = useState<any>(null);
  // Directory password fix — when the Directory's key icon is used the drawer
  // should open with the assign/reset password modal already up.
  const [autoPw, setAutoPw] = useState(false);
  const openPwFor = (e: any) => {
    setAutoPw(true);
    setEmp(e);
  };

  const trend = buildHeadcountTrend(employees);
  // BUG_630 — the department split (and the donut total) covers the ACTIVE
  // workforce, matching the Total headcount definition.
  const activeEmployees = employees.filter((e: any) => e.status !== 'Inactive');
  const depts = buildDepts(activeEmployees);
  const sectionHealth = buildSectionHealth(employees);
  const pipeline = buildPipeline(employees);
  const upcoming = buildUpcoming(employees, events);

  return (
    <div>
      <Crumb items={[['Home'], ['Employee', 'dash'], ['Dashboard']]} go={go} />
      <div className="page-h">
        <div>
          <h2>Employee Dashboard</h2>
          <p>
            {/* BUG_630 — real active headcount from the server counts (the
                client list is capped at 100 rows per page) */}
            {events?.counts?.active != null ? events.counts.active : employees.filter((e: any) => e.status !== 'Inactive').length} active
            employees · {requests.length} profile updates waiting for review
          </p>
        </div>
        <div className="acts">
          {/* BUG_618 — the gear next to Employee Reports opens Employee
              Settings and only renders for roles with settings permission */}
          {canSettings && <Configuring title="Employee settings" onClick={() => go('settings')} />}
          <button className="btn" onClick={() => go('reports')}>
            <Icon name="file" size={15} />
            Employee Reports
          </button>
          <button className="btn btn-green" onClick={() => go('import')}>
            <Icon name="upload" size={15} />
            Bulk Import
          </button>
          <button className="btn btn-primary" onClick={() => go('add')}>
            <Icon name="plus" size={15} />
            Add Employee
          </button>
        </div>
      </div>
      <div className="tabs">
        <button className={'tab' + (tab === 'overview' ? ' on' : '')} onClick={() => setTab('overview')}>
          <Icon name="grid" size={15} />
          Overview
        </button>
        <button className={'tab' + (tab === 'list' ? ' on' : '')} onClick={() => setTab('list')}>
          <Icon name="users" size={15} />
          Directory<span className="cnt">{employees.length}</span>
        </button>
        <button className="tab" onClick={() => go('org')}>
          <Icon name="org" size={15} />
          Structure<span className="tag">HR</span>
        </button>
      </div>
      {tab === 'overview' ? (
        <OverviewTab
          go={(k: string) => (k === 'list' ? setTab('list') : go(k))}
          openEmp={setEmp}
          toast={toast}
          employees={employees}
          requests={requests}
          editLog={editLog}
          trend={trend}
          depts={depts}
          sectionHealth={sectionHealth}
          pipeline={pipeline}
          upcoming={upcoming}
        />
      ) : (
        <DirectoryTab openEmp={setEmp} openPw={openPwFor} toast={toast} go={go} employees={employees} onSaved={onSaved} />
      )}
      <EmployeeDrawer emp={emp} onClose={() => { setEmp(null); setAutoPw(false); }} toast={toast} policy={policy} onSaved={onSaved} autoOpenPw={autoPw} />
    </div>
  );
}

// ─── page (default export) ─────────────────────────────────────────────────
export default function EmployeeDashboardPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [employees, setEmployees] = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [editLog, setEditLog] = useState<any[]>([]);
  const [events, setEvents] = useState<any>(null);
  // BUG_534 — bumped after credential assignment so the directory re-fetches
  // and the Login column reflects the new account state immediately.
  const [refreshKey, setRefreshKey] = useState(0);
  // BUG_618 — only roles with Employee Settings permission see the gear
  const [canSettings, setCanSettings] = useState(false);
  useEffect(() => {
    try {
      const st = JSON.parse(localStorage.getItem('tb_company_ctx_v3') || '{}')?.state;
      const role = String(st?.role || '').toLowerCase();
      setCanSettings(['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(role));
    } catch {
      setCanSettings(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const headers = getAuthHeaders();
        const [reqRes, logRes, credRes, dashRes] = await Promise.all([
          // BUG_624 — pull more than the widget shows so the pill reports the
          // REAL pending count (the widget renders the first 8).
          fetch(apiUrl('/api/employees/update-requests?scope=all&status=pending&limit=50'), { headers }),
          fetch(apiUrl('/api/super-admin/audit-logs?module=employees&limit=8'), { headers }).catch(() => null),
          // Directory "view password" — the credentials route is HR/admin-gated
          // and returns the plaintext mirror (User.displayPassword) per employee.
          fetch(apiUrl('/api/employees/credentials?limit=100'), { headers }).catch(() => null),
          // BUG_621/622/623/630 — dashboard widget data: counts, birthdays,
          // anniversaries, probation endings due within the window.
          fetch(apiUrl('/api/employees/dashboard'), { headers }).catch(() => null),
        ]);

        // BUG_630 — fetch EVERY page of the employee list so the overview
        // numbers are computed from the whole company, not just the first 100
        // rows the list API returns.
        const empFirst = await fetch(apiUrl('/api/employees?limit=100&page=1'), { headers })
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .catch(() => null);
        const firstList: any[] = Array.isArray(empFirst?.employees) ? empFirst.employees : [];
        const totalRows: number = Number(empFirst?.pagination?.total ?? firstList.length) || firstList.length;
        const pageCount = Math.max(1, Math.ceil(totalRows / 100));
        const restJson = pageCount > 1
          ? await Promise.all(
              Array.from({ length: pageCount - 1 }, (_, i) =>
                fetch(apiUrl(`/api/employees?limit=100&page=${i + 2}`), { headers })
                  .then((r) => (r.ok ? r.json().catch(() => null) : null))
                  .catch(() => null),
              ),
            )
          : [];
        // de-dupe by row id (rows can move between pages mid-scroll)
        const seenIds = new Set<string>();
        const allEmployeeRows = [...firstList, ...restJson.flatMap((j: any) => (Array.isArray(j?.employees) ? j.employees : []))].filter((e: any) => {
          const k = String(e?.id ?? '');
          if (k && seenIds.has(k)) return false;
          if (k) seenIds.add(k);
          return true;
        });

        const empJson = { employees: allEmployeeRows };
        const reqJson = reqRes.ok ? await reqRes.json().catch(() => ({})) : {};
        let auditLogs: any[] = [];
        if (logRes && logRes.ok) {
          const logJson = await logRes.json().catch(() => ({}));
          auditLogs = Array.isArray(logJson.logs) ? logJson.logs : [];
        }
        // BUG_621/622 — server-computed coming-up events (null on failure: the
        // widgets then fall back to DOJ-derived data and empty birthdays).
        let dashEvents: any = null;
        if (dashRes && dashRes.ok) {
          dashEvents = await dashRes.json().catch(() => null);
        }
        // passwordByDbId: Employee row id -> the current plaintext password the
        // employee logs in with (null/absent when no credential was issued yet).
        const passwordByDbId: Record<string, string> = {};
        if (credRes && credRes.ok) {
          const credJson = await credRes.json().catch(() => ({}));
          for (const c of (Array.isArray(credJson.employees) ? credJson.employees : [])) {
            if (c?.id && typeof c?.password === 'string' && c.password) {
              passwordByDbId[String(c.id)] = c.password;
            }
          }
        }

        if (cancelled) return;
        const empList: any[] = Array.isArray(empJson.employees)
          ? empJson.employees.map((e: any) => ({
              ...mapEmployee(e),
              // keyed by the Employee ROW id (the same id credentials POST uses)
              password: passwordByDbId[String(e.id)] || null,
            }))
          : [];
        const reqList: any[] = Array.isArray(reqJson.requests)
          ? reqJson.requests.map(mapRequest)
          : [];
        const logList = buildEditLog(auditLogs, empList, reqList);

        setEmployees(empList);
        setRequests(reqList);
        setEditLog(logList);
        setEvents(dashEvents);
      } catch (err) {
        // Network / auth failure — render with empty state rather than crash.
        console.error('[employee-dashboard] fetch failed', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  const go = (key: string) => {
    const map: Record<string, string> = {
      dash: '/employees/dashboard',
      list: '/employees',
      management: '/employees/management',
      add: '/employees/add',
      import: '/employees/bulk-import',
      reports: '/employees/reports',
      requests: '/employees/update-requests',
      editlog: '/employees/edit-log',
      org: '/org-chart',
      transfer: '/employees/transfer',
      probation: '/employees/probation',
      settings: '/employees/settings',
      notice: '/employees/notice-period',
    };
    const path = map[key] || `/employees/${key}`;
    router.push(path);
  };

  if (loading) {
    return <div className="center muted" style={{ padding: 40 }}>Loading…</div>;
  }

  return (
    <Dashboard
      go={go}
      toast={toast}
      policy={PW_POLICY}
      employees={employees}
      requests={requests}
      editLog={editLog}
      events={events}
      canSettings={canSettings}
      onSaved={() => setRefreshKey((k: number) => k + 1)}
    />
  );
}
