/* TDD — tests for the QR pass engine (src/lib/qr-pass.ts)
 * WRITTEN FIRST (red) — implementation comes after.
 * Run: node --test src/lib/qr-pass.test.ts
 *
 * Scope per the owner's R&D:
 *   1. Token minting   — 32 random bytes, base64url, SHA-256 hash stored.
 *   2. Payload format  — tiny `hrms://v1/<token>` strings (fewer modules
 *                        → bigger, faster-scanning QR squares).
 *   3. TTL policy      — gate-pass (approved window + 2 scans), short
 *                        permission (slot + 15 min grace, single use),
 *                        temp-login (60–120 s, strictly single use).
 *   4. Consume predicate — atomic single UPDATE: revoked IS NULL AND
 *                        expires_at > NOW() AND used_count < max_uses.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mintToken,
  hashToken,
  buildQrPayload,
  TTL_POLICY,
  ttlSecondsFor,
  consumePredicateSql,
  parseQrPayload,
  qrCodeOptions,
  mintManualCode,
  normalizeManualCode,
  MANUAL_CODE_RE,
} from './qr-pass.ts';

test('mintManualCode: 3 uppercase letters + 4 digits (owner pattern ex. RTS8990), unique per call', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 500; i++) {
    const c = mintManualCode();
    assert.ok(MANUAL_CODE_RE.test(c), `pattern LLLDDDD: got ${c}`);
    assert.ok(/^[A-Z]{3}\d{4}$/.test(c), 'exactly 3 letters then 4 digits');
    seen.add(c);
  }
  assert.ok(seen.size > 400, 'minted codes are effectively unique (500 draws, few collisions at most)');
});

test('normalizeManualCode: accepts case/space/dash variants, rejects junk', () => {
  assert.equal(normalizeManualCode('RTS8990'), 'RTS8990');
  assert.equal(normalizeManualCode('rts8990'), 'RTS8990');
  assert.equal(normalizeManualCode(' rts 8990 '), 'RTS8990');
  assert.equal(normalizeManualCode('RTS-8990'), 'RTS8990');
  assert.equal(normalizeManualCode('(rts)[8990]'), 'RTS8990');
  // NOT manual codes: tokens, GP- legacy, URLs, wrong shape
  assert.equal(normalizeManualCode(mintToken()), null);
  assert.equal(normalizeManualCode('GP-ABC123'), null);
  assert.equal(normalizeManualCode('http://x'), null);
  assert.equal(normalizeManualCode('RTS899'), null);
  assert.equal(normalizeManualCode('RTS89901'), null);
  assert.equal(normalizeManualCode('R7S8990'), null);
  assert.equal(normalizeManualCode(''), null);
});

test('parseQrPayload: a manual code is NOT a token (guard-console manual entry is resolved by manualCode lookup, not here)', () => {
  assert.equal(parseQrPayload('RTS8990'), null);
  assert.equal(parseQrPayload('rts8990'), null);
});

test('mintToken: 32 random bytes, base64url charset, 43 chars, unique per call', () => {
  const t1 = mintToken();
  const t2 = mintToken();
  assert.equal(typeof t1, 'string');
  // 32 bytes → 43 base64url chars, no padding
  assert.equal(t1.length, 43);
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(t1), 'base64url charset only');
  assert.notEqual(t1, t2, 'randomness works');
});

test('hashToken: SHA-256 hex of the raw token (64 hex chars), deterministic', () => {
  const raw = 'x'.repeat(43);
  const h1 = hashToken(raw);
  const h2 = hashToken(raw);
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);
  assert.ok(/^[0-9a-f]{64}$/.test(h1));
});

test('buildQrPayload: tiny hrms://v1/<token> URI, no spaces', () => {
  const raw = mintToken();
  const p = buildQrPayload(raw);
  assert.equal(p, `hrms://v1/${raw}`);
  assert.ok(!/\s/.test(p), 'no whitespace — small QR modules');
  assert.ok(p.length < 60, 'payload stays tiny for fast scanning');
});

test('parseQrPayload: accepts hrms://v1/<t> and bare <t>, rejects junk', () => {
  const raw = mintToken();
  assert.equal(parseQrPayload(`hrms://v1/${raw}`), raw);
  assert.equal(parseQrPayload(raw), raw);
  assert.equal(parseQrPayload('http://evil.example/' + raw), null);
  assert.equal(parseQrPayload(''), null);
  // GP- legacy gate-pass tokens (AttendanceRequest.qrToken) pass through
  assert.equal(parseQrPayload('GP-ABC123-XYZ789'), 'GP-ABC123-XYZ789');
});

test('TTL_POLICY: the three R&D workflows exist with correct constraints', () => {
  assert.equal(TTL_POLICY.gate_pass.maxUses, 2, 'OUT + IN = 2 scans');
  assert.equal(TTL_POLICY.short_permission.maxUses, 1, 'single use');
  assert.equal(TTL_POLICY.temp_login.maxUses, 1, 'strictly single use');
  assert.ok(TTL_POLICY.temp_login.ttlSeconds <= 120, '60–120 s window');
  assert.ok(TTL_POLICY.temp_login.ttlSeconds >= 60, 'auto-refreshable window');
  assert.ok(TTL_POLICY.gate_pass.ttlSeconds > TTL_POLICY.short_permission.ttlSeconds,
    'gate pass lives longer than a short permission');
});

test('TTL_POLICY: visitor_pass — 2 scans (entry selfie + exit compare)', () => {
  assert.equal(TTL_POLICY.visitor_pass.maxUses, 2, 'entry + exit = 2 scans');
  assert.ok(TTL_POLICY.visitor_pass.ttlSeconds >= 3600, 'at least an hour of validity by default');
  // admin-chosen validity wins within sane bounds
  const custom = ttlSecondsFor('visitor_pass', { durationMinutes: 30 });
  assert.equal(custom, 30 * 60);
  const capped = ttlSecondsFor('visitor_pass', { durationMinutes: 24 * 60 });
  assert.ok(capped <= 12 * 3600, 'validity capped at 12 h');
});

test('ttlSecondsFor: gate pass uses requested duration, temp login bounded', () => {
  const gp = ttlSecondsFor('gate_pass', { durationMinutes: 180 });
  assert.equal(gp, 180 * 60);
  const perm = ttlSecondsFor('short_permission', { slotMinutes: 60 });
  assert.equal(perm, (60 + 15) * 60, 'slot + 15 min grace');
  const tl = ttlSecondsFor('temp_login', {});
  assert.ok(tl >= 60 && tl <= 120);
});

test('consumePredicateSql: one atomic guarded UPDATE statement', () => {
  const sql = consumePredicateSql('QrPass');
  assert.ok(/UPDATE "QrPass"/.test(sql), 'updates the token row');
  assert.ok(/"usedCount" = "usedCount" \+ 1/.test(sql), 'increments atomically');
  assert.ok(/"revokedAt" IS NULL/.test(sql), 'revocation blocks the scan');
  assert.ok(/"expiresAt" > NOW\(\)/.test(sql), 'expiry enforced in SQL');
  assert.ok(/"usedCount" < "maxUses"/.test(sql), 'max_uses enforced in SQL');
  assert.ok(/RETURNING/.test(sql), 'caller learns the updated row');
});

test('consumePredicateSql: manual-code match column swaps the WHERE key, guards unchanged', () => {
  const sql = consumePredicateSql('QrPass', 'manualCode');
  assert.ok(/UPDATE "QrPass"/.test(sql), 'updates the token row');
  assert.ok(/WHERE "manualCode" = \$1/.test(sql), 'matches the manual code');
  assert.ok(!/"tokenHash"/.test(sql), 'token hash not involved in the manual path');
  assert.ok(/"revokedAt" IS NULL/.test(sql), 'revocation still blocks the code');
  assert.ok(/"expiresAt" IS NULL OR "expiresAt" > NOW\(\)/.test(sql), 'expiry still enforced');
  assert.ok(/"usedCount" < "maxUses"/.test(sql), 'punch limit still enforced');
});

test('qrCodeOptions: SVG output, generous quiet zone, high error correction', () => {
  const opts = qrCodeOptions();
  assert.equal(opts.type, 'svg');
  assert.ok((opts.margin ?? 0) >= 2, 'quiet zone for phone cameras');
  assert.equal(opts.errorCorrectionLevel, 'M');
});
