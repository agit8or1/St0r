import type { SecurityCheck } from '../types/security';

export const STATE_LABELS = { attention: 'Needs attention', unknown: 'Unknown', accepted: 'Accepted', ok: 'OK', not_applicable: 'Not in use' } as const;
export type ShownState = keyof typeof STATE_LABELS;
export const SHOWN_STATES = Object.keys(STATE_LABELS) as ShownState[];

/** A finding with an exception in force is shown as accepted; the finding itself stays visible. */
export function shownState(c: SecurityCheck): ShownState {
  return c.exception && (c.state === 'attention' || c.state === 'unknown') ? 'accepted' : c.state;
}
