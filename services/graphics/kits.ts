/**
 * Built-in branding kits (Assembly Bible Phase 3, item 12).
 *
 * A kit is a reusable colour + font identity: applying one flows its
 * colours into every graphic item (lower-thirds, tickers, banners,
 * stingers, logos) so a whole show can be re-skinned in one click.
 * Built-ins are read-only; user-saved kits live on the engine state
 * (`GraphicsEngineState.kits`) and are persisted with it.
 */

import type { BrandingKit } from './types';

export const BUILTIN_KITS: BrandingKit[] = [
  {
    id: 'kit-wtpn',
    name: 'We The People News',
    builtin: true,
    primaryColor: '#1e293b',
    accentColor: '#f97316',
    fontFamily: 'display',
    lowerThirdBg: '#1e293b',
    tickerBg: '#0f172a',
    bannerBg: '#7f1d1d',
  },
  {
    id: 'kit-breaking-red',
    name: 'Breaking Red',
    builtin: true,
    primaryColor: '#7f1d1d',
    accentColor: '#ef4444',
    fontFamily: 'sans',
    lowerThirdBg: '#450a0a',
    tickerBg: '#7f1d1d',
    bannerBg: '#991b1b',
  },
  {
    id: 'kit-sports',
    name: 'Sports Desk',
    builtin: true,
    primaryColor: '#0f172a',
    accentColor: '#22c55e',
    fontFamily: 'condensed',
    lowerThirdBg: '#052e16',
    tickerBg: '#0f172a',
    bannerBg: '#14532d',
  },
  {
    id: 'kit-minimal',
    name: 'Minimal Dark',
    builtin: true,
    primaryColor: '#111827',
    accentColor: '#6366f1',
    fontFamily: 'sans',
    lowerThirdBg: '#111827',
    tickerBg: '#1f2937',
    bannerBg: '#312e81',
  },
];

export function findKit(kits: BrandingKit[], id: string): BrandingKit | undefined {
  return kits.find((kit) => kit.id === id);
}

/** All kits available to the editor: built-ins first, then custom kits. */
export function allKits(customKits: BrandingKit[]): BrandingKit[] {
  return [...BUILTIN_KITS, ...customKits];
}
