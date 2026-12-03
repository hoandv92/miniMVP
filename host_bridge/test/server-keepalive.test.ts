import { describe, expect, it } from "vitest";
import { KEEP_ALIVE_TIMEOUT_MS, createServer } from "../src/server.js";

// n8n (Docker) reuses idle keep-alive sockets to host.docker.internal. With Node's default 5 s keep-alive the server closed a
// socket that n8n then reused; Docker did not pass the close on, and /logic/validate-ai hung 30 s (H0372, 2026-12-02).
describe("host_bridge keep-alive", () => {
  it("keeps idle connections longer than the n8n client may hold them, and headers wait longer than keep-alive", () => {
    const server = createServer({ secret: "s".repeat(32), dataRoot: ".", logger: { write: async () => undefined } });
    expect(KEEP_ALIVE_TIMEOUT_MS).toBeGreaterThanOrEqual(65_000);
    expect(server.keepAliveTimeout).toBe(KEEP_ALIVE_TIMEOUT_MS);
    expect(server.headersTimeout).toBeGreaterThan(server.keepAliveTimeout);
  });
});
