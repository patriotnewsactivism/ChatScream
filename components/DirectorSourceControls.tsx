import React, { useState } from 'react';
import type { NormalizedRect } from '../types';
import {
  DIRECTOR_COLOR_KEYS, NEUTRAL_SOURCE_COLOR, validDirectorColor, validDirectorFrame, type SourceColor,
} from '../services/directorVisual';
import type { DirectorCommand } from '../services/remoteDirector';

export type DirectorVisualSource = {
  id: string;
  name: string;
  kind: string;
  landscape: NormalizedRect;
  portrait: NormalizedRect | null;
  color: SourceColor;
};

const rectKeys = ['x', 'y', 'width', 'height'] as const;
const rectLabels = { x: 'Left', y: 'Top', width: 'Width', height: 'Height' };
const colorLabels = { brightness: 'Brightness', contrast: 'Contrast', saturation: 'Saturation' };
const full = { x: 0, y: 0, width: 1, height: 1 };

export function DirectorSourceControls({ sceneId, sources, canRun, send, button }: {
  sceneId: string | null | undefined;
  sources: DirectorVisualSource[];
  canRun: boolean;
  send: (command: DirectorCommand, label: string) => void;
  button: string;
}) {
  const [sourceId, setSourceId] = useState('');
  const [format, setFormat] = useState<'landscape' | 'portrait'>('landscape');
  const [error, setError] = useState('');
  const source = sources.find((item) => item.id === sourceId) ?? sources[0];
  if (!source || !sceneId) return <p className="text-sm text-gray-400">No editable picture sources on Program. Take a scene or add an avatar in the Studio first.</p>;
  const rect = source[format] ?? full;
  const color = source.color ?? NEUTRAL_SOURCE_COLOR;
  const sourceTarget = { sceneId, sourceId: source.id };
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-sm">
          Program source
          <select value={source.id} onChange={(event) => { setError(''); setSourceId(event.target.value); }}
            className="min-h-11 rounded bg-gray-800 px-2">
            {sources.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.kind}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Frame format
          <select value={format} onChange={(event) => { setError(''); setFormat(event.target.value as typeof format); }}
            className="min-h-11 rounded bg-gray-800 px-2">
            <option value="landscape">Landscape 16:9</option>
            <option value="portrait">Portrait 9:16</option>
          </select>
        </label>
      </div>
      <form key={`${sceneId}:${source.id}:${format}:${Object.values(rect).join(',')}`} className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const next = Object.fromEntries(rectKeys.map((key) => [key, Number(data.get(key)) / 100]));
          if (!validDirectorFrame(next)) {
            setError('Fit the frame inside the canvas: Left + Width and Top + Height must each be 100% or less.');
            return;
          }
          setError('');
          send({ type: 'source-frame', ...sourceTarget, format, rect: next }, `apply ${format} frame`);
        }}>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {rectKeys.map((key) => (
            <label key={key} className="flex flex-col gap-1 text-sm">
              {rectLabels[key]} %
              <input name={key} type="number" required min={key === 'width' || key === 'height' ? 5 : 0} max={100} step="0.1"
                defaultValue={Math.round(rect[key] * 1000) / 10} disabled={!canRun}
                className="min-h-11 min-w-0 rounded bg-gray-800 px-2" />
            </label>
          ))}
        </div>
        <button type="submit" className={button} disabled={!canRun}>Apply frame to Program</button>
        {format === 'portrait' && !source.portrait && <p className="text-xs text-gray-400">Portrait uses automatic placement until you apply an explicit frame.</p>}
      </form>
      <form key={`${sceneId}:${source.id}:${Object.values(color).join(',')}`} className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const next = Object.fromEntries(DIRECTOR_COLOR_KEYS.map((key) => [key, Number(data.get(key)) / 100]));
          if (!validDirectorColor(next)) {
            setError('Color values are outside the supported range.');
            return;
          }
          setError('');
          send({ type: 'source-color', ...sourceTarget, color: next }, 'apply source color');
        }}>
        <div className="grid grid-cols-3 gap-2">
          {DIRECTOR_COLOR_KEYS.map((key) => (
            <label key={key} className="flex flex-col gap-1 text-xs sm:text-sm">
              {colorLabels[key]} %
              <input name={key} type="number" required min={key === 'saturation' ? 0 : 50} max={key === 'saturation' ? 200 : 150}
                defaultValue={Math.round(color[key] * 100)} disabled={!canRun} className="min-h-11 min-w-0 rounded bg-gray-800 px-2" />
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={button} disabled={!canRun}>Apply color to Program</button>
          <button type="button" className={button} disabled={!canRun} onClick={() =>
            send({ type: 'source-reset', ...sourceTarget }, 'reset frame and color')}>Restore Studio frame and color</button>
        </div>
      </form>
      {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}
      <p className="text-xs text-gray-400">Changes affect the live composition, not saved scenes. They do not resize the host computer’s windows.</p>
    </div>
  );
}
