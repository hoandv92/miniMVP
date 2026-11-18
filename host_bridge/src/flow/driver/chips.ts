import { extname } from "node:path";
import { hashedReferenceName } from "../images/ref-names.js";
import { driverErrors } from "./errors.js";
import { countPromptChips } from "./page-scripts.js";
import { FLOW_SELECTORS, flowSelector } from "./selectors.js";
import {
  FILE_CHOOSER_TIMEOUT_MS,
  PROMPT_CHIP_MIN_TOP_PX,
  UI_CONTROL_TIMEOUT_MS,
  type UiActions,
  UPLOAD_POLL_MS,
  UPLOADING_TEXT_TIMEOUT_MS,
} from "./ui.js";

/** Reference images on the prompt box ("chips"), Flow spec 7.4. Verified against a mock page only until Task 11. */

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
    return ui.page.evaluate(countPromptChips, { selector: S.promptChip, minTopPx: PROMPT_CHIP_MIN_TOP_PX });
  }

  /**
   * Reuses the chips when the same ordered set was attached last time in this Project AND the visible chip
   * count still matches; otherwise Clear prompt and attach each file in order. Returns whether it reused.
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
    await ui.clickIfVisible(S.clearPrompt);
    for (const reference of references) {
      await this.attachOne(ui, reference);
    }
    await ui.releaseUi();
    this.memory.set(projectKey, { projectUrl, names });
    return false;
  }

  private async attachOne(ui: UiActions, reference: ReferenceFile): Promise<void> {
    // Cursor to the end first, or chip 2 lands between earlier chips when attaching 4+ images (spec 7.4, 8.5).
    await ui.moveCursorToEnd();
    await ui.click(S.ingredientsButton, "nút mở ngăn Ingredients");
    await this.clearSearch(ui);
    const asset = flowSelector.assetByName(reference.name);
    if (!(await this.waitVisible(ui, asset, ASSET_LOOKUP_TIMEOUT_MS))) {
      await this.upload(ui, reference);
    }
    await ui.click(asset, `ảnh ${reference.name} trong kho ảnh Project`);
    await ui.click(S.addToPromptButton, 'nút "Add to prompt"');
    await ui.closeOverlays();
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
