import type { FC } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import type { StudioTabsProps } from './studioTypes';
import BrandingPanel from '../BrandingPanel';
import CloudBroadcastPanel from '../CloudBroadcastPanel';
import DestinationManager from '../DestinationManager';
import GraphicsOverlay from '../GraphicsOverlay';
import MediaBin from '../MediaBin';
import MediaPreview from '../MediaPreview';
import MusicPlayer from '../MusicPlayer';
import { Music, Palette, Radio, Trophy, Video, X, Clapperboard } from 'lucide-react';
import LiveReviewDeskPanel, { canOpenPrivateReviewDesk } from './LiveReviewDeskPanel';

export const StudioTabs: FC<StudioTabsProps> = (props) => {
  const { refreshProfile } = useAuth();
  const { activeAudioId, activeImageId, activeTab, activeVideoId, appState, assets, branding, destinations, engineGraphics, graphicsState, handleMediaDelete, handleMediaUpload, handleToggleMedia, isMobile, mediaError, mediaTab, musicVolume, setActiveTab, setBranding, setDestinations, setEngineGraphics, setGraphicsState, setMediaError, setMediaTab, setMusicElement, setMusicVolume, setVideoVolume, studioContent, user, userProfile, videoVolume } = props;
  const canReview = canOpenPrivateReviewDesk(user?.email, userProfile?.role);
  return (
    <>
          <div className={`flex flex-1 overflow-hidden ${isMobile ? 'flex-col' : ''}`}>
        {/* Desktop: left sidebar nav */}
        {!isMobile && (
          <nav aria-label="Studio sections" className="w-16 bg-dark-900 border-r border-gray-800 flex flex-col items-center py-6 gap-6">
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
            {canReview && <button type="button"
              onClick={() => setActiveTab('live-review-desk')}
              className={`p-3 rounded-xl ${activeTab === 'live-review-desk' ? 'bg-brand-500' : 'text-gray-500'}`}
              title="Private Live Review Desk"
              aria-label="Private Live Review Desk"
            ><Clapperboard size={20} /></button>}
          </nav>
        )}

        {/* Tab content */}
        <main aria-label="Studio workspace" className="flex-1 flex flex-col bg-dark-950 overflow-hidden">
          <div className={activeTab === 'studio' ? 'flex min-h-0 flex-1' : 'hidden'}>{studioContent}</div>

          {activeTab === 'live-review-desk' && canReview && <LiveReviewDeskPanel />}
          {activeTab === 'media' && (
            <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
              {/* Library errors sit above both panes so they are never buried
                  under the list on a phone. */}
              {mediaError && (
                <div
                  className="m-3 mb-0 shrink-0 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200"
                  role="alert"
                >
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 break-words">{mediaError}</p>
                    <button
                      type="button"
                      onClick={() => setMediaError(null)}
                      className="shrink-0 text-red-200 hover:text-white"
                      aria-label="Dismiss media error"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              )}
              <div
                className={`flex flex-1 min-h-0 overflow-hidden p-4 ${isMobile ? 'flex-col gap-3' : 'gap-4'}`}
              >
                <div
                  className={
                    isMobile
                      ? 'order-2 w-full flex-1 min-h-0'
                      : 'w-80 shrink-0'
                  }
                >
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
                <div
                  className={
                    isMobile ? 'order-1 h-48 w-full shrink-0' : 'flex-1 min-w-0'
                  }
                >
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
                onAddDestination={(d) => setDestinations((current) => [...current, d])}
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
                connectedPlatforms={userProfile?.connectedPlatforms}
                onPlatformConnected={() => void refreshProfile()}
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
        <nav aria-label="Studio" className="flex bg-dark-900 border-t border-gray-800 shrink-0">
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
          {canReview && <button type="button" onClick={() => setActiveTab('live-review-desk')}
            aria-label="Private Live Review Desk"
            className={`flex-1 flex flex-col items-center py-2 gap-1 text-[10px] font-medium ${activeTab === 'live-review-desk' ? 'text-brand-400' : 'text-gray-500'}`}>
            <Clapperboard size={20} />Review
          </button>}
        </nav>
      )}
    </>
  );
};
