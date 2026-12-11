/**
 * AI broadcast producer — per-capability settings (Assembly Bible item 22).
 *
 * Persisted to localStorage.
 *
 * DEFAULTS: the AI talent is ON. Every capability ships enabled, holding
 * all three permissions (`suggest`, `act`, `on-air`), with auto-execute
 * turned on, and the provider defaults to the OpenRouter studio brain.
 * That is what "enable everything for the AI co-host, producer and anchor"
 * means in practice: the roles work out of the box instead of waiting for
 * the director to hand-grant each one.
 *
 * The ONE thing still gated is execution of a SENSITIVE action (anything
 * with an on-air effect). Those go into the manual approval queue and run
 * only after a human approves that specific queued item, every time. The
 * `on-air` permission lets a capability *propose* such an action; it never
 * lets it fire unattended. That gate is the difference between an
 * assistant and an autonomous director, and it is not a toggle.
 *
 * Anything the operator switches off is remembered: a stored setting wins
 * over these defaults.
 */
import {
  AI_CAPABILITIES,
  type AICapabilityId,
  type AIProducerSettings,
  type CapabilitySettings,
  type ProducerPermission,
} from './types';

export const AI_PRODUCER_SETTINGS_KEY = 'chatscream.aiProducer.settings.v1';

export const DEFAULT_COOLDOWN_MS = 30_000;

export const defaultCapabilitySettings = (): CapabilitySettings => ({
  enabled: true,
  permissions: ['suggest', 'act', 'on-air'],
  autoExecute: true,
});

export const defaultAIProducerSettings = (): AIProducerSettings => {
  const capabilities = {} as Record<AICapabilityId, CapabilitySettings>;
  for (const id of AI_CAPABILITIES) capabilities[id] = defaultCapabilitySettings();
  return { providerId: 'openrouter', capabilities, cooldownMs: DEFAULT_COOLDOWN_MS };
};

const isPermission = (v: unknown): v is ProducerPermission =>
  v === 'suggest' || v === 'act' || v === 'on-air';

const sanitizeCapability = (v: unknown): CapabilitySettings => {
  const base = defaultCapabilitySettings();
  if (!v || typeof v !== 'object') return base;
  const c = v as Partial<CapabilitySettings>;
  return {
    enabled: typeof c.enabled === 'boolean' ? c.enabled : base.enabled,
    permissions: Array.isArray(c.permissions)
      ? c.permissions.filter(isPermission)
      : base.permissions,
    autoExecute: typeof c.autoExecute === 'boolean' ? c.autoExecute : base.autoExecute,
  };
};

export const loadAIProducerSettings = (): AIProducerSettings => {
  const defaults = defaultAIProducerSettings();
  if (typeof window === 'undefined' || !window.localStorage) return defaults;
  try {
    const raw = window.localStorage.getItem(AI_PRODUCER_SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;
    const p = parsed as Partial<AIProducerSettings>;
    const capabilities = { ...defaults.capabilities };
    if (p.capabilities && typeof p.capabilities === 'object') {
      for (const id of AI_CAPABILITIES) {
        const entry = (p.capabilities as Partial<Record<AICapabilityId, unknown>>)[id];
        if (entry !== undefined) capabilities[id] = sanitizeCapability(entry);
      }
    }
    return {
      providerId:
        p.providerId === 'mock' ? 'mock' : p.providerId === 'openrouter' ? 'openrouter' : 'none',
      capabilities,
      cooldownMs:
        typeof p.cooldownMs === 'number' && p.cooldownMs >= 0
          ? p.cooldownMs
          : defaults.cooldownMs,
    };
  } catch {
    return defaults;
  }
};

export const saveAIProducerSettings = (settings: AIProducerSettings): void => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(AI_PRODUCER_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Persistence is best-effort; in-memory settings still apply.
  }
};

/** Capability holds the permission scope an action requires. */
export const capabilityHasPermission = (
  settings: AIProducerSettings,
  capability: AICapabilityId,
  permission: ProducerPermission,
): boolean =>
  settings.capabilities[capability]?.permissions.includes(permission) ?? false;
