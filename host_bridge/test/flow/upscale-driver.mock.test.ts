import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PAGE_SCRIPTS } from "../../src/flow/driver/page-scripts.js";
import { FLOW_SELECTORS, FLOW_TEXT, flowSelector } from "../../src/flow/driver/selectors.js";
import type { DriverLocator, WaitState } from "../../src/flow/driver/ui.js";
import {
  FlowUpscaleDriver,
  TWO_K_MIN_LONG_SIDE_PX,
  type UpscaleDownload,
  type UpscalePage,
} from "../../src/flow/driver/upscale.js";
import { FlowUpscaleError, FlowUpscaleErrorCode } from "../../src/flow/upscale/errors.js";

/*
 * Recording fake of the Flow Project grid, image detail view and "Download media" menu, modelled on the read-only probe
 * of 2026-11-19 (selectors.ts). It knows the DOM only through the selectors table: any other selector throws, so the
 * driver cannot invent one. Nothing here talks to Google.
 */

const S = FLOW_SELECTORS;
const PROJECT = "https://flow.google.com/project/d65105f1-eeae-4ae3-a265-70a33d90258d";
const EDIT_URL = `${PROJECT}/edit/e704ffe2-ad02-4fd2-9baa-c5d315b21084`;
const MEDIA = "99ff1808-828e-40ee-bd59-83c6aa92845e";
const OTHER_MEDIA = "698b8f02-48bb-4e55-a1d2-001db6ac7069";
const TWO_K = flowSelector.downloadSizeItem(FLOW_TEXT.twoKLabel, FLOW_TEXT.upscaledCaption);
const ONE_K = flowSelector.downloadSizeItem("1K", "Original size");
const TIMEOUT_ERROR = "Timeout exceeded.";

/** A minimal PNG header readImageSize understands. */
function png(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function scriptName(script: unknown): string {
  const found = Object.entries(PAGE_SCRIPTS).find(([, fn]) => fn === script);
  if (!found) throw new Error("unknown page script");
  return found[0];
}

class FakeLocator implements DriverLocator {
  constructor(
    private readonly page: FakeFlowPage,
    private readonly selector: string,
  ) {}
  first(): DriverLocator {
    return this;
  }
  async count(): Promise<number> {
    this.page.log.push(`count ${this.page.name(this.selector)}`);
    return this.page.present(this.selector) ? 1 : 0;
  }
  async isVisible(): Promise<boolean> {
    return this.page.present(this.selector);
  }
  async isEnabled(): Promise<boolean> {
    return true;
  }
  async click(): Promise<void> {
    this.page.log.push(`click ${this.page.name(this.selector)}`);
    if (!this.page.present(this.selector)) throw new Error(TIMEOUT_ERROR);
    this.page.onClick(this.selector);
  }
  async fill(): Promise<void> {
    throw new Error("fill is not used by the upscale driver");
  }
  async inputValue(): Promise<string> {
    throw new Error("inputValue is not used by the upscale driver");
  }
  async waitFor(options: { state: WaitState; timeout: number }): Promise<void> {
    this.page.log.push(`waitFor ${this.page.name(this.selector)}`);
    const shown = this.page.present(this.selector);
    if ((options.state === "visible" || options.state === "attached") && !shown) throw new Error(TIMEOUT_ERROR);
    if ((options.state === "hidden" || options.state === "detached") && shown) throw new Error(TIMEOUT_ERROR);
  }
}

class FakeFlowPage implements UpscalePage {
  readonly log: string[] = [];
  currentUrl = "https://flow.google.com/project/5e8140a0-8cca-434e-a3b0-d1b802b8557a";
  /** Tiles rendered right after the Project loads. */
  gridTiles = new Set<string>([MEDIA, OTHER_MEDIA]);
  /** Tiles a lazy grid renders only after this many scrolls. */
  lazyTiles = new Map<string, number>();
  scrolls = 0;
  gridLoaded = false;
  detailOpen = false;
  menuOpen = false;
  /** False: the tile click does not open the detail view. */
  detailOpens = true;
  twoKShown = true;
  banner = false;
  /** Bytes the 2K click delivers as a download; null = no download ever arrives. */
  downloadBytes: Buffer | null = png(1536, 2752);
  twoKClicks = 0;
  private downloadWaiter: { resolve(download: UpscaleDownload): void; reject(error: Error): void } | null = null;
  readonly keyboard = {
    press: async (key: string): Promise<void> => {
      this.log.push(`press ${key}`);
      if (key !== "Escape") return;
      if (this.menuOpen) {
        this.menuOpen = false;
      } else if (this.detailOpen) {
        this.detailOpen = false;
        this.currentUrl = PROJECT;
      }
    },
  };

  url(): string {
    return this.currentUrl;
  }
  async bringToFront(): Promise<void> {
    this.log.push("bringToFront");
  }
  async goto(url: string): Promise<unknown> {
    this.log.push(`goto ${url}`);
    this.currentUrl = url;
    this.gridLoaded = url === PROJECT;
    this.detailOpen = false;
    this.menuOpen = false;
    this.scrolls = 0;
    return null;
  }
  async waitForURL(predicate: (url: URL) => boolean): Promise<void> {
    this.log.push("waitForURL");
    if (!predicate(new URL(this.currentUrl))) throw new Error(TIMEOUT_ERROR);
  }
  locator(selector: string): DriverLocator {
    this.name(selector);
    return new FakeLocator(this, selector);
  }
  waitForEvent(event: "download", options: { timeout: number }): Promise<UpscaleDownload> {
    this.log.push(`waitForEvent ${event} ${options.timeout}`);
    return new Promise((resolve, reject) => {
      this.downloadWaiter = { resolve, reject };
    });
  }
  async evaluate<R, A>(script: (arg: A) => R, arg: A): Promise<R> {
    const name = scriptName(script);
    this.log.push(`evaluate ${name}`);
    if (name === "bodyTextContains") {
      return (this.banner && arg === FLOW_TEXT.unusualActivity) as R;
    }
    if (name === "scrollTilesToEnd") {
      expect(arg).toBe(S.tileImage);
      this.scrolls += 1;
      return this.visibleTiles().length as R;
    }
    throw new Error(`unexpected page script ${name}`);
  }

  visibleTiles(): string[] {
    if (!this.gridLoaded || this.detailOpen) return [];
    const lazy = [...this.lazyTiles].filter(([, after]) => this.scrolls >= after).map(([id]) => id);
    return [...this.gridTiles, ...lazy];
  }

  /** Short name of a known selector; unknown selectors fail the test. */
  name(selector: string): string {
    if (selector === S.tileImage) return "tiles";
    if (selector === S.downloadMediaButton) return "downloadMedia";
    if (selector === S.detailBackButton) return "back";
    if (selector === S.overlayPane) return "overlay";
    if (selector === TWO_K) return "2K";
    if (selector === ONE_K) return "1K";
    for (const id of [MEDIA, OTHER_MEDIA, ...this.lazyTiles.keys()]) {
      if (selector === flowSelector.tileByMediaId(id)) return `tile:${id.slice(0, 8)}`;
    }
    throw new Error(`unknown selector ${selector}`);
  }

  present(selector: string): boolean {
    if (selector === S.tileImage) return this.visibleTiles().length > 0;
    if (selector === S.downloadMediaButton || selector === S.detailBackButton) return this.detailOpen;
    if (selector === S.overlayPane) return this.menuOpen;
    if (selector === TWO_K) return this.menuOpen && this.twoKShown;
    if (selector === ONE_K) return this.menuOpen;
    for (const id of this.visibleTiles()) {
      if (selector === flowSelector.tileByMediaId(id)) return true;
    }
    return false;
  }

  onClick(selector: string): void {
    if (selector.startsWith("img[data-media-id=")) {
      if (this.detailOpens) {
        this.detailOpen = true;
        this.currentUrl = EDIT_URL;
      }
      return;
    }
    if (selector === S.downloadMediaButton) {
      this.menuOpen = true;
      return;
    }
    if (selector === S.detailBackButton) {
      this.detailOpen = false;
      this.currentUrl = PROJECT;
      return;
    }
    if (selector === TWO_K) {
      this.twoKClicks += 1;
      this.menuOpen = false;
      const waiter = this.downloadWaiter;
      this.downloadWaiter = null;
      if (!waiter) {
        this.log.push("download lost (nobody was waiting)");
        return;
      }
      const bytes = this.downloadBytes;
      if (bytes === null) {
        waiter.reject(new Error(TIMEOUT_ERROR));
        return;
      }
      waiter.resolve({
        saveAs: async (path: string) => {
          this.log.push("saveAs");
          writeFileSync(path, bytes);
        },
      });
    }
  }
}

let dir: string;
let page: FakeFlowPage;
let lockCalls: number;
let navigated: number;

function driver(options: { isTainted?: (url: string) => boolean } = {}): FlowUpscaleDriver {
  return new FlowUpscaleDriver({
    getPage: async () => page,
    withUiLock: async (work) => {
      lockCalls += 1;
      return work();
    },
    isTainted: options.isTainted,
    onNavigated: () => {
      navigated += 1;
    },
    sleep: async () => undefined,
    random: () => 0.5,
  });
}

const request = () => ({ projectUrl: PROJECT, mediaId: MEDIA, targetDir: join(dir, "2k"), baseName: "image_1" });

async function expectUpscaleError(promise: Promise<unknown>, code: FlowUpscaleErrorCode): Promise<FlowUpscaleError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(FlowUpscaleError);
  const typed = error as FlowUpscaleError;
  expect(typed.code).toBe(code);
  expect(typed.message_vi.length).toBeGreaterThan(0);
  expect(typed.action_vi.length).toBeGreaterThan(0);
  return typed;
}

const clicks = (prefix: string) => page.log.filter((entry) => entry === `click ${prefix}`).length;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "camflow-upscale-driver-"));
  page = new FakeFlowPage();
  lockCalls = 0;
  navigated = 0;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("FlowUpscaleDriver happy path (FLW-8: only through Flow's own buttons)", () => {
  it("opens the Project, the tile, the Download menu, clicks 2K exactly once and saves a ≥2048 px file", async () => {
    const outcome = await driver().upscaleToTwoK(request());

    expect(outcome).toMatchObject({ width: 1536, height: 2752, format: "png" });
    expect(outcome.path).toBe(join(dir, "2k", "image_1.png"));
    expect(readFileSync(outcome.path).equals(png(1536, 2752))).toBe(true);
    expect(page.twoKClicks).toBe(1);
    expect(clicks("1K")).toBe(0);
    expect(lockCalls).toBe(1);
    expect(navigated).toBe(1);
    // The download waiter exists before the 2K click, so a fast download cannot be missed.
    const waitAt = page.log.findIndex((entry) => entry.startsWith("waitForEvent download"));
    const clickAt = page.log.indexOf("click 2K");
    expect(waitAt).toBeGreaterThan(-1);
    expect(waitAt).toBeLessThan(clickAt);
    expect(page.log).not.toContain("download lost (nobody was waiting)");
    const order = ["goto", "evaluate bodyTextContains", `click tile:${MEDIA.slice(0, 8)}`, "waitForURL", "click downloadMedia", "waitFor 2K", "click 2K", "saveAs"];
    let last = -1;
    for (const step of order) {
      const at = page.log.findIndex((entry, index) => index > last && entry.startsWith(step));
      expect(at, step).toBeGreaterThan(last);
      last = at;
    }
    // Back on the Project grid, no temp file left behind.
    expect(page.currentUrl).toBe(PROJECT);
    expect(readdirSync(join(dir, "2k"))).toEqual(["image_1.png"]);
  });

  it("scrolls a lazy grid until the tile shows, without clicking any other tile", async () => {
    page.gridTiles = new Set([OTHER_MEDIA]);
    page.lazyTiles.set(MEDIA, 3);

    await driver().upscaleToTwoK(request());

    expect(page.scrolls).toBe(3);
    expect(clicks(`tile:${OTHER_MEDIA.slice(0, 8)}`)).toBe(0);
    expect(page.twoKClicks).toBe(1);
  });

  it("replaces an older 2K file of the same image saved with another extension", async () => {
    mkdirSync(join(dir, "2k"));
    writeFileSync(join(dir, "2k", "image_1.jpg"), "old");
    writeFileSync(join(dir, "2k", "image_10.jpg"), "other image, untouched");

    await driver().upscaleToTwoK(request());

    expect(readdirSync(join(dir, "2k")).sort()).toEqual(["image_1.png", "image_10.jpg"]);
  });
});

describe("FlowUpscaleDriver refusals before any click", () => {
  it("refuses a malformed media id before touching the page (no selector injection)", async () => {
    const error = await expectUpscaleError(
      driver().upscaleToTwoK({ ...request(), mediaId: '"], * , img[x="' }),
      FlowUpscaleErrorCode.INVALID,
    );
    expect(error.clickAttempted).toBe(false);
    expect(page.log).toEqual([]);
  });

  it("refuses a non-Project URL and a tainted Project before touching the page", async () => {
    await expectUpscaleError(driver().upscaleToTwoK({ ...request(), projectUrl: "https://example.com/project/x" }), FlowUpscaleErrorCode.INVALID);
    await expectUpscaleError(driver({ isTainted: () => true }).upscaleToTwoK(request()), FlowUpscaleErrorCode.PROJECT_TAINTED);
    expect(page.log).toEqual([]);
  });

  it("stops on the unusual-activity banner before clicking any tile", async () => {
    page.banner = true;
    const error = await expectUpscaleError(driver().upscaleToTwoK(request()), FlowUpscaleErrorCode.UNUSUAL_ACTIVITY);
    expect(error.clickAttempted).toBe(false);
    expect(page.log.some((entry) => entry.startsWith("click"))).toBe(false);
  });

  it("an image missing from the Project fails IMAGE_NOT_FOUND after bounded scrolling, with no click", async () => {
    page.gridTiles = new Set([OTHER_MEDIA]);
    const error = await expectUpscaleError(driver().upscaleToTwoK(request()), FlowUpscaleErrorCode.IMAGE_NOT_FOUND);
    expect(error.clickAttempted).toBe(false);
    expect(page.log.some((entry) => entry.startsWith("click"))).toBe(false);
    expect(page.scrolls).toBeGreaterThan(0);
    expect(page.scrolls).toBeLessThanOrEqual(30);
  });

  it("a tile that does not open the detail view fails DETAIL_NOT_OPENED and never opens the menu", async () => {
    page.detailOpens = false;
    const error = await expectUpscaleError(driver().upscaleToTwoK(request()), FlowUpscaleErrorCode.DETAIL_NOT_OPENED);
    expect(error.clickAttempted).toBe(false);
    expect(clicks("downloadMedia")).toBe(0);
  });

  it("a menu without the 2K item fails TWO_K_OPTION_MISSING, clicks nothing in it and closes it", async () => {
    page.twoKShown = false;
    const error = await expectUpscaleError(driver().upscaleToTwoK(request()), FlowUpscaleErrorCode.TWO_K_OPTION_MISSING);
    expect(error.clickAttempted).toBe(false);
    expect(page.twoKClicks).toBe(0);
    expect(clicks("1K")).toBe(0);
    expect(page.log.some((entry) => entry.startsWith("waitForEvent"))).toBe(false);
    expect(page.menuOpen).toBe(false);
    expect(page.currentUrl).toBe(PROJECT);
  });
});

describe("FlowUpscaleDriver after the 2K click: never retried", () => {
  it("no download ⇒ RESULT_TIMEOUT with clickAttempted, exactly one 2K click, nothing written", async () => {
    page.downloadBytes = null;
    const error = await expectUpscaleError(driver().upscaleToTwoK(request()), FlowUpscaleErrorCode.RESULT_TIMEOUT);
    expect(error.clickAttempted).toBe(true);
    expect(page.twoKClicks).toBe(1);
    expect(existsSync(join(dir, "2k", "image_1.png"))).toBe(false);
  });

  it(`a result whose long side is below ${TWO_K_MIN_LONG_SIDE_PX} px is refused and removed (TOO_SMALL)`, async () => {
    page.downloadBytes = png(768, 1376);
    const error = await expectUpscaleError(driver().upscaleToTwoK(request()), FlowUpscaleErrorCode.TOO_SMALL);
    expect(error.clickAttempted).toBe(true);
    expect(error.message_vi).toContain("1376");
    expect(page.twoKClicks).toBe(1);
    expect(existsSync(join(dir, "2k")) ? readdirSync(join(dir, "2k")) : []).toEqual([]);
  });

  it("exactly 2048 px on the long side is accepted (boundary)", async () => {
    page.downloadBytes = png(1143, TWO_K_MIN_LONG_SIDE_PX);
    const outcome = await driver().upscaleToTwoK(request());
    expect(outcome.height).toBe(TWO_K_MIN_LONG_SIDE_PX);
  });

  it("bytes that are not an image fail RESULT_UNREADABLE and leave no file", async () => {
    page.downloadBytes = Buffer.from("<html>not an image</html>");
    const error = await expectUpscaleError(driver().upscaleToTwoK(request()), FlowUpscaleErrorCode.RESULT_UNREADABLE);
    expect(error.clickAttempted).toBe(true);
    expect(existsSync(join(dir, "2k")) ? readdirSync(join(dir, "2k")) : []).toEqual([]);
  });

  it("keeps the unreadable file for inspection and says its size and first bytes", async () => {
    page.downloadBytes = Buffer.from("<html>not an image</html>");
    const error = await expectUpscaleError(driver().upscaleToTwoK(request()), FlowUpscaleErrorCode.RESULT_UNREADABLE);
    expect(error.message_vi).toContain("25 byte");
    expect(error.message_vi).toContain("3c68746d6c3e");
    const kept = readdirSync(join(dir, "2k_rejected"));
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(dir, "2k_rejected", kept[0] ?? ""))).toEqual(Buffer.from("<html>not an image</html>"));
  });
});
