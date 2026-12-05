/**
 * OBSIntegrationPanel — authenticated OBS WebSocket control
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools).
 *
 * Connects to OBS Studio over the obs-websocket v5 protocol
 * (services/obsWebSocket.ts): direct to ws://127.0.0.1:4455 when the
 * studio runs on the same machine as OBS, or through the ChatScream
 * local bridge (/ws/obs-bridge) when it does not. The OBS password is
 * never stored — it lives in the input until disconnect.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Monitor, Plug, PlugZap, Circle, Square } from 'lucide-react';
import {
  DEFAULT_OBS_WS_URL,
  OBSWebSocketClient,
  obsBridgeUrl,
  type ObsScene,
  type ObsStreamStatus,
} from '../services/obsWebSocket';
import { buildWsUrl } from '../services/apiClient';

interface OBSIntegrationPanelProps {
  /** Pre-fill the direct URL (default ws://127.0.0.1:4455). */
  defaultUrl?: string;
}

const OBSIntegrationPanel: React.FC<OBSIntegrationPanelProps> = ({
  defaultUrl = DEFAULT_OBS_WS_URL,
}) => {
  const [mode, setMode] = useState<'direct' | 'bridge'>('direct');
  const [url, setUrl] = useState(defaultUrl);
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState<'disconnected' | 'connecting' | 'connected' | 'error'>('disconnected');
  const [version, setVersion] = useState('');
  const [scenes, setScenes] = useState<ObsScene[]>([]);
  const [currentScene, setCurrentScene] = useState('');
  const [stream, setStream] = useState<ObsStreamStatus | null>(null);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const clientRef = useRef<OBSWebSocketClient | null>(null);

  useEffect(() => {
    const client = new OBSWebSocketClient();
    clientRef.current = client;
    const offStatus = client.onStatusChange((next) => setStatus(next));
    const offEvent = client.onEvent((event) => {
      if (event.eventType === 'CurrentProgramSceneChanged') {
        const name = (event.eventData?.sceneName as string | undefined) ?? '';
        if (name) setCurrentScene(name);
      }
      if (event.eventType === 'StreamStateChanged') {
        setStream((prev) =>
          prev ? { ...prev, outputActive: Boolean(event.eventData?.outputActive) } : prev,
        );
      }
      if (event.eventType === 'RecordStateChanged') {
        setRecording(Boolean(event.eventData?.outputActive));
      }
    });
    return () => {
      offStatus();
      offEvent();
      client.disconnect();
      clientRef.current = null;
    };
  }, []);

  const targetUrl = mode === 'bridge' ? obsBridgeUrl(buildWsUrl('')) : url;

  const refresh = async () => {
    const client = clientRef.current;
    if (!client) return;
    try {
      const list = await client.getSceneList();
      setScenes(list.scenes);
      setCurrentScene(list.currentProgramSceneName);
      setStream(await client.getStreamStatus());
      setRecording((await client.getRecordStatus()).outputActive);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'OBS refresh failed.');
    }
  };

  const connect = async () => {
    const client = clientRef.current;
    if (!client) return;
    setBusy(true);
    setError(null);
    try {
      const info = await client.connect(targetUrl, password || undefined);
      setVersion(`${info.obsVersion} (ws ${info.obsWebSocketVersion})`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not connect to OBS.');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = () => {
    clientRef.current?.disconnect();
    setScenes([]);
    setCurrentScene('');
    setStream(null);
    setRecording(false);
    setVersion('');
    setPassword('');
  };

  const switchScene = async (sceneName: string) => {
    try {
      await clientRef.current?.setCurrentProgramScene(sceneName);
      setCurrentScene(sceneName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scene switch failed.');
    }
  };

  const toggleStream = async () => {
    try {
      if (stream?.outputActive) await clientRef.current?.stopStream();
      else await clientRef.current?.startStream();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stream toggle failed.');
    }
  };

  const toggleRecord = async () => {
    try {
      if (recording) await clientRef.current?.stopRecord();
      else await clientRef.current?.startRecord();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Record toggle failed.');
    }
  };

  return (
    <div className="bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Monitor size={16} className="text-brand-400" />
          <h3 className="text-sm font-bold text-white">OBS Integration</h3>
        </div>
        <span
          className={`text-xs font-bold px-2 py-1 rounded-full ${
            status === 'connected'
              ? 'bg-green-500/20 text-green-400'
              : status === 'connecting'
                ? 'bg-yellow-500/20 text-yellow-400'
                : status === 'error'
                  ? 'bg-red-500/20 text-red-400'
                  : 'bg-gray-800 text-gray-400'
          }`}
        >
          {status === 'connected' ? `Connected · ${version}` : status}
        </span>
      </div>

      <p className="text-xs text-gray-500">
        Authenticated OBS WebSocket (v5). Direct connects this browser to OBS on this
        machine; the local bridge relays through the ChatScream server when OBS runs
        on the server host instead.
      </p>

      {error && <p className="text-xs text-red-400">{error}</p>}

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="flex gap-1">
          <button
            onClick={() => setMode('direct')}
            disabled={status === 'connected'}
            className={`px-2 py-1 rounded ${mode === 'direct' ? 'bg-brand-500 text-white' : 'bg-gray-800 text-gray-400'}`}
          >
            Direct
          </button>
          <button
            onClick={() => setMode('bridge')}
            disabled={status === 'connected'}
            className={`px-2 py-1 rounded ${mode === 'bridge' ? 'bg-brand-500 text-white' : 'bg-gray-800 text-gray-400'}`}
          >
            Local bridge
          </button>
        </div>
        {mode === 'direct' ? (
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            disabled={status === 'connected'}
            placeholder="ws://127.0.0.1:4455"
            className="flex-1 min-w-40 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-white font-mono"
          />
        ) : (
          <span className="flex-1 min-w-40 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-gray-300 font-mono truncate">
            {targetUrl}
          </span>
        )}
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={status === 'connected'}
          placeholder="OBS password (if set)"
          autoComplete="off"
          className="w-44 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-white"
        />
        {status === 'connected' ? (
          <button
            onClick={disconnect}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-white font-bold"
          >
            <Plug size={13} /> Disconnect
          </button>
        ) : (
          <button
            onClick={() => void connect()}
            disabled={busy}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-500 hover:bg-brand-400 disabled:bg-gray-700 text-white font-bold"
          >
            <PlugZap size={13} /> {busy ? 'Connecting…' : 'Connect'}
          </button>
        )}
      </div>

      {status === 'connected' && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => void toggleStream()}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-bold ${
                stream?.outputActive ? 'bg-red-600 hover:bg-red-500 text-white' : 'bg-green-600 hover:bg-green-500 text-white'
              }`}
            >
              {stream?.outputActive ? <Square size={13} /> : <Circle size={13} />}
              {stream?.outputActive ? `Stop stream (${stream.outputTimecode})` : 'Start stream'}
            </button>
            <button
              onClick={() => void toggleRecord()}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-bold ${
                recording ? 'bg-red-600 hover:bg-red-500 text-white' : 'bg-gray-700 hover:bg-gray-600 text-white'
              }`}
            >
              {recording ? 'Stop recording' : 'Start recording'}
            </button>
            <button
              onClick={() => void refresh()}
              className="px-3 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-bold"
            >
              Refresh
            </button>
          </div>

          {scenes.length > 0 && (
            <div>
              <div className="text-xs font-bold text-gray-400 mb-1 uppercase tracking-wider">Scenes</div>
              <div className="flex flex-wrap gap-1">
                {scenes.map((scene) => (
                  <button
                    key={scene.sceneName}
                    onClick={() => void switchScene(scene.sceneName)}
                    className={`px-2 py-1 rounded text-xs font-bold ${
                      scene.sceneName === currentScene
                        ? 'bg-red-600 text-white'
                        : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                    }`}
                  >
                    {scene.sceneName}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default OBSIntegrationPanel;
