import { useEffect, useId, useRef, type ReactNode } from "react";
import { AlertTriangle, X } from "lucide-react";

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel,
  tone = "default",
  onConfirm,
  onCancel,
  testId = "confirm-dialog",
  confirmTestId = "confirm-action",
  cancelTestId = "cancel-action",
  returnFocusSelector,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  tone?: "default" | "danger";
  onConfirm: () => void;
  onCancel: () => void;
  testId?: string;
  confirmTestId?: string;
  cancelTestId?: string;
  /** Explicit opener to refocus after close; falls back to the active element. */
  returnFocusSelector?: string;
}) {
  const titleId = useId();
  const bodyId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!open) return;
    restoreRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    cancelRef.current?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancelRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [cancelRef.current, confirmRef.current].filter(
        (element): element is HTMLButtonElement => Boolean(element),
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (returnFocusSelector) {
        const target = document.querySelector<HTMLElement>(returnFocusSelector);
        if (target) {
          target.focus();
          return;
        }
      }
      restoreRef.current?.focus();
    };
  }, [open, returnFocusSelector]);

  if (!open) return null;

  return (
    <div
      className="confirm-overlay"
      data-testid={testId}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        className={`confirm-dialog ${tone === "danger" ? "is-danger" : ""}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
      >
        <div className="confirm-heading">
          <span className="confirm-icon" aria-hidden="true">
            {tone === "danger" ? <AlertTriangle size={18} /> : <X size={18} />}
          </span>
          <div>
            <h2 id={titleId}>{title}</h2>
            <div id={bodyId} className="confirm-body">
              {body}
            </div>
          </div>
        </div>
        <div className="confirm-actions">
          <button
            ref={cancelRef}
            type="button"
            className="button button-outline"
            data-testid={cancelTestId}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={`button ${tone === "danger" ? "button-danger" : "button-primary"}`}
            data-testid={confirmTestId}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
