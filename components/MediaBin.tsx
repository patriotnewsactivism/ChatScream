import React from 'react';
import { MediaAsset, MediaType } from '../types';
import MediaLibrary from './MediaLibrary';

interface MediaBinProps {
  assets: MediaAsset[];
  activeAssets: {
    image: string | null;
    video: string | null;
    audio: string | null;
  };
  onUpload: (file: File, type: MediaType) => void;
  onDelete: (id: string) => void;
  onToggleAsset: (id: string, type: MediaType) => void;
  onTabChange?: (tab: MediaType) => void;
}

/**
 * MediaBin — historic name, kept so App.tsx (and its tests) keep working.
 *
 * Phase 3, item 10 replaced the temp-URL bin with the permanent media
 * library; the implementation lives in `./MediaLibrary`. This wrapper
 * preserves the props contract: uploads flow through `onUpload`,
 * on-air toggling through `onToggleAsset`, deletes through `onDelete`.
 */
const MediaBin: React.FC<MediaBinProps> = (props) => <MediaLibrary {...props} />;

export default MediaBin;
