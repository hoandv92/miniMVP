import { describe, expect, it } from "vitest";
import {
  BOT_COMMAND_DESCRIPTION_MAX,
  BOT_COMMAND_NAME_PATTERN,
  BOT_COMMANDS,
  BOT_COMMANDS_MAX,
  MENU_COMMAND,
} from "../src/logic/bot-commands.js";
import { KNOWN_COMMANDS, routeCommand } from "../src/logic/commands.js";

const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
const SKU = "A0123";
/** A typed argument that every SKU command accepts (flow commands take none). */
const ARG_BY_COMMAND: Record<string, string> = { resume_flow: "", login_flow: "" };
const SKU_ROW = { sku: SKU, status: "images", image_round: 0, status_before_block: "" };
/** Commands that only answer "not supported yet": never suggested (MNU-11). */
const NOT_SUGGESTED = ["today", "relaunch", "addpage", "pause", "resume"];
/** The list of docs/contracts/telegram.md "Gợi ý lệnh", in its order. */
const CONTRACT_LIST = ["menu", "status", "intake", "images", "write", "post", "ads", "prompt", "video", "retry", "resume_flow", "login_flow", "win", "fail", "testing", "cancel"];

const names = BOT_COMMANDS.map((entry) => entry.command);

describe("BOT_COMMANDS (MNU-11)", () => {
  it("is exactly the contract list, in order", () => {
    expect(names).toEqual(CONTRACT_LIST);
  });

  it("fits the Bot API limits: names [a-z0-9_]{1,32}, unique, descriptions 1-256 characters, at most 100 commands", () => {
    expect(BOT_COMMANDS.length).toBeLessThanOrEqual(BOT_COMMANDS_MAX);
    expect(new Set(names).size).toBe(names.length);
    for (const { command, description } of BOT_COMMANDS) {
      expect(command).toMatch(BOT_COMMAND_NAME_PATTERN);
      expect(description.length).toBeGreaterThanOrEqual(1);
      expect(description.length).toBeLessThanOrEqual(BOT_COMMAND_DESCRIPTION_MAX);
    }
  });

  it("each description shows the syntax of its command", () => {
    for (const { command, description } of BOT_COMMANDS) {
      expect(description).toContain(`/${command}`);
    }
  });

  it("every command except /menu is really handled by routeCommand (never supported: false)", () => {
    for (const command of names.filter((name) => name !== MENU_COMMAND)) {
      const route = routeCommand({ command, arg: ARG_BY_COMMAND[command] ?? SKU, sku_pattern: PATTERN, sku_row: SKU_ROW });
      expect(route.supported, `/${command}`).not.toBe(false);
      expect(route.known, `/${command}`).not.toBe(false);
    }
  });

  it("leaves out every command routeCommand only answers 'not supported yet'", () => {
    for (const command of NOT_SUGGESTED) {
      expect(names).not.toContain(command);
      // Proves the check above is not vacuous: these really fall through to the "not supported" reply.
      expect(routeCommand({ command, arg: SKU, sku_pattern: PATTERN, sku_row: SKU_ROW })).toMatchObject({ supported: false, known: true });
    }
    const unsupportedKnown = KNOWN_COMMANDS.filter((command) => routeCommand({ command, arg: SKU, sku_pattern: PATTERN, sku_row: SKU_ROW }).supported === false);
    expect([...unsupportedKnown].sort()).toEqual([...NOT_SUGGESTED].sort());
  });

  it("does not suggest /ping (diagnosis only) nor /start", () => {
    expect(names).not.toContain("ping");
    expect(names).not.toContain("start");
  });
});
