export enum Platform {
  YOUTUBE = 'YouTube',
  FACEBOOK = 'Facebook',
  TWITCH = 'Twitch',
  TIKTOK = 'TikTok',
  KICK = 'Kick',
  X_TWITTER = 'X (Twitter)',
  RUMBLE = 'Rumble',
  LINKEDIN = 'LinkedIn',
  CUSTOM_RTMP = 'Custom RTMP',
}

export enum LayoutMode {
  FULL_CAM = 'FULL_CAM',
  FULL_SCREEN = 'FULL_SCREEN',
  PIP = 'PIP',
  SPLIT = 'SPLIT',
  NEWSROOM = 'NEWSROOM',
  PORTRAIT = 'PORTRAIT',
}

export enum OnlineStatus {
  ONLINE = 'online',
  IDLE = 'idle',
  OFFLINE = 'offline',
}

export type MediaType = 'image' | 'video' | 'audio';

export interface Destination {
  id: string;
  platform: Platform;
  name: string;
  streamKey: string;
  serverUrl?: string;
  authType: 'manual' | 'oauth';
  oauthTokenId?: string;
  oauthTargetId?: string;
  youtubeVisibility?: 'unlisted' | 'public' | 'private';
  isEnabled: boolean;
  status: 'offline' | 'connecting' | 'live' | 'error';
  liveChatId?: string;
  liveVideoId?: string;
  /**
   * Optional format override for the relay's shared-encode grouping
   * (Assembly Bible Phase 4, item 16). When absent the relay uses the
   * platform default; a destination that declares a different codec
   * or a lower bitrate cap gets its own encode instead of sharing.
   */
  format?: {
    videoCodec?: string;
    audioCodec?: string;
    container?: string;
    /** Maximum video bitrate this ingest accepts, kbps. */
    maxVideoBitrateKbps?: number;
  };
}

export interface StreamConfig {
  title: string;
  description: string;
}

export interface MediaAsset {
  id: string;
  type: MediaType;
  url: string;
  name: string;
  /** IndexedDB library id when this asset is persisted locally (item 10). */
  libraryId?: string;
  /** True when the asset is restored from persistent local storage. */
  persistent?: boolean;
}

export interface SceneSource {
  id: string;
  assetId?: string;
  type: 'camera' | 'screen' | 'image' | 'video' | 'text' | 'audio' | 'browser' | 'guest' | 'avatar';
  url?: string;
  /** Display name shown in the source list. Defaults to the type when unset. */
  name?: string;
  /**
   * Persistent registry id of the capture device / media this source is bound
   * to (see services/sourceRegistry.ts). Camera and microphone sources use
   * `camera:<deviceId>` / `mic:<deviceId>` so a reload rebinds the same device.
   */
  deviceId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  opacity: number;
  isVisible: boolean;
  /** Per-source audio level, 0 to 1. Only meaningful for audio/video/screen. */
  volume?: number;
  isMuted?: boolean;
  /**
   * Virtual-anchor config (Phase 6, item 23). Present only on `avatar`
   * sources: which persona this source shows, how its feed arrives, and
   * its per-source audio. The live feed itself is resolved by the
   * compositor from the source's deviceId (`avatar:<personaId>`).
   */
  avatar?: AvatarSourceConfig;
  /** Optional color correction for this picture source. */
  colorAdjustments?: import('./services/directorVisual').SourceColor;
  /** Clockwise rotation in degrees. */
  rotation?: number;
  /** Crop insets in source pixels. */
  crop?: { top: number; bottom: number; left: number; right: number };
  /**
   * Green-screen key for this source (Phase 3, item 14). When set and
   * enabled, the compositor keys the source out on the GPU (WebGL) with
   * a Canvas 2D fallback — see services/compositor/chromaKey.ts.
   */
  chromaKey?: import('./services/compositor/chromaKey').ChromaKeySettings;
  /**
   * Where this source sits in the 9:16 vertical composition, as a
   * normalized rect (0..1 of the portrait frame). When set, the portrait
   * re-stage uses it instead of its default rule (camera full-bleed), so
   * guest layouts can stage host and guest separately for vertical.
   */
  portraitRect?: NormalizedRect;
  /** Session-only explicit 16:9 placement relative to actual output size. */
  directorLandscapeRect?: NormalizedRect;
}

/** A rect in 0..1 units of its frame. */
export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SceneTransition {
  /**
   * `dissolve` is accepted as an alias of `fade` (the docx's name for the
   * cross-fade); the renderer normalizes it — see
   * services/compositor/transitions.ts.
   */
  type: 'cut' | 'fade' | 'dissolve' | 'slide' | 'wipe' | 'zoom';
  /** Milliseconds; 0 means an instant cut regardless of type. */
  duration: number;
  easing: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';
}

export interface Scene {
  id: string;
  name: string;
  description?: string;
  sources: SceneSource[];
  /** How the compositor moves to this scene. Defaults to a 400ms fade. */
  transition?: SceneTransition;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * One entry in the centralized source registry (services/sourceRegistry.ts).
 * Metadata is persisted so every source keeps a stable identifier across
 * reloads; live MediaStream objects are in-memory only and never stored.
 */
export type SourceKind =
  | 'camera'
  | 'microphone'
  | 'screen'
  | 'image'
  | 'video'
  | 'audio'
  | 'browser'
  | 'guest'
  | 'avatar';

/**
 * Virtual anchors / AI avatars (Phase 6, item 23). An avatar source is a
 * first-class scene source: a named persona with a remote media feed
 * (WebRTC peer, LiveKit-compatible room, or a mock feed in tests / when
 * no provider is configured) and its own audio config. The feed itself
 * is a live MediaStream attached to the registry under
 * `avatar:<personaId>` — the compositor draws it like a guest camera and
 * the audio pipeline mixes it on its own `avatar:<personaId>` channel.
 */

/** How an avatar's media feed reaches the studio. */
export type AvatarFeedTransport = 'webrtc' | 'livekit' | 'mock';

/** Avatar providers the studio knows how to talk to. */
export type AvatarProviderId = 'mock' | 'anam' | 'webrtc' | 'livekit';

/** A named virtual anchor the director can put on air. */
export interface AvatarPersona {
  /** Stable id, e.g. `marcus-cole`. Registry id is `avatar:<id>`. */
  id: string;
  /** Display name, e.g. `Marcus Cole`. */
  name: string;
  /** On-air title, e.g. `Lead Anchor, We The People News`. */
  title?: string;
  /** One-line description shown in the picker. */
  description?: string;
  /** Which provider renders this persona. */
  provider: AvatarProviderId;
  /** Provider-side avatar/persona id, when the provider needs one. */
  avatarId?: string;
  /** Provider-side voice id, when the provider needs one. */
  voiceId?: string;
  /** Accent colour for the persona chip / placeholder frame. */
  color?: string;
}

/** Per-avatar audio: the fader/mute/solo the mixer applies to the
 * avatar's own channel (`avatar:<personaId>`). Volumes are 0..1. */
export interface AvatarAudioConfig {
  volume: number;
  isMuted: boolean;
  solo?: boolean;
}

/** Everything a scene source / registry entry needs to know about an
 * avatar, minus the live MediaStream (in-memory only, never persisted). */
export interface AvatarSourceConfig {
  personaId: string;
  provider: AvatarProviderId;
  transport: AvatarFeedTransport;
  /** Remote feed URL / room URL, when the transport needs one. */
  feedUrl?: string;
  /** LiveKit room name, when transport is `livekit`. */
  roomName?: string;
  /** Provider-side avatar id, when the provider needs one. */
  avatarId?: string;
  audio: AvatarAudioConfig;
}

export interface SourceRegistryEntry {
  id: string;
  kind: SourceKind;
  name: string;
  /** Camera / microphone deviceId this entry is bound to, when applicable. */
  deviceId?: string;
  /** Media file, browser-source or remote-guest URL, when applicable. */
  url?: string;
  volume?: number;
  isMuted?: boolean;
  /** Avatar config; present only on `avatar` entries. */
  avatar?: AvatarSourceConfig;
  createdAt: string;
  updatedAt: string;
}

/**
 * A named production project: a reusable snapshot of a whole scene
 * collection plus which scene was live. Stored locally (see
 * hooks/useSceneProjects.ts); there is no account-sync endpoint yet.
 */
export interface ProductionProject {
  id: string;
  name: string;
  scenes: Scene[];
  activeSceneId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BrandingSettings {
  showLowerThird: boolean;
  showTicker: boolean;
  showLogo: boolean;
  showNowPlaying: boolean;
  logoUrl?: string;
  logoPosition: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  logoOpacity: number;
  primaryColor: string;
  accentColor: string;
  presenterName: string;
  presenterTitle: string;
  tickerText: string;
}

export interface AppState {
  isStreaming: boolean;
  isRecording: boolean;
  streamDuration: number;
}

export interface AudioLevels {
  mic: number;
  music: number;
  video: number;
}

export interface AudioConfig {
  micVolume: number;
  musicVolume: number;
  videoVolume: number;
  isMicMuted: boolean;
  isMusicMuted: boolean;
  isVideoMuted: boolean;
}

export interface ModerationResult {
  isAllowed: boolean;
  toxicityScore: number;
  categories: ('spam' | 'harassment' | 'hate' | 'nsfw')[];
  suggestedAction: 'allow' | 'warn' | 'delete' | 'timeout';
  reason?: string;
}

export interface ContentAnalysis {
  sentiment: 'positive' | 'neutral' | 'negative';
  topics: string[];
  engagementSuggestions: string[];
  warnings: string[];
}

export interface VoiceConfig {
  voiceId: string;
  rate: number;
  pitch: number;
  volume: number;
}

export type ScreamTier = 'standard' | 'loud' | 'maximum';

export interface ScreamDonation {
  id: string;
  streamerId: string;
  donorName: string;
  donorEmail?: string;
  amount: number;
  message: string;
  tier: ScreamTier;
  createdAt: Date;
  displayed: boolean;
}

export interface DeviceCapabilities {
  isMobile: boolean;
  isTouchDevice: boolean;
  hasRearCamera: boolean;
  hasMicrophone: boolean;
  maxVideoResolution: { width: number; height: number };
  supportsScreenShare: boolean;
}

export interface StreamSession {
  id: string;
  userId: string;
  startedAt: Date;
  endedAt?: Date;
  durationSeconds: number;
  destinations: string[];
  mode: 'local' | 'cloud';
}

export interface ChatMessage {
  id: string;
  streamId: string;
  userId: string;
  displayName: string;
  content: string;
  createdAt: Date;
  moderation?: ModerationResult;
}

export interface AuthUser {
  id: string;
  email: string;
  role: string;
  onlineStatus?: OnlineStatus;
  accessibilitySettings?: any;
}
