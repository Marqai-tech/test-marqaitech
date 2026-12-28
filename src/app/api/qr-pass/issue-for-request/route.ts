/**
 * QR issue-for-request — the admin's post-approval QR generation (scenarios
 * 1 and 2, 2026-12-24). Works across ALL THREE request surfaces the users
 * actually work in:
 *
 *   POST /api/qr-pass/issue-for-request
 *     { permissionId, validityMinutes? }   HourlyPermission row (the
 *                                          /attendance/permission screen)
 *     { gatepassId, validityMinutes?, visitors? }   visitor/contractor
 *                                          Gatepass row (the
 *                                          /attendance/gatepass screen)
 *     { requestId, validityMinutes? }      AttendanceRequest row (the
 *                                          /attendance/requests screen)
 *
 *  S1 Hourly permission: requires the tenant's permissionPunchType = 'qr'
 *     (Punch Configuration → QR Pass Policies); selfie is stamped onto the
 *     pass when permissionQrSelfieMandatory is on, so a colleague who
 *     receives the shared QR still fails face verification.
 *
 *  S2 Visitor gate pass: ONE INDIVIDUAL QR per visitor (validity optional
 *     at issue); selfie proof stamped from the tenant's visitorSelfieProof
 *     setting (entry selfie → compared at exit).
 *
 * The employee sees the QR beside their request on the same screen and
 * gets a notification; extensions flow through /api/qr-pass/extend.
 */
import { requireUser, isAdminRole, parseBody, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import QRCode from 'qrcode';
import {
  mintToken,
  hashToken,
  buildQrPayload,
  qrCodeOptions,
  mintUniqueManualCode,
} from '@/lib/qr-pass';
import {
  mergeQrPolicy,
  permissionQrNeedsSelfie,
  visitorSelfieProofEnabled,
} from '@/lib/qr-pass-policy';
import { resolveQrSource, visitorsFromGatepass, ttlSecondsFromValidity, type QrSourceType } from '@/lib/qr-pass-source';
import { punchesPerQr } from '@/lib/qr-pass-policy';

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

async function notify(db: any, userId: string | null | undefined, tenantId: string | null, title: string, message: string, link: string) {
  if (!userId || !tenantId) return;
  await db.notification.create({
    data: { tenantId, userId, title, message, type: 'success', category: 'workflow', link },
  }).catch(() => null);
}

interface IssuedOut {
  visitorName: string; token: string; qrSvg: string; expiresAt: string | null;
  selfieRequired: boolean; maxUses: number; manualCode: string | null;
}

export async function POST(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role)) return fail('Only HR/security admins can issue request QR passes', 403);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const source = resolveQrSource(body);
    if (!source) {
      return fail('Provide exactly one of permissionId, gatepassId or requestId', 422);
    }
    const validityMinutes = Number(body.validityMinutes) > 0 ? Math.round(Number(body.validityMinutes)) : undefined;
   // 2026-12-28: how many punches this QR may record (admin option, default 2)
   const punches = punchesPerQr(body.punches);
    const policy = await loadPolicy(db);
    const tenantId = (user.tenantId as string) || null;

    if (source.sourceType === 'hourly_permission') return issueForPermission(db, source, body, { validityMinutes, punches, policy, user, tenantId });
    if (source.sourceType === 'gatepass') return issueForGatepass(db, source, body, { validityMinutes, punches, policy, user, tenantId });
    return issueForAttendanceRequest(db, source, body, { validityMinutes, punches, policy, user, tenantId });
  } catch (e: unknown) {
    console.error('[qr-pass issue-for-request]', e);
    return fail(e instanceof Error ? e.message : 'Failed to issue QR pass for request', 500);
  }
}

/* ───────────────────────────────────────────────────────────────────────
 * S1 — HourlyPermission row (the /attendance/permission screen)
 * ─────────────────────────────────────────────────────────────────────── */
async function issueForPermission(db: any, source: { id: string }, _body: Record<string, unknown>, ctx: any) {
  const { validityMinutes, punches, policy, user, tenantId } = ctx;
  const row = await db.hourlyPermission.findUnique({
    where: { id: source.id },
    include: { employee: { select: { id: true, firstName: true, lastName: true, userId: true, branchId: true } } },
  });
  if (!row) return fail('Permission request not found', 404);
  if (row.status !== 'approved') {
    return fail(`QR passes can only be issued for APPROVED permissions — this one is ${row.status}`, 409);
  }
  if (policy.permissionPunchType !== 'qr') {
    return fail(
      `Hourly permissions are configured to validate via "${policy.permissionPunchType}" punch — ` +
      'switch Permission punch type to QR in Punch Configuration → QR Pass Policies to issue QR passes.',
      409,
    );
  }
  // one live pass per permission — surface the existing one instead
  const existing = await db.qrPass.findFirst({
    where: { requestId: source.id, sourceType: 'hourly_permission', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    orderBy: { createdAt: 'desc' },
  });
  if (existing && (existing as any).usedCount < (existing as any).maxUses) {
    return ok({
      exists: true,
      pass: {
        id: existing.id, purpose: existing.purpose, selfieRequired: existing.selfieRequired,
        maxUses: existing.maxUses, usedCount: existing.usedCount,
        expiresAt: existing.expiresAt, visitorName: existing.visitorName,
        manualCode: (existing as any).manualCode || null,
      },
      message: 'A live QR pass already exists for this permission — revoke it first to issue a fresh one.',
    });
  }

  const employeeName = `${row.employee.firstName} ${row.employee.lastName}`.trim();
  // 2026-12-24 rule: a time limit ONLY when the admin typed a validity;
  // otherwise the QR stays alive until OUT + IN punches consume it.
  const ttlSeconds = ttlSecondsFromValidity(validityMinutes);
  const expiresAt = ttlSeconds ? new Date(Date.now() + ttlSeconds * 1000) : null;
  const raw = mintToken();
  // 2026-12-28: unique manual entry code (3 letters + 4 digits, ex. RTS8990)
  // shown below the QR — the guard types it when the camera cannot scan.
  const manualCode = await mintUniqueManualCode(db);
  const pass = await db.qrPass.create({
    data: {
      tokenHash: hashToken(raw),
      manualCode,
      purpose: 'short_permission',
      subjectRef: row.employee.id,
      requestId: source.id,
      sourceType: 'hourly_permission',
      issuedBy: user.userId || user.id || null,
      issuedTo: employeeName,
      branchId: row.employee.branchId || null,
      maxUses: punches, // admin-set punch count (default 2: OUT at the gate + IN on return)
      usedCount: 0,
      expiresAt,
      selfieRequired: permissionQrNeedsSelfie(policy),
      notes: `Hourly permission QR — ${row.hours}h`,
    },
  });
  const svg = await QRCode.toString(buildQrPayload(raw), qrCodeOptions());
  await notify(db, row.employee.userId, tenantId, 'QR pass issued',
    `Your hourly permission QR is ready — ${expiresAt ? `valid until ${expiresAt.toLocaleString()}` : 'no time limit (expires after your OUT + IN punches)'}` +
    (pass.selfieRequired ? ' (selfie verification required at the gate)' : '') + '.',
    '/attendance/permission');
  return ok({
    purpose: 'short_permission', selfieRequired: pass.selfieRequired,
    ttlSeconds, maxUses: pass.maxUses, expiresAt: expiresAt ? expiresAt.toISOString() : null,
    token: raw, qrSvg: svg, manualCode,
  });
}

/* ───────────────────────────────────────────────────────────────────────
 * S2 — visitor/contractor Gatepass row (the /attendance/gatepass screen)
 * ─────────────────────────────────────────────────────────────────────── */
async function issueForGatepass(db: any, source: { id: string }, body: Record<string, unknown>, ctx: any) {
  const { validityMinutes, punches, policy, user, tenantId } = ctx;
  const row = await db.gatepass.findUnique({
    where: { id: source.id },
    include: { employee: { select: { id: true, firstName: true, lastName: true, userId: true, branchId: true } } },
  });
  if (!row) return fail('Gate pass not found', 404);
  if (!['visitor', 'contractor'].includes(String(row.type))) {
    return fail('Visitor QR passes are issued for VISITOR / CONTRACTOR gate passes only', 422);
  }
  // fully approved? manager + security tiers must both be approved (or the
  // overall status already approved/completed — covers auto-approval paths)
  const approved = (row.managerStatus === 'approved' && row.securityStatus === 'approved')
    || row.status === 'approved' || row.status === 'completed';
  if (!approved) {
    return fail('QR passes can only be issued once the gate pass is fully approved (manager + security)', 409);
  }
  if (!row.employee) {
    return fail('This visitor gate pass has no requesting employee on record — re-apply from the Gatepass screen', 422);
  }

  // visitor list: explicit body.visitors wins (admin may correct it), then
  // the multi-visitor payload, then the legacy single-visitor columns.
  let visitorList: { name: string; company: string | null; phone: string | null }[];
  if (Array.isArray(body.visitors) && (body.visitors as unknown[]).length > 0) {
    visitorList = (body.visitors as Record<string, unknown>[]).map(v => ({
      name: String(v?.name || '').trim().slice(0, 120),
      company: v?.company ? String(v.company).slice(0, 120) : null,
      phone: v?.phone ? String(v.phone).slice(0, 20) : null,
    })).filter(v => v.name);
  } else {
    visitorList = visitorsFromGatepass(row as Parameters<typeof visitorsFromGatepass>[0]);
  }
  if (visitorList.length === 0) {
    return fail('No visitors on this gate pass — add them on the Gatepass screen and re-apply', 422);
  }
  if (visitorList.length > 10) visitorList = visitorList.slice(0, 10);

  const selfieProof = visitorSelfieProofEnabled(policy);
  const out: IssuedOut[] = [];

  for (const v of visitorList) {
    const live = await db.qrPass.findFirst({
      where: { requestId: source.id, sourceType: 'gatepass', visitorName: v.name, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    });
    if (live) {
      // already issued for this visitor — keep it (revoke to re-issue)
      out.push({
        visitorName: v.name, token: '', qrSvg: '',
        expiresAt: live.expiresAt ? live.expiresAt.toISOString() : null,
        selfieRequired: live.selfieRequired, maxUses: live.maxUses,
        manualCode: (live as any).manualCode || null,
      });
      continue;
    }
    const ttlSeconds = ttlSecondsFromValidity(validityMinutes);
    const raw = mintToken();
    // unique manual entry code for THIS visitor's QR (ex. RTS8990)
    const manualCode = await mintUniqueManualCode(db);
    const expiresAt = ttlSeconds ? new Date(Date.now() + ttlSeconds * 1000) : null;
    await db.qrPass.create({
      data: {
        tokenHash: hashToken(raw),
        manualCode,
        purpose: 'visitor_pass',
        subjectRef: row.employee.id,
        requestId: source.id,
        sourceType: 'gatepass',
        visitorName: v.name,
        issuedBy: user.userId || user.id || null,
        issuedTo: v.name,
        branchId: row.employee.branchId || null,
        maxUses: punches, // admin-set punch count (default 2: entry selfie captured + exit selfie compared)
        usedCount: 0,
        expiresAt,
        selfieRequired: selfieProof,
        notes: `Visitor QR — ${v.company || '—'}${v.phone ? ` · ${v.phone}` : ''}`,
      },
    });
    out.push({
      visitorName: v.name, token: raw, manualCode,
      qrSvg: await QRCode.toString(buildQrPayload(raw), qrCodeOptions()),
      expiresAt: expiresAt ? expiresAt.toISOString() : null, selfieRequired: selfieProof, maxUses: punches,
    });
  }
  await notify(db, row.employee.userId, tenantId, 'Visitor QR passes issued',
    `${out.length} visitor QR pass(es) issued for your gate pass — the visitor QRs appear beside your request.` +
    (validityMinutes ? '' : ' No time limit — each visitor QR expires after their entry + exit punches.') +
    (selfieProof ? ' Visitors will be asked for a selfie at entry and exit.' : ''),
    '/attendance/gatepass');
  return ok({ purpose: 'visitor_pass', sourceType: 'gatepass', selfieRequired: selfieProof, passes: out });
}

/* ───────────────────────────────────────────────────────────────────────
 * AttendanceRequest row (the /attendance/requests screen) — unchanged
 * behaviour, now tagged sourceType 'attendance_request'
 * ─────────────────────────────────────────────────────────────────────── */
async function issueForAttendanceRequest(db: any, source: { id: string }, _body: Record<string, unknown>, ctx: any) {
  const { validityMinutes, punches, policy, user, tenantId } = ctx;
  const requestId = source.id;
  const reqRow = await db.attendanceRequest.findUnique({
    where: { id: requestId },
    include: { employee: { select: { id: true, firstName: true, lastName: true, email: true, userId: true, branchId: true } } },
  });
  if (!reqRow) return fail('Request not found', 404);
  if (reqRow.status !== 'approved') {
    return fail(`QR passes can only be issued for APPROVED requests — this one is ${reqRow.status}`, 409);
  }
  const payload = (reqRow.payload || {}) as Record<string, unknown>;
  const employeeName = `${reqRow.employee.firstName} ${reqRow.employee.lastName}`.trim();

  /* S1: hourly permission */
  if (reqRow.requestType === 'HOURLY_PERMISSION') {
    if (policy.permissionPunchType !== 'qr') {
      return fail(
        `Hourly permissions are configured to validate via "${policy.permissionPunchType}" punch — ` +
        'switch Permission punch type to QR in Punch Configuration → QR Pass Policies to issue QR passes.',
        409,
      );
    }
    const existing = await db.qrPass.findFirst({
      where: { requestId, sourceType: 'attendance_request', purpose: 'short_permission', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) {
      return ok({
        exists: true,
        pass: {
          id: existing.id, purpose: existing.purpose, selfieRequired: existing.selfieRequired,
          maxUses: existing.maxUses, usedCount: existing.usedCount,
          expiresAt: existing.expiresAt, visitorName: existing.visitorName,
          manualCode: (existing as any).manualCode || null,
        },
        message: 'A live QR pass already exists for this request — revoke it first to issue a fresh one.',
      });
    }
    const ttlSeconds = ttlSecondsFromValidity(validityMinutes);
    const expiresAt = ttlSeconds ? new Date(Date.now() + ttlSeconds * 1000) : null;
    const raw = mintToken();
    // unique manual entry code (ex. RTS8990) shown below the QR
    const manualCode = await mintUniqueManualCode(db);
    const pass = await db.qrPass.create({
      data: {
        tokenHash: hashToken(raw),
        manualCode,
        purpose: 'short_permission',
        subjectRef: reqRow.employee.id,
        requestId,
        sourceType: 'attendance_request',
        issuedBy: user.userId || user.id || null,
        issuedTo: employeeName,
        branchId: reqRow.employee.branchId || null,
        maxUses: punches,
        usedCount: 0,
        expiresAt,
        selfieRequired: permissionQrNeedsSelfie(policy),
        notes: `Hourly permission QR — request ${reqRow.id}`,
      },
    });
    const svg = await QRCode.toString(buildQrPayload(raw), qrCodeOptions());
    await notify(db, reqRow.employee.userId, tenantId, 'QR pass issued',
      `Your hourly permission QR is ready — ${expiresAt ? `valid until ${expiresAt.toLocaleString()}` : 'no time limit (expires after your OUT + IN punches)'}` +
      (pass.selfieRequired ? ' (selfie verification required at the gate)' : '') + '.',
      '/attendance/requests');
    return ok({
      purpose: 'short_permission', selfieRequired: pass.selfieRequired,
      ttlSeconds, maxUses: pass.maxUses, expiresAt: expiresAt ? expiresAt.toISOString() : null,
      token: raw, qrSvg: svg, manualCode,
    });
  }

  /* S2: visitor gate pass */
  if (reqRow.requestType === 'GATE_PASS' && String(reqRow.subtype || '') === 'visitor') {
    const visitorList = Array.isArray(payload.visitors)
      ? (payload.visitors as { name: string; company?: string | null; phone?: string | null }[])
      : [];
    if (visitorList.length === 0) {
      return fail('This visitor gate pass has no visitors recorded — pass a visitors[] array', 422);
    }
    const selfieProof = visitorSelfieProofEnabled(policy);
    const out: IssuedOut[] = [];
    for (const v of visitorList) {
      const live = await db.qrPass.findFirst({
        where: { requestId, sourceType: 'attendance_request', visitorName: v.name, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      });
      if (live) {
        out.push({
          visitorName: v.name, token: '', qrSvg: '',
          expiresAt: live.expiresAt ? live.expiresAt.toISOString() : null,
          selfieRequired: live.selfieRequired, maxUses: live.maxUses,
          manualCode: (live as any).manualCode || null,
        });
        continue;
      }
      const ttlSeconds = ttlSecondsFromValidity(validityMinutes);
      const raw = mintToken();
      // unique manual entry code for THIS visitor's QR (ex. RTS8990)
      const manualCode = await mintUniqueManualCode(db);
      const expiresAt = ttlSeconds ? new Date(Date.now() + ttlSeconds * 1000) : null;
      await db.qrPass.create({
        data: {
          tokenHash: hashToken(raw),
          manualCode,
          purpose: 'visitor_pass',
          subjectRef: reqRow.employee.id,
          requestId,
          sourceType: 'attendance_request',
          visitorName: v.name,
          issuedBy: user.userId || user.id || null,
          issuedTo: v.name,
          branchId: reqRow.employee.branchId || null,
          maxUses: punches,
          usedCount: 0,
          expiresAt,
          selfieRequired: selfieProof,
          notes: `Visitor QR — ${v.company || '—'}${v.phone ? ` · ${v.phone}` : ''}`,
        },
      });
      out.push({
        visitorName: v.name, token: raw, manualCode,
        qrSvg: await QRCode.toString(buildQrPayload(raw), qrCodeOptions()),
        expiresAt: expiresAt ? expiresAt.toISOString() : null, selfieRequired: selfieProof, maxUses: punches,
      });
    }
    await notify(db, reqRow.employee.userId, tenantId, 'Visitor QR passes issued',
      `${out.length} visitor QR pass(es) issued for your gate pass — the visitor QRs appear beside your request.`,
      '/attendance/requests');
    return ok({ purpose: 'visitor_pass', sourceType: 'attendance_request', selfieRequired: selfieProof, passes: out });
  }

  return fail('QR passes are issued for HOURLY_PERMISSION and visitor GATE_PASS requests only', 422);
}
