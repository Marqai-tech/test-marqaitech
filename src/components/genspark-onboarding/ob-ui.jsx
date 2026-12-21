'use client';

/* Ported 1:1 from the approved Genspark prototype — do not hand-edit formatting. */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState, useEffect, useRef, Fragment } from 'react';
import { createPortal } from 'react-dom';

/* ===== Shared UI kit for 3Boxes HRMS Onboarding ===== */

const ICONS = {
  home:'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  users:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|c9 7 4|M22 21v-2a4 4 0 0 0-3-3.87|M16 3.13a4 4 0 0 1 0 7.75',
  user:'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2|c12 7 4',
  userPlus:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|c9 7 4|M19 8v6|M22 11h-6',
  userCheck:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|c9 7 4|m16 11 2 2 4-4',
  clipboard:'M9 2h6a1 1 0 0 1 1 1v2H8V3a1 1 0 0 1 1-1z|M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2|m9 14 2 2 4-4',
  check:'M20 6 9 17l-5-5',
  checkCircle:'c12 12 10|m8 12 3 3 5-6',
  x:'M18 6 6 18|M6 6l12 12',
  xCircle:'c12 12 10|m15 9-6 6|m9 9 6 6',
  alert:'M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z|M12 9v4|M12 17h.01',
  file:'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z|M14 2v6h6|M16 13H8|M16 17H8',
  fileCheck:'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z|M14 2v6h6|m9 15 2 2 4-4',
  laptop:'M4 5h16a1 1 0 0 1 1 1v10H3V6a1 1 0 0 1 1-1z|M1 19h22',
  monitor:'M3 4h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z|M8 21h8|M12 17v4',
  cap:'M22 10 12 5 2 10l10 5z|M6 12v5c3 3 9 3 12 0v-5|M22 10v6',
  shield:'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  shieldCheck:'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z|m9 12 2 2 4-4',
  wallet:'M20 7H5a2 2 0 0 1 0-4h14v4|M3 5v14a2 2 0 0 0 2 2h15V7|M16 14h.01',
  chart:'M3 3v18h18|M7 16V11|M12 16V7|M17 16v-4',
  pie:'M21.2 15.9A10 10 0 1 1 8 2.8|M22 12A10 10 0 0 0 12 2v10z',
  settings:'c12 12 3|M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  search:'c11 11 7|m21 21-4.3-4.3',
  bell:'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9|M10.3 21a1.9 1.9 0 0 0 3.4 0',
  globe:'c12 12 10|M2 12h20|M12 2a15 15 0 0 1 0 20|M12 2a15 15 0 0 0 0 20',
  chevDown:'m6 9 6 6 6-6', chevUp:'m18 15-6-6-6 6', chevRight:'m9 18 6-6-6-6', chevLeft:'m15 18-6-6 6-6',
  menu:'M4 6h16|M4 12h16|M4 18h16',
  plus:'M12 5v14|M5 12h14',
  minus:'M5 12h14',
  filter:'M22 3H2l8 9.5V19l4 2v-8.5z',
  download:'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4|m7 10 5 5 5-5|M12 15V3',
  upload:'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4|m17 8-5-5-5 5|M12 3v12',
  eye:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z|c12 12 3',
  edit:'M12 20h9|M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  trash:'M3 6h18|M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6|M10 11v6|M14 11v6|M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2',
  more:'c12 5 1|c12 12 1|c12 19 1',
  moreH:'c5 12 1|c12 12 1|c19 12 1',
  calendar:'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z|M16 2v4|M8 2v4|M3 10h18',
  clock:'c12 12 10|M12 6v6l4 2',
  mail:'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z|m22 6-10 7L2 6',
  send:'m22 2-7 20-4-9-9-4z|M22 2 11 13',
  link:'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7|M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  video:'m22 8-6 4 6 4z|M3 6h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z',
  map:'M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z|c12 10 3',
  star:'m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z',
  flag:'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z|M4 22v-7',
  refresh:'M21 12a9 9 0 0 1-15 6.7L3 16|M3 12a9 9 0 0 1 15-6.7L21 8|M21 3v5h-5|M3 21v-5h5',
  layers:'m12 2 10 5-10 5L2 7z|m2 17 10 5 10-5|m2 12 10 5 10-5',
  layout:'M3 3h18v18H3z|M3 9h18|M9 21V9',
  briefcase:'M4 7h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z|M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2',
  building:'M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18z|M6 12H4a2 2 0 0 0-2 2v8h4|M18 9h2a2 2 0 0 1 2 2v11h-4|M10 6h4|M10 10h4|M10 14h4|M10 18h4',
  phone:'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z',
  key:'c7.5 15.5 5.5|m21 2-9.6 9.6|m15.5 7.5 3 3L22 7l-3-3',
  lock:'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z|M7 11V7a5 5 0 0 1 10 0v4',
  play:'m6 3 14 9-14 9z',
  pause:'M6 4h4v16H6z|M14 4h4v16h-4z',
  copy:'M9 9h11a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z|M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  list:'M8 6h13|M8 12h13|M8 18h13|M3 6h.01|M3 12h.01|M3 18h.01',
  grid:'M3 3h7v7H3z|M14 3h7v7h-7z|M14 14h7v7h-7z|M3 14h7v7H3z',
  kanban:'M5 3h4v18H5z|M10 3h4v10h-4z|M15 3h4v14h-4z',
  arrowRight:'M5 12h14|m12 5 7 7-7 7',
  arrowLeft:'M19 12H5|m12 19-7-7 7-7',
  info:'c12 12 10|M12 16v-4|M12 8h.01',
  help:'c12 12 10|M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3|M12 17h.01',
  message:'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  target:'c12 12 10|c12 12 6|c12 12 2',
  award:'c12 8 6|M15.5 13 17 22l-5-3-5 3 1.5-9',
  sliders:'M4 21v-7|M4 10V3|M12 21v-9|M12 8V3|M20 21v-5|M20 12V3|M1 14h6|M9 8h6|M17 16h6',
  history:'M3 12a9 9 0 1 0 3-6.7L3 8|M3 3v5h5|M12 7v5l4 2',
  logout:'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4|m16 17 5-5-5-5|M21 12H9',
  sparkle:'M12 3v4|M12 17v4|M3 12h4|M17 12h4|m5.6 5.6 2.8 2.8|m15.6 15.6 2.8 2.8|m5.6 18.4 2.8-2.8|m15.6 8.4 2.8-2.8',
  save:'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z|M17 21v-8H7v8|M7 3v5h8',
  idcard:'M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z|c9 11 2|M6 16c.5-1.5 1.7-2 3-2s2.5.5 3 2|M15 10h4|M15 14h3',
  bank:'M3 21h18|M3 10h18|m12 3 9 5H3z|M5 10v11|M19 10v11|M9 10v11|M15 10v11',
  route:'c6 19 3|M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15|c18 5 3',
  zap:'M13 2 3 14h9l-1 8 10-12h-9z',
  pen:'M12 19l7-7 3 3-7 7z|M18 13l-1.5-7.5L2 2l3.5 14.5L13 18z|M2 2l7.6 7.6|c11 11 2',
  hand:'M18 11V6a2 2 0 0 0-4 0v5|M14 10V4a2 2 0 0 0-4 0v6|M10 10.5V6a2 2 0 0 0-4 0v8|M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.4l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15',
  inbox:'M22 12h-6l-2 3h-4l-2-3H2|M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z',
  printer:'M6 9V2h12v7|M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2|M6 14h12v8H6z',
  pause2:'c12 12 10|M10 15V9|M14 15V9',
  rocket:'M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9a2.2 2.2 0 0 0-2.9-.1z|m12 15-3-3a22 22 0 0 1 2-3.9A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22.4 22.4 0 0 1-4 2z|M9 12H4s.6-3 2-4c1.6-1.1 5 0 5 0|M12 15v5s3-.6 4-2c1.1-1.6 0-5 0-5',
};
function Icon({ n, s = 16, w = 2, c, style }) {
  const d = ICONS[n] || ICONS.info;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke={c || 'currentColor'} strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none', ...style }}>
      {d.split('|').map((p, i) => {
        if (p[0] === 'c') { const [cx, cy, r] = p.slice(1).split(' '); return <circle key={i} cx={cx} cy={cy} r={r} />; }
        return <path key={i} d={p} />;
      })}
    </svg>
  );
}

const TONES = { green: ['#e7f6ee', '#15965f'], blue: ['#e8f0fe', '#2f6bd8'], amber: ['#fff3df', '#d98200'], red: ['#fde9e9', '#cf3434'], purple: ['#f0ebff', '#6a46d8'], teal: ['#e0f5f5', '#0d8a8a'], gray: ['#eef1f4', '#5b6b78'], pink: ['#fdeaf3', '#c23b7a'] };

function IconCircle({ n, tone = 'green', s = 44, is = 20 }) {
  const [bg, fg] = TONES[tone] || TONES.green;
  return <div style={{ width: s, height: s, borderRadius: '50%', background: bg, color: fg, display: 'grid', placeItems: 'center', flex: 'none' }}><Icon n={n} s={is} /></div>;
}

const AV_COLORS = ['#15965f', '#2f6bd8', '#6a46d8', '#d97706', '#0d8a8a', '#c23b7a', '#3d5a80', '#7c6f2a'];
function Avatar({ name = '?', s = 30 }) {
  const ini = name.split(' ').map(x => x[0]).slice(0, 2).join('').toUpperCase();
  const h = [...name].reduce((a, c) => a + c.charCodeAt(0), 0);
  return <div className="av" style={{ width: s, height: s, fontSize: s * 0.38, background: AV_COLORS[h % AV_COLORS.length] }}>{ini}</div>;
}
function Emp({ name, sub, s = 30, onClick }) {
  return <div className="emp" onClick={onClick} style={onClick ? { cursor: 'pointer' } : null}><Avatar name={name} s={s} /><div><div className="n">{name}</div>{sub && <div className="s">{sub}</div>}</div></div>;
}

function Btn({ v = 'secondary', size, icon, iconR, children, className = '', ...p }) {
  return <button className={`btn ${v} ${size || ''} ${className}`} {...p}>{icon && <Icon n={icon} s={size === 'xs' ? 13 : 15} />}{children}{iconR && <Icon n={iconR} s={14} />}</button>;
}

const STATUS_TONE = {
  'Completed': 'green', 'Approved': 'green', 'Verified': 'green', 'Clear': 'green', 'Acknowledged': 'green', 'Active': 'green', 'Allocated': 'green', 'Done': 'green', 'Attended': 'green', 'Confirmed': 'green', 'Provisioned': 'green', 'Submitted': 'blue', 'Joined': 'green', 'Passed': 'green', 'Set Up': 'green', 'Ready': 'green', 'Accepted': 'green', 'Meets Expectations': 'green', 'Exceeds Expectations': 'green', 'Available': 'green',
  'In Progress': 'blue', 'Scheduled': 'blue', 'Initiated': 'blue', 'Under Review': 'blue', 'Sent': 'blue', 'Assigned': 'blue', 'Upcoming': 'blue', 'Pre-boarding': 'blue', 'Viewed': 'blue', 'Due': 'blue',
  'Pending': 'amber', 'Awaiting Approval': 'amber', 'Pending Approval': 'amber', 'Awaiting Documents': 'amber', 'Insufficient Info': 'amber', 'Not Started': 'gray', 'Draft': 'gray', 'Requested': 'amber', 'Needs Attention': 'amber', 'Due Soon': 'amber', 'Partially Verified': 'amber', 'Ready to Onboard': 'teal', 'Offer Accepted': 'teal', 'In Repair': 'amber',
  'Overdue': 'red', 'Rejected': 'red', 'Discrepancy': 'red', 'Failed': 'red', 'Returned': 'red', 'Withdrawn': 'red', 'No-show': 'red', 'Missed': 'red', 'Below Expectations': 'red', 'Revoked': 'red', 'At Risk': 'red',
  'On Hold': 'purple', 'Inactive': 'gray', 'Not Required': 'gray', 'Skipped': 'gray', 'Waived': 'gray', 'Retired': 'gray',
};
function Pill({ s, tone, dot, children }) {
  const t = tone || STATUS_TONE[s] || 'gray';
  return <span className={`pill ${t}`}>{dot && <i className="dot" />}{children || s}</span>;
}

function Field({ label, req, hint, err, children, className = '', style }) {
  return <div className={`fld ${className}`} style={style}>{label && <label>{label}{req && <span className="req">*</span>}</label>}{children}{err ? <div className="err">{err}</div> : hint ? <div className="hint">{hint}</div> : null}</div>;
}
function Inp({ bad, ...p }) { return <input className={`inp ${bad ? 'bad' : ''}`} {...p} />; }
function Sel({ bad, options = [], placeholder, value, onChange, ...p }) {
  return <select className={`inp ${bad ? 'bad' : ''}`} value={value ?? ''} onChange={e => onChange && onChange(e.target.value)} {...p}>
    {placeholder !== undefined && <option value="">{placeholder}</option>}
    {options.map(o => typeof o === 'object' ? <option key={o.value} value={o.value}>{o.label}</option> : <option key={o} value={o}>{o}</option>)}
  </select>;
}
function TA(p) { return <textarea className="inp" {...p} />; }
function Toggle({ on, onChange, disabled }) { return <button type="button" className={`tgl ${on ? 'on' : ''}`} onClick={() => !disabled && onChange(!on)} style={disabled ? { opacity: .5 } : null} />; }
function Check({ on, onChange, children, style }) {
  return <span className={`chk ${on ? 'on' : ''}`} onClick={() => onChange(!on)} style={style}><span className="bx">{on && <Icon n="check" s={12} w={3} />}</span>{children}</span>;
}
function Seg({ value, options, onChange }) {
  return <div className="seg">{options.map(o => { const v = typeof o === 'object' ? o.value : o; const l = typeof o === 'object' ? o.label : o; return <button key={v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{o.icon && <Icon n={o.icon} s={14} />}{l}</button>; })}</div>;
}
function ChipSel({ value = [], options, onChange, single }) {
  return <div className="chipsel">{options.map(o => { const on = single ? value === o : value.includes(o); return <span key={o} className={on ? 'on' : ''} onClick={() => single ? onChange(o) : onChange(on ? value.filter(x => x !== o) : [...value, o])}>{on && <Icon n="check" s={11} w={3} />}{o}</span>; })}</div>;
}
function Tabs({ tabs, value, onChange }) {
  return <div className="tabs">{tabs.map(t => <div key={t.id} className={`tab ${value === t.id ? 'on' : ''}`} onClick={() => onChange(t.id)}>{t.icon && <Icon n={t.icon} s={15} />}{t.label}{t.count !== undefined && <span className="cnt">{t.count}</span>}</div>)}</div>;
}
function FSel({ icon, label, value, options, onChange }) {
  return <div className="fsel">{icon && <span className="fi"><Icon n={icon} s={16} /></span>}<div style={{ flex: 1, minWidth: 0 }}><div className="ft">{label}</div>
    <select value={value} onChange={e => onChange(e.target.value)}><option value="">All</option>{options.map(o => <option key={o} value={o}>{o}</option>)}</select></div></div>;
}
function SearchBox({ value, onChange, placeholder = 'Search…', style }) {
  return <div className="searchbox" style={style}><Icon n="search" s={16} /><input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} />{value && <span style={{ cursor: 'pointer' }} onClick={() => onChange('')}><Icon n="x" s={14} /></span>}</div>;
}

/* Menu with outside click */
function Menu({ trigger, items, up, align = 'right' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef();
  useEffect(() => { if (!open) return; const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, [open]);
  return <div className="menuw" ref={ref}>
    <span onClick={e => { e.stopPropagation(); setOpen(o => !o); }}>{trigger}</span>
    {open && <div className={`menu ${up ? 'up' : ''}`} style={align === 'left' ? { left: 0, right: 'auto' } : null}>
      {items.filter(Boolean).map((it, i) => it === '-' ? <div key={i} className="msep" /> :
        <div key={i} className={`mi ${it.danger ? 'red' : ''} ${it.disabled ? 'dis' : ''}`} onClick={e => { e.stopPropagation(); setOpen(false); it.onClick && it.onClick(); }}><Icon n={it.icon || 'chevRight'} s={15} />{it.label}</div>)}
    </div>}
  </div>;
}
function RowMenu({ items, up }) { return <Menu up={up} items={items} trigger={<button className="btn xs secondary" style={{ padding: '0 7px' }}><Icon n="more" s={15} /></button>} />; }

/* Modal & Drawer */
function Modal({ title, sub, icon, onClose, children, footer, w = 560 }) {
  useEffect(() => { const h = e => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, []);
  return createPortal(<div className="ov" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <div className="modal" style={{ maxWidth: w }}>
      <div className="mh">{icon && <IconCircle n={icon} s={38} is={18} />}<div style={{ flex: 1 }}><h3>{title}</h3>{sub && <p>{sub}</p>}</div><button className="iconbtn" onClick={onClose}><Icon n="x" s={18} /></button></div>
      <div className="mb">{children}</div>
      {footer && <div className="mf">{footer}</div>}
    </div></div>, document.body);
}
function Drawer({ title, sub, icon, onClose, children, footer, w = 760, head }) {
  useEffect(() => { const h = e => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, []);
  return createPortal(<div className="ov dr" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <div className="drawer" style={{ maxWidth: w }}>
      <div className="mh">{head || <>{icon && <IconCircle n={icon} s={38} is={18} />}<div style={{ flex: 1 }}><h3>{title}</h3>{sub && <p>{sub}</p>}</div></>}<button className="iconbtn" onClick={onClose}><Icon n="x" s={18} /></button></div>
      <div className="mb">{children}</div>
      {footer && <div className="mf">{footer}</div>}
    </div></div>, document.body);
}
function Confirm({ title, msg, okLabel = 'Confirm', danger, onOk, onClose, withReason, reasonLabel = 'Reason' }) {
  const [r, setR] = useState(''); const [err, setErr] = useState('');
  return <Modal title={title} icon={danger ? 'alert' : 'help'} onClose={onClose} w={440} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn v={danger ? 'dangerS' : 'primary'} onClick={() => { if (withReason && !r.trim()) { setErr(reasonLabel + ' is required'); return; } onOk(r); onClose(); }}>{okLabel}</Btn></>}>
    <p style={{ color: 'var(--ink2)', lineHeight: 1.55 }}>{msg}</p>
    {withReason && <Field label={reasonLabel} req err={err} className="mt12"><TA value={r} onChange={e => { setR(e.target.value); setErr(''); }} placeholder="Add a short note for the audit trail…" /></Field>}
  </Modal>;
}

/* Toasts */
let _toastSet = null;
function toast(msg, type = 'ok') { _toastSet && _toastSet(t => [...t, { id: Math.random(), msg, type }]); }
function Toasts() {
  const [list, setList] = useState([]);
  useEffect(() => { _toastSet = setList; return () => { if (_toastSet === setList) _toastSet = null; }; }, []);
  useEffect(() => { if (!list.length) return; const t = setTimeout(() => setList(l => l.slice(1)), 3200); return () => clearTimeout(t); }, [list]);
  return <div className="toasts">{list.map(t => <div key={t.id} className={`toast ${t.type}`}><span className="ti"><Icon n={t.type === 'err' ? 'x' : t.type === 'info' ? 'info' : 'check'} s={14} w={3} /></span>{t.msg}</div>)}</div>;
}

/* Table with pagination + sorting */
function DataTable({ cols, rows, pageSize = 8, onRow, empty = 'No records match your filters', rowKey = 'id', selectable, selected = [], onSelect, dense }) {
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState(null);
  useEffect(() => setPage(1), [rows.length]);
  let data = rows;
  if (sort) { const c = cols.find(c => c.k === sort.k); const g = c.sortVal || (r => r[c.k]); data = [...rows].sort((a, b) => { const x = g(a), y = g(b); return (x > y ? 1 : x < y ? -1 : 0) * sort.d; }); }
  const pages = Math.max(1, Math.ceil(data.length / pageSize));
  const shown = data.slice((page - 1) * pageSize, page * pageSize);
  const allSel = selectable && shown.length && shown.every(r => selected.includes(r[rowKey]));
  return <div>
    <div className="tw"><table className="t">
      <thead><tr>
        {selectable && <th style={{ width: 34 }}><Check on={allSel} onChange={v => onSelect(v ? [...new Set([...selected, ...shown.map(r => r[rowKey])])] : selected.filter(x => !shown.find(r => r[rowKey] === x)))} /></th>}
        {cols.map(c => <th key={c.k} style={{ width: c.w, cursor: c.nosort ? 'default' : 'pointer', textAlign: c.align }} onClick={() => !c.nosort && setSort(s => s && s.k === c.k ? { k: c.k, d: -s.d } : { k: c.k, d: 1 })}>
          <span className="row" style={{ gap: 4, display: 'inline-flex' }}>{c.label}{!c.nosort && <Icon n={sort && sort.k === c.k ? (sort.d > 0 ? 'chevUp' : 'chevDown') : 'chevDown'} s={11} c={sort && sort.k === c.k ? '#15965f' : '#b5c2cc'} />}</span></th>)}
      </tr></thead>
      <tbody>
        {shown.map(r => <tr key={r[rowKey]} className={`${onRow ? 'clk' : ''} ${selected.includes(r[rowKey]) ? 'sel' : ''}`} onClick={() => onRow && onRow(r)}>
          {selectable && <td onClick={e => e.stopPropagation()}><Check on={selected.includes(r[rowKey])} onChange={v => onSelect(v ? [...selected, r[rowKey]] : selected.filter(x => x !== r[rowKey]))} /></td>}
          {cols.map(c => <td key={c.k} style={{ textAlign: c.align, padding: dense ? '7px 12px' : null }} onClick={c.stop ? e => e.stopPropagation() : undefined}>{c.r ? c.r(r) : r[c.k]}</td>)}
        </tr>)}
        {!shown.length && <tr><td colSpan={cols.length + (selectable ? 1 : 0)}><div className="empty"><div className="ei"><Icon n="inbox" s={24} /></div>{empty}</div></td></tr>}
      </tbody>
    </table></div>
    <div className="tfoot">
      <span>Showing {data.length ? (page - 1) * pageSize + 1 : 0} to {Math.min(page * pageSize, data.length)} of {data.length} entries</span>
      <span className="sp" />
      <div className="pg">
        <button disabled={page === 1} onClick={() => setPage(p => p - 1)}><Icon n="chevLeft" s={14} /></button>
        {Array.from({ length: pages }, (_, i) => i + 1).map(p => <button key={p} className={p === page ? 'on' : ''} onClick={() => setPage(p)}>{p}</button>)}
        <button disabled={page === pages} onClick={() => setPage(p => p + 1)}><Icon n="chevRight" s={14} /></button>
      </div>
    </div>
  </div>;
}

/* Charts */
function Donut({ pct, s = 90, sw = 10, color = '#15965f', label, segs }) {
  const r = (s - sw) / 2, C = 2 * Math.PI * r;
  let off = 0;
  return <div style={{ position: 'relative', width: s, height: s, flex: 'none' }}>
    <svg width={s} height={s} style={{ transform: 'rotate(-90deg)' }}>
      <circle cx={s / 2} cy={s / 2} r={r} fill="none" stroke="#edf1f4" strokeWidth={sw} />
      {segs ? segs.map((g, i) => { const len = C * g.v / 100; const el = <circle key={i} cx={s / 2} cy={s / 2} r={r} fill="none" stroke={g.c} strokeWidth={sw} strokeDasharray={`${len} ${C}`} strokeDashoffset={-off} />; off += len; return el; })
        : <circle cx={s / 2} cy={s / 2} r={r} fill="none" stroke={color} strokeWidth={sw} strokeDasharray={`${C * pct / 100} ${C}`} strokeLinecap="round" style={{ transition: 'stroke-dasharray .6s' }} />}
    </svg>
    <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', textAlign: 'center' }}><div><div style={{ fontWeight: 800, fontSize: s * 0.22, lineHeight: 1 }}>{Math.round(segs ? segs[0].v : pct)}%</div>{label && <div style={{ fontSize: 10, color: 'var(--mut)', marginTop: 2 }}>{label}</div>}</div></div>
  </div>;
}
function Bars({ data, h = 150, color = '#22b573', onBar }) {
  const max = Math.max(...data.map(d => d.v), 1);
  return <div style={{ display: 'flex', alignItems: 'flex-end', gap: 14, height: h + 40, padding: '0 4px' }}>
    {data.map(d => <div key={d.l} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, cursor: onBar ? 'pointer' : 'default' }} onClick={() => onBar && onBar(d)}>
      <div style={{ fontWeight: 800, fontSize: 12.5 }}>{d.v}</div>
      <div style={{ width: '100%', maxWidth: 56, height: Math.max(4, d.v / max * h), background: `linear-gradient(180deg, ${d.c || color}, ${d.c || color}cc)`, borderRadius: '6px 6px 2px 2px', transition: 'height .5s' }} />
      <div style={{ fontSize: 11, color: 'var(--ink2)', fontWeight: 500, whiteSpace: 'nowrap' }}>{d.l}</div>
    </div>)}
  </div>;
}
function LineChart({ pts, labels, h = 130, w = 300, color = '#15965f' }) {
  const max = 100, px = (i) => 30 + i * ((w - 40) / (pts.length - 1)), py = v => 10 + (h - 30) * (1 - v / max);
  const d = pts.map((v, i) => `${i ? 'L' : 'M'}${px(i)},${py(v)}`).join(' ');
  return <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: 'block' }}>
    {[0, 25, 50, 75, 100].map(g => <g key={g}><line x1={30} x2={w - 6} y1={py(g)} y2={py(g)} stroke="#eef2f5" /><text x={2} y={py(g) + 3} fontSize={8.5} fill="#7b8a96">{g}%</text></g>)}
    <path d={d + ` L${px(pts.length - 1)},${py(0)} L${px(0)},${py(0)} Z`} fill={color} opacity={.08} />
    <path d={d} fill="none" stroke={color} strokeWidth={2.2} />
    {pts.map((v, i) => <g key={i}><circle cx={px(i)} cy={py(v)} r={4} fill="#fff" stroke={color} strokeWidth={2} /><text x={px(i)} y={h - 4} fontSize={9} textAnchor="middle" fill="#56656f">{labels[i]}</text></g>)}
  </svg>;
}
function PBar({ v, color }) {
  const c = color || (v >= 100 ? '#15965f' : v >= 70 ? '#22b573' : v >= 40 ? '#f0a020' : '#e04848');
  return <div className="row" style={{ gap: 8 }}><div className="pbar"><i style={{ width: v + '%', background: c }} /></div><span className="sb sm" style={{ width: 34, textAlign: 'right' }}>{v}%</span></div>;
}

/* Page frame */
function PageHead({ crumbs = [], icon, title, sub, right }) {
  return <>
    <div className="crumbs"><Icon n="home" s={13} /><a onClick={() => window.__nav && window.__nav('dashboard')}>Home</a><Icon n="chevRight" s={12} /><a onClick={() => window.__nav && window.__nav('dashboard')}>Onboarding</a>{crumbs.map((c, i) => <Fragment key={i}><Icon n="chevRight" s={12} /><b>{c}</b></Fragment>)}</div>
    <div className="ph">{icon && <div className="ic"><Icon n={icon} s={24} /></div>}<div><h1>{title}</h1>{sub && <p>{sub}</p>}</div><div className="rt">{right}</div></div>
  </>;
}
function Card({ title, icon, dark, action, children, pad = true, style, className = '' }) {
  return <div className={`card ${className}`} style={style}>
    {title && <div className={`ch ${dark ? 'dark' : ''}`}>{icon && (dark ? <span className="ic2"><Icon n={icon} s={14} /></span> : <Icon n={icon} s={16} c="#15965f" />)}{title}{action && <span className="ca">{action}</span>}</div>}
    <div className={pad ? 'cb' : ''}>{children}</div>
  </div>;
}
function Kpi({ icon, tone, v, l, onClick }) {
  return <div className="kpi" onClick={onClick}><div className="kic" style={{ background: TONES[tone][0], color: TONES[tone][1] }}><Icon n={icon} s={21} /></div><div className="v">{v}</div><div className="l">{l}</div></div>;
}
function Kpi2({ icon, tone, v, l, onClick }) {
  return <div className="kpi2" style={{ '--acc': TONES[tone][1] }} onClick={onClick}><div className="kic" style={{ background: TONES[tone][0], color: TONES[tone][1] }}><Icon n={icon} s={23} /></div><div><div className="l">{l}</div><div className="v">{v}</div></div></div>;
}
/* "How this screen works" strip — explains process & ownership */
function HowTo({ title = 'How this works', steps, storageKey }) {
  const k = 'ob_howto_' + (storageKey || title);
  const [open, setOpen] = useState(() => localStorage.getItem(k) !== '0');
  return <div className="howto">
    <div className="hh" onClick={() => { setOpen(!open); localStorage.setItem(k, open ? '0' : '1'); }}><Icon n="route" s={16} />{title}<span className="sp" /><span className="xs mut sb">{open ? 'Hide' : 'Show'}</span><Icon n={open ? 'chevUp' : 'chevDown'} s={14} /></div>
    {open && <div className="flow">{steps.map((s, i) => <div className="fstep" key={i}><div className="fb"><b>{i + 1}. {s.t}</b><span>{s.d}</span>{s.who && <div><span className="who">{s.who}</span></div>}</div>{i < steps.length - 1 && <span className="ar"><Icon n="arrowRight" s={16} /></span>}</div>)}</div>}
  </div>;
}
function Empty({ icon = 'inbox', title, sub, action }) {
  return <div className="empty"><div className="ei"><Icon n={icon} s={24} /></div><div className="sb" style={{ color: 'var(--ink)' }}>{title}</div>{sub && <div className="sm mt8">{sub}</div>}{action && <div className="mt12">{action}</div>}</div>;
}
function Stepper({ steps, cur, onStep, maxReached }) {
  return <div className="stepper">{steps.map((s, i) => <div key={i} className={`stp ${i < cur ? 'done' : i === cur ? 'cur' : ''} ${onStep && i <= (maxReached ?? cur) ? 'clickable' : ''}`} onClick={() => onStep && i <= (maxReached ?? cur) && onStep(i)}>
    <div className="c">{i < cur ? <Icon n="check" s={15} w={3} /> : i + 1}</div><div className="lb">{s}</div></div>)}</div>;
}

/* Export */
function exportData(rows, cols, name, fmt) {
  const head = cols.map(c => c.label);
  const vals = rows.map(r => cols.map(c => { const v = c.x ? c.x(r) : r[c.k]; return v == null ? '' : String(v); }));
  const stamp = new Date().toISOString().slice(0, 10);
  const fn = `${name.replace(/\s+/g, '_')}_${stamp}`;
  const dl = (blob, ext) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${fn}.${ext}`; document.body.appendChild(a); a.click(); a.remove(); };
  if (fmt === 'CSV') { const esc = s => `"${s.replace(/"/g, '""')}"`; dl(new Blob([[head, ...vals].map(r => r.map(esc).join(',')).join('\n')], { type: 'text/csv' }), 'csv'); }
  else if (fmt === 'Excel') {
    const html = `<html><head><meta charset="utf-8"></head><body><table border="1"><tr>${head.map(h => `<th style="background:#17344b;color:#fff">${h}</th>`).join('')}</tr>${vals.map(r => `<tr>${r.map(v => `<td>${v}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
    dl(new Blob([html], { type: 'application/vnd.ms-excel' }), 'xls');
  } else {
    const w = window.open('', '_blank'); if (!w) { toast('Allow pop-ups to export PDF', 'err'); return; }
    w.document.write(`<html><head><title>${name}</title><style>body{font-family:Arial;padding:24px;color:#16242f}h2{margin:0 0 4px}p{color:#6b7b88;margin:0 0 16px;font-size:12px}table{border-collapse:collapse;width:100%;font-size:11px}th{background:#17344b;color:#fff;text-align:left;padding:7px}td{border-bottom:1px solid #e2e8ed;padding:7px}</style></head><body><h2>3Boxes HRMS — ${name}</h2><p>Generated ${new Date().toLocaleString()} · ${rows.length} records</p><table><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr>${vals.map(r => `<tr>${r.map(v => `<td>${v}</td>`).join('')}</tr>`).join('')}</table><script>setTimeout(()=>print(),300)<\/script></body></html>`);
    w.document.close();
  }
  toast(`${name} exported as ${fmt}`);
}
function ExportBtn({ rows, cols, name, size = 'sm' }) {
  return <Menu items={[{ label: 'Excel (.xls)', icon: 'grid', onClick: () => exportData(rows, cols, name, 'Excel') }, { label: 'CSV (.csv)', icon: 'file', onClick: () => exportData(rows, cols, name, 'CSV') }, { label: 'PDF (print)', icon: 'printer', onClick: () => exportData(rows, cols, name, 'PDF') }]}
    trigger={<Btn size={size} icon="download" iconR="chevDown">Export</Btn>} />;
}

/* Validation helper */
function validate(obj, rules) {
  const e = {};
  Object.entries(rules).forEach(([k, r]) => {
    const v = obj[k];
    if (r.req && (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length))) e[k] = (r.label || 'This field') + ' is required';
    else if (r.email && v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) e[k] = 'Enter a valid email address';
    else if (r.phone && v && !/^[6-9]\d{9}$/.test(String(v).replace(/\D/g, '').slice(-10))) e[k] = 'Enter a valid 10-digit mobile number';
    else if (r.url && v && !/^https?:\/\/\S+\.\S+/.test(v)) e[k] = 'Enter a valid meeting URL (https://…)';
    else if (r.min !== undefined && v !== '' && +v < r.min) e[k] = `Must be at least ${r.min}`;
    else if (r.pattern && v && !r.pattern.test(v)) e[k] = r.msg || 'Invalid format';
    else if (r.fn) { const m = r.fn(v, obj); if (m) e[k] = m; }
  });
  return e;
}

export { Icon, IconCircle, TONES, Avatar, Emp, Btn, Pill, STATUS_TONE, Field, Inp, Sel, TA, Toggle, Check, Seg, ChipSel, Tabs, FSel, SearchBox, Menu, RowMenu, Modal, Drawer, Confirm, toast, Toasts, DataTable, Donut, Bars, LineChart, PBar, PageHead, Card, Kpi, Kpi2, HowTo, Empty, Stepper, exportData, ExportBtn, validate };
