/**
 * DualFormatPanel — separate landscape and portrait compositions
 * (ChatScream Assembly Bible Phase 3, item 14: dual-format broadcasting).
 *
 * Renders both feeds live from the same sources: the 16:9 landscape
 * program and the independent 9:16 vertical composition (camera
 * full-bleed, content as a 16:9 card, text at the bottom — see
 * services/dualFormat.ts). The format selector names which composition
 * the studio treats as the program feed.
 */
import React from 'react';
import { Smartphone, Monitor } from 'lucide-react';
import type { LayoutMode, Scene, BrandingSettings } from '../types';
import type { ScreamAlert } from '../services/chatScreamer';
import type { GraphicsState } from './GraphicsOverlay';
import type { ChromaKeySettings } from '../services/compositor/chromaKey';
import type { DualFormatId } from '../services/dualFormat';
import CanvasCompositor from './CanvasCompositor';
import type { GuestVideoInput } from './CanvasCompositor';

interface DualFormatPanelProps {
  layout: LayoutMode;
  scene: Scene | null;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  guestStreams?: GuestVideoInput[];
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
  chromaKey?: ChromaKeySettings | null;
  caption?: string | null;
  captionGraphics?: import('../services/captionGraphics').CaptionGraphicsSettings | null;
  activeFormat: DualFormatId;
  onFormatChange: (format: DualFormatId) => void;
}

const DualFormatPanel: React.FC<DualFormatPanelProps> = (props) => {
  const { activeFormat, onFormatChange } = props;
  const shared = {
    layout: props.layout,
    cameraStream: props.cameraStream,
    screenStream: props.screenStream,
    guestStreams: props.guestStreams,
    activeMediaUrl: props.activeMediaUrl,
    activeVideoUrl: props.activeVideoUrl,
    backgroundUrl: props.backgroundUrl,
    videoVolume: props.videoVolume,
    branding: props.branding,
    showWatermark: props.showWatermark,
    activeScene: props.scene,
    activeScream: props.activeScream,
    nowPlaying: props.nowPlaying,
    graphics: props.graphics,
    mirrorCamera: props.mirrorCamera,
    chromaKey: props.chromaKey,
    caption: props.caption,
    captionGraphics: props.captionGraphics,
  };
  return (
    <div className="bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-white">Dual-Format Broadcast</h3>
        <div className="flex gap-1">
          <button
            onClick={() => onFormatChange('landscape')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold ${
              activeFormat === 'landscape' ? 'bg-brand-500 text-white' : 'bg-gray-800 text-gray-400'
            }`}
          >
            <Monitor size={13} /> Landscape 16:9
          </button>
          <button
            onClick={() => onFormatChange('portrait')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold ${
              activeFormat === 'portrait' ? 'bg-brand-500 text-white' : 'bg-gray-800 text-gray-400'
            }`}
          >
            <Smartphone size={13} /> Vertical 9:16
          </button>
        </div>
      </div>
      <p className="text-xs text-gray-500">
        Both compositions render live from the same sources. The selected format is the
        program feed; the other keeps rendering as a confidence monitor.
      </p>
      <div className="flex items-start gap-4">
        <div className="flex-1 min-w-0">
          <div className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">
            Landscape — 16:9
          </div>
          <CanvasCompositor {...shared} resolution="720p" />
        </div>
        <div className="w-40 shrink-0">
          <div className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">
            Vertical — 9:16
          </div>
          <div style={{ aspectRatio: '9/16' }} className="overflow-hidden rounded-lg">
            <CanvasCompositor {...shared} resolution="portrait1080" portrait />
          </div>
        </div>
      </div>
    </div>
  );
};

export default DualFormatPanel;
