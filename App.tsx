import { useState, useEffect, useRef, useCallback, useMemo, FC } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Destination,
  LayoutMode,
  AppState,
  Platform,
  MediaAsset,
  MediaType,
  BrandingSettings,
  Scene,
} from './types';
import { useAudioPipeline } from './hooks/useAudioPipeline';
import { useMobileLayout } from './hooks/useMobileLayout';
import { useDirectorMode } from './hooks/useDirectorMode';
import { useAutoCaption } from './hooks/useAutoCaption';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { useResourceGuard } from './hooks/useResourceGuard';
import { useStreamQuality } from './hooks/useStreamQuality';
import {
  qualityProfileForResolution,
  type QualityChange,
  type QualitySignals,
} from './services/streamQuality';
import { useLocalRecording } from './hooks/useLocalRecording';
import { useWakeLock } from './hooks/useWakeLock';
import { setBroadcastLive } from './services/pwa';
import {
  saveResumeSession,
  loadResumeSession,
  clearResumeSession,
} from './services/broadcastSession';
import { useEvidenceMarkers } from './hooks/useEvidenceMarkers';
import { useStreamTranscript } from './hooks/useStreamTranscript';
import { useScenes } from './hooks/useScenes';
import { useRundown } from './hooks/useRundown';
import { sourceRegistry } from './services/sourceRegistry';
import { setNativeBroadcastLive } from './services/nativeBridge';
import CanvasCompositor, { CanvasRef, CanvasResolution } from './components/CanvasCompositor';
import ProgramPreview from './components/ProgramPreview';
import DirectorMode from './components/DirectorMode';
import DestinationManager from './components/DestinationManager';
import MediaPreview from './components/MediaPreview';
import LayoutSelector from './components/LayoutSelector';
import MediaBin from './components/MediaBin';
import AudioMixer from './components/AudioMixer';
import BrandingPanel from './components/BrandingPanel';
import BackgroundSelector from './components/BackgroundSelector';
import AuthStatusBanner from './components/AuthStatusBanner';
import ChatStream from './components/ChatStream';
import AIModeratorPanel from './components/AIModeratorPanel';
import CloudBroadcastPanel from './components/CloudBroadcastPanel';
import MusicPlayer from './components/MusicPlayer';
import SceneSelector from './components/SceneSelector';
import GraphicsOverlay, { defaultGraphicsState, GraphicsState } from './components/GraphicsOverlay';
import type { GraphicsEngineState } from './services/graphics/types';
import {
  createEngineState,
  loadEngineState,
  saveEngineState,
} from './services/graphics/storage';
import ResourceHealthBar from './components/ResourceHealthBar';
import VideoTransportBar from './components/VideoTransportBar';
import PWAInstallPrompt from './components/PWAInstallPrompt';
import EvidenceMarkerPanel from './components/EvidenceMarkerPanel';
import LegalOverlays from './components/LegalOverlays';
import type { LegalCitation } from './components/LegalOverlays';
import PostStreamPanel from './components/PostStreamPanel';
import RundownPanel from './components/RundownPanel';
import StreamScheduler from './components/StreamScheduler';
import { RTMPSender } from './services/RTMPSender';
import type { BroadcastStatus, RecordingEvent } from './services/destinationRouter';
import { registerRecording, registerRecoveredRecording } from './services/recordingService';
import { validateProgramStream } from './services/streaming/broadcastValidation';
import { ClipBuffer, DEFAULT_CLIP_BUFFER_SECONDS } from './services/clipBuffer';
import ProToolsPanel from './components/ProToolsPanel';
import { postTeleprompterCommand } from './services/teleprompter';
import {
  DEFAULT_CHROMA_KEY,
  type ChromaKeySettings,
} from './services/compositor/chromaKey';
import {
  DEFAULT_CAPTION_GRAPHICS,
  type CaptionGraphicsSettings,
} from './services/captionGraphics';
import type { DualFormatId } from './services/dualFormat';
import type { DirectorCommand } from './services/remoteDirector';
import { computeTallyStates, tallyToGuestAction, type TallyState } from './services/tally';
import {
  GuestHostService,
  GuestConnection,
  WaitingGuest,
  GuestControlAction,
  ConnectionQuality,
  generateRoomId,
  generateGuestInviteUrl,
} from './services/webrtcGuestService';
import {
  createGuestInvite,
  generatePairingQrDataUrl,
  type GuestInvite,
} from './services/guestInvites';
import { guestSourceId } from './services/sourceRegistry';
import { useAuth } from './contexts/AuthContext';
import {
  createScreamAlert,
  ScreamAlert,
  DEFAULT_SCREAM_SETTINGS,
} from './services/chatScreamer';
import { useScreamDirectorQueue } from './services/screamQueue';
import ScreamQueuePanel from './components/ScreamQueuePanel';
import ScreamOverlay from './components/ScreamOverlay';
import { apiRequest, ApiRequestError, buildApiUrl, buildWsUrl } from './services/apiClient';
import { chatAggregator, AggregatedMessage } from './services/chatAggregator';
import { unifiedChatStore } from './services/unifiedChat';
import { useUnifiedChat } from './hooks/useUnifiedChat';
import { isAdminEmail } from './services/stripe';
import { getInternalStudioBridgeState } from './services/internalStudioBridge';
import {
  evaluateWithAIModerator,
  generateAIModeratorEngagement,
  getAIModeratorConfig,
  getDefaultAIModeratorConfig,
  saveAIModeratorConfig,
  type AIModeratorUsage,
} from './services/aiModeratorService';
import { getCurrentSessionToken } from './services/backend';
import { importMediaFiles, loadLibraryAssets, blobToObjectUrl } from './services/mediaLibrary';
import {
  deleteMedia as deleteLibraryMedia,
  getMedia as getLibraryMedia,
} from './services/mediaStore';
import {
  Settings,
  Layers,
  Mic,
  MicOff,
  Video,
  VideoOff,
  Monitor,
  Radio,
  Palette,
  Music,
  Disc,
  Play,
  Square,
  Zap,
  Scissors,
  Subtitles,
  Users,
  Copy,
  Check,
  X,
  SplitSquareVertical,
  Trophy,
  Pause,
  Circle,
  FlipHorizontal2,
  Eye,
  LogOut,
  ChevronDown,
  Bookmark,
  Scale,
  FileText,
  Calendar,
  ChevronUp,
  Clapperboard,
  QrCode,
  UserCheck,
  UserX,
  Signal,
  RefreshCw,
  PhoneOff,
} from 'lucide-react';

// ─── helpers ────────────────────────────────────────────────────────────────

const isMobileViewport = () => window.innerWidth < 768;

// ─── component ──────────────────────────────────────────────────────────────

const App: FC = () => {
  const navigate = useNavigate();
  const { user, userProfile, sessionToken, logout } = useAuth();

  // mobile layout detection
  const { isLandscape, isCompactLandscape, mobileTip, setMobileTip } = useMobileLayout();
  const director = useDirectorMode();
  const [isMobile, setIsMobile] = useState(isMobileViewport);

  useEffect(() => {
    const onResize = () => setIsMobile(isMobileViewport());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // camera / screen streams
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  // Registry ids of the live camera / screen streams, so stopping them goes
  // through the source registry (which stops the tracks) instead of raw
  // mediaDevices calls.
  const cameraSourceIdRef = useRef<string | null>(null);
  const screenSourceIdRef = useRef<string | null>(null);
  const [isMirrored, setIsMirrored] = useState(false);

  // sidebar / bottom-tab navigation
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [activeTab, setActiveTab] = useState<
    'studio' | 'destinations' | 'branding' | 'media' | 'graphics' | 'chat'
  >('studio');

  // Switcher: program/preview multiview
  const [multiviewEnabled, setMultiviewEnabled] = useState(false);
  const previewCanvasRef = useRef<CanvasRef | null>(null);

  // Phase 3, item 14 — professional production tools
  const [chromaKey, setChromaKey] = useState<ChromaKeySettings>(DEFAULT_CHROMA_KEY);
  const [captionGraphics, setCaptionGraphics] =
    useState<CaptionGraphicsSettings>(DEFAULT_CAPTION_GRAPHICS);
  const [activeFormat, setActiveFormat] = useState<DualFormatId>('landscape');
  const [replayBufferSeconds, setReplayBufferSeconds] = useState(DEFAULT_CLIP_BUFFER_SECONDS);
  /** Source id cued on preview by the multiview wall / remote director. */
  const [previewSourceId, setPreviewSourceId] = useState<string | null>(null);

  // Graphics/scoreboard overlay state
  const [graphicsState, setGraphicsState] = useState<GraphicsState>(defaultGraphicsState);

  // Graphics engine (Phase 3, item 12): editable items + branding kits.
  // Loaded once from localStorage; every change is persisted so a show's
  // graphics survive a reload.
  const [engineGraphics, setEngineGraphics] = useState<GraphicsEngineState>(
    () => loadEngineState() ?? createEngineState(),
  );
  useEffect(() => {
    saveEngineState(engineGraphics);
  }, [engineGraphics]);

  // Resource guard — protects phones from freezing
  const resourceGuard = useResourceGuard(true);

  // canvas / media state
  const [layout, setLayout] = useState<LayoutMode>(LayoutMode.FULL_CAM);
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [activeImageUrl, setActiveImageUrl] = useState<string | null>(null);
  const [activeVideoUrl, setActiveVideoUrl] = useState<string | null>(null);
  const [activeBackgroundUrl, setActiveBackgroundUrl] = useState<string | null>(null);
  const [activeBackgroundId, setActiveBackgroundId] = useState<string | null>(null);
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const [activeImageId, setActiveImageId] = useState<string | null>(null);
  const [activeAudioId, setActiveAudioId] = useState<string | null>(null);
  const [musicElement, setMusicElement] = useState<HTMLAudioElement | null>(null);
  // ── Chat Screamer director queue (item 20) ────────────────────────────
  // Paid screams arrive via the scream WebSocket room and go through this
  // queue before airing: fraud-flagged / review-mode alerts wait for the
  // director, and the emergency mute holds everything. `activeScream` is
  // the alert currently on air — the compositor and ScreamOverlay render it.
  const screamQueue = useScreamDirectorQueue(DEFAULT_SCREAM_SETTINGS);
  const screamQueueRef = useRef(screamQueue);
  screamQueueRef.current = screamQueue;
  const activeScream = screamQueue.activeAlert;
  const [mediaError, setMediaError] = useState<string | null>(null);

  // audio mixer
  const [micVolume, setMicVolume] = useState(1.0);
  const [musicVolume, setMusicVolume] = useState(0.3);
  const [videoVolume, setVideoVolume] = useState(0.8);
  const [screenVolume, setScreenVolume] = useState(0.8);
  const [mediaTab, setMediaTab] = useState<MediaType>('image');
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [musicMuted, setMusicMuted] = useState(false);
  const [videoMuted, setVideoMuted] = useState(false);
  const [screenMuted, setScreenMuted] = useState(false);
  const [musicSolo, setMusicSolo] = useState(false);
  const [videoSolo, setVideoSolo] = useState(false);
  const [screenSolo, setScreenSolo] = useState(false);
  // Music ducking while the mic is speaking (AudioMixerEngine, item 3).
  const [duckingEnabled, setDuckingEnabled] = useState(true);

  // branding
  const [branding, setBranding] = useState<BrandingSettings>({
    primaryColor: '#6366f1',
    accentColor: '#818cf8',
    showLowerThird: false,
    showTicker: false,
    showNowPlaying: false,
    showLogo: false,
    logoPosition: 'top-right',
    logoOpacity: 1.0,
    tickerText: '',
    presenterName: user?.displayName || '',
    presenterTitle: 'Streamer',
  });

  // stream / recording state
  const [appState, setAppState] = useState<AppState & { streamDuration: number; bitrate: number }>({
    isStreaming: false,
    isRecording: false,
    streamDuration: 0,
    bitrate: 0,
  });

  const [destinations, setDestinations] = useState<Destination[]>([]);
  // Real broadcast health from the relay (live vs connecting vs failed),
  // never "the connect call succeeded". Updated by RTMPSender.
  const [broadcastHealth, setBroadcastHealth] = useState<BroadcastStatus | null>(null);
  // Session id of the last broadcast, kept across a reload so the director
  // can rejoin a still-live session instead of starting a second broadcast.
  // Loaded from sessionStorage first, then the localStorage mirror
  // (services/broadcastSession.ts) — the mirror is what survives Android
  // terminating the browser while the studio sits in the background.
  const [resumeSessionId, setResumeSessionId] = useState<string | null>(() =>
    loadResumeSession(),
  );
  // In-flight GO LIVE guard: repeated presses share one start, never a
  // second broadcast (RTMPSender dedups too; this also disables the UI).
  const broadcastStartingRef = useRef(false);
  const [isBroadcastStarting, setIsBroadcastStarting] = useState(false);
  const sceneLibrary = useScenes();
  // Broadcast rundown (Phase 3, item 11): drives real scene switches
  // through the scene library; the director can override it at any time
  // from the scene grid.
  const rundown = useRundown(sceneLibrary.switchScene);
  // The live scene is resolved from the library by id inside useScenes, so a
  // rename, a reorder or a delete while on air is reflected on the canvas
  // automatically — no snapshot-mirroring effect is needed here.
  const activeScene = sceneLibrary.activeScene;
  const [liveMessages, setLiveMessages] = useState<AggregatedMessage[]>([]);
  const [highlightedCommentId, setHighlightedCommentId] = useState<string | null>(null);
  // Unified live chat (Item 19): search / pin / spam filter / blocked users /
  // gated replies, layered over the platform aggregator feed.
  const unifiedChat = useUnifiedChat();
  const commentPreviousLowerThirdRef = useRef<GraphicsState['lowerThird'] | null>(null);
  const [aiModeratorConfig, setAiModeratorConfig] = useState(getDefaultAIModeratorConfig);
  const [aiModeratorUsage, setAiModeratorUsage] = useState<AIModeratorUsage | null>(null);
  const [aiModeratorAvailable, setAiModeratorAvailable] = useState(false);
  const [aiModeratorSaving, setAiModeratorSaving] = useState(false);
  const processedModeratorMessageIdsRef = useRef<Set<string>>(new Set());
  const aiReplyTimesRef = useRef<number[]>([]);
  const lastAiActionAtRef = useRef(0);
  const lastChatActivityAtRef = useRef(Date.now());
  const lastInternalBridgeEventRef = useRef<string | null>(null);

  useEffect(() => {
    if (!sessionToken) return;
    let active = true;
    void getAIModeratorConfig(sessionToken)
      .then((result) => {
        if (!active) return;
        // A partial or empty response must not put undefined into state — every
        // later read of aiModeratorConfig.enabled would throw and take the whole
        // Studio down with it.
        setAiModeratorConfig(result?.config ?? getDefaultAIModeratorConfig());
        setAiModeratorUsage(result?.usage ?? null);
        setAiModeratorAvailable(Boolean(result?.available));
      })
      .catch((error) => console.warn('AI Co-Host config load failed:', error));
    return () => {
      active = false;
    };
  }, [sessionToken]);

  // auto-captions
  const {
    caption,
    isActive: captionsOn,
    isSupported: captionsSupported,
    toggle: toggleCaptions,
  } = useAutoCaption();

  // evidence markers & stream transcript
  const evidenceMarkers = useEvidenceMarkers(appState.streamDuration);
  const streamTranscript = useStreamTranscript();

  // guest cameras
  const [guestRoomId] = useState(() => generateRoomId());
  const [guestConnections, setGuestConnections] = useState<GuestConnection[]>([]);
  // Guests who asked to join and are waiting for the director to admit them.
  const [waitingGuests, setWaitingGuests] = useState<WaitingGuest[]>([]);
  // Latest polled connection quality per connected guest (getStats-derived).
  const [guestQuality, setGuestQuality] = useState<Record<string, ConnectionQuality>>({});
  // Per-guest mixer state (fader/mute live in the audio engine; these are
  // the UI mirrors, same pattern as micVolume/isMicMuted).
  const [guestVolumes, setGuestVolumes] = useState<Record<string, number>>({});
  const [guestMuted, setGuestMuted] = useState<Record<string, boolean>>({});
  // Remote mic/camera state the director last requested of each guest.
  const [guestRemoteMicMuted, setGuestRemoteMicMuted] = useState<Record<string, boolean>>({});
  const [guestRemoteCamOff, setGuestRemoteCamOff] = useState<Record<string, boolean>>({});
  const [showGuestInvite, setShowGuestInvite] = useState(false);
  const [inviteCopied, setInviteCopied] = useState(false);
  // Expiring invite + QR pairing code for the current room (Phase 2, item 9).
  const [guestInvite, setGuestInvite] = useState<GuestInvite | null>(null);
  const [guestInviteQr, setGuestInviteQr] = useState<string | null>(null);
  const [guestInviteError, setGuestInviteError] = useState<string | null>(null);
  const [showRecordingStopConfirm, setShowRecordingStopConfirm] = useState(false);
  const [showScreamDemo, setShowScreamDemo] = useState(false);
  const [screamDemoName, setScreamDemoName] = useState('');
  const [screamDemoAmount, setScreamDemoAmount] = useState('50');

  // ── WebSocket scream room: listen for real donation alerts ────────────────
  const screamWsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!user?.uid) return;

    // Connect to the scream WebSocket room for this streamer. The server
    // only admits the streamer themself (the token must belong to the uid
    // in the path). buildWsUrl maps http -> ws correctly; the old hand-rolled
    // replace turned http origins into wss:// and broke local/dev sockets.
    let closed = false;
    let reconnectTimer: number | undefined;

    const connect = () => {
      const token = getCurrentSessionToken();
      if (!token) return;
      const screamWsUrl = `${buildWsUrl(`/ws/scream/${user.uid}`)}?token=${encodeURIComponent(token)}`;

      try {
        const ws = new WebSocket(screamWsUrl);
        screamWsRef.current = ws;

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === 'scream_alert' && msg.alert) {
              const alert = createScreamAlert(
                msg.alert.donorName || 'Anonymous',
                Number(msg.alert.amount) || 5,
                msg.alert.message || '',
                user.uid,
              );
              // The server already fraud-screened + approved this payment;
              // it airs through the director queue (a muted show holds it
              // for the director instead of flashing it on air).
              if (alert) screamQueueRef.current.enqueue(alert, true);
            } else if (msg.type === 'scream_queued' && msg.alert) {
              // Held for review (fraud flag, review mode, or muted show):
              // the server's verdict rides on the payload — queue as-is.
              screamQueueRef.current.enqueueRemote(msg.alert);
            }
          } catch {
            // Bad message — ignore
          }
        };

        ws.onclose = () => {
          // Reconnect through connect() so onmessage/onclose are reattached.
          // A bare `new WebSocket(...)` here used to leave the studio
          // permanently deaf to donation alerts after the first disconnect.
          if (closed) return;
          reconnectTimer = window.setTimeout(() => {
            if (!closed && user?.uid) connect();
          }, 5000);
        };
      } catch {
        // WebSocket not available
      }
    };

    connect();

    return () => {
      closed = true;
      window.clearTimeout(reconnectTimer);
      screamWsRef.current?.close();
      screamWsRef.current = null;
    };
  }, [user?.uid]);
  const [showPostStream, setShowPostStream] = useState(false);
  const [showMobileDrawer, setShowMobileDrawer] = useState(false);
  const [activeCitationId, setActiveCitationId] = useState<string | null>(null);
  const [activeCitation, setActiveCitation] = useState<LegalCitation | null>(null);
  const guestServiceRef = useRef<GuestHostService | null>(null);

  // refs
  const canvasRef = useRef<CanvasRef>(null);
  const rtmpSenderRef = useRef<RTMPSender | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunks = useRef<Blob[]>([]);

  // Canvas output resolution (cycles all four compositor profiles)
  const [canvasResolution, setCanvasResolution] = useState<CanvasResolution>('720p');
  const [canvasFrameRate, setCanvasFrameRate] = useState<number>(30);
  // Relay-reported received bitrate, mirrored into a ref so the quality
  // tick always reads the latest value without re-keying its interval.
  const bitrateRef = useRef(0);
  const lastDroppedChunksRef = useRef(0);

  /**
   * Intelligent stream-quality adjustment (Assembly Bible Phase 1, item 5):
   * the ResourceGuard's device signals + relay throughput + renderer
   * encoder performance + router queue depth drive the quality controller,
   * which steps the renderer profile AND the encoder bitrate. Runs only
   * while a broadcast is live; the manual resolution buttons below are the
   * director override (they go through the same controller so its state
   * stays the single source of truth).
   */
  const getQualitySignals = useCallback((): QualitySignals => {
    const routerStats = rtmpSenderRef.current?.getStats()?.routerStats;
    const rendererStats = canvasRef.current?.getRendererStats?.() ?? null;
    const droppedChunks = routerStats?.droppedChunks ?? 0;
    const droppedChunksDelta = Math.max(0, droppedChunks - lastDroppedChunksRef.current);
    lastDroppedChunksRef.current = droppedChunks;
    return {
      throughputKbps: bitrateRef.current > 0 ? bitrateRef.current : undefined,
      encoderFrameMs: rendererStats?.avgFrameMs,
      droppedFrames: resourceGuard.droppedFrames,
      queueBytes: (routerStats?.bufferedBytes ?? 0) + (routerStats?.socketBufferedBytes ?? 0),
      droppedChunksDelta,
      memoryPressure: resourceGuard.memoryPressure,
      level: resourceGuard.level,
      fps: resourceGuard.fps,
    };
  }, [resourceGuard.droppedFrames, resourceGuard.memoryPressure, resourceGuard.level, resourceGuard.fps]);

  const applyQualityChange = useCallback((change: QualityChange): boolean => {
    // Renderer profile: canvas resize + draw-loop re-pace, same persistent
    // output stream (Item 2 guarantee — no stream recreation).
    setCanvasResolution(change.profile.compositorProfile);
    setCanvasFrameRate(change.profile.frameRate);
    const sender = rtmpSenderRef.current;
    if (!sender || !sender.isConnected()) return true;
    // Encoder bitrate: controlled restart, session/destinations preserved
    // (DestinationRouter.applyEncoderBitrate). False defers the change —
    // the hook retries it on the next tick.
    return sender.applyQuality(change.profile.videoBitrateBps);
  }, []);

  const streamQuality = useStreamQuality({
    enabled: appState.isStreaming,
    getSignals: getQualitySignals,
    onApply: applyQualityChange,
  });

  const cycleCanvasResolution = () => {
    const order: CanvasResolution[] = ['720p', '1080p', '480p', '360p'];
    const next = order[(order.indexOf(canvasResolution) + 1) % order.length];
    streamQuality.setManual(qualityProfileForResolution(next));
  };

  // Safe local recording (chunked, memory-aware)
  const [recordingQuality, setRecordingQuality] = useState<'auto' | 'high' | 'medium' | 'low'>(
    'auto',
  );
  const localRecording = useLocalRecording({ quality: recordingQuality }, resourceGuard.level);
  const clipBufferRef = useRef<ClipBuffer | null>(null);

  // audio pipeline — the mixer's master output (combinedStream) is the
  // audio the broadcast and the local recording consume (see
  // handleBroadcast / toggleRecording). The compositor's program stream
  // is video-only; the audio comes from here.
  // NOTE: the hook returns extra fields (guestLevels, sceneVideoLevel,
  // audienceMonitorEnabled, toggleAudienceMonitor) that the App.test.tsx
  // mock does not provide — destructure them with defaults.
  const {
    initAudio,
    combinedStream,
    levels,
    guestLevels = {},
    sceneVideoLevel = 0,
    audienceMonitorEnabled = false,
    toggleAudienceMonitor,
    setGuestVolume: setGuestChannelVolume = () => {},
    setGuestMuted: setGuestChannelMuted = () => {},
    attachExternalStream: attachSoundboardStream = () => false,
    detachExternalChannel: detachSoundboardChannel = () => {},
  } = useAudioPipeline({
    micStream: cameraStream,
    screenStream,
    musicElement,
    videoElement: canvasRef.current?.getVideoElement(),
    sceneVideoElements: canvasRef.current?.getSceneVideoElements() ?? [],
    guestStreams: guestConnections.map((g) => ({
      id: g.id,
      stream: g.stream,
      displayName: g.displayName,
    })),
    micVolume,
    musicVolume,
    videoVolume,
    screenVolume,
    isMicMuted,
    musicMuted,
    videoMuted,
    screenMuted,
    musicSolo,
    videoSolo,
    screenSolo,
    duckingEnabled,
  });

  // Auto-initialize audio pipeline on studio load so combinedStream is ready
  useEffect(() => {
    initAudio();
  }, [initAudio]);

  // ── media fetch ────────────────────────────────────────────────────────────

  const fetchMedia = useCallback(async () => {
    let serverAssets: MediaAsset[] = [];
    try {
      const data = await apiRequest<{ assets?: MediaAsset[] }>('/api/media/list', {
        token: sessionToken,
      });
      serverAssets = data?.assets || [];
      setMediaError(null);
    } catch (e) {
      console.error(e);
      const message =
        e instanceof ApiRequestError ? e.message : 'Failed to load media assets. Please try again.';
      setMediaError(message);
    }
    // Rehydrate the permanent local library (IndexedDB): blobs saved by
    // the library survive a reload, unlike the old temp object URLs.
    // A failed server list must not hide the local library, and a failed
    // local read must not hide the server list.
    try {
      const localAssets = await loadLibraryAssets();
      for (const asset of localAssets) {
        localObjectUrlsRef.current.set(asset.id, asset.url);
      }
      const localIds = new Set(localAssets.map((a) => a.id));
      setAssets([...localAssets, ...serverAssets.filter((a) => !localIds.has(a.id))]);
    } catch (e) {
      console.error(e);
      setAssets(serverAssets);
    }
  }, [sessionToken]);

  useEffect(() => {
    fetchMedia();
  }, [fetchMedia]);

  // ── guest host service ─────────────────────────────────────────────────────

  useEffect(() => {
    const svc = new GuestHostService(
      guestRoomId,
      (guest) => {
        // A connected camera becomes a selectable source in the scene
        // editor: registry entry + live stream, bound by `guest:<id>`.
        sourceRegistry.registerGuestSource(guest.id, guest.displayName);
        sourceRegistry.attachLiveStream(guestSourceId(guest.id), guest.stream);
        setGuestConnections((prev) => [...prev.filter((g) => g.id !== guest.id), guest]);
      },
      (id) => {
        sourceRegistry.releaseSource(guestSourceId(id));
        setGuestConnections((prev) => prev.filter((g) => g.id !== id));
        setGuestQuality((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      },
      {
        onGuestWaiting: (guest) =>
          setWaitingGuests((prev) => [...prev.filter((g) => g.id !== guest.id), guest]),
        onWaitingGuestLeft: (id) => setWaitingGuests((prev) => prev.filter((g) => g.id !== id)),
        onGuestQuality: (id, quality) =>
          setGuestQuality((prev) =>
            prev[id]?.score === quality.score && prev[id]?.level === quality.level
              ? prev
              : { ...prev, [id]: quality },
          ),
      },
    );
    svc.connect();
    guestServiceRef.current = svc;
    return () => svc.disconnect();
  }, [guestRoomId]);

  /** Mint (or reuse) the expiring invite + QR code for the guest modal. */
  const openGuestInvite = useCallback(async () => {
    setShowGuestInvite(true);
    setGuestInviteError(null);
    if (guestInvite && guestInvite.expiresAt > Date.now()) return;
    try {
      const invite = await createGuestInvite(guestRoomId, { token: sessionToken ?? undefined });
      setGuestInvite(invite);
      setGuestInviteQr(await generatePairingQrDataUrl(invite.inviteUrl));
    } catch (err) {
      // No server / not signed in: the modal falls back to the legacy bare
      // link and says so, instead of pretending the invite is expiring.
      setGuestInvite(null);
      setGuestInviteQr(null);
      setGuestInviteError(
        err instanceof Error ? err.message : 'Could not create an expiring invite.',
      );
    }
  }, [guestInvite, guestRoomId, sessionToken]);

  /** Force a fresh invite (rotates the link/QR). */
  const refreshGuestInvite = useCallback(async () => {
    setGuestInvite(null);
    setGuestInviteQr(null);
    setGuestInviteError(null);
    try {
      const invite = await createGuestInvite(guestRoomId, { token: sessionToken ?? undefined });
      setGuestInvite(invite);
      setGuestInviteQr(await generatePairingQrDataUrl(invite.inviteUrl));
    } catch (err) {
      setGuestInviteError(
        err instanceof Error ? err.message : 'Could not create an expiring invite.',
      );
    }
  }, [guestRoomId, sessionToken]);

  const copyGuestInvite = async () => {
    const url = guestInvite?.inviteUrl ?? generateGuestInviteUrl(guestRoomId);
    await navigator.clipboard.writeText(url).catch(() => {});
    setInviteCopied(true);
    setTimeout(() => setInviteCopied(false), 2500);
  };

  /** Add a connected guest camera to the on-air scene as a source. */
  const addGuestToScene = (guest: GuestConnection) => {
    if (!activeScene) {
      setMobileTip('Select a scene first, then add the guest.');
      return;
    }
    const added = sceneLibrary.addSourceToScene(activeScene.id, {
      type: 'guest',
      deviceId: guestSourceId(guest.id),
      name: guest.displayName,
    });
    if (added) setMobileTip(`${guest.displayName} added to ${activeScene.name}`);
  };

  /** Ask a guest's phone to flip/mute — honored only if the guest permits it. */
  const sendGuestControl = (guestId: string, action: GuestControlAction) => {
    guestServiceRef.current?.sendGuestControl(guestId, action);
  };

  // ── Phase 3, item 14 — tally lights + remote director ───────────────────

  /** Source id currently on program (drives the red tally light). */
  const programSourceId = useMemo(() => {
    if (activeScene) {
      const live = activeScene.sources.find(
        (s) => s.isVisible && (s.type === 'camera' || s.type === 'guest' || s.type === 'screen'),
      );
      if (live) {
        if (live.type === 'guest') {
          const guestId = (live.deviceId ?? '').replace(/^guest:/, '');
          return guestId ? `guest:${guestId}` : null;
        }
        return live.type;
      }
    }
    if (cameraStream) return 'camera';
    if (screenStream) return 'screen';
    return null;
  }, [activeScene, cameraStream, screenStream]);

  /** Push tally changes to connected guest cameras (red/green/off). */
  const lastTallySentRef = useRef<Record<string, TallyState>>({});
  useEffect(() => {
    const states = computeTallyStates(
      programSourceId,
      previewSourceId,
      guestConnections.map((g) => `guest:${g.id}`),
    );
    for (const guest of guestConnections) {
      const key = `guest:${guest.id}`;
      if (lastTallySentRef.current[key] !== states[key]) {
        lastTallySentRef.current[key] = states[key];
        sendGuestControl(guest.id, tallyToGuestAction(states[key]));
      }
    }
  }, [programSourceId, previewSourceId, guestConnections]);

  /**
   * Dispatch a validated remote-director command. Commands arrive only
   * after `isDirectorCommand` validation (ProToolsPanel session); unknown
   * payloads never reach this switch. Take / scene-select drive Director
   * Mode's preview when it is on; outside Director Mode a scene select
   * goes live directly (there is no separate preview to take from).
   */
  const handleDirectorCommand = useCallback(
    (command: DirectorCommand) => {
      switch (command.type) {
        case 'take': {
          if (director.enabled && director.previewSceneId) {
            sceneLibrary.setActiveScene(director.previewSceneId);
            director.setPreviewSceneId(null);
          }
          break;
        }
        case 'cut':
          if (director.enabled) director.setTransition('cut');
          break;
        case 'select-scene': {
          const scene = sceneLibrary.scenes.find((s) => s.id === command.sceneId);
          if (!scene) break;
          if (director.enabled) director.setPreviewSceneId(scene.id);
          else sceneLibrary.setActiveScene(scene.id);
          break;
        }
        case 'set-layout':
          if (Object.values(LayoutMode).includes(command.layout as LayoutMode)) {
            setLayout(command.layout as LayoutMode);
          }
          break;
        case 'toggle-mic':
          setIsMicMuted((m) => !m);
          break;
        case 'toggle-captions':
          if (captionsSupported) toggleCaptions();
          break;
        case 'save-clip':
          void clipBufferRef.current?.saveClip(command.seconds);
          break;
        case 'teleprompter':
          postTeleprompterCommand(command.command);
          break;
        case 'tally':
          if (command.state === 'preview') {
            setPreviewSourceId(command.sourceId);
          } else if (command.state === 'off') {
            setPreviewSourceId((prev) => (prev === command.sourceId ? null : prev));
          } else if (director.enabled && director.previewSceneId) {
            // Program tally = take the cued preview scene live.
            sceneLibrary.setActiveScene(director.previewSceneId);
            director.setPreviewSceneId(null);
          }
          break;
        case 'ping':
          break;
        default:
          break;
      }
    },
    [director, sceneLibrary, captionsSupported, toggleCaptions],
  );

  // ── scream handler ─────────────────────────────────────────────────────────

  const triggerScream = (donor: string, amount: number, message: string) => {
    const scream = createScreamAlert(donor, amount, message, user?.uid || 'demo');
    if (scream) {
      // Demo fires go through the same queue as paid screams (fraud rules
      // + moderation mode + mute all apply), so the preview is honest.
      screamQueue.enqueue(scream);
    }
  };

  // ── scream director controls (server-persisted where it matters) ──────
  // Approve/reject/mute/mode are confirmed with the server first so the
  // server queue and the studio queue cannot disagree about a paid alert.
  const handleScreamApprove = async (id: string) => {
    if (!user?.uid) return;
    try {
      await apiRequest(`/api/scream/queue/${encodeURIComponent(id)}/approve`, {
        method: 'POST',
        body: { streamerUid: user.uid },
        token: sessionToken,
      });
      screamQueue.approve(id);
    } catch (error) {
      console.error('Failed to approve scream:', error);
      setMobileTip('Could not approve that scream.');
    }
  };

  const handleScreamReject = async (id: string) => {
    if (!user?.uid) return;
    try {
      await apiRequest(`/api/scream/queue/${encodeURIComponent(id)}/reject`, {
        method: 'POST',
        body: { streamerUid: user.uid, reason: 'director' },
        token: sessionToken,
      });
      screamQueue.reject(id, 'director');
    } catch (error) {
      console.error('Failed to reject scream:', error);
      setMobileTip('Could not reject that scream.');
    }
  };

  const handleScreamMuteToggle = async () => {
    if (!user?.uid) return;
    const muted = !screamQueue.muted;
    try {
      await apiRequest('/api/scream/mute', {
        method: 'POST',
        body: { streamerUid: user.uid, muted },
        token: sessionToken,
      });
    } catch (error) {
      console.error('Failed to persist scream mute:', error);
      // Local mute still applies — the kill-switch must work even if the
      // server call fails; the server re-syncs on the next queue fetch.
    }
    if (muted) screamQueue.muteAll();
    else screamQueue.unmute();
  };

  const handleScreamModeChange = async (mode: 'auto' | 'review') => {
    if (!user?.uid) return;
    screamQueue.setMode(mode);
    try {
      await apiRequest('/api/scream/mode', {
        method: 'POST',
        body: { streamerUid: user.uid, mode },
        token: sessionToken,
      });
    } catch (error) {
      console.error('Failed to persist scream mode:', error);
      setMobileTip('Mode changed locally; server did not confirm.');
    }
  };

  const saveAIModeratorSettings = async () => {
    if (!sessionToken) return;
    setAiModeratorSaving(true);
    try {
      const result = await saveAIModeratorConfig(sessionToken, aiModeratorConfig);
      setAiModeratorConfig(result.config);
      setAiModeratorAvailable(result.available);
      setMobileTip('AI Co-Host settings saved');
    } catch (error) {
      console.error('Failed to save AI Co-Host settings:', error);
      setMobileTip('Could not save AI Co-Host settings');
    } finally {
      setAiModeratorSaving(false);
    }
  };

  const handleHighlightComment = useCallback(
    (message: AggregatedMessage) => {
      if (highlightedCommentId === message.id) {
        setHighlightedCommentId(null);
        setGraphicsState((state) => ({
          ...state,
          lowerThird: commentPreviousLowerThirdRef.current || {
            ...state.lowerThird,
            visible: false,
          },
        }));
        commentPreviousLowerThirdRef.current = null;
        return;
      }

      if (!highlightedCommentId) {
        commentPreviousLowerThirdRef.current = { ...graphicsState.lowerThird };
      }

      const accent =
        message.platform === 'youtube'
          ? '#ef4444'
          : message.platform === 'facebook'
            ? '#3b82f6'
            : message.platform === 'twitch'
              ? '#a855f7'
              : '#6366f1';
      setHighlightedCommentId(message.id);
      setGraphicsState((state) => ({
        ...state,
        lowerThird: {
          ...state.lowerThird,
          visible: true,
          name: `${message.platform.toUpperCase()} • ${message.displayName}`.slice(0, 54),
          title: message.content.replace(/\s+/g, ' ').trim().slice(0, 120),
          bgColor: '#0f172a',
          accentColor: accent,
        },
      }));
    },
    [graphicsState.lowerThird, highlightedCommentId],
  );

  // ── media actions ──────────────────────────────────────────────────────────

  // Track local object URLs so we can revoke them on cleanup
  const localObjectUrlsRef = useRef<Map<string, string>>(new Map());

  // Cleanup object URLs on unmount
  useEffect(() => {
    return () => {
      localObjectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  const handleMediaUpload = async (file: File, type: MediaType) => {
    // Video and audio: persist in the permanent local media library
    // (IndexedDB) instead of minting a temp object URL that dies on
    // reload. The import dedupes by content hash, probes metadata,
    // thumbnails the file, and builds a low-res proxy for big videos.
    if (type === 'video' || type === 'audio') {
      const result = await importMediaFiles([file]);
      if (result.failed.length > 0) {
        setMediaError(result.failed[0].reason);
        return;
      }
      // A duplicate is not an error: the existing library copy is the asset.
      const item = result.imported[0] ?? result.duplicates[0];
      if (!item) {
        setMediaError('Failed to save media to the library. Please try again.');
        return;
      }
      setAssets((prev) => {
        if (prev.some((a) => a.id === item.id)) return prev;
        return [...prev, { id: item.id, name: item.name, type, url: '', libraryId: item.id, persistent: true }];
      });
      // Mint a fresh playable URL for this session from the stored blob.
      // (loadLibraryAssets does the same on reload.)
      const record = await getLibraryMedia(item.id);
      if (record) {
        const url = blobToObjectUrl(record.blob);
        if (url) {
          localObjectUrlsRef.current.set(item.id, url);
          setAssets((prev) => prev.map((a) => (a.id === item.id ? { ...a, url } : a)));
        }
      }
      setMediaError(null);
      return;
    }

    // Images: upload to server (small files, needed for overlays/branding)
    const formData = new FormData();
    formData.append('file', file);
    formData.append('type', type);
    try {
      const headers: Record<string, string> = {};
      if (sessionToken) {
        headers.Authorization = `Bearer ${sessionToken}`;
      }
      const res = await fetch(buildApiUrl('/api/media/upload'), {
        method: 'POST',
        body: formData,
        credentials: 'include',
        headers,
      });
      if (!res.ok) {
        const errorData = (await res.json().catch(() => null)) as {
          message?: string;
          error?: string;
        } | null;
        const message =
          errorData?.message || errorData?.error || `Failed to upload media (${res.status}).`;
        throw new Error(message);
      }
      const data = await res.json();
      if (data.asset) {
        setAssets((prev) => [...prev, data.asset]);
      } else {
        throw new Error('Upload succeeded but no asset was returned.');
      }
      setMediaError(null);
    } catch (e) {
      console.error(e);
      const message = e instanceof Error ? e.message : 'Failed to upload media. Please try again.';
      setMediaError(message);
    }
  };

  const handleMediaDelete = async (id: string) => {
    // If it's a local object URL, reset active state before revoking to prevent stale playback
    const localUrl = localObjectUrlsRef.current.get(id);
    if (localUrl) {
      if (activeVideoId === id) {
        setActiveVideoId(null);
        setActiveVideoUrl(null);
      }
      if (activeImageId === id) {
        setActiveImageId(null);
        setActiveImageUrl(null);
      }
      if (activeAudioId === id) {
        setActiveAudioId(null);
      }
      URL.revokeObjectURL(localUrl);
      localObjectUrlsRef.current.delete(id);
      // Permanent library items live in IndexedDB: remove the stored
      // blob too, not just the in-memory asset. Harmless for ids that
      // were never in the library (deleteMedia is a no-op there).
      await deleteLibraryMedia(id);
      setAssets((prev) => prev.filter((a) => a.id !== id));
      setMediaError(null);
      return;
    }

    // Clear active states for server-side assets
    if (activeVideoId === id) {
      setActiveVideoUrl(null);
      setActiveVideoId(null);
    }
    if (activeImageId === id) {
      setActiveImageUrl(null);
      setActiveImageId(null);
    }
    if (activeAudioId === id) {
      setActiveAudioId(null);
    }

    try {
      await apiRequest(`/api/media/${id}`, {
        method: 'DELETE',
        token: sessionToken,
      });
      setAssets((prev) => prev.filter((a) => a.id !== id));
      setMediaError(null);
    } catch (e) {
      console.error(e);
      const message =
        e instanceof ApiRequestError ? e.message : 'Failed to delete media. Please try again.';
      setMediaError(message);
    }
  };

  const handleToggleMedia = (id: string, type: MediaType) => {
    const asset = assets.find((a) => a.id === id);
    if (!asset) return;
    if (type === 'image') {
      setActiveImageUrl(activeImageId === id ? null : asset.url);
      setActiveImageId(activeImageId === id ? null : id);
    } else if (type === 'video') {
      setActiveVideoUrl(activeVideoId === id ? null : asset.url);
      setActiveVideoId(activeVideoId === id ? null : id);
    } else if (type === 'audio') {
      setActiveAudioId(activeAudioId === id ? null : id);
    }
  };

  // ── camera / screen ────────────────────────────────────────────────────────
  // Capture goes through the centralized source registry
  // (services/sourceRegistry.ts): acquisition, the persistent source id and
  // track teardown live there; App keeps only the React state the compositor
  // renders from.

  const stopCameraTracks = () => {
    if (cameraSourceIdRef.current) {
      sourceRegistry.releaseSource(cameraSourceIdRef.current);
      cameraSourceIdRef.current = null;
    } else if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
    }
  };

  const toggleCamera = async () => {
    if (cameraStream) {
      stopCameraTracks();
      setCameraStream(null);
    } else {
      try {
        const { stream, sourceId } = await sourceRegistry.acquireCameraStream({ facingMode });
        cameraSourceIdRef.current = sourceId;
        setCameraStream(stream);
        initAudio();
      } catch (err) {
        console.error(err);
      }
    }
  };

  const flipCamera = async () => {
    const next = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(next);
    if (cameraStream) {
      stopCameraTracks();
      try {
        const { stream, sourceId } = await sourceRegistry.acquireCameraStream({
          facingMode: next,
        });
        cameraSourceIdRef.current = sourceId;
        setCameraStream(stream);
      } catch (err) {
        console.error(err);
      }
    }
  };

  const toggleScreen = async () => {
    if (screenStream) {
      if (screenSourceIdRef.current) {
        sourceRegistry.releaseSource(screenSourceIdRef.current);
        screenSourceIdRef.current = null;
      } else {
        screenStream.getTracks().forEach((t) => t.stop());
      }
      setScreenStream(null);
    } else {
      try {
        const { stream, sourceId } = await sourceRegistry.acquireScreenStream();
        screenSourceIdRef.current = sourceId;
        setScreenStream(stream);
        initAudio();
      } catch (err) {
        console.error(err);
      }
    }
  };

  // ── clip buffer ────────────────────────────────────────────────────────────

  // Latest mixed program audio, for the clip buffer below. Kept in a ref
  // so the buffer is not restarted (losing its 30 s) when audio arrives.
  const combinedStreamRef = useRef<MediaStream | null>(null);
  combinedStreamRef.current = combinedStream;
  bitrateRef.current = appState.bitrate;

  useEffect(() => {
    const canvasStream = canvasRef.current?.getStream();
    if (!canvasStream) return;
    if (!clipBufferRef.current) {
      // Clips get the same audio the audience hears: canvas video plus
      // the mixer's master output. (Previously clips were video-only.)
      const clipTracks = [
        ...canvasStream.getVideoTracks(),
        ...(combinedStreamRef.current?.getAudioTracks() ?? []),
      ];
      clipBufferRef.current = new ClipBuffer(new MediaStream(clipTracks), {
        bufferSeconds: replayBufferSeconds,
      });
    }
    clipBufferRef.current.start();
    return () => {
      clipBufferRef.current?.stop();
      clipBufferRef.current = null;
    };
  }, [cameraStream, screenStream, replayBufferSeconds]);

  const saveClip = () => {
    if (!clipBufferRef.current?.hasData) {
      setMobileTip('No clip data yet — start your camera first');
      return;
    }
    void clipBufferRef.current.saveClip();
  };

  /** Instant-replay save: the last `seconds` of the rolling buffer. */
  const saveReplayClip = (seconds: number) => {
    if (!clipBufferRef.current?.hasData) {
      setMobileTip('No clip data yet — start your camera first');
      return;
    }
    void clipBufferRef.current.saveClip(seconds);
  };

  // ── broadcast / recording ──────────────────────────────────────────────────

  /**
   * Recording/DVR events from the relay (Assembly Bible Phase 3, item 13):
   * crash-recovered recordings are registered with the user's own token
   * (the relay never persists auth tokens), and instant-replay clip
   * results are surfaced. A clip the relay could not register itself
   * (ticket attach, no token) is registered here instead.
   */
  const handleRecordingEvent = useCallback((event: RecordingEvent) => {
    if (event.type === 'cloud_recordings_recovered') {
      void (async () => {
        const registered: string[] = [];
        for (const manifest of event.recordings) {
          try {
            await registerRecoveredRecording(manifest);
            registered.push(manifest.recordingId);
          } catch (error) {
            console.warn('Recovered recording registration failed:', error);
          }
        }
        if (registered.length > 0) {
          rtmpSenderRef.current?.acknowledgeRecovered(registered);
          setMobileTip(
            `Recovered ${registered.length} recording${registered.length > 1 ? 's' : ''} from before the interruption.`,
          );
        }
      })();
    } else if (event.type === 'replay_clip_ready') {
      if (!event.registered) {
        void registerRecording({
          id: event.recordingId,
          title: `Instant replay clip ${new Date().toLocaleString()}`,
          url: event.url,
          storageKey: event.storageKey,
          sizeBytes: event.sizeBytes,
          durationSeconds: event.durationSeconds,
          format: 'mp4',
        }).catch((error) => console.warn('Replay clip registration failed:', error));
      }
      setMobileTip(`Instant replay clip ready — ${event.durationSeconds}s saved to your recordings.`);
    } else if (event.type === 'replay_clip_error') {
      setMobileTip(`Instant replay failed: ${event.message}`);
    }
  }, [setMobileTip]);

  /** Single place that builds (or reuses) the RTMP sender. */
  const ensureSender = () => {
    if (!rtmpSenderRef.current) {
      rtmpSenderRef.current = new RTMPSender(
        (id, status) =>
          setDestinations((prev) => prev.map((d) => (d.id === id ? { ...d, status } : d))),
        {
          userPlan: (userProfile?.subscription?.plan as any) || 'free',
          userId: user?.uid || 'guest',
          userEmail: user?.email || null,
          cloudHoursUsed: userProfile?.usage?.cloudHoursUsed || 0,
          streamingMode: 'local',
        },
        (stats) => setAppState((prev) => ({ ...prev, bitrate: stats.bitrate })),
        (status) => setBroadcastHealth(status),
        handleRecordingEvent,
      );
    }
    return rtmpSenderRef.current;
  };

  /** Build the program output stream (canvas video + mixed master audio)
   *  and refuse — with a clear reason — when it has no functioning video
   *  or audio track. Returns null after alerting. */
  const buildProgramStream = (): MediaStream | null => {
    // Ensure audio pipeline is initialized (creates AudioContext + destination)
    initAudio();

    const canvasStream = canvasRef.current?.getStream();
    if (!canvasStream)
      return (
        alert('Media not ready — no video source. Enable your camera or share your screen first.'),
        null
      );

    const tracks = [...canvasStream.getVideoTracks()];
    if (combinedStream && combinedStream.getAudioTracks().length > 0) {
      tracks.push(...combinedStream.getAudioTracks());
    }
    const outputStream = new MediaStream(tracks);
    const validation = validateProgramStream(outputStream);
    if (!validation.ok) {
      alert(`Cannot start broadcast:\n\n${validation.issues.join('\n')}`);
      return null;
    }
    return outputStream;
  };

  const handleBroadcast = async () => {
    // Idempotent start: a second press while one is in flight (or live)
    // is a no-op, never a second broadcast.
    if (broadcastStartingRef.current) return;
    if (appState.isStreaming) {
      await rtmpSenderRef.current?.disconnect();
      setBroadcastHealth(null);
      clearResumeSession();
      setResumeSessionId(null);
      setAppState((prev) => ({ ...prev, isStreaming: false, streamDuration: 0 }));
    } else {
      // ── Pre-flight checks ──────────────────────────────────────────────
      const enabledDests = destinations.filter((d) => d.isEnabled);
      if (enabledDests.length === 0) {
        return alert(
          'No destinations enabled. Add at least one streaming destination (YouTube, Twitch, Facebook, etc.) and toggle it on.',
        );
      }

      // Validate each destination has the minimum required config
      const issues: string[] = [];
      for (const d of enabledDests) {
        if (!d.streamKey && d.authType !== 'oauth') {
          issues.push(`${d.name}: Missing stream key`);
        }
        if (d.streamKey === 'oauth-linked') {
          issues.push(
            `${d.name}: OAuth connected but stream key not yet fetched. Re-select this destination to fetch your stream key.`,
          );
        }
      }
      if (issues.length > 0) {
        return alert(
          `Some destinations are not ready:\n\n${issues.join('\n')}\n\nFix these issues, then try again.`,
        );
      }

      const outputStream = buildProgramStream();
      if (!outputStream) return;

      // Stage the current quality profile's encoder bitrate before the
      // router creates the MediaRecorder (Item 5): the broadcast starts
      // at the quality the controller currently holds, instead of the
      // browser's default bitrate.
      ensureSender().setEncoderBitrate(streamQuality.profile.videoBitrateBps);

      broadcastStartingRef.current = true;
      setIsBroadcastStarting(true);
      try {
        await ensureSender().connect(outputStream, destinations);
        const sessionId = rtmpSenderRef.current?.getSessionId();
        if (sessionId) {
          saveResumeSession(sessionId);
          setResumeSessionId(sessionId);
        }
        setAppState((prev) => ({ ...prev, isStreaming: true }));
      } catch (err) {
        console.error(err);
        const message = err instanceof Error ? err.message : 'Failed to start streaming';
        alert(`Streaming failed: ${message}`);
        // Reset destination statuses
        setDestinations((prev) => prev.map((d) => ({ ...d, status: 'offline' as const })));
      } finally {
        broadcastStartingRef.current = false;
        setIsBroadcastStarting(false);
      }
    }
  };

  /** Rejoin a still-live broadcast session (e.g. after a reload or a
   *  dropped tab) instead of starting a second broadcast. */
  const handleRejoinBroadcast = async () => {
    if (!resumeSessionId || broadcastStartingRef.current || appState.isStreaming) return;
    const enabledDests = destinations.filter((d) => d.isEnabled);
    if (enabledDests.length === 0) {
      return alert('No destinations enabled. Enable at least one destination, then reconnect.');
    }
    const outputStream = buildProgramStream();
    if (!outputStream) return;
    broadcastStartingRef.current = true;
    setIsBroadcastStarting(true);
    try {
      await ensureSender().rejoin(resumeSessionId, outputStream, destinations);
      setAppState((prev) => ({ ...prev, isStreaming: true }));
    } catch (err) {
      console.error(err);
      const message = err instanceof Error ? err.message : 'Failed to reconnect';
      alert(`Reconnect failed: ${message}\n\nThe session may have ended — press GO LIVE to start a new broadcast.`);
      clearResumeSession();
      setResumeSessionId(null);
    } finally {
      broadcastStartingRef.current = false;
      setIsBroadcastStarting(false);
    }
  };

  const toggleRecording = () => {
    if (localRecording.isRecording) {
      setShowRecordingStopConfirm(true);
    } else {
      // Safety check for low-memory devices
      if (!resourceGuard.safeToEnable('recording')) {
        setMobileTip('⚠️ Device memory too low to record safely. Close other apps and try again.');
        return;
      }
      // Ensure audio pipeline is initialized
      initAudio();
      const canvasStream = canvasRef.current?.getStream();
      if (!canvasStream) return;
      const tracks = [...canvasStream.getVideoTracks()];
      if (combinedStream && combinedStream.getAudioTracks().length > 0) {
        tracks.push(...combinedStream.getAudioTracks());
      }
      const combined = new MediaStream(tracks);
      localRecording.startRecording(combined);
      setAppState((prev) => ({ ...prev, isRecording: true }));
    }
  };

  // ── stream duration timer ──────────────────────────────────────────────────

  useEffect(() => {
    let interval: any;
    if (appState.isStreaming || appState.isRecording) {
      interval = setInterval(
        () => setAppState((prev) => ({ ...prev, streamDuration: prev.streamDuration + 1 })),
        1000,
      );
    }
    return () => clearInterval(interval);
  }, [appState.isStreaming, appState.isRecording]);

  // ── PWA: broadcast-live reporting + screen wake lock ─────────────────
  // Reports live state to services/pwa.ts so a service-worker update can
  // never apply mid-broadcast, and keeps the screen awake while live or
  // recording (no-op on browsers without the Wake Lock API).
  useEffect(() => {
    setBroadcastLive(appState.isStreaming);
  }, [appState.isStreaming]);

  useWakeLock(appState.isStreaming || appState.isRecording);

  // Bridge auto-captions into transcript
  useEffect(() => {
    if (caption && captionsOn) {
      streamTranscript.addChunk(caption, appState.streamDuration);
    }
  }, [caption, captionsOn, appState.streamDuration]);

  // Auto-start/stop transcript capture with streaming
  const prevStreaming = useRef(false);
  useEffect(() => {
    if (appState.isStreaming && !prevStreaming.current) {
      streamTranscript.startCapture();
      // Native Android container (Phase 2 item 8): keep the broadcast
      // alive with a foreground service while live. No-op on web.
      void setNativeBroadcastLive(true);
      if (captionsOn) streamTranscript.clearTranscript();

      // Start live chat aggregation — fetch credentials from server
      const facebookDest = destinations.find(
        (d) => d.platform === Platform.FACEBOOK && d.isEnabled,
      );
      const facebookLiveVideoId = facebookDest?.liveVideoId || '';
      const params = facebookLiveVideoId
        ? `?facebookLiveVideoId=${encodeURIComponent(facebookLiveVideoId)}`
        : '';
      const token = getCurrentSessionToken();
      if (token) {
        fetch(buildApiUrl(`/api/streaming/chat-config${params}`), {
          headers: { Authorization: `Bearer ${token}` },
        })
          .then((r) => {
            if (!r.ok) throw new Error(`Chat config request failed (${r.status})`);
            return r.json();
          })
          .then(({ config, platforms }) => {
            chatAggregator.clearHistory();
            chatAggregator.start({
              youtube: config?.youtube?.liveChatId
                ? { accessToken: config.youtube.accessToken, liveChatId: config.youtube.liveChatId }
                : undefined,
              twitch: config?.twitch?.channel
                ? {
                    accessToken: config.twitch.accessToken,
                    channel: config.twitch.channel,
                    username: config.twitch.username,
                  }
                : undefined,
              facebook:
                config?.facebook?.accessToken && config?.facebook?.liveVideoId
                  ? {
                      accessToken: config.facebook.accessToken,
                      liveVideoId: config.facebook.liveVideoId,
                      graphApiVersion: config.facebook.graphApiVersion,
                    }
                  : undefined,
            });
            // Surface per-platform connection state (incl. the reason a
            // platform is absent) so replies are honestly gated in the UI.
            if (platforms && typeof platforms === 'object') {
              const status: Record<string, { connected: boolean; reason?: string }> = {};
              for (const platform of ['youtube', 'twitch', 'facebook'] as const) {
                const entry = platforms[platform];
                if (entry && typeof entry === 'object') {
                  status[platform] = {
                    connected: Boolean(entry.connected),
                    reason:
                      typeof entry.reason === 'string' && entry.reason ? entry.reason : undefined,
                  };
                }
              }
              unifiedChatStore.setPlatformStatus(status);
            }
          })
          .catch((err) => console.warn('Chat config fetch failed:', err));

        // Unified chat store (Item 19): spam filtering, pinning, blocked
        // users and search run over the aggregator feed. The snapshot's
        // messages are the visible feed (spam / blocked / hidden removed).
        unifiedChatStore.start();
        const unsubscribe = unifiedChatStore.subscribe((snap) =>
          setLiveMessages([...snap.messages]),
        );
        // Store unsubscribe so we can clean up when streaming stops
        (prevStreaming as any)._unsubscribeChat = unsubscribe;
      }
    } else if (!appState.isStreaming && prevStreaming.current) {
      streamTranscript.stopCapture();
      // Native Android container (Phase 2 item 8): release the
      // broadcast foreground service. No-op on web.
      void setNativeBroadcastLive(false);
      // Stop chat aggregation
      chatAggregator.stop();
      unifiedChatStore.stop();
      if (typeof (prevStreaming as any)._unsubscribeChat === 'function') {
        (prevStreaming as any)._unsubscribeChat();
        (prevStreaming as any)._unsubscribeChat = null;
      }
      unifiedChatStore.clear();
      setLiveMessages([]);
      // Show post-stream panel if we have content
      if (streamTranscript.wordCount > 0 || evidenceMarkers.markers.length > 0) {
        setShowPostStream(true);
      }
    }
    prevStreaming.current = appState.isStreaming;
  }, [appState.isStreaming]);

  useEffect(() => {
    if (!appState.isStreaming || !sessionToken || !aiModeratorConfig.enabled) return;

    const candidate = [...liveMessages]
      .reverse()
      .find(
        (message) =>
          message.platform !== 'local' &&
          !processedModeratorMessageIdsRef.current.has(message.id) &&
          !message.content.startsWith('[AI Co-Host]'),
      );
    if (!candidate) return;

    processedModeratorMessageIdsRef.current.add(candidate.id);
    if (processedModeratorMessageIdsRef.current.size > 1000) {
      processedModeratorMessageIdsRef.current = new Set([candidate.id]);
    }
    lastChatActivityAtRef.current = Date.now();

    const isQuestion =
      /\?|^(who|what|when|where|why|how|can|could|is|are|do|does|did|will|would)\b/i.test(
        candidate.content.trim(),
      );
    const isMention = /chat\s?scream|ai\s?co-?host|@chatscream/i.test(candidate.content);
    if (
      (!isQuestion || !aiModeratorConfig.autoReplyQuestions) &&
      (!isMention || !aiModeratorConfig.respondToMentions)
    ) {
      return;
    }

    const now = Date.now();
    aiReplyTimesRef.current = aiReplyTimesRef.current.filter((value) => now - value < 60_000);
    if (now - lastAiActionAtRef.current < aiModeratorConfig.cooldownSeconds * 1000) return;
    if (aiReplyTimesRef.current.length >= aiModeratorConfig.maxRepliesPerMinute) return;

    const recentChat = liveMessages.slice(-12).map((message) => ({
      displayName: message.displayName,
      content: message.content,
    }));
    const streamContext =
      [
        activeScene?.name ? `Scene: ${activeScene.name}` : '',
        branding.tickerText ? `Ticker: ${branding.tickerText}` : '',
        branding.presenterName ? `Host: ${branding.presenterName}` : '',
      ]
        .filter(Boolean)
        .join(' | ') || 'Live stream';
    const transcript = streamTranscript.exportTranscript().slice(-5000);

    void (async () => {
      try {
        const decision = await evaluateWithAIModerator(sessionToken, {
          message: candidate.content,
          viewerName: candidate.displayName,
          platform: candidate.platform,
          streamContext,
          transcript,
          recentChat,
        });
        if (decision.usage) setAiModeratorUsage(decision.usage);

        if (decision.action === 'flag') {
          chatAggregator.injectMessage({
            id: `ai_flag_${candidate.id}`,
            platform: 'local',
            displayName: 'AI Moderator',
            content: `Flagged ${candidate.displayName}: ${decision.reason || 'Review this message.'}`,
            createdAt: new Date(),
          });
          return;
        }
        if (!decision.reply) return;

        if (
          decision.action === 'suggest' ||
          decision.confidence < 0.62 ||
          !aiModeratorConfig.publicReplies
        ) {
          chatAggregator.injectMessage({
            id: `ai_suggest_${candidate.id}`,
            platform: 'local',
            displayName: 'AI Suggestion',
            content: `Reply to ${candidate.displayName}: ${decision.reply}`,
            createdAt: new Date(),
          });
          return;
        }

        if (decision.action === 'reply') {
          const publicReply = `[AI Co-Host] @${candidate.displayName} ${decision.reply}`.slice(
            0,
            450,
          );
          const sent = await chatAggregator.sendMessage(candidate.platform, publicReply);
          if (sent) {
            const sentAt = Date.now();
            lastAiActionAtRef.current = sentAt;
            aiReplyTimesRef.current.push(sentAt);
            chatAggregator.injectMessage({
              id: `ai_sent_${candidate.id}`,
              platform: 'local',
              displayName: 'AI Co-Host',
              content: `Sent to ${candidate.platform}: ${publicReply}`,
              createdAt: new Date(),
            });
          }
        }
      } catch (error) {
        console.warn('AI Co-Host evaluation failed:', error);
      }
    })();
  }, [
    liveMessages,
    appState.isStreaming,
    sessionToken,
    aiModeratorConfig,
    activeScene?.name,
    branding.tickerText,
    branding.presenterName,
  ]);

  useEffect(() => {
    if (
      !appState.isStreaming ||
      !sessionToken ||
      !aiModeratorConfig.enabled ||
      aiModeratorConfig.mode !== 'autopilot' ||
      !aiModeratorConfig.engageQuietChat ||
      !aiModeratorConfig.publicReplies
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      const now = Date.now();
      if (now - lastChatActivityAtRef.current < aiModeratorConfig.quietAfterSeconds * 1000) return;
      aiReplyTimesRef.current = aiReplyTimesRef.current.filter((value) => now - value < 60_000);
      if (now - lastAiActionAtRef.current < aiModeratorConfig.cooldownSeconds * 1000) return;
      if (aiReplyTimesRef.current.length >= aiModeratorConfig.maxRepliesPerMinute) return;
      if (chatAggregator.getActivePlatforms().length === 0) return;

      lastChatActivityAtRef.current = now;
      const recentChat = liveMessages.slice(-12).map((message) => ({
        displayName: message.displayName,
        content: message.content,
      }));
      const streamContext = activeScene?.name || branding.tickerText || 'Live stream';
      const transcript = streamTranscript.exportTranscript().slice(-5000);

      void (async () => {
        try {
          const result = await generateAIModeratorEngagement(sessionToken, {
            streamContext,
            transcript,
            recentChat,
          });
          if (result.usage) setAiModeratorUsage(result.usage);
          if (!result.message) return;
          const publicMessage = `[AI Co-Host] ${result.message}`.slice(0, 450);
          const platforms = await chatAggregator.sendToActivePlatforms(publicMessage);
          if (platforms.length > 0) {
            const sentAt = Date.now();
            lastAiActionAtRef.current = sentAt;
            aiReplyTimesRef.current.push(sentAt);
            chatAggregator.injectMessage({
              id: `ai_engage_${sentAt}`,
              platform: 'local',
              displayName: 'AI Co-Host',
              content: `Sent engagement prompt to ${platforms.join(', ')}: ${publicMessage}`,
              createdAt: new Date(),
            });
          }
        } catch (error) {
          console.warn('AI Co-Host engagement failed:', error);
        }
      })();
    }, 15_000);

    return () => window.clearInterval(timer);
  }, [
    appState.isStreaming,
    sessionToken,
    aiModeratorConfig,
    liveMessages,
    activeScene?.name,
    branding.tickerText,
  ]);

  // Handle legal citation overlay activation
  const handleActivateCitation = useCallback(
    (citation: LegalCitation) => {
      if (!citation.id) {
        setActiveCitationId(null);
        setActiveCitation(null);
      } else if (activeCitationId === citation.id) {
        setActiveCitationId(null);
        setActiveCitation(null);
      } else {
        setActiveCitationId(citation.id);
        setActiveCitation(citation);
      }
    },
    [activeCitationId],
  );

  const formatTime = (s: number) => {
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs
      .toString()
      .padStart(2, '0')}`;
  };

  useEffect(() => {
    const enabled = import.meta.env.VITE_INTERNAL_STUDIO_BRIDGE === 'true';
    if (!enabled || !sessionToken || !isAdminEmail(user?.email)) return;

    let cancelled = false;
    const applyState = (state: Awaited<ReturnType<typeof getInternalStudioBridgeState>>) => {
      if (!state || !state.eventId || state.eventId === lastInternalBridgeEventRef.current) return;
      lastInternalBridgeEventRef.current = state.eventId;
      const payload = state.payload || {};

      if (state.command === 'lower-third') {
        setGraphicsState((current) => ({
          ...current,
          lowerThird: {
            ...current.lowerThird,
            visible: payload.visible !== false,
            name: String(payload.name || '').slice(0, 80),
            title: String(payload.title || '').slice(0, 180),
            bgColor: String(payload.bgColor || '#0f172a').slice(0, 20),
            accentColor: String(payload.accentColor || '#ef4444').slice(0, 20),
          },
        }));
      } else if (state.command === 'ticker') {
        setBranding((current) => ({
          ...current,
          showTicker: payload.visible !== false,
          tickerText: String(payload.text || '').slice(0, 500),
        }));
      } else if (state.command === 'program-media') {
        const url = String(payload.url || '');
        if (url.startsWith('https://')) {
          setActiveVideoUrl(url);
          setActiveVideoId(null);
          if (payload.fullscreen === true) setLayout(LayoutMode.FULL_SCREEN);
        }
      } else if (state.command === 'clear') {
        setGraphicsState((current) => ({
          ...current,
          lowerThird:
            payload.lowerThird === false
              ? current.lowerThird
              : { ...current.lowerThird, visible: false },
        }));
        if (payload.ticker !== false) {
          setBranding((current) => ({ ...current, showTicker: false }));
        }
        if (payload.programMedia !== false) {
          setActiveVideoUrl(null);
          setActiveVideoId(null);
        }
      } else if (state.command === 'note') {
        const note = String(payload.text || '').trim();
        if (note) {
          chatAggregator.injectMessage({
            id: `internal_note_${state.eventId}`,
            platform: 'local',
            displayName: 'Producer Note',
            content: note.slice(0, 1000),
            createdAt: new Date(),
          });
        }
      }
    };

    const poll = async () => {
      try {
        const state = await getInternalStudioBridgeState(sessionToken);
        if (!cancelled) applyState(state);
      } catch (error) {
        const status = error instanceof ApiRequestError ? error.status : 0;
        if (status !== 404 && status !== 401) {
          console.warn('Internal studio bridge poll failed:', error);
        }
      }
    };

    void poll();
    const timer = window.setInterval(() => void poll(), 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sessionToken, user?.email]);

  // ── keyboard shortcuts ─────────────────────────────────────────────────────

  useKeyboardShortcuts({
    onToggleLive: handleBroadcast,
    onToggleMic: () => setIsMicMuted((m) => !m),
    onToggleRecord: toggleRecording,
    onSaveClip: saveClip,
    onToggleCaptions: captionsSupported ? toggleCaptions : undefined,
    onToggleFullscreen: () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    },
  });

  // ── shared canvas preview + overlay ───────────────────────────────────────

  // Multiview TAKE handler — pushes preview layout → program (live)
  const handleMultiviewTake = useCallback(
    (newLayout: LayoutMode, newScene: Scene | null) => {
      setLayout(newLayout);
      sceneLibrary.setActiveScene(newScene ? newScene.id : null);
    },
    [sceneLibrary],
  );

  const canvasPreview = multiviewEnabled ? (
    // ── Switcher-style Program / Preview split ──
    <div className="w-full space-y-2">
      <ProgramPreview
        programLayout={layout}
        programScene={activeScene || null}
        cameraStream={cameraStream}
        screenStream={screenStream}
        activeMediaUrl={activeImageUrl}
        activeVideoUrl={activeVideoUrl}
        backgroundUrl={activeBackgroundUrl}
        videoVolume={videoVolume}
        branding={branding}
        showWatermark={userProfile?.subscription?.plan === 'free'}
        activeScream={activeScream}
        nowPlaying={assets.find((a) => a.id === activeAudioId)?.name}
        onTake={handleMultiviewTake}
        programCanvasRef={canvasRef}
        previewCanvasRef={previewCanvasRef}
        compact={isMobile}
        graphics={graphicsState}
        engineGraphics={engineGraphics}
        mirrorCamera={isMirrored}
        chromaKey={chromaKey}
        caption={captionsOn && captionGraphics.enabled ? caption : null}
        captionGraphics={captionGraphics}
      />
      {/* HTML/CSS Scream Overlay over multiview */}
      <ScreamOverlay alert={activeScream} onDismiss={() => screamQueue.dismissActive()} />
      {/* Quick controls bar (below multiview) */}
      <div className="flex flex-wrap items-center justify-center gap-2 max-w-full bg-dark-900/85 backdrop-blur-md px-4 py-2 rounded-3xl border border-gray-700 shadow-xl mx-auto w-fit">
        <button
          onClick={toggleCamera}
          className={`p-2 rounded-full ${cameraStream ? 'bg-brand-500' : 'bg-gray-800 text-gray-400'}`}
          title="Toggle Camera (F)"
        >
          {cameraStream ? <Video size={18} /> : <VideoOff size={18} />}
        </button>
        {cameraStream && (
          <>
            <button
              onClick={flipCamera}
              className="p-2 rounded-full bg-gray-800 text-gray-400 hover:text-white transition-colors"
              title="Swap Camera (Front/Back)"
            >
              <Layers size={18} />
            </button>
            <button
              onClick={() => setIsMirrored((m) => !m)}
              className={`p-2 rounded-full transition-colors ${isMirrored ? 'bg-brand-500 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}
              title="Mirror Camera"
            >
              <FlipHorizontal2 size={18} />
            </button>
          </>
        )}
        <button
          onClick={toggleScreen}
          className={`p-2 rounded-full ${screenStream ? 'bg-brand-500' : 'bg-gray-800 text-gray-400'}`}
          title="Share Screen"
        >
          <Monitor size={18} />
        </button>
        <button
          onClick={() => setIsMicMuted((m) => !m)}
          className={`p-2 rounded-full ${isMicMuted ? 'bg-red-600/30 text-red-400' : 'bg-gray-800 text-gray-400'}`}
          title="Mute / Unmute Mic (M)"
        >
          {isMicMuted ? <MicOff size={18} /> : <Mic size={18} />}
        </button>
        <div className="h-4 w-[1px] bg-gray-700 mx-1" />
        <button
          onClick={cycleCanvasResolution}
          className="px-2 py-1 rounded-lg bg-gray-800 text-gray-400 hover:text-white text-[11px] font-bold tabular-nums min-w-[44px] text-center transition-colors"
          title={`Canvas output: ${canvasResolution} — click to toggle`}
        >
          {canvasResolution}
        </button>
        <button
          onClick={saveClip}
          className="p-2 rounded-full bg-gray-800 text-gray-400 hover:bg-brand-600 hover:text-white transition-all"
          title="Save Last 30s Clip (C)"
        >
          <Scissors size={18} />
        </button>
        {captionsSupported && (
          <button
            onClick={toggleCaptions}
            className={`p-2 rounded-full ${captionsOn ? 'bg-brand-500' : 'bg-gray-800 text-gray-400'}`}
            title="Toggle Captions (T)"
          >
            <Subtitles size={18} />
          </button>
        )}
        <button
          onClick={() => (showGuestInvite ? setShowGuestInvite(false) : void openGuestInvite())}
          className={`p-2 rounded-full ${guestConnections.length > 0 ? 'bg-green-600' : 'bg-gray-800 text-gray-400'}`}
          title="Invite Guest Camera"
        >
          <Users size={18} />
        </button>
        <button
          onClick={() => setShowScreamDemo(true)}
          className="p-2 rounded-full bg-red-600/20 text-red-500 hover:bg-red-600 hover:text-white transition-all"
          title="Demo Scream Alert"
        >
          <Zap size={18} />
        </button>
      </div>
    </div>
  ) : (
    // ── Single canvas (original behavior) ──
    // On phones the controls sit *below* the canvas instead of floating on it:
    // wrapped onto three rows they covered most of a 16:9 preview.
    <div className={`relative w-full ${isMobile ? 'shrink-0 space-y-2' : ''}`}>
    <div
      className="relative w-full"
      style={{ aspectRatio: '16/9', maxHeight: isMobile ? '45vh' : undefined }}
    >
      <CanvasCompositor
        ref={canvasRef}
        layout={layout}
        cameraStream={cameraStream}
        screenStream={screenStream}
        guestStreams={guestConnections.map((g) => ({
          id: g.id,
          stream: g.stream,
          displayName: g.displayName,
        }))}
        activeMediaUrl={activeImageUrl}
        activeVideoUrl={activeVideoUrl}
        backgroundUrl={activeBackgroundUrl}
        videoVolume={videoVolume}
        branding={branding}
        showWatermark={userProfile?.subscription?.plan === 'free'}
        activeScene={activeScene}
        activeScream={activeScream}
        nowPlaying={assets.find((a) => a.id === activeAudioId)?.name}
        graphics={graphicsState}
        engineGraphics={engineGraphics}
        mirrorCamera={isMirrored}
        resolution={canvasResolution}
        frameRate={canvasFrameRate}
        chromaKey={chromaKey}
        caption={captionsOn && captionGraphics.enabled ? caption : null}
        captionGraphics={captionGraphics}
      />

      {/* HTML/CSS Scream Overlay (replaces canvas-based rendering) */}
      <ScreamOverlay alert={activeScream} onDismiss={() => screamQueue.dismissActive()} />

      {/* Legal citation lower-third overlay */}
      {activeCitation && (
        <div className="absolute bottom-20 left-0 right-0 flex justify-center pointer-events-none px-4 animate-fade-in">
          <div className="bg-gradient-to-r from-blue-900/95 to-indigo-900/95 backdrop-blur-md border border-blue-400/30 text-white px-5 py-3 rounded-xl max-w-lg shadow-2xl">
            <div className="flex items-center gap-2 mb-1">
              <Scale size={14} className="text-blue-300" />
              <span className="text-xs font-bold text-blue-300 uppercase tracking-wide">
                Know Your Rights
              </span>
            </div>
            <p className="text-sm font-bold leading-snug">{activeCitation.summary}</p>
            <p className="text-[10px] text-blue-300/80 mt-1 italic">{activeCitation.citation}</p>
          </div>
        </div>
      )}

      {/* Auto-caption overlay */}
      {captionsOn && caption && (
        <div className="absolute bottom-12 left-0 right-0 flex justify-center pointer-events-none px-4">
          <div className="bg-black/75 text-white text-sm font-medium px-4 py-2 rounded-lg text-center max-w-xl leading-snug">
            {caption}
          </div>
        </div>
      )}

      </div>

      {/* Quick controls bar. Floats over the canvas on desktop, sits under it on
          phones, and wraps rather than overflowing at either size. */}
      <div
        className={`flex flex-wrap items-center justify-center gap-2 bg-dark-900/85 backdrop-blur-md px-4 py-2 rounded-3xl border border-gray-700 ${
          isMobile
            ? 'w-full shadow-lg'
            : 'absolute bottom-3 left-1/2 -translate-x-1/2 max-w-[calc(100%-1.5rem)] shadow-2xl'
        }`}
      >
        <button
          onClick={toggleCamera}
          className={`p-2 rounded-full ${cameraStream ? 'bg-brand-500' : 'bg-gray-800 text-gray-400'}`}
          title="Toggle Camera (F)"
        >
          {cameraStream ? <Video size={18} /> : <VideoOff size={18} />}
        </button>

        {/* Camera swap (front/back) + mirror toggle — always visible when camera active */}
        {cameraStream && (
          <>
            <button
              onClick={flipCamera}
              className="p-2 rounded-full bg-gray-800 text-gray-400 hover:text-white transition-colors"
              title="Swap Camera (Front/Back)"
            >
              <Layers size={18} />
            </button>
            <button
              onClick={() => setIsMirrored((m) => !m)}
              className={`p-2 rounded-full transition-colors ${isMirrored ? 'bg-brand-500 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}
              title="Mirror Camera"
            >
              <FlipHorizontal2 size={18} />
            </button>
          </>
        )}

        <button
          onClick={toggleScreen}
          className={`p-2 rounded-full ${screenStream ? 'bg-brand-500' : 'bg-gray-800 text-gray-400'}`}
          title="Share Screen"
        >
          <Monitor size={18} />
        </button>

        <button
          onClick={() => setIsMicMuted((m) => !m)}
          className={`p-2 rounded-full ${isMicMuted ? 'bg-red-600/30 text-red-400' : 'bg-gray-800 text-gray-400'}`}
          title="Mute / Unmute Mic (M)"
        >
          {isMicMuted ? <MicOff size={18} /> : <Mic size={18} />}
        </button>

        <div className="h-4 w-[1px] bg-gray-700 mx-1" />

        <button
          onClick={cycleCanvasResolution}
          className="px-2 py-1 rounded-lg bg-gray-800 text-gray-400 hover:text-white text-[11px] font-bold tabular-nums min-w-[44px] text-center transition-colors"
          title={`Canvas output: ${canvasResolution} — click to toggle`}
        >
          {canvasResolution}
        </button>

        <button
          onClick={saveClip}
          className="p-2 rounded-full bg-gray-800 text-gray-400 hover:bg-brand-600 hover:text-white transition-all"
          title="Save Last 30s Clip (C)"
        >
          <Scissors size={18} />
        </button>

        {captionsSupported && (
          <button
            onClick={toggleCaptions}
            className={`p-2 rounded-full ${captionsOn ? 'bg-brand-500' : 'bg-gray-800 text-gray-400'}`}
            title="Toggle Captions (T)"
          >
            <Subtitles size={18} />
          </button>
        )}

        <button
          onClick={() => (showGuestInvite ? setShowGuestInvite(false) : void openGuestInvite())}
          className={`p-2 rounded-full ${guestConnections.length > 0 ? 'bg-green-600' : 'bg-gray-800 text-gray-400'}`}
          title="Invite Guest Camera"
        >
          <Users size={18} />
          {guestConnections.length > 0 && (
            <span className="absolute -top-1 -right-1 w-4 h-4 bg-green-500 rounded-full text-[9px] font-bold flex items-center justify-center">
              {guestConnections.length}
            </span>
          )}
        </button>

        <div className="h-4 w-[1px] bg-gray-700 mx-1" />

        <button
          onClick={() => setShowScreamDemo(true)}
          className="p-2 rounded-full bg-red-600/20 text-red-500 hover:bg-red-600 hover:text-white transition-all"
          title="Demo Scream Alert"
        >
          <Zap size={18} />
        </button>
      </div>
    </div>
  );

  // ── guest invite modal ─────────────────────────────────────────────────────
  // QR pairing + expiring invite, the waiting room, per-guest connection
  // quality, remote camera controls and "add to scene" (Phase 2, item 9).

  const qualityBadge = (q?: ConnectionQuality) => {
    if (!q) return <span className="text-[10px] text-gray-500">measuring…</span>;
    const color =
      q.level === 'excellent'
        ? 'text-green-400'
        : q.level === 'good'
          ? 'text-teal-400'
          : q.level === 'fair'
            ? 'text-yellow-400'
            : 'text-red-400';
    return (
      <span className={`inline-flex items-center gap-1 text-[10px] font-bold ${color}`} title={q.rttMs !== undefined ? `RTT ${Math.round(q.rttMs)}ms${q.lossRatio !== undefined ? ` · loss ${(q.lossRatio * 100).toFixed(1)}%` : ''}${q.bitrateKbps !== undefined ? ` · ${Math.round(q.bitrateKbps)}kbps` : ''}` : undefined}>
        <Signal size={11} />
        {q.level} {q.score}
      </span>
    );
  };

  const inviteExpiresLabel = guestInvite
    ? `Expires ${new Date(guestInvite.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : null;

  const guestInviteModal = showGuestInvite && (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-dark-900 border border-gray-700 rounded-2xl p-6 w-full max-w-md shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-bold text-lg">Invite Guest Camera</h3>
          <button
            onClick={() => setShowGuestInvite(false)}
            className="text-gray-400 hover:text-white"
          >
            <X size={20} />
          </button>
        </div>
        <p className="text-sm text-gray-400 mb-4">
          Scan the code or share the link — the guest joins from any browser,
          no app needed. The link expires; a new one rotates the QR.
        </p>

        {/* QR pairing code */}
        {guestInviteQr ? (
          <div className="flex flex-col items-center gap-2 mb-4">
            <div className="bg-white rounded-xl p-3">
              <img src={guestInviteQr} alt="Scan to join as a guest camera" className="w-40 h-40" />
            </div>
            <p className="text-xs text-gray-500 flex items-center gap-1">
              <QrCode size={12} /> {inviteExpiresLabel}
              <button
                onClick={() => void refreshGuestInvite()}
                className="ml-2 inline-flex items-center gap-1 text-gray-400 hover:text-white"
                title="Rotate to a fresh invite link"
              >
                <RefreshCw size={11} /> New link
              </button>
            </p>
          </div>
        ) : (
          <p className="text-sm text-yellow-400 mb-4">
            {guestInviteError ?? 'Creating your invite…'}
          </p>
        )}

        <div className="flex gap-2 mb-4">
          <input
            readOnly
            value={guestInvite?.inviteUrl ?? generateGuestInviteUrl(guestRoomId)}
            className="flex-1 bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-xs font-mono text-gray-300 truncate"
          />
          <button
            onClick={copyGuestInvite}
            className="p-2 rounded-lg bg-brand-500 hover:bg-brand-600 text-white shrink-0"
            title="Copy invite link"
          >
            {inviteCopied ? <Check size={16} /> : <Copy size={16} />}
          </button>
        </div>
        {guestInviteError && (
          <p className="text-xs text-yellow-400 mb-4">
            Expiring invites are unavailable ({guestInviteError}) — the link above is a
            legacy unexpiring room link. Sign in and retry for a time-boxed invite.
          </p>
        )}

        {/* Waiting room — guests join here until the director admits them */}
        {waitingGuests.length > 0 && (
          <div className="space-y-2 mb-4">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Waiting room</p>
            {waitingGuests.map((g) => (
              <div key={g.id} className="flex items-center gap-2 text-sm bg-dark-950 border border-yellow-700/50 rounded-lg px-3 py-2">
                <span className="w-2 h-2 rounded-full bg-yellow-400 animate-pulse shrink-0" />
                <span className="text-gray-200 flex-1 truncate">{g.displayName}</span>
                <button
                  onClick={() => {
                    guestServiceRef.current?.admitGuest(g.id);
                    setWaitingGuests((prev) => prev.filter((w) => w.id !== g.id));
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-green-600 hover:bg-green-500 text-xs font-bold"
                >
                  <UserCheck size={13} /> Admit
                </button>
                <button
                  onClick={() => {
                    guestServiceRef.current?.denyGuest(g.id);
                    setWaitingGuests((prev) => prev.filter((w) => w.id !== g.id));
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-gray-700 hover:bg-gray-600 text-xs font-bold"
                >
                  <UserX size={13} /> Deny
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Connected guests — quality, scene, remote controls */}
        {guestConnections.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Connected Guests</p>
            {guestConnections.map((g) => (
              <div key={g.id} className="bg-dark-950 border border-gray-700 rounded-lg px-3 py-2">
                <div className="flex items-center gap-2 text-sm">
                  <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse shrink-0" />
                  <span className="text-gray-200 flex-1 truncate">{g.displayName}</span>
                  {qualityBadge(guestQuality[g.id])}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                  <button
                    onClick={() => addGuestToScene(g)}
                    className="px-2 py-1 rounded bg-brand-500 hover:bg-brand-600 text-[11px] font-bold"
                    title="Add this camera to the on-air scene as a source"
                  >
                    Add to scene
                  </button>
                  <button
                    onClick={() => sendGuestControl(g.id, 'flip-camera')}
                    className="p-1.5 rounded bg-gray-700 hover:bg-gray-600"
                    title="Ask the guest's phone to flip cameras (only if they allow remote control)"
                  >
                    <FlipHorizontal2 size={13} />
                  </button>
                  <button
                    onClick={() => {
                      const next = !(guestRemoteMicMuted[g.id] ?? false);
                      setGuestRemoteMicMuted((prev) => ({ ...prev, [g.id]: next }));
                      sendGuestControl(g.id, next ? 'mute-mic' : 'unmute-mic');
                    }}
                    className="p-1.5 rounded bg-gray-700 hover:bg-gray-600"
                    title={guestRemoteMicMuted[g.id] ? 'Ask the guest to unmute their mic' : 'Ask the guest to mute their mic'}
                  >
                    {guestRemoteMicMuted[g.id] ? <MicOff size={13} /> : <Mic size={13} />}
                  </button>
                  <button
                    onClick={() => {
                      const next = !(guestRemoteCamOff[g.id] ?? false);
                      setGuestRemoteCamOff((prev) => ({ ...prev, [g.id]: next }));
                      sendGuestControl(g.id, next ? 'mute-camera' : 'unmute-camera');
                    }}
                    className="p-1.5 rounded bg-gray-700 hover:bg-gray-600"
                    title={guestRemoteCamOff[g.id] ? 'Ask the guest to turn their camera back on' : 'Ask the guest to turn their camera off'}
                  >
                    {guestRemoteCamOff[g.id] ? <VideoOff size={13} /> : <Video size={13} />}
                  </button>
                  <button
                    onClick={() => guestServiceRef.current?.kickGuest(g.id)}
                    className="p-1.5 rounded bg-red-900/60 hover:bg-red-800 text-red-300"
                    title="Remove this guest from the stream"
                  >
                    <PhoneOff size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  // ── recording stop confirmation ──────────────────────────────────────────
  const recordingStopModal = showRecordingStopConfirm && (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="bg-dark-800 border border-gray-700 rounded-xl p-6 w-full max-w-sm mx-4">
        <div className="flex items-center gap-3 mb-4">
          <Disc size={20} className="text-red-500" />
          <h3 className="text-lg font-bold">Stop Recording?</h3>
        </div>
        <div className="text-sm text-gray-400 mb-4 space-y-1">
          <p>
            Duration:{' '}
            <span className="text-white font-mono">
              {Math.floor(localRecording.duration / 60)
                .toString()
                .padStart(2, '0')}
              :{(localRecording.duration % 60).toString().padStart(2, '0')}
            </span>
          </p>
          <p>
            File size: <span className="text-white">{localRecording.totalSizeMB} MB</span>
          </p>
          <p>
            Quality: <span className="text-white uppercase">{localRecording.currentQuality}</span>
          </p>
          <p className="pt-2 text-yellow-400">The recording will download to your device.</p>
        </div>
        <div className="flex gap-2 justify-end">
          <button
            onClick={() => setShowRecordingStopConfirm(false)}
            className="px-4 py-2 text-sm text-gray-400 hover:text-white transition-colors"
          >
            Continue Recording
          </button>
          <button
            onClick={() => {
              localRecording.stopRecording();
              setAppState((prev) => ({ ...prev, isRecording: false }));
              setShowRecordingStopConfirm(false);
            }}
            className="px-4 py-2 text-sm bg-red-600 hover:bg-red-500 text-white rounded-lg font-bold transition-colors"
          >
            Stop & Download
          </button>
        </div>
      </div>
    </div>
  );

  // ── scream demo modal ─────────────────────────────────────────────────────

  const screamDemoModal = showScreamDemo && (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-dark-900 border border-gray-700 rounded-2xl p-6 w-full max-w-sm shadow-2xl">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-bold text-lg flex items-center gap-2">
            <Zap size={18} className="text-red-400" /> Demo Scream Alert
          </h3>
          <button
            onClick={() => setShowScreamDemo(false)}
            className="text-gray-400 hover:text-white"
          >
            <X size={20} />
          </button>
        </div>
        <p className="text-sm text-gray-400 mb-4">
          Simulate a donation scream to preview the overlay in action.
        </p>
        <div className="space-y-3 mb-5">
          <div>
            <label className="block text-xs text-gray-400 mb-1">Donor Name</label>
            <input
              value={screamDemoName}
              onChange={(e) => setScreamDemoName(e.target.value)}
              placeholder="e.g. StreamFan99"
              className="w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-400 mb-1">Donation Amount ($)</label>
            <input
              type="number"
              min="1"
              value={screamDemoAmount}
              onChange={(e) => setScreamDemoAmount(e.target.value)}
              className="w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
        </div>
        <button
          onClick={() => {
            const name = screamDemoName.trim() || 'Anonymous';
            const amount = Math.max(1, Number(screamDemoAmount) || 50);
            const msg =
              amount >= 50
                ? 'THIS IS A MAXIMUM SCREAM!!!'
                : amount >= 20
                  ? 'LOUD SCREAM!!!'
                  : 'Scream!';
            triggerScream(name, amount, msg);
            setShowScreamDemo(false);
          }}
          className="w-full py-2.5 rounded-xl bg-gradient-to-r from-red-600 to-orange-500 hover:from-red-500 hover:to-orange-400 font-semibold text-white transition-all"
        >
          Fire Scream 🔥
        </button>
      </div>
    </div>
  );

  // ── mobile tip toast ───────────────────────────────────────────────────────

  const mobileTipToast = mobileTip && (
    <div className="fixed bottom-20 left-1/2 -translate-x-1/2 bg-dark-800 border border-gray-700 text-sm text-white px-4 py-2 rounded-full shadow-xl z-40 pointer-events-none">
      {mobileTip}
    </div>
  );

  // ── tab content ────────────────────────────────────────────────────────────

  const studioTabContent = (
    <div className={`flex flex-1 overflow-hidden ${isMobile ? 'flex-col' : ''}`}>
      {!isMobile && (
        <div className="w-64 border-r border-gray-800 p-4 overflow-y-auto space-y-4">
          <SceneSelector
            scenes={sceneLibrary.scenes}
            activeSceneId={activeScene?.id || null}
            onSceneSelect={(scene) => sceneLibrary.setActiveScene(scene ? scene.id : null)}
            cameraStream={cameraStream}
            screenStream={screenStream}
            onAddScene={() => {
              const added = sceneLibrary.addScene();
              sceneLibrary.setActiveScene(added.id);
            }}
            onDuplicateScene={(id) => {
              const copy = sceneLibrary.duplicateScene(id);
              if (copy) sceneLibrary.setActiveScene(copy.id);
            }}
            onRenameScene={sceneLibrary.renameScene}
            onDeleteScene={sceneLibrary.deleteScene}
            onMoveScene={sceneLibrary.moveScene}
            onResetScenes={() => {
              // resetScenes clears the active scene as part of the reset.
              sceneLibrary.resetScenes();
            }}
          />
          {/* Graphics panel on desktop sidebar */}
          <div className="border-t border-gray-700 pt-3">
            <GraphicsOverlay state={graphicsState} onChange={setGraphicsState} engineState={engineGraphics} onEngineChange={setEngineGraphics} />
          </div>
          {/* Evidence Markers */}
          <div className="border-t border-gray-700 pt-3">
            <EvidenceMarkerPanel
              markers={evidenceMarkers.markers}
              quickLabels={evidenceMarkers.quickMarkerLabels}
              streamDuration={appState.streamDuration}
              isStreaming={appState.isStreaming}
              onAddMarker={evidenceMarkers.addMarker}
              onRemoveMarker={evidenceMarkers.removeMarker}
              onClearMarkers={evidenceMarkers.clearMarkers}
              onExportLog={evidenceMarkers.exportLog}
            />
          </div>
          {/* Legal Citation Overlays */}
          <div className="border-t border-gray-700 pt-3">
            <LegalOverlays
              onActivateCitation={handleActivateCitation}
              activeCitationId={activeCitationId}
            />
          </div>
          {/* Stream Scheduling */}
          <div className="border-t border-gray-700 pt-3">
            <StreamScheduler onGoLive={handleBroadcast} />
          </div>
          {/* Broadcast Rundown / Playlist */}
          <div className="border-t border-gray-700 pt-3">
            <RundownPanel rundown={rundown} scenes={sceneLibrary.scenes} />
          </div>
          <div className="border-t border-gray-700 pt-3">
            <AIModeratorPanel
              config={aiModeratorConfig}
              usage={aiModeratorUsage}
              available={aiModeratorAvailable}
              saving={aiModeratorSaving}
              onChange={setAiModeratorConfig}
              onSave={saveAIModeratorSettings}
            />
          </div>
          {/* Chat Screamer director queue (item 20): moderation, mute, intensity */}
          <div className="border-t border-gray-700 pt-3">
            <ScreamQueuePanel
              queue={screamQueue.items}
              activeAlertId={screamQueue.activeAlert?.id ?? null}
              muted={screamQueue.muted}
              mode={screamQueue.mode}
              intensity={screamQueue.intensity}
              onApprove={handleScreamApprove}
              onReject={handleScreamReject}
              onMuteToggle={handleScreamMuteToggle}
              onModeChange={handleScreamModeChange}
              onIntensityChange={screamQueue.setIntensity}
            />
          </div>
        </div>
      )}

      <div className="flex-1 flex flex-col p-4 gap-4 overflow-y-auto">
        {/* Resource health bar — shows device status on all devices */}
        <ResourceHealthBar snapshot={resourceGuard} compact={isMobile} />

        {canvasPreview}

        {/* Phase 3, item 14 — professional production tools */}
        <ProToolsPanel
          roomId={guestRoomId}
          sessionToken={sessionToken}
          cameraStream={cameraStream}
          screenStream={screenStream}
          guestStreams={guestConnections.map((g) => ({
            id: g.id,
            stream: g.stream,
            displayName: g.displayName,
          }))}
          programCanvasRef={canvasRef}
          previewCanvasRef={previewCanvasRef}
          layout={layout}
          scene={activeScene || null}
          activeMediaUrl={activeImageUrl}
          activeVideoUrl={activeVideoUrl}
          backgroundUrl={activeBackgroundUrl}
          videoVolume={videoVolume}
          branding={branding}
          showWatermark={userProfile?.subscription?.plan === 'free'}
          activeScream={activeScream}
          nowPlaying={assets.find((a) => a.id === activeAudioId)?.name}
          graphics={graphicsState}
          mirrorCamera={isMirrored}
          caption={caption}
          captionsOn={captionsOn}
          captionsSupported={captionsSupported}
          onToggleCaptions={toggleCaptions}
          captionGraphics={captionGraphics}
          onCaptionGraphicsChange={setCaptionGraphics}
          chromaKey={chromaKey}
          onChromaKeyChange={setChromaKey}
          gpuActive={canvasRef.current?.getRendererStats()?.backend === 'webgl'}
          bufferSeconds={replayBufferSeconds}
          onBufferSecondsChange={setReplayBufferSeconds}
          getBufferedSeconds={() => clipBufferRef.current?.getBufferedSeconds() ?? 0}
          hasReplayData={clipBufferRef.current?.hasData ?? false}
          onSaveReplayClip={saveReplayClip}
          activeFormat={activeFormat}
          onFormatChange={setActiveFormat}
          programSourceId={programSourceId}
          previewSourceId={previewSourceId}
          onSelectSource={setPreviewSourceId}
          attachSoundboardStream={attachSoundboardStream}
          detachSoundboardChannel={detachSoundboardChannel}
          onDirectorCommand={handleDirectorCommand}
          studioState={{
            isStreaming: appState.isStreaming,
            sceneName: activeScene?.name ?? null,
            layout,
          }}
        />

        {/* Video transport bar — seek, play/pause, volume for static video */}
        {activeVideoUrl && (
          <VideoTransportBar
            videoElement={canvasRef.current?.getVideoElement() ?? null}
            videoName={assets.find((a) => a.id === activeVideoId)?.name}
            volume={videoVolume}
            onVolumeChange={setVideoVolume}
            onStop={() => {
              setActiveVideoUrl(null);
              setActiveVideoId(null);
            }}
          />
        )}

        {/* Recording status bar when recording */}
        {localRecording.isRecording && (
          <div className="flex items-center gap-3 bg-red-950/40 border border-red-800/50 rounded-lg px-4 py-2">
            <Circle size={12} className="text-red-500 animate-pulse fill-red-500" />
            <span className="text-xs text-red-300 font-mono">
              REC{' '}
              {Math.floor(localRecording.duration / 60)
                .toString()
                .padStart(2, '0')}
              :{(localRecording.duration % 60).toString().padStart(2, '0')}
            </span>
            <span className="text-[10px] text-gray-500">
              {localRecording.chunkCount} chunks · {localRecording.totalSizeMB} MB ·{' '}
              {localRecording.currentQuality}
            </span>
            {localRecording.isPaused && (
              <span className="text-[10px] text-yellow-400 font-bold uppercase">
                PAUSED (low memory)
              </span>
            )}
            {appState.isStreaming && (
              <button
                onClick={() => rtmpSenderRef.current?.requestReplayClip(0, 30)}
                className="ml-auto px-2 py-1 rounded bg-gray-800 text-gray-300 hover:text-white text-[10px] font-bold uppercase"
                title="Save the last 30 seconds as a clip without interrupting the broadcast"
              >
                Clip 30s
              </button>
            )}
            <button
              onClick={localRecording.togglePause}
              className="p-1 rounded bg-gray-800 text-gray-400 hover:text-white"
            >
              <Pause size={14} />
            </button>
          </div>
        )}

        {isMobile ? (
          // Mobile: simplified one-thumb field studio
          <div className="space-y-3 px-1">
            {/* Primary action buttons — big, finger-friendly */}
            <div className="grid grid-cols-3 gap-2">
              <button
                onClick={toggleCamera}
                className={`flex flex-col items-center gap-1 py-3 rounded-xl border transition-all active:scale-95 ${cameraStream ? 'bg-brand-500/20 border-brand-500 text-brand-400' : 'bg-dark-900 border-gray-700 text-gray-400'}`}
              >
                {cameraStream ? <Video size={22} /> : <VideoOff size={22} />}
                <span className="text-[10px] font-medium">Camera</span>
              </button>
              {cameraStream && (
                <button
                  onClick={flipCamera}
                  className="flex flex-col items-center gap-1 py-3 rounded-xl border border-gray-700 bg-dark-900 text-gray-400 active:scale-95 transition-all"
                >
                  <Layers size={22} />
                  <span className="text-[10px] font-medium">Flip</span>
                </button>
              )}
              <button
                onClick={() => setIsMicMuted((m) => !m)}
                className={`flex flex-col items-center gap-1 py-3 rounded-xl border transition-all active:scale-95 ${isMicMuted ? 'bg-red-600/20 border-red-500 text-red-400' : 'bg-dark-900 border-gray-700 text-gray-400'}`}
              >
                {isMicMuted ? <MicOff size={22} /> : <Mic size={22} />}
                <span className="text-[10px] font-medium">{isMicMuted ? 'Unmute' : 'Mute'}</span>
              </button>
              <button
                onClick={saveClip}
                className="flex flex-col items-center gap-1 py-3 rounded-xl border border-gray-700 bg-dark-900 text-gray-400 hover:border-brand-500 hover:text-brand-400 active:scale-95 transition-all"
              >
                <Scissors size={22} />
                <span className="text-[10px] font-medium">Clip</span>
              </button>
              <button
                onClick={() => evidenceMarkers.addMarker()}
                className={`flex flex-col items-center gap-1 py-3 rounded-xl border transition-all active:scale-95 ${evidenceMarkers.markers.length > 0 ? 'bg-red-600/20 border-red-500 text-red-400' : 'bg-dark-900 border-gray-700 text-gray-400'}`}
              >
                <Bookmark size={22} />
                <span className="text-[10px] font-medium">
                  Mark{' '}
                  {evidenceMarkers.markers.length > 0 ? `(${evidenceMarkers.markers.length})` : ''}
                </span>
              </button>
              {!cameraStream && (
                <button
                  onClick={toggleScreen}
                  className={`flex flex-col items-center gap-1 py-3 rounded-xl border transition-all active:scale-95 ${screenStream ? 'bg-brand-500/20 border-brand-500 text-brand-400' : 'bg-dark-900 border-gray-700 text-gray-400'}`}
                >
                  <Monitor size={22} />
                  <span className="text-[10px] font-medium">Screen</span>
                </button>
              )}
            </div>

            {/* Scenes — the phone layout left this space empty, and the
                thumbnail switcher is the thing worth putting in it. */}
            <div className="border-t border-gray-800 pt-3">
              <SceneSelector
                scenes={sceneLibrary.scenes}
                activeSceneId={activeScene?.id || null}
                onSceneSelect={(scene) => sceneLibrary.setActiveScene(scene ? scene.id : null)}
                cameraStream={cameraStream}
                screenStream={screenStream}
                onAddScene={() => {
                  const added = sceneLibrary.addScene();
                  sceneLibrary.setActiveScene(added.id);
                }}
                onDuplicateScene={(id) => {
                  const copy = sceneLibrary.duplicateScene(id);
                  if (copy) sceneLibrary.setActiveScene(copy.id);
                }}
                onRenameScene={sceneLibrary.renameScene}
                onDeleteScene={sceneLibrary.deleteScene}
                onMoveScene={sceneLibrary.moveScene}
                onResetScenes={() => {
                  // resetScenes clears the active scene as part of the reset.
                  sceneLibrary.resetScenes();
                }}
              />
            </div>

            {/* Slide-up drawer toggle */}
            <button
              onClick={() => setShowMobileDrawer(!showMobileDrawer)}
              className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg bg-dark-900 border border-gray-700 text-gray-400 text-xs"
            >
              {showMobileDrawer ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
              {showMobileDrawer ? 'Hide advanced' : 'More controls'}
            </button>

            {/* Slide-up drawer — advanced controls */}
            {showMobileDrawer && (
              <div className="space-y-4 bg-dark-900 border border-gray-700 rounded-xl p-3 animate-fade-in">
                <div className="flex items-center gap-2">
                  <LayoutSelector currentLayout={layout} onSelect={setLayout} />
                  <button
                    onClick={() => {
                      if (!multiviewEnabled && !resourceGuard.safeToEnable('multiview')) {
                        setMobileTip('⚠️ Not enough memory for multiview. Close other apps.');
                        return;
                      }
                      setMultiviewEnabled((v) => !v);
                    }}
                    className={`p-2 rounded-lg border shrink-0 ${
                      multiviewEnabled
                        ? 'bg-brand-500 border-brand-400 text-white'
                        : 'border-gray-700 text-gray-400'
                    }`}
                    title="Program/Preview Multiview"
                  >
                    <SplitSquareVertical size={18} />
                  </button>
                  {captionsSupported && (
                    <button
                      onClick={toggleCaptions}
                      className={`p-2 rounded-lg border shrink-0 ${captionsOn ? 'bg-brand-500 border-brand-400 text-white' : 'border-gray-700 text-gray-400'}`}
                    >
                      <Subtitles size={18} />
                    </button>
                  )}
                </div>

                {/* Evidence Markers */}
                <EvidenceMarkerPanel
                  markers={evidenceMarkers.markers}
                  quickLabels={evidenceMarkers.quickMarkerLabels}
                  streamDuration={appState.streamDuration}
                  isStreaming={appState.isStreaming}
                  onAddMarker={evidenceMarkers.addMarker}
                  onRemoveMarker={evidenceMarkers.removeMarker}
                  onClearMarkers={evidenceMarkers.clearMarkers}
                  onExportLog={evidenceMarkers.exportLog}
                  compact
                />

                {/* Legal Overlays */}
                <LegalOverlays
                  onActivateCitation={handleActivateCitation}
                  activeCitationId={activeCitationId}
                  compact
                />

                {/* Stream Scheduler */}
                <StreamScheduler onGoLive={handleBroadcast} compact />

                <AIModeratorPanel
                  config={aiModeratorConfig}
                  usage={aiModeratorUsage}
                  available={aiModeratorAvailable}
                  saving={aiModeratorSaving}
                  onChange={setAiModeratorConfig}
                  onSave={saveAIModeratorSettings}
                />

                {/* Guest Camera */}
                <button
                  onClick={() => void openGuestInvite()}
                  className={`w-full flex items-center justify-center gap-2 py-2.5 rounded-lg border text-xs font-semibold transition-colors ${guestConnections.length > 0 ? 'bg-green-600/20 border-green-500 text-green-400' : 'border-gray-700 text-gray-400'}`}
                >
                  <Users size={16} />
                  {guestConnections.length > 0
                    ? `${guestConnections.length} Guest(s) Connected`
                    : 'Invite Guest Camera'}
                </button>

                {/* Scream Demo */}
                <button
                  onClick={() => setShowScreamDemo(true)}
                  className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-red-600/10 border border-red-500/30 text-red-400 text-xs font-semibold hover:bg-red-600/20"
                >
                  <Zap size={16} />
                  Demo Scream Alert
                </button>
              </div>
            )}
          </div>
        ) : (
          // Desktop: two-column grid. Collapses to one column before the
          // columns get narrow enough to clip the layout row or the mixer.
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 min-w-0">
            <div className="space-y-4 min-w-0">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <LayoutSelector currentLayout={layout} onSelect={setLayout} />
                <button
                  onClick={() => setMultiviewEnabled((v) => !v)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg border transition-colors ${
                    multiviewEnabled
                      ? 'bg-brand-500 border-brand-400 text-white'
                      : 'border-gray-700 text-gray-400 hover:text-white hover:bg-gray-800'
                  }`}
                  title="Program/Preview Multiview"
                >
                  <SplitSquareVertical size={18} />
                  <span className="text-xs font-medium">Multiview</span>
                </button>
              </div>
              <BackgroundSelector
                currentBackgroundId={activeBackgroundId}
                onSelect={(url, id) => {
                  setActiveBackgroundUrl(url);
                  setActiveBackgroundId(id);
                }}
              />
            </div>
            <AudioMixer
              micVolume={micVolume}
              musicVolume={musicVolume}
              videoVolume={videoVolume}
              screenVolume={screenVolume}
              onMicVolumeChange={setMicVolume}
              onMusicVolumeChange={setMusicVolume}
              onVideoVolumeChange={setVideoVolume}
              onScreenVolumeChange={setScreenVolume}
              micLevel={levels.mic}
              musicLevel={levels.music}
              videoLevel={levels.video}
              screenLevel={levels.screen ?? 0}
              masterLevel={levels.master ?? 0}
              sceneVideoLevel={sceneVideoLevel}
              isMicMuted={isMicMuted}
              onMicMuteToggle={() => setIsMicMuted(!isMicMuted)}
              musicMuted={musicMuted}
              onMusicMuteToggle={() => setMusicMuted(!musicMuted)}
              videoMuted={videoMuted}
              onVideoMuteToggle={() => setVideoMuted(!videoMuted)}
              screenMuted={screenMuted}
              onScreenMuteToggle={() => setScreenMuted(!screenMuted)}
              musicSolo={musicSolo}
              onMusicSoloToggle={() => setMusicSolo(!musicSolo)}
              videoSolo={videoSolo}
              onVideoSoloToggle={() => setVideoSolo(!videoSolo)}
              screenSolo={screenSolo}
              onScreenSoloToggle={() => setScreenSolo(!screenSolo)}
              duckingEnabled={duckingEnabled}
              onDuckingToggle={() => setDuckingEnabled(!duckingEnabled)}
              guestChannels={guestConnections.map((g) => ({
                id: g.id,
                name: g.displayName,
                level: guestLevels[`guest:${g.id}`] ?? 0,
                muted: guestMuted[g.id] ?? false,
                onMuteToggle: () => {
                  const next = !(guestMuted[g.id] ?? false);
                  setGuestMuted((prev) => ({ ...prev, [g.id]: next }));
                  setGuestChannelMuted(g.id, next);
                },
                volume: guestVolumes[g.id] ?? 0.8,
                onVolumeChange: (v) => {
                  setGuestVolumes((prev) => ({ ...prev, [g.id]: v }));
                  setGuestChannelVolume(g.id, v);
                },
              }))}
              audienceMonitorEnabled={audienceMonitorEnabled}
              onAudienceMonitorToggle={toggleAudienceMonitor}
            />
          </div>
        )}
      </div>
    </div>
  );

  // ── render ─────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col h-screen bg-dark-950 text-white overflow-hidden">
      {/* ── header ── */}
      <header className="flex items-center justify-between px-4 py-2 bg-dark-900 border-b border-gray-800 shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 bg-brand-500 rounded-lg flex items-center justify-center font-black text-lg italic">
              S
            </div>
            {!isMobile && <h1 className="text-lg font-black tracking-tighter">CHATSCREAM</h1>}
          </div>
          {(appState.isStreaming || appState.isRecording) && (
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2 px-3 py-1 bg-gray-900/80 border border-gray-700 rounded-full font-mono text-xs">
                <div
                  className={`w-2 h-2 rounded-full animate-pulse ${appState.isStreaming ? 'bg-red-500' : 'bg-brand-400'}`}
                />
                {formatTime(appState.streamDuration)}
              </div>
              {appState.isStreaming && !isMobile && (
                <div className="text-[10px] font-bold text-brand-400 uppercase tracking-tight">
                  {appState.bitrate} kbps
                </div>
              )}
              {appState.isStreaming && (
                <div
                  className="text-[10px] font-bold text-gray-300 uppercase tracking-tight"
                  title={
                    streamQuality.lastChange
                      ? `Last quality change: ${streamQuality.lastChange.reason}`
                      : 'Quality adjusts automatically from upload, encoder and device signals.'
                  }
                >
                  {streamQuality.profile.label} · {streamQuality.profile.compositorProfile}
                  {streamQuality.profile.frameRate}
                  {streamQuality.applyPending ? ' · applying…' : ''}
                </div>
              )}
              {appState.isStreaming && (
                <div
                  className={`text-[10px] font-bold uppercase tracking-tight ${
                    broadcastHealth?.state === 'live'
                      ? 'text-green-400'
                      : broadcastHealth?.state === 'degraded'
                        ? 'text-yellow-400'
                        : broadcastHealth?.state === 'failed'
                          ? 'text-red-400'
                          : 'text-gray-300'
                  }`}
                  title={
                    broadcastHealth?.state === 'reconnecting'
                      ? 'Connection lost — the relay is showing a standby screen on your destinations while it reconnects.'
                      : 'Broadcast status reported by the relay, not assumed from the local connection.'
                  }
                >
                  {broadcastHealth?.state === 'live'
                    ? 'Live'
                    : broadcastHealth?.state === 'degraded'
                      ? `Degraded — ${broadcastHealth.live}/${broadcastHealth.total} live`
                      : broadcastHealth?.state === 'reconnecting'
                        ? 'Reconnecting — standby live'
                        : broadcastHealth?.state === 'failed'
                          ? 'Connection failed'
                          : 'Connecting…'}
                </div>
              )}
              {appState.isStreaming && destinations.length > 0 && (
                <div className="flex items-center gap-1.5">
                  {destinations
                    .filter((d) => d.isEnabled)
                    .map((d) => (
                      <div
                        key={d.id}
                        className={`flex items-center gap-1 px-2 py-1 rounded-full border text-[9px] font-bold ${
                          d.status === 'live'
                            ? 'bg-green-900/40 border-green-500/40 text-green-300'
                            : d.status === 'connecting'
                              ? 'bg-yellow-900/40 border-yellow-500/40 text-yellow-300'
                              : d.status === 'error'
                                ? 'bg-red-900/40 border-red-500/40 text-red-300'
                                : 'bg-gray-800 border-gray-700 text-gray-500'
                        }`}
                        title={`${d.platform}${d.name ? ` — ${d.name}` : ''}: ${d.status}`}
                      >
                        <div
                          className={`w-1.5 h-1.5 rounded-full ${
                            d.status === 'live'
                              ? 'bg-green-400'
                              : d.status === 'connecting'
                                ? 'bg-yellow-400 animate-pulse'
                                : d.status === 'error'
                                  ? 'bg-red-400'
                                  : 'bg-gray-600'
                          }`}
                        />
                        {d.platform}
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Recording quality selector */}
          {!appState.isRecording && (
            <select
              value={recordingQuality}
              onChange={(e) => setRecordingQuality(e.target.value as typeof recordingQuality)}
              className="text-xs bg-dark-800 border border-gray-700 rounded-lg px-1.5 py-1 text-gray-300 focus:outline-none focus:border-brand-500"
              title="Recording quality"
            >
              <option value="auto">Auto</option>
              <option value="high">4K</option>
              <option value="medium">HD</option>
              <option value="low">SD</option>
            </select>
          )}
          {appState.isRecording && localRecording.currentQuality && (
            <span className="text-[10px] font-bold text-red-400 uppercase">
              {localRecording.currentQuality}
            </span>
          )}
          <button
            onClick={toggleRecording}
            className={`p-2 rounded-full border ${appState.isRecording ? 'bg-gray-800 border-red-500 text-red-500' : 'border-gray-600 text-gray-400'}`}
            title="Record (R)"
          >
            <Disc
              size={isMobile ? 18 : 20}
              className={appState.isRecording ? 'animate-pulse' : ''}
            />
          </button>
          {!appState.isStreaming && resumeSessionId && (
            <button
              onClick={handleRejoinBroadcast}
              disabled={isBroadcastStarting}
              className="px-3 py-2 rounded-lg font-bold text-xs bg-gray-800 hover:bg-gray-700 border border-gray-600 disabled:opacity-50"
              title="Reconnect to the still-live broadcast session instead of starting a new one"
            >
              ↩ Reconnect
            </button>
          )}
          <button
            onClick={() => director.setEnabled(true)}
            className="px-3 py-2 rounded-lg font-bold flex items-center gap-1.5 text-sm bg-gray-800 hover:bg-gray-700 border border-gray-600 transition-all"
            title="Director Mode — phone switcher surface (scenes, preview/program, meters, production lock)"
          >
            <Clapperboard size={16} />
            {!isMobile && 'Director'}
          </button>
          <button
            onClick={handleBroadcast}
            disabled={isBroadcastStarting}
            className={`px-4 py-2 rounded-lg font-bold flex items-center gap-1.5 text-sm transition-all disabled:opacity-50 ${appState.isStreaming ? 'bg-red-600' : 'bg-brand-500 hover:bg-brand-600'}`}
            title="Go Live / Stop (Space)"
          >
            {appState.isStreaming ? (
              <Square size={16} fill="currentColor" />
            ) : (
              <Play size={16} fill="currentColor" />
            )}
            {isBroadcastStarting ? 'STARTING…' : appState.isStreaming ? 'STOP' : 'GO LIVE'}
          </button>
          <div className="relative">
            <button
              onClick={() => setShowSettingsMenu((v) => !v)}
              className="w-8 h-8 rounded-full bg-gray-800 flex items-center justify-center text-gray-400 hover:text-white"
            >
              <Settings size={16} />
            </button>
            {showSettingsMenu && (
              <div className="absolute right-0 top-10 w-52 bg-dark-800 border border-gray-700 rounded-lg shadow-xl z-50 py-1 animate-fade-in">
                <div className="px-3 py-2 border-b border-gray-700">
                  <p className="text-xs text-gray-400">Signed in as</p>
                  <p className="text-sm text-white truncate">{user?.email || 'User'}</p>
                </div>
                <button
                  onClick={() => {
                    setActiveTab('destinations');
                    setShowSettingsMenu(false);
                  }}
                  className="w-full text-left px-3 py-2 text-sm text-gray-300 hover:bg-gray-700 hover:text-white flex items-center gap-2"
                >
                  <Radio size={14} /> Destinations
                </button>
                <button
                  onClick={() => {
                    setActiveTab('branding');
                    setShowSettingsMenu(false);
                  }}
                  className="w-full text-left px-3 py-2 text-sm text-gray-300 hover:bg-gray-700 hover:text-white flex items-center gap-2"
                >
                  <Palette size={14} /> Branding
                </button>
                <div className="border-t border-gray-700 mt-1 pt-1">
                  <button
                    onClick={() => {
                      setShowSettingsMenu(false);
                      logout();
                    }}
                    className="w-full text-left px-3 py-2 text-sm text-red-400 hover:bg-gray-700 hover:text-red-300 flex items-center gap-2"
                  >
                    <LogOut size={14} /> Sign Out
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      <AuthStatusBanner />

      {/* ── main body: Director Mode replaces the whole studio surface ── */}
      {director.enabled ? (
        <DirectorMode
          scenes={sceneLibrary.scenes}
          activeScene={activeScene}
          programLayout={layout}
          cameraStream={cameraStream}
          screenStream={screenStream}
          activeMediaUrl={activeImageUrl}
          activeVideoUrl={activeVideoUrl}
          backgroundUrl={activeBackgroundUrl}
          videoVolume={videoVolume}
          branding={branding}
          showWatermark={userProfile?.subscription?.plan === 'free'}
          activeScream={activeScream}
          nowPlaying={assets.find((a) => a.id === activeAudioId)?.name}
          onTake={handleMultiviewTake}
          programCanvasRef={canvasRef}
          previewCanvasRef={previewCanvasRef}
          chromaKey={chromaKey}
          caption={captionsOn && captionGraphics.enabled ? caption : null}
          captionGraphics={captionGraphics}
          graphics={graphicsState}
          engineGraphics={engineGraphics}
          mirrorCamera={isMirrored}
          levels={levels}
          isMicMuted={isMicMuted}
          onToggleMic={() => setIsMicMuted((m) => !m)}
          isStreaming={appState.isStreaming}
          streamDuration={appState.streamDuration}
          onSaveClip={saveClip}
          onAddMarker={() => evidenceMarkers.addMarker()}
          onExit={() => director.setEnabled(false)}
          director={director}
        />
      ) : (
        <>
          <div className={`flex flex-1 overflow-hidden ${isMobile ? 'flex-col' : ''}`}>
        {/* Desktop: left sidebar nav */}
        {!isMobile && (
          <nav className="w-16 bg-dark-900 border-r border-gray-800 flex flex-col items-center py-6 gap-6">
            <button
              onClick={() => setActiveTab('studio')}
              className={`p-3 rounded-xl ${activeTab === 'studio' ? 'bg-brand-500' : 'text-gray-500'}`}
              title="Studio"
            >
              <Video size={20} />
            </button>
            <button
              onClick={() => setActiveTab('media')}
              className={`p-3 rounded-xl ${activeTab === 'media' ? 'bg-brand-500' : 'text-gray-500'}`}
              title="Media"
            >
              <Music size={20} />
            </button>
            <button
              onClick={() => setActiveTab('destinations')}
              className={`p-3 rounded-xl ${activeTab === 'destinations' ? 'bg-brand-500' : 'text-gray-500'}`}
              title="Destinations"
            >
              <Radio size={20} />
            </button>
            <button
              onClick={() => setActiveTab('branding')}
              className={`p-3 rounded-xl ${activeTab === 'branding' ? 'bg-brand-500' : 'text-gray-500'}`}
              title="Branding"
            >
              <Palette size={20} />
            </button>
            <button
              onClick={() => setActiveTab('graphics')}
              className={`p-3 rounded-xl ${activeTab === 'graphics' ? 'bg-brand-500' : 'text-gray-500'}`}
              title="Graphics & Scoreboards"
            >
              <Trophy size={20} />
            </button>
          </nav>
        )}

        {/* Tab content */}
        <main className="flex-1 flex flex-col bg-dark-950 overflow-hidden">
          {activeTab === 'studio' && studioTabContent}

          {activeTab === 'media' && (
            <div className={`flex flex-1 overflow-hidden p-4 gap-4 ${isMobile ? 'flex-col' : ''}`}>
              <div className={`space-y-3 ${isMobile ? 'w-full' : 'w-80'}`}>
                {mediaError && (
                  <div
                    className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200"
                    role="alert"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p>{mediaError}</p>
                      <button
                        type="button"
                        onClick={() => setMediaError(null)}
                        className="text-red-200 hover:text-white"
                        aria-label="Dismiss media error"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>
                )}
                <MediaBin
                  assets={assets}
                  activeAssets={{
                    image: activeImageId,
                    video: activeVideoId,
                    audio: activeAudioId,
                  }}
                  onUpload={handleMediaUpload}
                  onDelete={handleMediaDelete}
                  onToggleAsset={handleToggleMedia}
                  onTabChange={setMediaTab}
                />
              </div>
              <div className="flex-1 min-w-0">
                {mediaTab === 'audio' ? (
                  <MusicPlayer
                    playlist={assets.filter((a) => a.type === 'audio')}
                    activeTrackId={activeAudioId}
                    onTrackSelect={(id) => handleToggleMedia(id!, 'audio')}
                    volume={musicVolume}
                    onVolumeChange={setMusicVolume}
                    onDeleteTrack={handleMediaDelete}
                    onAudioInit={setMusicElement}
                  />
                ) : (
                  <MediaPreview
                    kind={mediaTab === 'video' ? 'video' : 'image'}
                    asset={assets.find(
                      (a) => a.id === (mediaTab === 'video' ? activeVideoId : activeImageId),
                    )}
                    volume={videoVolume}
                    onVolumeChange={mediaTab === 'video' ? setVideoVolume : undefined}
                  />
                )}
              </div>
            </div>
          )}

          {activeTab === 'destinations' && (
            <div className="p-4 overflow-y-auto flex-1 pb-24 space-y-4">
              <CloudBroadcastPanel
                userId={user?.uid}
                userPlan={userProfile?.subscription?.plan}
                destinations={destinations}
                compact={isMobile}
              />
              <DestinationManager
                destinations={destinations}
                onAddDestination={(d) => setDestinations([...destinations, d])}
                onRemoveDestination={(id) =>
                  setDestinations(destinations.filter((dest) => dest.id !== id))
                }
                onToggleDestination={(id) =>
                  setDestinations(
                    destinations.map((dest) =>
                      dest.id === id ? { ...dest, isEnabled: !dest.isEnabled } : dest,
                    ),
                  )
                }
                isStreaming={appState.isStreaming}
                userId={user?.uid}
                userPlan={userProfile?.subscription?.plan}
                userEmail={user?.email}
              />
            </div>
          )}

          {activeTab === 'branding' && (
            <div className="p-4 overflow-y-auto max-w-4xl flex-1 pb-24">
              <BrandingPanel settings={branding} onChange={setBranding} />
            </div>
          )}

          {activeTab === 'graphics' && (
            <div className="p-4 overflow-y-auto max-w-4xl flex-1 pb-24">
              <h2 className="text-sm font-bold text-gray-300 mb-3">Graphics & Overlays</h2>
              <GraphicsOverlay
                state={graphicsState}
                onChange={setGraphicsState}
                engineState={engineGraphics}
                onEngineChange={setEngineGraphics}
                compact={isMobile}
              />
            </div>
          )}
        </main>
      </div>

      {/* Mobile: bottom tab bar */}
      {isMobile && (
        <nav className="flex bg-dark-900 border-t border-gray-800 shrink-0">
          {(
            [
              { tab: 'studio', icon: <Video size={20} />, label: 'Studio' },
              { tab: 'media', icon: <Music size={20} />, label: 'Media' },
              { tab: 'destinations', icon: <Radio size={20} />, label: 'Dest.' },
              { tab: 'branding', icon: <Palette size={20} />, label: 'Brand' },
              { tab: 'graphics', icon: <Trophy size={20} />, label: 'GFX' },
            ] as const
          ).map(({ tab, icon, label }) => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`flex-1 flex flex-col items-center py-2 gap-1 text-[10px] font-medium ${
                activeTab === tab ? 'text-brand-400' : 'text-gray-500'
              }`}
            >
              {icon}
              {label}
            </button>
          ))}
        </nav>
      )}
        </>
      )}

      <ChatStream
        streamTopic={activeScene?.name || 'General'}
        isStreaming={appState.isStreaming}
        onBroadcast={() => {}}
        authToken={sessionToken}
        liveMessages={liveMessages}
        highlightedCommentId={highlightedCommentId}
        onHighlightComment={handleHighlightComment}
        pinnedMessages={unifiedChat.pinned}
        spamFilteredCount={unifiedChat.spamFilteredCount}
        blockedUsers={unifiedChat.blockedUsers}
        replyEligibility={unifiedChat.replyEligibility()}
        onPinMessage={unifiedChat.pinMessage}
        onUnpinMessage={unifiedChat.unpinMessage}
        onHideMessage={unifiedChat.hideMessage}
        onBlockUser={unifiedChat.blockUser}
        onUnblockUser={unifiedChat.unblockUser}
        onReplyToMessage={unifiedChat.replyToMessage}
      />

      {guestInviteModal}
      {recordingStopModal}
      {screamDemoModal}
      {mobileTipToast}
      <PWAInstallPrompt />
      {showPostStream && (
        <PostStreamPanel
          transcript={streamTranscript.exportTranscript()}
          wordCount={streamTranscript.wordCount}
          evidenceMarkers={evidenceMarkers.markers}
          evidenceLog={evidenceMarkers.exportLog()}
          streamDuration={appState.streamDuration}
          onClose={() => setShowPostStream(false)}
          authToken={sessionToken}
        />
      )}
    </div>
  );
};

export default App;
