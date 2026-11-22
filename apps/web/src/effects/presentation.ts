import { useSyncExternalStore } from "react";

/**
 * Presentation settings live outside the match store on purpose: they are a
 * device preference (sound, emote art and effect budget), not match state.
 * They persist in localStorage and are applied to the document root so CSS can
 * offer a static, fully legible variant without asking React to re-render the
 * table.
 */
export const PRESENTATION_STORAGE_KEY = "opendeck.presentation.v1";

export type EffectsLevel = "full" | "low";

export interface PresentationSettings {
  /** Master table audio: card voices, synthesized SFX and emote sounds. */
  soundMuted: boolean;
  /** Opponent/self emote artwork. Independent from audio. */
  emotesMuted: boolean;
  effects: EffectsLevel;
}

const settingsListeners = new Set<() => void>();
const motionListeners = new Set<() => void>();

function safeStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function readMediaPreference(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

let reducedMotion = readMediaPreference();
let reducedMotionOverride: boolean | null = null;
let reducedMotionQuery: MediaQueryList | null = null;

function handleReducedMotionChange(event: MediaQueryListEvent): void {
  reducedMotion = event.matches;
  applyPresentationDocumentState();
  for (const listener of motionListeners) listener();
}

/** Subscribe once so an OS change is reflected without a reload. */
function observeReducedMotion(): void {
  if (reducedMotionQuery || typeof window === "undefined") return;
  if (typeof window.matchMedia !== "function") return;
  try {
    reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotion = reducedMotionQuery.matches;
    if (typeof reducedMotionQuery.addEventListener === "function") {
      reducedMotionQuery.addEventListener("change", handleReducedMotionChange);
    } else {
      // Older Safari.
      reducedMotionQuery.addListener(handleReducedMotionChange);
    }
  } catch {
    reducedMotionQuery = null;
  }
}

observeReducedMotion();

export function getReducedMotion(): boolean {
  return reducedMotionOverride ?? reducedMotion;
}

/**
 * Development-only preview switch for the kitchen sink. `null` returns to the
 * live OS preference; the real match UI never calls this.
 */
export function setReducedMotionPreviewForDev(enabled: boolean | null): void {
  reducedMotionOverride = enabled;
  applyPresentationDocumentState();
  for (const listener of motionListeners) listener();
}

/** Backwards-compatible name used by helper code. */
export function prefersReducedMotion(): boolean {
  return getReducedMotion();
}

export function subscribeReducedMotion(listener: () => void): () => void {
  observeReducedMotion();
  motionListeners.add(listener);
  return () => {
    motionListeners.delete(listener);
  };
}

export function useReducedMotionPreference(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotion,
    getReducedMotion,
  );
}

export function defaultPresentationSettings(
  systemReducedMotion = reducedMotion,
): PresentationSettings {
  return {
    soundMuted: false,
    emotesMuted: false,
    effects: systemReducedMotion ? "low" : "full",
  };
}

function readStoredSettings(): PresentationSettings {
  const fallback = defaultPresentationSettings();
  const storage = safeStorage();
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(PRESENTATION_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as
      | (Partial<PresentationSettings> & { muted?: unknown })
      | null;
    if (!parsed || typeof parsed !== "object") return fallback;
    return {
      // v1 shipped a single `muted` value; it meant the audio bus.
      soundMuted:
        typeof parsed.soundMuted === "boolean"
          ? parsed.soundMuted
          : parsed.muted === true,
      emotesMuted: parsed.emotesMuted === true,
      effects: parsed.effects === "low" ? "low" : "full",
    };
  } catch {
    return fallback;
  }
}

let current: PresentationSettings =
  typeof window === "undefined"
    ? defaultPresentationSettings(false)
    : readStoredSettings();

export function getPresentationSettings(): PresentationSettings {
  return current;
}

export function subscribePresentationSettings(listener: () => void): () => void {
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

export function getMotionAllowed(): boolean {
  return current.effects === "full" && !getReducedMotion();
}

export function applyPresentationDocumentState(
  settings: PresentationSettings = current,
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.effects = settings.effects;
  root.dataset.particles = settings.effects === "low" ? "off" : "on";
  root.dataset.soundMuted = settings.soundMuted ? "true" : "false";
  root.dataset.emotesMuted = settings.emotesMuted ? "true" : "false";
  root.dataset.motion = getReducedMotion()
    ? "reduced"
    : settings.effects === "low"
      ? "low"
      : "full";
}

export function updatePresentationSettings(
  patch: Partial<PresentationSettings>,
): PresentationSettings {
  current = {
    soundMuted:
      typeof patch.soundMuted === "boolean"
        ? patch.soundMuted
        : current.soundMuted,
    emotesMuted:
      typeof patch.emotesMuted === "boolean"
        ? patch.emotesMuted
        : current.emotesMuted,
    effects:
      patch.effects === "low" || patch.effects === "full"
        ? patch.effects
        : current.effects,
  };
  const storage = safeStorage();
  try {
    storage?.setItem(PRESENTATION_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Storage can be disabled (private mode / quota). The in-memory value
    // still applies for this session.
  }
  applyPresentationDocumentState(current);
  for (const listener of settingsListeners) listener();
  return current;
}

export function togglePresentationSoundMuted(): PresentationSettings {
  return updatePresentationSettings({ soundMuted: !current.soundMuted });
}

export function togglePresentationEmotesMuted(): PresentationSettings {
  return updatePresentationSettings({ emotesMuted: !current.emotesMuted });
}

export function setEffectsLevel(effects: EffectsLevel): PresentationSettings {
  return updatePresentationSettings({ effects });
}

/** Test/reset helper used by the browser acceptance suite. */
export function resetPresentationSettingsForTests(): void {
  const storage = safeStorage();
  try {
    storage?.removeItem(PRESENTATION_STORAGE_KEY);
  } catch {
    // ignore
  }
  current = defaultPresentationSettings();
  applyPresentationDocumentState(current);
  for (const listener of settingsListeners) listener();
}

export function usePresentationSettings(): PresentationSettings {
  return useSyncExternalStore(
    subscribePresentationSettings,
    getPresentationSettings,
    getPresentationSettings,
  );
}

/**
 * True only when both the persisted budget and the live OS preference allow
 * motion. Low effects turns off Framer/CSS motion as well as particles; an OS
 * change is observed live through `subscribeReducedMotion`.
 */
export function useMotionAllowed(): boolean {
  const settings = usePresentationSettings();
  const reduced = useReducedMotionPreference();
  return settings.effects === "full" && !reduced;
}
