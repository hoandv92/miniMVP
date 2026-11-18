import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

const VALID_SECRET = "s".repeat(32);

let dataRoot: string;

function baseEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    HOST_BRIDGE_SECRET: VALID_SECRET,
    CAMFLOW_DATA_ROOT: dataRoot,
    CHROME_PROFILE_DIR: join(dataRoot, "chrome-profile"),
    ...overrides,
  };
}

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-config-"));
});

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
});

describe("loadConfig", () => {
  it("applies defaults when only required values are set", () => {
    const config = loadConfig(baseEnv());
    expect(config.port).toBe(8790);
    expect(config.bind).toBe("127.0.0.1");
    expect(config.chromeCdpPort).toBe(9333);
    expect(config.n8nBaseUrl).toBe("http://localhost:5678");
    expect(config.n8nApiKey).toBeUndefined();
    expect(config.dataRoot).toBe(dataRoot);
  });

  it("parses explicit numeric values", () => {
    const config = loadConfig(baseEnv({ HOST_BRIDGE_PORT: "8800", CHROME_CDP_PORT: "9444" }));
    expect(config.port).toBe(8800);
    expect(config.chromeCdpPort).toBe(9444);
  });

  it("rejects a secret shorter than 32 characters", () => {
    expect(() => loadConfig(baseEnv({ HOST_BRIDGE_SECRET: "short" }))).toThrow(ConfigError);
    try {
      loadConfig(baseEnv({ HOST_BRIDGE_SECRET: "short" }));
    } catch (error) {
      expect((error as ConfigError).fields).toContain("HOST_BRIDGE_SECRET");
    }
  });

  it("rejects a missing secret", () => {
    expect(() => loadConfig(baseEnv({ HOST_BRIDGE_SECRET: undefined }))).toThrow(ConfigError);
  });

  it("rejects a data root that does not exist", () => {
    const missing = join(dataRoot, "does-not-exist");
    try {
      loadConfig(baseEnv({ CAMFLOW_DATA_ROOT: missing }));
      expect.unreachable("loadConfig should throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).fields).toContain("CAMFLOW_DATA_ROOT");
    }
  });

  it("rejects a relative data root", () => {
    expect(() => loadConfig(baseEnv({ CAMFLOW_DATA_ROOT: "camflow" }))).toThrow(ConfigError);
  });

  for (const bind of ["127.0.0.1", "127.0.0.2", "::1"]) {
    it(`accepts loopback bind ${bind}`, () => {
      expect(loadConfig(baseEnv({ HOST_BRIDGE_BIND: bind })).bind).toBe(bind);
    });
  }

  // Decision 0007: host_bridge listens on loopback only; widening it needs a new decision and a code change.
  for (const bind of ["0.0.0.0", "::", "192.168.1.10", "172.26.208.1", "localhost", "example.com"]) {
    it(`rejects non-loopback bind ${bind}`, () => {
      try {
        loadConfig(baseEnv({ HOST_BRIDGE_BIND: bind }));
        expect.unreachable("loadConfig should throw");
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        expect((error as ConfigError).fields).toContain("HOST_BRIDGE_BIND");
      }
    });
  }

  it("rejects a port outside the valid range", () => {
    expect(() => loadConfig(baseEnv({ HOST_BRIDGE_PORT: "70000" }))).toThrow(ConfigError);
  });

  it("reports the problem in Vietnamese without leaking the secret", () => {
    const secret = "leaky-secret";
    try {
      loadConfig(baseEnv({ HOST_BRIDGE_SECRET: secret }));
      expect.unreachable("loadConfig should throw");
    } catch (error) {
      const configError = error as ConfigError;
      expect(configError.message_vi).toContain("HOST_BRIDGE_SECRET");
      expect(configError.action_vi.length).toBeGreaterThan(0);
      expect(configError.message).not.toContain(secret);
      expect(configError.message_vi).not.toContain(secret);
    }
  });
});
