import { randomInt } from 'node:crypto';
import { ConnectError } from './index.ts';

const transitions: Record<string, string[]> = {
  pending_pairing: ['awaiting_local_approval', 'awaiting_remote_approval', 'failed'],
  awaiting_remote_approval: ['awaiting_local_approval', 'awaiting_network', 'failed'],
  awaiting_local_approval: ['awaiting_network', 'awaiting_second_approval', 'failed'],
  awaiting_second_approval: ['awaiting_network', 'failed'],
  awaiting_network: ['failed', 'testing'],
  testing: ['active', 'awaiting_network', 'failed', 'security_blocked'],
  active: ['revoked', 'security_blocked', 'suspended'],
  suspended: ['revoked', 'testing'],
  security_blocked: ['revoked', 'testing'],
  revoked: [],
  failed: [],
};
const security = new Set([
  'binding_mismatch', 'blocked_destination', 'certificate_invalid', 'certificate_name_mismatch',
  'destination_changed', 'identity_changed', 'invalid_signature', 'key_revoked',
  'peer_revoked', 'scope_withdrawn', 'security_blocked', 'source_not_authorised',
  'spki_mismatch',
]);
const availability = new Set([
  'deadline_exceeded', 'kill_switch_remote', 'rate_limit_unavailable', 'rate_limited',
  'replay_store_unavailable', 'server_error', 'transport_error', 'unavailable',
]);

export function transition(current: string, next: string, options: { killSwitch?: boolean; testPassed?: boolean } = {}) {
  if (!Object.hasOwn(transitions, current) || !transitions[current].includes(next))
    throw new ConnectError('invalid_transition', 'illegal state change', 409);
  if (options.killSwitch && ['testing', 'active'].includes(next)) throw new ConnectError('kill_switch', '', 503);
  if (next === 'active' && options.testPassed !== true) throw new ConnectError('invalid_transition', 'test required', 409);
  return next;
}

export function classifyFailure(code = '', status?: number) {
  if (security.has(code)) return 'security';
  if (['destination_policy_unavailable', 'key_unavailable', 'key_corrupt'].includes(code)) return 'local';
  if (availability.has(code) || (status && (status >= 500 || status === 408 || status === 429))) return 'availability';
  return code || (status && status >= 400) ? 'permanent' : 'availability';
}

export class Circuit {
  state: 'closed' | 'open' | 'half_open' = 'closed';
  step = -1;
  consecutiveFailures = 0;
  nextAttemptAt = 0;
  blocked = false;
}

export class ReconnectPolicy {
  mayCall(c: Circuit, now: number, { connectionState = 'active', killSwitch = false, probe = false } = {}) {
    if (c.blocked || killSwitch || connectionState !== 'active') return false;
    if (c.state === 'closed') return true;
    if (!probe || c.state !== 'open' || now < c.nextAttemptAt) return false;
    c.state = 'half_open';
    return true;
  }
  onSuccess(c: Circuit) {
    if (!c.blocked) Object.assign(c, new Circuit());
    return c;
  }
  onFailure(c: Circuit, now: number, code = '', status?: number) {
    const kind = classifyFailure(code, status);
    if (kind === 'security') {
      c.blocked = true;
      c.state = 'open';
      c.nextAttemptAt = Infinity;
    } else if (!c.blocked && (kind === 'availability' || c.state === 'half_open')) {
      const ladder = [10, 30, 60, 120, 300, 600, 900];
      c.step = Math.min(c.step + 1, ladder.length - 1);
      c.nextAttemptAt = now + ladder[c.step] * (0.8 + 0.4 * randomInt(2 ** 32) / 2 ** 32);
      if (++c.consecutiveFailures >= 3 || c.state === 'half_open') c.state = 'open';
    }
    return kind;
  }
}

export class Health {
  status = 'connected';
  transportFailures = 0;
  otherFailures = 0;
  passes = 0;
  lastSuccessAt?: number;
  history: [number,string,string][] = [];
  record(now: number, { ok, transport = false, fullPass = true, offlineAfter = 300 }: {
    ok: boolean; transport?: boolean; fullPass?: boolean; offlineAfter?: number;
  }) {
    const before = this.status;
    if (ok) {
      this.transportFailures = this.otherFailures = 0;
      this.lastSuccessAt = now;
      this.passes = fullPass ? this.passes + 1 : 0;
      if (this.passes >= 2) this.status = 'connected';
      else if (!fullPass && before === 'offline') this.status = 'degraded';
    } else {
      this.passes = 0;
      if (transport) {
        if (++this.transportFailures >= 3 || (this.lastSuccessAt !== undefined && now - this.lastSuccessAt >= offlineAfter))
          this.status = 'offline';
      } else if (++this.otherFailures >= 2 || before === 'offline') this.status = 'degraded';
    }
    if (before !== this.status) {
      this.history.push([Math.floor(now), before, this.status]);
      if (this.history.length > 100) this.history.shift();
    }
    return this.status;
  }
}
