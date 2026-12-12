import type { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import { createHmac, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { httpsRequired, transportConfig } from './transport.js';

const FALLBACK_SECRET = 'change-this-secret-in-production';
if (!process.env.JWT_SECRET || process.env.JWT_SECRET === FALLBACK_SECRET) {
  throw new Error('[Auth] CRITICAL: JWT_SECRET is not set or is the insecure default. Set a strong secret in backend/.env');
}
const JWT_SECRET = process.env.JWT_SECRET;
const SALT_ROUNDS = 10;

export async function hashPassword(password: string): Promise<string> {
  return await bcrypt.hash(password, SALT_ROUNDS);
}

export async function comparePassword(
  password: string,
  hash: string
): Promise<boolean> {
  return await bcrypt.compare(password, hash);
}

export interface JWTPayload {
  userId: number;
  username: string;
  isAdmin: boolean;
  credentialVersion: string;
}

export function generateToken(payload: JWTPayload): string {
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: '24h',
  });
}

export function verifyToken(token: string): JWTPayload {
  return jwt.verify(token, JWT_SECRET) as JWTPayload;
}

/** A keyed fingerprint invalidates existing sessions after any password reset. */
export function credentialVersion(passwordHash: string): string {
  return createHmac('sha256', JWT_SECRET).update(passwordHash).digest('hex');
}

export function matchesCredentialVersion(version: unknown, passwordHash: string): boolean {
  if (typeof version !== 'string' || !/^[a-f0-9]{64}$/.test(version)) return false;
  return timingSafeEqual(Buffer.from(version, 'hex'), Buffer.from(credentialVersion(passwordHash), 'hex'));
}

/**
 * Whether the session cookie gets the Secure flag (SEC-11).
 * Production (anything but explicit development mode or the legacy plain-HTTP
 * allowance) always sets it; COOKIE_SECURE=false is ignored there. Otherwise:
 *   COOKIE_SECURE=true   always
 *   COOKIE_SECURE=false  never
 *   unset / auto         when this request arrived over HTTPS (X-Forwarded-Proto
 *                        from nginx or a trusted proxy, see utils/transport.ts)
 */
export function cookieSecure(req: Request): boolean {
  if (httpsRequired(transportConfig(process.env))) return true;
  const setting = (process.env.COOKIE_SECURE ?? 'auto').trim().toLowerCase();
  if (setting === 'true') return true;
  if (setting === 'false') return false;
  return req.secure;
}

/**
 * Start a session for this account: a signed token in the HttpOnly auth_token
 * cookie. Its credential version ties it to the current password hash, so a
 * password change ends every session started before it.
 */
export function startSession(req: Request, res: Response,
  user: { id: number; username: string; is_admin: boolean | number; password_hash: string }): void {
  const token = generateToken({
    userId: user.id,
    username: user.username,
    isAdmin: !!user.is_admin,
    credentialVersion: credentialVersion(user.password_hash),
  });
  res.cookie('auth_token', token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: cookieSecure(req),
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
  });
}
