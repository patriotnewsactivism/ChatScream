/**
 * Tally lights — program/preview state for every source in the studio
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools).
 *
 * Rules (broadcast convention):
 * - the source on PROGRAM shows red — it is live on air;
 * - the source on PREVIEW shows green — it is cued next;
 * - everything else is off;
 * - a source that is somehow both program and preview reads as program
 *   (on air wins over cued).
 *
 * This module is pure state: the studio computes the map from its
 * program/preview selection, the Multiview component paints it, and the
 * guest system (services/webrtcGuestService.ts, `guest-control`) carries
 * it to remote camera devices so a guest sees their own tally light.
 */

import type { GuestControlAction } from './webrtcGuestService';

export type TallyState = 'program' | 'preview' | 'off';

/** Border / glow colors the UI uses for each tally state. */
export const TALLY_COLORS: Record<TallyState, { border: string; label: string }> = {
  program: { border: '#ef4444', label: 'PROGRAM' },
  preview: { border: '#22c55e', label: 'PREVIEW' },
  off: { border: 'transparent', label: '' },
};

/**
 * Compute the tally state of every source id. `programSourceId` /
 * `previewSourceId` may be null (nothing on that bus yet).
 */
export function computeTallyStates(
  programSourceId: string | null,
  previewSourceId: string | null,
  sourceIds: string[],
): Record<string, TallyState> {
  const states: Record<string, TallyState> = {};
  for (const id of sourceIds) {
    if (programSourceId !== null && id === programSourceId) states[id] = 'program';
    else if (previewSourceId !== null && id === previewSourceId) states[id] = 'preview';
    else states[id] = 'off';
  }
  return states;
}

/** The guest-control action that carries a tally state to a remote camera. */
export function tallyToGuestAction(state: TallyState): GuestControlAction {
  switch (state) {
    case 'program':
      return 'tally-program';
    case 'preview':
      return 'tally-preview';
    default:
      return 'tally-off';
  }
}

/** The reverse mapping, for the guest client receiving a control message. */
export function guestActionToTally(action: GuestControlAction): TallyState | null {
  switch (action) {
    case 'tally-program':
      return 'program';
    case 'tally-preview':
      return 'preview';
    case 'tally-off':
      return 'off';
    default:
      return null;
  }
}

/**
 * Diff two tally maps into the per-source changes a sender needs to push.
 * Only sources whose state actually changed are returned.
 */
export function diffTallyStates(
  prev: Record<string, TallyState>,
  next: Record<string, TallyState>,
): Array<{ sourceId: string; state: TallyState }> {
  const changes: Array<{ sourceId: string; state: TallyState }> = [];
  for (const [sourceId, state] of Object.entries(next)) {
    if (prev[sourceId] !== state) changes.push({ sourceId, state });
  }
  return changes;
}
