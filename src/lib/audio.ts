type UnlockListener = (unlocked: boolean) => void;

export type SoundProfileId =
  | 'campainha'
  | 'telefone'
  | 'cristal'
  | 'turbo'
  | 'melodia'
  | 'digital';

export interface SoundProfileMeta {
  id: SoundProfileId;
  name: string;
  description: string;
}

export const SOUND_PROFILES: SoundProfileMeta[] = [
  {
    id: 'campainha',
    name: 'Campainha Clássica',
    description: 'Acorde suave crescente (tradicional)',
  },
  {
    id: 'telefone',
    name: 'Telefone Retrô',
    description: 'Toque tremido de telefone fixo antigo',
  },
  {
    id: 'cristal',
    name: 'Sino Cristal',
    description: 'Arpejo agudo e brilhante de sino',
  },
  {
    id: 'turbo',
    name: 'Alerta Turbo',
    description: 'Pulso duplo forte para locais barulhentos',
  },
  {
    id: 'melodia',
    name: 'Melodia Suave',
    description: 'Sequência alegre estilo marimba',
  },
  {
    id: 'digital',
    name: 'Bip Digital',
    description: 'Toque moderno e rápido em três bips',
  },
];

const SOUND_PROFILE_IDS = new Set<SoundProfileId>(SOUND_PROFILES.map((p) => p.id));

function normalizeCompanyKey(companyKey?: string | null): string {
  return String(companyKey || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
}

function getSoundStorageKey(companyKey: string): string {
  return `atendepro_sound_profile_${normalizeCompanyKey(companyKey) || 'default'}`;
}

/**
 * Deterministic hash so different stores automatically get different
 * default ringtones out of the box on the very first visit.
 */
export function getDefaultSoundProfileForCompany(companyKey?: string | null): SoundProfileId {
  const key = normalizeCompanyKey(companyKey);
  if (!key) return 'campainha';
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const idx = Math.abs(hash) % SOUND_PROFILES.length;
  return SOUND_PROFILES[idx].id;
}

export function getSavedSoundProfileForCompany(companyKey?: string | null): SoundProfileId {
  const key = normalizeCompanyKey(companyKey);
  if (typeof window !== 'undefined' && key) {
    try {
      const saved = localStorage.getItem(getSoundStorageKey(key)) as SoundProfileId | null;
      if (saved && SOUND_PROFILE_IDS.has(saved)) {
        return saved;
      }
    } catch (e) {}
  }
  return getDefaultSoundProfileForCompany(key);
}

export function saveSoundProfileForCompany(companyKey: string, profileId: SoundProfileId): void {
  const key = normalizeCompanyKey(companyKey);
  if (typeof window === 'undefined' || !key) return;
  try {
    localStorage.setItem(getSoundStorageKey(key), profileId);
  } catch (e) {}
}

function playOscTone(
  ctx: AudioContext,
  startTime: number,
  duration: number,
  freq: number,
  type: OscillatorType,
  peakGain: number,
  endFreq?: number
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, startTime);
  if (endFreq !== undefined && endFreq !== freq) {
    osc.frequency.exponentialRampToValueAtTime(endFreq, startTime + duration * 0.85);
  }
  gain.gain.setValueAtTime(0.001, startTime);
  gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.025, duration * 0.25));
  gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startTime);
  osc.stop(startTime + duration + 0.03);
}

function addWavTone(
  t: number,
  start: number,
  dur: number,
  f1: number,
  f2: number | null,
  amp: number,
  shape: 'sine' | 'tri' | 'sq' = 'sine',
  tremoloHz = 0
): number {
  if (t < start || t > start + dur) return 0;
  const localT = t - start;
  const env = Math.min(1, localT / 0.015) * Math.exp(-3.2 * (localT / dur));
  const mod = tremoloHz > 0 ? 0.65 + 0.35 * Math.sin(2 * Math.PI * tremoloHz * localT) : 1;

  const wave = (freq: number) => {
    const phase = 2 * Math.PI * freq * localT;
    if (shape === 'sq') {
      return Math.tanh(2.4 * Math.sin(phase)) * 0.72;
    }
    if (shape === 'tri') {
      return (2 / Math.PI) * Math.asin(Math.sin(phase));
    }
    return Math.sin(phase);
  };

  let s = wave(f1);
  if (f2 !== null) {
    s += 0.52 * wave(f2);
  }
  return s * amp * env * mod;
}

function renderProfileLoopWav(profileId: SoundProfileId, t: number): number {
  switch (profileId) {
    case 'telefone': {
      // Classic trilled retro telephone ring (two bursts)
      let s = 0;
      const inBurst1 = t >= 0.0 && t <= 0.55;
      const inBurst2 = t >= 0.72 && t <= 1.27;
      if (inBurst1 || inBurst2) {
        const trill = Math.sin(2 * Math.PI * 18 * t) >= 0 ? 1 : 0.3;
        s += (Math.sin(2 * Math.PI * 840 * t) + 0.65 * Math.sin(2 * Math.PI * 1050 * t)) * 0.36 * trill;
        s += 0.2 * Math.sin(2 * Math.PI * 440 * t);
      }
      return s;
    }
    case 'cristal': {
      // Sparkling high bell arpeggio
      return (
        addWavTone(t, 0.0, 0.42, 1046.5, 2093.0, 0.34, 'sine') +
        addWavTone(t, 0.13, 0.42, 1318.51, 2637.02, 0.34, 'sine') +
        addWavTone(t, 0.26, 0.48, 1567.98, 3135.96, 0.36, 'sine') +
        addWavTone(t, 0.42, 0.78, 2093.0, 3135.96, 0.38, 'sine')
      );
    }
    case 'turbo': {
      // Urgent bold double-pulse alert
      return (
        addWavTone(t, 0.0, 0.24, 880, 1174.66, 0.46, 'sq') +
        addWavTone(t, 0.28, 0.24, 1174.66, 1567.98, 0.48, 'sq') +
        addWavTone(t, 0.72, 0.24, 880, 1174.66, 0.46, 'sq') +
        addWavTone(t, 1.0, 0.32, 1396.91, 1760.0, 0.50, 'sq')
      );
    }
    case 'melodia': {
      // Warm cheerful marimba motif
      return (
        addWavTone(t, 0.0, 0.26, 783.99, 1567.98, 0.40, 'tri') +
        addWavTone(t, 0.22, 0.26, 659.25, 1318.51, 0.38, 'tri') +
        addWavTone(t, 0.44, 0.28, 880.0, 1760.0, 0.42, 'tri') +
        addWavTone(t, 0.68, 0.58, 1174.66, 1760.0, 0.44, 'sine')
      );
    }
    case 'digital': {
      // Crisp 3-blip modern notification
      return (
        addWavTone(t, 0.0, 0.14, 587.33, 1174.66, 0.40, 'sq') +
        addWavTone(t, 0.17, 0.14, 739.99, 1479.98, 0.42, 'sq') +
        addWavTone(t, 0.34, 0.18, 880.0, 1760.0, 0.44, 'sq') +
        addWavTone(t, 0.62, 0.32, 1174.66, 1760.0, 0.40, 'tri')
      );
    }
    case 'campainha':
    default: {
      return (
        addWavTone(t, 0.0, 0.34, 659.25, 987.77, 0.45, 'sine') +
        addWavTone(t, 0.16, 0.38, 830.61, 1318.51, 0.48, 'sine') +
        addWavTone(t, 0.32, 0.62, 987.77, 1661.22, 0.52, 'sine') +
        addWavTone(t, 0.95, 0.30, 880.0, 1318.51, 0.42, 'sine')
      );
    }
  }
}

function renderProfileShortWav(profileId: SoundProfileId, t: number): number {
  switch (profileId) {
    case 'telefone':
      return addWavTone(t, 0.0, 0.22, 840, 1050, 0.42, 'sine', 18) + addWavTone(t, 0.28, 0.24, 960, 1200, 0.42, 'sine', 18);
    case 'cristal':
      return addWavTone(t, 0.0, 0.25, 1318.51, 2637.02, 0.36, 'sine') + addWavTone(t, 0.11, 0.42, 2093.0, 3135.96, 0.38, 'sine');
    case 'turbo':
      return addWavTone(t, 0.0, 0.16, 880, 1174.66, 0.44, 'sq') + addWavTone(t, 0.19, 0.22, 1318.51, 1567.98, 0.46, 'sq');
    case 'melodia':
      return addWavTone(t, 0.0, 0.20, 783.99, null, 0.46, 'tri') + addWavTone(t, 0.14, 0.34, 1174.66, 1760.0, 0.46, 'sine');
    case 'digital':
      return addWavTone(t, 0.0, 0.11, 739.99, null, 0.44, 'sq') + addWavTone(t, 0.14, 0.20, 1174.66, null, 0.46, 'sq');
    case 'campainha':
    default:
      return addWavTone(t, 0.0, 0.28, 698.46, null, 0.55, 'sine') + addWavTone(t, 0.12, 0.46, 987.77, null, 0.62, 'sine');
  }
}

function getProfileVibratePattern(profileId: SoundProfileId): number[] {
  switch (profileId) {
    case 'telefone':
      return [500, 150, 500, 450];
    case 'cristal':
      return [120, 80, 120, 80, 260];
    case 'turbo':
      return [280, 90, 280, 90, 280, 90, 600];
    case 'melodia':
      return [180, 100, 260, 100, 360];
    case 'digital':
      return [90, 70, 90, 70, 90, 220];
    case 'campainha':
    default:
      return [450, 200, 450, 200, 700];
  }
}

class CRMAlarm {
  private audioCtx: AudioContext | null = null;
  private intervalId: any = null;
  private vibrateIntervalId: any = null;
  private isPlaying = false;
  private isMuted = false;
  private audioCtxUnlocked = false;
  private htmlLoopUnlocked = false;
  private htmlShortUnlocked = false;
  private unlockInFlight = false;
  private htmlLoopAudio: HTMLAudioElement | null = null;
  private htmlShortAudio: HTMLAudioElement | null = null;
  private loopUrlCache: Map<SoundProfileId, string> = new Map();
  private shortUrlCache: Map<SoundProfileId, string> = new Map();
  private activeProfileId: SoundProfileId = 'campainha';
  private activeCompanyKey = '';
  private wakeLockSentinel: any = null;
  private keepAwakeDesired = false;
  private unlockListeners: Set<UnlockListener> = new Set();

  public isMobile(): boolean {
    if (typeof navigator === 'undefined') return false;
    return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
  }

  public getSoundProfile(): SoundProfileId {
    return this.activeProfileId;
  }

  public setCompanyContext(companyKey?: string | null): SoundProfileId {
    const normalized = normalizeCompanyKey(companyKey);
    this.activeCompanyKey = normalized;
    const resolved = getSavedSoundProfileForCompany(normalized);
    this.applyProfile(resolved);
    return resolved;
  }

  public setSoundProfile(profileId: SoundProfileId, companyKey?: string | null): void {
    const validId: SoundProfileId = SOUND_PROFILE_IDS.has(profileId) ? profileId : 'campainha';
    const targetCompany = normalizeCompanyKey(companyKey) || this.activeCompanyKey;
    if (targetCompany) {
      this.activeCompanyKey = targetCompany;
      saveSoundProfileForCompany(targetCompany, validId);
    }
    this.applyProfile(validId);
  }

  private applyProfile(profileId: SoundProfileId) {
    if (this.activeProfileId === profileId && this.htmlLoopAudio && this.htmlShortAudio) {
      return;
    }
    this.activeProfileId = profileId;

    const loopUrl = this.getLoopWavUrl(profileId);
    if (this.htmlLoopAudio && loopUrl && this.htmlLoopAudio.src !== loopUrl) {
      const wasPlaying = !this.htmlLoopAudio.paused;
      this.htmlLoopAudio.src = loopUrl;
      this.htmlLoopAudio.load();
      if (wasPlaying && this.isPlaying && !this.isMuted) {
        this.htmlLoopAudio.play().catch(() => {});
      }
    }

    const shortUrl = this.getShortWavUrl(profileId);
    if (this.htmlShortAudio && shortUrl && this.htmlShortAudio.src !== shortUrl) {
      this.htmlShortAudio.src = shortUrl;
      this.htmlShortAudio.load();
    }
  }

  private notifyUnlockListeners() {
    const ready = this.isAudioReady();
    this.unlockListeners.forEach((cb) => {
      try {
        cb(ready);
      } catch (e) {}
    });
  }

  public subscribeUnlock(listener: UnlockListener): () => void {
    this.unlockListeners.add(listener);
    return () => {
      this.unlockListeners.delete(listener);
    };
  }

  public isAudioReady(): boolean {
    if (this.isMobile()) {
      return this.htmlLoopUnlocked || this.audioCtxUnlocked;
    }
    return this.audioCtxUnlocked || (Boolean(this.audioCtx) && this.audioCtx!.state === 'running');
  }

  private bufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const sub = bytes.subarray(i, i + chunkSize);
      binary += String.fromCharCode.apply(null, Array.from(sub));
    }
    return btoa(binary);
  }

  private createWavDataUrl(durationSec: number, renderSample: (t: number) => number): string | null {
    if (typeof window === 'undefined' || typeof btoa === 'undefined') return null;
    try {
      const sampleRate = 16000;
      const numSamples = Math.floor(sampleRate * durationSec);
      const dataSize = numSamples * 2;
      const buffer = new ArrayBuffer(44 + dataSize);
      const view = new DataView(buffer);

      const writeStr = (offset: number, str: string) => {
        for (let i = 0; i < str.length; i++) {
          view.setUint8(offset + i, str.charCodeAt(i));
        }
      };

      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + dataSize, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, 'data');
      view.setUint32(40, dataSize, true);

      for (let i = 0; i < numSamples; i++) {
        const t = i / sampleRate;
        const val = Math.max(-1, Math.min(1, renderSample(t)));
        view.setInt16(44 + i * 2, val < 0 ? val * 0x8000 : val * 0x7fff, true);
      }

      return `data:audio/wav;base64,${this.bufferToBase64(buffer)}`;
    } catch (e) {
      return null;
    }
  }

  private getLoopWavUrl(profileId: SoundProfileId): string | null {
    const cached = this.loopUrlCache.get(profileId);
    if (cached) return cached;
    const url = this.createWavDataUrl(1.85, (t) => renderProfileLoopWav(profileId, t));
    if (url) this.loopUrlCache.set(profileId, url);
    return url;
  }

  private getShortWavUrl(profileId: SoundProfileId): string | null {
    const cached = this.shortUrlCache.get(profileId);
    if (cached) return cached;
    const url = this.createWavDataUrl(0.62, (t) => renderProfileShortWav(profileId, t));
    if (url) this.shortUrlCache.set(profileId, url);
    return url;
  }

  private ensureHtmlLoopAudio(): HTMLAudioElement | null {
    if (typeof Audio === 'undefined') return null;
    const url = this.getLoopWavUrl(this.activeProfileId);
    if (!url) return null;

    if (!this.htmlLoopAudio) {
      const el = new Audio(url);
      el.loop = true;
      el.preload = 'auto';
      el.volume = 1.0;
      this.htmlLoopAudio = el;
    } else if (this.htmlLoopAudio.src !== url) {
      this.htmlLoopAudio.src = url;
      this.htmlLoopAudio.load();
    }
    return this.htmlLoopAudio;
  }

  private ensureHtmlShortAudio(): HTMLAudioElement | null {
    if (typeof Audio === 'undefined') return null;
    const url = this.getShortWavUrl(this.activeProfileId);
    if (!url) return null;

    if (!this.htmlShortAudio) {
      const el = new Audio(url);
      el.preload = 'auto';
      el.volume = 1.0;
      this.htmlShortAudio = el;
    } else if (this.htmlShortAudio.src !== url) {
      this.htmlShortAudio.src = url;
      this.htmlShortAudio.load();
    }
    return this.htmlShortAudio;
  }

  private primeHtmlAudio(el: HTMLAudioElement | null, onDone: (ok: boolean) => void) {
    if (!el || this.isPlaying) {
      onDone(false);
      return;
    }
    try {
      const prevMuted = el.muted;
      el.muted = true;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (!this.isPlaying) {
              el.pause();
              el.currentTime = 0;
            }
            el.muted = prevMuted;
            onDone(true);
          })
          .catch(() => {
            el.muted = prevMuted;
            onDone(false);
          });
      } else {
        el.muted = prevMuted;
        onDone(false);
      }
    } catch (e) {
      onDone(false);
    }
  }

  constructor() {
    if (typeof window !== 'undefined') {
      const handleGestureUnlock = () => {
        if (this.audioCtxUnlocked && this.htmlLoopUnlocked && this.htmlShortUnlocked) {
          if (this.audioCtx && this.audioCtx.state === 'suspended') {
            this.audioCtx.resume().catch(() => {});
          }
          return;
        }
        this.unlock();
      };

      window.addEventListener('click', handleGestureUnlock, { passive: true });
      window.addEventListener('touchstart', handleGestureUnlock, { passive: true });
      window.addEventListener('touchend', handleGestureUnlock, { passive: true });
      window.addEventListener('pointerdown', handleGestureUnlock, { passive: true });
      window.addEventListener('keydown', handleGestureUnlock, { passive: true });

      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            if (this.keepAwakeDesired) {
              this.requestScreenWakeLock().catch(() => {});
            }
            if (this.isPlaying && !this.isMuted) {
              this.resumeIfPlaying();
            }
          }
        });
      }
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx
          .resume()
          .then(() => {
            if (this.audioCtx?.state === 'running' && !this.audioCtxUnlocked) {
              this.audioCtxUnlocked = true;
              this.notifyUnlockListeners();
            }
          })
          .catch(() => {});
      } else if (this.audioCtx.state === 'running' && !this.audioCtxUnlocked) {
        this.audioCtxUnlocked = true;
        this.notifyUnlockListeners();
      }
      return this.audioCtx;
    }

    try {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioContextClass) {
        this.audioCtx = new AudioContextClass();
        if (this.audioCtx.state === 'running') {
          this.audioCtxUnlocked = true;
        }
        return this.audioCtx;
      }
    } catch (e) {
      console.warn('Web Audio API not supported:', e);
    }
    return null;
  }

  public setMuted(muted: boolean) {
    this.isMuted = muted;
    if (muted) {
      this.stop();
    }
  }

  public getMuted() {
    return this.isMuted;
  }

  public getIsPlaying() {
    return this.isPlaying;
  }

  private playShortHtmlFallback() {
    const shortEl = this.ensureHtmlShortAudio();
    if (!shortEl) return;
    try {
      shortEl.muted = false;
      shortEl.volume = 1.0;
      shortEl.currentTime = 0;
      shortEl.play().catch(() => {});
    } catch (e) {}
  }

  private synthesizeRingPulse(ctx: AudioContext, profileId: SoundProfileId) {
    const t = ctx.currentTime;

    switch (profileId) {
      case 'telefone': {
        // Two classic trilled retro telephone ring bursts
        const offsets = [0, 0.72];
        offsets.forEach((base) => {
          for (let i = 0; i < 6; i++) {
            const st = t + base + i * 0.085;
            playOscTone(ctx, st, 0.075, i % 2 === 0 ? 840 : 980, 'triangle', 0.28);
            playOscTone(ctx, st, 0.075, i % 2 === 0 ? 1050 : 1220, 'sine', 0.22);
          }
        });
        break;
      }
      case 'cristal': {
        // Sparkling high bell arpeggio
        playOscTone(ctx, t, 0.42, 1046.5, 'sine', 0.26);
        playOscTone(ctx, t, 0.36, 2093.0, 'sine', 0.14);
        playOscTone(ctx, t + 0.13, 0.42, 1318.51, 'sine', 0.28);
        playOscTone(ctx, t + 0.13, 0.36, 2637.02, 'sine', 0.14);
        playOscTone(ctx, t + 0.26, 0.48, 1567.98, 'sine', 0.30);
        playOscTone(ctx, t + 0.42, 0.78, 2093.0, 'sine', 0.32);
        playOscTone(ctx, t + 0.42, 0.60, 3135.96, 'triangle', 0.12);
        break;
      }
      case 'turbo': {
        // Loud urgent double-pulse rising siren alert
        playOscTone(ctx, t, 0.24, 880, 'sawtooth', 0.18, 1174.66);
        playOscTone(ctx, t, 0.24, 880, 'square', 0.14, 1174.66);
        playOscTone(ctx, t + 0.28, 0.24, 1174.66, 'sawtooth', 0.20, 1567.98);
        playOscTone(ctx, t + 0.72, 0.24, 880, 'sawtooth', 0.18, 1174.66);
        playOscTone(ctx, t + 1.0, 0.34, 1396.91, 'square', 0.20, 1760.0);
        break;
      }
      case 'melodia': {
        // Warm cheerful marimba motif
        playOscTone(ctx, t, 0.26, 783.99, 'triangle', 0.30);
        playOscTone(ctx, t + 0.22, 0.26, 659.25, 'triangle', 0.28);
        playOscTone(ctx, t + 0.44, 0.28, 880.0, 'triangle', 0.32);
        playOscTone(ctx, t + 0.68, 0.56, 1174.66, 'sine', 0.34);
        playOscTone(ctx, t + 0.68, 0.40, 1760.0, 'triangle', 0.14);
        break;
      }
      case 'digital': {
        // Crisp 3-blip modern digital tone
        playOscTone(ctx, t, 0.14, 587.33, 'square', 0.15);
        playOscTone(ctx, t + 0.17, 0.14, 739.99, 'square', 0.17);
        playOscTone(ctx, t + 0.34, 0.16, 880.0, 'square', 0.19);
        playOscTone(ctx, t + 0.62, 0.34, 1174.66, 'triangle', 0.28, 1479.98);
        break;
      }
      case 'campainha':
      default: {
        // Classic warm rising triad chime
        playOscTone(ctx, t, 0.32, 659.25, 'sine', 0.28);
        playOscTone(ctx, t, 0.32, 987.77, 'triangle', 0.16);
        playOscTone(ctx, t + 0.16, 0.36, 830.61, 'sine', 0.32);
        playOscTone(ctx, t + 0.16, 0.36, 1318.51, 'triangle', 0.18);
        playOscTone(ctx, t + 0.32, 0.58, 987.77, 'sine', 0.36);
        playOscTone(ctx, t + 0.32, 0.58, 1661.22, 'triangle', 0.20);
        break;
      }
    }
  }

  private synthesizeShortChime(ctx: AudioContext, profileId: SoundProfileId, isReply: boolean) {
    const t = ctx.currentTime;
    const gainScale = isReply ? 0.85 : 1.0;

    switch (profileId) {
      case 'telefone':
        playOscTone(ctx, t, 0.16, isReply ? 700 : 840, 'triangle', 0.24 * gainScale);
        playOscTone(ctx, t + 0.12, 0.20, isReply ? 920 : 1120, 'sine', 0.26 * gainScale);
        break;
      case 'cristal':
        playOscTone(ctx, t, 0.24, isReply ? 1318.51 : 1567.98, 'sine', 0.22 * gainScale);
        playOscTone(ctx, t + 0.10, 0.38, isReply ? 1975.53 : 2093.0, 'sine', 0.24 * gainScale);
        break;
      case 'turbo':
        playOscTone(ctx, t, 0.13, isReply ? 660 : 880, 'square', 0.14 * gainScale);
        playOscTone(ctx, t + 0.11, 0.18, isReply ? 987.77 : 1318.51, 'square', 0.16 * gainScale);
        break;
      case 'melodia':
        playOscTone(ctx, t, 0.18, isReply ? 659.25 : 783.99, 'triangle', 0.26 * gainScale);
        playOscTone(ctx, t + 0.10, 0.28, isReply ? 987.77 : 1174.66, 'sine', 0.28 * gainScale);
        break;
      case 'digital':
        playOscTone(ctx, t, 0.10, isReply ? 587.33 : 739.99, 'square', 0.14 * gainScale);
        playOscTone(ctx, t + 0.09, 0.16, isReply ? 880.0 : 1174.66, 'triangle', 0.22 * gainScale);
        break;
      case 'campainha':
      default:
        if (isReply) {
          playOscTone(ctx, t, 0.14, 523.25, 'triangle', 0.22, 544);
          playOscTone(ctx, t + 0.09, 0.18, 698.46, 'triangle', 0.26, 726);
        } else {
          playOscTone(ctx, t, 0.26, 659.25, 'sine', 0.28, 783.99);
          playOscTone(ctx, t + 0.12, 0.42, 987.77, 'sine', 0.30);
        }
        break;
    }
  }

  /**
   * Plays a single preview of a specific sound profile (or the active one)
   * so the user can hear the exact ringtone immediately on desktop or mobile.
   */
  public playPreview(profileId?: SoundProfileId) {
    const targetProfile = profileId && SOUND_PROFILE_IDS.has(profileId) ? profileId : this.activeProfileId;

    if (this.isMobile()) {
      const url = this.getLoopWavUrl(targetProfile);
      if (url && typeof Audio !== 'undefined') {
        try {
          const previewEl = new Audio(url);
          previewEl.loop = false;
          previewEl.volume = 1.0;
          previewEl.play().catch(() => {});
        } catch (e) {}
      }
    }

    try {
      const ctx = this.ensureContext();
      if (!ctx) return;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      this.synthesizeRingPulse(ctx, targetProfile);
    } catch (e) {
      console.warn('Preview sound failed:', e);
    }

    try {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate(getProfileVibratePattern(targetProfile).slice(0, 3));
      }
    } catch (e) {}
  }

  /**
   * Plays a single alert chime matching the active store sound profile.
   */
  public playTestBeep() {
    if (this.isMuted) return;
    this.playPreview(this.activeProfileId);
  }

  /**
   * Plays a single instant message chime notification.
   */
  public playMessageChime() {
    if (this.isMuted) return;
    if (this.isMobile()) {
      this.playShortHtmlFallback();
    }
    try {
      const ctx = this.ensureContext();
      if (!ctx) return;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      this.synthesizeShortChime(ctx, this.activeProfileId, false);
    } catch (e) {
      console.warn('Chime failed:', e);
    }
  }

  private triggerRingPulse() {
    if (this.isMuted || !this.isPlaying) return;
    try {
      const currentCtx = this.ensureContext();
      if (!currentCtx) return;
      if (currentCtx.state === 'suspended') {
        currentCtx.resume().catch(() => {});
      }
      this.synthesizeRingPulse(currentCtx, this.activeProfileId);
    } catch (e) {
      console.error('Audio Synthesis Ring Error:', e);
    }
  }

  private tryStartMobileHtmlLoop() {
    const loopEl = this.ensureHtmlLoopAudio();
    if (!loopEl) return;
    loopEl.muted = false;
    loopEl.volume = 1.0;
    loopEl.loop = true;
    const playPromise = loopEl.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise
        .then(() => {
          if (!this.htmlLoopUnlocked) {
            this.htmlLoopUnlocked = true;
            this.notifyUnlockListeners();
          }
          try {
            if ('mediaSession' in navigator) {
              navigator.mediaSession.metadata = new MediaMetadata({
                title: '🔔 Novo Cliente Chamando',
                artist: 'Atendimento Ao Vivo',
                album: 'Alerta de Plantão',
              });
              navigator.mediaSession.playbackState = 'playing';
            }
          } catch (e) {}
        })
        .catch(() => {
          this.triggerRingPulse();
        });
    }
  }

  public resumeIfPlaying() {
    if (!this.isPlaying || this.isMuted) return;
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    if (this.isMobile()) {
      const loopEl = this.ensureHtmlLoopAudio();
      if (loopEl && loopEl.paused) {
        this.tryStartMobileHtmlLoop();
      }
      this.triggerRingPulse();
    } else {
      this.triggerRingPulse();
    }
  }

  /**
   * Starts a continuous, looping calling alert notification using the store's sound profile.
   */
  public start() {
    if (this.isMuted) return;
    if (this.isPlaying) {
      if (this.isMobile() && this.htmlLoopAudio && this.htmlLoopAudio.paused) {
        this.tryStartMobileHtmlLoop();
      }
      return;
    }
    this.isPlaying = true;

    try {
      this.ensureContext();

      if (this.isMobile()) {
        this.tryStartMobileHtmlLoop();
        this.triggerRingPulse();
      } else {
        this.triggerRingPulse();
      }

      if (this.intervalId) clearInterval(this.intervalId);
      this.intervalId = setInterval(() => {
        if (this.isMuted || !this.isPlaying) return;
        if (this.isMobile()) {
          if (this.htmlLoopAudio && this.htmlLoopAudio.paused) {
            this.tryStartMobileHtmlLoop();
          }
          if (!this.htmlLoopAudio || this.htmlLoopAudio.paused) {
            this.triggerRingPulse();
          }
        } else {
          this.triggerRingPulse();
        }
      }, 1850);
    } catch (err) {
      console.error('Could not trigger call sound synthesis:', err);
    }

    const pattern = getProfileVibratePattern(this.activeProfileId);
    const triggerPhoneVibrate = () => {
      try {
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          navigator.vibrate(pattern);
        }
      } catch (e) {}
    };
    triggerPhoneVibrate();
    if (this.vibrateIntervalId) clearInterval(this.vibrateIntervalId);
    this.vibrateIntervalId = setInterval(triggerPhoneVibrate, 1900);
  }

  public unlock() {
    if (this.unlockInFlight) return;
    this.unlockInFlight = true;

    try {
      const ctx = this.ensureContext();
      if (ctx) {
        if (ctx.state === 'suspended') {
          ctx
            .resume()
            .then(() => {
              this.audioCtxUnlocked = ctx.state === 'running';
              this.notifyUnlockListeners();
            })
            .catch(() => {});
        } else if (ctx.state === 'running') {
          this.audioCtxUnlocked = true;
          this.notifyUnlockListeners();
        }
      }

      if (!this.htmlLoopUnlocked) {
        const loopEl = this.ensureHtmlLoopAudio();
        this.primeHtmlAudio(loopEl, (ok) => {
          if (ok) {
            this.htmlLoopUnlocked = true;
            this.notifyUnlockListeners();
            if (this.isPlaying && !this.isMuted && this.isMobile()) {
              this.tryStartMobileHtmlLoop();
            }
          }
        });
      }

      if (!this.htmlShortUnlocked) {
        const shortEl = this.ensureHtmlShortAudio();
        this.primeHtmlAudio(shortEl, (ok) => {
          if (ok) {
            this.htmlShortUnlocked = true;
            this.notifyUnlockListeners();
          }
        });
      }
    } catch (e) {
    } finally {
      setTimeout(() => {
        this.unlockInFlight = false;
      }, 150);
    }
  }

  public async requestScreenWakeLock(): Promise<boolean> {
    this.keepAwakeDesired = true;
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return false;
    try {
      if (this.wakeLockSentinel && !this.wakeLockSentinel.released) return true;
      this.wakeLockSentinel = await (navigator as any).wakeLock.request('screen');
      this.wakeLockSentinel?.addEventListener?.('release', () => {
        this.wakeLockSentinel = null;
      });
      return true;
    } catch (e) {
      return false;
    }
  }

  public async releaseScreenWakeLock(): Promise<void> {
    this.keepAwakeDesired = false;
    try {
      if (this.wakeLockSentinel) {
        await this.wakeLockSentinel.release();
        this.wakeLockSentinel = null;
      }
    } catch (e) {}
  }

  public getIsUnlocked() {
    return this.isAudioReady();
  }

  public stop() {
    if (!this.isPlaying && !this.intervalId && !this.vibrateIntervalId && (!this.htmlLoopAudio || this.htmlLoopAudio.paused)) return;
    this.isPlaying = false;

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    if (this.vibrateIntervalId) {
      clearInterval(this.vibrateIntervalId);
      this.vibrateIntervalId = null;
    }

    if (this.htmlLoopAudio) {
      try {
        this.htmlLoopAudio.pause();
        this.htmlLoopAudio.currentTime = 0;
        if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
          navigator.mediaSession.playbackState = 'none';
        }
      } catch (e) {}
    }

    try {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate(0);
      }
    } catch (e) {}
  }

  public playMessageNotification() {
    if (this.isMuted) return;
    if (this.isMobile()) {
      this.playShortHtmlFallback();
    }
    try {
      const currentCtx = this.ensureContext();
      if (!currentCtx) return;
      if (currentCtx.state === 'suspended') {
        currentCtx.resume().catch(() => {});
      }
      this.synthesizeShortChime(currentCtx, this.activeProfileId, false);
    } catch (e) {
      console.warn('Message chime error:', e);
    }
  }

  public playUrgentClientAlert() {
    if (this.isMuted) return;
    this.playMessageNotification();

    setTimeout(() => {
      if (!this.isMuted) this.playMessageNotification();
    }, 700);

    setTimeout(() => {
      if (!this.isMuted) this.playMessageNotification();
    }, 1400);

    try {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate([350, 120, 350, 120, 500]);
      }
    } catch (e) {}
  }

  public playClientReplySound() {
    if (this.isMuted) return;
    if (this.isMobile()) {
      this.playShortHtmlFallback();
    }
    try {
      const currentCtx = this.ensureContext();
      if (!currentCtx) return;
      if (currentCtx.state === 'suspended') {
        currentCtx.resume().catch(() => {});
      }
      this.synthesizeShortChime(currentCtx, this.activeProfileId, true);

      try {
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          navigator.vibrate([150, 70, 150]);
        }
      } catch (e) {}
    } catch (e) {
      console.warn('Client reply sound error:', e);
    }
  }
}

export const crmAlarm = new CRMAlarm();
