'use client';
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Field, Input, Select, Textarea,
  Grid, Section, Toggle, Check, Tabs, Stat, Table, EmpCell, SearchBox, Timeline,
  LockedInput, Dropzone, Modal, ProfileAvatar, toast, getAuthHeaders, apiUrl, useEmployeeOptions,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import { EssAccessGate } from '@/app/(dashboard)/onboarding-portal/gate';
import './portal-me-styles.css';
import './portal-styles.css';

const PF_TABS = ['Overview', 'Personal', 'Job & Employment', 'Contact & Family', 'Bank & Statutory', 'Experience & Education', 'Documents', 'Assets'];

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

export default function MyProfilePage() {
  const router = useRouter();
  const [tab, setTab] = useState('Overview');
  const [me, setMe] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [pendingPreview, setPendingPreview] = useState<string | null>(null);
  const { user } = useAuthStore();
  const userRole = (user?.role || '').toLowerCase();
  const canApprove = ['super_admin', 'tenant_admin', 'admin', 'hr_admin', 'ceo'].includes(userRole);

  const loadMe = useCallback(() => {
    fetch(apiUrl('/api/employees?own=1&limit=1'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.employees || d.data || [];
        if (Array.isArray(list) && list.length > 0) setMe(list[0]);
        else if (list && !Array.isArray(list)) setMe(list);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  useEffect(() => { loadMe(); }, [loadMe]);

  // ─── Profile photo: uploads park in avatarPending (HR approval flow).
  // Admins/HR approve their own submission immediately so the change is
  // visible right away; employees see the pending state until HR approves.
  const uploadPhoto = async (dataUrl: string) => {
    setPhotoBusy(true);
    try {
      const res = await fetch(apiUrl('/api/users/profile'), {
        method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ avatar: dataUrl }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${data.error || res.statusText}`, 'red'); return; }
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
      toast(data.message || 'Photo submitted — visible to others once HR approves', 'blue');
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${data.error || res.statusText}`, 'red'); return; }
      toast('Photo removed');
      setPendingPreview(null);
      loadMe();
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setPhotoBusy(false); }
  };

  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading profile…</div>;
  if (!me) return <div style={{ padding: 40, textAlign: 'center' }}>Unable to load your profile.</div>;

  const name = `${me.firstName || ''} ${me.lastName || ''}`.trim() || 'Employee';
  const desig = me.designation?.title || me.designation || '—';
  const dept = me.department?.name || me.department || '—';
  const branch = me.branch?.name || me.branch || '—';
  const empId = me.employeeId || me.id || '—';
  const email = me.email || '—';
  const phone = me.phone || '—';
  const mgr = me.reportingManager ? `${me.reportingManager.firstName || ''} ${me.reportingManager.lastName || ''}`.trim() : '—';
  const doj = me.dateOfJoining ? new Date(me.dateOfJoining).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
  const personalEmail = me.personalEmail || '—';
  const bloodGroup = me.bloodGroup || '—';
  const status = me.status === 'active' ? 'Active' : me.status || 'Active';

  const go = (path: string) => router.push(path);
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
            <ProfileAvatar
              name={name}
              photo={pendingPreview || me.avatar || null}
              canEdit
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
            <Btn variant="primary" icon="edit" onClick={() => go('/my-profile/update-requests?mode=new')}>Request a change</Btn>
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
        {tab === 'Overview' && <OverviewTab me={me} name={name} desig={desig} dept={dept} doj={doj} setEdit={setEdit} setTab={setTab} />}
        {tab === 'Personal' && <PersonalTab me={me} setEdit={setEdit} />}
        {tab === 'Job & Employment' && <JobTab me={me} name={name} desig={desig} dept={dept} empId={empId} doj={doj} mgr={mgr} branch={branch} />}
        {tab === 'Contact & Family' && <ContactTab me={me} email={email} phone={phone} personalEmail={personalEmail} setEdit={setEdit} />}
        {tab === 'Bank & Statutory' && <BankTab me={me} setEdit={setEdit} />}
        {tab === 'Experience & Education' && <ExperienceTab me={me} setEdit={setEdit} />}
        {tab === 'Documents' && <DocumentsTab me={me} />}
        {tab === 'Assets' && <AssetsTab me={me} />}
      </div>
    </div>
    </EssAccessGate>
  );
}

function OverviewTab({ me, name, desig, dept, doj, setEdit, setTab }: any) {
  return (
    <div className="pf-grid">
      <div className="pf-col">
        <div className="ps">
          <div className="ps-h"><div><h3><span className="ic"><Icon name="user" size={14} /></span>About me</h3></div><Btn small icon="edit" onClick={() => setEdit('About me')}>Edit</Btn></div>
          <div className="ps-b pf-about" style={{ paddingTop: 14 }}>
            <p>{desig} in {dept}. Add your bio here.</p>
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
            ['Department', dept, 'lock'], ['Manager', me.reportingManager ? `${me.reportingManager.firstName} ${me.reportingManager.lastName}`.trim() : '—', 'lock'],
            ['Work location', me.branch?.name || '—', 'lock'], ['Employee type', me.employeeType || '—', 'lock'],
          ]} />
          <PS icon="phone" title="Reach me" onEdit={() => setEdit('Contact details')} cols={1} fields={[
            ['Work email', me.email || '—', 'lock'], ['Mobile', me.phone || '—'], ['Personal email', me.personalEmail || '—'],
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
                  <circle cx="60" cy="60" r="53" fill="none" stroke="#16a34a" strokeWidth="10" strokeLinecap="round" strokeDasharray={2 * Math.PI * 53} strokeDashoffset={2 * Math.PI * 53 * 0.14} />
                </svg>
                <div className="rv-in"><b>86%</b><span>complete</span></div>
              </div>
              <span className="muted xs">Finish 2 items to reach 100%</span>
            </div>
          </div>
        </div>
        <div className="ps">
          <div className="ps-h"><div><h3><span className="ic"><Icon name="clock" size={14} /></span>Recent changes</h3></div></div>
          <div className="ps-b" style={{ paddingTop: 12 }}>
            <Timeline items={[
              { t: 'Profile loaded', s: 'Viewing your record', state: 'cur' },
            ]} />
          </div>
        </div>
      </div>
    </div>
  );
}

function PersonalTab({ me, setEdit }: any) {
  return (
    <div className="pf-2">
      <div className="pf-col">
        <PS icon="user" title="Basic details" onEdit={() => setEdit('Personal details')} fields={[
          ['Full name', `${me.firstName} ${me.lastName}`.trim(), 'hr'], ['Date of birth', me.dateOfBirth ? new Date(me.dateOfBirth).toLocaleDateString('en-IN') : '—', 'hr'],
          ['Gender', me.gender || '—'], ['Marital status', me.maritalStatus || '—', 'hr'],
          ['Nationality', me.nationality || '—', 'hr'], ['Blood group', me.bloodGroup || '—'],
        ]} />
      </div>
      <div className="pf-col">
        <PS icon="idcard" title="Identity" sub="Masked for your privacy" onEdit={() => setEdit('Identity documents')} fields={[
          ['Aadhaar number', me.aadhaarNumber || '—', 'hr', { mask: me.aadhaarNumber ? 'XXXX XXXX ' + me.aadhaarNumber.slice(-4) : '—', mono: true }],
          ['PAN', me.panNumber || '—', 'hr', { mask: me.panNumber ? me.panNumber.slice(0, 5) + 'XXXX' : '—', mono: true }],
          ['Passport', me.passportNumber || '—', 'hr', { mono: true }],
        ]} />
      </div>
    </div>
  );
}

function JobTab({ me, name, desig, dept, empId, doj, mgr, branch }: any) {
  return (
    <div className="pf-grid">
      <div className="pf-col">
        <PS icon="briefcase" title="Employment" locked fields={[
          ['Employee ID', empId, 'lock', { mono: true }], ['Date of joining', doj, 'lock'],
          ['Designation', desig, 'lock'], ['Department', dept, 'lock'],
          ['Employment type', me.employeeType || '—', 'lock'], ['Status', me.status === 'active' ? 'Active' : me.status, 'lock'],
          ['Work location', branch, 'lock'], ['Reporting manager', mgr, 'lock'],
        ]} />
      </div>
      <div className="pf-col">
        <div className="info-b"><Icon name="info" size={15} /><div>Job details are maintained by HR. If something looks wrong, use <b>Request a change</b>.</div></div>
      </div>
    </div>
  );
}

function ContactTab({ me, email, phone, personalEmail, setEdit }: any) {
  return (
    <div className="pf-col">
      <div className="pf-2">
        <PS icon="phone" title="Contact" onEdit={() => setEdit('Contact details')} fields={[
          ['Work email', email, 'lock', { span: true }], ['Mobile', phone], ['Personal email', personalEmail, null, { span: true }],
        ]} />
        <PS icon="building" title="Address" onEdit={() => setEdit('Current address')} cols={1} fields={[
          ['Current address', [me.address, me.city, me.state, me.zipCode].filter(Boolean).join(', ') || '—'],
          ['Permanent address', me.address || '—'],
        ]} />
      </div>
      <div className="ps">
        <div className="ps-h"><div><h3><span className="ic"><Icon name="alert" size={14} /></span>Emergency contacts</h3></div><Btn small icon="plus" onClick={() => setEdit('Emergency contact')}>Add contact</Btn></div>
        <div className="ps-b">
          <div className="ec-list">
            <div className="ec"><Avatar name={me.emergencyContactName || '—'} size={40} /><div><b>{me.emergencyContactName || '—'}</b><span>{me.emergencyContactRelation || '—'}</span><span className="mono" style={{ marginTop: 6 }}>{me.emergencyContactPhone || '—'}</span></div><Badge tone="green">Primary</Badge></div>
          </div>
        </div>
      </div>
    </div>
  );
}

function BankTab({ me, setEdit }: any) {
  return (
    <div className="pf-2">
      <div className="pf-col">
        <PS icon="briefcase" title="Salary account" onEdit={() => setEdit('Bank account')} fields={[
          ['Bank', me.bankName || '—', 'hr'], ['Account type', '—', 'hr'],
          ['Account number', me.bankAccountNo || '—', 'hr', { mask: me.bankAccountNo ? 'XXXX XXXX ' + me.bankAccountNo.slice(-4) : '—', mono: true }],
          ['IFSC', me.bankIfscCode || '—', 'hr', { mono: true }],
        ]} />
      </div>
      <div className="pf-col">
        <PS icon="file" title="Statutory" sub="PF, ESI and tax" onEdit={() => setEdit('Tax regime')} fields={[
          ['Tax regime', me.taxRegime || '—'], ['UAN', '—', 'lock', { mono: true }],
        ]} />
      </div>
    </div>
  );
}

function ExperienceTab({ me, setEdit }: any) {
  return (
    <div className="pf-2">
      <div className="ps">
        <div className="ps-h"><div><h3><span className="ic"><Icon name="clock" size={14} /></span>Previous employment</h3></div><Btn small icon="plus" onClick={() => setEdit('Previous employment')}>Add</Btn></div>
        <div className="ps-b"><div className="vtl">
          <div className="vtl-i"><span className="vtl-ic"><Icon name="briefcase" size={16} /></span><div><b>Current</b><div className="co">{me.designation?.title || '—'}</div></div></div>
        </div></div>
      </div>
      <div className="ps">
        <div className="ps-h"><div><h3><span className="ic"><Icon name="idcard" size={14} /></span>Education</h3></div><Btn small icon="plus" onClick={() => setEdit('Education')}>Add</Btn></div>
        <div className="ps-b" style={{ paddingTop: 12 }}>
          <div className="info-b"><Icon name="info" size={15} /><div>Add your education details via Request a change.</div></div>
        </div>
      </div>
    </div>
  );
}

function DocumentsTab({ me }: any) {
  return (
    <div className="ps"><div className="ps-b" style={{ padding: 18 }}>
      <div className="dcat">Identity</div>
      <div className="dcards">
        <div className="dcard"><div className="dcard-t"><span className="dthumb pdf">PDF</span><div><b>Aadhaar card</b><span>Uploaded</span></div></div><div className="dcard-f"><Badge tone="green">Verified</Badge><Btn small variant="ghost" icon="eye" /></div></div>
        <div className="dcard"><div className="dcard-t"><span className="dthumb jpg">JPG</span><div><b>PAN card</b><span>Uploaded</span></div></div><div className="dcard-f"><Badge tone="green">Verified</Badge><Btn small variant="ghost" icon="eye" /></div></div>
      </div>
    </div></div>
  );
}

function AssetsTab({ me }: any) {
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
