import { useSyncExternalStore } from "react";

/**
 * Presentation settings live outside the match store on purpose: they are a
 * device preference (sound and effect budget), not match state. They persist
 * in localStorage and are applied to the document root so CSS can offer a
 * static, fully legible variant without asking React to re-render the table.
 */
export const PRESENTATION_STORAGE_KEY = "opendeck.presentation.v1";

export type EffectsLevel = "full" | "low";

export interface PresentationSettings {
  muted: boolean;
  effects: EffectsLevel;
}

const listeners = new Set<() => void>();

function safeStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function prefersReducedMotion(): boolean {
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

export function defaultPresentationSettings(
  reducedMotion = prefersReducedMotion(),
): PresentationSettings {
  return { muted: false, effects: reducedMotion ? "low" : "full" };
}

function readStoredSettings(): PresentationSettings {
  const fallback = defaultPresentationSettings();
  const storage = safeStorage();
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(PRESENTATION_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PresentationSettings> | null;
    if (!parsed || typeof parsed !== "object") return fallback;
    return {
      muted: parsed.muted === true,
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
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function applyPresentationDocumentState(
  settings: PresentationSettings = current,
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.effects = settings.effects;
  root.dataset.muted = settings.muted ? "true" : "false";
  root.dataset.motion = prefersReducedMotion() ? "reduced" : "full";
  root.dataset.particles = settings.effects === "low" ? "off" : "on";
}

export function updatePresentationSettings(
  patch: Partial<PresentationSettings>,
): PresentationSettings {
  current = {
    muted: typeof patch.muted === "boolean" ? patch.muted : current.muted,
    effects: patch.effects === "low" || patch.effects === "full"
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
  for (const listener of listeners) listener();
  return current;
}

export function togglePresentationMuted(): PresentationSettings {
  return updatePresentationSettings({ muted: !current.muted });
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
  for (const listener of listeners) listener();
}

export function usePresentationSettings(): PresentationSettings {
  return useSyncExternalStore(
    subscribePresentationSettings,
    getPresentationSettings,
    getPresentationSettings,
  );
}
