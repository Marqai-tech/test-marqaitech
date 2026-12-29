import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
// HRMS_BUG_589 — explicit growth-history entries written by every event writer.
import { ensureGrowthHistorySchema } from '@/lib/growth-history';

/**
 * Growth Path History API — /api/employees/growth-path
 *
 * GET                          → employee picker list (id, name, code, dept,
 *                                designation, DOJ, salary, status)
 * GET ?employeeId=...          → one employee + every journey event we can
 *                                honestly reconstruct from the tenant DB
 *
 * Event sources (HRMS_BUG_589 — each wrapped in try/catch — a tenant DB missing
 * a table just contributes no events):
 *  - growth       EmployeeGrowthEvent rows — the explicit entries written by
 *                 every promotion / grade change / designation change /
 *                 transfer / confirmation / rejoin (date, from → to, reason,
 *                 approved by). These are authoritative.
 *  - join         Employee.dateOfJoining (+ designation/department/salary)
 *  - promo        Promotion rows (status = 'approved') without a growth entry
 *  - transfer     Transfer rows (status = 'approved') without a growth entry
 *  - audit        AuditLog rows for designationId / grade / employeeStatus
 *                 changes (admin edits, approved profile update requests,
 *                 probation confirmations) without a growth entry
 *  - exit         Resignation / Termination rows (status = 'approved')
 *  - rejoin       Rejoin rows (status = 'approved')
 *  - award        Recognition rows given to the employee
 *
 * The FRONTEND derives levels (distinct designation sequence), the ascent
 * chart, time-at-level ladder, promotion readiness and CTC growth from these
 * events — the API stays a thin, honest aggregator.
 */

const ALLOWED_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'manager'];

const corsHeaders = () => ({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
});

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

function iso(v: unknown): string | null {
  if (!v) return null;
  const d = new Date(String(v));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }
    const decoded = await verifyToken(token);
    if (!decoded) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });
    }
    const role = String(decoded.role ?? '');
    if (!ALLOWED_ROLES.includes(role)) {
      return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403, headers: corsHeaders() });
    }

    const { searchParams } = new URL(request.url);
    const employeeId = (searchParams.get('employeeId') || '').trim();
    const companyId = (searchParams.get('companyId') || '').trim();

    const EMP_SELECT = `
      e."id", e."employeeId" AS "code", e."firstName", e."lastName",
      e."dateOfJoining", e."salary", e."salaryCurrency", e."status", e."employeeStatus",
      e."createdAt", e."companyId",
      d."name" AS "department", des."title" AS "designation", b."name" AS "branch"`;
    const EMP_JOINS = `
      LEFT JOIN "Department" d ON d."id" = e."departmentId"
      LEFT JOIN "Designation" des ON des."id" = e."designationId"
      LEFT JOIN "Branch" b ON b."id" = e."branchId"`;

    // ─── Detail mode — one employee + aggregated events ───
    if (employeeId) {
      const empRows = await db.$queryRawUnsafe(
        `SELECT ${EMP_SELECT} FROM "Employee" e ${EMP_JOINS} WHERE e."id" = $1 LIMIT 1`,
        employeeId,
      ) as Array<Record<string, unknown>>;
      const emp = empRows?.[0];
      if (!emp) {
        return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: corsHeaders() });
      }

      type Ev = {
        date: string;
        type: 'join' | 'promo' | 'transfer' | 'award' | 'exit' | 'rejoin' | 'grade_change' | 'designation_change' | 'confirmation';
        title: string;
        detail: string;
        designation: string | null;
        ctc: number | null;
        ctcDelta: number | null;
        by: string;
        /** HRMS_BUG_589 — structured fields for the timeline: from → to, reason, approver. */
        fromLabel?: string | null;
        toLabel?: string | null;
        reason?: string | null;
        approvedBy?: string | null;
        requestNo?: string | null;
        /** source key (table:id) so reconstructed rows never duplicate a growth entry. */
        sourceKey?: string | null;
        /** HRMS_BUG_574/589 — table + id of the business row (e.g. the letter link). */
        sourceTable?: string | null;
        sourceId?: string | null;
      };
      const events: Ev[] = [];

      // ─── HRMS_BUG_589 — explicit growth-history entries (authoritative) ───
      // Every promotion / grade change / designation change / transfer /
      // confirmation / rejoin writer records one of these with date,
      // from → to, reason and the approver.
      const coveredSources = new Set<string>();
      // createdAt of the explicit confirmation entries — the probation finalizer
      // writes BOTH a growth entry and a PROBATION_CONFIRMED audit row for the
      // same decision; the audit copy is skipped when a growth entry was written
      // moments later (legacy audit rows without a growth entry still show).
      const growthConfirmAt: number[] = [];
      try {
        await ensureGrowthHistorySchema(db as unknown as { $executeRawUnsafe: (sql: string, ...p: unknown[]) => Promise<unknown>; $queryRawUnsafe: (sql: string, ...p: unknown[]) => Promise<unknown> });
        const growthRows = (await db.$queryRawUnsafe(
          `SELECT g."eventType", g."eventDate", g."fromLabel", g."toLabel", g."reason", g."approvedBy",
                   g."sourceTable", g."sourceId", g."requestNo", g."createdAt"
              FROM "EmployeeGrowthEvent" g
             WHERE g."employeeId" = $1
             ORDER BY g."eventDate" ASC`,
          employeeId,
        ).catch(() => [])) as Array<Record<string, unknown>>;
        for (const g of growthRows || []) {
          const d = iso(g.eventDate);
          if (!d) continue;
          // The page's event vocabulary uses 'promo' for promotions (EV_META,
          // filter chips, letter link) — the growth table stores 'promotion'.
          const type = (str(g.eventType) === 'promotion' ? 'promo' : str(g.eventType)) as Ev['type'];
          if (!type) continue;
          if (type === 'confirmation') {
            const at = g.createdAt ? new Date(g.createdAt as string | Date).getTime() : NaN;
            if (Number.isFinite(at)) growthConfirmAt.push(at);
          }
          coveredSources.add(`${str(g.sourceTable)}:${str(g.sourceId)}`);
          const from = str(g.fromLabel) || null;
          const to = str(g.toLabel) || null;
          events.push({
            date: d,
            type,
            title: type === 'confirmation' ? 'Employment confirmed'
              : type === 'grade_change' ? (to ? `Grade changed to ${to}` : 'Grade changed')
                : type === 'designation_change' ? (to ? `Designation changed to ${to}` : 'Designation changed')
                  : type === 'promo' ? (to ? `Promoted to ${to}` : 'Promoted')
                    : type === 'transfer' ? (to ? `Transferred to ${to}` : 'Transferred')
                      : type === 'rejoin' ? (to ? `Rejoined as ${to}` : 'Rejoined the company')
                        : to || 'Updated',
            detail: [from && to ? `${from} → ${to}` : (to || from), str(g.reason)].filter(Boolean).join(' · '),
            designation: type === 'promo' || type === 'designation_change' || type === 'rejoin' ? (to || null) : null,
            ctc: null,
            ctcDelta: null,
            by: str(g.approvedBy) || 'Management',
            fromLabel: from,
            toLabel: to,
            reason: str(g.reason) || null,
            approvedBy: str(g.approvedBy) || null,
            requestNo: str(g.requestNo) || null,
            sourceKey: `${str(g.sourceTable)}:${str(g.sourceId)}`,
            sourceTable: str(g.sourceTable) || null,
            sourceId: str(g.sourceId) || null,
          });
        }
      } catch { /* growth-history table unavailable — legacy reconstruction below */ }

      // join — the very first step of the journey
      const doj = iso(emp.dateOfJoining) || iso(emp.createdAt);
      if (doj) {
        const parts = [str(emp.department), str(emp.branch)].filter(Boolean);
        events.push({
          date: doj,
          type: 'join',
          title: str(emp.designation) ? `Joined as ${str(emp.designation)}` : 'Joined the company',
          detail: parts.length ? parts.join(' · ') : '',
          designation: str(emp.designation) || null,
          ctc: Number(emp.salary) > 0 ? Number(emp.salary) : null,
          ctcDelta: null,
          by: 'Talent acquisition',
        });
      }

      // promo — approved promotions that have no growth entry yet (legacy rows)
      try {
        const promos = await db.promotion.findMany({
          where: { employeeId, status: 'approved' },
          orderBy: { effectiveDate: 'asc' },
        }).catch(() => []);
        for (const p of promos) {
          if (coveredSources.has(`promotion:${p.id}`)) continue;
          const d = iso(p.effectiveDate) || iso(p.approvedAt);
          if (!d) continue;
          const change = Number(p.salaryChange);
          events.push({
            date: d,
            type: 'promo',
            title: p.toDesignation ? `Promoted to ${p.toDesignation}` : 'Promoted',
            detail: [p.fromDesignation && p.toDesignation ? `${p.fromDesignation} → ${p.toDesignation}` : (p.toDesignation || p.fromDesignation), str(p.reason)].filter(Boolean).join(' · '),
            designation: str(p.toDesignation) || null,
            ctc: null,
            ctcDelta: Number.isFinite(change) && change >= 1000 ? change : null,
            by: str(p.approvedBy) || 'Management',
            fromLabel: str(p.fromDesignation) || null,
            toLabel: str(p.toDesignation) || null,
            reason: str(p.reason) || null,
            approvedBy: str(p.approvedBy) || null,
            sourceKey: `promotion:${p.id}`,
            sourceTable: 'promotion',
            sourceId: p.id,
          });
        }
      } catch { /* Promotion table unavailable in this tenant DB */ }

      // transfer — approved transfers without a growth entry; the approver is
      // the user who decided (approval history / approvedById), never the type
      try {
        const rows = await db.$queryRawUnsafe(
          `SELECT t."id", t."transferDate", t."reason", t."transferType", t."approvedById", t."approvalHistory", t."requestNo",
                  d1."name" AS "fromDept", d2."name" AS "toDept",
                  b1."name" AS "fromBranch", b2."name" AS "toBranch",
                  des1."title" AS "fromDesig", des2."title" AS "toDesig"
           FROM "Transfer" t
           LEFT JOIN "Department" d1 ON d1."id" = t."fromDepartmentId"
           LEFT JOIN "Department" d2 ON d2."id" = t."toDepartmentId"
           LEFT JOIN "Branch" b1 ON b1."id" = t."fromBranchId"
           LEFT JOIN "Branch" b2 ON b2."id" = t."toBranchId"
           LEFT JOIN "Designation" des1 ON des1."id" = t."fromDesignationId"
           LEFT JOIN "Designation" des2 ON des2."id" = t."toDesignationId"
           WHERE t."employeeId" = $1 AND t."status" = 'approved'
           ORDER BY t."transferDate" ASC`,
          employeeId,
        ).catch(() => []) as Array<Record<string, unknown>>;
        // Approver names (one lookup) — approvedById or the last approve step
        // in the approval history; never the transfer type.
        const approverIds = new Set<string>();
        for (const t of rows || []) {
          const bid = str(t.approvedById);
          if (bid) approverIds.add(bid);
          try {
            const hist = typeof t.approvalHistory === 'string' ? JSON.parse(t.approvalHistory) : t.approvalHistory;
            for (const h of Array.isArray(hist) ? hist : []) { const a = str((h as Record<string, unknown>).actorId); if (a) approverIds.add(a); }
          } catch { /* no history */ }
        }
        const approverNames = new Map<string, string>();
        if (approverIds.size) {
          const users = (await db.$queryRawUnsafe(`SELECT "id","name" FROM "User" WHERE "id" = ANY($1::text[])`, Array.from(approverIds)).catch(() => [])) as Array<{ id: string; name: string | null }>;
          for (const u of users || []) approverNames.set(String(u.id), str(u.name));
        }
        const approverLabel = (t: Record<string, unknown>): string => {
          const bid = str(t.approvedById);
          if (bid && approverNames.get(bid)) return approverNames.get(bid) as string;
          try {
            const hist = typeof t.approvalHistory === 'string' ? JSON.parse(t.approvalHistory) : t.approvalHistory;
            const approve = (Array.isArray(hist) ? hist : []).filter((h) => /approve/i.test(str((h as Record<string, unknown>).action))).pop() as Record<string, unknown> | undefined;
            const aid = str(approve?.actorId);
            if (aid && approverNames.get(aid)) return approverNames.get(aid) as string;
          } catch { /* no history */ }
          return 'HR';
        };
        for (const t of rows || []) {
          if (coveredSources.has(`transfer:${str(t.id)}`)) continue;
          const d = iso(t.transferDate);
          if (!d) continue;
          const dest = str(t.toBranch) || str(t.toDept) || '';
          const from = [str(t.fromDept), str(t.fromBranch)].filter(Boolean).join(' · ') || null;
          const to = [str(t.toDept) || str(t.fromDept), str(t.toBranch) || str(t.fromBranch)].filter(Boolean).join(' · ') || dest || null;
          events.push({
            date: d,
            type: 'transfer',
            title: dest ? `Transferred to ${dest}` : 'Transferred',
            detail: str(t.reason) || (from && to ? `${from} → ${to}` : (from || dest)),
            designation: str(t.toDesig) || null,
            ctc: null,
            ctcDelta: null,
            by: approverLabel(t),
            fromLabel: from,
            toLabel: to,
            reason: str(t.reason) || null,
            approvedBy: approverLabel(t),
            requestNo: str(t.requestNo) || null,
            sourceKey: `transfer:${str(t.id)}`,
          });
        }
      } catch { /* Transfer table unavailable */ }

      // audit — designation / grade / status changes made outside the move
      // modules (HR profile edits, approved profile update requests, probation
      // confirmations). Structured AuditLog rows: fieldName + old/new values.
      try {
        const auditRows = await db.$queryRawUnsafe(
          `SELECT a."action", a."fieldName", a."oldValue", a."newValue", a."reason", a."createdAt", a."userId", u."name" AS "actorName"
             FROM "AuditLog" a LEFT JOIN "User" u ON u."id" = a."userId"
            WHERE a."targetEmployeeId" = $1
              AND a."fieldName" IN ('designationId', 'designation', 'grade', 'employeeStatus')
              AND a."action" NOT IN ('PROMOTION_APPROVED', 'APPLY_PROMOTION_TRANSFER')
              AND COALESCE(a."oldValue", '') <> COALESCE(a."newValue", '')
            ORDER BY a."createdAt" ASC`,
          employeeId,
        ).catch(() => []) as Array<Record<string, unknown>>;
        for (const a of auditRows || []) {
          const d = iso(a.createdAt);
          if (!d) continue;
          const field = str(a.fieldName);
          const oldV = str(a.oldValue) || null;
          const newV = str(a.newValue) || null;
          const actor = str(a.actorName) || 'HR';
          const isConfirm = field === 'employeeStatus' && /confirmed/i.test(newV || '');
          const isDesig = field === 'designationId' || field === 'designation';
          if (!isConfirm && !isDesig && field !== 'grade') continue;
          if (isConfirm && growthConfirmAt.length) {
            const at = new Date(a.createdAt as string | Date).getTime();
            if (growthConfirmAt.some((t) => Math.abs(t - at) <= 10 * 60 * 1000)) continue;
          }
          events.push({
            date: d,
            type: isConfirm ? 'confirmation' : isDesig ? 'designation_change' : 'grade_change',
            title: isConfirm ? 'Employment confirmed' : isDesig ? (newV ? `Designation changed to ${newV}` : 'Designation changed') : (newV ? `Grade changed to ${newV}` : 'Grade changed'),
            detail: [oldV && newV ? `${oldV} → ${newV}` : (newV || oldV), str(a.reason)].filter(Boolean).join(' · '),
            designation: isDesig ? newV : null,
            ctc: null,
            ctcDelta: null,
            by: actor,
            fromLabel: oldV,
            toLabel: newV,
            reason: str(a.reason) || null,
            approvedBy: actor,
            sourceKey: `audit:${d}:${field}:${newV || ''}`,
          });
        }
      } catch { /* AuditLog-derived changes unavailable */ }

      // exit — approved resignations
      try {
        const rows = await db.$queryRawUnsafe(
          `SELECT "resignationDate", "lastWorkingDate", "reasonCategory", "detailedReason"
           FROM "Resignation"
           WHERE "employeeId" = $1 AND "status" = 'approved'
           ORDER BY "createdAt" ASC`,
          employeeId,
        ) as Array<Record<string, unknown>>;
        for (const r of rows || []) {
          const d = iso(r.lastWorkingDate) || iso(r.resignationDate);
          if (!d) continue;
          events.push({
            date: d,
            type: 'exit',
            title: 'Resigned',
            detail: [str(r.reasonCategory), str(r.detailedReason)].filter(Boolean).join(' · '),
            designation: null,
            ctc: null,
            ctcDelta: null,
            by: 'HR',
          });
        }
      } catch { /* Resignation table unavailable */ }

      // exit — approved terminations
      try {
        const rows = await db.$queryRawUnsafe(
          `SELECT "terminationDate", "terminationType", "reasonCategory", "detailedReason"
           FROM "Termination"
           WHERE "employeeId" = $1 AND "status" = 'approved'
           ORDER BY "terminationDate" ASC`,
          employeeId,
        ) as Array<Record<string, unknown>>;
        for (const r of rows || []) {
          const d = iso(r.terminationDate);
          if (!d) continue;
          events.push({
            date: d,
            type: 'exit',
            title: str(r.terminationType) ? `Terminated — ${str(r.terminationType)}` : 'Terminated',
            detail: [str(r.reasonCategory), str(r.detailedReason)].filter(Boolean).join(' · '),
            designation: null,
            ctc: null,
            ctcDelta: null,
            by: 'Management',
          });
        }
      } catch { /* Termination table unavailable */ }

      // rejoin — approved rejoins without a growth entry
      try {
        const rows = await db.$queryRawUnsafe(
          `SELECT r."id", r."rejoinDate", r."rejoinReason", des."title" AS "toDesig", d."name" AS "toDept"
           FROM "Rejoin" r
           LEFT JOIN "Designation" des ON des."id" = r."newDesignationId"
           LEFT JOIN "Department" d ON d."id" = r."newDepartmentId"
           WHERE r."employeeId" = $1 AND r."status" IN ('approved','completed')
           ORDER BY r."rejoinDate" ASC`,
          employeeId,
        ).catch(() => []) as Array<Record<string, unknown>>;
        for (const r of rows || []) {
          if (coveredSources.has(`rejoin:${str(r.id)}`)) continue;
          const d = iso(r.rejoinDate);
          if (!d) continue;
          events.push({
            date: d,
            type: 'rejoin',
            title: str(r.toDesig) ? `Rejoined as ${str(r.toDesig)}` : 'Rejoined the company',
            detail: [str(r.toDept), str(r.rejoinReason)].filter(Boolean).join(' · '),
            designation: str(r.toDesig) || null,
            ctc: null,
            ctcDelta: null,
            by: 'HR',
            toLabel: str(r.toDesig) || null,
            reason: str(r.rejoinReason) || null,
            sourceKey: `rejoin:${str(r.id)}`,
          });
        }
      } catch { /* Rejoin table unavailable */ }

      // award — Recognition rows for this employee
      const recognitions: Array<Record<string, unknown>> = [];
      try {
        const recs = await db.recognition.findMany({
          where: { toId: employeeId },
          orderBy: { createdAt: 'asc' },
        }).catch(() => []);
        for (const r of recs) {
          const d = iso(r.createdAt);
          if (!d) continue;
          const rec = {
            date: d,
            type: str(r.type) || 'kudos',
            title: str(r.title) || str(r.type) || 'Recognition',
            message: str(r.message),
            category: str(r.category),
            points: Number(r.points) || 0,
          };
          recognitions.push(rec);
          events.push({
            date: d,
            type: 'award',
            title: rec.title,
            detail: rec.message,
            designation: null,
            ctc: null,
            ctcDelta: null,
            by: rec.category || str(r.type) || 'Recognition',
          });
        }
      } catch { /* Recognition table unavailable */ }

      events.sort((a, b) => a.date.localeCompare(b.date));

      return NextResponse.json(
        {
          employee: {
            id: str(emp.id),
            code: str(emp.code) || '—',
            name: `${str(emp.firstName)} ${str(emp.lastName)}`.trim() || 'Unknown',
            department: str(emp.department) || '—',
            designation: str(emp.designation) || '—',
            branch: str(emp.branch) || '',
            dateOfJoining: iso(emp.dateOfJoining),
            salary: Number(emp.salary) > 0 ? Number(emp.salary) : null,
            salaryCurrency: str(emp.salaryCurrency) || 'INR',
            status: str(emp.status),
            employeeStatus: str(emp.employeeStatus),
          },
          events,
          recognitions,
        },
        { headers: corsHeaders() },
      );
    }

    // ─── List mode — picker ───
    const params: unknown[] = [];
    let where = '';
    if (companyId) {
      params.push(companyId);
      where = `WHERE e."companyId" = $${params.length}`;
    }
    const rows = await db.$queryRawUnsafe(
      `SELECT ${EMP_SELECT} FROM "Employee" e ${EMP_JOINS} ${where}
       ORDER BY e."firstName" ASC, e."lastName" ASC LIMIT 500`,
      ...params,
    ) as Array<Record<string, unknown>>;

    // Recently promoted — employees whose latest APPROVED Promotion is most
    // recent (drives the picker's default "5 recently promoted" view).
    type RecentPromoRow = Record<string, unknown>;
    let recentlyPromoted: RecentPromoRow[] = [];
    try {
      const promoRows = await db.$queryRawUnsafe(
        `SELECT DISTINCT ON (p."employeeId")
                p."employeeId", p."effectiveDate"
         FROM "Promotion" p
         WHERE p."status" = 'approved'
         ORDER BY p."employeeId", p."effectiveDate" DESC`,
      ) as Array<{ employeeId: string; effectiveDate: Date | string }>;
      if (promoRows.length) {
        const byId = new Map(rows.map((e) => [str(e.id), e]));
        const ordered = promoRows
          .map((p) => ({ emp: byId.get(str(p.employeeId)), at: iso(p.effectiveDate) }))
          .filter((x): x is { emp: Record<string, unknown>; at: string } => Boolean(x.emp) && Boolean(x.at))
          .sort((a, b) => (a.at < b.at ? 1 : -1))
          .slice(0, 8);
        recentlyPromoted = ordered.map(({ emp: e, at }) => ({
          id: str(e.id),
          code: str(e.code) || '—',
          name: `${str(e.firstName)} ${str(e.lastName)}`.trim() || 'Unknown',
          department: str(e.department) || '—',
          designation: str(e.designation) || '—',
          dateOfJoining: iso(e.dateOfJoining),
          salary: Number(e.salary) > 0 ? Number(e.salary) : null,
          status: str(e.status),
          lastPromotionDate: at,
        }));
      }
    } catch { /* Promotion table unavailable in this tenant DB */ }

    return NextResponse.json(
      {
        employees: (rows || []).map((e) => ({
          id: str(e.id),
          code: str(e.code) || '—',
          name: `${str(e.firstName)} ${str(e.lastName)}`.trim() || 'Unknown',
          department: str(e.department) || '—',
          designation: str(e.designation) || '—',
          dateOfJoining: iso(e.dateOfJoining),
          salary: Number(e.salary) > 0 ? Number(e.salary) : null,
          status: str(e.status),
        })),
        recentlyPromoted,
      },
      { headers: corsHeaders() },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[growth-path GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500, headers: corsHeaders() });
  }
}
