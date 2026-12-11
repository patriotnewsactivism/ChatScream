/**
 * AIProducerPanel — AI broadcast producer UI (Assembly Bible item 22).
 *
 * Presentational: all state lives in the AIProducerEngine via
 * useAIProducer. Sections:
 *
 * - Provider status: which model provider (if any) backs model
 *   suggestions. With none configured, heuristic suggestions still work
 *   and model features show as disabled, not broken.
 * - Approval queue: sensitive (on-air) actions waiting for a human.
 *   Nothing here executes until Approve is pressed, and the approval
 *   covers that item only.
 * - Suggestions feed: pending AI suggestions with Approve / Reject.
 * - Capabilities: per-capability enable/disable, permission scopes
 *   (suggest / act / on-air) and auto-execute for non-sensitive actions.
 *
 * App.tsx integration is the coordinator's job; this panel takes the
 * hook result as props so it can be placed wherever the studio puts it.
 */
import React, { useState } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type { ApprovalItem } from '../services/aiProducer/approvalQueue';
import type { AIProducerProvider } from '../services/aiProducer/providers';
import {
  AI_CAPABILITIES,
  AI_CAPABILITY_META,
  PRODUCER_PERMISSIONS,
  type AICapabilityId,
  type AIProducerSettings,
  type CapabilitySettings,
  type ProducerPermission,
  type ProducerSuggestion,
} from '../services/aiProducer/types';

export interface AIProducerPanelProps {
  suggestions: ProducerSuggestion[];
  approvals: ApprovalItem[];
  settings: AIProducerSettings;
  provider: AIProducerProvider;
  onApprove: (suggestionId: string) => void;
  onReject: (suggestionId: string) => void;
  onApproveQueued: (approvalId: string) => void;
  onRejectQueued: (approvalId: string) => void;
  onUpdateCapability: (capability: AICapabilityId, patch: Partial<CapabilitySettings>) => void;
  onSetProviderId: (providerId: 'none' | 'mock' | 'openrouter') => void;
}

const severityStyle: Record<string, string> = {
  info: 'border-gray-700 text-gray-300',
  warning: 'border-amber-500/40 text-amber-200',
  critical: 'border-red-500/40 text-red-200',
};

const permissionLabel: Record<ProducerPermission, string> = {
  suggest: 'Suggest',
  act: 'Auto-act',
  'on-air': 'On-air',
};

const AIProducerPanel: React.FC<AIProducerPanelProps> = ({
  suggestions,
  approvals,
  settings,
  provider,
  onApprove,
  onReject,
  onApproveQueued,
  onRejectQueued,
  onUpdateCapability,
  onSetProviderId,
}) => {
  const [showSettings, setShowSettings] = useState(false);
  const pending = suggestions.filter((s) => s.status === 'pending');
  const decided = suggestions.filter((s) => s.status !== 'pending').slice(-5).reverse();

  const togglePermission = (capability: AICapabilityId, permission: ProducerPermission) => {
    const current = settings.capabilities[capability];
    const has = current.permissions.includes(permission);
    const next = has
      ? current.permissions.filter((p) => p !== permission)
      : [...current.permissions, permission];
    onUpdateCapability(capability, { permissions: next });
  };

  return (
    <div className="rounded-xl border border-violet-500/25 bg-violet-950/20 p-3 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <div className="p-1.5 rounded-lg bg-violet-500/20 text-violet-300">
            <Bot size={16} />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-white">AI Producer</div>
            <div className="text-[10px] text-gray-400 truncate">
              Production assistant — all capabilities on; on-air actions need approval.
            </div>
          </div>
        </div>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            provider.available
              ? 'bg-emerald-500/20 text-emerald-300'
              : 'bg-gray-700/60 text-gray-300'
          }`}
          title={provider.available ? provider.label : provider.unavailableReason}
        >
          {provider.available ? `Model: ${provider.label}` : 'No model provider'}
        </span>
      </div>

      {!provider.available && (
        <div className="rounded-lg border border-gray-700 bg-gray-800/40 px-3 py-2 text-[11px] text-gray-300">
          The studio brain needs an active session. Model suggestions and translation
          are paused until you are signed in. Heuristic detectors (audio, quality,
          chat, rundown) keep working either way.
          <button
            type="button"
            onClick={() => onSetProviderId('mock')}
            className="ml-2 underline text-violet-300 hover:text-violet-200"
          >
            Use offline mock
          </button>
        </div>
      )}

      {/* ── Approval queue: sensitive on-air actions ── */}
      <div>
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-white">
          <ShieldAlert size={13} className="text-amber-400" />
          Approval queue — on-air actions ({approvals.length})
        </div>
        {approvals.length === 0 ? (
          <div className="mt-1 text-[11px] text-gray-500">
            Nothing waiting. Sensitive actions appear here for a human decision.
          </div>
        ) : (
          <ul className="mt-1 space-y-1.5">
            {approvals.map((item) => (
              <li
                key={item.id}
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2"
              >
                <div className="text-[11px] font-semibold text-amber-100">{item.title}</div>
                <div className="text-[11px] text-amber-200/80">{item.detail}</div>
                <div className="mt-1.5 flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => onApproveQueued(item.id)}
                    className="inline-flex items-center gap-1 rounded-md bg-amber-500 px-2 py-1 text-[11px] font-semibold text-black hover:bg-amber-400"
                  >
                    <Check size={12} /> Approve &amp; run
                  </button>
                  <button
                    type="button"
                    onClick={() => onRejectQueued(item.id)}
                    className="inline-flex items-center gap-1 rounded-md border border-gray-600 px-2 py-1 text-[11px] font-semibold text-gray-300 hover:text-white"
                  >
                    <X size={12} /> Reject
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ── Suggestions feed ── */}
      <div>
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-white">
          <Sparkles size={13} className="text-violet-300" />
          Suggestions ({pending.length})
        </div>
        {pending.length === 0 ? (
          <div className="mt-1 text-[11px] text-gray-500">
            No pending suggestions. The producer watches scenes, audio, chat,
            rundown, captions and stream quality while you are live.
          </div>
        ) : (
          <ul className="mt-1 space-y-1.5">
            {pending.map((s) => (
              <li key={s.id} className={`rounded-lg border bg-gray-900/40 px-2.5 py-2 ${severityStyle[s.severity]}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-white">{s.title}</div>
                    <div className="text-[11px] opacity-80">{s.detail}</div>
                    <div className="mt-0.5 text-[10px] opacity-60">
                      {AI_CAPABILITY_META[s.capability].label} · {s.source} · confidence{' '}
                      {Math.round(s.confidence * 100)}%
                      {s.requiresApproval ? ' · needs approval' : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      aria-label={`Approve ${s.title}`}
                      onClick={() => onApprove(s.id)}
                      className="rounded-md bg-violet-600 p-1.5 text-white hover:bg-violet-500"
                    >
                      <Check size={13} />
                    </button>
                    <button
                      type="button"
                      aria-label={`Reject ${s.title}`}
                      onClick={() => onReject(s.id)}
                      className="rounded-md border border-gray-600 p-1.5 text-gray-300 hover:text-white"
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {decided.length > 0 && (
          <div className="mt-2 text-[10px] text-gray-500">
            Recent: {decided.map((s) => `${s.title} — ${s.status}`).join(' · ')}
          </div>
        )}
      </div>

      {/* ── Per-capability settings ── */}
      <div>
        <button
          type="button"
          onClick={() => setShowSettings((v) => !v)}
          className="flex items-center gap-1 text-[11px] font-semibold text-white"
          aria-expanded={showSettings}
        >
          <ChevronDown
            size={13}
            className={`transition-transform ${showSettings ? 'rotate-180' : ''}`}
          />
          Capabilities &amp; permissions
        </button>
        {showSettings && (
          <ul className="mt-2 space-y-2">
            {AI_CAPABILITIES.map((capability) => {
              const meta = AI_CAPABILITY_META[capability];
              const config = settings.capabilities[capability];
              return (
                <li key={capability} className="rounded-lg border border-gray-700 bg-gray-900/40 px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-white">{meta.label}</div>
                      <div className="text-[10px] text-gray-400">{meta.description}</div>
                    </div>
                    <label className="flex shrink-0 items-center gap-1.5 text-[10px] text-gray-300">
                      <span>{config.enabled ? 'ON' : 'OFF'}</span>
                      <input
                        type="checkbox"
                        checked={config.enabled}
                        onChange={(e) => onUpdateCapability(capability, { enabled: e.target.checked })}
                        className="accent-violet-500"
                      />
                    </label>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {PRODUCER_PERMISSIONS.map((permission) => (
                      <label
                        key={permission}
                        className="flex items-center gap-1 rounded-md border border-gray-700 px-1.5 py-0.5 text-[10px] text-gray-300"
                      >
                        <input
                          type="checkbox"
                          checked={config.permissions.includes(permission)}
                          disabled={!config.enabled}
                          onChange={() => togglePermission(capability, permission)}
                          className="accent-violet-500"
                        />
                        {permissionLabel[permission]}
                      </label>
                    ))}
                    <label className="flex items-center gap-1 rounded-md border border-gray-700 px-1.5 py-0.5 text-[10px] text-gray-300">
                      <input
                        type="checkbox"
                        checked={config.autoExecute}
                        disabled={!config.enabled || !config.permissions.includes('act')}
                        onChange={(e) => onUpdateCapability(capability, { autoExecute: e.target.checked })}
                        className="accent-violet-500"
                      />
                      Auto-run non-sensitive
                    </label>
                  </div>
                  {config.permissions.includes('on-air') && (
                    <div className="mt-1 text-[10px] text-amber-300/90">
                      On-air permission granted — sensitive actions are proposed to the
                      approval queue and still need a manual approve every time.
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
};

export default AIProducerPanel;
