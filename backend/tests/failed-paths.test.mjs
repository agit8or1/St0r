// npm run build && node --experimental-test-module-mocks --test tests/failed-paths.test.mjs
// FIM-5: the failed-path report on an endpoint's settings page. The real UrBackupService
// runs against a fake UrBackup API (fixtures/fake-urbackup.mjs), which behaves like the real
// one: without ll it lists only logs that had errors, and it ignores num.
//  - The report reads the endpoint's most recent file backup, clean or not (ll=0), so it
//    stops showing an old failure once a later backup succeeds.
//  - Errors that name a file become excludable folders (drive-independent, rolled up).
//  - Errors that name no file (the file list could not be built) are reported separately,
//    because no exclusion fixes them.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeUrBackup } from './fixtures/fake-urbackup.mjs';

const ub = await startFakeUrBackup();
process.env.URBACKUP_API_URL = ub.url;
after(() => ub.close());
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/config/database.js', { namedExports: { query: async () => [], pool: {} } });
const { UrBackupService } = await import('../dist/services/urbackup.js');
const service = new UrBackupService();

const fileError = (path) => `2-1700000000-Error getting complete file "sess|${path}" from jen-pc. Errorcode: CANNOT_OPEN_FILE (3)`;
const listedLevels = () => ub.requests.filter((r) => r.query.a === 'logs' && !r.form.logid).map((r) => r.query.ll ?? r.form.ll);

test('file errors become excludable folders; errors without a file are listed separately', async () => {
  ub.logs = [{ id: 10, clientid: 1, name: 'jen-pc', time: 1700000000, errors: 4, warnings: 0, image: 0 }];
  ub.logText = { 10: [
    '0-1700000000-Starting file backup',
    fileError('Users/jen/AppData/Local/Temp/a.tmp'),
    fileError('Users/jen/AppData/Local/Temp/b.tmp'),
    '2-1700000000-Constructing of filelist of "jen-pc" failed: TIMEOUT',
    '1-1700000000-A warning is not an error',
  ].join('\n') };
  const r = await service.getFailedPaths(1);
  assert.equal(r.logId, 10);
  assert.equal(r.errors, 3);
  assert.deepEqual(r.paths.map((p) => p.path ?? p), [':\\Users\\jen\\AppData\\Local\\Temp']);
  assert.deepEqual(r.otherErrors, ['Constructing of filelist of "jen-pc" failed: TIMEOUT']);
  assert.ok(listedLevels().every((ll) => ll === '0'), 'asks UrBackup for every log, not only failed ones');
});

test('a clean backup after a failed one clears the report', async () => {
  ub.logs = [
    { id: 10, clientid: 1, name: 'jen-pc', time: 1700000000, errors: 3, warnings: 0, image: 0 },
    { id: 11, clientid: 1, name: 'jen-pc', time: 1700003600, errors: 0, warnings: 0, image: 1 }, // image backup: ignored
    { id: 12, clientid: 1, name: 'jen-pc', time: 1700007200, errors: 0, warnings: 0, image: 0 },
  ];
  ub.logText[12] = '0-1700007200-Starting file backup\n0-1700007300-Backup done';
  const r = await service.getFailedPaths(1);
  assert.equal(r.logId, 12);
  assert.equal(r.errors, 0);
  assert.deepEqual(r.paths, []);
  assert.deepEqual(r.otherErrors, []);
});

test('more than five unrelated errors are capped; no file backup at all is an empty report', async () => {
  ub.logs = [{ id: 20, clientid: 2, name: 'srv', time: 1700000000, errors: 7, warnings: 0, image: 0 }];
  ub.logText = { 20: Array.from({ length: 7 }, (_, i) => `2-1700000000-Problem ${i}`).join('\n') };
  const r = await service.getFailedPaths(2);
  assert.equal(r.errors, 7);
  assert.equal(r.otherErrors.length, 5);
  assert.deepEqual(await service.getFailedPaths(3), { paths: [], errors: 0, otherErrors: [] });
});
