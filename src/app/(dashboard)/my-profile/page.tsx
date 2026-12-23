/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: employee / API payloads are consumed as any (kept surgical; no runtime change) */
'use client';
/**
 * My Profile (ESS) — rebuilt for the bug sheet 368-378:
 *
 *  • BUG_368 — every tab shows the real record (HR-entered + employee-entered
 *    onboarding data) instead of static placeholder text.
 *  • BUG_369/370 — Job & Employment shows HR-entered employment details
 *    dynamically and read-only, including tenure, probation, contract and
 *    company mapping.
 *  • BUG_371 — Bank shows the HR-entered bank details with a masked account
 *    number. UPI ID is never shown.
 *  • BUG_372 — Reporting & Approvers section (reporting manager + dotted-line
 *    managers + the HR-configured approval chain).
 *  • BUG_373 — Policies & Assignments section (leave / attendance / salary
 *    structure assigned by HR).
 *  • BUG_374 — tabs: Overview, Personal, Job & Employment, Contact & Address,
 *    Emergency, Family & Dependents, Bank, Education, Experience, Overseas,
 *    Documents, Policies & Assignments, Assets.
 *  • BUG_375 — dependents carry no "Nominee 50%" / "Insured" badges (the
 *    Nominees section was removed from onboarding).
 *  • BUG_376 — removed fields (Domicile of Gujarat, Driving Licence, UPI ID,
 *    Height/Weight, Nominees, Statutory) appear nowhere on this page.
 *  • BUG_377 — profile strength is computed from the sections that remain and
 *    lists which sections are incomplete.
 *  • BUG_378 — everything submitted by the employee in onboarding (personal,
 *    experience, education, documents, emergency, family) appears here.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Badge, Btn, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import { EssAccessGate } from '@/app/(dashboard)/onboarding-portal/gate';
import './portal-me-styles.css';
import './portal-styles.css';

// BUG_374 — final section list, aligned with the onboarding wizard
const PF_TABS = [
  'Overview', 'Personal', 'Job & Employment', 'Contact & Address', 'Emergency',
  'Family & Dependents', 'Bank', 'Education', 'Experience', 'Overseas',
  'Documents', 'Policies & Assignments', 'Assets',
];

function FV({ f, span }: any) {
  const [label, value, kind, extra] = f;
  const [show, setShow] = useState(false);
  const masked = extra && extra.mask;
  return (
    <div className={`fv ${span ? 'span2' : ''}`}>
      <dt>{label}
        {kind === 'lock' && <span className="lk" title="Managed by HR"><Icon name="lock" size={11} /></span>}
        {kind === 'hr' && <span className="sh" title="Changes need HR approval"><Icon name="shield" size={11} /></span>}
      </dt>
      <dd className={extra && extra.mono ? 'mono' : ''}>
        {masked && !show ? extra.mask : value}
        {masked && <span className="eye" onClick={() => setShow(!show)}><Icon name="eye" size={14} /></span>}
        {extra && extra.sub && <span className="sub">{extra.sub}</span>}
      </dd>
    </div>
  );
}

function PS({ icon, title, sub, onEdit, locked, cols = 2, fields, children }: any) {
  return (
    <div className="ps">
      <div className="ps-h">
        <div><h3><span className="ic"><Icon name={icon} size={14} /></span>{title}</h3>{sub && <p>{sub}</p>}</div>
        {locked ? <span className="hrchip"><Icon name="lock" size={11} />Managed by HR</span>
          : onEdit && <Btn small icon="edit" onClick={onEdit}>Edit</Btn>}
      </div>
      <div className="ps-b">
        {fields && <dl className="fv-grid" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, margin: 0 }}>
          {fields.map((f: any) => <FV key={f[0]} f={f} span={f[3] && f[3].span} />)}
        </dl>}
        {children}
      </div>
    </div>
  );
}

const dash = '—';

// BUG_492 — shape of the probation outcome payload returned by /api/my-profile
interface ProbationOutcomePayload {
  status: string;
  outcome: string;
  effectiveDate: string | null;
  probationStart: string | null;
  probationEnd: string | null;
  probationPeriod: number;
  ratings: { criterion: string; score: number }[];
  averageScore: number;
  strengths: string | null;
  improvements: string | null;
  confirmedOn: string | null;
}

function probationOutcomeBadge(outcome: string): { label: string; tone: 'green' | 'purple' | 'red' } {
  const o = String(outcome || '').toLowerCase();
  if (o === 'extend') return { label: 'Extended', tone: 'purple' };
  if (['rejected', 'terminate', 'terminated'].includes(o)) return { label: 'Terminated', tone: 'red' };
  return { label: 'Confirmed', tone: 'green' };
}

function fmtD(v: any): string {
  if (!v) return dash;
  const d = new Date(v);
  if (isNaN(d.getTime())) return dash;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
function empTypeLabel(v: any): string {
  const map: Record<string, string> = {
    full_time: 'Full-time', 'full-time': 'Full-time', part_time: 'Part-time', 'part-time': 'Part-time',
    contract: 'Contract', temporary: 'Temporary', consultant: 'Consultant', intern: 'Intern',
    internship: 'Internship', probation: 'Probation', permanent: 'Permanent',
  };
  if (!v) return dash;
  return map[String(v).toLowerCase().replace(/\s+/g, '_')] || map[String(v).toLowerCase()] || v;
}
function empStatusLabel(v: any): string {
  const map: Record<string, string> = {
    confirmed: 'Confirmed', probation: 'Probation', trainee: 'Trainee',
    intern: 'Intern', contract: 'Contract', consultant: 'Consultant',
  };
  if (!v) return dash;
  return map[String(v).toLowerCase()] || v;
}
function tenureFrom(doj: any): string {
  if (!doj) return dash;
  const d = new Date(doj);
  if (isNaN(d.getTime())) return dash;
  const now = new Date();
  const months = Math.max(0, (now.getFullYear() - d.getFullYear()) * 12 + (now.getMonth() - d.getMonth()));
  if (months <= 0) return 'Joined this month';
  const yrs = Math.floor(months / 12);
  return yrs > 0 ? `${yrs} yr${yrs !== 1 ? 's' : ''} ${months % 12} mo${months % 12 !== 1 ? 's' : ''}` : `${months} mo${months !== 1 ? 's' : ''}`;
}
function maskAccount(v: any): string | null {
  const s = String(v || '').replace(/\s/g, '');
  if (!s) return null;
  return s.length <= 4 ? `XXXX${s}` : `XXXX XXXX ${s.slice(-4)}`;
}
function maskAadhaar(v: any): string | null {
  const s = String(v || '').replace(/\s/g, '');
  if (!s) return null;
  return `XXXX XXXX ${s.slice(-4)}`;
}
function maskPan(v: any): string | null {
  const s = String(v || '').trim();
  if (!s) return null;
  return s.length <= 5 ? s : `${s.slice(0, 5)}XXXX${s.length > 9 ? s.slice(-1) : ''}`;
}

export default function MyProfilePage() {
  const router = useRouter();
  const [tab, setTab] = useState('Overview');
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [pendingPreview, setPendingPreview] = useState<string | null>(null);
  const { user } = useAuthStore();
  const userRole = (user?.role || '').toLowerCase();
  const canApprove = ['super_admin', 'tenant_admin', 'admin', 'hr_admin', 'ceo'].includes(userRole);

  // BUG_368 — dedicated aggregate endpoint returns the live record plus the
  // onboarding sections, documents, policies and approver chain.
  const loadMe = useCallback(() => {
    fetch(apiUrl('/api/my-profile'), { headers: getAuthHeaders(), cache: 'no-store' })
      .then(r => r.json())
      .then(d => { setData(d && d.error ? null : d); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  useEffect(() => { loadMe(); }, [loadMe]);

  // ─── Profile photo: uploads park in avatarPending (HR approval flow).
  const uploadPhoto = async (dataUrl: string) => {
    setPhotoBusy(true);
    try {
      const res = await fetch(apiUrl('/api/users/profile'), {
        method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ avatar: dataUrl }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${d.error || res.statusText}`, 'red'); return; }
      const me = data?.employee;
      if (canApprove && me?.id) {
        try {
          const ap = await fetch(apiUrl('/api/employees/avatar-approvals'), {
            method: 'POST', headers: getAuthHeaders(),
            body: JSON.stringify({ employeeId: me.id, action: 'approve', comment: 'Photo approved by HR/Admin' }),
          });
          if (ap.ok) { toast('Profile photo updated'); setPendingPreview(null); loadMe(); return; }
        } catch { /* fall through to pending state */ }
      }
      setPendingPreview(dataUrl);
      toast(d.message || 'Photo submitted — visible to others once HR approves', 'blue');
      loadMe();
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setPhotoBusy(false); }
  };

  const removePhoto = async () => {
    setPhotoBusy(true);
    try {
      const res = await fetch(apiUrl('/api/users/profile'), {
        method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ avatar: null }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${d.error || res.statusText}`, 'red'); return; }
      toast('Photo removed');
      setPendingPreview(null);
      loadMe();
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setPhotoBusy(false); }
  };

  if (loading) {
    // BUG_442 — skeleton loader instead of a bare spinner; the profile shell
    // renders immediately so the perceived load time drops.
    return (
      <EssAccessGate bypassForAdmins>
        <div className="content-in">
          <div className="pf-head">
            <div className="pf-cover" />
            <div className="pf-body">
              <div className="sk sk-avatar" />
              <div className="pf-id">
                <div className="sk" style={{ width: 220, height: 22 }} />
                <div className="sk" style={{ width: 160, height: 14, marginTop: 8 }} />
                <div className="row g12" style={{ marginTop: 12 }}>
                  {[140, 120, 160, 180, 130].map((w, i) => <div key={i} className="sk" style={{ width: w, height: 12 }} />)}
                </div>
              </div>
            </div>
            <div className="pf-tabs">
              {PF_TABS.map(t => <span key={t} className="sk" style={{ width: 90, height: 14, display: 'inline-block', marginRight: 14 }} />)}
            </div>
          </div>
          <div className="pf-grid" style={{ marginTop: 18 }}>
            {[0, 1, 2, 3].map(i => (
              <div key={i} className="pf-col">
                {Array.from({ length: 6 }).map((_, j) => <div key={j} className="sk" style={{ height: 30, marginBottom: 8 }} />)}
              </div>
            ))}
          </div>
        </div>
      </EssAccessGate>
    );
  }
  if (!data?.employee) return <div style={{ padding: 40, textAlign: 'center' }}>Unable to load your profile.</div>;

  const me = data.employee;
  const sections = Array.isArray(data.sections) ? data.sections : [];
  const secData = (k: string) => sections.find((s: any) => s.sectionKey === k)?.data || null;
  const personalSec = secData('personal') as any;
  const addressSec = secData('address') as any;
  const emergencySec = secData('emergency') as any;
  const familySec = secData('family') as any;
  const overseasSec = secData('overseas') as any;
  const experienceSec = secData('experience') as any;

  const name = `${me.firstName || ''} ${me.lastName || ''}`.trim() || 'Employee';
  const desig = me.designation?.title || me.designation || dash;
  const dept = me.department?.name || me.department || dash;
  const branch = me.branch?.name || me.branch || dash;
  const empId = me.employeeId || me.id || dash;
  const email = me.email || dash;
  const phone = me.phone || dash;
  const mgr = me.reportingManager ? `${me.reportingManager.firstName || ''} ${me.reportingManager.lastName || ''}`.trim() : dash;
  const doj = fmtD(me.dateOfJoining);
  const status = me.status === 'active' ? 'Active' : me.status || 'Active';
  const documents = Array.isArray(data.documents) ? data.documents : [];
  const strength = data.profileStrength;

  const setEdit = (what: string) => {
    if (what === 'About me') { toast('About me saved', 'blue'); return; }
    router.push('/my-profile/update-requests?mode=new');
  };

  return (
    <EssAccessGate bypassForAdmins>
    <div className="content-in">
      {/* Profile header */}
      <div className="pf-head">
        <div className="pf-cover"><span className="chg" onClick={() => toast('Cover image is decorative', 'blue')}><Icon name="camera" size={12} />Change cover</span></div>
        <div className="pf-body">
          <div style={{ position: 'relative' }}>
            <ProfileAvatarWidget
              name={name}
              photo={pendingPreview || me.avatar || null}
              uploading={photoBusy}
              onUpload={uploadPhoto}
              onRemove={removePhoto}
            />
            {pendingPreview && (
              <span className="pend-chip"><Icon name="clock" size={11} />Pending HR approval</span>
            )}
          </div>
          <div className="pf-id">
            <h1>{name}<Badge tone="green">{status}</Badge></h1>
            <p>{desig} · {dept}</p>
            <div className="pf-meta">
              <span className="mono" style={{ fontSize: 12 }}><Icon name="idcard" size={13} />{empId}</span>
              <span><Icon name="building" size={13} />{branch}</span>
              <span><Icon name="user" size={13} />Reports to <b>&nbsp;{mgr}</b></span>
              <span><Icon name="mail" size={13} />{email}</span>
              <span><Icon name="phone" size={13} />{phone}</span>
            </div>
          </div>
          <div className="pf-act">
            <Btn icon="download" onClick={() => toast('Profile exported as PDF')}>Download</Btn>
            <Btn variant="primary" icon="edit" onClick={() => setEdit('profile')}>Request a change</Btn>
          </div>
        </div>
        <div className="pf-tabs">{PF_TABS.map(t =>
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>)}
        </div>
      </div>

      {tab !== 'Overview' && <div className="pf-legend">
        <span><span className="lk"><Icon name="lock" size={12} /></span>Managed by HR</span>
        <span><span className="sh"><Icon name="shield" size={12} /></span>Change needs HR approval</span>
        <span><span className="ok"><Icon name="edit" size={12} /></span>Edit opens an update request</span>
      </div>}

      <div className="pf-tab" key={tab} style={{ marginTop: tab === 'Overview' ? 18 : 0 }}>
        {tab === 'Overview' && (
          <OverviewTab me={me} name={name} desig={desig} dept={dept} doj={doj} strength={strength} setEdit={setEdit} setTab={setTab} />
        )}
        {tab === 'Personal' && (
          <PersonalTab me={me} personalSec={personalSec} setEdit={setEdit} />
        )}
        {tab === 'Job & Employment' && (
          <JobTab me={me} name={name} desig={desig} dept={dept} empId={empId} doj={doj} mgr={mgr} branch={branch}
            mappings={me.companyMappings || []}
            dotted={data.dottedManagers || []} reports={data.directReports || []} approvers={data.approvers || []}
            probation={(data.probation as ProbationOutcomePayload | null) || null} />
        )}
        {tab === 'Contact & Address' && (
          <ContactTab me={me} addressSec={addressSec} setEdit={setEdit} />
        )}
        {tab === 'Emergency' && (
          <EmergencyTab me={me} emergencySec={emergencySec} setEdit={setEdit} />
        )}
        {tab === 'Family & Dependents' && (
          <FamilyTab familySec={familySec} setEdit={setEdit} />
        )}
        {tab === 'Bank' && <BankTab me={me} bankSec={secData('bank')} setEdit={setEdit} />}
        {tab === 'Education' && <EducationTab experienceSec={experienceSec} setEdit={setEdit} />}
        {tab === 'Experience' && <ExperienceTab experienceSec={experienceSec} setEdit={setEdit} />}
        {tab === 'Overseas' && <OverseasTab me={me} overseasSec={overseasSec} setEdit={setEdit} />}
        {tab === 'Documents' && <DocumentsTab documents={documents} />}
        {tab === 'Policies & Assignments' && <PoliciesTab policies={data.policies || {}} me={me} />}
        {tab === 'Assets' && <AssetsTab />}
      </div>
    </div>
    </EssAccessGate>
  );
}

// ─── Avatar widget (photo upload with the pending-approval flow) ──────────
function ProfileAvatarWidget({ name, photo, uploading, onUpload, onRemove }: any) {
  const ref = useRef<HTMLInputElement | null>(null);
  const n = (name || '?').trim();
  const initials = n.split(/\s+/).map((x: string) => x[0]).slice(0, 2).join('').toUpperCase();

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast('Image too large — maximum 5MB', 'red'); return; }
    // Compress to a manageable data URL before upload
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const MAX = 320;
          const scale = Math.min(1, MAX / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.onerror = reject;
        img.src = reader.result as string;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    onUpload(dataUrl);
  };

  return (
    <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
      <div style={{
        width: 84, height: 84, borderRadius: '50%', overflow: 'hidden', background: '#eef2f0',
        border: '3px solid #fff', boxShadow: '0 2px 10px rgba(15,31,26,.14)', display: 'flex',
        alignItems: 'center', justifyContent: 'center', fontSize: 26, fontWeight: 700, color: '#16a34a',
      }}>
        {photo
          ? <img src={photo} alt="Profile photo" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          : initials}
      </div>
      <input
        ref={ref} type="file" accept=".jpg,.jpeg,.png"
        style={{ display: 'none' }}
        onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; handleFile(f); (e.target as HTMLInputElement).value = ''; }}
      />
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="obw-photo-btn" style={{ height: 28, fontSize: 11 }} disabled={uploading}
          onClick={() => ref.current?.click()}>
          <Icon name="camera" size={12} /> {uploading ? 'Uploading…' : 'Change'}
        </button>
        {photo && (
          <button className="obw-photo-btn" style={{ height: 28, fontSize: 11 }} disabled={uploading} onClick={onRemove}>
            <Icon name="trash" size={12} /> Remove
          </button>
        )}
      </div>
    </div>
  );
}

// ═════════════════════════════════ Tabs ═══════════════════════════════════

function OverviewTab({ me, desig, dept, doj, strength, setEdit, setTab }: any) {
  const incomplete = Array.isArray(strength?.sections) ? strength.sections.filter((s: any) => !s.complete) : [];
  return (
    <div className="pf-grid">
      <div className="pf-col">
        <div className="ps">
          <div className="ps-h"><div><h3><span className="ic"><Icon name="user" size={14} /></span>About me</h3></div><Btn small icon="edit" onClick={() => setEdit('About me')}>Edit</Btn></div>
          <div className="ps-b pf-about" style={{ paddingTop: 14 }}>
            <p>{desig} in {dept}. Joined {doj}.</p>
          </div>
          <div className="pf-snap">
            <div><span>Joined</span><b>{doj}</b></div>
            <div><span>Designation</span><b>{desig}</b></div>
            <div><span>Department</span><b>{dept}</b></div>
            <div><span>Status</span><b>{me.status === 'active' ? 'Active' : me.status}</b></div>
          </div>
        </div>
        <div className="pf-2">
          <PS icon="briefcase" title="Work" locked cols={1} fields={[
            ['Department', dept, 'lock'],
            ['Reporting manager', me.reportingManager ? `${me.reportingManager.firstName} ${me.reportingManager.lastName}`.trim() : dash, 'lock'],
            ['Work location', me.branch?.name || dash, 'lock'],
            ['Employee type', empTypeLabel(me.employeeType), 'lock'],
          ]} />
          <PS icon="phone" title="Reach me" onEdit={() => setEdit('Contact details')} cols={1} fields={[
            ['Work email', me.email || dash, 'lock'], ['Mobile', me.phone || dash], ['Personal email', me.personalEmail || dash],
          ]} />
        </div>
      </div>
      <div className="pf-col">
        <div className="ps">
          <div className="ps-h"><div><h3><span className="ic"><Icon name="trend" size={14} /></span>Profile strength</h3></div></div>
          <div className="ps-b" style={{ paddingTop: 14 }}>
            <div className="str">
              <div className="ring" style={{ width: 120, height: 120 }}>
                <svg width="120" height="120" style={{ transform: 'rotate(-90deg)' }}>
                  <circle cx="60" cy="60" r="53" fill="none" stroke="#eef2f0" strokeWidth="10" />
                  <circle
                    cx="60" cy="60" r="53" fill="none" stroke={strength?.pct === 100 ? '#16a34a' : '#d97706'} strokeWidth="10" strokeLinecap="round"
                    strokeDasharray={2 * Math.PI * 53}
                    strokeDashoffset={2 * Math.PI * 53 * (1 - (strength?.pct || 0) / 100)}
                  />
                </svg>
                <div className="rv-in"><b>{strength?.pct ?? 0}%</b><span>complete</span></div>
              </div>
              <span className="muted xs">
                {strength?.pct === 100
                  ? 'All sections complete'
                  : `${strength?.complete ?? 0} of ${strength?.total ?? 0} sections complete`}
              </span>
            </div>
            {/* BUG_377 — list which sections are incomplete */}
            {incomplete.length > 0 && (
              <div style={{ marginTop: 10, display: 'grid', gap: 6 }}>
                {incomplete.map((s: any) => (
                  <div key={s.key} className="row jb" style={{ border: '1px solid #f3e8c8', background: '#fdf7e7', borderRadius: 9, padding: '8px 12px' }}>
                    <div>
                      <b style={{ fontSize: 12.5 }}>{s.label}</b>
                      {s.missing?.length ? <div className="muted xs">Missing: {s.missing.join(', ')}</div> : null}
                    </div>
                    <Btn small variant="ghost" icon="right" onClick={() => setTab(s.key === 'job' ? 'Job & Employment' : s.key === 'contact' ? 'Contact & Address' : s.key === 'bank' ? 'Bank' : s.key === 'emergency' ? 'Emergency' : s.key === 'documents' ? 'Documents' : s.key === 'experience' ? 'Experience' : s.key === 'education' ? 'Education' : s.key.charAt(0).toUpperCase() + s.key.slice(1))}>Fix</Btn>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function PersonalTab({ me, personalSec, setEdit }: any) {
  const aadhaar = me.aadhaarNumber || personalSec?.aadhaar || '';
  const pan = me.panNumber || personalSec?.pan || '';
  const dashify = (v: any) => (v === undefined || v === null || String(v).trim() === '' ? dash : v);
  return (
    <div className="pf-2">
      <div className="pf-col">
        <PS icon="user" title="Basic details" onEdit={() => setEdit('Personal details')} fields={[
          ['Full name', `${me.firstName || ''} ${me.middleName || personalSec?.middleName || ''} ${me.lastName || ''}`.replace(/\s+/g, ' ').trim() || dash, 'hr'],
          ['Salutation', dashify(me.salutation || personalSec?.salutation)],
          ['Date of birth', fmtD(me.dateOfBirth), 'hr'],
          ['Gender', dashify(me.gender || personalSec?.gender), 'hr'],
          ['Marital status', dashify(me.maritalStatus || personalSec?.maritalStatus), 'hr'],
          ['Nationality', dashify(me.nationality || personalSec?.nationality), 'hr'],
          ['Religion', dashify(me.religion || personalSec?.religion)],
          // BUG_378 — fall back to the onboarding Personal section when the column is empty
          ['Blood group', dashify(me.bloodGroup || personalSec?.bloodGroup)],
        ]} />
        <PS icon="users" title="Additional details" onEdit={() => setEdit('Personal details')} fields={[
          ['Father / Husband name', dashify(me.fatherName || personalSec?.fatherName)],
          ['Mother name', dashify(me.motherName || personalSec?.motherName)],
          ['No. of children', dashify(me.childrenCount ?? personalSec?.childrenCount)],
          ['Spouse name', dashify(me.spouseName)],
        ]} />
      </div>
      <div className="pf-col">
        <PS icon="idcard" title="Identity" sub="Masked for your privacy" onEdit={() => setEdit('Identity documents')} fields={[
          ['Aadhaar number', aadhaar || dash, 'hr', { mask: maskAadhaar(aadhaar) || dash, mono: true }],
          ['PAN', pan || dash, 'hr', { mask: maskPan(pan) || dash, mono: true }],
          ['Passport', me.passportNumber || dash, 'hr', { mono: true }],
        ]} />
        <div className="info-b"><Icon name="info" size={15} /><div>Removed fields (Domicile, Driving Licence, Height/Weight, Nominees, Statutory) are no longer part of your profile.</div></div>
      </div>
    </div>
  );
}

function JobTab({ me, desig, dept, empId, doj, mgr, branch, mappings, dotted, reports, approvers, probation }: any) {
  const isProbation = String(me.employeeStatus || '').toLowerCase() === 'probation';
  return (
    <div className="pf-grid">
      <div className="pf-col">
        {/* BUG_369 — HR-entered employment details, dynamic + read-only */}
        <PS icon="briefcase" title="Employment" locked fields={[
          ['Employee ID', empId, 'lock', { mono: true }],
          ['Date of joining', doj, 'lock'],
          ['Designation', desig, 'lock'],
          ['Department', dept, 'lock'],
          ['Employment type', empTypeLabel(me.employeeType), 'lock'],
          ['Employee status', empStatusLabel(me.employeeStatus), 'lock'],
          ['Work mode', me.workMode ? me.workMode.charAt(0).toUpperCase() + me.workMode.slice(1) : dash, 'lock'],
          ['Status', me.status === 'active' ? 'Active' : me.status, 'lock'],
          ['Work location', branch, 'lock'],
          ['Company / Legal Entity', me.company?.name || (Array.isArray(mappings) && mappings.length ? (mappings.find((m: { isPrimary?: boolean }) => m.isPrimary) || mappings[0])?.company?.name : dash) || dash, 'lock'],
          // BUG_368/453 — Add-Employee fields HR set (raw columns)
          ['Skill', me.skill || dash, 'lock'],
          ['Employee Sub Type', me.employeeSubType || dash, 'lock'],
          ['Grade', me.grade || dash, 'lock'],
          ['Reporting manager', mgr, 'lock'],
          ['Notice period', me.noticePeriodDays ? String(me.noticePeriodDays) + ' days' : dash, 'lock'],
        ]} />
        {/* BUG_370 — tenure, probation and contract */}
        <PS icon="clock" title="Tenure, Probation & Contract" locked fields={[
          ['Tenure', tenureFrom(me.dateOfJoining), 'lock'],
          ['Probation', isProbation ? 'In probation' : me.employeeStatus ? empStatusLabel(me.employeeStatus) : dash, 'lock'],
          ['Contract type', empTypeLabel(me.employeeType), 'lock'],
          ['Source of hire', me.sourceOfHire || dash, 'lock'],
        ]}>
          {/* BUG_492 — finalized probation outcome with the evaluation ratings */}
          {probation && (
            <div style={{ marginTop: 10, border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <b style={{ fontSize: 13 }}>Probation outcome</b>
                <Badge tone={probationOutcomeBadge(probation.outcome).tone}>{probationOutcomeBadge(probation.outcome).label}</Badge>
              </div>
              <div className="muted xs">
                {probation.effectiveDate ? <>Effective {fmtD(probation.effectiveDate)}</> : null}
                {probation.confirmedOn ? <> · Confirmed on {fmtD(probation.confirmedOn)}</> : null}
                {probation.probationPeriod ? <> · Period {probation.probationPeriod} month{probation.probationPeriod !== 1 ? 's' : ''}</> : null}
                {probation.probationEnd ? <> · Ended {fmtD(probation.probationEnd)}</> : null}
              </div>
              {Array.isArray(probation.ratings) && probation.ratings.length > 0 && (
                <div style={{ display: 'grid', gap: 4 }}>
                  {probation.ratings.map((r, i) => (
                    <div key={`${r.criterion}-${i}`} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                      <span>{r.criterion}</span>
                      <b>{r.score}/5</b>
                    </div>
                  ))}
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, borderTop: '1px solid var(--bd2)', paddingTop: 4 }}>
                    <span className="muted">Average</span>
                    <b>{probation.averageScore || '—'}/5</b>
                  </div>
                </div>
              )}
              {probation.strengths && (
                <div style={{ fontSize: 12.5 }}><b>Strengths: </b><span className="muted">{probation.strengths}</span></div>
              )}
              {probation.improvements && (
                <div style={{ fontSize: 12.5 }}><b>Areas of improvement: </b><span className="muted">{probation.improvements}</span></div>
              )}
            </div>
          )}
        </PS>
      </div>
      <div className="pf-col">
        {/* BUG_370 — company mapping */}
        <PS icon="building" title="Company mapping" locked sub="Companies / business units you are mapped to">
          {Array.isArray(mappings) && mappings.length > 0 ? (
            <div style={{ display: 'grid', gap: 8 }}>
              {mappings.map((m: any) => (
                <div key={m.id} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <b style={{ fontSize: 13 }}>{m.company?.name || dash}</b>
                    <div className="muted xs">
                      {[m.designation?.title, m.department?.name, m.branch?.name].filter(Boolean).join(' · ') || dash}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {m.isPrimary && <Badge tone="green">Primary</Badge>}
                    <Badge tone="blue">{m.status || 'active'}</Badge>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="info-b" style={{ marginTop: 8 }}><Icon name="info" size={15} /><div>No additional company mappings. Job details are maintained by HR — use <b>Request a change</b> if something looks wrong.</div></div>
          )}
        </PS>
        {/* BUG_372 — reporting manager chain + approver configuration, as set by HR */}
        <PS icon="shield" title="Reporting & Approvers" locked sub="Set by HR — drives approvals and escalation">
          <div style={{ display: 'grid', gap: 8 }}>
            {Array.isArray(dotted) && dotted.length > 0 && dotted.map((d: any, i: number) => (
              <div key={`dm-${i}`} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px' }}>
                <b style={{ fontSize: 13 }}>{d.name}</b>
                <div className="muted xs">
                  {d.managerType === 'dotted' ? 'Dotted-line / functional manager' : (d.managerType || 'Manager')}{d.notes ? ` · ${d.notes}` : ''}
                </div>
              </div>
            ))}
            {Array.isArray(approvers) && approvers.length > 0 && approvers.map((a: any, i: number) => (
              <div key={`ap-${i}`} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <b style={{ fontSize: 13 }}>Approval tier {i + 1}</b>
                <div className="muted xs">{a.approverName || '—'} · {String(a.approverType || '').replace(/_/g, ' ')}</div>
              </div>
            ))}
            {Array.isArray(reports) && reports.length > 0 && (
              <div className="muted xs"><b>Direct reports:</b> {reports.map((r: any) => r.name).filter(Boolean).join(', ')}</div>
            )}
            {!(Array.isArray(dotted) && dotted.length) && !(Array.isArray(approvers) && approvers.length) && !(Array.isArray(reports) && reports.length) && (
              <div className="info-b" style={{ marginTop: 4 }}><Icon name="info" size={15} /><div>No approver chain configured yet — requests currently go straight to HR.</div></div>
            )}
          </div>
        </PS>
        <div className="info-b"><Icon name="info" size={15} /><div>Job details are maintained by HR. If something looks wrong, use <b>Request a change</b>.</div></div>
      </div>
    </div>
  );
}

function ContactTab({ me, addressSec, setEdit }: any) {
  const permAddr = addressSec?.permAddress1
    ? [addressSec.permAddress1, addressSec.permAddress2, addressSec.permAddress3, addressSec.permCity, addressSec.permState, addressSec.permPincode, addressSec.permCountry].filter(Boolean).join(', ')
    : null;
  const currAddr = addressSec?.sameAsPermanent !== false && addressSec?.permAddress1
    ? permAddr
    : addressSec?.currAddress1
      ? [addressSec.currAddress1, addressSec.currAddress2, addressSec.currCity, addressSec.currState, addressSec.currPincode, addressSec.currCountry].filter(Boolean).join(', ')
      : null;
  return (
    <div className="pf-col">
      <div className="pf-2">
        <PS icon="phone" title="Contact" onEdit={() => setEdit('Contact details')} fields={[
          ['Work email', me.email || dash, 'lock', { span: true }],
          ['Mobile', me.phone || dash],
          ['Alternate phone', me.alternatePhone || dash],
          ['Personal email', me.personalEmail || dash, null, { span: true }],
          ['Work phone', me.workPhone || dash],
          ['LinkedIn', me.linkedinUrl || dash],
        ]} />
        {/* BUG_378 — address filled in onboarding appears here */}
        <PS icon="building" title="Address" onEdit={() => setEdit('Current address')} cols={1} fields={[
          ['Present address', currAddr || me.address || dash, null, { span: true }],
          ['Permanent address', permAddr || me.address || dash, null, { span: true }],
          ['City', me.city || addressSec?.permCity || dash],
          ['PIN code', me.zipCode || addressSec?.permPincode || dash],
        ]} />
      </div>
    </div>
  );
}

function EmergencyTab({ me, emergencySec, setEdit }: any) {
  // BUG_378 — contacts captured in onboarding (list) + the Employee record
  const contacts: any[] = Array.isArray(emergencySec?.contacts) && emergencySec.contacts.length
    ? emergencySec.contacts
    : (me.emergencyContactName || me.emergencyContactPhone
        ? [{ name: me.emergencyContactName, relationship: me.emergencyContactRelation, phone: me.emergencyContactPhone, altPhone: '' }]
        : []);
  return (
    <div className="pf-col">
      <div className="ps">
        <div className="ps-h"><div><h3><span className="ic"><Icon name="alert" size={14} /></span>Emergency contacts</h3></div><Btn small icon="plus" onClick={() => setEdit('Emergency contact')}>Add contact</Btn></div>
        <div className="ps-b">
          {contacts.length === 0 ? (
            <div className="info-b"><Icon name="info" size={15} /><div>No emergency contacts yet — add at least one contact.</div></div>
          ) : (
            <div className="ec-list">
              {contacts.map((c: any, i: number) => (
                <div className="ec" key={i}>
                  <div><b>{c.name || dash}</b><span>{c.relationship || dash}</span><span className="mono" style={{ marginTop: 6 }}>{c.phone || dash}</span></div>
                  {i === 0 && <Badge tone="green">Primary</Badge>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function FamilyTab({ familySec, setEdit }: any) {
  // BUG_375 — dependents only; no "Nominee 50%" / "Insured" badges anywhere
  const dependents: any[] = Array.isArray(familySec?.dependents) ? familySec.dependents.filter((d: any) => Object.values(d).some((v: any) => String(v ?? '').trim() !== '')) : [];
  return (
    <div className="ps">
      <div className="ps-h"><div><h3><span className="ic"><Icon name="users" size={14} /></span>Family & dependents</h3></div><Btn small icon="plus" onClick={() => setEdit('Family / dependents')}>Add dependent</Btn></div>
      <div className="ps-b">
        {dependents.length === 0 ? (
          <div className="info-b"><Icon name="info" size={15} /><div>No dependents recorded. You can add them here via a change request or in onboarding.</div></div>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {dependents.map((d: any, i: number) => (
              <div key={i} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div>
                  <b style={{ fontSize: 13 }}>{d.name || dash}</b>
                  <div className="muted xs">{[d.relation, d.gender, d.occupation].filter(Boolean).join(' · ')}</div>
                  {d.illness ? <div className="muted xs">Major illness: {d.illness}</div> : null}
                </div>
                <span className="muted xs">{d.dob ? fmtD(d.dob) : ''}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function BankTab({ me, bankSec, setEdit }: any) {
  // BUG_371 — HR-entered bank details with a masked account number; falls
  // back to what the employee filled in onboarding (Bank section).
  // BUG_376 — UPI ID is never shown.
  const acc = me.bankAccountNo || bankSec?.accountNumber || '';
  return (
    <div className="pf-2">
      <div className="pf-col">
        <PS icon="briefcase" title="Salary account" onEdit={() => setEdit('Bank account')} fields={[
          ['Account holder', me.accountHolderName || me.bankAccountHolderName || bankSec?.accountHolderName || dash, 'hr'],
          ['Bank', me.bankName || bankSec?.bankName || dash, 'hr'],
          ['Account type', me.accountType || me.bankAccountType || bankSec?.accountType || dash, 'hr'],
          ['Account number', acc || dash, 'hr', { mask: maskAccount(acc) || dash, mono: true }],
          ['IFSC', me.bankIfscCode || bankSec?.ifsc || dash, 'hr', { mono: true }],
        ]} />
      </div>
      <div className="pf-col">
        <div className="info-b"><Icon name="shield" size={15} /><div>Your account number is masked for security. UPI IDs are not collected or shown. Update requests go to HR for approval.</div></div>
      </div>
    </div>
  );
}

function EducationTab({ experienceSec, setEdit }: any) {
  // BUG_378 — education captured in onboarding appears here
  const education: any[] = Array.isArray(experienceSec?.education) ? experienceSec.education.filter((q: any) => Object.values(q).some((v: any) => String(v ?? '').trim() !== '')) : [];
  return (
    <div className="ps">
      <div className="ps-h"><div><h3><span className="ic"><Icon name="idcard" size={14} /></span>Education</h3></div><Btn small icon="plus" onClick={() => setEdit('Education')}>Add</Btn></div>
      <div className="ps-b" style={{ paddingTop: 12 }}>
        {education.length === 0 ? (
          <div className="info-b"><Icon name="info" size={15} /><div>No qualifications recorded yet. Add them via <b>Request a change</b>.</div></div>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {education.map((q: any, i: number) => (
              <div key={i} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div>
                  <b style={{ fontSize: 13 }}>{q.degree || dash}{q.subject ? ` — ${q.subject}` : ''}</b>
                  <div className="muted xs">{[q.institute, q.university].filter(Boolean).join(' · ') || dash}</div>
                </div>
                <div className="muted xs">
                  {[q.passMonth, q.passYear, q.division, q.percentage ? `${q.percentage}%` : ''].filter(Boolean).join(' · ')}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ExperienceTab({ experienceSec, setEdit }: any) {
  // BUG_378 — employment history captured in onboarding appears here
  const isFresher = experienceSec?.isFresher === true || experienceSec?.isFresher === 'Yes';
  const employers: any[] = Array.isArray(experienceSec?.employers) ? experienceSec.employers.filter((r: any) => Object.values(r).some((v: any) => String(v ?? '').trim() !== '')) : [];
  return (
    <div className="pf-2">
      <div className="ps" style={{ gridColumn: '1/-1' }}>
        <div className="ps-h"><div><h3><span className="ic"><Icon name="clock" size={14} /></span>Previous employment</h3></div><Btn small icon="plus" onClick={() => setEdit('Previous employment')}>Add</Btn></div>
        <div className="ps-b" style={{ paddingTop: 12 }}>
          {isFresher ? (
            <div className="info-b"><Icon name="info" size={15} /><div>Marked as a fresher — no previous employment history.</div></div>
          ) : employers.length === 0 ? (
            <div className="info-b"><Icon name="info" size={15} /><div>No previous employers recorded. Add them via <b>Request a change</b>.</div></div>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              {employers.map((r: any, i: number) => (
                <div key={i} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <b style={{ fontSize: 13 }}>{r.company || dash}</b>
                    <div className="muted xs">{[r.designation, r.industry].filter(Boolean).join(' · ')}</div>
                    {r.reason ? <div className="muted xs">Reason for leaving: {r.reason}</div> : null}
                  </div>
                  <div className="muted xs">
                    {[r.joinDate ? fmtD(r.joinDate) : '', r.resignDate ? fmtD(r.resignDate) : ''].filter(Boolean).join(' → ') || dash}
                    {r.relieving ? <div>Relieving letter: {r.relieving}</div> : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function OverseasTab({ me, overseasSec, setEdit }: any) {
  const holds = (overseasSec?.holdsPassport === 'Yes') || Boolean(me.passportNumber);
  return (
    <div className="ps">
      <div className="ps-h"><div><h3><span className="ic"><Icon name="globe" size={14} /></span>Overseas details</h3><p>Optional — passport, visa and work permit</p></div><Btn small icon="edit" onClick={() => setEdit('Overseas details')}>Edit</Btn></div>
      <div className="ps-b">
        {holds ? (
          <dl className="fv-grid" style={{ gridTemplateColumns: 'repeat(2,minmax(0,1fr))', margin: 0 }}>
            <FV f={['Passport number', overseasSec?.passportNumber || me.passportNumber || dash, null, { mono: true }]} />
            <FV f={['Valid until', fmtD(overseasSec?.passportValidUntil || me.passportExpiry)]} />
            <FV f={['Visa / work permit type', overseasSec?.visaType || dash]} />
            <FV f={['Work permit details', overseasSec?.workPermitDetails || dash, null, { span: true }]} />
          </dl>
        ) : (
          <div className="info-b"><Icon name="info" size={15} /><div>No overseas details on record. This section is optional.</div></div>
        )}
      </div>
    </div>
  );
}

function DocumentsTab({ documents }: { documents: any[] }) {
  // BUG_378 — real uploaded documents (no fake static cards)
  const CATS: [string, string][] = [['identification', 'Identity'], ['onboarding', 'Onboarding'], ['qualifications', 'Qualifications'], ['financial', 'Financial'], ['lifecycle', 'Lifecycle'], ['other', 'Other']];
  return (
    <div className="ps">
      <div className="ps-b" style={{ padding: 18 }}>
        {documents.length === 0 ? (
          <div className="info-b"><Icon name="upload" size={15} /><div>No documents uploaded yet. Upload them from the onboarding portal or ask HR for help.</div></div>
        ) : (
          CATS.map(([cat, label]) => {
            const rows = documents.filter((d) => (d.category || 'other') === cat);
            if (!rows.length) return null;
            return (
              <div key={cat} style={{ marginBottom: 16 }}>
                <div className="dcat">{label}</div>
                <div className="dcards">
                  {rows.map((d) => (
                    <div className="dcard" key={d.id}>
                      <div className="dcard-t">
                        <span className="dthumb pdf">DOC</span>
                        <div><b>{d.name}</b><span>Uploaded {fmtD(d.uploadedAt)}</span></div>
                      </div>
                      <div className="dcard-f">
                        <Badge tone={(d.status === 'active' || d.status === 'verified') ? 'green' : 'amber'}>{d.status === 'active' ? 'Submitted' : d.status}</Badge>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function PoliciesTab({ policies, me }: any) {
  // BUG_373 — policies & assignments HR assigned to the employee
  const rows: [string, string, string][] = [
    ['Leave policy', policies?.leave?.name || dash, policies?.leave ? 'Assigned by HR' : 'No policy assigned'],
    ['Attendance / shift policy', policies?.attendance?.name || dash, policies?.attendance ? 'Assigned by HR' : 'No policy assigned'],
    ['Salary structure', policies?.salaryStructure?.name || dash, policies?.salaryStructure ? 'Assigned by HR' : 'No structure assigned'],
    ['Shift', me.shift || dash, 'From the employee record'],
  ];
  return (
    <div className="ps">
      <div className="ps-h"><div><h3><span className="ic"><Icon name="file" size={14} /></span>Policies & assignments</h3><p>Assigned by HR — read-only</p></div></div>
      <div className="ps-b">
        <dl className="fv-grid" style={{ gridTemplateColumns: 'repeat(2,minmax(0,1fr))', margin: 0 }}>
          {rows.map(([l, v, sub]) => <FV key={l} f={[l, v, 'lock', { sub }]} />)}
        </dl>
      </div>
    </div>
  );
}

function AssetsTab() {
  return (
    <div className="pf-grid">
      <div className="ps">
        <div className="ps-h"><div><h3><span className="ic"><Icon name="laptop" size={14} /></span>Assigned to me</h3></div></div>
        <div className="ps-b" style={{ paddingTop: 12 }}>
          <div className="info-b"><Icon name="info" size={15} /><div>Asset details are managed by IT. Contact IT for any issues.</div></div>
        </div>
      </div>
    </div>
  );
}
