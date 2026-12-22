// Connection keys at rest (PROTOCOL.md §2): the SDK's PrivateKeyCipher envelope (AES-256-GCM, associated data bound
// to table, column and row), with a master key derived from APP_SECRET_KEY by HKDF. APP_SECRET_KEY is in .env, not
// in the database, so a database dump alone holds no usable key. The pairing-code pepper is derived the same way
// with a different label.
import { hkdfSync, type KeyObject } from 'node:crypto';
import { ConnectError, generatePrivateKey, publicJwk, thumbprint } from '../vendor/agit8or-connect/typescript/src/index.ts';
import { PrivateKeyCipher, rowAad, StaticMasterKeys } from '../vendor/agit8or-connect/typescript/src/keystore.ts';
import type { Query } from './db.js';

export const MASTER_KEY_ID = 'st0r-app-1';

export interface ConnectSecrets { cipher: PrivateKeyCipher; pepper: Buffer }

/** Derives the key-encryption key and the pairing pepper from APP_SECRET_KEY (64+ hex characters). */
export function connectSecrets(appSecretKey: string | undefined): ConnectSecrets {
  if (!appSecretKey || !/^[0-9a-fA-F]{64,}$/.test(appSecretKey)) {
    throw new ConnectError('key_unavailable', 'APP_SECRET_KEY (64+ hex characters) is required for Agit8or Connect', 503);
  }
  const ikm = Buffer.from(appSecretKey, 'hex');
  const derive = (label: string) => Buffer.from(hkdfSync('sha256', ikm, Buffer.from('st0r agit8or-connect'), Buffer.from(label), 32));
  return {
    cipher: new PrivateKeyCipher(new StaticMasterKeys({ [MASTER_KEY_ID]: derive('connection-key master v1') }, MASTER_KEY_ID)),
    pepper: derive('pairing-code pepper v1'),
  };
}

export const ACTIVE = 'active';
export const STAGED = 'staged';
export const RETIRING = 'retiring';
export const RETIRED = 'retired';
export const FAILED = 'failed';
const VERIFYING = new Set([ACTIVE, RETIRING]);
const PUBLISHED = new Set([ACTIVE, RETIRING, STAGED]);

export interface KeyRow { kid: string; state: string; key: KeyObject | null; retireAfter: number | null }

const aadFor = (connectionId: string, kid: string) => rowAad('connect_key', 'private_key_enc', `${connectionId}:${kid}`);

export async function createKey(q: Query, secrets: ConnectSecrets, connectionId: string, state: string, now: number): Promise<KeyObject> {
  const key = generatePrivateKey();
  const kid = thumbprint(key);
  await q('INSERT INTO connect_key (connection_id, kid, state, private_key_enc, public_jwk, created_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [connectionId, kid, state, secrets.cipher.encryptPrivateKey(key, aadFor(connectionId, kid)), JSON.stringify(publicJwk(key)), now, state === ACTIVE ? now : null]);
  return key;
}

export async function loadKeys(q: Query, secrets: ConnectSecrets, connectionId: string): Promise<KeyRow[]> {
  const rows = await q('SELECT kid, state, private_key_enc, retire_after FROM connect_key WHERE connection_id = ? ORDER BY created_at, kid', [connectionId]);
  return rows.map((r) => ({
    kid: String(r.kid), state: String(r.state), retireAfter: r.retire_after === null ? null : Number(r.retire_after),
    key: r.private_key_enc ? secrets.cipher.decryptPrivateKey(String(r.private_key_enc), aadFor(connectionId, String(r.kid))) : null,
  }));
}

export function activeKey(keys: KeyRow[]): KeyObject {
  const k = keys.find((x) => x.state === ACTIVE && x.key);
  if (!k?.key) throw new ConnectError('connection_inactive', 'no active key for this connection', 409);
  return k.key;
}

export const verifyingKeys = (keys: KeyRow[]) => new Map(keys.filter((k) => VERIFYING.has(k.state) && k.key).map((k) => [k.kid, k.key as KeyObject]));
export const publishedKeys = (keys: KeyRow[]) => keys.filter((k) => PUBLISHED.has(k.state) && k.key).map((k) => k.key as KeyObject);

/** Wipes the private halves of every key of a connection (revocation, rejected or expired pairing). */
export async function wipeKeys(q: Query, connectionId: string): Promise<void> {
  await q("UPDATE connect_key SET state = 'retired', private_key_enc = NULL WHERE connection_id = ?", [connectionId]);
}

/** Retiring keys whose overlap has ended become retired and lose their private half. */
export async function retireDue(q: Query, connectionId: string, now: number): Promise<number> {
  const rows = await q("SELECT kid FROM connect_key WHERE connection_id = ? AND state = 'retiring' AND retire_after IS NOT NULL AND retire_after <= ?", [connectionId, now]);
  for (const r of rows) await q("UPDATE connect_key SET state = 'retired', private_key_enc = NULL WHERE connection_id = ? AND kid = ?", [connectionId, r.kid]);
  return rows.length;
}
