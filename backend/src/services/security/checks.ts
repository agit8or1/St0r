/**
 * The Security Center's checks (SEC-19): pure functions from collected facts to results, so every state can be
 * tested without a server. A fact that could not be read gives "unknown", never "ok". "attention" is kept for a problem
 * St0r observed: what it can never see, or a choice that can be right, is "manual".
 */
import type { AccountFact, Check, CheckState, CustomerHealth, EndpointFact, Facts, Observed, Severity } from './types.js';

export const LIMITS = { staleAccountDays: 90, staleKeyDays: 90, backupDays: 7, drillDays: 90, dumpDays: 30, replicationHours: 48, certDays: 30, updateDays: 3 };
const DAY = 86_400_000;

type Finding = { state: CheckState; severity?: Severity; observed: string; affected?: string[] };
type Definition = Pick<Check, 'id' | 'area' | 'title' | 'severity' | 'scope' | 'reason' | 'steps' | 'verify' | 'rollback'>;
type Rule = Definition & { evaluate: (f: Facts, now: number) => Finding };

const ok = (observed: string): Finding => ({ state: 'ok', observed });
const attention = (observed: string, affected: string[] = [], severity?: Severity): Finding => ({ state: 'attention', observed, affected, severity });
const unknown = (observed: string, affected: string[] = []): Finding => ({ state: 'unknown', observed, affected });
/** Not a finding: only the administrator can tell whether this is right. */
const manual = (observed: string, affected: string[] = []): Finding => ({ state: 'manual', observed, affected });
const notApplicable = (observed: string): Finding => ({ state: 'not_applicable', observed });

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const days = (from: number, now: number) => Math.floor((now - from) / DAY);
const names = (list: { name: string }[]) => list.map((x) => x.name);

/** Judge a fact when it was read; otherwise say why it is unknown. */
function when<T>(fact: Observed<T>, judge: (value: T) => Finding): Finding {
  return fact.ok ? judge(fact.value) : unknown(`${fact.error}.`);
}

const NO_CHANGE = 'Nothing to undo: this check only reads.';

const access: Rule[] = [
  {
    id: 'admin-mfa', area: 'access', title: 'Two-factor authentication for administrators', severity: 'high',
    scope: 'Active administrator accounts',
    reason: 'An administrator can read, restore and delete every backup. With a password alone, one leaked password is enough.',
    steps: ['Each administrator signs in and opens Profile.', 'Choose Enable 2FA, scan the code and enter one code to confirm.'],
    verify: 'Recheck: every administrator is counted as protected. Sign out and in again: St0r asks for a code.',
    rollback: 'Profile → Disable 2FA, with a current code. If the authenticator is lost, follow docs/security/hardening.md (Lost authenticator).',
    evaluate: (f) => when(f.accounts, (all) => {
      const admins = all.filter((a) => a.admin);
      const without = admins.filter((a) => !a.mfa);
      const seen = `${admins.length - without.length} of ${plural(admins.length, 'administrator')} use two-factor authentication`;
      return without.length ? attention(seen, without.map((a) => a.username)) : ok(seen);
    }),
  },
  {
    id: 'user-mfa', area: 'access', title: 'Two-factor authentication for read-only accounts', severity: 'medium',
    scope: 'Active accounts without administrator rights',
    reason: 'A read-only account can still download files, image backups and endpoint installers of the customers assigned to it.',
    steps: ['Ask each user to open Profile and choose Enable 2FA.'],
    verify: 'Recheck: the count of protected accounts rises.', rollback: 'Profile → Disable 2FA, with a current code.',
    evaluate: (f) => when(f.accounts, (all) => {
      const users = all.filter((a) => !a.admin);
      if (!users.length) return notApplicable('There are no read-only accounts');
      const without = users.filter((a) => !a.mfa);
      const seen = `${users.length - without.length} of ${plural(users.length, 'read-only account')} use two-factor authentication`;
      return without.length ? attention(seen, without.map((a) => a.username)) : ok(seen);
    }),
  },
  {
    id: 'stale-accounts', area: 'access', title: 'Accounts nobody uses', severity: 'medium',
    scope: `Active accounts with no sign-in for ${LIMITS.staleAccountDays} days`,
    reason: 'An unused account keeps its access, and nobody notices when someone else signs in with it.',
    steps: ['Confirm with the owner that the account is no longer needed.', 'Delete it under Users. Its audit history is kept.'],
    verify: 'Recheck: the account is no longer listed.', rollback: 'Create the account again under Users and assign its customers.',
    evaluate: (f, now) => when(f.accounts, (all) => {
      const last = (a: AccountFact) => (a.lastLogin ?? a.created)?.getTime() ?? now;
      const stale = all.filter((a) => days(last(a), now) >= LIMITS.staleAccountDays);
      const admins = stale.filter((a) => a.admin).length;
      if (!stale.length) return ok(`All ${plural(all.length, 'active account')} signed in within ${LIMITS.staleAccountDays} days`);
      return attention(`${plural(stale.length, 'account')} unused for ${LIMITS.staleAccountDays} days or more, ${admins} with administrator rights`,
        stale.map((a) => a.username), admins ? 'high' : 'medium');
    }),
  },
  {
    id: 'privileged-accounts', area: 'access', title: 'Administrator accounts', severity: 'info',
    scope: 'Active accounts with administrator rights',
    reason: 'St0r has two roles. An administrator is not limited to a customer, so this list should hold only people who run the backup service.',
    steps: ['Compare the list with the people who should run the backup service.', 'Remove administrator rights from the others under Users.'],
    verify: 'Recheck: the list matches your own record.', rollback: 'Give the rights back under Users.',
    evaluate: (f) => when(f.accounts, (all) => {
      const admins = all.filter((a) => a.admin);
      return { ...ok(`${plural(admins.length, 'administrator')} among ${plural(all.length, 'active account')}`), affected: admins.map((a) => a.username) };
    }),
  },
  {
    id: 'spanning-accounts', area: 'access', title: 'Read-only accounts that see several customers', severity: 'low',
    scope: 'Customer assignments of read-only accounts',
    reason: 'An account assigned to more than one customer sees the endpoints and backups of all of them.',
    steps: ['Check that each listed account is meant to see all its customers.', 'Remove the assignments that are not needed under Users.'],
    verify: 'Sign in as the user, or recheck. A removed assignment takes effect within 15 seconds.', rollback: 'Assign the customer again under Users.',
    evaluate: (f) => when(f.accounts, (all) => {
      const users = all.filter((a) => !a.admin);
      if (!users.length) return notApplicable('There are no read-only accounts');
      const wide = users.filter((a) => a.customers > 1);
      return wide.length ? manual(`${plural(wide.length, 'read-only account')} assigned to more than one customer`, wide.map((a) => a.username))
        : ok('Every read-only account is limited to one customer or none');
    }),
  },
  {
    id: 'unassigned-endpoints', area: 'access', title: 'Endpoints without a customer', severity: 'low',
    scope: 'Endpoints known to UrBackup, compared with the customer assignments',
    reason: 'Only administrators see an unassigned endpoint, so its customer cannot notice that its backups fail.',
    steps: ['Open Customers and assign each listed endpoint, or confirm it is internal.'],
    verify: 'Recheck: the endpoint is no longer listed.', rollback: 'Remove the assignment under Customers.',
    evaluate: (f) => when(f.endpoints, (all) => {
      const free = all.filter((e) => !e.customer);
      if (!all.length) return notApplicable('UrBackup has no endpoints yet');
      if (free.length === all.length) return notApplicable('Customers are not used on this installation');
      return free.length ? manual(`${free.length} of ${plural(all.length, 'endpoint')} have no customer`, names(free))
        : ok(`All ${plural(all.length, 'endpoint')} belong to a customer`);
    }),
  },
  {
    id: 'stale-keys', area: 'access', title: 'Agent keys and connected applications nobody uses', severity: 'medium',
    scope: `Remote agent keys and approved connections without contact for ${LIMITS.staleKeyDays} days`,
    reason: 'An agent key can restart services and start updates on its server. A forgotten one keeps that power.',
    steps: ['Under Servers, remove servers that no longer exist.', 'Under Settings → Integrations, revoke connections that are no longer used.'],
    verify: 'Recheck: the entry is gone. On the remote server, check that the agent service is removed as well.',
    rollback: 'Install the agent again, or pair the application again. Both create new keys.',
    evaluate: (f, now) => when(f.credentials, (all) => {
      if (!all.length) return notApplicable('No agent keys or connected applications are stored');
      const stale = all.filter((c) => days((c.lastUsed ?? c.created)?.getTime() ?? now, now) >= LIMITS.staleKeyDays);
      return stale.length ? attention(`${stale.length} of ${plural(all.length, 'credential')} unused for ${LIMITS.staleKeyDays} days or more`, stale.map((c) => `${c.kind}: ${c.name}`))
        : ok(`${plural(all.length, 'credential')}, all used within ${LIMITS.staleKeyDays} days`);
    }),
  },
];

const exposure: Rule[] = [
  {
    id: 'https', area: 'exposure', title: 'Encrypted connections to St0r', severity: 'critical',
    scope: "St0r's own web address, checked from this server",
    reason: 'Over plain HTTP, passwords and backup contents can be read on the network.',
    steps: ['Run install.sh with --self-signed, --domain or --cert on this server.', 'Open St0r at its https:// address.'],
    verify: 'Recheck, and open the http:// address: it must redirect to https://.',
    rollback: 'The installer keeps a copy of the web server configuration it replaces. Restore it and reload nginx.',
    evaluate: (f) => when(f.transport, (t) => {
      if (!t.httpsRequired) return attention(`Plain HTTP is accepted (mode: ${t.mode})`);
      if (!t.bindLoopback && !t.trustedProxies) return attention('The backend listens on the network without a list of trusted proxies');
      const bad = t.issues.filter((i) => i.level === 'critical').map((i) => i.code);
      return bad.length ? attention(`HTTPS is required, but there are problems: ${bad.join(', ')}`) : ok(`HTTPS is required (mode: ${t.mode})`);
    }),
  },
  {
    id: 'certificate', area: 'exposure', title: 'HTTPS certificate', severity: 'high',
    scope: 'The certificate visitors receive, checked at start and every 12 hours',
    reason: 'When a certificate expires, browsers warn and people learn to click through the warning.',
    steps: ["For Let's Encrypt: certbot renew.", 'For your own certificate: run install.sh with --cert and --key.'],
    verify: 'Recheck: the days left rise.', rollback: 'Run install.sh with the previous certificate files.',
    evaluate: (f) => when(f.transport, (t) => {
      if (t.daysLeft === null) return t.mode === 'development' ? notApplicable('Development mode has no certificate') : unknown('No certificate could be read');
      const left = `${plural(t.daysLeft, 'day')} left`;
      if (t.daysLeft < LIMITS.certDays) return attention(left, [], t.daysLeft < 7 ? 'critical' : 'high');
      if (t.nameMatches === false) return attention(`${left}, but it does not cover the name St0r is reached at`);
      if (t.trusted) return ok(`${left}, trusted by this server`);
      return attention(`${left}, ${t.selfSigned ? 'self-signed: browsers warn until it is trusted' : 'not trusted by this server'}`, [], 'low');
    }),
  },
  {
    id: 'urbackup-web', area: 'exposure', title: "UrBackup's own web interface", severity: 'high',
    scope: "UrBackup's web port on this server: its password and the addresses it listens on",
    reason: "St0r's accounts, customer limits and audit log do not apply to UrBackup's own interface. Without a password, anyone who reaches it over the network controls every backup.",
    steps: ["Set an administrator password in UrBackup, then the same one in St0r's UrBackup settings.",
      "Block UrBackup's web port in the firewall for everything except this server. Leave the client ports open."],
    verify: 'From another computer, open the UrBackup web port: it must not answer. Then recheck, and confirm St0r still lists endpoints.',
    rollback: 'Remove the firewall rule, or clear the password in both places.',
    evaluate: (f) => when(f.urbackup, ({ withoutPassword }) => {
      const password = withoutPassword ? 'No password is set' : 'A password is set';
      // Only programs and accounts on this server reach a local address, and St0r itself uses it that way.
      if (!f.host.ok || !f.host.value.urbackupWebListeners.length) return unknown(`${password}; the listening addresses could not be read`);
      const open = f.host.value.urbackupWebListeners.some((a) => a !== '::1' && !a.startsWith('127.'));
      if (!open) return ok(`It answers on this server only, not on the network. ${password}`);
      const seen = `${password}, and it listens on the network. St0r cannot see firewall rules`;
      return withoutPassword ? attention(seen) : manual(seen);
    }),
  },
  {
    id: 'cors', area: 'exposure', title: 'Calls from other websites', severity: 'medium',
    scope: 'The cross-origin setting of the St0r API',
    reason: "Unlocked, any website open in a signed-in user's browser can call the St0r API as that user.",
    steps: ['Settings: turn on Lock CORS.', 'List sites that really need it in CORS_ALLOWED_ORIGINS.'],
    verify: 'Recheck: the state is locked.', rollback: 'Turn Lock CORS off again.',
    evaluate: (f) => (f.env.corsLocked ? ok('Locked') : attention('Unlocked: every website is allowed')),
  },
  {
    id: 'service-account', area: 'exposure', title: "The service account's rights", severity: 'high',
    scope: "The operating system account St0r runs as, its groups, and the owner of the root helper",
    reason: 'If St0r is broken into, the attacker gets the rights of this account. It always includes writing to UrBackup and reading backups.',
    steps: ['Run the latest install.sh: it creates the st0r account and the restricted helper.', 'Remove the account from administrator groups (gpasswd -d).'],
    verify: 'Recheck, then restart St0r and open an endpoint\'s files to confirm that backups can still be read.',
    rollback: 'Add the group again (usermod -aG) and restart St0r.',
    evaluate: (f) => when(f.host, (h) => {
      if (h.uid === 0) return attention('St0r runs as root', [], 'critical');
      if (h.helperOwner !== null && (h.helperOwner !== 0 || (h.helperMode! & 0o022))) return attention('The root helper can be changed by accounts other than root', [], 'critical');
      if (h.adminGroups.length) return attention(`The account is in ${plural(h.adminGroups.length, 'administrator group')}`, h.adminGroups);
      return h.helperOwner === null ? unknown('Not root and in no administrator group, but the root helper is not installed')
        : ok('Not root, in no administrator group; root actions go through the root-owned helper');
    }),
  },
];

const keys: Rule[] = [
  {
    id: 'encryption-key', area: 'keys', title: 'Encryption key for stored credentials', severity: 'high',
    scope: 'APP_SECRET_KEY, tested against every encrypted credential in the database',
    reason: 'It protects SSH keys, agent keys and hypervisor tokens. If it is lost, those credentials cannot be read again.',
    steps: ['Set APP_SECRET_KEY to 64 hexadecimal characters if it is missing.', 'Enter credentials again that can no longer be read.',
      'Keep a copy of backend/.env away from this server and away from the database backups.'],
    verify: 'Recheck: no credential is unreadable.', rollback: 'Put the previous APP_SECRET_KEY back and restart St0r.',
    evaluate: (f) => {
      if (!f.env.appKeyValid) return attention('The key is missing or not 64 hexadecimal characters');
      return when(f.secrets, (s) => (s.undecryptable ? attention(`${s.undecryptable} of ${plural(s.stored, 'stored credential')} cannot be read with this key`)
        : ok(s.stored ? `The key is set and reads all ${plural(s.stored, 'stored credential')}` : 'The key is set; no credential is stored yet')));
    },
  },
  {
    id: 'plaintext-secrets', area: 'keys', title: 'Alert channels with readable credentials', severity: 'medium',
    scope: 'E-mail passwords and webhook addresses of the replication alert channels',
    reason: 'These are stored readable in the database, so they are also in every database backup.',
    steps: ['Use a mail account that can only send, and a webhook address that can only post.', 'Use https:// webhook addresses.', 'Protect database backups like passwords.'],
    verify: 'Send a test alert, then recheck.', rollback: 'Enter the previous channel settings again under Replication.',
    evaluate: (f) => when(f.secrets, (s) => {
      if (!s.plaintextChannels) return notApplicable('No alert channel stores a password or webhook address');
      const seen = `${plural(s.plaintextChannels, 'channel')} with a readable password or address`;
      return s.insecureWebhooks ? attention(`${seen}; ${s.insecureWebhooks} without HTTPS`) : manual(`${seen}. St0r always stores them this way`);
    }),
  },
  {
    id: 'config-file', area: 'keys', title: "Protection of St0r's configuration file", severity: 'high',
    scope: 'Permissions of backend/.env, the session key length and the first-run password file',
    reason: 'The file holds the database password, the encryption key and the key that signs sessions. Whoever reads it can sign in as anyone.',
    steps: ['chmod 640 backend/.env, owned by the service account.', 'Delete initial-admin-password.txt after the first sign-in.'],
    verify: 'Recheck, and confirm St0r still starts.', rollback: 'Restore the previous permissions.',
    evaluate: (f) => when(f.host, (h) => {
      const bad = [
        h.envMode !== null && (h.envMode & 0o007) ? 'other accounts can read backend/.env' : '',
        h.firstPasswordFile ? 'the first-run password file still exists' : '',
        f.env.jwtLength < 32 ? 'the session key is shorter than 32 characters' : '',
      ].filter(Boolean);
      if (bad.length) return attention(bad.join('; '));
      return h.envMode === null ? unknown('backend/.env was not found where the installer puts it') : ok(`Permissions ${h.envMode.toString(8)}, session key ${f.env.jwtLength} characters`);
    }),
  },
];

const software: Rule[] = [
  {
    id: 'versions', area: 'software', title: 'Installed versions', severity: 'info', scope: 'St0r, its packages, Node.js and UrBackup on this server',
    reason: 'Only the latest St0r release gets security fixes. This page makes no outside request, so it does not know whether a newer version exists.',
    steps: ['About → Check for Updates compares with the latest release.', 'Read the security advisories linked in SECURITY.md.'],
    verify: 'About shows the installed and the latest version.', rollback: 'A failed update restores the previous version by itself.',
    evaluate: (f) => when(f.software, (s) => manual(`St0r ${s.st0r}, Node.js ${s.node}, UrBackup ${s.urbackup ?? 'unknown'}, ${s.dependencies ?? 'unknown number of'} server packages. Whether these are current is not checked here`)),
  },
  {
    id: 'urbackup-updates', area: 'software', title: 'Automatic UrBackup updates', severity: 'medium', scope: 'The nightly UrBackup package update St0r runs on this server, and its last result',
    reason: "UrBackup receives connections from endpoints, so its fixes matter as much as St0r's.",
    steps: ['About: turn on automatic UrBackup updates, or install updates yourself.', 'If the last update failed, read its result here and on the About page.',
      "Without a package source for UrBackup: on Debian 12 and 13, add UrBackup's on the About page. Elsewhere, install the new version from UrBackup's website by hand."],
    verify: 'Recheck, and look at the last result on the About page the next day.', rollback: 'Turn it off again on the same page.',
    evaluate: (f, now) => {
      if (f.env.autoUpdate === null) return unknown('The setting could not be read');
      if (!f.env.autoUpdate) return manual('Off: someone has to install UrBackup updates');
      const last = f.env.lastUpdate;
      if (!last) return ok('On; it has not run yet');
      if (last.at && days(last.at.getTime(), now) >= LIMITS.updateDays) return attention(`On, but it last ran ${days(last.at.getTime(), now)} days ago`);
      // The result can quote apt, so it is shown with the names, not in a report without them.
      if (last.result.startsWith('FAILED')) return attention('On, but the last run did not leave UrBackup up to date', [last.result]);
      if (last.result.startsWith('SKIPPED')) return manual('On, but the last run was skipped because backups were running. Choose a quieter hour if this happens often');
      return ok('On; the last run succeeded');
    },
  },
];

const active = (e: EndpointFact) => !e.disabled && !(e.fileOff && e.imageOff);
const newest = (e: EndpointFact) => Math.max(e.lastFile ?? 0, e.lastImage ?? 0);
const overdue = (e: EndpointFact, now: number) => active(e) && now - newest(e) > LIMITS.backupDays * DAY;
const failing = (e: EndpointFact) => active(e) && ((!e.fileOff && e.lastFile !== null && !e.fileOk) || (!e.imageOff && e.lastImage !== null && !e.imageOk));

const backups: Rule[] = [
  {
    id: 'urbackup-reachable', area: 'backups', title: 'UrBackup answers', severity: 'critical', scope: "UrBackup's interface, as St0r is configured to reach it",
    reason: 'Without it, St0r shows old data and cannot start backups or restores.',
    steps: ['Check the service: systemctl status urbackupsrv.', 'Compare URBACKUP_API_URL in backend/.env with the address UrBackup uses.'],
    verify: 'Recheck: UrBackup answers.', rollback: NO_CHANGE,
    evaluate: (f) => (f.urbackup.ok ? ok('UrBackup answered') : attention(`${f.urbackup.error}`)),
  },
  {
    id: 'backup-age', area: 'backups', title: 'Age of the newest backup', severity: 'high', scope: `Endpoints with backups turned on; the limit is ${LIMITS.backupDays} days`,
    reason: 'Everything changed since the newest backup is lost when the endpoint is lost.',
    steps: ['Open each listed endpoint and check that it is online.', 'Start a backup and read its log.', 'Disable endpoints that are retired.'],
    verify: 'Recheck after the backup finishes.', rollback: NO_CHANGE,
    evaluate: (f, now) => when(f.endpoints, (all) => {
      const used = all.filter(active);
      if (!used.length) return notApplicable('No endpoint has backups turned on');
      const late = used.filter((e) => overdue(e, now));
      return late.length ? attention(`${late.length} of ${plural(used.length, 'endpoint')} have no backup from the last ${LIMITS.backupDays} days`, names(late))
        : ok(`All ${plural(used.length, 'endpoint')} have a backup from the last ${LIMITS.backupDays} days`);
    }),
  },
  {
    id: 'failed-backups', area: 'backups', title: 'Failed backups', severity: 'high', scope: 'The result of the last backup of each kind, as UrBackup reports it',
    reason: 'A failing backup keeps the older one, which gets older every day.',
    steps: ['Open the endpoint, then its last log.', 'Fix the cause and start a new backup.'],
    verify: 'Recheck after the new backup finishes.', rollback: NO_CHANGE,
    evaluate: (f) => when(f.endpoints, (all) => {
      const bad = all.filter(failing);
      if (!all.some(active)) return notApplicable('No endpoint has backups turned on');
      return bad.length ? attention(`${plural(bad.length, 'endpoint')} whose last backup failed`, names(bad)) : ok('No endpoint reports a failed last backup');
    }),
  },
  {
    id: 'retention', area: 'backups', title: 'How long backups are kept', severity: 'medium', scope: "UrBackup's server-wide retention. Groups and endpoints can differ and are not listed",
    reason: 'A minimum above its maximum stops cleanup until the disk is full. Keeping a single full backup leaves nothing to go back to when it is damaged.',
    steps: ['Settings → Backup Defaults: keep at least two full backups, with every minimum below its maximum.'],
    verify: 'Recheck: the values are as you set them.', rollback: 'Enter the previous values shown here. Backups that cleanup deleted do not come back.',
    evaluate: (f) => when(f.retention, (r) => {
      const seen = `Full file backups ${r.min_file_full ?? '?'}–${r.max_file_full ?? '?'}, incremental ${r.min_file_incr ?? '?'}–${r.max_file_incr ?? '?'}; full images ${r.min_image_full ?? '?'}–${r.max_image_full ?? '?'}, incremental ${r.min_image_incr ?? '?'}–${r.max_image_incr ?? '?'}`;
      const crossed = ['file_incr', 'file_full', 'image_incr', 'image_full'].filter((k) => r[`min_${k}`] > r[`max_${k}`]);
      if (crossed.length) return attention(`${seen}. A minimum is above its maximum`, [], 'high');
      return r.max_file_full < 2 ? attention(`${seen}. Only one full file backup is kept`) : ok(seen);
    }),
  },
  {
    id: 'offsite-copy', area: 'backups', title: 'Copy on another server', severity: 'high', scope: 'Replication targets St0r manages. Copies made by other tools are not visible here',
    reason: 'Whoever controls this server, or a fire next to it, can destroy the only copy.',
    steps: ['Replication: add a standby server in another place and turn replication on.'],
    verify: 'Run replication once, then run a recovery drill from that copy.', rollback: 'Turn replication off. The copy stays on the standby.',
    evaluate: (f, now) => when(f.replication, (r) => {
      const on = r.targets.filter((t) => t.enabled);
      if (r.enabled && !on.length) return attention('Replication is on, but no target is turned on: nothing is copied');
      if (!r.enabled) return manual('Replication is off. St0r cannot see copies made by other tools');
      const late = on.filter((t) => !t.lastSuccess || now - t.lastSuccess.getTime() > LIMITS.replicationHours * 3_600_000);
      return late.length ? attention(`${late.length} of ${plural(on.length, 'target')} without a successful run in ${LIMITS.replicationHours} hours`, names(late))
        : ok(`${plural(on.length, 'target')}, all replicated within ${LIMITS.replicationHours} hours`);
    }),
  },
  {
    id: 'storage-protection', area: 'backups', title: 'Protection of backups against deletion', severity: 'high', scope: 'Immutability and snapshots of the backup storage and of the standby',
    reason: 'St0r can delete local backups, and its replication login can delete the copy. Only a limit set outside St0r stops an attacker who controls this server.',
    steps: ['On the standby, take snapshots with an account this server does not have.', 'Give replication a login of its own instead of root.', 'Record how you tested it as an exception here, with an owner and an end date.'],
    verify: 'With the replication login, try to delete a test snapshot on the standby. It must be refused.', rollback: 'Remove the snapshot schedule on the standby.',
    evaluate: (f) => when(f.replication, (r) => {
      const asRoot = r.targets.filter((t) => t.enabled && t.rootLogin);
      if (asRoot.length) return attention(`${plural(asRoot.length, 'target')} replicated with a root login, which can delete the copy and its snapshots`, names(asRoot));
      return manual('St0r cannot see snapshot or immutability settings of the storage. Do not assume that backups cannot be deleted');
    }),
  },
  {
    id: 'database-backup', area: 'backups', title: "Backup of St0r's own database", severity: 'medium', scope: "Database backups made from St0r's settings, on this server",
    reason: 'The database holds accounts, customers, replication and drill settings, and the audit log. St0r makes these backups only when asked.',
    steps: ['Dashboard → server settings → Configuration Backup: create one and store a copy elsewhere.', 'If a file is readable by other accounts: restart St0r, which makes the files in this folder private, or use chmod 600.'],
    verify: 'Recheck. To prove it, load the file into a separate MariaDB and compare the row counts.', rollback: 'Delete the file on the same page.',
    evaluate: (f, now) => when(f.dbBackups, (b) => {
      if (b.newest === null) return attention('There is no database backup');
      const age = days(b.newest, now);
      if (b.readableByOthers) return attention(`${plural(b.readableByOthers, 'file')} readable by every account on this server; the newest is ${plural(age, 'day')} old`);
      return age > LIMITS.dumpDays ? attention(`The newest is ${plural(age, 'day')} old`, [], 'low') : ok(`${plural(b.count, 'backup')}; the newest is ${plural(age, 'day')} old`);
    }),
  },
];

const recoveredAt = (f: Facts, e: { name: string }) => (f.recoveries.ok ? f.recoveries.value.get(e.name.toLowerCase())?.getTime() ?? null : null);
const recovered = (f: Facts, e: { name: string }, now: number) => {
  const at = recoveredAt(f, e);
  return at !== null && now - at <= LIMITS.drillDays * DAY;
};

const recovery: Rule[] = [{
  id: 'verified-recovery', area: 'recovery', title: 'Recovery that was actually tested', severity: 'high',
  scope: `Recovery drills that restored real data and passed in the last ${LIMITS.drillDays} days. Simulations and manual restores do not count`,
  reason: 'A finished backup or an accepted restore request does not prove that data comes back. A drill restores one chosen file, or boots one image, and checks it.',
  steps: ['Recovery Drills: register a canary file, or a test hypervisor for images.', 'Schedule a drill for each important endpoint.'],
  verify: 'Run the drill now and open its report. It must say passed and name the backup it used.', rollback: 'Delete the drill. It writes only to temporary storage and cleans up after itself.',
  evaluate: (f, now) => when(f.endpoints, (all) => when(f.recoveries, (tested) => {
    const used = all.filter(active);
    if (!used.length) return notApplicable('No endpoint has backups turned on');
    const without = used.filter((e) => !recovered(f, e, now));
    // Drills are optional. Once an endpoint has one, a failed or outdated drill is a finding.
    const lapsed = without.filter((e) => tested.has(e.name.toLowerCase()));
    const last = Math.max(0, ...used.map((e) => recoveredAt(f, e) ?? 0));
    const seen = `${used.length - without.length} of ${plural(used.length, 'endpoint')} have a passed drill from the last ${LIMITS.drillDays} days; ${last ? `the newest is ${plural(days(last, now), 'day')} old` : 'none has ever passed one'}`;
    if (lapsed.length) return attention(`${seen}. ${plural(lapsed.length, 'endpoint')} with a failed or outdated drill`, names(lapsed));
    return without.length ? manual(seen, names(without)) : ok(seen);
  })),
}];

const auditing: Rule[] = [
  {
    id: 'audit-health', area: 'audit', title: 'Audit log is being written', severity: 'high', scope: 'The audit table in the database, and failed writes since St0r started',
    reason: 'Without it, nobody can tell who restored, downloaded or deleted something.',
    steps: ['Check that the database has free space.', 'Read the service journal: events are written there first.'],
    verify: 'Sign out and in again, then recheck: the newest entry is from just now.', rollback: NO_CHANGE,
    evaluate: (f) => when(f.audit, (a) => {
      if (a.failedSinceStart) return attention(`${plural(a.failedSinceStart, 'event')} since start could not be stored in the database. The service journal has them`);
      if (!a.newest) return attention('The audit log is empty');
      return ok(`${plural(a.lastDay, 'event')} in the last day; the oldest is from ${a.oldest!.toISOString().slice(0, 10)}`);
    }),
  },
  {
    id: 'audit-copy', area: 'audit', title: 'Audit log outside this server', severity: 'medium', scope: 'Forwarding of the service journal to another system',
    reason: 'An attacker who controls this server or its database can change or delete the audit log. St0r neither signs it nor limits how long it is kept.',
    steps: ['Forward the urbackup-gui journal to a log server that this server cannot change.', 'Or export the audit log as CSV regularly and store it elsewhere.'],
    verify: 'Sign in to St0r and find the event on the log server.', rollback: 'Remove the forwarding rule.',
    evaluate: () => manual('St0r cannot see whether the journal is forwarded'),
  },
  {
    id: 'alerts', area: 'audit', title: 'Alerts reach someone', severity: 'medium', scope: 'Enabled alert rules and the delivery settings they need',
    reason: 'A rule without working delivery is only visible to someone who opens the Alerts page.',
    steps: ['Settings → Email & Alerts: enter a mail server or Pushover.', 'Alerts: send a test for each rule.'],
    verify: 'The test message arrives. St0r does not check that by itself.', rollback: 'Turn the channel off again.',
    evaluate: (f) => when(f.alerts, (a) => {
      if (!a.rules) return attention('No alert rule is turned on');
      const missing = [a.wantsMail && !a.mailReady ? 'e-mail' : '', a.wantsPushover && !a.pushoverReady ? 'Pushover' : ''].filter(Boolean);
      if (missing.length) return attention(`${plural(a.rules, 'rule')} on, but ${missing.join(' and ')} is not set up`);
      return a.wantsMail || a.wantsPushover ? ok(`${plural(a.rules, 'rule')} on, with delivery set up`) : attention(`${plural(a.rules, 'rule')} on, none sends a message`);
    }),
  },
];

export const RULES: readonly Rule[] = [...access, ...exposure, ...keys, ...software, ...backups, ...recovery, ...auditing];
export const CHECK_IDS: ReadonlySet<string> = new Set(RULES.map((r) => r.id));

export function runChecks(facts: Facts, now = Date.now()): Check[] {
  return RULES.map(({ evaluate, ...definition }) => {
    const { severity, affected = [], ...found } = evaluate(facts, now);
    return { ...definition, ...found, affected, severity: severity ?? definition.severity };
  });
}

/** Backup and recovery per customer: the managed-customer view, kept apart from the installation's own checks. */
export function customerHealth(facts: Facts, now = Date.now()): CustomerHealth[] {
  if (!facts.endpoints.ok) return [];
  const groups = new Map<string, EndpointFact[]>();
  for (const e of facts.endpoints.value) if (e.customer) groups.set(e.customer, [...(groups.get(e.customer) ?? []), e]);
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => ({
    name, endpoints: list.length, overdue: list.filter((e) => overdue(e, now)).length,
    failing: list.filter(failing).length, recovered: list.filter((e) => recovered(facts, e, now)).length,
  }));
}
