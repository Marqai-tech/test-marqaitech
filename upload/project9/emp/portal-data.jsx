// ============ Employee Portal — shared data, onboarding record, sidebar, topbar ============
// Logged-in employee = Fatima Khan (MQ-0039)
const ME = {
  id: 'MQ-0039', name: 'Fatima Khan', first: 'Fatima', dept: 'Software Development', desig: 'Senior Developer',
  branch: 'Hyderabad HQ', type: 'Full-time · Permanent', status: 'Active', doj: '09 Jun 2023', mgr: 'Aarav Mehta', mgrId: 'MQ-0032',
  hr: 'Madhuri N', level: 'L3', email: 'fatima.k@marqaitech.com', phone: '+91 90000 22222', blood: 'B+', notice: 30,
  personalEmail: 'fatima.khan93@gmail.com',
};

const STATES = ['Andhra Pradesh', 'Karnataka', 'Kerala', 'Maharashtra', 'Tamil Nadu', 'Telangana', 'Delhi', 'Gujarat', 'West Bengal', 'Uttar Pradesh'];
const BANKS = ['HDFC Bank', 'ICICI Bank', 'State Bank of India', 'Axis Bank', 'Kotak Mahindra Bank', 'Yes Bank', 'Canara Bank', 'Bank of Baroda'];
const RELATIONS = ['Father', 'Mother', 'Spouse', 'Sibling', 'Son', 'Daughter', 'Friend', 'Other'];

// ---------------------------------------------------------------------------
// ONBOARDING RECORD — exactly the fields captured when Fatima was onboarded.
//   by: 'HR'  → entered by HR on the Add Employee screen
//   by: 'You' → filled by the employee in the ESS onboarding profile
//   major     → change needs HR approval + proof
// The New Request screen shows ONLY these fields — nothing else is requestable.
// ---------------------------------------------------------------------------
const F = (f, v, by, o = {}) => ({ f, v, by, ...o });
const REQ_CATS = [
  { k: 'Set by HR', ic: 'briefcase', by: 'HR', src: 'Add Employee · entered by Madhuri N (HR) on 26 May 2023',
    note: 'Corrections only — HR checks the change against your offer letter and appointment records.', doc: 'Offer letter or supporting proof (optional)',
    fields: [
      F('First Name', 'Fatima', 'HR', { major: true }), F('Last Name', 'Khan', 'HR', { major: true }),
      F('Personal Email ID', ME.personalEmail, 'HR', { major: true }), F('Date of Joining', ME.doj, 'HR', { major: true }),
      F('Employment Type', 'Permanent', 'HR', { major: true, opts: ['Permanent', 'Contract', 'Intern', 'Trainee', 'Consultant', 'Part-time'] }),
      F('Department', ME.dept, 'HR', { major: true }), F('Designation', ME.desig, 'HR', { major: true }),
      F('Reporting Manager', ME.mgr, 'HR', { major: true }), F('Company / Legal Entity', 'Marqaitech Pvt Ltd', 'HR', { major: true }),
      F('Branch / Work Location', ME.branch, 'HR', { major: true }), F('Work Email ID', ME.email, 'HR', { major: true }),
      F('Grade', 'L3 — Senior', 'HR', { major: true }),
    ] },
  { k: 'Personal Details', ic: 'user', by: 'You', src: 'ESS onboarding · Personal section · submitted 02 Jun 2023',
    doc: 'Proof for DOB / marital status / nationality changes (required if those are changed)',
    fields: [
      F('Middle Name', '—', 'You'), F('Date of Birth', '18 Aug 1993', 'You', { major: true }),
      F('Gender', 'Female', 'You', { opts: ['Female', 'Male', 'Non-binary', 'Prefer not to say'] }),
      F('Marital Status', 'Married', 'You', { major: true, opts: ['Single', 'Married', 'Divorced', 'Widowed'] }),
      F('Spouse Name', 'Imran Khan', 'You'), F('Nationality', 'Indian', 'You', { major: true, opts: ['Indian', 'Other'] }),
      F("Father's Name", 'Abdul Khan', 'You'), F('Mobile Number', ME.phone, 'You'),
    ] },
  { k: 'Identification', ic: 'idcard', by: 'You', src: 'ESS onboarding · Personal section · Identification details',
    doc: 'Updated Aadhaar / PAN card copy (required)',
    fields: [
      F('Aadhaar Number', 'XXXX XXXX 6612', 'You', { major: true }), F('Name as on Aadhaar', 'FATIMA KHAN', 'You', { major: true }),
      F('PAN Number', 'BXKPKXXXXF', 'You', { major: true }), F('Name as on PAN', 'FATIMA KHAN', 'You', { major: true }),
      F('Voter ID', '—', 'You'), F('Driving Licence', 'TS09 2015 0044821', 'You'),
    ] },
  { k: 'Address', ic: 'building', by: 'You', src: 'ESS onboarding · Address section · last updated 03 Sep 2026',
    doc: 'Address proof — rent agreement / utility bill',
    fields: [
      F('Current Address Line 1', 'Flat 504, Aparna Sarovar', 'You'), F('Current Address Line 2', 'Nallagandla', 'You'),
      F('City', 'Hyderabad', 'You'), F('State', 'Telangana', 'You', { opts: STATES }), F('PIN Code', '500019', 'You'),
      F('Residence Type', 'Rented', 'You', { opts: ['Owned', 'Rented', 'With family', 'PG / Hostel'] }),
      F('Permanent Address', '12-2-417, Mehdipatnam, Hyderabad, Telangana 500028', 'You'),
    ] },
  { k: 'Bank Details', ic: 'briefcase', by: 'You', src: 'ESS onboarding · Bank section · verified by HR 05 Jun 2023',
    doc: 'Cancelled cheque / passbook (required)',
    fields: [
      F('Account Holder Name', 'FATIMA KHAN', 'You', { major: true }), F('Bank Name', 'HDFC Bank', 'You', { major: true, opts: BANKS }),
      F('Account Type', 'Savings', 'You', { major: true, opts: ['Savings', 'Salary', 'Current'] }),
      F('Account Number', 'XXXX XXXX 4521', 'You', { major: true }), F('IFSC Code', 'HDFC0001234', 'You', { major: true }),
      F('UPI ID', '—', 'You'),
    ] },
  { k: 'Emergency Contact', ic: 'phone', by: 'You', src: 'ESS onboarding · Emergency section',
    fields: [
      F('Contact Name', 'Imran Khan', 'You'), F('Relationship', 'Spouse', 'You', { opts: RELATIONS }),
      F('Phone Number', '+91 98490 33211', 'You'), F('Alternate Phone', '—', 'You'),
    ] },
  { k: 'Health', ic: 'shield', by: 'You', src: 'ESS onboarding · Health section',
    fields: [
      F('Blood Group', 'B+', 'You', { opts: ['A+', 'A−', 'B+', 'B−', 'O+', 'O−', 'AB+', 'AB−'] }),
      F('Height (cm)', '162', 'You'), F('Weight (kg)', '58', 'You'),
      F('Physically Challenged', 'No', 'You', { opts: ['No', 'Yes'] }), F('Known Allergies', 'None declared', 'You'),
    ] },
  { k: 'Statutory', ic: 'file', by: 'You', src: 'ESS onboarding · Statutory section · verified by Payroll',
    doc: 'Previous PF statement / nomination form',
    fields: [
      F('UAN', '1009 8831 2290', 'You', { major: true }), F('Previous PF Account No.', 'MH/PUN/0098812/000/0044', 'You', { major: true }),
      F('ESI IP Number', 'Not applicable', 'You'), F('Professional Tax State', 'Telangana', 'You', { opts: STATES }),
      F('Tax Regime', 'New Regime', 'You', { opts: ['New Regime', 'Old Regime'] }),
      F('PF / Gratuity Nominee', 'Imran Khan (50%) · Abdul Khan (50%)', 'You', { major: true }),
    ] },
  { k: 'Overseas', ic: 'link', by: 'You', src: 'ESS onboarding · Overseas section (optional)',
    doc: 'Passport first & last page',
    fields: [
      F('Passport Number', 'Z4410982', 'You', { major: true }), F('Passport Expiry Date', '14 Mar 2031', 'You'),
      F('Place of Issue', 'Hyderabad', 'You'), F('Visa / Work Permit', 'None on record', 'You'),
    ] },
  { k: 'Experience & Education', ic: 'clock', by: 'You', src: 'ESS onboarding · Experience section',
    doc: 'Relieving letter / degree certificate',
    fields: [
      F('Previous Company', 'Thoughtworks · Pune', 'You'), F('Previous Designation', 'Software Engineer', 'You'),
      F('Previous Employment Period', 'Aug 2019 – May 2023', 'You'),
      F('Highest Qualification', "Bachelor's · B.Tech CSE", 'You'), F('Institute / University', 'JNTU Hyderabad', 'You'),
      F('Year of Passing', '2018', 'You'), F('Score (% / CGPA)', '8.4', 'You'),
    ] },
];
REQ_CATS.forEach(c => { c.major = c.fields.some(x => x.major); });

const MY_REQS_INIT = [
  { id: 'UR-2026-0187', cat: 'Bank Details', date: '22 Nov 2026', s: 'Pending', major: true,
    changes: [['Bank Name', 'HDFC Bank', 'ICICI Bank'], ['Account Number', 'XXXX XXXX 4521', 'XXXX XXXX 8830'], ['IFSC Code', 'HDFC0001234', 'ICIC0004567']],
    doc: 'cancelled_cheque.pdf', remarks: 'Moved my salary account to ICICI. Kindly approve so this month\'s salary is processed correctly.',
    flow: [['Submitted by you', '22 Nov 2026, 11:20', 'done'], ['Manager review (advisory)', 'Aarav Mehta · Recommended · 22 Nov', 'done'], ['HR approval', 'Madhuri N · Pending', 'cur'], ['Applied to your profile', 'From effective date set by HR']] },
  { id: 'UR-2026-0142', cat: 'Personal Details', date: '11 Nov 2026', s: 'Approved',
    changes: [['Mobile Number', '+91 90000 11111', '+91 90000 22222']],
    remarks: 'Changed my number. Old SIM is deactivated.', reviewer: 'Aarav Mehta', comment: 'Approved. Please update the number on Slack too.', eff: '12 Nov 2026',
    flow: [['Submitted by you', '11 Nov 2026, 18:02', 'done'], ['Manager approval', 'Aarav Mehta · Approved · 12 Nov', 'done'], ['Applied to your profile', '12 Nov 2026, 17:48', 'done']] },
  { id: 'UR-2026-0098', cat: 'Address', date: '02 Sep 2026', s: 'Approved',
    changes: [['Current Address Line 1', 'Flat 12, Sri Sai Towers', 'Flat 504, Aparna Sarovar'], ['Current Address Line 2', 'Himayatnagar', 'Nallagandla'], ['PIN Code', '500029', '500019']],
    doc: 'rent_agreement.pdf', remarks: 'Shifted to a new flat.', reviewer: 'Madhuri N', comment: 'Verified against rent agreement.', eff: '03 Sep 2026',
    flow: [['Submitted by you', '02 Sep 2026', 'done'], ['HR verification', 'Madhuri N · Approved · 03 Sep', 'done'], ['Applied to your profile', '03 Sep 2026, 10:15', 'done']] },
  { id: 'UR-2026-0061', cat: 'Personal Details', date: '18 Aug 2026', s: 'Rejected', major: true,
    changes: [['Date of Birth', '18 Aug 1993', '19 Aug 1993']],
    remarks: 'DOB is wrong in system.', reviewer: 'Madhuri N', comment: 'No document attached. DOB must match Aadhaar/PAN — please raise again with proof.',
    flow: [['Submitted by you', '18 Aug 2026', 'done'], ['HR approval', 'Madhuri N · Rejected · 19 Aug', 'done']] },
];

// ---------- Sidebar ----------
const EMP_NAV = [
  ['dashboard', 'Employee Dashboard', 'dashboard'], ['profile', 'My Profile', 'user'], ['requests', 'Update Requests', 'inbox'],
  ['editlog', 'Edit Log', 'edit'], ['resign', 'Apply Resignation', 'logout'],
];
function EmpSidebar({ cur, go, pending }) {
  return (
    <aside className="sb">
      <div className="sb-brand">
        <span className="logo"><i /><i /><i /></span>
        <div><b>Marqaitech Group (T…</b><span>People · Process · Technology</span></div>
      </div>
      <div className="esp-role"><span className="dot" /><div><b>Employee Self-Service</b>Signed in as employee</div></div>
      <div className="sb-scroll">
        <div className="sb-g">Employee</div>
        {EMP_NAV.map(([k, label, ic]) => (
          <a key={k} className={`sb-i ${cur === k ? 'on' : ''}`} onClick={() => go(k)}>
            <Icon name={ic} size={15} /><span>{label}</span>
            {k === 'requests' && pending > 0 && <em className="cnt-b">{pending}</em>}
          </a>
        ))}
      </div>
      <div className="sb-user"><Avatar name={ME.name} size={32} />
        <div><b>{ME.name}</b><span>{ME.id} · Employee</span></div><Icon name="logout" size={15} /></div>
      <div className="sb-foot">Powered by 3Boxes HRMS</div>
    </aside>
  );
}
function EmpTopbar({ go }) {
  return (
    <header className="tb">
      <Icon name="menu" size={18} />
      <span className="tb-logo"><span className="logo sm"><i /><i /><i /></span><b>3Boxes</b><small>HRMS</small></span>
      <div className="tb-search"><Icon name="search" size={14} /><input placeholder="Search…" /></div>
      <div className="tb-icons" style={{ marginLeft: 'auto' }}>
        <Icon name="mail" size={16} />
        <span className="dotwrap"><Icon name="bell" size={16} /><i className="cnt">3</i></span>
      </div>
      <div className="tb-user" style={{ cursor: 'pointer' }} onClick={() => go('profile')}><Avatar name={ME.name} size={30} />
        <div><b>{ME.name}</b><span>{ME.desig}</span></div><Icon name="down" size={12} /></div>
    </header>
  );
}

function Ring({ value, max, size = 120, color = '#16a34a', label, sub }) {
  const r = (size - 14) / 2, c = 2 * Math.PI * r, off = c * (1 - value / max);
  return (
    <div className="ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#eef2f0" strokeWidth="10" />
        <circle className="arc" cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={off} style={{ '--len': c }} />
      </svg>
      <div className="rv-in"><b>{label}</b><span>{sub}</span></div>
    </div>
  );
}

Object.assign(window, { ME, REQ_CATS, MY_REQS_INIT, STATES, BANKS, RELATIONS, EmpSidebar, EmpTopbar, Ring });
