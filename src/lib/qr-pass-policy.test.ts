/* TDD — tests for the QR Pass policy layer (src/lib/qr-pass-policy.ts)
 * WRITTEN FIRST (red). Run: node --test src/lib/qr-pass-policy.test.ts
 *
 * Scenario coverage (owner's requirements 2026-12-24):
 *  S1 Hourly permission: admin pre-configures which punch validates the
 *     permission (selfie/biometric/web/QR); when QR is chosen, selfie can
 *     be made MANDATORY (anti pass-sharing loophole).
 *  S2 Visitor gate pass: per-visitor QR with optional validity, optional
 *     selfie proof (entry selfie captured → compared at the last punch;
 *     mismatch → retry), and an expiry alert 10 minutes before the end
 *     with an employee-driven extension request → admin approval.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  punchesPerQr,
  permissionSelfiePlan,
  QR_POLICY_DEFAULTS,
  coerceQrPolicyValue,
  mergeQrPolicy,
  permissionQrNeedsSelfie,
  visitorSelfieProofEnabled,
  needsExpiryAlert,
  scanRoleFor,
  extensionDecision,
  validateSelfieDataUrlLight,
} from './qr-pass-policy.ts';

test('QR_POLICY_DEFAULTS: sensible tenant defaults per the scenarios', () => {
  assert.equal(QR_POLICY_DEFAULTS.permissionPunchType, 'web');
  assert.equal(QR_POLICY_DEFAULTS.permissionQrSelfieMandatory, true);
  assert.equal(QR_POLICY_DEFAULTS.visitorSelfieProof, true);
  assert.ok(QR_POLICY_DEFAULTS.visitorQrDefaultMinutes > 0);
  assert.ok(QR_POLICY_DEFAULTS.extensionAlertMinutes === 10);
});

test('coerceQrPolicyValue: permissionPunchType must be one of the four channels', () => {
  assert.deepEqual(coerceQrPolicyValue('permissionPunchType', 'qr'), { value: 'qr', dataType: 'string' });
  for (const t of ['selfie', 'biometric', 'web', 'qr']) {
    assert.deepEqual(coerceQrPolicyValue('permissionPunchType', t), { value: t, dataType: 'string' });
  }
  assert.ok('error' in coerceQrPolicyValue('permissionPunchType', 'telepathy'));
  assert.ok('error' in coerceQrPolicyValue('permissionQrSelfieMandatory', 'yes'));
  const mins = coerceQrPolicyValue('visitorQrDefaultMinutes', 240);
  assert.ok(!('error' in mins) && (mins as { value: number }).value === 240);
});

test('mergeQrPolicy: stored settings overlay defaults; junk falls back', () => {
  const merged = mergeQrPolicy([
    { key: 'permissionPunchType', value: 'qr', dataType: 'string' },
    { key: 'visitorSelfieProof', value: 'false', dataType: 'boolean' },
  ]);
  assert.equal(merged.permissionPunchType, 'qr');
  assert.equal(merged.visitorSelfieProof, false);
  assert.equal(merged.permissionQrSelfieMandatory, true, 'default survives');
  // unknown keys are ignored, never crash
  const m2 = mergeQrPolicy([{ key: 'nonsense', value: 'x', dataType: 'string' }]);
  assert.equal(m2.permissionPunchType, 'web');
});

test('permissionQrNeedsSelfie: only when punch type is QR and the toggle is on (S1 anti-share rule)', () => {
  assert.equal(permissionQrNeedsSelfie({ permissionPunchType: 'qr', permissionQrSelfieMandatory: true }), true);
  assert.equal(permissionQrNeedsSelfie({ permissionPunchType: 'qr', permissionQrSelfieMandatory: false }), false);
  assert.equal(permissionQrNeedsSelfie({ permissionPunchType: 'selfie', permissionQrSelfieMandatory: true }), false, 'not a QR punch — the punch itself IS the selfie');
  assert.equal(permissionQrNeedsSelfie({ permissionPunchType: 'web', permissionQrSelfieMandatory: true }), false);
});

test('visitorSelfieProofEnabled: reads the config (S2 selfie proof toggle)', () => {
  assert.equal(visitorSelfieProofEnabled({ visitorSelfieProof: true }), true);
  assert.equal(visitorSelfieProofEnabled({ visitorSelfieProof: false }), false);
});

test('needsExpiryAlert: true only within the last 10 minutes (S2 "before 10 mins")', () => {
  const now = Date.now();
  assert.equal(needsExpiryAlert(new Date(now + 30 * 60 * 1000)), false, 'half an hour left — no alert');
  assert.equal(needsExpiryAlert(new Date(now + 9 * 60 * 1000)), true, '9 minutes left — alert');
  assert.equal(needsExpiryAlert(new Date(now + 10 * 60 * 1000 + 1000)), false, 'just past 10 min — no alert yet');
  assert.equal(needsExpiryAlert(new Date(now - 60 * 1000)), false, 'already expired — extension request, not the pre-expiry alert');
});

test('scanRoleFor: deterministic by usedCount — first scan entry/OUT, final scan exit/IN', () => {
  // After the atomic UPDATE, usedCount is the post-increment count.
  assert.equal(scanRoleFor('visitor_pass', 2, 1), 'entry');
  assert.equal(scanRoleFor('visitor_pass', 2, 2), 'exit');
  assert.equal(scanRoleFor('short_permission', 2, 1), 'out');
  assert.equal(scanRoleFor('short_permission', 2, 2), 'in');
  assert.equal(scanRoleFor('gate_pass', 2, 2), 'in');
});

test('extensionDecision: pending blocks a second request; approve extends; reject closes', () => {
  assert.equal(extensionDecision(null), 'allowed');
  assert.equal(extensionDecision('pending'), 'blocked');
  assert.equal(extensionDecision('approved'), 'allowed');
  assert.equal(extensionDecision('rejected'), 'allowed');
});

test('validateSelfieDataUrlLight: accepts jpeg/png/webp data URLs ≤1MB, rejects junk', () => {
  const ok1 = 'data:image/jpeg;base64,' + 'A'.repeat(1000);
  assert.equal(validateSelfieDataUrlLight(ok1), true);
  assert.equal(validateSelfieDataUrlLight('data:image/gif;base64,AAAA'), false, 'gif not allowed');
  assert.equal(validateSelfieDataUrlLight('http://evil/x.jpg'), false);
  assert.equal(validateSelfieDataUrlLight('data:image/png;base64,' + 'A'.repeat(1.5 * 1024 * 1024)), false, '> 1MB of image bytes rejected');
});

test('permissionSelfiePlan (2026-12-24 selfie fallback): enrolled → verify against enrollment on EVERY punch; NOT enrolled → 1st punch stores the reference selfie, 2nd punch verifies against it', () => {
  // selfie not required → no selfie step at all
  assert.equal(permissionSelfiePlan({ selfieRequired: false, hasEnrollment: true, usedCount: 0 }), 'none');
  assert.equal(permissionSelfiePlan({ selfieRequired: false, hasEnrollment: false, usedCount: 1 }), 'none');

  // enrolled face → every punch verifies against the enrollment (unchanged S1)
  assert.equal(permissionSelfiePlan({ selfieRequired: true, hasEnrollment: true, usedCount: 0 }), 'enrollment');
  assert.equal(permissionSelfiePlan({ selfieRequired: true, hasEnrollment: true, usedCount: 1 }), 'enrollment');

  // NO enrolled face → the FIRST punch captures the reference selfie, the
  // SECOND punch validates against that first-punch selfie
  assert.equal(permissionSelfiePlan({ selfieRequired: true, hasEnrollment: false, usedCount: 0 }), 'capture_reference');
  assert.equal(permissionSelfiePlan({ selfieRequired: true, hasEnrollment: false, usedCount: 1 }), 'verify_first_punch');
  assert.equal(permissionSelfiePlan({ selfieRequired: true, hasEnrollment: false, usedCount: 2 }), 'verify_first_punch');
});

test('scanRoleFor (2026-12-28 punches-per-QR): punches alternate OUT→IN→OUT→IN beyond the 2nd punch', () => {
  // default 2-punch behaviour must stay identical
  assert.equal(scanRoleFor('short_permission', 2, 1), 'out');
  assert.equal(scanRoleFor('short_permission', 2, 2), 'in');
  assert.equal(scanRoleFor('visitor_pass', 2, 1), 'entry');
  assert.equal(scanRoleFor('visitor_pass', 2, 2), 'exit');
  // admin sets 4 punches: out → in → out → in (visitor: entry → exit → entry → exit)
  assert.equal(scanRoleFor('short_permission', 4, 1), 'out');
  assert.equal(scanRoleFor('short_permission', 4, 2), 'in');
  assert.equal(scanRoleFor('short_permission', 4, 3), 'out');
  assert.equal(scanRoleFor('short_permission', 4, 4), 'in');
  assert.equal(scanRoleFor('visitor_pass', 4, 3), 'entry');
  assert.equal(scanRoleFor('visitor_pass', 4, 4), 'exit');
  assert.equal(scanRoleFor('gate_pass', 3, 3), 'out', 'a 3-punch pass alternates out → in → out');
  // single-punch passes are unchanged
  assert.equal(scanRoleFor('temp_login', 1, 1), 'single');
});

test('punchesPerQr: admin-set punch count per QR — default 2, clamped 1–10, junk → default', () => {
  assert.equal(punchesPerQr(undefined), 2, 'absent → default 2 (first + second punch)');
  assert.equal(punchesPerQr(null), 2);
  assert.equal(punchesPerQr(0), 2, 'zero means "not set" → default');
  assert.equal(punchesPerQr(-3), 2);
  assert.equal(punchesPerQr('nonsense'), 2);
  assert.equal(punchesPerQr(1), 1, 'single-punch QR is allowed');
  assert.equal(punchesPerQr(3), 3);
  assert.equal(punchesPerQr('5'), 5, 'numeric strings accepted');
  assert.equal(punchesPerQr(4.7), 5, 'rounded');
  assert.equal(punchesPerQr(99), 10, 'capped at 10');
});
