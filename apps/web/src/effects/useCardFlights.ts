import { useLayoutEffect, useRef, useState } from "react";
import type { MatchObservation } from "@opendeck/shared";
import { cardPortraitUrl } from "../game.js";

export interface CardFlight {
  id: string;
  name: string;
  rarity: string;
  power: string;
  artUrl: string | null;
  from: { left: number; top: number; width: number; height: number };
  to: { left: number; top: number; width: number; height: number };
}

interface HandMeasurement {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface HandSnapshot {
  name: string;
  rarity: string;
  power: string;
  artUrl: string | null;
}

function viewportRect(rect: DOMRect): HandMeasurement {
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

function boardCards(observation: MatchObservation): Array<{
  instanceId: string;
  cardId: string;
}> {
  const cards: Array<{ instanceId: string; cardId: string }> = [];
  for (const side of ["p1", "p2"] as const) {
    for (const row of ["melee", "ranged"] as const) {
      for (const card of observation[side].rows[row]) {
        cards.push({ instanceId: card.instanceId, cardId: card.cardId });
      }
    }
  }
  return cards;
}

/**
 * Detect a card that moved from the viewer's hand to the board between two
 * authoritative observations, and return a short Framer Motion flight ghost
 * from its old hand rectangle to its new board rectangle. Only the viewer's
 * own hand is measured; opponent hands are never rendered or inspected.
 */
export function useCardFlights(
  observation: MatchObservation,
  enabled: boolean,
): {
  flights: CardFlight[];
  completeFlight: (id: string) => void;
} {
  const [flights, setFlights] = useState<CardFlight[]>([]);
  const previousRef = useRef<MatchObservation | null>(null);
  const rectsRef = useRef<Map<string, HandMeasurement>>(new Map());
  const snapshotsRef = useRef<Map<string, HandSnapshot>>(new Map());
  const nextIdRef = useRef(1);

  useLayoutEffect(() => {
    const previous = previousRef.current;
    if (enabled && previous && previous.matchId === observation.matchId) {
      const viewerSide = observation.viewerSide;
      if (viewerSide !== "spectator") {
        const handBefore = previous[viewerSide].hand ?? [];
        const boardAfter = boardCards(observation);
        const boardIds = new Set(boardAfter.map((card) => card.instanceId));
        const played = handBefore.filter((card) => boardIds.has(card.instanceId));
        if (played.length > 0) {
          const next: CardFlight[] = [];
          for (const card of played) {
            const from = rectsRef.current.get(card.instanceId);
            const destination = document.querySelector<HTMLElement>(
              `[data-testid="board-card"][data-instance-id="${cssEscape(card.instanceId)}"]`,
            );
            if (!from || !destination) continue;
            const snapshot = snapshotsRef.current.get(card.instanceId);
            next.push({
              id: `flight-${nextIdRef.current++}`,
              name: snapshot?.name ?? card.name,
              rarity: snapshot?.rarity ?? card.rarity,
              power: snapshot?.power ?? String(card.basePower ?? card.provision),
              artUrl: snapshot?.artUrl ?? cardPortraitUrl(card.cardId, card.assets),
              from,
              to: viewportRect(destination.getBoundingClientRect()),
            });
          }
          if (next.length > 0) {
            setFlights((current) => [...current.slice(-3), ...next]);
          }
        }
      }
    }

    const nextRects = new Map<string, HandMeasurement>();
    const nextSnapshots = new Map<string, HandSnapshot>();
    if (observation.viewerSide !== "spectator") {
      const hand = observation[observation.viewerSide].hand ?? [];
      for (const card of hand) {
        const element = document.querySelector<HTMLElement>(
          `[data-testid="hand-card"][data-instance-id="${cssEscape(card.instanceId)}"]`,
        );
        if (element) nextRects.set(card.instanceId, viewportRect(element.getBoundingClientRect()));
        nextSnapshots.set(card.instanceId, {
          name: card.name,
          rarity: card.rarity,
          power: String(card.basePower ?? card.provision),
          artUrl: cardPortraitUrl(card.cardId, card.assets),
        });
      }
    }
    rectsRef.current = nextRects;
    snapshotsRef.current = nextSnapshots;
    previousRef.current = observation;
  }, [observation, enabled]);

  return {
    flights,
    completeFlight: (id) => {
      setFlights((current) => current.filter((flight) => flight.id !== id));
    },
  };
}

function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}
