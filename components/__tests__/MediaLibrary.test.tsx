import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import MediaLibrary from '../MediaLibrary';
import { saveLibraryMedia, saveFolder, deleteMedia } from '../../services/mediaStore';
import type { MediaAsset } from '../../types';

const emptyAssets: MediaAsset[] = [];
const activeAssets = { image: null, video: null, audio: null };

const renderLibrary = (assets: MediaAsset[] = emptyAssets) =>
  render(
    <MediaLibrary
      assets={assets}
      activeAssets={activeAssets}
      onUpload={vi.fn()}
      onDelete={vi.fn()}
      onToggleAsset={vi.fn()}
    />,
  );

describe('MediaLibrary — permanent media library (item 10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders tabs, search and the empty-library state', async () => {
    renderLibrary();
    expect(screen.getByText('IMAGES')).toBeInTheDocument();
    expect(screen.getByText('VIDEOS')).toBeInTheDocument();
    expect(screen.getByText('MUSIC')).toBeInTheDocument();
    expect(screen.getByLabelText('Search media library')).toBeInTheDocument();
    expect(
      await screen.findByText('No images in the library yet. Upload or drop files to build it.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Library storage:/)).toBeInTheDocument();
  });

  it('lists stored library items with size and duration', async () => {
    const id = `lib-ui-${Math.random().toString(36).slice(2)}`;
    await saveLibraryMedia({
      id,
      name: 'intro.mp4',
      blob: new Blob(['bytes'], { type: 'video/mp4' }),
      fields: { duration: 65, hash: `h-${id}` },
    });
    renderLibrary([
      { id, type: 'video', url: 'blob:preview', name: 'intro.mp4', persistent: true },
    ]);
    fireEvent.click(screen.getByText('VIDEOS'));
    expect(await screen.findByText('intro.mp4')).toBeInTheDocument();
    expect(screen.getByText(/1:05/)).toBeInTheDocument();
    await deleteMedia(id);
  });

  it('filters the list by search query', async () => {
    const mk = async (name: string) => {
      const id = `lib-ui-${Math.random().toString(36).slice(2)}`;
      await saveLibraryMedia({
        id,
        name,
        blob: new Blob(['b'], { type: 'video/mp4' }),
        fields: { hash: `h-${id}` },
      });
      return id;
    };
    const idA = await mk('Opening Sting.mp4');
    const idB = await mk('Closing Credits.mp4');
    renderLibrary([
      { id: idA, type: 'video', url: 'blob:a', name: 'Opening Sting.mp4' },
      { id: idB, type: 'video', url: 'blob:b', name: 'Closing Credits.mp4' },
    ]);
    fireEvent.click(screen.getByText('VIDEOS'));
    expect(await screen.findByText('Opening Sting.mp4')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search media library'), {
      target: { value: 'closing' },
    });
    await waitFor(() => {
      expect(screen.queryByText('Opening Sting.mp4')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Closing Credits.mp4')).toBeInTheDocument();
    await deleteMedia(idA);
    await deleteMedia(idB);
  });

  it('creates a folder and shows it in the folder list', async () => {
    renderLibrary();
    await screen.findByText(/No images in the library yet/);
    fireEvent.change(screen.getByLabelText('New folder name'), { target: { value: 'B-Roll' } });
    fireEvent.click(screen.getByLabelText('Create folder'));
    expect(await screen.findByText(/B-Roll \(0\)/)).toBeInTheDocument();
  });

  it('creates a playlist and shows it in the playlist list', async () => {
    renderLibrary();
    await screen.findByText(/No images in the library yet/);
    fireEvent.change(screen.getByLabelText('New playlist name'), { target: { value: 'Opener' } });
    fireEvent.click(screen.getByLabelText('Create playlist'));
    expect(await screen.findByText(/Opener \(0\)/)).toBeInTheDocument();
  });

  it('shows folders saved in the store', async () => {
    const folderId = `folder-ui-${Math.random().toString(36).slice(2)}`;
    await saveFolder({ id: folderId, name: 'Interviews', createdAt: new Date().toISOString() });
    renderLibrary();
    expect(await screen.findByText(/Interviews \(0\)/)).toBeInTheDocument();
  });

  it('keeps the picked file reference alive until the import finishes', async () => {
    // Resetting a file input releases the picked file's backing reference on
    // Chromium/Android; reading it afterwards throws NotReadableError. The
    // input must therefore stay untouched until onUpload has finished.
    let finishUpload: () => void = () => {};
    const onUpload = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishUpload = resolve;
        }),
    );
    const { container } = render(
      <MediaLibrary
        assets={emptyAssets}
        activeAssets={activeAssets}
        onUpload={onUpload}
        onDelete={vi.fn()}
        onToggleAsset={vi.fn()}
      />,
    );

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    const clears: string[] = [];
    let uploadDone = false;
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: () => '',
      set: (value: string) => {
        if (value === '') clears.push(uploadDone ? 'after-import' : 'before-import');
      },
    });

    const file = new File(['bytes'], 'clip.mp4', { type: 'video/mp4' });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(1));
    // Still importing: the input must not have been reset yet.
    expect(clears).toEqual([]);

    uploadDone = true;
    finishUpload();
    await waitFor(() => expect(clears).toEqual(['after-import']));
  });

  it('switching tabs changes the empty state copy', async () => {
    renderLibrary();
    fireEvent.click(screen.getByText('MUSIC'));
    expect(
      await screen.findByText('No audios in the library yet. Upload or drop files to build it.'),
    ).toBeInTheDocument();
  });
});
