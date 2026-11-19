import { hashedReferenceName } from "../images/ref-names.js";
import { extractAssetToken } from "../images/url.js";
import { driverErrors } from "./errors.js";
import { type AssetCardState, countPromptChips, readAssetCard, readPromptChipImages } from "./page-scripts.js";
import { FLOW_SELECTORS, FLOW_TEXT, flowSelector } from "./selectors.js";
import type { StageFile } from "./staging.js";
import {
  CARD_CLICK_CHIP_GRACE_MS,
  CHIP_COUNT_TIMEOUT_MS,
  FILE_CHOOSER_TIMEOUT_MS,
  UI_CONTROL_TIMEOUT_MS,
  type UiActions,
  UPLOAD_POLL_MS,
  UPLOAD_SETTLE_MS,
  UPLOAD_WAIT_TIMEOUT_MS,
} from "./ui.js";

/**
 * Reference images on the prompt box ("chips"), Flow spec 7.4.
 *
 * Real Flow:
 * - B1 (2026-11-19): clicking an already-uploaded card in the Ingredients popover adds its chip and closes the popover.
 * - B2 (2026-11-19): right after `setFiles` the card shows the file name AND "Uploading", ~7 s before the `maseQ`
 *   response; a click on that card is ignored. After the upload the popover stays open, the uploaded card is the
 *   active one and the detail panel shows "Add to prompt".
 *
 * So an upload is done only when a `maseQ` that started after the file was set has returned, no `maseQ` is pending,
 * and the card (read in one page script) no longer shows "Uploading". The chip is added by a card click, with the
 * detail panel's "Add to prompt" as fallback when the click added nothing.
 *
 * Chip identity: the chip DOM carries no file name (`aria-label="Ingredient"` on every chip), so identity and order
 * are proven by construction: start from 0 chips, click the card found BY FILE NAME, and require the count to become
 * exactly `index + 1` before the next file. Each chip's image token is also reported (`AttachedChip.assetToken`),
 * not enforced yet.
 */

const S = FLOW_SELECTORS;

/** Own: how long an already-uploaded asset may take to show in the library before we upload it instead. */
export const ASSET_LOOKUP_TIMEOUT_MS = 3_000;

export interface ReferenceFile {
  path: string;
  /** Content-hashed file name: the name Flow shows in the Project library (trap B6). */
  name: string;
  bytes: Buffer;
}

/** One chip on the prompt box: the file it was attached from and the asset token of its image (null if unreadable). */
export interface AttachedChip {
  fileName: string;
  assetToken: string | null;
}

export interface AttachResult {
  /** The chips already on the prompt box were reused (nothing clicked). */
  reused: boolean;
  /** In prompt order. */
  chips: AttachedChip[];
}

/**
 * Upload progress from the network observer (`maseQ`). Without it the driver can only trust the card's
 * "Uploading" label, which B2 showed is not enough on its own.
 */
export interface UploadProgress {
  pendingUploads(): number;
  /** Monotonic count of `maseQ` requests seen; take it right before setting the file. */
  uploadMark(): number;
  /** `maseQ` requests numbered above `mark` whose response has been processed. */
  uploadsCompletedSince(mark: number): number;
}

/** Reads every reference up front, so an unreadable file fails the shot before the UI is touched. */
export async function readReferences(
  paths: readonly string[],
  readFile: (path: string) => Promise<Buffer>,
): Promise<ReferenceFile[]> {
  const references: ReferenceFile[] = [];
  for (const path of paths) {
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch {
      throw driverErrors.referenceUnreadable(path);
    }
    references.push({ path, name: hashedReferenceName(path, bytes), bytes });
  }
  return references;
}

interface ChipMemory {
  projectUrl: string | null;
  names: readonly string[];
}

const sameOrder = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((name, index) => name === b[index]);

const isReady = (card: AssetCardState): boolean => card.matches > 0 && card.uploading === 0;

/** Attaches reference chips and remembers, per Project key, which ordered set is on the prompt box. */
export class ChipAttacher {
  private readonly memory = new Map<string, ChipMemory>();

  /**
   * `stageFile` copies a reference under its hashed name and returns the real path handed to the file chooser.
   * `uploads` null: no network observer, so upload completion is judged by the card alone.
   */
  constructor(
    private readonly stageFile: StageFile,
    private readonly uploads: UploadProgress | null = null,
  ) {}

  forget(projectKey: string): void {
    this.memory.delete(projectKey);
  }

  /** A different tab (e.g. Chrome restarted): no chip remembered for any Project is known to be on screen. */
  forgetAll(): void {
    this.memory.clear();
  }

  countChips(ui: UiActions): Promise<number> {
    return ui.page.evaluate(countPromptChips, S.promptChip);
  }

  /**
   * Reuses the chips when the same ordered set was attached last time in this Project AND the visible chip
   * count still matches; otherwise clears the prompt down to 0 chips and attaches each file in order.
   * Whatever happens, the Ingredients popover is closed before returning (B2: left open, it kept polling `UpteDb`).
   */
  async attach(
    ui: UiActions,
    projectKey: string,
    projectUrl: string | null,
    references: readonly ReferenceFile[],
  ): Promise<AttachResult> {
    const names = references.map((reference) => reference.name);
    const last = this.memory.get(projectKey);
    if (
      last &&
      last.projectUrl === projectUrl &&
      sameOrder(last.names, names) &&
      (await this.countChips(ui)) === names.length
    ) {
      return { reused: true, chips: await this.readChips(ui, names) };
    }
    // Forget first: a half-finished attach must never count as "same set" next time.
    this.memory.delete(projectKey);
    try {
      await this.clearPrompt(ui);
      for (const [index, reference] of references.entries()) {
        await this.attachOne(ui, reference, index + 1);
      }
    } catch (error) {
      // Best effort: a failure to close must not hide the error that stopped the chip step.
      await ui.releaseUi().catch(() => undefined);
      throw error;
    }
    await ui.releaseUi();
    this.memory.set(projectKey, { projectUrl, names });
    return { reused: false, chips: await this.readChips(ui, names) };
  }

  /** Chip image tokens in prompt order, paired with the file names attached in that order. */
  private async readChips(ui: UiActions, names: readonly string[]): Promise<AttachedChip[]> {
    const sources = await ui.page.evaluate(readPromptChipImages, { selector: S.promptChip, imageSelector: S.promptChipImage });
    return names.map((fileName, index) => ({ fileName, assetToken: extractAssetToken(sources[index]) }));
  }

  /**
   * Known start state: Clear prompt (only in the DOM while the box has text or chips), then 0 chips. A chip left
   * over from an aborted run that Clear prompt cannot remove stops the shot before anything is attached.
   */
  private async clearPrompt(ui: UiActions): Promise<void> {
    await ui.clickIfVisible(S.clearPrompt, 'nút "Clear prompt"');
    const leftover = await this.waitChipCount(ui, 0);
    if (leftover !== 0) {
      throw driverErrors.promptNotCleared(leftover);
    }
  }

  /** Attaches one file; afterwards exactly `expectedChips` chips must be on the prompt box. */
  private async attachOne(ui: UiActions, reference: ReferenceFile, expectedChips: number): Promise<void> {
    // Cursor to the end first, or chip 2 lands between earlier chips when attaching 4+ images (spec 7.4, 8.5).
    await ui.moveCursorToEnd();
    await ui.click(S.ingredientsButton, "nút mở ngăn Ingredients");
    await this.clearSearch(ui);
    const asset = flowSelector.assetByName(reference.name);
    if (await this.waitVisible(ui, asset, ASSET_LOOKUP_TIMEOUT_MS)) {
      // Already in the library; an earlier (aborted) upload of the same file may still be running.
      await this.waitAssetReady(ui, reference.name, null);
    } else {
      await this.upload(ui, reference);
    }
    await this.addChip(ui, reference.name, expectedChips);
    // Safety only: the popover normally closes by itself after the chip is added.
    await ui.closeOverlays();
  }

  /**
   * Card click first (B1). If the count did not rise and the detail panel of OUR card shows "Add to prompt"
   * (B2, right after an upload), click that once. Anything else is CHIP_NOT_ADDED.
   */
  private async addChip(ui: UiActions, fileName: string, expectedChips: number): Promise<void> {
    await ui.click(flowSelector.assetByName(fileName), `ảnh ${fileName} trong kho ảnh Project`);
    let actual = await this.waitChipCount(ui, expectedChips, CARD_CLICK_CHIP_GRACE_MS);
    if (actual === expectedChips - 1 && (await ui.isVisible(S.addToPromptButton))) {
      // The panel adds the ACTIVE card: never let it add another image than the file asked for.
      const card = await this.readCard(ui, fileName);
      if (card.active) {
        await ui.click(S.addToPromptButton, 'nút "Add to prompt"');
        actual = await this.waitChipCount(ui, expectedChips, CHIP_COUNT_TIMEOUT_MS);
      }
    }
    if (actual === expectedChips - 1) {
      // No fallback was possible (or it was slow): the chip may still arrive late within the overall timeout.
      actual = await this.waitChipCount(ui, expectedChips, CHIP_COUNT_TIMEOUT_MS - CARD_CLICK_CHIP_GRACE_MS);
    }
    if (actual !== expectedChips) {
      throw driverErrors.chipNotAdded(fileName, expectedChips, actual);
    }
  }

  /** Polls the chip count until it equals `expected` or `timeoutMs` passes; returns the last count. */
  private async waitChipCount(ui: UiActions, expected: number, timeoutMs: number = CHIP_COUNT_TIMEOUT_MS): Promise<number> {
    const polls = Math.ceil(timeoutMs / UPLOAD_POLL_MS);
    let count = await this.countChips(ui);
    for (let poll = 0; poll < polls && count !== expected; poll += 1) {
      await ui.poll();
      count = await this.countChips(ui);
    }
    return count;
  }

  private async clearSearch(ui: UiActions): Promise<void> {
    if (!(await ui.isVisible(S.searchAssets))) {
      return;
    }
    const search = ui.page.locator(S.searchAssets).first();
    if ((await search.inputValue({ timeout: UI_CONTROL_TIMEOUT_MS })) !== "") {
      await search.fill("", { timeout: UI_CONTROL_TIMEOUT_MS });
      await ui.pause();
    }
  }

  private async waitVisible(ui: UiActions, selector: string, timeoutMs: number): Promise<boolean> {
    try {
      await ui.page.locator(selector).first().waitFor({ state: "visible", timeout: timeoutMs });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Stage the file under its hashed name → Upload media → file chooser (15 s) → set the staged path → wait until
   * the upload is done. Staging comes first, so a disk problem stops the shot before any chooser opens.
   */
  private async upload(ui: UiActions, reference: ReferenceFile): Promise<void> {
    let stagedPath: string;
    try {
      stagedPath = await this.stageFile(reference.name, reference.bytes);
    } catch {
      throw driverErrors.referenceStagingFailed(reference.name);
    }
    // Listen before clicking, or a fast chooser is missed. The no-op catch keeps an early timeout from
    // becoming an unhandled rejection while the click is still running; the await below still sees it.
    const chooserEvent = ui.page.waitForEvent("filechooser", { timeout: FILE_CHOOSER_TIMEOUT_MS });
    chooserEvent.catch(() => undefined);
    await ui.click(S.uploadMediaButton, 'nút "Upload media"');
    let chooser: Awaited<typeof chooserEvent>;
    try {
      chooser = await chooserEvent;
    } catch {
      throw driverErrors.fileChooserTimeout(FILE_CHOOSER_TIMEOUT_MS);
    }
    // Taken right before the file is set: every maseQ of this file starts after it.
    const mark = this.uploads?.uploadMark() ?? null;
    await chooser.setFiles(stagedPath);
    await this.waitAssetReady(ui, reference.name, mark);
    // The card is usable ~0.2 s after maseQ returned (spec 7.4); rest ~1 s (appendix B).
    await ui.pause(UPLOAD_SETTLE_MS);
  }

  /**
   * Waits until the file's card is ready (shown, no "Uploading") and, when `mark` is given, a maseQ started after
   * the mark has returned with none pending. Seeing the card name alone proves nothing (B2).
   */
  private async waitAssetReady(ui: UiActions, fileName: string, mark: number | null): Promise<void> {
    const polls = Math.ceil(UPLOAD_WAIT_TIMEOUT_MS / UPLOAD_POLL_MS);
    let networkDone = false;
    let card: AssetCardState = { matches: 0, uploading: 0, active: false };
    for (let poll = 0; ; poll += 1) {
      networkDone = this.uploadReturned(mark);
      card = await this.readCard(ui, fileName);
      if (networkDone && isReady(card)) {
        return;
      }
      if (poll >= polls) {
        break;
      }
      await ui.poll();
    }
    throw networkDone && card.matches === 0
      ? driverErrors.assetNotFoundAfterUpload(fileName)
      : driverErrors.uploadTimeout(`ảnh ${fileName}`, UPLOAD_WAIT_TIMEOUT_MS);
  }

  /** True when no network check applies, or a maseQ started after `mark` has returned and none is pending. */
  private uploadReturned(mark: number | null): boolean {
    if (mark === null || this.uploads === null) {
      return true;
    }
    return this.uploads.uploadsCompletedSince(mark) > 0 && this.uploads.pendingUploads() === 0;
  }

  private readCard(ui: UiActions, fileName: string): Promise<AssetCardState> {
    return ui.page.evaluate(readAssetCard, {
      selector: S.assetCard,
      activeSelector: S.activeAssetCard,
      fileName,
      uploadingText: FLOW_TEXT.uploading,
    });
  }
}
