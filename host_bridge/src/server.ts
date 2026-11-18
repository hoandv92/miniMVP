import { existsSync, readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Config, ConfigError, loadConfig } from "./config.js";
import { createFlowSession } from "./flow/browser/session.js";
import { BRIDGE_SECRET_HEADER, isAuthorized, isPublicRoute } from "./http/auth.js";
import {
  flowUnavailableError,
  HttpStatus,
  notFoundError,
  sendError,
  sendJson,
  toApiError,
  unauthorizedError,
} from "./http/errors.js";
import { createRequestLogger, type RequestLogger } from "./http/log.js";

const ROUTE_HEALTH = "/health";
const ROUTE_FLOW_OPEN_LOGIN = "/flow/open-login";
const URL_BASE = "http://localhost";
const ENV_FILE_URL = new URL("../../.env", import.meta.url);

export enum FlowState {
  Idle = "idle",
  Running = "running",
  Paused = "paused",
}

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
};
export const VERSION = packageJson.version;

/** What the server needs from the Chrome session; tests pass a fake. */
export interface FlowLoginSession {
  openLoginWindow(): Promise<void>;
}

export interface ServerOptions extends Pick<Config, "secret" | "dataRoot"> {
  /** Defaults to the daily JSONL logger under `<dataRoot>\logs\`. */
  logger?: RequestLogger;
  /** The module's Chrome session. Without it, flow routes answer FLOW_UNAVAILABLE. */
  flowSession?: FlowLoginSession;
}

interface RouteDeps {
  flowSession: FlowLoginSession | undefined;
}

/** Per-request state handlers may fill in (for example the SKU) so it lands in the request log. */
interface RequestContext {
  method: string;
  path: string;
  sku: string | null;
}

async function openFlowLogin(res: ServerResponse, deps: RouteDeps): Promise<void> {
  if (!deps.flowSession) {
    throw flowUnavailableError();
  }
  await deps.flowSession.openLoginWindow();
  sendJson(res, HttpStatus.Ok, {
    ok: true,
    message_vi:
      "Đã mở Chrome của module Flow tại https://flow.google.com/. Bắp Đại Ca tự đăng nhập Google trong cửa sổ đó; host_bridge không nhập mật khẩu.",
  });
}

async function route(ctx: RequestContext, res: ServerResponse, deps: RouteDeps): Promise<void> {
  if (ctx.method === "GET" && ctx.path === ROUTE_HEALTH) {
    sendJson(res, HttpStatus.Ok, { ok: true, version: VERSION, flow: { state: FlowState.Idle, reason_vi: null } });
    return;
  }
  if (ctx.method === "POST" && ctx.path === ROUTE_FLOW_OPEN_LOGIN) {
    await openFlowLogin(res, deps);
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
      status: res.statusCode,
      duration_ms: Math.round(performance.now() - startedAt),
    };
    // A failing logger must never crash the process or affect the response.
    logger.write(entry).catch(() => undefined);
  });
}

export function createServer(options: ServerOptions): Server {
  const { secret, dataRoot } = options;
  const logger = options.logger ?? createRequestLogger({ dataRoot, secret });
  const deps: RouteDeps = { flowSession: options.flowSession };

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
      await route(ctx, res, deps);
    } catch (error) {
      if (!res.headersSent) {
        sendError(res, toApiError(error));
      } else {
        res.destroy();
      }
    }
  };

  return createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    // handle() catches everything it can; this guard only keeps a failing error response from going unhandled.
    handle(req, res).catch(() => res.destroy());
  });
}

function main(): void {
  if (existsSync(ENV_FILE_URL)) {
    process.loadEnvFile(fileURLToPath(ENV_FILE_URL));
  }
  try {
    const config = loadConfig();
    const flowSession = createFlowSession({ profileDir: config.chromeProfileDir, cdpPort: config.chromeCdpPort });
    createServer({ ...config, flowSession }).listen(config.port, config.bind, () => {
      console.log(`host_bridge ${VERSION} listening on http://${config.bind}:${config.port}`);
    });
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message_vi);
      console.error(error.action_vi);
      process.exit(1);
    }
    throw error;
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main();
}
