import { useEffect, useRef, useState } from "react";
import type { EffectCue } from "./cues.js";
import type { EffectsLevel } from "./presentation.js";
import { useMotionAllowed } from "./presentation.js";
import {
  releaseSharedTableFx,
  TableFxEngine,
  tableFxContextCount,
} from "./table-fx.js";

export type WebglState = "ready" | "unavailable" | "disabled";

/**
 * A transparent, non-interactive Three.js layer. Disabled by the player's
 * low-effects setting or the live OS reduced-motion preference, and degraded
 * silently when WebGL cannot start.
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
  const motionAllowed = useMotionAllowed();
  const [webgl, setWebgl] = useState<WebglState>(
    effects === "low" ? "disabled" : "unavailable",
  );

  useEffect(() => {
    if (effects === "low" || !motionAllowed) {
      engineRef.current?.dispose();
      engineRef.current = null;
      setWebgl("disabled");
      return;
    }
    const host = hostRef.current;
    if (!host) return;
    let engine: TableFxEngine | null = null;
    try {
      engine = new TableFxEngine(host, () => {
        if (engineRef.current === engine) {
          engineRef.current = null;
          engine?.dispose();
        }
        setWebgl("unavailable");
      });
      engineRef.current = engine;
      // Never replay table history that was already on screen when this
      // layer mounted (a mid-match reload must not fire a burst volley).
      seenRef.current = new Set(cues.map((cue) => cue.id));
      setWebgl("ready");
    } catch {
      engineRef.current = null;
      // A failed constructor may have acquired the context but not finished
      // wiring the scene; release it so no orphan context lingers.
      if (!engine) releaseSharedTableFx();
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
  }, [effects, motionAllowed]);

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
      data-webgl-contexts={webgl === "ready" ? tableFxContextCount() : 0}
      data-cue-count={cues.length}
      data-last-cue={lastCue ? `${lastCue.kind}:${lastCue.soundKey}` : ""}
      aria-hidden="true"
    />
  );
}
