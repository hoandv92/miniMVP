import { win32 } from "node:path";
import { FlowBrowserError, FlowBrowserErrorCode } from "./errors.js";

const CHROME_RELATIVE_PATH = "Google\\Chrome\\Application\\chrome.exe";
const DEFAULT_PROGRAM_FILES = "C:\\Program Files";
const DEFAULT_PROGRAM_FILES_X86 = "C:\\Program Files (x86)";

/** Node's default inspector port. Using it for CDP risks attaching to the wrong process (trap B5). */
export const FORBIDDEN_CDP_PORT = 9229;
const MIN_PORT = 1;
const MAX_PORT = 65535;

/**
 * The only flags clean Chrome is started with (Flow spec 4). Anything more is an automation fingerprint.
 * Order matters for the exact-list test.
 */
export const CLEAN_CHROME_FLAG_NAMES = [
  "--user-data-dir",
  "--remote-debugging-port",
  "--no-first-run",
  "--no-default-browser-check",
] as const;

type ChromeEnv = Partial<Record<"ProgramFiles" | "ProgramFiles(x86)" | "LOCALAPPDATA", string>>;

/** Windows install locations in spec order: Program Files, Program Files (x86), per-user LOCALAPPDATA. */
export function chromeCandidates(env: ChromeEnv): string[] {
  const roots = [env.ProgramFiles || DEFAULT_PROGRAM_FILES, env["ProgramFiles(x86)"] || DEFAULT_PROGRAM_FILES_X86];
  if (env.LOCALAPPDATA) {
    roots.push(env.LOCALAPPDATA);
  }
  return roots.map((root) => win32.join(root, CHROME_RELATIVE_PATH));
}

/** First existing chrome.exe among the candidates. `exists` is injected so the search stays testable. */
export function findChrome(env: ChromeEnv, exists: (path: string) => boolean): string {
  const candidates = chromeCandidates(env);
  const found = candidates.find((candidate) => exists(candidate));
  if (found) {
    return found;
  }
  throw new FlowBrowserError(
    FlowBrowserErrorCode.ChromeNotFound,
    `Không tìm thấy chrome.exe ở: ${candidates.join("; ")}.`,
    "Cài Google Chrome bản thường (không phải Chromium hay Chrome Beta) vào đúng chỗ mặc định rồi gọi lại.",
  );
}

export function assertCdpPort(port: number): void {
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT || port === FORBIDDEN_CDP_PORT) {
    throw new FlowBrowserError(
      FlowBrowserErrorCode.CdpPortInvalid,
      `Cổng CDP ${port} không dùng được (phải là số nguyên ${MIN_PORT}–${MAX_PORT} và khác ${FORBIDDEN_CDP_PORT}, cổng debug của Node).`,
      "Đặt CHROME_CDP_PORT trong .env thành một cổng trống khác (ví dụ 9333) rồi khởi động lại host_bridge.",
    );
  }
}

function assertProfileDir(profileDir: string): void {
  if (!profileDir || !win32.isAbsolute(profileDir)) {
    throw new FlowBrowserError(
      FlowBrowserErrorCode.ProfileDirInvalid,
      "Thư mục hồ sơ Chrome của module Flow phải là đường dẫn tuyệt đối.",
      "Đặt CHROME_PROFILE_DIR trong .env thành đường dẫn tuyệt đối (ví dụ D:\\camflow\\flow\\chrome-profile) rồi khởi động lại host_bridge.",
    );
  }
}

export interface ChromeLaunchOptions {
  profileDir: string;
  cdpPort: number;
  /** Opened in the first tab. A positional argument, never a flag. */
  url?: string;
}

/** Exactly the four clean flags (Flow spec 4), plus the optional start URL. */
export function buildChromeArgs({ profileDir, cdpPort, url }: ChromeLaunchOptions): string[] {
  assertCdpPort(cdpPort);
  assertProfileDir(profileDir);
  const [userDataDir, debuggingPort, noFirstRun, noDefaultBrowserCheck] = CLEAN_CHROME_FLAG_NAMES;
  const args = [`${userDataDir}=${profileDir}`, `${debuggingPort}=${cdpPort}`, noFirstRun, noDefaultBrowserCheck];
  return url ? [...args, url] : args;
}
