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
import { setSoundMuted } from "../effects/audio.js";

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
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const closePanel = (returnFocus: boolean): void => {
    setOpen(false);
    if (returnFocus) {
      window.setTimeout(() => triggerRef.current?.focus(), 0);
    }
  };

  useEffect(() => {
    if (!open) return;
    const focusTimer = window.setTimeout(() => {
      panelRef.current
        ?.querySelector<HTMLElement>('[role="switch"]')
        ?.focus();
    }, 0);
    function onPointerDown(event: PointerEvent): void {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        closePanel(false);
      }
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") closePanel(true);
    }
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="table-settings" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`icon-button table-settings-trigger ${open ? "is-open" : ""}`}
        aria-label="Table settings"
        aria-expanded={open}
        aria-controls="table-settings-panel"
        aria-haspopup="dialog"
        data-testid="table-settings"
        title="Table settings"
        onClick={() => (open ? closePanel(true) : setOpen(true))}
      >
        <Settings2 size={17} />
      </button>
      {open ? (
        <div
          ref={panelRef}
          id="table-settings-panel"
          className="table-settings-panel"
          role="dialog"
          aria-modal="false"
          aria-labelledby="table-settings-title"
          data-testid="table-settings-panel"
        >
          <div className="table-settings-head">
            <span>
              <p className="eyebrow">Presentation</p>
              <strong id="table-settings-title">Table settings</strong>
            </span>
            <button
              type="button"
              className="icon-button is-small"
              aria-label="Close table settings"
              onClick={() => closePanel(true)}
            >
              <X size={14} />
            </button>
          </div>
          <SettingSwitch
            icon={settings.soundMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            title="Sound"
            detail="Card voices, table effects and emote audio"
            checked={!settings.soundMuted}
            testId="setting-sound"
            onToggle={() => setSoundMuted(!settings.soundMuted)}
          />
          <SettingSwitch
            icon={settings.emotesMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            title="Emote art"
            detail="Opponent taunts stay visible when Sound is off"
            checked={!settings.emotesMuted}
            testId="setting-emotes"
            onToggle={() =>
              updatePresentationSettings({ emotesMuted: !settings.emotesMuted })
            }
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
          <div
            className="rarity-key"
            role="group"
            aria-labelledby="table-settings-rarity-title"
          >
            <span className="rarity-key-title" id="table-settings-rarity-title">
              Frame key
            </span>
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
