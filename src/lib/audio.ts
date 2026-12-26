type UnlockListener = (unlocked: boolean) => void;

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
  private htmlLoopUrl: string | null = null;
  private htmlShortAudio: HTMLAudioElement | null = null;
  private htmlShortUrl: string | null = null;
  private wakeLockSentinel: any = null;
  private keepAwakeDesired = false;
  private unlockListeners: Set<UnlockListener> = new Set();

  public isMobile(): boolean {
    if (typeof navigator === 'undefined') return false;
    return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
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

  private ensureHtmlLoopAudio(): HTMLAudioElement | null {
    if (typeof Audio === 'undefined') return null;
    if (this.htmlLoopAudio) return this.htmlLoopAudio;

    if (!this.htmlLoopUrl) {
      this.htmlLoopUrl = this.createWavDataUrl(1.8, (t) => {
        let sample = 0;
        const addTone = (start: number, dur: number, f1: number, f2: number, amp: number) => {
          if (t >= start && t <= start + dur) {
            const localT = t - start;
            const env = Math.min(1, localT / 0.02) * Math.exp(-3.4 * (localT / dur));
            sample += (Math.sin(2 * Math.PI * f1 * localT) + 0.55 * Math.sin(2 * Math.PI * f2 * localT)) * amp * env;
          }
        };
        // Loud, unmistakable melodic ringtone pattern
        addTone(0.0, 0.34, 659.25, 987.77, 0.45);
        addTone(0.16, 0.38, 830.61, 1318.51, 0.48);
        addTone(0.32, 0.62, 987.77, 1661.22, 0.52);
        addTone(0.95, 0.30, 880.0, 1318.51, 0.42);
        return sample;
      });
    }

    if (!this.htmlLoopUrl) return null;
    const el = new Audio(this.htmlLoopUrl);
    el.loop = true;
    el.preload = 'auto';
    el.volume = 1.0;
    this.htmlLoopAudio = el;
    return el;
  }

  private ensureHtmlShortAudio(): HTMLAudioElement | null {
    if (typeof Audio === 'undefined') return null;
    if (this.htmlShortAudio) return this.htmlShortAudio;

    if (!this.htmlShortUrl) {
      this.htmlShortUrl = this.createWavDataUrl(0.65, (t) => {
        let sample = 0;
        if (t <= 0.28) {
          const env = Math.min(1, t / 0.018) * Math.exp(-4.5 * (t / 0.28));
          sample += Math.sin(2 * Math.PI * 698.46 * t) * 0.55 * env;
        }
        if (t >= 0.12 && t <= 0.58) {
          const lt = t - 0.12;
          const env = Math.min(1, lt / 0.018) * Math.exp(-4.0 * (lt / 0.46));
          sample += Math.sin(2 * Math.PI * 987.77 * lt) * 0.62 * env;
        }
        return sample;
      });
    }

    if (!this.htmlShortUrl) return null;
    const el = new Audio(this.htmlShortUrl);
    el.preload = 'auto';
    el.volume = 1.0;
    this.htmlShortAudio = el;
    return el;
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
    // Automatically unlock AudioContext AND both HTML5 <audio> channels on user gestures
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

      // Reacquire WakeLock and resume playing loop when returning to the app on mobile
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
        this.audioCtx.resume().then(() => {
          if (this.audioCtx?.state === 'running' && !this.audioCtxUnlocked) {
            this.audioCtxUnlocked = true;
            this.notifyUnlockListeners();
          }
        }).catch(() => {});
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
      console.warn("Web Audio API not supported:", e);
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

  /**
   * Plays a single alert chime for instant confirmation.
   */
  public playTestBeep() {
    if (this.isMuted) return;
    if (this.isMobile()) {
      this.playShortHtmlFallback();
    }
    try {
      const ctx = this.ensureContext();
      if (!ctx) return;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime); // A5
      osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.15); // E6

      gain.gain.setValueAtTime(0, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(0.28, ctx.currentTime + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start();
      osc.stop(ctx.currentTime + 0.35);
    } catch (e) {
      console.warn("Test beep blocked or failed:", e);
    }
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

      const t = ctx.currentTime;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();

      osc1.type = 'sine';
      osc2.type = 'triangle';

      osc1.frequency.setValueAtTime(587.33, t); // D5
      osc1.frequency.setValueAtTime(880.00, t + 0.1); // A5

      osc2.frequency.setValueAtTime(1174.66, t + 0.1); // D6

      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.3, t + 0.03);
      gain.gain.setValueAtTime(0.25, t + 0.12);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);

      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(ctx.destination);

      osc1.start(t);
      osc2.start(t + 0.1);
      osc1.stop(t + 0.45);
      osc2.stop(t + 0.45);
    } catch (e) {
      console.warn("Chime failed:", e);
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

      const t = currentCtx.currentTime;

      // Note 1: E5 (659Hz) + B5 (988Hz)
      const osc1 = currentCtx.createOscillator();
      const osc2 = currentCtx.createOscillator();
      const gain1 = currentCtx.createGain();

      osc1.type = 'sine';
      osc2.type = 'triangle';
      osc1.frequency.setValueAtTime(659.25, t);
      osc2.frequency.setValueAtTime(987.77, t);

      gain1.gain.setValueAtTime(0, t);
      gain1.gain.linearRampToValueAtTime(0.28, t + 0.03);
      gain1.gain.exponentialRampToValueAtTime(0.001, t + 0.32);

      osc1.connect(gain1);
      osc2.connect(gain1);
      gain1.connect(currentCtx.destination);

      osc1.start(t);
      osc2.start(t);
      osc1.stop(t + 0.35);
      osc2.stop(t + 0.35);

      // Note 2: G#5 (830Hz) + E6 (1318Hz)
      const osc3 = currentCtx.createOscillator();
      const osc4 = currentCtx.createOscillator();
      const gain2 = currentCtx.createGain();

      osc3.type = 'sine';
      osc4.type = 'triangle';
      osc3.frequency.setValueAtTime(830.61, t + 0.16);
      osc4.frequency.setValueAtTime(1318.51, t + 0.16);

      gain2.gain.setValueAtTime(0, t + 0.16);
      gain2.gain.linearRampToValueAtTime(0.32, t + 0.19);
      gain2.gain.exponentialRampToValueAtTime(0.001, t + 0.50);

      osc3.connect(gain2);
      osc4.connect(gain2);
      gain2.connect(currentCtx.destination);

      osc3.start(t + 0.16);
      osc4.start(t + 0.16);
      osc3.stop(t + 0.55);
      osc4.stop(t + 0.55);

      // Note 3: B5 (988Hz) + G#6 (1661Hz)
      const osc5 = currentCtx.createOscillator();
      const osc6 = currentCtx.createOscillator();
      const gain3 = currentCtx.createGain();

      osc5.type = 'sine';
      osc6.type = 'triangle';
      osc5.frequency.setValueAtTime(987.77, t + 0.32);
      osc6.frequency.setValueAtTime(1661.22, t + 0.32);

      gain3.gain.setValueAtTime(0, t + 0.32);
      gain3.gain.linearRampToValueAtTime(0.36, t + 0.35);
      gain3.gain.exponentialRampToValueAtTime(0.001, t + 0.85);

      osc5.connect(gain3);
      osc6.connect(gain3);
      gain3.connect(currentCtx.destination);

      osc5.start(t + 0.32);
      osc6.start(t + 0.32);
      osc5.stop(t + 0.90);
      osc6.stop(t + 0.90);
    } catch (e) {
      console.error("Audio Synthesis Ring Error:", e);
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
          // If blocked by autoplay policy, Web Audio pulse fallback runs immediately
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
   * Starts a continuous, looping telephone / calling alert notification.
   * Rings repeatedly every 1.85 seconds on BOTH desktop and mobile until stopped.
   */
  public start() {
    if (this.isMuted) return;
    if (this.isPlaying) {
      // Ensure mobile loop stays alive if OS paused it
      if (this.isMobile() && this.htmlLoopAudio && this.htmlLoopAudio.paused) {
        this.tryStartMobileHtmlLoop();
      }
      return;
    }
    this.isPlaying = true;

    try {
      this.ensureContext();

      if (this.isMobile()) {
        // Play BOTH native HTML5 <audio loop> AND Web Audio API pulse on mobile for maximum reliability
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
          // Backup pulse keeps ringing even if HTML5 loop is interrupted
          if (!this.htmlLoopAudio || this.htmlLoopAudio.paused) {
            this.triggerRingPulse();
          }
        } else {
          this.triggerRingPulse();
        }
      }, 1850);
    } catch (err) {
      console.error("Could not trigger call sound synthesis:", err);
    }

    // Trigger recurring phone vibration on mobile like a real phone call
    const triggerPhoneVibrate = () => {
      try {
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          navigator.vibrate([450, 200, 450, 200, 700]);
        }
      } catch (e) {}
    };
    triggerPhoneVibrate();
    if (this.vibrateIntervalId) clearInterval(this.vibrateIntervalId);
    this.vibrateIntervalId = setInterval(triggerPhoneVibrate, 1900);
  }

  /**
   * Explicitly unlocks audio (Web Audio + HTML5 loop + HTML5 short) upon user touch
   */
  public unlock() {
    if (this.unlockInFlight) return;
    this.unlockInFlight = true;

    try {
      const ctx = this.ensureContext();
      if (ctx) {
        if (ctx.state === 'suspended') {
          ctx.resume()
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

  /**
   * Instantly terminates all audio loops, vibrations, and stops the alarm.
   */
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

  /**
   * Pleasant short chime for incoming client message notifications
   */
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
      const t = currentCtx.currentTime;

      // Note 1 (E5 - 659.25Hz)
      const osc1 = currentCtx.createOscillator();
      const gain1 = currentCtx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(659.25, t);
      osc1.frequency.exponentialRampToValueAtTime(783.99, t + 0.1);
      gain1.gain.setValueAtTime(0.01, t);
      gain1.gain.linearRampToValueAtTime(0.28, t + 0.03);
      gain1.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
      osc1.connect(gain1);
      gain1.connect(currentCtx.destination);
      osc1.start(t);
      osc1.stop(t + 0.30);

      // Note 2 (B5 - 987.77Hz)
      const osc2 = currentCtx.createOscillator();
      const gain2 = currentCtx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(987.77, t + 0.12);
      gain2.gain.setValueAtTime(0.01, t + 0.12);
      gain2.gain.linearRampToValueAtTime(0.32, t + 0.15);
      gain2.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
      osc2.connect(gain2);
      gain2.connect(currentCtx.destination);
      osc2.start(t + 0.12);
      osc2.stop(t + 0.58);
    } catch (e) {
      console.warn("Message chime error:", e);
    }
  }

  /**
   * 3-pulse distinctive mobile-friendly alert when client receives audio, video, or download unlock.
   */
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

  /**
   * Distinct gentle chat-pop effect for when an active client (already in attendance) sends a reply.
   * Does NOT loop and sounds completely different from the new-customer queue call alarm.
   */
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
      const t = currentCtx.currentTime;

      const notes = [
        { freq: 523.25, delay: 0, duration: 0.14, peak: 0.22 },
        { freq: 698.46, delay: 0.09, duration: 0.18, peak: 0.26 },
      ];

      notes.forEach(({ freq, delay, duration, peak }) => {
        const osc = currentCtx.createOscillator();
        const gain = currentCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t + delay);
        osc.frequency.exponentialRampToValueAtTime(freq * 1.04, t + delay + duration * 0.6);

        gain.gain.setValueAtTime(0.001, t + delay);
        gain.gain.linearRampToValueAtTime(peak, t + delay + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.001, t + delay + duration);

        osc.connect(gain);
        gain.connect(currentCtx.destination);
        osc.start(t + delay);
        osc.stop(t + delay + duration + 0.02);
      });

      try {
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          navigator.vibrate([150, 70, 150]);
        }
      } catch (e) {}
    } catch (e) {
      console.warn("Client reply sound error:", e);
    }
  }
}

export const crmAlarm = new CRMAlarm();
