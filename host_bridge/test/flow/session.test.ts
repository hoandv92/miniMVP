import { describe, expect, it } from "vitest";
import { FlowBrowserError, FlowBrowserErrorCode } from "../../src/flow/browser/errors.js";
import type { ChromeProcess } from "../../src/flow/browser/processes.js";
import {
  type CdpBrowser,
  type CdpContext,
  type CdpPage,
  CONNECT_ATTEMPTS,
  CONNECT_RETRY_DELAY_MS,
  FLOW_HOME_URL,
  RESTART_EXIT_POLL_MS,
  RESTART_EXIT_TIMEOUT_MS,
  FlowSession,
  type FlowSessionDeps,
} from "../../src/flow/browser/session.js";

const PROFILE = "D:\\camflow\\flow\\chrome-profile";
const PORT = 9444;
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PROJECT_A = "https://flow.google.com/project/aaa";
const PROJECT_B = "https://flow.google.com/project/bbb";

type Listener = () => void;

class FakePage implements CdpPage {
  closed = false;
  fronted = 0;
  gotos: string[] = [];
  failGoto = false;
  private readonly closeListeners: Listener[] = [];

  constructor(private current: string) {}

  url(): string {
    return this.current;
  }

  async goto(url: string): Promise<unknown> {
    this.gotos.push(url);
    if (this.failGoto) {
      throw new Error("net::ERR_INTERNET_DISCONNECTED");
    }
    this.current = url;
    return null;
  }

  async bringToFront(): Promise<void> {
    this.fronted += 1;
  }

  isClosed(): boolean {
    return this.closed;
  }

  on(_event: "close", listener: Listener): unknown {
    this.closeListeners.push(listener);
    return this;
  }

  close(): void {
    this.closed = true;
    for (const listener of this.closeListeners) listener();
  }
}

class FakeContext implements CdpContext<FakePage> {
  opened: FakePage[] = [];
  private readonly closeListeners: Listener[] = [];

  constructor(readonly tabs: FakePage[]) {}

  pages(): FakePage[] {
    return this.tabs.filter((page) => !page.closed);
  }

  async newPage(): Promise<FakePage> {
    // Yield so concurrent callers would interleave if the session did not serialize them.
    await Promise.resolve();
    const page = new FakePage("about:blank");
    this.tabs.push(page);
    this.opened.push(page);
    return page;
  }

  on(_event: "close", listener: Listener): unknown {
    this.closeListeners.push(listener);
    return this;
  }

  close(): void {
    for (const listener of this.closeListeners) listener();
  }
}

class FakeBrowser implements CdpBrowser<FakePage> {
  connected = true;
  private readonly disconnectListeners: Listener[] = [];

  constructor(readonly context: FakeContext) {}

  contexts(): FakeContext[] {
    return [this.context];
  }

  isConnected(): boolean {
    return this.connected;
  }

  on(_event: "disconnected", listener: Listener): unknown {
    this.disconnectListeners.push(listener);
    return this;
  }

  disconnect(): void {
    this.connected = false;
    for (const listener of this.disconnectListeners) listener();
  }
}

interface Harness {
  session: FlowSession<FakePage>;
  deps: FlowSessionDeps<FakePage>;
  events: string[];
  sleeps: number[];
  spawned: Array<{ executable: string; args: string[] }>;
  connectCalls: string[];
  killed: number[];
}

interface HarnessOptions {
  /** Browsers returned by successive connect attempts; `null` means "nothing listening". */
  connectResults?: Array<FakeBrowser | null>;
  processes?: ChromeProcess[];
  /** Successive answers of the process list (last one repeats); overrides `processes`. */
  processSequence?: ChromeProcess[][];
  /** Successive answers of the CDP port probe (last one repeats); default: closed. */
  portOpenSequence?: boolean[];
  listProcessesFails?: boolean;
  isWindows?: boolean;
  findChrome?: () => string;
  isTainted?: (url: string) => boolean;
  cdpPort?: number;
}

function harness(options: HarnessOptions = {}): Harness {
  const events: string[] = [];
  const sleeps: number[] = [];
  const spawned: Harness["spawned"] = [];
  const connectCalls: string[] = [];
  const killed: number[] = [];
  const results = [...(options.connectResults ?? [])];
  const processSequence = [...(options.processSequence ?? [])];
  const portSequence = [...(options.portOpenSequence ?? [])];
  const nextOf = <T,>(queue: T[], fallback: T): T => (queue.length > 1 ? (queue.shift() as T) : (queue[0] ?? fallback));
  const deps: FlowSessionDeps<FakePage> = {
    connect: async (endpoint) => {
      connectCalls.push(endpoint);
      events.push("connect");
      const next = results.length > 0 ? results.shift() : null;
      if (!next) {
        throw new Error("connect ECONNREFUSED 127.0.0.1");
      }
      return next;
    },
    spawnChrome: (executable, args) => {
      events.push("spawn");
      spawned.push({ executable, args });
    },
    findChrome: options.findChrome ?? (() => CHROME),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    listChromeProcesses: async () => {
      events.push("list");
      if (options.listProcessesFails) {
        throw new Error("powershell missing");
      }
      return processSequence.length > 0 ? nextOf(processSequence, []) : (options.processes ?? []);
    },
    killProcessTree: async (pid) => {
      events.push(`kill:${pid}`);
      killed.push(pid);
    },
    closeChrome: async (browser) => {
      events.push("close");
      (browser as FakeBrowser).disconnect();
    },
    isCdpPortOpen: async (port) => {
      events.push(`probe:${port}`);
      return nextOf(portSequence, false);
    },
    isWindows: options.isWindows ?? true,
  };
  const session = new FlowSession<FakePage>({
    profileDir: PROFILE,
    cdpPort: options.cdpPort ?? PORT,
    isTainted: options.isTainted,
    deps,
  });
  return { session, deps, events, sleeps, spawned, connectCalls, killed };
}

const browserWith = (...urls: string[]) => new FakeBrowser(new FakeContext(urls.map((url) => new FakePage(url))));

async function expectFlowError(promise: Promise<unknown>, code: FlowBrowserErrorCode): Promise<FlowBrowserError> {
  const error = await promise.then(
    () => {
      throw new Error("expected rejection");
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(FlowBrowserError);
  const flowError = error as FlowBrowserError;
  expect(flowError.code).toBe(code);
  expect(flowError.message_vi.length).toBeGreaterThan(0);
  expect(flowError.action_vi.length).toBeGreaterThan(0);
  return flowError;
}

describe("FlowSession.ensureConnected", () => {
  it("attaches to a Chrome already listening on the port without spawning", async () => {
    const browser = browserWith(PROJECT_A);
    const h = harness({ connectResults: [browser] });
    await expect(h.session.ensureConnected()).resolves.toBe(browser);
    expect(h.connectCalls).toEqual([`http://127.0.0.1:${PORT}`]);
    expect(h.spawned).toEqual([]);
    expect(h.events).not.toContain("list");
  });

  it("spawns clean Chrome with exactly the four flags plus Flow home, then retries until it answers", async () => {
    const browser = browserWith(FLOW_HOME_URL);
    const h = harness({ connectResults: [null, null, null, browser] });
    await expect(h.session.ensureConnected()).resolves.toBe(browser);
    expect(h.spawned).toEqual([
      {
        executable: CHROME,
        args: [
          `--user-data-dir=${PROFILE}`,
          `--remote-debugging-port=${PORT}`,
          "--no-first-run",
          "--no-default-browser-check",
          FLOW_HOME_URL,
        ],
      },
    ]);
    expect(h.connectCalls).toHaveLength(4);
    expect(h.sleeps).toEqual([CONNECT_RETRY_DELAY_MS, CONNECT_RETRY_DELAY_MS, CONNECT_RETRY_DELAY_MS]);
  });

  it("gives up after 15 attempts x 600 ms with a Vietnamese CHROME_CONNECT_FAILED", async () => {
    expect(CONNECT_ATTEMPTS).toBe(15);
    expect(CONNECT_RETRY_DELAY_MS).toBe(600);
    const h = harness();
    const error = await expectFlowError(h.session.ensureConnected(), FlowBrowserErrorCode.ChromeConnectFailed);
    expect(error.message_vi).toContain(String(PORT));
    expect(h.connectCalls).toHaveLength(1 + CONNECT_ATTEMPTS);
    expect(h.sleeps).toEqual(Array(CONNECT_ATTEMPTS).fill(CONNECT_RETRY_DELAY_MS));
    expect(h.spawned).toHaveLength(1);
  });

  it("does not kill or spawn anything when Chrome is not installed", async () => {
    const h = harness({
      processes: [{ pid: 7, commandLine: `chrome.exe --enable-automation "--user-data-dir=${PROFILE}"` }],
      findChrome: () => {
        throw new FlowBrowserError(FlowBrowserErrorCode.ChromeNotFound, "không thấy Chrome", "cài Chrome");
      },
    });
    await expectFlowError(h.session.ensureConnected(), FlowBrowserErrorCode.ChromeNotFound);
    expect(h.killed).toEqual([]);
    expect(h.spawned).toEqual([]);
  });

  it("refuses port 9229 before connecting to anything", async () => {
    const h = harness({ cdpPort: 9229, connectResults: [browserWith(PROJECT_A)] });
    await expectFlowError(h.session.ensureConnected(), FlowBrowserErrorCode.CdpPortInvalid);
    expect(h.connectCalls).toEqual([]);
  });

  it("kills only contaminated Chrome on our profile, before spawning", async () => {
    const browser = browserWith(FLOW_HOME_URL);
    const h = harness({
      connectResults: [null, browser],
      processes: [
        { pid: 100, commandLine: `chrome.exe --enable-automation "--user-data-dir=${PROFILE}" --remote-debugging-pipe` },
        { pid: 101, commandLine: `chrome.exe "--user-data-dir=${PROFILE}" --remote-debugging-port=${PORT}` },
        { pid: 102, commandLine: `chrome.exe --enable-automation "--user-data-dir=C:\\someone-else"` },
        { pid: 103, commandLine: "chrome.exe --no-sandbox" },
      ],
    });
    await h.session.ensureConnected();
    expect(h.killed).toEqual([100]);
    expect(h.events.indexOf("kill:100")).toBeLessThan(h.events.indexOf("spawn"));
  });

  it("skips the process cleanup outside Windows", async () => {
    const h = harness({ isWindows: false, connectResults: [null, browserWith(FLOW_HOME_URL)] });
    await h.session.ensureConnected();
    expect(h.events).not.toContain("list");
  });

  it("reports a structured error when the process list cannot be read, without spawning", async () => {
    const h = harness({ listProcessesFails: true });
    await expectFlowError(h.session.ensureConnected(), FlowBrowserErrorCode.ChromeConnectFailed);
    expect(h.spawned).toEqual([]);
  });

  it("spawns at most once when called concurrently", async () => {
    const browser = browserWith(FLOW_HOME_URL);
    const h = harness({ connectResults: [null, browser] });
    const [a, b] = await Promise.all([h.session.ensureConnected(), h.session.ensureConnected()]);
    expect(a).toBe(browser);
    expect(b).toBe(browser);
    expect(h.spawned).toHaveLength(1);
  });

  it("reuses the live connection and rebuilds after the browser disconnects", async () => {
    const first = browserWith(PROJECT_A);
    const second = browserWith(PROJECT_A);
    const h = harness({ connectResults: [first, second] });
    await h.session.ensureConnected();
    await h.session.ensureConnected();
    expect(h.connectCalls).toHaveLength(1);
    first.disconnect();
    await expect(h.session.ensureConnected()).resolves.toBe(second);
    expect(h.connectCalls).toHaveLength(2);
  });
});

const OUR_BROWSER = (pid: number): ChromeProcess => ({
  pid,
  commandLine: `chrome.exe "--user-data-dir=${PROFILE}" --remote-debugging-port=${PORT} --no-first-run --no-default-browser-check`,
});
const OTHER_PROFILE_BROWSER: ChromeProcess = {
  pid: 9229,
  commandLine: 'chrome.exe "--user-data-dir=C:\\older-tool" --remote-debugging-port=9229',
};

describe("FlowSession.restart", () => {
  it("closes the connected Chrome, waits for the port and the profile's browser process to go, then spawns the same clean Chrome", async () => {
    const first = browserWith(PROJECT_A);
    const second = browserWith(FLOW_HOME_URL);
    const h = harness({
      connectResults: [first, null, second],
      portOpenSequence: [true, false],
      processSequence: [[OUR_BROWSER(500), OTHER_PROFILE_BROWSER], [OTHER_PROFILE_BROWSER]],
    });
    const oldPage = await h.session.getPage();

    await expect(h.session.restart()).resolves.toBe(second);

    expect(first.connected).toBe(false);
    expect(h.events.indexOf("close")).toBeGreaterThanOrEqual(0);
    expect(h.events.indexOf("close")).toBeLessThan(h.events.indexOf("spawn"));
    expect(h.events.filter((event) => event === `probe:${PORT}`).length).toBeGreaterThanOrEqual(2);
    expect(h.killed).toEqual([]);
    expect(h.spawned).toEqual([
      {
        executable: CHROME,
        args: [`--user-data-dir=${PROFILE}`, `--remote-debugging-port=${PORT}`, "--no-first-run", "--no-default-browser-check", FLOW_HOME_URL],
      },
    ]);
    const newPage = await h.session.getPage();
    expect(newPage).not.toBe(oldPage);
    expect(second.context.tabs).toContain(newPage);
  });

  it("connects first when it holds no connection, so the Chrome on the module port is still closed", async () => {
    const running = browserWith(PROJECT_A);
    const fresh = browserWith(FLOW_HOME_URL);
    const h = harness({ connectResults: [running, null, fresh] });
    await expect(h.session.restart()).resolves.toBe(fresh);
    expect(running.connected).toBe(false);
    expect(h.events.indexOf("close")).toBeLessThan(h.events.indexOf("spawn"));
  });

  it("just starts Chrome when nothing listens on the port", async () => {
    const fresh = browserWith(FLOW_HOME_URL);
    const h = harness({ connectResults: [null, null, fresh] });
    await expect(h.session.restart()).resolves.toBe(fresh);
    expect(h.events).not.toContain("close");
    expect(h.spawned).toHaveLength(1);
  });

  it("fails with a Vietnamese CHROME_CLOSE_TIMEOUT and spawns nothing when the port never closes", async () => {
    const h = harness({ connectResults: [browserWith(PROJECT_A)], portOpenSequence: [true] });
    await h.session.ensureConnected();
    const error = await expectFlowError(h.session.restart(), FlowBrowserErrorCode.ChromeCloseTimeout);
    expect(error.message_vi).toContain(String(PORT));
    expect(h.spawned).toEqual([]);
    expect(h.killed).toEqual([]);
    expect(h.sleeps.filter((ms) => ms === RESTART_EXIT_POLL_MS)).toHaveLength(Math.ceil(RESTART_EXIT_TIMEOUT_MS / RESTART_EXIT_POLL_MS));
  });

  it("times out while our profile's browser process lingers, and never kills it or another profile's Chrome", async () => {
    const h = harness({ connectResults: [browserWith(PROJECT_A)], processSequence: [[OUR_BROWSER(501), OTHER_PROFILE_BROWSER]] });
    await h.session.ensureConnected();
    await expectFlowError(h.session.restart(), FlowBrowserErrorCode.ChromeCloseTimeout);
    expect(h.killed).toEqual([]);
    expect(h.spawned).toEqual([]);
  });

  it("ignores a Chrome of another profile that stays running (older tool on 9229, daily Chrome)", async () => {
    const fresh = browserWith(FLOW_HOME_URL);
    const h = harness({ connectResults: [browserWith(PROJECT_A), null, fresh], processSequence: [[OTHER_PROFILE_BROWSER]] });
    await h.session.ensureConnected();
    await expect(h.session.restart()).resolves.toBe(fresh);
    expect(h.killed).toEqual([]);
  });

  it("skips the process check outside Windows and relies on the port alone", async () => {
    const fresh = browserWith(FLOW_HOME_URL);
    const h = harness({ isWindows: false, connectResults: [browserWith(PROJECT_A), null, fresh] });
    await h.session.ensureConnected();
    await expect(h.session.restart()).resolves.toBe(fresh);
    expect(h.events).not.toContain("list");
  });
});

describe("FlowSession.getPage", () => {
  it("reuses the non-tainted project tab and never opens a tab when one exists", async () => {
    const browser = browserWith("https://www.google.com/", FLOW_HOME_URL, PROJECT_A);
    const h = harness({ connectResults: [browser] });
    const pages = [await h.session.getPage(), await h.session.getPage(), await h.session.getPage()];
    expect(pages[0]?.url()).toBe(PROJECT_A);
    expect(new Set(pages).size).toBe(1);
    expect(browser.context.opened).toEqual([]);
  });

  it("skips tainted projects when picking the tab", async () => {
    const browser = browserWith(PROJECT_A, PROJECT_B);
    const h = harness({ connectResults: [browser], isTainted: (url) => url === PROJECT_A });
    expect((await h.session.getPage()).url()).toBe(PROJECT_B);
  });

  it("navigates a tainted-only Flow tab home instead of opening a second Flow tab", async () => {
    const browser = browserWith(PROJECT_A);
    const h = harness({ connectResults: [browser], isTainted: (url) => url === PROJECT_A });
    const page = await h.session.getPage();
    expect(browser.context.opened).toEqual([]);
    expect(page.gotos).toEqual([FLOW_HOME_URL]);
  });

  it("opens exactly one new tab at Flow home when no Flow or blank tab exists", async () => {
    const browser = browserWith("https://www.google.com/");
    const h = harness({ connectResults: [browser] });
    const [a, b] = await Promise.all([h.session.getPage(), h.session.getPage()]);
    expect(a).toBe(b);
    expect(browser.context.opened).toHaveLength(1);
    expect(a.url()).toBe(FLOW_HOME_URL);
  });

  it("re-picks after the tracked tab is closed", async () => {
    const browser = browserWith(PROJECT_A, PROJECT_B);
    const h = harness({ connectResults: [browser] });
    const first = await h.session.getPage();
    first.close();
    const second = await h.session.getPage();
    expect(second.url()).toBe(PROJECT_B);
    expect(browser.context.opened).toEqual([]);
  });

  it("drops the tab reference when the browser goes away and rebuilds on the next call", async () => {
    const first = browserWith(PROJECT_A);
    const second = browserWith(PROJECT_B);
    const h = harness({ connectResults: [first, second] });
    expect((await h.session.getPage()).url()).toBe(PROJECT_A);
    first.disconnect();
    expect((await h.session.getPage()).url()).toBe(PROJECT_B);
  });

  it("drops references when the context closes", async () => {
    const first = browserWith(PROJECT_A);
    const second = browserWith(PROJECT_B);
    const h = harness({ connectResults: [first, second] });
    await h.session.getPage();
    first.context.close();
    expect((await h.session.getPage()).url()).toBe(PROJECT_B);
  });

  it("maps a failed navigation to FLOW_UNREACHABLE and keeps the tab for the next call", async () => {
    const browser = browserWith("about:blank");
    const blank = browser.context.tabs[0] as FakePage;
    blank.failGoto = true;
    const h = harness({ connectResults: [browser] });
    await expectFlowError(h.session.getPage(), FlowBrowserErrorCode.FlowUnreachable);
    blank.failGoto = false;
    await expect(h.session.openLoginWindow()).resolves.toBeUndefined();
    expect(browser.context.opened).toEqual([]);
    expect(blank.url()).toBe(FLOW_HOME_URL);
  });
});

describe("FlowSession.openLoginWindow", () => {
  it("starts Chrome when needed, focuses the single Flow tab and types nothing", async () => {
    const browser = browserWith(FLOW_HOME_URL);
    const h = harness({ connectResults: [null, browser] });
    await h.session.openLoginWindow();
    const [page] = browser.context.pages();
    expect(page?.fronted).toBe(1);
    expect(browser.context.opened).toEqual([]);
    expect(h.spawned).toHaveLength(1);
  });

  it("does not navigate away from a Google sign-in page the user is typing into", async () => {
    const browser = browserWith(FLOW_HOME_URL);
    const h = harness({ connectResults: [browser] });
    const page = await h.session.getPage();
    await page.goto("https://accounts.google.com/signin");
    page.gotos.length = 0;
    await h.session.openLoginWindow();
    expect(page.gotos).toEqual([]);
    expect(page.fronted).toBe(1);
  });
});
