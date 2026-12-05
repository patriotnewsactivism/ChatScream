/**
 * ProToolsPanel — the professional production tools surface
 * (ChatScream Assembly Bible Phase 3, item 14).
 *
 * One tabbed panel that assembles all eleven tools in the studio:
 * teleprompter, multiview, instant replay, green screen, vertical video /
 * dual-format, remote director, tally lights, OBS integration, soundboard
 * and live captions. Each tool is its own component/service; this panel
 * only wires them to the studio's live state and owns the remote-director
 * host session.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  LayoutGrid,
  FileText,
  History,
  Palette,
  Smartphone,
  Radio,
  Monitor,
  Music,
  Captions,
} from 'lucide-react';
import type { LayoutMode, Scene, BrandingSettings } from '../types';
import type { ScreamAlert } from '../services/chatScreamer';
import type { GraphicsState } from './GraphicsOverlay';
import type { CanvasRef, GuestVideoInput } from './CanvasCompositor';
import type { ChromaKeySettings } from '../services/compositor/chromaKey';
import type { CaptionGraphicsSettings } from '../services/captionGraphics';
import type { DualFormatId } from '../services/dualFormat';
import { buildMultiviewTiles, type MultiviewTile } from '../services/multiview';
import { computeTallyStates } from '../services/tally';
import {
  RemoteDirectorSession,
  type DirectorCommand,
  type RemoteDirectorStatus,
} from '../services/remoteDirector';
import Teleprompter from './Teleprompter';
import Multiview from './Multiview';
import InstantReplayPanel from './InstantReplayPanel';
import GreenScreenPanel from './GreenScreenPanel';
import DualFormatPanel from './DualFormatPanel';
import RemoteDirectorPanel from './RemoteDirectorPanel';
import OBSIntegrationPanel from './OBSIntegrationPanel';
import SoundboardPanel from './SoundboardPanel';
import LiveCaptionsPanel from './LiveCaptionsPanel';

type ProToolTab =
  | 'multiview'
  | 'prompter'
  | 'replay'
  | 'key'
  | 'format'
  | 'director'
  | 'obs'
  | 'sound'
  | 'captions';

const TABS: Array<{ id: ProToolTab; label: string; icon: React.ReactNode }> = [
  { id: 'multiview', label: 'Multiview', icon: <LayoutGrid size={14} /> },
  { id: 'prompter', label: 'Teleprompter', icon: <FileText size={14} /> },
  { id: 'replay', label: 'Instant Replay', icon: <History size={14} /> },
  { id: 'key', label: 'Green Screen', icon: <Palette size={14} /> },
  { id: 'format', label: 'Dual Format', icon: <Smartphone size={14} /> },
  { id: 'director', label: 'Remote Director', icon: <Radio size={14} /> },
  { id: 'obs', label: 'OBS', icon: <Monitor size={14} /> },
  { id: 'sound', label: 'Soundboard', icon: <Music size={14} /> },
  { id: 'captions', label: 'Captions', icon: <Captions size={14} /> },
];

export interface ProToolsPanelProps {
  roomId: string;
  sessionToken: string | null;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  guestStreams: GuestVideoInput[];
  programCanvasRef: React.RefObject<CanvasRef | null>;
  previewCanvasRef: React.RefObject<CanvasRef | null>;
  layout: LayoutMode;
  scene: Scene | null;
  activeMediaUrl: string | null;
  activeVideoUrl: string | null;
  backgroundUrl: string | null;
  videoVolume: number;
  branding: BrandingSettings;
  showWatermark: boolean;
  activeScream: ScreamAlert | null;
  nowPlaying?: string | null;
  graphics?: GraphicsState | null;
  mirrorCamera?: boolean;
  caption: string;
  captionsOn: boolean;
  captionsSupported: boolean;
  onToggleCaptions: () => void;
  captionGraphics: CaptionGraphicsSettings;
  onCaptionGraphicsChange: (settings: CaptionGraphicsSettings) => void;
  chromaKey: ChromaKeySettings;
  onChromaKeyChange: (settings: ChromaKeySettings) => void;
  gpuActive?: boolean;
  bufferSeconds: number;
  onBufferSecondsChange: (seconds: number) => void;
  getBufferedSeconds: () => number;
  hasReplayData: boolean;
  onSaveReplayClip: (seconds: number) => void;
  activeFormat: DualFormatId;
  onFormatChange: (format: DualFormatId) => void;
  programSourceId: string | null;
  previewSourceId: string | null;
  onSelectSource: (sourceId: string) => void;
  attachSoundboardStream: (
    id: string,
    stream: MediaStream,
    kind: 'sfx' | 'guest',
    name?: string,
  ) => boolean;
  detachSoundboardChannel: (id: string) => void;
  /** Studio dispatches validated remote-director commands. */
  onDirectorCommand: (command: DirectorCommand) => void;
  /** Snapshot the host broadcasts to connected remotes. */
  studioState: Record<string, unknown>;
}

const ProToolsPanel: React.FC<ProToolsPanelProps> = (props) => {
  const [tab, setTab] = useState<ProToolTab>('multiview');
  const [programStream, setProgramStream] = useState<MediaStream | null>(null);
  const [previewStream, setPreviewStream] = useState<MediaStream | null>(null);

  // ── Remote director host session ──────────────────────────────────────
  const directorSessionRef = useRef<RemoteDirectorSession | null>(null);
  const [directorStatus, setDirectorStatus] = useState<RemoteDirectorStatus>('disconnected');
  const [lastCommand, setLastCommand] = useState<DirectorCommand | null>(null);
  const [lastCommandAt, setLastCommandAt] = useState<number | null>(null);
  const onDirectorCommandRef = useRef(props.onDirectorCommand);
  onDirectorCommandRef.current = props.onDirectorCommand;

  const startDirectorSession = useCallback((token: string) => {
    directorSessionRef.current?.disconnect();
    const session = new RemoteDirectorSession(props.roomId, token, 'host');
    directorSessionRef.current = session;
    session.onStatusChange(setDirectorStatus);
    session.onCommand((command) => {
      setLastCommand(command);
      setLastCommandAt(Date.now());
      onDirectorCommandRef.current(command);
    });
    session.connect();
  }, [props.roomId]);

  const stopDirectorSession = useCallback(() => {
    directorSessionRef.current?.disconnect();
    directorSessionRef.current = null;
    setDirectorStatus('disconnected');
  }, []);

  useEffect(() => () => stopDirectorSession(), [stopDirectorSession]);

  // Broadcast studio state to remotes when it changes.
  const studioStateJson = JSON.stringify(props.studioState);
  useEffect(() => {
    directorSessionRef.current?.sendState(JSON.parse(studioStateJson) as Record<string, unknown>);
  }, [studioStateJson]);

  // ── Multiview streams (the compositor owns the stream objects; poll
  // the refs so the wall picks them up once the renderer exists). ───────
  useEffect(() => {
    const read = () => {
      const program = props.programCanvasRef.current?.getStream() ?? null;
      const preview = props.previewCanvasRef.current?.getStream() ?? null;
      setProgramStream((prev) => (prev === program ? prev : program));
      setPreviewStream((prev) => (prev === preview ? prev : preview));
    };
    read();
    const id = setInterval(read, 1000);
    return () => clearInterval(id);
  }, [props.programCanvasRef, props.previewCanvasRef]);

  const tiles: MultiviewTile[] = buildMultiviewTiles({
    programStream,
    previewStream,
    sources: [
      { id: 'camera', label: 'Camera', kind: 'camera', stream: props.cameraStream },
      { id: 'screen', label: 'Screen', kind: 'screen', stream: props.screenStream },
      ...props.guestStreams.map((g) => ({
        id: `guest:${g.id}`,
        label: g.displayName ?? 'Guest',
        kind: 'guest' as const,
        stream: g.stream,
      })),
    ],
  });
  const tally = computeTallyStates(
    props.programSourceId,
    props.previewSourceId,
    tiles.map((t) => t.id),
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-gray-300">Professional Production Tools</h2>
        <div className="flex flex-wrap gap-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-bold ${
                tab === t.id ? 'bg-brand-500 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'
              }`}
            >
              {t.icon} {t.label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'multiview' && (
        <Multiview tiles={tiles} tally={tally} onSelectSource={props.onSelectSource} />
      )}

      {tab === 'prompter' && <Teleprompter />}

      {tab === 'replay' && (
        <InstantReplayPanel
          bufferSeconds={props.bufferSeconds}
          onBufferSecondsChange={props.onBufferSecondsChange}
          getBufferedSeconds={props.getBufferedSeconds}
          hasData={props.hasReplayData}
          onSaveClip={props.onSaveReplayClip}
        />
      )}

      {tab === 'key' && (
        <GreenScreenPanel
          settings={props.chromaKey}
          onChange={props.onChromaKeyChange}
          gpuActive={props.gpuActive}
        />
      )}

      {tab === 'format' && (
        <DualFormatPanel
          layout={props.layout}
          scene={props.scene}
          cameraStream={props.cameraStream}
          screenStream={props.screenStream}
          guestStreams={props.guestStreams}
          activeMediaUrl={props.activeMediaUrl}
          activeVideoUrl={props.activeVideoUrl}
          backgroundUrl={props.backgroundUrl}
          videoVolume={props.videoVolume}
          branding={props.branding}
          showWatermark={props.showWatermark}
          activeScream={props.activeScream}
          nowPlaying={props.nowPlaying}
          graphics={props.graphics}
          mirrorCamera={props.mirrorCamera}
          chromaKey={props.chromaKey}
          caption={props.captionsOn && props.captionGraphics.enabled ? props.caption : null}
          captionGraphics={props.captionGraphics}
          activeFormat={props.activeFormat}
          onFormatChange={props.onFormatChange}
        />
      )}

      {tab === 'director' && (
        <RemoteDirectorPanel
          roomId={props.roomId}
          sessionToken={props.sessionToken}
          status={directorStatus}
          lastCommand={lastCommand}
          lastCommandAt={lastCommandAt}
          onTokenIssued={startDirectorSession}
          onTokenRevoked={stopDirectorSession}
        />
      )}

      {tab === 'obs' && <OBSIntegrationPanel />}

      {tab === 'sound' && (
        <SoundboardPanel
          attachStream={props.attachSoundboardStream}
          detachChannel={props.detachSoundboardChannel}
        />
      )}

      {tab === 'captions' && (
        <LiveCaptionsPanel
          caption={props.caption}
          captionsOn={props.captionsOn}
          captionsSupported={props.captionsSupported}
          onToggleCaptions={props.onToggleCaptions}
          settings={props.captionGraphics}
          onSettingsChange={props.onCaptionGraphicsChange}
        />
      )}
    </div>
  );
};

export default ProToolsPanel;
