/**
 * Shared Web Audio Chime & Vibration Helper for /waiter & /kitchen-in Portals.
 * Unlocks AudioContext cleanly on the first user PIN tap / button gesture.
 */

let sharedAudioCtx = null;

function getCtx() {
  if (typeof window === 'undefined') return null;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new AudioCtor();
    } catch {
      return null;
    }
  }
  return sharedAudioCtx;
}

export async function unlockPortalAudio() {
  const ctx = getCtx();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return ctx.state === 'running';
  } catch {
    return false;
  }
}

function playTone(ctx, freq, startOffset, duration, gainPeak = 0.22, type = 'sine') {
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const startAt = ctx.currentTime + startOffset;
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startAt);
    gain.gain.setValueAtTime(0.001, startAt);
    gain.gain.exponentialRampToValueAtTime(gainPeak, startAt + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, startAt + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startAt);
    osc.stop(startAt + duration + 0.02);
  } catch {}
}

/** Crisp double-chime + vibration when a dish is Ready for pickup */
export function playWaiterReadyDoubleChime() {
  const ctx = getCtx();
  if (ctx) {
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    playTone(ctx, 880, 0, 0.18, 0.24, 'triangle');
    playTone(ctx, 1174.66, 0.19, 0.28, 0.26, 'triangle');
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([250, 120, 250]);
    } catch {}
  }
}

/** High-attention kitchen bell triple chime for new tickets or round add-ons */
export function playKitchenTicketChime() {
  const ctx = getCtx();
  if (ctx) {
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    playTone(ctx, 659.25, 0, 0.16, 0.24, 'sine');
    playTone(ctx, 880, 0.15, 0.16, 0.24, 'sine');
    playTone(ctx, 1046.5, 0.31, 0.3, 0.28, 'sine');
  }
}

/** Distinct urgent descending dual-buzzer + vibration when a Dine-In item is CANCELLED */
export function playKitchenCancelAlarm() {
  const ctx = getCtx();
  if (ctx) {
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    playTone(ctx, 587.33, 0, 0.18, 0.26, 'sawtooth');
    playTone(ctx, 440, 0.19, 0.2, 0.28, 'sawtooth');
    playTone(ctx, 329.63, 0.4, 0.32, 0.3, 'sawtooth');
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([300, 100, 300]);
    } catch {}
  }
}
