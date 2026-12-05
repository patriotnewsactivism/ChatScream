import { describe, it, expect } from 'vitest';
import {
  PRODUCER_ACTIONS,
  getProducerAction,
  isSensitiveAction,
  producerActionsForCapability,
  requiredPermission,
} from '../actionRegistry';
import { AI_CAPABILITIES } from '../types';

describe('actionRegistry', () => {
  it('covers all 10 capabilities', () => {
    for (const capability of AI_CAPABILITIES) {
      expect(producerActionsForCapability(capability).length).toBeGreaterThan(0);
    }
    const covered = new Set(PRODUCER_ACTIONS.map((a) => a.capability));
    expect(covered.size).toBe(10);
  });

  it('has unique action ids', () => {
    const ids = PRODUCER_ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every sensitive action requires the on-air permission', () => {
    for (const action of PRODUCER_ACTIONS) {
      if (action.sensitive) {
        expect(action.permission).toBe('on-air');
        expect(action.kind).toBe('execute');
      }
    }
  });

  it('observe actions are never sensitive and never execute', () => {
    for (const action of PRODUCER_ACTIONS) {
      if (action.kind === 'observe') expect(action.sensitive).toBe(false);
    }
  });

  it('every action declares a valid capability and permission', () => {
    for (const action of PRODUCER_ACTIONS) {
      expect(AI_CAPABILITIES).toContain(action.capability);
      expect(['suggest', 'act', 'on-air']).toContain(action.permission);
    }
  });

  it('looks actions up by id and fails closed on unknown ids', () => {
    expect(getProducerAction('director.switch-scene')?.capability).toBe('director');
    expect(getProducerAction('nope.not-real')).toBeUndefined();
    expect(isSensitiveAction('director.switch-scene')).toBe(true);
    expect(isSensitiveAction('moderator.hide-message')).toBe(false);
    // Unknown actions are treated as sensitive and denied outright.
    expect(isSensitiveAction('nope.not-real')).toBe(true);
    expect(requiredPermission('nope.not-real')).toBeNull();
    expect(requiredPermission('clips.export-highlight')).toBe('act');
  });
});
