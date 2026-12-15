/**
 * studioTypes — the shared props object for the split studio surface
 * (Assembly Bible item 25).
 *
 * App.tsx keeps all state, effects and handlers. The render surface lives in
 * components/studio/* (StudioHeader, StudioStage, StudioWorkspace,
 * StudioTabs, StudioModals) and each component destructures what it needs
 * from this one object, so the moved JSX is unchanged from the pre-split
 * App.tsx. Adding a new studio control means adding one field here, one
 * line in App's `shell` literal, and the JSX that uses it.
 */
import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react';
import type {
  AppState,
  BrandingSettings,
  Destination,
  LayoutMode,
  MediaAsset,
  MediaType,
  Scene,
} from '../../types';
import type { CanvasRef, CanvasResolution } from '../CanvasCompositor';
import type { GraphicsState } from '../GraphicsOverlay';
import type { LegalCitation } from '../LegalOverlays';
import type { GraphicsEngineState } from '../../services/graphics/types';
import type { ChromaKeySettings } from '../../services/compositor/chromaKey';
import type { CaptionGraphicsSettings } from '../../services/captionGraphics';
import type { DualFormatId } from '../../services/dualFormat';
import type { RemoteDirectorHost } from '../../hooks/useRemoteDirectorHost';
import type {
  ConnectionQuality,
  GuestConnection,
  GuestControlAction,
  GuestHostService,
  WaitingGuest,
} from '../../services/webrtcGuestService';
import type { GuestInvite } from '../../services/guestInvites';
import type { ScreamAlert } from '../../services/chatScreamer';
import type { ScreamDirectorQueue } from '../../services/screamQueue';
import type { BroadcastStatus } from '../../services/destinationRouter';
import type { ClipBuffer } from '../../services/clipBuffer';
import type { RTMPSender } from '../../services/RTMPSender';
import type { AIModeratorConfig, AIModeratorUsage } from '../../services/aiModeratorService';
import type { AuthUser, UserProfile } from '../../services/backend';
import type { AudioLevels } from '../../hooks/useAudioPipeline';
import type { StreamQualityState } from '../../hooks/useStreamQuality';
import type { UseDirectorModeResult } from '../../hooks/useDirectorMode';
import type { UseScenesResult } from '../../hooks/useScenes';
import type { GuestStageState } from '../../hooks/useGuestStage';
import type { UseRundownResult } from '../../hooks/useRundown';
import type { EvidenceMarkersResult } from '../../hooks/useEvidenceMarkers';
import type { JournalismWorkspaceState } from '../../hooks/useJournalismWorkspace';
import type { StreamTranscriptResult } from '../../hooks/useStreamTranscript';
import type { NavigateFunction } from 'react-router-dom';
import type { UseAIProducerResult } from '../../hooks/useAIProducer';
import type { ActiveAvatar, AvatarStudioPanelProps } from '../AvatarStudioPanel';
import type { VirtualStudioLayoutId } from '../../services/avatarSources';
import type { AvatarVideoInput } from '../CanvasCompositor';
import type { AvatarAudioConfig, AvatarPersona } from '../../types';
import type { RecordingQuality, useLocalRecording } from '../../hooks/useLocalRecording';
import type { useResourceGuard } from '../../hooks/useResourceGuard';

/** Studio tab ids (the sidebar / bottom-bar navigation). */
export type StudioTab =
  | 'studio'
  | 'destinations'
  | 'branding'
  | 'media'
  | 'graphics'
  | 'chat'
  | 'live-review-desk';

export interface StudioShellProps {
  // identity / session
  user: AuthUser | null;
  userProfile: UserProfile | null;
  sessionToken: string | null;
  logout: () => Promise<void>;

  // viewport / director
  isMobile: boolean;
  director: UseDirectorModeResult;

  // streams
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  isMirrored: boolean;
  setIsMirrored: Dispatch<SetStateAction<boolean>>;
  facingMode?: 'user' | 'environment';

  // navigation
  showSettingsMenu: boolean;
  setShowSettingsMenu: Dispatch<SetStateAction<boolean>>;
  activeTab: StudioTab;
  setActiveTab: Dispatch<SetStateAction<StudioTab>>;

  // switcher / stage
  multiviewEnabled: boolean;
  setMultiviewEnabled: Dispatch<SetStateAction<boolean>>;
  previewCanvasRef: RefObject<CanvasRef | null>;
  chromaKey: ChromaKeySettings;
  setChromaKey: Dispatch<SetStateAction<ChromaKeySettings>>;
  captionGraphics: CaptionGraphicsSettings;
  setCaptionGraphics: Dispatch<SetStateAction<CaptionGraphicsSettings>>;
  activeFormat: DualFormatId;
  setActiveFormat: Dispatch<SetStateAction<DualFormatId>>;
  replayBufferSeconds: number;
  setReplayBufferSeconds: Dispatch<SetStateAction<number>>;
  previewSourceId: string | null;
  setPreviewSourceId: Dispatch<SetStateAction<string | null>>;
  programSourceId: string | null;

  // graphics
  graphicsState: GraphicsState;
  setGraphicsState: Dispatch<SetStateAction<GraphicsState>>;
  engineGraphics: GraphicsEngineState;
  setEngineGraphics: Dispatch<SetStateAction<GraphicsEngineState>>;

  // device health
  resourceGuard: ReturnType<typeof useResourceGuard>;

  // canvas / media
  layout: LayoutMode;
  setLayout: Dispatch<SetStateAction<LayoutMode>>;
  assets: MediaAsset[];
  activeImageUrl: string | null;
  activeVideoUrl: string | null;
  setActiveVideoUrl: Dispatch<SetStateAction<string | null>>;
  activeBackgroundUrl: string | null;
  setActiveBackgroundUrl: Dispatch<SetStateAction<string | null>>;
  activeBackgroundId: string | null;
  setActiveBackgroundId: Dispatch<SetStateAction<string | null>>;
  activeVideoId: string | null;
  setActiveVideoId: Dispatch<SetStateAction<string | null>>;
  activeImageId: string | null;
  activeAudioId: string | null;
  setMusicElement: Dispatch<SetStateAction<HTMLAudioElement | null>>;
  mediaError: string | null;
  setMediaError: Dispatch<SetStateAction<string | null>>;
  mediaTab: MediaType;
  setMediaTab: Dispatch<SetStateAction<MediaType>>;

  // scream queue (item 20)
  screamQueue: ScreamDirectorQueue;
  activeScream: ScreamAlert | null;

  // audio mixer
  micVolume: number;
  setMicVolume: Dispatch<SetStateAction<number>>;
  musicVolume: number;
  setMusicVolume: Dispatch<SetStateAction<number>>;
  videoVolume: number;
  setVideoVolume: Dispatch<SetStateAction<number>>;
  screenVolume: number;
  setScreenVolume: Dispatch<SetStateAction<number>>;
  isMicMuted: boolean;
  setIsMicMuted: Dispatch<SetStateAction<boolean>>;
  musicMuted: boolean;
  setMusicMuted: Dispatch<SetStateAction<boolean>>;
  videoMuted: boolean;
  setVideoMuted: Dispatch<SetStateAction<boolean>>;
  screenMuted: boolean;
  setScreenMuted: Dispatch<SetStateAction<boolean>>;
  musicSolo: boolean;
  setMusicSolo: Dispatch<SetStateAction<boolean>>;
  videoSolo: boolean;
  setVideoSolo: Dispatch<SetStateAction<boolean>>;
  screenSolo: boolean;
  setScreenSolo: Dispatch<SetStateAction<boolean>>;
  duckingEnabled: boolean;
  setDuckingEnabled: Dispatch<SetStateAction<boolean>>;
  levels: AudioLevels;
  guestLevels: Record<string, number>;
  avatarLevels: Record<string, number>;
  sceneVideoLevel: number;
  audienceMonitorEnabled: boolean;
  toggleAudienceMonitor: () => void;
  /** Local studio sound (speakers). On by default; mic excluded. */
  localListenEnabled: boolean;
  toggleLocalListen: () => void;
  setGuestChannelVolume: (id: string, volume: number) => void;
  setGuestChannelMuted: (id: string, muted: boolean) => void;
  attachSoundboardStream: (
    id: string,
    stream: MediaStream,
    kind: 'sfx' | 'guest',
    name?: string,
  ) => boolean;
  detachSoundboardChannel: (id: string) => void;

  // branding
  branding: BrandingSettings;
  setBranding: Dispatch<SetStateAction<BrandingSettings>>;

  // stream / recording
  appState: AppState & { streamDuration: number; bitrate: number };
  setAppState: Dispatch<SetStateAction<AppState & { streamDuration: number; bitrate: number }>>;
  destinations: Destination[];
  setDestinations: Dispatch<SetStateAction<Destination[]>>;
  broadcastHealth: BroadcastStatus | null;
  resumeSessionId: string | null;
  isBroadcastStarting: boolean;
  recordingQuality: RecordingQuality;
  setRecordingQuality: Dispatch<SetStateAction<RecordingQuality>>;
  localRecording: ReturnType<typeof useLocalRecording>;
  clipBufferRef: RefObject<ClipBuffer | null>;
  canvasRef: RefObject<CanvasRef | null>;
  canvasResolution: CanvasResolution;
  canvasFrameRate: number;
  rtmpSenderRef: RefObject<RTMPSender | null>;
  streamQuality: StreamQualityState;
  formatTime: (s: number) => string;

  // scenes / rundown
  sceneLibrary: UseScenesResult;
  rundown: UseRundownResult;
  activeScene: Scene | null;

  // chat / AI moderator
  aiModeratorConfig: AIModeratorConfig;
  setAiModeratorConfig: Dispatch<SetStateAction<AIModeratorConfig>>;
  aiModeratorUsage: AIModeratorUsage | null;
  aiModeratorAvailable: boolean;
  aiModeratorSaving: boolean;

  // captions
  caption: string;
  captionsOn: boolean;
  captionsSupported: boolean;
  toggleCaptions: () => void;

  // evidence / citations
  evidenceMarkers: EvidenceMarkersResult;
  activeCitationId: string | null;
  activeCitation: LegalCitation | null;

  // journalism workspace (item 24)
  journalismWorkspace: JournalismWorkspaceState;
  streamTranscript: StreamTranscriptResult;
  navigate: NavigateFunction;

  // AI broadcast producer (item 22)
  aiProducer: UseAIProducerResult;

  // virtual anchors (item 23)
  avatarPersonas: readonly AvatarPersona[];
  avatarLoading: boolean;
  avatarError: string;
  anchorConversation: NonNullable<AvatarStudioPanelProps['conversation']>;
  programScene: Scene | null;
  activeAvatars: ActiveAvatar[];
  /** Provider state the anchor picker reports: Anam when configured. */
  avatarProviderStatus: 'configured' | 'not-configured' | 'mock';
  /** Name of the provider behind `configured` (e.g. `Anam`). */
  avatarProviderName?: string;
  avatarLayout: VirtualStudioLayoutId;
  setAvatarLayout: (layout: VirtualStudioLayoutId) => void;
  avatarScriptText: string;
  setAvatarScriptText: (text: string) => void;
  avatarInterviewMode: boolean;
  setAvatarInterviewMode: (enabled: boolean) => void;
  handleSelectAvatar: (persona: AvatarPersona) => void;
  handleRemoveAvatar: (personaId: string) => void;
  handleCueAvatar: (personaId: string) => void;
  handleAvatarAudioChange: (personaId: string, audio: AvatarAudioConfig) => void;
  handleSendAvatarScript: (personaId: string, scriptText: string) => void;
  avatarStreams: AvatarVideoInput[];
  interviewGuestName: string | null;

  // guests
  guestRoomId: string;
  guestConnections: GuestConnection[];
  /** Preview-first guest placement (Guests tray, drop zones, Take). */
  guestStage: GuestStageState;
  waitingGuests: WaitingGuest[];
  setWaitingGuests: Dispatch<SetStateAction<WaitingGuest[]>>;
  guestQuality: Record<string, ConnectionQuality>;
  guestVolumes: Record<string, number>;
  setGuestVolumes: Dispatch<SetStateAction<Record<string, number>>>;
  guestMuted: Record<string, boolean>;
  setGuestMuted: Dispatch<SetStateAction<Record<string, boolean>>>;
  guestRemoteMicMuted: Record<string, boolean>;
  setGuestRemoteMicMuted: Dispatch<SetStateAction<Record<string, boolean>>>;
  guestRemoteCamOff: Record<string, boolean>;
  setGuestRemoteCamOff: Dispatch<SetStateAction<Record<string, boolean>>>;
  showGuestInvite: boolean;
  setShowGuestInvite: Dispatch<SetStateAction<boolean>>;
  inviteCopied: boolean;
  guestInvite: GuestInvite | null;
  guestInviteQr: string | null;
  guestInviteError: string | null;
  guestServiceRef: RefObject<GuestHostService | null>;

  // modals / mobile
  showRecordingStopConfirm: boolean;
  setShowRecordingStopConfirm: Dispatch<SetStateAction<boolean>>;
  showScreamDemo: boolean;
  setShowScreamDemo: Dispatch<SetStateAction<boolean>>;
  screamDemoName: string;
  setScreamDemoName: Dispatch<SetStateAction<string>>;
  screamDemoAmount: string;
  setScreamDemoAmount: Dispatch<SetStateAction<string>>;
  showPostStream?: boolean;
  showMobileDrawer: boolean;
  setShowMobileDrawer: Dispatch<SetStateAction<boolean>>;
  mobileTip: string | null;
  setMobileTip: (tip: string | null) => void;

  // handlers
  openGuestInvite: () => Promise<void>;
  refreshGuestInvite: () => Promise<void>;
  copyGuestInvite: () => Promise<void>;
  sendGuestControl: (guestId: string, action: GuestControlAction) => void;
  addGuestToScene: (guest: GuestConnection) => void;
  remoteDirector: RemoteDirectorHost;
  handleScreamApprove: (id: string) => Promise<void>;
  handleScreamReject: (id: string) => Promise<void>;
  handleScreamMuteToggle: () => Promise<void>;
  handleScreamModeChange: (mode: 'auto' | 'review') => Promise<void>;
  saveAIModeratorSettings: () => Promise<void>;
  handleMediaUpload: (file: File, type: MediaType) => Promise<void>;
  handleMediaDelete: (id: string) => Promise<void>;
  handleToggleMedia: (id: string, type: MediaType) => void;
  toggleCamera: () => Promise<void>;
  flipCamera: () => Promise<void>;
  toggleScreen: () => Promise<void>;
  saveClip: () => void;
  saveReplayClip: (seconds: number) => void;
  handleBroadcast: () => Promise<void>;
  handleRejoinBroadcast: () => Promise<void>;
  toggleRecording: () => void;
  handleActivateCitation: (citation: LegalCitation) => void;
  handleMultiviewTake: (newLayout: LayoutMode, newScene: Scene | null) => void;
  cycleCanvasResolution: () => void;
  triggerScream: (donor: string, amount: number, message: string) => void;
}

/** StudioStage takes the whole shell (it renders the program/preview stage). */
export type StudioStageProps = StudioShellProps;

/** StudioWorkspace renders the studio tab: sidebar + stage + controls. */
export interface StudioWorkspaceProps extends StudioShellProps {
  /** The stage element (a <StudioStage/>), rendered in the main column. */
  stage: ReactNode;
}

/** StudioTabs renders the sidebar/bottom nav and the non-studio tab panels. */
export interface StudioTabsProps extends StudioShellProps {
  /** The studio-tab content (a <StudioWorkspace/>). */
  studioContent: ReactNode;
}
