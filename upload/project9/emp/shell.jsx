// ---------- Icons (lucide-style line icons) ----------
const ICON_PATHS = {
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z|M22 21v-2a4 4 0 0 0-3-3.87|M16 3.13a4 4 0 0 1 0 7.75',
  user: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2|M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  userPlus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z|M19 8v6|M22 11h-6',
  userCheck: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z|M16 11l2 2 4-4',
  userMinus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z|M22 11h-6',
  userX: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z|M17 8l5 5|M22 8l-5 5',
  rejoin: 'M3 12a9 9 0 1 0 3-6.7L3 8|M3 3v5h5|M12 8v4l3 2',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z|M14 2v6h6|M16 13H8|M16 17H8|M10 9H8',
  edit: 'M12 20h9|M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4|M16 17l5-5-5-5|M21 12H9',
  list: 'M8 6h13|M8 12h13|M8 18h13|M3 6h.01|M3 12h.01|M3 18h.01',
  briefcase: 'M20 7H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z|M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16',
  dashboard: 'M3 3h7v9H3z|M14 3h7v5h-7z|M14 12h7v9h-7z|M3 16h7v5H3z',
  inbox: 'M22 12h-6l-2 3h-4l-2-3H2|M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
  clock: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z|M12 6v6l4 2',
  transfer: 'M17 3l4 4-4 4|M3 7h18|M7 21l-4-4 4-4|M21 17H3',
  org: 'M9 2h6v6H9z|M2 16h6v6H2z|M16 16h6v6h-6z|M5 16v-4h14v4|M12 8v4',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z|M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  sliders: 'M4 21v-7|M4 10V3|M12 21v-9|M12 8V3|M20 21v-5|M20 12V3|M1 14h6|M9 8h6|M17 16h6',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4|M17 8l-5-5-5 5|M12 3v12',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4|M7 10l5 5 5-5|M12 15V3',
  workflow: 'M3 3h6v6H3z|M15 15h6v6h-6z|M6 9v3a3 3 0 0 0 3 3h6',
  chart: 'M3 3v18h18|M8 17V11|M13 17V7|M18 17v-4',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z|M21 21l-4.35-4.35',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9|M13.73 21a2 2 0 0 1-3.46 0',
  mail: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z|M22 6l-10 7L2 6',
  chat: 'M21 11.5a8.4 8.4 0 0 1-9 8.4 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5z',
  down: 'M6 9l6 6 6-6', left: 'M15 18l-6-6 6-6', right: 'M9 18l6-6-6-6',
  plus: 'M12 5v14|M5 12h14', x: 'M18 6L6 18|M6 6l12 12', check: 'M20 6L9 17l-5-5',
  filter: 'M22 3H2l8 9.46V19l4 2v-8.54z',
  trash: 'M3 6h18|M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6|M10 11v6|M14 11v6|M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2',
  eye: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z|M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  calendar: 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z|M16 2v4|M8 2v4|M3 10h18',
  building: 'M4 22V4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v18|M2 22h20|M9 6h1|M14 6h1|M9 10h1|M14 10h1|M9 14h1|M14 14h1|M10 22v-4h4v4',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  grid: 'M3 3h7v7H3z|M14 3h7v7h-7z|M14 14h7v7h-7z|M3 14h7v7H3z',
  more: 'M12 12h.01|M19 12h.01|M5 12h.01',
  menu: 'M3 12h18|M3 6h18|M3 18h18',
  expand: 'M15 3h6v6|M9 21H3v-6|M21 3l-7 7|M3 21l7-7',
  paperclip: 'M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48',
  info: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z|M12 16v-4|M12 8h.01',
  alert: 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z|M12 9v4|M12 17h.01',
  sparkle: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z',
  trend: 'M23 6l-9.5 9.5-5-5L1 18|M17 6h6v6',
  phone: 'M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z',
  cake: 'M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8|M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1|M2 21h20|M7 8v3|M12 8v3|M17 8v3',
  drag: 'M9 5h.01|M9 12h.01|M9 19h.01|M15 5h.01|M15 12h.01|M15 19h.01',
  zoomIn: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z|M21 21l-4.35-4.35|M11 8v6|M8 11h6',
  zoomOut: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z|M21 21l-4.35-4.35|M8 11h6',
  lock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z|M7 11V7a5 5 0 0 1 10 0v4',
  key: 'M21 2l-2 2|M15.5 7.5l3 3L22 7l-3-3|M11.39 11.61a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78z|M11.4 11.6L19 4',
  laptop: 'M4 5h16v11H4z|M2 20h20',
  send: 'M22 2L11 13|M22 2l-7 20-4-9-9-4z',
  hourglass: 'M5 22h14|M5 2h14|M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22|M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2',
  idcard: 'M3 5h18v14H3z|M7 10a2 2 0 1 0 4 0 2 2 0 0 0-4 0|M5.5 16c.5-1.5 1.8-2 3.5-2s3 .5 3.5 2|M15 10h3|M15 14h3',
  refresh: 'M23 4v6h-6|M1 20v-6h6|M3.51 9a9 9 0 0 1 14.85-3.36L23 10|M1 14l4.64 4.36A9 9 0 0 0 20.49 15',
  link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71|M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  camera: 'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z|M12 9a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
};
function Icon({ name, size = 16, stroke = 1.8, style, className }) {
  const d = (ICON_PATHS[name] || ICON_PATHS.file).split('|');
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}
      strokeLinecap="round" strokeLinejoin="round" style={style} className={className}>
      {d.map((p, i) => <path key={i} d={p} />)}
    </svg>
  );
}

// ---------- Sample data ----------
const EMPLOYEES = [
  { id: 'MQ-0001', name: 'Madhuri N', dept: 'Management', desig: 'Chief People Officer', branch: 'Hyderabad HQ', type: 'Full-time', status: 'Active', doj: '12 Jan 2019', mgr: '—', email: 'madhuri.n@marqaitech.com', level: 'L1', reports: 4 },
  { id: 'MQ-0014', name: 'Rohan Kulkarni', dept: 'Operations', desig: 'Operations Manager', branch: 'Pune', type: 'Full-time', status: 'Active', doj: '03 Aug 2020', mgr: 'Madhuri N', email: 'rohan.k@marqaitech.com', level: 'L2', reports: 2 },
  { id: 'MQ-0021', name: 'Priya Sharma', dept: 'Quality Assurance', desig: 'QA Lead', branch: 'Bengaluru', type: 'Full-time', status: 'Active', doj: '17 Feb 2021', mgr: 'Madhuri N', email: 'priya.s@marqaitech.com', level: 'L2', reports: 2 },
  { id: 'MQ-0032', name: 'Aarav Mehta', dept: 'Software Development', desig: 'Engineering Manager', branch: 'Hyderabad HQ', type: 'Full-time', status: 'Active', doj: '14 Mar 2022', mgr: 'Madhuri N', email: 'aarav.m@marqaitech.com', level: 'L2', reports: 3 },
  { id: 'MQ-0047', name: 'Sneha Reddy', dept: 'Operations', desig: 'Operations Executive', branch: 'Hyderabad HQ', type: 'Full-time', status: 'Probation', doj: '02 Sep 2026', mgr: 'Rohan Kulkarni', email: 'sneha.r@marqaitech.com', level: 'L4', reports: 0 },
  { id: 'MQ-0048', name: 'Vikram Iyer', dept: 'Quality Assurance (QA)', desig: 'QA Analyst', branch: 'Chennai', type: 'Full-time', status: 'Probation', doj: '16 Sep 2026', mgr: 'Priya Sharma', email: 'vikram.i@marqaitech.com', level: 'L4', reports: 0 },
  { id: 'MQ-0039', name: 'Fatima Khan', dept: 'Software Development', desig: 'Senior Developer', branch: 'Hyderabad HQ', type: 'Full-time', status: 'Active', doj: '09 Jun 2023', mgr: 'Aarav Mehta', email: 'fatima.k@marqaitech.com', level: 'L3', reports: 0 },
  { id: 'MQ-0041', name: 'Arjun Nair', dept: 'Software Development', desig: 'Frontend Developer', branch: 'Remote', type: 'Contract', status: 'Notice Period', doj: '21 Nov 2023', mgr: 'Aarav Mehta', email: 'arjun.n@marqaitech.com', level: 'L3', reports: 0 },
  { id: 'MQ-0044', name: 'Kavya Joshi', dept: 'Quality Assurance', desig: 'Automation Engineer', branch: 'Bengaluru', type: 'Full-time', status: 'Active', doj: '05 Feb 2024', mgr: 'Priya Sharma', email: 'kavya.j@marqaitech.com', level: 'L3', reports: 0 },
  { id: 'MQ-0045', name: 'Imran Shaikh', dept: 'Operations', desig: 'Logistics Coordinator', branch: 'Pune', type: 'Part-time', status: 'Active', doj: '11 Apr 2024', mgr: 'Rohan Kulkarni', email: 'imran.s@marqaitech.com', level: 'L4', reports: 0 },
  { id: 'MQ-0046', name: 'Neha Gupta', dept: 'Software Development', desig: 'Backend Developer', branch: 'Hyderabad HQ', type: 'Intern', status: 'Active', doj: '01 Jul 2026', mgr: 'Aarav Mehta', email: 'neha.g@marqaitech.com', level: 'L5', reports: 0 },
];
const DEPARTMENTS = ['Management', 'Operations', 'Quality Assurance', 'Quality Assurance (QA)', 'Software Development', 'Human Resources', 'Finance'];
const BRANCHES = ['Hyderabad HQ', 'Bengaluru', 'Pune', 'Chennai', 'Remote'];
const DESIGNATIONS = ['Chief People Officer', 'Engineering Manager', 'Operations Manager', 'QA Lead', 'Senior Developer', 'Frontend Developer', 'Backend Developer', 'QA Analyst', 'Automation Engineer', 'Operations Executive', 'Logistics Coordinator'];
const MANAGERS = EMPLOYEES.filter(e => e.reports > 0).map(e => e.name);
const empOptions = EMPLOYEES.map(e => `${e.name} · ${e.id}`);

// ---------- Primitives ----------
const AV_COLORS = ['#16a34a', '#0ea5e9', '#8b5cf6', '#f59e0b', '#ef4444', '#14b8a6', '#ec4899', '#6366f1'];
function Avatar({ name, size = 30 }) {
  const ini = name.split(' ').map(s => s[0]).slice(0, 2).join('').toUpperCase();
  const c = AV_COLORS[name.charCodeAt(0) % AV_COLORS.length];
  return <span className="av" style={{ width: size, height: size, fontSize: size * 0.38, background: c + '1f', color: c }}>{ini}</span>;
}
function Badge({ tone = 'gray', children }) { return <span className={`badge b-${tone}`}>{children}</span>; }
const STATUS_TONE = { Active: 'green', Probation: 'amber', 'Notice Period': 'red', Pending: 'amber', Approved: 'green', Rejected: 'red', Draft: 'gray', Completed: 'green', Scheduled: 'blue', 'In Review': 'blue', Extended: 'purple', Confirmed: 'green', Inactive: 'gray' };
function Status({ s }) { return <Badge tone={STATUS_TONE[s] || 'gray'}>{s}</Badge>; }

function Btn({ variant = 'default', icon, children, small, ...p }) {
  return <button className={`btn btn-${variant} ${small ? 'btn-sm' : ''}`} {...p}>{icon && <Icon name={icon} size={small ? 13 : 15} />}{children}</button>;
}
function PageHeader({ icon, title, sub, actions }) {
  return (
    <div className="ph">
      <div>
        <h1><span className="ph-ic"><Icon name={icon} size={20} /></span>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      <div className="ph-act">{actions}</div>
    </div>
  );
}
function Card({ title, sub, actions, children, pad = true, className = '', style }) {
  return (
    <div className={`card ${className}`} style={style}>
      {(title || actions) && <div className="card-h"><div><h3>{title}</h3>{sub && <p>{sub}</p>}</div><div className="row g8">{actions}</div></div>}
      <div className={pad ? 'card-b' : ''}>{children}</div>
    </div>
  );
}
function Field({ label, req, hint, span = 1, children }) {
  return (
    <label className="field" style={{ gridColumn: `span ${span}` }}>
      <span className="lbl">{label}{req && <em>*</em>}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}
const Input = (p) => <input className="inp" {...p} />;
function Select({ options = [], placeholder = 'Select', ...p }) {
  return (
    <div className="sel"><select className="inp" defaultValue={p.defaultValue ?? ''} {...p}>
      <option value="" disabled>{placeholder}</option>
      {options.map(o => <option key={o} value={o}>{o}</option>)}
    </select><Icon name="down" size={14} /></div>
  );
}
const Textarea = (p) => <textarea className="inp" rows={3} {...p} />;
function Grid({ cols = 3, children, gap = 16 }) { return <div className="fgrid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`, gap }}>{children}</div>; }
function Section({ title, sub, children, right }) {
  return (
    <div className="fsec">
      <div className="fsec-h"><div><h4>{title}</h4>{sub && <p>{sub}</p>}</div>{right}</div>
      {children}
    </div>
  );
}
function Toggle({ on: init = false, label, sub }) {
  const [on, set] = React.useState(init);
  return (
    <div className="tgl-row" onClick={() => set(!on)}>
      <div><div className="tgl-l">{label}</div>{sub && <div className="tgl-s">{sub}</div>}</div>
      <span className={`tgl ${on ? 'on' : ''}`}><i /></span>
    </div>
  );
}
function Check({ label, def = false }) {
  const [on, set] = React.useState(def);
  return <span className="chk" onClick={() => set(!on)}><span className={`cbx ${on ? 'on' : ''}`}>{on && <Icon name="check" size={11} stroke={3} />}</span>{label}</span>;
}
function Radio({ options, def }) {
  const [v, set] = React.useState(def ?? options[0]);
  return <div className="radios">{options.map(o => <span key={o} className={`rad ${v === o ? 'on' : ''}`} onClick={() => set(o)}><i />{o}</span>)}</div>;
}
function Tabs({ tabs, value, onChange }) {
  return <div className="tabs">{tabs.map(t => {
    const [k, n] = Array.isArray(t) ? t : [t];
    return <button key={k} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{k}{n != null && <span>{n}</span>}</button>;
  })}</div>;
}
function CountUp({ to, dur = 900 }) {
  const [v, set] = React.useState(0);
  React.useEffect(() => {
    let s = null, raf;
    const f = t => { if (s == null) s = t; const p = Math.min(1, (t - s) / dur); set(Math.round(to * (1 - Math.pow(1 - p, 3)))); if (p < 1) raf = requestAnimationFrame(f); };
    raf = requestAnimationFrame(f); return () => cancelAnimationFrame(raf);
  }, [to]);
  return <>{v.toLocaleString('en-IN')}</>;
}
function Stat({ label, value, tone = 'gray', sub }) {
  const num = typeof value === 'number' ? value : (/^\d+$/.test(String(value)) ? +value : null);
  return <div className={`stat st-${tone}`}><span>{label}</span><b>{num != null ? <CountUp to={num} /> : value}</b>{sub && <small>{sub}</small>}</div>;
}
// ---------- Modal / Toast ----------
function Modal({ open, onClose, title, sub, children, footer, w = 560 }) {
  if (!open) return null;
  return (
    <div className="mdl-bg" onClick={onClose}>
      <div className="mdl" style={{ width: w }} onClick={e => e.stopPropagation()}>
        <div className="card-h"><div><h3>{title}</h3>{sub && <p>{sub}</p>}</div><Btn small variant="ghost" icon="x" onClick={onClose} /></div>
        <div className="card-b">{children}</div>
        {footer && <div className="mdl-f">{footer}</div>}
      </div>
    </div>
  );
}
function toast(msg, tone = 'green') { window.dispatchEvent(new CustomEvent('emp-toast', { detail: { msg, tone, id: Date.now() + Math.random() } })); }
function ToastHost() {
  const [list, set] = React.useState([]);
  React.useEffect(() => {
    const h = e => { const t = e.detail; set(l => [...l, t]); setTimeout(() => set(l => l.filter(x => x.id !== t.id)), 3200); };
    window.addEventListener('emp-toast', h); return () => window.removeEventListener('emp-toast', h);
  }, []);
  return <div className="toasts">{list.map(t => <div key={t.id} className={`toast t-${t.tone}`}><Icon name={t.tone === 'green' ? 'check' : 'info'} size={14} stroke={2.4} />{t.msg}</div>)}</div>;
}
function LockedInput({ value, hint }) {
  return <div className="locked" title={hint || 'System-generated · not editable'}><Icon name="lock" size={13} /><span>{value}</span></div>;
}
function Table({ cols, rows, onRow }) {
  return (
    <div className="tbl-wrap"><table className="tbl">
      <thead><tr>{cols.map(c => <th key={c.k} style={{ width: c.w, textAlign: c.align }}>{c.h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i} onClick={onRow ? () => onRow(r) : undefined} className={onRow ? 'click' : ''}>
        {cols.map(c => <td key={c.k} style={{ textAlign: c.align }}>{c.r ? c.r(r) : r[c.k]}</td>)}
      </tr>)}</tbody>
    </table></div>
  );
}
function EmpCell({ e }) {
  return <div className="row g10"><Avatar name={e.name} /><div><div className="strong">{e.name}</div><div className="muted xs">{e.id} · {e.desig}</div></div></div>;
}
function Dropzone({ label = 'Drag & drop files or browse', sub = 'PDF, JPG, PNG up to 5 MB' }) {
  return <div className="dz"><Icon name="upload" size={20} /><div><b>{label}</b><span>{sub}</span></div></div>;
}
function SearchBox({ placeholder = 'Search…', w = 260 }) {
  return <div className="sbox" style={{ width: w }}><Icon name="search" size={14} /><input placeholder={placeholder} /></div>;
}
function FormFooter({ primary = 'Submit', secondary = 'Save as Draft', note }) {
  return (
    <div className="ffoot">
      <span className="muted xs">{note || <>Fields marked <em className="req">*</em> are mandatory</>}</span>
      <div className="row g8"><Btn>Cancel</Btn><Btn>{secondary}</Btn><Btn variant="primary" icon="check">{primary}</Btn></div>
    </div>
  );
}
function Timeline({ items }) {
  return <div className="tl">{items.map((it, i) => (
    <div key={i} className={`tl-i ${it.state || ''}`}><i />
      <div><div className="strong sm">{it.t}</div><div className="muted xs">{it.s}</div></div></div>
  ))}</div>;
}

// ---------- Navigation ----------
const NAV = [
  { group: 'Employee', items: [
    ['dashboard', 'Module Dashboard', 'dashboard'], ['requests', 'Update Requests', 'inbox'], ['editlog', 'Edit Log', 'edit'],
    ['resign', 'Apply Resignation', 'logout'], ['list', 'Employee List', 'users'], ['mgmt', 'Management List', 'briefcase']] },
  { group: 'Lifecycle', items: [
    ['add', 'Add Employee', 'userPlus'], ['ess', 'Employee ESS View', 'user'], ['joiners', 'New Joiners & Invites', 'send'], ['probation', 'Probation', 'clock'], ['transfer', 'Transfer', 'transfer'],
    ['notice', 'Notice Period Tracker', 'hourglass'], ['termination', 'Termination', 'userX'], ['rejoin', 'Rejoin Employee', 'rejoin'], ['assets', 'Assets & Access', 'laptop']] },
  { group: 'Structure', items: [['org', 'Org Chart', 'org']] },
  { group: 'Settings', items: [
    ['settings', 'Employee Settings', 'settings'], ['config', 'Employee Configuration', 'sliders'],
    ['import', 'Bulk Import', 'upload'], ['workflows', 'Approval Workflows', 'workflow']] },
  { group: 'Reports', items: [['reports', 'Employee Reports', 'chart']] },
];

function Sidebar({ cur, go }) {
  return (
    <aside className="sb">
      <div className="sb-brand">
        <span className="logo"><i /><i /><i /></span>
        <div><b>Marqaitech Group (T…</b><span>People · Process · Technology</span></div>
      </div>
      <div className="sb-scroll">
        {NAV.map(g => (
          <div key={g.group}>
            <div className="sb-g">{g.group}{g.group === 'Employee' && <Icon name="left" size={12} />}</div>
            {g.items.map(([k, label, ic]) => (
              <a key={k} className={`sb-i ${cur === k ? 'on' : ''}`} onClick={() => go(k)}>
                <Icon name={ic} size={15} /><span>{label}</span><em>NEW</em>
              </a>
            ))}
          </div>
        ))}
      </div>
      <div className="sb-user"><span className="av" style={{ background: '#16a34a', color: '#fff', width: 32, height: 32, fontSize: 12 }}>MN</span>
        <div><b>Madhuri N</b><span>Tenant Admin</span></div><Icon name="logout" size={15} /></div>
      <div className="sb-foot">Powered by 3Boxes HRMS</div>
    </aside>
  );
}
function Topbar() {
  return (
    <header className="tb">
      <Icon name="menu" size={18} />
      <span className="tb-logo"><span className="logo sm"><i /><i /><i /></span><b>3Boxes</b><small>HRMS</small></span>
      <div className="tb-search"><Icon name="search" size={14} /><input placeholder="Search modules, company, employees..." /></div>
      <span className="tb-co"><Icon name="building" size={13} />Acme Global<Icon name="down" size={12} /></span>
      <button className="tb-ai"><Icon name="sparkle" size={14} />AI Center<Icon name="down" size={12} /></button>
      <div className="tb-icons">
        <Icon name="expand" size={16} /><Icon name="grid" size={16} />
        <span className="dotwrap"><Icon name="chat" size={16} /><i className="dot g" /></span>
        <Icon name="mail" size={16} />
        <span className="dotwrap"><Icon name="bell" size={16} /><i className="cnt">20</i></span>
      </div>
      <div className="tb-user"><span className="av" style={{ background: '#16a34a', color: '#fff', width: 30, height: 30, fontSize: 11 }}>MN</span>
        <div><b>Madhuri N</b><span>Tenant Admin</span></div><Icon name="down" size={12} /></div>
    </header>
  );
}

Object.assign(window, {
  Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Field, Input, Select, Textarea, Grid, Section, Toggle, Check, Radio,
  Tabs, Stat, Table, CountUp, Modal, toast, ToastHost, LockedInput, EmpCell, Dropzone, SearchBox, FormFooter, Timeline, Sidebar, Topbar, NAV,
  EMPLOYEES, DEPARTMENTS, BRANCHES, DESIGNATIONS, MANAGERS, empOptions,
});
