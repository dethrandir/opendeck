import { useEffect, useRef, useState } from "react";
import type { EffectCue } from "./cues.js";
import type { EffectsLevel } from "./presentation.js";
import { prefersReducedMotion } from "./presentation.js";
import { TableFxEngine, webglAvailable } from "./table-fx.js";

export type WebglState = "ready" | "unavailable" | "disabled";

/**
 * A transparent, non-interactive Three.js layer. Disabled either by the
 * player's low-effects setting or automatically when WebGL cannot start.
 */
export function TableEffects({
  cues,
  effects,
}: {
  cues: EffectCue[];
  effects: EffectsLevel;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<TableFxEngine | null>(null);
  const seenRef = useRef<Set<string>>(new Set());
  const [webgl, setWebgl] = useState<WebglState>(
    effects === "low" ? "disabled" : "unavailable",
  );

  useEffect(() => {
    if (effects === "low" || prefersReducedMotion()) {
      engineRef.current?.dispose();
      engineRef.current = null;
      setWebgl("disabled");
      return;
    }
    const host = hostRef.current;
    if (!host) return;
    if (!webglAvailable()) {
      engineRef.current = null;
      setWebgl("unavailable");
      return;
    }
    let engine: TableFxEngine | null = null;
    try {
      engine = new TableFxEngine(host);
      engineRef.current = engine;
      // Never replay table history that was already on screen when this
      // layer mounted (a mid-match reload must not fire a burst volley).
      seenRef.current = new Set(cues.map((cue) => cue.id));
      setWebgl("ready");
    } catch {
      engineRef.current = null;
      setWebgl("unavailable");
      return;
    }
    return () => {
      if (engineRef.current === engine) engineRef.current = null;
      engine?.dispose();
    };
    // `cues` is intentionally not a dependency: mounting must not restart the
    // renderer every time a new cue arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effects]);

  useEffect(() => {
    if (!engineRef.current) return;
    for (const cue of cues) {
      if (seenRef.current.has(cue.id)) continue;
      seenRef.current.add(cue.id);
      engineRef.current.burst(cue);
    }
    if (seenRef.current.size > 240) {
      seenRef.current = new Set(cues.map((cue) => cue.id));
    }
  }, [cues]);

  const lastCue = cues[cues.length - 1];
  return (
    <div
      ref={hostRef}
      className="table-effects"
      data-testid="table-fx"
      data-mode={effects}
      data-webgl={webgl}
      data-cue-count={cues.length}
      data-last-cue={lastCue ? `${lastCue.kind}:${lastCue.soundKey}` : ""}
      aria-hidden="true"
    />
  );
}
