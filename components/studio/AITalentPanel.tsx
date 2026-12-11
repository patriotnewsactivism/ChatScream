/**
 * AITalentPanel — the studio's single control surface for its AI staff.
 *
 * Before this panel the director had three separate blocks stacked down the
 * sidebar (AI Co-Host, AI Producer, AI Anchor), each with its own header,
 * status line and on/off switch. Three places to look, three places to
 * switch something on, and no single answer to "is the AI staff working?".
 *
 * This panel answers that in one header — one status line per role, the
 * brain that drives them and the avatar provider that renders them — and
 * then hands the detail to one segmented view. Nothing was removed: each
 * role keeps its full control set, it just lives behind a tab now.
 *
 * Roles:
 *   - AI Co-Host  — moderates chat, answers viewers, keeps the room moving.
 *   - AI Producer — watches the show and proposes production actions.
 *   - AI Anchor   — the on-screen virtual talent (Anam renders the face).
 *
 * Everything runs on one brain (OpenRouter, server-side) so there is one
 * bill, one model config and one failure path for all three.
 */
import { useMemo, useState } from 'react';
import {
  Bot,
  Clapperboard,
  Radio,
  ShieldAlert,
  Sparkles,
  UserRound,
  Zap,
} from 'lucide-react';
import AIModeratorPanel from '../AIModeratorPanel';
import AIProducerPanel from '../AIProducerPanel';
import AvatarStudioPanel from '../AvatarStudioPanel';
import {
  AI_CAPABILITIES,
  AI_CAPABILITY_META,
  type AICapabilityId,
} from '../../services/aiProducer/types';
import type { AIProducerPanelProps } from '../AIProducerPanel';
import type { AIModeratorPanelProps } from '../AIModeratorPanel';
import type { AvatarStudioPanelProps } from '../AvatarStudioPanel';

export type AITalentRole = 'cohost' | 'producer' | 'anchor';

export interface AITalentPanelProps {
  /** Which role's detail is open. Controlled by the caller. */
  activeRole: AITalentRole;
  onRoleChange: (role: AITalentRole) => void;
  /** Brain + avatar provider state, shown in the header. */
  brainName: string;
  brainReady: boolean;
  avatarProviderName?: string;
  avatarProviderStatus: 'configured' | 'not-configured' | 'mock';
  /** The three role panels' own props, passed straight through. */
  coHost: AIModeratorPanelProps;
  producer: AIProducerPanelProps;
  anchor: AvatarStudioPanelProps;
  /** Turn every AI capability on (enabled + all permissions + auto-act). */
  onEnableEverything: () => void;
}

const ROLE_META: Record<
  AITalentRole,
  { label: string; blurb: string; icon: typeof Bot; accent: string }
> = {
  cohost: {
    label: 'AI Co-Host',
    blurb: 'Moderates chat, answers viewers, keeps the room moving.',
    icon: Radio,
    accent: 'indigo',
  },
  producer: {
    label: 'AI Producer',
    blurb: 'Watches the show and proposes production actions.',
    icon: Clapperboard,
    accent: 'violet',
  },
  anchor: {
    label: 'AI Anchor',
    blurb: 'On-screen virtual talent, rendered by the avatar provider.',
    icon: UserRound,
    accent: 'sky',
  },
};

const ROLES: AITalentRole[] = ['cohost', 'producer', 'anchor'];

/** Small status pill used in the header for brain / avatar. */
const StatusPill = ({
  label,
  value,
  ok,
}: {
  label: string;
  value: string;
  ok: boolean;
}) => (
  <span
    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
      ok
        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
        : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
    }`}
    title={`${label}: ${value}`}
  >
    <span
      className={`h-1.5 w-1.5 rounded-full ${ok ? 'bg-emerald-400' : 'bg-amber-400'}`}
      aria-hidden="true"
    />
    {value}
  </span>
);

export default function AITalentPanel({
  activeRole,
  onRoleChange,
  brainName,
  brainReady,
  avatarProviderName,
  avatarProviderStatus,
  coHost,
  producer,
  anchor,
  onEnableEverything,
}: AITalentPanelProps) {
  const [showRoster, setShowRoster] = useState(false);

  // A capability is "on" only when it is enabled AND can actually act.
  const enabledCount = useMemo(
    () =>
      AI_CAPABILITIES.filter((id) => producer.settings.capabilities[id]?.enabled).length,
    [producer.settings],
  );
  const allOn = enabledCount === AI_CAPABILITIES.length;

  const pendingApprovals = producer.approvals.length;

  return (
    <section
      className="rounded-xl border border-gray-700/80 bg-dark-900/60 overflow-hidden"
      aria-label="AI talent"
    >
      {/* ── Header: one place that answers "is the AI staff working?" ── */}
      <div className="px-3 py-2.5 border-b border-gray-700/70 bg-dark-900">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-brand-500/20 text-brand-300">
            <Sparkles size={15} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-bold text-white leading-tight">AI Talent</div>
            <div className="text-[10px] text-gray-400 truncate">
              Co-host, producer and anchor — one brain, one switchboard.
            </div>
          </div>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              allOn
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'bg-amber-500/20 text-amber-200'
            }`}
            title={`${enabledCount} of ${AI_CAPABILITIES.length} capabilities enabled`}
          >
            {enabledCount}/{AI_CAPABILITIES.length} on
          </span>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <StatusPill label="Brain" value={brainName} ok={brainReady} />
          <StatusPill
            label="Avatar"
            value={avatarProviderName || (avatarProviderStatus === 'configured' ? 'Anam' : 'Mock feed')}
            ok={avatarProviderStatus === 'configured'}
          />
          {pendingApprovals > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
              <ShieldAlert size={10} />
              {pendingApprovals} awaiting you
            </span>
          )}
        </div>

        <div className="mt-2 flex items-center gap-1.5">
          <button
            type="button"
            onClick={onEnableEverything}
            disabled={allOn}
            className={`flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-bold transition-colors ${
              allOn
                ? 'bg-gray-800 text-gray-500 cursor-default'
                : 'bg-emerald-600 text-white hover:bg-emerald-500'
            }`}
            title="Enable every AI capability with full permissions and auto-act"
          >
            <Zap size={11} />
            {allOn ? 'Everything enabled' : 'Enable everything'}
          </button>
          <button
            type="button"
            onClick={() => setShowRoster((v) => !v)}
            className="rounded-lg bg-gray-800 px-2 py-1 text-[10px] font-semibold text-gray-300 hover:bg-gray-700"
            aria-expanded={showRoster}
          >
            {showRoster ? 'Hide roster' : 'Roster'}
          </button>
        </div>

        {showRoster && (
          <ul className="mt-2 space-y-1">
            {AI_CAPABILITIES.map((id: AICapabilityId) => {
              const cap = producer.settings.capabilities[id];
              const on = Boolean(cap?.enabled);
              return (
                <li
                  key={id}
                  className="flex items-start justify-between gap-2 rounded-md bg-gray-800/50 px-2 py-1"
                >
                  <div className="min-w-0">
                    <div className="text-[10px] font-semibold text-gray-200">
                      {AI_CAPABILITY_META[id].label}
                    </div>
                    <div className="text-[9px] text-gray-500 truncate">
                      {AI_CAPABILITY_META[id].description}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 mt-0.5 h-1.5 w-1.5 rounded-full ${
                      on ? 'bg-emerald-400' : 'bg-gray-600'
                    }`}
                    title={on ? 'Enabled' : 'Disabled'}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* ── Segmented role switcher ── */}
      <div className="grid grid-cols-3 border-b border-gray-700/70" role="tablist">
        {ROLES.map((role) => {
          const meta = ROLE_META[role];
          const Icon = meta.icon;
          const active = activeRole === role;
          return (
            <button
              key={role}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onRoleChange(role)}
              className={`flex flex-col items-center gap-0.5 py-2 text-[10px] font-semibold border-r border-gray-700/70 last:border-r-0 transition-colors ${
                active
                  ? 'bg-gray-800/80 text-white'
                  : 'text-gray-400 hover:bg-gray-800/40 hover:text-gray-200'
              }`}
              title={meta.blurb}
            >
              <Icon size={13} className={active ? 'text-brand-300' : ''} />
              {meta.label}
            </button>
          );
        })}
      </div>

      {/* ── Role detail ── */}
      <div className="p-2">
        {activeRole === 'cohost' && <AIModeratorPanel {...coHost} />}
        {activeRole === 'producer' && <AIProducerPanel {...producer} />}
        {activeRole === 'anchor' && <AvatarStudioPanel {...anchor} />}
      </div>
    </section>
  );
}
