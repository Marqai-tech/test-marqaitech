/**
 * Job advert template engine (2026-12, user requirement):
 *
 * The "Write the advert" free-form editor is replaced by a ROLE-BASED
 * TEMPLATE that auto-creates the advert when a requisition is selected,
 * following the company JD document structure exactly:
 *
 *   About the company / Role Review / What you will do /
 *   Basic qualifications / Preferred Qualifications / Our commitment to you
 *
 * Everything stays editable — HR can adjust every section (especially the
 * skills-driven ones) before saving. Screening questions are removed.
 *
 * Shared by JobsToPostFlow (client), the AI draft route and the upload
 * parse route — keep this file dependency-free (pure TS).
 */

export interface AdvertSections {
  about: string;       // About the company
  review: string;      // Role Review
  doing: string;       // What you will do (bullets, one per line)
  looking: string;     // Basic qualifications (bullets)
  preferred: string;   // Preferred Qualifications (bullets)
  commitment: string;  // Our commitment to you
}

export interface TemplateRoleInput {
  title?: string | null;
  department?: string | null;
  location?: string | null;
  experience?: string | null;
  qualification?: string | null;
  skills?: string[] | null;
}

/** Template families — auto-picked from the role, switchable in the UI. */
export const TEMPLATE_FAMILIES: Array<{ key: string; label: string; match: RegExp }> = [
  { key: 'cloud', label: 'Cloud Infrastructure & Operations', match: /cloud|infra|operations|devops|sre|platform|network|system admin/i },
  { key: 'engineering', label: 'Engineering & Development', match: /engineer|develop|software|technical|qa|quality|data|architect/i },
  { key: 'business', label: 'Business & Corporate Functions', match: /sales|market|finance|account|hr|people|talent|admin|legal|procure|support/i },
  { key: 'general', label: 'General Professional', match: /$^/ }, // never matches — explicit fallback
];

export function pickTemplateFamily(role: TemplateRoleInput): string {
  const hay = `${role.title || ''} ${role.department || ''}`;
  for (const f of TEMPLATE_FAMILIES) {
    if (f.key !== 'general' && f.match.test(hay)) return f.key;
  }
  return 'general';
}

const BULLETS: Record<string, { doing: string[]; preferred: string[] }> = {
  cloud: {
    doing: [
      'Lead the strategy, operations, governance and continuous improvement of cloud infrastructure and support functions',
      'Own cloud platform reliability, availability, performance, scalability, resiliency and disaster-recovery readiness',
      'Drive modernisation, automation, Infrastructure-as-Code, CI/CD enablement and cloud standardisation initiatives',
      'Establish and track operational KPIs such as service availability, incident response SLAs, MTTR and change success rate',
      'Partner with Engineering, Product, Security, Finance, vendors and business teams to convert business needs into delivery',
      'Lead incident management, root-cause analysis, problem management, audit remediation and risk mitigation',
      'Recruit, mentor, develop and lead high-performing cloud and infrastructure teams',
    ],
    preferred: [
      'Experience leading enterprise cloud transformation, infrastructure modernisation or platform reliability programmes',
      'Relevant professional certifications (solutions architect, administration or security)',
      'Strong facilitation, conflict-resolution and executive-level communication skills',
    ],
  },
  engineering: {
    doing: [
      'Design, build and operate scalable services behind our platform with a focus on quality and delivery',
      'Own reliability, performance and maintainability of your area end to end',
      'Drive engineering best practices: code review, automation, testing and continuous integration',
      'Establish and track delivery and quality metrics such as cycle time, defect escape rate and coverage',
      'Partner with Product, Design and business teams to convert requirements into incremental delivery',
      'Mentor engineers, review designs and raise the technical bar across the team',
    ],
    preferred: [
      'Experience modernising legacy systems or leading platform/engineering enablement initiatives',
      'Contributions to internal tooling, developer experience or open-source communities',
      'Strong written communication and the ability to influence without authority',
    ],
  },
  business: {
    doing: [
      'Own the strategy and day-to-day operations of your function with clear goals and governance',
      'Build and track the operating metrics that matter for the function and report them to leadership',
      'Streamline processes, tooling and compliance so the team scales without friction',
      'Partner with internal teams and external vendors to deliver business outcomes',
      'Lead, coach and grow a high-performing team with clear ownership and development plans',
    ],
    preferred: [
      'Experience in transformation, process excellence or cross-functional programme leadership',
      'Professional certifications relevant to the function',
      'Strong stakeholder management and executive communication skills',
    ],
  },
  general: {
    doing: [
      'Own your area end to end — strategy, execution and continuous improvement',
      'Collaborate across teams to deliver outcomes and unblock delivery',
      'Establish and track the key metrics for your area and report progress to leadership',
      'Mentor teammates and contribute to a culture of ownership and learning',
    ],
    preferred: [
      'Experience working in cross-functional or programme-level initiatives',
      'Relevant professional certifications for the domain',
      'Strong communication and stakeholder-management skills',
    ],
  },
};

/**
 * Auto-create the advert sections for a role from the approved requisition.
 * Headings mirror the company JD document exactly (user requirement:
 * "same heading that are there in the document").
 */
export function buildRoleTemplate(role: TemplateRoleInput, familyKey?: string, companyName?: string): AdvertSections {
  const family = familyKey && BULLETS[familyKey] ? familyKey : pickTemplateFamily(role);
  const bullets = BULLETS[family];
  const title = role.title || 'this role';
  const dept = role.department || 'the team';
  const loc = role.location || 'the listed location';
  const skills = (role.skills || []).filter(Boolean);
  const exp = role.experience || 'Relevant industry experience';
  const qual = role.qualification || "Bachelor's degree in a relevant discipline";
  const company = companyName || 'Our company';
  const k1 = skills[0] || 'core domain areas';
  const k2 = skills[1] || 'process excellence';
  const k3 = skills[2] || 'stakeholder management';

  return {
    about: `${company} is a global technology company and a leading provider of enterprise software solutions, serving many of the world's most respected organisations. Our platform combines deep domain expertise, an extensible architecture, broad integrations and modern digital capabilities to help customers run and grow their core business.`,
    review: `As a ${title}, you will be responsible for leading ${dept} at ${loc}. The key focus of this role is to provide strategic and operational leadership across ${k1}, ${k2} and ${k3}. You'll manage teams, strengthen operational governance, communicate progress and risks to leadership, and continuously improve how we deliver for our customers.`,
    doing: bullets.doing.join('\n'),
    looking: [
      `${exp} in the field`,
      `Strong hands-on experience with ${k1}`,
      `${qual} or equivalent practical experience`,
      'Proven ability to work with cross-functional teams and manage competing priorities',
    ].join('\n'),
    preferred: bullets.preferred.join('\n'),
    commitment: `At ${company}, we are committed to creating an environment where talented professionals can do meaningful work, grow their careers and make an impact. We value ownership, collaboration, continuous learning and innovation, and we encourage every team member to bring their best self to work every day.`,
  };
}

/** Headings used in the stored description — order matters. */
const SECTION_DEFS: Array<{ key: keyof AdvertSections; heads: string[] }> = [
  { key: 'about', heads: ['About the company', 'About the role'] }, // second = legacy drafts
  { key: 'review', heads: ['Role Review'] },
  { key: 'doing', heads: ['What you will do', "What you'll do"] },
  { key: 'looking', heads: ['Basic qualifications', "What we're looking for"] },
  { key: 'preferred', heads: ['Preferred Qualifications'] },
  { key: 'commitment', heads: ['Our commitment to you'] },
];

/** Split a raw advert text (uploaded document or stored description) into sections. */
export function splitAdvertSections(text: string): AdvertSections {
  const out: AdvertSections = { about: '', review: '', doing: '', looking: '', preferred: '', commitment: '' };
  if (!text) return out;
  const marks: Array<{ pos: number; key: keyof AdvertSections; head: string }> = [];
  for (const def of SECTION_DEFS) {
    for (const head of def.heads) {
      let pos = text.indexOf(head);
      while (pos >= 0) {
        const before = text.slice(Math.max(0, pos - 1), pos);
        if (pos === 0 || /\n[ \t]*$/.test(before)) break; // heading starts its own line
        pos = text.indexOf(head, pos + 1);
      }
      if (pos >= 0) marks.push({ pos, key: def.key, head });
    }
  }
  marks.sort((a, b) => a.pos - b.pos);
  const seen = new Set<string>();
  const ordered = marks.filter((m) => (seen.has(m.key) ? false : (seen.add(m.key), true)));
  for (let i = 0; i < ordered.length; i++) {
    const start = ordered[i].pos + ordered[i].head.length;
    const end = i + 1 < ordered.length ? ordered[i + 1].pos : text.length;
    const raw = text.slice(start, end).replace(/^[ \t]*:?[ \t]*\r?\n?/, '').trim();
    out[ordered[i].key] = raw;
  }
  return out;
}

/** Parse the stored plain-text advert (description) back into its sections. */
export function parseAdvert(description: string): AdvertSections {
  return splitAdvertSections(description || '');
}

/* ─────────────────────────────────────────────────────────────────────────────
 * BUG-POS-013 (2026-12-28): uploaded JD documents are parsed into the RIGHT
 * sections.
 *
 * The original upload parse only recognised the exact canonical headings
 * ("About the company", "Role Review", …). Real JD documents use dozens of
 * other headings ("Job Description", "Responsibilities", "Requirements",
 * "About Us", "Key Qualifications", "Benefits", …), so nothing matched and
 * the ENTIRE document was dumped into "About the company" while every other
 * section kept its template text — exactly what the bug report describes.
 *
 * parseUploadedJd fixes that with:
 *   1. A wide heading dictionary mapping common JD headings onto the six
 *      canonical sections.
 *   2. Markdown/bullet normalisation (## / ** / • / ● / – / 1. → "- ") so
 *      the document's structure (bullets, line breaks) is preserved.
 *   3. A structural fallback when NO heading is recognised: prose blocks map
 *      to Role Review, bullet blocks map in order to "What you will do" then
 *      "Basic qualifications", trailing prose to "Our commitment to you" —
 *      and NOTHING is dumped into "About the company" (JD content never
 *      belongs there).
 * ───────────────────────────────────────────────────────────────────────────── */

/** Extended heading dictionary for UPLOADED documents (canonical first). */
const UPLOAD_HEADS: Array<{ key: keyof AdvertSections; heads: string[] }> = [
  { key: 'about', heads: [
    'About the company', 'About us', 'About the organisation', 'About the organization',
    'Company overview', 'Company profile', 'Who we are', 'Our company', 'About our company',
  ] },
  { key: 'review', heads: [
    'Role Review', 'Role overview', 'Job overview', 'Position overview', 'Role summary',
    'Job summary', 'Position summary', 'About the role', 'The role', 'Role description',
    'Job description', 'Overview', 'Job purpose', 'About the position',
  ] },
  { key: 'doing', heads: [
    'What you will do', "What you'll do", 'What you will be doing', 'Your responsibilities',
    'Responsibilities and duties', 'Key responsibilities', 'Duties and responsibilities',
    'Responsibilities', 'Duties', 'Key result areas', 'What you will be responsible for',
    'Role and responsibilities', 'Job responsibilities', 'Main responsibilities',
  ] },
  { key: 'looking', heads: [
    'Basic qualifications', "What we're looking for", 'Minimum qualifications',
    'Required qualifications', 'Requirements', 'Required skills and qualifications',
    'Qualifications', 'Required skills', 'Must have', 'Mandatory requirements',
    'Eligibility criteria', 'Skills required', 'Educational qualifications',
    'What you will need', 'Experience required',
  ] },
  { key: 'preferred', heads: [
    'Preferred Qualifications', 'Preferred qualifications and skills',
    'Nice to have', 'Good to have', 'Preferred skills', 'Preferred requirements',
    'Desired qualifications', 'Desired skills', 'Plus points', 'Bonus points',
  ] },
  { key: 'commitment', heads: [
    'Our commitment to you', 'What we offer', 'What we offer you', 'Benefits',
    'Benefits and perks', 'Perks and benefits', 'Why join us', 'Why you should join',
    "What's in it for you", 'We offer', 'Our commitment', 'Life at', 'Equal opportunity',
    'Equal employment opportunity',
  ] },
];

/** Normalise an uploaded document's markup so headings/bullets are uniform. */
function normalizeJdText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    // strip markdown heading/bold/italic artefacts
    .replace(/^[\s]*#{1,6}[\s]+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/^[\s]*[-–—=_*]{3,}[\s]*$/gm, '') // horizontal rules
    // unify every bullet marker to "- "
    .replace(/^[\s]*[•●▪‣·◦o][\s]+/gm, '- ')
    .replace(/^[\s]*[-–—][\s]+/gm, '- ')
    .replace(/^[\s]*(\d{1,2})[.)][\s]+/gm, '- ') // numbered lists → bullets
    // headings often end with a colon — drop it so head matching is uniform
    .replace(/^[\s]*([^:\n]{3,60})[\s]*:[\s]*$/gm, '$1');
}

/** True when the line looks like a standalone heading for one of the dictionary heads. */
function findHeadingLine(line: string): { key: keyof AdvertSections; head: string } | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 80) return null;
  const bare = trimmed.replace(/[-*]+$/, '').trim();
  for (const def of UPLOAD_HEADS) {
    for (const head of def.heads) {
      const re = new RegExp(`^${head.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(\\(.+\\))?\\s*$`, 'i');
      if (re.test(bare)) return { key: def.key, head };
    }
  }
  return null;
}

export function parseUploadedJd(raw: string): AdvertSections {
  const out: AdvertSections = { about: '', review: '', doing: '', looking: '', preferred: '', commitment: '' };
  if (!raw || !raw.trim()) return out;
  const text = normalizeJdText(raw);
  const lines = text.split('\n');

  // Pass 1 — split the document into blocks at recognised heading lines.
  const blocks: Array<{ key: keyof AdvertSections; lines: string[] }> = [];
  let current: { key: keyof AdvertSections; lines: string[] } | null = null;
  let firstHeadingIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h = findHeadingLine(line);
    if (h) {
      if (firstHeadingIdx === -1) firstHeadingIdx = i;
      current = { key: h.key, lines: [] };
      blocks.push(current);
    } else if (current) {
      current.lines.push(line);
    }
    // content BEFORE the first heading is a preamble — held for the fallback
  }

  // Fill sections from the heading blocks (first heading wins per section,
  // later duplicates append so no uploaded content is lost).
  const preamble = firstHeadingIdx > 0 ? lines.slice(0, firstHeadingIdx).join('\n').trim() : '';
  for (const b of blocks) {
    const content = b.lines.join('\n').trim();
    if (!content) continue;
    out[b.key] = out[b.key] ? `${out[b.key]}\n${content}` : content;
  }

  const matched = Object.values(out).filter((v) => v && v.trim()).length;
  if (matched > 0) {
    // A preamble before the first heading is intro/role context — put it on
    // Role Review when that section is empty (never into About the company).
    if (preamble && !out.review) out.review = preamble.slice(0, 4000);
    return out;
  }

  // Pass 2 — structural fallback (no heading recognised at all). Group the
  // normalised lines into blocks separated by blank lines and map them by
  // shape: prose → review (first) / commitment (last), bullet groups → doing
  // then looking. About the company stays EMPTY — JD content never belongs
  // there (that is exactly the reported bug).
  const groups: Array<string[]> = [];
  let g: string[] = [];
  for (const line of lines) {
    if (line.trim()) g.push(line);
    else if (g.length) { groups.push(g); g = []; }
  }
  if (g.length) groups.push(g);

  const isBullet = (ls: string[]) => ls.filter((l) => l.trim().startsWith('-')).length >= Math.ceil(ls.length / 2);
  let bulletIndex = 0;
  const prose: string[] = [];
  for (const grp of groups) {
    if (isBullet(grp)) {
      const content = grp.map((l) => (l.trim().startsWith('-') ? l.trim() : `- ${l.trim()}`)).join('\n');
      if (bulletIndex === 0) out.doing = content;
      else if (bulletIndex === 1) out.looking = content;
      else if (bulletIndex === 2) out.preferred = (out.preferred ? `${out.preferred}\n` : '') + content;
      bulletIndex++;
    } else {
      prose.push(grp.join(' ').trim());
    }
  }
  if (prose.length > 0) out.review = prose[0].slice(0, 4000);
  // remaining prose after the first paragraph reads like a closing statement
  if (prose.length > 1) out.commitment = prose.slice(1).join(' ').slice(0, 4000);
  return out;
}

/** Compose the plain-text advert the portal job board renders. */
export function composeAdvert(d: AdvertSections): string {
  const list = (v: string) => v.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => (l.startsWith('-') ? l : `- ${l}`)).join('\n');
  const para = (v: string) => v.trim();
  const parts: string[] = [];
  if (para(d.about)) parts.push(`About the company\n${para(d.about)}`);
  if (para(d.review)) parts.push(`Role Review\n${para(d.review)}`);
  if (d.doing.trim()) parts.push(`What you will do\n${list(d.doing)}`);
  if (d.looking.trim()) parts.push(`Basic qualifications\n${list(d.looking)}`);
  if (d.preferred.trim()) parts.push(`Preferred Qualifications\n${list(d.preferred)}`);
  if (para(d.commitment)) parts.push(`Our commitment to you\n${para(d.commitment)}`);
  return parts.join('\n\n') || 'About the company\n—';
}
