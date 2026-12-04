/**
 * Pre-flight validation of the program stream handed to the broadcast
 * pipeline.
 *
 * A broadcast must not start on a stream that cannot actually be seen or
 * heard: at least one live, enabled video track and at least one live,
 * enabled audio track. A track that has ended (camera unplugged, mixer
 * torn down) or that is disabled only produces black frames / silence, so
 * it does not count.
 */

export interface ProgramStreamValidation {
  ok: boolean;
  /** Human-readable reasons; empty when ok. */
  issues: string[];
  videoTracks: number;
  audioTracks: number;
}

interface TrackLike {
  kind: string;
  readyState: string;
  enabled: boolean;
}

interface StreamLike {
  getVideoTracks(): TrackLike[];
  getAudioTracks(): TrackLike[];
}

const isFunctioning = (track: TrackLike): boolean =>
  track.readyState === 'live' && track.enabled !== false;

export function validateProgramStream(stream: MediaStream | StreamLike | null): ProgramStreamValidation {
  if (!stream) {
    return {
      ok: false,
      issues: ['No program stream — enable your camera or share your screen first.'],
      videoTracks: 0,
      audioTracks: 0,
    };
  }

  const videoTracks = stream.getVideoTracks().filter(isFunctioning).length;
  const audioTracks = stream.getAudioTracks().filter(isFunctioning).length;
  const issues: string[] = [];

  if (videoTracks === 0) {
    issues.push(
      'No functioning video track — enable your camera or share your screen first.',
    );
  }
  if (audioTracks === 0) {
    issues.push(
      'No functioning audio track — the audio pipeline is not ready. ' +
        'Check that your microphone is connected and unmuted, then try again.',
    );
  }

  return { ok: issues.length === 0, issues, videoTracks, audioTracks };
}
