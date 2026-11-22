import { describe, expect, it } from "vitest";
import { ApiError } from "../src/api.js";
import {
  isForeignSandboxSession,
  isMissingSandboxSession,
  sandboxErrorMessage,
} from "../src/sandbox/errors.js";

describe("sandbox error classification", () => {
  it("tears down only for the actual missing-session code", () => {
    expect(
      isMissingSandboxSession(
        new ApiError(404, "SANDBOX_NOT_FOUND", "Sandbox not found"),
      ),
    ).toBe(true);
    expect(
      isMissingSandboxSession(new ApiError(404, "UNKNOWN_CARD", "Unknown card")),
    ).toBe(false);
    expect(
      isMissingSandboxSession(
        new ApiError(404, "DECK_NOT_FOUND", "Sandbox deck not found"),
      ),
    ).toBe(false);
    expect(
      isMissingSandboxSession(new ApiError(500, "INTERNAL", "Boom")),
    ).toBe(false);
    expect(isMissingSandboxSession(new Error("network"))).toBe(false);
  });

  it("classifies a foreign session separately from a missing one", () => {
    const foreign = new ApiError(403, "FORBIDDEN", "You do not own this sandbox");
    expect(isForeignSandboxSession(foreign)).toBe(true);
    expect(isMissingSandboxSession(foreign)).toBe(false);
    expect(
      isForeignSandboxSession(new ApiError(409, "SANDBOX_BUSY", "Busy")),
    ).toBe(false);
  });

  it("keeps the API code visible in the error banner", () => {
    expect(
      sandboxErrorMessage(
        new ApiError(404, "UNKNOWN_CARD", "Unknown card: missing:card"),
      ),
    ).toBe("Unknown card: missing:card (UNKNOWN_CARD)");
    expect(
      sandboxErrorMessage(
        new ApiError(404, "DECK_NOT_FOUND", "Sandbox deck not found"),
      ),
    ).toContain("DECK_NOT_FOUND");
  });
});
