import { describe, expect, it } from "vitest";
import { BOT_COMMANDS } from "../src/logic/bot-commands.js";
import { createBotCommandsSync, BOT_COMMANDS_MAX_ATTEMPTS } from "../src/telegram/bot-commands-sync.js";
import { type SetMyCommandsInput, TelegramError, TelegramErrorCode } from "../src/telegram/client.js";

const CHAT = "123456789";
const OTHER_CHAT = "987654321";

class FakeCommandsApi {
  readonly calls: SetMyCommandsInput[] = [];
  /** Outcome of each call in order; past the end every call succeeds. */
  constructor(private readonly outcomes: (Error | "throw-sync" | "ok")[] = []) {}

  setMyCommands(input: SetMyCommandsInput): Promise<void> {
    this.calls.push(input);
    const outcome = this.outcomes.shift() ?? "ok";
    if (outcome === "throw-sync") throw new Error("boom");
    return outcome === "ok" ? Promise.resolve() : Promise.reject(outcome);
  }
}

const rejected = () => new TelegramError(TelegramErrorCode.Network, "Không nối được tới Telegram từ máy chạy host_bridge.", "Kiểm mạng của máy rồi chạy lại.");

function setup(outcomes: (Error | "throw-sync" | "ok")[] = []) {
  const telegram = new FakeCommandsApi(outcomes);
  const logs: string[] = [];
  const sync = createBotCommandsSync({ telegram, log: (line) => logs.push(line) });
  return { telegram, logs, sync };
}

describe("createBotCommandsSync (MNU-11)", () => {
  it("sets BOT_COMMANDS for the owner chat the first time the chat id is known, and only once", async () => {
    const { telegram, logs, sync } = setup();
    await sync(CHAT);
    await sync(CHAT);
    await sync(CHAT);
    expect(telegram.calls).toEqual([{ chatId: CHAT, commands: BOT_COMMANDS }]);
    expect(logs).toEqual([]);
  });

  it("two reports while the call is still running make one call", async () => {
    const { telegram, sync } = setup();
    await Promise.all([sync(CHAT), sync(CHAT)]);
    expect(telegram.calls).toHaveLength(1);
  });

  it("a failure is only logged (code and Vietnamese text, no chat id) and never rejects", async () => {
    const { telegram, logs, sync } = setup([rejected()]);
    await expect(sync(CHAT)).resolves.toBeUndefined();
    expect(telegram.calls).toHaveLength(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain(TelegramErrorCode.Network);
    expect(logs[0]).toContain("gợi ý lệnh");
    expect(logs[0]).not.toContain(CHAT);
  });

  it("a synchronous throw of the client is caught and logged too", async () => {
    const { logs, sync } = setup(["throw-sync"]);
    await expect(sync(CHAT)).resolves.toBeUndefined();
    expect(logs).toHaveLength(1);
  });

  it("after a failure, a later report tries again; once it succeeds it stops", async () => {
    const { telegram, sync } = setup([rejected(), "ok"]);
    await sync(CHAT);
    await sync(CHAT);
    await sync(CHAT);
    expect(telegram.calls).toHaveLength(2);
  });

  it(`gives up for this run after ${BOT_COMMANDS_MAX_ATTEMPTS} failures (the next start tries again)`, async () => {
    const failures = Array.from({ length: BOT_COMMANDS_MAX_ATTEMPTS + 2 }, rejected);
    const { telegram, logs, sync } = setup(failures);
    for (let report = 0; report < BOT_COMMANDS_MAX_ATTEMPTS + 2; report += 1) {
      await sync(CHAT);
    }
    expect(telegram.calls).toHaveLength(BOT_COMMANDS_MAX_ATTEMPTS);
    expect(logs).toHaveLength(BOT_COMMANDS_MAX_ATTEMPTS);
  });

  it("a different chat id gets its own commands", async () => {
    const { telegram, sync } = setup();
    await sync(CHAT);
    await sync(OTHER_CHAT);
    expect(telegram.calls.map((call) => call.chatId)).toEqual([CHAT, OTHER_CHAT]);
  });
});
