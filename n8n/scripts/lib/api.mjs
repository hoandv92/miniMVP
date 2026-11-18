// Minimal n8n public API client. Reads N8N_BASE_URL / N8N_API_KEY from the repo's env file itself,
// so neither the agent nor the shell ever handles the key. Never logs the key.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REPO_ROOT_URL = new URL("../../../", import.meta.url);
const ENV_FILE = fileURLToPath(new URL(".env", REPO_ROOT_URL));
const DEFAULT_BASE_URL = "http://localhost:5678";
const API_PREFIX = "/api/v1";
const API_KEY_HEADER = "X-N8N-API-KEY";
const REQUEST_TIMEOUT_MS = 30_000;

export const REPO_ROOT = fileURLToPath(REPO_ROOT_URL);
export const WORKFLOWS_DIR = fileURLToPath(new URL("n8n/workflows/", REPO_ROOT_URL));

export class ApiError extends Error {
  constructor(status, method, path, detail) {
    super(`n8n API ${method} ${path} → ${status}: ${detail}`);
    this.status = status;
  }
}

export function loadApiConfig() {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const baseUrl = (process.env.N8N_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const apiKey = process.env.N8N_API_KEY;
  if (!apiKey) {
    throw new Error("Thiếu N8N_API_KEY trong .env. Tạo khóa API trong n8n (Settings → n8n API) rồi điền vào .env (M2b).");
  }
  return { baseUrl, apiKey };
}

export function createClient({ baseUrl, apiKey }) {
  async function request(method, path, body) {
    const response = await fetch(`${baseUrl}${API_PREFIX}${path}`, {
      method,
      headers: { [API_KEY_HEADER]: apiKey, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) {
      let detail = text.slice(0, 300);
      try {
        detail = JSON.parse(text).message ?? detail;
      } catch {}
      throw new ApiError(response.status, method, path, detail);
    }
    return text ? JSON.parse(text) : null;
  }

  return {
    request,
    /** Iterates every item of a paginated list endpoint. */
    async *list(path, query = {}) {
      let cursor;
      do {
        const params = new URLSearchParams({ limit: "100", ...query, ...(cursor ? { cursor } : {}) });
        const page = await request("GET", `${path}?${params}`);
        yield* page.data;
        cursor = page.nextCursor;
      } while (cursor);
    },
  };
}

/** Prints a Vietnamese failure line and sets a failing exit code; never prints secrets. */
export function fail(error) {
  console.error(`LỖI: ${error.message}`);
  if (error.cause?.code === "ECONNREFUSED") {
    console.error("n8n không chạy? Kiểm `docker ps` và http://localhost:5678.");
  }
  process.exitCode = 1;
}
