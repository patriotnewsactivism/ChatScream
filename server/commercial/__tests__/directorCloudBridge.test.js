import { describe, expect, it, vi } from 'vitest';
import {
  bindDirectorRoom,
  forwardCloudCommand,
  getDirectorRoomBinding,
  isCloudDirectorCommand,
  unbindDirectorRoom,
} from '../directorCloudBridge.js';

describe('directorCloudBridge', () => {
  it('identifies worker commands', () => {
    expect(isCloudDirectorCommand({ type: 'standby', active: true })).toBe(true);
    expect(isCloudDirectorCommand({ type: 'playlist-next' })).toBe(true);
    expect(isCloudDirectorCommand({ type: 'switch-source', source: {} })).toBe(true);
    expect(isCloudDirectorCommand({ type: 'take' })).toBe(false);
    expect(isCloudDirectorCommand(null)).toBe(false);
  });

  it('binds a room and forwards cloud commands to the worker', async () => {
    const controlJob = vi.fn(async () => ({ provider: 'hermes', state: 'standby', fallback: 'standby' }));
    bindDirectorRoom('cloud_s1', { sessionId: 'cloud_s1', jobId: 'cloud_s1', userId: 'user1' });
    expect(getDirectorRoomBinding('cloud_s1')).toMatchObject({ jobId: 'cloud_s1' });

    const forwarded = await forwardCloudCommand(
      'cloud_s1',
      { type: 'standby', active: true },
      { controlJob },
    );
    expect(forwarded.forwarded).toBe(true);
    expect(controlJob).toHaveBeenCalledWith({
      jobId: 'cloud_s1',
      command: { type: 'standby', active: true },
    });

    const local = await forwardCloudCommand('cloud_s1', { type: 'take' }, { controlJob });
    expect(local.forwarded).toBe(false);
    expect(controlJob).toHaveBeenCalledTimes(1);

    unbindDirectorRoom('cloud_s1');
    const unbound = await forwardCloudCommand('cloud_s1', { type: 'standby', active: true }, { controlJob });
    expect(unbound.forwarded).toBe(false);
    expect(controlJob).toHaveBeenCalledTimes(1);
  });

  it('does not forward when the room has no binding', async () => {
    const controlJob = vi.fn();
    const result = await forwardCloudCommand('room-none', { type: 'standby', active: true }, { controlJob });
    expect(result.forwarded).toBe(false);
    expect(result.reason).toBe('no-cloud-binding');
    expect(controlJob).not.toHaveBeenCalled();
  });
});
