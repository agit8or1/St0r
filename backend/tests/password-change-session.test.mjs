// npm run build && node --experimental-test-module-mocks --test tests/password-change-session.test.mjs
// Changing a password ends every session started before it, but keeps the browser that made the change
// signed in with a fresh session. Before, the change also cleared that browser's cookie, so the forced
// first-login password change dropped the new administrator back on the sign-in page without a word
// (found by the end-to-end test, frontend/tests/e2e.test.mjs).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
process.env.JWT_SECRET = 'offline-regression-key-not-for-production';
const bcrypt = (await import('bcrypt')).default;
const account = { id: 1, username: 'admin', email: 'a@example.com', is_admin: 1, is_active: 1, must_change_password: 1,
  password_hash: await bcrypt.hash('first-password', 4) };
mock.module('../dist/models/user.js', { namedExports: {
  findUserById: async () => ({ ...account }),
  updateUser: async (_id, fields) => { Object.assign(account, fields); },
} });
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
const { credentialVersion, generateToken, verifyToken } = await import('../dist/utils/auth.js');
const { authenticate, invalidateUserCache } = await import('../dist/middleware/auth.js');
const { changePassword } = await import('../dist/controllers/profile.js');

function response() {
  return { code: 200, cookies: {}, cleared: [], body: undefined,
    status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; },
    cookie(name, value, opts) { this.cookies[name] = { value, opts }; return this; },
    clearCookie(name) { this.cleared.push(name); return this; } };
}
async function signedIn(token, path = '/api/settings') {
  const req = { headers: {}, cookies: { auth_token: token }, query: {}, path, originalUrl: path, method: 'GET' };
  const res = response();
  let passed = false;
  await authenticate(req, res, () => { passed = true; });
  return passed;
}

test('a password change keeps this browser signed in and ends every older session', async () => {
  const thisBrowser = generateToken({ userId: 1, username: 'admin', isAdmin: true, credentialVersion: credentialVersion(account.password_hash) });
  const otherBrowser = generateToken({ userId: 1, username: 'admin', isAdmin: true, credentialVersion: credentialVersion(account.password_hash) });
  // Until the forced change is done, only the change itself (and signing out) is allowed.
  assert.equal(await signedIn(otherBrowser, '/api/profile/change-password'), true);
  assert.equal(await signedIn(otherBrowser), false);

  const res = response();
  await changePassword({ body: { currentPassword: 'first-password', newPassword: 'second-password' }, user: verifyToken(thisBrowser), secure: true, headers: {} }, res);
  assert.equal(res.code, 200, JSON.stringify(res.body));
  assert.equal(account.must_change_password, false);
  invalidateUserCache(1);

  const fresh = res.cookies.auth_token;
  assert.ok(fresh, 'a new session cookie is set');
  assert.deepEqual({ httpOnly: fresh.opts.httpOnly, sameSite: fresh.opts.sameSite }, { httpOnly: true, sameSite: 'strict' });
  assert.equal(verifyToken(fresh.value).credentialVersion, credentialVersion(account.password_hash), 'bound to the new password');
  assert.equal(await signedIn(fresh.value), true, 'this browser stays signed in');
  assert.equal(await signedIn(otherBrowser), false, 'other sessions end');
  assert.equal(await signedIn(thisBrowser), false, 'the old token of this browser ends too');
});

test('a wrong current password changes nothing and starts no session', async () => {
  const before = account.password_hash;
  const res = response();
  await changePassword({ body: { currentPassword: 'wrong', newPassword: 'third-password' }, user: { userId: 1 }, secure: true, headers: {} }, res);
  assert.equal(res.code, 401);
  assert.equal(account.password_hash, before);
  assert.deepEqual(res.cookies, {});
});
