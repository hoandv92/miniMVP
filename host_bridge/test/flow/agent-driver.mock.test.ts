import { describe, expect, it } from "vitest";
import { AgentPromptError, AgentPromptErrorCode, buildAgentBatchPrompt, PromptStyle } from "../../src/flow/agent/prompt.js";
import {
  AGENT_CONFIRM_WINDOW_MS,
  AGENT_IMAGES_PER_SHOT,
  classifyPastedBatch,
  MAX_BATCH_PASTE_ATTEMPTS,
  MAX_SEE_ALL_CLICKS_PER_BATCH,
  PASTE_PROBE_CHARS,
  PastedBatchState,
} from "../../src/flow/driver/agent.js";
import { FlowDriverError, FlowDriverErrorCode } from "../../src/flow/driver/errors.js";
import { type BatchSubmission, FlowPageDriver, SettingsOutcome } from "../../src/flow/driver/page-driver.js";
import { type AssetCardState, type BatchPasteArgs, type ComposerState, PAGE_SCRIPTS } from "../../src/flow/driver/page-scripts.js";
import { FLOW_SELECTORS, FLOW_TEXT, flowSelector } from "../../src/flow/driver/selectors.js";
import { type DriverFileChooser, type DriverLocator, type DriverPage, UiActions, type WaitState } from "../../src/flow/driver/ui.js";
import { hashedReferenceName } from "../../src/flow/images/ref-names.js";

/*
 * Recording fake of Flow for the Agent Mode path (FLW-3 amended, Flow spec 8). Models what the Agent trial met on the
 * real Flow (docs/runbook/flow-trial.md): the Agent chat panel follows into the Project and its Close button vanishes
 * while being clicked; Settings opened while Agent Mode is on covers the editor (trap B10); a multi-line paste can land
 * twice or not at all; a confirm button may appear after Send; "See all" stays visible and was clicked 31–73 times.
 * The fake knows Flow's DOM only through selectors.ts, so a selector the driver invents shows up as unknown.
 */

const S = FLOW_SELECTORS;
const HOME = "https://flow.google.com/";
const PROJECT_A = "https://flow.google.com/project/aaa";
const NEW_PROJECT = "https://flow.google.com/project/new1";
const MODEL = "Nano Banana 2.1";
const ASPECT = "9:16";
const REF_A = "/sku/H0358/01_analysis/ref_a.jpg";
const REF_B = "/sku/H0358/01_analysis/ref_b.jpg";
const BYTES: Record<string, Buffer> = { [REF_A]: Buffer.from("pixels-a"), [REF_B]: Buffer.from("pixels-b") };
const NAME_A = hashedReferenceName(REF_A, BYTES[REF_A] as Buffer);
const NAME_B = hashedReferenceName(REF_B, BYTES[REF_B] as Buffer);
const SHOTS = [
  { shotId: "AJ01", promptText: "the product standing on a pale oak table by a sunny window" },
  { shotId: "AJ02", promptText: "the product on smooth grey concrete under soft studio light" },
  { shotId: "AJ03", promptText: "the product among fresh green leaves on a white marble slab" },
];
const PROMPT = buildAgentBatchPrompt(SHOTS, { aspectRatio: ASPECT, model: MODEL });
const DETACHED = "Element is not attached to the DOM";
const TIMEOUT_ERROR = "Timeout 10000ms exceeded.";

type PasteBehavior = "ok" | "double" | "drop" | "partial";
type Op = "bringToFront" | "goto" | "waitForURL" | "click" | "fill" | "press" | "type" | "evaluate" | "isVisible" | "count" | "isEnabled" | "inputValue" | "waitFor" | "hook" | "waitForEvent";

interface Entry {
  op: Op;
  target: string;
  detail?: string;
  at: number;
}

const ACTION_OPS = new Set<Op>(["bringToFront", "goto", "click", "fill", "press", "type", "hook", "waitForEvent"]);
const ACTION_SCRIPTS = new Set(["moveCursorToEnd", "pasteText", "pasteBatchText"]);
const LOCATOR_OPS = new Set<Op>(["click", "fill", "isVisible", "count", "isEnabled", "inputValue", "waitFor"]);
const SELECTOR_DETAIL = "selector=";

function scriptName(script: unknown): string {
  const found = Object.entries(PAGE_SCRIPTS).find(([, fn]) => fn === script);
  if (!found) throw new Error("unknown page script");
  return found[0];
}

class FakeLocator implements DriverLocator {
  constructor(
    private readonly page: FakeAgentPage,
    private readonly selector: string,
  ) {}

  first(): DriverLocator {
    return this;
  }

  async count(): Promise<number> {
    this.page.record("count", this.selector);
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
    if ((options.state === "visible") !== this.page.present(this.selector)) throw new Error(TIMEOUT_ERROR);
  }
}

class FakeAgentPage implements DriverPage {
  log: Entry[] = [];
  now = 0;
  currentUrl = HOME;
  editorVisible = true;
  editorText = "";
  selectAll = false;
  cookieVisible = false;
  agentModeOn = false;
  /** Clicking the Agent chip turns Agent Mode off / on. */
  agentOffWorks = true;
  agentOnWorks = true;
  /** Polls of the active state that still read "off" right after the chip click turned it on. */
  agentOnLagReads = 0;
  agentChatOpen = false;
  /** Real run 05:05: the chat Close button stays on screen while the panel closes; a click on it then detaches. */
  chatCloseRace = false;
  chatClosing = false;
  /** A Close/Back/Done button that stays visible but cannot be clicked. */
  drawerUnclickable = false;
  drawerButtons = 0;
  overlayLayers = 0;
  libraryOpen = false;
  searchText = "";
  assets = new Set<string>([NAME_A, NAME_B]);
  chips = 0;
  chipSources: string[] = [];
  selectAllDeletesChips = false;
  settingsOpenedWithAgentOn = 0;
  settingsApplied = 0;
  /** One behavior per paste, consumed in order; "ok" once they run out. */
  pastes: PasteBehavior[] = [];
  pastedArgs: BatchPasteArgs[] = [];
  composer: ComposerState | null = null;
  sendVisible = true;
  sendEnabled = true;
  sendClicks = 0;
  sentAt: number | null = null;
  flagAtSendClick: boolean[] = [];
  readFlag: () => boolean = () => false;
  /** ms after Send when a confirm button shows; null = never. */
  confirmDelayMs: number | null = null;
  confirmHidesOnClick = true;
  confirmClicks = 0;
  seeAllVisible = false;
  seeAllClicks = 0;
  unknownSelectors: string[] = [];
  private agentReadsLeft = 0;
  private readonly overlayControls: Set<string>;
  readonly keyboard = {
    press: async (key: string) => {
      this.record("press", key);
      if (key === "Escape" && this.overlayLayers > 0) {
        this.overlayLayers -= 1;
        if (this.overlayLayers === 0) this.libraryOpen = false;
      } else if (key === "Control+A") {
        this.selectAll = true;
      } else if (key === "Backspace" && this.selectAll) {
        this.editorText = "";
        if (this.selectAllDeletesChips) this.chips = 0;
        this.selectAll = false;
      }
    },
    type: async (text: string) => {
      this.record("type", text);
      if (text.trim() === "") this.sendEnabled = true;
    },
  };

  constructor() {
    this.overlayControls = new Set([
      flowSelector.settingsToggle(FLOW_TEXT.imageTab),
      flowSelector.settingsToggle(ASPECT),
      flowSelector.settingsToggle(flowSelector.imageCountLabel(AGENT_IMAGES_PER_SHOT)),
      flowSelector.modelMenuItem(MODEL),
      S.modelFamilyButton,
    ]);
  }

  record(op: Op, target: string, detail?: string): void {
    this.log.push({ op, target, detail, at: this.now });
  }

  actions(): string[] {
    return this.log
      .filter((e) => ACTION_OPS.has(e.op) || (e.op === "evaluate" && ACTION_SCRIPTS.has(e.target)))
      .map((e) => `${e.op}:${e.target}`);
  }

  selectorsUsed(): string[] {
    const fromLocators = this.log.filter((e) => LOCATOR_OPS.has(e.op)).map((e) => e.target);
    const fromScripts = this.log
      .filter((e) => e.op === "evaluate" && e.detail?.startsWith(SELECTOR_DETAIL))
      .map((e) => (e.detail as string).slice(SELECTOR_DETAIL.length));
    return [...new Set([...fromLocators, ...fromScripts])];
  }

  private agentActiveRead(): boolean {
    if (this.agentModeOn && this.agentReadsLeft > 0) {
      this.agentReadsLeft -= 1;
      return false;
    }
    return this.agentModeOn;
  }

  present(selector: string): boolean {
    switch (selector) {
      case S.editor:
        return this.editorVisible;
      case S.sendButton:
        return this.sendVisible;
      case S.agentModeActive:
        return this.agentActiveRead();
      case S.agentChatClose:
        return this.agentChatOpen || this.chatClosing;
      case S.agentModeChip:
      case S.settingsTrigger:
      case S.ingredientsButton:
        return true;
      case S.cookieButton:
        return this.cookieVisible;
      case S.drawerCloseButton:
        // `button[aria-label="Close"]:visible` also matches the Agent chat's Close button.
        return this.drawerButtons > 0 || this.agentChatOpen || this.chatClosing;
      case S.overlayPane:
        return this.overlayLayers > 0;
      case S.searchAssets:
        return this.libraryOpen;
      case S.clearPrompt:
        return this.chips > 0 || this.editorText !== "";
      case S.chipSpinner:
      case S.addToPromptButton:
      case S.uploadMediaButton:
      // The older Settings layout (aspect ratio as a toggle row); the menu layout is covered in page-driver.mock.
      case S.aspectRatioMenuTrigger:
        return false;
      case S.newProjectButton:
        return this.currentUrl === HOME;
      case S.agentConfirmButton:
        return this.sentAt !== null && this.confirmDelayMs !== null && this.now >= this.sentAt + this.confirmDelayMs && !(this.confirmHidesOnClick && this.confirmClicks > 0);
      case S.agentExpandButton:
        return this.seeAllVisible;
    }
    if (this.overlayControls.has(selector)) return this.overlayLayers > 0;
    if ([NAME_A, NAME_B].some((name) => flowSelector.assetByName(name) === selector)) {
      return this.libraryOpen && [...this.assets].some((name) => flowSelector.assetByName(name) === selector);
    }
    this.unknownSelectors.push(selector);
    return false;
  }

  onClick(selector: string): void {
    if (this.chatClosing && (selector === S.agentChatClose || selector === S.drawerCloseButton)) {
      this.chatClosing = false;
      throw new Error(DETACHED);
    }
    if (selector === S.drawerCloseButton && this.drawerUnclickable) throw new Error(TIMEOUT_ERROR);
    if (!this.present(selector) && selector !== S.agentModeActive) throw new Error(TIMEOUT_ERROR);
    switch (selector) {
      case S.agentModeChip:
        if (this.agentModeOn ? this.agentOffWorks : this.agentOnWorks) this.agentModeOn = !this.agentModeOn;
        if (this.agentModeOn) this.agentReadsLeft = this.agentOnLagReads;
        return;
      case S.agentChatClose:
        this.agentChatOpen = false;
        this.chatClosing = this.chatCloseRace;
        return;
      case S.cookieButton:
        this.cookieVisible = false;
        return;
      case S.drawerCloseButton:
        if (this.agentChatOpen) {
          this.agentChatOpen = false;
          this.chatClosing = this.chatCloseRace;
        } else {
          this.drawerButtons -= 1;
        }
        return;
      case S.settingsTrigger:
        if (this.agentModeOn) this.settingsOpenedWithAgentOn += 1;
        this.overlayLayers = 2;
        return;
      case S.ingredientsButton:
        this.libraryOpen = true;
        this.overlayLayers = 1;
        return;
      case S.clearPrompt:
        this.chips = 0;
        this.chipSources = [];
        this.editorText = "";
        return;
      case S.newProjectButton:
        this.currentUrl = NEW_PROJECT;
        return;
      case S.sendButton:
        this.sendClicks += 1;
        this.sentAt = this.now;
        this.flagAtSendClick.push(this.readFlag());
        return;
      case S.agentConfirmButton:
        this.confirmClicks += 1;
        return;
      case S.agentExpandButton:
        this.seeAllClicks += 1;
        return;
      case flowSelector.modelMenuItem(MODEL):
        this.settingsApplied += 1;
        return;
    }
    const asset = [...this.assets].find((name) => flowSelector.assetByName(name) === selector);
    if (asset !== undefined) {
      this.chipSources[this.chips] = `https://flow.google.com/asb/tok_${this.chips}=s512-rw`;
      this.chips += 1;
      this.libraryOpen = false;
      this.overlayLayers = 0;
    }
  }

  url(): string {
    return this.currentUrl;
  }

  async bringToFront(): Promise<void> {
    this.record("bringToFront", "page");
  }

  async goto(url: string): Promise<unknown> {
    this.record("goto", url);
    this.currentUrl = url;
    return null;
  }

  async waitForURL(predicate: (url: URL) => boolean): Promise<void> {
    this.record("waitForURL", this.currentUrl);
    if (!predicate(new URL(this.currentUrl))) throw new Error("Timeout 45000ms exceeded.");
  }

  locator(selector: string): DriverLocator {
    return new FakeLocator(this, selector);
  }

  waitForEvent(event: "filechooser"): Promise<DriverFileChooser> {
    this.record("waitForEvent", event);
    return Promise.reject(new Error("no upload in the agent fake"));
  }

  async evaluate<R, A>(script: (arg: A) => R, arg: A): Promise<R> {
    const name = scriptName(script);
    const selector = typeof arg === "string" ? arg : (arg as { selector?: string; editorSelector?: string }).selector;
    this.record("evaluate", name, selector === undefined ? undefined : `${SELECTOR_DETAIL}${selector}`);
    let result: unknown;
    switch (name) {
      case "moveCursorToEnd":
        result = this.editorVisible;
        break;
      case "readEditorText":
        result = this.editorVisible ? this.editorText : null;
        break;
      case "pasteBatchText": {
        const args = arg as unknown as BatchPasteArgs;
        this.pastedArgs.push(args);
        // ProseMirror turns each line into a paragraph: textContent runs the lines together.
        const landed = args.text.replace(/\n/g, "");
        const behavior = this.pastes.shift() ?? "ok";
        if (behavior === "ok") this.editorText += landed;
        if (behavior === "double") this.editorText += landed + landed;
        if (behavior === "partial") this.editorText += landed.slice(0, Math.floor(landed.length / 2));
        result = this.editorVisible;
        break;
      }
      case "pasteText":
        this.editorText += (arg as unknown as { text: string }).text;
        result = true;
        break;
      case "countPromptChips":
        result = this.chips;
        break;
      case "readPromptChipImages":
        result = Array.from({ length: this.chips }, (_, index) => this.chipSources[index] ?? null);
        break;
      case "readAssetCard": {
        const { fileName } = arg as unknown as { fileName: string };
        const shown = this.libraryOpen && this.assets.has(fileName);
        result = { matches: shown ? 1 : 0, uploading: 0, active: false } satisfies AssetCardState;
        break;
      }
      case "readComposer":
        result = this.composer ?? { firstVisibleEditor: 0, visibleSendButtons: 1, visibleChips: this.chips };
        break;
      case "bodyTextContains":
        result = false;
        break;
      default:
        throw new Error(`fake does not model page script ${name}`);
    }
    return result as R;
  }
}

interface Harness {
  page: FakeAgentPage;
  driver: FlowPageDriver;
}

function setup(configure: (page: FakeAgentPage) => void = () => undefined): Harness {
  const page = new FakeAgentPage();
  configure(page);
  const driver: FlowPageDriver = new FlowPageDriver({
    getPage: async () => page,
    readFile: async (path) => {
      const bytes = BYTES[path];
      if (!bytes) throw new Error(`ENOENT: ${path}`);
      return bytes;
    },
    stageFile: async (name) => `C:/camflow-test/flow/uploads/${name}`,
    sleep: async (ms) => {
      page.now += ms;
    },
    random: () => 0.5,
    hooks: {
      onBeforeSend: () => page.record("hook", "onBeforeSend", String(driver.generationSubmitted)),
    },
  });
  page.readFlag = () => driver.generationSubmitted;
  return { page, driver };
}

function batch(overrides: Partial<BatchSubmission> = {}): BatchSubmission {
  return {
    projectKey: "H0358",
    projectUrl: PROJECT_A,
    references: [REF_A, REF_B],
    settings: { aspectRatio: ASPECT, model: MODEL },
    shots: SHOTS,
    ...overrides,
  };
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

async function expectDriverError(promise: Promise<unknown>, code: FlowDriverErrorCode): Promise<FlowDriverError> {
  const error = await caught(promise);
  expect(error).toBeInstanceOf(FlowDriverError);
  const typed = error as FlowDriverError;
  expect(typed.code).toBe(code);
  expect(typed.message_vi.length).toBeGreaterThan(10);
  expect(typed.action_vi.length).toBeGreaterThan(10);
  return typed;
}

const click = (selector: string) => `click:${selector}`;
const indexOf = (actions: string[], action: string) => actions.indexOf(action);

describe("submitBatch — order of operations (FLW-3 amended, spec 8.4)", () => {
  it("settings with Agent OFF → chips → Agent ON → real editor click → batch paste → onBeforeSend → ONE Send", async () => {
    const { page, driver } = setup((p) => {
      p.cookieVisible = true;
    });

    const result = await driver.submitBatch(batch());

    const actions = page.actions();
    expect(actions.slice(0, 3)).toEqual(["bringToFront:page", `goto:${PROJECT_A}`, click(S.cookieButton)]);
    const settingsAt = indexOf(actions, click(S.settingsTrigger));
    const countAt = indexOf(actions, click(flowSelector.settingsToggle("x1")));
    const chipBAt = indexOf(actions, click(flowSelector.assetByName(NAME_B)));
    const agentOnAt = indexOf(actions, click(S.agentModeChip));
    const editorAt = indexOf(actions, click(S.editor));
    const pasteAt = indexOf(actions, "evaluate:pasteBatchText");
    const hookAt = indexOf(actions, "hook:onBeforeSend");
    const sendAt = indexOf(actions, click(S.sendButton));
    expect(settingsAt).toBeGreaterThan(2);
    expect(countAt).toBeGreaterThan(settingsAt);
    expect(indexOf(actions, click(flowSelector.assetByName(NAME_A)))).toBeGreaterThan(countAt);
    expect(chipBAt).toBeGreaterThan(indexOf(actions, click(flowSelector.assetByName(NAME_A))));
    expect(agentOnAt).toBeGreaterThan(chipBAt);
    expect(editorAt).toBeGreaterThan(agentOnAt);
    expect(pasteAt).toBeGreaterThan(editorAt);
    expect(hookAt).toBeGreaterThan(pasteAt);
    expect(sendAt).toBe(hookAt + 1);
    expect(actions.filter((a) => a === click(S.sendButton))).toHaveLength(1);
    expect(actions).not.toContain("evaluate:pasteText");

    expect(page.settingsOpenedWithAgentOn).toBe(0);
    expect(page.agentModeOn).toBe(true);
    expect(page.sendClicks).toBe(1);
    expect(page.flagAtSendClick).toEqual([true]);
    expect(page.unknownSelectors).toEqual([]);
    expect(result).toMatchObject({
      projectUrl: PROJECT_A,
      settings: SettingsOutcome.Applied,
      chipsReused: false,
      prompt: PROMPT,
      pasteAttempts: 1,
      confirmClicked: false,
    });
    expect(result.chips.map((chip) => chip.fileName)).toEqual([NAME_A, NAME_B]);
  });

  it("applies x1 and the model in Settings (one image per shot in an Agent batch)", async () => {
    const { page, driver } = setup();

    await driver.submitBatch(batch());

    const actions = page.actions();
    expect(actions).toContain(click(flowSelector.settingsToggle(ASPECT)));
    expect(actions).toContain(click(flowSelector.settingsToggle(flowSelector.imageCountLabel(AGENT_IMAGES_PER_SHOT))));
    expect(actions).toContain(click(flowSelector.modelMenuItem(MODEL)));
    expect(AGENT_IMAGES_PER_SHOT).toBe(1);
  });

  it("pastes ONE leading space plus the whole multi-line batch through the batch paste script with a 30-char probe", async () => {
    const { page, driver } = setup();

    await driver.submitBatch(batch());

    expect(page.pastedArgs).toEqual([{ selector: S.editorCss, text: ` ${PROMPT}`, probeChars: PASTE_PROBE_CHARS }]);
    expect(PASTE_PROBE_CHARS).toBe(30);
  });

  it("can send the text prompt style", async () => {
    const { page, driver } = setup();

    const result = await driver.submitBatch(batch({ promptStyle: PromptStyle.TEXT }));

    expect(result.prompt).toBe(buildAgentBatchPrompt(SHOTS, { aspectRatio: ASPECT, model: MODEL, style: PromptStyle.TEXT }));
    expect(page.pastedArgs[0]?.text).toBe(` ${result.prompt}`);
  });

  it("reports the Project before chips and Send, and calls onReadyToSend after the paste is verified, before the Send flag", async () => {
    const order: string[] = [];
    const { page, driver } = setup();

    await driver.submitBatch(
      batch({
        projectUrl: null,
        onProjectOpened: (url) => {
          order.push(`opened:${url}`);
          page.record("hook", "onProjectOpened");
        },
        onReadyToSend: () => {
          order.push(`ready:${driver.generationSubmitted}:${page.editorText.length > 0}`);
          page.record("hook", "onReadyToSend");
        },
      }),
    );

    expect(order).toEqual([`opened:${NEW_PROJECT}`, "ready:false:true"]);
    const actions = page.actions();
    expect(indexOf(actions, "hook:onProjectOpened")).toBeLessThan(indexOf(actions, click(flowSelector.assetByName(NAME_A))));
    expect(indexOf(actions, "hook:onReadyToSend")).toBeGreaterThan(indexOf(actions, "evaluate:pasteBatchText"));
    expect(indexOf(actions, "hook:onReadyToSend")).toBeLessThan(indexOf(actions, "hook:onBeforeSend"));
  });

  it("a failing onReadyToSend stops the batch before Send", async () => {
    const { page, driver } = setup();
    const boom = new Error("baseline failed");

    expect(await caught(driver.submitBatch(batch({ onReadyToSend: () => Promise.reject(boom) })))).toBe(boom);
    expect(page.sendClicks).toBe(0);
    expect(driver.generationSubmitted).toBe(false);
  });
});

describe("Agent Mode around Settings (trap B10, spec 8.4 step 1)", () => {
  it("Agent on with its chat open: turned OFF before Settings, ON again after the chips", async () => {
    const { page, driver } = setup((p) => {
      p.agentModeOn = true;
      p.agentChatOpen = true;
    });

    await driver.submitBatch(batch());

    expect(page.settingsOpenedWithAgentOn).toBe(0);
    expect(page.settingsApplied).toBe(1);
    expect(page.agentModeOn).toBe(true);
    expect(page.sendClicks).toBe(1);
  });

  it("Agent Mode that will not turn off: AGENT_MODE_STUCK_ON, Settings never opened, nothing sent", async () => {
    const { page, driver } = setup((p) => {
      p.agentModeOn = true;
      p.agentOffWorks = false;
    });

    await expectDriverError(driver.submitBatch(batch()), FlowDriverErrorCode.AgentModeStuckOn);

    expect(page.actions()).not.toContain(click(S.settingsTrigger));
    expect(page.settingsOpenedWithAgentOn).toBe(0);
    expect(page.sendClicks).toBe(0);
    expect(page.pastedArgs).toEqual([]);
  });

  it("Agent Mode that will not turn on: AGENT_MODE_NOT_ENABLED before any paste, nothing sent", async () => {
    const { page, driver } = setup((p) => {
      p.agentOnWorks = false;
    });

    await expectDriverError(driver.submitBatch(batch()), FlowDriverErrorCode.AgentModeNotEnabled);

    expect(page.pastedArgs).toEqual([]);
    expect(page.sendClicks).toBe(0);
  });

  it("waits for the checked state after the Agent chip click instead of failing at once", async () => {
    const { page, driver } = setup((p) => {
      p.agentOnLagReads = 3;
    });

    await driver.submitBatch(batch());

    expect(page.actions().filter((a) => a === click(S.agentModeChip))).toHaveLength(1);
    expect(page.sendClicks).toBe(1);
  });

  it("re-applies Settings on the same Project when Agent Mode had to be turned off (no stale memo)", async () => {
    const { page, driver } = setup();
    await driver.submitBatch(batch());
    expect(page.agentModeOn).toBe(true);

    await driver.submitBatch(batch({ shots: SHOTS.slice(0, 2) }));

    expect(page.settingsApplied).toBe(2);
    expect(page.settingsOpenedWithAgentOn).toBe(0);
    expect(page.sendClicks).toBe(2);
  });
});

describe("clear way with the Agent chat panel (experiment run 05:05: Close vanished mid-click)", () => {
  it("tolerates the chat's Close button detaching while it is clicked", async () => {
    const { page, driver } = setup((p) => {
      p.agentModeOn = true;
      p.agentChatOpen = true;
      p.chatCloseRace = true;
    });

    const result = await driver.submitBatch(batch());

    expect(result.pasteAttempts).toBe(1);
    expect(page.sendClicks).toBe(1);
  });

  it("chat panel open while Agent Mode is already off: closed without a crash", async () => {
    const { page, driver } = setup((p) => {
      p.agentChatOpen = true;
      p.chatCloseRace = true;
    });

    await driver.submitBatch(batch());

    expect(page.agentChatOpen).toBe(false);
    expect(page.sendClicks).toBe(1);
  });

  it("clickIfVisible: a control that vanished during the click counts as not clicked", async () => {
    const page = new FakeAgentPage();
    page.chatClosing = true;
    const ui = new UiActions(page, {
      sleep: async (ms) => {
        page.now += ms;
      },
      random: () => 0.5,
    });

    expect(await ui.clickIfVisible(S.drawerCloseButton, "nút Close")).toBe(false);
  });

  it("clickIfVisible: a control that stays visible but cannot be clicked is a typed UI_CONTROL_MISSING", async () => {
    const page = new FakeAgentPage();
    page.drawerButtons = 1;
    page.drawerUnclickable = true;
    const ui = new UiActions(page, {
      sleep: async (ms) => {
        page.now += ms;
      },
      random: () => 0.5,
    });

    const error = await expectDriverError(ui.clickIfVisible(S.drawerCloseButton, "nút Close"), FlowDriverErrorCode.UiControlMissing);
    expect(error.message_vi).toContain("nút Close");
  });
});

describe("batch paste check (runbook: a multi-line paste can double)", () => {
  it("classifies the editor text: whole prompt (paragraphs run together) is ok", () => {
    expect(classifyPastedBatch(` ${PROMPT.replace(/\n/g, "")}`, PROMPT)).toBe(PastedBatchState.Ok);
    expect(classifyPastedBatch(PROMPT.split("\n").join("\n\n"), PROMPT)).toBe(PastedBatchState.Ok);
    expect(classifyPastedBatch(`${PROMPT}${PROMPT}`, PROMPT)).toBe(PastedBatchState.Doubled);
    expect(classifyPastedBatch(`${PROMPT} ${PROMPT.slice(0, 40)}`, PROMPT)).toBe(PastedBatchState.Doubled);
    expect(classifyPastedBatch("", PROMPT)).toBe(PastedBatchState.Missing);
    expect(classifyPastedBatch(null, PROMPT)).toBe(PastedBatchState.Missing);
    expect(classifyPastedBatch("old text left over", PROMPT)).toBe(PastedBatchState.Missing);
    expect(classifyPastedBatch(PROMPT.slice(0, 100), PROMPT)).toBe(PastedBatchState.Mismatch);
  });

  it("doubled paste: clears and pastes once more, then sends once", async () => {
    const { page, driver } = setup((p) => {
      p.pastes = ["double"];
    });

    const result = await driver.submitBatch(batch());

    expect(result.pasteAttempts).toBe(2);
    expect(page.pastedArgs).toHaveLength(2);
    const actions = page.actions();
    const firstPaste = indexOf(actions, "evaluate:pasteBatchText");
    const secondPaste = actions.lastIndexOf("evaluate:pasteBatchText");
    expect(actions.slice(firstPaste, secondPaste)).toEqual(expect.arrayContaining(["press:Control+A", "press:Backspace"]));
    expect(page.editorText.replace(/\s+/g, "")).toBe(PROMPT.replace(/\s+/g, ""));
    expect(page.sendClicks).toBe(1);
  });

  it("lost paste: pastes once more, then sends once", async () => {
    const { page, driver } = setup((p) => {
      p.pastes = ["drop"];
    });

    expect((await driver.submitBatch(batch())).pasteAttempts).toBe(2);
    expect(page.sendClicks).toBe(1);
  });

  it("paste still wrong after the second try: AGENT_PASTE_MISMATCH before Send, never a third paste", async () => {
    const { page, driver } = setup((p) => {
      p.pastes = ["double", "partial", "double"];
    });

    const error = await expectDriverError(driver.submitBatch(batch()), FlowDriverErrorCode.AgentPasteMismatch);

    expect(MAX_BATCH_PASTE_ATTEMPTS).toBe(2);
    expect(page.pastedArgs).toHaveLength(MAX_BATCH_PASTE_ATTEMPTS);
    expect(error.message_vi).toContain(String(PROMPT.length));
    expect(page.sendClicks).toBe(0);
    expect(driver.generationSubmitted).toBe(false);
  });

  it("next batch with reused chips: the previous batch text is cleared with the keyboard before the paste", async () => {
    const { page, driver } = setup();
    await driver.submitBatch(batch());
    page.log = [];
    page.editorText = "previous batch text";

    const result = await driver.submitBatch(batch());

    expect(result.chipsReused).toBe(true);
    expect(result.pasteAttempts).toBe(1);
    const actions = page.actions();
    expect(indexOf(actions, "press:Control+A")).toBeLessThan(indexOf(actions, "evaluate:pasteBatchText"));
    expect(page.editorText.replace(/\s+/g, "")).toBe(PROMPT.replace(/\s+/g, ""));
    expect(page.sendClicks).toBe(2);
  });

  it("chips lost while the editor was cleared: CHIPS_MISSING_BEFORE_SEND, nothing sent", async () => {
    const { page, driver } = setup((p) => {
      p.pastes = ["double"];
      p.selectAllDeletesChips = true;
    });

    await expectDriverError(driver.submitBatch(batch()), FlowDriverErrorCode.ChipsMissingBeforeSend);
    expect(page.sendClicks).toBe(0);
  });
});

describe("composer check before the paste", () => {
  it("two visible Send buttons (a second composer): AGENT_COMPOSER_UNEXPECTED, nothing pasted or sent", async () => {
    const { page, driver } = setup((p) => {
      p.composer = { firstVisibleEditor: 0, visibleSendButtons: 2, visibleChips: 2 };
    });

    await expectDriverError(driver.submitBatch(batch()), FlowDriverErrorCode.AgentComposerUnexpected);
    expect(page.pastedArgs).toEqual([]);
    expect(page.sendClicks).toBe(0);
  });

  it("the first editor in DOM order is hidden: AGENT_COMPOSER_UNEXPECTED", async () => {
    const { driver } = setup((p) => {
      p.composer = { firstVisibleEditor: 1, visibleSendButtons: 1, visibleChips: 2 };
    });

    await expectDriverError(driver.submitBatch(batch()), FlowDriverErrorCode.AgentComposerUnexpected);
  });
});

describe("one Send, no watchdog re-send (spec 8.4 step 7 is NOT done)", () => {
  it("nothing happens after Send: still exactly one Send click", async () => {
    const { page, driver } = setup();

    await driver.submitBatch(batch());
    for (let call = 0; call < 10; call += 1) await driver.clickSeeAll();

    expect(page.sendClicks).toBe(1);
    expect(page.actions().filter((a) => a === click(S.sendButton))).toHaveLength(1);
  });

  it("sets generationSubmitted before the click and resets it when the next batch starts", async () => {
    const { page, driver } = setup();
    await driver.submitBatch(batch());
    expect(page.log.find((e) => e.op === "hook")?.detail).toBe("true");
    page.sendVisible = false;

    await expectDriverError(driver.submitBatch(batch()), FlowDriverErrorCode.SendButtonMissing);
    expect(driver.generationSubmitted).toBe(false);
    expect(page.sendClicks).toBe(1);
  });

  it("Send disabled after the paste: one real space, then ONE click", async () => {
    const { page, driver } = setup((p) => {
      p.sendEnabled = false;
    });

    await driver.submitBatch(batch());

    expect(page.actions()).toContain("type: ");
    expect(page.sendClicks).toBe(1);
  });
});

describe("confirm button after Send (Confirm / Proceed / Generate all)", () => {
  it("clicks it exactly once when it shows within the short window", async () => {
    const { page, driver } = setup((p) => {
      p.confirmDelayMs = 2_000;
      p.confirmHidesOnClick = false;
    });

    const result = await driver.submitBatch(batch());

    expect(result.confirmClicked).toBe(true);
    expect(page.confirmClicks).toBe(1);
    expect(page.sendClicks).toBe(1);
  });

  it("does not wait for or click a confirm that shows after the window", async () => {
    const { page, driver } = setup((p) => {
      p.confirmDelayMs = AGENT_CONFIRM_WINDOW_MS + 5_000;
    });

    const result = await driver.submitBatch(batch());

    expect(result.confirmClicked).toBe(false);
    expect(page.confirmClicks).toBe(0);
    expect(page.now - (page.sentAt as number)).toBeLessThanOrEqual(AGENT_CONFIRM_WINDOW_MS + 1_000);
  });

  it("is never looked for before Send", async () => {
    const { page, driver } = setup((p) => {
      p.confirmDelayMs = 0;
    });

    await driver.submitBatch(batch());

    const sendAt = page.log.findIndex((e) => e.op === "click" && e.target === S.sendButton);
    const firstLook = page.log.findIndex((e) => e.target === S.agentConfirmButton);
    expect(firstLook).toBeGreaterThan(sendAt);
    expect(page.confirmClicks).toBe(1);
  });
});

describe('"See all" helper (runbook: clicked 31–73 times per batch)', () => {
  it("clicks at most MAX_SEE_ALL_CLICKS_PER_BATCH times per batch, then stops touching the page", async () => {
    const { page, driver } = setup((p) => {
      p.seeAllVisible = true;
    });
    await driver.submitBatch(batch());

    const results: boolean[] = [];
    for (let call = 0; call < MAX_SEE_ALL_CLICKS_PER_BATCH + 4; call += 1) results.push(await driver.clickSeeAll());

    expect(MAX_SEE_ALL_CLICKS_PER_BATCH).toBe(5);
    expect(page.seeAllClicks).toBe(MAX_SEE_ALL_CLICKS_PER_BATCH);
    expect(results.filter(Boolean)).toHaveLength(MAX_SEE_ALL_CLICKS_PER_BATCH);
    expect(driver.seeAllClicksUsed).toBe(MAX_SEE_ALL_CLICKS_PER_BATCH);
    const lookups = page.log.filter((e) => e.target === S.agentExpandButton).length;
    await driver.clickSeeAll();
    expect(page.log.filter((e) => e.target === S.agentExpandButton).length).toBe(lookups);
  });

  it("returns false without spending the budget when no See all is shown", async () => {
    const { driver } = setup();
    await driver.submitBatch(batch());

    expect(await driver.clickSeeAll()).toBe(false);
    expect(driver.seeAllClicksUsed).toBe(0);
  });

  it("the budget starts again with the next batch", async () => {
    const { page, driver } = setup((p) => {
      p.seeAllVisible = true;
    });
    await driver.submitBatch(batch());
    for (let call = 0; call < MAX_SEE_ALL_CLICKS_PER_BATCH; call += 1) await driver.clickSeeAll();

    await driver.submitBatch(batch());
    expect(driver.seeAllClicksUsed).toBe(0);
    expect(await driver.clickSeeAll()).toBe(true);
    expect(page.seeAllClicks).toBe(MAX_SEE_ALL_CLICKS_PER_BATCH + 1);
  });
});

describe("refusals before the UI is touched", () => {
  it("an invalid batch prompt is an AgentPromptError with no page action", async () => {
    const { page, driver } = setup();

    const error = await caught(driver.submitBatch(batch({ shots: [{ shotId: "AJ01", promptText: "sale 50 off" }] })));

    expect(error).toBeInstanceOf(AgentPromptError);
    expect((error as AgentPromptError).code).toBe(AgentPromptErrorCode.SceneForbiddenChars);
    expect(page.actions()).toEqual([]);
  });

  it("no reference or more than ten references: AGENT_REFERENCE_COUNT with no page action", async () => {
    const { page, driver } = setup();
    const eleven = Array.from({ length: 11 }, () => REF_A);

    await expectDriverError(driver.submitBatch(batch({ references: eleven })), FlowDriverErrorCode.AgentReferenceCount);
    await expectDriverError(driver.submitBatch(batch({ references: [] })), FlowDriverErrorCode.AgentReferenceCount);
    expect(page.actions()).toEqual([]);
  });

  it("an unreadable reference fails before the UI is touched", async () => {
    const { page, driver } = setup();

    await expectDriverError(driver.submitBatch(batch({ references: ["/sku/H0358/missing.jpg"] })), FlowDriverErrorCode.ReferenceUnreadable);
    expect(page.actions()).toEqual([]);
  });
});

describe("UI lock and selectors", () => {
  it("two concurrent batches run strictly one after the other", async () => {
    const { page, driver } = setup();

    await Promise.all([driver.submitBatch(batch()), driver.submitBatch(batch({ shots: SHOTS.slice(0, 1) }))]);

    const actions = page.actions();
    const sends = actions.flatMap((a, i) => (a === click(S.sendButton) ? [i] : []));
    const fronts = actions.flatMap((a, i) => (a === "bringToFront:page" ? [i] : []));
    expect(sends).toHaveLength(2);
    expect(fronts[1]).toBeGreaterThan(sends[0] as number);
  });

  it("every selector the Agent path used is a table entry or a builder output", async () => {
    const { page, driver } = setup((p) => {
      p.cookieVisible = true;
      p.agentModeOn = true;
      p.agentChatOpen = true;
      p.confirmDelayMs = 0;
      p.seeAllVisible = true;
    });
    await driver.submitBatch(batch());
    await driver.clickSeeAll();

    const allowed = new Set<string>([
      ...Object.values(FLOW_SELECTORS),
      ...Object.values(FLOW_TEXT),
      flowSelector.settingsToggle(FLOW_TEXT.imageTab),
      flowSelector.settingsToggle(ASPECT),
      flowSelector.settingsToggle("x1"),
      flowSelector.modelMenuItem(MODEL),
      flowSelector.assetByName(NAME_A),
      flowSelector.assetByName(NAME_B),
    ]);
    const used = page.selectorsUsed();
    expect(used).toEqual(expect.arrayContaining([S.agentModeChip, S.agentModeActive, S.agentConfirmButton, S.agentExpandButton, S.editorCss]));
    expect(used.filter((selector) => !allowed.has(selector))).toEqual([]);
    expect(page.unknownSelectors).toEqual([]);
  });

  it("page scripts stay self-contained single arrow functions (tsx keepNames)", () => {
    for (const [name, script] of Object.entries(PAGE_SCRIPTS)) {
      const source = script.toString();
      expect(source.match(/=>/g)?.length, name).toBe(1);
      expect(source, name).not.toMatch(/\bfunction\b|__name/);
    }
  });
});
