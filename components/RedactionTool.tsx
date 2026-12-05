/**
 * RedactionTool — controlled redaction for a preserved recording.
 *
 * Visual redaction regions are fractional rectangles over the frame
 * (x/y/w/h in 0..1), optionally time-boxed to a segment. Metadata
 * redaction strips identifying container metadata on export. The export
 * is a NEW file — the preserved original is never touched — and every
 * redaction writes an audit entry naming who redacted what and when
 * (server-side, item 18 audit log).
 */

import { useState } from 'react';
import { EyeOff, Plus, Trash2, ShieldCheck, AlertTriangle } from 'lucide-react';
import type { RedactionRecord, RedactionRegion } from '../services/journalism';

interface RedactionToolProps {
  recordingId: string;
  archived: boolean;
  onRedact: (
    recordingId: string,
    regions: RedactionRegion[],
    stripMetadata: boolean,
  ) => Promise<RedactionRecord | null>;
}

const emptyRegion = (): RedactionRegion => ({ x: 0.05, y: 0.05, w: 0.3, h: 0.2, label: '' });

const RedactionTool = ({ recordingId, archived, onRedact }: RedactionToolProps) => {
  const [regions, setRegions] = useState<RedactionRegion[]>([]);
  const [stripMetadata, setStripMetadata] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RedactionRecord | null>(null);
  const [error, setError] = useState<string | null>(null);

  const updateRegion = (index: number, patch: Partial<RedactionRegion>) => {
    setRegions((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const runRedaction = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const record = await onRedact(recordingId, regions, stripMetadata);
      if (record) setResult(record);
      else setError('Redacted export failed. Check the workspace error and try again.');
    } finally {
      setBusy(false);
    }
  };

  if (!archived) {
    return (
      <div className="flex items-start gap-2 rounded-lg bg-dark-900 border border-gray-800 p-3">
        <AlertTriangle size={14} className="text-amber-400 mt-0.5 shrink-0" />
        <p className="text-[11px] text-gray-400">
          Preserve this recording as an unedited archive first. Redaction always exports a new
          file from the preserved original — the original is never modified.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <EyeOff size={16} className="text-red-400" />
        <h4 className="text-sm font-bold text-gray-200">Controlled Redaction</h4>
      </div>

      <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
        <input
          type="checkbox"
          checked={stripMetadata}
          onChange={(e) => setStripMetadata(e.target.checked)}
          className="accent-red-500"
        />
        Strip identifying metadata on export (title, location, tags, author)
      </label>

      <div className="space-y-2">
        {regions.map((region, index) => (
          <div key={index} className="rounded-lg bg-dark-900 border border-gray-800 p-2.5 space-y-2">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-gray-300">Region {index + 1}</span>
              <input
                type="text"
                placeholder="Label (e.g. bystander face)"
                value={region.label || ''}
                onChange={(e) => updateRegion(index, { label: e.target.value })}
                className="flex-1 bg-dark-950 border border-gray-700 rounded px-2 py-1 text-[11px] text-white placeholder-gray-500"
              />
              <button
                onClick={() => setRegions((prev) => prev.filter((_, i) => i !== index))}
                className="text-gray-500 hover:text-red-400"
                title="Remove region"
              >
                <Trash2 size={13} />
              </button>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {(['x', 'y', 'w', 'h'] as const).map((key) => (
                <label key={key} className="text-[10px] text-gray-500">
                  {key.toUpperCase()}
                  <input
                    type="number"
                    min={0}
                    max={1}
                    step={0.01}
                    value={region[key]}
                    onChange={(e) => updateRegion(index, { [key]: Number(e.target.value) })}
                    className="w-full mt-0.5 bg-dark-950 border border-gray-700 rounded px-1.5 py-1 text-[11px] text-white"
                  />
                </label>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="text-[10px] text-gray-500">
                From (seconds, optional)
                <input
                  type="number"
                  min={0}
                  value={region.startSeconds ?? ''}
                  onChange={(e) =>
                    updateRegion(index, {
                      startSeconds: e.target.value === '' ? undefined : Number(e.target.value),
                    })
                  }
                  className="w-full mt-0.5 bg-dark-950 border border-gray-700 rounded px-1.5 py-1 text-[11px] text-white"
                />
              </label>
              <label className="text-[10px] text-gray-500">
                To (seconds, optional)
                <input
                  type="number"
                  min={0}
                  value={region.endSeconds ?? ''}
                  onChange={(e) =>
                    updateRegion(index, {
                      endSeconds: e.target.value === '' ? undefined : Number(e.target.value),
                    })
                  }
                  className="w-full mt-0.5 bg-dark-950 border border-gray-700 rounded px-1.5 py-1 text-[11px] text-white"
                />
              </label>
            </div>
          </div>
        ))}
      </div>

      <div className="flex gap-2">
        <button
          onClick={() => setRegions((prev) => (prev.length >= 20 ? prev : [...prev, emptyRegion()]))}
          disabled={regions.length >= 20}
          className="flex-1 py-2 rounded-lg bg-gray-800 border border-gray-700 text-xs font-semibold text-gray-200 hover:bg-gray-700 disabled:opacity-40"
        >
          <span className="inline-flex items-center gap-1 justify-center">
            <Plus size={13} /> Add region ({regions.length}/20)
          </span>
        </button>
        <button
          onClick={() => void runRedaction()}
          disabled={busy}
          className="flex-1 py-2 rounded-lg bg-red-600 text-white text-xs font-bold hover:bg-red-500 disabled:opacity-40"
        >
          {busy ? 'Exporting…' : 'Export redacted copy'}
        </button>
      </div>

      {error && <p className="text-[11px] text-red-400">{error}</p>}

      {result && (
        <div className="rounded-lg bg-green-500/10 border border-green-500/40 p-3 space-y-1">
          <p className="text-xs font-semibold text-green-300 inline-flex items-center gap-1.5">
            <ShieldCheck size={13} /> Redacted export created
          </p>
          <p className="text-[11px] text-gray-400">
            {result.regions.length} region{result.regions.length === 1 ? '' : 's'} redacted
            {result.stripMetadata ? ' + metadata stripped' : ''} · source SHA-256{' '}
            <span className="font-mono">{result.sourceHash.slice(0, 16)}…</span>
          </p>
          <p className="text-[11px] text-gray-500">
            Audited as journalism.redaction at {new Date(result.createdAt).toLocaleTimeString()}.
            The preserved original was not modified.
          </p>
        </div>
      )}
    </div>
  );
};

export default RedactionTool;
