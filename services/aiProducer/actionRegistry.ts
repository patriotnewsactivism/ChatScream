/**
 * AI broadcast producer — typed action registry (Assembly Bible item 22).
 *
 * The registry is the single place where an AI-proposed action is
 * declared: its capability, whether it only observes or also executes,
 * whether it is sensitive (on-air effect), and the permission scope it
 * requires. The engine consults this table for every suggestion; an
 * action that is not in the registry cannot be proposed or executed.
 *
 * Sensitivity rule: anything that changes what the audience sees or
 * hears (scene switch, gain change, caption/translation track, quality
 * profile, co-host bring-in, rundown advance, blocking a viewer) is
 * sensitive and must pass through the manual approval queue. Local-only
 * effects (hide a message from the studio feed, reorder a rundown that
 * has not started, export a clip file) are non-sensitive.
 */
import type {
  AICapabilityId,
  ProducerActionDefinition,
  ProducerPermission,
} from './types';

export const PRODUCER_ACTIONS: ProducerActionDefinition[] = [
  // ── 1. AI director ────────────────────────────────────────────────
  {
    id: 'director.suggest-cut',
    capability: 'director',
    label: 'Suggest camera cut',
    description: 'Propose switching to the scene that matches the active speaker.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'director.switch-scene',
    capability: 'director',
    label: 'Switch scene',
    description: 'Cut the program feed to the suggested scene.',
    kind: 'execute',
    sensitive: true,
    permission: 'on-air',
  },
  // ── 2. AI audio engineer ──────────────────────────────────────────
  {
    id: 'audio.flag-clipping',
    capability: 'audio',
    label: 'Flag clipping',
    description: 'Report sustained master-bus clipping.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'audio.flag-imbalance',
    capability: 'audio',
    label: 'Flag volume imbalance',
    description: 'Report a large level gap between two live channels.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'audio.flag-silence',
    capability: 'audio',
    label: 'Flag silence',
    description: 'Report a silent program mix while the stream is live.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'audio.lower-master',
    capability: 'audio',
    label: 'Lower master gain',
    description: 'Reduce the master gain to stop clipping.',
    kind: 'execute',
    sensitive: true,
    permission: 'on-air',
  },
  // ── 3. AI moderator ───────────────────────────────────────────────
  {
    id: 'moderator.flag-abusive',
    capability: 'moderator',
    label: 'Flag abusive chat',
    description: 'Flag a chat message as abusive or dangerous for review.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'moderator.hide-message',
    capability: 'moderator',
    label: 'Hide message',
    description: 'Remove a message from the studio feed (history is kept).',
    kind: 'execute',
    sensitive: false,
    permission: 'act',
  },
  {
    id: 'moderator.block-user',
    capability: 'moderator',
    label: 'Block user',
    description: 'Block a viewer from the unified chat on every platform.',
    kind: 'execute',
    sensitive: true,
    permission: 'on-air',
  },
  // ── 4. AI assistant ───────────────────────────────────────────────
  {
    id: 'assistant.locate-media',
    capability: 'assistant',
    label: 'Locate media',
    description: 'Find matching media in the library for a rundown cue or query.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'assistant.add-media-to-scene',
    capability: 'assistant',
    label: 'Add media to scene',
    description: 'Add located media as a source on the active scene.',
    kind: 'execute',
    sensitive: true,
    permission: 'on-air',
  },
  // ── 5. AI news producer ───────────────────────────────────────────
  {
    id: 'news.flag-rundown-issue',
    capability: 'news',
    label: 'Flag rundown issue',
    description: 'Report a rundown problem: overrun, missing scene, invalid segment.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'news.reorder-segments',
    capability: 'news',
    label: 'Reorder segments',
    description: 'Apply a suggested segment order to a rundown that has not started.',
    kind: 'execute',
    sensitive: false,
    permission: 'act',
  },
  {
    id: 'news.advance-segment',
    capability: 'news',
    label: 'Advance rundown',
    description: 'Advance the live rundown to its next segment.',
    kind: 'execute',
    sensitive: true,
    permission: 'on-air',
  },
  // ── 6. AI captioning ──────────────────────────────────────────────
  {
    id: 'captioning.suggest-enable',
    capability: 'captioning',
    label: 'Suggest captions',
    description: 'Note that live captions are off or have gone stale.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'captioning.enable-captions',
    capability: 'captioning',
    label: 'Enable live captions',
    description: 'Start the live caption overlay on the program feed.',
    kind: 'execute',
    sensitive: true,
    permission: 'on-air',
  },
  // ── 7. AI clip editor ─────────────────────────────────────────────
  {
    id: 'clips.suggest-highlight',
    capability: 'clips',
    label: 'Suggest highlight',
    description: 'Mark a moment (chat spike, scream surge) as a clip candidate.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'clips.export-highlight',
    capability: 'clips',
    label: 'Export highlight clip',
    description: 'Export the highlighted window from the recording buffer to a file.',
    kind: 'execute',
    sensitive: false,
    permission: 'act',
  },
  // ── 8. AI quality monitor ─────────────────────────────────────────
  {
    id: 'quality.flag-frozen-frame',
    capability: 'quality',
    label: 'Flag frozen frame',
    description: 'Report encoder stalls / dropped frames that look like a freeze.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'quality.flag-missing-audio',
    capability: 'quality',
    label: 'Flag missing audio',
    description: 'Report a live program feed with no audio.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'quality.step-down-profile',
    capability: 'quality',
    label: 'Step down quality profile',
    description: 'Drop to a lower quality profile to recover a struggling encoder.',
    kind: 'execute',
    sensitive: true,
    permission: 'on-air',
  },
  // ── 9. AI translator ──────────────────────────────────────────────
  {
    id: 'translator.suggest-track',
    capability: 'translator',
    label: 'Suggest translation track',
    description: 'Note that a requested translation track is not running.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'translator.enable-track',
    capability: 'translator',
    label: 'Enable translation track',
    description: 'Start a translated caption track for a target language.',
    kind: 'execute',
    sensitive: true,
    permission: 'on-air',
  },
  // ── 10. AI co-host ────────────────────────────────────────────────
  {
    id: 'cohost.suggest-bring-in',
    capability: 'cohost',
    label: 'Suggest co-host',
    description: 'Propose bringing an authorised avatar co-host into the show.',
    kind: 'observe',
    sensitive: false,
    permission: 'suggest',
  },
  {
    id: 'cohost.bring-in',
    capability: 'cohost',
    label: 'Bring in co-host',
    description: 'Add an authorised avatar feed to the program scene.',
    kind: 'execute',
    sensitive: true,
    permission: 'on-air',
  },
  {
    id: 'cohost.remove',
    capability: 'cohost',
    label: 'Remove co-host',
    description: 'Remove an avatar co-host feed from the program scene.',
    kind: 'execute',
    sensitive: true,
    permission: 'on-air',
  },
];

const BY_ID = new Map(PRODUCER_ACTIONS.map((a) => [a.id, a]));

export const getProducerAction = (id: string): ProducerActionDefinition | undefined =>
  BY_ID.get(id);

export const producerActionsForCapability = (
  capability: AICapabilityId,
): ProducerActionDefinition[] => PRODUCER_ACTIONS.filter((a) => a.capability === capability);

/** True when the action may never run without a human approving its queued item. */
export const isSensitiveAction = (actionId: string): boolean =>
  BY_ID.get(actionId)?.sensitive ?? true;

/**
 * Permission a capability must hold for an action to even be proposed.
 * Unknown action ids are denied outright (fail closed).
 */
export const requiredPermission = (actionId: string): ProducerPermission | null =>
  BY_ID.get(actionId)?.permission ?? null;
