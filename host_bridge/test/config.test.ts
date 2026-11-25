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

const TELEGRAM_TOKEN = "123456789:AAEhBP0av28jKz7QxYtLmNoPqRsTuVwXyZ_-1";

describe("loadConfig TELEGRAM_BOT_TOKEN", () => {
  it("is undefined when absent or empty", () => {
    expect(loadConfig(baseEnv()).telegramBotToken).toBeUndefined();
    expect(loadConfig(baseEnv({ TELEGRAM_BOT_TOKEN: "" })).telegramBotToken).toBeUndefined();
  });

  it("accepts a well-formed token", () => {
    expect(loadConfig(baseEnv({ TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN })).telegramBotToken).toBe(TELEGRAM_TOKEN);
  });

  it.each(["not-a-token", "123456789:short", "abc:AAEhBP0av28jKz7QxYtLmNoPqRsTuVwXyZ_-1", `${TELEGRAM_TOKEN} `])("rejects %j without echoing the value", (bad) => {
    let error: unknown;
    try {
      loadConfig(baseEnv({ TELEGRAM_BOT_TOKEN: bad }));
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigError);
    const config = error as ConfigError;
    expect(config.fields).toEqual(["TELEGRAM_BOT_TOKEN"]);
    const text = JSON.stringify([config.message, config.message_vi, config.action_vi]);
    expect(text).not.toContain(bad.trim());
    expect(text).toContain("TELEGRAM_BOT_TOKEN");
  });
});

const GEMINI_KEY_1 = `AIza${"A".repeat(35)}`;
const GEMINI_KEY_2 = `AIza${"B".repeat(35)}`;

describe("loadConfig GEMINI_API_KEYS", () => {
  it("defaults to an empty array when absent or blank", () => {
    expect(loadConfig(baseEnv()).geminiApiKeys).toEqual([]);
    expect(loadConfig(baseEnv({ GEMINI_API_KEYS: "" })).geminiApiKeys).toEqual([]);
    expect(loadConfig(baseEnv({ GEMINI_API_KEYS: " ,  " })).geminiApiKeys).toEqual([]);
  });

  it("parses comma/newline-separated keys (both AIza and AQ. formats), trims whitespace and deduplicates", () => {
    const aqKey = `AQ.${"Z".repeat(50)}`;
    const raw = ` ${GEMINI_KEY_1} , ${GEMINI_KEY_2},\n${GEMINI_KEY_1},${aqKey} `;
    expect(loadConfig(baseEnv({ GEMINI_API_KEYS: raw })).geminiApiKeys).toEqual([GEMINI_KEY_1, GEMINI_KEY_2, aqKey]);
  });

  it.each(["bad-key", "AIzaShort", `${GEMINI_KEY_1},leaky_bad_gemini_key_value`])("rejects %j without echoing any key", (bad) => {
    let error: unknown;
    try {
      loadConfig(baseEnv({ GEMINI_API_KEYS: bad }));
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigError);
    const config = error as ConfigError;
    expect(config.fields).toEqual(["GEMINI_API_KEYS"]);
    const text = JSON.stringify([config.message, config.message_vi, config.action_vi]);
    expect(text).not.toContain(GEMINI_KEY_1);
    expect(text).not.toContain("leaky_bad_gemini_key_value");
    expect(text).toContain("GEMINI_API_KEYS");
  });
});
