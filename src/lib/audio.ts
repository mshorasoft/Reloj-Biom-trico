import type { PunchType } from '../types';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  gainPeak: number,
  type: OscillatorType = 'sine'
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, ctx.currentTime + startOffset);

  gain.gain.setValueAtTime(0.0001, ctx.currentTime + startOffset);
  gain.gain.exponentialRampToValueAtTime(gainPeak, ctx.currentTime + startOffset + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + startOffset + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(ctx.currentTime + startOffset);
  osc.stop(ctx.currentTime + startOffset + duration + 0.02);
}

export function playPunchChime(type: PunchType) {
  const ctx = getAudioContext();
  if (!ctx) return;

  if (type === 'INGRESO') {
    // Ascending harmonious confirmation chime
    playTone(ctx, 587.33, 0, 0.16, 0.14, 'triangle'); // D5
    playTone(ctx, 880.0, 0.11, 0.28, 0.14, 'triangle'); // A5
  } else {
    // Warm descending farewell chime
    playTone(ctx, 659.25, 0, 0.16, 0.13, 'triangle'); // E5
    playTone(ctx, 440.0, 0.12, 0.3, 0.13, 'triangle'); // A4
  }
}

export function playWarningTone() {
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 220, 0, 0.12, 0.08, 'sine');
  playTone(ctx, 185, 0.14, 0.16, 0.08, 'sine');
}

export function playSampleCapturedChime() {
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 523.25, 0, 0.09, 0.1, 'sine'); // C5
  playTone(ctx, 783.99, 0.07, 0.16, 0.11, 'triangle'); // G5
}

export function getSpanishVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const all = window.speechSynthesis.getVoices();
  const spanish = all.filter((v) => v.lang.toLowerCase().startsWith('es'));
  return spanish.length > 0 ? spanish : all;
}

function speakSpanishText(text: string, preferredVoiceName = '', rate = 1.02) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'es-AR';
    utterance.rate = rate;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    const voices = window.speechSynthesis.getVoices();
    if (preferredVoiceName) {
      const match = voices.find(
        (v) => v.name === preferredVoiceName || v.voiceURI === preferredVoiceName
      );
      if (match) {
        utterance.voice = match;
        utterance.lang = match.lang;
      }
    } else {
      const preferredOrder = ['es-ar', 'es-uy', 'es-mx', 'es-es', 'es-us', 'es'];
      for (const prefix of preferredOrder) {
        const match = voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
        if (match) {
          utterance.voice = match;
          utterance.lang = match.lang;
          break;
        }
      }
    }

    window.speechSynthesis.speak(utterance);
  } catch {
    // Ignore speech synthesis errors on restricted platforms
  }
}

export function speakPunchAnnouncement(
  type: PunchType,
  employeeName: string,
  preferredVoiceName = ''
) {
  const firstName = employeeName.trim().split(/\s+/).slice(0, 2).join(' ');
  const message =
    type === 'INGRESO'
      ? `Ingreso registrado, ${firstName}`
      : `Salida registrada, ${firstName}`;
  speakSpanishText(message, preferredVoiceName, 1.02);
}

export function speakEnrollmentPrompt(message: string, preferredVoiceName = '') {
  speakSpanishText(message, preferredVoiceName, 1.05);
}

export function unlockAudio() {
  getAudioContext();
}
