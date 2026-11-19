import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Flags Playwright's own launcher adds (Flow spec 4). A Chrome on our profile carrying any of them was started
 * by automation and must be replaced by a clean one.
 */
export const CONTAMINATING_FLAGS = [
  "--remote-debugging-pipe",
  "--enable-automation",
  "--use-mock-keychain",
  "--no-sandbox",
  "--enable-unsafe-swiftshader",
] as const;
const ENABLE_FEATURES_FLAG = "--enable-features";
const CONTAMINATING_FEATURE = "CDPScreenshotNewSurface";
const USER_DATA_DIR_FLAG = "--user-data-dir";
/** Chrome helper processes (renderer, gpu, …) carry `--type=`; killing the browser process tree covers them. */
const CHILD_PROCESS_FLAG = "--type";

const POWERSHELL = "powershell.exe";
const TASKKILL = "taskkill";
const TASKKILL_NOT_FOUND_EXIT_CODE = 128;
const PROCESS_COMMAND_TIMEOUT_MS = 15_000;
const PROCESS_LIST_MAX_BUFFER = 16 * 1024 * 1024;
const LIST_CHROME_SCRIPT = [
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
].join("; ");

export interface ChromeProcess {
  pid: number;
  /** Null when Windows refuses to reveal it (another user's process). */
  commandLine: string | null;
}

/** Splits a Windows command line into arguments, keeping quoted parts together and dropping the quotes. */
function tokenize(commandLine: string): string[] {
  return (commandLine.match(/(?:[^\s"]+|"[^"]*")+/g) ?? []).map((token) => token.replaceAll('"', ""));
}

function flagName(token: string): string {
  const equals = token.indexOf("=");
  return equals === -1 ? token : token.slice(0, equals);
}

function flagValue(token: string): string {
  const equals = token.indexOf("=");
  return equals === -1 ? "" : token.slice(equals + 1);
}

function normalizeDir(path: string): string {
  return win32.normalize(path).replace(/[\\/]+$/, "").toLowerCase();
}

function isContaminatingToken(token: string): boolean {
  const name = flagName(token);
  if ((CONTAMINATING_FLAGS as readonly string[]).includes(name)) {
    return true;
  }
  return name === ENABLE_FEATURES_FLAG && flagValue(token).split(",").includes(CONTAMINATING_FEATURE);
}

/**
 * PIDs of Chrome browser processes that use exactly `profileDir` and were started with automation flags.
 * Never returns a Chrome on another profile or the default profile.
 */
export function findContaminatedChromePids(processes: readonly ChromeProcess[], profileDir: string): number[] {
  const ours = new Set(findProfileBrowserPids(processes, profileDir));
  return processes
    .filter(({ pid, commandLine }) => ours.has(pid) && commandLine !== null && tokenize(commandLine).some(isContaminatingToken))
    .map(({ pid }) => pid);
}

/**
 * PIDs of Chrome browser processes (not helpers) that use exactly `profileDir`, clean or not. Used to wait until the
 * module's Chrome has really exited before a new one takes the profile. Never matches another profile.
 */
export function findProfileBrowserPids(processes: readonly ChromeProcess[], profileDir: string): number[] {
  const ours = normalizeDir(profileDir);
  return processes
    .filter(({ commandLine }) => {
      if (!commandLine) {
        return false;
      }
      const tokens = tokenize(commandLine);
      if (tokens.some((token) => flagName(token) === CHILD_PROCESS_FLAG)) {
        return false;
      }
      const userDataDir = tokens.find((token) => flagName(token) === USER_DATA_DIR_FLAG);
      return userDataDir !== undefined && normalizeDir(flagValue(userDataDir)) === ours;
    })
    .map(({ pid }) => pid);
}

/** Parses `ConvertTo-Json` output, which is a single object for one process and an array for several. */
export function parseCimProcessJson(output: string): ChromeProcess[] {
  if (output.trim() === "") {
    return [];
  }
  const parsed: unknown = JSON.parse(output);
  const items = Array.isArray(parsed) ? parsed : [parsed];
  return items.flatMap((item) => {
    const record = item as { ProcessId?: unknown; CommandLine?: unknown };
    if (typeof record.ProcessId !== "number") {
      return [];
    }
    return [{ pid: record.ProcessId, commandLine: typeof record.CommandLine === "string" ? record.CommandLine : null }];
  });
}

/** [Windows] Lists chrome.exe processes with their command lines via `Get-CimInstance Win32_Process`. */
export async function listChromeProcesses(): Promise<ChromeProcess[]> {
  const { stdout } = await execFileAsync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", LIST_CHROME_SCRIPT], {
    timeout: PROCESS_COMMAND_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: PROCESS_LIST_MAX_BUFFER,
    encoding: "utf8",
  });
  return parseCimProcessJson(stdout);
}

/** [Windows] Force-kills one process and its children. A process that already exited is not an error. */
export async function killProcessTree(pid: number): Promise<void> {
  try {
    await execFileAsync(TASKKILL, ["/PID", String(pid), "/T", "/F"], {
      timeout: PROCESS_COMMAND_TIMEOUT_MS,
      windowsHide: true,
    });
  } catch (error) {
    if ((error as { code?: unknown }).code !== TASKKILL_NOT_FOUND_EXIT_CODE) {
      throw error;
    }
  }
}
