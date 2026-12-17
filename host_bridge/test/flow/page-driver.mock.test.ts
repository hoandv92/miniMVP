import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FlowDriverError, FlowDriverErrorCode } from "../../src/flow/driver/errors.js";
import {
  FlowPageDriver,
  type FrameSettings,
  SettingsOutcome,
  type ShotSubmission,
  stripMentionAt,
} from "../../src/flow/driver/page-driver.js";
import { type AssetCardArgs, type AssetCardState, PAGE_SCRIPTS, type PasteArgs } from "../../src/flow/driver/page-scripts.js";
import { FLOW_SELECTORS, FLOW_TEXT, flowSelector } from "../../src/flow/driver/selectors.js";
import {
  ACTION_PAUSE_MS,
  CARD_CLICK_CHIP_GRACE_MS,
  CHIP_COUNT_TIMEOUT_MS,
  type DriverFileChooser,
  type DriverLocator,
  type DriverPage,
  PASTE_SETTLE_MS,
  PROJECT_SETTLE_MS,
  UPLOAD_SETTLE_MS,
  type WaitState,
} from "../../src/flow/driver/ui.js";
import { hashedReferenceName } from "../../src/flow/images/ref-names.js";

/*
 * Recording fake of the Flow page (spec 15.2). It models just enough UI state (overlays, drawer, asset
 * library, prompt chips, editor text) to check the order of operations and the error paths. It knows Flow's
 * DOM only through the selectors table, so any selector the driver invents shows up as unknown.
 */

const S = FLOW_SELECTORS;
const HOME = "https://flow.google.com/";
const PROJECT_A = "https://flow.google.com/project/aaa";
const PROJECT_B = "https://flow.google.com/project/bbb";
const NEW_PROJECT = "https://flow.google.com/project/new1";
const MODEL = "Nano Banana 2.1";
const ASPECT = "3:4";
const SETTINGS: FrameSettings = { aspectRatio: ASPECT, imagesPerShot: 1, model: MODEL };

const REF_A = "/sku/A0001/01_analysis/ref_a.jpg";
const REF_B = "/sku/A0001/01_analysis/ref_b.png";
const REF_C = "/sku/A0001/01_analysis/ref_c.webp";
const BYTES: Record<string, Buffer> = {
  [REF_A]: Buffer.from("pixels-a"),
  [REF_B]: Buffer.from("pixels-b"),
  [REF_C]: Buffer.from("pixels-c"),
};
const NAME_A = hashedReferenceName(REF_A, BYTES[REF_A] as Buffer);
const NAME_B = hashedReferenceName(REF_B, BYTES[REF_B] as Buffer);
const NAME_C = hashedReferenceName(REF_C, BYTES[REF_C] as Buffer);

type Op =
  | "bringToFront"
  | "goto"
  | "waitForURL"
  | "click"
  | "fill"
  | "press"
  | "type"
  | "waitForEvent"
  | "setFiles"
  | "evaluate"
  | "isVisible"
  | "count"
  | "isEnabled"
  | "inputValue"
  | "waitFor"
  | "hook";

interface Entry {
  op: Op;
  target: string;
  detail?: string;
  /** Fake-clock time of the call (ms since the test started). */
  at: number;
}

const ACTION_OPS = new Set<Op>(["bringToFront", "goto", "click", "fill", "press", "type", "waitForEvent", "setFiles", "hook"]);
const ACTION_SCRIPTS = new Set(["moveCursorToEnd", "pasteText"]);
const LOCATOR_OPS = new Set<Op>(["click", "fill", "isVisible", "count", "isEnabled", "inputValue", "waitFor"]);
const SELECTOR_DETAIL = "selector=";
const TIMEOUT_ERROR = "Timeout 10000ms exceeded.";

function scriptName(script: unknown): string {
  const found = Object.entries(PAGE_SCRIPTS).find(([, fn]) => fn === script);
  if (!found) {
    throw new Error("unknown page script");
  }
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
    this.page.record("count", this.selector);
    if (this.selector === S.chipSpinner && this.page.spinnerPolls > 0) {
      this.page.spinnerPolls -= 1;
      return 1;
    }
    return this.page.present(this.selector) ? 1 : 0;
  }

  async isVisible(): Promise<boolean> {
    this.page.record("isVisible", this.selector);
    return this.page.present(this.selector);
  }

  async isEnabled(): Promise<boolean> {
    this.page.record("isEnabled", this.selector);
    return this.selector === S.sendButton ? this.page.sendEnabled : true;
  }

  async click(): Promise<void> {
    this.page.record("click", this.selector);
    if (!this.page.present(this.selector) || (this.selector === S.editor && !this.page.editorClickable)) {
      throw new Error(TIMEOUT_ERROR);
    }
    this.page.onClick(this.selector);
  }

  async fill(value: string): Promise<void> {
    this.page.record("fill", this.selector, value);
    this.page.searchText = value;
  }

  async inputValue(): Promise<string> {
    this.page.record("inputValue", this.selector);
    return this.page.searchText;
  }

  async waitFor(options: { state: WaitState; timeout: number }): Promise<void> {
    this.page.record("waitFor", this.selector, options.state);
    const present = this.page.present(this.selector);
    if ((options.state === "visible") !== present) {
      throw new Error(TIMEOUT_ERROR);
    }
  }
}

class FakeFlowPage implements DriverPage {
  log: Entry[] = [];
  currentUrl = HOME;
  failGoto = false;
  editorVisible = true;
  editorClickable = true;
  cookieVisible = false;
  /** Flow UI of 2026-12-04: the aspect ratio is a menu ("Aspect ratio: 3:4" + menuitemradio list), not a toggle. */
  aspectMenu = false;
  agentModeOn = false;
  agentToggleWorks = true;
  /** Flow home of 2026-12-17: `none` = older layout without tabs, `projects` / `quick` = the tab Flow shows. */
  homeTab: "none" | "projects" | "quick" = "none";
  /** False: clicking the Projects tab does nothing (the New project button never appears). */
  projectsTabWorks = true;
  drawerButtons = 0;
  drawerStuck = false;
  overlayLayers = 0;
  overlayStuck = false;
  libraryOpen = false;
  searchText = "";
  assets = new Set<string>();
  /** Flow pre-selects the first card when Ingredients opens (`asset-item-active`); the driver must not trust it. */
  activeAsset: string | null = null;
  /** Card clicks that added a chip, in click order. */
  addedOrder: string[] = [];
  chips = 0;
  /** `img` src of each chip, by position. */
  chipSources: string[] = [];
  /** B1: clicking a card adds this many chips (real Flow: 1) and closes the popover by itself. */
  chipsPerCardClick = 1;
  cardClosesPopover = true;
  addToPromptClicks = 0;
  /** Count reads that still miss the newest chip (rendered a little after the click). */
  chipRenderLagReads = 0;
  private lagLeft = 0;
  clearRemovesChips = true;
  editorText = "";
  selectAllDeletesChips = false;
  selectAll = false;
  sendVisible = true;
  sendEnabled = true;
  spaceEnablesSend = true;
  fileChooserOpens = true;
  uploadAddsAsset = true;
  /** Absolute paths handed to `setFiles`, in order. */
  uploads: string[] = [];
  bringToFrontFails = false;
  /** Fake clock, advanced by the driver's sleeps. */
  now = 0;
  /**
   * B2 (real Flow): right after setFiles the card shows the file name AND "Uploading"; the maseQ response comes
   * ~7 s later. These model that order: maseQ starts `maseqStartDelayMs` after setFiles and lasts `maseqDurationMs`;
   * the card drops "Uploading" `cardUploadingMs` after setFiles (default: 200 ms after maseQ returned).
   */
  maseqStartDelayMs = 0;
  maseqDurationMs = 7_000;
  cardUploadingMs: number | null = null;
  /** Every maseQ request, in start order (a test may add one already in flight before setFiles). */
  maseqs: { startAt: number; endAt: number }[] = [];
  /** When each uploaded card stops showing "Uploading". Cards not listed are ready. */
  cardReadyAt = new Map<string, number>();
  /** B2: after an upload the uploaded card is active and the detail panel shows "Add to prompt". */
  uploadOpensDetail = true;
  detailOpen = false;
  addToPromptAddsChip = true;
  /** A click on a ready card selects it (it becomes the active card). */
  cardClickSelects = true;
  spinnerPolls = 0;
  bannerShown = false;
  taintB = false;
  pendingUploadPolls = 0;
  flagAtSendClick: boolean[] = [];
  readFlag: () => boolean = () => false;
  unknownSelectors: string[] = [];
  private chooserResolve: ((chooser: DriverFileChooser) => void) | null = null;
  private readonly overlayControls: Set<string>;
  readonly keyboard = {
    press: async (key: string) => {
      this.record("press", key);
      this.onKey(key);
    },
    type: async (text: string) => {
      this.record("type", text);
      if (text.trim() === "" && this.spaceEnablesSend) {
        this.sendEnabled = true;
      }
    },
  };

  constructor() {
    this.overlayControls = new Set([
      flowSelector.settingsToggle(FLOW_TEXT.imageTab),
      flowSelector.settingsToggle(ASPECT),
      flowSelector.settingsToggle(flowSelector.imageCountLabel(1)),
      flowSelector.settingsToggle(flowSelector.imageCountLabel(2)),
      flowSelector.modelMenuItem(MODEL),
      flowSelector.aspectRatioMenuItem(ASPECT),
      S.modelFamilyButton,
    ]);
  }

  record(op: Op, target: string, detail?: string): void {
    this.log.push({ op, target, detail, at: this.now });
  }

  /** Fake-clock time of the first `op:target` in the log, or -1. */
  timeOf(op: Op, target: string): number {
    return this.log.find((e) => e.op === op && e.target === target)?.at ?? -1;
  }

  isUploading(name: string): boolean {
    return this.now < (this.cardReadyAt.get(name) ?? Number.NEGATIVE_INFINITY);
  }

  uploadMark(): number {
    return this.maseqs.filter((m) => m.startAt <= this.now).length;
  }

  uploadsCompletedSince(mark: number): number {
    return this.maseqs.filter((m, index) => index >= mark && m.startAt <= this.now && m.endAt <= this.now).length;
  }

  networkPendingUploads(): number {
    return this.maseqs.filter((m) => m.startAt <= this.now && this.now < m.endAt).length;
  }

  /** Placeholder chip identity token per file (never a real signed URL in tests). */
  static tokenOf(name: string): string {
    return `tok_${name.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  }

  private addChip(asset: string): void {
    this.addedOrder.push(asset);
    this.chipSources[this.chips] = `https://flow.google.com/asb/${FakeFlowPage.tokenOf(asset)}=s512-rw`;
    this.chips += 1;
  }

  /** Every selector the driver handed to the page, including those passed to page scripts. */
  selectorsUsed(): string[] {
    const fromLocators = this.log.filter((e) => LOCATOR_OPS.has(e.op)).map((e) => e.target);
    const fromScripts = this.log
      .filter((e) => e.op === "evaluate" && e.detail?.startsWith(SELECTOR_DETAIL))
      .map((e) => (e.detail as string).slice(SELECTOR_DETAIL.length));
    return [...new Set([...fromLocators, ...fromScripts])];
  }

  /** Mutating operations only, as `op:target`. */
  actions(): string[] {
    return this.log
      .filter((e) => ACTION_OPS.has(e.op) || (e.op === "evaluate" && ACTION_SCRIPTS.has(e.target)))
      .map((e) => `${e.op}:${e.target}`);
  }

  present(selector: string): boolean {
    switch (selector) {
      case S.editor:
        return this.editorVisible;
      case S.sendButton:
        return this.sendVisible;
      case S.agentModeActive:
      case S.agentChatClose:
        return this.agentModeOn;
      case S.agentModeChip:
      case S.settingsTrigger:
      case S.ingredientsButton:
        return true;
      case S.cookieButton:
        return this.cookieVisible;
      case S.drawerCloseButton:
        return this.drawerButtons > 0;
      case S.overlayPane:
        return this.overlayLayers > 0;
      case S.searchAssets:
      case S.uploadMediaButton:
        return this.libraryOpen;
      case S.addToPromptButton:
        return this.libraryOpen && this.detailOpen && this.activeAsset !== null && !this.isUploading(this.activeAsset);
      case S.clearPrompt:
        return this.chips > 0 || this.editorText !== "";
      case S.chipSpinner:
        return this.spinnerPolls > 0;
      case S.projectsTab:
        return this.currentUrl === HOME && this.homeTab !== "none";
      case S.projectsTabSelected:
        return this.currentUrl === HOME && this.homeTab === "projects";
      case S.newProjectButton:
        return this.currentUrl === HOME && this.homeTab !== "quick";
      case S.aspectRatioMenuTrigger:
        return this.aspectMenu && this.overlayLayers > 0;
    }
    if (this.overlayControls.has(selector)) {
      return this.overlayLayers > 0;
    }
    const asset = [...this.assets].find((name) => flowSelector.assetByName(name) === selector);
    if (asset !== undefined) {
      // B2: the card is visible (with its name) while it is still uploading.
      return this.libraryOpen;
    }
    if (!Object.values(S).includes(selector as never) && !this.isKnownAssetSelector(selector)) {
      this.unknownSelectors.push(selector);
    }
    return false;
  }

  private isKnownAssetSelector(selector: string): boolean {
    return [NAME_A, NAME_B, NAME_C].some((name) => flowSelector.assetByName(name) === selector);
  }

  onClick(selector: string): void {
    switch (selector) {
      case S.agentModeChip:
        if (this.agentToggleWorks) this.agentModeOn = !this.agentModeOn;
        return;
      case S.cookieButton:
        this.cookieVisible = false;
        return;
      case S.drawerCloseButton:
        if (!this.drawerStuck) this.drawerButtons -= 1;
        return;
      case S.settingsTrigger:
        this.overlayLayers = 2;
        return;
      case S.ingredientsButton:
        this.libraryOpen = true;
        this.overlayLayers = 1;
        this.activeAsset = [...this.assets][0] ?? null;
        return;
      case S.uploadMediaButton:
        if (this.fileChooserOpens && this.chooserResolve) {
          this.chooserResolve({
            setFiles: async (path: string) => {
              const name = basename(path);
              this.record("setFiles", name);
              this.uploads.push(path);
              const startAt = this.now + this.maseqStartDelayMs;
              const endAt = startAt + this.maseqDurationMs;
              this.maseqs.push({ startAt, endAt });
              if (this.uploadAddsAsset) {
                this.assets.add(name);
                this.cardReadyAt.set(name, this.cardUploadingMs === null ? endAt + 200 : this.now + this.cardUploadingMs);
                this.activeAsset = name;
                this.detailOpen = this.uploadOpensDetail;
              }
            },
          });
        }
        return;
      case S.clearPrompt:
        if (this.clearRemovesChips) {
          this.chips = 0;
          this.chipSources = [];
        }
        this.editorText = "";
        return;
      case S.addToPromptButton:
        this.addToPromptClicks += 1;
        if (this.addToPromptAddsChip && this.activeAsset !== null) {
          this.addChip(this.activeAsset);
          this.lagLeft = this.chipRenderLagReads;
        }
        return;
      case S.projectsTab:
        if (this.projectsTabWorks) this.homeTab = "projects";
        return;
      case S.newProjectButton:
        this.currentUrl = NEW_PROJECT;
        return;
      case S.sendButton:
        this.flagAtSendClick.push(this.readFlag());
        return;
    }
    const asset = [...this.assets].find((name) => flowSelector.assetByName(name) === selector);
    if (asset !== undefined && this.libraryOpen) {
      // B2: Flow ignores a click on a card that is still uploading.
      if (this.isUploading(asset)) return;
      if (this.cardClickSelects) this.activeAsset = asset;
      // B1: a click on a ready card adds the chip; the popover closes by itself.
      for (let added = 0; added < this.chipsPerCardClick; added += 1) {
        this.addChip(asset);
      }
      this.lagLeft = this.chipRenderLagReads;
      if (this.cardClosesPopover) {
        this.libraryOpen = false;
        this.overlayLayers = 0;
      }
    }
  }

  private onKey(key: string): void {
    if (key === "Escape" && !this.overlayStuck && this.overlayLayers > 0) {
      this.overlayLayers -= 1;
      if (this.overlayLayers === 0) this.libraryOpen = false;
    } else if (key === "Control+A") {
      this.selectAll = true;
    } else if (key === "Backspace" && this.selectAll) {
      this.editorText = "";
      if (this.selectAllDeletesChips) {
        this.chips = 0;
        this.chipSources = [];
      }
      this.selectAll = false;
    }
  }

  url(): string {
    return this.currentUrl;
  }

  async bringToFront(): Promise<void> {
    this.record("bringToFront", "page");
    if (this.bringToFrontFails) {
      throw new Error("Target page, context or browser has been closed");
    }
  }

  async goto(url: string): Promise<unknown> {
    this.record("goto", url);
    if (this.failGoto) {
      throw new Error("Timeout 45000ms exceeded.");
    }
    this.currentUrl = url;
    return null;
  }

  async waitForURL(predicate: (url: URL) => boolean): Promise<void> {
    this.record("waitForURL", this.currentUrl);
    if (!predicate(new URL(this.currentUrl))) {
      throw new Error("Timeout 45000ms exceeded.");
    }
  }

  locator(selector: string): DriverLocator {
    return new FakeLocator(this, selector);
  }

  waitForEvent(event: "filechooser"): Promise<DriverFileChooser> {
    this.record("waitForEvent", event);
    if (!this.fileChooserOpens) {
      return Promise.reject(new Error('Timeout 15000ms exceeded while waiting for event "filechooser"'));
    }
    return new Promise((resolve) => {
      this.chooserResolve = resolve;
    });
  }

  async evaluate<R, A>(script: (arg: A) => R, arg: A): Promise<R> {
    const name = scriptName(script);
    const selector = typeof arg === "string" ? arg : (arg as { selector?: string }).selector;
    this.record("evaluate", name, selector === undefined ? undefined : `${SELECTOR_DETAIL}${selector}`);
    let result: unknown;
    switch (name) {
      case "moveCursorToEnd":
        result = this.editorVisible;
        break;
      case "readEditorText":
        result = this.editorVisible ? this.editorText : null;
        break;
      case "pasteText": {
        const { text } = arg as unknown as PasteArgs;
        this.log.push({ op: "evaluate", target: "pastedText", detail: text, at: this.now });
        if (this.editorVisible) this.editorText += text;
        result = this.editorVisible;
        break;
      }
      case "countPromptChips":
        if (this.lagLeft > 0) {
          this.lagLeft -= 1;
          result = Math.max(0, this.chips - 1);
        } else {
          result = this.chips;
        }
        break;
      case "bodyTextContains":
        result = this.bannerShown && arg === FLOW_TEXT.unusualActivity;
        break;
      case "readAssetCard": {
        const { fileName, uploadingText } = arg as unknown as AssetCardArgs;
        const shown = this.libraryOpen && this.assets.has(fileName);
        result = {
          matches: shown ? 1 : 0,
          uploading: shown && this.isUploading(fileName) && uploadingText === FLOW_TEXT.uploading ? 1 : 0,
          active: shown && this.activeAsset === fileName,
        } satisfies AssetCardState;
        break;
      }
      case "readPromptChipImages":
        result = Array.from({ length: this.chips }, (_, index) => this.chipSources[index] ?? null);
        break;
    }
    return result as R;
  }
}

const UPLOAD_DIR = "C:/camflow-test/flow/uploads";

interface StagedFile {
  name: string;
  bytes: Uint8Array;
}

interface Harness {
  page: FakeFlowPage;
  driver: FlowPageDriver;
  sleeps: number[];
  staged: StagedFile[];
  /** Makes `getPage` hand out another tab from now on (Chrome restarted). */
  swapPage(next: FakeFlowPage): void;
}

function setup(
  configure: (page: FakeFlowPage) => void = () => undefined,
  random: () => number = () => 0.5,
  stageFails = false,
): Harness {
  const page = new FakeFlowPage();
  configure(page);
  let current = page;
  const sleeps: number[] = [];
  const staged: StagedFile[] = [];
  const driver: FlowPageDriver = new FlowPageDriver({
    stageFile: async (name, bytes) => {
      if (stageFails) throw new Error("EACCES: permission denied");
      staged.push({ name, bytes });
      return `${UPLOAD_DIR}/${name}`;
    },
    getPage: async () => current,
    readFile: async (path) => {
      const bytes = BYTES[path];
      if (!bytes) throw new Error(`ENOENT: ${path}`);
      return bytes;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
      page.now += ms;
    },
    random,
    isTainted: (url) => url === PROJECT_B && page.taintB,
    hooks: {
      onBeforeSend: () => page.record("hook", "onBeforeSend", String(driver.generationSubmitted)),
      pendingUploads: () => {
        if (page.pendingUploadPolls > 0) {
          page.pendingUploadPolls -= 1;
          return 1;
        }
        return page.networkPendingUploads();
      },
      uploadMark: () => page.uploadMark(),
      uploadsCompletedSince: (mark) => page.uploadsCompletedSince(mark),
    },
  });
  page.readFlag = () => driver.generationSubmitted;
  const swapPage = (next: FakeFlowPage) => {
    next.readFlag = () => driver.generationSubmitted;
    current = next;
  };
  return { page, driver, sleeps, staged, swapPage };
}

function shot(overrides: Partial<ShotSubmission> = {}): ShotSubmission {
  return {
    projectKey: "A0001",
    projectUrl: PROJECT_A,
    settings: SETTINGS,
    referencePaths: [REF_A, REF_B],
    promptText: "Studio shot of the product on a wooden table",
    ...overrides,
  };
}

async function expectDriverError(promise: Promise<unknown>, code: FlowDriverErrorCode): Promise<FlowDriverError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(FlowDriverError);
  const driverError = error as FlowDriverError;
  expect(driverError.code).toBe(code);
  expect(driverError.message_vi.length).toBeGreaterThan(10);
  expect(driverError.action_vi.length).toBeGreaterThan(10);
  expect(driverError.message_vi).not.toMatch(/^timeout/i);
  return driverError;
}

const click = (selector: string) => `click:${selector}`;
const ESC = "press:Escape";

describe("FlowPageDriver.submitShot — happy path order (spec 7)", () => {
  it("opens the Project, clears the way, applies settings, attaches chips, pastes, then sends", async () => {
    const { page, driver } = setup((p) => {
      p.cookieVisible = true;
      p.assets.add(NAME_A);
    });

    const result = await driver.submitShot(shot());

    expect(page.actions()).toEqual([
      "bringToFront:page",
      `goto:${PROJECT_A}`,
      click(S.cookieButton),
      click(S.settingsTrigger),
      click(flowSelector.settingsToggle(FLOW_TEXT.imageTab)),
      click(flowSelector.settingsToggle(ASPECT)),
      click(flowSelector.settingsToggle("x1")),
      click(S.modelFamilyButton),
      click(flowSelector.modelMenuItem(MODEL)),
      ESC,
      ESC,
      "evaluate:moveCursorToEnd",
      click(S.ingredientsButton),
      click(flowSelector.assetByName(NAME_A)),
      "evaluate:moveCursorToEnd",
      click(S.ingredientsButton),
      "waitForEvent:filechooser",
      click(S.uploadMediaButton),
      `setFiles:${NAME_B}`,
      click(flowSelector.assetByName(NAME_B)),
      click(S.editor),
      "evaluate:moveCursorToEnd",
      "evaluate:pasteText",
      "hook:onBeforeSend",
      click(S.sendButton),
    ]);
    expect(result).toEqual({
      projectUrl: PROJECT_A,
      settings: SettingsOutcome.Applied,
      chipsReused: false,
      chips: [
        { fileName: NAME_A, assetToken: FakeFlowPage.tokenOf(NAME_A) },
        { fileName: NAME_B, assetToken: FakeFlowPage.tokenOf(NAME_B) },
      ],
    });
    expect(page.addedOrder).toEqual([NAME_A, NAME_B]);
    expect(page.unknownSelectors).toEqual([]);
  });

  it("sets generationSubmitted BEFORE clicking Send (trap B9)", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A).add(NAME_B));
    expect(driver.generationSubmitted).toBe(false);

    await driver.submitShot(shot());

    const hook = page.log.find((e) => e.op === "hook");
    expect(hook?.detail).toBe("true");
    const hookIndex = page.log.findIndex((e) => e.op === "hook");
    const sendIndex = page.log.findIndex((e) => e.op === "click" && e.target === S.sendButton);
    expect(hookIndex).toBeGreaterThanOrEqual(0);
    expect(hookIndex).toBeLessThan(sendIndex);
    expect(page.flagAtSendClick).toEqual([true]);
  });

  it("resets generationSubmitted at the start of the next shot", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A).add(NAME_B));
    await driver.submitShot(shot());
    page.sendVisible = false;

    await expectDriverError(driver.submitShot(shot()), FlowDriverErrorCode.SendButtonMissing);
    expect(driver.generationSubmitted).toBe(false);
  });
});

describe("chips (spec 7.4)", () => {
  it("reuses chips when the same ordered set is still shown: no Clear, no upload, no file chooser", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A).add(NAME_B));
    await driver.submitShot(shot());
    page.log = [];

    const result = await driver.submitShot(shot({ promptText: "Second angle" }));

    const actions = page.actions();
    expect(result.chipsReused).toBe(true);
    expect(actions).not.toContain(click(S.clearPrompt));
    expect(actions).not.toContain(click(S.ingredientsButton));
    expect(actions).not.toContain("waitForEvent:filechooser");
    expect(actions.some((a) => a.startsWith("setFiles:"))).toBe(false);
    // The previous prompt text is cleared with the keyboard before pasting (spec 7.5).
    expect(actions).toContain("press:Control+A");
    expect(actions).toContain("press:Backspace");
  });

  it("forgets every chip memory on a new tab (Chrome restarted): re-attaches even if the chip count happens to match", async () => {
    const { page, driver, swapPage } = setup((p) => p.assets.add(NAME_A).add(NAME_B));
    await driver.submitShot(shot());
    const fresh = new FakeFlowPage();
    fresh.assets.add(NAME_A).add(NAME_B);
    fresh.chips = page.chips;
    swapPage(fresh);

    const result = await driver.submitShot(shot({ promptText: "After restart" }));

    expect(result.chipsReused).toBe(false);
    expect(fresh.addedOrder).toEqual([NAME_A, NAME_B]);
  });

  it("re-attaches when the set is the same but the visible chip count differs", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A).add(NAME_B));
    await driver.submitShot(shot());
    page.chips = 0;
    page.log = [];
    page.addedOrder = [];

    const result = await driver.submitShot(shot());

    expect(result.chipsReused).toBe(false);
    expect(page.addedOrder).toEqual([NAME_A, NAME_B]);
  });

  it("changed set: Clear prompt first, then re-attaches in the new order", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A).add(NAME_B));
    await driver.submitShot(shot());
    page.log = [];
    page.addedOrder = [];

    await driver.submitShot(shot({ referencePaths: [REF_B, REF_A] }));

    const actions = page.actions();
    const clearIndex = actions.indexOf(click(S.clearPrompt));
    expect(clearIndex).toBeGreaterThanOrEqual(0);
    expect(clearIndex).toBeLessThan(actions.indexOf(click(S.ingredientsButton)));
    expect(page.addedOrder).toEqual([NAME_B, NAME_A]);
  });

  it("asset already in the Project: one card click adds the chip, no file chooser, no upload, no extra Escape", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A));

    await driver.attachReferences("A0001", [REF_A]);

    const actions = page.actions();
    expect(actions).toEqual(["evaluate:moveCursorToEnd", click(S.ingredientsButton), click(flowSelector.assetByName(NAME_A))]);
    expect(page.uploads).toEqual([]);
    expect(page.chips).toBe(1);
  });

  it("attaches in the requested order, each card found by file name (not the pre-selected card)", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_C).add(NAME_B).add(NAME_A));

    await driver.submitShot(shot({ referencePaths: [REF_B, REF_A, REF_C] }));

    expect(page.activeAsset).toBe(NAME_C);
    expect(page.addedOrder).toEqual([NAME_B, NAME_A, NAME_C]);
    expect(page.chips).toBe(3);
    const cardClicks = page.actions().filter((a) => [NAME_A, NAME_B, NAME_C].some((n) => a === click(flowSelector.assetByName(n))));
    expect(cardClicks).toEqual([NAME_B, NAME_A, NAME_C].map((n) => click(flowSelector.assetByName(n))));
  });

  it("waits for a chip that renders a little after the card click", async () => {
    const { page, driver } = setup((p) => {
      p.assets.add(NAME_A);
      p.chipRenderLagReads = 3;
    });

    await driver.attachReferences("A0001", [REF_A]);

    expect(page.chips).toBe(1);
  });

  it("card click that adds no chip is CHIP_NOT_ADDED naming the file, nothing is sent and the popover is closed", async () => {
    const { page, driver } = setup((p) => {
      p.assets.add(NAME_A).add(NAME_B);
      p.chipsPerCardClick = 0;
      p.cardClosesPopover = false;
    });

    const error = await expectDriverError(driver.submitShot(shot()), FlowDriverErrorCode.ChipNotAdded);

    expect(error.message_vi).toContain(NAME_A);
    expect(page.flagAtSendClick).toEqual([]);
    // Never a silent continue: the second reference was not even tried.
    expect(page.actions()).not.toContain(click(flowSelector.assetByName(NAME_B)));
    // B2: the Ingredients popover must not stay open after a failed chip step (it re-sends UpteDb every 1-2 s).
    expect(page.libraryOpen).toBe(false);
    expect(page.overlayLayers).toBe(0);
    expect(page.addToPromptClicks).toBe(0);
  });

  it("direct card click adds the chip: the Add to prompt fallback is not used", async () => {
    const { page, driver } = setup();

    await driver.attachReferences("A0001", [REF_A]);

    expect(page.chips).toBe(1);
    expect(page.addToPromptClicks).toBe(0);
    expect(page.actions()).not.toContain(click(S.addToPromptButton));
  });

  it("right after an upload, a card click that adds nothing falls back to the detail panel's Add to prompt once", async () => {
    const { page, driver } = setup((p) => {
      p.chipsPerCardClick = 0;
      p.cardClosesPopover = false;
    });

    await driver.attachReferences("A0001", [REF_A]);

    const actions = page.actions();
    const cardIndex = actions.indexOf(click(flowSelector.assetByName(NAME_A)));
    const addIndex = actions.indexOf(click(S.addToPromptButton));
    expect(cardIndex).toBeGreaterThanOrEqual(0);
    expect(addIndex).toBeGreaterThan(cardIndex);
    expect(page.addToPromptClicks).toBe(1);
    expect(page.chips).toBe(1);
    expect(page.addedOrder).toEqual([NAME_A]);
    expect(page.libraryOpen).toBe(false);
  });

  it("falls back to Add to prompt after the short grace, not after the full chip timeout (real run B4: ~5 s lost per image)", async () => {
    const direct = setup();
    const directStart = direct.page.now;
    await direct.driver.attachReferences("A0001", [REF_A]);
    const directWait = direct.page.now - directStart;

    const fallback = setup((p) => {
      p.chipsPerCardClick = 0;
      p.cardClosesPopover = false;
    });
    const fallbackStart = fallback.page.now;
    await fallback.driver.attachReferences("A0001", [REF_A]);
    const extraWait = fallback.page.now - fallbackStart - directWait;

    expect(fallback.page.addToPromptClicks).toBe(1);
    // The fallback costs the grace period (plus a poll), far less than the 5 s chip timeout it used to wait.
    expect(extraWait).toBeGreaterThanOrEqual(CARD_CLICK_CHIP_GRACE_MS - 1);
    expect(extraWait).toBeLessThan(CHIP_COUNT_TIMEOUT_MS - 2_000);
  });

  it("neither the card click nor Add to prompt adds a chip: CHIP_NOT_ADDED, Add to prompt clicked only once, popover closed", async () => {
    const { page, driver } = setup((p) => {
      p.chipsPerCardClick = 0;
      p.cardClosesPopover = false;
      p.addToPromptAddsChip = false;
    });

    const error = await expectDriverError(driver.attachReferences("A0001", [REF_A]), FlowDriverErrorCode.ChipNotAdded);

    expect(error.message_vi).toContain(NAME_A);
    expect(page.addToPromptClicks).toBe(1);
    expect(page.libraryOpen).toBe(false);
    expect(page.overlayLayers).toBe(0);
  });

  it("Add to prompt is not clicked when the detail panel shows another card than the file (wrong image)", async () => {
    const { page, driver } = setup((p) => {
      p.assets.add(NAME_B).add(NAME_A);
      p.chipsPerCardClick = 0;
      p.cardClosesPopover = false;
      p.cardClickSelects = false;
      p.detailOpen = true;
    });

    await expectDriverError(driver.attachReferences("A0001", [REF_A]), FlowDriverErrorCode.ChipNotAdded);

    // Ingredients pre-selected NAME_B; the detail panel would add NAME_B, not the requested file.
    expect(page.activeAsset).toBe(NAME_B);
    expect(page.addToPromptClicks).toBe(0);
    expect(page.chips).toBe(0);
  });

  it("card click that adds two chips is not 'fixed' by Add to prompt", async () => {
    const { page, driver } = setup((p) => {
      p.chipsPerCardClick = 2;
      p.cardClosesPopover = false;
    });

    await expectDriverError(driver.attachReferences("A0001", [REF_A]), FlowDriverErrorCode.ChipNotAdded);
    expect(page.addToPromptClicks).toBe(0);
  });

  it("three uploads through the Add to prompt fallback keep the requested order, one fallback click per file", async () => {
    const { page, driver } = setup((p) => {
      p.chipsPerCardClick = 0;
      p.cardClosesPopover = false;
    });

    const result = await driver.attachReferences("A0001", [REF_B, REF_A, REF_C]);

    expect(page.addedOrder).toEqual([NAME_B, NAME_A, NAME_C]);
    expect(page.chips).toBe(3);
    expect(page.addToPromptClicks).toBe(3);
    expect(page.uploads.map((upload) => basename(upload))).toEqual([NAME_B, NAME_A, NAME_C]);
    expect(result.chips.map((chip) => chip.fileName)).toEqual([NAME_B, NAME_A, NAME_C]);
    expect(page.libraryOpen).toBe(false);
  });

  it("popover that closes without a chip is still CHIP_NOT_ADDED", async () => {
    const { page, driver } = setup((p) => {
      p.assets.add(NAME_A);
      p.chipsPerCardClick = 0;
    });

    await expectDriverError(driver.attachReferences("A0001", [REF_A]), FlowDriverErrorCode.ChipNotAdded);
    expect(page.libraryOpen).toBe(false);
  });

  it("card click that adds two chips is CHIP_NOT_ADDED (count must rise by exactly one)", async () => {
    const { driver } = setup((p) => {
      p.assets.add(NAME_A);
      p.chipsPerCardClick = 2;
    });

    await expectDriverError(driver.attachReferences("A0001", [REF_A]), FlowDriverErrorCode.ChipNotAdded);
  });

  it("leftover chip from an aborted run: Clear prompt first, then attach from zero", async () => {
    const { page, driver } = setup((p) => {
      p.assets.add(NAME_A).add(NAME_B);
      p.chips = 1;
    });

    const result = await driver.submitShot(shot());

    const actions = page.actions();
    expect(actions.indexOf(click(S.clearPrompt))).toBeGreaterThanOrEqual(0);
    expect(actions.indexOf(click(S.clearPrompt))).toBeLessThan(actions.indexOf(click(S.ingredientsButton)));
    expect(result.chipsReused).toBe(false);
    expect(page.chips).toBe(2);
    expect(page.flagAtSendClick).toEqual([true]);
  });

  it("leftover chip that Clear prompt does not remove is PROMPT_NOT_CLEARED before any attach", async () => {
    const { page, driver } = setup((p) => {
      p.assets.add(NAME_A).add(NAME_B);
      p.chips = 1;
      p.clearRemovesChips = false;
    });

    await expectDriverError(driver.submitShot(shot()), FlowDriverErrorCode.PromptNotCleared);
    expect(page.actions()).not.toContain(click(S.ingredientsButton));
    expect(page.flagAtSendClick).toEqual([]);
  });

  it("empty prompt box: Clear prompt is absent and not needed", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A));

    await driver.attachReferences("A0001", [REF_A]);

    expect(page.actions()).not.toContain(click(S.clearPrompt));
    expect(page.chips).toBe(1);
  });

  it("uploads a missing asset under its content-hashed name, waiting for the chooser before clicking", async () => {
    const { page, driver } = setup();

    await driver.attachReferences("A0001", [REF_B]);

    const actions = page.actions();
    expect(actions.indexOf("waitForEvent:filechooser")).toBeLessThan(actions.indexOf(click(S.uploadMediaButton)));
    expect(page.uploads).toEqual([`${UPLOAD_DIR}/${NAME_B}`]);
    // The card state was read (one page script per poll) until the upload was done, then the card was clicked.
    expect(page.log.filter((e) => e.op === "evaluate" && e.target === "readAssetCard").length).toBeGreaterThanOrEqual(3);
    expect(page.chips).toBe(1);
  });

  it("uploads by a real file path: the reference is staged once under its hashed name before the chooser opens", async () => {
    const { page, driver, staged } = setup();

    await driver.attachReferences("A0001", [REF_B]);

    expect(staged.map((file) => file.name)).toEqual([NAME_B]);
    expect(Buffer.from(staged[0]?.bytes ?? []).equals(BYTES[REF_B] as Buffer)).toBe(true);
    expect(page.uploads).toHaveLength(1);
    expect(typeof page.uploads[0]).toBe("string");
    expect(page.uploads[0]?.endsWith(`/${NAME_B}`)).toBe(true);
    const actions = page.actions();
    expect(actions.indexOf("waitForEvent:filechooser")).toBeGreaterThanOrEqual(0);
  });

  it("stages only files that must be uploaded: an asset already in the library is not staged", async () => {
    const { page, driver, staged } = setup((p) => p.assets.add(NAME_A));

    await driver.attachReferences("A0001", [REF_A, REF_B, REF_C]);

    expect(staged.map((file) => file.name)).toEqual([NAME_B, NAME_C]);
    expect(page.uploads).toEqual([`${UPLOAD_DIR}/${NAME_B}`, `${UPLOAD_DIR}/${NAME_C}`]);
  });

  it("a staging failure is REFERENCE_STAGING_FAILED before the file chooser is opened, and the popover is closed", async () => {
    const { page, driver } = setup(() => undefined, () => 0.5, true);

    const error = await expectDriverError(driver.attachReferences("A0001", [REF_B]), FlowDriverErrorCode.ReferenceStagingFailed);

    expect(error.message_vi).toContain(NAME_B);
    expect(page.actions()).not.toContain("waitForEvent:filechooser");
    expect(page.uploads).toEqual([]);
    expect(page.overlayLayers).toBe(0);
  });

  it("clears leftover text in Search assets before looking for the file", async () => {
    const { page, driver } = setup((p) => {
      p.assets.add(NAME_A);
      p.searchText = "old query";
    });

    await driver.attachReferences("A0001", [REF_A]);

    expect(page.actions()).toContain(`fill:${S.searchAssets}`);
    expect(page.searchText).toBe("");
  });

  it("a failed attach leaves no chip memory, so the same set is attached again next time", async () => {
    const { page, driver } = setup((p) => {
      p.assets.add(NAME_A);
      p.fileChooserOpens = false;
    });
    await expectDriverError(driver.submitShot(shot()), FlowDriverErrorCode.FileChooserTimeout);
    page.fileChooserOpens = true;
    page.log = [];

    const result = await driver.submitShot(shot());

    expect(result.chipsReused).toBe(false);
    expect(page.actions()).toContain(click(S.clearPrompt));
  });

  it("stops before Send when chips vanished while the prompt was cleared, and forgets the chip memory", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A).add(NAME_B));
    await driver.submitShot(shot());
    page.selectAllDeletesChips = true;

    await expectDriverError(driver.submitShot(shot()), FlowDriverErrorCode.ChipsMissingBeforeSend);
    expect(page.flagAtSendClick).toEqual([true]);

    page.selectAllDeletesChips = false;
    const retry = await driver.submitShot(shot());
    expect(retry.chipsReused).toBe(false);
  });

  it("returns each chip's file name with the asset token read from the chip image (identity, not enforced)", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A));

    const result = await driver.attachReferences("A0001", [REF_A, REF_B]);

    expect(result).toEqual({
      reused: false,
      chips: [
        { fileName: NAME_A, assetToken: FakeFlowPage.tokenOf(NAME_A) },
        { fileName: NAME_B, assetToken: FakeFlowPage.tokenOf(NAME_B) },
      ],
    });
    expect(page.log.filter((e) => e.op === "evaluate" && e.target === "readPromptChipImages")).toHaveLength(1);
  });

  it("reused chips report their tokens too; a chip without a readable image gives a null token", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A).add(NAME_B));
    await driver.submitShot(shot());
    page.chipSources[1] = "https://flow.google.com/static/placeholder.png";

    const result = await driver.submitShot(shot({ promptText: "Second angle" }));

    expect(result.chipsReused).toBe(true);
    expect(result.chips).toEqual([
      { fileName: NAME_A, assetToken: FakeFlowPage.tokenOf(NAME_A) },
      { fileName: NAME_B, assetToken: null },
    ]);
  });

  it("unreadable reference fails before touching the UI", async () => {
    const { page, driver } = setup();

    await expectDriverError(driver.attachReferences("A0001", ["/sku/A0001/missing.jpg"]), FlowDriverErrorCode.ReferenceUnreadable);
    expect(page.actions()).toEqual([]);
  });
});

describe("settings (spec 7.3, trap B10)", () => {
  it("skips Settings while Agent Mode stays on", async () => {
    const { page, driver } = setup((p) => {
      p.agentModeOn = true;
      p.agentToggleWorks = false;
    });

    await driver.clearWay();
    const outcome = await driver.applySettings(SETTINGS);

    expect(outcome).toBe(SettingsOutcome.SkippedAgentMode);
    expect(page.actions()).not.toContain(click(S.settingsTrigger));
    // clearWay did try to leave Agent Mode: close its chat, then untoggle the chip (spec 7.2).
    expect(page.actions().slice(0, 2)).toEqual([click(S.agentChatClose), click(S.agentModeChip)]);
  });

  it("turns Agent Mode off in clearWay, after which Settings are applied", async () => {
    const { page, driver } = setup((p) => {
      p.agentModeOn = true;
    });

    await driver.clearWay();
    const outcome = await driver.applySettings(SETTINGS);

    expect(page.agentModeOn).toBe(false);
    expect(outcome).toBe(SettingsOutcome.Applied);
  });

  it("picks the aspect ratio from the Aspect ratio menu when Flow shows one (UI of 2026-12-04)", async () => {
    const { page, driver } = setup((p) => {
      p.aspectMenu = true;
    });

    expect(await driver.applySettings(SETTINGS)).toBe(SettingsOutcome.Applied);

    const actions = page.actions();
    expect(actions).toContain(click(S.aspectRatioMenuTrigger));
    expect(actions.indexOf(click(flowSelector.aspectRatioMenuItem(ASPECT)))).toBe(actions.indexOf(click(S.aspectRatioMenuTrigger)) + 1);
    expect(actions).not.toContain(click(flowSelector.settingsToggle(ASPECT)));
    expect(actions).toContain(click(flowSelector.settingsToggle("x1")));
  });

  it("does not reopen Settings for the same configuration in the same Project", async () => {
    const { page, driver } = setup();
    await driver.openProject(PROJECT_A);
    expect(await driver.applySettings(SETTINGS)).toBe(SettingsOutcome.Applied);
    page.log = [];

    expect(await driver.applySettings(SETTINGS)).toBe(SettingsOutcome.Unchanged);
    expect(await driver.applySettings({ ...SETTINGS, imagesPerShot: 2 })).toBe(SettingsOutcome.Applied);
    expect(page.actions()).toContain(click(flowSelector.settingsToggle("x2")));
  });

  it("leaves the model alone when none is given", async () => {
    const { page, driver } = setup();

    await driver.applySettings({ aspectRatio: ASPECT, imagesPerShot: 1 });

    expect(page.actions()).not.toContain(click(S.modelFamilyButton));
  });
});

describe("clearWay (spec 7.2, 10.5)", () => {
  it("clicks Close/Back/Done at most twice and presses Escape at most twice, even if nothing closes", async () => {
    const { page, driver } = setup((p) => {
      p.drawerButtons = 5;
      p.drawerStuck = true;
      p.overlayLayers = 3;
      p.overlayStuck = true;
    });

    await driver.clearWay();

    const actions = page.actions();
    expect(actions.filter((a) => a === click(S.drawerCloseButton))).toHaveLength(2);
    expect(actions.filter((a) => a === ESC)).toHaveLength(2);
  });

  it("stops early once the drawer and overlays are gone", async () => {
    const { page, driver } = setup((p) => {
      p.drawerButtons = 1;
      p.overlayLayers = 1;
    });

    await driver.clearWay();

    expect(page.actions()).toEqual([click(S.drawerCloseButton), ESC]);
  });
});

describe("openProject (spec 7.1)", () => {
  it("does not reload a Project that is already open; waits a jittered ~2.5 s instead", async () => {
    const { page, driver, sleeps } = setup((p) => {
      p.currentUrl = `${PROJECT_A}?tab=images`;
    }, () => 0);

    expect(await driver.openProject(PROJECT_A)).toBe(PROJECT_A);

    expect(page.actions()).toEqual([]);
    expect(sleeps).toContain(PROJECT_SETTLE_MS * 0.75);
  });

  it("creates a new Project when no URL is known", async () => {
    const { page, driver } = setup();

    expect(await driver.openProject(null)).toBe(NEW_PROJECT);
    expect(page.actions()).toEqual([`goto:${HOME}`, click(S.newProjectButton)]);
  });

  it("switches Flow's home to the Projects tab before New project when Flow opened Quick Flows (2026-12-17)", async () => {
    const { page, driver } = setup((p) => {
      p.homeTab = "quick";
    });

    expect(await driver.openProject(null)).toBe(NEW_PROJECT);
    expect(page.actions()).toEqual([`goto:${HOME}`, click(S.projectsTab), click(S.newProjectButton)]);
  });

  it("does not touch the tabs when the Projects tab is already selected", async () => {
    const { page, driver } = setup((p) => {
      p.homeTab = "projects";
    });

    expect(await driver.openProject(null)).toBe(NEW_PROJECT);
    expect(page.actions()).toEqual([`goto:${HOME}`, click(S.newProjectButton)]);
  });

  it("says what the Flow home looked like when New project cannot be clicked", async () => {
    const { driver } = setup((p) => {
      p.homeTab = "quick";
      p.projectsTabWorks = false;
    });

    const error = await driver.openProject(null).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(FlowDriverError);
    expect((error as FlowDriverError).code).toBe(FlowDriverErrorCode.UiControlMissing);
    expect((error as FlowDriverError).message_vi).toContain("tab Projects đang chọn: không");
    expect((error as FlowDriverError).message_vi).toContain(HOME);
  });

  it("never reopens a tainted Project; makes a new one instead (spec 10.3)", async () => {
    const { page, driver } = setup((p) => {
      p.taintB = true;
      p.currentUrl = PROJECT_B;
    });

    expect(await driver.openProject(PROJECT_B)).toBe(NEW_PROJECT);
    expect(page.actions()).not.toContain(`goto:${PROJECT_B}`);
  });

  it("navigation failure is a Vietnamese PROJECT_NAVIGATION_TIMEOUT, nothing sent", async () => {
    const { page, driver } = setup((p) => {
      p.failGoto = true;
    });

    await expectDriverError(driver.submitShot(shot()), FlowDriverErrorCode.ProjectNavigationTimeout);
    expect(page.flagAtSendClick).toEqual([]);
  });

  it("missing editor is EDITOR_NOT_FOUND", async () => {
    const { driver } = setup((p) => {
      p.editorVisible = false;
    });

    await expectDriverError(driver.openProject(PROJECT_A), FlowDriverErrorCode.EditorNotFound);
  });
});

describe("upload completion (B2: the card shows its name before the upload is done)", () => {
  it("card with name + Uploading appears at once and maseQ returns ~7 s later: the card is clicked only after both", async () => {
    const { page, driver } = setup();

    await driver.attachReferences("A0001", [REF_A]);

    const setAt = page.timeOf("setFiles", NAME_A);
    const clickedAt = page.timeOf("click", flowSelector.assetByName(NAME_A));
    const readyAt = page.cardReadyAt.get(NAME_A) as number;
    expect(setAt).toBeGreaterThanOrEqual(0);
    expect(readyAt - setAt).toBeGreaterThanOrEqual(7_000);
    // Waited for the maseQ response and the card, then rested ~1 s (appendix B) before the click.
    expect(clickedAt).toBeGreaterThanOrEqual(readyAt + UPLOAD_SETTLE_MS * 0.75);
    expect(page.chips).toBe(1);
    expect(page.addedOrder).toEqual([NAME_A]);
  });

  it("card name visible but no maseQ seen yet: does not click even when the card already dropped Uploading", async () => {
    const { page, driver } = setup((p) => {
      // An older upload still in flight before setFiles must not count for this file.
      p.maseqs.push({ startAt: -500, endAt: 1_000 });
      p.cardUploadingMs = 300;
      p.maseqStartDelayMs = 2_000;
      p.maseqDurationMs = 3_000;
    });

    await driver.attachReferences("A0001", [REF_A]);

    const setAt = page.timeOf("setFiles", NAME_A);
    const clickedAt = page.timeOf("click", flowSelector.assetByName(NAME_A));
    expect(clickedAt - setAt).toBeGreaterThanOrEqual(5_000);
    expect(page.chips).toBe(1);
  });

  it("maseQ returned but the card still shows Uploading: waits for the card", async () => {
    const { page, driver } = setup((p) => {
      p.maseqDurationMs = 2_000;
      p.cardUploadingMs = 9_000;
    });

    await driver.attachReferences("A0001", [REF_A]);

    const setAt = page.timeOf("setFiles", NAME_A);
    const clickedAt = page.timeOf("click", flowSelector.assetByName(NAME_A));
    expect(clickedAt - setAt).toBeGreaterThanOrEqual(9_000);
    expect(page.chips).toBe(1);
  });

  it("an asset found in the library that is still uploading (earlier aborted run) is clicked only when ready", async () => {
    const { page, driver } = setup((p) => {
      p.assets.add(NAME_A);
      p.cardReadyAt.set(NAME_A, 4_000);
    });

    await driver.attachReferences("A0001", [REF_A]);

    expect(page.uploads).toEqual([]);
    expect(page.timeOf("click", flowSelector.assetByName(NAME_A))).toBeGreaterThanOrEqual(4_000);
    expect(page.chips).toBe(1);
  });
});

describe("uploads (spec 7.4, appendix B)", () => {
  it("file chooser that never opens is FILE_CHOOSER_TIMEOUT", async () => {
    const { driver } = setup((p) => {
      p.fileChooserOpens = false;
    });

    await expectDriverError(driver.attachReferences("A0001", [REF_A]), FlowDriverErrorCode.FileChooserTimeout);
  });

  it("an upload that never completes is UPLOAD_TIMEOUT, the card is never clicked and the popover is closed", async () => {
    const { page, driver } = setup((p) => {
      p.maseqDurationMs = 10 * 60_000;
    });

    const error = await expectDriverError(driver.attachReferences("A0001", [REF_A]), FlowDriverErrorCode.UploadTimeout);

    expect(error.message_vi).toContain(NAME_A);
    expect(page.actions()).not.toContain(click(flowSelector.assetByName(NAME_A)));
    expect(page.libraryOpen).toBe(false);
    expect(page.overlayLayers).toBe(0);
  });

  it("upload finished but the file is not in the library is ASSET_NOT_FOUND_AFTER_UPLOAD", async () => {
    const { driver } = setup((p) => {
      p.uploadAddsAsset = false;
    });

    await expectDriverError(driver.attachReferences("A0001", [REF_A]), FlowDriverErrorCode.AssetNotFoundAfterUpload);
  });

  it("waitUploadsDone waits for pending uploads and chip spinners, then rests ~1 s", async () => {
    const { page, driver, sleeps } = setup((p) => {
      p.spinnerPolls = 3;
      p.pendingUploadPolls = 2;
    });

    await driver.waitUploadsDone();

    expect(page.spinnerPolls).toBe(0);
    expect(page.pendingUploadPolls).toBe(0);
    expect(sleeps.at(-1)).toBe(UPLOAD_SETTLE_MS);
  });

  it("uploads still pending after the budget is UPLOAD_TIMEOUT", async () => {
    const { driver } = setup((p) => {
      p.pendingUploadPolls = Number.MAX_SAFE_INTEGER;
    });

    await expectDriverError(driver.waitUploadsDone(), FlowDriverErrorCode.UploadTimeout);
  });
});

describe("prompt and Send (spec 7.5, 7.6)", () => {
  it("strips @ right before letters, digits or underscore and nothing else", () => {
    expect(stripMentionAt("Use @ref_1 with @Model2 and @_x, mail a@b, lone @ and @@Đạt")).toBe(
      "Use ref_1 with Model2 and _x, mail ab, lone @ and Đạt",
    );
  });

  it("pastes one leading space plus the stripped prompt through the clipboard script", async () => {
    const { page, driver } = setup();

    await driver.pastePrompt("Hold @ref_1 near the window");

    const pasted = page.log.find((e) => e.target === "pastedText");
    expect(pasted?.detail).toBe(" Hold ref_1 near the window");
    expect(page.actions()).not.toContain("press:Control+A");
  });

  it("clicks the editor for real, clears old text, pastes, then settles ~850 ms (old tool parity)", async () => {
    const { page, driver, sleeps } = setup((p) => {
      p.editorText = "old prompt";
    });

    await driver.pastePrompt("New prompt");

    expect(page.actions()).toEqual([
      click(S.editor),
      "evaluate:moveCursorToEnd",
      "press:Control+A",
      "press:Backspace",
      "evaluate:moveCursorToEnd",
      "evaluate:pasteText",
    ]);
    expect(page.editorText).toBe(" New prompt");
    expect(sleeps.at(-1)).toBe(PASTE_SETTLE_MS);
    expect(PASTE_SETTLE_MS).toBe(850);
  });

  it("clicks the editor before pasting even when it is empty, and jitters the settle after the paste", async () => {
    const { page, driver, sleeps } = setup(() => undefined, () => 1);

    await driver.pastePrompt("Prompt");

    expect(page.actions()).toEqual([click(S.editor), "evaluate:moveCursorToEnd", "evaluate:pasteText"]);
    const pasteAt = page.log.findIndex((e) => e.target === "pasteText");
    expect(pasteAt).toBeGreaterThan(page.log.findIndex((e) => e.op === "click" && e.target === S.editor));
    expect(sleeps.at(-1)).toBe(PASTE_SETTLE_MS * 1.25);
  });

  it("an editor that cannot be clicked is UI_CONTROL_MISSING and nothing is pasted", async () => {
    // Text is readable but the element cannot be clicked (e.g. covered by something).
    const { page, driver } = setup((p) => {
      p.editorClickable = false;
    });

    await expectDriverError(driver.pastePrompt("Prompt"), FlowDriverErrorCode.UiControlMissing);
    expect(page.log.some((e) => e.target === "pastedText")).toBe(false);
  });

  it("types one real space when Send is still disabled after pasting", async () => {
    const { page, driver } = setup((p) => {
      p.sendEnabled = false;
    });

    await driver.send();

    expect(page.actions()).toEqual(["evaluate:moveCursorToEnd", "type: ", "hook:onBeforeSend", click(S.sendButton)]);
  });

  it("Send that stays disabled is SEND_BUTTON_DISABLED and is not clicked", async () => {
    const { page, driver } = setup((p) => {
      p.sendEnabled = false;
      p.spaceEnablesSend = false;
    });

    await expectDriverError(driver.send(), FlowDriverErrorCode.SendButtonDisabled);
    expect(page.flagAtSendClick).toEqual([]);
    expect(driver.generationSubmitted).toBe(false);
  });

  it("missing Send button is SEND_BUTTON_MISSING", async () => {
    const { driver } = setup((p) => {
      p.sendVisible = false;
    });

    await expectDriverError(driver.send(), FlowDriverErrorCode.SendButtonMissing);
  });
});

describe("UI mutex", () => {
  it("brings the Flow tab to the front as the very first page action of every shot", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A).add(NAME_B));

    await driver.submitShot(shot());
    const firstShotEnd = page.log.length;
    await driver.submitShot(shot());

    expect(page.log[0]?.op).toBe("bringToFront");
    expect(page.log[firstShotEnd]?.op).toBe("bringToFront");
    expect(page.log.filter((e) => e.op === "bringToFront")).toHaveLength(2);
  });

  it("a failing bringToFront does not stop the shot (best effort, like the old tool)", async () => {
    const { page, driver } = setup((p) => {
      p.assets.add(NAME_A).add(NAME_B);
      p.bringToFrontFails = true;
    });

    await driver.submitShot(shot());

    expect(page.actions().at(-1)).toBe(click(S.sendButton));
  });

  it("runs two concurrent submitShot calls strictly one after the other", async () => {
    const { page, driver } = setup((p) => p.assets.add(NAME_A).add(NAME_B));

    await Promise.all([driver.submitShot(shot()), driver.submitShot(shot({ projectKey: "A0002", projectUrl: PROJECT_B }))]);

    const actions = page.actions();
    const sends = actions.map((a, i) => (a === click(S.sendButton) ? i : -1)).filter((i) => i >= 0);
    expect(sends).toHaveLength(2);
    expect(actions.indexOf(`goto:${PROJECT_A}`)).toBeLessThan(sends[0] as number);
    expect(actions.indexOf(`goto:${PROJECT_B}`)).toBeGreaterThan(sends[0] as number);
  });

  it("a failed shot releases the lock for the next one", async () => {
    const { driver } = setup((p) => p.assets.add(NAME_A).add(NAME_B));

    const first = driver.submitShot(shot({ referencePaths: ["/sku/A0001/missing.jpg"] }));
    const second = driver.submitShot(shot({ projectUrl: PROJECT_B }));

    await expectDriverError(first, FlowDriverErrorCode.ReferenceUnreadable);
    await expect(second).resolves.toMatchObject({ projectUrl: PROJECT_B });
  });
});

describe("timing", () => {
  it("jitters the pause between actions around the base (spec 10.1)", async () => {
    const { driver, sleeps } = setup(() => undefined, () => 1);

    await driver.clearWay();
    await driver.applySettings(SETTINGS);

    expect(sleeps.length).toBeGreaterThan(0);
    expect(sleeps).toContain(ACTION_PAUSE_MS * 1.25);
    expect(sleeps.every((ms) => ms >= 50)).toBe(true);
  });
});

describe("unusual-activity banner", () => {
  it("detects the DOM banner text", async () => {
    const { page, driver } = setup();
    expect(await driver.detectUnusualActivityBanner()).toBe(false);
    page.bannerShown = true;
    expect(await driver.detectUnusualActivityBanner()).toBe(true);
  });
});

describe("selectors live only in selectors.ts (trap B8)", () => {
  it("every selector the driver used is a table entry or a builder output", async () => {
    const { page, driver } = setup((p) => {
      p.cookieVisible = true;
      p.agentModeOn = true;
      p.drawerButtons = 1;
      p.assets.add(NAME_A);
      p.searchText = "x";
      p.spinnerPolls = 1;
    });
    await driver.submitShot(shot());
    await driver.openProject(null);
    await driver.detectUnusualActivityBanner();

    const allowed = new Set<string>([
      ...Object.values(FLOW_SELECTORS),
      // Page scripts also receive table text (the unusual-activity banner), recorded like a selector argument.
      ...Object.values(FLOW_TEXT),
      flowSelector.settingsToggle(FLOW_TEXT.imageTab),
      flowSelector.settingsToggle(ASPECT),
      flowSelector.settingsToggle("x1"),
      flowSelector.modelMenuItem(MODEL),
      flowSelector.assetByName(NAME_A),
      flowSelector.assetByName(NAME_B),
    ]);
    const used = page.selectorsUsed();
    expect(used.length).toBeGreaterThan(15);
    expect(used.filter((selector) => !allowed.has(selector))).toEqual([]);
    expect(page.unknownSelectors).toEqual([]);
  });

  it("no source file under src/flow except selectors.ts contains a CSS-like selector literal", () => {
    const flowDir = join(dirname(fileURLToPath(import.meta.url)), "../../src/flow");
    const selectorsFile = join(flowDir, "driver", "selectors.ts");
    const files = readdirSync(flowDir, { recursive: true })
      .map((entry) => join(flowDir, String(entry)))
      .filter((path) => path.endsWith(".ts") && path !== selectorsFile);
    const cssLike = [/\[aria-[a-z]+=/, /:has-text\(/, /\b(button|div|img|input|span)[.#[]/, /\.cdk-/, /#glue-/, /\[role=/, /\[placeholder=/, /\[contenteditable/, /mat-progress-spinner/, /ProseMirror/, /^text=/];

    const offenders: string[] = [];
    for (const path of files) {
      const code = readFileSync(path, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      for (const match of code.matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
        const literal = match[2] ?? "";
        if (cssLike.some((pattern) => pattern.test(literal))) {
          offenders.push(`${relative(flowDir, path)}: ${literal}`);
        }
      }
    }
    expect(files.length).toBeGreaterThan(10);
    expect(offenders).toEqual([]);
  });

  it("page scripts are self-contained single arrow functions (no inner functions for tsx keepNames)", () => {
    for (const [name, script] of Object.entries(PAGE_SCRIPTS)) {
      const source = script.toString();
      expect(source.match(/=>/g)?.length, name).toBe(1);
      expect(source, name).not.toMatch(/\bfunction\b|__name/);
    }
  });
});

describe("Project recorded before chips and Send (B1 Project leak)", () => {
  it("reports a newly created Project before the chip step, even when the chip step then fails", async () => {
    const opened: string[] = [];
    const { page, driver } = setup((p) => {
      p.assets.add(NAME_A).add(NAME_B);
      p.chipsPerCardClick = 0;
    });
    const onProjectOpened = async (url: string) => {
      opened.push(url);
      page.record("hook", "onProjectOpened", url);
    };

    await expectDriverError(driver.submitShot(shot({ projectUrl: null, onProjectOpened })), FlowDriverErrorCode.ChipNotAdded);

    expect(opened).toEqual([NEW_PROJECT]);
    const actions = page.actions();
    expect(actions.indexOf(click(S.newProjectButton))).toBeLessThan(actions.indexOf("hook:onProjectOpened"));
    expect(actions.indexOf("hook:onProjectOpened")).toBeLessThan(actions.indexOf(click(S.ingredientsButton)));
    expect(page.flagAtSendClick).toEqual([]);
  });

  it("the next shot with the recorded URL reopens it and never clicks New project", async () => {
    const opened: string[] = [];
    const { page, driver } = setup((p) => p.assets.add(NAME_A).add(NAME_B));
    const onProjectOpened = (url: string) => {
      opened.push(url);
    };

    const result = await driver.submitShot(shot({ projectUrl: PROJECT_A, onProjectOpened }));

    expect(opened).toEqual([PROJECT_A]);
    expect(result.projectUrl).toBe(PROJECT_A);
    expect(page.actions()).not.toContain(click(S.newProjectButton));
  });
});
