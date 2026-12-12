import type { FC } from 'react';
import { Link } from 'react-router-dom';
import type { StudioShellProps } from './studioTypes';
import { Clapperboard, Disc, LayoutDashboard, LogOut, Palette, Play, Radio, Search, Settings, ShieldCheck, Square } from 'lucide-react';
import { OPEN_PALETTE_EVENT } from './CommandPalette';
import { useStudioMode } from './studioMode';

export const StudioHeader: FC<StudioShellProps> = (props) => {
  const { appState, branding, broadcastHealth, destinations, director, formatTime, handleBroadcast, handleRejoinBroadcast, isBroadcastStarting, isMobile, localRecording, logout, recordingQuality, resumeSessionId, setActiveTab, setRecordingQuality, setShowSettingsMenu, showSettingsMenu, streamQuality, toggleRecording, user, userProfile } = props;
  const { mode, setMode } = useStudioMode();
  return (
      <header className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2 px-3 py-2 bg-dark-900 sm:px-4 border-b border-gray-800 shrink-0">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 bg-brand-500 rounded-lg flex items-center justify-center font-black text-lg italic">
              S
            </div>
            {!isMobile && <h1 className="text-lg font-black tracking-tighter">CHATSCREAM</h1>}
          </div>
          {(appState.isStreaming || localRecording.isRecording) && (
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
                  className="hidden text-[10px] font-bold text-gray-300 uppercase tracking-tight sm:block"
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

        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          {/* How much of the studio is on screen. Beginners get the path to
              air; experts flip one switch (or hit Cmd+K) and nothing is lost. */}
          <div
            role="group"
            aria-label="Studio detail level"
            className="hidden items-center rounded-lg border border-gray-700 bg-dark-800 p-0.5 sm:flex"
          >
            {(['simple', 'advanced'] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setMode(option)}
                aria-pressed={mode === option}
                title={
                  option === 'simple'
                    ? 'Simple: the path to air, the AI staff and the stage'
                    : 'Advanced: every panel and production tool'
                }
                className={`rounded-md px-2 py-1 text-[11px] font-bold capitalize transition-colors ${
                  mode === option
                    ? 'bg-brand-500 text-white'
                    : 'text-gray-400 hover:text-gray-200'
                }`}
              >
                {option}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))}
            className="hidden items-center gap-1.5 rounded-lg border border-gray-700 bg-dark-800 px-2 py-1.5 text-[11px] font-semibold text-gray-400 hover:text-white sm:flex"
            title="Search every panel and action (Cmd/Ctrl+K)"
          >
            <Search size={13} />
            {!isMobile && <span className="hidden md:inline">Search</span>}
            {!isMobile && (
              <kbd className="hidden rounded border border-gray-700 px-1 text-[9px] text-gray-500 md:inline">
                ⌘K
              </kbd>
            )}
          </button>
          {/* Recording quality selector */}
          {!localRecording.isRecording && (
            <select
              value={recordingQuality}
              onChange={(e) => setRecordingQuality(e.target.value as typeof recordingQuality)}
              className="w-[58px] shrink-0 rounded-lg border border-gray-700 bg-dark-800 px-1 py-1 text-[11px] text-gray-300 focus:border-brand-500 focus:outline-none sm:w-auto sm:px-1.5 sm:text-xs"
              title="Recording quality"
            >
              <option value="auto">Auto</option>
              <option value="high">4K</option>
              <option value="medium">HD</option>
              <option value="low">SD</option>
            </select>
          )}
          {localRecording.isRecording && localRecording.currentQuality && (
            <span className="text-[10px] font-bold text-red-400 uppercase">
              {localRecording.currentQuality}
            </span>
          )}
          <button
            onClick={toggleRecording}
            className={`p-2 rounded-full border ${localRecording.isRecording ? 'bg-gray-800 border-red-500 text-red-500' : 'border-gray-600 text-gray-400'}`}
            title="Record (R)"
          >
            <Disc
              size={isMobile ? 18 : 20}
              className={localRecording.isRecording ? 'animate-pulse' : ''}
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
            className={`shrink-0 px-3 py-2 rounded-lg font-bold flex items-center gap-1.5 text-xs transition-all disabled:opacity-50 sm:px-4 sm:text-sm ${appState.isStreaming ? 'bg-red-600' : 'bg-brand-500 hover:bg-brand-600'}`}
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
              type="button"
              aria-label="Studio settings"
              aria-expanded={showSettingsMenu}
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
                <Link
                  to="/dashboard"
                  reloadDocument
                  target="_blank"
                  rel="noopener"
                  onClick={() => setShowSettingsMenu(false)}
                  className="w-full text-left px-3 py-2 text-sm text-gray-300 hover:bg-gray-700 hover:text-white flex items-center gap-2"
                >
                  <LayoutDashboard size={14} /> Dashboard
                </Link>
                {userProfile?.role === 'admin' && (
                  <Link
                    to="/admin"
                    reloadDocument
                    target="_blank"
                    rel="noopener"
                    onClick={() => setShowSettingsMenu(false)}
                    className="w-full text-left px-3 py-2 text-sm text-gray-300 hover:bg-gray-700 hover:text-white flex items-center gap-2"
                  >
                    <ShieldCheck size={14} /> Admin Portal
                  </Link>
                )}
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
  );
};
