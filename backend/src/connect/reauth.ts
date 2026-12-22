// Step-up re-authentication for Connect approvals: the signed-in administrator re-enters their password, and their
// 2FA code when 2FA is on. Uses the same checks as sign-in (controllers/auth.ts).
import { pool } from '../config/database.js';
import { comparePassword } from '../utils/auth.js';
import { verifyTotp } from '../utils/totp.js';

export async function checkPassword(userId: number, password: unknown, totpToken: unknown): Promise<boolean> {
  if (!Number.isSafeInteger(userId) || typeof password !== 'string' || !password || password.length > 1024) return false;
  const [rows] = await pool.query('SELECT password_hash, totp_enabled, totp_secret, is_admin, is_active FROM app_users WHERE id = ?', [userId]);
  const u = (rows as any[])[0];
  if (!u || !u.is_admin || u.is_active === 0) return false;
  if (!(await comparePassword(password, u.password_hash))) return false;
  if (u.totp_enabled === 1 || u.totp_enabled === true) return verifyTotp(u.totp_secret, totpToken, 1);
  return true;
}
