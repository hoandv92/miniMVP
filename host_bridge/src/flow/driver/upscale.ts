import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isFlowProjectUrl } from "../browser/tabs.js";
import { FlowBrowserError } from "../browser/errors.js";
import { type ImageFormatValue, readImageSize } from "../images/collector.js";
import { writeFileAtomic } from "../store/manifest.js";
import { jitter, sleep as realSleep } from "../timing.js";
import { FlowUpscaleError, upscaleErrors } from "../upscale/errors.js";
import { bodyTextContains, scrollTilesToEnd } from "./page-scripts.js";
import { FLOW_SELECTORS, FLOW_TEXT, flowSelector } from "./selectors.js";
import { ACTION_PAUSE_MS, type DriverLocator, ESCAPE_KEY, PROJECT_NAVIGATION_TIMEOUT_MS, UI_CONTROL_TIMEOUT_MS } from "./ui.js";

/*
 * 2K upscale of ONE approved image through Flow's own UI (FLW-8, Flow spec 12.2 as amended): open the Project, find
 * the tile by its `data-media-id`, open the detail view, open "Download media", click "2K / Upscaled" exactly once and
 * take the browser download. Never calls `upsampleImage` or any Google endpoint itself, never upscales locally, never
 * clicks 2K a second time (a failure after the click is reported with `clickAttempted`, not retried).
 *
 * Proven on the real Flow (2026-11-19, docs/runbook/flow-trial.md): the 2K click fires a browser download; one image
 * took ~26 s end to end (HTTP request to file on disk) and came back as JPEG 1536×2752 (1.68 MB) from a 768×1376 original.
 */

/** FLW-8: the saved file's long side must reach this. Flow's 1K original measured 768×1376 in the probe. */
export const TWO_K_MIN_LONG_SIDE_PX = 2_048;
/** Own (unverified): how long the upscale may take from the 2K click to the browser download. */
export const UPSCALE_DOWNLOAD_TIMEOUT_MS = 180_000;
/** Own: how long the Project grid may take to show its first tile after navigation. */
export const TILE_GRID_TIMEOUT_MS = 30_000;
/** Own: scroll passes over a lazily loaded grid, and how many passes without new tiles end the search. */
export const MAX_TILE_SCROLLS = 30;
export const MAX_SCROLL_STALLS = 2;
export const TILE_SCROLL_SETTLE_MS = 1_200;
/** Own: tile click → detail view (URL `/edit/` and the Download button). */
export const DETAIL_OPEN_TIMEOUT_MS = 15_000;
/** Own: the size menu shows its items right after the Download button click. */
export const MENU_ITEM_TIMEOUT_MS = 5_000;
/** Escape presses when leaving: menu, then detail view (probe: two presses return to the grid). */
export const MAX_LEAVE_ESCAPES = 3;

const MEDIA_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const DOWNLOAD_TEMP_SUFFIX = ".download.tmp";
const REJECTED_DIR_SUFFIX = "_rejected";
const REJECTED_HEAD_BYTES = 8;
const TEMP_RANDOM_BYTES = 4;
const EXTENSION_BY_FORMAT: Record<ImageFormatValue, string> = { jpeg: "jpg", png: "png", webp: "webp" };
const KNOWN_EXTENSIONS: readonly string[] = ["jpg", "jpeg", "png", "webp"];

const S = FLOW_SELECTORS;

/** The slice of Playwright's Download the driver needs. */
export interface UpscaleDownload {
  saveAs(path: string): Promise<void>;
}

/** The slice of Playwright's Page the upscale needs; tests pass a recording fake. */
export interface UpscalePage {
  url(): string;
  bringToFront(): Promise<void>;
  goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<unknown>;
  waitForURL(url: (url: URL) => boolean, options: { timeout: number }): Promise<void>;
  locator(selector: string): DriverLocator;
  keyboard: { press(key: string): Promise<void> };
  waitForEvent(event: "download", options: { timeout: number }): Promise<UpscaleDownload>;
  evaluate<R, A>(script: (arg: A) => R, arg: A): Promise<R>;
}

export interface FlowUpscaleDriverOptions {
  /** The single Flow tab (FlowSession.getPage via the bound observer). */
  getPage: () => Promise<UpscalePage>;
  /** The page driver's UI lock, so an upscale never interleaves with a shot (one tab, one lane). */
  withUiLock?: <T>(work: () => Promise<T>) => Promise<T>;
  isTainted?: (url: string) => boolean;
  /** Called after this driver navigated the tab: the page driver must drop its settings and chip memory. */
  onNavigated?: () => void;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface UpscaleImageRequest {
  /** The Flow Project that holds the image. */
  projectUrl: string;
  /** `data-media-id` of the tile = `flowMediaIds[i]` of the job manifest. */
  mediaId: string;
  /** Absolute folder of the result, e.g. `…\sku\A0123\02_images\approved\2k`. */
  targetDir: string;
  /** File name without extension, e.g. `image_1`; the extension follows the real format. */
  baseName: string;
}

export interface UpscaleImageOutcome {
  path: string;
  width: number;
  height: number;
  format: ImageFormatValue;
}

export class FlowUpscaleDriver {
  private readonly withUiLock: <T>(work: () => Promise<T>) => Promise<T>;
  private readonly isTainted: (url: string) => boolean;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(private readonly options: FlowUpscaleDriverOptions) {
    this.withUiLock = options.withUiLock ?? ((work) => work());
    this.isTainted = options.isTainted ?? (() => false);
    this.sleep = options.sleep ?? realSleep;
    this.random = options.random ?? Math.random;
  }

  /** One image, one 2K click at most. Throws FlowUpscaleError (or FlowBrowserError when Chrome is unreachable). */
  async upscaleToTwoK(request: UpscaleImageRequest): Promise<UpscaleImageOutcome> {
    this.assertRequest(request);
    return this.withUiLock(async () => {
      const page = await this.options.getPage();
      let clickAttempted = false;
      try {
        await page.bringToFront().catch(() => undefined);
        await this.openGrid(page, request.projectUrl);
        if (await page.evaluate(bodyTextContains, FLOW_TEXT.unusualActivity)) {
          throw upscaleErrors.unusualActivity();
        }
        const tile = await this.findTile(page, request);
        await this.openDetail(page, tile);
        const twoK = await this.openDownloadMenu(page);
        // The waiter exists before the click, so a fast download cannot be missed.
        const download = page.waitForEvent("download", { timeout: UPSCALE_DOWNLOAD_TIMEOUT_MS });
        download.catch(() => undefined);
        clickAttempted = true;
        try {
          await twoK.click({ timeout: UI_CONTROL_TIMEOUT_MS });
        } catch {
          throw upscaleErrors.controlMissing('mục "2K / Upscaled"', true);
        }
        let result: UpscaleDownload;
        try {
          result = await download;
        } catch {
          throw upscaleErrors.resultTimeout(UPSCALE_DOWNLOAD_TIMEOUT_MS);
        }
        return await this.saveVerified(result, request);
      } catch (error) {
        if (error instanceof FlowUpscaleError || error instanceof FlowBrowserError) {
          throw error;
        }
        throw upscaleErrors.uiFailed(clickAttempted);
      } finally {
        await this.leaveDetail(page);
      }
    });
  }

  private assertRequest(request: UpscaleImageRequest): void {
    if (!MEDIA_ID_PATTERN.test(request.mediaId)) {
      throw upscaleErrors.invalid(
        `Mã ảnh Flow ${JSON.stringify(request.mediaId.slice(0, 80))} không đúng dạng UUID.`,
        "Đây là lỗi dữ liệu manifest; báo MeoHuHong. Không có gì được gửi sang Flow.",
      );
    }
    if (!BASE_NAME_PATTERN.test(request.baseName)) {
      throw upscaleErrors.invalid(
        `Tên file đích ${JSON.stringify(request.baseName.slice(0, 80))} không hợp lệ.`,
        "Tên ảnh duyệt chỉ gồm chữ, số, gạch dưới, gạch nối (ví dụ image_1.jpg).",
      );
    }
    if (!isFlowProjectUrl(request.projectUrl)) {
      throw upscaleErrors.invalid(
        `URL ${JSON.stringify(request.projectUrl.slice(0, 120))} không phải Project Flow.`,
        "Kiểm file flow\\projects.json. Không có gì được gửi sang Flow.",
      );
    }
    if (this.isTainted(request.projectUrl)) {
      throw upscaleErrors.projectTainted(request.projectUrl);
    }
  }

  private pause(baseMs: number = ACTION_PAUSE_MS): Promise<void> {
    return this.sleep(jitter(baseMs, this.random));
  }

  /** Always a fresh load of the Project, so the grid (not a leftover detail view or chat) is shown. */
  private async openGrid(page: UpscalePage, projectUrl: string): Promise<void> {
    try {
      await page.goto(projectUrl, { waitUntil: "domcontentloaded", timeout: PROJECT_NAVIGATION_TIMEOUT_MS });
    } finally {
      this.options.onNavigated?.();
    }
    try {
      await page.locator(S.tileImage).first().waitFor({ state: "visible", timeout: TILE_GRID_TIMEOUT_MS });
    } catch {
      throw upscaleErrors.gridNotLoaded(projectUrl, TILE_GRID_TIMEOUT_MS);
    }
    await this.pause();
  }

  /** The tile by its media id; a lazy grid is scrolled (bounded) until it shows or stops growing. */
  private async findTile(page: UpscalePage, request: UpscaleImageRequest): Promise<DriverLocator> {
    const tile = page.locator(flowSelector.tileByMediaId(request.mediaId)).first();
    let lastCount = -1;
    let stalls = 0;
    for (let scroll = 0; ; scroll += 1) {
      if ((await tile.count()) > 0) {
        return tile;
      }
      if (scroll >= MAX_TILE_SCROLLS) {
        break;
      }
      const count = await page.evaluate(scrollTilesToEnd, S.tileImage);
      stalls = count === lastCount ? stalls + 1 : 0;
      if (stalls >= MAX_SCROLL_STALLS) {
        break;
      }
      lastCount = count;
      await this.pause(TILE_SCROLL_SETTLE_MS);
    }
    throw upscaleErrors.imageNotFound(request.mediaId, request.projectUrl);
  }

  private async openDetail(page: UpscalePage, tile: DriverLocator): Promise<void> {
    try {
      await tile.click({ timeout: UI_CONTROL_TIMEOUT_MS });
    } catch {
      throw upscaleErrors.controlMissing("ô ảnh trong lưới Project", false);
    }
    try {
      await page.waitForURL((url) => url.pathname.includes(FLOW_TEXT.detailPathSegment), { timeout: DETAIL_OPEN_TIMEOUT_MS });
      await page.locator(S.downloadMediaButton).first().waitFor({ state: "visible", timeout: DETAIL_OPEN_TIMEOUT_MS });
    } catch {
      throw upscaleErrors.detailNotOpened(DETAIL_OPEN_TIMEOUT_MS);
    }
    await this.pause();
  }

  /** Opens the size menu (the button itself downloads nothing) and returns the visible 2K item. */
  private async openDownloadMenu(page: UpscalePage): Promise<DriverLocator> {
    try {
      await page.locator(S.downloadMediaButton).first().click({ timeout: UI_CONTROL_TIMEOUT_MS });
    } catch {
      throw upscaleErrors.controlMissing('nút "Download media"', false);
    }
    const twoK = page.locator(flowSelector.downloadSizeItem(FLOW_TEXT.twoKLabel, FLOW_TEXT.upscaledCaption)).first();
    try {
      await twoK.waitFor({ state: "visible", timeout: MENU_ITEM_TIMEOUT_MS });
    } catch {
      throw upscaleErrors.twoKOptionMissing(MENU_ITEM_TIMEOUT_MS);
    }
    await this.pause();
    return twoK;
  }

  /** Download → temp file → size check → atomic write as `<baseName>.<real ext>`; older extensions removed. */
  private async saveVerified(download: UpscaleDownload, request: UpscaleImageRequest): Promise<UpscaleImageOutcome> {
    const temp = join(request.targetDir, `.${request.baseName}.${randomBytes(TEMP_RANDOM_BYTES).toString("hex")}${DOWNLOAD_TEMP_SUFFIX}`);
    try {
      let bytes: Buffer;
      try {
        await mkdir(request.targetDir, { recursive: true });
        await download.saveAs(temp);
        bytes = await readFile(temp);
      } catch {
        throw upscaleErrors.resultUnreadable();
      }
      const size = readImageSize(bytes);
      if (size === null) {
        throw upscaleErrors.resultUnreadable(await this.keepRejected(bytes, request));
      }
      if (Math.max(size.width, size.height) < TWO_K_MIN_LONG_SIDE_PX) {
        throw upscaleErrors.tooSmall(size.width, size.height, TWO_K_MIN_LONG_SIDE_PX);
      }
      const extension = EXTENSION_BY_FORMAT[size.format];
      const target = join(request.targetDir, `${request.baseName}.${extension}`);
      try {
        await writeFileAtomic(target, bytes);
        await this.removeOtherExtensions(request, extension);
      } catch {
        throw upscaleErrors.writeFailed(target);
      }
      return { path: target, width: size.width, height: size.height, format: size.format };
    } finally {
      await rm(temp, { force: true }).catch(() => undefined);
    }
  }

  /**
   * Keeps a download that is not a readable image in `<targetDir>_rejected\` (never inside the 2K folder) and returns
   * "size, first bytes" for the error. Best effort: the failure still reports when the copy cannot be written.
   */
  private async keepRejected(bytes: Buffer, request: UpscaleImageRequest): Promise<string> {
    const head = bytes.subarray(0, REJECTED_HEAD_BYTES).toString("hex");
    const summary = `${bytes.byteLength} byte, đầu file ${head}`;
    try {
      const dir = `${request.targetDir}${REJECTED_DIR_SUFFIX}`;
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${request.baseName}.${Date.now()}.bin`), bytes);
    } catch {
      return `${summary}; không giữ lại được file`;
    }
    return summary;
  }

  /** `image_1.jpg` from an earlier 2K run must not sit next to the new `image_1.png`. */
  private async removeOtherExtensions(request: UpscaleImageRequest, keep: string): Promise<void> {
    for (const name of await readdir(request.targetDir)) {
      const dot = name.lastIndexOf(".");
      if (dot < 0 || name.slice(0, dot) !== request.baseName) continue;
      const extension = name.slice(dot + 1).toLowerCase();
      if (extension !== keep && KNOWN_EXTENSIONS.includes(extension)) {
        await rm(join(request.targetDir, name), { force: true });
      }
    }
  }

  /** Best effort: close the menu and the detail view so the next job finds the Project grid. Never throws. */
  private async leaveDetail(page: UpscalePage): Promise<void> {
    try {
      for (let pressed = 0; pressed < MAX_LEAVE_ESCAPES; pressed += 1) {
        const inDetail = page.url().includes(FLOW_TEXT.detailPathSegment);
        const menuOpen = await page.locator(S.overlayPane).first().isVisible();
        if (!inDetail && !menuOpen) {
          return;
        }
        await page.keyboard.press(ESCAPE_KEY);
        await this.pause();
      }
      const back = page.locator(S.detailBackButton).first();
      if (page.url().includes(FLOW_TEXT.detailPathSegment) && (await back.isVisible())) {
        await back.click({ timeout: UI_CONTROL_TIMEOUT_MS });
      }
    } catch {
      // The next job reopens its Project anyway (openProject); leaving is only courtesy.
    }
  }
}
