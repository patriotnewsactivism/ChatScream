import React, { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Camera, CameraOff, Mic, MicOff, PhoneOff, RefreshCw, ShieldCheck } from 'lucide-react';
import { GuestClientService } from '../services/webrtcGuestService';
import { verifyGuestInvite } from '../services/guestInvites';

/**
 * Guest camera page (Phase 2, item 9).
 *
 * Join flow:
 *  1. The invite link carries `?invite=<token>` — a time-boxed, server-signed
 *     token. It is verified with the server before the camera is even
 *     requested; an expired or forged token stops here with an explanation.
 *     A bare `/guest/:roomId` link (no token) still joins — the legacy shape.
 *  2. The guest requests admission and waits in the waiting room until the
 *     director admits them. No media flows before admission.
 *  3. Once live, the director may ask the phone to flip/mute — but only
 *     while the guest leaves "Allow director control" on. The guest can
 *     revoke that permission at any time.
 */
const GuestPage: React.FC = () => {
  const { roomId } = useParams<{ roomId: string }>();
  const [searchParams] = useSearchParams();
  const inviteToken = searchParams.get('invite') ?? undefined;
  const videoRef = useRef<HTMLVideoElement>(null);
  const guestRef = useRef<GuestClientService | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [status, setStatus] = useState<
    'idle' | 'verifying' | 'waiting' | 'connecting' | 'live' | 'error' | 'left' | 'denied'
  >('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [isMuted, setIsMuted] = useState(false);
  const [isCamOff, setIsCamOff] = useState(false);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [remoteControlAllowed, setRemoteControlAllowed] = useState(true);

  const getStream = async (facing: 'user' | 'environment') => {
    return navigator.mediaDevices.getUserMedia({
      video: { facingMode: facing },
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  };

  const join = async () => {
    if (!roomId) return;
    // 1. Verify the expiring invite before asking for the camera.
    if (inviteToken) {
      setStatus('verifying');
      const check = await verifyGuestInvite(inviteToken);
      if (!check.valid) {
        setStatus('error');
        setErrorMsg(
          check.reason === 'expired'
            ? 'This invite link has expired. Ask the director for a fresh one.'
            : check.reason === 'unreachable'
              ? 'Could not verify this invite (server unreachable). Check your connection and try again.'
              : 'This invite link is not valid. Ask the director for a fresh one.',
        );
        return;
      }
    }
    setStatus('connecting');
    try {
      const stream = await getStream(facingMode);
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.muted = true;
      }

      const guest = new GuestClientService(roomId, 'Guest');
      guest.setRemoteControlAllowed(remoteControlAllowed);
      guestRef.current = guest;
      // 2. join() requests admission and resolves only once the director
      // admits; while it pends we show the waiting room.
      setStatus('waiting');
      await guest.join(stream, { inviteToken });
      setStatus('live');
    } catch (err: any) {
      const message = err?.message || 'Failed to connect';
      if (/denied/i.test(message)) {
        setStatus('denied');
      } else {
        setStatus('error');
      }
      setErrorMsg(message);
    }
  };

  const leave = () => {
    guestRef.current?.leave();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setStatus('left');
  };

  const toggleMic = () => {
    streamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = isMuted;
    });
    setIsMuted((m) => !m);
  };

  const toggleCam = () => {
    streamRef.current?.getVideoTracks().forEach((t) => {
      t.enabled = isCamOff;
    });
    setIsCamOff((c) => !c);
  };

  const flipCamera = async () => {
    if (!streamRef.current || status !== 'live') return;
    const flipped = await guestRef.current?.flipCamera();
    if (flipped) {
      setFacingMode((f) => (f === 'user' ? 'environment' : 'user'));
      // The service swapped the video track into a new MediaStream; rebind
      // the preview and the local controls to it.
      const current = guestRef.current?.getStream();
      if (current) {
        streamRef.current = current;
        if (videoRef.current) videoRef.current.srcObject = current;
      }
    }
  };

  const toggleRemoteControl = () => {
    const next = !remoteControlAllowed;
    setRemoteControlAllowed(next);
    guestRef.current?.setRemoteControlAllowed(next);
  };

  useEffect(() => {
    return () => {
      guestRef.current?.leave();
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="min-h-screen bg-black flex flex-col items-center justify-center text-white p-4">
      {/* Video preview */}
      <div className="w-full max-w-sm aspect-video bg-gray-900 rounded-xl overflow-hidden mb-6 relative">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover"
          style={{ transform: facingMode === 'user' ? 'scaleX(-1)' : 'none' }}
        />
        {status === 'live' && (
          <div className="absolute top-3 left-3 flex items-center gap-1.5 bg-red-600 rounded-full px-3 py-1 text-xs font-bold">
            <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
            LIVE
          </div>
        )}
        {isCamOff && (
          <div className="absolute inset-0 flex items-center justify-center bg-gray-900">
            <CameraOff className="text-gray-500" size={48} />
          </div>
        )}
      </div>

      {/* Status */}
      <p className="text-sm text-gray-400 mb-6 text-center">
        {status === 'idle' && `Room: ${roomId}`}
        {status === 'verifying' && 'Checking your invite…'}
        {status === 'waiting' && 'Waiting for the director to let you in…'}
        {status === 'connecting' && 'Connecting to stream…'}
        {status === 'live' && 'You are live as a guest camera'}
        {status === 'left' && 'You have left the stream'}
        {status === 'denied' && 'The director did not admit you to this stream.'}
        {status === 'error' && `Error: ${errorMsg}`}
      </p>

      {/* Remote-control permission — the guest decides, not the director */}
      {(status === 'idle' || status === 'live') && (
        <button
          onClick={toggleRemoteControl}
          className={`mb-6 flex items-center gap-2 px-4 py-2 rounded-full text-sm ${
            remoteControlAllowed ? 'bg-gray-800 text-gray-200' : 'bg-yellow-900/60 text-yellow-200'
          }`}
        >
          <ShieldCheck size={16} />
          {remoteControlAllowed
            ? 'Director can flip / mute my camera'
            : 'Director control off — tap to allow'}
        </button>
      )}

      {/* Controls */}
      {status === 'idle' && (
        <button
          onClick={join}
          className="px-8 py-3 bg-red-600 hover:bg-red-500 rounded-full text-white font-bold text-lg"
        >
          Join as Camera
        </button>
      )}

      {status === 'live' && (
        <div className="flex items-center gap-4">
          <button
            onClick={toggleMic}
            className={`p-4 rounded-full ${isMuted ? 'bg-red-600' : 'bg-gray-700'}`}
            title={isMuted ? 'Unmute mic' : 'Mute mic'}
          >
            {isMuted ? <MicOff size={24} /> : <Mic size={24} />}
          </button>
          <button
            onClick={toggleCam}
            className={`p-4 rounded-full ${isCamOff ? 'bg-red-600' : 'bg-gray-700'}`}
            title={isCamOff ? 'Turn camera on' : 'Turn camera off'}
          >
            {isCamOff ? <CameraOff size={24} /> : <Camera size={24} />}
          </button>
          <button
            onClick={flipCamera}
            className="p-4 rounded-full bg-gray-700"
            title="Flip camera"
          >
            <RefreshCw size={24} />
          </button>
          <button
            onClick={leave}
            className="p-4 rounded-full bg-red-700 hover:bg-red-600"
            title="Leave stream"
          >
            <PhoneOff size={24} />
          </button>
        </div>
      )}

      {(status === 'left' || status === 'error' || status === 'denied') && (
        <button
          onClick={() => setStatus('idle')}
          className="px-6 py-2 bg-gray-700 rounded-full text-white"
        >
          Try again
        </button>
      )}

      {(status === 'connecting' || status === 'verifying' || status === 'waiting') && (
        <div className="w-8 h-8 border-4 border-red-500 border-t-transparent rounded-full animate-spin" />
      )}
    </div>
  );
};

export default GuestPage;
