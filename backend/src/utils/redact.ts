/**
 * Masks credentials in text that is about to be logged: UrBackup session ids, login
 * salts and nonces, password hashes, client auth keys and tokens. It recognises the
 * forms St0r logs them in: `key=value` (query strings and form bodies), JSON
 * `"key":"value"` / `"key":123`, and `key: value` in messages.
 *
 * The logger applies it to every line (utils/logger.ts), so a new log statement that
 * dumps a UrBackup request or response cannot leak these values.
 */

// Field names whose values are secret. `ses` and `session` are UrBackup session ids,
// `salt`/`rnd` the login challenge, `*authkey` a client's internet auth key.
const KEYS = [
  'ses', 'session', 'sessionid', 'salt', 'rnd', 'password', 'passwd', 'pw', 'password_md5',
  'authkey', 'internet_authkey', 'client_authkey', 'new_authkey', 'token', 'secret',
  'api_key', 'apikey', 'pushover_token', 'pushover_user_key',
];
// A field also counts when a prefix names whose it is: `urbackup_password`, `pushover_api_token`.
const NAMES = `(?:[a-z0-9]+_)*(?:${KEYS.join('|')})`;

export const REDACTED = '[redacted]';

// "key":"value"  "key": 123  (JSON; the key may also carry a `.home`/`.value` suffix)
const JSON_STRING = new RegExp(`("(?:${NAMES})(?:\\.[a-z_]+)?"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, 'gi');
const JSON_NUMBER = new RegExp(`("(?:${NAMES})(?:\\.[a-z_]+)?"\\s*:\\s*)(-?\\d[\\d.eE+-]*)`, 'gi');
// "key": {"value":"…","value_client":"…"} (UrBackup's per-setting objects)
const JSON_OBJECT = new RegExp(`("(?:${NAMES})(?:\\.[a-z_]+)?"\\s*:\\s*)\\{[^{}]*\\}`, 'gi');
// {"key":"internet_authkey","value":"…"} (settings as a list of key/value records)
const KEYED_RECORD = new RegExp(`\\{[^{}]*"(?:key|name)"\\s*:\\s*"(?:${NAMES})"[^{}]*\\}`, 'gi');
const RECORD_VALUE = /("value\w*"\s*:\s*)"(?:[^"\\]|\\.)*"/gi;
// key=value in query strings and form bodies (value runs to & or whitespace)
const FORM = new RegExp(`(^|[?&\\s;,(])((?:${NAMES})(?:\\.[a-z_]+)?=)[^&\\s"',;)]+`, 'gi');
// "key: value" / "key value" in prose, e.g. `authkey: abc123`, `Session: abc`
const PROSE = new RegExp(`\\b((?:${NAMES})\\s*:\\s*)(?!\\[redacted\\])[^\\s,;)"']+`, 'gi');

export function redactSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(JSON_OBJECT, `$1"${REDACTED}"`)
    .replace(KEYED_RECORD, (rec) => rec.replace(RECORD_VALUE, `$1"${REDACTED}"`))
    .replace(JSON_STRING, `$1"${REDACTED}"`)
    .replace(JSON_NUMBER, `$1"${REDACTED}"`)
    .replace(FORM, `$1$2${REDACTED}`)
    .replace(PROSE, `$1${REDACTED}`);
}
