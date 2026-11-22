import { Howl } from "howler";
import { assetUrl } from "../game.js";
import {
  getPresentationSettings,
  updatePresentationSettings,
} from "./presentation.js";

export type SfxKey =
  | "card:play"
  | "card:destroy"
  | "card:damage"
  | "card:boost"
  | "card:heal"
  | "card:draw"
  | "order:activate"
  | "leader:activate"
  | "round:start"
  | "round:end"
  | "match:finish"
  | "emote:taunt"
  | "emote:react"
  | "emote:hype"
  | "emote:friendly"
  | "vfx:lightning"
  | "vfx:meteor"
  | "vfx:rally_wave"
  | "vfx:shield_pop"
  | "vfx:boost_spark"
  | "vfx:heal_pulse"
  | "vfx:lock_chain"
  | "vfx:hit_slash"
  | "vfx:bleed_drop";

export interface SynthLayer {
  wave: OscillatorType | "noise";
  /** Start frequency in Hz. */
  freq: number;
  /** Optional end frequency for a short glide. */
  endFreq?: number;
  /** Seconds. */
  duration: number;
  /** Peak gain before the master bus, 0..1. */
  gain: number;
  /** Seconds after the cue start. */
  delay?: number;
  /** Low-pass cutoff in Hz, when the layer needs a softer body. */
  filter?: number;
}

/**
 * Every table sound is synthesized locally with the Web Audio API, so the
 * project ships no third-party audio. Layers are intentionally short: they
 * can overlap freely (a burst of emotes, several damage instances) without
 * queueing or cutting each other off. A content-pack voice clip, when a card
 * provides one, is played through Howler instead of these layers.
 */
export const SYNTH_PATTERNS: Record<SfxKey, SynthLayer[]> = {
  "card:play": [
    { wave: "sine", freq: 168, endFreq: 104, duration: 0.2, gain: 0.34, filter: 900 },
    { wave: "noise", freq: 2200, duration: 0.12, gain: 0.12, delay: 0.02, filter: 4200 },
  ],
  "card:destroy": [
    { wave: "sawtooth", freq: 110, endFreq: 46, duration: 0.42, gain: 0.24, filter: 620 },
    { wave: "noise", freq: 900, duration: 0.34, gain: 0.18, filter: 1600 },
  ],
  "card:damage": [
    { wave: "square", freq: 240, endFreq: 96, duration: 0.13, gain: 0.2, filter: 1500 },
    { wave: "noise", freq: 3200, duration: 0.09, gain: 0.2, filter: 5200 },
  ],
  "card:boost": [
    { wave: "sine", freq: 523, endFreq: 880, duration: 0.24, gain: 0.22 },
    { wave: "triangle", freq: 1047, duration: 0.16, gain: 0.1, delay: 0.05 },
  ],
  "card:heal": [
    { wave: "sine", freq: 392, endFreq: 659, duration: 0.34, gain: 0.2 },
    { wave: "sine", freq: 784, duration: 0.22, gain: 0.08, delay: 0.08 },
  ],
  "card:draw": [
    { wave: "noise", freq: 1800, duration: 0.1, gain: 0.1, filter: 3600 },
  ],
  "order:activate": [
    { wave: "triangle", freq: 294, endFreq: 440, duration: 0.26, gain: 0.2, filter: 2400 },
  ],
  "leader:activate": [
    { wave: "triangle", freq: 196, duration: 0.5, gain: 0.2, filter: 1800 },
    { wave: "triangle", freq: 294, duration: 0.5, gain: 0.16, delay: 0.04, filter: 2200 },
    { wave: "sine", freq: 392, duration: 0.42, gain: 0.12, delay: 0.08 },
  ],
  "round:start": [
    { wave: "triangle", freq: 262, duration: 0.42, gain: 0.17, filter: 2200 },
    { wave: "triangle", freq: 330, duration: 0.42, gain: 0.14, delay: 0.05, filter: 2200 },
    { wave: "sine", freq: 392, duration: 0.36, gain: 0.11, delay: 0.1 },
  ],
  "round:end": [
    { wave: "triangle", freq: 294, endFreq: 220, duration: 0.5, gain: 0.18, filter: 1600 },
    { wave: "sine", freq: 196, duration: 0.55, gain: 0.12, delay: 0.05 },
  ],
  "match:finish": [
    { wave: "triangle", freq: 262, duration: 0.7, gain: 0.18, filter: 2000 },
    { wave: "triangle", freq: 392, duration: 0.7, gain: 0.14, delay: 0.08, filter: 2400 },
    { wave: "sine", freq: 523, duration: 0.62, gain: 0.12, delay: 0.16 },
  ],
  "emote:taunt": [
    { wave: "sawtooth", freq: 190, endFreq: 118, duration: 0.24, gain: 0.2, filter: 900 },
    { wave: "noise", freq: 1200, duration: 0.1, gain: 0.08, filter: 2200 },
  ],
  "emote:react": [
    { wave: "sine", freq: 494, endFreq: 370, duration: 0.22, gain: 0.16 },
  ],
  "emote:hype": [
    { wave: "square", freq: 523, duration: 0.12, gain: 0.1, filter: 2600 },
    { wave: "square", freq: 659, duration: 0.12, gain: 0.1, delay: 0.08, filter: 2600 },
    { wave: "square", freq: 784, duration: 0.16, gain: 0.09, delay: 0.16, filter: 2800 },
  ],
  "emote:friendly": [
    { wave: "sine", freq: 392, duration: 0.2, gain: 0.14 },
    { wave: "sine", freq: 523, duration: 0.26, gain: 0.12, delay: 0.08 },
  ],
  "vfx:lightning": [
    { wave: "noise", freq: 5200, duration: 0.16, gain: 0.2, filter: 8000 },
    { wave: "square", freq: 880, endFreq: 220, duration: 0.2, gain: 0.12, filter: 3200 },
  ],
  "vfx:meteor": [
    { wave: "sawtooth", freq: 84, endFreq: 42, duration: 0.6, gain: 0.22, filter: 420 },
    { wave: "noise", freq: 640, duration: 0.42, gain: 0.2, filter: 1200 },
  ],
  "vfx:rally_wave": [
    { wave: "triangle", freq: 196, endFreq: 294, duration: 0.34, gain: 0.16, filter: 1600 },
  ],
  "vfx:shield_pop": [
    { wave: "sine", freq: 740, endFreq: 480, duration: 0.18, gain: 0.18 },
    { wave: "noise", freq: 2600, duration: 0.1, gain: 0.08, filter: 4200 },
  ],
  "vfx:boost_spark": [
    { wave: "sine", freq: 880, endFreq: 1320, duration: 0.2, gain: 0.14 },
  ],
  "vfx:heal_pulse": [
    { wave: "sine", freq: 440, endFreq: 660, duration: 0.3, gain: 0.16 },
  ],
  "vfx:lock_chain": [
    { wave: "square", freq: 160, duration: 0.2, gain: 0.12, filter: 700 },
    { wave: "noise", freq: 500, duration: 0.18, gain: 0.1, delay: 0.06, filter: 1100 },
  ],
  "vfx:hit_slash": [
    { wave: "noise", freq: 3600, duration: 0.11, gain: 0.2, filter: 6000 },
    { wave: "sawtooth", freq: 320, endFreq: 120, duration: 0.16, gain: 0.12, filter: 1600 },
  ],
  "vfx:bleed_drop": [
    { wave: "sine", freq: 330, endFreq: 180, duration: 0.24, gain: 0.12 },
  ],
};

export function synthPattern(key: string | null | undefined): SynthLayer[] {
  if (key && Object.prototype.hasOwnProperty.call(SYNTH_PATTERNS, key)) {
    return SYNTH_PATTERNS[key as SfxKey];
  }
  return SYNTH_PATTERNS["card:play"];
}

export function emoteSoundKey(tone: string | null | undefined): SfxKey {
  if (tone === "taunt" || tone === "react" || tone === "hype" || tone === "friendly") {
    return `emote:${tone}`;
  }
  return "emote:react";
}

export function vfxSoundKey(vfxType: string | null | undefined): SfxKey {
  if (!vfxType) return "card:play";
  const candidate = `vfx:${vfxType}`;
  return Object.prototype.hasOwnProperty.call(SYNTH_PATTERNS, candidate)
    ? (candidate as SfxKey)
    : "card:play";
}

export type CardVoiceTrigger = "play" | "active" | "destroy";

export interface CardVoiceAssets {
  assets?: {
    sfxPlay?: string;
    sfxActive?: string;
    sfxDestroy?: string;
  };
}

/** Resolve a pack-provided voice clip. Starter content may ship none. */
export function cardVoiceUrl(
  cardId: string,
  card: CardVoiceAssets | null | undefined,
  trigger: CardVoiceTrigger,
): string | null {
  const assets = card?.assets;
  if (!assets) return null;
  const relative =
    trigger === "play"
      ? assets.sfxPlay
      : trigger === "active"
        ? assets.sfxActive
        : assets.sfxDestroy;
  if (!relative) return null;
  const packId = cardId.includes(":") ? cardId.slice(0, cardId.indexOf(":")) : cardId;
  return assetUrl(packId, relative);
}

export type AudioAvailability = "ready" | "unavailable" | "muted" | "suspended";

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  const candidate =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioContextCtor })
      .webkitAudioContext;
  return typeof candidate === "function" ? candidate : null;
}

function setDocumentAudioState(state: AudioAvailability): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.audio = state;
  }
}

/**
 * Thin, defensive audio bus. Nothing here throws into React: a browser with
 * no Web Audio, a blocked context or a failed voice download degrades to a
 * silent table. The synth path is used for every game SFX; Howler carries
 * optional full-length card voices and pack emote clips.
 */
class TableAudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private readonly clips = new Set<Howl>();
  private unavailable = false;
  private unlocked = false;
  private readonly volume = 0.5;

  get available(): boolean {
    return !this.unavailable && audioContextCtor() !== null;
  }

  /** Called from the first pointer/key gesture; safe to call repeatedly. */
  unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === "suspended") {
      void ctx.resume().then(
        () => this.publishState(),
        () => {
          this.unavailable = true;
          this.publishState();
        },
      );
    } else {
      this.publishState();
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.unavailable) return null;
    if (this.ctx) return this.ctx;
    const Ctor = audioContextCtor();
    if (!Ctor) {
      this.unavailable = true;
      this.publishState();
      return null;
    }
    try {
      const ctx = new Ctor();
      const master = ctx.createGain();
      master.gain.value = getPresentationSettings().soundMuted ? 0 : this.volume;
      master.connect(ctx.destination);
      this.ctx = ctx;
      this.master = master;
      this.publishState();
      return ctx;
    } catch {
      this.unavailable = true;
      this.publishState();
      return null;
    }
  }

  private publishState(): void {
    const muted = getPresentationSettings().soundMuted;
    if (this.unavailable || !audioContextCtor()) {
      setDocumentAudioState("unavailable");
      return;
    }
    if (muted) {
      setDocumentAudioState("muted");
      return;
    }
    // A created-but-suspended context is not a working audio path. Report it
    // honestly so the browser regression only claims "ready" after a gesture.
    setDocumentAudioState(
      this.ctx && this.ctx.state === "running" ? "ready" : "suspended",
    );
  }

  /** Must be called after the settings toggle changes. */
  syncMuted(): void {
    const muted = getPresentationSettings().soundMuted;
    if (this.master && this.ctx) {
      try {
        this.master.gain.setTargetAtTime(
          muted ? 0 : this.volume,
          this.ctx.currentTime,
          0.02,
        );
      } catch {
        this.master.gain.value = muted ? 0 : this.volume;
      }
    }
    for (const howl of this.clips) {
      try {
        howl.mute(muted);
      } catch {
        // A clip that failed to load can be ignored.
      }
    }
    this.publishState();
  }

  /** Synthesized SFX. Returns true when at least one layer was scheduled. */
  play(key: string, gainScale = 1): boolean {
    if (!this.unlocked) return false;
    if (getPresentationSettings().soundMuted) return false;
    const ctx = this.ensureContext();
    if (!ctx || !this.master) return false;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }
    const layers = synthPattern(key);
    const start = ctx.currentTime + 0.008;
    let scheduled = 0;
    for (const layer of layers) {
      try {
        this.scheduleLayer(ctx, layer, start + (layer.delay ?? 0), gainScale);
        scheduled += 1;
      } catch {
        // Unknown/broken contexts should not break the table.
      }
    }
    return scheduled > 0;
  }

  /** Full-length pack clip via Howler; no-op if the card has no clip. */
  playVoice(url: string | null, volume = 0.7): boolean {
    if (!url || !this.unlocked || getPresentationSettings().soundMuted) return false;
    if (!this.available) return false;
    try {
      const howl = new Howl({
        src: [url],
        volume,
        html5: false,
        preload: true,
        onloaderror: () => {
          this.releaseClip(howl);
        },
        onplayerror: () => {
          this.releaseClip(howl);
        },
      });
      this.clips.add(howl);
      howl.once("end", () => this.releaseClip(howl));
      howl.play();
      return true;
    } catch {
      return false;
    }
  }

  private releaseClip(howl: Howl): void {
    this.clips.delete(howl);
    try {
      howl.unload();
    } catch {
      // ignore
    }
  }

  private noise(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.5));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 0x9e3779b9;
    for (let index = 0; index < length; index++) {
      // Deterministic white noise keeps the character stable across reloads.
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[index] = (seed / 0xffffffff) * 2 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  private scheduleLayer(
    ctx: AudioContext,
    layer: SynthLayer,
    at: number,
    gainScale: number,
  ): void {
    if (!this.master) return;
    const gain = ctx.createGain();
    const peak = Math.max(0.0002, Math.min(1, layer.gain * gainScale));
    const attack = Math.min(0.02, layer.duration * 0.25);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + layer.duration);

    let tail: AudioNode = gain;
    if (layer.filter) {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(layer.filter, at);
      gain.connect(filter);
      tail = filter;
    }
    tail.connect(this.master);

    if (layer.wave === "noise") {
      const source = ctx.createBufferSource();
      source.buffer = this.noise(ctx);
      source.connect(gain);
      source.start(at);
      source.stop(at + layer.duration + 0.02);
      return;
    }

    const oscillator = ctx.createOscillator();
    oscillator.type = layer.wave;
    oscillator.frequency.setValueAtTime(Math.max(20, layer.freq), at);
    if (layer.endFreq && layer.endFreq !== layer.freq) {
      oscillator.frequency.exponentialRampToValueAtTime(
        Math.max(20, layer.endFreq),
        at + layer.duration,
      );
    }
    oscillator.connect(gain);
    oscillator.start(at);
    oscillator.stop(at + layer.duration + 0.02);
  }

  /** Release all scheduled voices; used on unmount/tests. */
  dispose(): void {
    for (const howl of this.clips) this.releaseClip(howl);
    this.clips.clear();
    try {
      void this.ctx?.close();
    } catch {
      // ignore
    }
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.unlocked = false;
  }
}

export const audioEngine = new TableAudioEngine();

/** Sound is deliberately separate from the opponent-emote art toggle. */
export function setSoundMuted(muted: boolean): void {
  updatePresentationSettings({ soundMuted: muted });
  audioEngine.syncMuted();
}
