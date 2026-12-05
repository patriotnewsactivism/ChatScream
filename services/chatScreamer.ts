// ChatScream - Chat Screamer Donation Alert Service
// This handles donation-triggered alerts with scaling visual/audio effects

import { getScreamTier, ScreamTier } from './stripe';

export interface ScreamAlert {
  id: string;
  donorName: string;
  amount: number;
  message: string;
  tier: ScreamTier;
  timestamp: Date;
  streamerId: string;
  processed: boolean;
}

export interface ScreamSettings {
  enabled: boolean;
  minimumAmount: number;
  customSounds: {
    standard: string | null;
    loud: string | null;
    maximum: string | null;
  };
  customAnimations: {
    standard: string | null;
    loud: string | null;
    maximum: string | null;
  };
  ttsVoice: string;
  ttsSpeed: number;
  alertPosition: 'top' | 'center' | 'bottom';
  showAmount: boolean;
  profanityFilter: boolean;
  /** Alert intensity scales duration, volume, and animation punch. */
  alertIntensity: 'calm' | 'standard' | 'high';
  /** 'auto' airs paid screams on arrival; 'review' holds them for the director. */
  moderationMode: 'auto' | 'review';
  /** Emergency mute: while true, no alert airs or sounds, even approved ones. */
  emergencyMuted: boolean;
}

export const DEFAULT_SCREAM_SETTINGS: ScreamSettings = {
  enabled: true,
  minimumAmount: 5,
  customSounds: {
    standard: null,
    loud: null,
    maximum: null,
  },
  customAnimations: {
    standard: null,
    loud: null,
    maximum: null,
  },
  ttsVoice: 'en-US-Standard-D',
  ttsSpeed: 1.0,
  alertPosition: 'center',
  showAmount: true,
  profanityFilter: true,
  alertIntensity: 'standard',
  moderationMode: 'auto',
  emergencyMuted: false,
};

/**
 * Scale a scream alert's effects to the creator's chosen intensity.
 * Returns a new alert (the tier id, amount, and donor are unchanged);
 * only the presentation effects are scaled.
 *
 * - calm: shorter, quieter, no fullscreen/shake — a bad night stays watchable.
 * - standard: the tier as configured.
 * - high: longer, louder, one step up the animation/overlay ladder.
 */
export const applyAlertIntensity = (
  alert: ScreamAlert,
  intensity: ScreamSettings['alertIntensity'],
): ScreamAlert => {
  if (intensity === 'standard') return alert;
  const effects = { ...alert.tier.effects };

  if (intensity === 'calm') {
    effects.duration = Math.max(3, Math.round(effects.duration * 0.6));
    effects.volume = Math.round(effects.volume * 0.5);
    if (effects.animation === 'explode') effects.animation = 'bounce';
    else if (effects.animation === 'shake') effects.animation = 'fade';
    if (effects.overlay === 'fullscreen') effects.overlay = 'medium';
    else if (effects.overlay === 'large') effects.overlay = 'medium';
  } else {
    effects.duration = Math.min(30, Math.round(effects.duration * 1.5));
    effects.volume = Math.min(100, Math.round(effects.volume * 1.25));
    if (effects.animation === 'fade') effects.animation = 'bounce';
    else if (effects.animation === 'bounce') effects.animation = 'shake';
    if (effects.overlay === 'small') effects.overlay = 'medium';
    else if (effects.overlay === 'medium') effects.overlay = 'large';
  }

  return { ...alert, tier: { ...alert.tier, effects } };
};

// Create a new scream alert from donation
export const createScreamAlert = (
  donorName: string,
  amount: number,
  message: string,
  streamerId: string
): ScreamAlert | null => {
  const tier = getScreamTier(amount);

  if (!tier) {
    console.log('Donation amount too low for scream alert:', amount);
    return null;
  }

  return {
    id: `scream_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
    donorName,
    amount,
    message,
    tier,
    timestamp: new Date(),
    streamerId,
    processed: false,
  };
};

// Get CSS classes for scream overlay based on tier
export const getScreamOverlayClasses = (tier: ScreamTier): string => {
  const baseClasses = 'fixed z-50 flex items-center justify-center transition-all duration-500';

  switch (tier.effects.overlay) {
    case 'small':
      return `${baseClasses} bottom-8 right-8 max-w-md`;
    case 'medium':
      return `${baseClasses} bottom-1/4 left-1/2 -translate-x-1/2 max-w-lg`;
    case 'large':
      return `${baseClasses} inset-x-8 bottom-1/4 top-1/4`;
    case 'fullscreen':
      return `${baseClasses} inset-0 bg-gradient-to-br from-red-600/90 to-pink-600/90 backdrop-blur-sm`;
    default:
      return baseClasses;
  }
};

// Get animation classes based on tier
export const getScreamAnimationClasses = (tier: ScreamTier): string => {
  switch (tier.effects.animation) {
    case 'fade':
      return 'animate-fade-in';
    case 'bounce':
      return 'animate-bounce';
    case 'shake':
      return 'animate-shake';
    case 'explode':
      return 'animate-scream';
    default:
      return 'animate-fade-in';
  }
};

// Get gradient colors based on tier
export const getScreamGradient = (tier: ScreamTier): string => {
  switch (tier.id) {
    case 'standard':
      return 'from-green-500 to-emerald-500';
    case 'loud':
      return 'from-yellow-500 to-orange-500';
    case 'maximum':
      return 'from-red-500 to-pink-500';
    default:
      return 'from-brand-500 to-brand-600';
  }
};

// Generate TTS audio for scream message
export const generateScreamTTS = async (
  message: string,
  voice: string = 'en-US-Standard-D',
  speed: number = 1.0
): Promise<string | null> => {
  // In production, this would call a TTS API (Google Cloud TTS, Amazon Polly, etc.)
  // For now, we'll use the browser's built-in speech synthesis

  if ('speechSynthesis' in window) {
    return new Promise((resolve) => {
      const utterance = new SpeechSynthesisUtterance(message);
      utterance.rate = speed;
      utterance.onend = () => resolve('success');
      utterance.onerror = () => resolve(null);
      speechSynthesis.speak(utterance);
    });
  }

  return null;
};

// Synthesise an alert tone using Web Audio API (no file needed)
const playSynthTone = (frequency: number, gainValue: number, durationSec: number): void => {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = 'sine';
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(gainValue, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationSec);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + durationSec);
    osc.onended = () => ctx.close();
  } catch (err) {
    console.warn('Synth tone error:', err);
  }
};

// Play scream sound effect based on tier
export const playScreamSound = (tier: ScreamTier, customSound?: string | null): void => {
  const defaultSounds = {
    standard: '/sounds/scream-standard.mp3',
    loud: '/sounds/scream-loud.mp3',
    maximum: '/sounds/scream-maximum.mp3',
  };

  const soundUrl = customSound || defaultSounds[tier.id as keyof typeof defaultSounds];
  const volume = tier.effects.volume / 100;

  if (soundUrl) {
    const audio = new Audio(soundUrl);
    audio.volume = volume;
    audio.play().catch(() => {
      // File doesn't exist — fall back to synthesised tone
      const toneMap: Record<string, [number, number, number]> = {
        standard: [880, volume * 0.5, 0.6],   // A5 short ding
        loud:     [660, volume * 0.7, 1.0],   // E5 medium ding
        maximum:  [440, volume * 0.9, 1.8],   // A4 long boom
      };
      const params = toneMap[tier.id] ?? toneMap.standard;
      playSynthTone(...params);
    });
  } else {
    const toneMap: Record<string, [number, number, number]> = {
      standard: [880, volume * 0.5, 0.6],
      loud:     [660, volume * 0.7, 1.0],
      maximum:  [440, volume * 0.9, 1.8],
    };
    const params = toneMap[tier.id] ?? toneMap.standard;
    playSynthTone(...params);
  }
};

// Filter profanity from message (basic implementation)
export const filterProfanity = (message: string): string => {
  const profanityList = ['fuck', 'shit', 'ass', 'bitch', 'damn', 'crap'];
  let filtered = message.toLowerCase();

  profanityList.forEach(word => {
    const regex = new RegExp(word, 'gi');
    filtered = filtered.replace(regex, '*'.repeat(word.length));
  });

  return filtered;
};

// Format scream alert for display
export const formatScreamDisplay = (alert: ScreamAlert, settings: ScreamSettings): {
  displayName: string;
  displayAmount: string;
  displayMessage: string;
  tierName: string;
} => {
  let displayMessage = alert.message;

  if (settings.profanityFilter) {
    displayMessage = filterProfanity(displayMessage);
  }

  return {
    displayName: alert.donorName,
    displayAmount: settings.showAmount ? `$${alert.amount.toFixed(2)}` : '',
    displayMessage,
    tierName: alert.tier.name,
  };
};

// Calculate scream duration based on tier and message length
export const calculateScreamDuration = (tier: ScreamTier, messageLength: number): number => {
  const baseDuration = tier.effects.duration * 1000; // Convert to ms
  const extraTimePerChar = 50; // 50ms per character for TTS
  const maxExtra = 10000; // Max 10 seconds extra

  const extra = Math.min(messageLength * extraTimePerChar, maxExtra);

  return baseDuration + extra;
};

// Export types for use in components
export type { ScreamTier };
