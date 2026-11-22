/**
 * Deterministic JSON for hashes and dataset records.
 *
 * Object keys are sorted at every depth. Array order is preserved. Values that
 * JSON itself would drop (undefined object properties, functions) are omitted,
 * so two structurally equal documents always serialize to the same bytes
 * regardless of insertion order.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value));
}

function normalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      item === undefined || typeof item === "function" ? null : normalize(item),
    );
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source).sort()) {
    const item = source[key];
    if (item === undefined || typeof item === "function") continue;
    out[key] = normalize(item);
  }
  return out;
}
