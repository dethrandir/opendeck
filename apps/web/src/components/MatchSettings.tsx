import { useEffect, useRef, useState } from "react";
import { Settings2, Sparkles, Volume2, VolumeX, X, ZapOff } from "lucide-react";
import {
  RARITY_ORDER,
  RARITY_PRESENTATION,
  rarityStyleVars,
} from "../effects/rarity.js";
import type { CSSProperties } from "react";
import {
  usePresentationSettings,
  updatePresentationSettings,
} from "../effects/presentation.js";
import { useAppStore } from "../store.js";

function SettingSwitch({
  icon,
  title,
  detail,
  checked,
  testId,
  onToggle,
}: {
  icon: React.ReactNode;
  title: string;
  detail: string;
  checked: boolean;
  testId: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`setting-row ${checked ? "is-on" : ""}`}
      role="switch"
      aria-checked={checked}
      data-testid={testId}
      onClick={onToggle}
    >
      <span className="setting-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="setting-copy">
        <strong>{title}</strong>
        <small>{detail}</small>
      </span>
      <span className="switch-track" aria-hidden="true">
        <span className="switch-knob" />
      </span>
    </button>
  );
}

/**
 * Explicit, persisted presentation controls. Sound and the particle budget
 * are device preferences, independent of room/match state. Reduced motion is
 * always followed automatically on top of these choices.
 */
export function MatchSettings() {
  const settings = usePresentationSettings();
  const muted = useAppStore((state) => state.muted);
  const toggleMute = useAppStore((state) => state.toggleMute);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent): void {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // The store owns the opponent-emote mute; keep both views on one value.
  return (
    <div className="table-settings" ref={containerRef}>
      <button
        type="button"
        className={`icon-button table-settings-trigger ${open ? "is-open" : ""}`}
        aria-label="Table settings"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="table-settings"
        title="Table settings"
        onClick={() => setOpen((value) => !value)}
      >
        <Settings2 size={17} />
      </button>
      {open ? (
        <div
          className="table-settings-panel"
          role="dialog"
          aria-label="Table settings"
          data-testid="table-settings-panel"
        >
          <div className="table-settings-head">
            <span>
              <p className="eyebrow">Presentation</p>
              <strong>Table settings</strong>
            </span>
            <button
              type="button"
              className="icon-button is-small"
              aria-label="Close table settings"
              onClick={() => setOpen(false)}
            >
              <X size={14} />
            </button>
          </div>
          <SettingSwitch
            icon={muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            title="Sound"
            detail="Card voices, emotes and table effects"
            checked={!muted}
            testId="setting-sound"
            onToggle={toggleMute}
          />
          <SettingSwitch
            icon={settings.effects === "low" ? <ZapOff size={16} /> : <Sparkles size={16} />}
            title="Particles & motion"
            detail={
              settings.effects === "low"
                ? "Low effects: static frames, no motes"
                : "Full effects: foil, motes and bursts"
            }
            checked={settings.effects === "full"}
            testId="setting-effects"
            onToggle={() =>
              updatePresentationSettings({
                effects: settings.effects === "low" ? "full" : "low",
              })
            }
          />
          <p className="table-settings-note">
            Reduced motion is followed automatically. Effects sit above the felt
            and never cover a target or a legal action.
          </p>
          <div className="rarity-key" aria-label="Rarity frame key">
            <span className="rarity-key-title">Frame key</span>
            <div className="rarity-key-row">
              {RARITY_ORDER.map((rarity) => {
                const presentation = RARITY_PRESENTATION[rarity];
                return (
                  <span
                    key={rarity}
                    className={`rarity-sample rarity-${rarity} frame-${presentation.frame}`}
                    data-testid="rarity-sample"
                    data-rarity={rarity}
                    data-rarity-frame={presentation.frame}
                    style={rarityStyleVars(rarity) as CSSProperties}
                    title={presentation.description}
                  >
                    <span className="rarity-frame" aria-hidden="true" />
                    <span className="foil-sheen" aria-hidden="true" />
                    <span className="rarity-sample-mark" aria-hidden="true">
                      {presentation.mark}
                    </span>
                    <span className="rarity-sample-label">{presentation.label}</span>
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
