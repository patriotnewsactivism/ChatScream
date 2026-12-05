// Typed view of the shared destination catalog for the browser studio.
//
// The data lives in shared/destinationCatalog.js — the one module both the
// client and the relay import — so ingest URLs and approval notes can never
// drift between the UI, preflight, and the relay. This file only adds the
// TypeScript types and the Platform-enum mapping.

import { Platform } from '../../types';
import {
  DESTINATION_DEFINITIONS,
  buildDestinationOutputUrl,
  destinationRequiresApproval,
  getDestinationDefinition,
  parseIngestUrl,
  resolveDefaultIngestUrl,
} from '../../shared/destinationCatalog.js';

export {
  buildDestinationOutputUrl,
  destinationRequiresApproval,
  getDestinationDefinition,
  parseIngestUrl,
  resolveDefaultIngestUrl,
};

export type DestinationAuth = 'oauth' | 'manual' | 'oauth-or-manual';
export type DestinationChat = 'api' | 'irc' | 'none';

export interface DestinationDefinition {
  key: string;
  platform: string;
  label: string;
  auth: DestinationAuth;
  oauthPlatform: string | null;
  defaultIngestUrl: string | null;
  streamKeySource: 'oauth' | 'manual' | 'none';
  chat: DestinationChat;
  requiresApproval: string | null;
  eligibility: string | null;
  setupHint: string;
}

export const DESTINATION_CATALOG: DestinationDefinition[] = DESTINATION_DEFINITIONS as unknown as DestinationDefinition[];

/** Catalog key for a Platform enum value ('YouTube' -> 'youtube'). */
export const catalogKeyForPlatform = (platform: Platform | string): string | null => {
  const definition = getDestinationDefinition(platform);
  return definition ? definition.key : null;
};

export const getCatalogEntry = (
  platform: Platform | string,
): DestinationDefinition | null => {
  const definition = getDestinationDefinition(platform) as DestinationDefinition | null;
  return definition || null;
};

/** Default ingest URL for a platform, or null when the platform issues
 *  per-broadcast URLs (LinkedIn, Instagram, X) or the user supplies their
 *  own (Custom RTMP, SRT). */
export const defaultIngestUrlFor = (platform: Platform | string): string | null =>
  resolveDefaultIngestUrl(platform);

/** Human-readable reason connecting this platform needs platform approval
 *  or an account-eligibility step, or null when it does not. */
export const approvalRequirementFor = (platform: Platform | string): string | null =>
  getCatalogEntry(platform)?.requiresApproval || null;

/** Short eligibility note for a platform, or null when there is none. */
export const eligibilityNoteFor = (platform: Platform | string): string | null =>
  getCatalogEntry(platform)?.eligibility || null;

/** Live-chat transport ChatScream can use for this platform, if any.
 *  'irc' is Twitch chat (already implemented in chatAggregator);
 *  'api' is the platform live-chat API; 'none' means chat is not wired. */
export const chatTransportFor = (platform: Platform | string): DestinationChat =>
  getCatalogEntry(platform)?.chat || 'none';
