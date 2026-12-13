import { randomBytes } from 'crypto';
import { chmodSync, writeFileSync } from 'fs';
import { logger } from '../utils/logger.js';

interface Deps {
  getAllUsers: () => Promise<Array<{ id: number; username: string; password_hash: string; must_change_password?: unknown }>>;
  hashPassword: (password: string) => Promise<string>;
  comparePassword: (password: string, hash: string) => Promise<boolean>;
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
  writePasswordFile?: (file: string, password: string) => void;
}

function writeOwnerOnly(file: string, password: string): void {
  writeFileSync(file, `${password}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

/**
 * Create the first administrator if none exists.
 *
 * The password is generated per installation rather than shared across every deployment, written to
 * an owner-only file that the installer prints, and the account must change it at first login. It
 * is never logged (the log redaction would mask it anyway). The file is written before the account
 * exists: if it cannot be written, no account is created whose password nobody could know, and the
 * next start tries again.
 */
export async function ensureInitialAdmin(file: string, deps: Deps): Promise<'created' | 'not-created' | 'exists'> {
  const write = deps.writePasswordFile ?? writeOwnerOnly;
  const users = await deps.getAllUsers();

  if (users.length === 0) {
    // base64url avoids shell- and copy-hostile characters while keeping ~128 bits
    const password = randomBytes(18).toString('base64url');
    try {
      write(file, password);
    } catch (err) {
      logger.error(`No administrator account was created: the generated password could not be saved to ${file} ` +
        `(${err instanceof Error ? err.message : String(err)}). Make the directory writable for the St0r service user and restart St0r.`);
      return 'not-created';
    }
    await deps.query(
      'INSERT INTO app_users (username, email, password_hash, is_admin, must_change_password) VALUES (?, ?, ?, ?, 1)',
      ['admin', 'admin@localhost', await deps.hashPassword(password), true]
    );
    logger.warn('='.repeat(72));
    logger.warn('First run — administrator account created');
    logger.warn('  username: admin');
    logger.warn(`  the generated password is in ${file} (readable by the St0r service user only;`);
    logger.warn('  the installer prints it). Delete the file once you have signed in.');
    logger.warn('You must change this password at first login.');
    logger.warn('='.repeat(72));
    return 'created';
  }

  // Existing installations created before generated passwords: if an account
  // still uses the old shared default, force a change at next login.
  for (const user of users) {
    if (user.must_change_password) continue;
    if (await deps.comparePassword('admin123', user.password_hash)) {
      await deps.query('UPDATE app_users SET must_change_password = 1 WHERE id = ?', [user.id]);
      logger.warn(`Account '${user.username}' still uses the old default password — a change is now required at next login.`);
    }
  }
  return 'exists';
}
