import type { SecurityCheck } from '../types/security';

export const STATE_LABELS = { attention: 'Needs attention', unknown: 'Unknown', manual: 'Check yourself', accepted: 'Accepted', ok: 'OK', not_applicable: 'Not in use' } as const;
export type ShownState = keyof typeof STATE_LABELS;
export const SHOWN_STATES = Object.keys(STATE_LABELS) as ShownState[];

/** Problems, and what only a person can judge: both can be settled with an exception. */
export const needsAnswer = (c: SecurityCheck): boolean => c.state === 'attention' || c.state === 'unknown' || c.state === 'manual';

/** A finding with an exception in force is shown as accepted; the finding itself stays visible. */
export function shownState(c: SecurityCheck): ShownState {
  return c.exception && needsAnswer(c) ? 'accepted' : c.state;
}
