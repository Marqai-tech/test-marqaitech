/**
 * /api/genspark-onboarding/assets-it-actions — Assets & IT action wiring.
 *
 * Every action on the Assets & IT screen (Assets Overview · IT Account
 * Provisioning · Asset Allocation · Inventory tabs of the genspark module)
 * lands here and writes to the REAL HRMS tables, so changes survive a
 * reload (the state endpoint re-reads them on next mount):
 *
 *   POST { action, ... }:
 *     add-it       → ItProvisioning.create (one per employee; a rejected
 *                    request is replaced on resubmit). Also creates the
 *                    it_setup OnboardingTask when none exists so module
 *                    progress keeps tracking it. Notifies the joiner.
 *     set-it       → ItProvisioning.status (in_progress | completed |
 *                    rejected — reason required to reject). Provisioning a
 *                    request also completes the it_setup OnboardingTask and
 *                    notifies the joiner their accounts are ready.
 *     allocate     → AssetAssignment.create + Asset.status='assigned' (one
 *                    laptop per joiner enforced server-side) + joiner
 *                    notification when "notify" is checked.
 *     add-asset    → Asset.create (available) — duplicate assetTag and
 *                    serialNumber rejected server-side too.
 *     ack-asset    → AssetAssignment.acknowledgedAt/ByName + signatureData
 *                    (the hand-drawn pen signature captured with mouse /
 *                    touch / stylus on the canvas).
 *     return-asset → AssetAssignment.returnDate=NOW + Asset back to
 *                    'available' (or 'maintenance' when returned Damaged).
 *
 * Every action also writes a structured AuditLog row (targetEmployeeId set
 * when an employee is involved) which the state endpoint replays as the
 * onboarding Activity Log history.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';
import { createNotification } from '@/lib/notifications';

export const dynamic = 'force-dynamic';

const iso = (d: unknown) => {
  if (!d) return '';
  const dt = d instanceof Date ? d : new Date(String(d));
  return isNaN(dt.getTime()) ? '' : dt.toISOString().slice(0, 10);
};
const condOfAsset = (c: string) =>
  (({ Excellent: 'new', Good: 'good', Fair: 'fair' }) as Record<string, string>)[c] ||
  String(c || 'good').toLowerCase();

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db, userId } = scope;

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || '');

    /* Caller identity (name for audit + tenant for notifications). */
    const meRows = (await db.$queryRawUnsafe(
      `SELECT u."name", u."tenantId", (e."firstName" || ' ' || e."lastName") AS empname
         FROM "User" u LEFT JOIN "Employee" e ON e."userId" = u."id"
        WHERE u."id" = $1 LIMIT 1`,
      userId,
    ).catch(() => [])) as Array<{ name: string | null; tenantId: string | null; empname: string | null }>;
    const who = (meRows[0]?.empname || meRows[0]?.name || 'HR Admin').trim();
    const tenantId = meRows[0]?.tenantId || null;

    /* Shared: load the target employee (Employee row). */
    const loadEmp = async (employeeDbId: string) => {
      const rows = (await db.$queryRawUnsafe(
        `SELECT e."id", e."employeeId", e."firstName", e."lastName", e."email", e."userId",
                e."dateOfJoining", d."name" AS dept, dg."title" AS title
           FROM "Employee" e
           LEFT JOIN "Department" d ON d."id" = e."departmentId"
           LEFT JOIN "Designation" dg ON dg."id" = e."designationId"
          WHERE e."id" = $1 LIMIT 1`,
        employeeDbId,
      ).catch(() => [])) as Array<{
        id: string; employeeId: string; firstName: string; lastName: string; email: string;
        userId: string | null; dateOfJoining: Date | null; dept: string | null; title: string | null;
      }>;
      if (!rows[0]) return null;
      const r = rows[0];
      return {
        ...r,
        name: [r.firstName, r.lastName].filter(Boolean).join(' ').trim(),
        doj: iso(r.dateOfJoining),
      };
    };
    const notifyUser = async (
      uid: string | null, title: string, message: string,
      link = '/genspark-onboarding?tab=assets', type = 'info',
    ) => {
      if (!uid || !tenantId) return;
      try {
        await createNotification({ tenantId, userId: uid, title, message, type, category: 'onboarding', link });
      } catch { /* best-effort */ }
    };
    /* Shared: structured audit row — replayed by /state as Activity Log. */
    const audit = async (act: string, details: Record<string, unknown>, targetEmployeeId: string | null) => {
      try {
        await db.auditLog.create({
          data: {
            userId,
            action: act,
            module: 'onboarding',
            targetEmployeeId: targetEmployeeId || undefined,
            details: JSON.stringify({ by: who, at: new Date().toISOString(), ...details }),
          },
        });
      } catch { /* best-effort */ }
    };

    /* ── 1. ADD IT PROVISIONING REQUEST (Submit Request button) ─────────
       Creates (or, after a rejection, replaces) the ItProvisioning record
       for the employee, guarantees an it_setup OnboardingTask exists so
       module progress tracks the request, and notifies the joiner. */
    if (action === 'add-it') {
      const employeeDbId = String(body.employeeDbId || '');
      if (!employeeDbId) return goErr('employeeDbId is required');
      const emp = await loadEmp(employeeDbId);
      if (!emp) return goErr('Employee not found', 404);

      const email = String(body.email || '').trim();
      const username = String(body.username || '').trim();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return goErr('A valid official email is required');
      if (!username) return goErr('Login username is required');
      const apps = Array.isArray(body.apps) ? body.apps.map(String).filter(Boolean) : [];
      const device = ['Laptop', 'Desktop', 'BYOD', 'None'].includes(String(body.device)) ? String(body.device) : 'Laptop';
      const itOwner = String(body.itOwner || '').trim() || 'IT Admin';
      const remarks = String(body.remarks || '').trim();
      /* Role profile is CHOSEN on the form (Company module roles) — it must
         not silently fall back to the employee's designation, which made
         every row read "Technical Interviewer". */
      const roleProfile = String(body.roleProfile || '').trim();

      /* One active request per employee — a rejected one is replaced. */
      const existing = (await db.$queryRawUnsafe(
        `SELECT "id", "status" FROM "ItProvisioning" WHERE "employeeId" = $1 LIMIT 1`,
        emp.id,
      ).catch(() => [])) as Array<{ id: string; status: string }>;
      if (existing[0] && !['rejected', 'failed'].includes(String(existing[0].status))) {
        return goErr('A request already exists for this email — reject it first before raising a new one');
      }

      const payload = {
        employeeId: emp.id,
        emailId: email,
        loginUsername: username,
        applicationAccess: apps.join(', '),
        roleProfile,
        vpnAccess: body.vpn === false ? 'not_required' : 'granted',
        status: 'pending',
        notes: remarks || null,
        device,
        itOwner,
      };

      /* Human-readable request number (ITP-000N) — unique, sequential,
         stable: what the Requests table shows as the Request ID. */
      const nextNumRows = (await db.$queryRawUnsafe(
        `SELECT COALESCE(MAX(NULLIF(regexp_replace("requestNumber", '\\D', '', 'g'), '')::int), 0) + 1 AS n FROM "ItProvisioning"`,
      ).catch(() => [{ n: 1 }])) as Array<{ n: number }>;
      const requestNumber = 'ITP-' + String(Math.max(1, Number(nextNumRows[0]?.n) || 1)).padStart(4, '0');

      let requestId: string;
      if (existing[0]) {
        await db.$executeRawUnsafe(
          `UPDATE "ItProvisioning" SET "emailId"=$2, "loginUsername"=$3, "applicationAccess"=$4,
             "roleProfile"=$5, "vpnAccess"=$6, "status"='pending', "notes"=$7, "device"=$8, "itOwner"=$9,
             "requestNumber" = COALESCE("requestNumber", $10),
             "updatedAt"=NOW()
           WHERE "id"=$1`,
          existing[0].id, payload.emailId, payload.loginUsername, payload.applicationAccess,
          payload.roleProfile, payload.vpnAccess, payload.notes, payload.device, payload.itOwner, requestNumber,
        );
        requestId = existing[0].id;
      } else {
        const created = await db.itProvisioning.create({ data: { ...payload, requestNumber } });
        requestId = created.id;
      }

      /* Guarantee the it_setup checklist task exists (module progress). */
      const taskExists = (await db.$queryRawUnsafe(
        `SELECT 1 FROM "OnboardingTask" WHERE "employeeId" = $1 AND "category" = 'it_setup' LIMIT 1`,
        emp.id,
      ).catch(() => [])) as Array<{ 1: number }>;
      if (!taskExists.length) {
        await db.onboardingTask.create({
          data: {
            employeeId: emp.id,
            task: `IT account provisioning — ${email}`,
            category: 'it_setup',
            status: 'pending',
            dueDate: emp.doj ? new Date(emp.doj) : new Date(),
            assignedBy: who,
            ownerRole: 'it',
            notes: `IT request raised from Assets & IT (owner: ${itOwner}${apps.length ? `; apps: ${apps.join(', ')}` : ''})`,
          },
        }).catch(() => null);
      }

      await notifyUser(
        emp.userId,
        'IT account setup started',
        `Your official email (${email}) and application access${apps.length ? ` (${apps.join(', ')})` : ''} are being provisioned by IT (${itOwner}).`,
      );
      await audit('ONBOARDING_IT_REQUESTED', {
        employeeId: emp.employeeId, name: emp.name, email, username,
        apps, device, itOwner, roleProfile,
        requestNo: requestNumber,
      }, emp.id);
      return Response.json({ ok: true, requestId, requestNumber }, { headers: GO_CORS });
    }

    /* ── 2. SET IT REQUEST STATUS (Start / Mark Provisioned / Reject) ── */
    if (action === 'set-it') {
      const requestId = String(body.requestId || '');
      if (!requestId) return goErr('requestId is required');
      const status = String(body.status || '');
      const reason = String(body.reason || '').trim();
      if (!['in_progress', 'completed', 'rejected'].includes(status)) {
        return goErr('status must be in_progress | completed | rejected');
      }
      if (status === 'rejected' && !reason) return goErr('A reason is required to reject an IT request');

      const rows = (await db.$queryRawUnsafe(
        `SELECT p."id", p."status", p."emailId", p."applicationAccess", e."id" AS "empId",
                e."employeeId" AS "code", (e."firstName" || ' ' || e."lastName") AS name, e."userId"
           FROM "ItProvisioning" p JOIN "Employee" e ON e."id" = p."employeeId"
          WHERE p."id" = $1 LIMIT 1`,
        requestId,
      ).catch(() => [])) as Array<{
        id: string; status: string; emailId: string | null; applicationAccess: string | null;
        empId: string; code: string; name: string | null; userId: string | null;
      }>;
      const req = rows[0];
      if (!req) return goErr('IT request not found', 404);
      if (req.status === 'rejected') return goErr('This request was rejected — raise a new one');
      if (req.status === 'completed') return goErr('This request is already provisioned');

      await db.$executeRawUnsafe(
        `UPDATE "ItProvisioning" SET "status"=$2,
            "provisionedByName" = CASE WHEN $2 = 'completed' THEN $3 ELSE "provisionedByName" END,
            "provisionedById"   = CASE WHEN $2 = 'completed' THEN $4 ELSE "provisionedById" END,
            "accessStartDate"   = CASE WHEN $2 = 'completed' THEN NOW() ELSE "accessStartDate" END,
            "notes" = CASE WHEN $2 = 'rejected' THEN $5 ELSE "notes" END,
            "updatedAt" = NOW()
          WHERE "id" = $1`,
        req.id, status, who, userId, reason || null,
      );

      /* Keep the it_setup checklist task in sync so module progress moves. */
      if (status === 'completed') {
        await db.$executeRawUnsafe(
          `UPDATE "OnboardingTask" SET "status"='completed', "completedDate"=NOW(), "updatedAt"=NOW()
            WHERE "employeeId" = $1 AND "category" = 'it_setup' AND "status" NOT IN ('completed','waived','skipped')`,
          req.empId,
        ).catch(() => 0);
        await notifyUser(
          req.userId,
          'Your IT accounts are ready',
          `Official email ${req.emailId || ''}${req.applicationAccess ? ` and access to ${req.applicationAccess}` : ''} have been provisioned. You are ready for Day 1.`,
        );
      } else if (status === 'in_progress') {
        await db.$executeRawUnsafe(
          `UPDATE "OnboardingTask" SET "status"='in_progress', "updatedAt"=NOW()
            WHERE "employeeId" = $1 AND "category" = 'it_setup' AND "status" = 'pending'`,
          req.empId,
        ).catch(() => 0);
      }

      await audit('ONBOARDING_IT_STATUS', {
        employeeId: req.code, name: (req.name || '').trim(), status,
        statusLabel: status === 'completed' ? 'Provisioned' : status === 'in_progress' ? 'In Progress' : 'Rejected',
        reason,
      }, req.empId);
      return Response.json({ ok: true, status }, { headers: GO_CORS });
    }

    /* ── 3. ALLOCATE ASSET (Assign & Notify Employee) ─────────────────── */
    if (action === 'allocate') {
      const assetDbId = String(body.assetDbId || '');
      const employeeDbId = String(body.employeeDbId || '');
      if (!assetDbId || !employeeDbId) return goErr('assetDbId and employeeDbId are required');

      const assetRows = (await db.$queryRawUnsafe(
        `SELECT "id", "assetTag", "name", "category", "status" FROM "Asset" WHERE "id" = $1 LIMIT 1`,
        assetDbId,
      ).catch(() => [])) as Array<{ id: string; assetTag: string; name: string; category: string; status: string }>;
      const asset = assetRows[0];
      if (!asset) return goErr('Asset not found', 404);
      if (['maintenance', 'retired'].includes(String(asset.status))) {
        return goErr(`This asset is ${asset.status === 'maintenance' ? 'in repair' : 'retired'} and cannot be allocated`);
      }

      /* An asset can only have ONE active assignment. */
      const active = (await db.$queryRawUnsafe(
        `SELECT 1 FROM "AssetAssignment" WHERE "assetId" = $1 AND "returnDate" IS NULL LIMIT 1`,
        asset.id,
      ).catch(() => [])) as Array<{ 1: number }>;
      if (active.length) return goErr('This asset is already allocated — return it first');

      const emp = await loadEmp(employeeDbId);
      if (!emp) return goErr('Employee not found', 404);

      /* One laptop per joiner (same rule the form enforces client-side). */
      if (/laptop/i.test(String(asset.category || ''))) {
        const laptop = (await db.$queryRawUnsafe(
          `SELECT 1 FROM "AssetAssignment" aa JOIN "Asset" a ON a."id" = aa."assetId"
            WHERE aa."employeeId" = $1 AND aa."returnDate" IS NULL AND LOWER(a."category") LIKE 'laptop%'
            LIMIT 1`,
          emp.id,
        ).catch(() => [])) as Array<{ 1: number }>;
        if (laptop.length) return goErr('This employee already has a laptop allocated');
      }

      const assignedDate = String(body.assignedDate || '');
      const expectedReturn = String(body.expectedReturnDate || '');
      const ad = new Date(assignedDate);
      if (assignedDate && isNaN(ad.getTime())) return goErr('assignedDate must be a valid date');
      const erd = new Date(expectedReturn);
      if (expectedReturn && isNaN(erd.getTime())) return goErr('expectedReturnDate must be a valid date');

      const condLabel = String(body.condition || 'Good');
      const assignment = await db.assetAssignment.create({
        data: {
          assetId: asset.id,
          employeeId: emp.id,
          assignedDate: assignedDate && !isNaN(ad.getTime()) ? ad : new Date(),
          expectedReturn: expectedReturn && !isNaN(erd.getTime()) ? erd : null,
          condition: condOfAsset(condLabel),
          issuedByName: String(body.issuedByName || who).trim() || who,
          notes: String(body.remarks || '').trim() || null,
          status: 'assigned',
        },
      });
      await db.$executeRawUnsafe(
        `UPDATE "Asset" SET "status" = 'assigned', "updatedAt" = NOW() WHERE "id" = $1`,
        asset.id,
      );

      if (body.notify !== false) {
        await notifyUser(
          emp.userId,
          `Asset issued: ${asset.name}`,
          `${asset.name} (${asset.assetTag}) has been issued to you by ${String(body.issuedByName || who)}. Please acknowledge receipt.`,
        );
      }
      await audit('ONBOARDING_ASSET_ALLOCATED', {
        employeeId: emp.employeeId, name: emp.name,
        assetTag: asset.assetTag, assetName: asset.name,
        condition: condLabel, notified: body.notify !== false,
      }, emp.id);
      return Response.json({ ok: true, assignmentId: assignment.id }, { headers: GO_CORS });
    }

    /* ── 4. ADD ASSET TO INVENTORY (Add Asset button) ─────────────────── */
    if (action === 'add-asset') {
      const assetTag = String(body.assetTag || '').trim().toUpperCase();
      const name = String(body.name || '').trim();
      const serialNumber = String(body.serialNumber || '').trim().toUpperCase();
      const category = String(body.category || 'Laptop').trim();
      const brand = String(body.brand || '').trim();
      const model = String(body.model || '').trim();
      const location = String(body.location || '').trim();
      const condLabel = String(body.condition || 'Good');
      const notes = String(body.notes || '').trim();
      if (!assetTag) return goErr('Asset ID is required');
      if (!name) return goErr('Asset name is required');
      if (!serialNumber) return goErr('Serial number is required');

      /* Optional procurement fields — captured so the inventory record is
         complete from day one (Add Asset internal field completeness). */
      const pd = new Date(String(body.purchaseDate || ''));
      const we = new Date(String(body.warrantyExpiry || ''));
      const purchaseDate = body.purchaseDate && !isNaN(pd.getTime()) ? pd : null;
      const warrantyExpiry = body.warrantyExpiry && !isNaN(we.getTime()) ? we : null;
      const costRaw = body.purchaseCost;
      const purchaseCost = costRaw !== undefined && costRaw !== null && costRaw !== '' && Number.isFinite(Number(costRaw)) && Number(costRaw) >= 0 ? Number(costRaw) : null;

      const dupTag = (await db.$queryRawUnsafe(
        `SELECT 1 FROM "Asset" WHERE UPPER("assetTag") = $1 LIMIT 1`, assetTag,
      ).catch(() => [])) as Array<{ 1: number }>;
      if (dupTag.length) return goErr('Asset ID already exists');
      const dupSerial = (await db.$queryRawUnsafe(
        `SELECT 1 FROM "Asset" WHERE UPPER("serialNumber") = $1 LIMIT 1`, serialNumber,
      ).catch(() => [])) as Array<{ 1: number }>;
      if (dupSerial.length) return goErr('Serial number already exists');

      const asset = await db.asset.create({
        data: {
          assetTag, name, serialNumber, category,
          brand: brand || null,
          model: model || null,
          location: location || null,
          purchaseDate,
          purchaseCost,
          warrantyExpiry,
          condition: condOfAsset(condLabel),
          status: 'available',
          notes: notes || `Added from Onboarding → Assets & IT inventory by ${who}`,
        },
      });
      await audit('ONBOARDING_ASSET_ADDED', {
        assetTag, name, category, serialNumber, brand, model, location,
        purchaseDate: iso(purchaseDate), purchaseCost, warrantyExpiry: iso(warrantyExpiry),
      }, null);
      return Response.json({ ok: true, assetId: asset.id }, { headers: GO_CORS });
    }

    /* ── 5. ACKNOWLEDGE ASSET (digital signature pad) ────────────────── */
    if (action === 'ack-asset') {
      const assignmentDbId = String(body.assignmentDbId || '');
      const signatureData = String(body.signatureData || '');
      const signedByName = String(body.signedByName || '').trim();
      if (!assignmentDbId) return goErr('assignmentDbId is required');
      if (!signatureData.startsWith('data:image/')) return goErr('A drawn signature is required to acknowledge');
      if (!signedByName) return goErr("The signing person's full name is required");

      const rows = (await db.$queryRawUnsafe(
        `SELECT aa."id", aa."employeeId", a."assetTag", a."name", e."employeeId" AS "code"
           FROM "AssetAssignment" aa
           JOIN "Asset" a ON a."id" = aa."assetId"
           JOIN "Employee" e ON e."id" = aa."employeeId"
          WHERE aa."id" = $1 AND aa."returnDate" IS NULL LIMIT 1`,
        assignmentDbId,
      ).catch(() => [])) as Array<{ id: string; employeeId: string; assetTag: string; name: string; code: string }>;
      const row = rows[0];
      if (!row) return goErr('Active asset assignment not found', 404);

      await db.$executeRawUnsafe(
        `UPDATE "AssetAssignment" SET "acknowledgedAt" = NOW(), "acknowledgedByName" = $2, "signatureData" = $3, "updatedAt" = NOW()
          WHERE "id" = $1`,
        row.id, signedByName, signatureData,
      );
      await audit('ONBOARDING_ASSET_ACKNOWLEDGED', {
        employeeId: row.code, assetTag: row.assetTag, assetName: row.name,
        signedBy: signedByName, signature: true,
      }, row.employeeId);
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    /* ── 6. RETURN / REVOKE ASSET ────────────────────────────────────── */
    if (action === 'return-asset') {
      const assignmentDbId = String(body.assignmentDbId || '');
      const condLabel = String(body.condition || 'Good');
      const remarks = String(body.remarks || '').trim();
      if (!assignmentDbId) return goErr('assignmentDbId is required');
      if (!['Excellent', 'Good', 'Damaged'].includes(condLabel)) {
        return goErr('condition must be Excellent | Good | Damaged');
      }

      const rows = (await db.$queryRawUnsafe(
        `SELECT aa."id", aa."employeeId", aa."assetId", a."assetTag", a."name", e."employeeId" AS "code"
           FROM "AssetAssignment" aa
           JOIN "Asset" a ON a."id" = aa."assetId"
           JOIN "Employee" e ON e."id" = aa."employeeId"
          WHERE aa."id" = $1 AND aa."returnDate" IS NULL LIMIT 1`,
        assignmentDbId,
      ).catch(() => [])) as Array<{ id: string; employeeId: string; assetId: string; assetTag: string; name: string; code: string }>;
      const row = rows[0];
      if (!row) return goErr('Active asset assignment not found', 404);

      await db.$executeRawUnsafe(
        `UPDATE "AssetAssignment" SET "returnDate" = NOW(), "status" = 'returned', "condition" = $2,
            "notes" = CASE WHEN $3 = '' THEN "notes" ELSE $3 END, "updatedAt" = NOW()
          WHERE "id" = $1`,
        row.id, condOfAsset(condLabel), remarks,
      );
      await db.$executeRawUnsafe(
        `UPDATE "Asset" SET "status" = $2, "condition" = $3, "updatedAt" = NOW() WHERE "id" = $1`,
        row.assetId, condLabel === 'Damaged' ? 'maintenance' : 'available', condOfAsset(condLabel),
      );
      await audit('ONBOARDING_ASSET_RETURNED', {
        employeeId: row.code, assetTag: row.assetTag, assetName: row.name,
        condition: condLabel, remarks,
      }, row.employeeId);
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    return goErr(`Unknown action: ${action || '(none)'}`);
  } catch (err) {
    console.error('[go-assets-it-actions POST]', err);
    return goErr('Action failed', 500);
  }
}
