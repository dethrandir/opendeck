export const ENGINE_VERSION = "0.1.0";

export { EngineError } from "./errors.js";
export { canonicalJson } from "./canonical-json.js";
export {
  CONTENT_SNAPSHOT_SCHEMA_VERSION,
  contentSnapshotHash,
  createContentSnapshot,
  getCachedContentSnapshot,
  registryFromContentSnapshot,
  type ContentSnapshot,
} from "./content-snapshot.js";
export { createPrng, hashSeed, type SeededPrng } from "./prng.js";
export {
  loadPacksFromDir,
  type LoadedPack,
  type PackLoadError,
  type PackRegistry,
} from "./pack-loader.js";
export {
  validateDeck,
  type DeckValidationOptions,
} from "./deck-validator.js";
export {
  LuaSandbox,
  getSharedLuaWasm,
  type LuaSandboxOptions,
} from "./lua-sandbox.js";
export { getLegalActions } from "./legal-actions.js";
export { getObservation, redactEventForViewer } from "./observation.js";
export { extractMatchTelemetry } from "./telemetry.js";
export {
  applyAction,
  createMatch,
  disposeMatch,
  getLogs,
  spawnCard,
  type ApplyActionResult,
} from "./match-engine.js";
export type {
  CardInstance,
  CreateMatchOptions,
  LeaderInstance,
  MatchSession,
  MatchState,
  PlayerSetupInput,
  SideState,
  SpawnCardOptions,
} from "./types.js";
