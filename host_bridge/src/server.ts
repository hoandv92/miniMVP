import { existsSync, readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Config, ConfigError, loadConfig } from "./config.js";
import { BRIDGE_SECRET_HEADER, isAuthorized, isPublicRoute } from "./http/auth.js";
import { HttpStatus, notFoundError, sendError, sendJson, toApiError, unauthorizedError } from "./http/errors.js";
import { createRequestLogger, type RequestLogger } from "./http/log.js";

const ROUTE_HEALTH = "/health";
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

export interface ServerOptions extends Pick<Config, "secret" | "dataRoot"> {
  /** Defaults to the daily JSONL logger under `<dataRoot>\logs\`. */
  logger?: RequestLogger;
}

/** Per-request state handlers may fill in (for example the SKU) so it lands in the request log. */
interface RequestContext {
  method: string;
  path: string;
  sku: string | null;
}

function route(ctx: RequestContext, res: ServerResponse): void {
  if (ctx.method === "GET" && ctx.path === ROUTE_HEALTH) {
    sendJson(res, HttpStatus.Ok, { ok: true, version: VERSION, flow: { state: FlowState.Idle, reason_vi: null } });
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

  return createHttpServer((req: IncomingMessage, res: ServerResponse) => {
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
      route(ctx, res);
    } catch (error) {
      if (!res.headersSent) {
        sendError(res, toApiError(error));
      } else {
        res.destroy();
      }
    }
  });
}

function main(): void {
  if (existsSync(ENV_FILE_URL)) {
    process.loadEnvFile(fileURLToPath(ENV_FILE_URL));
  }
  try {
    const config = loadConfig();
    createServer(config).listen(config.port, config.bind, () => {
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
