/**
 * Persistence for the graphics engine (Assembly Bible Phase 3, item 12).
 *
 * The whole engine state (items + custom kits + active kit) is stored as
 * one JSON blob in localStorage, so a show's graphics survive a reload.
 * Every function is defensive: missing storage, quota errors and corrupt
 * blobs all degrade to the empty state instead of throwing.
 */

import type { GraphicsEngineState } from './types';
import { createEngineState, deserializeEngineState, serializeEngineState } from './engine';

export const ENGINE_STORAGE_KEY = 'chatscream.graphics.engine.v1';

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** Load the saved engine state, or null when nothing valid was saved. */
export function loadEngineState(): GraphicsEngineState | null {
  const storage = getStorage();
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(ENGINE_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  const { state, errors } = deserializeEngineState(raw);
  if (errors.length > 0) {
    console.warn('Graphics engine state had problems on load:', errors);
  }
  return state;
}

/** Save the engine state. Returns false when storage is unavailable. */
export function saveEngineState(state: GraphicsEngineState): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.setItem(ENGINE_STORAGE_KEY, serializeEngineState(state));
    return true;
  } catch (err) {
    console.warn('Could not save graphics engine state', err);
    return false;
  }
}

/** Clear the saved engine state (fresh start). */
export function clearEngineState(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(ENGINE_STORAGE_KEY);
  } catch {
    // Best effort only.
  }
}

export { createEngineState };
