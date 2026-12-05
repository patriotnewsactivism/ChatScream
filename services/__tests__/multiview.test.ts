import { describe, it, expect } from 'vitest';
import {
  buildMultiviewTiles,
  multiviewGridColumns,
  orderMultiviewTiles,
  type MultiviewTile,
} from '../multiview';

const tile = (id: string, kind: MultiviewTile['kind']): MultiviewTile => ({
  id,
  label: id,
  kind,
  stream: null,
});

describe('multiview', () => {
  it('orders program first, preview second, sources after', () => {
    const ordered = orderMultiviewTiles([
      tile('screen', 'screen'),
      tile('preview', 'preview'),
      tile('camera', 'camera'),
      tile('program', 'program'),
    ]);
    expect(ordered.map((t) => t.id)).toEqual(['program', 'preview', 'screen', 'camera']);
  });

  it('builds the wall with both buses plus sources', () => {
    const program = { getTracks: () => [] } as unknown as MediaStream;
    const tiles = buildMultiviewTiles({
      programStream: program,
      previewStream: null,
      sources: [
        { id: 'camera', label: 'Camera', kind: 'camera', stream: null },
        { id: 'guest:1', label: 'Guest', kind: 'guest', stream: null },
      ],
    });
    expect(tiles.map((t) => t.id)).toEqual(['program', 'preview', 'camera', 'guest:1']);
    expect(tiles[0].stream).toBe(program);
    expect(tiles[0].isBus).toBe(true);
    expect(tiles[1].stream).toBeNull();
  });

  it('picks a readable grid width for the tile count', () => {
    expect(multiviewGridColumns(1)).toBe(1);
    expect(multiviewGridColumns(2)).toBe(2);
    expect(multiviewGridColumns(4)).toBe(2);
    expect(multiviewGridColumns(5)).toBe(3);
    expect(multiviewGridColumns(9)).toBe(3);
  });
});
