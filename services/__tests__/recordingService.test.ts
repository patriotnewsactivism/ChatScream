/**
 * recordingService tests — account API calls and relay trim/preview jobs.
 * Network is mocked: apiRequest for the account API, fetch for relay jobs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { apiRequest } from '../apiClient';
import { getCurrentSessionToken } from '../backend';

vi.mock('../apiClient', () => ({
  apiRequest: vi.fn(),
  getApiBaseUrl: () => 'https://api.example.com',
}));
vi.mock('../backend', () => ({
  getCurrentSessionToken: vi.fn(() => 'token-123'),
}));

import {
  listRecordings,
  registerRecording,
  registerRecoveredRecording,
  deleteRecording,
  trimRecording,
  previewRecording,
} from '../recordingService';

const mockedApiRequest = vi.mocked(apiRequest);
const mockedToken = vi.mocked(getCurrentSessionToken);

describe('recordingService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedToken.mockReturnValue('token-123');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists recordings with the session token', async () => {
    mockedApiRequest.mockResolvedValue({ recordings: [], storage: { plan: 'free' } });
    const result = await listRecordings();
    expect(mockedApiRequest).toHaveBeenCalledWith('/api/recordings', { token: 'token-123' });
    expect(result.recordings).toEqual([]);
  });

  it('registers a recording and returns it', async () => {
    mockedApiRequest.mockResolvedValue({ recording: { id: 'r1', title: 'Show' } });
    const recording = await registerRecording({
      id: 'r1',
      title: 'Show',
      url: 'https://example.com/r1.mp4',
      storageKey: 'recordings/user-1/r1.mp4',
      sizeBytes: 100,
      durationSeconds: 10,
      format: 'mp4',
    });
    expect(recording.id).toBe('r1');
    expect(mockedApiRequest).toHaveBeenCalledWith('/api/recordings', {
      method: 'POST',
      token: 'token-123',
      body: expect.objectContaining({ id: 'r1', format: 'mp4' }),
    });
  });

  it('registers a crash-recovered recording as mp4 with a recovery title', async () => {
    mockedApiRequest.mockResolvedValue({ recording: { id: 'rec_x' } });
    await registerRecoveredRecording({
      recordingId: 'rec_x',
      userId: 'user-1',
      storageKey: 'recordings/user-1/rec_x.mkv',
      url: '',
      sizeBytes: 4096,
      durationSeconds: 120,
      startedAt: '2026-12-04T10:00:00.000Z',
    });
    expect(mockedApiRequest).toHaveBeenCalledWith('/api/recordings', {
      method: 'POST',
      token: 'token-123',
      body: expect.objectContaining({
        id: 'rec_x',
        storageKey: 'recordings/user-1/rec_x.mkv',
        sizeBytes: 4096,
        durationSeconds: 120,
        format: 'mp4',
        createdAt: '2026-12-04T10:00:00.000Z',
      }),
    });
    const title = (mockedApiRequest.mock.calls[0][1] as { body: { title: string } }).body.title;
    expect(title).toMatch(/Recovered recording/);
  });

  it('deletes a recording by id', async () => {
    mockedApiRequest.mockResolvedValue({ deleted: 'r1', storageDeleted: true });
    const result = await deleteRecording('r1');
    expect(result.deleted).toBe('r1');
    expect(mockedApiRequest).toHaveBeenCalledWith('/api/recordings?id=r1', {
      method: 'DELETE',
      token: 'token-123',
    });
  });

  it('trims via the relay with auth', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ recordingId: 'trim_1', durationSeconds: 20, format: 'mp4' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await trimRecording('recordings/user-1/r1.mp4', 10, 30, 'Clip');
    expect(result.recordingId).toBe('trim_1');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/recordings/trim');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-123');
    expect(JSON.parse(String(init.body))).toMatchObject({ key: 'recordings/user-1/r1.mp4', startSeconds: 10, endSeconds: 30 });
  });

  it('requests a preview via the relay and surfaces relay errors', async () => {
    const okFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ recordingId: 'preview_1', previewSeconds: 15 }),
    }));
    vi.stubGlobal('fetch', okFetch);
    const preview = await previewRecording('recordings/user-1/r1.mp4', 5, 15);
    expect(preview.recordingId).toBe('preview_1');

    const badFetch = vi.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ message: 'Clip end is beyond the end of the recording.' }),
    }));
    vi.stubGlobal('fetch', badFetch);
    await expect(previewRecording('recordings/user-1/r1.mp4', 9999)).rejects.toThrow(
      /beyond the end/,
    );
  });

  it('refuses relay jobs without a session token', async () => {
    mockedToken.mockReturnValue(null as never);
    await expect(trimRecording('recordings/user-1/r1.mp4', 0, 10)).rejects.toThrow(/signed in/);
  });
});
