/**
 * Page scripts of the Agent Batch EXPERIMENT (run inside Flow through `page.evaluate`). Same rules as
 * src/flow/driver/page-scripts.ts: one self-contained arrow function each, no inner functions (tsx keepNames would
 * inject `__name`, which the page lacks), selectors arrive as arguments from selectors.ts. Read-only: nothing here
 * clicks, types or changes the page.
 */

interface PageRect {
  width: number;
  height: number;
}

interface PageElement {
  className: string | { baseVal: string };
  tagName: string;
  parentElement: PageElement | null;
  getBoundingClientRect(): PageRect;
  getAttribute(name: string): string | null;
  matches(selector: string): boolean;
  src?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  classList?: { contains(name: string): boolean };
}

interface PageGlobals {
  document: {
    querySelectorAll(selector: string): { length: number; [index: number]: PageElement };
    body: { innerText: string } | null;
  };
}

export interface PatternArgs {
  source: string;
  flags: string;
}

export interface ResultImageArgs {
  selector: string;
  chipClass: string;
  loadingClass: string;
}

export interface ResultImage {
  src: string;
  width: number;
  height: number;
  loading: boolean;
}

export interface ComposerArgs {
  editorSelector: string;
  sendSelector: string;
  chipSelector: string;
  agentActiveSelector: string;
}

export interface ComposerEditor {
  visible: boolean;
  /** Class names of up to four ancestors, nearest first (diagnostics only). */
  ancestors: string[];
}

export interface ComposerState {
  editors: ComposerEditor[];
  /** Index (DOM order) of the first visible editor, -1 when none. The driver pastes into the FIRST editor in DOM order. */
  firstVisibleEditor: number;
  visibleSendButtons: number;
  visibleChips: number;
  agentActive: number;
}

/** Visible-text matches of a pattern (completion sentence, unusual-activity banner). */
export const countPatternInBody = (args: PatternArgs): number => {
  const page = globalThis as unknown as PageGlobals;
  // biome-ignore lint/performance/useDomNodeTextContent: visible text only, as the Direct Canvas banner check does.
  const text = page.document.body ? page.document.body.innerText : "";
  const flags = args.flags.includes("g") ? args.flags : `${args.flags}g`;
  const found = text.match(new RegExp(args.source, flags));
  return found ? found.length : 0;
};

/** The source of every `img` in the page (pre-Send snapshot of what already exists). */
export const listImageSources = (selector: string): string[] => {
  const page = globalThis as unknown as PageGlobals;
  const images = page.document.querySelectorAll(selector);
  const sources: string[] = [];
  for (let index = 0; index < images.length; index += 1) {
    const source = images[index]?.src ?? "";
    if (source !== "") sources.push(source);
  }
  return sources;
};

/** Result tiles (spec 8.4 step 6): chip thumbnails skipped, loading tiles flagged. */
export const scanResultImages = (args: ResultImageArgs): ResultImage[] => {
  const page = globalThis as unknown as PageGlobals;
  const images = page.document.querySelectorAll(args.selector);
  const found: ResultImage[] = [];
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index];
    if (!image || image.classList?.contains(args.chipClass)) continue;
    found.push({
      src: image.src ?? "",
      width: image.naturalWidth ?? 0,
      height: image.naturalHeight ?? 0,
      loading: image.classList?.contains(args.loadingClass) === true,
    });
  }
  return found;
};

/** Diagnostics of the composer with Agent Mode on: which editors, Send buttons and chips are visible. */
export const describeComposer = (args: ComposerArgs): ComposerState => {
  const page = globalThis as unknown as PageGlobals;
  const editors = page.document.querySelectorAll(args.editorSelector);
  const state: ComposerState = { editors: [], firstVisibleEditor: -1, visibleSendButtons: 0, visibleChips: 0, agentActive: 0 };
  for (let index = 0; index < editors.length; index += 1) {
    const editor = editors[index];
    if (!editor) continue;
    const rect = editor.getBoundingClientRect();
    const visible = rect.width > 0 && rect.height > 0;
    const ancestors: string[] = [];
    let node = editor.parentElement;
    while (node && ancestors.length < 4) {
      const name = typeof node.className === "string" ? node.className : node.className.baseVal;
      ancestors.push(`${node.tagName.toLowerCase()}.${name.trim().split(/\s+/).slice(0, 3).join(".")}`);
      node = node.parentElement;
    }
    state.editors.push({ visible, ancestors });
    if (visible && state.firstVisibleEditor === -1) state.firstVisibleEditor = index;
  }
  const sends = page.document.querySelectorAll(args.sendSelector);
  for (let index = 0; index < sends.length; index += 1) {
    const rect = sends[index]?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) state.visibleSendButtons += 1;
  }
  const chips = page.document.querySelectorAll(args.chipSelector);
  for (let index = 0; index < chips.length; index += 1) {
    const rect = chips[index]?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) state.visibleChips += 1;
  }
  state.agentActive = page.document.querySelectorAll(args.agentActiveSelector).length;
  return state;
};

export interface BatchPasteArgs {
  selector: string;
  text: string;
  /** How many leading characters prove the paste landed (older tool: 30). */
  probeChars: number;
}

/**
 * Multi-line paste (older tool's `pasteTextNaturallyIntoFlowEditor`): ProseMirror turns lines into paragraphs, so the
 * whole text never appears in `textContent`; the driver's single-line check would then insert the text a second time.
 * Here only the first `probeChars` characters are checked before falling back to `execCommand`. This one changes the
 * editor (it pastes), like the driver's `pasteText`.
 */
export const pasteBatchText = (args: BatchPasteArgs): boolean => {
  const page = globalThis as unknown as PageGlobals & {
    document: { querySelector(selector: string): (PageElement & { focus(): void; textContent: string | null; dispatchEvent(event: unknown): boolean }) | null; execCommand(command: string, showUi: boolean, value: string): boolean };
    DataTransfer: new () => { setData(format: string, data: string): void };
    ClipboardEvent: new (type: string, init: object) => unknown;
    InputEvent: new (type: string, init: object) => unknown;
  };
  const editor = page.document.querySelector(args.selector);
  if (!editor) return false;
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

/** The editor's text (paragraphs run together; callers compare without whitespace), or null when absent. */
export const readEditorInnerText = (selector: string): string | null => {
  const page = globalThis as unknown as { document: { querySelector(selector: string): { textContent: string | null } | null } };
  const editor = page.document.querySelector(selector);
  return editor ? (editor.textContent ?? "") : null;
};

export const AGENT_PAGE_SCRIPTS = {
  countPatternInBody,
  listImageSources,
  scanResultImages,
  describeComposer,
  pasteBatchText,
  readEditorInnerText,
} as const;
