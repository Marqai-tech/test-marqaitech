// ============ My Profile — employee's own record ============
const PF_TABS = ['Overview', 'Personal', 'Job & Employment', 'Contact & Family', 'Bank & Statutory', 'Experience & Education', 'Documents', 'Assets'];

// field: [label, value, kind]  kind: undefined=self-edit, 'lock'=HR-owned, 'hr'=needs HR approval
function FV({ f, span }) {
  const [label, value, kind, extra] = f;
  const [show, setShow] = React.useState(false);
  const masked = extra && extra.mask;
  return (
    <div className={`fv ${span ? 'span2' : ''}`}>
      <dt>{label}
        {kind === 'lock' && <span className="lk" title="Managed by HR"><Icon name="lock" size={11} /></span>}
        {kind === 'hr' && <span className="sh" title="Changes need HR approval"><Icon name="shield" size={11} /></span>}
      </dt>
      <dd className={extra && extra.mono ? 'mono' : ''}>
        {masked && !show ? extra.mask : value}
        {masked && <span className="eye" onClick={() => setShow(!show)}><Icon name={show ? 'eye' : 'eye'} size={14} /></span>}
        {extra && extra.sub && <span className="sub">{extra.sub}</span>}
        {extra && extra.warn && <span className="warn-t">{extra.warn}</span>}
      </dd>
    </div>
  );
}
function PS({ icon, title, sub, onEdit, locked, cols = 2, fields, children }) {
  return (
    <div className="ps">
      <div className="ps-h">
        <div><h3><span className="ic"><Icon name={icon} size={14} /></span>{title}</h3>{sub && <p>{sub}</p>}</div>
        {locked ? <span className="hrchip"><Icon name="lock" size={11} />Managed by HR</span>
          : onEdit && <Btn small icon="edit" onClick={onEdit}>Edit</Btn>}
      </div>
      <div className="ps-b">
        {fields && <dl className="fv-grid" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, margin: 0 }}>
          {fields.map(f => <FV key={f[0]} f={f} span={f[3] && f[3].span} />)}
        </dl>}
        {children}
      </div>
    </div>
  );
}

const EDIT_TO_CAT = { 'Personal details': 'Personal Details', 'Identity documents': 'Identification', 'Health details': 'Health', 'Overseas details': 'Overseas',
  'Contact details': 'Personal Details', 'Current address': 'Address', 'Emergency contact': 'Emergency Contact', 'Bank account': 'Bank Details',
  'Tax regime': 'Statutory', 'Previous employment': 'Experience & Education', 'Education': 'Experience & Education' };
function MyProfile({ tab, setTab, go }) {
  const setEdit = (what) => { if (what === 'About me' || what === 'Family member') { toast('About me saved', 'blue'); return; } go('requests', 'new', EDIT_TO_CAT[what] || 'Personal Details'); };
  const Body = {
    'Overview': PfOverview, 'Personal': PfPersonal, 'Job & Employment': PfJob, 'Contact & Family': PfContact,
    'Bank & Statutory': PfBank, 'Experience & Education': PfExperience, 'Documents': PfDocs, 'Assets': PfAssets,
  }[tab] || PfOverview;
  return (<>
    <div className="pf-head">
      <div className="pf-cover"><span className="chg" onClick={() => toast('Cover updated')}><Icon name="camera" size={12} />Change cover</span></div>
      <div className="pf-body">
        <div className="pf-av">FK<span className="cam" onClick={() => toast('Upload a new photo')}><Icon name="camera" size={14} /></span></div>
        <div className="pf-id">
          <h1>{ME.name}<Badge tone="green">Active</Badge></h1>
          <p>{ME.desig} · {ME.dept} · Platform team</p>
          <div className="pf-meta">
            <span className="mono" style={{ fontSize: 12 }}><Icon name="idcard" size={13} />{ME.id}</span>
            <span><Icon name="building" size={13} />{ME.branch}</span>
            <span><Icon name="user" size={13} />Reports to <b>&nbsp;{ME.mgr}</b></span>
            <span><Icon name="mail" size={13} />{ME.email}</span>
            <span><Icon name="phone" size={13} />{ME.phone}</span>
          </div>
        </div>
        <div className="pf-act">
          <Btn icon="download" onClick={() => toast('Profile exported as PDF')}>Download</Btn>
          <Btn variant="primary" icon="edit" onClick={() => go('requests', 'new')}>Request a change</Btn>
        </div>
      </div>
      <div className="pf-tabs">{PF_TABS.map(t =>
        <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}
          {t === 'Bank & Statutory' && <em>1 pending</em>}{t === 'Documents' && <em>1 action</em>}</button>)}
      </div>
    </div>
    {tab !== 'Overview' && <div className="pf-legend">
      <span><span className="lk"><Icon name="lock" size={12} /></span>Managed by HR</span>
      <span><span className="sh"><Icon name="shield" size={12} /></span>Change needs HR approval</span>
      <span><span className="ok"><Icon name="edit" size={12} /></span>Edit opens an update request</span>
    </div>}
    <div className="pf-tab" key={tab} style={{ marginTop: tab === 'Overview' ? 18 : 0 }}><Body setEdit={setEdit} setTab={setTab} /></div>
  </>);
}

function EditModal({ what, onClose }) {
  const major = what && /Bank|Personal|Identity/.test(what);
  return (
    <Modal open={!!what} onClose={onClose} title={`Update ${what ? what.toLowerCase() : ''}`} sub={major ? 'Some fields here need HR approval before they change' : 'Changes are saved to your record instantly'} w={600}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" icon={major ? 'send' : 'check'} onClick={() => { onClose(); toast(major ? 'Sent to HR for approval' : 'Saved'); }}>{major ? 'Submit for approval' : 'Save changes'}</Btn></>}>
      {major && <div className="info-b a mb12"><Icon name="shield" size={15} /><div>Attach a supporting document. You'll see the request in <b>My Requests</b> and get notified when HR decides.</div></div>}
      <Grid cols={2}>
        <Field label="Field to change" req><Select options={['Marital status', 'Legal name (Aadhaar)', 'Personal email', 'Mobile number', 'Current address', 'Bank account']} defaultValue="Marital status" /></Field>
        <Field label="New value" req><Input placeholder="Enter the new value" /></Field>
        <Field label="Effective from"><Input type="date" defaultValue="2026-12-11" /></Field>
        <Field label="Reason"><Select options={['Correction', 'Life event', 'Relocation', 'Other']} /></Field>
        {major && <Field label="Supporting document" req span={2}><Dropzone label="Drop certificate or proof here" /></Field>}
        <Field label="Note to HR" span={2}><Textarea placeholder="Optional" /></Field>
      </Grid>
    </Modal>
  );
}

// ---- Overview ----
function PfOverview({ setEdit, setTab }) {
  const items = [['Basic & ID details', true], ['Address', true], ['Bank account', true], ['Statutory (PF/UAN)', true], ['Education & experience', true], ['Second emergency contact', false, 'Contact & Family'], ['Address proof re-upload', false, 'Documents']];
  return (
    <div className="pf-grid">
      <div className="pf-col">
        <div className="ps">
          <div className="ps-h"><div><h3><span className="ic"><Icon name="user" size={14} /></span>About me</h3></div><Btn small icon="edit" onClick={() => setEdit('About me')}>Edit</Btn></div>
          <div className="ps-b pf-about" style={{ paddingTop: 14 }}>
            <p>Backend-leaning full-stack developer on the Platform team. I look after our payments and notification services, and mentor two junior developers. Happy to help with Node, Postgres and system design questions.</p>
            <div className="pf-skills">{['Node.js', 'TypeScript', 'PostgreSQL', 'AWS', 'System design', 'Mentoring'].map(s => <span key={s}>{s}</span>)}</div>
          </div>
          <div className="pf-snap">
            <div><span>Joined</span><b>{ME.doj}</b></div>
            <div><span>Tenure</span><b>3 yrs 6 mos</b></div>
            <div><span>Level</span><b>{ME.level} · Senior</b></div>
            <div><span>Employment</span><b>Permanent</b></div>
          </div>
        </div>
        <div className="pf-2">
          <PS icon="briefcase" title="Work" locked cols={1} fields={[
            ['Department', ME.dept, 'lock'], ['Manager', ME.mgr, 'lock'], ['Work location', ME.branch + ' · Hybrid (3 days)', 'lock'], ['Shift', 'General · 9:30 AM – 6:30 PM', 'lock'],
          ]} />
          <PS icon="phone" title="Reach me" onEdit={() => setEdit('Contact details')} cols={1} fields={[
            ['Work email', ME.email, 'lock'], ['Mobile', ME.phone], ['Personal email', 'fatima.khan93@gmail.com'], ['Desk / extension', '3F-W12 · Ext. 4421'],
          ]} />
        </div>
      </div>
      <div className="pf-col">
        <div className="ps">
          <div className="ps-h"><div><h3><span className="ic"><Icon name="trend" size={14} /></span>Profile strength</h3></div></div>
          <div className="ps-b" style={{ paddingTop: 14 }}>
            <div className="str"><Ring value={86} max={100} size={120} label="86%" sub="complete" /><span className="muted xs">Finish 2 items to reach 100%</span></div>
            <div className="str-list">{items.map(([t, ok, go]) =>
              <div key={t} className={`str-i ${ok ? 'ok' : ''}`} onClick={() => go && setTab(go)}>
                <i>{ok && <Icon name="check" size={10} stroke={3} />}</i>{t}{!ok && <em>Fix →</em>}</div>)}
            </div>
          </div>
        </div>
        <div className="ps">
          <div className="ps-h"><div><h3><span className="ic"><Icon name="clock" size={14} /></span>Recent changes</h3></div></div>
          <div className="ps-b" style={{ paddingTop: 12 }}>
            <Timeline items={[
              { t: 'Bank account change submitted', s: '22 Nov · awaiting HR', state: 'cur' },
              { t: 'Mobile number updated', s: '12 Nov · by you', state: 'done' },
              { t: 'Current address updated', s: '02 Sep · approved', state: 'done' },
            ]} />
          </div>
        </div>
      </div>
    </div>
  );
}

// ---- Personal ----
function PfPersonal({ setEdit }) {
  return (
    <div className="pf-2">
      <div className="pf-col">
        <PS icon="user" title="Basic details" onEdit={() => setEdit('Personal details')} fields={[
          ['Full name', 'Fatima Khan', 'hr'], ['Preferred name', 'Fatima'],
          ['Date of birth', '18 Aug 1993', 'hr'], ['Gender', 'Female'],
          ['Marital status', 'Married', 'hr'], ['Nationality', 'Indian', 'hr'],
          ["Father's name", 'Abdul Khan'], ['Spouse name', 'Imran Khan'],
        ]} />
        <PS icon="shield" title="Health" onEdit={() => setEdit('Health details')} fields={[
          ['Blood group', 'B+'], ['Physically challenged', 'No'], ['Allergies', 'None declared', null, { span: true }],
        ]} />
      </div>
      <div className="pf-col">
        <PS icon="idcard" title="Identity" sub="Masked for your privacy — tap the eye to reveal" onEdit={() => setEdit('Identity documents')} fields={[
          ['Aadhaar number', '4521 8830 6612', 'hr', { mask: 'XXXX XXXX 6612', mono: true }],
          ['Name on Aadhaar', 'FATIMA KHAN', 'hr'],
          ['PAN', 'BXKPK4421F', 'hr', { mask: 'BXKPKXXXXF', mono: true }],
          ['Name on PAN', 'FATIMA KHAN', 'hr'],
          ['Passport', 'Z4410982', 'hr', { mono: true, sub: 'exp. Mar 2031' }],
          ['Driving licence', 'TS09 2015 0044821', null, { mono: true }],
        ]} />
        <PS icon="link" title="Overseas" onEdit={() => setEdit('Overseas details')} fields={[
          ['Visa', 'None on record'], ['Work permit', 'None on record'],
        ]} />
      </div>
    </div>
  );
}

// ---- Job ----
function PfJob() {
  return (
    <div className="pf-grid">
      <div className="pf-col">
        <PS icon="briefcase" title="Employment" locked fields={[
          ['Employee ID', ME.id, 'lock', { mono: true }], ['Date of joining', ME.doj, 'lock'],
          ['Designation', ME.desig, 'lock'], ['Level / Grade', 'L3 · Senior', 'lock'],
          ['Department', ME.dept, 'lock'], ['Team', 'Platform', 'lock'],
          ['Employment type', ME.type, 'lock'], ['Status', 'Active · Confirmed 09 Dec 2023', 'lock'],
          ['Work location', ME.branch, 'lock'], ['Work mode', 'Hybrid · 3 days office', 'lock'],
          ['Shift', 'General · 9:30 AM – 6:30 PM', 'lock'], ['Notice period', '60 days', 'lock'],
          ['Reporting manager', ME.mgr, 'lock'], ['HR partner', 'Madhuri N', 'lock'],
        ]} />
      </div>
      <div className="pf-col">
        <div className="ps">
          <div className="ps-h"><div><h3><span className="ic"><Icon name="trend" size={14} /></span>Job history</h3></div></div>
          <div className="ps-b"><div className="vtl">
            {[['trend', 'Senior Developer · L3', 'Promotion', 'Apr 2025 – present', true], ['transfer', 'Developer · L4', 'Moved to Platform team', 'Apr 2024'], ['check', 'Developer · L4', 'Probation confirmed', 'Dec 2023'], ['userPlus', 'Developer · L4', 'Joined · Hyderabad HQ', 'Jun 2023']].map(([ic, t, co, dt, cur]) =>
              <div key={dt} className={`vtl-i ${cur ? 'cur' : ''}`}><span className="vtl-ic"><Icon name={ic} size={16} /></span><div><b>{t}</b><div className="co">{co}</div><div className="dt">{dt}</div></div></div>)}
          </div></div>
        </div>
        <div className="info-b"><Icon name="info" size={15} /><div>Job details are maintained by HR. If something looks wrong, use <b>Request a change</b> and HR will review it.</div></div>
      </div>
    </div>
  );
}

// ---- Contact & Family ----
function PfContact({ setEdit }) {
  return (
    <div className="pf-col">
      <div className="pf-2">
        <PS icon="phone" title="Contact" onEdit={() => setEdit('Contact details')} fields={[
          ['Work email', ME.email, 'lock', { span: true }], ['Mobile', ME.phone], ['Alternate mobile', '+91 99080 11223'],
          ['Personal email', 'fatima.khan93@gmail.com', null, { span: true }],
        ]} />
        <PS icon="building" title="Address" onEdit={() => setEdit('Current address')} cols={1} fields={[
          ['Current', 'Flat 504, Aparna Sarovar, Nallagandla, Hyderabad, Telangana 500019', null, { sub: 'Rented · since Sep 2026' }],
          ['Permanent', '12-2-417, Mehdipatnam, Hyderabad, Telangana 500028'],
        ]} />
      </div>
      <div className="ps">
        <div className="ps-h"><div><h3><span className="ic"><Icon name="alert" size={14} /></span>Emergency contacts</h3><p>Shown on your ID card and to security</p></div><Btn small icon="plus" onClick={() => setEdit('Emergency contact')}>Add contact</Btn></div>
        <div className="ps-b"><div className="ec-list">
          <div className="ec"><Avatar name="Imran Khan" size={40} /><div><b>Imran Khan</b><span>Spouse</span><span className="mono" style={{ marginTop: 6 }}>+91 98490 33211</span></div><span className="prim"><Badge tone="green">Primary</Badge></span></div>
          <div className="ec" style={{ borderStyle: 'dashed', alignItems: 'center', cursor: 'pointer', color: 'var(--mu)' }} onClick={() => setEdit('Emergency contact')}><span className="asset-ic"><Icon name="plus" size={16} /></span><div><b style={{ color: 'var(--tx)' }}>Add a second contact</b><span>Recommended in case the primary is unreachable</span></div></div>
        </div></div>
      </div>
      <div className="ps">
        <div className="ps-h"><div><h3><span className="ic"><Icon name="users" size={14} /></span>Family & dependants</h3><p>Used for insurance and nominations</p></div><Btn small icon="plus" onClick={() => setEdit('Family member')}>Add</Btn></div>
        <div className="ps-b" style={{ paddingTop: 4 }}>
          {[['Imran Khan', 'Spouse', '04 Feb 1991', 'Insured · Nominee 50%'], ['Ayaan Khan', 'Son', '19 Jul 2022', 'Insured'], ['Abdul Khan', 'Father', '11 Jan 1962', 'Nominee 50%']].map(([n, r, d, x]) =>
            <div key={n} className="as" style={{ gridTemplateColumns: '34px 1fr 140px 180px' }}><Avatar name={n} size={32} /><div><b>{n}</b><span>{r}</span></div><span className="muted xs">DOB {d}</span><span className="xs strong" style={{ textAlign: 'right', color: '#15803d' }}>{x}</span></div>)}
        </div>
      </div>
    </div>
  );
}

// ---- Bank & Statutory ----
function PfBank({ setEdit }) {
  return (
    <div className="pf-2">
      <div className="pf-col">
        <PS icon="briefcase" title="Salary account" onEdit={() => setEdit('Bank account')} fields={[
          ['Bank', 'HDFC Bank', 'hr'], ['Account type', 'Savings', 'hr'],
          ['Account number', '50100 2231 4521', 'hr', { mask: 'XXXX XXXX 4521', mono: true }], ['IFSC', 'HDFC0001234', 'hr', { mono: true }],
          ['Branch', 'Madhapur, Hyderabad'], ['Account holder', 'FATIMA KHAN', 'hr'],
        ]}>
          <div className="pend"><Icon name="hourglass" size={15} /><div className="f1"><b>Change pending:</b> ICICI Bank · XXXX 8830 — submitted 22 Nov, with HR</div><Btn small variant="ghost" onClick={() => window.__goReq && window.__goReq()}>View</Btn></div>
        </PS>
      </div>
      <div className="pf-col">
        <PS icon="file" title="Statutory" sub="PF, ESI and tax" onEdit={() => setEdit('Tax regime')} fields={[
          ['UAN', '1009 8831 2290', 'lock', { mono: true }], ['PF account', 'TS/HYD/0044218/000/0039', 'lock', { mono: true }],
          ['ESI', 'Not applicable', 'lock'], ['PT state', 'Telangana', 'lock'],
          ['Tax regime (FY 26-27)', 'New regime'], ['PF nominee', 'Imran Khan · Abdul Khan'],
        ]} />
      </div>
    </div>
  );
}

// ---- Experience ----
function PfExperience({ setEdit }) {
  return (
    <div className="pf-2">
      <div className="ps">
        <div className="ps-h"><div><h3><span className="ic"><Icon name="clock" size={14} /></span>Previous employment</h3><p>Before Marqaitech · 5 yrs 2 mos</p></div><Btn small icon="plus" onClick={() => setEdit('Previous employment')}>Add</Btn></div>
        <div className="ps-b"><div className="vtl">
          {[['Software Engineer', 'Thoughtworks · Pune', 'Aug 2019 – May 2023 · 3 yrs 10 mos', 'Built internal tooling for retail clients. Verified by HR.'], ['Associate Developer', 'Infosys · Mysuru', 'Jul 2018 – Jul 2019 · 1 yr', 'Training batch, then Java support project.']].map(([t, co, dt, p]) =>
            <div key={t} className="vtl-i"><span className="vtl-ic"><Icon name="briefcase" size={16} /></span><div><b>{t}</b><div className="co">{co}</div><div className="dt">{dt}</div><p>{p}</p></div></div>)}
        </div></div>
      </div>
      <div className="ps">
        <div className="ps-h"><div><h3><span className="ic"><Icon name="idcard" size={14} /></span>Education</h3></div><Btn small icon="plus" onClick={() => setEdit('Education')}>Add</Btn></div>
        <div className="ps-b"><div className="vtl">
          {[["B.Tech — Computer Science", 'JNTU Hyderabad', '2014 – 2018 · CGPA 8.4'], ['Intermediate (MPC)', 'Narayana Junior College', '2012 – 2014 · 94%'], ['SSC', 'St. Ann\'s High School', '2012 · 9.5 GPA']].map(([t, co, dt]) =>
            <div key={t} className="vtl-i"><span className="vtl-ic"><Icon name="file" size={16} /></span><div><b>{t}</b><div className="co">{co}</div><div className="dt">{dt}</div></div></div>)}
        </div></div>
      </div>
    </div>
  );
}

// ---- Documents ----
function PfDocs() {
  const groups = [
    ['Identity', [['Aadhaar card', 'pdf', 'Verified'], ['PAN card', 'jpg', 'Verified'], ['Passport', 'pdf', 'Verified']]],
    ['Address & bank', [['Address proof', 'jpg', 'Returned', 'Image blurred — please re-upload'], ['Cancelled cheque', 'pdf', 'Verified'], ['ICICI cheque (new)', 'pdf', 'In Review']]],
    ['Issued by Marqaitech', [['Offer letter', 'pdf', 'Issued'], ['Confirmation letter', 'pdf', 'Issued'], ['Promotion letter — L3', 'pdf', 'Issued']]],
  ];
  const tone = { Verified: 'green', Issued: 'blue', Returned: 'red', 'In Review': 'amber' };
  return (
    <div className="ps"><div className="ps-b" style={{ padding: 18 }}>
      {groups.map(([g, ds]) => <div key={g}>
        <div className="dcat">{g}</div>
        <div className="dcards">{ds.map(([n, ext, s, note]) =>
          <div key={n} className={`dcard ${s === 'Returned' ? 'miss' : ''}`}>
            <div className="dcard-t"><span className={`dthumb ${ext}`}>{ext.toUpperCase()}</span><div style={{ minWidth: 0 }}><b>{n}</b><span>{note || (s === 'Issued' ? 'Signed copy' : 'Uploaded by you')}</span></div></div>
            <div className="dcard-f"><Badge tone={tone[s]}>{s}</Badge>
              {s === 'Returned' ? <Btn small variant="primary" icon="upload" onClick={() => toast('Address proof uploaded')}>Re-upload</Btn>
                : <div className="row g4"><Btn small variant="ghost" icon="eye" /><Btn small variant="ghost" icon="download" onClick={() => toast(n + ' downloaded')} /></div>}
            </div>
          </div>)}
        </div>
      </div>)}
    </div></div>
  );
}

// ---- Assets ----
function PfAssets() {
  return (
    <div className="pf-grid">
      <div className="ps">
        <div className="ps-h"><div><h3><span className="ic"><Icon name="laptop" size={14} /></span>Assigned to me</h3><p>Annual verification due 31 Dec</p></div><Btn small variant="primary" icon="check" onClick={() => toast('Assets confirmed')}>Confirm all</Btn></div>
        <div className="ps-b" style={{ paddingTop: 0 }}>
          <Table cols={[
            { k: 'n', h: 'Asset', r: r => <div className="row g10"><span className="asset-ic"><Icon name={r.ic} size={15} /></span><div><div className="strong">{r.n}</div><div className="muted xs">{r.d}</div></div></div> },
            { k: 't', h: 'Tag', r: r => <span className="mono">{r.t}</span> },
            { k: 'i', h: 'Issued' },
            { k: 's', h: 'Condition', r: r => <Badge tone="green">{r.s}</Badge> },
          ]} rows={[
            { ic: 'laptop', n: 'MacBook Pro 14" M3', d: '16 GB · 512 GB · SN C02XK1', t: 'MQ-LT-0412', i: '12 Jun 2023', s: 'Good' },
            { ic: 'idcard', n: 'Access card', d: 'HQ · Floors 3 & 4', t: 'AC-30981', i: '09 Jun 2023', s: 'Active' },
            { ic: 'phone', n: 'Jabra Evolve2 65', d: 'Headset', t: 'MQ-HS-0077', i: '02 Feb 2025', s: 'Good' },
          ]} />
        </div>
      </div>
      <div className="pf-col">
        <PS icon="key" title="System access" locked cols={1} fields={[
          ['Google Workspace', ME.email, 'lock'], ['GitHub', '@fatima-mq · Platform org', 'lock'], ['AWS', 'platform-dev · read/write', 'lock'], ['VPN', 'Enabled', 'lock'],
        ]} />
      </div>
    </div>
  );
}

Object.assign(window, { MyProfile });
