import type { FC } from 'react';
import type { StudioStageProps } from './studioTypes';
import CanvasCompositor from '../CanvasCompositor';
import ProgramPreview from '../ProgramPreview';
import ScreamOverlay from '../ScreamOverlay';
import { GuestDragGhost, GuestTray, StageDropZones, StagedTakeBar, type GuestDragState } from '../GuestStage';
import { useState } from 'react';
import { FlipHorizontal2, Layers, Mic, MicOff, Monitor, Scale, Scissors, Subtitles, Users, Video, VideoOff, Zap } from 'lucide-react';

export const StudioStage: FC<StudioStageProps> = (props) => {
  const { activeAudioId, activeBackgroundUrl, activeCitation, activeImageUrl, activeScene, activeScream, activeVideoUrl, avatarStreams, assets, branding, cameraStream, canvasFrameRate, canvasRef, canvasResolution, caption, captionGraphics, captionsOn, captionsSupported, chromaKey, cycleCanvasResolution, engineGraphics, flipCamera, graphicsState, guestConnections, guestQuality, guestStage, handleMultiviewTake, isMicMuted, isMirrored, isMobile, layout, multiviewEnabled, openGuestInvite, previewCanvasRef, saveClip, screamQueue, screenStream, setIsMicMuted, setIsMirrored, setShowGuestInvite, setShowScreamDemo, showGuestInvite, toggleCamera, toggleCaptions, toggleScreen, userProfile, videoVolume } = props;
  const [guestDrag, setGuestDrag] = useState<GuestDragState | null>(null);
  const guestControls = (
    <>
      <StagedTakeBar stage={guestStage} previewVisible={multiviewEnabled} />
      <GuestTray guests={guestConnections} quality={guestQuality} stage={guestStage} onDrag={setGuestDrag} />
      <GuestDragGhost drag={guestDrag} name={guestConnections.find((g) => g.id === guestDrag?.guestId)?.displayName} />
    </>
  );
  return multiviewEnabled ? (
    // ── Switcher-style Program / Preview split ──
    <div className="w-full space-y-2">
      <div className="relative">
      <ProgramPreview
        guestStreams={guestConnections.map((g) => ({ id: g.id, stream: g.stream, displayName: g.displayName }))}
        avatarStreams={avatarStreams}
        controlledPreviewScene={guestStage.staged ?? undefined}
        takeNonce={guestStage.takeNonce}
        takeTransition={guestStage.transition}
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
      <StageDropZones drag={guestDrag} />
      </div>
      {guestControls}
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
    <div className="w-full space-y-2">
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
        avatarStreams={avatarStreams}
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
        takeNonce={guestStage.takeNonce}
        takeTransition={guestStage.transition}
      />
      <StageDropZones drag={guestDrag} />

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
    {guestControls}
    </div>
  );
};
