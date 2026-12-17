// node backend/tests/totp.test.mjs (after `npm run build` in backend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32Decode, base32Encode, generateTotpSecret, hotp, totpCode, verifyTotp } from '../dist/utils/totp.js';

// RFC 6238 appendix B, SHA-1 key "12345678901234567890": the last 6 of the 8-digit reference codes.
const rfcKey = base32Encode(Buffer.from('12345678901234567890'));
const rfc = [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'],
  [2000000000, '279037'], [20000000000, '353130']];

test('codes match the RFC 6238 reference values', () => {
  for (const [seconds, code] of rfc) assert.equal(totpCode(rfcKey, seconds * 1000), code, `t=${seconds}`);
  assert.equal(hotp(Buffer.from('12345678901234567890'), 0), '755224'); // RFC 4226 appendix D
});

// A secret speakeasy 2.0.0 generated, with the codes speakeasy computed for it: secrets enrolled
// before SEC-18 must keep producing the same codes.
const legacy = 'N42VKRCAOFUDE3KIER2DINDFPFLFU3THGA3FWRD2GFFEQN26EFQQ';
test('secrets enrolled with speakeasy keep working', () => {
  assert.equal(totpCode(legacy, 0), '291644');
  assert.equal(totpCode(legacy, 1700000000_000), '644024');
  assert.equal(totpCode(legacy, 2000000000_000), '078085');
  assert.equal(verifyTotp(legacy, '644024', 1, 1700000000_000), true);
  assert.equal(verifyTotp(legacy.toLowerCase(), '644024', 1, 1700000000_000), true);
});

test('the window accepts drift of that many 30-second steps either side, and no more', () => {
  const now = 1700000000_000;
  const at = (steps) => totpCode(legacy, now + steps * 30_000);
  // Same results speakeasy.totp.verify gave for these offsets.
  assert.equal(verifyTotp(legacy, at(2), 2, now), true);
  assert.equal(verifyTotp(legacy, at(-2), 2, now), true);
  assert.equal(verifyTotp(legacy, at(3), 2, now), false);
  assert.equal(verifyTotp(legacy, at(1), 1, now), true);
  assert.equal(verifyTotp(legacy, at(2), 1, now), false);
  assert.equal(verifyTotp(legacy, at(0), 0, now), true);
});

test('malformed tokens and secrets never verify', () => {
  const now = 1700000000_000;
  for (const token of [undefined, null, '', '64402', '6440244', '64402a', ' ', {}, ['644024'], '644 024'])
    assert.equal(verifyTotp(legacy, token, 2, now), false, JSON.stringify(token));
  assert.equal(verifyTotp(legacy, ' 644024 ', 1, now), true); // surrounding spaces from a paste
  assert.equal(verifyTotp(legacy, 644024, 1, now), true); // JSON number
  assert.equal(verifyTotp('not base32!', '644024', 1, now), false);
  assert.equal(verifyTotp('', '644024', 1, now), false);
  assert.throws(() => base32Decode('A1'), /Invalid base32/);
});

test('new secrets are 160-bit, random, and their otpauth URI scans in authenticator apps', () => {
  const a = generateTotpSecret('alice', 'St0r GUI');
  const b = generateTotpSecret('alice', 'St0r GUI');
  assert.match(a.base32, /^[A-Z2-7]{32}$/);
  assert.equal(base32Decode(a.base32).length, 20);
  assert.notEqual(a.base32, b.base32);
  const url = new URL(a.otpauthUrl);
  assert.equal(url.protocol, 'otpauth:');
  assert.equal(url.host, 'totp');
  assert.equal(decodeURIComponent(url.pathname), '/St0r GUI:alice');
  assert.equal(url.searchParams.get('secret'), a.base32);
  assert.equal(url.searchParams.get('issuer'), 'St0r GUI');
  assert.equal(verifyTotp(a.base32, totpCode(a.base32), 1), true);
  assert.equal(base32Encode(base32Decode(legacy)), legacy);
});
