/**
 * AI broadcast producer — per-capability settings (Assembly Bible item 22).
 *
 * Persisted to localStorage. Defaults are deliberately conservative:
 * every capability is enabled for suggestions only (`suggest` permission),
 * auto-execute is off everywhere, and no capability holds the `on-air`
 * permission until the director grants it. Sensitive actions still need
 * a manual approval for every single execution even after `on-air` is
 * granted — the permission only lets the action be *proposed* into the
 * approval queue.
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
  permissions: ['suggest'],
  autoExecute: false,
});

export const defaultAIProducerSettings = (): AIProducerSettings => {
  const capabilities = {} as Record<AICapabilityId, CapabilitySettings>;
  for (const id of AI_CAPABILITIES) capabilities[id] = defaultCapabilitySettings();
  return { providerId: 'none', capabilities, cooldownMs: DEFAULT_COOLDOWN_MS };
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
      providerId: p.providerId === 'mock' ? 'mock' : 'none',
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
