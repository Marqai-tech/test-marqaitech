/**
 * ESS resignation status timeline — HRMS_BUG_282
 *
 * Builds the "My Resignation" progress list from a resignation row and the
 * configured tier names:
 *
 *   Submitted → <Tier 1> — Approved · date · remarks → <Tier 2> — Rejected · by
 *   <name> (<role>) · date · remarks → Resignation rejected · by … · remarks
 *
 * Before the fix every tier without an approval rendered "Not reached" once the
 * request was rejected, so the tier that actually REJECTED it (and the actor)
 * never appeared. Decision entries written by the PATCH handler now carry the
 * acting tier (1-based), the actor's display name + role and the resulting
 * status; legacy entries (no tier) keep their recorded order.
 *
 * Dependency-free (client-safe): imported by the self-service Resignation page
 * and covered by a deterministic check.
 */

export interface TimelineDecisionEntry {
  action?: string;
  actorId?: string;
  actorName?: string | null;
  actorRole?: string | null;
  tier?: number | null;
  status?: string | null;
  comments?: string | null;
  decisionDate?: string;
}

export interface TimelineRow {
  status: string;
  createdAt: string;
  updatedAt: string;
  decisionDate?: string | null;
  rejectionReason?: string | null;
  approvalHistory: TimelineDecisionEntry[];
}

export interface TimelineItem {
  t: string;
  s: string;
  /** 'done' | 'cur' | 'rej' | '' — the page's CSS states. */
  state?: string;
}

const DECISION_ACTIONS = new Set(['approve', 'reject', 'approved', 'rejected']);

/** Actor label: "Priya Sharma (Manager)" — degrades to the id, then a generic label. */
export function actorLabel(e: TimelineDecisionEntry | undefined, fallback = 'the approver'): string {
  const name = String(e?.actorName || '').trim();
  const role = String(e?.actorRole || '').trim();
  if (name && role) return `${name} (${role})`;
  if (name) return name;
  if (e?.actorId) return e.actorId;
  return fallback;
}

function fmt(d: unknown): string {
  if (!d) return '';
  const dt = new Date(String(d));
  if (isNaN(dt.getTime())) return '';
  return dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * Decision entry for tier `i` (0-based): entries with a tier index match it
 * directly; legacy entries without one are matched in recorded order (the n-th
 * approval is the n-th tier, a legacy reject belongs to the tier that was
 * current = number of approvals before it).
 */
export function decisionForTier(history: TimelineDecisionEntry[], i: number): TimelineDecisionEntry | undefined {
  const decisions = history.filter((h) => DECISION_ACTIONS.has(String(h?.action || '')));
  const tiered = decisions.find((h) => h?.tier != null && Number(h.tier) === i + 1);
  if (tiered) return tiered;
  const legacy = decisions.filter((h) => h?.tier == null);
  const approvalsBefore = legacy.filter((h) => ['approve', 'approved'].includes(String(h?.action || '')));
  if (approvalsBefore[i] && String(approvalsBefore[i].action).startsWith('approve')) return approvalsBefore[i];
  const legacyReject = legacy.find((h) => ['reject', 'rejected'].includes(String(h?.action || '')));
  if (legacyReject && approvalsBefore.length === i) return legacyReject;
  return undefined;
}

export function buildResignationTimeline(row: TimelineRow, tiers: string[], fmtDate: (d: string | Date | null | undefined) => string): TimelineItem[] {
  const items: TimelineItem[] = [{ t: 'Submitted', s: fmtDate(row.createdAt), state: 'done' }];
  const ended = row.status === 'rejected' || row.status === 'cancelled';
  const totalTiers = Math.max(tiers.length, 1);
  let rejectEntry: TimelineDecisionEntry | undefined;
  for (let i = 0; i < totalTiers; i++) {
    const label = tiers[i] || `Approval Tier ${i + 1}`;
    const entry = decisionForTier(row.approvalHistory || [], i);
    const isApprove = entry && ['approve', 'approved'].includes(String(entry.action));
    const isReject = entry && ['reject', 'rejected'].includes(String(entry.action));
    if (isApprove) {
      const when = fmt(entry.decisionDate);
      items.push({
        t: `${label} — Approved`,
        s: `${when}${entry.comments ? ` · ${entry.comments}` : ''}`,
        state: 'done',
      });
    } else if (isReject) {
      // HRMS_BUG_282 — the acting tier shows its OWN rejection, with who did it
      rejectEntry = entry;
      const who = actorLabel(entry);
      const when = fmt(entry.decisionDate);
      items.push({
        t: `${label} — Rejected`,
        s: `by ${who}${when ? ` · ${when}` : ''}${entry.comments ? ` · ${entry.comments}` : ''}`,
        state: 'rej',
      });
    } else if (ended) {
      items.push({ t: label, s: row.status === 'rejected' ? 'Not reached' : 'Withdrawn' });
    } else if (row.approvalHistory.filter((h) => ['approve', 'approved'].includes(String(h?.action || ''))).length === i) {
      items.push({ t: label, s: 'Awaiting decision', state: 'cur' });
    } else {
      items.push({ t: label, s: 'Pending' });
    }
  }
  if (row.status === 'approved') items.push({ t: 'Resignation approved', s: fmtDate(row.decisionDate), state: 'done' });
  if (row.status === 'rejected') {
    const when = fmtDate(row.decisionDate);
    const who = rejectEntry ? actorLabel(rejectEntry) : '';
    items.push({
      t: 'Resignation rejected',
      s: `${when}${who ? ` · by ${who}` : ''}${row.rejectionReason ? ` · ${row.rejectionReason}` : ''}`,
      state: 'rej',
    });
  }
  if (row.status === 'cancelled') items.push({ t: 'Withdrawn by employee', s: fmtDate(row.updatedAt), state: 'done' });
  return items;
}
