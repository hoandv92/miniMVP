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
  scrollIntoView?(options: { block: string }): void;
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

export interface BatchPasteArgs {
  selector: string;
  text: string;
  /** How many leading characters prove the ClipboardEvent paste landed (older tool: 30). */
  probeChars: number;
}

/**
 * Multi-line paste of an Agent batch (older tool's `pasteTextNaturallyIntoFlowEditor`, proven in the Agent trial).
 * ProseMirror turns lines into paragraphs, so the whole text never shows in `textContent` and `pasteText`'s
 * whole-text check would insert it a second time; here only the first `probeChars` characters decide whether the
 * `execCommand` fallback runs. False when the editor is absent.
 */
export const pasteBatchText = (args: BatchPasteArgs): boolean => {
  const page = globalThis as unknown as PageGlobals;
  const editor = page.document.querySelector(args.selector);
  if (!editor) {
    return false;
  }
  editor.focus();
  const data = new page.DataTransfer();
  data.setData("text/plain", args.text);
  editor.dispatchEvent(new page.ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  if (!(editor.textContent ?? "").includes(args.text.trim().slice(0, args.probeChars))) {
    page.document.execCommand("insertText", false, args.text);
  }
  editor.dispatchEvent(new page.InputEvent("input", { inputType: "insertFromPaste", data: args.text, bubbles: true }));
  return true;
};

export interface ComposerArgs {
  /** Plain CSS for every prompt editor. */
  editorSelector: string;
  /** Plain CSS for every Send button. */
  sendSelector: string;
  /** Plain CSS for the prompt chips. */
  chipSelector: string;
}

export interface ComposerState {
  /** DOM index of the first visible editor, -1 when none. The driver pastes into the FIRST editor in DOM order. */
  firstVisibleEditor: number;
  visibleSendButtons: number;
  visibleChips: number;
}

/** The composer with Agent Mode on (Agent trial): which editor is the first visible one, visible Send buttons and chips. */
export const readComposer = (args: ComposerArgs): ComposerState => {
  const page = globalThis as unknown as PageGlobals;
  const state: ComposerState = { firstVisibleEditor: -1, visibleSendButtons: 0, visibleChips: 0 };
  const editors = page.document.querySelectorAll(args.editorSelector);
  for (let index = 0; index < editors.length && state.firstVisibleEditor === -1; index += 1) {
    const rect = editors[index]?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      state.firstVisibleEditor = index;
    }
  }
  const sends = page.document.querySelectorAll(args.sendSelector);
  for (let index = 0; index < sends.length; index += 1) {
    const rect = sends[index]?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      state.visibleSendButtons += 1;
    }
  }
  const chips = page.document.querySelectorAll(args.chipSelector);
  for (let index = 0; index < chips.length; index += 1) {
    const rect = chips[index]?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      state.visibleChips += 1;
    }
  }
  return state;
};

export interface TextCountArgs {
  /** Phrases to count (FLOW_TEXT); matched case-insensitively. */
  needles: string[];
}

/**
 * How many times each phrase shows in the page's visible text, case-insensitive, non-overlapping; an empty phrase
 * counts 0. Agent chat failures are judged by the growth of these counts against a pre-Send baseline.
 */
export const countTextOccurrences = (args: TextCountArgs): number[] => {
  const page = globalThis as unknown as PageGlobals;
  // biome-ignore lint/performance/useDomNodeTextContent: visible text only, like the unusual-activity banner check; hidden copies must not count.
  const text = page.document.body ? page.document.body.innerText.toLowerCase() : "";
  const counts: number[] = [];
  for (let index = 0; index < args.needles.length; index += 1) {
    const needle = (args.needles[index] ?? "").toLowerCase();
    let count = 0;
    if (needle !== "") {
      for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
        count += 1;
      }
    }
    counts.push(count);
  }
  return counts;
};

/** The non-empty `src` of every element matching `selector`, in DOM order (pre-Send image baseline, spec 9.1). */
export const listImageSources = (selector: string): string[] => {
  const page = globalThis as unknown as PageGlobals;
  const images = page.document.querySelectorAll(selector);
  const sources: string[] = [];
  for (let index = 0; index < images.length; index += 1) {
    const source = images[index]?.src ?? "";
    if (source !== "") {
      sources.push(source);
    }
  }
  return sources;
};

/**
 * 2K upscale (FLW-8): scrolls the LAST media tile into view so a lazily loaded Project grid renders more tiles, and
 * returns how many tiles exist now. Scrolling only; it clicks nothing.
 */
export const scrollTilesToEnd = (selector: string): number => {
  const page = globalThis as unknown as PageGlobals;
  const tiles = page.document.querySelectorAll(selector);
  const last = tiles.length > 0 ? tiles[tiles.length - 1] : undefined;
  last?.scrollIntoView?.({ block: "end" });
  return tiles.length;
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
  pasteBatchText,
  readComposer,
  countTextOccurrences,
  listImageSources,
  scrollTilesToEnd,
} as const;
