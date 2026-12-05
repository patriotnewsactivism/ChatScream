import { Destination, StreamConfig } from '../types';
import { StreamingPipeline, StreamingMode, PipelineState } from './streamingPipeline';
import { DestinationRouter, BroadcastStatus, RecordingEvent } from './destinationRouter';
import { validateProgramStream } from './streaming/broadcastValidation';
import { streamEnforcement, EnforcementResult } from './streamEnforcement';
import type { PlanTier } from './stripe';
import { captureException } from './sentry';
import { getStreamKey, prepareYouTubeBroadcast } from './oauthService';
import { getCatalogEntry } from './destinations/destinationCatalog';
import {
  runDestinationPreflight,
  summarizePreflight,
  type DestinationPreflightResult,
} from './destinations/destinationPreflight';

/**
 * Enhanced RTMP Sender with Dual-Pipeline Architecture
 *
 * Integrates:
 * 1. StreamingPipeline - Local/Cloud dual-pipeline streaming
 * 2. DestinationRouter - Multi-destination forwarding
 * 3. StreamEnforcement - Constitutional enforcement of limits
 *
 * This replaces the placeholder implementation with a comprehensive
 * streaming architecture that enforces subscription tier limits.
 */

type StatusUpdate = (id: string, status: Destination['status']) => void;

export interface RTMPSenderConfig {
  userPlan: PlanTier;
  userId: string;
  userEmail?: string | null;
  cloudHoursUsed: number;
  streamingMode: StreamingMode;
}

export class RTMPSender {
  private pipeline: StreamingPipeline;
  private router: DestinationRouter;
  private config: RTMPSenderConfig;
  private destinations: Destination[] = [];
  private stream: MediaStream | null = null;
  private statusUpdater: StatusUpdate;
  private monitoringInterval: number | null = null;
  /** In-flight connect; a second connect while one is starting shares it. */
  private connectPromise: Promise<void> | null = null;
  /** Server-owned relay session id of the current (or just-ended) broadcast. */
  private lastSessionId = '';
  private onBroadcastStatus: ((status: BroadcastStatus) => void) | null = null;

  constructor(
    statusUpdater: StatusUpdate,
    config: RTMPSenderConfig,
    onStats?: (stats: { bitrate: number }) => void,
    onBroadcastStatus?: (status: BroadcastStatus) => void,
    onRecordingEvent?: (event: RecordingEvent) => void,
  ) {
    this.statusUpdater = statusUpdater;
    this.config = config;
    this.onBroadcastStatus = onBroadcastStatus || null;

    // Initialize pipeline with state change callback
    this.pipeline = new StreamingPipeline((state: PipelineState) => {
      this.handlePipelineStateChange(state);
    });

    // Initialize router with plan and status callback
    this.router = new DestinationRouter(
      config.userPlan,
      (destId: string, status: any) => {
        this.statusUpdater(destId, status);
      },
      onStats,
      (status) => this.onBroadcastStatus?.(status),
      onRecordingEvent,
    );

    console.log('⚙️ Enhanced RTMPSender initialized:', {
      mode: config.streamingMode,
      plan: config.userPlan,
    });
  }

  /**
   * Connect to destinations with full enforcement.
   *
   * Idempotent: a second call while a connect is in flight returns the
   * same promise, and a call while already live is a no-op returning the
   * existing session — it never starts a second broadcast. Refuses to
   * start when the program stream has no functioning video or audio track.
   */
  public connect(
    stream: MediaStream,
    destinations: Destination[],
    options: { rejoinSessionId?: string } = {},
  ): Promise<void> {
    if (this.connectPromise) return this.connectPromise;
    if (this.isConnected()) return Promise.resolve();
    this.connectPromise = this.connectInner(stream, destinations, options).finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  /** Rejoin an existing live broadcast session by id (new ticket, same feed). */
  public rejoin(sessionId: string, stream: MediaStream, destinations: Destination[]): Promise<void> {
    return this.connect(stream, destinations, { rejoinSessionId: sessionId });
  }

  /** Relay session id of the current (or most recent) broadcast. */
  public getSessionId(): string {
    return this.lastSessionId || this.router.getSessionId();
  }

  /**
   * Apply a quality-step encoder bitrate (Assembly Bible Phase 1, item 5).
   * Delegates to the router's controlled restart: the session, socket and
   * destinations survive; only the encoder (and the relay's per-destination
   * feed processes) restart. Returns false when the bitrate could only be
   * staged — caller should retry once the broadcast is live again.
   */
  public applyQuality(videoBitrateBps: number): boolean {
    return this.router.applyEncoderBitrate(videoBitrateBps);
  }

  /** Stage the encoder bitrate for the next broadcast start (pre-route). */
  public setEncoderBitrate(videoBitrateBps: number): void {
    this.router.setEncoderBitrate(videoBitrateBps);
  }

  /**
   * Instant-replay clip from the relay's replay buffer (Assembly Bible
   * Phase 3, item 13). Returns false when no broadcast socket is open.
   */
  public requestReplayClip(secondsBack = 0, durationSeconds = 30): boolean {
    return this.router.requestReplayClip(secondsBack, durationSeconds);
  }

  /** Acknowledge crash-recovered recordings once they are registered. */
  public acknowledgeRecovered(recordingIds: string[]): void {
    this.router.acknowledgeRecovered(recordingIds);
  }

  /** Real broadcast health, derived from relay feedback (see DestinationRouter). */
  public getBroadcastStatus(): BroadcastStatus {
    return this.router.getBroadcastStatus();
  }

  /**
   * Run the client-side destination preflight for a set of destinations
   * without starting anything (Assembly Bible Phase 4, item 17). The UI
   * calls this from the preflight button; connect() runs the same checks
   * and refuses to start when a destination fails.
   */
  public preflightDestinations(destinations: Destination[]): DestinationPreflightResult[] {
    return runDestinationPreflight(destinations.filter((d) => d.isEnabled));
  }

  /**
   * Resolve OAuth stream keys that were never fetched (Assembly Bible
   * Phase 4, item 17). A destination created from a linked account carries
   * the placeholder key 'oauth-linked' until the real key is pulled from
   * the platform — routing that placeholder would fail at the relay with
   * an opaque auth error, so keys are resolved here, before preflight and
   * before any pipeline or socket work. The server refreshes the stored
   * access token while fetching, so this is also the token-refresh step
   * of the lifecycle. Throws a named, actionable error when a key cannot
   * be fetched; the caller reports it instead of starting a half-live
   * broadcast.
   */
  private async resolveOAuthStreamKeys(destinations: Destination[]): Promise<Destination[]> {
    const resolved: Destination[] = [];
    for (const dest of destinations) {
      const needsKey =
        dest.authType === 'oauth' &&
        (!dest.streamKey || dest.streamKey.trim() === '' || dest.streamKey === 'oauth-linked');
      if (!needsKey) {
        resolved.push(dest);
        continue;
      }
      const entry = getCatalogEntry(dest.platform);
      const oauthPlatform = entry?.oauthPlatform;
      if (!oauthPlatform || !['youtube', 'facebook', 'twitch', 'tiktok'].includes(oauthPlatform)) {
        throw new Error(
          `${dest.name}: no stream key is set, and ${dest.platform} has no automatic key fetch — paste the key from the platform dashboard.`,
        );
      }
      const result = await getStreamKey(
        oauthPlatform as 'youtube' | 'facebook' | 'twitch' | 'tiktok',
      );
      if (result.error || !result.streamKey) {
        throw new Error(
          `${dest.name}: could not fetch a stream key — ${result.error || 'the platform returned no key'}. Reconnect the ${dest.platform} account and try again.`,
        );
      }
      const next: Destination = {
        ...dest,
        streamKey: result.streamKey,
        serverUrl: result.ingestUrl || dest.serverUrl,
      };
      // YouTube broadcast management: bind a liveBroadcast to the reusable
      // stream so the ingest has a broadcast to land on. Best-effort —
      // RTMP ingest still works without it, so a failure only warns.
      if (oauthPlatform === 'youtube') {
        const prepared = await prepareYouTubeBroadcast();
        if (prepared.broadcastId) {
          console.log(`📺 YouTube broadcast ready: ${prepared.broadcastId}`);
        } else if (prepared.error) {
          console.warn(`YouTube broadcast preparation failed (${prepared.error}); continuing with RTMP ingest.`);
        }
      }
      resolved.push(next);
    }
    return resolved;
  }

  private async connectInner(
    stream: MediaStream,
    destinations: Destination[],
    options: { rejoinSessionId?: string },
  ): Promise<void> {
    // Validate the program stream before any pipeline or socket work: a
    // broadcast with no functioning video or audio must fail fast, loudly.
    const validation = validateProgramStream(stream);
    if (!validation.ok) {
      throw new Error(`Cannot start broadcast: ${validation.issues.join(' ')}`);
    }

    if (this.stream) await this.disconnect();

    this.stream = stream;
    this.destinations = destinations.filter((d) => d.isEnabled);

    if (this.destinations.length === 0) {
      console.log('🚫 No enabled destinations to connect to.');
      return;
    }

    console.log(`📡 Attempting to connect to ${this.destinations.length} destinations...`);

    try {
      // Step 1: Validate stream request with enforcement
      const enforcementResult = streamEnforcement.validateStreamRequest({
        userId: this.config.userId,
        userPlan: this.config.userPlan,
        userEmail: this.config.userEmail,
        currentDestinations: 0,
        cloudHoursUsed: this.config.cloudHoursUsed,
        requestedDestinations: this.destinations.length,
        streamingMode: this.config.streamingMode,
      });

      this.logEnforcementResult(enforcementResult);

      // Reject if not allowed and cloud mode
      if (!enforcementResult.allowed && this.config.streamingMode === 'cloud') {
        throw new Error(enforcementResult.reason);
      }

      // Split destinations by enforcement
      const split = streamEnforcement.splitDestinationsByEnforcement(
        this.config.userPlan,
        this.destinations,
        this.config.userEmail,
      );

      if (split.rejected.length > 0) {
        console.warn(
          `⚠️ ${split.rejected.length} destinations rejected:`,
          split.rejected.map((d) => d.name),
        );

        // Update rejected destinations to offline
        split.rejected.forEach((dest) => {
          this.statusUpdater(dest.id, 'offline');
        });
      }

      // Step 1b: Resolve OAuth stream keys (the server refreshes the stored
      // access token while fetching) and preflight every destination. A
      // failed check throws before any pipeline or socket work starts, so
      // a bad destination can never produce a half-live broadcast.
      const resolvedDestinations = await this.resolveOAuthStreamKeys(split.allowed);
      const preflight = runDestinationPreflight(resolvedDestinations);
      if (preflight.some((result) => !result.ready)) {
        throw new Error(`Cannot start broadcast: ${summarizePreflight(preflight)}`);
      }

      // Step 2: Initialize streaming pipeline
      await this.pipeline.initialize({
        mode: this.config.streamingMode,
        stream: this.stream,
        destinations: resolvedDestinations,
        userPlan: this.config.userPlan,
        userId: this.config.userId,
        cloudHoursUsed: this.config.cloudHoursUsed,
      });

      // Step 3: Start pipeline
      await this.pipeline.start(resolvedDestinations);

      // Step 4: Route to destinations
      const processedStream = this.pipeline.getStream();
      if (!processedStream) {
        throw new Error('Failed to get processed stream from pipeline');
      }

      await this.router.route(processedStream, resolvedDestinations, options);
      this.lastSessionId = this.router.getSessionId();

      // Step 5: Register active enforcement
      streamEnforcement.registerActiveStream(this.config.userId, {
        userId: this.config.userId,
        userPlan: this.config.userPlan,
        currentDestinations: resolvedDestinations.length,
        cloudHoursUsed: this.config.cloudHoursUsed,
        requestedDestinations: resolvedDestinations.length,
        streamingMode: this.config.streamingMode,
      });

      // Start monitoring for cloud mode
      if (this.config.streamingMode === 'cloud') {
        this.startCloudMonitoring();
      }

      console.log(`🟢 Successfully went live to ${resolvedDestinations.length} destinations.`);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('❌ Connection failed:', errorMessage);
      captureException(new Error(errorMessage), {
        stage: 'connect',
        destinations: this.destinations.length,
        userId: this.config.userId,
        plan: this.config.userPlan,
      });

      // Per-destination isolation: a failure in one destination must not
      // mark the others failed. Only mark destinations the relay has not
      // confirmed live as error; live ones keep streaming.
      this.destinations.forEach((dest) => {
        if (this.router.getDestinationStatus(dest.id) === 'live') return;
        this.statusUpdater(dest.id, 'error');
      });

      throw error;
    }
  }

  /**
   * Disconnect from all destinations
   */
  public async disconnect(): Promise<void> {
    console.log('🔴 Disconnecting from all destinations...');

    // Stop monitoring
    if (this.monitoringInterval) {
      clearInterval(this.monitoringInterval);
      this.monitoringInterval = null;
    }

    // Unregister enforcement
    streamEnforcement.unregisterActiveStream(this.config.userId);

    // Disconnect router
    await this.router.disconnectAll();

    // Stop pipeline
    await this.pipeline.stop();

    // Clean up stream
    if (this.stream) {
      this.stream = null;
    }

    // Update all destination statuses
    this.destinations.forEach((dest) => {
      this.statusUpdater(dest.id, 'offline');
    });

    this.destinations = [];

    console.log('✅ Disconnected successfully.');
  }

  /**
   * Update stream metadata
   */
  public updateMetadata(config: StreamConfig): void {
    console.log('📝 Metadata updated:', config);
    // This would update platform-specific metadata via APIs
  }

  /**
   * Check if connected
   */
  public isConnected(): boolean {
    return this.pipeline.isLive() && this.router.isActive();
  }

  /**
   * Add destination to active stream
   */
  public async addDestination(destination: Destination): Promise<void> {
    if (!this.isConnected()) {
      throw new Error('Not connected');
    }

    // Enforce destination limit
    const enforcement = streamEnforcement.enforceDestinationAdd(
      this.config.userId,
      this.config.userPlan,
      this.destinations.length,
    );

    if (!enforcement.allowed) {
      throw new Error(enforcement.reason);
    }

    await this.router.addDestination(destination);
    this.destinations.push(destination);

    console.log(`✅ Added destination: ${destination.name}`);
  }

  /**
   * Remove destination from active stream
   */
  public async removeDestination(destId: string): Promise<void> {
    await this.router.removeDestination(destId);
    this.destinations = this.destinations.filter((d) => d.id !== destId);

    console.log(`✅ Removed destination: ${destId}`);
  }

  /**
   * Get streaming statistics
   */
  public getStats(): {
    mode: StreamingMode;
    status: string;
    duration: number;
    destinations: number;
    routerStats: any;
  } {
    const pipelineState = this.pipeline.getState();
    const routerStats = this.router.getStats();

    return {
      mode: pipelineState.mode,
      status: pipelineState.status,
      duration: this.pipeline.getSessionDuration(),
      destinations: routerStats.total,
      routerStats,
    };
  }

  /**
   * Handle pipeline state changes
   */
  private handlePipelineStateChange(state: PipelineState): void {
    console.log('🔄 Pipeline state changed:', state.status);

    // Handle errors
    if (state.status === 'error' && state.error) {
      console.error('❌ Pipeline error:', state.error);
      captureException(new Error(state.error), {
        stage: 'pipeline',
        userId: this.config.userId,
        plan: this.config.userPlan,
      });
      this.disconnect();
    }
  }

  /**
   * Monitor cloud streaming hours and enforce cutoff
   */
  private startCloudMonitoring(): void {
    const pipelineState = this.pipeline.getState();
    if (!pipelineState.startTime) return;

    // Check every 30 seconds
    this.monitoringInterval = window.setInterval(() => {
      const cutoffCheck = streamEnforcement.checkCloudHoursCutoff(
        this.config.userId,
        this.config.userPlan,
        pipelineState.startTime!,
        this.config.cloudHoursUsed,
      );

      if (cutoffCheck.shouldCutoff) {
        console.log('🚨 CLOUD HOURS EXHAUSTED - AUTOMATIC CUTOFF');
        this.disconnect();

        // Notify user
        alert(cutoffCheck.reason);
      } else if (cutoffCheck.timeRemaining < 0.25 && cutoffCheck.timeRemaining > 0) {
        // Warning at 15 minutes remaining
        const minutesLeft = Math.floor(cutoffCheck.timeRemaining * 60);
        console.log(`⚠️ ${minutesLeft} minutes of cloud streaming remaining`);
      }
    }, 30000);
  }

  /**
   * Log enforcement result
   */
  private logEnforcementResult(result: EnforcementResult): void {
    console.log('🔒 Enforcement Result:', {
      allowed: result.allowed,
      reason: result.reason,
      enforcement: result.enforcement,
    });

    if (result.recommendations && result.recommendations.length > 0) {
      console.log('💡 Recommendations:', result.recommendations);
    }
  }

  /**
   * Update configuration (e.g., if plan changes mid-stream)
   */
  public updateConfig(config: Partial<RTMPSenderConfig>): void {
    this.config = { ...this.config, ...config };
    console.log('🔄 Configuration updated:', this.config);
  }
}
