'use client';

/* Ported 1:1 from the approved Genspark prototype — do not hand-edit formatting. */
/* eslint-disable react/no-unescaped-entities, react-hooks/exhaustive-deps, react-hooks/static-components, react-hooks/set-state-in-effect, react-hooks/immutability, react-hooks/globals, @typescript-eslint/no-unused-vars */
import { useState, useEffect } from 'react';
import { Field, Check, toast, Card } from './ob-ui';
import { getAuthHeaders } from '@/lib/token-storage';
import { useCompanyContextStore } from '@/store/companyContextStore';

/* ===== Onboarding data store + workflow engine ===== */
/* TODAY is LIVE: real current date (was hardcoded '2026-12-17' in the
   prototype). Reassigned by OB.hydrateLive() when real server state lands;
   ESM live bindings make every importer see the update instantly. */
let TODAY = (typeof window !== 'undefined' && localStorage.getItem('ob_live_today')) || new Date().toISOString().slice(0, 10);
const D = s => new Date(s + 'T00:00:00');
const addDays = (s, n) => { const d = D(s); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const diffDays = (a, b) => Math.round((D(a) - D(b)) / 86400000);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtD = s => { if (!s) return '—'; const d = D(s); return `${String(d.getDate()).padStart(2, '0')} ${MON[d.getMonth()]} ${d.getFullYear()}`; };
const fmtDS = s => { if (!s) return '—'; const d = D(s); return `${String(d.getDate()).padStart(2, '0')} ${MON[d.getMonth()]}`; };
const nowStamp = () => `${fmtD(TODAY)}, ${new Date().toTimeString().slice(0, 5)}`;
const inr = n => '₹' + Math.round(n).toLocaleString('en-IN');

const DEPTS = ['Engineering', 'Product', 'Marketing', 'Sales', 'HR', 'Finance', 'Operations'];
const LOCATIONS = ['Bengaluru', 'Hyderabad', 'Pune', 'Mumbai', 'Remote'];
const EMP_TYPES = ['Full-time', 'Contract', 'Intern'];
const COMPANIES = ['TechNova Solutions', 'TechNova Labs'];
const PHASES = ['Pre-boarding', 'Day 1', 'Week 1', 'Month 1', 'Month 2–3'];
const OWNER_ROLES = ['HR', 'IT', 'Reporting Manager', 'Buddy', 'Payroll', 'Facilities', 'New Joiner'];
const CATS = ['Documents', 'BGV', 'IT & Assets', 'Payroll', 'Policy', 'Training', 'Manager & Buddy', 'Review', 'General'];
/* Store ↔ server vocabulary for template tasks — the exact inverse of the
   CAT_MAP / OWNER_MAP used by /api/genspark-onboarding/list-actions, so a
   template saved from the module round-trips through OnboardingTemplatePackage
   and hydrates back with the same labels. */
const GO_CAT_OUT = { 'Documents': 'hr_docs', 'BGV': 'bgv', 'IT & Assets': 'it_setup', 'Payroll': 'payroll_setup', 'Policy': 'compliance', 'Training': 'training', 'Manager & Buddy': 'buddy_setup', 'Review': 'follow_up', 'General': 'general' };
const GO_CAT_IN = { 'hr_docs': 'Documents', 'documentation': 'Documents', 'document': 'Documents', 'bgv': 'BGV', 'it_setup': 'IT & Assets', 'project_allocation': 'IT & Assets', 'payroll_setup': 'Payroll', 'finance': 'Payroll', 'compliance': 'Policy', 'training': 'Training', 'introduction': 'Training', 'buddy_setup': 'Manager & Buddy', 'follow_up': 'Review', 'checkin': 'Review', 'review': 'Review' };
const GO_OWNER_OUT = { 'HR': 'hr', 'IT': 'it', 'Reporting Manager': 'manager', 'Buddy': 'buddy', 'Payroll': 'finance', 'Facilities': 'hr', 'New Joiner': 'employee' };
const GO_OWNER_IN = { 'hr': 'HR', 'trainer': 'HR', 'it': 'IT', 'manager': 'Reporting Manager', 'buddy': 'Buddy', 'finance': 'Payroll', 'payroll': 'Payroll', 'employee': 'New Joiner' };
const MODULE_KEYS = {
  docs_submit: { label: 'All mandatory documents submitted', page: 'bgv', mod: 'Documents & BGV' },
  docs: { label: 'All mandatory documents verified', page: 'bgv', mod: 'Documents & BGV' },
  bgv: { label: 'BGV case closed as Clear', page: 'bgv', mod: 'Documents & BGV' },
  it: { label: 'IT account request marked Provisioned', page: 'assets', mod: 'Assets & IT' },
  asset: { label: 'Laptop / asset allocated & acknowledged', page: 'assets', mod: 'Assets & IT' },
  payroll: { label: 'Payroll setup approved', page: 'payroll', mod: 'Payroll Setup' },
  buddy: { label: 'Reporting manager & buddy assigned', page: 'buddy', mod: 'Manager & Buddy' },
  policy: { label: 'All assigned policies acknowledged', page: 'policy', mod: 'Policy Acknowledgement' },
  induction: { label: 'All assigned induction sessions attended', page: 'training', mod: 'Training & Induction' },
  r30: { label: '30-day review submitted', page: 'reviews', mod: 'Follow-up Reviews' },
  r60: { label: '60-day review submitted', page: 'reviews', mod: 'Follow-up Reviews' },
  r90: { label: '90-day review submitted', page: 'reviews', mod: 'Follow-up Reviews' },
};
const phaseOf = off => off < 0 ? 'Pre-boarding' : off === 0 ? 'Day 1' : off <= 7 ? 'Week 1' : off <= 30 ? 'Month 1' : 'Month 2–3';

const PEOPLE = {
  managers: [
    { name: 'Rahul Mehta', dept: 'Engineering', title: 'Engineering Manager' }, { name: 'Sneha Iyer', dept: 'Product', title: 'Head of Product' },
    { name: 'Deepak Rao', dept: 'Marketing', title: 'Marketing Manager' }, { name: 'Karthik Menon', dept: 'Sales', title: 'Regional Sales Manager' },
    { name: 'Anil Sharma', dept: 'HR', title: 'HR Business Partner' }, { name: 'Manish Gupta', dept: 'Finance', title: 'Finance Controller' },
    { name: 'Lakshmi Pillai', dept: 'Operations', title: 'Operations Manager' },
  ],
  hr: ['Meera Bansal', 'Anil Sharma', 'Divya Kulkarni'],
  it: ['Ramesh K', 'Suresh B', 'Joseph Mathew'],
  payroll: ['Kavya Nair', 'Manish Gupta'],
  facilities: ['Suresh B'],
};
const BUDDY_POOL = [
  { name: 'Aman Verma', dept: 'Engineering', title: 'Senior Software Engineer', tenure: '3.2 yrs', cap: 2, active: true, rating: 4.8 },
  { name: 'Nikhil Bose', dept: 'Engineering', title: 'Tech Lead', tenure: '4.5 yrs', cap: 2, active: true, rating: 4.6 },
  { name: 'Varun Shah', dept: 'Engineering', title: 'Software Engineer II', tenure: '2.1 yrs', cap: 1, active: true, rating: 4.4 },
  { name: 'Vikram Singh', dept: 'Product', title: 'Senior Product Manager', tenure: '2.8 yrs', cap: 2, active: true, rating: 4.7 },
  { name: 'Neha Das', dept: 'Marketing', title: 'Content Lead', tenure: '2.4 yrs', cap: 2, active: true, rating: 4.5 },
  { name: 'Riya Kapoor', dept: 'Sales', title: 'Account Executive', tenure: '1.9 yrs', cap: 2, active: true, rating: 4.3 },
  { name: 'Pooja Singh', dept: 'HR', title: 'HR Generalist', tenure: '3.0 yrs', cap: 2, active: true, rating: 4.9 },
  { name: 'Sakshi Khan', dept: 'Finance', title: 'Senior Accountant', tenure: '2.6 yrs', cap: 1, active: true, rating: 4.4 },
  { name: 'Tara Mehra', dept: 'Operations', title: 'Operations Analyst', tenure: '1.7 yrs', cap: 2, active: false, rating: 4.2 },
];

const DOC_TYPES = [
  { name: 'Signed Offer Letter', mand: true }, { name: 'PAN Card', mand: true }, { name: 'Aadhaar Card', mand: true },
  { name: 'Educational Certificates', mand: true }, { name: 'Previous Employment – Relieving Letter', mand: true },
  { name: 'Last 3 Months Payslips', mand: false }, { name: 'Passport-size Photograph', mand: true }, { name: 'Cancelled Cheque / Bank Proof', mand: true },
];
const BGV_CHECKS = ['Identity', 'Address', 'Education', 'Employment', 'Criminal Record', 'Reference'];
const BGV_VENDORS = ['AuthBridge', 'SpringVerify', 'IDfy', 'In-house HR'];
const PLATFORMS = ['Microsoft Teams', 'Zoom', 'Google Meet', 'Other'];

const T = (title, cat, offset, owner, o = {}) => ({ title, cat, offset, owner, mandatory: o.m !== false, approval: !!o.a, approver: o.a || '', key: o.k || '' });
const BASE_TASKS = [
  T('Send welcome email & activate joiner portal', 'General', -10, 'HR', { m: false }),
  T('Submit joining documents', 'Documents', -7, 'New Joiner', { k: 'docs_submit' }),
  T('Verify joining documents', 'Documents', -5, 'HR', { k: 'docs' }),
  T('Complete background verification (BGV)', 'BGV', -3, 'HR', { k: 'bgv' }),
  T('Assign reporting manager & buddy', 'Manager & Buddy', -3, 'HR', { k: 'buddy' }),
  T('Provision email, system & application access', 'IT & Assets', -2, 'IT', { k: 'it' }),
  T('Allocate laptop & accessories', 'IT & Assets', -1, 'IT', { k: 'asset' }),
  T('Prepare workstation, ID card & access badge', 'General', -1, 'Facilities', { m: false }),
  T('Day-1 welcome & team introduction', 'Manager & Buddy', 0, 'Reporting Manager'),
  T('Attend company induction programme', 'Training', 2, 'New Joiner', { k: 'induction' }),
  T('Acknowledge mandatory company policies', 'Policy', 3, 'New Joiner', { k: 'policy' }),
  T('Week-1 buddy check-in', 'Manager & Buddy', 5, 'Buddy', { m: false }),
  T('Payroll, bank & statutory setup', 'Payroll', 5, 'Payroll', { k: 'payroll' }),
  T('Share role goals & 30-60-90 day plan', 'Manager & Buddy', 7, 'Reporting Manager', { a: 'HR Manager' }),
  T('30-day follow-up review', 'Review', 30, 'Reporting Manager', { k: 'r30' }),
  T('60-day follow-up review', 'Review', 60, 'Reporting Manager', { k: 'r60' }),
  T('90-day review & probation recommendation', 'Review', 90, 'Reporting Manager', { k: 'r90', a: 'HR Manager' }),
];
const withIds = (arr, p) => arr.map((t, i) => ({ ...t, id: p + (i + 1) }));
const SEED_TEMPLATES = [
  { id: 'TPL-001', name: 'Standard Onboarding – Full-time', desc: 'Default journey for all full-time hires across departments.', depts: [], types: ['Full-time'], locations: [], duration: 90, active: true, isDefault: true, buddy: true, reviews: [30, 60, 90], bgvPkg: ['Identity', 'Address', 'Education', 'Employment', 'Criminal Record'], docs: DOC_TYPES.map(d => d.name), policies: ['POL-01', 'POL-02', 'POL-03', 'POL-04', 'POL-05'], sessions: ['TRN-01', 'TRN-02', 'TRN-03'], tasks: withIds(BASE_TASKS, 'a'), updated: '2026-11-02', by: 'Meera Bansal' },
  { id: 'TPL-002', name: 'Engineering Onboarding', desc: 'Adds dev environment setup and an engineering bootcamp to the standard journey.', depts: ['Engineering'], types: ['Full-time'], locations: [], duration: 90, active: true, buddy: true, reviews: [30, 60, 90], bgvPkg: ['Identity', 'Address', 'Education', 'Employment', 'Criminal Record'], docs: DOC_TYPES.map(d => d.name), policies: ['POL-01', 'POL-02', 'POL-03', 'POL-04', 'POL-05', 'POL-06'], sessions: ['TRN-01', 'TRN-02', 'TRN-03', 'TRN-05'],
    tasks: withIds([...BASE_TASKS.slice(0, 8), T('Set up dev environment, Git & Jira access', 'IT & Assets', 1, 'IT'), ...BASE_TASKS.slice(8, 13), T('Complete engineering bootcamp', 'Training', 10, 'New Joiner'), ...BASE_TASKS.slice(13)], 'b'), updated: '2026-10-21', by: 'Meera Bansal' },
  { id: 'TPL-003', name: 'Sales & Field Onboarding', desc: 'CRM access, territory mapping and product certification for sales roles.', depts: ['Sales'], types: ['Full-time'], locations: [], duration: 60, active: true, buddy: true, reviews: [30, 60], bgvPkg: ['Identity', 'Address', 'Employment', 'Criminal Record'], docs: DOC_TYPES.map(d => d.name), policies: ['POL-01', 'POL-02', 'POL-03', 'POL-07'], sessions: ['TRN-01', 'TRN-02', 'TRN-04'],
    tasks: withIds([...BASE_TASKS.slice(0, 13), T('CRM access & territory mapping', 'IT & Assets', 2, 'Reporting Manager'), T('Product certification', 'Training', 14, 'New Joiner'), BASE_TASKS[14], BASE_TASKS[15]], 'c'), updated: '2026-09-14', by: 'Anil Sharma' },
  { id: 'TPL-004', name: 'Intern / Trainee', desc: 'Lightweight 45-day plan for interns with a single 30-day review.', depts: [], types: ['Intern'], locations: [], duration: 45, active: true, buddy: true, reviews: [30], bgvPkg: ['Identity', 'Education'], docs: ['Signed Offer Letter', 'PAN Card', 'Aadhaar Card', 'Educational Certificates', 'Passport-size Photograph', 'Cancelled Cheque / Bank Proof'], policies: ['POL-01', 'POL-02', 'POL-03'], sessions: ['TRN-01', 'TRN-02'],
    tasks: withIds([...BASE_TASKS.slice(0, 7), ...BASE_TASKS.slice(8, 14), BASE_TASKS[14]], 'd'), updated: '2026-08-30', by: 'Meera Bansal' },
  { id: 'TPL-005', name: 'Contract Staff (Legacy)', desc: 'Older contractor checklist — kept for reference.', depts: [], types: ['Contract'], locations: [], duration: 30, active: false, buddy: false, reviews: [30], bgvPkg: ['Identity'], docs: ['Signed Offer Letter', 'PAN Card', 'Aadhaar Card'], policies: ['POL-01', 'POL-03'], sessions: ['TRN-01'], tasks: withIds(BASE_TASKS.slice(1, 7), 'e'), updated: '2026-03-11', by: 'Anil Sharma' },
];

const SEED_POLICIES = [
  { id: 'POL-01', name: 'Code of Conduct', cat: 'Ethics', ver: 'v3.2', eff: '2026-04-01', mand: true, sign: true, due: 3, applies: 'All Employees', status: 'Active', desc: 'Expected behaviour, conflicts of interest and reporting channels.', file: 'Code_of_Conduct_v3.2.pdf', pages: 14 },
  { id: 'POL-02', name: 'Prevention of Sexual Harassment (POSH)', cat: 'Compliance', ver: 'v2.0', eff: '2026-01-15', mand: true, sign: true, due: 3, applies: 'All Employees', status: 'Active', desc: 'POSH Act 2013 policy, Internal Committee and complaint process.', file: 'POSH_Policy_v2.pdf', pages: 9 },
  { id: 'POL-03', name: 'IT Acceptable Use & Information Security', cat: 'IT & Security', ver: 'v4.1', eff: '2026-06-01', mand: true, sign: true, due: 5, applies: 'All Employees', status: 'Active', desc: 'Use of company devices, passwords, data classification and incident reporting.', file: 'IT_AUP_v4.1.pdf', pages: 11 },
  { id: 'POL-04', name: 'Confidentiality & NDA', cat: 'Legal', ver: 'v1.4', eff: '2025-11-01', mand: true, sign: true, due: 3, applies: 'All Employees', status: 'Active', desc: 'Non-disclosure of proprietary and client information.', file: 'NDA_v1.4.pdf', pages: 4 },
  { id: 'POL-05', name: 'Leave & Attendance Policy', cat: 'HR', ver: 'v2.3', eff: '2026-01-01', mand: false, sign: false, due: 7, applies: 'All Employees', status: 'Active', desc: 'Leave types, accrual, holidays and attendance rules.', file: 'Leave_Policy_v2.3.pdf', pages: 8 },
  { id: 'POL-06', name: 'Secure Coding & Source Code Policy', cat: 'IT & Security', ver: 'v1.1', eff: '2026-05-10', mand: true, sign: true, due: 7, applies: 'Engineering', status: 'Active', desc: 'Repository access, code review and secret management.', file: 'Secure_Coding_v1.1.pdf', pages: 6 },
  { id: 'POL-07', name: 'Travel & Expense Policy', cat: 'Finance', ver: 'v2.0', eff: '2026-02-01', mand: false, sign: false, due: 10, applies: 'Sales', status: 'Active', desc: 'Travel booking, per diem and expense claims.', file: 'Travel_Expense_v2.pdf', pages: 7 },
  { id: 'POL-08', name: 'Remote Work Policy', cat: 'HR', ver: 'v0.9', eff: '2027-01-01', mand: false, sign: true, due: 7, applies: 'All Employees', status: 'Draft', desc: 'Eligibility and expectations for remote and hybrid work.', file: 'Remote_Work_v0.9.pdf', pages: 5 },
];

const SEED_SESSIONS = [
  { id: 'TRN-01', title: 'Company Orientation – Welcome to TechNova', type: 'Induction', mode: 'In-person', date: '2026-12-21', time: '10:00', dur: 120, trainer: 'Meera Bansal', venue: 'Bengaluru HQ – Board Room 3F', platform: '', link: '', cap: 25, mand: true, att: {} },
  { id: 'TRN-02', title: 'HR Policies, Benefits & Payroll Walkthrough', type: 'Induction', mode: 'Virtual', date: '2026-12-22', time: '11:30', dur: 60, trainer: 'Anil Sharma', venue: '', platform: 'Microsoft Teams', link: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_TN-HR-Walkthrough', meetingId: '412 883 091', pass: 'TN2026', cap: 50, mand: true, att: {} },
  { id: 'TRN-03', title: 'Information Security & IT Basics', type: 'Compliance', mode: 'Virtual', date: '2026-12-23', time: '15:00', dur: 45, trainer: 'Ramesh K', venue: '', platform: 'Zoom', link: 'https://zoom.us/j/9182736450', meetingId: '918 273 6450', pass: 'secure1', cap: 50, mand: true, att: {} },
  { id: 'TRN-04', title: 'Product Deep-dive for Sales', type: 'Department Training', mode: 'Hybrid', date: '2026-12-24', time: '14:00', dur: 90, trainer: 'Vikram Singh', venue: 'Mumbai Office – Training Room', platform: 'Google Meet', link: 'https://meet.google.com/tnv-prod-sls', cap: 20, mand: false, att: {} },
  { id: 'TRN-05', title: 'Engineering Bootcamp – Architecture & Tooling', type: 'Department Training', mode: 'Hybrid', date: '2026-12-28', time: '10:00', dur: 180, trainer: 'Nikhil Bose', venue: 'Bengaluru HQ – Lab 2', platform: 'Microsoft Teams', link: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_TN-Eng-Bootcamp', cap: 15, mand: true, att: {} },
  { id: 'TRN-06', title: 'Company Orientation – November Batch', type: 'Induction', mode: 'In-person', date: '2026-11-26', time: '10:00', dur: 120, trainer: 'Meera Bansal', venue: 'Bengaluru HQ – Board Room 3F', platform: '', link: '', cap: 25, mand: true, att: {}, past: true },
];

const SEED_ASSETS = [
  ['AST-00101', 'Dell Latitude 5440 (14")', 'Laptop', 'DL5440A11', 'Dell Latitude 5440'], ['AST-00102', 'Dell Latitude 5440 (14")', 'Laptop', 'DL5440A12', 'Dell Latitude 5440'],
  ['AST-00103', 'MacBook Pro 14" M3', 'Laptop', 'C02MBP3341', 'Apple MacBook Pro'], ['AST-00104', 'MacBook Pro 14" M3', 'Laptop', 'C02MBP3342', 'Apple MacBook Pro'],
  ['AST-00105', 'Lenovo ThinkPad E14', 'Laptop', 'LNE14X0091', 'Lenovo ThinkPad'], ['AST-00106', 'Lenovo ThinkPad E14', 'Laptop', 'LNE14X0092', 'Lenovo ThinkPad'],
  ['AST-00107', 'Dell Latitude 5440 (14")', 'Laptop', 'DL5440A13', 'Dell Latitude 5440'], ['AST-00108', 'HP EliteBook 840', 'Laptop', 'HPE840G901', 'HP EliteBook'],
  ['AST-00109', 'HP EliteBook 840', 'Laptop', 'HPE840G902', 'HP EliteBook'], ['AST-00110', 'Dell Latitude 5440 (14")', 'Laptop', 'DL5440A14', 'Dell Latitude 5440'],
  ['AST-00111', 'Dell Latitude 5440 (14")', 'Laptop', 'DL5440A15', 'Dell Latitude 5440'], ['AST-00112', 'MacBook Air 13" M3', 'Laptop', 'C02MBA1101', 'Apple MacBook Air'],
  ['AST-00201', 'HP Monitor 24"', 'Monitor', 'HP24M88765', 'HP Series 7'], ['AST-00202', 'HP Monitor 24"', 'Monitor', 'HP24M88766', 'HP Series 7'], ['AST-00203', 'Dell Monitor 27"', 'Monitor', 'DL27U44120', 'Dell UltraSharp'],
  ['AST-00301', 'Logitech MK270 Keyboard & Mouse', 'Accessory', 'LGMK270551', 'Logitech'], ['AST-00302', 'Logitech MK270 Keyboard & Mouse', 'Accessory', 'LGMK270552', 'Logitech'], ['AST-00303', 'Jabra Evolve2 Headset', 'Accessory', 'JBE2H00981', 'Jabra'],
  ['AST-00304', 'Jabra Evolve2 Headset', 'Accessory', 'JBE2H00982', 'Jabra'], ['AST-00401', 'iPhone 15', 'Mobile', 'IP15X67788', 'Apple iPhone 15'], ['AST-00402', 'Samsung Galaxy S24', 'Mobile', 'SGS24Z1102', 'Samsung'],
  ['AST-00501', 'Dell Docking Station WD19', 'Accessory', 'DLWD194432', 'Dell Pro'],
].map(([id, name, cat, serial, brand]) => ({ id, name, cat, serial, brand, cond: 'Good', status: 'Available', to: '', date: '', by: '', ack: '', ret: '' }));

const SEED_CANDIDATES = [
  { id: 'CAN-2041', name: 'Ishaan Kapoor', email: 'ishaan.kapoor@gmail.com', phone: '9845012301', dept: 'Engineering', title: 'Software Engineer', loc: 'Bengaluru', type: 'Full-time', company: 'TechNova Solutions', doj: '2027-01-05', offer: '2026-12-02', accepted: '2026-12-05', recruiter: 'Shalini Rao', ctc: 1800000, status: 'Offer Accepted', req: 'REQ-ENG-112' },
  { id: 'CAN-2044', name: 'Divya Menon', email: 'divya.menon@outlook.com', phone: '9900123456', dept: 'Marketing', title: 'Brand Manager', loc: 'Mumbai', type: 'Full-time', company: 'TechNova Solutions', doj: '2027-01-04', offer: '2026-12-04', accepted: '2026-12-08', recruiter: 'Shalini Rao', ctc: 1600000, status: 'Offer Accepted', req: 'REQ-MKT-031' },
  { id: 'CAN-2047', name: 'Pooja Nambiar', email: 'pooja.nambiar@gmail.com', phone: '9741234567', dept: 'Operations', title: 'Operations Executive', loc: 'Pune', type: 'Full-time', company: 'TechNova Solutions', doj: '2026-12-28', offer: '2026-12-06', accepted: '2026-12-09', recruiter: 'Arjun Shetty', ctc: 650000, status: 'Offer Accepted', req: 'REQ-OPS-019' },
  { id: 'CAN-2049', name: 'Siddharth Jain', email: 'sid.jain@yahoo.com', phone: '9812345670', dept: 'Finance', title: 'Financial Analyst', loc: 'Hyderabad', type: 'Full-time', company: 'TechNova Labs', doj: '2027-01-11', offer: '2026-12-10', accepted: '2026-12-12', recruiter: 'Arjun Shetty', ctc: 1200000, status: 'Offer Accepted', req: 'REQ-FIN-008' },
  { id: 'CAN-2052', name: 'Rhea D\'Souza', email: 'rhea.dsouza@gmail.com', phone: '9876501234', dept: 'Sales', title: 'Account Executive', loc: 'Mumbai', type: 'Full-time', company: 'TechNova Solutions', doj: '2027-01-07', offer: '2026-12-11', accepted: '2026-12-14', recruiter: 'Shalini Rao', ctc: 1000000, status: 'Offer Accepted', req: 'REQ-SLS-044' },
  { id: 'CAN-2055', name: 'Aryan Bhatt', email: 'aryan.bhatt@iitm.ac.in', phone: '9632587410', dept: 'Engineering', title: 'Software Engineering Intern', loc: 'Bengaluru', type: 'Intern', company: 'TechNova Labs', doj: '2027-01-18', offer: '2026-12-12', accepted: '2026-12-15', recruiter: 'Arjun Shetty', ctc: 480000, status: 'Offer Accepted', req: 'REQ-ENG-120' },
];

const DEFAULT_SETTINGS = {
  general: { idPrefix: 'ONB-2026-', empPrefix: 'EMP0', duration: 90, preboard: 15, probation: 6, workingDaysOnly: false, autoStartOnAccept: false, portalAccess: true, timezone: 'Asia/Kolkata (IST)', dateFmt: 'DD MMM YYYY' },
  workflow: {
    stages: [
      { name: 'Pre-boarding & Documents', sla: 7, on: true, owner: 'HR' }, { name: 'Background Verification', sla: 10, on: true, owner: 'HR' },
      { name: 'Day-1 Readiness (IT, Assets)', sla: 2, on: true, owner: 'IT' }, { name: 'Induction & Policies', sla: 7, on: true, owner: 'HR' },
      { name: 'Payroll Setup', sla: 10, on: true, owner: 'Payroll' }, { name: 'Integration & Follow-up Reviews', sla: 90, on: true, owner: 'Reporting Manager' },
      { name: 'HR Completion Review', sla: 5, on: true, owner: 'HR' },
    ],
    approvalToStart: true, startApprover: 'HR Head', closureApproval: true, closureApprover: 'HR Manager', bgvBeforeJoin: true, allowJoinPendingBgv: true, autoCloseOnAllDone: false,
  },
  notif: { welcomeEmail: true, reminderBefore: 2, reminderRepeat: 2, escalateAfter: 3, escalateTo: 'Reporting Manager', channels: ['Email', 'In-app'], digest: 'Daily', calendarInvites: true, notifyManagerOnJoin: true },
  payroll: { cutoffDay: 20, basicPct: 40, hraPct: 50, pfApplicable: true, pfCap: true, defaultRegime: 'New Regime', ptState: 'Karnataka', approver: 'Payroll Manager' },
  pbId: { prefix: 'Marq', pad: 2, next: 1 },
  training: { platforms: ['Microsoft Teams', 'Zoom', 'Google Meet'], defaultPlatform: 'Microsoft Teams', autoAssignInduction: true, attendanceThreshold: 80, linkReminderMins: 30 },
  bgv: { vendors: BGV_VENDORS, defaultVendor: 'AuthBridge', tat: 10, consentRequired: true },
  masters: { depts: DEPTS, locations: LOCATIONS, empTypes: EMP_TYPES, docTypes: DOC_TYPES.map(d => d.name), taskCats: CATS, assetCats: ['Laptop', 'Monitor', 'Accessory', 'Mobile'] },
  roles: {
    'HR Admin': { view: true, start: true, approve: true, tasks: true, config: true, reports: true },
    'HR Executive': { view: true, start: true, approve: false, tasks: true, config: false, reports: true },
    'Reporting Manager': { view: true, start: false, approve: true, tasks: true, config: false, reports: false },
    'IT Admin': { view: true, start: false, approve: false, tasks: true, config: false, reports: false },
    'Payroll Admin': { view: true, start: false, approve: true, tasks: true, config: false, reports: true },
    'New Joiner': { view: false, start: false, approve: false, tasks: true, config: false, reports: false },
  },
  portal: { welcomeMsg: 'We are thrilled to have you join TechNova! Complete the steps below before your first day so we can make Day 1 smooth for you.', showBuddy: true, showSchedule: true, allowDocUpload: true, allowPayrollSelf: true, survey: true },
};

/* ---------- Seed onboardings ---------- */
const SEED_ONB = [
  ['Priya Sharma', 'Engineering', 'Software Engineer', '2026-11-15', 'Rahul Mehta', 'Aman Verma', .82, 'Bengaluru', 2200000],
  ['Rohan Kumar', 'Product', 'Product Manager', '2026-11-18', 'Sneha Iyer', 'Vikram Singh', .78, 'Bengaluru', 2600000],
  ['Ananya Reddy', 'Marketing', 'Marketing Executive', '2026-11-20', 'Deepak Rao', 'Neha Das', .7, 'Mumbai', 900000],
  ['Arjun Nair', 'Sales', 'Sales Executive', '2026-11-22', 'Karthik Menon', 'Riya Kapoor', .55, 'Mumbai', 800000],
  ['Sneha Patil', 'HR', 'HR Executive', '2026-11-03', 'Anil Sharma', 'Pooja Singh', 1, 'Pune', 750000],
  ['Vikram Das', 'Finance', 'Finance Analyst', '2026-11-27', 'Manish Gupta', 'Sakshi Khan', .25, 'Hyderabad', 1100000, 'On Hold'],
  ['Neha Iyer', 'Engineering', 'QA Engineer', '2026-12-01', 'Rahul Mehta', 'Nikhil Bose', .6, 'Bengaluru', 1400000],
  ['Karan Malhotra', 'Operations', 'Operations Analyst', '2026-12-08', 'Lakshmi Pillai', '', .4, 'Pune', 700000],
  ['Aditi Rao', 'Engineering', 'Data Engineer', '2026-12-15', 'Rahul Mehta', 'Varun Shah', .5, 'Hyderabad', 1900000],
  ['Farhan Sheikh', 'Sales', 'Inside Sales Representative', '2026-12-21', 'Karthik Menon', '', .3, 'Mumbai', 650000],
  ['Meghna Joshi', 'Product', 'Product Designer', '2026-12-28', 'Sneha Iyer', '', .15, 'Bengaluru', 1700000],
  ['Rahul Verma', 'Engineering', 'Software Engineering Intern', '2027-01-04', 'Rahul Mehta', '', .05, 'Bengaluru', 420000],
  ['Kavitha Subramanian', 'Finance', 'Accounts Executive', '2026-10-20', 'Manish Gupta', 'Sakshi Khan', 1, 'Hyderabad', 600000, 'Completed'],
];

function pickTemplate(templates, dept, type) {
  const act = templates.filter(t => t.active);
  return act.find(t => t.types.includes(type) && t.depts.includes(dept)) || act.find(t => t.types.includes(type) && !t.depts.length) || act.find(t => t.isDefault) || act[0];
}
function ownerName(role, o) {
  return { 'HR': o.hr, 'IT': o.itOwner || 'Ramesh K', 'Reporting Manager': o.manager, 'Buddy': o.buddy || '(Buddy – unassigned)', 'Payroll': o.payrollOwner || o.hr, 'Facilities': 'Suresh B', 'New Joiner': o.name }[role] || o.hr;
}
function genTasks(o, tpl, startIdx) {
  return tpl.tasks.filter(t => !t.key || !/^r\d+$/.test(t.key) || tpl.reviews.includes(+t.key.slice(1))).map((t, i) => ({
    id: 'TSK-' + String(startIdx + i).padStart(4, '0'), onb: o.id, tplTask: t.id, title: t.title, cat: t.cat, phase: phaseOf(t.offset), owner: t.owner, assignee: ownerName(t.owner, o),
    due: addDays(o.doj, t.offset), mandatory: t.mandatory, approval: t.approval, approver: t.approver, key: t.key, status: 'Not Started', comments: [], done: '',
  }));
}
function defaultPayroll(o, settings) {
  return { status: 'Not Started', bank: { holder: '', bank: '', acc: '', ifsc: '', branch: '' }, pan: '', uan: '', aadhaar: '', ctc: o.ctc, pf: o.type !== 'Intern', esi: false, pt: settings.payroll.ptState, regime: settings.payroll.defaultRegime, payGroup: o.type === 'Intern' ? 'Interns – Stipend' : 'Monthly – India', startMonth: '', empSubmitted: false, bankVerified: false, structure: false, statutory: false, submittedOn: '', approvedOn: '', remarks: '' };
}

function buildSeed() {
  const st = { templates: SEED_TEMPLATES, policies: SEED_POLICIES, sessions: SEED_SESSIONS.map(s => ({ ...s, att: {}, parts: [] })), assets: SEED_ASSETS.map(a => ({ ...a })), candidates: SEED_CANDIDATES.map(c => ({ ...c })), settings: DEFAULT_SETTINGS, buddyPool: BUDDY_POOL.map(b => ({ ...b })), onb: [], tasks: [], it: [], checkins: [], notifs: [], survey: [], pb: [], scheduled: [{ id: 'SCH-1', report: 'Onboarding Status Summary', freq: 'Weekly (Mon)', fmt: 'Excel', to: 'hr-leads@technova.com', next: '2026-12-21' }] };
  let tIdx = 1, empN = 3120, itN = 110, astPtr = 0;
  SEED_ONB.forEach(([name, dept, title, doj, manager, buddy, lv, loc, ctc, forced], i) => {
    const type = /Intern/.test(title) ? 'Intern' : 'Full-time';
    const id = 'ONB-2026-' + String(i + 1).padStart(3, '0');
    const first = name.split(' ')[0].toLowerCase(), last = name.split(' ').slice(-1)[0].toLowerCase();
    const tpl = pickTemplate(st.templates, dept, type);
    const o = { id, emp: 'EMP0' + (empN + i), name, email: `${first}.${last}@gmail.com`, workEmail: `${first}.${last}@technova.com`, phone: '98' + String(45012000 + i * 731).slice(0, 8), dept, title, doj, manager, buddy, loc, ctc, type, company: i % 5 === 3 ? 'TechNova Labs' : 'TechNova Solutions', hr: i % 3 === 2 ? 'Divya Kulkarni' : 'Meera Bansal', itOwner: 'Ramesh K', tpl: tpl.id, tplName: tpl.name, duration: tpl.duration, target: addDays(doj, tpl.duration), created: addDays(doj, -18), status: forced || 'Active', holdReason: forced === 'On Hold' ? 'Joiner requested 2-week deferment due to notice period buy-out.' : '', recruiter: i % 2 ? 'Shalini Rao' : 'Arjun Shetty', req: 'REQ-' + dept.slice(0, 3).toUpperCase() + '-0' + (40 + i), dayOne: { time: '09:30', venue: loc === 'Remote' ? 'Virtual – Teams' : `${loc} Office – Reception`, contact: 'Meera Bansal' }, history: [] };
    o.docs = DOC_TYPES.filter(d => tpl.docs.includes(d.name)).map((d, k) => ({ name: d.name, mand: d.mand, status: lv >= .2 ? 'Verified' : lv >= .1 ? (k < 5 ? 'Submitted' : 'Pending') : (k < 2 ? 'Submitted' : 'Pending'), file: '', reason: '', on: lv >= .1 ? addDays(doj, -12) : '' }));
    if (name === 'Farhan Sheikh') o.docs[4].status = 'Rejected', o.docs[4].reason = 'Relieving letter is unsigned — please upload signed copy.';
    const checks = tpl.bgvPkg.map(c => ({ name: c, status: lv >= .3 ? 'Verified' : lv >= .15 ? (c === 'Identity' || c === 'Address' ? 'Verified' : 'In Progress') : 'Not Started', remarks: '' }));
    o.bgv = lv >= .15 ? { status: lv >= .3 ? 'Clear' : 'In Progress', vendor: i % 2 ? 'SpringVerify' : 'AuthBridge', caseId: 'BGV-' + (7700 + i), initiated: addDays(doj, -14), closed: lv >= .3 ? addDays(doj, -4) : '', checks, consent: true, report: lv >= .3 } : { status: 'Not Started', vendor: '', caseId: '', initiated: '', closed: '', checks, consent: false, report: false };
    if (name === 'Vikram Das') { o.bgv.status = 'Discrepancy'; o.bgv.checks[3].status = 'Discrepancy'; o.bgv.checks[3].remarks = 'Employment dates mismatch with previous employer records (3 months).'; }
    o.payroll = defaultPayroll(o, st.settings);
    if (lv >= .2) Object.assign(o.payroll, { empSubmitted: true, pan: 'ABCPS' + (1200 + i) + 'K', aadhaar: 'XXXX XXXX ' + (4100 + i), bank: { holder: name, bank: 'HDFC Bank', acc: '5010023' + (44100 + i), ifsc: 'HDFC0001234', branch: loc }, status: 'In Progress' });
    if (lv >= .5) Object.assign(o.payroll, { bankVerified: true, structure: true, statutory: true, startMonth: 'Dec 2026', status: 'Pending Approval', submittedOn: addDays(doj, 6) });
    if (lv >= .6) Object.assign(o.payroll, { status: 'Completed', approvedOn: addDays(doj, 8) });
    o.policies = tpl.policies.map(pid => ({ id: pid, status: lv >= .55 ? 'Acknowledged' : lv >= .3 ? (pid === 'POL-01' || pid === 'POL-02' ? 'Acknowledged' : 'Viewed') : 'Pending', on: lv >= .3 ? addDays(doj, 2) : '', sig: lv >= .3 ? name : '' }));
    o.reviews = tpl.reviews.map(d => { const due = addDays(doj, d); const done = (d === 30 && lv >= .7 && due <= TODAY) || (d === 60 && lv >= .95) || (d === 90 && lv >= 1); return { type: d, due, reviewer: manager, status: done ? 'Completed' : 'Scheduled', outcome: done ? (lv >= .9 ? 'On Track' : 'On Track') : '', ratings: done ? { role: 4, team: 5, goals: 4, learning: 4 } : null, comments: done ? 'Settling in well; strong ownership of first assignments.' : '', actions: '', emp: done ? 'Great support from buddy; would like more product context.' : '', on: done ? addDays(due, 1) : '' }; });
    if (name === 'Arjun Nair') { o.reviews[0].status = 'Completed'; o.reviews[0].outcome = 'Needs Support'; o.reviews[0].ratings = { role: 3, team: 4, goals: 2, learning: 3 }; o.reviews[0].comments = 'Ramp-up on product slower than expected; pipeline below target.'; o.reviews[0].actions = 'Pair with senior AE for 2 weeks; product certification by 05 Jan.'; o.reviews[0].on = '2026-12-22'; o.reviews[0].emp = 'Need more structured product training.'; o.reviews[0].on = '2026-12-16'; }
    // tasks
    const tasks = genTasks(o, tpl, tIdx); tIdx += tasks.length;
    const manual = tasks.filter(t => !t.key);
    manual.forEach((t, k) => { if (k / manual.length < lv) { t.status = 'Completed'; t.done = t.due < TODAY ? t.due : TODAY; } });
    if (name === 'Priya Sharma') { const g = tasks.find(t => /goals/.test(t.title)); if (g) { g.status = 'Pending Approval'; g.done = ''; } }
    if (name === 'Rohan Kumar') { const g = tasks.find(t => /goals/.test(t.title)); if (g) { g.status = 'Pending Approval'; g.done = ''; } }
    if (name === 'Neha Iyer') { const g = tasks.find(t => /buddy check-in/.test(t.title)); if (g) { g.status = 'In Progress'; } }
    st.tasks.push(...tasks);
    // IT request
    if (lv >= .1) {
      st.it.push({ id: 'ITP-00' + (itN + i), onb: id, email: o.workEmail, username: `${first}.${last}`, apps: dept === 'Engineering' ? ['Microsoft 365', 'Slack', 'GitHub', 'Jira'] : dept === 'Sales' ? ['Microsoft 365', 'Slack', 'Salesforce'] : ['Microsoft 365', 'Slack', 'Google Workspace'], role: title, vpn: dept !== 'Sales', device: 'Laptop', itOwner: 'Ramesh K', status: lv >= .35 ? 'Provisioned' : lv >= .2 ? 'In Progress' : 'Requested', date: addDays(doj, -6), remarks: '' });
    }
    // assets
    if (lv >= .4 && astPtr < 12) {
      const a = st.assets[astPtr++]; Object.assign(a, { status: 'Allocated', to: id, date: addDays(doj, -1), by: i % 2 ? 'Suresh B' : 'Ramesh K', ack: lv >= .45 ? 'Acknowledged' : 'Pending' });
      if (lv >= .7) { const acc = st.assets.find(x => x.cat === 'Accessory' && x.status === 'Available'); if (acc) Object.assign(acc, { status: 'Allocated', to: id, date: addDays(doj, -1), by: 'Ramesh K', ack: 'Acknowledged' }); }
    }
    o.history = [
      { ts: fmtD(o.created), by: o.recruiter, a: 'Offer accepted — moved to Ready to Onboard' },
      { ts: fmtD(addDays(o.created, 1)), by: 'Meera Bansal', a: `Onboarding initiated with template “${tpl.name}”` },
      { ts: fmtD(addDays(o.created, 1)), by: 'Anil Sharma', a: 'Onboarding start approved' },
    ];
    if (lv >= .2) o.history.push({ ts: fmtD(addDays(doj, -5)), by: o.hr, a: 'All mandatory documents verified' });
    if (lv >= .3) o.history.push({ ts: fmtD(addDays(doj, -4)), by: 'System', a: 'BGV closed as Clear' });
    if (doj <= TODAY) o.history.push({ ts: fmtD(doj), by: 'System', a: 'Joiner reported on Day 1 — status changed to Joined' });
    if (forced === 'On Hold') o.history.push({ ts: '02 Dec 2026', by: 'Meera Bansal', a: 'Onboarding put On Hold — ' + o.holdReason });
    if (forced === 'Completed') { o.closedOn = addDays(doj, 45); o.history.push({ ts: fmtD(o.closedOn), by: 'Meera Bansal', a: 'HR completion review approved — Onboarding Completed' }); }
    st.onb.push(o);
  });
  // sessions participants & attendance
  st.sessions.forEach(s => {
    st.onb.forEach(o => { const tpl = st.templates.find(t => t.id === o.tpl); if (tpl.sessions.includes(s.id) && o.doj >= '2026-12-08') s.parts.push(o.id); });
  });
  const past = st.sessions.find(s => s.id === 'TRN-06');
  st.onb.filter(o => o.doj < '2026-12-08').forEach(o => { past.parts.push(o.id); const lv = SEED_ONB.find(x => x[0] === o.name)[6]; past.att[o.id] = lv >= .6 ? 'Attended' : o.status === 'On Hold' ? 'Absent' : 'Absent'; });
  st.onb.forEach(o => { const lv = SEED_ONB.find(x => x[0] === o.name)[6]; if (lv >= .6) { o.inductionDone = true; } });
  // checkins
  st.checkins = [
    { id: 'CHK-01', onb: 'ONB-2026-001', by: 'Aman Verma', type: 'Buddy', date: '2026-11-20', notes: 'Walked through codebase and team rituals. Priya is comfortable.', mood: 'Positive' },
    { id: 'CHK-02', onb: 'ONB-2026-002', by: 'Vikram Singh', type: 'Buddy', date: '2026-11-24', notes: 'Introduced to design & analytics teams.', mood: 'Positive' },
    { id: 'CHK-03', onb: 'ONB-2026-004', by: 'Riya Kapoor', type: 'Buddy', date: '2026-11-28', notes: 'Feels overwhelmed by product range. Suggested shadowing calls.', mood: 'Concerned' },
    { id: 'CHK-04', onb: 'ONB-2026-007', by: 'Nikhil Bose', type: 'Buddy', date: '2026-12-05', notes: 'Set up test environment together.', mood: 'Positive' },
    { id: 'CHK-05', onb: 'ONB-2026-001', by: 'Rahul Mehta', type: 'Manager 1:1', date: '2026-12-02', notes: 'Agreed on Q1 goals; first PR merged.', mood: 'Positive' },
  ];
  st.survey = [
    { onb: 'ONB-2026-005', score: 5, at: '30-day', text: 'Very smooth — everything was ready on Day 1.' },
    { onb: 'ONB-2026-001', score: 4, at: '30-day', text: 'Laptop arrived a day late, otherwise great.' },
    { onb: 'ONB-2026-002', score: 5, at: '30-day', text: 'Buddy programme is excellent.' },
    { onb: 'ONB-2026-004', score: 3, at: '30-day', text: 'Need more structured product training.' },
    { onb: 'ONB-2026-013', score: 4, at: '30-day', text: 'Good induction, payroll setup took a while.' },
  ];
  st.notifs = [
    { id: 1, t: 'Pooja Nambiar accepted the offer — ready to onboard', ts: '2h ago', page: 'start', read: false },
    { id: 2, t: '2 tasks are awaiting your approval', ts: '4h ago', page: 'tasks', read: false },
    { id: 3, t: 'BGV discrepancy reported for Vikram Das', ts: 'Yesterday', page: 'bgv', read: false },
  ];
  // ─── Preboarding pipeline seed — only OFFER-ACCEPTED candidates enter ───
  const mkPbDocs = sts => DOC_TYPES.map((d, i) => ({ name: d.name, mand: d.mand, status: sts[i] || 'Pending', file: sts[i] && sts[i] !== 'Pending' ? d.name.replace(/\s+/g, '_').toLowerCase() + '.pdf' : '', reason: sts[i] === 'Rejected' ? 'Blurry scan — please re-upload a clear copy.' : '', on: sts[i] && sts[i] !== 'Pending' ? addDays(TODAY, -3) : '' }));
  const mkInv = (status, sent) => ({ status, sentOn: sent || '', by: sent ? 'Meera Bansal' : '', openedOn: status === 'Viewed' ? addDays(sent || TODAY, 1) : '' });
  const mkBgv = (status, vendor, caseId, initiated, closed, checks) => ({ status, vendor, caseId, initiated, closed, checks: checks.map(c => ({ name: c, status: status === 'Clear' ? 'Verified' : 'In Progress', remarks: '' })), consent: status !== 'Not Started', report: status === 'Clear' });
  const PB_SUB = ['Verified', 'Verified', 'Verified', 'Submitted', 'Submitted', 'Pending', 'Submitted', 'Submitted'];
  const PB_VER = ['Verified', 'Verified', 'Verified', 'Verified', 'Verified', 'Verified', 'Verified', 'Verified'];
  const mkPb = (cand, invite, docs, bgv, emp) => ({ cand, invite, docs, bgv, emp: emp || null, hist: [invite.sentOn ? { ts: fmtD(invite.sentOn), by: 'Meera Bansal', a: 'Preboarding invitation sent — joiner portal link emailed' } : null].filter(Boolean) });
  st.pb = [
    mkPb('CAN-2041', mkInv('Sent', addDays(TODAY, -4)), mkPbDocs(PB_SUB), mkBgv('Not Started', '', '', '', '', [])),
    mkPb('CAN-2044', mkInv('Viewed', addDays(TODAY, -6)), mkPbDocs(['Verified', 'Verified', 'Verified', 'Verified', 'Verified', 'Pending', 'Submitted', 'Pending']), mkBgv('Not Started', '', '', '', '', [])),
    mkPb('CAN-2047', mkInv('Viewed', addDays(TODAY, -8)), mkPbDocs(PB_VER), mkBgv('Clear', 'AuthBridge', 'BGV-7741', addDays(TODAY, -7), addDays(TODAY, -2), ['Identity', 'Address', 'Education', 'Employment', 'Criminal Record'])),
    mkPb('CAN-2049', mkInv('Sent', addDays(TODAY, -3)), mkPbDocs(PB_SUB), mkBgv('In Progress', 'SpringVerify', 'BGV-7744', addDays(TODAY, -2), '', ['Identity', 'Address', 'Education', 'Employment'])),
    mkPb('CAN-2052', mkInv('Sent', addDays(TODAY, -1)), mkPbDocs([]), mkBgv('Not Started', '', '', '', '', [])),
    mkPb('CAN-2055', mkInv('Not Sent', ''), mkPbDocs([]), mkBgv('Not Started', '', '', '', '', [])),
  ];
  return syncAll(st);
}

/* ---------- Workflow sync ---------- */
function moduleDone(st, o, key) {
  switch (key) {
    case 'docs_submit': return o.docs.filter(d => d.mand).every(d => d.status === 'Submitted' || d.status === 'Verified');
    case 'docs': return o.docs.filter(d => d.mand).every(d => d.status === 'Verified');
    case 'bgv': return o.bgv.status === 'Clear';
    case 'it': return st.it.some(r => r.onb === o.id && (r.status === 'Provisioned'));
    case 'asset': return st.assets.some(a => a.to === o.id && a.cat === 'Laptop' && a.ack === 'Acknowledged');
    case 'payroll': return o.payroll.status === 'Completed';
    case 'buddy': return !!(o.manager && o.buddy);
    case 'policy': { const req = o.policies.filter(p => { const pol = st.policies.find(x => x.id === p.id); return pol && pol.mand; }); return req.length > 0 && req.every(p => p.status === 'Acknowledged'); }
    case 'induction': { const ss = st.sessions.filter(s => s.parts.includes(o.id) && s.mand); return o.inductionDone || (ss.length > 0 && ss.every(s => s.att[o.id] === 'Attended')); }
    default: if (/^r\d+$/.test(key)) { const r = o.reviews.find(r => r.type === +key.slice(1)); return r && r.status === 'Completed'; } return false;
  }
}
function syncAll(st) {
  st.onb.forEach(o => {
    st.tasks.filter(t => t.onb === o.id && t.key).forEach(t => {
      const d = moduleDone(st, o, t.key);
      if (d && t.status !== 'Completed') { t.status = 'Completed'; t.done = TODAY; t.auto = true; }
      if (!d && t.status === 'Completed' && t.auto) { t.status = 'Not Started'; t.done = ''; t.auto = false; }
      if (!d && t.status === 'Completed' && !t.auto && t.key) { t.status = 'In Progress'; }
      if (!d && t.status === 'Not Started' && t.key) {
        if (t.key === 'bgv' && o.bgv.status === 'In Progress') t.status = 'In Progress';
        if (t.key === 'payroll' && o.payroll.status !== 'Not Started') t.status = 'In Progress';
      }
      t.assignee = t.owner === 'Buddy' ? (o.buddy || '(Buddy – unassigned)') : t.owner === 'Reporting Manager' ? o.manager : t.assignee;
    });
    if (o.status === 'Completed') st.tasks.filter(t => t.onb === o.id && t.status !== 'Completed').forEach(t => { t.status = 'Completed'; t.done = o.closedOn || TODAY; });
    st.reviews = null;
  });
  delete st.reviews;
  return st;
}

/* derived helpers */
function onbTasks(st, id) { return st.tasks.filter(t => t.onb === id); }
function isOverdue(t) { return t.status !== 'Completed' && t.status !== 'Skipped' && t.due < TODAY; }
function progressOf(st, o) { const ts = onbTasks(st, o.id); if (!ts.length) return 0; return Math.round(ts.filter(t => t.status === 'Completed').length / ts.length * 100); }
function statusOf(st, o) {
  if (['On Hold', 'Withdrawn', 'Completed', 'Pending Approval', 'Rejected'].includes(o.status)) return o.status;
  if (o.status === 'HR Review') return 'HR Review';
  const ts = onbTasks(st, o.id); const md = ts.filter(t => t.mandatory);
  if (md.length && md.every(t => t.status === 'Completed')) return 'Ready for HR Review';
  return o.doj > TODAY ? 'Pre-boarding' : 'In Progress';
}

/* ---------- Preboarding pipeline helpers ----------
   Flow: Send Invitation → Document Review → BGV Initiation → Employee Creation.
   Only candidates whose offer is ACCEPTED participate. */
const PB_EMPTY_INV = { status: 'Not Sent', sentOn: '', by: '', openedOn: '' };
function pbOf(st, cand) {
  return st.pb.find(x => x.cand === cand) || { cand, invite: PB_EMPTY_INV, docs: DOC_TYPES.map(x => ({ name: x.name, mand: x.mand, status: 'Pending', file: '', reason: '', on: '' })), bgv: { status: 'Not Started', vendor: '', caseId: '', initiated: '', closed: '', checks: [], consent: false, report: false }, emp: null, hist: [] };
}
function pbDocState(pb) {
  const m = pb.docs.filter(d => d.mand);
  if (m.some(d => d.status === 'Rejected')) return 'Rejected';
  if (m.every(d => d.status === 'Verified')) return 'Verified';
  if (m.every(d => d.status !== 'Pending')) return 'Submitted';
  return 'Pending';
}
function pbReady(pb) { return !pb.emp && pbDocState(pb) === 'Verified' && pb.bgv.status === 'Clear'; }
function pbBlockers(pb) {
  const out = [];
  if (pb.invite.status === 'Not Sent') out.push('Preboarding invitation not sent yet');
  const sub = pb.docs.filter(d => d.mand && d.status === 'Submitted'); const pen = pb.docs.filter(d => d.mand && d.status === 'Pending'); const rej = pb.docs.filter(d => d.status === 'Rejected');
  if (rej.length) out.push(`${rej.length} document(s) rejected — re-upload needed`);
  if (sub.length) out.push(`${sub.length} document(s) awaiting HR review`);
  if (pen.length) out.push(`${pen.length} mandatory document(s) not uploaded by the candidate yet`);
  if (pb.bgv.status === 'Not Started') out.push('Background verification not initiated');
  if (pb.bgv.status === 'In Progress') out.push('Background verification in progress');
  if (pb.bgv.status === 'Discrepancy') out.push('BGV discrepancy — needs resolution');
  return out;
}
function pbNextEmpId(st) {
  const f = st.settings.pbId || { prefix: 'Marq', pad: 2, next: 1 };
  return f.prefix + String(f.next || 1).padStart(f.pad || 2, '0');
}
const STAGES = ['Initiated', 'Documents', 'Verification', 'Day-1 Ready', 'Joined & Integrating', 'HR Review', 'Completed'];
function stageOf(st, o) {
  const s = statusOf(st, o);
  if (s === 'Completed') return 6;
  if (s === 'Ready for HR Review' || s === 'HR Review') return 5;
  if (s === 'Pending Approval') return 0;
  if (!moduleDone(st, o, 'docs_submit')) return 1;
  if (!moduleDone(st, o, 'docs') || o.bgv.status !== 'Clear') return 2;
  if (o.doj > TODAY) return 3;
  return 4;
}
const STATUS_LABEL_TONE = { 'Pre-boarding': 'blue', 'In Progress': 'blue', 'Ready for HR Review': 'teal', 'HR Review': 'purple', 'Completed': 'green', 'On Hold': 'purple', 'Withdrawn': 'red', 'Pending Approval': 'amber', 'Rejected': 'red' };
function docStatus(o) { const m = o.docs.filter(d => d.mand); if (m.every(d => d.status === 'Verified')) return 'Verified'; if (o.docs.some(d => d.status === 'Rejected')) return 'Rejected'; if (m.every(d => d.status !== 'Pending')) return 'Submitted'; return 'Pending'; }

/* ---------- Store ---------- */
const LS_KEY = 'ob_state_v4';
let _state = (() => { try { const s = JSON.parse(localStorage.getItem(LS_KEY)); if (s && s.onb) return s; } catch (e) { } return buildSeed(); })();
const _subs = new Set();
function getState() { return _state; }
function mut(fn, msg, type) {
  const d = structuredClone(_state);
  const r = fn(d);
  _state = syncAll(d);
  try { localStorage.setItem(LS_KEY, JSON.stringify(_state)); } catch (e) { }
  _subs.forEach(f => f(_state));
  if (msg) toast(msg, type);
  return r;
}
function resetDemo() { _state = buildSeed(); localStorage.setItem(LS_KEY, JSON.stringify(_state)); _subs.forEach(f => f(_state)); toast('Demo data reset'); }

/* ── Ready-to-Onboard queue = live preboarding-complete joiners ──
   Only employees whose preboarding finished (employee ID + account created)
   appear here; they keep any locally-changed queue status. Shared by setSync
   (after sync-data lands) and hydrateLive (after the state API overwrites
   candidates with the offer-accepted-no-employee queue). */
function applyLiveJoiners(d) {
  const liveCands = (d.sync?.joiners || []).map(j => ({
    id: 'PB-' + j.id, pb: j.id, empCode: j.employeeId || '', employeeDbId: j.employeeDbId || '',
    name: j.name || 'Unknown', email: j.email || '', phone: j.phone || '',
    dept: j.departmentName || '', title: j.designation || '', loc: '',
    type: /intern/i.test(j.employeeType || '') ? 'Intern' : /contract/i.test(j.employeeType || '') ? 'Contract' : 'Full-time',
    company: '', doj: j.doj || '', offer: '', accepted: '', recruiter: '', ctc: j.salary || '',
    status: 'Offer Accepted', req: j.requisitionId || '', portal: true,
  }));
  const prevById = new Map((d.candidates || []).map(c => [c.id, c]));
  const merged = liveCands.map(c => { const prev = prevById.get(c.id); return prev ? { ...c, status: prev.status || c.status, reason: prev.reason || '' } : c; });
  const liveIds = new Set(liveCands.map(c => c.id));
  // Keep manual/deferred/initiated entries that are not in the live feed.
  const keepLocal = (d.candidates || []).filter(c => !liveIds.has(c.id) && (c.status !== 'Offer Accepted' || !c.portal));
  d.candidates = [...merged, ...keepLocal];
  // Reconcile stale local queue entries against the live onboarding
  // population: a candidate that already has a real onboarding record (same
  // name) is no longer "ready to onboard" — move it out of the queue so the
  // wizard can never start a SECOND onboarding / duplicate Employee row.
  const norm = v => String(v || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const startedNames = new Set((d.onb || []).filter(o => o.status !== 'Withdrawn' && o.status !== 'Rejected').map(o => norm(o.name)));
  (d.candidates || []).forEach(c => {
    if (c.status === 'Offer Accepted' && startedNames.has(norm(c.name))) c.status = 'Onboarding Initiated';
  });
}
function useStore() {
  const [s, set] = useState(_state);
  useEffect(() => { _subs.add(set); return () => _subs.delete(set); }, []);
  return s;
}
/* The signed-in operator's display name — hydrated from /state (api.me) so
   comments, task actions and history show the REAL user (HR admin, manager,
   buddy…). Falls back to a neutral label until the first hydration lands. */
let ME = 'HR Admin';
function hist(o, a, by = ME) { o.history.push({ ts: nowStamp(), by, a }); }
function notify(d, t, page) { d.notifs.unshift({ id: Math.random(), t, ts: 'Just now', page, read: false }); }

/* ─── Policy sync overlay ─────────────────────────────────────────────────
   The policy library = Policy-table masters (hydrated live) + the synced
   Leave / Attendance policies from other modules. Leave policies live in
   the SAME Policy table (category='leave') so their masters already carry
   them — the LP-* overlay only adds entries whose master is missing (e.g.
   draft/demo). Attendance policies live in AttendancePolicyVersion, a
   DIFFERENT table, so they always ride along as the AP-* overlay tagged
   .synced='Attendance'. Used by setSync AND hydrateLive so the overlay
   survives every hydration. */
function applyPolicySync(d) {
  if (!d.sync) return;
  const base = (d.policies || []).filter(p => !p.synced);
  const baseIds = new Set(base.map(p => String(p.id)));
  const leaveMapped = (d.sync.leavePolicies || [])
    .filter(p => String(p.status || 'active').toLowerCase() === 'active')
    .map(p => ({ id: 'LP-' + p.id, name: p.title || 'Leave policy', cat: 'Leave', ver: p.version || 'v1', eff: p.effectiveDate || TODAY, mand: true, sign: false, due: 3, applies: 'All Employees', status: 'Active', desc: p.description || 'Leave policy — synced from Leave → Leave Setup', file: '', pages: 1, synced: 'Leave' }))
    .filter(p => !baseIds.has(String(p.id.slice(3))));
  const attMapped = (d.sync.attendancePolicies || [])
    .filter(p => String(p.policyStatus || 'Active').toLowerCase() === 'active')
    .map(p => ({ id: 'AP-' + p.id, name: p.name || 'Attendance policy', cat: 'Attendance', ver: p.version || 'v1', eff: p.effectiveFrom || TODAY, mand: true, sign: false, due: 3, applies: 'All Employees', status: 'Active', desc: p.description || 'Attendance policy — synced from Attendance → Policy Rules', file: '', pages: 1, synced: 'Attendance' }));
  d.policies = [...base, ...leaveMapped, ...attMapped];
}

/* ─── LIVE persistence (Onboarding List actions) ────────────────────────
   List-screen actions must survive a reload, so when the store is in live
   mode (hydrated from /api/genspark-onboarding/state, which sets live=true
   and gives every onb row an empDbId) each action ALSO POSTs to
   /api/genspark-onboarding/list-actions — the endpoint that writes the real
   HRMS tables (OnboardingTask, Employee.onboardingStatus, assets, audit
   trail). After the write we re-hydrate from the server so ids, statuses and
   history stay authoritative. Failures surface as an error toast; the
   optimistic local change remains visible until the next hydration. */
/* Base for module action endpoints — the onboarding list actions and the
   Assets & IT actions live in sibling routes with the same conventions. */
async function goPersist(body, url = '/api/genspark-onboarding/list-actions') {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) },
    credentials: 'include',
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'Action failed on the server');
  return json;
}
const GO_ASSETS_URL = '/api/genspark-onboarding/assets-it-actions';
let _refreshTimer = null;
function refreshLive() {
  if (_refreshTimer) return;
  _refreshTimer = setTimeout(async () => {
    _refreshTimer = null;
    try {
      const res = await fetch('/api/genspark-onboarding/state', { headers: getAuthHeaders(), credentials: 'include' });
      if (!res.ok) return;
      const data = await res.json();
      if (data && Array.isArray(data.onb)) OB.hydrateLive(data);
    } catch (e) { /* silent — local optimistic state stays */ }
  }, 500);
}
/* The live onb row behind a store id (code) — null in demo mode. */
function liveRow(id) {
  const o = _state.onb.find(x => x.id === id);
  return _state.live && o && o.empDbId ? o : null;
}

/* ─── REAL cross-user notifications ─────────────────────────────────────
   Pushes an in-app notification (Notification model) to the given employees
   via /api/genspark-onboarding/notify. Fire-and-forget: the module keeps
   working even if the call fails (offline / demo mode). */
function pushNotify(spec) {
  try {
    fetch('/api/genspark-onboarding/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) },
      credentials: 'include',
      body: JSON.stringify(spec),
    }).catch(() => null);
  } catch (e) { /* silent */ }
}
/* Resolve employee DB ids for a set of names using the live employee sync. */
function empIdsFor(d, names) {
  const map = new Map(((d.sync && d.sync.employees) || []).map(e => [e.name, e.id]));
  return [...new Set(names.filter(Boolean).map(n => map.get(n)).filter(Boolean))];
}
function tier1Label(d) {
  const wf = d.sync && d.sync.approvalWorkflow;
  const t1 = wf && wf.tiers && wf.tiers[0];
  if (!t1) return d.settings.workflow.startApprover || 'Tenant Admin';
  return t1.label || ({ reporting_manager: 'Reporting Manager', department_head: 'Department Head', hr_admin: 'HR Admin', tenant_admin: 'Tenant Admin', finance: 'Finance', specific_user: 'Specific approver' }[t1.approverType] || 'Approver');
}

/* ---------- Actions ---------- */
const OB = {
  startOnboarding(p) {
    let notifySpec = null;
    let createdTasks = null, tplNameUsed = '', needsApprovalFlag = false;
    const o = mut(d => {
      const n = d.onb.length + 1; const id = d.settings.general.idPrefix + String(n).padStart(3, '0');
      const tpl = d.templates.find(t => t.id === p.tpl);
      const needsApproval = d.settings.workflow.approvalToStart;
      const approver = tier1Label(d);
      // Employee ID comes from preboarding for live joiners (Marq###);
      // manual joiners fall back to the settings prefix rule.
      const o = { id, emp: p.empCode || (d.settings.general.empPrefix + (3120 + n)), empDbId: p.employeeDbId || '', name: p.name, email: p.email, workEmail: p.workEmail, phone: p.phone, dept: p.dept, title: p.title, doj: p.doj, manager: p.manager, buddy: p.buddy, loc: p.loc, ctc: +p.ctc || 0, type: p.type, company: p.company, hr: p.hr, itOwner: p.itOwner, payrollOwner: p.payrollOwner || '', tpl: tpl.id, tplName: tpl.name, duration: +p.duration, target: addDays(p.doj, +p.duration), created: TODAY, status: needsApproval ? 'Pending Approval' : 'Active', recruiter: p.recruiter || '—', req: p.req || '—', dayOne: p.dayOne, history: [], cand: p.cand || '' };
      o.docs = DOC_TYPES.filter(x => p.docs.includes(x.name)).map(x => ({ name: x.name, mand: x.mand, status: 'Pending', file: '', reason: '', on: '' }));
      // Background verification happens in PREBOARDING — joiners only reach
      // this wizard after documents + BGV are cleared and the employee record
      // exists. Manual (direct) joiners can still initiate BGV later from
      // Documents & BGV.
      o.bgv = p.employeeDbId
        ? { status: 'Clear', vendor: 'Completed in preboarding', caseId: '—', initiated: '', closed: TODAY, checks: [], consent: true, report: true }
        : { status: 'Not Started', vendor: '', caseId: '', initiated: '', closed: '', checks: [], consent: false, report: false };
      o.payroll = defaultPayroll(o, d.settings);
      o.policies = tpl.policies.map(pid => ({ id: pid, status: 'Pending', on: '', sig: '' }));
      o.reviews = tpl.reviews.map(x => ({ type: x, due: addDays(p.doj, x), reviewer: p.manager, status: 'Scheduled', outcome: '', ratings: null, comments: '', actions: '', emp: '', on: '' }));
      const tasks = genTasks(o, tpl, d.tasks.length + 1);
      (p.extraTasks || []).forEach((t, i) => tasks.push({ id: 'TSK-' + String(d.tasks.length + tasks.length + 1).padStart(4, '0'), onb: id, title: t.title, cat: 'General', phase: phaseOf(diffDays(t.due, p.doj)), owner: 'HR', assignee: p.hr, due: t.due, mandatory: false, approval: false, approver: '', key: '', status: 'Not Started', comments: [], done: '' }));
      createdTasks = tasks; tplNameUsed = tpl.name; needsApprovalFlag = needsApproval;
      d.tasks.push(...tasks);
      if (p.itNow) d.it.push({ id: 'ITP-00' + (200 + n), onb: id, email: p.workEmail, username: p.workEmail.split('@')[0], apps: p.apps, role: p.title, vpn: true, device: 'Laptop', itOwner: p.itOwner, status: 'Requested', date: TODAY, remarks: 'Auto-raised from Start Onboarding' });
      if (d.settings.training.autoAssignInduction) d.sessions.forEach(s => { if (tpl.sessions.includes(s.id) && s.date >= TODAY && !s.parts.includes(id)) s.parts.push(id); });
      hist(o, `Onboarding initiated with template “${tpl.name}”`);
      if (p.employeeDbId) hist(o, 'Preboarding completed — employee ID & account carried over', 'System');
      if (needsApproval) hist(o, `Sent to ${approver} for approval (dynamic workflow)`, 'System');
      if (p.welcome && !needsApproval) hist(o, 'Welcome email & joiner portal invite sent', 'System');
      d.onb.push(o);
      if (p.cand) { const c = d.candidates.find(c => c.id === p.cand); if (c) c.status = 'Onboarding Initiated'; }
      notify(d, `Onboarding ${needsApproval ? 'submitted for approval' : 'started'} for ${p.name}`, needsApproval ? 'start' : 'list');
      notifySpec = {
        title: needsApproval ? `Onboarding pending approval — ${p.name}` : `You are onboarding ${p.name}`,
        message: needsApproval
          ? `${p.name} (${p.title || ''}) starts on ${fmtD(p.doj)}. The onboarding plan awaits your approval.`
          : `${p.name} joins on ${fmtD(p.doj)}. Manager: ${p.manager || '—'} · Buddy: ${p.buddy || 'to be assigned'} · Template: ${tpl.name}.`,
        link: '/genspark-onboarding?tab=list',
        category: 'onboarding',
        employeeIds: empIdsFor(d, [p.manager, p.buddy]),
      };
      if (p.employeeDbId) notifySpec.employeeIds.push(p.employeeDbId);
      notifySpec.employeeIds = [...new Set(notifySpec.employeeIds)];
      return o;
    }, null);
    if (notifySpec && notifySpec.employeeIds.length) pushNotify(notifySpec);
    // ── LIVE WIRING: persist the started onboarding server-side (Employee
    //    links + OnboardingTask rows) so it survives re-hydration and is
    //    visible to every user/device via /api/genspark-onboarding/state. ──
    try {
      fetch('/api/genspark-onboarding/start-record', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) },
        credentials: 'include',
        body: JSON.stringify({
          employeeDbId: p.employeeDbId || '', empCode: p.empCode || '',
          name: p.name, email: p.email, phone: p.phone, dept: p.dept, title: p.title,
          type: p.type, doj: p.doj, workEmail: p.workEmail, ctc: +p.ctc || 0,
          manager: p.manager || '', buddy: p.buddy === '__later' ? '' : (p.buddy || ''),
          hr: p.hr || '', itOwner: p.itOwner || '', payrollOwner: p.payrollOwner || '',
          company: p.company || '', req: p.req || '', recruiter: p.recruiter || '',
          tplId: p.tpl || '', tplName: tplNameUsed, duration: +p.duration || 0, dayOne: p.dayOne || {},
          loc: p.loc || '', docs: p.docs || [],
          itNow: !!p.itNow, apps: p.apps || [], pendingApproval: needsApprovalFlag,
          tasks: (createdTasks || []).map(t => ({ title: t.title, cat: t.cat, offset: diffDays(t.due, p.doj), owner: t.owner, mandatory: t.mandatory, approval: t.approval, key: t.key || '' })),
        }),
      }).then(r => r.json()).then(j => {
        if (j && j.error) { toast('Saved locally — server sync failed: ' + j.error, 'err'); return; }
        if (j && j.ok && !p.employeeDbId && j.employeeId) {
          // manual joiner — carry the formal employee code onto the local record
          mut(d => { const rec = d.onb.find(x => x.id === o.id); if (rec) rec.emp = j.employeeId; });
        }
      }).catch(() => toast('Saved locally — server sync failed (offline?)', 'err'));
    } catch (e) { /* silent — local record already created */ }
    return o;
  },
  approveStart(id) {
    const live = liveRow(id);
    mut(d => { const o = d.onb.find(x => x.id === id); o.status = 'Active'; if (o.bgv.caseId && o.bgv.status === 'Not Started') { o.bgv.status = 'In Progress'; o.bgv.initiated = TODAY; o.bgv.checks.forEach(c => c.status = 'In Progress'); } hist(o, 'Onboarding start approved'); hist(o, 'Welcome email & joiner portal invite sent', 'System'); }, 'Approved — onboarding is now active and the joiner has been invited');
    // LIVE: persist the approval so it survives reload / other devices.
    if (live) goPersist({ action: 'approve-start', employeeDbId: live.empDbId }).then(() => refreshLive()).catch(e => toast('Approved locally — server sync failed: ' + e.message, 'err'));
  },
  rejectStart(id, r) {
    const live = liveRow(id);
    mut(d => { const o = d.onb.find(x => x.id === id); o.status = 'Rejected'; o.holdReason = r; hist(o, 'Onboarding start rejected — ' + r); const c = d.candidates.find(c => c.id === o.cand); if (c) c.status = 'Offer Accepted'; }, 'Request rejected and sent back to recruiter', 'info');
    // LIVE: persist the rejection (status → rejected, open tasks waived,
    // preboarding candidate returned to the Ready to Onboard queue).
    if (live) goPersist({ action: 'reject-start', employeeDbId: live.empDbId, reason: r || '' }).then(() => refreshLive()).catch(e => toast('Rejected locally — server sync failed: ' + e.message, 'err'));
  },
  setStatus(id, status, reason) {
    mut(d => { const o = d.onb.find(x => x.id === id); const prev = o.status; o.status = status; o.holdReason = reason || ''; hist(o, `Status changed to ${status === 'Active' ? 'Active (resumed)' : status}${reason ? ' — ' + reason : ''}`); if (status === 'Withdrawn') { d.assets.filter(a => a.to === id).forEach(a => Object.assign(a, { status: 'Available', to: '', ack: '', date: '' })); } }, `Onboarding ${status === 'Active' ? 'resumed' : 'marked ' + status}`);
    /* LIVE: persist On Hold / Resume / Withdrawn to Employee.onboardingStatus. */
    const lr = liveRow(id);
    if (lr) {
      const map = { 'On Hold': 'on_hold', 'Withdrawn': 'cancelled', 'Active': 'in_progress' };
      goPersist({ action: 'set-status', employeeDbId: lr.empDbId, status: map[status] || status, reason: reason || '' })
        .then(j => {
          const bits = [];
          if (j.waived) bits.push(`${j.waived} task${j.waived > 1 ? 's' : ''} waived`);
          if (j.assetsReleased) bits.push(`${j.assetsReleased} asset${j.assetsReleased > 1 ? 's' : ''} released`);
          if (bits.length) toast(`Saved — ${bits.join(', ')}`, 'ok');
          refreshLive();
        })
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  update(id, patch, msg, h) { mut(d => { const o = d.onb.find(x => x.id === id); Object.assign(o, patch); if (h) hist(o, h); }, msg); },
  extendTarget(id, date, reason) { mut(d => { const o = d.onb.find(x => x.id === id); o.target = date; hist(o, `Target completion extended to ${fmtD(date)} — ${reason}`); }, 'Target completion date extended');
    /* LIVE: shift open task due dates so the furthest one lands on the new target. */
    const lr = liveRow(id);
    if (lr) {
      goPersist({ action: 'extend-target', employeeDbId: lr.empDbId, newTarget: date, reason })
        .then(j => { if (j.moved) toast(`${j.moved} open task${j.moved > 1 ? 's' : ''} rescheduled by ${j.deltaDays} day${j.deltaDays > 1 ? 's' : ''}`, 'ok'); refreshLive(); })
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  remind(ids, what = 'pending items') { mut(d => { ids.forEach(id => { const o = d.onb.find(x => x.id === id); if (o) hist(o, `Reminder sent for ${what}`); }); }, `Reminder sent to ${ids.length} ${ids.length > 1 ? 'people' : 'person'}`);
    /* LIVE: stamp lastRemindedAt on open tasks + notify the joiner & manager
       (+ best-effort email). One POST per onboarding, in parallel. */
    const liveIds = ids.map(id => liveRow(id)).filter(Boolean);
    if (liveIds.length) {
      Promise.allSettled(liveIds.map(lr => goPersist({ action: 'remind', employeeDbId: lr.empDbId })))
        .then(rs => {
          const failed = rs.filter(r => r.status === 'rejected').length;
          const emailed = rs.filter(r => r.status === 'fulfilled' && r.value && r.value.emailSent).length;
          if (failed) toast(`${failed} reminder${failed > 1 ? 's' : ''} failed on the server`, 'error');
          else if (emailed) toast(`Reminder email sent to ${emailed} joiner${emailed > 1 ? 's' : ''}`, 'ok');
          refreshLive();
        });
    }
  },
  submitHrReview(id) { mut(d => { const o = d.onb.find(x => x.id === id); o.status = 'HR Review'; hist(o, 'Submitted for HR completion review'); }, 'Submitted for HR completion review');
    /* LIVE: persist the review request so the Approvals tab survives reload
       and the reviewer sees it on any device. */
    const lr = liveRow(id);
    if (lr) goPersist({ action: 'hr-review', employeeDbId: lr.empDbId }).then(() => refreshLive()).catch(e => toast(`Server save failed: ${e.message}`, 'error'));
  },
  hrClose(id, approve, reason) {
    mut(d => { const o = d.onb.find(x => x.id === id); if (approve) { o.status = 'Completed'; o.closedOn = TODAY; hist(o, 'HR completion review approved — Onboarding Completed. Employee moved to Employee Hub (lifecycle continues).'); } else { o.status = 'Active'; hist(o, 'Returned from HR review — ' + reason); d.tasks.filter(t => t.onb === id && !t.mandatory && t.status !== 'Completed').forEach(t => t.status = 'Returned'); } }, approve ? 'Onboarding closed as Completed 🎉'.replace(' 🎉', '') : 'Returned to task owners', approve ? 'ok' : 'info');
    /* LIVE: persist the completion decision — approve completes the
       onboarding (and closes every still-open task), return sends it back
       to in_progress with the reviewer's reason on the audit trail. */
    const lr = liveRow(id);
    if (lr) goPersist({ action: 'hr-close', employeeDbId: lr.empDbId, approve: !!approve, reason: reason || '' }).then(() => refreshLive()).catch(e => toast(`Server save failed: ${e.message}`, 'error'));
  },
  // tasks
  addTask(t) { mut(d => { const id = 'TSK-' + String(d.tasks.length + 1).padStart(4, '0'); const o = d.onb.find(x => x.id === t.onb); d.tasks.push({ id, comments: [], done: '', key: '', status: 'Not Started', phase: phaseOf(diffDays(t.due, o.doj)), ...t }); hist(o, `Task added: ${t.title} → ${t.assignee}`); }, 'Task created and assignee notified');
    /* LIVE: create the real OnboardingTask row (+ notify the joiner). */
    const lr = liveRow(t.onb);
    if (lr) {
      goPersist({ action: 'add-task', employeeDbId: lr.empDbId, title: t.title, category: t.cat, owner: t.owner, assignee: t.assignee, dueDate: t.due, notes: t.desc })
        .then(() => refreshLive())
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  /* A DB-backed task id (hydrated tasks carry the real OnboardingTask id).
     Locally-created tasks still use the TSK-#### prototype ids until the
     post-save hydration replaces them. */
  taskAct(id, act, note) {
    const t0 = (getState().tasks || []).find(x => x.id === id);
    mut(d => {
      const t = d.tasks.find(x => x.id === id); const o = d.onb.find(x => x.id === t.onb);
      if (act === 'start') t.status = 'In Progress';
      if (act === 'submit') { if (t.approval) t.status = 'Pending Approval'; else { t.status = 'Completed'; t.done = TODAY; } }
      if (act === 'approve') { t.status = 'Completed'; t.done = TODAY; }
      if (act === 'return') t.status = 'Returned';
      if (act === 'skip') { t.status = 'Skipped'; }
      if (act === 'reopen') { t.status = 'In Progress'; t.done = ''; }
      if (note) t.comments.push({ by: ME, ts: nowStamp(), text: note });
      hist(o, `Task “${t.title}” — ${{ start: 'started', submit: t.approval ? 'submitted for approval' : 'completed', approve: 'approved', return: 'returned', skip: 'skipped', reopen: 'reopened' }[act]}${note ? ': ' + note : ''}`);
    }, { start: 'Task started', submit: 'Task submitted', approve: 'Task approved & completed', return: 'Task returned to owner', skip: 'Task skipped', reopen: 'Task reopened' }[act]);
    /* LIVE: persist the workflow transition so Start / Submit / Approve /
       Return / Skip / Reopen survive a reload and stay in sync for every
       role working the same queue. */
    if (t0 && _state.live && !/^TSK-/.test(id)) {
      const stMap = { start: 'in_progress', submit: t0.approval ? 'submitted' : 'completed', approve: 'completed', return: 'in_progress', skip: 'skipped', reopen: 'in_progress' };
      goPersist({ action: 'task-status', employeeDbId: (liveRow(t0.onb) || {}).empDbId, taskId: id, status: stMap[act] || 'in_progress', note: note || '' })
        .then(() => refreshLive())
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  updateTask(id, patch, msg) { mut(d => { Object.assign(d.tasks.find(x => x.id === id), patch); }, msg);
    /* LIVE: persist Edit-task changes (title, category, owner role, due
       date, instructions) so the queue stays consistent across devices. */
    if (_state.live && !/^TSK-/.test(id)) {
      goPersist({ action: 'task-update', employeeDbId: (liveRow(patch.onb || (getState().tasks.find(x => x.id === id) || {}).onb) || {}).empDbId, taskId: id, title: patch.title, category: patch.cat, owner: patch.owner, dueDate: patch.due, notes: patch.desc })
        .then(() => refreshLive())
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  comment(id, text) { mut(d => { d.tasks.find(x => x.id === id).comments.push({ by: ME, ts: nowStamp(), text }); }, 'Comment added');
    /* LIVE: record the comment on the task's audit trail (replayed as
       Activity Log history for the joiner's onboarding). */
    if (text && String(text).trim()) {
      const t0 = (getState().tasks || []).find(x => x.id === id);
      if (t0 && _state.live && !/^TSK-/.test(id)) {
        goPersist({ action: 'task-comment', employeeDbId: (liveRow(t0.onb) || {}).empDbId, taskId: id, comment: String(text).trim() })
          .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
      }
    }
  },
  // docs & bgv
  setDoc(id, name, status, reason) { mut(d => { const o = d.onb.find(x => x.id === id); const doc = o.docs.find(x => x.name === name); doc.status = status; doc.reason = reason || ''; doc.on = TODAY; hist(o, `Document “${name}” ${status.toLowerCase()}${reason ? ' — ' + reason : ''}`); }, `Document ${status.toLowerCase()}`); },
  verifyAllDocs(id) { mut(d => { const o = d.onb.find(x => x.id === id); o.docs.forEach(x => { if (x.status === 'Submitted') x.status = 'Verified'; }); hist(o, 'All submitted documents verified'); }, 'All submitted documents verified'); },
  uploadDoc(id, name, file) { mut(d => { const o = d.onb.find(x => x.id === id); const doc = o.docs.find(x => x.name === name); doc.status = 'Submitted'; doc.file = file; doc.on = TODAY; doc.reason = ''; hist(o, `Uploaded “${name}”`, o.name); }, 'Document uploaded'); },
  initiateBgv(id, p) { mut(d => { const o = d.onb.find(x => x.id === id); o.bgv = { status: 'In Progress', vendor: p.vendor, caseId: 'BGV-' + (7900 + Math.floor(Math.random() * 99)), initiated: TODAY, closed: '', checks: p.checks.map(c => ({ name: c, status: 'In Progress', remarks: '' })), consent: p.consent, report: false, tat: p.tat }; hist(o, `BGV initiated with ${p.vendor} (${p.checks.length} checks)`); }, 'BGV initiated — consent link sent to joiner'); },
  setCheck(id, idx, status, remarks) { mut(d => { const o = d.onb.find(x => x.id === id); Object.assign(o.bgv.checks[idx], { status, remarks: remarks || '' }); if (status === 'Discrepancy') o.bgv.status = 'Discrepancy'; else if (o.bgv.checks.every(c => c.status === 'Verified')) { o.bgv.status = 'Clear'; o.bgv.closed = TODAY; o.bgv.report = true; hist(o, 'All BGV checks verified — case closed as Clear', 'System'); } else if (!o.bgv.checks.some(c => c.status === 'Discrepancy')) o.bgv.status = 'In Progress'; hist(o, `BGV check “${o.bgv.checks[idx].name}” → ${status}`); }, `Check marked ${status}`); },
  closeBgv(id, status, remarks) { mut(d => { const o = d.onb.find(x => x.id === id); o.bgv.status = status; o.bgv.closed = TODAY; o.bgv.remarks = remarks; if (status === 'Clear') o.bgv.checks.forEach(c => c.status = c.status === 'Discrepancy' ? 'Verified' : 'Verified'); hist(o, `BGV final verdict: ${status}${remarks ? ' — ' + remarks : ''}`); }, `BGV case closed as ${status}`); },
  // IT & assets
  addIt(r) {
    let notifySpec = null;
    mut(d => {
      d.it.unshift({ id: 'ITP-00' + (300 + d.it.length), date: TODAY, status: 'Requested', role: r.roleProfile || r.role || '', ...r });
      const o = d.onb.find(x => x.id === r.onb); hist(o, 'IT account provisioning request raised');
      if (o && o.empDbId) notifySpec = { title: 'IT account setup started', message: `Your official email (${r.email}) and application access are being provisioned by IT.`, link: '/genspark-onboarding?tab=assets', category: 'onboarding', employeeIds: [o.empDbId] };
    }, 'IT provisioning request submitted');
    if (notifySpec) pushNotify(notifySpec);
    /* LIVE: persist the request (ItProvisioning row + it_setup task +
       joiner notification) so it survives a reload. roleProfile is the
       profile chosen on the form (never a designation fallback). */
    const lr = liveRow(r.onb);
    if (lr) {
      goPersist({ action: 'add-it', employeeDbId: lr.empDbId, email: r.email, username: r.username, apps: r.apps, roleProfile: r.roleProfile || r.role || '', vpn: r.vpn, device: r.device, itOwner: r.itOwner, remarks: r.remarks }, GO_ASSETS_URL)
        .then(() => refreshLive())
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  setIt(id, status, remarks) {
    let notifySpec = null;
    const row = (getState().it || []).find(x => x.id === id);
    mut(d => {
      const r = d.it.find(x => x.id === id); r.status = status; if (remarks) r.remarks = remarks;
      const o = d.onb.find(x => x.id === r.onb); hist(o, `IT request ${id} → ${status}`, 'IT');
      if (status === 'Provisioned' && o && o.empDbId) notifySpec = { title: 'Your IT accounts are ready', message: `Official email ${r.email} and application access have been provisioned. You are ready for Day 1.`, link: '/genspark-onboarding?tab=assets', category: 'onboarding', employeeIds: [o.empDbId] };
    }, `Request marked ${status}`);
    if (notifySpec) pushNotify(notifySpec);
    /* LIVE: Start / Mark Provisioned / Reject persist to ItProvisioning
       (and keep the it_setup checklist task in sync). */
    if (row && row._dbId) {
      const stMap = { 'In Progress': 'in_progress', 'Provisioned': 'completed', 'Rejected': 'rejected' };
      goPersist({ action: 'set-it', requestId: row._dbId, status: stMap[status] || status, reason: remarks || '' }, GO_ASSETS_URL)
        .then(() => refreshLive())
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  allocate(p) {
    let notifySpec = null;
    const arow = (getState().assets || []).find(x => x.id === p.asset);
    mut(d => {
      const a = d.assets.find(x => x.id === p.asset); Object.assign(a, { status: 'Allocated', to: p.onb, date: p.date, by: p.by, cond: p.cond, ret: p.ret, remarks: p.remarks, ack: 'Pending' });
      const o = d.onb.find(x => x.id === p.onb); hist(o, `Asset ${a.id} (${a.name}) allocated by ${p.by}${p.notify ? ' — employee notified to acknowledge' : ''}`);
      if (p.notify && o && o.empDbId) notifySpec = { title: `Asset issued: ${a.name}`, message: `${a.name} (${a.id}) has been issued to you by ${p.by}. Please acknowledge receipt.`, link: '/genspark-onboarding?tab=assets', category: 'onboarding', employeeIds: [o.empDbId] };
    }, 'Asset assigned & employee notified');
    if (notifySpec) pushNotify(notifySpec);
    /* LIVE: AssetAssignment row + Asset.status='assigned' + notification. */
    const lr = liveRow(p.onb);
    if (lr && arow && arow._dbId) {
      goPersist({ action: 'allocate', assetDbId: arow._dbId, employeeDbId: lr.empDbId, assignedDate: p.date, condition: p.cond, issuedByName: p.by, expectedReturnDate: p.ret || '', remarks: p.remarks || '', notify: p.notify !== false }, GO_ASSETS_URL)
        .then(() => refreshLive())
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  ackAsset(id, by, sigData) { mut(d => { const a = d.assets.find(x => x.id === id); a.ack = 'Acknowledged'; a.ackBy = by || ME; a.ackOn = TODAY; if (sigData) a.sig = sigData; const o = d.onb.find(x => x.id === a.to); hist(o, `Asset ${a.id} receipt acknowledged`, by || o.name); }, 'Asset receipt acknowledged');
    /* LIVE: store the digital signature with the assignment. */
    const arow = (getState().assets || []).find(x => x.id === id);
    if (arow && arow._asId && sigData) {
      goPersist({ action: 'ack-asset', assignmentDbId: arow._asId, signatureData: sigData, signedByName: by || ME }, GO_ASSETS_URL)
        .then(() => refreshLive())
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  returnAsset(id, cond) { const arow = (getState().assets || []).find(x => x.id === id); mut(d => { const a = d.assets.find(x => x.id === id); const o = d.onb.find(x => x.id === a.to); if (o) hist(o, `Asset ${a.id} returned / revoked`); Object.assign(a, { status: cond === 'Damaged' ? 'In Repair' : 'Available', to: '', ack: '', ackBy: '', ackOn: '', sig: '', date: '', cond: cond || a.cond }); }, 'Asset returned to inventory');
    /* LIVE: close the assignment + free the asset in inventory. */
    if (arow && arow._asId) {
      goPersist({ action: 'return-asset', assignmentDbId: arow._asId, condition: cond }, GO_ASSETS_URL)
        .then(() => refreshLive())
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  addAsset(a) { mut(d => { d.assets.push({ status: 'Available', to: '', date: '', by: '', ack: '', ackBy: '', ackOn: '', sig: '', ret: '', ...a }); }, 'Asset added to inventory');
    /* LIVE: create the real Asset row (available in inventory) — with the
       full procurement detail: model, location, purchase date/cost,
       warranty expiry and notes (Add Asset field completeness). */
    goPersist({ action: 'add-asset', assetTag: a.id, name: a.name, category: a.cat, serialNumber: a.serial, brand: a.brand || '', model: a.model || '', location: a.loc || '', condition: a.cond || 'Good', purchaseDate: a.pur || '', purchaseCost: a.cost === '' || a.cost === undefined || a.cost === null ? null : Number(a.cost), warrantyExpiry: a.war || '', notes: a.notes || '' }, GO_ASSETS_URL)
      .then(() => refreshLive())
      .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
  },
  // payroll
  savePayroll(id, patch, msg, h) { mut(d => { const o = d.onb.find(x => x.id === id); Object.assign(o.payroll, patch); if (h) hist(o, h); }, msg); },
  // policy
  savePolicy(p) { mut(d => { const i = d.policies.findIndex(x => x.id === p.id); if (i >= 0) d.policies[i] = p; else { p.id = 'POL-' + String(d.policies.length + 1).padStart(2, '0'); d.policies.push(p); } }, 'Policy saved');
    /* LIVE: persist module-native policies to the Policy table so they survive
       a reload and reach every surface (state hydration reads Policy). Leave
       category posts with category='leave' — the exact API Leave → Leave Setup
       uses — so the policy is first-class in both modules. Synced overlays
       (LP-* / AP-*) and local demo ids stay local. */
    const POLICY_CAT_MAP = { 'HR': 'hr', 'Ethics': 'code_of_conduct', 'Compliance': 'compliance', 'IT & Security': 'it', 'Legal': 'legal', 'Finance': 'finance', 'Leave': 'leave' };
    const dbCat = POLICY_CAT_MAP[p.cat];
    const isDbId = p.id && !/^(LP|AP|POL)-/.test(String(p.id));
    if (_state.live && dbCat && !p.synced) {
      const body = { title: p.name, category: dbCat, description: p.desc || `${p.name} — published from the onboarding Policy Acknowledgement library`, version: p.ver, status: String(p.status || 'Active').toLowerCase() === 'active' ? 'active' : 'draft', effectiveDate: p.eff || null };
      fetch('/api/policies', { method: isDbId ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) }, credentials: 'include', body: JSON.stringify(isDbId ? { ...body, id: p.id } : body) })
        .then(async res => { if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'Policy save failed on the server'); } refreshLive(); })
        .catch(e => toast(`Saved locally — server sync failed: ${e.message}`, 'err'));
    }
  },
  assignPolicy(pid, ids) { mut(d => { ids.forEach(id => { const o = d.onb.find(x => x.id === id); if (!o.policies.find(p => p.id === pid)) { o.policies.push({ id: pid, status: 'Pending', on: '', sig: '' }); hist(o, `Policy ${pid} assigned for acknowledgement`); } }); }, `Policy assigned to ${ids.length} joiner(s)`);
    /* LIVE: create the “Acknowledge <policy>” compliance task for every
       joiner through the same API the per-employee Assign Policy uses, so
       the assignment lands in the joiner portal and survives reload. */
    if (_state.live && !/^(AP|LP|POL)-/.test(String(pid))) {
      Promise.allSettled(ids.map(id => {
        const lr = liveRow(id);
        if (!lr) return Promise.reject(new Error('not a live onboarding'));
        return fetch('/api/onboarding/policy-assignments', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) }, credentials: 'include', body: JSON.stringify({ employeeId: lr.empDbId, policyId: pid }) })
          .then(async res => { if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'assignment failed'); } return j; });
      }))
        .then(rs => { const failed = rs.filter(r => r.status === 'rejected').length; if (failed) toast(`${failed} assignment${failed > 1 ? 's' : ''} failed on the server`, 'error'); refreshLive(); });
    }
  },
  ackPolicy(id, pid, sig) { mut(d => { const o = d.onb.find(x => x.id === id); const p = o.policies.find(x => x.id === pid); Object.assign(p, { status: 'Acknowledged', on: TODAY, sig }); hist(o, `Policy ${pid} acknowledged with e-signature`, o.name); }, 'Policy acknowledged — thank you!');
    /* LIVE: record the acknowledgment on the PolicyAcknowledgment table via
       the same self-service API the Policies module uses, so the tracker,
       the profile and the compliance reports all see it after reload. */
    if (_state.live && !/^(AP|LP|POL)-/.test(String(pid))) {
      fetch('/api/policies/acknowledgments', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) }, credentials: 'include', body: JSON.stringify({ policyId: pid, action: 'accepted', comments: 'Acknowledged from the onboarding portal' }) })
        .then(async res => { if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'ack failed on the server'); } refreshLive(); })
        .catch(e => toast(`Saved locally — server sync failed: ${e.message}`, 'err'));
    }
  },
  viewPolicy(id, pid) { mut(d => { const o = d.onb.find(x => x.id === id); const p = o.policies.find(x => x.id === pid); if (p.status === 'Pending') p.status = 'Viewed'; }); },
  // training
  saveSession(s) {
    let notifySpec = null;
    mut(d => {
      const i = d.sessions.findIndex(x => x.id === s.id); const isNew = i < 0;
      if (i >= 0) d.sessions[i] = s; else { s.id = 'TRN-' + String(d.sessions.length + 1).padStart(2, '0'); d.sessions.push(s); }
      s.parts.forEach(id => { const o = d.onb.find(x => x.id === id); if (o) hist(o, `Invited to “${s.title}” on ${fmtD(s.date)}`); });
      const ids = s.parts.map(id => (d.onb.find(x => x.id === id) || {}).empDbId).filter(Boolean);
      const trainerIds = empIdsFor(d, [s.trainer]);
      if (ids.length || trainerIds.length) notifySpec = { title: `${isNew ? 'Invited' : 'Updated'}: ${s.title}`, message: `${isNew ? 'You are invited to' : 'Details changed for'} “${s.title}” on ${fmtD(s.date)} at ${s.time} (${s.mode}). Facilitator: ${s.trainer}.`, link: '/genspark-onboarding?tab=training', category: 'onboarding', employeeIds: [...new Set([...ids, ...trainerIds])] };
    }, 'Session saved & calendar invites sent');
    if (notifySpec) pushNotify(notifySpec);
    /* LIVE: persist the session to the Training table so it survives
       reloads (the state endpoint re-hydrates sessions from there), then
       enroll every invited joiner — enrollment + linked onboarding task +
       joiner notification go through the same API the per-employee
       Assign Training flow uses. */
    if (_state.live) {
      (async () => {
        try {
          const t = String(s.time || '10:00');
          const startDate = new Date(`${s.date}T${/^\d{1,2}:\d{2}$/.test(t) ? t.padStart(5, '0') : '10:00'}:00`);
          const endDate = new Date(startDate.getTime() + (Number(s.dur) || 60) * 60000);
          const mode = s.mode === 'In-person' ? 'in-person' : s.mode === 'Hybrid' ? 'hybrid' : 'online';
          const cat = /compliance/i.test(String(s.type || '')) ? 'compliance'
            : /department/i.test(String(s.type || '')) ? 'department' : 'induction';
          const payload = {
            title: s.title,
            description: `${s.notes || s.title} — scheduled from Onboarding → Training & Induction${s.link ? ` (meeting: ${s.link})` : ''}`,
            category: cat,
            trainer: s.trainer,
            startDate: startDate.toISOString(),
            endDate: endDate.toISOString(),
            location: s.mode === 'Virtual' ? (s.platform || 'Online') : (s.venue || ''),
            mode,
            maxParticipants: Number(s.cap) || 25,
          };
          /* A hydrated live session carries the REAL Training id (cuid) —
             update it in place; only a brand-new session creates a row. */
          const isDbId = s.id && !/^TRN-/.test(String(s.id));
          const res = await fetch(isDbId ? `/api/training/${s.id}` : '/api/training', {
            method: isDbId ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) },
            credentials: 'include',
            body: JSON.stringify(isDbId ? payload : payload),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json.error || 'server error');
          const trainingId = isDbId ? s.id : (json && json.training && json.training.id);
          if (trainingId && Array.isArray(s.parts) && s.parts.length) {
            const empIds = [...new Set(s.parts.map(id => (liveRow(id) || {}).empDbId).filter(Boolean))];
            if (empIds.length) {
              const rs = await Promise.allSettled(empIds.map(employeeId =>
                fetch('/api/onboarding/trainings', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) },
                  credentials: 'include',
                  body: JSON.stringify({ employeeId, trainingId }),
                }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'enroll failed'); return j; }),
              ));
              const failed = rs.filter(r => r.status === 'rejected').length;
              if (failed) toast(`${failed} enrollment${failed > 1 ? 's' : ''} failed on the server`, 'error');
            }
          }
          refreshLive();
        } catch (e) {
          toast(`Saved locally — server sync failed: ${e.message}`, 'err');
        }
      })();
    }
  },
  setAtt(sid, oid, v) { mut(d => { const s = d.sessions.find(x => x.id === sid); s.att[oid] = v; }); },
  // buddy
  assignTeam(id, manager, buddy, note, ids) {
    let notifySpec = null;
    mut(d => {
      const o = d.onb.find(x => x.id === id); const ch = [];
      if (o.manager !== manager) ch.push('manager → ' + manager); if (o.buddy !== buddy) ch.push('buddy → ' + (buddy || 'none'));
      o.manager = manager; o.buddy = buddy;
      o.reviews.forEach(r => { if (r.status !== 'Completed') r.reviewer = manager; });
      hist(o, `Team updated: ${ch.join(', ') || 'no change'}${note ? ' — ' + note : ''}`);
      const ids0 = empIdsFor(d, [manager, buddy]); if (o.empDbId) ids0.push(o.empDbId);
      if (ids0.length) notifySpec = { title: `You are the ${ch.length > 1 ? 'manager & buddy' : ch[0]?.startsWith('manager') ? 'reporting manager' : 'onboarding buddy'} for ${o.name}`, message: `${o.name} (${o.title}, ${o.dept}) joins on ${fmtD(o.doj)}. Manager: ${manager}${buddy ? ' · Buddy: ' + buddy : ''}. ${note || ''}`.trim(), link: '/genspark-onboarding?tab=buddy', category: 'onboarding', employeeIds: [...new Set(ids0)] };
    }, 'Manager & buddy assignment saved — both have been notified');
    if (notifySpec) pushNotify(notifySpec);
    /* LIVE: persist to Employee.reportingManagerId / buddyEmployeeId (+ the
       preboarding link & open buddy_setup tasks). ids = { managerDbId, buddyDbId }. */
    const lr = liveRow(id);
    if (lr) {
      const payload = { action: 'assign-team', employeeDbId: lr.empDbId };
      if (ids && ids.managerDbId) payload.managerDbId = ids.managerDbId;
      if (ids && ids.buddyDbId !== undefined) payload.buddyDbId = ids.buddyDbId || '';
      if (payload.managerDbId || payload.buddyDbId !== undefined) {
        goPersist(payload)
          .then(() => refreshLive())
          .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
      }
    }
  },
  savePool(pool) { mut(d => { d.buddyPool = pool; }, 'Buddy pool updated'); },
  logCheckin(c) { mut(d => { d.checkins.unshift({ id: 'CHK-' + (d.checkins.length + 1), ...c }); const o = d.onb.find(x => x.id === c.onb); hist(o, `${c.type} check-in logged by ${c.by}`); const t = d.tasks.find(t => t.onb === c.onb && /buddy check-in/i.test(t.title) && t.status !== 'Completed'); if (t && c.type === 'Buddy') { t.status = 'Completed'; t.done = TODAY; } }, 'Check-in logged'); },
  // reviews
  submitReview(id, type, data) { mut(d => { const o = d.onb.find(x => x.id === id); const r = o.reviews.find(x => x.type === type); Object.assign(r, data, { status: 'Completed', on: TODAY }); hist(o, `${type}-day review submitted — outcome: ${data.outcome}`, r.reviewer); if (data.outcome === 'At Risk') notify(d, `${o.name} flagged At Risk in ${type}-day review`, 'reviews'); }, `${type}-day review submitted`);
    /* LIVE: persist the submitted review on the same OnboardingTask row the
       state endpoint hydrates reviews from — outcome/ratings/comments/actions
       ride in the notes JSONB so the content survives reload (was lost). */
    const lr = liveRow(id);
    if (lr) {
      goPersist({ action: 'submit-review', employeeDbId: lr.empDbId, type, outcome: data.outcome || 'On Track', ratings: data.ratings || null, comments: data.comments || '', actions: data.actions || '', emp: data.emp || '' })
        .then(() => refreshLive())
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  // Schedule a follow-up review session for a joiner (HR side). The 30/60/90
  // due dates are computed automatically from the joining date; the meeting
  // is assigned to the reporting manager. Both manager & joiner are notified.
  scheduleReview(p) {
    let notifySpec = null;
    const r = mut(d => {
      const o = d.onb.find(x => x.id === p.id); if (!o) return null;
      let rev = o.reviews.find(x => x.type === p.type);
      if (!rev) { rev = { type: p.type, due: p.due, reviewer: p.reviewer || o.manager, status: 'Scheduled', outcome: '', ratings: null, comments: '', actions: '', emp: '', on: '' }; o.reviews.push(rev); o.reviews.sort((a, b) => a.type - b.type); }
      rev.due = p.due; rev.reviewer = p.reviewer || o.manager; rev.status = 'Scheduled';
      rev.meeting = { date: p.meeting?.date || p.due, time: p.meeting?.time || '10:00', mode: p.meeting?.mode || 'Virtual', platform: p.meeting?.platform || '', link: p.meeting?.link || '', notes: p.meeting?.notes || '' };
      hist(o, `${p.type}-day review scheduled — meeting on ${fmtD(rev.meeting.date)} (${rev.meeting.mode}) with ${rev.reviewer}`);
      notify(d, `${o.name}'s ${p.type}-day review scheduled for ${fmtD(rev.meeting.date)}`, 'reviews');
      const ids = empIdsFor(d, [rev.reviewer]); if (o.empDbId) ids.push(o.empDbId);
      if (ids.length) notifySpec = { title: `${p.type}-day review scheduled — ${o.name}`, message: `Review meeting on ${fmtD(rev.meeting.date)} at ${rev.meeting.time} (${rev.meeting.mode})${rev.meeting.link ? ' · ' + rev.meeting.link : ''}. Reviewer: ${rev.reviewer}.`, link: '/genspark-onboarding?tab=reviews', category: 'onboarding', employeeIds: [...new Set(ids)] };
      return rev;
    }, null);
    if (notifySpec) pushNotify(notifySpec);
    /* LIVE: persist the scheduled meeting as the "<N>-day review"
       OnboardingTask row (category follow_up) the state endpoint hydrates
       reviews from — meeting details ride in notes JSONB. */
    const lrS = liveRow(p.id);
    if (lrS && r) {
      goPersist({ action: 'schedule-review', employeeDbId: lrS.empDbId, type: p.type, dueDate: (r.meeting && r.meeting.date) || p.due, meeting: r.meeting || {} })
        .then(() => refreshLive())
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
    return r;
  },
  rescheduleReview(id, type, date, meeting) {
    let notifySpec = null;
    mut(d => {
      const o = d.onb.find(x => x.id === id); const r = o.reviews.find(x => x.type === type); r.due = date;
      if (meeting) r.meeting = { ...(r.meeting || {}), ...meeting };
      hist(o, `${type}-day review rescheduled${meeting && meeting.date ? ` — new meeting on ${fmtD(meeting.date)}` : ` to ${fmtD(date)}`}`);
      const ids = empIdsFor(d, [r.reviewer]); if (o.empDbId) ids.push(o.empDbId);
      if (ids.length) notifySpec = { title: `${type}-day review rescheduled — ${o.name}`, message: `New schedule: ${meeting && meeting.date ? fmtD(meeting.date) + (meeting.time ? ' at ' + meeting.time : '') : fmtD(date)}${r.meeting && r.meeting.link ? ' · ' + r.meeting.link : ''}.`, link: '/genspark-onboarding?tab=reviews', category: 'onboarding', employeeIds: [...new Set(ids)] };
    }, 'Review rescheduled — manager & joiner notified');
    if (notifySpec) pushNotify(notifySpec);
    /* LIVE: persist the new date/meeting on the review task row. */
    const lrR = liveRow(id);
    if (lrR) {
      goPersist({ action: 'reschedule-review', employeeDbId: lrR.empDbId, type, date, meeting: meeting || null })
        .then(() => refreshLive())
        .catch(e => toast(`Server save failed: ${e.message}`, 'error'));
    }
  },
  addSurvey(s) { mut(d => { d.survey.unshift(s); }, 'Thanks for your feedback!'); },
  // templates & settings
  /* ── Task C/D LIVE WIRING: templates persist to OnboardingTemplatePackage ──
     Save → POST (new) / PATCH (existing, via the DB id) on
     /api/onboarding/template-packages — the SAME API the real HRMS template
     library uses, so templates survive reload and are shared across devices.
     Store task vocabulary (CATS / OWNER_ROLES) maps to the server vocabulary
     with the exact inverse maps used by list-actions. */
  saveTemplate(t) {
    let saved = null; let dbId = t._dbId || (t.id && !/^TPL-/.test(String(t.id)) ? t.id : '');
    mut(d => { t.updated = TODAY; t.by = ME; if (!t.tasks || !t.tasks.length) t.tasks = withIds(BASE_TASKS, 'ts' + Date.now()); const i = d.templates.findIndex(x => x.id === t.id); if (t.isDefault) d.templates.forEach(x => x.isDefault = false); if (i >= 0) d.templates[i] = t; else { t.id = 'TPL-' + String(d.templates.length + 1).padStart(3, '0'); d.templates.push(t); } saved = t; }, 'Template saved');
    if (!_state.live || !saved) return;
    (async () => {
      try {
        const st = getState();
        const polName = pid => { const p = (st.policies || []).find(x => x.id === pid); return { policyId: pid, title: p ? p.name : pid, version: p ? p.ver : '' }; };
        const sesName = sid => { const x = (st.sessions || []).find(y => y.id === sid); return { title: x ? x.title : String(sid) }; };
        const payload = {
          name: saved.name,
          description: saved.desc || '',
          department: (saved.depts && saved.depts[0]) || null,
          employmentType: (saved.types && saved.types[0]) || null,
          workMode: (saved.locations && saved.locations[0]) || null,
          targetDays: Number(saved.duration) || 14,
          requiredPolicies: (saved.policies || []).map(polName),
          requiredTrainings: (saved.sessions || []).map(sesName),
          followUpSchedule: saved.reviews || [30, 60, 90],
          tasks: (saved.tasks || []).map(x => ({ task: x.title, category: GO_CAT_OUT[x.cat] || x.cat || 'general', ownerRole: GO_OWNER_OUT[x.owner] || null, dueOffsetDays: Number(x.due) || 0, priority: 'medium', mandatory: true })),
        };
        const isDb = Boolean(dbId);
        const res = await fetch(isDb ? `/api/onboarding/template-packages/${dbId}` : '/api/onboarding/template-packages', {
          method: isDb ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) },
          credentials: 'include',
          body: JSON.stringify(payload),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || 'template save failed');
        mut(d => { const rec = d.templates.find(x => x.id === saved.id); if (rec && j.package && j.package.id) rec._dbId = j.package.id; }, null);
        toast('Template saved — synced for every device', 'ok');
        refreshLive();
      } catch (e) {
        toast(`Saved locally — server sync failed: ${e.message}`, 'err');
      }
    })();
  },
  delTemplate(id) {
    const t = (getState().templates || []).find(x => x.id === id);
    mut(d => { d.templates = d.templates.filter(x => x.id !== id); }, 'Template deleted');
    const dbId = t && (t._dbId || (t.id && !/^TPL-/.test(String(t.id)) ? t.id : ''));
    if (_state.live && dbId) {
      fetch(`/api/onboarding/template-packages/${dbId}`, { method: 'DELETE', headers: getAuthHeaders() || {}, credentials: 'include' })
        .then(async res => { if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'delete failed'); } refreshLive(); })
        .catch(e => toast(`Deleted locally — server sync failed: ${e.message}`, 'err'));
    }
  },
  /* Server template packages → the module's template shape. Docs / BGV
     package / session slots fall back to the standard template defaults when
     the package does not carry them, so "Start Onboarding" keeps working for
     hydrated templates. */
  hydrateTemplates(packages) {
    if (!Array.isArray(packages)) return;
    const base = (getState().templates || []).find(x => x.id === 'TPL-001');
    mut(d => {
      d.templates = packages.map(p => ({
        id: p.id,
        _dbId: p.id,
        name: p.name,
        desc: p.description || '',
        depts: p.department ? [p.department] : [],
        types: p.employmentType ? [p.employmentType] : [],
        locations: p.workMode ? [p.workMode] : [],
        duration: Number(p.targetDays) || 90,
        active: String(p.status || 'active') === 'active',
        isDefault: Boolean(p.followUpSchedule && Array.isArray(p.followUpSchedule) && p.followUpSchedule.length && false),
        buddy: true,
        reviews: Array.isArray(p.followUpSchedule) && p.followUpSchedule.length ? p.followUpSchedule.filter(n => [30, 45, 60, 90, 180].includes(Number(n))).map(Number) : (base ? base.reviews : [30, 60, 90]),
        bgvPkg: base ? base.bgvPkg : ['Identity', 'Address', 'Education', 'Employment', 'Criminal Record'],
        docs: base ? base.docs.map(x => x) : [],
        policies: Array.isArray(p.requiredPolicies) ? p.requiredPolicies.map(x => (x && x.policyId) || x).filter(Boolean) : [],
        sessions: Array.isArray(p.requiredTrainings) ? p.requiredTrainings.map(x => (x && x.title) || x) : [],
        tasks: (p.tasks || []).map((x, i) => ({ id: 'sv' + (i + 1), title: x.task, cat: GO_CAT_IN[String(x.category).toLowerCase()] || 'General', owner: GO_OWNER_IN[String(x.ownerRole || '').toLowerCase()] || 'HR', due: Number(x.dueOffsetDays) || 0 })),
        updated: p.updatedAt ? String(p.updatedAt).slice(0, 10) : '',
        by: p.createdByName || '—',
      }));
    }, null);
  },
  /* Server module settings (Settings tab) → the store. Keeps local defaults
     for any section the server row does not carry yet. */
  hydrateModuleSettings(mod) {
    if (!mod || typeof mod !== 'object' || !mod.settings) return;
    mut(d => {
      const sv = mod.settings;
      const merged = structuredClone(d.settings);
      for (const k of Object.keys(sv || {})) {
        if (sv[k] && typeof sv[k] === 'object' && !Array.isArray(sv[k]) && merged[k] && typeof merged[k] === 'object' && !Array.isArray(merged[k])) merged[k] = { ...merged[k], ...sv[k] };
        else merged[k] = sv[k];
      }
      d.settings = merged;
      try { localStorage.setItem('ob_module_settings', JSON.stringify(mod)); } catch (e2) { }
    }, null);
  },
  /* Settings tab → Save Settings. Local state updates instantly; the whole
     configuration block also persists server-side (Setting row key
     'moduleSettings', /api/genspark-onboarding/settings) so it is shared
     across devices and survives reloads (was browser-local only). */
  saveSettings(s) {
    mut(d => { d.settings = s; }, 'Settings saved');
    if (!_state.live) return;
    fetch('/api/genspark-onboarding/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) },
      credentials: 'include',
      body: JSON.stringify({ moduleSettings: s }),
    })
      .then(async res => { if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'settings save failed'); } })
      .catch(e => toast(`Saved locally — server sync failed: ${e.message}`, 'err'));
  },
  addCandidate(c) {
    let srvId = '';
    mut(d => { const rec = { id: 'CAN-' + (2100 + d.candidates.length), status: 'Offer Accepted', accepted: TODAY, offer: TODAY, ...c }; d.candidates.unshift(rec); srvId = rec.id; }, 'Joiner added to Ready to Onboard');
    // ── LIVE WIRING: persist the manual joiner as a PreboardingCandidate
    //    (status offer_accepted) so it survives re-hydration and enters the
    //    standard preboarding → onboarding cascade. ──
    try {
      fetch('/api/genspark-onboarding/candidates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) },
        credentials: 'include',
        body: JSON.stringify({ name: c.name, email: c.email, phone: c.phone, dept: c.dept, title: c.title, doj: c.doj, type: c.type, ctc: c.ctc, recruiter: c.recruiter, company: c.company, req: c.req }),
      }).then(r => r.json()).then(j => {
        if (j && j.error) { toast('Added locally — server sync failed: ' + j.error, 'err'); return; }
        if (j && j.ok && j.id) mut(d => { const rec = d.candidates.find(x => x.id === srvId); if (rec) rec.srvId = j.id; });
      }).catch(() => toast('Added locally — server sync failed (offline?)', 'err'));
    } catch (e) { /* silent */ }
  },
  setCand(id, status, reason) {
    mut(d => { const c = d.candidates.find(x => x.id === id); c.status = status; c.reason = reason; }, `Candidate marked ${status}`);
    // ── LIVE WIRING: persist queue status changes for candidates that exist
    //    server-side (PB-* = preboarding queue id; srvId = manual joiner). ──
    const c = getState().candidates.find(x => x.id === id);
    const srvId = c ? (c.srvId || (String(c.id).startsWith('PB-') ? String(c.id).slice(3) : '')) : '';
    if (!srvId) return;
    try {
      fetch('/api/genspark-onboarding/candidates', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(getAuthHeaders() || {}) },
        credentials: 'include',
        body: JSON.stringify({ id: srvId, status, reason: reason || '' }),
      }).catch(() => null);
    } catch (e) { /* silent */ }
  },
  readNotifs() { mut(d => d.notifs.forEach(n => n.read = true)); },
  /* Re-pull the cross-module sync feed (departments, leave policies,
     attendance policies, joiners…). Called after a policy was CREATED here
     through a synced module's form, so the new policy lands in the library
     (and its own module) immediately. */
  async refreshSync() {
    try {
      let cid = null;
      try { cid = useCompanyContextStore.getState().effectiveCompanyId?.() || null; } catch (e) { /* context not hydrated */ }
      const url = '/api/genspark-onboarding/sync-data' + (cid ? `?companyId=${encodeURIComponent(cid)}` : '');
      const res = await fetch(url, { headers: getAuthHeaders(), credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data === 'object') OB.setSync(data);
      }
    } catch (e) { /* silent — the next hydration picks it up */ }
    refreshLive();
  },
  addSchedule(s) { mut(d => { d.scheduled.push({ id: 'SCH-' + (d.scheduled.length + 1), ...s }); }, 'Report scheduled'); },
  delSchedule(id) { mut(d => { d.scheduled = d.scheduled.filter(s => s.id !== id); }, 'Schedule removed'); },
  // ─── Live sync from other modules (Employee / Leave / Attendance / Recruitment / Preboarding) ───
  // Departments & designations come from the Employee module master;
  // managers = HODs (Department.headId) + managers; employees feed the buddy
  // pool & point-of-contact; joiners = preboarding-COMPLETE employees only
  // (offer accepted → documents + BGV done → employee ID + account created)
  // and they are the ONLY people who enter the Ready to Onboard queue;
  // leave policies from Leave → Leave Setup → Create Policy; attendance
  // policies from Attendance → Policy Rules → Add Policy. Synced policies
  // are merged into the policy list (tagged with .synced) so templates can
  // attach them and onboardings auto-assign them exactly like module-native
  // policies.
  setSync(data) {
    const d = structuredClone(_state);
    d.sync = {
      departments: data.departments || [],
      departmentsFull: data.departmentsFull || [],
      designations: data.designations || [],
      managers: data.managers || [],
      employees: data.employees || [],
      itOwners: data.itOwners || [],
      roleProfiles: data.roleProfiles || [],
      hrTeam: data.hrTeam || [],
      payrollOwners: data.payrollOwners || [],
      locations: data.locations || [],
      companies: data.companies || [],
      requisitions: data.requisitions || [],
      joiners: data.joiners || [],
      approvalWorkflow: data.approvalWorkflow || { tiers: [{ tier: 1, approverType: 'tenant_admin', approverUserId: null, label: 'Tenant Admin' }], source: 'default' },
      me: data.me || null,
      leavePolicies: data.leavePolicies || [], attendancePolicies: data.attendancePolicies || [],
      at: nowStamp(),
    };
    const manual = (d.policies || []).filter(p => !p.synced);
    d.policies = manual;
    // Merge the module-native masters with the synced Leave / Attendance
    // overlays (LP-* only where the master row is missing — leave policies
    // live in the same Policy table; AP-* always, attendance has its own).
    applyPolicySync(d);
    if ((d.sync.departments || []).length) d.settings.masters.depts = d.sync.departments;
    applyLiveJoiners(d);
    _state = d;
    try { localStorage.setItem(LS_KEY, JSON.stringify(_state)); } catch (e) { }
    _subs.forEach(f => f(_state));
  },
  /* ─── LIVE WIRING: replace the prototype seed with REAL server state ───
     GET /api/genspark-onboarding/state returns the full store shape built
     from the real HRMS tables (Employees, OnboardingTask, OnboardingDocument
     = the preboarding upload/review flow, PreboardingCandidate BGV, Policy
     acknowledgements, Asset assignments, Trainings, follow-up reviews).
     Called once on module mount; if it fails the prototype keeps its local
     demo data, so nothing breaks offline. */
  hydrateLive(api) {
    if (!api || typeof api !== 'object' || !Array.isArray(api.onb)) return;
    const d = structuredClone(_state);
    /* The real operator name from the server session — signs every comment,
       task action and history entry from here on. */
    if (api.me && typeof api.me === 'string') ME = api.me;
    if (api.today) {
      TODAY = String(api.today).slice(0, 10);
      try { localStorage.setItem('ob_live_today', TODAY); } catch (e) { }
    }
    d.onb = api.onb;
    if (Array.isArray(api.tasks)) d.tasks = api.tasks;
    if (Array.isArray(api.candidates)) d.candidates = api.candidates;
    // ── Re-apply the live preboarding-complete joiners on top of the server
    //    queue. state.candidates only holds offer-accepted candidates whose
    //    Employee row does NOT exist yet; without this merge the
    //    preboarding-complete joiners (employeeDbId!) drop out of the Ready
    //    to Onboard queue after hydration, so starting onboarding for them
    //    used to create a DUPLICATE Employee row. ──
    applyLiveJoiners(d);
    if (Array.isArray(api.assets)) d.assets = api.assets;
    if (Array.isArray(api.it)) d.it = api.it;
    if (Array.isArray(api.policies)) d.policies = api.policies;
    // Keep the synced Leave / Attendance policies in the library after the
    // masters replace the list (attendance lives in its own table; leave
    // overlays only where the master row is missing).
    applyPolicySync(d);
    if (Array.isArray(api.sessions)) d.sessions = api.sessions.map(s => ({ ...s, att: s.att || {}, parts: s.parts || [] }));
    if (Array.isArray(api.checkins)) d.checkins = api.checkins;
    if (Array.isArray(api.notifs)) d.notifs = api.notifs;
    if (Array.isArray(api.survey)) d.survey = api.survey;
    d.live = api.live !== false;
    d.liveAt = new Date().toISOString();
    _state = syncAll(d);
    try { localStorage.setItem(LS_KEY, JSON.stringify(_state)); } catch (e) { }
    _subs.forEach(f => f(_state));
  },
  // ─── Preboarding: Invitation → Document Review → BGV → Employee Creation ───
  pbInvite(cand) { mut(d => { const r = pbRec(d, cand); const c = d.candidates.find(x => x.id === cand); r.invite = { status: 'Sent', sentOn: TODAY, by: ME, openedOn: '' }; r.hist.unshift({ ts: nowStamp(), by: ME, a: `Preboarding invitation sent to ${c ? c.email : 'candidate'} — joiner portal link + document checklist` }); notify(d, `Preboarding invitation sent to ${c ? c.name : 'candidate'}`, 'pbinvite'); }, 'Preboarding invitation sent — portal link emailed to the candidate'); },
  pbResend(cand) { mut(d => { const r = pbRec(d, cand); r.hist.unshift({ ts: nowStamp(), by: ME, a: 'Preboarding invitation re-sent' }); }, 'Invitation re-sent to the candidate'); },
  pbDoc(cand, name, status, reason) { mut(d => { const r = pbRec(d, cand); const doc = r.docs.find(x => x.name === name); doc.status = status; doc.reason = reason || ''; doc.on = TODAY; r.hist.unshift({ ts: nowStamp(), by: ME, a: `Document “${name}” ${status.toLowerCase()}${reason ? ' — ' + reason : ''}` }); }, `Document ${status.toLowerCase()}`); },
  pbVerifyAll(cand) { mut(d => { const r = pbRec(d, cand); r.docs.forEach(x => { if (x.status === 'Submitted') x.status = 'Verified'; }); r.hist.unshift({ ts: nowStamp(), by: ME, a: 'All submitted documents verified in one action' }); }, 'All submitted documents verified'); },
  pbSimulateUpload(cand, name) { mut(d => { const r = pbRec(d, cand); const doc = r.docs.find(x => x.name === name); doc.status = 'Submitted'; doc.file = name.replace(/\s+/g, '_').toLowerCase() + '.pdf'; doc.on = TODAY; doc.reason = ''; r.hist.unshift({ ts: nowStamp(), by: 'Candidate', a: `Uploaded “${name}” from the joiner portal` }); }, 'Upload received from the candidate portal (demo)'); },
  pbRemind(cand, what) { mut(d => { const r = pbRec(d, cand); r.hist.unshift({ ts: nowStamp(), by: ME, a: `Reminder sent — ${what}` }); }, 'Reminder sent to the candidate'); },
  pbBgv(cand, p) { mut(d => { const r = pbRec(d, cand); r.bgv = { status: 'In Progress', vendor: p.vendor, caseId: 'BGV-' + (7900 + Math.floor(Math.random() * 99)), initiated: TODAY, closed: '', checks: p.checks.map(c => ({ name: c, status: 'In Progress', remarks: '' })), consent: p.consent, report: false, tat: p.tat }; r.hist.unshift({ ts: nowStamp(), by: ME, a: `BGV initiated with ${p.vendor} (${p.checks.length} checks)` }); }, 'BGV initiated — consent request sent to the candidate'); },
  pbCheck(cand, idx, status, remarks) { mut(d => { const r = pbRec(d, cand); Object.assign(r.bgv.checks[idx], { status, remarks: remarks || '' }); if (status === 'Discrepancy') r.bgv.status = 'Discrepancy'; else if (r.bgv.checks.every(c => c.status === 'Verified')) { r.bgv.status = 'Clear'; r.bgv.closed = TODAY; r.bgv.report = true; r.hist.unshift({ ts: nowStamp(), by: 'System', a: 'All BGV checks verified — case closed as Clear' }); } else if (!r.bgv.checks.some(c => c.status === 'Discrepancy')) r.bgv.status = 'In Progress'; r.hist.unshift({ ts: nowStamp(), by: ME, a: `BGV check “${r.bgv.checks[idx].name}” → ${status}` }); }, `Check marked ${status}`); },
  pbCloseBgv(cand, status, remarks) { mut(d => { const r = pbRec(d, cand); r.bgv.status = status; r.bgv.closed = TODAY; if (status === 'Clear') r.bgv.checks.forEach(c => c.status = 'Verified'); r.hist.unshift({ ts: nowStamp(), by: ME, a: `BGV final verdict: ${status}${remarks ? ' — ' + remarks : ''}` }); }, `BGV case closed as ${status}`); },
  pbSaveIdFormat(prefix, pad) { mut(d => { d.settings.pbId = { next: (d.settings.pbId && d.settings.pbId.next) || 1, prefix, pad }; }, 'Employee ID format saved — the next employee will follow this rule'); },
  pbCreateEmp(cand, password, mode) {
    return mut(d => {
      const r = pbRec(d, cand); const c = d.candidates.find(x => x.id === cand);
      const f = d.settings.pbId || { prefix: 'Marq', pad: 2, next: 1 };
      const empId = f.prefix + String(f.next || 1).padStart(f.pad || 2, '0');
      f.next = (f.next || 1) + 1;
      r.emp = { empId, on: TODAY, by: ME, pwd: password, mode };
      if (c) c.status = 'Employee Created';
      r.hist.unshift({ ts: nowStamp(), by: ME, a: `Employee record created — ID ${empId}, credentials issued (${mode})` });
      notify(d, `Employee account created for ${c ? c.name : 'candidate'} (${empId})`, 'pbcreate');
      return empId;
    }, null);
  },
};

/** Locate (or lazily create inside a mutation) the preboarding record of a candidate. */
function pbRec(d, cand) {
  let r = d.pb.find(x => x.cand === cand);
  if (!r) {
    r = { cand, invite: { status: 'Not Sent', sentOn: '', by: '', openedOn: '' }, docs: DOC_TYPES.map(x => ({ name: x.name, mand: x.mand, status: 'Pending', file: '', reason: '', on: '' })), bgv: { status: 'Not Started', vendor: '', caseId: '', initiated: '', closed: '', checks: BGV_CHECKS.map(c => ({ name: c, status: 'Not Started', remarks: '' })), consent: false, report: false }, emp: null, hist: [] };
    d.pb.push(r);
  }
  return r;
}

export { TODAY, addDays, diffDays, fmtD, fmtDS, inr, DEPTS, LOCATIONS, EMP_TYPES, COMPANIES, PHASES, OWNER_ROLES, CATS, MODULE_KEYS, PEOPLE, DOC_TYPES, BGV_CHECKS, BGV_VENDORS, PLATFORMS, pickTemplate, onbTasks, isOverdue, progressOf, statusOf, stageOf, STAGES, STATUS_LABEL_TONE, docStatus, moduleDone, useStore, getState, OB, resetDemo, ME, tier1Label, pbOf, pbDocState, pbReady, pbBlockers, pbNextEmpId };
