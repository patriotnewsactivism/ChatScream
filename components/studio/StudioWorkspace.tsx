import { useState, type FC } from 'react';
import type { StudioWorkspaceProps } from './studioTypes';
import AITalentPanel, { type AITalentRole } from './AITalentPanel';
import CollapsibleSection, { requestOpenSection } from './CollapsibleSection';
import CommandPalette, { type PaletteAction } from './CommandPalette';
import GetOnAirStrip from './GetOnAirStrip';
import { useStudioMode } from './studioMode';
import AudioMixer from '../AudioMixer';
import BackgroundSelector from '../BackgroundSelector';
import EvidenceMarkerPanel from '../EvidenceMarkerPanel';
import GraphicsOverlay from '../GraphicsOverlay';
import LayoutSelector from '../LayoutSelector';
import LegalOverlays from '../LegalOverlays';
import JournalismWorkspace from '../JournalismWorkspace';
import ProToolsPanel from '../ProToolsPanel';
import ResourceHealthBar from '../ResourceHealthBar';
import RundownPanel from '../RundownPanel';
import SceneSelector from '../SceneSelector';
import ScreamQueuePanel from '../ScreamQueuePanel';
import StreamScheduler from '../StreamScheduler';
import VideoTransportBar from '../VideoTransportBar';
import { Bookmark, ChevronDown, ChevronUp, Circle, Layers, Mic, MicOff, Monitor, Pause, Scissors, SplitSquareVertical, Subtitles, Users, Video, VideoOff, Zap } from 'lucide-react';

export const StudioWorkspace: FC<StudioWorkspaceProps> = (props) => {
<<<<<<< Updated upstream
  // Which AI role's detail is open in the consolidated talent panel.
  const [talentRole, setTalentRole] = useState<AITalentRole>('cohost');
  const { setMode, isAdvanced, toggleMode } = useStudioMode();
  const { activeAudioId, activeBackgroundId, activeBackgroundUrl, activeCitationId, activeFormat, activeImageUrl, activeScene, activeScream, activeVideoId, activeVideoUrl, aiModeratorAvailable, aiModeratorConfig, aiModeratorSaving, aiModeratorUsage, appState, assets, attachSoundboardStream, audienceMonitorEnabled, branding, cameraStream, canvasRef, caption, captionGraphics, captionsOn, captionsSupported, chromaKey, clipBufferRef, destinations, detachSoundboardChannel, director, duckingEnabled, engineGraphics, evidenceMarkers, journalismWorkspace, streamTranscript, navigate, aiProducer, avatarPersonas, avatarProviderStatus, avatarProviderName, activeAvatars, avatarLayout, setAvatarLayout, avatarScriptText, setAvatarScriptText, avatarInterviewMode, setAvatarInterviewMode, handleSelectAvatar, handleRemoveAvatar, handleCueAvatar, handleAvatarAudioChange, handleSendAvatarScript, interviewGuestName, flipCamera, graphicsState, guestConnections, guestLevels, guestMuted, guestRoomId, guestVolumes, handleActivateCitation, handleBroadcast, handleDirectorCommand, handleScreamApprove, handleScreamModeChange, handleScreamMuteToggle, handleScreamReject, isMicMuted, isMirrored, isMobile, layout, levels, localRecording, micVolume, multiviewEnabled, musicMuted, musicSolo, musicVolume, openGuestInvite, previewCanvasRef, previewSourceId, programSourceId, replayBufferSeconds, resourceGuard, rtmpSenderRef, rundown, saveAIModeratorSettings, saveClip, saveReplayClip, sceneLibrary, sceneVideoLevel, screamQueue, screenMuted, screenSolo, screenStream, screenVolume, sessionToken, setActiveBackgroundId, setActiveBackgroundUrl, setActiveFormat, setActiveVideoId, setActiveVideoUrl, setAiModeratorConfig, setCaptionGraphics, setChromaKey, setDuckingEnabled, setEngineGraphics, setGraphicsState, setGuestChannelMuted, setGuestChannelVolume, setGuestMuted, setGuestVolumes, setIsMicMuted, setLayout, setMicVolume, setMobileTip, setMultiviewEnabled, setMusicMuted, setMusicSolo, setMusicVolume, setPreviewSourceId, setReplayBufferSeconds, setScreenMuted, setScreenSolo, setScreenVolume, setShowMobileDrawer, setShowScreamDemo, setVideoMuted, setVideoSolo, setVideoVolume, showMobileDrawer, stage, toggleAudienceMonitor, toggleCamera, toggleCaptions, toggleScreen, userProfile, videoMuted, videoSolo, videoVolume } = props;
  return (
    <div className={`flex flex-1 overflow-hidden ${isMobile ? 'flex-col' : ''}`}>
      {!isMobile && (
        <div className="w-64 border-r border-gray-800 overflow-y-auto">
          <div className="p-3 space-y-2">
            {/* AI staff: co-host, producer and anchor in ONE panel.
                Three stacked blocks each with their own header and switch
                became one control surface with one status line per role;
                the detail lives behind the tabs. */}
            <AITalentPanel
              activeRole={talentRole}
              onRoleChange={setTalentRole}
              brainName={aiProducer.provider.available ? 'OpenRouter' : 'No brain'}
              brainReady={aiProducer.providerAvailable}
              avatarProviderName={avatarProviderName}
              avatarProviderStatus={avatarProviderStatus}
              onEnableEverything={aiProducer.enableAllCapabilities}
              coHost={{
                config: aiModeratorConfig,
                usage: aiModeratorUsage,
                available: aiModeratorAvailable,
                saving: aiModeratorSaving,
                onChange: setAiModeratorConfig,
                onSave: () => {
                  void saveAIModeratorSettings();
                },
              }}
              producer={{
                suggestions: aiProducer.suggestions,
                approvals: aiProducer.approvals,
                settings: aiProducer.settings,
                provider: aiProducer.provider,
                onApprove: aiProducer.approve,
                onReject: aiProducer.reject,
                onApproveQueued: aiProducer.approveQueued,
                onRejectQueued: aiProducer.rejectQueued,
                onUpdateCapability: aiProducer.updateCapability,
                onSetProviderId: aiProducer.setProviderId,
              }}
              anchor={{
                personas: [...avatarPersonas],
                activeAvatars,
                providerStatus: avatarProviderStatus,
                providerName: avatarProviderName,
                layout: avatarLayout,
                onLayoutChange: setAvatarLayout,
                onSelectAvatar: handleSelectAvatar,
                onRemoveAvatar: handleRemoveAvatar,
                onCueAvatar: handleCueAvatar,
                onAudioChange: handleAvatarAudioChange,
                scriptText: avatarScriptText,
                onScriptChange: setAvatarScriptText,
                onSendScript: handleSendAvatarScript,
                interviewMode: avatarInterviewMode,
                onInterviewToggle: setAvatarInterviewMode,
                interviewGuestName,
              }}
=======
  const { activeAudioId, activeBackgroundId, activeBackgroundUrl, activeCitationId, activeFormat, activeImageUrl, activeScene, activeScream, activeVideoId, activeVideoUrl, aiModeratorAvailable, aiModeratorConfig, aiModeratorSaving, aiModeratorUsage, appState, assets, attachSoundboardStream, audienceMonitorEnabled, branding, cameraStream, canvasRef, caption, captionGraphics, captionsOn, captionsSupported, chromaKey, clipBufferRef, detachSoundboardChannel, director, duckingEnabled, engineGraphics, evidenceMarkers, journalismWorkspace, streamTranscript, navigate, aiProducer, avatarPersonas, avatarLoading, avatarError, activeAvatars, avatarLayout, setAvatarLayout, avatarScriptText, setAvatarScriptText, avatarInterviewMode, setAvatarInterviewMode, handleSelectAvatar, handleRemoveAvatar, handleCueAvatar, handleAvatarAudioChange, handleSendAvatarScript, interviewGuestName, flipCamera, graphicsState, guestConnections, guestLevels, guestMuted, guestRoomId, guestVolumes, handleActivateCitation, handleBroadcast, handleDirectorCommand, handleScreamApprove, handleScreamModeChange, handleScreamMuteToggle, handleScreamReject, isMicMuted, isMirrored, isMobile, layout, levels, localRecording, micVolume, multiviewEnabled, musicMuted, musicSolo, musicVolume, openGuestInvite, previewCanvasRef, previewSourceId, programScene, programSourceId, replayBufferSeconds, resourceGuard, rtmpSenderRef, rundown, saveAIModeratorSettings, saveClip, saveReplayClip, sceneLibrary, sceneVideoLevel, screamQueue, screenMuted, screenSolo, screenStream, screenVolume, sessionToken, setActiveBackgroundId, setActiveBackgroundUrl, setActiveFormat, setActiveVideoId, setActiveVideoUrl, setAiModeratorConfig, setCaptionGraphics, setChromaKey, setDuckingEnabled, setEngineGraphics, setGraphicsState, setGuestChannelMuted, setGuestChannelVolume, setGuestMuted, setGuestVolumes, setIsMicMuted, setLayout, setMicVolume, setMobileTip, setMultiviewEnabled, setMusicMuted, setMusicSolo, setMusicVolume, setPreviewSourceId, setReplayBufferSeconds, setScreenMuted, setScreenSolo, setScreenVolume, setShowMobileDrawer, setShowScreamDemo, setVideoMuted, setVideoSolo, setVideoVolume, showMobileDrawer, stage, toggleAudienceMonitor, toggleCamera, toggleCaptions, toggleScreen, userProfile, videoMuted, videoSolo, videoVolume } = props;
  return (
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
          <details className="group border-t border-gray-800 pt-3">
            <summary className="cursor-pointer py-2 text-sm font-medium text-gray-300">Production tools</summary>
            <div className="space-y-4">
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
>>>>>>> Stashed changes
            />

            {/* Stage: what is on screen */}
            <CollapsibleSection
              id="section-stage"
              title="Stage"
              hint="What viewers see right now"
              icon={<Layers size={13} />}
              defaultOpen
            >
<<<<<<< Updated upstream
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
              <GraphicsOverlay
                state={graphicsState}
                onChange={setGraphicsState}
                engineState={engineGraphics}
                onEngineChange={setEngineGraphics}
              />
            </CollapsibleSection>

            {/* Newsroom: evidence, law, journalism, rundown */}
            <CollapsibleSection
              id="section-newsroom"
              title="Newsroom"
              hint="Evidence, legal and rundown tools"
              icon={<Bookmark size={13} />}
              advancedOnly
            >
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
              <LegalOverlays
                onActivateCitation={handleActivateCitation}
                activeCitationId={activeCitationId}
              />
              <JournalismWorkspace
                workspace={journalismWorkspace}
                liveMarkers={evidenceMarkers.markers}
                liveTranscript={streamTranscript.chunks}
                streamDuration={appState.streamDuration}
                isStreaming={appState.isStreaming}
              />
              <button
                onClick={() => navigate('/journalism')}
                className="w-full py-2 rounded-lg bg-gray-800 border border-gray-700 text-xs font-semibold text-gray-300 hover:bg-gray-700"
              >
                Open full journalism workspace →
              </button>
              <RundownPanel rundown={rundown} scenes={sceneLibrary.scenes} />
            </CollapsibleSection>

            {/* Audience & air: chat screamers, scheduling */}
            <CollapsibleSection
              id="section-audience"
              title="Audience & air"
              hint="Where the show goes"
              icon={<Users size={13} />}
            >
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
              <StreamScheduler onGoLive={handleBroadcast} />
            </CollapsibleSection>
=======
              Open full journalism workspace →
            </button>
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
          {/* AI broadcast producer (item 22): suggestions + manual approval queue */}
          <div className="border-t border-gray-700 pt-3">
            <AIProducerPanel
              suggestions={aiProducer.suggestions}
              approvals={aiProducer.approvals}
              settings={aiProducer.settings}
              provider={aiProducer.provider}
              onApprove={aiProducer.approve}
              onReject={aiProducer.reject}
              onApproveQueued={aiProducer.approveQueued}
              onRejectQueued={aiProducer.rejectQueued}
              onUpdateCapability={aiProducer.updateCapability}
              onSetProviderId={aiProducer.setProviderId}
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
>>>>>>> Stashed changes
          </div>
            </div>
          </details>
        </div>
      )}

      <div className="flex-1 flex flex-col p-4 gap-4 overflow-y-auto">
        {/* Resource health bar — shows device status on all devices */}
        <ResourceHealthBar snapshot={resourceGuard} compact={isMobile || !isAdvanced} />

        <GetOnAirStrip
          hasSource={Boolean(cameraStream || screenStream || activeImageUrl || activeVideoUrl)}
          hasDestination={destinations.length > 0}
          isLive={appState.isStreaming}
          onGoLive={() => {
            void handleBroadcast();
          }}
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-white">{appState.isStreaming ? 'On air' : 'Stream preview'}</h2>
          <span className="text-xs text-gray-400">{programScene?.name ?? 'Manual layout'}</span>
        </div>
        <details className="rounded-lg border border-gray-800 bg-dark-900">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-gray-100">
            AI anchors {activeAvatars.some((avatar) => avatar.connected) && <span className="ml-2 text-xs text-sky-300">Connected</span>}
          </summary>
          <AvatarStudioPanel
            personas={[...avatarPersonas]}
            activeAvatars={activeAvatars}
            providerStatus={avatarPersonas.length ? 'configured' : 'not-configured'}
            providerName="Anam"
            loading={avatarLoading}
            error={avatarError}
            programAvatarIds={programScene?.sources.flatMap((source) =>
              source.type === 'avatar' && source.isVisible && source.deviceId
                ? [source.deviceId.slice('avatar:'.length)] : [],
            ) ?? []}
            layout={avatarLayout}
            onLayoutChange={setAvatarLayout}
            onSelectAvatar={handleSelectAvatar}
            onRemoveAvatar={handleRemoveAvatar}
            onCueAvatar={handleCueAvatar}
            onAudioChange={handleAvatarAudioChange}
            scriptText={avatarScriptText}
            onScriptChange={setAvatarScriptText}
            onSendScript={handleSendAvatarScript}
            interviewMode={avatarInterviewMode}
            onInterviewToggle={setAvatarInterviewMode}
            interviewGuestName={interviewGuestName}
          />
        </details>
        {stage}

        {/* Professional production tools. Open for experts, and a one-line
            disclosure for everyone else: this is the densest surface in the
            studio, but captions, recording and the replay buffer live here and
            must stay findable rather than being walled off. */}
        <CollapsibleSection
          title="Pro tools"
          hint="Captions, recording, chroma key, replay buffer, soundboard"
          icon={<Zap size={13} />}
          defaultOpen={isAdvanced}
        >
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
        </CollapsibleSection>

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

                {/* AI staff — same consolidated panel as the desktop
                    sidebar, so mobile gets the producer and anchor too. */}
                <AITalentPanel
                  activeRole={talentRole}
                  onRoleChange={setTalentRole}
                  brainName={aiProducer.provider.available ? 'OpenRouter' : 'No brain'}
                  brainReady={aiProducer.providerAvailable}
                  avatarProviderName={avatarProviderName}
                  avatarProviderStatus={avatarProviderStatus}
                  onEnableEverything={aiProducer.enableAllCapabilities}
                  coHost={{
                    config: aiModeratorConfig,
                    usage: aiModeratorUsage,
                    available: aiModeratorAvailable,
                    saving: aiModeratorSaving,
                    onChange: setAiModeratorConfig,
                    onSave: () => {
                      void saveAIModeratorSettings();
                    },
                  }}
                  producer={{
                    suggestions: aiProducer.suggestions,
                    approvals: aiProducer.approvals,
                    settings: aiProducer.settings,
                    provider: aiProducer.provider,
                    onApprove: aiProducer.approve,
                    onReject: aiProducer.reject,
                    onApproveQueued: aiProducer.approveQueued,
                    onRejectQueued: aiProducer.rejectQueued,
                    onUpdateCapability: aiProducer.updateCapability,
                    onSetProviderId: aiProducer.setProviderId,
                  }}
                  anchor={{
                    personas: [...avatarPersonas],
                    activeAvatars,
                    providerStatus: avatarProviderStatus,
                    providerName: avatarProviderName,
                    layout: avatarLayout,
                    onLayoutChange: setAvatarLayout,
                    onSelectAvatar: handleSelectAvatar,
                    onRemoveAvatar: handleRemoveAvatar,
                    onCueAvatar: handleCueAvatar,
                    onAudioChange: handleAvatarAudioChange,
                    scriptText: avatarScriptText,
                    onScriptChange: setAvatarScriptText,
                    onSendScript: handleSendAvatarScript,
                    interviewMode: avatarInterviewMode,
                    onInterviewToggle: setAvatarInterviewMode,
                    interviewGuestName,
                  }}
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

      {/* Cmd/Ctrl+K: every panel and the actions an expert reaches for,
          without putting them back on screen. */}
      <CommandPalette
        actions={[
          {
            id: 'air-toggle',
            label: appState.isStreaming ? 'End broadcast' : 'Go live',
            group: 'Air',
            keywords: 'start stop stream broadcast on air',
            run: () => {
              void handleBroadcast();
            },
          },
          {
            id: 'mic',
            label: isMicMuted ? 'Unmute microphone' : 'Mute microphone',
            group: 'Audio',
            keywords: 'mute mic microphone',
            run: () => setIsMicMuted((muted) => !muted),
          },
          {
            id: 'captions',
            label: captionsOn ? 'Turn captions off' : 'Turn captions on',
            group: 'Stage',
            keywords: 'captions subtitles accessibility',
            run: () => {
              toggleCaptions();
            },
          },
          {
            id: 'ai-enable-all',
            label: 'Enable every AI staff capability',
            group: 'AI staff',
            keywords: 'cohost co-host producer anchor auto',
            run: () => aiProducer.enableAllCapabilities(),
          },
          {
            id: 'director',
            label: director.enabled ? 'Leave Director mode' : 'Enter Director mode',
            group: 'Stage',
            keywords: 'director fullscreen',
            run: () => director.setEnabled(!director.enabled),
          },
          {
            id: 'newsroom',
            label: 'Open Newsroom (switches to Advanced)',
            group: 'Panels',
            keywords: 'evidence markers legal journalism rundown script',
            run: () => {
              setMode('advanced');
              requestOpenSection('section-newsroom');
            },
          },
          {
            id: 'mode',
            label: isAdvanced ? 'Switch to Simple mode' : 'Switch to Advanced mode',
            group: 'View',
            keywords: 'simple advanced beginner expert layout',
            run: toggleMode,
          },
        ] as PaletteAction[]}
      />
    </div>
  );
};
