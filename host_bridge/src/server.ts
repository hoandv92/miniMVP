import { existsSync, readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ConfigError, loadConfig } from "./config.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_INTERNAL_ERROR = 500;
const ROUTE_HEALTH = "/health";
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

interface ErrorBody {
  code: string;
  message_vi: string;
  action_vi: string;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, error: ErrorBody): void {
  sendJson(res, status, { error });
}

function handle(req: IncomingMessage, res: ServerResponse): void {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  if (req.method === "GET" && path === ROUTE_HEALTH) {
    sendJson(res, HTTP_OK, { ok: true, version: VERSION, flow: { state: FlowState.Idle, reason_vi: null } });
    return;
  }
  sendError(res, HTTP_NOT_FOUND, {
    code: "NOT_FOUND",
    message_vi: `Không có đường dẫn ${req.method ?? ""} ${path} trên host_bridge.`,
    action_vi: "Kiểm lại URL trong node HTTP Request của n8n theo docs/contracts/host_bridge_api.md.",
  });
}

export function createServer(): Server {
  return createHttpServer((req, res) => {
    try {
      handle(req, res);
    } catch {
      sendError(res, HTTP_INTERNAL_ERROR, {
        code: "INTERNAL_ERROR",
        message_vi: "host_bridge gặp lỗi không lường trước khi xử lý yêu cầu.",
        action_vi: "Xem nhật ký host_bridge rồi báo MeoHuHong.",
      });
    }
  });
}

function main(): void {
  if (existsSync(ENV_FILE_URL)) {
    process.loadEnvFile(fileURLToPath(ENV_FILE_URL));
  }
  try {
    const config = loadConfig();
    createServer().listen(config.port, config.bind, () => {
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
