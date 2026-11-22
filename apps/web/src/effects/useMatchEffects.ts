import { useEffect, useRef, useState } from "react";
import type { MatchEvent, MatchObservation } from "@opendeck/shared";
import { audioEngine, cardVoiceUrl, emoteSoundKey } from "./audio.js";
import { assetUrl } from "../game.js";
import {
  deriveEffectCues,
  MAX_LIVE_CUES,
  newestSeq,
  type CardDefinitionIndex,
  type EffectCue,
} from "./cues.js";
import { getPresentationSettings } from "./presentation.js";
import type { EmoteBubble, EmoteWithPack } from "../store.js";

function playCue(
  cue: EffectCue,
  cards: CardDefinitionIndex,
  batchScale: number,
): void {
  if (getPresentationSettings().muted) return;
  const card = cue.cardId ? cards[cue.cardId] : undefined;
  if (cue.voiceTrigger) {
    const url = cardVoiceUrl(cue.cardId ?? "", card, cue.voiceTrigger);
    if (url && audioEngine.playVoice(url)) return;
  }
  audioEngine.play(cue.soundKey, (0.72 + cue.intensity * 0.28) * batchScale);
}

/**
 * Publish cues for newly observed events. The first batch after a mount or a
 * match change is treated as history and never replayed, so a mid-match
 * reload cannot replay sounds or leak an earlier hidden draw.
 */
export function useMatchEffectCues(
  observation: MatchObservation | null,
  events: MatchEvent[],
  cards: CardDefinitionIndex,
): EffectCue[] {
  const [cues, setCues] = useState<EffectCue[]>([]);
  const lastSeqRef = useRef<number | null>(null);
  const matchRef = useRef<string | null>(null);

  useEffect(() => {
    const matchId = observation?.matchId ?? null;
    if (matchRef.current !== matchId) {
      matchRef.current = matchId;
      lastSeqRef.current = newestSeq(events);
      setCues([]);
      return;
    }
    if (lastSeqRef.current === null) {
      lastSeqRef.current = newestSeq(events);
      return;
    }
    const cutoff = lastSeqRef.current;
    const fresh = events.filter((event) => event.seq > cutoff);
    if (fresh.length === 0) return;
    lastSeqRef.current = Math.max(cutoff, newestSeq(fresh));
    const derived = deriveEffectCues(fresh, observation, cards);
    if (derived.length === 0) return;
    setCues((previous) => [...previous, ...derived].slice(-MAX_LIVE_CUES));
    // A row-wide effect can produce several damage/destroy events in one
    // broadcast. Keep every voice eligible to overlap, but scale the batch so
    // a meteor does not clip the master bus.
    const batchScale = Math.max(0.4, 1 / Math.sqrt(Math.max(1, derived.length)));
    for (const cue of derived) playCue(cue, cards, batchScale);
  }, [events, observation, cards]);

  return cues;
}

/** Browsers only allow audio after a gesture; unlock once, silently. */
export function useAudioUnlock(): void {
  useEffect(() => {
    const unlock = (): void => {
      audioEngine.unlock();
    };
    window.addEventListener("pointerdown", unlock, { capture: true });
    window.addEventListener("keydown", unlock, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", unlock, { capture: true });
      window.removeEventListener("keydown", unlock, { capture: true });
    };
  }, []);
}

function playEmoteSound(emote: EmoteWithPack | undefined): void {
  if (!emote || getPresentationSettings().muted) return;
  if (emote.sfx) {
    const url = assetUrl(emote.packId, emote.sfx);
    if (audioEngine.playVoice(url, 0.6)) return;
  }
  audioEngine.play(emoteSoundKey(emote.tone), 0.9);
}

/**
 * Play a sound for each new emote bubble, including burst spam. Bubbles are
 * keyed by id, so the same emote is never sounded twice after a re-render.
 */
export function useEmoteSounds(
  bubbles: EmoteBubble[],
  emotes: EmoteWithPack[],
): void {
  const seenRef = useRef<Set<string>>(new Set());
  const emotesRef = useRef(emotes);
  emotesRef.current = emotes;

  useEffect(() => {
    for (const bubble of bubbles) {
      if (seenRef.current.has(bubble.id)) continue;
      seenRef.current.add(bubble.id);
      const emote = emotesRef.current.find((entry) => entry.id === bubble.emoteId);
      playEmoteSound(emote);
    }
    // Keep the set from growing forever during a long spamming match.
    if (seenRef.current.size > 120) {
      const live = new Set(bubbles.map((bubble) => bubble.id));
      seenRef.current = live;
    }
  }, [bubbles, emotes]);
}
