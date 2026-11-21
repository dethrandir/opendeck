export interface SeededPrng {
  getState(): number;
  setState(state: number): void;
  next(): number;
  nextInt(min: number, max: number): number;
  shuffle<T>(items: T[]): T[];
}

export function hashSeed(seed: string | number): number {
  if (typeof seed === "number" && Number.isFinite(seed)) {
    return (seed >>> 0) || 0x9e3779b9;
  }
  const str = String(seed);
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) || 0x9e3779b9;
}

export function createPrng(seed: string | number = Date.now()): SeededPrng {
  let state = hashSeed(seed);

  function next(): number {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function nextInt(min: number, max: number): number {
    if (max <= min) return min;
    return min + Math.floor(next() * (max - min + 1));
  }

  function shuffle<T>(items: T[]): T[] {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = nextInt(0, i);
      const tmp = arr[i]!;
      arr[i] = arr[j]!;
      arr[j] = tmp;
    }
    return arr;
  }

  return {
    getState: () => state >>> 0,
    setState: (s: number) => {
      state = s >>> 0;
    },
    next,
    nextInt,
    shuffle,
  };
}
