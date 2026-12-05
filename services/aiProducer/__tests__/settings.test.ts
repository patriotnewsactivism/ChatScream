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

  it('defaults to suggest-only, auto-execute off, no provider', () => {
    const settings = defaultAIProducerSettings();
    expect(settings.providerId).toBe('none');
    for (const capability of Object.values(settings.capabilities)) {
      expect(capability.enabled).toBe(true);
      expect(capability.permissions).toEqual(['suggest']);
      expect(capability.autoExecute).toBe(false);
    }
    expect(capabilityHasPermission(settings, 'director', 'suggest')).toBe(true);
    expect(capabilityHasPermission(settings, 'director', 'on-air')).toBe(false);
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
    expect(loadAIProducerSettings().providerId).toBe('none');
    localStorage.setItem(
      AI_PRODUCER_SETTINGS_KEY,
      JSON.stringify({ providerId: 'mock', capabilities: { director: { enabled: false } } }),
    );
    const loaded = loadAIProducerSettings();
    expect(loaded.providerId).toBe('mock');
    expect(loaded.capabilities.director.enabled).toBe(false);
    expect(loaded.capabilities.director.permissions).toEqual(['suggest']);
    expect(loaded.capabilities.audio.enabled).toBe(true);
  });
});
