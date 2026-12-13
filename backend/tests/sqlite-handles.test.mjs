// npm run build && node --experimental-test-module-mocks tests/sqlite-handles.test.mjs
// UrBackup's settings database is opened per call in a few places. The installer
// routes opened it on every /server-info request and installer download and never
// closed it, leaking one SQLite handle (and file descriptor) per call.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

let opened = 0, closed = 0;
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/config/database.js', { namedExports: { query: async () => [], pool: {} } });
mock.module('../dist/config/urbackupDb.js', { namedExports: {
  getUrBackupDb: async () => ({ get: async () => null, all: async () => [] }),
  openUrBackupSettingsDbReadOnly: async () => {
    opened++;
    return {
      all: async () => [{ key: 'internet_server', value: 'backup.example.test' }, { key: 'internet_server_port', value: '55415' }],
      close: async () => { closed++; },
    };
  },
} });
mock.module('../dist/services/urbackup.js', { namedExports: { UrBackupService: class {} } });
mock.module('../dist/middleware/auth.js', { namedExports: {
  authenticate: (req, _res, next) => { req.user = { userId: 1, username: 'admin', isAdmin: true }; next(); },
} });

const express = (await import('express')).default;
const router = (await import('../dist/controllers/clientInstaller.js')).default;

test('/server-info closes the settings database every time', async () => {
  const app = express();
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/server-info`);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).serverUrl, 'backup.example.test:55415');
    }
    assert.equal(opened, 3);
    assert.equal(closed, 3);
  } finally {
    server.close();
  }
});
