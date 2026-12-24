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
  permissionWindowSeconds,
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

test('permissionWindowSeconds: admin validity wins; else permission window + 15 min grace; else default', () => {
  const start = '2026-12-24T12:00:00.000Z';
  const end = '2026-12-24T14:00:00.000Z';
  assert.equal(permissionWindowSeconds({ startTime: start, endTime: end }, 30), 30 * 60, 'admin minutes win');
  assert.equal(permissionWindowSeconds({ startTime: start, endTime: end }), 2 * 3600 + 15 * 60, 'window + grace');
  assert.equal(permissionWindowSeconds({}, 45), 45 * 60);
  assert.equal(permissionWindowSeconds({}), 4 * 3600, 'default 4 h');
  assert.equal(permissionWindowSeconds({ startTime: end, endTime: start }), 4 * 3600, 'inverted window → default');
});
