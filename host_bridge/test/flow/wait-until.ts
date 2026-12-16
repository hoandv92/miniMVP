import { vi } from "vitest";
import { FLOW_WAIT_TIMEOUT_MS } from "../flow-timeouts.js";

/** `vi.waitFor` with the time budget of the Flow tests; returns as soon as the callback passes. */
export function waitUntil<T>(callback: () => T | Promise<T>): Promise<T> {
  return vi.waitFor(callback, { timeout: FLOW_WAIT_TIMEOUT_MS });
}
