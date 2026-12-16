import { setDefaultResultOrder } from "node:dns";
import { existsSync, readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Config, ConfigError, loadConfig } from "./config.js";
import { createFlowRuntime } from "./flow/runtime.js";
import { createGeminiKeyPool, type GeminiApi } from "./gemini/client.js";
import { createGeminiSettingsSource } from "./gemini/settings.js";
import { BRIDGE_SECRET_HEADER, isAuthorized, isPublicRoute } from "./http/auth.js";
import { HttpStatus, notFoundError, sendError, sendJson, toApiError, unauthorizedError } from "./http/errors.js";
import { createRequestLogger, type RequestLogger } from "./http/log.js";
import { handleFilesRoute } from "./routes/files.js";
import { geminiHealth, handleGeminiRoute } from "./routes/gemini.js";
import { handleLogicRoute } from "./routes/logic.js";
import { handleTelegramRoute } from "./routes/telegram.js";
import { createBotCommandsSync } from "./telegram/bot-commands-sync.js";
import { createTelegramClient, type TelegramApi } from "./telegram/client.js";
import { createN8nForwarder } from "./telegram/forwarder.js";
import { buildFailureAlertText, createInboxLogWriter, createInboxLoop, type InboxLoop, type InboxStatus } from "./telegram/inbox-loop.js";
import { createOffsetStore } from "./telegram/offset-store.js";
import { type FlowJobsApi, type FlowLoginSession, type FlowRouteDeps, flowHealth, handleFlowRoute } from "./routes/flow.js";

export type { FlowJobsApi, FlowLoginSession } from "./routes/flow.js";

const ROUTE_HEALTH = "/health";
/** Start argument that leaves the Telegram inbox loop off (rollback to the n8n schedule, ADR 0014). */
export const NO_TELEGRAM_INBOX_ARG = "--no-telegram-inbox";
/** What `/health` reports when no inbox loop runs (no bot token, or switched off). */
const INBOX_STOPPED: InboxStatus = { running: false, last_ok_at: null, last_error_code: null, consecutive_failures: 0, n8n_reachable: null };
const URL_BASE = "http://localhost";
const FLOW_UNAVAILABLE_PREFIX_VI = "Module Flow không khởi động được nên không nhận job";
const ENV_FILE_URL = new URL("../../.env", import.meta.url);
/** Tunable Gemini relay settings (AI-1, amend 2026-11-26), reread when the file changes. */
const GEMINI_SETTINGS_FILE_URL = new URL("../../sop/gemini.json", import.meta.url);

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
};
export const VERSION = packageJson.version;

export interface ServerOptions extends Pick<Config, "secret" | "dataRoot"> {
  /** Defaults to the daily JSONL logger under `<dataRoot>\logs\`. */
  logger?: RequestLogger;
  /** The module's Chrome session. Without it, POST /flow/open-login answers FLOW_UNAVAILABLE. */
  flowSession?: FlowLoginSession;
  /** The Flow job queue. Without it, the job routes answer FLOW_UNAVAILABLE. */
  flowJobs?: FlowJobsApi;
  /** Why the flow runtime is missing; `/health` then reports `flow.state=paused` with it. */
  flowUnavailableReason_vi?: string;
  /** Telegram relay (TG-3). Without it, /telegram/* answers TELEGRAM_UNAVAILABLE. */
  telegram?: TelegramApi;
  /** Gemini multi-key rotation relay (AI-1). Without it, /gemini/* answers GEMINI_UNAVAILABLE. */
  gemini?: GeminiApi;
  /** The Telegram inbox loop whose status `/health` reports (TGL-8). The caller starts and stops it. */
  telegramInbox?: Pick<InboxLoop, "status">;
  /** Optional SOP folder override for tests; defaults to repo `sop/`. */
  sopRoot?: string;
}

type RouteDeps = FlowRouteDeps & { telegram?: TelegramApi; gemini?: GeminiApi; telegramInbox?: Pick<InboxLoop, "status">; dataRoot: string; sopRoot?: string };

/** Per-request state handlers may fill in (for example the SKU) so it lands in the request log. */
interface RequestContext {
  method: string;
  path: string;
  sku: string | null;
  /** Gemini model that answered (gemini/generate only). */
  model?: string;
  /** Summary of every Gemini try (gemini/generate only). */
  attempts?: string;
}

async function route(req: IncomingMessage, ctx: RequestContext, res: ServerResponse, deps: RouteDeps): Promise<void> {
  if (ctx.method === "GET" && ctx.path === ROUTE_HEALTH) {
    sendJson(res, HttpStatus.Ok, { ok: true, version: VERSION, flow: flowHealth(deps), gemini: geminiHealth(deps), telegram_inbox: deps.telegramInbox?.status() ?? INBOX_STOPPED });
    return;
  }
  if (await handleFlowRoute(req, res, ctx, deps)) {
    return;
  }
  if (await handleTelegramRoute(req, res, ctx, deps)) {
    return;
  }
  if (await handleGeminiRoute(req, res, ctx, deps)) {
    return;
  }
  if (await handleFilesRoute(req, res, ctx, deps)) {
    return;
  }
  if (await handleLogicRoute(req, res, ctx, deps)) {
    return;
  }
  sendError(res, notFoundError(ctx.method, ctx.path));
}

function attachRequestLog(res: ServerResponse, ctx: RequestContext, logger: RequestLogger): void {
  const startedAt = performance.now();
  res.once("close", () => {
    const entry = {
      method: ctx.method,
      path: ctx.path,
      sku: ctx.sku,
      ...(ctx.model ? { model: ctx.model } : {}),
      ...(ctx.attempts ? { attempts: ctx.attempts } : {}),
      status: res.statusCode,
      duration_ms: Math.round(performance.now() - startedAt),
    };
    // A failing logger must never crash the process or affect the response.
    logger.write(entry).catch(() => undefined);
  });
}

/** Idle keep-alive time of a connection: longer than the idle time n8n's HTTP agent keeps a socket for reuse. */
export const KEEP_ALIVE_TIMEOUT_MS = 65_000;
/** Node needs headersTimeout above keepAliveTimeout, or a reused socket can be cut while a request is arriving. */
const HEADERS_TIMEOUT_MARGIN_MS = 1_000;

export function createServer(options: ServerOptions): Server {
  const { secret, dataRoot } = options;
  const logger = options.logger ?? createRequestLogger({ dataRoot, secret });
  const deps: RouteDeps = {
    flowSession: options.flowSession,
    flowJobs: options.flowJobs,
    flowUnavailableReason_vi: options.flowUnavailableReason_vi,
    telegram: options.telegram,
    gemini: options.gemini,
    telegramInbox: options.telegramInbox,
    dataRoot,
    sopRoot: options.sopRoot,
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const ctx: RequestContext = { method: req.method ?? "", path: "/", sku: null };
    attachRequestLog(res, ctx, logger);
    try {
      // Only the pathname is kept: the query string never reaches routing or the log.
      ctx.path = new URL(req.url ?? "/", URL_BASE).pathname;
      // Authentication runs before routing so unknown routes reveal nothing without the secret.
      if (!isPublicRoute(ctx.method, ctx.path) && !isAuthorized(req, secret)) {
        sendError(res, unauthorizedError(BRIDGE_SECRET_HEADER));
        return;
      }
      await route(req, ctx, res, deps);
    } catch (error) {
      if (!res.headersSent) {
        sendError(res, toApiError(error));
      } else {
        res.destroy();
      }
    }
  };

  const server = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    // handle() catches everything it can; this guard only keeps a failing error response from going unhandled.
    handle(req, res).catch(() => res.destroy());
  });
  // The client (n8n in Docker) must give up an idle socket before the server closes it; otherwise it can reuse a socket the
  // server already closed and, through host.docker.internal, wait for its whole timeout (H0372 /logic/validate-ai, 2026-12-02).
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = KEEP_ALIVE_TIMEOUT_MS + HEADERS_TIMEOUT_MARGIN_MS;
  return server;
}

function describeError(error: unknown): { message_vi: string; action_vi: string } {
  const guided = error as { message_vi?: unknown; action_vi?: unknown } | null;
  if (typeof guided?.message_vi === "string" && typeof guided.action_vi === "string") {
    return { message_vi: guided.message_vi, action_vi: guided.action_vi };
  }
  return {
    message_vi: `lỗi ${error instanceof Error ? error.name : typeof error} khi đọc trạng thái trong thư mục flow`,
    action_vi: "Xem cửa sổ host_bridge, sửa nguyên nhân rồi khởi động lại host_bridge.",
  };
}

/**
 * Builds the Flow module from its state files (no Chrome yet: Chrome starts with the first job or
 * /flow/open-login). A failure keeps host_bridge up; /health then reports `paused` with the reason.
 */
async function startFlow(config: Config): Promise<Pick<ServerOptions, "flowSession" | "flowJobs" | "flowUnavailableReason_vi">> {
  try {
    const runtime = await createFlowRuntime({
      dataRoot: config.dataRoot,
      chromeProfileDir: config.chromeProfileDir,
      chromeCdpPort: config.chromeCdpPort,
    });
    for (const warning of runtime.warnings()) {
      console.warn(`[flow] ${warning.code}: ${warning.message_vi} ${warning.action_vi}`);
    }
    return { flowSession: runtime.session, flowJobs: runtime.queue };
  } catch (error) {
    const { message_vi, action_vi } = describeError(error);
    console.error(`[flow] ${FLOW_UNAVAILABLE_PREFIX_VI}: ${message_vi} ${action_vi}`);
    return { flowUnavailableReason_vi: `${FLOW_UNAVAILABLE_PREFIX_VI}: ${message_vi}` };
  }
}

async function main(): Promise<void> {
  // The IPv6 route from this machine to api.telegram.org crawls (about 68 KB/s, measured 2026-12-12) while IPv4 is ~12x faster; Node picks the first address DNS returns.
  setDefaultResultOrder("ipv4first");
  if (existsSync(ENV_FILE_URL)) {
    process.loadEnvFile(fileURLToPath(ENV_FILE_URL));
  }
  let config: Config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message_vi);
      console.error(error.action_vi);
      process.exit(1);
    }
    throw error;
  }
  const flow = await startFlow(config);
  const telegram = config.telegramBotToken ? createTelegramClient({ token: config.telegramBotToken }) : undefined;
  const geminiSettings = createGeminiSettingsSource(fileURLToPath(GEMINI_SETTINGS_FILE_URL));
  const gemini = config.geminiApiKeys.length > 0 ? createGeminiKeyPool({ keys: config.geminiApiKeys, settings: geminiSettings.get }) : undefined;
  const setBotCommands = telegram ? createBotCommandsSync({ telegram }) : undefined;
  const inbox: InboxLoop | undefined =
    telegram && !process.argv.includes(NO_TELEGRAM_INBOX_ARG)
      ? createInboxLoop({
          telegram,
          forwarder: createN8nForwarder({ baseUrl: config.n8nBaseUrl, secret: config.secret }),
          offsetStore: createOffsetStore({ dataRoot: config.dataRoot }),
          log: createInboxLogWriter({ dataRoot: config.dataRoot }),
          // TGL-8: a failure streak (n8n down, workflow inactive) is told to Bắp Đại Ca; it needs the chat n8n has reported.
          onFailureAlert: (status) => {
            const chatId = inbox?.chatId();
            if (chatId) void telegram.sendMessage({ chatId, text: buildFailureAlertText(status) }).catch(() => undefined);
          },
          // MNU-11: the `/` suggestions of Bắp Đại Ca's chat, set once the chat is known; a failure is only logged.
          onChatId: (chatId) => {
            void setBotCommands?.(chatId);
          },
        })
      : undefined;
  const server = createServer({ ...config, ...flow, telegram, gemini, telegramInbox: inbox });
  server.listen(config.port, config.bind, () => {
    console.log(`host_bridge ${VERSION} listening on http://${config.bind}:${config.port}`);
    inbox?.start();
  });
  if (inbox) {
    server.once("close", () => {
      void inbox.stop();
    });
    // A signal listener stops Node from exiting by itself, so exit once the loop has stopped (Ctrl+C of `npm start`).
    const exitAfterStop = (): void => {
      void inbox.stop().finally(() => process.exit(0));
    };
    process.once("SIGINT", exitAfterStop);
    process.once("SIGTERM", exitAfterStop);
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  void main();
}
