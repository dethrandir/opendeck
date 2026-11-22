import { getPresentationSettings, prefersReducedMotion } from "./presentation.js";

export function canTiltCard(pointerType: string | undefined): boolean {
  if (pointerType === "touch") return false;
  if (prefersReducedMotion()) return false;
  return getPresentationSettings().effects === "full";
}

/**
 * Write the pointer position into CSS custom properties. The card itself owns
 * the transform/foil layers, so this never changes hit areas, stacking or the
 * accessible control underneath.
 */
export function applyCardTilt(
  element: HTMLElement,
  clientX: number,
  clientY: number,
  pointerType?: string,
): void {
  if (!canTiltCard(pointerType)) return;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  const px = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const py = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  const rotateY = (px - 0.5) * 11;
  const rotateX = (0.5 - py) * 9;
  element.style.setProperty("--tilt-x", `${rotateX.toFixed(2)}deg`);
  element.style.setProperty("--tilt-y", `${rotateY.toFixed(2)}deg`);
  element.style.setProperty("--glint-x", `${(px * 100).toFixed(1)}%`);
  element.style.setProperty("--glint-y", `${(py * 100).toFixed(1)}%`);
  element.classList.add("is-tilting");
}

export function resetCardTilt(element: HTMLElement): void {
  element.style.setProperty("--tilt-x", "0deg");
  element.style.setProperty("--tilt-y", "0deg");
  element.style.setProperty("--glint-x", "50%");
  element.style.setProperty("--glint-y", "50%");
  element.classList.remove("is-tilting");
}
