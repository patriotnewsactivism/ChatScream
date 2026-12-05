/**
 * TallyLight — the program/preview indicator shown on a source tile and
 * on a remote camera device (ChatScream Assembly Bible Phase 3, item 14:
 * professional production tools).
 *
 * Red = on PROGRAM (live on air), green = on PREVIEW (cued next),
 * off = neither. The same states travel to guest cameras over the
 * `guest-control` channel (services/tally.ts).
 */
import React from 'react';
import type { TallyState } from '../services/tally';
import { TALLY_COLORS } from '../services/tally';

interface TallyLightProps {
  state: TallyState;
  /** Show the PROGRAM / PREVIEW label next to the light. */
  showLabel?: boolean;
  size?: 'sm' | 'md';
}

const TallyLight: React.FC<TallyLightProps> = ({ state, showLabel = false, size = 'md' }) => {
  const colors = TALLY_COLORS[state];
  const dot = size === 'sm' ? 'w-2 h-2' : 'w-3 h-3';
  return (
    <span className="inline-flex items-center gap-1.5" title={state === 'off' ? 'Not on air' : colors.label}>
      <span
        className={`${dot} rounded-full border border-black/40 ${state !== 'off' ? 'animate-pulse' : ''}`}
        style={{
          backgroundColor: state === 'off' ? '#374151' : colors.border,
          boxShadow: state === 'off' ? 'none' : `0 0 8px ${colors.border}`,
        }}
      />
      {showLabel && state !== 'off' && (
        <span className="text-[10px] font-bold uppercase tracking-wider" style={{ color: colors.border }}>
          {colors.label}
        </span>
      )}
    </span>
  );
};

export default TallyLight;
