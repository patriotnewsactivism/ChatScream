import { describe, expect, it } from 'vitest';
import {
  can,
  normalizeRole,
  actionsForRole,
  isOwner,
  TEAM_ROLES,
  PERMISSION_MATRIX,
  type TeamAction,
} from '../teamRoles';

describe('teamRoles', () => {
  it('owner can do everything in the matrix', () => {
    for (const { action } of PERMISSION_MATRIX) {
      expect(can('owner', action)).toBe(true);
    }
  });

  it('guest can only file support requests', () => {
    expect(actionsForRole('guest')).toEqual(['support.request']);
    expect(can('guest', 'broadcast.start')).toBe(false);
    expect(can('guest', 'scene.switch')).toBe(false);
    expect(can('guest', 'support.request')).toBe(true);
  });

  it('director can switch scenes but cannot start the broadcast or edit billing', () => {
    expect(can('director', 'scene.switch')).toBe(true);
    expect(can('director', 'guest.invite')).toBe(true);
    expect(can('director', 'broadcast.start')).toBe(false);
    expect(can('director', 'scene.edit')).toBe(false);
    expect(can('director', 'billing.manage')).toBe(false);
    expect(can('director', 'team.manage')).toBe(false);
  });

  it('producer can run the show but cannot manage team or billing', () => {
    expect(can('producer', 'broadcast.start')).toBe(true);
    expect(can('producer', 'scene.edit')).toBe(true);
    expect(can('producer', 'scream.moderate')).toBe(true);
    expect(can('producer', 'billing.manage')).toBe(false);
    expect(can('producer', 'team.manage')).toBe(false);
    expect(can('producer', 'account.delete')).toBe(false);
  });

  it('unknown or missing roles get nothing', () => {
    expect(can(null, 'scene.switch')).toBe(false);
    expect(can(undefined, 'scene.switch')).toBe(false);
    expect(can('superadmin', 'scene.switch' as TeamAction)).toBe(false);
    expect(can('', 'support.request')).toBe(false);
  });

  it('privilege strictly decreases down the role list', () => {
    const counts = TEAM_ROLES.map((role) => actionsForRole(role).length);
    for (let i = 1; i < counts.length; i += 1) {
      expect(counts[i]).toBeLessThan(counts[i - 1]);
    }
    // every lower role's actions are a subset of the role above it
    for (let i = 1; i < TEAM_ROLES.length; i += 1) {
      const above = new Set(actionsForRole(TEAM_ROLES[i - 1]));
      for (const action of actionsForRole(TEAM_ROLES[i])) {
        expect(above.has(action)).toBe(true);
      }
    }
  });

  it('normalizeRole falls back to guest for unknown values', () => {
    expect(normalizeRole('OWNER')).toBe('owner');
    expect(normalizeRole(' Producer ')).toBe('producer');
    expect(normalizeRole('root')).toBe('guest');
    expect(normalizeRole(null)).toBe('guest');
    expect(normalizeRole(42)).toBe('guest');
  });

  it('isOwner only matches owner', () => {
    expect(isOwner('owner')).toBe(true);
    expect(isOwner('producer')).toBe(false);
    expect(isOwner(null)).toBe(false);
  });
});
