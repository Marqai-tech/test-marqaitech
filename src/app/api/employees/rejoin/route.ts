import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';
import { loadEmployeeSetting } from '@/lib/employee-config';

const h = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
const defaults = { enabled: true, allowedRoles: ['super_admin','tenant_admin', 'ceo','admin'], notificationRoles: ['super_admin','tenant_admin', 'ceo','admin'], finalStatus: 'active', reactivateAccount: true };
export async function OPTIONS() { return NextResponse.json({}, { headers: h }); }
async function setup(db: any) { const ss = [`CREATE TABLE IF NOT EXISTS "Rejoin" ("id" TEXT NOT NULL,"employeeId" TEXT NOT NULL,"previousEmployeeId" TEXT,"rejoinDate" TIMESTAMP(3),"newDepartmentId" TEXT,"newDesignationId" TEXT,"newEmployeeCode" TEXT,"employmentType" TEXT,"reportingManager" TEXT,"serviceContinuity" TEXT,"leaveBalanceCarryForward" BOOLEAN NOT NULL DEFAULT false,"gratuityContinuity" BOOLEAN NOT NULL DEFAULT false,"rejoinReason" TEXT,"hrComments" TEXT,"status" TEXT NOT NULL DEFAULT 'pending',"submittedById" TEXT,"approvedById" TEXT,"approvedAt" TIMESTAMP(3),"rejectionReason" TEXT,"decisionDate" TIMESTAMP(3),"approvalHistory" JSONB,"notificationHistory" JSONB,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),CONSTRAINT "Rejoin_pkey" PRIMARY KEY ("id"))`,`ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT`,`ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "decisionDate" TIMESTAMP(3)`,`ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "approvalHistory" JSONB`,`ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "notificationHistory" JSONB`,`CREATE INDEX IF NOT EXISTS "Rejoin_employeeId_idx" ON "Rejoin"("employeeId")`]; for (const s of ss) { try { await db.$executeRawUnsafe(s); } catch {} } }
async function getSession(request: Request, db: any) { const t = getTokenFromHeaders(request); if (!t) return null; const decoded = await verifyToken(t); if (!decoded) return null; const config = await loadEmployeeSetting(db, request, 'employee_rejoin_config', defaults); return { decoded, config: { ...defaults, ...config } }; }

/** Table existence check — Termination / Resignation may not exist yet on a fresh tenant. */
async function tableExists(db: any, name: string): Promise<boolean> {
  try { const r = (await db.$queryRawUnsafe(`SELECT to_regclass($1) AS reg`, `"${name}"`) as any[])[0]; return Boolean(r?.reg); } catch { return false; }
}

export async function GET(request: Request) {
  const db = await getDb(request); const s = await getSession(request, db); if (!s) return NextResponse.json({ error:'Unauthorized' },{status:401,headers:h}); await setup(db);
  const u = new URL(request.url);

  // ── Legacy view (?view=requests): the submitted Rejoin requests ──
  if (u.searchParams.get('view') === 'requests') {
    const params:any[]=[]; const conditions:string[]=[];
    for (const [key,col] of [['status','status'],['employeeId','employeeId']] as const) { const v=u.searchParams.get(key); if(v){params.push(v);conditions.push(`r."${col}"=$${params.length}`);} }
    const where=conditions.length?`WHERE ${conditions.join(' AND ')}`:'';
    const rows=await db.$queryRawUnsafe(`SELECT r.*,e."firstName" AS "empFirstName",e."lastName" AS "empLastName",e."employeeId" AS "currentCode",prev."employeeId" AS "previousCode",d."name" AS "deptName",des."title" AS "desgTitle",u."name" AS "approverName",u."email" AS "approverEmail" FROM "Rejoin" r LEFT JOIN "Employee" e ON e."id"=r."employeeId" LEFT JOIN "Employee" prev ON prev."id"=COALESCE(r."previousEmployeeId",r."employeeId") LEFT JOIN "Department" d ON d."id"=r."newDepartmentId" LEFT JOIN "Designation" des ON des."id"=r."newDesignationId" LEFT JOIN "User" u ON u."id"=r."approvedById" ${where} ORDER BY r."createdAt" DESC`,...params) as any[];
    return NextResponse.json({ rejoins:rows.map(r=>({id:r.id,employeeId:r.employeeId,employeeName:`${r.empFirstName||''} ${r.empLastName||''}`.trim()||'Unknown',previousCode:r.previousCode||r.currentCode||'—',newCode:r.newEmployeeCode||'Auto-generated on approval',rejoinDate:r.rejoinDate,newDepartment:r.deptName||'—',department:r.newDepartmentId||'',newDesignation:r.desgTitle||'—',reportingManager:r.reportingManager||'—',approver:r.approverName||r.approverEmail||'—',status:r.status,rejectionReason:r.rejectionReason||'',decisionDate:r.decisionDate,createdAt:r.createdAt,settlementStatus:r.settlementStatus||null,serviceContinuity:r.serviceContinuity,leaveBalanceCarryForward:r.leaveBalanceCarryForward,gratuityContinuity:r.gratuityContinuity})) },{headers:h});
  }

  // ── BUG_315 — FORMER employees: separated staff available for rejoining ──
  // Employee.status in terminated / resigned / absconded (or lifecycle exited),
  // each with the last working day + exit reason from their latest Termination
  // or Resignation row, and a rehire-eligibility flag. Supports search,
  // department and rehire-eligible filters (the page's toolbar maps 1:1).
  const search = String(u.searchParams.get('search') || '').trim();
  const department = String(u.searchParams.get('department') || '').trim();
  const rehireOnly = u.searchParams.get('rehire') === 'eligible';
  try {
    const params: any[] = [];
    const conds: string[] = [`(e."status" IN ('terminated','resigned','absconded') OR e."lifecycleStatus" = 'exited')`];
    if (search) {
      params.push(search); const i = params.length;
      conds.push(`(e."firstName" ILIKE '%'||$${i}||'%' OR e."lastName" ILIKE '%'||$${i}||'%' OR CONCAT(e."firstName",' ',e."lastName") ILIKE '%'||$${i}||'%' OR e."employeeId" ILIKE '%'||$${i}||'%' OR COALESCE(e."panNumber",'') ILIKE '%'||$${i}||'%' OR COALESCE(e."aadhaarNumber",'') ILIKE '%'||$${i}||'%')`);
    }
    if (department) { params.push(department); conds.push(`d."name" ILIKE '%'||$${params.length}||'%'`); }
    if (rehireOnly) conds.push(`NOT EXISTS (SELECT 1 FROM "Rejoin" rj WHERE rj."employeeId" = e."id" AND rj."status" IN ('pending','approved','processing'))`);
    const hasTerm = await tableExists(db, 'Termination');
    const hasRes = await tableExists(db, 'Resignation');
    const lateral = [
      hasTerm ? `LEFT JOIN LATERAL (SELECT t."lastWorkingDate" AS "termLwd", t."terminationType" AS "termExitType", t."reasonCategory" AS "termReason" FROM "Termination" t WHERE t."employeeId" = e."id" ORDER BY t."createdAt" DESC LIMIT 1) tt ON true` : '',
      hasRes ? `LEFT JOIN LATERAL (SELECT rs."lastWorkingDate" AS "resLwd", rs."reasonCategory" AS "resExitType" FROM "Resignation" rs WHERE rs."employeeId" = e."id" ORDER BY rs."createdAt" DESC LIMIT 1) rr ON true` : '',
    ].filter(Boolean).join('\n         ');
    const rejoinRows = (await db.$queryRawUnsafe(`SELECT DISTINCT "employeeId" FROM "Rejoin" WHERE "status" IN ('pending','approved','processing','completed')`) as any[]) || [];
    const rejoined = new Set<string>(rejoinRows.map((r) => String(r.employeeId || '')));
    const rows = (await db.$queryRawUnsafe(
      `SELECT e."id", e."firstName", e."lastName", e."employeeId" AS "code", e."status", e."lifecycleStatus",
              e."dateOfBirth", e."phone", e."personalEmail", e."address",
              e."panNumber", e."aadhaarNumber", e."bankName", e."bankAccountNo", e."bankIfscCode",
              e."emergencyContactName", e."emergencyContactPhone", e."dateOfJoining",
              d."name" AS "deptName", des."title" AS "desgTitle",
              tt."termLwd", tt."termExitType", tt."termReason", rr."resLwd", rr."resExitType"
         FROM "Employee" e
         LEFT JOIN "Department" d ON d."id" = e."departmentId"
         LEFT JOIN "Designation" des ON des."id" = e."designationId"
         ${lateral}
        WHERE ${conds.join(' AND ')}
        ORDER BY e."firstName" ASC LIMIT 200`,
      ...params,
    )) as any[];
    const formerEmployees = rows.map((r) => {
      const exitType = String(r.termExitType || r.resExitType || (r.resLwd ? 'Resignation' : '—'));
      // Rehire eligibility: no rejoin already in flight / done, and not an absconding exit
      const rehireEligible = !rejoined.has(String(r.id)) && !/abscond/i.test(exitType);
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
        exitReason: String(r.termReason || r.resExitType || '') || '—',
        rehireEligible,
        // archived personal / statutory / bank snapshot for the auto-fill panel
        dateOfBirth: r.dateOfBirth || null,
        phone: r.phone || null,
        personalEmail: r.personalEmail || null,
        address: r.address || null,
        pan: r.panNumber || null,
        aadhaar: r.aadhaarNumber || null,
        bankName: r.bankName || null,
        bankAccount: r.bankAccountNo || null,
        bankIfsc: r.bankIfscCode || null,
        emergencyContact: r.emergencyContactName || null,
        previousTenure: r.dateOfJoining && (r.termLwd || r.resLwd)
          ? `Until ${new Date(r.termLwd || r.resLwd).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })}`
          : null,
      };
    });
    return NextResponse.json({ formerEmployees }, { headers: h });
  } catch (e) {
    console.error('[Rejoin GET] former-employees list failed:', e);
    return NextResponse.json({ formerEmployees: [] }, { headers: h });
  }
}

export async function POST(request: Request) {
  const db=await getDb(request); const s=await getSession(request,db); if(!s)return NextResponse.json({error:'Unauthorized'},{status:401,headers:h}); const {decoded,config}=s; if(!config.enabled)return NextResponse.json({error:'Employee rejoins are disabled in Employee Settings'},{status:409,headers:h}); if(!(config.allowedRoles||defaults.allowedRoles).includes(decoded.role as string))return NextResponse.json({error:'Only administrators can submit employee rejoins'},{status:403,headers:h}); await setup(db); const b=await request.json(); const employeeId=b.employeeId||b.previousEmployeeId||b.formerId; if(!employeeId)return NextResponse.json({error:'Employee ID is required'},{status:400,headers:h}); if(!b.rejoinDate)return NextResponse.json({error:'Rejoin Date is required'},{status:400,headers:h}); if(!b.departmentId&&!b.newDepartment)return NextResponse.json({error:'Department is required'},{status:400,headers:h}); if(!b.designationId&&!b.newDesignation)return NextResponse.json({error:'Designation is required'},{status:400,headers:h}); if(!b.rejoinReason||b.rejoinReason.trim().length<20)return NextResponse.json({error:'Rejoin reason must be at least 20 characters'},{status:400,headers:h}); const emp=(await db.$queryRawUnsafe(`SELECT e.*,u."id" AS "userId" FROM "Employee" e LEFT JOIN "User" u ON u."id"=e."userId" WHERE e."id"=$1 LIMIT 1`,employeeId) as any[])[0]; if(!emp)return NextResponse.json({error:'Employee not found'},{status:404,headers:h}); if(emp.status==='active')return NextResponse.json({error:'Employee is already active.'},{status:400,headers:h}); const dup=(await db.$queryRawUnsafe(`SELECT 1 FROM "Rejoin" WHERE "employeeId"=$1 AND "status" IN ('pending','approved','processing') LIMIT 1`,employeeId) as any[])[0]; if(dup)return NextResponse.json({error:'An active rejoin request already exists for this employee.'},{status:409,headers:h}); const {sanitizeMultiLineText}=await import('@/lib/sanitize'); const id=`rej-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,uid=decoded.userId as string; const manager=String(b.reportingManager||'').trim();
  /* BUG_315 — reserve the NEW Employee ID from the configured series at
     submission (generateEmployeeId prefers the EmployeeCodeSeries and falls
     back to the legacy format), so the approval applies exactly the code the
     HR saw. The approval regenerates it when the reservation failed. */
  let newCode: string | null = b.newEmployeeCode ? String(b.newEmployeeCode) : null;
  if (!newCode) {
    try {
      let deptName: string | null = null;
      if (b.departmentId || b.newDepartment) { const d = (await db.$queryRawUnsafe(`SELECT "name" FROM "Department" WHERE "id"=$1 LIMIT 1`, b.departmentId || b.newDepartment) as any[])[0]; deptName = d?.name || null; }
      const { generateEmployeeId } = await import('@/lib/employee-id-format');
      newCode = await generateEmployeeId(db, { tenantId: String((decoded as any).tenantId || '') || null, departmentName: deptName, employmentType: b.employmentType || null });
    } catch (genErr) { console.warn('[Rejoin POST] new-ID reservation failed (approval will retry):', genErr); newCode = null; }
  }
  await db.$executeRawUnsafe(`INSERT INTO "Rejoin" ("id","employeeId","previousEmployeeId","rejoinDate","newDepartmentId","newDesignationId","newEmployeeCode","employmentType","reportingManager","serviceContinuity","leaveBalanceCarryForward","gratuityContinuity","rejoinReason","hrComments","status","submittedById","approvalHistory","notificationHistory") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'pending',$15,$16::jsonb,$17::jsonb)`,id,employeeId,b.previousEmployeeId||employeeId,new Date(b.rejoinDate),b.departmentId||b.newDepartment,b.designationId||b.newDesignation,newCode,b.employmentType||null,manager||null,b.serviceContinuity?'continuous':'new',Boolean(b.leaveBalanceCarryForward),Boolean(b.gratuityContinuity),sanitizeMultiLineText(b.rejoinReason,5000),sanitizeMultiLineText(b.hrComments,5000),uid,JSON.stringify([{action:'submitted',userId:uid,at:new Date().toISOString()}]),JSON.stringify([]));
  const tenantId=(decoded as any).tenantId; if(tenantId){const users=await db.user.findMany({where:{tenantId,role:{in:config.notificationRoles||defaults.notificationRoles},status:'active'},select:{id:true,email:true}}).catch(()=>[]);for(const x of users){const n=await createNotification({tenantId,userId:x.id,title:'Rejoin Request Pending Approval',message:'A rejoin request requires approval.',type:'info',category:'employee_lifecycle',link:'/employees/rejoin'}).catch(()=>null);if(n?.id&&x.email)await sendNotificationEmail(db,tenantId,n,x.email,'Rejoin Request Pending Approval','<p>A rejoin request requires approval.</p>').catch(()=>{});}}
  try{await db.auditLog.create({data:{userId:uid,action:'CREATE_REJOIN_REQUEST',module:'employees',details:`Rejoin request ${id} submitted for ${employeeId}${newCode ? ` — new ID ${newCode} reserved from the series` : ''}`}});}catch{}
  return NextResponse.json({success:true,message:'Rejoin request submitted and is pending approval.',rejoin:{id,employeeId,status:'pending',rejoinDate:b.rejoinDate,newEmployeeCode:newCode||null}},{status:201,headers:h});
}
