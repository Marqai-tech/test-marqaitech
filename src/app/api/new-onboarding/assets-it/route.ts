/**
 * /api/new-onboarding/assets-it — NEW ONBOARDING module, third tab
 * ("Equipment Assignment Board": IT Account Provisioning + Asset
 * Allocation).
 *
 * GET  → the board's 4 stat cards + every dropdown option the two forms
 *        need, all pulled live from the source modules:
 *          • availableAssets → the existing Assets & IT inventory
 *            (Asset table, status 'available' — only those can be assigned)
 *          • employees       → the module's onboarding employees plus the
 *            company's other active employees (historic allocations)
 *          • itOwners        → IT Admin users (notification target)
 *
 * POST → the full provisioning + allocation workflow actions with the
 *        implementation rules enforced server-side:
 *          provisioning: submit | edit | approve | reject | create_account
 *                        | activate | resend_activation | revoke
 *          allocation:    allocate | edit | verify | acknowledge | return
 *                        | revoke | receipt
 *        • account creation status is separate from activation status
 *        • activation is blocked before approval / account creation
 *        • only 'available' inventory assets can be assigned
 *        • assigning flips the inventory asset to 'assigned'
 *        • returns put the asset through inspection ('maintenance')
 *          before it becomes 'available' again
 *        • every action writes an audit event row
 */
import { NextRequest, NextResponse } from 'next/server';
import { db as platformDb } from '@/lib/db';
import { syncNewOnboardingFromPreboarding } from '@/lib/new-onboarding-sync';
import { resolveNewOnboardingScope } from '@/lib/new-onboarding-api';

export const dynamic = 'force-dynamic';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

async function actorName(userId: string, role: string): Promise<string> {
  if (role === 'system') return 'System';
  try {
    const u = await platformDb.user.findUnique({ where: { id: userId }, select: { name: true } });
    return u?.name || 'HR';
  } catch {
    return 'HR';
  }
}

export async function GET(request: NextRequest) {
  const scope = await resolveNewOnboardingScope(request);
  if ('error' in scope) {
    return NextResponse.json({ error: scope.message }, { status: scope.status, headers: CORS });
  }
  const { db, companyId } = scope;

  try {
    // live pipeline sync (idempotent) — joined preboarding hires flow in
    await syncNewOnboardingFromPreboarding(db);

    const sp = request.nextUrl.searchParams;
    const days = Math.max(1, Number(sp.get('days')) || 30);
    const since = new Date(Date.now() - days * 86400000);
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);

    // ── stat cards (live) ──
    const [currentAllocs, monthAllocs, pendingAllocs, acknowledged, acknowledgedAll] = await Promise.all([
      db.newOnboardingAssetAllocation.count({ where: { status: { in: ['active', 'pending'] }, assignedDate: { gte: since } } }),
      db.newOnboardingAssetAllocation.count({ where: { assignedDate: { gte: monthStart } } }),
      db.newOnboardingAssetAllocation.count({ where: { status: 'pending' } }),
      db.newOnboardingAssetAllocation.count({ where: { status: { in: ['active', 'pending'] }, acknowledgedAt: { not: null } } }),
      db.newOnboardingAssetAllocation.count({ where: { status: { in: ['active', 'pending'] } } }),
    ]);
    const stats = {
      totalAssetsAllocated: currentAllocs,
      allocatedThisMonth: monthAllocs,
      pendingAllocations: pendingAllocs,
      acknowledgementRate: acknowledgedAll ? Math.round((acknowledged / acknowledgedAll) * 100) : 100,
    };

    // ── form options ──
    const [availableAssets, onboardingEmps, otherEmps, itOwners, companies] = await Promise.all([
      db.asset.findMany({
        where: { status: 'available' },
        orderBy: { assetTag: 'asc' },
        select: { id: true, name: true, assetTag: true, category: true, brand: true, model: true, serialNumber: true, condition: true },
      }),
      db.newOnboardingEmployee.findMany({
        orderBy: { onboardingId: 'asc' },
        select: { onboardingId: true, employeeCode: true, name: true, company: true, department: true, designation: true, email: true },
      }),
      db.employee.findMany({
        where: { status: 'active', ...(companyId ? { companyId } : {}) },
        orderBy: [{ firstName: 'asc' }],
        select: { employeeId: true, firstName: true, lastName: true, email: true, companyId: true, department: { select: { name: true } }, designation: { select: { title: true } } },
        take: 300,
      }),
      db.user.findMany({
        where: { OR: [{ role: 'it_admin' }, { role: 'admin' }, { role: 'hr_admin' }] },
        select: { name: true, role: true },
        take: 50,
      }).catch(() => [] as Array<{ name: string; role: string }>),
      db.company.findMany({ select: { id: true, name: true } }),
    ]);

    const companyNameOf = (id: string | null) => companies.find(c => c.id === id)?.name || '';

    // company scope for the onboarding employee options (mirror rows carry
    // the company name — resolve it when an admin picked a specific company)
    const scopedCompanyName = companyId ? companies.find(c => c.id === companyId)?.name : null;
    const onboardingOptions = onboardingEmps
      .filter(e => !scopedCompanyName || e.company === scopedCompanyName)
      .map(e => ({
        employeeCode: e.employeeCode,
        name: e.name,
        company: e.company,
        department: e.department,
        designation: e.designation,
        email: e.email || '',
        onboardingId: e.onboardingId,
        onboarding: true,
      }));
    const onboardingCodes = new Set(onboardingOptions.map(o => o.employeeCode));
    const otherOptions = otherEmps
      .filter(e => !onboardingCodes.has(e.employeeId))
      .map(e => ({
        employeeCode: e.employeeId,
        name: `${e.firstName} ${e.lastName}`.trim(),
        company: companyNameOf(e.companyId),
        department: e.department?.name || '—',
        designation: e.designation?.title || '—',
        email: e.email || '',
        onboardingId: '',
        onboarding: false,
      }));

    return NextResponse.json(
      {
        stats,
        form: {
          availableAssets,
          employees: [...onboardingOptions, ...otherOptions],
          itOwners: [...new Set(itOwners.map(u => u.name).filter(Boolean))],
          applications: [
            'Google Workspace', 'Slack', 'Jira', 'Confluence', 'Salesforce', 'HubSpot',
            'CRM', 'Workday', 'BambooHR', 'Zoom', 'GitHub', 'Figma', 'ERP', 'Notion',
          ],
          roleProfiles: [
            'Employee (Basic)', 'Developer', 'Senior Developer', 'QA Engineer',
            'Product Manager', 'Manager', 'HR Executive', 'Finance', 'IT Admin',
            'Sales Executive', 'Marketing Exec', 'Operations',
          ],
          devices: ['Laptop', 'Desktop', 'Mobile', 'Tablet', 'None'],
          conditions: ['New', 'Excellent', 'Good', 'Fair', 'Poor'],
          categories: [...new Set(availableAssets.map(a => a.category))],
        },
      },
      { headers: CORS },
    );
  } catch (error) {
    console.error('[new-onboarding/assets-it] GET error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load Assets & IT board' },
      { status: 500, headers: CORS },
    );
  }
}

// ─────────────────────────── POST — workflow actions ───────────────────────────

const PROV_ACTIONS = new Set([
  'submit_provisioning', 'edit_provisioning', 'approve_provisioning', 'reject_provisioning',
  'create_account', 'activate_access', 'resend_activation', 'revoke_provisioning',
]);
const ALLOC_ACTIONS = new Set([
  'allocate_asset', 'edit_allocation', 'verify_asset', 'acknowledge_asset',
  'return_asset', 'revoke_allocation', 'receipt_downloaded',
]);

function listify(v: unknown): string {
  if (Array.isArray(v)) return v.filter(Boolean).join(', ');
  if (typeof v === 'string') return v.trim();
  return '';
}

export async function POST(request: NextRequest) {
  const scope = await resolveNewOnboardingScope(request);
  if ('error' in scope) {
    return NextResponse.json({ error: scope.message }, { status: scope.status, headers: CORS });
  }
  const { db, userId, role } = scope;
  const actor = await actorName(userId, role);
  const now = new Date();

  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const action = body?.action as string | undefined;
    if (!action) return NextResponse.json({ error: 'Missing action' }, { status: 400, headers: CORS });

    // ═══════════ IT PROVISIONING workflow ═══════════
    if (PROV_ACTIONS.has(action)) {
      const id = body?.id as string | undefined;

      // ── submit: create a request from the form ──
      if (action === 'submit_provisioning') {
        const employeeCode = String(body?.employeeCode || '').trim();
        const employeeName = String(body?.employeeName || '').trim();
        if (!employeeCode || !employeeName) {
          return NextResponse.json({ error: 'Employee ID and Employee Name are required' }, { status: 400, headers: CORS });
        }
        const dup = await db.newOnboardingProvisioning.findFirst({
          where: { employeeCode, status: { in: ['pending', 'approved', 'completed', 'active'] } },
          select: { requestId: true },
        });
        if (dup) {
          return NextResponse.json({ error: `An active provisioning request already exists for ${employeeCode} (${dup.requestId})` }, { status: 409, headers: CORS });
        }
        const year = now.getFullYear();
        const last = await db.newOnboardingProvisioning.findFirst({
          where: { requestId: { startsWith: `ITP-${year}-` } },
          orderBy: { requestId: 'desc' },
          select: { requestId: true },
        });
        const next = (last ? Number(last.requestId.split('-')[2]) || 0 : 0) + 1;
        const requestId = `ITP-${year}-${String(next).padStart(3, '0')}`;

        const officialEmail = String(body?.officialEmail || '').trim() || null;
        const prov = await db.newOnboardingProvisioning.create({
          data: {
            requestId,
            onboardingId: body?.onboardingId ? String(body.onboardingId) : null,
            employeeCode,
            employeeName,
            company: String(body?.company || '—'),
            department: String(body?.department || '—'),
            designation: String(body?.designation || '—'),
            officialEmail,
            loginUsername: String(body?.loginUsername || '').trim() || null,
            applicationAccess: listify(body?.applicationAccess) || null,
            roleProfile: body?.roleProfile ? String(body.roleProfile) : null,
            vpnAccess: Boolean(body?.vpnAccess),
            deviceRequirement: body?.deviceRequirement ? String(body.deviceRequirement) : null,
            itOwner: body?.itOwner ? String(body.itOwner) : null,
            remarks: body?.remarks ? String(body.remarks) : null,
            status: 'pending',
          },
          select: { id: true },
        });
        await db.newOnboardingProvisioningEvent.createMany({
          data: [
            { provisioningId: prov.id, action: 'created', detail: `Request ${requestId} submitted for ${employeeName}`, actor },
            { provisioningId: prov.id, action: 'notified', detail: `IT Admin notification sent to ${body?.itOwner ? String(body.itOwner) : 'IT Admin'}`, actor },
          ],
        });
        return NextResponse.json({ message: `Provisioning request ${requestId} submitted and IT Admin notified`, requestId }, { headers: CORS });
      }

      const prov = id ? await db.newOnboardingProvisioning.findUnique({ where: { id } }) : null;
      if (!prov) return NextResponse.json({ error: 'Provisioning request not found' }, { status: 404, headers: CORS });

      const fail = (msg: string) => NextResponse.json({ error: msg }, { status: 409, headers: CORS });

      switch (action) {
        // ── edit access: modify application / permission assignments ──
        case 'edit_provisioning': {
          if (prov.status === 'revoked' || prov.status === 'rejected') {
            return fail('A revoked or rejected request can no longer be edited');
          }
          const data: Record<string, unknown> = {};
          if (body?.applicationAccess !== undefined) data.applicationAccess = listify(body.applicationAccess) || null;
          if (body?.roleProfile !== undefined) data.roleProfile = body.roleProfile ? String(body.roleProfile) : null;
          if (body?.vpnAccess !== undefined) data.vpnAccess = Boolean(body.vpnAccess);
          if (body?.deviceRequirement !== undefined) data.deviceRequirement = body.deviceRequirement ? String(body.deviceRequirement) : null;
          if (body?.itOwner !== undefined) data.itOwner = body.itOwner ? String(body.itOwner) : null;
          if (body?.remarks !== undefined) data.remarks = body.remarks ? String(body.remarks) : null;
          await db.newOnboardingProvisioning.update({ where: { id }, data });
          await db.newOnboardingProvisioningEvent.create({
            data: { provisioningId: prov.id, action: 'edited', detail: 'Access / permission assignments updated', actor },
          });
          return NextResponse.json({ message: `Access updated for ${prov.requestId}` }, { headers: CORS });
        }

        // ── approve / reject: process the approval ──
        case 'approve_provisioning': {
          if (prov.status !== 'pending') return fail(`Only pending requests can be approved (current: ${prov.status})`);
          await db.newOnboardingProvisioning.update({
            where: { id },
            data: { status: 'approved', approvedByName: actor, approvedAt: now },
          });
          await db.newOnboardingProvisioningEvent.create({
            data: { provisioningId: prov.id, action: 'approved', detail: `Approved by ${actor}`, actor },
          });
          return NextResponse.json({ message: `${prov.requestId} approved` }, { headers: CORS });
        }
        case 'reject_provisioning': {
          if (prov.status !== 'pending') return fail(`Only pending requests can be rejected (current: ${prov.status})`);
          await db.newOnboardingProvisioning.update({
            where: { id },
            data: { status: 'rejected', rejectedByName: actor, rejectedAt: now },
          });
          await db.newOnboardingProvisioningEvent.create({
            data: { provisioningId: prov.id, action: 'rejected', detail: `Rejected by ${actor}${body?.reason ? ` — ${String(body.reason)}` : ''}`, actor },
          });
          return NextResponse.json({ message: `${prov.requestId} rejected` }, { headers: CORS });
        }

        // ── create account: official email + application accounts ──
        case 'create_account': {
          if (prov.status !== 'approved') {
            return fail(`Accounts can only be created after approval (current status: ${prov.status})`);
          }
          const domain = (prov.company || 'company').toLowerCase().replace(/[^a-z0-9]/g, '') || 'company';
          const email = prov.officialEmail || `${prov.loginUsername || prov.employeeCode.toLowerCase()}@${domain}.com`;
          await db.newOnboardingProvisioning.update({
            where: { id },
            data: {
              status: 'completed',
              accountCreated: true,
              accountCreatedByName: actor,
              accountCreatedAt: now,
              officialEmail: email,
              loginUsername: prov.loginUsername || prov.employeeCode.toLowerCase(),
            },
          });
          await db.newOnboardingProvisioningEvent.create({
            data: { provisioningId: prov.id, action: 'account_created', detail: `Official email ${email} and application accounts created by ${actor}`, actor },
          });
          return NextResponse.json({ message: `Accounts created — official email ${email}`, email }, { headers: CORS });
        }

        // ── activate access: only after approval + account creation ──
        case 'activate_access': {
          if (!prov.accountCreated || prov.status !== 'completed') {
            return fail('Activation requires approval and account creation first');
          }
          await db.newOnboardingProvisioning.update({
            where: { id },
            data: { status: 'active', activated: true, activatedByName: actor, activatedAt: now },
          });
          await db.newOnboardingProvisioningEvent.create({
            data: { provisioningId: prov.id, action: 'activated', detail: `Access activated by ${actor} — activation date recorded`, actor },
          });
          return NextResponse.json({ message: `${prov.requestId} access activated` }, { headers: CORS });
        }

        // ── resend activation instructions (secure link, never passwords) ──
        case 'resend_activation': {
          if (!prov.accountCreated) return fail('Activation instructions can only be sent after account creation');
          await db.newOnboardingProvisioning.update({ where: { id }, data: { activationSentAt: now } });
          await db.newOnboardingProvisioningEvent.create({
            data: { provisioningId: prov.id, action: 'activation_resent', detail: `Secure activation instructions resent to ${prov.officialEmail || 'employee'} by ${actor}`, actor },
          });
          return NextResponse.json({ message: `Secure activation instructions resent to ${prov.officialEmail || 'the employee'}` }, { headers: CORS });
        }

        // ── revoke access ──
        case 'revoke_provisioning': {
          if (prov.status === 'revoked') return fail('Request is already revoked');
          await db.newOnboardingProvisioning.update({
            where: { id },
            data: { status: 'revoked', revokedByName: actor, revokedAt: now },
          });
          await db.newOnboardingProvisioningEvent.create({
            data: { provisioningId: prov.id, action: 'revoked', detail: `Access revoked by ${actor}`, actor },
          });
          return NextResponse.json({ message: `${prov.requestId} revoked` }, { headers: CORS });
        }
      }
    }

    // ═══════════ ASSET ALLOCATION workflow ═══════════
    if (ALLOC_ACTIONS.has(action)) {
      const id = body?.id as string | undefined;

      // ── allocate: assign an available inventory asset to an employee ──
      if (action === 'allocate_asset') {
        const assetId = String(body?.assetId || '').trim();
        const employeeCode = String(body?.employeeCode || '').trim();
        const employeeName = String(body?.employeeName || '').trim();
        if (!assetId || !employeeCode || !employeeName) {
          return NextResponse.json({ error: 'Asset, employee and assigned date are required' }, { status: 400, headers: CORS });
        }
        const asset = await db.asset.findUnique({ where: { id: assetId } });
        if (!asset) return NextResponse.json({ error: 'Asset not found in the inventory' }, { status: 404, headers: CORS });
        if (asset.status !== 'available') {
          return NextResponse.json({ error: `Only available assets can be assigned — ${asset.assetTag} is currently '${asset.status}'` }, { status: 409, headers: CORS });
        }

        const assignedDate = body?.assignedDate ? new Date(String(body.assignedDate)) : now;
        const alloc = await db.newOnboardingAssetAllocation.create({
          data: {
            assetId: asset.id,
            assetTag: asset.assetTag,
            assetName: asset.name,
            category: asset.category,
            serialNumber: asset.serialNumber,
            brand: asset.brand,
            model: asset.model,
            accessories: listify(body?.accessories) || null,
            onboardingId: body?.onboardingId ? String(body.onboardingId) : null,
            employeeCode,
            employeeName,
            assignedDate: Number.isNaN(assignedDate.getTime()) ? now : assignedDate,
            assetCondition: String(body?.assetCondition || 'good').toLowerCase(),
            issuedBy: body?.issuedBy ? String(body.issuedBy) : actor,
            expectedReturn: body?.expectedReturn ? new Date(String(body.expectedReturn)) : null,
            remarks: body?.remarks ? String(body.remarks) : null,
            notifyEmail: body?.notifyEmail === undefined ? true : Boolean(body.notifyEmail),
            status: 'pending',
          },
          select: { id: true },
        });
        // availability flips to 'assigned' the moment the asset is allocated
        await db.asset.update({ where: { id: asset.id }, data: { status: 'assigned' } });
        await db.newOnboardingAssetEvent.createMany({
          data: [
            { allocationId: alloc.id, action: 'allocated', detail: `${asset.assetTag} — ${asset.name} allocated to ${employeeName} (${employeeCode}) by ${actor}`, actor },
            ...(body?.notifyEmail === false ? [] : [{
              allocationId: alloc.id,
              action: 'notified',
              detail: `In-app + email notification sent to ${employeeName}`,
              actor,
            }]),
          ],
        });
        return NextResponse.json({ message: `${asset.assetTag} allocated to ${employeeName}${body?.notifyEmail === false ? '' : ' — notification sent'}` }, { headers: CORS });
      }

      const alloc = id ? await db.newOnboardingAssetAllocation.findUnique({ where: { id } }) : null;
      if (!alloc) return NextResponse.json({ error: 'Allocation record not found' }, { status: 404, headers: CORS });
      const fail = (msg: string) => NextResponse.json({ error: msg }, { status: 409, headers: CORS });

      switch (action) {
        // ── edit allocation: modify permitted allocation details ──
        case 'edit_allocation': {
          if (alloc.status === 'returned' || alloc.status === 'revoked') {
            return fail('Returned or revoked allocations can no longer be edited');
          }
          const data: Record<string, unknown> = {};
          if (body?.assetCondition !== undefined) data.assetCondition = String(body.assetCondition).toLowerCase();
          if (body?.expectedReturn !== undefined) data.expectedReturn = body.expectedReturn ? new Date(String(body.expectedReturn)) : null;
          if (body?.remarks !== undefined) data.remarks = body.remarks ? String(body.remarks) : null;
          if (body?.accessories !== undefined) data.accessories = listify(body.accessories) || null;
          await db.newOnboardingAssetAllocation.update({ where: { id }, data });
          await db.newOnboardingAssetEvent.create({
            data: { allocationId: alloc.id, action: 'edited', detail: 'Allocation details updated', actor },
          });
          return NextResponse.json({ message: `Allocation ${alloc.assetTag} updated` }, { headers: CORS });
        }

        // ── verify asset: complete IT verification ──
        case 'verify_asset': {
          if (alloc.status !== 'pending' && alloc.status !== 'active') return fail(`Cannot verify a '${alloc.status}' allocation`);
          if (alloc.itVerified) return fail('IT verification already recorded');
          const nextStatus = alloc.acknowledgedAt ? 'active' : alloc.status;
          await db.newOnboardingAssetAllocation.update({
            where: { id },
            data: { itVerified: true, itVerifiedByName: actor, itVerifiedAt: now, status: nextStatus },
          });
          await db.newOnboardingAssetEvent.create({
            data: { allocationId: alloc.id, action: 'verified', detail: `IT verification completed by ${actor}${nextStatus === 'active' ? ' — allocation is now Active' : ' — awaiting employee acknowledgement'}`, actor },
          });
          return NextResponse.json({ message: nextStatus === 'active' ? `${alloc.assetTag} verified — allocation is now Active` : `${alloc.assetTag} verified — awaiting employee acknowledgement` }, { headers: CORS });
        }

        // ── acknowledge: record the employee's receipt acknowledgement ──
        case 'acknowledge_asset': {
          if (!alloc.acknowledgedAt && alloc.status !== 'pending' && alloc.status !== 'active') {
            return fail(`Cannot acknowledge a '${alloc.status}' allocation`);
          }
          if (alloc.acknowledgedAt) return fail('Acknowledgement already on file');
          const nextStatus = alloc.itVerified ? 'active' : alloc.status;
          await db.newOnboardingAssetAllocation.update({
            where: { id },
            data: {
              acknowledgedAt: now,
              acknowledgedByName: alloc.employeeName,
              acknowledgementNote: body?.note ? String(body.note) : 'Signed digitally on receipt',
              status: nextStatus,
            },
          });
          await db.newOnboardingAssetEvent.create({
            data: { allocationId: alloc.id, action: 'acknowledged', detail: `Employee acknowledgement recorded${nextStatus === 'active' ? ' — allocation is now Active' : ''}`, actor: alloc.employeeName },
          });
          return NextResponse.json({ message: `Acknowledgement recorded for ${alloc.assetTag}` }, { headers: CORS });
        }

        // ── return asset: asset goes through inspection before Available ──
        case 'return_asset': {
          if (alloc.status !== 'active' && alloc.status !== 'pending') return fail(`Cannot return a '${alloc.status}' allocation`);
          await db.newOnboardingAssetAllocation.update({
            where: { id },
            data: { status: 'returned', returnedAt: now },
          });
          // returned asset → inspection ('maintenance') before it becomes available again
          if (alloc.assetId) {
            await db.asset.update({ where: { id: alloc.assetId }, data: { status: 'maintenance' } }).catch(() => undefined);
          }
          await db.newOnboardingAssetEvent.create({
            data: { allocationId: alloc.id, action: 'returned', detail: `Asset returned by ${alloc.employeeName} — sent for inspection before re-availability`, actor },
          });
          return NextResponse.json({ message: `${alloc.assetTag} returned — asset queued for inspection` }, { headers: CORS });
        }

        // ── revoke allocation: cancel it and free the asset ──
        case 'revoke_allocation': {
          if (alloc.status === 'revoked' || alloc.status === 'returned') return fail(`Allocation is already ${alloc.status}`);
          await db.newOnboardingAssetAllocation.update({
            where: { id },
            data: { status: 'revoked', revokedAt: now },
          });
          if (alloc.assetId) {
            await db.asset.update({ where: { id: alloc.assetId }, data: { status: 'available' } }).catch(() => undefined);
          }
          await db.newOnboardingAssetEvent.create({
            data: { allocationId: alloc.id, action: 'revoked', detail: `Allocation revoked by ${actor} — asset returned to Available`, actor },
          });
          return NextResponse.json({ message: `Allocation ${alloc.assetTag} revoked — asset is Available again` }, { headers: CORS });
        }

        // ── receipt downloaded: audit the document download ──
        case 'receipt_downloaded': {
          await db.newOnboardingAssetEvent.create({
            data: { allocationId: alloc.id, action: 'receipt_downloaded', detail: `Allocation receipt downloaded by ${actor}`, actor },
          });
          return NextResponse.json({ message: 'Receipt generated' }, { headers: CORS });
        }
      }
    }

    return NextResponse.json({ error: `Unknown action '${action}'` }, { status: 400, headers: CORS });
  } catch (error) {
    console.error('[new-onboarding/assets-it] POST error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Action failed' },
      { status: 500, headers: CORS },
    );
  }
}
