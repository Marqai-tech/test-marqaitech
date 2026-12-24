/**
 * QR issue-for-request — the admin's post-approval QR generation (scenarios
 * 1 and 2, 2026-12-24).
 *
 *   POST /api/qr-pass/issue-for-request
 *     { requestId, validityMinutes?, visitors?: [{name, company, phone}] }
 *
 *  S1 Hourly permission: after the request is APPROVED and the tenant's
 *     punch-configuration has permissionPunchType = 'qr', the admin issues
 *     the QR for the employee right beside the request (validity optional
 *     at the request screen). Selfie is stamped onto the pass when the
 *     pre-configured permissionQrSelfieMandatory is on, so a shared QR
 *     still fails the colleague's face verification.
 *
 *  S2 Visitor gate pass: subtype 'visitor' requests carry a visitors[]
 *     payload — one INDIVIDUAL QR per visitor (validity optional each),
 *     selfie proof stamped from the tenant's visitorSelfieProof setting
 *     (entry selfie → compared at exit).
 *
 * The employee sees the QR beside their request (My Requests) and gets a
 * notification; extensions are handled by /api/qr-pass/extend.
 */
import { requireUser, isAdminRole, parseBody, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import QRCode from 'qrcode';
import {
  mintToken,
  hashToken,
  buildQrPayload,
  qrCodeOptions,
  type QrPurpose,
} from '@/lib/qr-pass';
import {
  mergeQrPolicy,
  permissionQrNeedsSelfie,
  visitorSelfieProofEnabled,
} from '@/lib/qr-pass-policy';

export { OPTIONS };

async function loadPolicy(db: any) {
  const rows = await db.setting.findMany({
    where: { companyId: null, category: 'attendance', key: { in: [
      'permissionPunchType', 'permissionQrSelfieMandatory', 'visitorSelfieProof', 'visitorQrDefaultMinutes',
    ] } },
    select: { key: true, value: true, dataType: true },
  }).catch(() => [] as { key: string; value: string; dataType: string }[]);
  return mergeQrPolicy(rows);
}

function ttlForPermission(payload: Record<string, unknown>, validityMinutes: number | undefined, fallbackSeconds: number): number {
  if (validityMinutes && validityMinutes > 0) return Math.min(validityMinutes, 12 * 60) * 60;
  // fall back to the approved permission window + 15 min grace
  const start = payload.startTime ? Date.parse(String(payload.startTime)) : NaN;
  const end = payload.endTime ? Date.parse(String(payload.endTime)) : NaN;
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    return Math.round((end - start) / 1000) + 15 * 60;
  }
  return fallbackSeconds;
}

export async function POST(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role)) return fail('Only HR/security admins can issue request QR passes', 403);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const requestId = String(body.requestId || '');
    if (!requestId) return fail('requestId is required');
    const validityMinutes = Number(body.validityMinutes) > 0 ? Math.round(Number(body.validityMinutes)) : undefined;

    const reqRow = await db.attendanceRequest.findUnique({
      where: { id: requestId },
      include: { employee: { select: { id: true, firstName: true, lastName: true, email: true, userId: true } } },
    });
    if (!reqRow) return fail('Request not found', 404);
    if (reqRow.status !== 'approved') {
      return fail(`QR passes can only be issued for APPROVED requests — this one is ${reqRow.status}`, 409);
    }

    const policy = await loadPolicy(db);
    const payload = (reqRow.payload || {}) as Record<string, unknown>;
    const employeeName = `${reqRow.employee.firstName} ${reqRow.employee.lastName}`.trim();

    /* ─── S1: hourly permission ─── */
    if (reqRow.requestType === 'HOURLY_PERMISSION') {
      if (policy.permissionPunchType !== 'qr') {
        return fail(
          `Hourly permissions are configured to validate via "${policy.permissionPunchType}" punch — ` +
          'switch Permission punch type to QR in Punch Configuration → QR Pass Policies to issue QR passes.',
          409,
        );
      }
      // one live pass per request — return the existing one for display
      const existing = await db.qrPass.findFirst({
        where: { requestId, purpose: 'short_permission', revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      });
      if (existing) {
        return ok({
          exists: true,
          pass: {
            id: existing.id, purpose: existing.purpose, selfieRequired: existing.selfieRequired,
            maxUses: existing.maxUses, usedCount: existing.usedCount,
            expiresAt: existing.expiresAt, visitorName: existing.visitorName,
          },
          message: 'A live QR pass already exists for this request — revoke it first to issue a fresh one.',
        });
      }

      const ttlSeconds = ttlForPermission(payload, validityMinutes, 4 * 3600);
      const raw = mintToken();
      const pass = await db.qrPass.create({
        data: {
          tokenHash: hashToken(raw),
          purpose: 'short_permission',
          subjectRef: reqRow.employee.id,
          requestId,
          issuedBy: user.userId || user.id || null,
          issuedTo: employeeName,
          branchId: (reqRow.employee as any).branchId || null,
          maxUses: 2, // OUT at the gate + IN on return
          usedCount: 0,
          expiresAt: new Date(Date.now() + ttlSeconds * 1000),
          selfieRequired: permissionQrNeedsSelfie(policy),
          notes: `Hourly permission QR — request ${reqRow.id}`,
        },
      });
      const svg = await QRCode.toString(buildQrPayload(raw), qrCodeOptions());
      await notify(db, reqRow.employee.userId, (user.tenantId as string) || null, 'QR pass issued',
        `Your hourly permission QR is ready — valid until ${new Date(pass.expiresAt).toLocaleString()}` +
        (pass.selfieRequired ? ' (selfie verification required at the gate)' : '') + '.',
        '/attendance/requests');
      return ok({
        purpose: 'short_permission', selfieRequired: pass.selfieRequired,
        ttlSeconds, maxUses: pass.maxUses, expiresAt: pass.expiresAt.toISOString(),
        token: raw, qrSvg: svg,
      });
    }

    /* ─── S2: visitor gate pass ─── */
    if (reqRow.requestType === 'GATE_PASS' && String(reqRow.subtype || '') === 'visitor') {
      const bodyVisitors = Array.isArray(body.visitors) ? body.visitors : null;
      const visitorList: { name: string; company: string | null; phone: string | null }[] =
        (bodyVisitors ?? (payload.visitors as typeof bodyVisitors) ?? []) || [];
      if (!Array.isArray(visitorList) || visitorList.length === 0) {
        return fail('This visitor gate pass has no visitors recorded — pass a visitors[] array', 422);
      }
      const selfieProof = visitorSelfieProofEnabled(policy);
      const defaultSeconds = policy.visitorQrDefaultMinutes * 60;
      const out: {
        visitorName: string; token: string; qrSvg: string; expiresAt: string;
        selfieRequired: boolean; maxUses: number;
      }[] = [];

      for (const v of visitorList) {
        const name = String((v as any)?.name || '').trim();
        if (!name) continue;
        const live = await db.qrPass.findFirst({
          where: { requestId, visitorName: name, revokedAt: null, expiresAt: { gt: new Date() } },
        });
        if (live) {
          // already issued for this visitor — keep the existing pass, no
          // duplicate (the admin can revoke it to re-issue).
          out.push({
            visitorName: name, token: '', qrSvg: '',
            expiresAt: live.expiresAt.toISOString(),
            selfieRequired: live.selfieRequired, maxUses: live.maxUses,
          });
          continue;
        }
        const ttlSeconds = validityMinutes ? Math.min(validityMinutes, 12 * 60) * 60 : defaultSeconds;
        const raw = mintToken();
        const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
        await db.qrPass.create({
          data: {
            tokenHash: hashToken(raw),
            purpose: 'visitor_pass',
            subjectRef: reqRow.employee.id,
            requestId,
            visitorName: name,
            issuedBy: user.userId || user.id || null,
            issuedTo: name,
            branchId: (reqRow.employee as any).branchId || null,
            maxUses: 2, // entry (selfie captured) + exit (selfie compared)
            usedCount: 0,
            expiresAt,
            selfieRequired: selfieProof,
            notes: `Visitor QR — ${(v as any)?.company || '—'}${(v as any)?.phone ? ` · ${(v as any).phone}` : ''}`,
          },
        });
        out.push({
          visitorName: name, token: raw,
          qrSvg: await QRCode.toString(buildQrPayload(raw), qrCodeOptions()),
          expiresAt: expiresAt.toISOString(), selfieRequired: selfieProof, maxUses: 2,
        });
      }
      if (reqRow.employee.userId) {
        await notify(db, reqRow.employee.userId, (user.tenantId as string) || null, 'Visitor QR passes issued',
          `${out.length} visitor QR pass(es) issued for your gate pass — the visitor QRs appear beside your request.` +
          (selfieProof ? ' Visitors will be asked for a selfie at entry and exit.' : ''),
          '/attendance/requests');
      }
      return ok({ purpose: 'visitor_pass', selfieRequired: selfieProof, passes: out });
    }

    return fail('QR passes are issued for HOURLY_PERMISSION and visitor GATE_PASS requests only', 422);
  } catch (e: unknown) {
    console.error('[qr-pass issue-for-request]', e);
    return fail(e instanceof Error ? e.message : 'Failed to issue QR pass for request', 500);
  }
}

async function notify(db: any, userId: string | null | undefined, tenantId: string | null, title: string, message: string, link: string) {
  if (!userId || !tenantId) return;
  await db.notification.create({
    data: { tenantId, userId, title, message, type: 'success', category: 'workflow', link },
  }).catch(() => null);
}
