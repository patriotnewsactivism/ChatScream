import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MediaAsset, MediaType } from '../types';
import {
  Trash2, Upload, Play, Pause, Image as ImageIcon, Film, Music, Eye, EyeOff,
  Folder, FolderPlus, Search, ListMusic, Cloud, Scissors, Repeat, X, Plus,
  HardDrive, ChevronDown, ChevronRight, Gauge,
} from 'lucide-react';
import {
  listLibraryItems, listFolders, listPlaylists, saveFolder, deleteFolder,
  savePlaylist, updatePlaylist, deletePlaylist, updateMediaMeta,
  getMediaBytesUsed, getLibraryItem, findMediaByHash,
  type LibraryItemMeta, type MediaFolder, type Playlist,
} from '../services/mediaStore';
import {
  hashBlob, mediaKindFromFile, formatBytes, formatDuration, searchLibraryItems,
  blobToObjectUrl, extractAudioToLibrary,
} from '../services/mediaLibrary';
import { isCloudSyncEnabled, syncLibraryItemToCloud } from '../services/mediaCloud';
import { getMedia } from '../services/mediaStore';

interface MediaBinProps {
  assets: MediaAsset[];
  activeAssets: {
    image: string | null;
    video: string | null;
    audio: string | null;
  };
  onUpload: (file: File, type: MediaType) => void | Promise<void>;
  onDelete: (id: string) => void;
  onToggleAsset: (id: string, type: MediaType) => void;
  onTabChange?: (tab: MediaType) => void;
}

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

/**
 * Permanent media library (Assembly Bible Phase 3, item 10).
 *
 * Replaces the old temp-URL bin: video/audio imports are persisted in
 * IndexedDB (`services/mediaStore.ts`) and rehydrated after a reload,
 * so the library survives restarts. Organisation lives here: folders,
 * search, thumbnails, preview playback with trim / loop / speed,
 * playlists, drag-and-drop import with duplicate detection, audio
 * extraction, proxy playback, and optional cloud sync.
 *
 * The props contract is unchanged from the old MediaBin so App.tsx
 * keeps working: uploads still flow through `onUpload`, on-air
 * toggling through `onToggleAsset`, deletes through `onDelete`.
 */
const MediaLibrary: React.FC<MediaBinProps> = ({
  assets,
  activeAssets,
  onUpload,
  onDelete,
  onToggleAsset,
  onTabChange,
}) => {
  const [activeTab, setActiveTabState] = useState<MediaType>('image');
  const [items, setItems] = useState<LibraryItemMeta[]>([]);
  const [folders, setFolders] = useState<MediaFolder[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [bytesUsed, setBytesUsed] = useState(0);
  const [query, setQuery] = useState('');
  const [folderFilter, setFolderFilter] = useState<string>('all');
  const [playlistFilter, setPlaylistFilter] = useState<string | null>(null);
  const [newFolderName, setNewFolderName] = useState('');
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  // On a phone the folder and playlist trees would eat the whole panel and
  // leave a few pixels for the actual media. Start them collapsed there; one
  // tap opens them, and desktop keeps them open.
  const startsCompact = typeof window !== 'undefined' && window.innerWidth < 480;
  const [showFolders, setShowFolders] = useState(!startsCompact);
  const [showPlaylists, setShowPlaylists] = useState(!startsCompact);
  const [useProxy, setUseProxy] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [tagsDraft, setTagsDraft] = useState('');
  const [productionsDraft, setProductionsDraft] = useState('');

  const previewUrlsRef = useRef<Map<string, string>>(new Map());
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const cloudEnabled = isCloudSyncEnabled();

  const setActiveTab = (tab: MediaType) => {
    setActiveTabState(tab);
    onTabChange?.(tab);
  };

  const refresh = useCallback(async () => {
    const [libraryItems, folderList, playlistList, used] = await Promise.all([
      listLibraryItems(),
      listFolders(),
      listPlaylists(),
      getMediaBytesUsed(),
    ]);
    setItems(libraryItems);
    setFolders(folderList);
    setPlaylists(playlistList);
    setBytesUsed(used);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, assets.length]);

  // Revoke lazily-created preview URLs on unmount.
  useEffect(
    () => () => {
      previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    },
    [],
  );

  const selected = items.find((i) => i.id === selectedId) ?? null;
  const selectedAsset = assets.find((a) => a.id === selectedId);

  // Resolve a playable URL for the selected item: prefer the asset URL
  // App already minted, fall back to reading the blob from the store.
  useEffect(() => {
    let cancelled = false;
    setPreviewUrl(null);
    setUseProxy(false);
    if (!selected) return;
    if (selectedAsset?.url) {
      setPreviewUrl(selectedAsset.url);
      return;
    }
    void getMedia(selected.id).then((record) => {
      if (cancelled || !record) return;
      const url = blobToObjectUrl(record.blob);
      if (url) {
        previewUrlsRef.current.set(selected.id, url);
        setPreviewUrl(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selected, selectedAsset?.url]);

  // Load the proxy blob when the operator asks for proxy playback.
  useEffect(() => {
    let cancelled = false;
    if (!selected || !useProxy || !selected.hasProxy) return;
    void getLibraryItem(selected.id).then((item) => {
      if (cancelled || !item?.proxy) return;
      const url = blobToObjectUrl(item.proxy);
      if (url) {
        previewUrlsRef.current.set(`${selected.id}:proxy`, url);
        setPreviewUrl(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selected, useProxy]);

  // Apply the item's trim / loop / speed to the preview element.
  useEffect(() => {
    const el = videoRef.current ?? audioRef.current;
    if (!el || !selected) return;
    el.loop = selected.loop;
    el.playbackRate = selected.playbackRate;
    if (selected.trimStart > 0) {
      try {
        el.currentTime = selected.trimStart;
      } catch {
        // Not loaded yet; the seek happens on loadedmetadata instead.
      }
    }
  }, [selected, previewUrl]);

  const handleTrimEnd = (el: HTMLVideoElement | HTMLAudioElement) => {
    if (!selected) return;
    if (selected.trimEnd != null && el.currentTime >= selected.trimEnd) {
      if (selected.loop) {
        el.currentTime = selected.trimStart;
      } else {
        el.pause();
      }
    }
  };

  const patchSelected = async (patch: Partial<LibraryItemMeta>) => {
    if (!selected) return;
    const ok = await updateMediaMeta(selected.id, patch);
    if (ok) {
      setItems((prev) => prev.map((i) => (i.id === selected.id ? { ...i, ...patch } : i)));
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const files = Array.from(input.files ?? []);
    if (files.length === 0) return;
    // Do NOT clear the input yet. On Chromium (Android especially) resetting a
    // file input releases the backing reference for the picked files, and any
    // later read of them throws NotReadableError: "The requested file could not
    // be read, typically due to permission problems that have occurred after a
    // reference to a file was acquired." The import reads each file several
    // times (hash, metadata, thumbnail, proxy, store), so the reference has to
    // stay valid until it is done.
    void importFiles(files).finally(() => {
      input.value = '';
    });
  };

  /** Import with a duplicate pre-check, so the same file is never stored twice. */
  const importFiles = async (files: File[]) => {
    for (const file of files) {
      const kind = mediaKindFromFile(file);
      if (!kind) {
        setNotice({ kind: 'error', text: `"${file.name}" is not a supported media type.` });
        continue;
      }
      const hash = await hashBlob(file).catch(() => null);
      if (hash) {
        const duplicate = await findMediaByHash(hash);
        if (duplicate) {
          setNotice({
            kind: 'info',
            text: `"${file.name}" is already in the library as "${duplicate.name}".`,
          });
          continue;
        }
      }
      try {
        await onUpload(file, kind);
      } catch (err) {
        console.warn('[MediaLibrary] upload failed:', err);
      }
    }
    await refresh();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files.length > 0) void importFiles(Array.from(e.dataTransfer.files));
  };

  const createFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    const ok = await saveFolder({
      id: `folder_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name,
      createdAt: new Date().toISOString(),
    });
    if (ok) {
      setNewFolderName('');
      await refresh();
    }
  };

  const createPlaylist = async () => {
    const name = newPlaylistName.trim();
    if (!name) return;
    const now = new Date().toISOString();
    const ok = await savePlaylist({
      id: `playlist_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name,
      itemIds: [],
      createdAt: now,
      updatedAt: now,
    });
    if (ok) {
      setNewPlaylistName('');
      await refresh();
    }
  };

  const addSelectedToPlaylist = async (playlistId: string) => {
    if (!selected) return;
    const playlist = playlists.find((p) => p.id === playlistId);
    if (!playlist || playlist.itemIds.includes(selected.id)) return;
    const ok = await updatePlaylist(playlistId, { itemIds: [...playlist.itemIds, selected.id] });
    if (ok) {
      setNotice({ kind: 'info', text: `Added "${selected.name}" to "${playlist.name}".` });
      await refresh();
    }
  };

  const playPlaylist = (playlist: Playlist) => {
    const first = playlist.itemIds
      .map((id) => items.find((i) => i.id === id))
      .find((i): i is LibraryItemMeta => !!i);
    if (!first) {
      setNotice({ kind: 'error', text: `"${playlist.name}" has no playable items.` });
      return;
    }
    const kind = first.type.startsWith('video/') ? 'video' : first.type.startsWith('audio/') ? 'audio' : 'image';
    setActiveTab(kind);
    onToggleAsset(first.id, kind);
  };

  const handleExtractAudio = async () => {
    if (!selected) return;
    const extracted = await extractAudioToLibrary(selected.id);
    if (!extracted) {
      setNotice({
        kind: 'error',
        text: 'Audio extraction is not available in this browser for this clip.',
      });
      return;
    }
    setNotice({ kind: 'info', text: `Extracted audio saved as "${extracted.name}".` });
    await refresh();
  };

  const handleCloudSync = async () => {
    if (!selected) return;
    const url = await syncLibraryItemToCloud(selected.id);
    if (!url) {
      setNotice({ kind: 'error', text: 'Cloud sync failed — the local copy is unaffected.' });
      return;
    }
    setNotice({ kind: 'info', text: `Synced to cloud: ${url}` });
    await refresh();
  };

  const handleDelete = async (id: string) => {
    onDelete(id);
    if (selectedId === id) setSelectedId(null);
    await refresh();
  };

  const playlistItems = playlistFilter
    ? (playlists.find((p) => p.id === playlistFilter)?.itemIds ?? [])
    : null;

  const visibleItems = searchLibraryItems(items, {
    query,
    folderId: folderFilter as 'all' | 'unsorted' | string,
    kind: activeTab,
    playlistItemIds: playlistItems,
  });

  const isActive = (id: string, type: MediaType) => {
    if (type === 'image') return activeAssets.image === id;
    if (type === 'video') return activeAssets.video === id;
    if (type === 'audio') return activeAssets.audio === id;
    return false;
  };

  const folderCount = (folderId: string | null) =>
    items.filter((i) => (folderId === null ? !i.folderId : i.folderId === folderId)).length;

  return (
    <div
      className="flex flex-col h-full bg-dark-900 border-r border-gray-800"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Tabs */}
      <div className="flex border-b border-gray-800">
        <button
          onClick={() => setActiveTab('image')}
          className={`flex-1 py-3 text-xs font-bold flex items-center justify-center gap-1 ${activeTab === 'image' ? 'bg-dark-800 text-brand-400 border-b-2 border-brand-500' : 'text-gray-500 hover:text-white'}`}
        >
          <ImageIcon size={14} /> IMAGES
        </button>
        <button
          onClick={() => setActiveTab('video')}
          className={`flex-1 py-3 text-xs font-bold flex items-center justify-center gap-1 ${activeTab === 'video' ? 'bg-dark-800 text-brand-400 border-b-2 border-brand-500' : 'text-gray-500 hover:text-white'}`}
        >
          <Film size={14} /> VIDEOS
        </button>
        <button
          onClick={() => setActiveTab('audio')}
          className={`flex-1 py-3 text-xs font-bold flex items-center justify-center gap-1 ${activeTab === 'audio' ? 'bg-dark-800 text-brand-400 border-b-2 border-brand-500' : 'text-gray-500 hover:text-white'}`}
        >
          <Music size={14} /> MUSIC
        </button>
      </div>

      {/* Search */}
      <div className="p-3 border-b border-gray-800">
        <div className="flex items-center gap-2 bg-dark-800 border border-gray-700 rounded px-2 py-1.5">
          <Search size={14} className="text-gray-500 shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search library (name, tag, production)…"
            aria-label="Search media library"
            className="bg-transparent outline-none text-sm text-gray-200 placeholder-gray-500 w-full min-w-0"
          />
          {query && (
            <button onClick={() => setQuery('')} aria-label="Clear search" className="text-gray-500 hover:text-white">
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Upload / drop zone */}
      <div className="p-3 border-b border-gray-800">
        <label
          className={`flex items-center justify-center gap-2 w-full p-3 bg-dark-800 border border-dashed rounded cursor-pointer hover:bg-gray-800 transition-colors ${dragOver ? 'border-brand-500 bg-brand-900/20' : 'border-gray-600'}`}
        >
          <Upload size={16} className="text-gray-400" />
          <span className="text-sm text-gray-300">
            {dragOver ? 'Drop files to import' : `Upload ${activeTab === 'image' ? 'Image/Doc' : activeTab === 'video' ? 'Video Clip' : 'Track'} (or drop files here)`}
          </span>
          <input
            type="file"
            accept={activeTab === 'image' ? 'image/*' : activeTab === 'video' ? 'video/*' : 'audio/*'}
            className="hidden"
            onChange={handleFileChange}
          />
        </label>
        {notice && (
          <div
            role="status"
            className={`mt-2 text-xs rounded px-2 py-1.5 flex items-start justify-between gap-2 ${notice.kind === 'error' ? 'bg-red-500/10 text-red-200 border border-red-500/30' : 'bg-brand-500/10 text-brand-200 border border-brand-500/30'}`}
          >
            <span>{notice.text}</span>
            <button onClick={() => setNotice(null)} aria-label="Dismiss notice" className="shrink-0">
              <X size={12} />
            </button>
          </div>
        )}
      </div>

      {/* Folders */}
      <div className="border-b border-gray-800">
        <button
          onClick={() => setShowFolders((v) => !v)}
          className="w-full flex items-center gap-1 px-3 py-2 text-xs font-bold text-gray-400 hover:text-white"
        >
          {showFolders ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <Folder size={14} /> FOLDERS
        </button>
        {showFolders && (
          <div className="px-3 pb-2 space-y-0.5">
            <button
              onClick={() => { setFolderFilter('all'); setPlaylistFilter(null); }}
              className={`w-full text-left text-xs px-2 py-1 rounded ${folderFilter === 'all' && !playlistFilter ? 'bg-dark-700 text-white' : 'text-gray-400 hover:text-white'}`}
            >
              All media ({items.length})
            </button>
            <button
              onClick={() => { setFolderFilter('unsorted'); setPlaylistFilter(null); }}
              className={`w-full text-left text-xs px-2 py-1 rounded ${folderFilter === 'unsorted' ? 'bg-dark-700 text-white' : 'text-gray-400 hover:text-white'}`}
            >
              Unsorted ({folderCount(null)})
            </button>
            {folders.map((folder) => (
              <div key={folder.id} className="flex items-center gap-1 group">
                <button
                  onClick={() => { setFolderFilter(folder.id); setPlaylistFilter(null); }}
                  className={`flex-1 text-left text-xs px-2 py-1 rounded truncate ${folderFilter === folder.id ? 'bg-dark-700 text-white' : 'text-gray-400 hover:text-white'}`}
                  title={folder.name}
                >
                  {folder.name} ({folderCount(folder.id)})
                </button>
                <button
                  onClick={() => void deleteFolder(folder.id).then(refresh)}
                  className="p-1 text-gray-600 hover:text-red-400 opacity-0 group-hover:opacity-100"
                  title={`Delete folder "${folder.name}" (items become unsorted)`}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
            <div className="flex gap-1 pt-1">
              <input
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void createFolder(); }}
                placeholder="New folder…"
                aria-label="New folder name"
                className="flex-1 min-w-0 bg-dark-800 border border-gray-700 rounded px-2 py-1 text-xs text-gray-200 placeholder-gray-500 outline-none"
              />
              <button onClick={() => void createFolder()} aria-label="Create folder" className="p-1.5 rounded bg-dark-700 text-gray-300 hover:text-white">
                <FolderPlus size={14} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Playlists */}
      <div className="border-b border-gray-800">
        <button
          onClick={() => setShowPlaylists((v) => !v)}
          className="w-full flex items-center gap-1 px-3 py-2 text-xs font-bold text-gray-400 hover:text-white"
        >
          {showPlaylists ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <ListMusic size={14} /> PLAYLISTS
        </button>
        {showPlaylists && (
          <div className="px-3 pb-2 space-y-0.5">
            {playlists.length === 0 && (
              <p className="text-xs text-gray-600 px-2 py-1">No playlists yet.</p>
            )}
            {playlists.map((playlist) => (
              <div key={playlist.id} className="flex items-center gap-1 group">
                <button
                  onClick={() => { setPlaylistFilter(playlist.id); setFolderFilter('all'); }}
                  className={`flex-1 text-left text-xs px-2 py-1 rounded truncate ${playlistFilter === playlist.id ? 'bg-dark-700 text-white' : 'text-gray-400 hover:text-white'}`}
                  title={playlist.name}
                >
                  {playlist.name} ({playlist.itemIds.length})
                </button>
                <button
                  onClick={() => playPlaylist(playlist)}
                  className="p-1 text-gray-500 hover:text-brand-400"
                  title={`Play "${playlist.name}"`}
                >
                  <Play size={12} />
                </button>
                <button
                  onClick={() => void deletePlaylist(playlist.id).then(() => {
                    if (playlistFilter === playlist.id) setPlaylistFilter(null);
                    return refresh();
                  })}
                  className="p-1 text-gray-600 hover:text-red-400 opacity-0 group-hover:opacity-100"
                  title={`Delete playlist "${playlist.name}"`}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
            <div className="flex gap-1 pt-1">
              <input
                value={newPlaylistName}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void createPlaylist(); }}
                placeholder="New playlist…"
                aria-label="New playlist name"
                className="flex-1 min-w-0 bg-dark-800 border border-gray-700 rounded px-2 py-1 text-xs text-gray-200 placeholder-gray-500 outline-none"
              />
              <button onClick={() => void createPlaylist()} aria-label="Create playlist" className="p-1.5 rounded bg-dark-700 text-gray-300 hover:text-white">
                <Plus size={14} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-0">
        {visibleItems.length === 0 && (
          <div className="text-center py-8 text-gray-600 text-xs">
            {items.length === 0
              ? `No ${activeTab}s in the library yet. Upload or drop files to build it.`
              : 'Nothing matches this filter.'}
          </div>
        )}

        {visibleItems.map((item) => {
          const kind = item.type.startsWith('video/') ? 'video' : item.type.startsWith('audio/') ? 'audio' : 'image';
          const active = isActive(item.id, kind);
          const selectedRow = selectedId === item.id;
          return (
            <div
              key={item.id}
              className={`p-2 rounded border transition-colors ${selectedRow ? 'bg-dark-700 border-brand-600' : active ? 'bg-brand-900/20 border-brand-600' : 'bg-dark-800 border-gray-800 hover:border-gray-600'}`}
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  className="flex items-center gap-3 overflow-hidden text-left min-w-0 flex-1"
                  onClick={() => {
                    setSelectedId(selectedRow ? null : item.id);
                    if (selectedRow) return;
                    setTagsDraft(item.tags.join(', '));
                    setProductionsDraft(item.productions.join(', '));
                  }}
                  title="Show details & preview"
                >
                  {item.thumbnail ? (
                    <img src={item.thumbnail} alt="" className="w-10 h-10 object-cover rounded bg-black shrink-0" />
                  ) : kind === 'image' ? (
                    <div className="w-10 h-10 bg-black rounded flex items-center justify-center shrink-0"><ImageIcon size={16} className="text-gray-500" /></div>
                  ) : kind === 'video' ? (
                    <div className="w-10 h-10 bg-black rounded flex items-center justify-center shrink-0"><Film size={16} className="text-gray-500" /></div>
                  ) : (
                    <div className="w-10 h-10 bg-black rounded flex items-center justify-center shrink-0"><Music size={16} className="text-gray-500" /></div>
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate" title={item.name}>{item.name}</div>
                    <div className="text-xs text-gray-500">
                      {formatBytes(item.size)}
                      {item.duration != null ? ` • ${formatDuration(item.duration)}` : ''}
                      {item.hasProxy ? ' • Proxy' : ''}
                      {item.cloudUrl ? ' • Cloud' : ''}
                      {active ? ` • ${kind === 'audio' ? 'Playing' : 'Showing'}` : ''}
                    </div>
                  </div>
                </button>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => onToggleAsset(item.id, kind)}
                    className={`p-2 rounded hover:bg-gray-700 ${active ? 'text-brand-400' : 'text-gray-400'}`}
                    title={active ? 'Hide/Stop' : 'Show/Play'}
                  >
                    {kind === 'audio' || kind === 'video' ? (
                      active ? <Pause size={16} /> : <Play size={16} />
                    ) : (
                      active ? <Eye size={16} /> : <EyeOff size={16} />
                    )}
                  </button>
                  <button
                    onClick={() => void handleDelete(item.id)}
                    className="p-2 rounded hover:bg-red-900/50 text-gray-500 hover:text-red-500"
                    title="Delete from library"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>

              {/* Detail / preview panel */}
              {selectedRow && selected && (
                <div className="mt-2 pt-2 border-t border-gray-700 space-y-2">
                  {previewUrl && kind === 'video' && (
                    <video
                      ref={videoRef}
                      src={previewUrl}
                      className="w-full rounded bg-black max-h-40"
                      controls
                      playsInline
                      onTimeUpdate={(e) => handleTrimEnd(e.currentTarget)}
                      onLoadedMetadata={(e) => {
                        e.currentTarget.playbackRate = selected.playbackRate;
                        if (selected.trimStart > 0) e.currentTarget.currentTime = selected.trimStart;
                      }}
                    >
                      {/* User-supplied clips carry no caption track; the element is a
                          local preview of a file the operator just picked. */}
                      <track kind="captions" />
                    </video>
                  )}
                  {previewUrl && kind === 'audio' && (
                    <audio
                      ref={audioRef}
                      src={previewUrl}
                      className="w-full"
                      controls
                      onTimeUpdate={(e) => handleTrimEnd(e.currentTarget)}
                      onLoadedMetadata={(e) => {
                        e.currentTarget.playbackRate = selected.playbackRate;
                      }}
                    >
                      <track kind="captions" />
                    </audio>
                  )}
                  {previewUrl && kind === 'image' && (
                    <img src={previewUrl} alt={selected.name} className="w-full rounded bg-black max-h-40 object-contain" />
                  )}
                  {!previewUrl && (
                    <p className="text-xs text-gray-500">Preview unavailable for this item in this browser.</p>
                  )}

                  {/* Playback controls */}
                  {(kind === 'video' || kind === 'audio') && (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2 text-xs">
                        <Scissors size={12} className="text-gray-500 shrink-0" />
                        <label className="text-gray-400 flex items-center gap-1">
                          Start
                          <input
                            type="number"
                            min={0}
                            step={0.1}
                            value={selected.trimStart}
                            onChange={(e) => void patchSelected({ trimStart: Math.max(0, Number(e.target.value) || 0) })}
                            className="w-16 bg-dark-800 border border-gray-700 rounded px-1 py-0.5 text-gray-200 outline-none"
                            aria-label="Trim start seconds"
                          />
                        </label>
                        <label className="text-gray-400 flex items-center gap-1">
                          End
                          <input
                            type="number"
                            min={0}
                            step={0.1}
                            value={selected.trimEnd ?? ''}
                            placeholder="full"
                            onChange={(e) => void patchSelected({ trimEnd: e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0) })}
                            className="w-16 bg-dark-800 border border-gray-700 rounded px-1 py-0.5 text-gray-200 outline-none"
                            aria-label="Trim end seconds"
                          />
                        </label>
                      </div>
                      <div className="flex items-center gap-3 text-xs">
                        <label className="flex items-center gap-1 text-gray-400 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={selected.loop}
                            onChange={(e) => void patchSelected({ loop: e.target.checked })}
                          />
                          <Repeat size={12} /> Loop
                        </label>
                        <label className="flex items-center gap-1 text-gray-400">
                          <Gauge size={12} /> Speed
                          <select
                            value={selected.playbackRate}
                            onChange={(e) => void patchSelected({ playbackRate: Number(e.target.value) })}
                            className="bg-dark-800 border border-gray-700 rounded px-1 py-0.5 text-gray-200 outline-none"
                            aria-label="Playback speed"
                          >
                            {PLAYBACK_RATES.map((rate) => (
                              <option key={rate} value={rate}>{rate}×</option>
                            ))}
                          </select>
                        </label>
                        {selected.hasProxy && (
                          <label className="flex items-center gap-1 text-gray-400 cursor-pointer" title="Play the lower-resolution proxy instead of the original">
                            <input
                              type="checkbox"
                              checked={useProxy}
                              onChange={(e) => setUseProxy(e.target.checked)}
                            />
                            Proxy
                          </label>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Organisation */}
                  <div className="space-y-1.5 text-xs">
                    <label className="flex items-center gap-2 text-gray-400">
                      <Folder size={12} className="shrink-0" />
                      <select
                        value={selected.folderId ?? ''}
                        onChange={(e) => void patchSelected({ folderId: e.target.value || null })}
                        className="flex-1 min-w-0 bg-dark-800 border border-gray-700 rounded px-1 py-1 text-gray-200 outline-none"
                        aria-label="Folder"
                      >
                        <option value="">Unsorted</option>
                        {folders.map((folder) => (
                          <option key={folder.id} value={folder.id}>{folder.name}</option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-2 text-gray-400">
                      <span className="shrink-0 w-4 text-center">#</span>
                      <input
                        value={tagsDraft}
                        onChange={(e) => setTagsDraft(e.target.value)}
                        onBlur={() => void patchSelected({ tags: tagsDraft.split(',').map((t) => t.trim()).filter(Boolean) })}
                        placeholder="Tags, comma separated…"
                        aria-label="Tags"
                        className="flex-1 min-w-0 bg-dark-800 border border-gray-700 rounded px-2 py-1 text-gray-200 placeholder-gray-500 outline-none"
                      />
                    </label>
                    <label className="flex items-center gap-2 text-gray-400">
                      <span className="shrink-0 w-4 text-center">▣</span>
                      <input
                        value={productionsDraft}
                        onChange={(e) => setProductionsDraft(e.target.value)}
                        onBlur={() => void patchSelected({ productions: productionsDraft.split(',').map((t) => t.trim()).filter(Boolean) })}
                        placeholder="Productions (reuse across shows)…"
                        aria-label="Productions"
                        className="flex-1 min-w-0 bg-dark-800 border border-gray-700 rounded px-2 py-1 text-gray-200 placeholder-gray-500 outline-none"
                      />
                    </label>
                    {playlists.length > 0 && (
                      <label className="flex items-center gap-2 text-gray-400">
                        <ListMusic size={12} className="shrink-0" />
                        <select
                          defaultValue=""
                          onChange={(e) => {
                            if (e.target.value) void addSelectedToPlaylist(e.target.value);
                            e.target.value = '';
                          }}
                          className="flex-1 min-w-0 bg-dark-800 border border-gray-700 rounded px-1 py-1 text-gray-200 outline-none"
                          aria-label="Add to playlist"
                        >
                          <option value="">Add to playlist…</option>
                          {playlists.map((playlist) => (
                            <option key={playlist.id} value={playlist.id}>{playlist.name}</option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {kind === 'video' && (
                      <button
                        onClick={() => void handleExtractAudio()}
                        className="text-xs px-2 py-1 rounded bg-dark-700 text-gray-300 hover:text-white"
                      >
                        Extract audio
                      </button>
                    )}
                    {cloudEnabled && (
                      <button
                        onClick={() => void handleCloudSync()}
                        className="text-xs px-2 py-1 rounded bg-dark-700 text-gray-300 hover:text-white flex items-center gap-1"
                        title={selected.cloudUrl ? `Synced: ${selected.cloudUrl}` : 'Upload a copy to cloud storage'}
                      >
                        <Cloud size={12} /> {selected.cloudUrl ? 'Synced to cloud' : 'Sync to cloud'}
                      </button>
                    )}
                  </div>
                  {selected.cloudUrl && (
                    <p className="text-[11px] text-gray-500 break-all">Cloud: {selected.cloudUrl}</p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Storage usage */}
      <div className="p-3 border-t border-gray-800 flex items-center gap-2 text-xs text-gray-500">
        <HardDrive size={14} className="shrink-0" />
        <span>Library storage: {formatBytes(bytesUsed)} (persistent, on this device)</span>
      </div>
    </div>
  );
};

export default MediaLibrary;
