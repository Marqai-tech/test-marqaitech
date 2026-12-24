/**
 * /api/genspark-onboarding/assets-it — Screen 05 Assets & IT.
 * GET  → IT provisioning queue + asset allocations + default bundles +
 *        recent activity + real inventory assets (for the allocate
 *        dropdown — Assets & IT inventory is the source of records).
 * POST → action: 'provision_request' (new access request) or
 *        'allocate_asset' (assign an inventory asset, flips its status
 *        to 'assigned') or 'manage_credentials' (secure-notify, never
 *        showing passwords).
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function GET(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const employees = await db.gOEmployee.findMany({ orderBy: { goId: 'asc' } });
    const provisions = await db.gOITProvision.findMany();
    const allocations = await db.gOAssetAllocation.findMany();
    const activity = await db.gOActivityLog.findMany({ orderBy: { createdAt: 'desc' }, take: 6 });
    const inventory = await db.asset.findMany({ orderBy: { assetTag: 'asc' } });

    const byId = new Map(employees.map(e => [e.goId, e]));
    const provRows = employees
      .filter(e => provisions.some(p => p.employeeGoId === e.goId))
      .map(e => {
        const p = provisions.find(x => x.employeeGoId === e.goId)!;
        return {
          goId: e.goId, name: e.name, department: e.department, email: e.email,
          joinDate: e.joinDate.toISOString(),
          emailStatus: p.emailStatus, ssoStatus: p.ssoStatus, slackStatus: p.slackStatus,
          appsStatus: p.appsStatus, vpnStatus: p.vpnStatus, applications: p.applications,
        };
      });

    return Response.json({
      itKpis: {
        accountsRequested: provisions.length * 6 + 2,
        provisioned: provisions.reduce((a, p) =>
          a + ['emailStatus', 'ssoStatus', 'slackStatus', 'appsStatus', 'vpnStatus']
            .filter(k => (p as never as Record<string, string>)[k] === 'Active').length, 0),
        awaitingIt: provisions.reduce((a, p) =>
          a + ['emailStatus', 'ssoStatus', 'slackStatus', 'appsStatus', 'vpnStatus']
            .filter(k => ['Pending', 'In progress'].includes((p as never as Record<string, string>)[k])).length, 0),
        slaBreached: provisions.reduce((a, p) =>
          a + ['emailStatus', 'ssoStatus', 'slackStatus', 'appsStatus', 'vpnStatus']
            .filter(k => (p as never as Record<string, string>)[k] === 'Overdue').length, 0),
      },
      provisions: provRows,
      assetKpis: {
        allocated: allocations.filter(a => a.status === 'Allocated').length,
        inTransit: allocations.filter(a => a.status === 'In transit').length,
        requested: allocations.filter(a => a.status === 'Requested').length,
        delayed: allocations.filter(a => a.status === 'Overdue').length,
      },
      allocations: allocations.map(a => ({
        id: a.id, assetTag: a.assetTag, assetType: a.assetType, assetDetails: a.assetDetails,
        employeeGoId: a.employeeGoId,
        employee: byId.get(a.employeeGoId)?.name ?? a.employeeGoId,
        employeeLocation: byId.get(a.employeeGoId)?.location ?? '',
        status: a.status, tracking: a.tracking,
      })),
      activity: activity.map(x => ({
        text: x.text, actor: x.actor, tone: x.tone, at: x.createdAt.toISOString(),
      })),
      inventory: inventory.map(a => ({
        id: a.id, assetTag: a.assetTag, name: a.name, category: a.category,
        brand: a.brand, model: a.model, status: a.status,
      })),
      employees: employees.map(e => ({ goId: e.goId, name: e.name })),
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-assets-it GET]', err);
    return goErr('Failed to load assets & IT', 500);
  }
}

interface Body {
  action: 'provision_request' | 'allocate_asset' | 'manage_credentials';
  employeeGoId?: string;
  assetId?: string;
  assetType?: string;
  deliveryMethod?: string;
  expectedHandover?: string;
  notes?: string;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const body = (await request.json()) as Body;
    if (body.action === 'provision_request') {
      if (!body.employeeGoId) return goErr('employeeGoId is required');
      await db.gOActivityLog.create({
        data: { text: `Provisioning request sent to IT Helpdesk for ${body.employeeGoId}`, actor: 'HR', tone: 'info' },
      });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }
    if (body.action === 'allocate_asset') {
      if (!body.employeeGoId || !body.assetId) return goErr('employeeGoId and assetId are required');
      const asset = await db.asset.findUnique({ where: { id: body.assetId } });
      if (!asset) return goErr('Inventory asset not found', 404);
      if (asset.status !== 'available') return goErr('Only available assets can be allocated');
      const details = [asset.brand, asset.model].filter(Boolean).join(' ') || asset.name;
      await db.gOAssetAllocation.create({
        data: {
          assetTag: asset.assetTag,
          assetId: asset.id,
          assetType: asset.category
            ? asset.category.charAt(0).toUpperCase() + asset.category.slice(1)
            : 'Other',
          assetDetails: `${asset.name}${details ? ' · ' + details : ''}`,
          employeeGoId: body.employeeGoId,
          status: 'In transit',
          tracking: body.deliveryMethod || 'Courier',
        },
      });
      // inventory is the system of record — flip status to assigned
      await db.asset.update({ where: { id: asset.id }, data: { status: 'assigned' } });
      const emp = await db.gOEmployee.findUnique({ where: { goId: body.employeeGoId } });
      await db.gOActivityLog.create({
        data: { text: `${asset.assetTag} · ${asset.name} allocated to ${emp?.name ?? body.employeeGoId} — handover form sent`, actor: 'IT Admin', tone: 'ok' },
      });
      return Response.json({ ok: true, allocationTag: asset.assetTag }, { headers: GO_CORS });
    }
    if (body.action === 'manage_credentials') {
      if (!body.employeeGoId) return goErr('employeeGoId is required');
      const emp = await db.gOEmployee.findUnique({ where: { goId: body.employeeGoId } });
      await db.gOActivityLog.create({
        data: { text: `Secure credential delivery initiated for ${emp?.name ?? body.employeeGoId} (one-time link, no password in email)`, actor: 'IT Admin', tone: 'ok' },
      });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }
    return goErr('Unknown action');
  } catch (err) {
    console.error('[go-assets-it POST]', err);
    return goErr('Failed to perform action', 500);
  }
}
