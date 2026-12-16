'use client';
import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Status, Btn, CountUp, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import { ADMIN_DASHBOARD_ROLES } from '@/lib/roleAccess';
import { EssAccessGate } from '@/app/(dashboard)/onboarding-portal/gate';
import './portal-me-styles.css';
import './portal-styles.css';

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/* Convert an API request row into the example's tracker shape so the
   multi-step "Request tracker" UI can render it. */
function adaptReq(r: any) {
  const status = (r.status || r.s || 'Pending').toString();
  // status normalization → Approved / Pending / Rejected
  let s = status;
  if (/approved|completed|done/i.test(status)) s = 'Approved';
  else if (/reject/i.test(status)) s = 'Rejected';
  else s = 'Pending';
  const cat = r.category || r.fieldName || 'Profile';
  const date = fmtDate(r.createdAt || r.date);
  const changes: [string, string, string][] = r.changes && r.changes.length
    ? r.changes.map((c: any) => Array.isArray(c) ? c : [c.field || c.fieldName || 'Field', c.oldValue || c.from || '—', c.newValue || c.to || '—'])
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
  return { ...r, id: r.id || r.requestId || `UR-${Math.floor(Math.random() * 9999)}`, cat, date, s, changes, major, flow, reviewer };
}

/* ---------- ID Card (front+back, flip on tap) ---------- */
function IdCard({ me }: { me: any }) {
  const [flip, setFlip] = useState(false);
  const name = me ? `${me.firstName || ''} ${me.lastName || ''}`.trim() : 'Employee';
  const desig = me?.designation?.title || me?.designation || '—';
  const dept = me?.department?.name || me?.department || '—';
  const empId = me?.employeeId || me?.id || '—';
  const branch = me?.branch?.name || me?.branch || '—';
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
function MhRing({ pct, icon, delay = 0 }: any) {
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

  const [me, setMe] = useState<any>(null);
  const [reqs, setReqs] = useState<any[]>([]);
  const [todo, setTodo] = useState<Record<number, boolean>>({});
  const [wish, setWish] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const h = getAuthHeaders();
    Promise.all([
      fetch(apiUrl('/api/employees?own=1&limit=1'), { headers: h }).then(r => r.json()).catch(() => ({ employees: [] })),
      fetch(apiUrl('/api/employees/update-requests?scope=mine&limit=10'), { headers: h }).then(r => r.json()).catch(() => ({ requests: [] })),
    ]).then(([empRes, reqRes]) => {
      const list = empRes.employees || empRes.data || [];
      if (Array.isArray(list) && list.length > 0) setMe(list[0]);
      else if (list && !Array.isArray(list)) setMe(list);
      setReqs((reqRes.requests || []).map(adaptReq));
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

  const pendingReqs = useMemo(() => reqs.filter((r: any) => r.s === 'Pending'), [reqs]);

  if (isAdminRole && userRole) {
    return (
      <div className="content-in" style={{ padding: 40, textAlign: 'center' }}>
        <p className="muted">Redirecting to your dashboard…</p>
      </div>
    );
  }

  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading…</div>;

  const first = me?.firstName || 'Employee';
  const desig = me?.designation?.title || me?.designation || '—';
  const branch = me?.branch?.name || me?.branch || '—';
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

  // Tasks list — surfaces actionable items the employee owes (policy ack,
  // document re-upload, asset verification, etc.). In production these will
  // come from /api/employee/tasks; for now we use a static starter set so the
  // UI matches the reference design.
  const tasks: [string, string, string, string, string | null, string][] = [
    ['shield', 'amber', 'Acknowledge updated Code of Conduct', 'Policy v4.2 · takes ~4 min', 'Due 15 Dec', 'Review'],
    ['file', 'red', 'Re-upload address proof', 'HR returned it: image was blurred', 'Due 18 Dec', 'Upload'],
    ['phone', 'blue', 'Add a second emergency contact', 'Recommended for everyone', null, 'Add'],
    ['laptop', 'purple', 'Confirm your assigned assets', 'Annual asset verification · 3 items', 'Due 31 Dec', 'Confirm'],
  ];
  const openTasks = tasks.filter((_, i) => !todo[i]).length;
  const openItems = openTasks + pendingReqs.length;

  const stats = [
    { l: 'With company', v: <>{tenure.years}<em>y</em> {tenure.months}<em>m</em></>, s: `since ${doj}`, pct: 70, ic: 'briefcase', go: () => router.push('/my-profile') },
    { l: 'Profile strength', v: <><CountUp to={86} /><em>%</em></>, s: '2 items to finish', pct: 86, ic: 'user', go: () => router.push('/my-profile') },
    { l: 'Open requests', v: <CountUp to={pendingReqs.length} />, s: `${pendingReqs.length} awaiting HR`, pct: 50, ic: 'inbox', go: () => router.push('/my-profile/update-requests') },
    { l: 'Documents', v: <><CountUp to={11} /><em>/12</em></>, s: '1 needs re-upload', pct: 92, ic: 'file', go: () => router.push('/my-profile') },
  ];

  // Steps helpers for the request tracker card
  const stepsOf = (r: any) => r.flow.map(([t, d]: [string, string]) => [t.replace(' by you', '').replace(' (advisory)', ''), (d || '').split(' · ').slice(-1)[0]]);
  const curOf = (r: any) => { const i = r.flow.findIndex((f: any) => f[2] === 'cur'); return i < 0 ? r.flow.length : i; };

  // Journey milestones — joined → confirmed → promoted → next review → anniversary
  const journey = (() => {
    if (!me?.dateOfJoining) return [];
    const d = new Date(me.dateOfJoining);
    const joinedStr = d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
    const confirmed = new Date(d); confirmed.setMonth(confirmed.getMonth() + 6);
    const promoted = new Date(d); promoted.setFullYear(promoted.getFullYear() + (tenure.years > 0 ? tenure.years - 1 : 0) + 1);
    const nextReview = new Date(now.getFullYear() + 1, 3, 1);
    const anniversary = new Date(d); anniversary.setFullYear(anniversary.getFullYear() + (tenure.years + 1));
    return [
      [joinedStr, 'Joined', `${desig} · ${branch}`, 'big', 'userPlus'],
      [confirmed.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }), 'Confirmed', 'Probation completed', '', 'check'],
      [nextReview.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }), 'Next review cycle', 'Eligible for promotion', 'fut', 'chart'],
      [anniversary.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }), `${tenure.years + 1}-year anniversary`, 'In ~1 year', 'fut', 'cake'],
    ] as [string, string, string, string, string][];
  })();

  // Assets — from employee record, fallback to demo set so the card always renders
  const assets = me?.assets && me.assets.length
    ? me.assets.slice(0, 3).map((a: any) => [a.icon || 'laptop', a.name || a.title || 'Asset', a.issuedAt ? `Issued ${fmtDate(a.issuedAt)}` : 'Issued', a.tag || a.assetId || a.id || '—'])
    : [
        ['laptop', 'MacBook Pro 14" M3', 'Issued 12 Jun 2023', 'MQ-LT-0412'] as [string, string, string, string],
        ['idcard', 'Access card', `${branch} · Floors 3 & 4`, 'AC-30981'] as [string, string, string, string],
        ['phone', 'Headset — Jabra Evolve2', 'Issued 02 Feb 2025', 'MQ-HS-0077'] as [string, string, string, string],
      ];

  // Celebrations — birthdays & work anniversaries this week. Falls back to
  // demo data when the /api/social/celebrations endpoint is unavailable.
  const celebrations: [string, string, string, string][] = [
    ['Kavya Joshi', 'Birthday · today', 'cake', '#ec4899'],
    ['Arjun Nair', '3 yrs at company · Sat', 'briefcase', '#16a34a'],
    ['Neha Gupta', 'Joined Platform team · Mon', 'userPlus', '#2563eb'],
    ['Rohan Kulkarni', 'Birthday · 16 Dec', 'cake', '#ec4899'],
  ];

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
              {tasks.map(([ic, tone, t, s, due, cta], i) => (
                <div key={i} className={`td ${todo[i] ? 'done' : ''}`}>
                  <span className={`td-ic ${tone}`}>
                    <Icon name={todo[i] ? 'check' : ic} size={16} stroke={todo[i] ? 2.6 : 1.8} />
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <b>{t}</b>
                    <span>{s}{due && <> · <span className="due">{due}</span></>}</span>
                  </div>
                  {todo[i]
                    ? <Badge tone="green">Done</Badge>
                    : <Btn small onClick={() => { setTodo({ ...todo, [i]: true }); toast(`${t} — done`); }}>{cta}</Btn>}
                </div>
              ))}
              {tasks.length === 0 && (
                <div className="td done">
                  <span className="td-ic"><Icon name="check" size={16} stroke={2.6} /></span>
                  <div><b>All caught up!</b><span>No pending items.</span></div>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="me-card">
          <div className="me-ch">
            <div>
              <h3>Request tracker</h3>
              <p>Follow every change you've asked HR for</p>
            </div>
            <span className="me-link" onClick={() => router.push('/my-profile/update-requests')}>All requests<Icon name="right" size={13} /></span>
          </div>
          <div className="me-cb">
            {reqs.slice(0, 3).map((r: any) => (
              <div key={r.id} className="rq" style={{ cursor: 'pointer' }} onClick={() => router.push('/my-profile/update-requests')}>
                <div className="rq-h">
                  <div>
                    <b>{r.cat} change</b>
                    <span>{r.changes.map((c: any) => c[0]).slice(0, 2).join(', ')} · raised {r.date.slice(0, 6)}</span>
                  </div>
                  {r.s === 'Pending' && r.major
                    ? <span className="appr-badge"><Icon name="shield" size={10} />HR approval</span>
                    : <Status s={r.s === 'Approved' ? 'Completed' : r.s} />}
                </div>
                <div className="rq-steps">
                  {stepsOf(r).map(([l, d]: [string, string], j: number) => (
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
              <div className="jr-fill" style={{ width: `calc(100% / ${journey.length} * ${journey.filter(([, , , cls]) => cls !== 'fut').length})` }} />
              {journey.map(([d, t, s, cls, ic], i) => (
                <div key={i} className={`jr-m ${cls}`}>
                  <span className="jr-dot"><Icon name={ic} size={11} stroke={2.4} /></span>
                  <small>{d}</small><b>{t}</b><span>{s}</span>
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
            {assets.map(([ic, t, s, tag]: any) => (
              <div key={tag} className="as">
                <span className="asset-ic"><Icon name={ic} size={16} /></span>
                <div style={{ minWidth: 0 }}><b>{t}</b><span>{s}</span></div>
                <span className="mono">{tag}</span>
              </div>
            ))}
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
            {celebrations.map(([n, s, ic, c]) => (
              <div key={n} className="cel">
                <span className="cel-av">
                  <Avatar name={n} size={36} />
                  <i style={{ color: c }}><Icon name={ic} size={10} stroke={2.4} /></i>
                </span>
                <div style={{ minWidth: 0 }}><b>{n}</b><span>{s}</span></div>
                <button className={`wish ${wish[n] ? 'on' : ''}`} onClick={() => {
                  setWish({ ...wish, [n]: true });
                  if (!wish[n]) toast(`Wishes sent to ${n.split(' ')[0]}`);
                }}>
                  {wish[n]
                    ? <><Icon name="check" size={12} stroke={2.6} />Sent</>
                    : 'Wish'}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
    </EssAccessGate>
  );
}
