import { useEffect, useRef, useState } from "react";
import type { BoardRow, TargetSpec } from "@opendeck/shared";

export interface DraggedCard {
  instanceId: string;
  name: string;
  rarity: string;
  power: string;
  artUrl: string | null;
}

export interface CardDragState {
  card: DraggedCard;
  x: number;
  y: number;
  drop: DropTarget | null;
}

type DropTarget =
  | { kind: "row"; row: BoardRow }
  | { kind: "target"; target: TargetSpec };

interface DragOrigin {
  card: DraggedCard;
  startX: number;
  startY: number;
  active: boolean;
  pointerId: number;
}

export interface CardDragOptions {
  enabled: boolean;
  onDragStart(instanceId: string): void;
  onDropRow(row: BoardRow): void;
  onDropTarget(target: TargetSpec): void;
  onDragCancel(): void;
}

const DRAG_THRESHOLD = 8;
const CLICK_SUPPRESSION_MS = 320;

function parseTargetKey(key: string | null): TargetSpec | null {
  if (!key) return null;
  if (key.startsWith("row:")) {
    const [, side, row] = key.split(":");
    if ((side === "p1" || side === "p2") && (row === "melee" || row === "ranged")) {
      return { kind: "row", side, row };
    }
  }
  return null;
}

function parseTargetElement(element: HTMLElement | null): TargetSpec | null {
  if (!element) return null;
  const key = element.dataset.targetKey ?? null;
  if (!key) return null;
  if (key.startsWith("unit:")) {
    const instanceId = key.slice("unit:".length);
    const side = element.dataset.targetSide;
    const row = element.dataset.targetRow;
    if (
      instanceId.length > 0 &&
      (side === "p1" || side === "p2") &&
      (row === "melee" || row === "ranged")
    ) {
      return { kind: "unit", instanceId, side, row };
    }
    return null;
  }
  return parseTargetKey(key);
}

/**
 * Resolve where a pointer is released. Only explicitly legal rows and target
 * controls can accept a drop, so a drag can never invent a target that the
 * server did not offer in `legalActions`.
 */
export function resolveDropAt(clientX: number, clientY: number): DropTarget | null {
  if (typeof document === "undefined") return null;
  const hit = document.elementFromPoint(clientX, clientY);
  if (!(hit instanceof Element)) return null;

  const targetControl = hit.closest<HTMLElement>('[data-testid="target"]');
  if (targetControl) {
    const target = parseTargetElement(targetControl);
    if (target) return { kind: "target", target };
  }

  const boardCard = hit.closest<HTMLElement>('[data-testid="board-card"]');
  if (boardCard) {
    const ring = boardCard.querySelector<HTMLElement>('[data-testid="target"]');
    const target = parseTargetElement(ring);
    if (target) return { kind: "target", target };
  }

  const rowElement = hit.closest<HTMLElement>(
    '[data-testid="row"][data-legal-row="true"]',
  );
  if (rowElement) {
    const row = rowElement.dataset.row;
    if (row === "melee" || row === "ranged") return { kind: "row", row };
  }
  return null;
}

export function useCardDrag(options: CardDragOptions): {
  drag: CardDragState | null;
  beginDrag: (event: React.PointerEvent, card: DraggedCard) => void;
  wasDraggedRecently: () => boolean;
} {
  const [drag, setDrag] = useState<CardDragState | null>(null);
  const originRef = useRef<DragOrigin | null>(null);
  const lastDragEndRef = useRef(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const beginDrag = (
    event: React.PointerEvent,
    card: DraggedCard,
  ): void => {
    if (!optionsRef.current.enabled) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    originRef.current = {
      card,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      pointerId: event.pointerId,
    };
  };

  useEffect(() => {
    function onMove(event: PointerEvent): void {
      const origin = originRef.current;
      if (!origin || event.pointerId !== origin.pointerId) return;
      if (!origin.active) {
        const distance = Math.hypot(
          event.clientX - origin.startX,
          event.clientY - origin.startY,
        );
        if (distance < DRAG_THRESHOLD) return;
        origin.active = true;
        optionsRef.current.onDragStart(origin.card.instanceId);
      }
      if (event.cancelable) event.preventDefault();
      setDrag({
        card: origin.card,
        x: event.clientX,
        y: event.clientY,
        drop: resolveDropAt(event.clientX, event.clientY),
      });
    }

    function finish(event: PointerEvent): void {
      const origin = originRef.current;
      if (!origin || event.pointerId !== origin.pointerId) return;
      originRef.current = null;
      if (!origin.active) {
        setDrag(null);
        return;
      }
      lastDragEndRef.current = performance.now();
      setDrag(null);
      const drop = resolveDropAt(event.clientX, event.clientY);
      if (!drop) {
        optionsRef.current.onDragCancel();
        return;
      }
      if (drop.kind === "row") optionsRef.current.onDropRow(drop.row);
      else optionsRef.current.onDropTarget(drop.target);
    }

    function cancel(event: PointerEvent): void {
      const origin = originRef.current;
      if (!origin || event.pointerId !== origin.pointerId) return;
      originRef.current = null;
      if (origin.active) {
        lastDragEndRef.current = performance.now();
        optionsRef.current.onDragCancel();
      }
      setDrag(null);
    }

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
    };
  }, []);

  return {
    drag,
    beginDrag,
    wasDraggedRecently: () =>
      performance.now() - lastDragEndRef.current < CLICK_SUPPRESSION_MS,
  };
}
