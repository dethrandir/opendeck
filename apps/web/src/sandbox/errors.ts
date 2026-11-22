import { ApiError } from "../api.js";

/**
 * Sandbox error classification.
 *
 * A 404 is not enough to prove the server disposed the session: spawn returns
 * 404 UNKNOWN_CARD and reset can return 404 DECK_NOT_FOUND while the live table
 * remains healthy. Only the session code may tear down the client.
 */
export function isMissingSandboxSession(err: unknown): boolean {
  return err instanceof ApiError && err.code === "SANDBOX_NOT_FOUND";
}

export function isForeignSandboxSession(err: unknown): boolean {
  return err instanceof ApiError && err.code === "FORBIDDEN";
}

export function sandboxErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return err.code === "REQUEST_FAILED"
      ? err.message
      : `${err.message} (${err.code})`;
  }
  return err instanceof Error
    ? err.message
    : "The sandbox server did not answer.";
}
