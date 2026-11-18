import { extname } from "node:path";
import { hashedReferenceName } from "../images/ref-names.js";
import { driverErrors } from "./errors.js";
import { countPromptChips } from "./page-scripts.js";
import { FLOW_SELECTORS, flowSelector } from "./selectors.js";
import {
  CHIP_COUNT_TIMEOUT_MS,
  FILE_CHOOSER_TIMEOUT_MS,
  UI_CONTROL_TIMEOUT_MS,
  type UiActions,
  UPLOAD_POLL_MS,
  UPLOADING_TEXT_TIMEOUT_MS,
} from "./ui.js";

/**
 * Reference images on the prompt box ("chips"), Flow spec 7.4. Real Flow (B1, 2026-11-19): clicking an asset card in
 * the Ingredients popover adds its chip right away and the popover closes by itself; there is no "Add to prompt" step.
 *
 * Chip identity: the chip DOM seen in B1 exposes no file name (`aria-label="Ingredient"` on every chip), so the driver
 * proves identity and order by construction: start from 0 chips, click the card found BY FILE NAME, and require the
 * count to become exactly `index + 1` before the next file.
 */

const S = FLOW_SELECTORS;

/** Own: how long an already-uploaded asset may take to show in the library before we upload it instead. */
export const ASSET_LOOKUP_TIMEOUT_MS = 3_000;

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};
const FALLBACK_MIME_TYPE = "application/octet-stream";

export interface ReferenceFile {
  path: string;
  /** Content-hashed file name: the name Flow shows in the Project library (trap B6). */
  name: string;
  bytes: Buffer;
}

export function mimeTypeFor(fileName: string): string {
  return MIME_TYPES[extname(fileName).toLowerCase()] ?? FALLBACK_MIME_TYPE;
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

/** Attaches reference chips and remembers, per Project key, which ordered set is on the prompt box. */
export class ChipAttacher {
  private readonly memory = new Map<string, ChipMemory>();

  forget(projectKey: string): void {
    this.memory.delete(projectKey);
  }

  countChips(ui: UiActions): Promise<number> {
    return ui.page.evaluate(countPromptChips, S.promptChip);
  }

  /**
   * Reuses the chips when the same ordered set was attached last time in this Project AND the visible chip
   * count still matches; otherwise clears the prompt down to 0 chips and attaches each file in order.
   * Returns whether it reused.
   */
  async attach(
    ui: UiActions,
    projectKey: string,
    projectUrl: string | null,
    references: readonly ReferenceFile[],
  ): Promise<boolean> {
    const names = references.map((reference) => reference.name);
    const last = this.memory.get(projectKey);
    if (
      last &&
      last.projectUrl === projectUrl &&
      sameOrder(last.names, names) &&
      (await this.countChips(ui)) === names.length
    ) {
      return true;
    }
    // Forget first: a half-finished attach must never count as "same set" next time.
    this.memory.delete(projectKey);
    await this.clearPrompt(ui);
    for (const [index, reference] of references.entries()) {
      await this.attachOne(ui, reference, index + 1);
    }
    await ui.releaseUi();
    this.memory.set(projectKey, { projectUrl, names });
    return false;
  }

  /**
   * Known start state: Clear prompt (only in the DOM while the box has text or chips), then 0 chips. A chip left
   * over from an aborted run that Clear prompt cannot remove stops the shot before anything is attached.
   */
  private async clearPrompt(ui: UiActions): Promise<void> {
    await ui.clickIfVisible(S.clearPrompt);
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
    if (!(await this.waitVisible(ui, asset, ASSET_LOOKUP_TIMEOUT_MS))) {
      await this.upload(ui, reference);
    }
    // Flow pre-selects the first card; the card is always clicked by file name, and the click itself adds the chip.
    await ui.click(asset, `ảnh ${reference.name} trong kho ảnh Project`);
    const actual = await this.waitChipCount(ui, expectedChips);
    if (actual !== expectedChips) {
      throw driverErrors.chipNotAdded(reference.name, expectedChips, actual);
    }
    // Safety only: the popover normally closes by itself after the card click.
    await ui.closeOverlays();
  }

  /** Polls the chip count until it equals `expected` or CHIP_COUNT_TIMEOUT_MS passes; returns the last count. */
  private async waitChipCount(ui: UiActions, expected: number): Promise<number> {
    const polls = Math.ceil(CHIP_COUNT_TIMEOUT_MS / UPLOAD_POLL_MS);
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

  /** Upload media → file chooser (15 s) → set the file under its hashed name → wait for "Uploading" to go. */
  private async upload(ui: UiActions, reference: ReferenceFile): Promise<void> {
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
    await chooser.setFiles({ name: reference.name, mimeType: mimeTypeFor(reference.name), buffer: reference.bytes });
    await this.waitUploaded(ui, reference.name);
  }

  private async waitUploaded(ui: UiActions, fileName: string): Promise<void> {
    const asset = flowSelector.assetByName(fileName);
    const polls = Math.ceil(UPLOADING_TEXT_TIMEOUT_MS / UPLOAD_POLL_MS);
    let uploading = true;
    for (let poll = 0; poll < polls; poll += 1) {
      uploading = await ui.isVisible(S.uploadingText);
      if (!uploading && (await ui.isVisible(asset))) {
        return;
      }
      await ui.poll();
    }
    throw uploading
      ? driverErrors.uploadTimeout(`ảnh ${fileName}`, UPLOADING_TEXT_TIMEOUT_MS)
      : driverErrors.assetNotFoundAfterUpload(fileName);
  }
}
