/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle and raw-SQL rows are consumed as any (mirrors the sibling lifecycle routes) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';
import { loadEmployeeSetting } from '@/lib/employee-config';
/*
 * HRMS_BUG_570 / 584 / 585 / 586 / 587 — Employee Rejoining (builds on BUG_315).
 *   GET  ?search&department&rehire=eligible|not  → former employees with the
 *        last working day, exit reason, rehire eligibility and the grace-period
 *        decision (reinstate on the same ID vs rejoin with a new series ID);
 *        ?preview=1 → the next Employee ID the series would issue (no allocation);
 *        ?view=requests → the submitted Rejoin requests (legacy list).
 *   POST → applies the rejoin / reinstatement immediately for the admin
 *        audience (the page is admin-only): restores the record, links the old
 *        ID and restarts onboarding. The invitation goes out through the shared
 *        invite API exactly like New Joiners → Send Invite.
 */
import {
  applyRejoin, ensureRejoinColumns, loadReinstatementGraceDays, resolveRejoinMode,
  type RejoinPersonalOverrides,
} from '@/lib/rejoin';

const h = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
const defaults = { enabled: true, allowedRoles: ['super_admin','tenant_admin', 'ceo','admin'], notificationRoles: ['super_admin','tenant_admin', 'ceo','admin'], finalStatus: 'active', reactivateAccount: true };
export async function OPTIONS() { return NextResponse.json({}, { headers: h }); }
async function setup(db: any) { const ss = [`CREATE TABLE IF NOT EXISTS "Rejoin" ("id" TEXT NOT NULL,"employeeId" TEXT NOT NULL,"previousEmployeeId" TEXT,"rejoinDate" TIMESTAMP(3),"newDepartmentId" TEXT,"newDesignationId" TEXT,"newEmployeeCode" TEXT,"employmentType" TEXT,"reportingManager" TEXT,"serviceContinuity" TEXT,"leaveBalanceCarryForward" BOOLEAN NOT NULL DEFAULT false,"gratuityContinuity" BOOLEAN NOT NULL DEFAULT false,"rejoinReason" TEXT,"hrComments" TEXT,"status" TEXT NOT NULL DEFAULT 'pending',"submittedById" TEXT,"approvedById" TEXT,"approvedAt" TIMESTAMP(3),"rejectionReason" TEXT,"decisionDate" TIMESTAMP(3),"approvalHistory" JSONB,"notificationHistory" JSONB,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),CONSTRAINT "Rejoin_pkey" PRIMARY KEY ("id"))`,`ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT`,`ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "decisionDate" TIMESTAMP(3)`,`ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "approvalHistory" JSONB`,`ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "notificationHistory" JSONB`,`CREATE INDEX IF NOT EXISTS "Rejoin_employeeId_idx" ON "Rejoin"("employeeId")`]; for (const s of ss) { try { await db.$executeRawUnsafe(s); } catch {} } await ensureRejoinColumns(db); }
async function getSession(request: Request, db: any) { const t = getTokenFromHeaders(request); if (!t) return null; const decoded = await verifyToken(t); if (!decoded) return null; const config = await loadEmployeeSetting(db, request, 'employee_rejoin_config', defaults); return { decoded, config: { ...defaults, ...config } }; }

/** Table existence check — Termination / Resignation may not exist yet on a fresh tenant. */
async function tableExists(db: any, name: string): Promise<boolean> {
  try { const r = (await db.$queryRawUnsafe(`SELECT to_regclass($1) AS reg`, `"${name}"`) as any[])[0]; return Boolean(r?.reg); } catch { return false; }
}

export async function GET(request: Request) {
  const db = await getDb(request); const s = await getSession(request, db); if (!s) return NextResponse.json({ error:'Unauthorized' },{status:401,headers:h}); await setup(db);
  const u = new URL(request.url);
  const tenantId = String((s.decoded as any).tenantId || '') || null;

  // ── HRMS_BUG_586 — non-consuming preview of the next Employee ID from the series ──
  if (u.searchParams.get('preview') === '1') {
    try {
      const { peekEmployeeCode } = await import('@/lib/employee-module-rules');
      const peek = tenantId ? await peekEmployeeCode(db as unknown as Parameters<typeof peekEmployeeCode>[0], tenantId, { employmentType: String(u.searchParams.get('employmentType') || '') || null }) : null;
      return NextResponse.json({ nextEmployeeCode: peek?.code || null, seriesName: peek?.seriesName || null, graceDays: await loadReinstatementGraceDays(db, tenantId) }, { headers: h });
    } catch {
      return NextResponse.json({ nextEmployeeCode: null, seriesName: null, graceDays: await loadReinstatementGraceDays(db, tenantId) }, { headers: h });
    }
  }

  // ── Legacy view (?view=requests): the submitted Rejoin requests ──
  if (u.searchParams.get('view') === 'requests') {
    const params:any[]=[]; const conditions:string[]=[];
    for (const [key,col] of [['status','status'],['employeeId','employeeId']] as const) { const v=u.searchParams.get(key); if(v){params.push(v);conditions.push(`r."${col}"=$${params.length}`);} }
    const where=conditions.length?`WHERE ${conditions.join(' AND ')}`:'';
    const rows=await db.$queryRawUnsafe(`SELECT r.*,e."firstName" AS "empFirstName",e."lastName" AS "empLastName",e."employeeId" AS "currentCode",prev."employeeId" AS "previousCode",d."name" AS "deptName",des."title" AS "desgTitle",u."name" AS "approverName",u."email" AS "approverEmail" FROM "Rejoin" r LEFT JOIN "Employee" e ON e."id"=r."employeeId" LEFT JOIN "Employee" prev ON prev."id"=COALESCE(r."previousEmployeeId",r."employeeId") LEFT JOIN "Department" d ON d."id"=r."newDepartmentId" LEFT JOIN "Designation" des ON des."id"=r."newDesignationId" LEFT JOIN "User" u ON u."id"=r."approvedById" ${where} ORDER BY r."createdAt" DESC`,...params) as any[];
    return NextResponse.json({ rejoins:rows.map(r=>({id:r.id,employeeId:r.employeeId,employeeName:`${r.empFirstName||''} ${r.empLastName||''}`.trim()||'Unknown',previousCode:r.previousEmployeeCode||r.previousCode||r.currentCode||'—',newCode:r.newEmployeeCode||'Auto-generated on approval',rejoinDate:r.rejoinDate,newDepartment:r.deptName||'—',department:r.newDepartmentId||'',newDesignation:r.desgTitle||'—',reportingManager:r.reportingManager||'—',approver:r.approverName||r.approverEmail||'—',status:r.status,mode:r.mode||null,graceDays:Number(r.graceDays)||0,rejectionReason:r.rejectionReason||'',decisionDate:r.decisionDate,createdAt:r.createdAt,settlementStatus:r.settlementStatus||null,serviceContinuity:r.serviceContinuity,leaveBalanceCarryForward:r.leaveBalanceCarryForward,gratuityContinuity:r.gratuityContinuity})) },{headers:h});
  }

  // ── BUG_315 / HRMS_BUG_570/585 — FORMER employees available for rejoining ──
  // Employee.status in terminated / resigned / absconded (or lifecycle exited),
  // each with the last working day + exit reason from their latest Termination
  // or Resignation row, a rehire-eligibility flag and the grace-period decision
  // (HRMS_BUG_584/587: reinstate on the same ID within the grace period, else
  // rejoin with a new series ID). Supports search, department and rehire filters.
  const search = String(u.searchParams.get('search') || '').trim();
  const department = String(u.searchParams.get('department') || '').trim();
  const rehireParam = String(u.searchParams.get('rehire') || '').trim();
  try {
    const params: any[] = [];
    const conds: string[] = [`(e."status" IN ('terminated','resigned','absconded') OR e."lifecycleStatus" = 'exited')`];
    if (search) {
      params.push(search); const i = params.length;
      conds.push(`(e."firstName" ILIKE '%'||$${i}||'%' OR e."lastName" ILIKE '%'||$${i}||'%' OR CONCAT(e."firstName",' ',e."lastName") ILIKE '%'||$${i}||'%' OR e."employeeId" ILIKE '%'||$${i}||'%' OR COALESCE(e."panNumber",'') ILIKE '%'||$${i}||'%' OR COALESCE(e."aadhaarNumber",'') ILIKE '%'||$${i}||'%')`);
    }
    if (department) { params.push(department); conds.push(`d."name" ILIKE '%'||$${params.length}||'%'`); }
    const hasTerm = await tableExists(db, 'Termination');
    const hasRes = await tableExists(db, 'Resignation');
    const lateral = [
      hasTerm ? `LEFT JOIN LATERAL (SELECT t."lastWorkingDate" AS "termLwd", t."terminationType" AS "termExitType", t."reasonCategory" AS "termReason" FROM "Termination" t WHERE t."employeeId" = e."id" ORDER BY t."createdAt" DESC LIMIT 1) tt ON true` : '',
      hasRes ? `LEFT JOIN LATERAL (SELECT rs."lastWorkingDate" AS "resLwd", rs."reasonCategory" AS "resReason" FROM "Resignation" rs WHERE rs."employeeId" = e."id" ORDER BY rs."createdAt" DESC LIMIT 1) rr ON true` : '',
    ].filter(Boolean).join('\n         ');
    const rejoinRows = (await db.$queryRawUnsafe(`SELECT DISTINCT "employeeId" FROM "Rejoin" WHERE "status" IN ('pending','approved','processing')`) as any[]) || [];
    const inFlight = new Set<string>(rejoinRows.map((r) => String(r.employeeId || '')));
    // QA cycle F — only reference the lateral aliases that were actually joined.
    // On a tenant where nobody has raised a Termination yet the "Termination"
    // table does not exist, and the unconditional tt.* references made Postgres
    // fail the whole query ("missing FROM-clause entry for table tt") — the
    // catch below then returned an EMPTY former-employee list with a 200.
    const selTerm = hasTerm ? `tt."termLwd", tt."termExitType", tt."termReason"` : `NULL::timestamp AS "termLwd", NULL::text AS "termExitType", NULL::text AS "termReason"`;
    const selRes = hasRes ? `rr."resLwd", rr."resReason"` : `NULL::timestamp AS "resLwd", NULL::text AS "resReason"`;
    const lwdExpr = [hasTerm ? 'tt."termLwd"' : null, hasRes ? 'rr."resLwd"' : null].filter(Boolean);
    const orderBy = lwdExpr.length ? `ORDER BY COALESCE(${lwdExpr.join(', ')}) DESC NULLS LAST, e."firstName" ASC` : `ORDER BY e."firstName" ASC`;
    const rows = (await db.$queryRawUnsafe(
      `SELECT e."id", e."firstName", e."lastName", e."employeeId" AS "code", e."status", e."lifecycleStatus", e."userId",
              e."dateOfBirth", e."phone", e."personalEmail", e."address",
              e."panNumber", e."aadhaarNumber", e."bankName", e."bankAccountNo", e."bankIfscCode",
              e."emergencyContactName", e."emergencyContactPhone", e."dateOfJoining",
              d."name" AS "deptName", des."title" AS "desgTitle",
              ${selTerm}, ${selRes}
         FROM "Employee" e
         LEFT JOIN "Department" d ON d."id" = e."departmentId"
         LEFT JOIN "Designation" des ON des."id" = e."designationId"
         ${lateral}
        WHERE ${conds.join(' AND ')}
        ${orderBy} LIMIT 200`,
      ...params,
    )) as any[];
    const ids = rows.map((r) => String(r.id));
    // HRMS_BUG_586 — UAN (raw column, may not exist yet) and the education /
    // experience / document counts restored with the record.
    const uanById = new Map<string, string>();
    const countsById = new Map<string, { education: number; experience: number; documents: number }>();
    if (ids.length) {
      try {
        const uanRows = (await db.$queryRawUnsafe(`SELECT "id", "uan" FROM "Employee" WHERE "id" = ANY($1::text[]) AND "uan" IS NOT NULL AND "uan" <> ''`, ids).catch(() => [])) as any[];
        for (const x of uanRows) uanById.set(String(x.id), String(x.uan));
      } catch { /* raw column missing — UAN simply not shown */ }
      const count = async (table: string) => {
        try { return (await db.$queryRawUnsafe(`SELECT "employeeId", COUNT(*)::int AS n FROM "${table}" WHERE "employeeId" = ANY($1::text[]) GROUP BY "employeeId"`, ids).catch(() => [])) as any[]; } catch { return []; }
      };
      const [q, ex, dc] = await Promise.all([count('Qualification'), count('Experience'), count('Document')]);
      for (const r of rows) countsById.set(String(r.id), { education: 0, experience: 0, documents: 0 });
      const add = (list: any[], key: 'education' | 'experience' | 'documents') => { for (const x of list) { const c = countsById.get(String(x.employeeId)); if (c) c[key] = Number(x.n) || 0; } };
      add(q, 'education'); add(ex, 'experience'); add(dc, 'documents');
    }
    const graceDays = await loadReinstatementGraceDays(db, tenantId);
    const now = new Date();
    const formerEmployees = rows.map((r) => {
      const exitType = String(r.termExitType || (r.resLwd || r.resReason ? 'Resignation' : r.status === 'absconded' ? 'Absconding' : '—'));
      // Rehire eligibility: no rejoin already in flight / done, and not an absconding exit
      const rehireEligible = !inFlight.has(String(r.id)) && !/abscond/i.test(exitType) && !/abscond/i.test(String(r.status || ''));
      const exitDate = r.termLwd || r.resLwd ? new Date(r.termLwd || r.resLwd) : null;
      // HRMS_BUG_584/587 — the grace-period decision shown on the row
      const policy = resolveRejoinMode({ exitDate, rejoinDate: now, graceDays });
      const counts = countsById.get(String(r.id)) || { education: 0, experience: 0, documents: 0 };
      return {
        id: String(r.id),
        employeeId: String(r.code || ''),
        name: `${r.firstName || ''} ${r.lastName || ''}`.trim() || 'Former Employee',
        status: r.status || '—',
        lifecycleStatus: r.lifecycleStatus || '—',
        department: r.deptName || '—',
        designation: r.desgTitle || '—',
        // last working day + reason from the latest Termination / Resignation row
        exitDate: r.termLwd || r.resLwd || null,
        exitType,
        exitReason: String(r.termReason || r.resReason || '') || '—',
        rehireEligible,
        hasLogin: !!r.userId,
        graceDays,
        daysSinceExit: policy.daysSinceExit,
        withinGrace: policy.mode === 'reinstate',
        mode: policy.mode,
        // archived personal / statutory / bank snapshot for the auto-fill panel
        dateOfBirth: r.dateOfBirth || null,
        phone: r.phone || null,
        personalEmail: r.personalEmail || null,
        address: r.address || null,
        pan: r.panNumber || null,
        aadhaar: r.aadhaarNumber || null,
        uan: uanById.get(String(r.id)) || null,
        bankName: r.bankName || null,
        bankAccount: r.bankAccountNo || null,
        bankIfsc: r.bankIfscCode || null,
        emergencyContact: r.emergencyContactName || null,
        previousDateOfJoining: r.dateOfJoining || null,
        previousTenure: r.dateOfJoining && (r.termLwd || r.resLwd)
          ? `${new Date(r.dateOfJoining).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })} – ${new Date(r.termLwd || r.resLwd).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })}`
          : null,
        educationCount: counts.education,
        experienceCount: counts.experience,
        documentCount: counts.documents,
      };
    });
    // rehire filter applied after the eligibility flag is computed
    const filtered = rehireParam === 'eligible' ? formerEmployees.filter((f) => f.rehireEligible)
      : rehireParam === 'not' ? formerEmployees.filter((f) => !f.rehireEligible)
        : formerEmployees;
    return NextResponse.json({ formerEmployees: filtered, graceDays }, { headers: h });
  } catch (e) {
    console.error('[Rejoin GET] former-employees list failed:', e);
    return NextResponse.json({ formerEmployees: [] }, { headers: h });
  }
}

export async function POST(request: Request) {
  const db=await getDb(request); const s=await getSession(request,db); if(!s)return NextResponse.json({error:'Unauthorized'},{status:401,headers:h}); const {decoded,config}=s; if(!config.enabled)return NextResponse.json({error:'Employee rejoins are disabled in Employee Settings'},{status:409,headers:h}); if(!(config.allowedRoles||defaults.allowedRoles).includes(decoded.role as string))return NextResponse.json({error:'Only administrators can submit employee rejoins'},{status:403,headers:h}); await setup(db); const b=await request.json(); const employeeId=b.employeeId||b.previousEmployeeId||b.formerId; if(!employeeId)return NextResponse.json({error:'Employee ID is required'},{status:400,headers:h}); if(!b.rejoinDate)return NextResponse.json({error:'Rejoining Date is required'},{status:400,headers:h}); if(!b.departmentId&&!b.newDepartment)return NextResponse.json({error:'Department is required'},{status:400,headers:h}); if(!b.designationId&&!b.newDesignation)return NextResponse.json({error:'Designation is required'},{status:400,headers:h}); if(!b.rejoinReason||String(b.rejoinReason).trim().length<20)return NextResponse.json({error:'Rejoin reason must be at least 20 characters'},{status:400,headers:h});
  const tenantId=String((decoded as any).tenantId||'')||null; const { sanitizeMultiLineText }=await import('@/lib/sanitize');
  const emp=(await db.$queryRawUnsafe(`SELECT e."id",e."status",e."lifecycleStatus",e."dateOfJoining",e."userId" FROM "Employee" e WHERE e."id"=$1 LIMIT 1`,employeeId) as any[])[0]; if(!emp)return NextResponse.json({error:'Former employee not found'},{status:404,headers:h}); if(emp.status==='active'&&String(emp.lifecycleStatus||'')!=='exited')return NextResponse.json({error:'Employee is already active.'},{status:400,headers:h});
  const dup=(await db.$queryRawUnsafe(`SELECT 1 FROM "Rejoin" WHERE "employeeId"=$1 AND "status" IN ('pending','approved','processing') LIMIT 1`,employeeId) as any[])[0]; if(dup)return NextResponse.json({error:'An active rejoin request already exists for this employee.'},{status:409,headers:h});
  const id=`rej-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,uid=decoded.userId as string;
  // Record the request first (status processing); applyRejoin completes it with the archive link.
  await db.$executeRawUnsafe(`INSERT INTO "Rejoin" ("id","employeeId","previousEmployeeId","rejoinDate","newDepartmentId","newDesignationId","newEmployeeCode","employmentType","reportingManager","serviceContinuity","leaveBalanceCarryForward","gratuityContinuity","rejoinReason","hrComments","status","submittedById","approvalHistory","notificationHistory") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'processing',$15,$16::jsonb,$17::jsonb)`,id,employeeId,employeeId,new Date(b.rejoinDate),b.departmentId||b.newDepartment,b.designationId||b.newDesignation,b.newEmployeeCode?String(b.newEmployeeCode):null,b.employmentType||null,String(b.reportingManager||'').trim()||null,b.serviceContinuity?'continuous':'new',Boolean(b.leaveBalanceCarryForward),Boolean(b.gratuityContinuity),sanitizeMultiLineText(b.rejoinReason,5000),sanitizeMultiLineText(b.hrComments,5000),uid,JSON.stringify([{action:'submitted',userId:uid,at:new Date().toISOString()}]),JSON.stringify([]));
  let result;
  try {
    result = await applyRejoin({
      db, tenantId, actorId: uid, rejoinRowId: id, employeeId,
      rejoinDate: b.rejoinDate, departmentId: String(b.departmentId||b.newDepartment), designationId: String(b.designationId||b.newDesignation),
      branchId: b.branchId || null, grade: b.grade || null, employmentType: b.employmentType || null,
      reportingManager: b.reportingManager || null, serviceContinuity: Boolean(b.serviceContinuity), leaveBalanceCarryForward: Boolean(b.leaveBalanceCarryForward),
      rejoinReason: sanitizeMultiLineText(b.rejoinReason, 500), personal: (b.personal && typeof b.personal === 'object' ? b.personal as RejoinPersonalOverrides : null),
      finalStatus: config.finalStatus || 'active', reactivateAccount: config.reactivateAccount !== false,
    });
  } catch (applyErr) {
    const msg = applyErr instanceof Error ? applyErr.message : String(applyErr);
    console.error('[Rejoin POST] apply failed:', msg);
    await db.$executeRawUnsafe(`UPDATE "Rejoin" SET "status"='rejected',"rejectionReason"=$1,"decisionDate"=NOW(),"updatedAt"=NOW() WHERE "id"=$2 AND "status"='processing'`, sanitizeMultiLineText(msg, 500), id).catch(() => undefined);
    return NextResponse.json({ error: msg || 'The rejoin could not be applied.' }, { status: 409, headers: h });
  }
  // HRMS_BUG_570 — admins are told the record is restored and onboarding restarted.
  if(tenantId){const users=await db.user.findMany({where:{tenantId,role:{in:config.notificationRoles||defaults.notificationRoles},status:'active'},select:{id:true,email:true}}).catch(()=>[]);for(const x of users){const n=await createNotification({tenantId,userId:x.id,title:'Employee Rejoined',message:`Former employee ${result.oldCode} ${result.mode === 'reinstate' ? 'reinstated on the same Employee ID' : `re-issued as ${result.newCode} (previous ID archived)`} — onboarding restarted.`,type:'success',category:'employee_lifecycle' as never,link:'/employees/onboarding-tracker'}).catch(()=>null);if(n?.id&&x.email)await sendNotificationEmail(db,tenantId,n,x.email,'Employee Rejoined','<p>The rejoining was applied and onboarding restarted for the employee.</p>').catch(()=>{});}}
  try{await db.auditLog.create({data:{userId:uid,action:'CREATE_REJOIN_REQUEST',module:'employees',details:`Rejoin request ${id} applied for ${employeeId} (${result.mode}) — ${result.oldCode} → ${result.newCode}`}});}catch{}
  return NextResponse.json({success:true,message:result.mode === 'reinstate'
    ? `Reinstated within the grace period — ${result.oldCode} keeps the same Employee ID; onboarding restarted.`
    : `Rejoined — new Employee ID ${result.newCode} issued from the series; previous ID ${result.oldCode} archived. Onboarding restarted.`,
    rejoin:{id,employeeId,status:'completed',mode:result.mode,rejoinDate:b.rejoinDate,oldEmployeeCode:result.oldCode,newEmployeeCode:result.newCode,graceDays:result.graceDays,daysSinceExit:result.daysSinceExit},
    employee:{id:employeeId,employeeId:result.newCode,previousEmployeeCode:result.mode === 'rejoin' ? result.oldCode : null},
  },{status:201,headers:h});
}
