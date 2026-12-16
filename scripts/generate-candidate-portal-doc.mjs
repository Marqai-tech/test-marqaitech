/**
 * Candidate Portal — Screens & Fields Reference (Word document)
 *
 * Part A: My Profile / joining wizard (candidate fills + submits to HR)
 * Part B: Employee creation (candidate -> employee, password + Employee ID)
 *
 * All screenshots were captured live from the running app.
 * Run: node scripts/generate-candidate-portal-doc.mjs
 */
import fs from 'fs';
import path from 'path';
import sizeOf from 'image-size';
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, ImageRun,
  Table, TableRow, TableCell, WidthType, BorderStyle, ShadingType, TableLayoutType,
  SectionType, PageBreak, TableOfContents, NumberFormat, Header, Footer, PageNumber,
  VerticalAlign,
} from 'docx';

const SHOTS = '/tmp/shots';
const OUT = '/home/z/my-project/docs/Candidate-Portal-My-Profile-and-Employee-Creation.docx';

// ─── Palette: DS-1 Deep Sea (matches 3Boxes HRMS dark-green/blue branding) ───
const P = {
  bg: '0B1C2C', accent: '529286',
  titleColor: 'FFFFFF', subtitleColor: 'B0B8C0', metaColor: '90989F', footerColor: '687078',
  headerBg: '529286', headerText: 'FFFFFF', innerLine: 'BECFCC', surface: 'E8ECEB',
  text: '1F2937', muted: '6B7280',
};

// ─── Cover (Recipe R1 — Pure Paragraph Left) ───
const allNoBorders = {
  top: { style: BorderStyle.NONE, size: 0 }, bottom: { style: BorderStyle.NONE, size: 0 },
  left: { style: BorderStyle.NONE, size: 0 }, right: { style: BorderStyle.NONE, size: 0 },
  insideHorizontal: { style: BorderStyle.NONE, size: 0 }, insideVertical: { style: BorderStyle.NONE, size: 0 },
};
const noBorders = {
  top: { style: BorderStyle.NONE, size: 0 }, bottom: { style: BorderStyle.NONE, size: 0 },
  left: { style: BorderStyle.NONE, size: 0 }, right: { style: BorderStyle.NONE, size: 0 },
};

function calcCoverSpacing({ titleLineCount, titlePt, hasSubtitle, hasEnglishLabel, metaLineCount, fixedHeight }) {
  const SAFETY = 1200;
  const usableHeight = 16838 - SAFETY;
  const titleHeight = titleLineCount * (titlePt * 23 + 200);
  const subtitleHeight = hasSubtitle ? (12 * 23 + 600) : 0;
  const englishLabelHeight = hasEnglishLabel ? (9 * 23 + 600) : 0;
  const metaHeight = metaLineCount * (10 * 23 + 100);
  const implicitParaHeight = 3 * 300;
  const contentHeight = titleHeight + subtitleHeight + englishLabelHeight + metaHeight + fixedHeight + implicitParaHeight;
  const safeRemaining = Math.max(16838 - SAFETY - contentHeight, 400);
  const FOOTER_MIN = 800;
  const rawTop = Math.floor(safeRemaining * 0.45);
  const rawBottom = Math.floor(safeRemaining * 0.45);
  const bottomSpacing = Math.max(rawBottom, FOOTER_MIN);
  const topSpacing = Math.max(rawTop - Math.max(0, FOOTER_MIN - rawBottom), 400);
  return { topSpacing, bottomSpacing };
}

function buildCoverR1(config) {
  const padL = 1200, padR = 800;
  // English title: ~0.52em average char width; manually split into 2 lines
  const titlePt = 36;
  const titleLines = config.titleLines;
  const spacing = calcCoverSpacing({
    titleLineCount: titleLines.length, titlePt,
    hasSubtitle: !!config.subtitle, hasEnglishLabel: !!config.englishLabel,
    metaLineCount: (config.metaLines || []).length,
    fixedHeight: 400,
  });
  const accentLeft = { style: BorderStyle.SINGLE, size: 8, color: P.accent, space: 12 };
  const children = [];
  children.push(new Paragraph({ spacing: { before: spacing.topSpacing } }));
  if (config.englishLabel) {
    children.push(new Paragraph({
      indent: { left: padL, right: padR }, spacing: { after: 500 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: P.accent, space: 8 } },
      children: [new TextRun({ text: config.englishLabel.split('').join(' '), size: 18, color: P.accent, font: { ascii: 'Arial' }, characterSpacing: 40 })],
    }));
  }
  for (let i = 0; i < titleLines.length; i++) {
    children.push(new Paragraph({
      indent: { left: padL },
      spacing: { after: i < titleLines.length - 1 ? 100 : 300, line: Math.ceil(titlePt * 23), lineRule: 'atLeast' },
      children: [new TextRun({ text: titleLines[i], size: titlePt * 2, bold: true, color: P.titleColor, font: { ascii: 'Arial' } })],
    }));
  }
  if (config.subtitle) {
    children.push(new Paragraph({
      indent: { left: padL, right: padR }, spacing: { after: 800 },
      children: [new TextRun({ text: config.subtitle, size: 24, color: P.subtitleColor, font: { ascii: 'Arial' } })],
    }));
  }
  for (const line of (config.metaLines || [])) {
    children.push(new Paragraph({
      indent: { left: padL + 200 }, spacing: { after: 80 },
      border: { left: accentLeft },
      children: [new TextRun({ text: line, size: 24, color: P.metaColor, font: { ascii: 'Arial' } })],
    }));
  }
  children.push(new Paragraph({ spacing: { before: spacing.bottomSpacing } }));
  children.push(new Paragraph({
    indent: { left: padL, right: padR },
    border: { top: { style: BorderStyle.SINGLE, size: 2, color: P.accent, space: 8 } },
    spacing: { before: 200 },
    children: [
      new TextRun({ text: config.footerLeft || '', size: 16, color: P.footerColor, font: { ascii: 'Arial' } }),
      new TextRun({ text: '                                        ' }),
      new TextRun({ text: config.footerRight || '', size: 16, color: P.footerColor, font: { ascii: 'Arial' } }),
    ],
  }));
  return [new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    borders: allNoBorders,
    rows: [new TableRow({
      height: { value: 16838, rule: 'exact' },
      children: [new TableCell({ shading: { type: ShadingType.CLEAR, fill: P.bg }, borders: noBorders, children })],
    })],
  })];
}

// ─── Building blocks ───
const CONTENT_W_PX = 560;   // slightly narrower so image + field table share a page
const MAX_IMG_H_PX = 660;   // keep every full screenshot on ONE page

function shot(file, caption) {
  const p = path.join(SHOTS, file);
  const buf = fs.readFileSync(p);
  const dim = sizeOf(buf);
  const scale = Math.min(CONTENT_W_PX / dim.width, MAX_IMG_H_PX / dim.height);
  const w = Math.round(dim.width * scale);
  const h = Math.round(dim.height * scale);
  return [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 60 },
      keepNext: true,
      children: [new ImageRun({ type: 'png', data: buf, transformation: { width: w, height: h }, altText: { title: caption, description: caption, name: file } })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 200 },
      children: [new TextRun({ text: caption, size: 18, italics: true, color: P.muted, font: { ascii: 'Arial' } })],
    }),
  ];
}

function h1(text) {
  return new Paragraph({ heading: HeadingLevel.HEADING_1, spacing: { before: 240, after: 160 }, children: [new TextRun({ text, font: { ascii: 'Arial' } })] });
}
function h2(text) {
  return new Paragraph({ heading: HeadingLevel.HEADING_2, spacing: { before: 240, after: 120 }, children: [new TextRun({ text, font: { ascii: 'Arial' } })] });
}
function h3(text) {
  return new Paragraph({ heading: HeadingLevel.HEADING_3, spacing: { before: 180, after: 100 }, children: [new TextRun({ text, font: { ascii: 'Arial' } })] });
}
function para(text, opts = {}) {
  return new Paragraph({
    spacing: { after: 120, line: 312 },
    children: [new TextRun({ text, size: 21, color: P.text, font: { ascii: 'Arial' }, ...opts })],
  });
}
function bullet(text, bold = null) {
  const runs = [];
  if (bold) runs.push(new TextRun({ text: bold, bold: true, size: 21, color: P.text, font: { ascii: 'Arial' } }));
  runs.push(new TextRun({ text, size: 21, color: P.text, font: { ascii: 'Arial' } }));
  return new Paragraph({ bullet: { level: 0 }, spacing: { after: 60, line: 312 }, children: runs });
}
function note(text) {
  return new Paragraph({
    spacing: { after: 120, line: 312 },
    border: { left: { style: BorderStyle.SINGLE, size: 12, color: P.accent, space: 10 } },
    indent: { left: 200 },
    children: [new TextRun({ text, size: 20, italics: true, color: P.muted, font: { ascii: 'Arial' } })],
  });
}

const cellMargins = { top: 40, bottom: 40, left: 110, right: 110 };

function fieldTable(rows) {
  const header = new TableRow({
    tableHeader: true, cantSplit: true,
    children: ['Field', 'Type', 'Required', 'Notes'].map(t => new TableCell({
      shading: { type: ShadingType.CLEAR, fill: P.headerBg },
      margins: cellMargins, verticalAlign: VerticalAlign.CENTER,
      children: [new Paragraph({ spacing: { line: 240 }, children: [new TextRun({ text: t, bold: true, size: 18, color: P.headerText, font: { ascii: 'Arial' } })] })],
    })),
  });
  const body = rows.map(([field, type, req, notes]) => new TableRow({
    cantSplit: true,
    children: [
      [field, true], [type, false], [req, false], [notes, false],
    ].map(([val, b]) => new TableCell({
      margins: cellMargins, verticalAlign: VerticalAlign.CENTER,
      shading: { type: ShadingType.CLEAR, fill: 'FFFFFF' },
      children: [new Paragraph({ spacing: { line: 240 }, children: [new TextRun({ text: val, bold: b, size: 18, color: P.text, font: { ascii: 'Arial' } })] })],
    })),
  }));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: P.innerLine },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: P.innerLine },
      left: { style: BorderStyle.SINGLE, size: 4, color: P.innerLine },
      right: { style: BorderStyle.SINGLE, size: 4, color: P.innerLine },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: P.innerLine },
      insideVertical: { style: BorderStyle.SINGLE, size: 4, color: P.innerLine },
    },
    rows: [header, ...body],
  });
}

function pageBreak() {
  return new Paragraph({ spacing: { after: 0 }, children: [new PageBreak()] });
}

// ═══════════════════════════ DOCUMENT ═══════════════════════════
const body = [];

// ─────────────── PART A ───────────────
body.push(h1('Part A — Candidate Portal: My Profile & Joining Wizard'));
body.push(para('The Candidate Portal is the candidate-facing side of 3Boxes HRMS (separate from the main HRMS employee portal). Once HR initiates preboarding for an offer-accepted candidate, the candidate opens the Preboarding wizard from the sidebar, fills in every section of their profile (also surfaced under My Profile), uploads documents, signs the declaration and submits everything to HR for verification.'));
body.push(para('Screens in this part were captured live with a demo candidate (Rohan Mehta). Each screen is shown as a full-page screenshot followed by the complete list of fields on that screen.'));

body.push(h2('The wizard at a glance'));
body.push(para('The joining wizard has 8 steps. Each step must be saved (Save & Next) before moving on; steps already completed show as Complete in the left journey list, and step 8 stays Locked until everything else is done.'));
body.push(fieldTable([
  ['Step 1', 'Welcome', '—', 'Overview of the journey; "Let\u2019s Get Started" begins the wizard'],
  ['Step 2', 'Personal Information', '—', 'Name, date of birth, gender, contact details, nationality, marital status'],
  ['Step 3', 'Address Information', '—', 'Permanent address + current address (or "same as permanent")'],
  ['Step 4', 'Family & Emergency Contact', '—', 'Emergency contact details + father / mother / spouse names'],
  ['Step 5', 'Education & Experience', '—', 'Education records, previous employment records, current employment'],
  ['Step 6', 'Document Upload', '—', '6 joining documents with number / issue / expiry details'],
  ['Step 7', 'Review & Declaration', '—', 'Summary of everything entered + declaration + signature'],
  ['Step 8', 'Submit to HR', 'Locked until 1-7 done', 'Final submission; after submit the wizard is read-only during HR review'],
]));
body.push(pageBreak());

// A.1 Login
body.push(h2('A.1  Sign in — Candidate Login'));
body.push(...shot('A-01-login.png', 'Candidate Portal login — password tab (OTP login also available)'));
body.push(fieldTable([
  ['Email Address', 'Text (email)', 'Yes', 'The candidate\u2019s personal email used at registration'],
  ['Password', 'Password', 'Yes', 'Set during candidate registration (min 8 characters)'],
  ['Sign In', 'Button', '—', 'Logs in and opens the Dashboard'],
  ['Use OTP instead / OTP tab', 'Toggle + button', '—', 'Alternative login: 6-digit one-time code emailed to the candidate'],
  ['Forgot password?', 'Link', '—', 'Password reset via email link'],
  ['Continue with Google', 'Button', '—', 'OAuth login option'],
  ['Create Candidate Account', 'Link', '—', 'Registration (first name, last name, email, password + email OTP verification)'],
  ['Browse Jobs / HR Admin login', 'Links', '—', 'Cross-links to careers page and HRMS login'],
]));
body.push(pageBreak());

// A.2 Dashboard
body.push(h2('A.2  Dashboard (candidate home)'));
body.push(...shot('A-02-dashboard.png', 'Candidate dashboard — application status tiles and next steps'));
body.push(fieldTable([
  ['Applications / Interviews / Offers / Preboarding', 'Status tiles', '—', 'Counts + state badge; Preboarding shows "Active" once HR initiates it'],
  ['Current Application', 'Card + links', '—', 'Job title, stage and View details link'],
  ['Upcoming Interview', 'Card + link', '—', 'Next scheduled interview details'],
  ['Next Steps', 'Card', '—', 'Guided checklist — points the candidate to the preboarding wizard'],
  ['Sidebar', 'Navigation', '—', 'Dashboard, My Applications, Interviews, Offers, Preboarding, Documents & BGV, Leave, Attendance, Onboarding, My Profile, Browse Jobs'],
  ['Top bar', 'Header', '—', 'Notifications bell (unread dot), candidate name + email, Logout'],
]));
body.push(pageBreak());

// Step 1
body.push(h2('A.3  Step 1 — Welcome'));
body.push(...shot('A-03-step1-welcome.png', 'Wizard entry — journey overview with all 8 steps'));
body.push(fieldTable([
  ['Journey list', 'Stepper', '—', 'All 8 steps with status chips (Start / Complete / Approved / Locked)'],
  ['Welcome text', 'Static', '—', 'Explains what preboarding covers and the deadline shown by the joining date'],
  ['Let\u2019s Get Started', 'Button', '—', 'Opens Step 2 (Personal Information)'],
  ['Help / Contact HR', 'Button', '—', 'Opens HR contact details'],
  ['Back to applications', 'Link', '—', 'Returns to the dashboard'],
]));
body.push(pageBreak());

// Step 2 Personal
body.push(h2('A.4  Step 2 — Personal Information'));
body.push(...shot('A-04-step2-personal.png', 'Personal Information step — filled with demo data'));
body.push(fieldTable([
  ['First Name', 'Text', 'Yes', 'Pre-filled from the candidate account'],
  ['Middle Name', 'Text', 'No', '—'],
  ['Last Name', 'Text', 'Yes', 'Pre-filled from the candidate account'],
  ['Date of Birth', 'Date picker', 'Yes', 'Calendar date entry'],
  ['Gender', 'Select', 'Yes', 'Male / Female / Other'],
  ['Personal Email', 'Text (email)', 'No', 'Pre-filled with the account email'],
  ['Mobile Number', 'Text', 'Yes', 'Primary contact number'],
  ['Alternate Mobile', 'Text', 'No', 'Secondary number'],
  ['Nationality', 'Text', 'No', 'e.g. Indian'],
  ['Marital Status', 'Select', 'No', 'Single / Married / Other'],
  ['Previous / Save & Next', 'Buttons', '—', 'Saves the section to the portal and advances the wizard'],
]));
body.push(pageBreak());

// Step 3 Address
body.push(h2('A.5  Step 3 — Address Information'));
body.push(...shot('A-05-step3-address.png', 'Address Information step — "Same as Permanent Address" checked'));
body.push(fieldTable([
  ['Address Line 1 (Permanent)', 'Text', 'Yes', 'Street / building'],
  ['Address Line 2 (Permanent)', 'Text', 'No', 'Area / landmark'],
  ['Country (Permanent)', 'Text', 'Yes', 'e.g. India'],
  ['State (Permanent)', 'Text', 'Yes', 'e.g. Karnataka'],
  ['District / City (Permanent)', 'Text', 'Yes', 'e.g. Bengaluru'],
  ['PIN / Postal Code (Permanent)', 'Text', 'Yes', 'e.g. 560103'],
  ['Same as Permanent Address', 'Checkbox', '—', 'When checked, the Current Address block is skipped'],
  ['Current Address fields', 'Text x6', 'When unchecked', 'Same 6 fields as the permanent block (Line 1, Line 2, Country, State, City, PIN)'],
]));
body.push(pageBreak());

// Step 4 Family
body.push(h2('A.6  Step 4 — Family & Emergency Contact'));
body.push(...shot('A-06-step4-family.png', 'Family & Emergency Contact step — filled with demo data'));
body.push(fieldTable([
  ['Contact Person Name', 'Text', 'Yes', 'Emergency contact person'],
  ['Relationship', 'Text', 'Yes', 'e.g. Father / Spouse / Sibling'],
  ['Mobile Number (Emergency)', 'Text', 'Yes', 'Emergency contact number'],
  ['Alternate Number', 'Text', 'No', 'Second emergency number'],
  ['Address (optional)', 'Text', 'No', 'Emergency contact address'],
  ['Father\u2019s Name', 'Text', 'No', 'Collected for HR policies and benefits'],
  ['Mother\u2019s Name', 'Text', 'No', '—'],
  ['Spouse\u2019s Name (if married)', 'Text', 'No', '—'],
]));
body.push(pageBreak());

// Step 5 Education
body.push(h2('A.7  Step 5 — Education & Experience'));
body.push(...shot('A-07-step5-education.png', 'Education & Experience step — education record + previous + current employment'));
body.push(para('Three blocks: (A) Education Details — repeatable records; (B) Previous Employment Details — repeatable records added with "+ Add Employment Record"; (C) Current Employment Details.'));
body.push(fieldTable([
  ['I am a fresher / no formal education records', 'Checkbox', '—', 'Hides the education record block'],
  ['Qualification', 'Text', 'Yes', 'e.g. B.Tech — per education record'],
  ['Specialization', 'Text', 'No', 'e.g. Computer Science'],
  ['Institution Name', 'Text', 'Yes', 'College / school'],
  ['University / Board', 'Text', 'No', 'e.g. VTU Belagavi'],
  ['Start Year / End Year', 'Number', 'Yes', 'Study period'],
  ['Percentage / CGPA', 'Text', 'No', 'Academic score'],
  ['+ Add Education Record', 'Button', '—', 'Adds another education record card (Remove link on each card)'],
  ['Company Name', 'Text', 'Yes', 'Per previous employment record'],
  ['Designation', 'Text', 'Yes', 'Role held'],
  ['Employment Type', 'Select', 'No', 'Full-Time / Part-Time / Internship / Contract'],
  ['Date of Joining / Last Working Date', 'Date', 'No', 'Employment period'],
  ['Total Experience', 'Text', 'No', 'e.g. 2 years 3 months'],
  ['Reason for Leaving', 'Text', 'No', '—'],
  ['Currently Employed?', 'Select', '—', 'Yes / No — switches the current-employment block'],
  ['Current Company / Current Designation', 'Text', 'No', 'Shown when Currently Employed = Yes'],
  ['Notice Period', 'Text', 'No', 'e.g. 60 days'],
  ['Last Working Date (current)', 'Date', 'No', '—'],
  ['Notice Period Buyout', 'Text', 'No', 'e.g. "Willing to buyout if needed"'],
  ['+ Add Employment Record', 'Button', '—', 'Adds another previous-employment card'],
]));
body.push(note('Hint shown in-app: "Experience letter, relieving letter and payslips can be uploaded in the Document Upload step."'));
body.push(pageBreak());

// Step 6 Documents
body.push(h2('A.8  Step 6 — Document Upload'));
body.push(...shot('A-08-step6-documents-uploaded.png', 'Document Upload step — all 6 documents uploaded (Submitted — Awaiting HR)'));
body.push(para('The checklist is created by HR when preboarding is initiated. Each document row has its own status chip and actions. Allowed formats: PDF, JPG, PNG — maximum 10 MB each. Re-uploading replaces the file and keeps previous versions in history.'));
body.push(fieldTable([
  ['Document list (Aadhaar Card, PAN Card, Educational Certificate, Previous Employment Experience Letter, Bank Account Proof, Address Proof)', 'Checklist rows', 'HR-assigned', 'Each row shows the file name, upload date and version (e.g. "v9 latest")'],
  ['Upload', 'Button (per row)', 'Per row', 'Opens the file picker; upload sets the row to "Submitted — Awaiting HR"'],
  ['View', 'Button (per row)', '—', 'Opens the uploaded file in a viewer'],
  ['Details', 'Button (per row)', '—', 'Opens the per-document details panel (below)'],
  ['Status chips', 'Badges', '—', 'Not Uploaded / Submitted — Awaiting HR / Approved / Rejected — Re-upload Required / Correction Requested'],
  ['Previous / Next', 'Buttons', '—', 'Moves between wizard steps'],
]));
body.push(...shot('A-09-step6-doc-details.png', 'Document details panel — document number, issue date, expiry date'));
body.push(fieldTable([
  ['Document Number', 'Text', 'No', 'e.g. Aadhaar / PAN number — placeholder "e.g. X1234567"'],
  ['Issue Date', 'Date', 'No', 'Per document'],
  ['Expiry Date', 'Date', 'No', 'Flagged in red by the wizard once expired'],
  ['Save details', 'Button', '—', 'Stores the per-document metadata with the upload'],
]));
body.push(pageBreak());

// Step 7 Review
body.push(h2('A.9  Step 7 — Review & Declaration'));
body.push(...shot('A-10-step7-review.png', 'Review & Declaration — summary of everything entered'));
body.push(para('The review screen summarizes all five information sections as read-only rows (Full Name, Date of Birth, Gender, Mobile, Permanent address, Current address, Emergency Contact, Education Records, Previous Employers, Currently Employed), followed by the declaration.'));
body.push(fieldTable([
  ['Review rows', 'Read-only summary', '—', 'Built from steps 2-5; use Previous to edit any section'],
  ['Declaration checkbox', 'Checkbox', 'Yes', '"I hereby declare that the information provided above is true, complete and correct... false information may result in withdrawal of the offer or termination of employment."'],
  ['Signature — type your full name', 'Text', 'Yes', 'Must match the candidate name'],
  ['Save & Continue to Submit', 'Button', '—', 'Accepts the declaration and moves to Step 8'],
]));
body.push(pageBreak());

// Step 8 Submit
body.push(h2('A.10  Step 8 — Submit to HR'));
body.push(...shot('A-12-step8-submitted.png', 'Submit to HR — submitted confirmation (wizard now read-only)'));
body.push(fieldTable([
  ['Ready to submit checklist', 'Pre-submit state', '—', '"All five information sections completed" and "All documents uploaded" indicators'],
  ['Submit to HR', 'Button', '—', 'Final action (pre-submit state)'],
  ['Submitted to HR!', 'Confirmation', '—', 'Shows the submission timestamp; details become read-only while HR verifies'],
  ['Progress tracker', 'Badges', '—', 'Submitted \u2192 HR review \u2192 ... (live status of the HR verification)'],
  ['Returned for correction', 'Alert (if HR returns it)', '—', 'Shows the HR note; the wizard reopens for editing and the candidate resubmits'],
]));
body.push(pageBreak());

// After submit
body.push(h2('A.11  After submission — Documents & BGV and My Profile'));
body.push(...shot('A-13-documents-bgv.png', 'Documents & BGV — submitted documents tracker and BGV status'));
body.push(fieldTable([
  ['Approved / Pending Review / Needs Action', 'Summary tiles', '—', 'Live document review counters'],
  ['BGV Status', 'Tile + panel', '—', '"BGV starts after all required documents are approved. HR selects a vendor and initiates verification" — live progress shown here'],
  ['Submitted Documents table', 'Table', '—', 'Columns: Document, File, Status, Action (View); Manage Documents returns to the wizard'],
]));
body.push(...shot('A-14-my-profile.png', 'My Profile — complete profile summary built from the wizard data'));
body.push(fieldTable([
  ['Basic Candidate Profile', 'Card', '—', 'Full name, Email, Phone (from wizard), Resume (via applications)'],
  ['Personal & Address', 'Card', '—', 'Date of birth, Gender, Current address, Emergency contact (name + relationship)'],
  ['Education & Experience', 'Card', '—', 'Qualification, Institution, Previous company, Experience'],
  ['Bank & Statutory', 'Card', '—', 'Not collected here — the employee fills bank details in the HRMS portal after joining'],
  ['Documents & Verification', 'Card', '—', 'Documents assigned, Approved count, BGV status, Joining date'],
  ['Update profile in Preboarding', 'Button', '—', 'Returns to the wizard (when HR has requested corrections)'],
]));
body.push(pageBreak());

// ─────────────── PART B ───────────────
body.push(h1('Part B — Employee Creation: How a Candidate Becomes an Employee'));
body.push(para('Once the candidate submits, HR takes over in the main HRMS. The conversion journey has four steps: (1) review the candidate\u2019s documents and profile, (2) initiate background verification (BGV), (3) create the employee — HR sets the login password and the system issues the Employee ID, and (4) the invitation email is sent to the candidate with the login details.'));

body.push(h2('B.1  HRMS home (HR side)'));
body.push(...shot('B-01-hrms-home.png', 'Main HRMS home — HR/admin view after login'));
body.push(note('A first-login welcome modal and tour appear for HR users; both are dismissed with "Let\u2019s Get Started" and "Skip Tour". The HRMS uses its own sidebar — the Candidate Portal is a separate application.'));
body.push(pageBreak());

body.push(h2('B.2  Preboarding Dashboard (HR)'));
body.push(...shot('B-02-preboarding-dashboard.png', 'Preboarding dashboard — where every offer-accepted candidate lands'));
body.push(fieldTable([
  ['Step 1 · Send Invitation', 'Tab', '—', 'Candidates waiting for their portal invitation'],
  ['Step 2 · Review Documents', 'Tab', '—', 'Submitted documents + profile review (see B.3)'],
  ['Step 3 · Initiate BGV', 'Tab', '—', 'Background verification kickoff'],
  ['Step 4 · Create Employee', 'Tab', '—', 'Creates the employee login (opens Onboarding Review)'],
  ['Candidate cards', 'Cards', '—', 'Each candidate with PRE-ID (e.g. PRE-2026-0001), current stage, document progress and Open action'],
]));
body.push(pageBreak());

body.push(h2('B.3  Review Documents (HR)'));
body.push(...shot('B-03-review-documents-list.png', 'Review Documents — candidate queue with filter tabs'));
body.push(fieldTable([
  ['Filter tabs', 'Tabs', '—', 'All / Awaiting Upload / In Review / Re-upload Rejected / All Approved'],
  ['Search', 'Text', '—', 'Search name, email or PRE-ID'],
  ['Candidate table', 'Table', '—', 'Columns: Candidate (avatar, name, PRE-ID, email), Job Title, Documents (x/y approved), My Profile (submitted date), Status, Action (Review)'],
  ['Review', 'Button', '—', 'Opens the candidate review panel (below)'],
]));
body.push(...shot('B-04-review-panel.png', 'Review panel — documents + the profile submitted by the candidate'));
body.push(para('The panel has two halves. Left — DOCUMENTS: each assigned document with file, upload date, version and View / Download / Approve / Reject actions (Reject asks the candidate to re-upload). Right — MY PROFILE (SUBMITTED BY CANDIDATE): the full joining profile the candidate submitted, grouped into PERSONAL (first/middle/last name, DOB, gender, nationality, mobile, alternate mobile, marital status, personal email), ADDRESS (current + permanent address lines, city, state, country, PIN, same-as flag), FAMILY (father, mother, emergency contact) and EDUCATION & EXPERIENCE.'));
body.push(...shot('B-05-docs-approved.png', 'After approval — all 6 documents approved'));
body.push(pageBreak());

body.push(h2('B.4  Onboarding Review — candidate actions'));
body.push(...shot('B-06-onboarding-review.png', 'Onboarding Review — live readiness analytics + candidate list'));
body.push(fieldTable([
  ['Review readiness', 'Analytics panel', '—', 'Live funnel: Approved / Awaiting review / Needs correction + document review illustration'],
  ['Candidate row', 'Row card', '—', 'Name, status (Pending \u2192 Hired), BGV status, company email, job title, documents x/y approved'],
  ['Refresh', 'Button', '—', 'Reloads live data'],
]));
body.push(...shot('B-07-candidate-actions.png', 'Candidate actions — documents list + BGV + Create Employee'));
body.push(fieldTable([
  ['DOCUMENTS', 'List', '—', 'All 6 documents with status chips (approved)'],
  ['Create Employee (Hired)', 'Button', '—', 'Opens the employee creation dialog (B.5)'],
  ['Start BGV / Approve BGV / Fail BGV', 'Buttons', '—', 'Background verification lifecycle'],
]));
body.push(pageBreak());

body.push(h2('B.5  Create Employee (Hired) dialog'));
body.push(...shot('B-08-create-employee-dialog.png', 'Create Employee dialog — auto Employee ID, HR-created password'));
body.push(fieldTable([
  ['Employee ID (auto)', 'Auto badge', '—', 'Shows the next code (e.g. Marq001) — "Continues from the last employee number"'],
  ['Readiness banner', 'Info', '—', 'x/y documents approved · BGV status — "the new hire gets view-only Leave & Attendance until BGV is approved"'],
  ['Company / Login Email', 'Text (email)', 'Yes', 'The candidate logs in with this email or the Employee ID (e.g. rohan.mehta@marqaitech.com)'],
  ['Department', 'Select', 'Yes', 'Company departments (Engineering, Finance, ...)'],
  ['Designation', 'Select', 'Yes', 'Company designations (Software Engineer, ...)'],
  ['Reporting Manager', 'Select', 'No', 'Existing employees (shown with their employee codes)'],
  ['Date of Joining', 'Date', '—', 'Defaults to the preboarding joining date'],
  ['Employment Type', 'Select', '—', 'Full Time / Part Time / Contract / Internship / Consultant'],
  ['Work Mode', 'Select', '—', 'Office / Hybrid / Remote'],
  ['Login Password (you create this)', 'Password + Generate button', 'Yes', 'HR creates the password (minimum 8 characters); the eye icon reveals it; Generate creates a strong random one'],
  ['Create Employee & Send Invite', 'Button', '—', 'Creates the employee and emails the invitation'],
  ['Cancel', 'Button', '—', 'Closes without creating'],
]));
body.push(note('On create (shown in the dialog): the candidate becomes Hired, the Employee ID is issued automatically, My Profile is auto-populated from the candidate portal (bank details stay empty — the employee fills them in HRMS later).'));
body.push(pageBreak());

body.push(h2('B.6  Employee ID and password rules'));
body.push(h3('Employee ID (Marq001, Marq002, ...)'));
body.push(bullet('generated automatically at conversion — HR does not type it.', 'Sequential: '));
body.push(bullet('the sequence continues from the highest existing number: if Marq018 is the last employee, the next hire gets Marq019.', 'Continues: '));
body.push(bullet('codes below Marq1000 are zero-padded to 3 digits (Marq001 \u2026 Marq999); from Marq1000 upward no padding.', 'Zero-padding: '));
body.push(bullet('placeholder codes (e.g. PROV-) are ignored when computing the next number.', 'Ignored: '));
body.push(h3('Login password'));
body.push(bullet('created by HR in the dialog (minimum 8 characters) — or produced by the Generate button (strong random password, e.g. Marq@nDgnTfqCrF4F1).', 'HR-set: '));
body.push(bullet('the password is included in the invitation email; the candidate does not choose it.', 'Emailed: '));
body.push(bullet('stored only as a bcrypt hash; the invitation email is the single delivery channel.', 'Security: '));
body.push(pageBreak());

body.push(h2('B.7  Invitation email — what the candidate receives'));
body.push(...shot('B-10-invitation-email.png', 'The actual invitation email — Employee ID + password + login link'));
body.push(bullet('"You are hired! Your employee login — Marq AI Tech Pvt Ltd".', 'Subject: '));
body.push(bullet('the candidate\u2019s personal email AND the new company email.', 'Sent to: '));
body.push(bullet('Employee ID (e.g. Marq001), company / login email, the HR-created password and the HRMS login link.', 'Contains: '));
body.push(pageBreak());

body.push(h2('B.8  Result — the employee record'));
body.push(...shot('B-09-employee-created.png', 'After Create Employee & Send Invite — candidate marked Hired with the new Employee ID'));
body.push(...shot('B-11-employee-record.png', 'Employees module — the created employee (Marq001, active)'));
body.push(fieldTable([
  ['Employee record', 'Created', '—', 'Employee ID Marq001, name, company email, department, designation, joining date, employment type, work mode, reporting manager'],
  ['Employee login', 'Created', '—', 'User account with role = employee, status = active, hashed password'],
  ['My Profile', 'Auto-populated', '—', 'Filled from the candidate portal data; bank details intentionally empty until the employee adds them in HRMS'],
  ['Preboarding state', 'Updated', '—', 'Candidate moves to Joined; onboarding status becomes active_employee'],
  ['Leave & Attendance', 'View-only until BGV clears', '—', 'Full access is unlocked once HR approves the background check'],
]));
body.push(pageBreak());

body.push(h1('Part C — Quick Reference: the whole journey in one page'));
body.push(para('1. Offer accepted \u2192 HR initiates preboarding \u2192 candidate receives portal access.'));
body.push(para('2. Candidate registers / logs in to the Candidate Portal (email + password, or OTP).'));
body.push(para('3. Candidate completes the 8-step joining wizard (personal \u2192 address \u2192 family \u2192 education \u2192 documents \u2192 declaration) and submits to HR.'));
body.push(para('4. Wizard locks; HR reviews documents (approve / reject per document) and the submitted profile in Review Documents.'));
body.push(para('5. HR initiates BGV (candidate sees live BGV status in Documents & BGV).'));
body.push(para('6. HR opens Onboarding Review \u2192 Create Employee (Hired): sets company email + creates the password; the system issues the Employee ID (MarqNNN) automatically.'));
body.push(para('7. "Create Employee & Send Invite" creates the employee login + record and emails the invitation (Employee ID + password + login link) to the candidate.'));
body.push(para('8. The candidate logs in to the HRMS employee portal with the company email (or Employee ID) + the emailed password; My Profile is already populated; bank details are filled by the employee after joining.'));
body.push(note('Demo credentials used for the captures: candidate rohan.mehta@e2etest.dev, HR hr@3boxeshrms.com. The created demo employee: Rohan Mehta — Employee ID Marq001.'));

// ═══════════════════════════ BUILD ═══════════════════════════
const doc = new Document({
  styles: {
    default: {
      document: { run: { font: 'Arial', size: 21, color: P.text } },
      heading1: { run: { font: 'Arial', size: 34, bold: true, color: P.bg }, paragraph: { spacing: { before: 240, after: 160 } } },
      heading2: { run: { font: 'Arial', size: 27, bold: true, color: '2F5D53' }, paragraph: { spacing: { before: 240, after: 120 } } },
      heading3: { run: { font: 'Arial', size: 23, bold: true, color: P.text }, paragraph: { spacing: { before: 180, after: 100 } } },
    },
  },
  features: { updateFields: true },
  sections: [
    // ─── Cover ───
    {
      properties: { page: { margin: { top: 0, bottom: 0, left: 0, right: 0 } } },
      children: buildCoverR1({
        englishLabel: '3BOXES HRMS',
        titleLines: ['Candidate Portal', 'My Profile & Employee Creation'],
        subtitle: 'Screen-by-screen reference — every screen, every field (with live screenshots)',
        metaLines: [
          'Part A — Joining wizard: 8 steps from Welcome to Submit to HR',
          'Part B — Employee creation: HR review, password & Employee ID, invitation email',
          'Prepared for the 3Boxes HRMS team',
        ],
        footerLeft: '3Boxes HRMS — Candidate Portal Reference',
        footerRight: new Date().toISOString().slice(0, 10),
        palette: P,
      }),
    },
    // ─── TOC ───
    {
      properties: {
        type: SectionType.NEXT_PAGE,
        page: { margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 }, pageNumbers: { start: 1, formatType: NumberFormat.LOWER_ROMAN } },
      },
      footers: {
        default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: P.muted })] })] }),
      },
      children: [
        new Paragraph({ spacing: { before: 200, after: 200 }, children: [new TextRun({ text: 'Contents', bold: true, size: 32, color: P.bg, font: { ascii: 'Arial' } })] }),
        new TableOfContents('Contents', { hyperlink: true, headingStyleRange: '1-2' }),
        new Paragraph({ spacing: { before: 120 }, children: [new TextRun({ text: 'Note: if page numbers look stale, right-click the table and choose "Update Field".', italics: true, size: 18, color: P.muted })] }),
        new Paragraph({ children: [new PageBreak()] }),
      ],
    },
    // ─── Body ───
    {
      properties: {
        type: SectionType.NEXT_PAGE,
        page: { margin: { top: 1080, bottom: 1080, left: 1440, right: 1440 }, pageNumbers: { start: 1, formatType: NumberFormat.DECIMAL } },
      },
      headers: {
        default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, border: { bottom: { style: BorderStyle.SINGLE, size: 2, color: P.innerLine } }, children: [new TextRun({ text: 'Candidate Portal — Screens & Fields Reference', size: 16, color: P.muted })] })] }),
      },
      footers: {
        default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: P.muted })] })] }),
      },
      children: body,
    },
  ],
});

const outDir = path.dirname(OUT);
fs.mkdirSync(outDir, { recursive: true });
const buffer = await Packer.toBuffer(doc);
fs.writeFileSync(OUT, buffer);
console.log('DOCX written:', OUT, (buffer.length / 1024 / 1024).toFixed(1) + 'MB');
