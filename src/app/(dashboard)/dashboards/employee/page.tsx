'use client';
import { useState, useEffect, useMemo, type MouseEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Status, Btn, CountUp, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import { ADMIN_DASHBOARD_ROLES } from '@/lib/roleAccess';
import { EssAccessGate } from '@/app/(dashboard)/onboarding-portal/gate';
import {
  bankSalaryAccountNotCreated,
  experiencedFromSectionData,
  summarizeRequiredDocumentSlots,
  type DocumentRequirement,
} from '@/lib/onboarding-validation';
import './portal-me-styles.css';
import './portal-styles.css';

function fmtDate(d: string | Date | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/* ─── Payload shapes (BUG_476/477 — real data instead of demo fixtures) ──── */

interface NamedRef { id?: string; name?: string }
interface TitledRef { id?: string; title?: string }
interface EmergencyContactRef { name?: string | null; phone?: string | null }
interface AssetRow {
  id?: string;
  name?: string;
  title?: string;
  icon?: string;
  issuedAt?: string | null;
  tag?: string;
  assetId?: string;
}

/** Row of GET /api/employees?own=1 — the signed-in employee's own record. */
interface EmployeeRecord {
  id?: string;
  employeeId?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  designation?: TitledRef | string | null;
  department?: NamedRef | string | null;
  branch?: NamedRef | string | null;
  dateOfJoining?: string | Date | null;
  bloodGroup?: string | null;
  emergencyContact?: EmergencyContactRef | null;
  assets?: AssetRow[];
  employeeStatus?: string | null;
  onboardingCompletedAt?: string | Date | null;
}

/** Section row of GET /api/my-profile (EmployeeProfileSection summaries). */
interface ProfileSectionRow {
  sectionKey: string;
  sectionName?: string | null;
  status?: string | null;
  data?: Record<string, unknown> | null;
  remarks?: string | null;
}

/** Document row of GET /api/my-profile ({ category, type, status } summary). */
interface ProfileDocumentRow {
  id?: string;
  name?: string;
  category?: string;
  type?: string;
  status?: string;
  uploadedAt?: string;
}

interface MyProfileResponse {
  sections?: ProfileSectionRow[];
  documents?: ProfileDocumentRow[];
  profileStrength?: { pct?: number; complete?: number; total?: number };
  /** Document Requirements — HR-configured upload slots (Settings); null/absent → built-in list. */
  documentRequirements?: DocumentRequirement[] | null;
}

interface RequestChangeField {
  field?: string;
  fieldName?: string;
  oldValue?: string;
  newValue?: string;
  from?: string;
  to?: string;
}

/** Row of GET /api/employees/update-requests?scope=mine. */
interface UpdateRequestRow {
  id?: string;
  requestId?: string;
  status?: string;
  category?: string;
  fieldName?: string;
  createdAt?: string;
  date?: string;
  effectiveDate?: string;
  major?: boolean;
  requiresHrApproval?: boolean;
  changes?: Array<[string, string, string] | RequestChangeField>;
  oldValue?: string;
  newValue?: string;
  reviewer?: string | null;
  reviewedBy?: { firstName?: string | null; lastName?: string | null } | null;
}

interface AdaptedRequest {
  id: string;
  cat: string;
  date: string;
  s: 'Approved' | 'Pending' | 'Rejected';
  changes: [string, string, string][];
  major: boolean;
  flow: [string, string, string | undefined][];
  reviewer: string | null;
}

interface DashboardTask {
  icon: string;
  tone: 'red' | 'amber' | 'blue' | 'purple';
  title: string;
  sub: string;
  cta: string;
  href: string;
}

interface JourneyMilestone {
  d: string;
  t: string;
  s: string;
  cls: string;
  ic: string;
}

interface AssetDisplay {
  icon: string;
  title: string;
  sub: string;
  tag: string;
}

/* Relation columns arrive either as { name | title } objects (Prisma include)
   or as plain strings — both render the same way. */
function refName(v: NamedRef | string | null | undefined): string {
  if (!v) return '—';
  return typeof v === 'string' ? (v.trim() || '—') : (v.name || '—');
}
function refTitle(v: TitledRef | string | null | undefined): string {
  if (!v) return '—';
  return typeof v === 'string' ? (v.trim() || '—') : (v.title || '—');
}

/** Normalise the /api/my-profile payload defensively (optional fields only). */
function asMyProfile(json: unknown): MyProfileResponse | null {
  if (!json || typeof json !== 'object') return null;
  const j = json as Partial<MyProfileResponse>;
  return {
    sections: Array.isArray(j.sections) ? j.sections : [],
    documents: Array.isArray(j.documents) ? j.documents : [],
    profileStrength:
      j.profileStrength && typeof j.profileStrength === 'object' ? j.profileStrength : undefined,
    documentRequirements: Array.isArray(j.documentRequirements) ? j.documentRequirements : null,
  };
}

/* Convert an API request row into the example's tracker shape so the
   multi-step "Request tracker" UI can render it. */
function adaptReq(r: UpdateRequestRow): AdaptedRequest {
  const status = (r.status || 'Pending').toString();
  // status normalization → Approved / Pending / Rejected
  let s: AdaptedRequest['s'] = 'Pending';
  if (/approved|completed|done/i.test(status)) s = 'Approved';
  else if (/reject/i.test(status)) s = 'Rejected';
  const cat = r.category || r.fieldName || 'Profile';
  const date = fmtDate(r.createdAt || r.date);
  const changes: [string, string, string][] = r.changes && r.changes.length
    ? r.changes.map((c) => Array.isArray(c)
      ? c
      : [c.field || c.fieldName || 'Field', c.oldValue || c.from || '—', c.newValue || c.to || '—'])
    : [[cat, r.oldValue || '—', r.newValue || '—']];
  const major = !!(r.major || r.requiresHrApproval);
  const reviewer = r.reviewer || (r.reviewedBy ? `${r.reviewedBy.firstName || ''} ${r.reviewedBy.lastName || ''}`.trim() : null);
  // Build a simple 4-step flow from the data we have
  const flow: [string, string, string | undefined][] = major
    ? [
        ['Submitted by you', `${date}`, 'done'],
        ['Manager review (advisory)', reviewer ? `${reviewer} · Reviewed` : 'Pending', s === 'Pending' ? 'cur' : 'done'],
        ['HR approval', reviewer ? `${reviewer} · ${s}` : 'Pending', s === 'Pending' ? undefined : 'done'],
        ['Applied to your profile', s === 'Approved' ? (r.effectiveDate ? fmtDate(r.effectiveDate) : 'Applied') : 'From effective date set by HR', s === 'Approved' ? 'done' : undefined],
      ]
    : [
        ['Submitted by you', `${date}`, 'done'],
        ['Manager approval', reviewer ? `${reviewer} · ${s}` : 'Pending', s === 'Pending' ? 'cur' : 'done'],
        ['Applied to your profile', s === 'Approved' ? 'Applied' : 'On approval', s === 'Approved' ? 'done' : undefined],
      ];
  return { id: r.id || r.requestId || `UR-${Math.floor(Math.random() * 9999)}`, cat, date, s, changes, major, flow, reviewer: reviewer || null };
}

/* ---------- ID Card (front+back, flip on tap) ---------- */
function IdCard({ me }: { me: EmployeeRecord | null }) {
  const [flip, setFlip] = useState(false);
  const name = me ? `${me.firstName || ''} ${me.lastName || ''}`.trim() : 'Employee';
  const desig = refTitle(me?.designation);
  const dept = refName(me?.department);
  const empId = me?.employeeId || me?.id || '—';
  const branch = refName(me?.branch);
  const doj = me?.dateOfJoining ? fmtDate(me.dateOfJoining) : '—';
  const blood = me?.bloodGroup || '—';
  const initials = name.split(' ').map((s: string) => s[0]).slice(0, 2).join('').toUpperCase();
  const emergency = me?.emergencyContact
    ? `${me.emergencyContact.name || 'Emergency'} · ${me.emergencyContact.phone || '—'}`
    : 'Add an emergency contact';
  return (
    <div className={`idc ${flip ? 'flip' : ''}`} onClick={() => setFlip(!flip)} title="Tap to flip">
      <div className="idc-in">
        <div className="idc-f">
          <div className="idc-top">
            <span className="row g8">
              <span className="logo sm"><i /><i /><i /></span>
              <b>3BOXES</b>
            </span>
            <span>EMPLOYEE</span>
          </div>
          <div className="idc-mid">
            <div className="idc-ph">{initials}</div>
            <div>
              <h4>{name}</h4>
              <p>{desig} · {dept}</p>
              <span className="idc-id">{empId}</span>
            </div>
          </div>
          <div className="idc-bot">
            <div className="idc-bar" />
            <span className="idc-hint"><Icon name="refresh" size={11} />Tap to flip</span>
          </div>
        </div>
        <div className="idc-b">
          <div className="idc-top"><b>Card details</b><span>VALID TILL DEC 2027</span></div>
          <dl>
            <dt>Location</dt><dd>{branch}</dd>
            <dt>Joined</dt><dd>{doj}</dd>
            <dt>Blood group</dt><dd><span className="bg">{blood}</span></dd>
            <dt>Emergency</dt><dd>{emergency}</dd>
          </dl>
          <div className="idc-bot">
            <span className="idc-hint">If found, return to your nearest 3Boxes office</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Stat ring (matches example MhRing) ---------- */
function MhRing({ pct, icon, delay = 0 }: { pct: number; icon: string; delay?: number }) {
  const [p, setP] = useState(0);
  useEffect(() => { const t = setTimeout(() => setP(pct), 250 + delay); return () => clearTimeout(t); }, [pct, delay]);
  const r = 19, c = 2 * Math.PI * r;
  const gid = `mhg-${Math.round(pct)}-${delay}`;
  return (
    <span className="mh-ring">
      <svg width="44" height="44" viewBox="0 0 44 44">
        <defs>
          <linearGradient id={gid} x1="0" x2="1">
            <stop offset="0" stopColor="#4ade80" />
            <stop offset="1" stopColor="#2dd4bf" />
          </linearGradient>
        </defs>
        <circle className="tr" cx="22" cy="22" r={r} />
        <circle className="pg" cx="22" cy="22" r={r} stroke={`url(#${gid})`} strokeDasharray={c} strokeDashoffset={c * (1 - p / 100)} />
      </svg>
      <span><Icon name={icon} size={15} /></span>
    </span>
  );
}

export default function EmployeeDashboardPage() {
  const router = useRouter();
  const { user } = useAuthStore();
  const userRole = (user?.role || '').toLowerCase();
  const isAdminRole = ADMIN_DASHBOARD_ROLES.includes(userRole);

  const [me, setMe] = useState<EmployeeRecord | null>(null);
  const [profile, setProfile] = useState<MyProfileResponse | null>(null);
  const [reqs, setReqs] = useState<AdaptedRequest[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const h = getAuthHeaders();
    Promise.all([
      fetch(apiUrl('/api/employees?own=1&limit=1'), { headers: h }).then(r => r.json()).catch(() => ({ employees: [] })),
      fetch(apiUrl('/api/employees/update-requests?scope=mine&limit=10'), { headers: h }).then(r => r.json()).catch(() => ({ requests: [] })),
      // BUG_476/477 — the ESS API: sections (statuses + family JSON), real
      // Document rows and the server-computed profile strength.
      fetch(apiUrl('/api/my-profile'), { headers: h }).then(r => r.json()).then(asMyProfile).catch(() => null),
    ]).then(([empRes, reqRes, profRes]) => {
      const list = empRes.employees || empRes.data || [];
      if (Array.isArray(list) && list.length > 0) setMe(list[0] as EmployeeRecord);
      else if (list && !Array.isArray(list)) setMe(list as EmployeeRecord);
      setReqs((reqRes.requests || []).map(adaptReq));
      setProfile(profRes);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, []);

  /* Employee-only guard: admin roles are redirected to their own dashboard.
     This route is the EMPLOYEE SELF-SERVICE dashboard — not for admin roles. */
  useEffect(() => {
    if (userRole && isAdminRole) {
      router.replace('/home');
    }
  }, [userRole, isAdminRole, router]);

  const pendingReqs = useMemo(() => reqs.filter((r) => r.s === 'Pending'), [reqs]);

  if (isAdminRole && userRole) {
    return (
      <div className="content-in" style={{ padding: 40, textAlign: 'center' }}>
        <p className="muted">Redirecting to your dashboard…</p>
      </div>
    );
  }

  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading…</div>;

  const first = me?.firstName || 'Employee';
  const desig = refTitle(me?.designation);
  const branch = refName(me?.branch);
  const doj = me?.dateOfJoining ? fmtDate(me.dateOfJoining) : '—';
  // mgr/hrName/empId/dept intentionally not surfaced on the dashboard hero;
  // the IdCard component reads them directly from `me`, and the request
  // tracker uses each request's own reviewer field.

  // Compute tenure
  const now = new Date();
  const tenure = me?.dateOfJoining ? (() => {
    const d = new Date(me.dateOfJoining);
    const years = now.getFullYear() - d.getFullYear();
    const months = now.getMonth() - d.getMonth();
    const totalMonths = years * 12 + months;
    return { years: Math.max(0, Math.floor(totalMonths / 12)), months: Math.max(0, totalMonths % 12) };
  })() : { years: 0, months: 0 };

  const greet = now.getHours() < 12 ? 'Good morning' : now.getHours() < 17 ? 'Good afternoon' : 'Good evening';
  const dateStr = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const timeStr = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

  // ── BUG_477 — real onboarding facts from /api/my-profile ─────────────────
  const profileSections: ProfileSectionRow[] = profile?.sections || [];
  const sectionData = (key: string): Record<string, unknown> | null =>
    profileSections.find((s) => s.sectionKey === key)?.data || null;
  const experienced = experiencedFromSectionData(sectionData('experience'));
  const salaryNotCreated = bankSalaryAccountNotCreated(sectionData('bank'));
  // Documents X/Y — required slots from the shared spec, satisfied with the
  // tolerant type aliases (my-profile document summaries carry no fileUrl).
  // Document Requirements — the list follows what HR configured (null → built-in).
  const docSummary = summarizeRequiredDocumentSlots(profile?.documents, {
    experienced,
    salaryAccountNotCreated: salaryNotCreated,
    configured: profile?.documentRequirements ?? null,
  });

  // Profile strength — server-computed from real fields (BUG_377 payload).
  const strength = profile?.profileStrength;
  const strengthPct = typeof strength?.pct === 'number' ? strength.pct : null;
  const strengthSub = (() => {
    if (typeof strength?.total !== 'number' || typeof strength?.complete !== 'number') {
      return 'Completes as you fill your profile';
    }
    const remaining = Math.max(0, strength.total - strength.complete);
    return remaining > 0 ? `${remaining} item${remaining !== 1 ? 's' : ''} to finish` : 'Profile complete';
  })();

  // ── BUG_477d — tasks derived from real data (no static list) ─────────────
  const tasks: DashboardTask[] = [];
  for (const slot of docSummary.missing.slice(0, 6)) {
    tasks.push({
      icon: 'file', tone: 'red',
      title: `Upload ${slot.label}`,
      sub: 'Required document for your onboarding',
      cta: 'Upload', href: '/onboarding-portal',
    });
  }
  for (const sec of profileSections.filter((s) => s.status === 'needs_correction')) {
    const nm = sec.sectionName || sec.sectionKey;
    tasks.push({
      icon: 'edit', tone: 'amber',
      title: `Fix ${nm}`,
      sub: sec.remarks ? String(sec.remarks) : 'HR sent this section back — review and resubmit',
      cta: 'Open', href: '/onboarding-portal',
    });
  }
  if (pendingReqs.length > 0) {
    tasks.push({
      icon: 'inbox', tone: 'blue',
      title: 'Track your update requests',
      sub: `${pendingReqs.length} request${pendingReqs.length !== 1 ? 's' : ''} awaiting HR`,
      cta: 'View', href: '/my-profile/update-requests',
    });
  }
  const openTasks = tasks.length;
  const openItems = openTasks + pendingReqs.length;

  const stats = [
    { l: 'With company', v: <>{tenure.years}<em>y</em> {tenure.months}<em>m</em></>, s: `since ${doj}`, pct: 70, ic: 'briefcase', go: () => router.push('/my-profile') },
    {
      l: 'Profile strength',
      v: strengthPct !== null ? <><CountUp to={strengthPct} /><em>%</em></> : '—',
      s: strengthSub,
      pct: strengthPct ?? 0,
      ic: 'user', go: () => router.push('/my-profile'),
    },
    { l: 'Open requests', v: <CountUp to={pendingReqs.length} />, s: `${pendingReqs.length} awaiting HR`, pct: 50, ic: 'inbox', go: () => router.push('/my-profile/update-requests') },
    {
      l: 'Documents',
      v: docSummary.required > 0 ? <><CountUp to={docSummary.uploaded} /><em>/{docSummary.required}</em></> : '—',
      s: docSummary.required === 0
        ? 'No required documents yet'
        : docSummary.missing.length > 0
          ? `${docSummary.missing.length} to upload`
          : 'All required documents uploaded',
      pct: docSummary.required > 0 ? Math.round((docSummary.uploaded / docSummary.required) * 100) : 0,
      ic: 'file', go: () => router.push('/onboarding-portal'),
    },
  ];

  // Steps helpers for the request tracker card
  const stepsOf = (r: AdaptedRequest) => r.flow.map(([t, d]) => [t.replace(' by you', '').replace(' (advisory)', ''), (d || '').split(' · ').slice(-1)[0]] as [string, string]);
  const curOf = (r: AdaptedRequest) => { const i = r.flow.findIndex((f) => f[2] === 'cur'); return i < 0 ? r.flow.length : i; };

  // ── BUG_477e — journey from the employee record ONLY (no fabricated
  //    probation/confirmation dates, no invented review cycle):
  //    Joined (dateOfJoining) → Onboarding completed (onboardingCompletedAt)
  //    → current employment status (probation / confirmed, no fake dates).
  const journey: JourneyMilestone[] = [];
  if (me?.dateOfJoining) {
    const d = new Date(me.dateOfJoining);
    if (!isNaN(d.getTime())) {
      journey.push({
        d: d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }),
        t: 'Joined', s: `${desig} · ${branch}`, cls: 'big', ic: 'userPlus',
      });
    }
  }
  if (me?.onboardingCompletedAt) {
    const d = new Date(me.onboardingCompletedAt);
    if (!isNaN(d.getTime())) {
      journey.push({
        d: d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
        t: 'Onboarding completed', s: 'Profile verified by HR', cls: '', ic: 'check',
      });
    }
  }
  const empStatus = String(me?.employeeStatus || '').toLowerCase();
  if (empStatus === 'probation') {
    journey.push({ d: 'Current', t: 'On probation', s: 'Probation period in progress', cls: '', ic: 'clock' });
  } else if (empStatus === 'confirmed') {
    journey.push({ d: 'Current', t: 'Confirmed', s: 'Employment confirmed', cls: '', ic: 'check' });
  }

  // ── Assets — real assignments only (the demo fallback was removed).
  //    /api/my-profile exposes no assets payload today, so the widget shows
  //    an honest empty state until the module feeds real rows.
  const assets: AssetDisplay[] = (me?.assets || []).slice(0, 3).map((a) => ({
    icon: a.icon || 'laptop',
    title: a.name || a.title || 'Asset',
    sub: a.issuedAt ? `Issued ${fmtDate(a.issuedAt)}` : 'Issued',
    tag: a.tag || a.assetId || a.id || '—',
  }));

  return (
    <EssAccessGate bypassForAdmins>
    <div className="content-in" style={{ paddingBottom: 60 }}>
      {/* ===================== Hero ===================== */}
      <section className="mh">
        <div className="mh-bg"><i /><i /><i /></div>
        <div className="mh-top">
          <div>
            <span className="mh-chip"><b>{dateStr}</b> · {timeStr} · {branch}</span>
            <h1>{greet}, <span className="nm">{first}</span></h1>
            <p>You have <b>{openItems} things</b> waiting on you and <b>{pendingReqs.length} request{pendingReqs.length !== 1 ? 's' : ''}</b> with HR. Everything else on your profile is up to date.</p>
            <div className="mh-cta">
              <span className="mh-btn pri" onClick={() => router.push('/my-profile/update-requests?mode=new')}><Icon name="edit" size={14} />Update my details</span>
              <span className="mh-btn" onClick={() => toast('ID card downloaded as PDF')}><Icon name="download" size={14} />ID card</span>
              <span className="mh-btn" onClick={() => router.push('/my-profile/edit-log')}><Icon name="list" size={14} />Edit log</span>
            </div>
          </div>
          <div className="mh-idw"><IdCard me={me} /></div>
        </div>
        <div className="mh-stats">{stats.map((s, i) => (
          <div key={s.l} className="mh-st" onClick={s.go}>
            <MhRing pct={s.pct} icon={s.ic} delay={i * 120} />
            <div><small>{s.l}</small><b>{s.v}</b><i>{s.s}</i></div>
          </div>
        ))}</div>
      </section>

      {/* ===================== Needs attention + Request tracker ===================== */}
      <div className="me-row a">
        <div className="me-card">
          <div className="me-ch">
            <div>
              <h3>Needs your attention <span className="n">{openTasks}</span></h3>
              <p>Clear these to keep your record compliant</p>
            </div>
          </div>
          <div className="me-cb">
            <div className="todo">
              {tasks.map((t, i) => (
                <div key={i} className="td" style={{ cursor: 'pointer' }} onClick={() => router.push(t.href)}>
                  <span className={`td-ic ${t.tone}`}>
                    <Icon name={t.icon} size={16} stroke={1.8} />
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <b>{t.title}</b>
                    <span>{t.sub}</span>
                  </div>
                  <Btn small onClick={(e?: MouseEvent) => { e?.stopPropagation(); router.push(t.href); }}>{t.cta}</Btn>
                </div>
              ))}
              {tasks.length === 0 && (
                <div className="td done">
                  <span className="td-ic"><Icon name="check" size={16} stroke={2.6} /></span>
                  <div><b>No pending tasks</b><span>You&apos;re all caught up.</span></div>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="me-card">
          <div className="me-ch">
            <div>
              <h3>Request tracker</h3>
              <p>Follow every change you&apos;ve asked HR for</p>
            </div>
            <span className="me-link" onClick={() => router.push('/my-profile/update-requests')}>All requests<Icon name="right" size={13} /></span>
          </div>
          <div className="me-cb">
            {reqs.slice(0, 3).map((r) => (
              <div key={r.id} className="rq" style={{ cursor: 'pointer' }} onClick={() => router.push('/my-profile/update-requests')}>
                <div className="rq-h">
                  <div>
                    <b>{r.cat} change</b>
                    <span>{r.changes.map((c) => c[0]).slice(0, 2).join(', ')} · raised {r.date.slice(0, 6)}</span>
                  </div>
                  {r.s === 'Pending' && r.major
                    ? <span className="appr-badge"><Icon name="shield" size={10} />HR approval</span>
                    : <Status s={r.s === 'Approved' ? 'Completed' : r.s} />}
                </div>
                <div className="rq-steps">
                  {stepsOf(r).map(([l, d], j) => (
                    <div key={j} className={`rq-s ${j < curOf(r) || r.s !== 'Pending' ? 'done' : j === curOf(r) ? 'cur' : ''}`}>
                      <i />{l}{d && <em>{d}</em>}
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {reqs.length === 0 && <div className="muted xs" style={{ padding: 12 }}>No requests yet — your record is up to date.</div>}
          </div>
        </div>
      </div>

      {/* ===================== My journey ===================== */}
      <div className="me-card" style={{ marginBottom: 16 }}>
        <div className="me-ch">
          <div>
            <h3>My journey at company</h3>
            <p>Milestones from your employee record</p>
          </div>
          <span className="me-link" onClick={() => router.push('/my-profile')}>Job history<Icon name="right" size={13} /></span>
        </div>
        <div className="jr">
          {journey.length > 0 ? (
            <div className="jr-track">
              <div className="jr-line" />
              <div className="jr-fill" style={{ width: `calc(100% / ${journey.length} * ${journey.filter((j) => j.cls !== 'fut').length})` }} />
              {journey.map((j, i) => (
                <div key={i} className={`jr-m ${j.cls}`}>
                  <span className="jr-dot"><Icon name={j.ic} size={11} stroke={2.4} /></span>
                  <small>{j.d}</small><b>{j.t}</b><span>{j.s}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="muted xs" style={{ padding: 12 }}>Add a date of joining to see your journey.</div>
          )}
        </div>
      </div>

      {/* ===================== Assets + Celebrations ===================== */}
      <div className="me-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="me-card">
          <div className="me-ch">
            <div>
              <h3>Assets with me</h3>
              <p>Issued by IT · return on exit</p>
            </div>
            <span className="me-link" onClick={() => router.push('/my-profile')}>Details<Icon name="right" size={13} /></span>
          </div>
          <div className="me-cb">
            {assets.length > 0 ? assets.map((a) => (
              <div key={a.tag} className="as">
                <span className="asset-ic"><Icon name={a.icon} size={16} /></span>
                <div style={{ minWidth: 0 }}><b>{a.title}</b><span>{a.sub}</span></div>
                <span className="mono">{a.tag}</span>
              </div>
            )) : (
              <div className="muted xs" style={{ padding: 12 }}>No assets assigned yet — anything IT issues to you will appear here.</div>
            )}
            <div className="row jb mt8">
              <span className="muted xs">Something missing or faulty?</span>
              <span className="me-link" onClick={() => toast('IT ticket raised', 'blue')}>Report an issue</span>
            </div>
          </div>
        </div>

        <div className="me-card">
          <div className="me-ch">
            <div>
              <h3>Celebrate your colleagues</h3>
              <p>This week</p>
            </div>
          </div>
          <div className="me-cb">
            {/* BUG_477g — birthdays / anniversaries are not invented here;
                the celebrations feed lands here once the social module ships. */}
            <div className="muted xs" style={{ padding: 12 }}>No celebrations today.</div>
          </div>
        </div>
      </div>
    </div>
    </EssAccessGate>
  );
}
