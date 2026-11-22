import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchSession, PackRegistry } from "@opendeck/engine";
import type { DeckDefinition } from "@opendeck/shared";
import type { DeckService } from "../src/services/deck-service.js";
import { SandboxService } from "../src/services/sandbox-service.js";
import type { PackService } from "../src/services/pack-service.js";

const engineMocks = vi.hoisted(() => ({
  createMatch: vi.fn(),
  disposeMatch: vi.fn(),
  applyAction: vi.fn(),
  spawnCard: vi.fn(),
  getObservation: vi.fn(),
  getLogs: vi.fn(() => []),
}));

vi.mock("@opendeck/engine", () => ({
  createMatch: engineMocks.createMatch,
  disposeMatch: engineMocks.disposeMatch,
  applyAction: engineMocks.applyAction,
  spawnCard: engineMocks.spawnCard,
  getObservation: engineMocks.getObservation,
  getLogs: engineMocks.getLogs,
  EngineError: class EngineError extends Error {
    constructor(
      public readonly code: string,
      message: string,
    ) {
      super(message);
      this.name = "EngineError";
    }
  },
}));

const deck: DeckDefinition = {
  id: "deck-a",
  userId: null,
  name: "Sandbox Deck",
  leaderCardId: "leader-a",
  cardIds: ["card-a"],
  isPreset: true,
};

const baseRegistry: PackRegistry = {
  packs: new Map(),
  cards: new Map([
    ["card-a", { id: "card-a", name: "Card A", type: "unit" }],
  ]),
  decks: new Map([["deck-a", deck]]),
  leaders: new Map(),
  scripts: new Map(),
  errors: [],
} as unknown as PackRegistry;

const services: SandboxService[] = [];
const createdSessions: MatchSession[] = [];
let now = 1_000;
let currentRegistry = baseRegistry;

function fakeSession(matchId: string, registry = currentRegistry): MatchSession {
  return {
    matchId,
    registry,
    phase: "playing",
    activeSide: "p1",
    disposed: false,
    sides: {
      p1: { mulliganFinished: true, passed: false },
      p2: { mulliganFinished: true, passed: false },
    },
  } as unknown as MatchSession;
}

const packService = {
  getRegistry: () => currentRegistry,
} as unknown as PackService;

const deckService = {
  findUsableDeck: () => deck,
  validateForPlay: () => ({
    valid: true,
    totalCards: deck.cardIds.length,
    totalProvision: 0,
    provisionBudget: 165,
    skilledUnits: 0,
    skilledLimit: 6,
    errors: [],
  }),
  describePlayabilityFailure: () => "Invalid deck",
} as unknown as DeckService;

function makeService(
  options: {
    maxSessions?: number;
    ttlMs?: number;
    recorder?: unknown;
  } = {},
): SandboxService {
  const service = new SandboxService(packService, deckService, {
    maxSessions: options.maxSessions ?? 8,
    ttlMs: options.ttlMs ?? 10_000,
    sweepIntervalMs: 60_000,
    now: () => now,
    recorder: options.recorder as never,
  });
  services.push(service);
  return service;
}

function createInput() {
  return {
    mode: "control_both" as const,
    skipMulligan: true,
  };
}

beforeEach(() => {
  now = 1_000;
  currentRegistry = baseRegistry;
  createdSessions.length = 0;
  engineMocks.createMatch.mockReset();
  engineMocks.disposeMatch.mockReset();
  engineMocks.spawnCard.mockReset();
  engineMocks.getLogs.mockReset().mockReturnValue([]);
  engineMocks.applyAction.mockReset();
  engineMocks.getObservation.mockReset().mockImplementation(
    (_session: MatchSession, side: string) =>
      ({ matchId: "sandbox", viewerSide: side }) as never,
  );
  engineMocks.createMatch.mockImplementation(
    async ({ matchId, registry }: { matchId: string; registry: PackRegistry }) => {
      const session = fakeSession(matchId, registry);
      createdSessions.push(session);
      return session;
    },
  );
});

afterEach(() => {
  while (services.length > 0) {
    services.pop()?.disposeAll();
  }
});

describe("SandboxService lifecycle", () => {
  it("disposes an existing session and frees the record", async () => {
    const service = makeService();
    const created = await service.create("owner-a", createInput());
    const session = createdSessions.at(-1)!;

    expect(() => service.dispose(created.matchId, "owner-b")).toThrow(
      /do not own/i,
    );
    expect(engineMocks.disposeMatch).not.toHaveBeenCalled();

    service.dispose(created.matchId, "owner-a");
    expect(engineMocks.disposeMatch).toHaveBeenCalledTimes(1);
    expect(engineMocks.disposeMatch).toHaveBeenCalledWith(session);
    expect(() => service.getState(created.matchId, "owner-a")).toThrow(
      /not found/i,
    );
  });

  it("prunes abandoned sessions after the TTL and never prunes active use", async () => {
    const service = makeService({ ttlMs: 100 });
    const created = await service.create("owner-a", createInput());
    const session = createdSessions.at(-1)!;

    now += 50;
    expect(service.pruneAbandoned()).toBe(0);
    now += 60;
    expect(service.pruneAbandoned()).toBe(1);
    expect(engineMocks.disposeMatch).toHaveBeenCalledWith(session);
    expect(() => service.getState(created.matchId, "owner-a")).toThrow(
      /not found/i,
    );
  });

  it("evicts the oldest idle session at capacity", async () => {
    const service = makeService({ maxSessions: 2 });
    const first = await service.create("owner-a", createInput());
    now += 10;
    const second = await service.create("owner-b", createInput());
    now += 10;
    const third = await service.create("owner-c", createInput());

    expect(() => service.getState(first.matchId, "owner-a")).toThrow(
      /not found/i,
    );
    expect(service.getState(second.matchId, "owner-b").matchId).toBe(
      second.matchId,
    );
    expect(service.getState(third.matchId, "owner-c").matchId).toBe(
      third.matchId,
    );
    expect(engineMocks.disposeMatch).toHaveBeenCalledTimes(1);
  });

  it("does not prune, evict or dispose a session during an in-flight reset", async () => {
    const service = makeService({ maxSessions: 1, ttlMs: 100 });
    const created = await service.create("owner-a", createInput());
    const oldSession = createdSessions.at(-1)!;

    let release!: (session: MatchSession) => void;
    engineMocks.createMatch.mockImplementationOnce(
      () =>
        new Promise<MatchSession>((resolve) => {
          release = resolve;
        }),
    );

    const resetPromise = service.reset(created.matchId, "owner-a", {
      skipMulligan: true,
    });
    await vi.waitFor(() =>
      expect(engineMocks.createMatch).toHaveBeenCalledTimes(2),
    );

    now += 1_000;
    expect(service.pruneAbandoned()).toBe(0);
    expect(() => service.dispose(created.matchId, "owner-a")).toThrow(/busy/i);
    await expect(
      service.create("owner-b", createInput()),
    ).rejects.toThrow(/all sandbox slots are busy/i);

    const nextSession = fakeSession(created.matchId);
    release(nextSession);
    await resetPromise;

    expect(engineMocks.disposeMatch).toHaveBeenCalledTimes(1);
    expect(engineMocks.disposeMatch).toHaveBeenCalledWith(oldSession);
    expect(service.getState(created.matchId, "owner-a").matchId).toBe(
      created.matchId,
    );
  });

  it("keeps the working session when a replacement reset fails", async () => {
    const service = makeService();
    const created = await service.create("owner-a", createInput());
    const oldSession = createdSessions.at(-1)!;
    engineMocks.createMatch.mockRejectedValueOnce(new Error("lua init failed"));

    await expect(
      service.reset(created.matchId, "owner-a", { skipMulligan: true }),
    ).rejects.toThrow(/lua init failed/i);

    expect(engineMocks.disposeMatch).not.toHaveBeenCalled();
    expect(service.getState(created.matchId, "owner-a").matchId).toBe(
      created.matchId,
    );
    expect(oldSession).toBe(createdSessions.at(-1));
  });

  it("uses the match registry snapshot for spawning after a pack reload", async () => {
    const service = makeService();
    const created = await service.create("owner-a", createInput());

    currentRegistry = {
      ...baseRegistry,
      cards: new Map([
        ["card-b", { id: "card-b", name: "Card B", type: "unit" }],
      ]),
    } as unknown as PackRegistry;

    expect(() =>
      service.spawn(created.matchId, "owner-a", {
        side: "p1",
        cardId: "card-a",
        zone: "hand",
      }),
    ).not.toThrow();
    expect(engineMocks.spawnCard).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ cardId: "card-a" }),
    );

    expect(() =>
      service.spawn(created.matchId, "owner-a", {
        side: "p1",
        cardId: "card-b",
        zone: "hand",
      }),
    ).toThrow(/unknown card/i);
  });

  it("records distinct episode ids and lifecycle interruption reasons", async () => {
    let n = 0;
    const recorder = {
      startEpisode: vi.fn(() => ({
        episodeId: `ep_${++n}`,
        nextEventIndex: 0,
        kind: "sandbox",
      })),
      captureDecision: vi.fn(() => ({ p1: {}, p2: {}, sha256: "sha256:x" })),
      recordStep: vi.fn(),
      finishEpisode: vi.fn(),
      interruptEpisode: vi.fn(),
      reconcileActive: vi.fn(),
    };
    const service = makeService({ maxSessions: 1, ttlMs: 100, recorder });
    const first = await service.create("owner-a", createInput());
    const firstSession = createdSessions.at(-1)!;
    expect(recorder.startEpisode).toHaveBeenCalledTimes(1);

    service.dispose(first.matchId, "owner-a");
    expect(recorder.interruptEpisode).toHaveBeenLastCalledWith(
      expect.objectContaining({ episodeId: "ep_1" }),
      "sandbox_disposed",
      firstSession,
    );

    const second = await service.create("owner-a", createInput());
    const secondSession = createdSessions.at(-1)!;
    await service.reset(second.matchId, "owner-a", { skipMulligan: true });
    expect(recorder.interruptEpisode).toHaveBeenLastCalledWith(
      expect.objectContaining({ episodeId: "ep_2" }),
      "sandbox_reset",
      secondSession,
    );
    const startInput = recorder.startEpisode.mock.calls.at(-1)?.[0] as {
      parentEpisodeId?: string;
    };
    expect(startInput.parentEpisodeId).toBe("ep_2");

    now += 1_000;
    expect(service.pruneAbandoned()).toBe(1);
    expect(recorder.interruptEpisode).toHaveBeenLastCalledWith(
      expect.objectContaining({ episodeId: "ep_3" }),
      "sandbox_ttl",
      expect.anything(),
    );

    await service.create("owner-a", createInput());
    await service.create("owner-a", createInput());
    expect(recorder.interruptEpisode).toHaveBeenLastCalledWith(
      expect.objectContaining({ episodeId: "ep_4" }),
      "sandbox_evicted",
      expect.anything(),
    );

    service.disposeAll();
    expect(recorder.interruptEpisode).toHaveBeenLastCalledWith(
      expect.objectContaining({ episodeId: "ep_5" }),
      "server_shutdown",
      expect.anything(),
    );
    expect(n).toBe(5); // create, reset replacement, create, evicting create
  });

  it("disposeAll clears every record and future reads", async () => {
    const service = makeService();
    const first = await service.create("owner-a", createInput());
    const second = await service.create("owner-b", createInput());

    service.disposeAll();
    expect(engineMocks.disposeMatch).toHaveBeenCalledTimes(2);
    expect(() => service.getState(first.matchId, "owner-a")).toThrow(
      /not found/i,
    );
    expect(() => service.getState(second.matchId, "owner-b")).toThrow(
      /not found/i,
    );
  });
});
