import * as THREE from "three";
import type { EffectCue } from "./cues.js";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: THREE.Color;
}

interface AmbientMote {
  x: number;
  y: number;
  phase: number;
  speed: number;
  color: THREE.Color;
}

const MAX_BURST_PARTICLES = 420;
const AMBIENT_COUNT = 74;

function elementAnchor(
  host: HTMLElement,
  cue: EffectCue,
): { x: number; y: number } {
  const board =
    host.closest<HTMLElement>(".board-wrap") ?? host.parentElement ?? host;
  const hostRect = host.getBoundingClientRect();
  const toLocal = (rect: DOMRect): { x: number; y: number } => ({
    x: ((rect.left + rect.width / 2 - hostRect.left) / hostRect.width) * 2 - 1,
    y: -(((rect.top + rect.height / 2 - hostRect.top) / hostRect.height) * 2 - 1),
  });

  if (cue.targetId) {
    const card = board.querySelector<HTMLElement>(
      `[data-testid="board-card"][data-instance-id="${cssEscape(cue.targetId)}"]`,
    );
    if (card) return toLocal(card.getBoundingClientRect());
  }
  if (cue.side && cue.row) {
    const row = board.querySelector<HTMLElement>(
      `[data-testid="row"][data-side="${cue.side}"][data-row="${cue.row}"]`,
    );
    if (row) return toLocal(row.getBoundingClientRect());
  }
  if (cue.side) {
    const rows = board.querySelectorAll<HTMLElement>(
      `[data-testid="row"][data-side="${cue.side}"]`,
    );
    if (rows.length > 0) {
      const rects = Array.from(rows).map((row) => row.getBoundingClientRect());
      const left = Math.min(...rects.map((rect) => rect.left));
      const right = Math.max(...rects.map((rect) => rect.right));
      const top = Math.min(...rects.map((rect) => rect.top));
      const bottom = Math.max(...rects.map((rect) => rect.bottom));
      return toLocal(
        new DOMRect(
          left,
          top,
          Math.max(1, right - left),
          Math.max(1, bottom - top),
        ),
      );
    }
  }
  return { x: 0, y: 0 };
}

function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function vfxColors(cue: EffectCue): [string, string] {
  switch (cue.vfxType) {
    case "meteor":
      return ["#ffb066", "#c2410c"];
    case "lightning":
      return ["#d8ecff", "#6aa8e8"];
    case "heal_pulse":
      return ["#a8e6c4", "#4f9b78"];
    case "shield_pop":
      return ["#b8dcf4", "#5d90b8"];
    case "bleed_drop":
      return ["#e48a8a", "#8f2a2a"];
    case "lock_chain":
      return ["#c9a6ec", "#5c3f7a"];
    case "boost_spark":
      return ["#c7f0d8", "#6ea889"];
    case "hit_slash":
      return ["#ffd7c2", "#b4533f"];
    case "rally_wave":
      return ["#f0d999", "#a8792c"];
    default:
      return cue.rarity.colors;
  }
}

/**
 * One WebGL context for the whole client. A probe context followed by a
 * renderer context doubles the browser's context budget; instead the first
 * mount creates a canvas, takes its context and hands the same pair to Three.
 * Re-mounting the effects layer moves that canvas and reuses the context.
 */
interface SharedRenderer {
  renderer: THREE.WebGLRenderer;
  canvas: HTMLCanvasElement;
}

let sharedRenderer: SharedRenderer | null = null;
let rendererUnavailable = false;
let createdContextCount = 0;

export function tableFxContextCount(): number {
  return createdContextCount;
}

function acquireSharedRenderer(): SharedRenderer | null {
  if (sharedRenderer) return sharedRenderer;
  if (rendererUnavailable || typeof document === "undefined") return null;
  let canvas: HTMLCanvasElement | null = null;
  let context: WebGL2RenderingContext | WebGLRenderingContext | null = null;
  try {
    canvas = document.createElement("canvas");
    const attributes: WebGLContextAttributes = {
      alpha: true,
      antialias: false,
      depth: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: "low-power",
    };
    context =
      canvas.getContext("webgl2", attributes) ??
      canvas.getContext("webgl", attributes);
    if (!context) {
      rendererUnavailable = true;
      return null;
    }
    const renderer = new THREE.WebGLRenderer({
      canvas,
      context,
      alpha: true,
      antialias: false,
      powerPreference: "low-power",
      premultipliedAlpha: true,
    });
    renderer.setClearColor(0x000000, 0);
    sharedRenderer = { renderer, canvas };
    createdContextCount += 1;
    return sharedRenderer;
  } catch {
    rendererUnavailable = true;
    try {
      if (context) {
        context.getExtension("WEBGL_lose_context")?.loseContext();
      }
    } catch {
      // ignore
    }
    sharedRenderer = null;
    return null;
  }
}

/** Only used when construction failed after the context was acquired. */
export function releaseSharedTableFx(): void {
  if (!sharedRenderer) return;
  try {
    sharedRenderer.renderer.forceContextLoss();
    sharedRenderer.renderer.dispose();
  } catch {
    // ignore
  }
  sharedRenderer.canvas.remove();
  sharedRenderer = null;
  rendererUnavailable = true;
}

function markContextLost(): void {
  sharedRenderer = null;
  rendererUnavailable = true;
}

/**
 * A transparent Three.js layer above the felt. It only draws light: ambient
 * motes and short burst particles. The canvas is pointer-events:none so it
 * can never intercept a drag, tap, target or button, and it reads positions
 * from public DOM anchors only.
 */
export class TableFxEngine {
  private readonly host: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly canvas: HTMLCanvasElement;
  private readonly onUnavailable?: () => void;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.OrthographicCamera;
  private readonly ambient: THREE.Points;
  private readonly ambientGeometry = new THREE.BufferGeometry();
  private readonly ambientMotes: AmbientMote[] = [];
  private readonly burstGeometry = new THREE.BufferGeometry();
  private readonly burstPoints: THREE.Points;
  private readonly burstMaterial: THREE.ShaderMaterial;
  private readonly particles: Particle[] = [];
  private readonly positions = new Float32Array(MAX_BURST_PARTICLES * 3);
  private readonly colors = new Float32Array(MAX_BURST_PARTICLES * 3);
  private readonly sizes = new Float32Array(MAX_BURST_PARTICLES);
  private frame = 0;
  private lastTime = 0;
  private raf: number | null = null;
  private readonly resizeObserver: ResizeObserver | null = null;
  private readonly onVisibility = (): void => {
    if (document.hidden) this.pause();
    else this.resume();
  };
  private readonly onContextLost = (event: Event): void => {
    event.preventDefault();
    this.pause();
    markContextLost();
    this.onUnavailable?.();
  };

  constructor(host: HTMLElement, onUnavailable?: () => void) {
    this.host = host;
    this.onUnavailable = onUnavailable;
    const shared = acquireSharedRenderer();
    if (!shared) throw new Error("WebGL context unavailable");
    this.renderer = shared.renderer;
    this.canvas = shared.canvas;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.canvas.className = "table-fx-canvas";
    this.canvas.addEventListener("webglcontextlost", this.onContextLost);
    host.appendChild(this.canvas);

    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    const aspect = width / height;
    this.camera = new THREE.OrthographicCamera(-aspect, aspect, 1, -1, 0.1, 10);
    this.camera.position.z = 1;
    this.resize();

    for (let index = 0; index < AMBIENT_COUNT; index++) {
      this.ambientMotes.push({
        x: Math.random() * 2 - 1,
        y: Math.random() * 2 - 1,
        phase: Math.random() * Math.PI * 2,
        speed: 0.08 + Math.random() * 0.18,
        color: new THREE.Color(index % 5 === 0 ? "#e7cd8b" : "#8fb9a2"),
      });
    }
    const ambientPositions = new Float32Array(AMBIENT_COUNT * 3);
    const ambientColors = new Float32Array(AMBIENT_COUNT * 3);
    this.ambientMotes.forEach((mote, index) => {
      ambientPositions[index * 3] = mote.x;
      ambientPositions[index * 3 + 1] = mote.y;
      ambientPositions[index * 3 + 2] = 0;
      ambientColors[index * 3] = mote.color.r;
      ambientColors[index * 3 + 1] = mote.color.g;
      ambientColors[index * 3 + 2] = mote.color.b;
    });
    this.ambientGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(ambientPositions, 3),
    );
    this.ambientGeometry.setAttribute(
      "color",
      new THREE.BufferAttribute(ambientColors, 3),
    );
    this.ambient = new THREE.Points(
      this.ambientGeometry,
      new THREE.PointsMaterial({
        size: 1.7,
        sizeAttenuation: false,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        vertexColors: true,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.scene.add(this.ambient);

    this.burstGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(this.positions, 3),
    );
    this.burstGeometry.setAttribute(
      "color",
      new THREE.BufferAttribute(this.colors, 3),
    );
    this.burstGeometry.setAttribute(
      "size",
      new THREE.BufferAttribute(this.sizes, 1),
    );
    this.burstMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute float size;
        varying vec3 vColor;
        void main() {
          vColor = color;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        void main() {
          vec2 centered = gl_PointCoord - vec2(0.5);
          float distanceToCenter = length(centered);
          if (distanceToCenter > 0.5) discard;
          float alpha = 1.0 - distanceToCenter * 2.0;
          gl_FragColor = vec4(vColor, alpha);
        }
      `,
    });
    this.burstPoints = new THREE.Points(this.burstGeometry, this.burstMaterial);
    this.burstPoints.frustumCulled = false;
    this.scene.add(this.burstPoints);

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(host);
    } else {
      this.resizeObserver = null;
      window.addEventListener("resize", this.resize);
    }
    document.addEventListener("visibilitychange", this.onVisibility);
    this.lastTime = performance.now();
    this.resume();
  }

  private readonly resize = (): void => {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    const aspect = width / height;
    this.camera.left = -aspect;
    this.camera.right = aspect;
    this.camera.top = 1;
    this.camera.bottom = -1;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  };

  burst(cue: EffectCue): void {
    const anchor = elementAnchor(this.host, cue);
    const [primary, secondary] = vfxColors(cue);
    const palette = [new THREE.Color(primary), new THREE.Color(secondary)];
    const isFlourish =
      cue.kind === "play" && cue.rarity.rarity === "legendary";
    const baseCount = 10 + Math.round(cue.intensity * 26);
    const count = Math.min(
      isFlourish ? baseCount + 26 : baseCount,
      MAX_BURST_PARTICLES - this.particles.length,
    );
    const spread = cue.kind === "round" || cue.kind === "match" ? 0.8 : 0.22;
    for (let index = 0; index < count; index++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = (isFlourish ? 0.35 : 0.18) + Math.random() * 0.5;
      const life = (isFlourish ? 0.9 : 0.55) + Math.random() * 0.6;
      this.particles.push({
        x:
          anchor.x +
          (Math.random() - 0.5) * spread * (isFlourish ? 1.5 : 0.8),
        y:
          anchor.y +
          (Math.random() - 0.5) * spread * (isFlourish ? 1.2 : 0.6),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed + (isFlourish ? 0.2 : 0.05),
        life,
        maxLife: life,
        size: 1.6 + Math.random() * 2.4,
        color: palette[index % 2]!.clone(),
      });
    }
    if (this.particles.length > MAX_BURST_PARTICLES) {
      this.particles.splice(0, this.particles.length - MAX_BURST_PARTICLES);
    }
    this.resume();
  }

  private tick = (now: number): void => {
    this.raf = null;
    const delta = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.frame += 1;

    const ambientPositions = this.ambientGeometry.getAttribute(
      "position",
    ) as THREE.BufferAttribute;
    const time = now / 1000;
    this.ambientMotes.forEach((mote, index) => {
      const x = mote.x + Math.sin(time * mote.speed + mote.phase) * 0.012;
      const y = mote.y + Math.cos(time * mote.speed * 0.8 + mote.phase) * 0.01;
      ambientPositions.setXYZ(index, x, y, 0);
    });
    ambientPositions.needsUpdate = true;

    for (let index = this.particles.length - 1; index >= 0; index--) {
      const particle = this.particles[index]!;
      particle.life -= delta;
      if (particle.life <= 0) {
        this.particles.splice(index, 1);
        continue;
      }
      particle.x += particle.vx * delta;
      particle.y += particle.vy * delta;
      particle.vy -= 0.34 * delta;
      particle.vx *= 0.985;
    }

    for (let index = 0; index < MAX_BURST_PARTICLES; index++) {
      const particle = this.particles[index];
      if (!particle) {
        this.sizes[index] = 0;
        this.positions[index * 3] = 0;
        this.positions[index * 3 + 1] = 0;
        continue;
      }
      const fade = particle.life / particle.maxLife;
      this.sizes[index] = particle.size * (0.35 + fade * 0.65);
      this.positions[index * 3] = particle.x;
      this.positions[index * 3 + 1] = particle.y;
      this.positions[index * 3 + 2] = 0;
      this.colors[index * 3] = particle.color.r * fade;
      this.colors[index * 3 + 1] = particle.color.g * fade;
      this.colors[index * 3 + 2] = particle.color.b * fade;
    }
    (this.burstGeometry.getAttribute("position") as THREE.BufferAttribute)
      .needsUpdate = true;
    (this.burstGeometry.getAttribute("color") as THREE.BufferAttribute)
      .needsUpdate = true;
    (this.burstGeometry.getAttribute("size") as THREE.BufferAttribute)
      .needsUpdate = true;

    this.renderer.render(this.scene, this.camera);
    this.raf = window.requestAnimationFrame(this.tick);
  };

  private resume(): void {
    if (this.raf !== null || document.hidden) return;
    this.lastTime = performance.now();
    this.raf = window.requestAnimationFrame(this.tick);
  }

  private pause(): void {
    if (this.raf !== null) {
      window.cancelAnimationFrame(this.raf);
      this.raf = null;
    }
  }

  dispose(): void {
    this.pause();
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    document.removeEventListener("visibilitychange", this.onVisibility);
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    } else {
      window.removeEventListener("resize", this.resize);
    }
    this.ambientGeometry.dispose();
    this.burstGeometry.dispose();
    (this.ambient.material as THREE.Material).dispose();
    this.burstMaterial.dispose();
    this.scene.clear();
    // The renderer and its single context stay alive for the next mount.
    this.canvas.remove();
  }
}
