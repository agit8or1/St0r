// Fake `btrfs` and `findmnt` executables for the replication tests. Real btrfs
// send/receive needs root and a btrfs volume, so these stand in for them on PATH
// (locally and, through the throwaway sshd's `SetEnv PATH=...`, on the standby).
//
// - `findmnt -n -o FSTYPE|TARGET --target P` reports `btrfs` / the fake mount
//   for paths under the configured mount, `ext4` / `/` for anything else.
// - `btrfs subvolume list -u -q -g MOUNT` prints the configured subvolumes in
//   btrfs-progs' column order: `ID n gen n top level n parent_uuid U uuid U path P`
//   (parent_uuid comes before uuid; a missing parent is `-` padded to 36 columns).
// - `btrfs subvolume list DIR` (the standby side) prints the subvolumes received so
//   far, as `ID n gen n top level n path P`.
// - `btrfs send [-p PARENT] SUBVOL` writes the subvolume's files as a JSON stream;
//   `btrfs receive DIR` unpacks it into DIR/<name>, refusing an incremental stream
//   whose parent was never received, as real btrfs receive does.
// Every call is logged, so tests can check exactly what was run.
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

const BTRFS = String.raw`
const fs = require('fs'), path = require('path');
const STATE = process.env.FAKE_BTRFS_STATE || __STATE__;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(STATE, 'calls.jsonl'), JSON.stringify({ tool: 'btrfs', args }) + '\n');
const cfg = JSON.parse(fs.readFileSync(path.join(STATE, 'config.json'), 'utf-8'));
const receivedFile = path.join(STATE, 'received.json');
const received = () => (fs.existsSync(receivedFile) ? JSON.parse(fs.readFileSync(receivedFile, 'utf-8')) : []);
const die = (msg) => { process.stderr.write('ERROR: ' + msg + '\n'); process.exit(1); };
function walk(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out); else out[path.relative(base, p)] = fs.readFileSync(p).toString('base64');
  }
  return out;
}
if (args[0] === 'subvolume' && args[1] === 'list') {
  const where = args[args.length - 1];
  if (args.includes('-u')) {
    for (const s of cfg.subvols) {
      process.stdout.write('ID ' + s.id + ' gen ' + s.gen + ' top level 5 parent_uuid ' + (s.parent || '-').padEnd(36) + ' uuid ' + s.uuid + ' path ' + s.rel + '\n');
    }
  } else {
    let id = 400;
    for (const r of received()) {
      if (r.startsWith(where.replace(/\/$/, '') + '/')) process.stdout.write('ID ' + (id++) + ' gen 9 top level 5 path ' + path.relative(cfg.remoteFsRoot, r) + '\n');
    }
  }
} else if (args[0] === 'send') {
  const parent = args[1] === '-p' ? args[2] : null;
  const src = args[args.length - 1];
  const name = path.basename(src);
  if ((cfg.failSend || []).includes(name)) die('send ioctl failed for ' + name);
  process.stdout.write(JSON.stringify({ name, parent: parent && path.basename(parent), files: walk(src) }));
} else if (args[0] === 'receive') {
  const dir = args[1];
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => {
    const stream = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    if (stream.parent && !received().some((r) => path.basename(r) === stream.parent)) die('cannot find parent subvolume ' + stream.parent);
    const dest = path.join(dir, stream.name);
    if (fs.existsSync(dest)) die('destination ' + dest + ' already exists');
    for (const [rel, b64] of Object.entries(stream.files)) {
      fs.mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
      fs.writeFileSync(path.join(dest, rel), Buffer.from(b64, 'base64'));
    }
    fs.writeFileSync(receivedFile, JSON.stringify([...received(), dest]));
  });
} else {
  die('fake btrfs: unsupported ' + args.join(' '));
}
`;

const FINDMNT = String.raw`
const fs = require('fs'), path = require('path');
const STATE = process.env.FAKE_BTRFS_STATE || __STATE__;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(STATE, 'calls.jsonl'), JSON.stringify({ tool: 'findmnt', args }) + '\n');
const cfg = JSON.parse(fs.readFileSync(path.join(STATE, 'config.json'), 'utf-8'));
const p = args[args.indexOf('--target') + 1];
const col = args[args.indexOf('-o') + 1];
const onBtrfs = p === cfg.mount || p.startsWith(cfg.mount + '/');
process.stdout.write((col === 'FSTYPE' ? (onBtrfs ? 'btrfs' : 'ext4') : (onBtrfs ? cfg.mount : '/')) + '\n');
`;

/**
 * Install the fakes in `dir/bin`. `mount` is the local "btrfs" mount point;
 * `remoteFsRoot` is what standby-side listings are relative to.
 */
export function installFakeBtrfs(dir, { mount, remoteFsRoot }) {
  const bin = join(dir, 'bin');
  const state = join(dir, 'state');
  mkdirSync(bin, { recursive: true });
  mkdirSync(state, { recursive: true });
  const write = (name, body) => {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${body.replace(/__STATE__/g, JSON.stringify(state))}`);
    chmodSync(join(bin, name), 0o755);
  };
  write('btrfs', BTRFS);
  write('findmnt', FINDMNT);
  let cfg = { mount, remoteFsRoot, subvols: [], failSend: [] };
  const save = () => writeFileSync(join(state, 'config.json'), JSON.stringify(cfg));
  save();
  return {
    bin,
    configure(patch) { cfg = { ...cfg, ...patch }; save(); },
    calls() {
      const f = join(state, 'calls.jsonl');
      return existsSync(f) ? readFileSync(f, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    },
    clearCalls() { writeFileSync(join(state, 'calls.jsonl'), ''); },
    received() {
      const f = join(state, 'received.json');
      return existsSync(f) ? JSON.parse(readFileSync(f, 'utf-8')) : [];
    },
  };
}
