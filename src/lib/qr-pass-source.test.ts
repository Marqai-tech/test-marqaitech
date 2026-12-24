/* TDD — tests for QR source linking across the THREE request surfaces
 * (owner's re-do request 2026-12-24: the QR must appear on the screens the
 * users actually work in — /attendance/permission and /attendance/gatepass,
 * not just /attendance/requests).
 * WRITTEN FIRST (red). Run: node --test src/lib/qr-pass-source.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveQrSource,
  visitorsFromGatepass,
  qrScannerModuleVisible,
  ttlSecondsFromValidity,
  passHasTimeLimit,
  qrActionOptions,
} from './qr-pass-source.ts';

test('resolveQrSource: exactly one source id resolves to its typed link', () => {
  assert.deepEqual(resolveQrSource({ permissionId: 'hp1' }), { id: 'hp1', sourceType: 'hourly_permission' });
  assert.deepEqual(resolveQrSource({ gatepassId: 'gp1' }), { id: 'gp1', sourceType: 'gatepass' });
  assert.deepEqual(resolveQrSource({ requestId: 'ar1' }), { id: 'ar1', sourceType: 'attendance_request' });
});

test('resolveQrSource: no source or multiple sources → null (caller must 422)', () => {
  assert.equal(resolveQrSource({}), null);
  assert.equal(resolveQrSource(undefined), null);
  assert.equal(resolveQrSource({ permissionId: 'a', gatepassId: 'b' }), null);
  assert.equal(resolveQrSource({ permissionId: '' }), null, 'empty string is no source');
});

test('visitorsFromGatepass: multi-visitor payload wins; legacy single visitor still yields one QR', () => {
  // New form: repeater → payload.visitors[]
  assert.deepEqual(
    visitorsFromGatepass({ payload: { visitors: [{ name: 'Ravi Kumar', company: 'Acme', phone: '98' }, { name: 'Priya Singh' }] } }),
    [{ name: 'Ravi Kumar', company: 'Acme', phone: '98' }, { name: 'Priya Singh', company: null, phone: null }],
  );
  // Legacy row: single visitorName fields
  assert.deepEqual(
    visitorsFromGatepass({ visitorName: 'Ravi Kumar', visitorCompany: 'Acme', visitorPhone: '98' }),
    [{ name: 'Ravi Kumar', company: 'Acme', phone: '98' }],
  );
  // Neither → empty (admin passes visitors[] explicitly)
  assert.deepEqual(visitorsFromGatepass({}), []);
});

test('qrScannerModuleVisible: visible for supported roles unless the tenant explicitly disabled it', () => {
  // no module overrides at all → visible
  assert.equal(qrScannerModuleVisible('tenant_admin', null), true);
  assert.equal(qrScannerModuleVisible('security', null), true);
  // overrides exist but no qr-scanner entry (tenant provisioned before the
  // module shipped) → STILL visible for supported roles (hr-letters pattern)
  const on = new Set(['attendance', 'leave', 'payroll']);
  assert.equal(qrScannerModuleVisible('tenant_admin', on), true);
  assert.equal(qrScannerModuleVisible('security', on), true);
  // explicit enable → visible even for a role not in the default list
  assert.equal(qrScannerModuleVisible('employee', new Set(['qr-scanner', 'attendance'])), true);
  // explicit absence + unsupported role → hidden
  assert.equal(qrScannerModuleVisible('employee', on), false);
  assert.equal(qrScannerModuleVisible('employee', new Set(['attendance'])), false);
});

test('ttlSecondsFromValidity: a QR gets a time limit ONLY when the admin typed one — never a system default (2026-12-24 re-do)', () => {
  assert.equal(ttlSecondsFromValidity(30), 30 * 60, 'explicit minutes → 30 min');
  assert.equal(ttlSecondsFromValidity(45), 45 * 60, 'numeric strings accepted');
  assert.equal(ttlSecondsFromValidity(null), null, 'absent → no expiry (QR lives until both punches)');
  assert.equal(ttlSecondsFromValidity(undefined), null);
  assert.equal(ttlSecondsFromValidity(0), null, 'zero → no expiry');
  assert.equal(ttlSecondsFromValidity(-5), null, 'negative → no expiry');
  assert.equal(ttlSecondsFromValidity(99999), 12 * 3600, 'capped at 12 h');
});

test('passHasTimeLimit: null expiresAt = no time limit — the QR dies only after OUT + IN punches', () => {
  assert.equal(passHasTimeLimit({ expiresAt: null }), false);
  assert.equal(passHasTimeLimit({ expiresAt: '2026-12-24T10:00:00.000Z' }), true);
  assert.equal(passHasTimeLimit({}), false);
});

test('qrActionOptions: Download + Print everywhere; Share ONLY on the gate pass screen', () => {
  assert.deepEqual(qrActionOptions('gatepass'), { download: true, print: true, share: true });
  assert.deepEqual(qrActionOptions('permission'), { download: true, print: true, share: false });
  assert.deepEqual(qrActionOptions('requests'), { download: true, print: true, share: false });
});
