import { Request, Response } from 'express';
import { findUserByUsername, updateLastLogin } from '../models/user.js';
import { comparePassword, generateToken, credentialVersion, cookieSecure } from '../utils/auth.js';
import { logger } from '../utils/logger.js';
import { auditAs } from '../utils/audit.js';
import { pool } from '../config/database.js';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const speakeasy = require('speakeasy');

export async function login(req: Request, res: Response): Promise<void> {
  try {
    const { username, password, totpToken } = req.body;

    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required' });
      return;
    }

    const user = await findUserByUsername(username);

    if (!user) {
      auditAs(req, String(username).slice(0, 255), null, 'auth.login-failed', { reason: 'unknown user' });
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const isValidPassword = await comparePassword(password, user.password_hash);

    if (!isValidPassword) {
      auditAs(req, user.username, user.id, 'auth.login-failed', { reason: 'wrong password' });
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    // Check if 2FA is enabled for this user
    const [rows] = await pool.query(
      'SELECT totp_enabled, totp_secret FROM app_users WHERE id = ?',
      [user.id]
    );
    const users = rows as any[];
    const twoFAEnabled = users.length > 0 && (users[0].totp_enabled === 1 || users[0].totp_enabled === true);

    // If 2FA is enabled, verify the token
    if (twoFAEnabled) {
      if (!totpToken) {
        // Return response indicating 2FA is required
        res.json({
          requires2FA: true,
          message: '2FA code required'
        });
        return;
      }

      // Verify the TOTP token
      const verified = speakeasy.totp.verify({
        secret: users[0].totp_secret,
        encoding: 'base32',
        token: totpToken,
        window: 1
      });

      if (!verified) {
        auditAs(req, user.username, user.id, 'auth.login-failed', { reason: 'wrong 2FA code' });
        res.status(401).json({ error: 'Invalid 2FA code' });
        return;
      }
    }

    await updateLastLogin(user.id);
    auditAs(req, user.username, user.id, 'auth.login', { twoFactor: twoFAEnabled });

    const token = generateToken({
      userId: user.id,
      username: user.username,
      isAdmin: user.is_admin,
      credentialVersion: credentialVersion(user.password_hash),
    });

    res.cookie('auth_token', token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: cookieSecure(req),
      maxAge: 24 * 60 * 60 * 1000, // 24 hours
    });

    // Do NOT return the JWT in the response body — it's already set as an
    // HttpOnly cookie. Returning it lets the frontend stash it in localStorage,
    // which defeats the XSS-resistance the cookie was supposed to provide.
    res.json({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        isAdmin: user.is_admin,
      },
      // Surfaced only to the authenticated account it applies to — never to an
      // anonymous caller, which is how the old default-password banner leaked.
      mustChangePassword: !!user.must_change_password,
    });
  } catch (error) {
    logger.error('Login error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

export async function logout(req: Request, res: Response): Promise<void> {
  res.clearCookie('auth_token');
  res.json({ success: true });
}

export async function validateToken(req: Request, res: Response): Promise<void> {
  // If we reach here, the token is valid (middleware already validated it)
  res.json({ valid: true });
}
