import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import type { Browser, Page } from "playwright-core";
import { sleep } from "../timing.js";
import { assertCdpPort, buildChromeArgs, findChrome } from "./chrome-path.js";
import { FlowBrowserError, FlowBrowserErrorCode } from "./errors.js";
import {
  type ChromeProcess,
  findContaminatedChromePids,
  findProfileBrowserPids,
  killProcessTree,
  listChromeProcesses,
} from "./processes.js";
import { isBlankUrl, pickFallbackTab, pickTab } from "./tabs.js";

/*
 * One clean Chrome (exactly four flags) reached over CDP, with one persistent Flow tab (Flow spec 4, 10.1).
 *
 * No `launchPersistentContext` fallback on purpose: Playwright's launcher adds ~35 automation flags
 * (`--enable-automation`, `--remote-debugging-pipe`, …) to the very profile that holds the Google login,
 * which is the fingerprint spec 4 and 10.1 exist to avoid. Nothing calls for it yet; if Chrome cannot be
 * spawned cleanly, failing with a Vietnamese error is safer than silently degrading. The contaminated-process
 * cleanup below still repairs a profile that someone else launched that way.
 */

export const FLOW_HOME_URL = "https://flow.google.com/";
export const CDP_HOST = "127.0.0.1";
/** Connect attempts after spawning, and the wait before each (Flow spec appendix B). */
export const CONNECT_ATTEMPTS = 15;
export const CONNECT_RETRY_DELAY_MS = 600;
/** Upper bound for one CDP connect attempt. */
export const CONNECT_TIMEOUT_MS = 5_000;
/** `goto` budget (Flow spec appendix B). */
export const NAVIGATION_TIMEOUT_MS = 45_000;
/** Lets Windows release the profile lock after a contaminated Chrome is killed. */
export const PROFILE_RELEASE_DELAY_MS = 1_000;
/** `restart()`: upper bound for the module's Chrome to exit after CDP `Browser.close`, and the poll step. */
export const RESTART_EXIT_TIMEOUT_MS = 20_000;
export const RESTART_EXIT_POLL_MS = 500;
/** Upper bound for one TCP probe of the CDP port. */
export const PORT_PROBE_TIMEOUT_MS = 1_000;

/** The slice of Playwright's Page the session relies on; fakes implement it in tests. */
export interface CdpPage {
  url(): string;
  goto(url: string, options?: { waitUntil?: "domcontentloaded"; timeout?: number }): Promise<unknown>;
  bringToFront(): Promise<void>;
  isClosed(): boolean;
  on(event: "close", listener: () => void): unknown;
}

export interface CdpContext<P extends CdpPage> {
  pages(): P[];
  newPage(): Promise<P>;
  on(event: "close", listener: () => void): unknown;
}

export interface CdpBrowser<P extends CdpPage> {
  contexts(): CdpContext<P>[];
  isConnected(): boolean;
  on(event: "disconnected", listener: () => void): unknown;
}

export interface FlowSessionDeps<P extends CdpPage = Page> {
  connect(endpoint: string): Promise<CdpBrowser<P>>;
  /** Starts Chrome detached; must never throw asynchronously into the process. */
  spawnChrome(executable: string, args: string[]): void;
  findChrome(): string;
  sleep(ms: number): Promise<void>;
  listChromeProcesses(): Promise<ChromeProcess[]>;
  killProcessTree(pid: number): Promise<void>;
  /** Asks the connected Chrome itself to quit (CDP `Browser.close`), then drops the connection. */
  closeChrome(browser: CdpBrowser<P>): Promise<void>;
  /** True while something accepts TCP connections on `127.0.0.1:<port>`. */
  isCdpPortOpen(port: number): Promise<boolean>;
  isWindows: boolean;
}

export interface FlowSessionOptions<P extends CdpPage = Page> {
  profileDir: string;
  cdpPort: number;
  /** Project taint list (Flow spec 10.3). The real list arrives with the error guard. */
  isTainted?: (url: string) => boolean;
  deps: FlowSessionDeps<P>;
}

function connectFailedError(message_vi: string): FlowBrowserError {
  return new FlowBrowserError(
    FlowBrowserErrorCode.ChromeConnectFailed,
    message_vi,
    "Đóng mọi cửa sổ Chrome của hồ sơ module Flow (không đụng Chrome thường), kiểm cổng CHROME_CDP_PORT không bị chương trình khác chiếm, rồi gọi lại POST /flow/open-login.",
  );
}

export class FlowSession<P extends CdpPage = Page> {
  private browser: CdpBrowser<P> | null = null;
  private page: P | null = null;
  private connecting: Promise<CdpBrowser<P>> | null = null;
  private resolvingPage: Promise<P> | null = null;
  private readonly trackedPages = new WeakSet<P>();
  private readonly deps: FlowSessionDeps<P>;
  private readonly isTainted: (url: string) => boolean;

  constructor(private readonly options: FlowSessionOptions<P>) {
    this.deps = options.deps;
    this.isTainted = options.isTainted ?? (() => false);
  }

  get endpoint(): string {
    return `http://${CDP_HOST}:${this.options.cdpPort}`;
  }

  /** Attaches to Chrome on the CDP port, or spawns a clean one first. Concurrent callers share one attempt. */
  ensureConnected(): Promise<CdpBrowser<P>> {
    if (this.browser?.isConnected()) {
      return Promise.resolve(this.browser);
    }
    this.forget();
    if (!this.connecting) {
      this.connecting = this.connectOrLaunch().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  /**
   * Fully closes the module's Chrome (CDP `Browser.close` on our port only, so another profile's Chrome is never
   * touched), waits until the port is closed and, on Windows, no browser process of our profile is left, then starts
   * a clean Chrome again with the same four flags. A Chrome that does not exit in time fails with
   * CHROME_CLOSE_TIMEOUT and nothing new is started (no kill: the caller decides).
   */
  async restart(): Promise<CdpBrowser<P>> {
    await this.connecting?.catch(() => undefined);
    await this.resolvingPage?.catch(() => undefined);
    assertCdpPort(this.options.cdpPort);
    const browser = this.browser?.isConnected() ? this.browser : await this.tryConnect();
    this.forget();
    if (browser) {
      try {
        await this.deps.closeChrome(browser);
      } catch {
        // Whether Chrome really went is decided below by the port and the process list.
      }
    }
    await this.waitForExit();
    return this.ensureConnected();
  }

  /** The single persistent Flow tab. Reuses an existing tab whenever possible; never opens one per call. */
  getPage(): Promise<P> {
    if (this.page && !this.page.isClosed() && this.browser?.isConnected()) {
      return Promise.resolve(this.page);
    }
    if (!this.resolvingPage) {
      this.resolvingPage = this.resolvePage().finally(() => {
        this.resolvingPage = null;
      });
    }
    return this.resolvingPage;
  }

  /** Shows the module's Chrome on the Flow tab so Bắp Đại Ca can sign in. Never types into any form. */
  async openLoginWindow(): Promise<void> {
    const page = await this.getPage();
    // Only a blank or error tab is navigated: a Google sign-in page the user is typing into is left alone.
    if (isBlankUrl(page.url())) {
      await this.navigateHome(page);
    }
    await page.bringToFront();
  }

  private async connectOrLaunch(): Promise<CdpBrowser<P>> {
    const { profileDir, cdpPort } = this.options;
    assertCdpPort(cdpPort);
    const running = await this.tryConnect();
    if (running) {
      return this.adopt(running);
    }
    const executable = this.deps.findChrome();
    const args = buildChromeArgs({ profileDir, cdpPort, url: FLOW_HOME_URL });
    await this.killContaminatedChrome();
    this.deps.spawnChrome(executable, args);
    for (let attempt = 1; attempt <= CONNECT_ATTEMPTS; attempt += 1) {
      await this.deps.sleep(CONNECT_RETRY_DELAY_MS);
      const browser = await this.tryConnect();
      if (browser) {
        return this.adopt(browser);
      }
    }
    const waitedSeconds = (CONNECT_ATTEMPTS * CONNECT_RETRY_DELAY_MS) / 1000;
    throw connectFailedError(
      `Đã mở Chrome của module Flow nhưng sau ${CONNECT_ATTEMPTS} lần thử (${waitedSeconds} giây) vẫn không nối được qua cổng CDP ${cdpPort}.`,
    );
  }

  private async waitForExit(): Promise<void> {
    const polls = Math.ceil(RESTART_EXIT_TIMEOUT_MS / RESTART_EXIT_POLL_MS);
    let lastPids: number[] = [];
    let portOpen = false;
    for (let poll = 0; poll < polls; poll += 1) {
      portOpen = await this.deps.isCdpPortOpen(this.options.cdpPort).catch(() => true);
      lastPids = await this.profileBrowserPids();
      if (!portOpen && lastPids.length === 0) {
        return;
      }
      await this.deps.sleep(RESTART_EXIT_POLL_MS);
    }
    const still = [portOpen ? `cổng CDP ${this.options.cdpPort} vẫn mở` : "", lastPids.length > 0 ? `tiến trình Chrome PID ${lastPids.join(", ")} vẫn chạy` : ""]
      .filter((part) => part !== "")
      .join(", ");
    throw new FlowBrowserError(
      FlowBrowserErrorCode.ChromeCloseTimeout,
      `Đã yêu cầu Chrome của module Flow (cổng ${this.options.cdpPort}) tự đóng nhưng sau ${RESTART_EXIT_TIMEOUT_MS / 1000} giây ${still}; chưa mở Chrome mới.`,
      "Đóng hẳn cửa sổ Chrome của hồ sơ module Flow (không đụng Chrome thường hay Chrome của công cụ cũ), rồi chạy tiếp job bằng /resume_flow.",
    );
  }

  /** [Windows] Browser processes still holding our profile. An unreadable list counts as "still there". */
  private async profileBrowserPids(): Promise<number[]> {
    if (!this.deps.isWindows) {
      return [];
    }
    try {
      return findProfileBrowserPids(await this.deps.listChromeProcesses(), this.options.profileDir);
    } catch {
      return [-1];
    }
  }

  private async tryConnect(): Promise<CdpBrowser<P> | null> {
    try {
      return await this.deps.connect(this.endpoint);
    } catch {
      return null;
    }
  }

  /** [Windows] Kills Chrome on our profile that carries automation flags, so a clean one can take the profile. */
  private async killContaminatedChrome(): Promise<void> {
    if (!this.deps.isWindows) {
      return;
    }
    let processes: ChromeProcess[];
    try {
      processes = await this.deps.listChromeProcesses();
    } catch {
      throw connectFailedError(
        "Không đọc được danh sách tiến trình chrome.exe (PowerShell Get-CimInstance) để dọn Chrome bị nhiễm cờ tự động hóa trên hồ sơ module Flow.",
      );
    }
    const pids = findContaminatedChromePids(processes, this.options.profileDir);
    for (const pid of pids) {
      try {
        await this.deps.killProcessTree(pid);
      } catch {
        throw connectFailedError(
          `Không tắt được Chrome PID ${pid} đang dùng hồ sơ module Flow với cờ tự động hóa của Playwright.`,
        );
      }
    }
    if (pids.length > 0) {
      await this.deps.sleep(PROFILE_RELEASE_DELAY_MS);
    }
  }

  private adopt(browser: CdpBrowser<P>): CdpBrowser<P> {
    this.browser = browser;
    this.page = null;
    const drop = () => {
      if (this.browser === browser) {
        this.forget();
      }
    };
    browser.on("disconnected", drop);
    for (const context of browser.contexts()) {
      context.on("close", drop);
    }
    return browser;
  }

  private forget(): void {
    this.browser = null;
    this.page = null;
  }

  private async resolvePage(): Promise<P> {
    const browser = await this.ensureConnected();
    const [context] = browser.contexts();
    if (!context) {
      throw connectFailedError("Đã nối được Chrome của module Flow nhưng không thấy cửa sổ trình duyệt mặc định.");
    }
    const pages = context.pages();
    const urls = pages.map((page) => page.url());
    const picked = pickTab(urls, this.isTainted);
    const pickedPage = picked === null ? undefined : pages[picked];
    if (pickedPage) {
      return this.track(pickedPage);
    }
    const fallback = pickFallbackTab(urls);
    const page = (fallback === null ? undefined : pages[fallback]) ?? (await context.newPage());
    // Tracked before navigating, so a failed navigation does not lead to a second tab on the next call.
    this.track(page);
    await this.navigateHome(page);
    return page;
  }

  private track(page: P): P {
    this.page = page;
    if (!this.trackedPages.has(page)) {
      this.trackedPages.add(page);
      page.on("close", () => {
        if (this.page === page) {
          this.page = null;
        }
      });
    }
    return page;
  }

  private async navigateHome(page: P): Promise<void> {
    try {
      await page.goto(FLOW_HOME_URL, { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS });
    } catch {
      throw new FlowBrowserError(
        FlowBrowserErrorCode.FlowUnreachable,
        `Chrome của module không mở được ${FLOW_HOME_URL} trong ${NAVIGATION_TIMEOUT_MS / 1000} giây.`,
        "Kiểm mạng Internet và xem cửa sổ Chrome của module đang báo gì, rồi gọi lại POST /flow/open-login.",
      );
    }
  }
}

/** TCP probe: resolves true when `host:port` accepts a connection within `timeoutMs`. Never rejects. */
export function isPortOpen(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const done = (open: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** Production dependencies: real Chrome, real CDP, real Windows process tools. */
export function createRealFlowSessionDeps(): FlowSessionDeps<Page> {
  return {
    connect: async (endpoint) => {
      // Loaded lazily: playwright-core is only needed once Flow is actually used. It never downloads a browser.
      const { chromium } = await import("playwright-core");
      return chromium.connectOverCDP(endpoint, { timeout: CONNECT_TIMEOUT_MS });
    },
    spawnChrome: (executable, args) => {
      const child = spawn(executable, args, { detached: true, stdio: "ignore", windowsHide: false });
      // A failed launch surfaces as CHROME_CONNECT_FAILED after the retries; it must not crash host_bridge.
      child.on("error", () => undefined);
      child.unref();
    },
    findChrome: () => findChrome(process.env, existsSync),
    sleep,
    listChromeProcesses,
    killProcessTree,
    closeChrome: async (browser) => {
      // connectOverCDP's `browser.close()` only disconnects; the CDP command makes Chrome itself quit.
      const real = browser as unknown as Browser;
      try {
        const cdp = await real.newBrowserCDPSession();
        await cdp.send("Browser.close");
      } finally {
        await real.close().catch(() => undefined);
      }
    },
    isCdpPortOpen: (port) => isPortOpen(CDP_HOST, port, PORT_PROBE_TIMEOUT_MS),
    isWindows: process.platform === "win32",
  };
}

export function createFlowSession(options: Omit<FlowSessionOptions<Page>, "deps">): FlowSession<Page> {
  return new FlowSession<Page>({ ...options, deps: createRealFlowSessionDeps() });
}
