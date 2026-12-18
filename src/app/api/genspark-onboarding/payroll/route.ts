/**
 * /api/genspark-onboarding/payroll — Screen 06 Payroll setup.
 * GET  → new-joiner payroll rows (salary, bank, statutory) + pay-run tag.
 * POST → submit for approval (status → 'In progress' with Finance
 *        approval trail) / save draft updates.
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
    const setups = await db.gOPayrollSetup.findMany({ orderBy: { employeeGoId: 'asc' } });
    const employees = await db.gOEmployee.findMany({ orderBy: { goId: 'asc' } });
    const byId = new Map(employees.map(e => [e.goId, e]));
    const rows = setups.map(s => ({
      employeeGoId: s.employeeGoId,
      name: byId.get(s.employeeGoId)?.name ?? s.employeeGoId,
      location: byId.get(s.employeeGoId)?.location ?? '',
      joinDate: byId.get(s.employeeGoId)?.joinDate.toISOString() ?? new Date().toISOString(),
      status: s.status,
      payGroup: s.payGroup, currency: s.currency, annualCtc: s.annualCtc,
      payFrequency: s.payFrequency,
      effectiveFrom: s.effectiveFrom?.toISOString() ?? null,
      firstPayRun: s.firstPayRun, costCentre: s.costCentre, paymentMode: s.paymentMode,
      components: (s.componentsJson as Array<{ component: string; type: string; amount: string }>) ?? [],
      bank: (s.bankJson as { holder: string; account: string; ifsc: string; bank: string }) ?? null,
      statutory: (s.statutoryJson as Array<{ item: string; value: string; status: string }>) ?? [],
    }));
    return Response.json({
      rows,
      nextPayRun: 'Next pay run · 31 Dec 2026 · cut-off 24 Dec',
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-payroll GET]', err);
    return goErr('Failed to load payroll setups', 500);
  }
}

interface Body {
  employeeGoId: string;
  action: 'submit' | 'save';
  payGroup?: string; currency?: string; annualCtc?: string; payFrequency?: string;
  costCentre?: string; paymentMode?: string;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  try {
    const body = (await request.json()) as Body;
    if (!body.employeeGoId) return goErr('employeeGoId is required');
    const data: Record<string, string> = {};
    for (const k of ['payGroup', 'currency', 'annualCtc', 'payFrequency', 'costCentre', 'paymentMode'] as const) {
      if (body[k]) data[k] = body[k];
    }
    if (body.action === 'submit') data.status = 'In progress';
    await scope.db.gOPayrollSetup.update({
      where: { employeeGoId: body.employeeGoId },
      data,
    });
    if (body.action === 'submit') {
      await scope.db.gOEmployee.update({
        where: { goId: body.employeeGoId },
        data: { stagePayroll: 'progress' },
      });
      const emp = await scope.db.gOEmployee.findUnique({ where: { goId: body.employeeGoId } });
      await scope.db.gOActivityLog.create({
        data: { text: `Payroll profile for ${emp?.name ?? body.employeeGoId} submitted for Finance approval`, actor: 'HR', tone: 'ok' },
      });
    }
    return Response.json({ ok: true }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-payroll POST]', err);
    return goErr('Failed to update payroll', 500);
  }
}
