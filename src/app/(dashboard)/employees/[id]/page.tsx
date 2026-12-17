'use client';
import { useState, useEffect, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Field, Input, Select, Textarea,
  Grid, Section, Tabs, LockedInput, toast, getAuthHeaders, apiUrl,
  useCompanyOptions, useEmployeeOptions, useRoles,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import '../emp-styles.css';

const PF_TABS = ['Overview', 'Personal', 'Job & Employment', 'Contact & Family', 'Bank & Statutory', 'Experience & Education', 'Documents', 'Assets'];

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

// Field-Value display component (from zip 9 FV)
function FV({ label, value, kind, span, mask, mono, sub }: any) {
  const [show, setShow] = useState(false);
  const masked = mask;
  return (
    <div className={`fv ${span ? 'span2' : ''}`}>
      <dt>{label}
        {kind === 'lock' && <span className="lk" title="Managed by HR"><Icon name="lock" size={11} /></span>}
        {kind === 'hr' && <span className="sh" title="Changes need HR approval"><Icon name="shield" size={11} /></span>}
      </dt>
      <dd className={mono ? 'mono' : ''}>
        {masked && !show ? mask : (value || '—')}
        {masked && <span className="eye" onClick={() => setShow(!show)}><Icon name="eye" size={14} /></span>}
        {sub && <span className="sub">{sub}</span>}
      </dd>
    </div>
  );
}

// Profile Section component (from zip 9 PS)
function PS({ icon, title, sub, onEdit, locked, cols = 2, children, fields }: any) {
  return (
    <div className="ps">
      <div className="ps-h">
        <div><h3><span className="ic"><Icon name={icon} size={14} /></span>{title}</h3>{sub && <p>{sub}</p>}</div>
        {locked ? <span className="hrchip"><Icon name="lock" size={11} />Managed by HR</span>
          : onEdit && <Btn small icon="edit" onClick={onEdit}>Edit</Btn>}
      </div>
      <div className="ps-b">
        {fields && <dl className="fv-grid" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, margin: 0 }}>
          {fields.map((f: any, i: number) => <FV key={i} label={f[0]} value={f[1]} kind={f[2]} span={f[3]?.span} mask={f[3]?.mask} mono={f[3]?.mono} sub={f[3]?.sub} />)}
        </dl>}
        {children}
      </div>
    </div>
  );
}

export default function EmployeeDetailPage() {
  const params = useParams();
  const router = useRouter();
  const { user } = useAuthStore();
  const userRole = (user?.role || '').toLowerCase();
  const canEdit = ['super_admin', 'tenant_admin', 'admin', 'hr_admin', 'ceo'].includes(userRole);

  const [emp, setEmp] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('Overview');
  const [editing, setEditing] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<Record<string, any>>({});
  const [saving, setSaving] = useState(false);

  const { departments, branches, designations } = useCompanyOptions();
  const { managers } = useEmployeeOptions();
  const { roles } = useRoles();

  const empId = params?.id as string;

  const fetchEmp = useCallback(async () => {
    if (!empId) return;
    setLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/${empId}`), { headers: getAuthHeaders() });
      const json = await res.json().catch(() => ({}));
      const e = json.employee || json;
      if (e && e.id) setEmp(e);
    } catch { /* leave empty */ }
    finally { setLoading(false); }
  }, [empId]);

  useEffect(() => { fetchEmp(); }, [fetchEmp]);

  // Start inline edit for a section
  const startEdit = (section: string) => {
    if (!emp) return;
    setEditing(section);
    setEditForm({ ...emp });
  };
  const cancelEdit = () => { setEditing(null); setEditForm({}); };
  const saveEdit = async () => {
    if (!emp || !editing) return;
    setSaving(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/${emp.id}`), {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify(editForm),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${data.error || res.statusText}`, 'red'); return; }
      toast('Employee updated successfully');
      setEditing(null);
      setEditForm({});
      fetchEmp(); // refresh
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setSaving(false); }
  };

  // Route employee self-service edit to update-requests
  const handleEdit = (section: string) => {
    if (canEdit) { startEdit(section); }
    else { router.push(`/my-profile/update-requests?mode=new`); }
  };

  const set = (k: string, v: any) => setEditForm(prev => ({ ...prev, [k]: v }));

  if (loading) {
    return (
      <div className="content-in" style={{ padding: '40px 0' }}>
        <div className="center muted" style={{ textAlign: 'center', padding: 60 }}>
          <div style={{ width: 36, height: 36, border: '3px solid #eef2f0', borderTopColor: '#16a34a', borderRadius: '50%', animation: 'spin 1s linear infinite', margin: '0 auto 12px' }} />
          Loading employee details…
        </div>
      </div>
    );
  }

  if (!emp) {
    return (
      <div className="content-in">
        <PageHeader icon="user" title="Employee Not Found" sub="The employee record could not be loaded." />
        <Card><div className="empty-st">Please go back to the employee list and try again.</div></Card>
      </div>
    );
  }

  const fullName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || 'Employee';
  const initials = fullName.split(' ').map(s => s[0]).slice(0, 2).join('').toUpperCase();
  const dept = emp.department?.name || emp.department || '—';
  const desig = emp.designation?.title || emp.designation || '—';
  const branch = emp.branch?.name || emp.branch || '—';
  const mgr = emp.reportingManager ? `${emp.reportingManager.firstName || ''} ${emp.reportingManager.lastName || ''}`.trim() : '—';
  const empStatus = emp.status === 'active' ? 'Active' : emp.status || 'Active';
  const role = emp.user?.role || 'employee';

  // Editable field helper — when editing, show input; otherwise show value
  const ef = (label: string, key: string, opts?: any) => {
    const isEditing = editing !== null;
    const value = isEditing ? (editForm[key] ?? emp[key] ?? '') : (emp[key] ?? '—');
    if (isEditing && opts?.options) {
      return [label, '', undefined, { ...(opts || {}), input: <Select options={opts.options} defaultValue={value} onChange={(e: any) => set(key, e.target.value)} /> }];
    }
    if (isEditing) {
      return [label, '', undefined, { ...(opts || {}), input: <Input value={value} onChange={(e: any) => set(key, e.target.value)} type={opts?.type || 'text'} /> }];
    }
    return [label, value, opts?.locked ? 'lock' : (opts?.hr ? 'hr' : undefined), opts];
  };

  // Render a field — if editing, show the input; otherwise show the value
  const renderField = (label: string, key: string, opts?: any) => {
    const isEditing = editing !== null;
    const value = isEditing ? (editForm[key] ?? emp[key] ?? '') : (emp[key] ?? '—');
    if (isEditing) {
      return (
        <FV key={key} label={label} kind={opts?.locked ? 'lock' : undefined} span={opts?.span} mono={opts?.mono}>
          {opts?.options
            ? <Select options={opts.options} defaultValue={value} onChange={(e: any) => set(key, e.target.value)} />
            : <Input value={value} onChange={(e: any) => set(key, e.target.value)} type={opts?.type || 'text'} />
          }
        </FV>
      );
    }
    return <FV key={key} label={label} value={opts?.mask ? opts.mask : value} kind={opts?.locked ? 'lock' : (opts?.hr ? 'hr' : undefined)} span={opts?.span} mono={opts?.mono} mask={opts?.mask} sub={opts?.sub} />;
  };

  return (
    <div className="content-in">
      {/* Profile header — matches zip 9 MyProfile */}
      <div className="pf-head">
        <div className="pf-cover"><span className="chg" onClick={() => toast('Cover updated')}><Icon name="camera" size={12} />Change cover</span></div>
        <div className="pf-body">
          <div className="pf-av">{initials}<span className="cam" onClick={() => toast('Upload a new photo')}><Icon name="camera" size={14} /></span></div>
          <div className="pf-id">
            <h1>{fullName}<Badge tone="green">{empStatus}</Badge></h1>
            <p>{desig} · {dept}</p>
            <div className="pf-meta">
              <span className="mono" style={{ fontSize: 12 }}><Icon name="idcard" size={13} />{emp.employeeId || emp.id}</span>
              <span><Icon name="building" size={13} />{branch}</span>
              <span><Icon name="user" size={13} />Reports to <b>&nbsp;{mgr}</b></span>
              <span><Icon name="mail" size={13} />{emp.email || '—'}</span>
              <span><Icon name="phone" size={13} />{emp.phone || '—'}</span>
              <span><Icon name="shield" size={13} />Role: <b>&nbsp;{role}</b></span>
            </div>
          </div>
          <div className="pf-act">
            <Btn icon="download" onClick={() => toast('Profile exported as PDF')}>Download</Btn>
            <Btn icon="list" onClick={() => router.push(`/employees/edit-log?employeeId=${emp.id}`)}>Edit Log</Btn>
            {canEdit ? (
              <Btn variant="primary" icon="edit" onClick={() => editing ? saveEdit() : handleEdit('all')}>
                {editing ? (saving ? 'Saving…' : 'Save Changes') : 'Edit Employee'}
              </Btn>
            ) : (
              <Btn variant="primary" icon="edit" onClick={() => router.push('/my-profile/update-requests?mode=new')}>Request a change</Btn>
            )}
            {editing && <Btn onClick={cancelEdit}>Cancel</Btn>}
          </div>
        </div>
        <div className="pf-tabs">
          {PF_TABS.map(t => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>
          ))}
        </div>
      </div>

      {tab !== 'Overview' && (
        <div className="pf-legend">
          <span><span className="lk"><Icon name="lock" size={12} /></span>Managed by HR</span>
          <span><span className="sh"><Icon name="shield" size={12} /></span>Change needs HR approval</span>
          <span><span className="ok"><Icon name="edit" size={12} /></span>Edit opens inline editor</span>
        </div>
      )}

      {/* ─── Overview tab ─── */}
      {tab === 'Overview' && (
        <div className="pf-ov">
          <Card title="About" sub="Employee summary">
            <div className="kv c2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 24px' }}>
              <div><dt>Employee ID</dt><dd className="mono">{emp.employeeId || '—'}</dd></div>
              <div><dt>Status</dt><dd><Badge tone="green">{empStatus}</Badge></dd></div>
              <div><dt>Department</dt><dd>{dept}</dd></div>
              <div><dt>Designation</dt><dd>{desig}</dd></div>
              <div><dt>Branch</dt><dd>{branch}</dd></div>
              <div><dt>Reporting Manager</dt><dd>{mgr}</dd></div>
              <div><dt>Date of Joining</dt><dd>{fmtDate(emp.dateOfJoining)}</dd></div>
              <div><dt>Login Role</dt><dd><Badge tone="blue">{role}</Badge></dd></div>
              <div><dt>Email</dt><dd>{emp.email || '—'}</dd></div>
              <div><dt>Phone</dt><dd>{emp.phone || '—'}</dd></div>
              <div><dt>Blood Group</dt><dd>{emp.bloodGroup || '—'}</dd></div>
              <div><dt>Date of Birth</dt><dd>{fmtDate(emp.dateOfBirth)}</dd></div>
            </div>
          </Card>
        </div>
      )}

      {/* ─── Personal tab ─── */}
      {tab === 'Personal' && (
        <>
          <PS icon="user" title="Personal Details" cols={2}
            onEdit={() => handleEdit('personal')} locked={!canEdit}
            fields={[
              ['First Name', emp.firstName || '—', canEdit ? undefined : 'lock'],
              ['Last Name', emp.lastName || '—', canEdit ? undefined : 'lock'],
              ['Middle Name', emp.middleName || '—'],
              ['Date of Birth', fmtDate(emp.dateOfBirth), canEdit ? 'hr' : 'lock'],
              ['Gender', emp.gender || '—'],
              ['Marital Status', emp.maritalStatus || '—', 'hr'],
              ['Nationality', emp.nationality || '—', 'hr'],
              ['Blood Group', emp.bloodGroup || '—'],
              ['Father\'s Name', emp.fatherName || '—'],
              ['Mother\'s Name', emp.motherName || '—'],
              ['Spouse Name', emp.spouseName || '—'],
              ['Physically Challenged', emp.physicallyChallenged || 'No'],
            ].map((f: any, i: number) => ({ label: f[0], value: f[1], kind: f[2] })) as any}
          />
          {editing === 'personal' && (
            <Card title="Edit Personal Details" sub="Changes save directly to the employee record">
              <Grid cols={2}>
                <Field label="First Name"><Input value={editForm.firstName || ''} onChange={(e: any) => set('firstName', e.target.value)} /></Field>
                <Field label="Last Name"><Input value={editForm.lastName || ''} onChange={(e: any) => set('lastName', e.target.value)} /></Field>
                <Field label="Date of Birth"><Input type="date" value={editForm.dateOfBirth ? editForm.dateOfBirth.split('T')[0] : ''} onChange={(e: any) => set('dateOfBirth', e.target.value)} /></Field>
                <Field label="Gender"><Select options={['Female', 'Male', 'Non-binary', 'Prefer not to say']} defaultValue={editForm.gender} onChange={(e: any) => set('gender', e.target.value)} /></Field>
                <Field label="Marital Status"><Select options={['Single', 'Married', 'Divorced', 'Widowed']} defaultValue={editForm.maritalStatus} onChange={(e: any) => set('maritalStatus', e.target.value)} /></Field>
                <Field label="Blood Group"><Select options={['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-']} defaultValue={editForm.bloodGroup} onChange={(e: any) => set('bloodGroup', e.target.value)} /></Field>
              </Grid>
              <div className="ffoot">
                <span className="muted xs">Direct edit by {canEdit ? 'admin/HR' : 'self-service'}</span>
                <div className="row g8"><Btn onClick={cancelEdit}>Cancel</Btn><Btn variant="primary" icon="check" disabled={saving} onClick={saveEdit}>{saving ? 'Saving…' : 'Save'}</Btn></div>
              </div>
            </Card>
          )}
        </>
      )}

      {/* ─── Job & Employment tab ─── */}
      {tab === 'Job & Employment' && (
        <>
          <PS icon="briefcase" title="Employment Details" cols={2}
            onEdit={() => handleEdit('job')} locked={!canEdit}
            fields={[
              ['Employee ID', emp.employeeId || '—', 'lock'],
              ['Date of Joining', fmtDate(emp.dateOfJoining), 'lock'],
              // FIX: read the schema field employeeType (not employmentType) and
              // humanize the stored snake_case value (e.g. 'full_time' → 'Full-time')
              ['Employment Type', emp.employeeType ? String(emp.employeeType).replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()) : '—', 'hr'],
              ['Employment Status', emp.employeeStatus || emp.status || 'active', 'hr'],
              ['Department', dept, 'hr'],
              ['Sub Department', emp.subDept || '—', 'hr'],
              ['Designation', desig, 'hr'],
              ['Branch / Location', branch, 'hr'],
              ['Plant', emp.plant || '—', 'hr'],
              ['Posting At', emp.posting || '—', 'hr'],
              ['Reporting Manager', mgr, 'hr'],
              ['Grade / Level', emp.grade || emp.level || '—'],
              ['Skill Level', emp.skill || '—'],
              ['Cost Centre', emp.costCenter || '—'],
              ['Shift', emp.shift || '—'],
              ['Notice Period (days)', emp.noticePeriodDays || '30'],
              ['Login Role', role, 'hr'],
              ['Is Management', emp.isManagement ? 'Yes' : 'No'],
            ].map((f: any) => ({ label: f[0], value: f[1], kind: f[2] })) as any}
          />
          {editing === 'job' && (
            <Card title="Edit Employment Details">
              <Grid cols={2}>
                <Field label="Department"><Select options={departments} defaultValue={dept} onChange={(e: any) => set('department', e.target.value)} /></Field>
                <Field label="Designation"><Select options={designations} defaultValue={desig} onChange={(e: any) => set('designation', e.target.value)} /></Field>
                <Field label="Branch / Location"><Select options={branches} defaultValue={branch} onChange={(e: any) => set('branch', e.target.value)} /></Field>
                <Field label="Reporting Manager"><Select options={managers} defaultValue={mgr} onChange={(e: any) => set('reportingManager', e.target.value)} /></Field>
                <Field label="Login Role">
                  <div className="sel">
                    <select className="inp" value={editForm.role || role} onChange={(e: any) => set('role', e.target.value)}>
                      {roles.map((r: any) => <option key={r.key} value={r.key}>{r.label}</option>)}
                    </select>
                    <Icon name="down" size={14} />
                  </div>
                </Field>
                <Field label="Employment Status"><Select options={['active', 'probation', 'notice_period', 'inactive']} defaultValue={editForm.status || emp.status} onChange={(e: any) => set('status', e.target.value)} /></Field>
                <Field label="Date of Joining"><Input type="date" value={editForm.dateOfJoining ? editForm.dateOfJoining.split('T')[0] : ''} onChange={(e: any) => set('dateOfJoining', e.target.value)} /></Field>
                <Field label="Notice Period (days)"><Input type="number" value={editForm.noticePeriodDays || 30} onChange={(e: any) => set('noticePeriodDays', e.target.value)} /></Field>
              </Grid>
              <div className="ffoot">
                <span className="muted xs">Changes to department, designation, branch, role and reporting manager trigger notifications</span>
                <div className="row g8"><Btn onClick={cancelEdit}>Cancel</Btn><Btn variant="primary" icon="check" disabled={saving} onClick={saveEdit}>{saving ? 'Saving…' : 'Save'}</Btn></div>
              </div>
            </Card>
          )}
        </>
      )}

      {/* ─── Contact & Family tab ─── */}
      {tab === 'Contact & Family' && (
        <PS icon="phone" title="Contact & Address" cols={2}
          onEdit={() => handleEdit('contact')} locked={!canEdit}
          fields={[
            ['Official Email', emp.email || '—', 'lock'],
            ['Personal Email', emp.personalEmail || '—'],
            ['Mobile Number', emp.phone || '—'],
            ['Alternate Mobile', emp.alternatePhone || '—'],
            ['Current Address', emp.address || '—'],
            ['City', emp.city || '—'],
            ['State', emp.state || '—'],
            ['PIN Code', emp.zipCode || '—'],
            ['Country', emp.country || 'India'],
            ['Emergency Contact Name', emp.emergencyContactName || '—'],
            ['Emergency Contact Phone', emp.emergencyContactPhone || '—'],
            ['Emergency Contact Relation', emp.emergencyContactRelation || '—'],
          ].map((f: any) => ({ label: f[0], value: f[1], kind: f[2] })) as any}
        />
      )}

      {/* ─── Bank & Statutory tab ─── */}
      {tab === 'Bank & Statutory' && (
        <>
          <PS icon="briefcase" title="Bank Account" cols={2}
            onEdit={() => handleEdit('bank')} locked={!canEdit}
            fields={[
              ['Account Holder Name', emp.bankAccountHolderName || emp.firstName || '—', 'hr'],
              ['Bank Name', emp.bankName || '—', 'hr'],
              ['Account Number', emp.bankAccountNo || '—', 'hr', { mask: emp.bankAccountNo ? 'XXXX XXXX ' + String(emp.bankAccountNo).slice(-4) : undefined }],
              ['IFSC Code', emp.bankIfscCode || '—', 'hr'],
              ['Account Type', emp.bankAccountType || '—'],
              ['UPI ID', emp.upiId || '—'],
            ].map((f: any) => ({ label: f[0], value: f[1], kind: f[2], mask: f[3]?.mask })) as any}
          />
          <PS icon="file" title="Identity & Statutory" cols={2}
            onEdit={() => handleEdit('statutory')} locked={!canEdit}
            fields={[
              ['PAN Number', emp.panNumber || '—', 'hr'],
              ['Aadhaar Number', emp.aadhaarNumber || '—', 'hr', { mask: emp.aadhaarNumber ? 'XXXX XXXX ' + String(emp.aadhaarNumber).slice(-4) : undefined }],
              ['UAN (PF)', emp.uan || '—'],
              ['ESI Number', emp.esiNumber || '—'],
              ['Tax Regime', emp.taxRegime || 'New Regime'],
              ['PF Nominee', emp.pfNominee || '—'],
            ].map((f: any) => ({ label: f[0], value: f[1], kind: f[2], mask: f[3]?.mask })) as any}
          />
          {editing === 'bank' && (
            <Card title="Edit Bank Details">
              <Grid cols={2}>
                <Field label="Account Holder Name"><Input value={editForm.bankAccountHolderName || ''} onChange={(e: any) => set('bankAccountHolderName', e.target.value)} /></Field>
                <Field label="Bank Name"><Select options={['HDFC Bank', 'ICICI Bank', 'State Bank of India', 'Axis Bank', 'Kotak Mahindra']} defaultValue={editForm.bankName} onChange={(e: any) => set('bankName', e.target.value)} /></Field>
                <Field label="Account Number"><Input value={editForm.bankAccountNo || ''} onChange={(e: any) => set('bankAccountNo', e.target.value)} /></Field>
                <Field label="IFSC Code"><Input value={editForm.bankIfscCode || ''} onChange={(e: any) => set('bankIfscCode', e.target.value.toUpperCase())} /></Field>
                <Field label="Account Type"><Select options={['Savings', 'Current', 'Salary']} defaultValue={editForm.bankAccountType} onChange={(e: any) => set('bankAccountType', e.target.value)} /></Field>
              </Grid>
              <div className="ffoot"><span className="muted xs">Bank changes require HR approval</span><div className="row g8"><Btn onClick={cancelEdit}>Cancel</Btn><Btn variant="primary" icon="check" disabled={saving} onClick={saveEdit}>{saving ? 'Saving…' : 'Save'}</Btn></div></div>
            </Card>
          )}
        </>
      )}

      {/* ─── Experience & Education tab ─── */}
      {tab === 'Experience & Education' && (
        <PS icon="clock" title="Experience & Education" cols={2}
          onEdit={() => handleEdit('experience')} locked={!canEdit}
          fields={[
            ['Previous Company', emp.previousCompany || '—'],
            ['Previous Designation', emp.previousDesignation || '—'],
            ['Previous Employment Period', emp.previousEmploymentPeriod || '—'],
            ['Total Experience (yrs)', emp.totalExperience || '—'],
            ['Highest Qualification', emp.highestQualification || '—'],
            ['Specialization', emp.specialization || '—'],
            ['Institute / University', emp.institute || '—'],
            ['Year of Passing', emp.yearOfPassing || '—'],
            ['Score (% / CGPA)', emp.score || '—'],
            ['Skills', emp.skills || emp.interests || '—'],
          ].map((f: any) => ({ label: f[0], value: f[1] })) as any}
        />
      )}

      {/* ─── Documents tab ─── */}
      {tab === 'Documents' && (
        <Card title="Documents" sub="Uploaded documents for this employee">
          <div className="empty-st">
            <Icon name="file" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>Document management will appear here.</div>
            <div className="muted xs">Upload, view and manage employee documents.</div>
          </div>
        </Card>
      )}

      {/* ─── Assets tab ─── */}
      {tab === 'Assets' && (
        <Card title="Assets" sub="Assets issued to this employee">
          <div className="empty-st">
            <Icon name="laptop" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No assets assigned yet.</div>
            <div className="muted xs">Issue laptops, access cards, and other assets from the Assets module.</div>
          </div>
        </Card>
      )}
    </div>
  );
}
