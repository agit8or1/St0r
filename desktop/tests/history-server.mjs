// CI only: St0r's real history route over HTTPS, reading the UrBackup server on the same machine. The rest of St0r needs
// MariaDB, which the app does not use. Usage: node history-server.mjs <certificate.pfx> <port> <log>
// If sample.json exists next to the log, it is sent instead, to look at every kind of entry.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
const backend = new URL('../../backend/', import.meta.url);
const express = createRequire(backend)('express');
const router = (await import(new URL('dist/routes/endpointHistory.js', backend))).default;
const [pfx, port, log] = process.argv.slice(2);
const sample = join(dirname(log), 'sample.json');
const app = express();
app.use((req, res, next) => { res.on('finish', () => appendFileSync(log, `${req.method} ${req.path} ${res.statusCode}\n`)); next(); });
app.use('/api/endpoint-history', (req, res, next) => (existsSync(sample) ? res.type('json').send(readFileSync(sample)) : next()), router);
createServer({ pfx: readFileSync(pfx), passphrase: 'ci' }, app).listen(Number(port), '127.0.0.1', () => appendFileSync(log, 'listening\n'));
