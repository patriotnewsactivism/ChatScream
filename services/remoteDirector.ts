/**
 * Remote director — authenticated production control from a second device
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools; Phase 4, item 15: cloud production).
 *
 * Flow:
 * 1. The studio host issues a director token (POST /api/director/token,
 *    authenticated as the streamer; see server/directorAuth.js). The token
 *    is single-room, random, and expires after 12 hours.
 * 2. A remote device opens /ws/director/:roomId?token=<token>. The server
 *    verifies the token and relays messages inside the room; it never
 *    interprets them.
 * 3. The studio host validates every incoming command with
 *    `isDirectorCommand` and dispatches only known commands. Unknown or
 *    malformed payloads are dropped and logged, never executed.
 *
 * Cloud production (item 15): when the room is bound to a cloud session
 * (roomId === the cloud session id), the API also forwards the worker
 * commands — `standby`, `playlist-next`, `switch-source` — to the worker
 * job (see server/commercial/directorCloudBridge.js). The worker
 * re-validates them before applying. Local-only commands (take, cut,
 * select-scene, …) are never forwarded; they are for the studio host.
 *
 * The transport (WebSocket) is injectable so the session is unit-tested
 * without a server.
 */

import type { TeleprompterCommand } from './teleprompter';
import { isTeleprompterCommand } from './teleprompter';
import { buildWsUrl } from './apiClient';

import { DIRECTOR_AVATAR_LAYOUTS, validDirectorColor, validDirectorFrame, type SourceColor } from './directorVisual';
import type { NormalizedRect } from '../types';

export const DIRECTOR_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

export const DIRECTOR_AUDIO_CHANNELS = ['mic', 'music', 'video', 'screen'] as const;
export const DIRECTOR_GRAPHICS = ['lowerThird', 'scoreboard', 'timer'] as const;
export type DirectorAudioChannel = (typeof DIRECTOR_AUDIO_CHANNELS)[number];
export type DirectorGraphic = (typeof DIRECTOR_GRAPHICS)[number];

export type DirectorCommand =
  | { type: 'take' }
  | { type: 'cut' }
  | { type: 'select-scene'; sceneId: string }
  | { type: 'set-layout'; layout: string }
  | { type: 'avatar-audio'; avatarId: string; mute: boolean }
  | { type: 'avatar-gain'; avatarId: string; gain: number }
  | { type: 'cue-avatar'; avatarId: string }
  | { type: 'avatar-floor'; avatarId: string | null }
  | { type: 'avatar-layout'; layout: (typeof DIRECTOR_AVATAR_LAYOUTS)[number] }
  | { type: 'source-frame'; sceneId: string; sourceId: string; format: 'landscape' | 'portrait'; rect: NormalizedRect }
  | { type: 'source-color'; sceneId: string; sourceId: string; color: SourceColor }
  | { type: 'source-reset'; sceneId: string; sourceId: string }
  | { type: 'set-audio'; channel: DirectorAudioChannel; muted: boolean }
  | { type: 'set-gain'; channel: DirectorAudioChannel; gain: number }
  | { type: 'set-graphic'; graphic: DirectorGraphic; visible: boolean }
  | { type: 'video-transport'; action: 'play' | 'pause' | 'restart' }
  | { type: 'rundown'; action: 'next' | 'previous' | 'pause' | 'resume' }
  | { type: 'toggle-mic' }
  | { type: 'toggle-captions' }
  | { type: 'save-clip'; seconds?: number }
  | { type: 'teleprompter'; command: TeleprompterCommand }
  | { type: 'tally'; sourceId: string; state: 'program' | 'preview' | 'off' }
  | { type: 'ping' }
  // Cloud production (item 15): executed by the worker job, not the host.
  | { type: 'standby'; active: boolean }
  | { type: 'playlist-next' }
  | { type: 'switch-source'; source: Record<string, unknown> };

/** Commands the API forwards to a bound worker job (never host-only ones). */
export const CLOUD_DIRECTOR_COMMAND_TYPES = ['standby', 'playlist-next', 'switch-source'] as const;

export function isCloudDirectorCommand(command: DirectorCommand): boolean {
  return (CLOUD_DIRECTOR_COMMAND_TYPES as readonly string[]).includes(command.type);
}

export type DirectorMessage =
  | { type: 'director:auth'; token: string }
  | { type: 'director:command'; command: DirectorCommand }
  | { type: 'director:state'; state: Record<string, unknown> }
  | { type: 'director:hello'; role: 'host' | 'remote' }
  | { type: 'director:host-offline' };

const validDirectorId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 128;

export function isDirectorCommand(value: unknown): value is DirectorCommand {
  if (!value || typeof value !== 'object') return false;
  const cmd = value as {
    type?: unknown;
    sceneId?: unknown;
    layout?: unknown;
    seconds?: unknown;
    command?: unknown;
    sourceId?: unknown;
    state?: unknown;
    active?: unknown;
    source?: unknown;
    channel?: unknown;
    muted?: unknown;
    gain?: unknown;
    graphic?: unknown;
    visible?: unknown;
    action?: unknown;
    avatarId?: unknown;
    mute?: unknown;
    format?: unknown;
    rect?: unknown;
    color?: unknown;
  };
  switch (cmd.type) {
    case 'take':
    case 'cut':
    case 'toggle-mic':
    case 'toggle-captions':
    case 'ping':
    case 'playlist-next':
      return true;
    case 'standby':
      return typeof cmd.active === 'boolean';
    case 'switch-source':
      return (
        cmd.source !== null && typeof cmd.source === 'object' && Object.keys(cmd.source).length > 0
      );
    case 'avatar-audio':
      return validDirectorId(cmd.avatarId) && typeof cmd.mute === 'boolean';
    case 'avatar-gain':
      return validDirectorId(cmd.avatarId) && typeof cmd.gain === 'number' && Number.isFinite(cmd.gain) && cmd.gain >= 0 && cmd.gain <= 1;
    case 'cue-avatar':
      return validDirectorId(cmd.avatarId);
    case 'avatar-floor':
      return cmd.avatarId === null || validDirectorId(cmd.avatarId);
    case 'avatar-layout':
      return (DIRECTOR_AVATAR_LAYOUTS as readonly unknown[]).includes(cmd.layout);
    case 'source-frame':
      return validDirectorId(cmd.sceneId) && validDirectorId(cmd.sourceId) &&
        (cmd.format === 'landscape' || cmd.format === 'portrait') && validDirectorFrame(cmd.rect);
    case 'source-color':
      return validDirectorId(cmd.sceneId) && validDirectorId(cmd.sourceId) && validDirectorColor(cmd.color);
    case 'source-reset':
      return validDirectorId(cmd.sceneId) && validDirectorId(cmd.sourceId);
    case 'set-audio':
      return (DIRECTOR_AUDIO_CHANNELS as readonly unknown[]).includes(cmd.channel) && typeof cmd.muted === 'boolean';
    case 'set-gain':
      return (DIRECTOR_AUDIO_CHANNELS as readonly unknown[]).includes(cmd.channel) &&
        typeof cmd.gain === 'number' && Number.isFinite(cmd.gain) && cmd.gain >= 0 && cmd.gain <= 1;
    case 'set-graphic':
      return (DIRECTOR_GRAPHICS as readonly unknown[]).includes(cmd.graphic) && typeof cmd.visible === 'boolean';
    case 'video-transport':
      return cmd.action === 'play' || cmd.action === 'pause' || cmd.action === 'restart';
    case 'rundown':
      return cmd.action === 'next' || cmd.action === 'previous' || cmd.action === 'pause' || cmd.action === 'resume';
    case 'select-scene':
      return typeof cmd.sceneId === 'string' && cmd.sceneId.length > 0 && cmd.sceneId.length <= 128;
    case 'set-layout':
      return typeof cmd.layout === 'string' && cmd.layout.length > 0;
    case 'save-clip':
      return cmd.seconds === undefined || (typeof cmd.seconds === 'number' && Number.isInteger(cmd.seconds) && cmd.seconds > 0 && cmd.seconds <= 120);
    case 'teleprompter':
      return isTeleprompterCommand(cmd.command);
    case 'tally':
      return (
        typeof cmd.sourceId === 'string' &&
        (cmd.state === 'program' || cmd.state === 'preview' || cmd.state === 'off')
      );
    default:
      return false;
  }
}

/** Parse a raw relayed message. Null when it is not a director message. */
export function parseDirectorMessage(raw: string): DirectorMessage | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const msg = parsed as { type?: unknown; token?: unknown; command?: unknown; state?: unknown; role?: unknown };
    switch (msg.type) {
      case 'director:auth':
        return typeof msg.token === 'string' ? { type: 'director:auth', token: msg.token } : null;
      case 'director:command':
        return isDirectorCommand(msg.command)
          ? { type: 'director:command', command: msg.command }
          : null;
      case 'director:state':
        return msg.state && typeof msg.state === 'object'
          ? { type: 'director:state', state: msg.state as Record<string, unknown> }
          : null;
      case 'director:host-offline':
        return { type: 'director:host-offline' };
      case 'director:hello':
        return msg.role === 'host' || msg.role === 'remote'
          ? { type: 'director:hello', role: msg.role }
          : null;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Random director token (client-side generation for the invite link
 * preview only — the server-issued token is authoritative). */
export function generateDirectorToken(): string {
  try {
    const uuid =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return `dir_${uuid.replace(/-/g, '')}`;
  } catch {
    return `dir_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  }
}

/** Constant-shape comparison so a wrong token takes the same path. */
export function verifyDirectorToken(stored: string, presented: string): boolean {
  if (!stored || !presented || stored.length !== presented.length) return false;
  let diff = 0;
  for (let i = 0; i < stored.length; i++) {
    diff |= stored.charCodeAt(i) ^ presented.charCodeAt(i);
  }
  return diff === 0;
}

/** WebSocket URL for the director room on the API host. */
export function directorWsUrl(roomId: string, token: string): string {
  return buildWsUrl(`/ws/director/${encodeURIComponent(roomId)}?token=${encodeURIComponent(token)}`);
}

/** Issue a director token from the API (authenticated as the streamer). */
export async function issueDirectorToken(
  roomId: string,
  sessionToken: string,
): Promise<{ token: string; hostToken: string; roomId: string; expiresAt: number }> {
  const res = await fetch('/api/director/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({ roomId }),
  });
  if (!res.ok) {
    throw new Error(`Director token request failed (${res.status})`);
  }
  const issued = await res.json() as { token: string; hostToken?: string; roomId: string; expiresAt: number };
  if (!issued.hostToken) throw new Error('The Director relay needs to be updated before issuing new links.');
  return { ...issued, hostToken: issued.hostToken };
}

export async function revokeDirectorToken(roomId: string, sessionToken: string): Promise<void> {
  const res = await fetch('/api/director/token', {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({ roomId }),
  });
  if (!res.ok) {
    throw new Error(`Director token revoke failed (${res.status})`);
  }
}

export type DirectorTransport = {
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
};

export type DirectorTransportFactory = (url: string) => DirectorTransport;

export type RemoteDirectorStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

/**
 * One side of the director link — used by the studio host (receives
 * commands) and by a remote device (sends them). The same class serves
 * both roles; `role` only decides which hello is announced.
 */
export class RemoteDirectorSession {
  private createTransport: DirectorTransportFactory;
  private transport: DirectorTransport | null = null;
  private status: RemoteDirectorStatus = 'disconnected';
  private statusListeners = new Set<(status: RemoteDirectorStatus) => void>();
  private commandListeners = new Set<(command: DirectorCommand) => void>();
  private stateListeners = new Set<(state: Record<string, unknown>) => void>();
  private helloListeners = new Set<(role: 'host' | 'remote') => void>();

  constructor(
    private roomId: string,
    private token: string,
    private role: 'host' | 'remote',
    options: { createTransport?: DirectorTransportFactory } = {},
  ) {
    this.createTransport =
      options.createTransport ??
      ((url) => new WebSocket(url) as unknown as DirectorTransport);
  }

  getStatus(): RemoteDirectorStatus {
    return this.status;
  }

  onStatusChange(listener: (status: RemoteDirectorStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onCommand(listener: (command: DirectorCommand) => void): () => void {
    this.commandListeners.add(listener);
    return () => this.commandListeners.delete(listener);
  }

  onState(listener: (state: Record<string, unknown>) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onHello(listener: (role: 'host' | 'remote') => void): () => void {
    this.helloListeners.add(listener);
    return () => this.helloListeners.delete(listener);
  }

  private setStatus(status: RemoteDirectorStatus): void {
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }

  connect(): void {
    if (this.transport) return;
    this.setStatus('connecting');
    const transport = this.createTransport(directorWsUrl(this.roomId, this.token));
    this.transport = transport;
    transport.onopen = () => {
      if (this.transport !== transport) return;
      transport.send(JSON.stringify({ type: 'director:hello', role: this.role }));
      this.setStatus('connected');
    };
    transport.onmessage = (event) => {
      if (this.transport !== transport) return;
      const msg = parseDirectorMessage(event.data);
      if (!msg) return;
      if (msg.type === 'director:command') {
        for (const listener of this.commandListeners) listener(msg.command);
      } else if (msg.type === 'director:state') {
        for (const listener of this.stateListeners) listener(msg.state);
      } else if (msg.type === 'director:host-offline') {
        for (const listener of this.stateListeners) listener({});
      } else if (msg.type === 'director:hello') {
        for (const listener of this.helloListeners) listener(msg.role);
      }
    };
    transport.onerror = () => { if (this.transport === transport) this.setStatus('error'); };
    transport.onclose = () => {
      if (this.transport !== transport) return;
      this.transport = null;
      this.setStatus('disconnected');
    };
  }

  disconnect(): void {
    try {
      this.transport?.close();
    } catch {
      // Close is best-effort.
    }
    this.transport = null;
    this.setStatus('disconnected');
  }

  /** Send a command (remote side). Unknown commands are never sent. */
  sendCommand(command: DirectorCommand): boolean {
    if (this.role !== 'remote' || !this.transport || this.status !== 'connected') return false;
    if (!isDirectorCommand(command)) return false;
    try {
      this.transport.send(JSON.stringify({ type: 'director:command', command }));
      return true;
    } catch {
      return false;
    }
  }

  /** Broadcast studio state to connected remotes (host side). */
  sendState(state: Record<string, unknown>): boolean {
    if (this.role !== 'host' || !this.transport || this.status !== 'connected') return false;
    try {
      this.transport.send(JSON.stringify({ type: 'director:state', state }));
      return true;
    } catch {
      return false;
    }
  }
}
