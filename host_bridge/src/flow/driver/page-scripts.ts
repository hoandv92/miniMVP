/**
 * Functions that run INSIDE Flow's page through `page.evaluate`. Selectors arrive as arguments (only
 * selectors.ts knows them).
 *
 * Rules for this file:
 * - Each script is one self-contained arrow function with NO inner functions or arrow callbacks:
 *   tsx compiles with esbuild `keepNames`, which wraps inner named functions in a `__name(...)` helper that
 *   does not exist in the page and would throw there. A test guards this.
 * - The project compiles without the DOM lib, so the page's globals are described by the small types below.
 */

interface PageRect {
  width: number;
  height: number;
}

interface PageElement {
  focus(): void;
  textContent: string | null;
  dispatchEvent(event: unknown): boolean;
  getBoundingClientRect(): PageRect;
  querySelector(selector: string): PageElement | null;
  matches(selector: string): boolean;
  /** Set on `img` elements: the resolved (absolute) source URL, "" when none. */
  src?: string;
}

interface PageRange {
  selectNodeContents(node: PageElement): void;
  collapse(toStart: boolean): void;
}

interface PageGlobals {
  document: {
    querySelector(selector: string): PageElement | null;
    querySelectorAll(selector: string): { length: number; [index: number]: PageElement };
    createRange(): PageRange;
    execCommand(command: string, showUi: boolean, value: string): boolean;
    body: { innerText: string } | null;
  };
  getSelection(): { removeAllRanges(): void; addRange(range: PageRange): void } | null;
  DataTransfer: new () => { setData(format: string, data: string): void };
  ClipboardEvent: new (type: string, init: object) => unknown;
  InputEvent: new (type: string, init: object) => unknown;
}

export interface PasteArgs {
  selector: string;
  text: string;
}

export interface AssetCardArgs {
  /** Plain CSS for every asset card. */
  selector: string;
  /** Plain CSS for the selected card. */
  activeSelector: string;
  fileName: string;
  /** The "Uploading" label (FLOW_TEXT). */
  uploadingText: string;
}

/** What the library shows for one file name, read in one pass over the DOM. */
export interface AssetCardState {
  /** Visible cards whose text contains the file name. */
  matches: number;
  /** How many of them still show the "Uploading" label. */
  uploading: number;
  /** One of them is the selected card (the one the detail panel's "Add to prompt" would add). */
  active: boolean;
}

export interface ChipImageArgs {
  /** Plain CSS for the prompt chips. */
  selector: string;
  /** Plain CSS for the image inside one chip. */
  imageSelector: string;
}

/** Spec 8.5: focus the editor and collapse the selection at its end. False when the editor is absent. */
export const moveCursorToEnd = (selector: string): boolean => {
  const page = globalThis as unknown as PageGlobals;
  const editor = page.document.querySelector(selector);
  const selection = page.getSelection();
  if (!editor || !selection) {
    return false;
  }
  editor.focus();
  const range = page.document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
};

/** Current editor text, or null when the editor is absent. */
export const readEditorText = (selector: string): string | null => {
  const page = globalThis as unknown as PageGlobals;
  const editor = page.document.querySelector(selector);
  return editor ? (editor.textContent ?? "") : null;
};

/**
 * Spec 7.5: paste through a ClipboardEvent; if the editor did not take the text, insert it with
 * `execCommand`; then announce an `insertFromPaste` input so Angular notices. False when the editor is absent.
 */
export const pasteText = (args: PasteArgs): boolean => {
  const page = globalThis as unknown as PageGlobals;
  const editor = page.document.querySelector(args.selector);
  if (!editor) {
    return false;
  }
  editor.focus();
  const data = new page.DataTransfer();
  data.setData("text/plain", args.text);
  editor.dispatchEvent(new page.ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  if (!(editor.textContent ?? "").includes(args.text.trim())) {
    page.document.execCommand("insertText", false, args.text);
  }
  editor.dispatchEvent(new page.InputEvent("input", { inputType: "insertFromPaste", data: args.text, bubbles: true }));
  return true;
};

/** Visible prompt chips: matches of the (ingredient-bar scoped) chip selector that are rendered with a size (spec 7.4). */
export const countPromptChips = (selector: string): number => {
  const page = globalThis as unknown as PageGlobals;
  const chips = page.document.querySelectorAll(selector);
  let visible = 0;
  for (let index = 0; index < chips.length; index += 1) {
    const chip = chips[index];
    if (!chip) {
      continue;
    }
    const rect = chip.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      visible += 1;
    }
  }
  return visible;
};

/**
 * B2: the card shows its file name AND "Uploading" from the moment the file is set, so name and label must be read
 * from the same card text in one pass (two separate Playwright queries raced and let the driver click too early).
 * The file name is cut out before looking for the label, so a file named "Uploading…" cannot fool it.
 */
export const readAssetCard = (args: AssetCardArgs): AssetCardState => {
  const page = globalThis as unknown as PageGlobals;
  const cards = page.document.querySelectorAll(args.selector);
  let matches = 0;
  let uploading = 0;
  let active = false;
  for (let index = 0; index < cards.length; index += 1) {
    const card = cards[index];
    const text = card ? (card.textContent ?? "") : "";
    if (!card || !text.includes(args.fileName)) {
      continue;
    }
    const rect = card.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      continue;
    }
    matches += 1;
    if (text.split(args.fileName).join(" ").includes(args.uploadingText)) {
      uploading += 1;
    }
    if (card.matches(args.activeSelector)) {
      active = true;
    }
  }
  return { matches, uploading, active };
};

/** The image source of every visible prompt chip, in DOM order; null for a chip without an image (chip identity, B2). */
export const readPromptChipImages = (args: ChipImageArgs): (string | null)[] => {
  const page = globalThis as unknown as PageGlobals;
  const chips = page.document.querySelectorAll(args.selector);
  const sources: (string | null)[] = [];
  for (let index = 0; index < chips.length; index += 1) {
    const chip = chips[index];
    if (!chip) {
      continue;
    }
    const rect = chip.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      continue;
    }
    const image = chip.querySelector(args.imageSelector);
    const source = image ? (image.src ?? "") : "";
    sources.push(source === "" ? null : source);
  }
  return sources;
};

/** True when the page's visible text contains `text` (the DOM "unusual activity" banner, appendix A). */
export const bodyTextContains = (text: string): boolean => {
  const page = globalThis as unknown as PageGlobals;
  // biome-ignore lint/performance/useDomNodeTextContent: visible text only (spec appendix A); textContent would also match hidden copies and trip the breaker wrongly.
  return page.document.body ? page.document.body.innerText.includes(text) : false;
};

/** Every page script, for the self-containment guard test and for fakes that recognize scripts by identity. */
export const PAGE_SCRIPTS = {
  moveCursorToEnd,
  readEditorText,
  pasteText,
  countPromptChips,
  readAssetCard,
  readPromptChipImages,
  bodyTextContains,
} as const;
