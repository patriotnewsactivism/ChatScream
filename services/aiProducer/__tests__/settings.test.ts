import { describe, it, expect, beforeEach } from 'vitest';
import {
  AI_PRODUCER_SETTINGS_KEY,
  capabilityHasPermission,
  defaultAIProducerSettings,
  loadAIProducerSettings,
  saveAIProducerSettings,
} from '../settings';

describe('aiProducer settings', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults to every capability enabled, full permissions and the OpenRouter brain', () => {
    const settings = defaultAIProducerSettings();
    expect(settings.providerId).toBe('openrouter');
    for (const capability of Object.values(settings.capabilities)) {
      expect(capability.enabled).toBe(true);
      expect(capability.permissions).toEqual(['suggest', 'act', 'on-air']);
      expect(capability.autoExecute).toBe(true);
    }
    expect(capabilityHasPermission(settings, 'director', 'suggest')).toBe(true);
    expect(capabilityHasPermission(settings, 'director', 'act')).toBe(true);
    // `on-air` lets a capability PROPOSE a sensitive action; the action
    // itself still needs a human approval in the queue.
    expect(capabilityHasPermission(settings, 'director', 'on-air')).toBe(true);
  });

  it('round-trips through localStorage', () => {
    const settings = defaultAIProducerSettings();
    settings.capabilities.audio.permissions = ['suggest', 'act'];
    settings.capabilities.audio.autoExecute = true;
    settings.providerId = 'mock';
    saveAIProducerSettings(settings);
    const loaded = loadAIProducerSettings();
    expect(loaded.capabilities.audio.permissions).toEqual(['suggest', 'act']);
    expect(loaded.capabilities.audio.autoExecute).toBe(true);
    expect(loaded.providerId).toBe('mock');
  });

  it('falls back to defaults on corrupt or partial stored settings', () => {
    localStorage.setItem(AI_PRODUCER_SETTINGS_KEY, '{not json');
    expect(loadAIProducerSettings().providerId).toBe('openrouter');
    localStorage.setItem(
      AI_PRODUCER_SETTINGS_KEY,
      JSON.stringify({ providerId: 'mock', capabilities: { director: { enabled: false } } }),
    );
    const loaded = loadAIProducerSettings();
    expect(loaded.providerId).toBe('mock');
    expect(loaded.capabilities.director.enabled).toBe(false);
    expect(loaded.capabilities.director.permissions).toEqual(['suggest', 'act', 'on-air']);
    expect(loaded.capabilities.audio.enabled).toBe(true);
  });
});
