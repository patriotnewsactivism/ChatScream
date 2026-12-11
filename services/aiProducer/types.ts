/**
 * AI broadcast producer — shared types (Assembly Bible Phase 6, item 22).
 *
 * The AI is an optional production assistant, not an autonomous director.
 * Every AI-proposed action is declared in the action registry
 * (services/aiProducer/actionRegistry.ts) with:
 *
 * - the capability it belongs to (one of the 10 below),
 * - the permission scope it requires,
 * - whether it is sensitive — i.e. it has an on-air effect.
 *
 * Sensitive actions NEVER execute automatically. They go into the manual
 * approval queue (services/aiProducer/approvalQueue.ts) and only run after
 * a human approves that specific queued item. Non-sensitive actions may
 * auto-execute only when the capability is enabled, holds the `act`
 * permission, and has auto-execute switched on; otherwise they surface as
 * suggestions the director approves or rejects by hand.
 *
 * Nothing in this module calls a real model. Model calls go through the
 * provider seam (services/aiProducer/providers.ts); with no provider
 * configured the heuristic detectors still run and the model-backed
 * features report a disabled state instead of erroring.
 */

export type AICapabilityId =
  | 'director'
  | 'audio'
  | 'moderator'
  | 'assistant'
  | 'news'
  | 'captioning'
  | 'clips'
  | 'quality'
  | 'translator'
  | 'cohost';

export const AI_CAPABILITIES: AICapabilityId[] = [
  'director',
  'audio',
  'moderator',
  'assistant',
  'news',
  'captioning',
  'clips',
  'quality',
  'translator',
  'cohost',
];

/** Human-facing name + one-line remit for each capability. */
export const AI_CAPABILITY_META: Record<
  AICapabilityId,
  { label: string; description: string }
> = {
  director: {
    label: 'AI Director',
    description: 'Suggests appropriate camera cuts from who is speaking and the rundown.',
  },
  audio: {
    label: 'AI Audio Engineer',
    description: 'Monitors clipping, silence and volume imbalance on the program mix.',
  },
  moderator: {
    label: 'AI Moderator',
    description: 'Flags abusive or dangerous chat for a human to act on.',
  },
  assistant: {
    label: 'AI Assistant',
    description: 'Locates media in the library and operates studio controls on approval.',
  },
  news: {
    label: 'AI News Producer',
    description: 'Organises scripts, segments and rundowns; flags overruns and gaps.',
  },
  captioning: {
    label: 'AI Captioning',
    description: 'Generates live subtitles from the program audio.',
  },
  clips: {
    label: 'AI Clip Editor',
    description: 'Identifies highlight moments and exports clips from the recording.',
  },
  quality: {
    label: 'AI Quality Monitor',
    description: 'Detects frozen frames, missing audio and encoder overload.',
  },
  translator: {
    label: 'AI Translator',
    description: 'Provides translated caption tracks alongside the live captions.',
  },
  cohost: {
    label: 'AI Co-Host',
    description: 'Brings authorised real-time avatar feeds into the broadcast.',
  },
};

/**
 * Permission scopes. `suggest` is read-only observation. `act` allows
 * auto-execution of NON-sensitive actions. `on-air` allows a capability
 * to propose sensitive actions — but proposing is all it allows: a
 * sensitive action still needs a human to approve its queued item before
 * it runs, every single time.
 */
export type ProducerPermission = 'suggest' | 'act' | 'on-air';

export const PRODUCER_PERMISSIONS: ProducerPermission[] = ['suggest', 'act', 'on-air'];

/** What a detector finding / suggestion is allowed to do. */
export type ProducerActionKind = 'observe' | 'execute';

export interface ProducerActionDefinition {
  id: string;
  capability: AICapabilityId;
  label: string;
  description: string;
  kind: ProducerActionKind;
  /** True when the action has an on-air effect: always needs manual approval. */
  sensitive: boolean;
  /** Permission scope the capability must hold for this action to be proposed. */
  permission: ProducerPermission;
}

export type SuggestionSeverity = 'info' | 'warning' | 'critical';

export type SuggestionSource = 'heuristic' | 'model';

export type SuggestionStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'executed'
  | 'expired'
  | 'failed';

export interface ProducerSuggestion {
  id: string;
  capability: AICapabilityId;
  actionId: string;
  title: string;
  detail: string;
  confidence: number;
  severity: SuggestionSeverity;
  source: SuggestionSource;
  /** Action-specific payload, e.g. { sceneId } or { messageId }. */
  payload: Record<string, unknown>;
  status: SuggestionStatus;
  /** True for sensitive actions: execution requires a queued approval. */
  requiresApproval: boolean;
  createdAt: number;
  executedAt?: number;
}

export interface CapabilitySettings {
  enabled: boolean;
  permissions: ProducerPermission[];
  /** Auto-execute non-sensitive actions. Sensitive actions ignore this. */
  autoExecute: boolean;
}

export interface AIProducerSettings {
  /** Which model provider backs model-sourced suggestions. */
  providerId: 'none' | 'mock' | 'openrouter';
  capabilities: Record<AICapabilityId, CapabilitySettings>;
  /** Suppress repeat suggestions for the same action+target inside this window. */
  cooldownMs: number;
}
