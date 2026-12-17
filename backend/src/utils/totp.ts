/**
 * TOTP two-factor codes (RFC 6238: HMAC-SHA1, 30-second steps, 6 digits), the codes every
 * authenticator app computes. Built on node:crypto; replaces the unmaintained speakeasy package
 * (SEC-18). Secrets speakeasy created are plain base32 and keep working unchanged.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Decodes base32 (case, spaces and '=' padding ignored); throws on any other character. */
export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=]/g, '').toUpperCase();
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const c of clean) {
    const index = ALPHABET.indexOf(c);
    if (index < 0) throw new Error('Invalid base32 secret');
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The code for one 30-second step (RFC 4226 HOTP with the step number as counter). */
export function hotp(key: Buffer, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', key).update(message).digest();
  const offset = mac[mac.length - 1] & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS).padStart(DIGITS, '0');
}

export function totpCode(secretBase32: string, atMs = Date.now()): string {
  return hotp(base32Decode(secretBase32), Math.floor(atMs / 1000 / STEP_SECONDS));
}

/**
 * True when the token matches the code of the current step or of up to `window` steps either
 * side (clock drift), as speakeasy's totp.verify did. Non-6-digit input never matches.
 */
export function verifyTotp(secretBase32: string, token: unknown, window = 1, atMs = Date.now()): boolean {
  if (typeof token !== 'string' && typeof token !== 'number') return false;
  const given = String(token).trim();
  if (!/^\d{6}$/.test(given)) return false;
  let key: Buffer;
  try {
    key = base32Decode(secretBase32);
  } catch {
    return false;
  }
  if (key.length === 0) return false;
  const now = Math.floor(atMs / 1000 / STEP_SECONDS);
  let matched = false;
  for (let step = now - window; step <= now + window; step++) {
    if (step < 0) continue;
    // Compare every candidate in constant time and keep going, so timing does not reveal which step matched.
    if (timingSafeEqual(Buffer.from(hotp(key, step)), Buffer.from(given))) matched = true;
  }
  return matched;
}

/** A new 160-bit secret (RFC 4226's recommended length) and the otpauth:// URI for the QR code. */
export function generateTotpSecret(account: string, issuer: string): { base32: string; otpauthUrl: string } {
  const base32 = base32Encode(randomBytes(20));
  const label = encodeURIComponent(`${issuer}:${account}`);
  const otpauthUrl = `otpauth://totp/${label}?secret=${base32}&issuer=${encodeURIComponent(issuer)}` +
    `&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
  return { base32, otpauthUrl };
}
