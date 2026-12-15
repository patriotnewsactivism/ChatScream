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
  AvatarAudioConfig,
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
import { useJournalismWorkspace } from './hooks/useJournalismWorkspace';
import { useAIProducer } from './hooks/useAIProducer';
import { useStudioAnchors } from './hooks/useStudioAnchors';
import { buildAnchorProgram, type VirtualStudioLayoutId } from './services/avatarSources';
import { useScenes } from './hooks/useScenes';
import { useGuestStage } from './hooks/useGuestStage';
import { offStageGuestIds } from './services/stageLayouts';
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
import { revokeDirectorToken, type DirectorCommand } from './services/remoteDirector';
import { useRemoteDirectorHost } from './hooks/useRemoteDirectorHost';
import {
  applyDirectorFrames, DIRECTOR_SOURCE_HEIGHT, DIRECTOR_SOURCE_WIDTH, NEUTRAL_SOURCE_COLOR,
  type FrameEdits,
} from './services/directorVisual';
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
import { prepareConnectedDestination, readSavedOAuthDestinations, saveOAuthDestinations } from './services/oauthService';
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

import { StudioHeader } from './components/studio/StudioHeader';
import { StudioStage } from './components/studio/StudioStage';
import { StudioWorkspace } from './components/studio/StudioWorkspace';
import { StudioModeProvider } from './components/studio/studioMode';
import { StudioTabs } from './components/studio/StudioTabs';
import { StudioModals } from './components/studio/StudioModals';
import OnboardingWalkthrough from './components/OnboardingWalkthrough';
import type { StudioShellProps } from './components/studio/studioTypes';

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
    'studio' | 'destinations' | 'branding' | 'media' | 'graphics' | 'chat' | 'live-review-desk'
  >(() => new URLSearchParams(window.location.search).get('tab') === 'destinations' ? 'destinations' : 'studio');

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

  const [destinations, setDestinations] = useState<Destination[]>(() => user?.uid ? readSavedOAuthDestinations(user.uid) : []);
  const [destinationOwner, setDestinationOwner] = useState(user?.uid);
  useEffect(() => {
    if (destinationOwner !== user?.uid) {
      setDestinations(user?.uid ? readSavedOAuthDestinations(user.uid) : []);
      setDestinationOwner(user?.uid);
    } else if (user?.uid) {
      saveOAuthDestinations(user.uid, destinations);
    }
  }, [destinationOwner, destinations, user?.uid]);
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
  // Guest-to-stage: preview-first placement of linked guest cameras.
  const guestStage = useGuestStage(sceneLibrary);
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

  // journalism workspace (item 24): cases, documents, markers,
  // transcript, timeline, protected notes, archive + redaction
  const journalismWorkspace = useJournalismWorkspace();

  const programAnchorIdsRef = useRef(new Set<string>());
  const anchors = useStudioAnchors(sessionToken, cameraStream, liveMessages, programAnchorIdsRef);
  const { active: activeAvatars, setActive: setActiveAvatars, feeds: avatarStreams } = anchors;
  const { connect: connectAnchor, remove: handleRemoveAvatar, cue: handleCueAvatar, speak: handleSendAvatarScript } = anchors;
  const [avatarLayout, setAvatarLayout] = useState<VirtualStudioLayoutId>('corner');
  const [avatarScriptText, setAvatarScriptText] = useState('');
  const [directorFrameEdits, setDirectorFrameEdits] = useState<Record<string, Record<string, FrameEdits>>>({});
  const avatarInterviewMode = avatarLayout === 'interview';
  const setAvatarInterviewMode = (enabled: boolean) => setAvatarLayout(enabled ? 'interview' : 'corner');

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

  const programScene = useMemo(
    () => {
      const scene = buildAnchorProgram(activeScene, activeAvatars, avatarLayout, avatarInterviewMode ? guestConnections[0] : undefined);
      return applyDirectorFrames(scene, scene ? directorFrameEdits[scene.id] : undefined);
    },
    [activeScene, activeAvatars, avatarLayout, avatarInterviewMode, guestConnections, directorFrameEdits],
  );
  programAnchorIdsRef.current = new Set((programScene?.sources ?? [])
    .filter((source) => source.isVisible && source.type === 'avatar' && source.deviceId?.startsWith('avatar:'))
    .map((source) => source.deviceId!.slice('avatar:'.length)));
  // Anchors that are connected but not in the program scene. They must
  // still be metered and audible in the studio, so they are attached as
  // off-program channels (same rule as off-stage guests) instead of being
  // dropped from the mixer entirely.
  const offStageAvatarIds = useMemo(
    () => avatarStreams
      .filter((feed) => !programScene?.sources.some(
        (source) => source.isVisible && source.deviceId === `avatar:${feed.id}`,
      ))
      .map((feed) => feed.id),
    [avatarStreams, programScene],
  );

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
    avatarLevels = {},
    setAvatarVolume = () => {},
    setAvatarMuted = () => {},
    sceneVideoLevel = 0,
    audienceMonitorEnabled = false,
    toggleAudienceMonitor,
    localListenEnabled = true,
    toggleLocalListen = () => {},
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
    avatarStreams,
    offStageAvatarIds,
    // Off-stage guests stay out of the program mix but reach the monitor.
    offStageGuestIds: offStageGuestIds(
      guestConnections.map((g) => g.id),
      programScene,
    ),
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

  // ── virtual anchors (item 23) ──────────────────────────────────────────
  const handleSelectAvatar = useCallback((persona: Parameters<typeof connectAnchor>[0]) => {
    initAudio();
    connectAnchor(persona);
  }, [connectAnchor, initAudio]);

  const handleAvatarAudioChange = useCallback(
    (personaId: string, audio: AvatarAudioConfig) => {
      setActiveAvatars((prev) =>
        prev.map((a) => (a.persona.id === personaId ? { ...a, audio } : a)),
      );
      setAvatarVolume(personaId, audio.volume);
      setAvatarMuted(personaId, audio.isMuted);
    },
    [setActiveAvatars, setAvatarVolume, setAvatarMuted],
  );

  const aiProducer = useAIProducer({
    authToken: sessionToken ?? undefined,
    inputs: {
      isLive: appState.isStreaming,
      scenes: sceneLibrary.scenes,
      activeSceneId: activeScene?.id ?? null,
      audioLevels: levels,
      chatMessages: liveMessages,
      rundown: rundown.rundown,
      rundownSnapshot: rundown.snapshot,
      captionActive: captionsOn,
      captionText: caption ?? '',
      streamElapsedSeconds: appState.streamDuration,
      coHostFeeds: activeAvatars.map((a) => ({
        id: a.persona.id,
        name: a.persona.name,
        kind: 'avatar' as const,
        authorized: true,
        status: a.connected ? ('live' as const) : ('standby' as const),
        bringIn: () => {
          handleCueAvatar(a.persona.id);
          return true;
        },
        remove: () => handleRemoveAvatar(a.persona.id),
      })),
      activeCoHostFeedIds: activeAvatars.map((a) => a.persona.id),
    },
    executors: {
      'director.switch-scene': (payload) =>
        typeof payload.sceneId === 'string'
          ? sceneLibrary.switchScene(payload.sceneId)
          : false,
    },
  });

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
  // Stages the default guest layout (side by side) in preview; Take sends
  // it to program. No longer requires a scene to be selected first.
  const addGuestToScene = (guest: GuestConnection) => {
    guestStage.placeGuest(guest.id, guest.displayName);
    setMobileTip(`${guest.displayName} staged side by side. Tap TAKE to go live.`);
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

  // The share link can operate only this typed set. It cannot start a stream,
  // change its destinations, unlock Studio, or bypass a staged preview.
  const handleDirectorCommand = (command: DirectorCommand) => {
    if (director.locked) return;
    switch (command.type) {
      case 'take':
      case 'cut': {
        const scene = sceneLibrary.scenes.find((item) => item.id === director.previewSceneId);
        if (scene) {
          sceneLibrary.setActiveScene(scene.id);
          director.setPreviewSceneId(null);
        }
        break;
      }
      case 'select-scene':
        if (sceneLibrary.scenes.some((scene) => scene.id === command.sceneId)) {
          director.setPreviewSceneId(command.sceneId);
        }
        break;
      case 'set-layout':
        if (Object.values(LayoutMode).includes(command.layout as LayoutMode)) {
          setLayout(command.layout as LayoutMode);
        }
        break;
      case 'avatar-audio':
      case 'avatar-gain': {
        const anchor = activeAvatars.find((item) => item.connected && item.persona.id === command.avatarId);
        if (!anchor) break;
        if (command.type === 'avatar-audio') setAvatarMuted(command.avatarId, command.mute);
        else setAvatarVolume(command.avatarId, command.gain);
        setActiveAvatars((current) => current.map((item) => item.persona.id === command.avatarId
          ? { ...item, audio: { ...item.audio, ...(command.type === 'avatar-audio' ? { isMuted: command.mute } : { volume: command.gain }) } }
          : item));
        break;
      }
      case 'cue-avatar':
        if (activeAvatars.some((item) => item.connected && item.persona.id === command.avatarId)) {
          anchors.cueForDirector(command.avatarId);
        }
        break;
      case 'avatar-floor': {
        if (command.avatarId !== null && !activeAvatars.some((item) => item.connected && item.persona.id === command.avatarId)) break;
        if (command.avatarId !== null) {
          anchors.cueForDirector(command.avatarId);
          anchors.passSharedMicrophone(command.avatarId);
        }
        for (const anchor of activeAvatars) setAvatarMuted(anchor.persona.id, anchor.persona.id !== command.avatarId);
        setActiveAvatars((current) => current.map((item) => ({
          ...item,
          speaking: command.avatarId !== null && item.persona.id === command.avatarId,
          audio: { ...item.audio, isMuted: item.persona.id !== command.avatarId },
        })));
        break;
      }
      case 'avatar-layout':
        if (activeAvatars.some((item) => item.connected)) setAvatarLayout(command.layout);
        break;
      case 'source-frame':
      case 'source-color':
      case 'source-reset': {
        if (!programScene || command.sceneId !== programScene.id || !programScene.sources.some(
          (source) => source.id === command.sourceId && source.isVisible && source.type !== 'text' && source.type !== 'audio',
        )) break;
        setDirectorFrameEdits((current) => {
          const edits = { ...current[command.sceneId] };
          if (command.type === 'source-reset') delete edits[command.sourceId];
          else edits[command.sourceId] = {
            ...edits[command.sourceId],
            ...(command.type === 'source-frame' ? { [command.format]: command.rect } : { color: command.color }),
          };
          return { ...current, [command.sceneId]: edits };
        });
        break;
      }
      case 'set-audio':
        ({ mic: setIsMicMuted, music: setMusicMuted, video: setVideoMuted, screen: setScreenMuted })[command.channel](command.muted);
        break;
      case 'set-gain':
        ({ mic: setMicVolume, music: setMusicVolume, video: setVideoVolume, screen: setScreenVolume })[command.channel](command.gain);
        break;
      case 'set-graphic':
        setGraphicsState((prev) => ({
          ...prev, [command.graphic]: { ...prev[command.graphic], visible: command.visible },
        }));
        break;
      case 'video-transport': {
        if (!activeVideoUrl) break;
        const video = canvasRef.current?.getVideoElement();
        if (!video) break;
        if (command.action === 'pause') video.pause();
        else {
          if (command.action === 'restart') video.currentTime = 0;
          void video.play().catch(() => {});
        }
        break;
      }
      case 'rundown': {
        const status = rundown.snapshot.status;
        if (!rundown.rundown?.segments.length) break;
        if (command.action === 'pause' && status === 'running') rundown.pause();
        else if (command.action === 'resume' && status === 'paused') rundown.resume();
        else if ((command.action === 'next' || command.action === 'previous') &&
          (status === 'running' || status === 'paused')) rundown[command.action]();
        break;
      }
      case 'toggle-mic':
        setIsMicMuted((muted) => !muted);
        break;
      case 'toggle-captions':
        if (captionsSupported) toggleCaptions();
        break;
      case 'save-clip': {
        const buffer = clipBufferRef.current;
        const seconds = command.seconds ?? 15;
        if (buffer?.hasData && buffer.getBufferedSeconds() >= seconds) void buffer.saveClip(seconds);
        break;
      }
      case 'teleprompter':
        postTeleprompterCommand(command.command);
        break;
      case 'tally':
        if (command.state === 'preview') setPreviewSourceId(command.sourceId);
        else if (command.state === 'off') setPreviewSourceId((prev) => prev === command.sourceId ? null : prev);
        break;
      default:
        break;
    }
  };

  const remoteDirector = useRemoteDirectorHost(guestRoomId, {
    directorVersion: 2,
    isStreaming: appState.isStreaming,
    locked: director.locked,
    sceneName: activeScene?.name ?? null,
    programSceneId: activeScene?.id ?? null,
    previewSceneId: director.previewSceneId,
    scenes: sceneLibrary.scenes.slice(0, 150).map(({ id, name }) => ({ id, name: name.slice(0, 100) })),
    layout,
    layouts: Object.values(LayoutMode),
    audio: {
      mic: { muted: isMicMuted, gain: micVolume },
      music: { muted: musicMuted, gain: musicVolume },
      video: { muted: videoMuted, gain: videoVolume },
      screen: { muted: screenMuted, gain: screenVolume },
    },
    captionsOn,
    captionsSupported,
    graphics: {
      lowerThird: graphicsState.lowerThird.visible,
      scoreboard: graphicsState.scoreboard.visible,
      timer: graphicsState.timer.visible,
    },
    avatarLayout,
    avatarListening: { shared: anchors.sharedListening, micAnchorId: anchors.micStarting ? null : anchors.micAnchorId },
    avatars: activeAvatars.filter((item) => item.connected).slice(0, 16).map((item) => ({
      id: item.persona.id, name: item.persona.name.slice(0, 100), muted: item.audio.isMuted,
      gain: item.audio.volume, cued: item.speaking,
    })),
    sourceSceneId: programScene?.id ?? null,
    sources: (programScene?.sources ?? []).filter((source) => source.isVisible &&
      source.type !== 'text' && source.type !== 'audio').slice(0, 50).map((source) => ({
      id: source.id, name: (source.name || source.type).slice(0, 100), kind: source.type,
      landscape: { x: source.x / DIRECTOR_SOURCE_WIDTH, y: source.y / DIRECTOR_SOURCE_HEIGHT,
        width: source.width / DIRECTOR_SOURCE_WIDTH, height: source.height / DIRECTOR_SOURCE_HEIGHT },
      portrait: source.portraitRect ?? null, color: source.colorAdjustments ?? NEUTRAL_SOURCE_COLOR,
    })),
    videoReady: Boolean(activeVideoUrl),
    rundown: { status: rundown.snapshot.status, segment: rundown.snapshot.currentSegment?.title?.slice(0, 120) ?? null },
  }, handleDirectorCommand, () => ({
    bufferedSeconds: Math.floor(clipBufferRef.current?.getBufferedSeconds() ?? 0),
    videoPaused: canvasRef.current?.getVideoElement()?.paused ?? true,
    meters: {
      mic: levels.mic, music: levels.music, video: levels.video,
      avatars: Object.fromEntries(activeAvatars.filter((a) => a.connected).slice(0, 16)
        .map(({ persona }) => [persona.id, avatarLevels[`avatar:${persona.id}`] ?? 0])),
    },
  }));
  const [directorRevokeError, setDirectorRevokeError] = useState(false);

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
        const prepared = new Map<string, Destination>();
        const preparationOrder = [...enabledDests].sort((a, b) =>
          Number(a.platform === Platform.FACEBOOK) - Number(b.platform === Platform.FACEBOOK),
        );
        for (const destination of preparationOrder) {
          try {
            prepared.set(destination.id, await prepareConnectedDestination(destination));
          } catch (cause) {
            throw new Error(`${destination.name}: ${cause instanceof Error ? cause.message : 'Could not prepare the stream.'}`);
          }
        }
        const readyDestinations = destinations.map((destination) => prepared.get(destination.id) ?? destination);
        setDestinations((current) => current.map((destination) => prepared.get(destination.id) ?? destination));
        await ensureSender().connect(outputStream, readyDestinations);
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
      // A staged guest layout on the preview monitor commits through the
      // guest stage (upsert + switch + chosen transition).
      if (guestStage.staged && newScene?.id === guestStage.staged.id) {
        setLayout(newLayout);
        guestStage.take();
        return;
      }
      setLayout(newLayout);
      sceneLibrary.setActiveScene(newScene ? newScene.id : null);
    },
    [sceneLibrary, guestStage],
  );

  // ── studio shell (Assembly Bible item 25) ──────────────────────────────
  // The render surface moved to components/studio/*; App keeps state,
  // effects and handlers and passes them down as one shell object.
  const shell: StudioShellProps = {
    activeAudioId,
    activeBackgroundId,
    activeBackgroundUrl,
    activeCitation,
    activeCitationId,
    activeFormat,
    activeImageId,
    activeImageUrl,
    activeScene,
    activeScream,
    activeTab,
    activeVideoId,
    activeVideoUrl,
    addGuestToScene,
    aiModeratorAvailable,
    aiModeratorConfig,
    aiModeratorSaving,
    aiModeratorUsage,
    appState,
    assets,
    attachSoundboardStream,
    audienceMonitorEnabled,
    localListenEnabled,
    toggleLocalListen,
    branding,
    broadcastHealth,
    cameraStream,
    canvasFrameRate,
    canvasRef,
    canvasResolution,
    caption,
    captionGraphics,
    captionsOn,
    captionsSupported,
    chromaKey,
    clipBufferRef,
    copyGuestInvite,
    cycleCanvasResolution,
    destinations,
    detachSoundboardChannel,
    director,
    duckingEnabled,
    engineGraphics,
    evidenceMarkers,
    journalismWorkspace,
    streamTranscript,
    navigate,
    aiProducer,
    avatarPersonas: anchors.personas,
    avatarProviderStatus: anchors.personas.length ? 'configured' : 'not-configured',
    avatarProviderName: 'Anam',
    avatarLoading: anchors.loading,
    avatarError: anchors.error,
    anchorConversation: anchors,
    programScene,
    activeAvatars: activeAvatars.map((a) => ({
      ...a,
      level: avatarLevels[`avatar:${a.persona.id}`],
    })),
    avatarLayout,
    setAvatarLayout,
    avatarScriptText,
    setAvatarScriptText,
    avatarInterviewMode,
    setAvatarInterviewMode,
    handleSelectAvatar,
    handleRemoveAvatar,
    handleCueAvatar,
    handleAvatarAudioChange,
    handleSendAvatarScript,
    avatarStreams,
    interviewGuestName: guestConnections[0]?.displayName ?? null,
    flipCamera,
    formatTime,
    graphicsState,
    guestConnections,
    guestStage,
    guestInvite,
    guestInviteError,
    guestInviteQr,
    guestLevels,
    avatarLevels,
    guestMuted,
    guestQuality,
    guestRemoteCamOff,
    guestRemoteMicMuted,
    guestRoomId,
    guestServiceRef,
    guestVolumes,
    handleActivateCitation,
    handleBroadcast,
    remoteDirector,
    handleMediaDelete,
    handleMediaUpload,
    handleMultiviewTake,
    handleRejoinBroadcast,
    handleScreamApprove,
    handleScreamModeChange,
    handleScreamMuteToggle,
    handleScreamReject,
    handleToggleMedia,
    inviteCopied,
    isBroadcastStarting,
    isMicMuted,
    isMirrored,
    isMobile,
    layout,
    levels,
    localRecording,
    logout,
    mediaError,
    mediaTab,
    micVolume,
    mobileTip,
    multiviewEnabled,
    musicMuted,
    musicSolo,
    musicVolume,
    openGuestInvite,
    previewCanvasRef,
    previewSourceId,
    programSourceId,
    recordingQuality,
    refreshGuestInvite,
    replayBufferSeconds,
    resourceGuard,
    resumeSessionId,
    rtmpSenderRef,
    rundown,
    saveAIModeratorSettings,
    saveClip,
    saveReplayClip,
    sceneLibrary,
    sceneVideoLevel,
    screamDemoAmount,
    screamDemoName,
    screamQueue,
    screenMuted,
    screenSolo,
    screenStream,
    screenVolume,
    sendGuestControl,
    sessionToken,
    setActiveBackgroundId,
    setActiveBackgroundUrl,
    setActiveFormat,
    setActiveTab,
    setActiveVideoId,
    setActiveVideoUrl,
    setAiModeratorConfig,
    setAppState,
    setBranding,
    setCaptionGraphics,
    setChromaKey,
    setDestinations,
    setDuckingEnabled,
    setEngineGraphics,
    setGraphicsState,
    setGuestChannelMuted,
    setGuestChannelVolume,
    setGuestMuted,
    setGuestRemoteCamOff,
    setGuestRemoteMicMuted,
    setGuestVolumes,
    setIsMicMuted,
    setIsMirrored,
    setLayout,
    setMediaError,
    setMediaTab,
    setMicVolume,
    setMobileTip,
    setMultiviewEnabled,
    setMusicElement,
    setMusicMuted,
    setMusicSolo,
    setMusicVolume,
    setPreviewSourceId,
    setRecordingQuality,
    setReplayBufferSeconds,
    setScreamDemoAmount,
    setScreamDemoName,
    setScreenMuted,
    setScreenSolo,
    setScreenVolume,
    setShowGuestInvite,
    setShowMobileDrawer,
    setShowRecordingStopConfirm,
    setShowScreamDemo,
    setShowSettingsMenu,
    setVideoMuted,
    setVideoSolo,
    setVideoVolume,
    setWaitingGuests,
    showGuestInvite,
    showMobileDrawer,
    showRecordingStopConfirm,
    showScreamDemo,
    showSettingsMenu,
    streamQuality,
    toggleAudienceMonitor,
    toggleCamera,
    toggleCaptions,
    toggleRecording,
    toggleScreen,
    triggerScream,
    user,
    userProfile,
    videoMuted,
    videoSolo,
    videoVolume,
    waitingGuests,
  };




  // ── render ─────────────────────────────────────────────────────────────────

  return (
    <StudioModeProvider>
      <div className="flex flex-col h-screen bg-dark-950 text-white overflow-hidden">
        <StudioHeader {...shell} />

      <AuthStatusBanner />
      {anchors.sharedListening && (
        <aside className="flex flex-wrap items-center gap-2 bg-gray-900 px-3 py-1 text-xs text-gray-200">
          <span className="mr-auto">Avatar context sharing on{anchors.micAnchorId ? ' · anchor mic enabled' : ''}</span>
          {anchors.micAnchorId && (
            <button type="button" className="rounded bg-gray-700 px-3 py-1" onClick={anchors.stopMicrophone}>Turn off anchor mic</button>
          )}
          <button type="button" className="rounded bg-gray-700 px-3 py-1" onClick={anchors.toggleSharedListening}>Stop sharing context</button>
        </aside>
      )}
      {remoteDirector.invite && (
        <aside className="flex items-center justify-between gap-2 bg-gray-900 px-3 py-1 text-xs text-gray-200">
          <span>{directorRevokeError ? 'Studio stopped accepting commands; revocation was not confirmed.' : 'Remote Director handoff enabled'}</span>
          <button type="button" className="rounded bg-red-900 px-3 py-1 font-bold text-white" onClick={() => {
            remoteDirector.stop();
            if (sessionToken) void revokeDirectorToken(guestRoomId, sessionToken).catch(() => setDirectorRevokeError(true));
          }}>End handoff</button>
        </aside>
      )}
      {!remoteDirector.invite && directorRevokeError && (
        <p role="alert" className="bg-red-900 px-3 py-1 text-xs">
          The Studio is disconnected. The server did not confirm link revocation.
        </p>
      )}

      {/* ── main body: Director Mode replaces the whole studio surface ── */}
      {director.enabled ? (
        <DirectorMode
          scenes={sceneLibrary.scenes}
          activeScene={programScene}
          avatarStreams={avatarStreams}
          guestStreams={guestConnections.map((guest) => ({ id: guest.id, stream: guest.stream, displayName: guest.displayName }))}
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
        <StudioTabs
          {...shell}
          studioContent={<StudioWorkspace {...shell} stage={<StudioStage {...shell} />} />}
          />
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

      <StudioModals {...shell} />
      <OnboardingWalkthrough />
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
    </StudioModeProvider>
  );
};

export default App;
