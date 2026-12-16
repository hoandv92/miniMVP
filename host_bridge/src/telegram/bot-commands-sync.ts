/**
 * Sets the `/` command suggestions of Bắp Đại Ca's chat (MNU-11) once host_bridge knows that chat (n8n names it after
 * an accepted update, TGL-3). Best effort: a failure is logged and never thrown, and never holds the inbox loop.
 * A failed call is tried again on a later report, at most BOT_COMMANDS_MAX_ATTEMPTS times per run; the next start
 * tries again. Telegram keeps the commands across restarts, so one success per run is enough.
 */
import { type BotCommand, BOT_COMMANDS } from "../logic/bot-commands.js";
import { type TelegramApi, TelegramError } from "./client.js";

/** Failed `setMyCommands` calls after which this run stops trying. */
export const BOT_COMMANDS_MAX_ATTEMPTS = 3;
const LOG_PREFIX = "[telegram]";
const UNEXPECTED_CODE = "UNEXPECTED";

export interface BotCommandsSyncOptions {
  telegram: Pick<TelegramApi, "setMyCommands">;
  /** Defaults to BOT_COMMANDS. */
  commands?: readonly BotCommand[];
  /** Failure lines; defaults to console.warn. Never receives the chat id or the token. */
  log?: (line: string) => void;
  maxAttempts?: number;
}

/** Report of the owner chat id: sets the commands when still needed. The promise never rejects. */
export type BotCommandsSync = (chatId: string) => Promise<void>;

function describeFailure(error: unknown): string {
  if (error instanceof TelegramError) {
    return `${error.code}: ${error.message_vi} ${error.action_vi}`;
  }
  // Anything else may quote a URL (and so the token): only its kind is kept.
  return `${UNEXPECTED_CODE}: lỗi ${error instanceof Error ? error.name : typeof error}.`;
}

export function createBotCommandsSync(options: BotCommandsSyncOptions): BotCommandsSync {
  const { telegram } = options;
  const commands = options.commands ?? BOT_COMMANDS;
  const log = options.log ?? ((line: string) => console.warn(line));
  const maxAttempts = options.maxAttempts ?? BOT_COMMANDS_MAX_ATTEMPTS;
  let doneFor: string | null = null;
  let failures = 0;
  let inFlight: Promise<void> | null = null;

  async function attempt(chatId: string): Promise<void> {
    try {
      await telegram.setMyCommands({ chatId, commands });
      doneFor = chatId;
    } catch (error) {
      failures += 1;
      try {
        log(`${LOG_PREFIX} Chưa đặt được gợi ý lệnh cho chat của Bắp Đại Ca (lần ${failures}/${maxAttempts}) ${describeFailure(error)}`);
      } catch {
        // Logging must never break the caller.
      }
    }
  }

  return (chatId) => {
    if (inFlight) return inFlight;
    if (doneFor === chatId || failures >= maxAttempts) return Promise.resolve();
    const running = attempt(chatId).finally(() => {
      inFlight = null;
    });
    inFlight = running;
    return running;
  };
}
