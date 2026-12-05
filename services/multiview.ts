/**
 * Multiview — the switcher wall: program, preview and one tile per live
 * source (ChatScream Assembly Bible Phase 3, item 14: professional
 * production tools).
 *
 * Builds on components/ProgramPreview.tsx (the program/preview pair) by
 * adding the per-source tiles and the tally borders that tie them
 * together. Layout math lives here so it is unit-testable; the component
 * (components/Multiview.tsx) only binds streams to <video> elements.
 */

export type MultiviewTileKind =
  | 'program'
  | 'preview'
  | 'camera'
  | 'screen'
  | 'guest'
  | 'media';

export interface MultiviewTile {
  /** Stable id — matches a scene source id where one exists. */
  id: string;
  label: string;
  kind: MultiviewTileKind;
  /** Live stream for the tile, or null while the source is not live. */
  stream: MediaStream | null;
  /** True when the tile is the program or preview bus (always first). */
  isBus?: boolean;
}

/**
 * Grid columns for a tile count. The wall stays readable on a phone: at
 * most 3 columns, and the program/preview pair always spans the top row.
 */
export function multiviewGridColumns(tileCount: number): number {
  if (tileCount <= 1) return 1;
  if (tileCount <= 4) return 2;
  return 3;
}

/**
 * Order tiles for the wall: program first, preview second, then live
 * sources in the order given. Bus tiles are never dropped; source tiles
 * with no stream yet are kept (they render as "no signal") so the wall
 * does not reshuffle when a camera connects.
 */
export function orderMultiviewTiles(tiles: MultiviewTile[]): MultiviewTile[] {
  const rank = (tile: MultiviewTile): number => {
    if (tile.kind === 'program') return 0;
    if (tile.kind === 'preview') return 1;
    return 2;
  };
  return [...tiles].sort((a, b) => rank(a) - rank(b));
}

/**
 * Build the tile list from the studio's live inputs. `programStream` /
 * `previewStream` are the compositor output streams (program is the exact
 * audience feed); `sources` are the individual feeds (camera, screen,
 * guests, media).
 */
export function buildMultiviewTiles(input: {
  programStream: MediaStream | null;
  previewStream: MediaStream | null;
  sources: Array<{
    id: string;
    label: string;
    kind: Exclude<MultiviewTileKind, 'program' | 'preview'>;
    stream: MediaStream | null;
  }>;
}): MultiviewTile[] {
  const tiles: MultiviewTile[] = [
    { id: 'program', label: 'PROGRAM', kind: 'program', stream: input.programStream, isBus: true },
    { id: 'preview', label: 'PREVIEW', kind: 'preview', stream: input.previewStream, isBus: true },
  ];
  for (const source of input.sources) {
    tiles.push({ id: source.id, label: source.label, kind: source.kind, stream: source.stream });
  }
  return orderMultiviewTiles(tiles);
}
