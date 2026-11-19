import { readFile } from "node:fs/promises";
import type { Page } from "playwright-core";
import { FLOW_HOME_URL } from "../browser/session.js";
import { isFlowProjectUrl } from "../browser/tabs.js";
import { sleep } from "../timing.js";
import { type AttachedChip, type AttachResult, ChipAttacher, type ReferenceFile, readReferences, type UploadProgress } from "./chips.js";
import { driverErrors } from "./errors.js";
import { bodyTextContains, pasteText, readEditorText } from "./page-scripts.js";
import { FLOW_SELECTORS, FLOW_TEXT, flowSelector } from "./selectors.js";
import {
  BACKSPACE_KEY,
  type DriverPage,
  PASTE_SETTLE_MS,
  PROJECT_NAVIGATION_TIMEOUT_MS,
  PROJECT_SETTLE_MS,
  SELECT_ALL_KEY,
  SEND_BUTTON_TIMEOUT_MS,
  UI_CONTROL_TIMEOUT_MS,
  UiActions,
  type UiTiming,
  UPLOAD_POLL_MS,
  UPLOAD_SETTLE_MS,
  UPLOADS_SETTLED_TIMEOUT_MS,
} from "./ui.js";
import { createFileStager, type StageFile } from "./staging.js";

/*
 * FlowPageDriver: every UI operation of Direct Canvas mode (Flow spec 7), one method each (trap B8).
 * Image generation happens only by clicking Flow's own Send button; nothing here calls Google endpoints.
 *
 * Verified against a recording MOCK page (test/flow/page-driver.mock.test.ts) and, up to the chip step, against the
 * real Flow in B1 and B2 (2026-11-19). Paste, Send and result waiting are still unproven on real Flow (flow-trial.md).
 *
 * Not here on purpose: the result-waiting loop and network observer (Task 7) and the error guard (Task 8).
 * They plug in through `generationSubmitted`, `hooks.onBeforeSend`, `hooks.pendingUploads`,
 * `hooks.uploadMark` / `hooks.uploadsCompletedSince` and `detectUnusualActivityBanner()`.
 */

const S = FLOW_SELECTORS;
/** `@` right before a letter, digit or underscore opens Flow's mention popup and steals focus (spec 7.5). */
const MENTION_AT = /@+(?=[\p{L}\p{N}_])/gu;
/** Prepended to every pasted prompt (spec 7.5). */
const PASTE_PREFIX = " ";
const ACTIVATING_SPACE = " ";

export interface FrameSettings {
  aspectRatio: string;
  imagesPerShot: number;
  /** Visible model name; omitted means "leave Flow's current model". */
  model?: string;
}

export enum SettingsOutcome {
  Applied = "applied",
  /** Same configuration already set in this Project and tab. */
  Unchanged = "unchanged",
  /** Agent Mode could not be turned off; opening Settings would cover the editor (trap B10). */
  SkippedAgentMode = "skipped_agent_mode",
}

export interface DriverHooks {
  /** Runs after `generationSubmitted` is set and right before the Send click (trap B9): clear captures/errors. */
  onBeforeSend?: () => void | Promise<void>;
  /** In-flight `maseQ` upload requests, from the network observer (Task 7). Defaults to none. */
  pendingUploads?: () => number;
  /**
   * Monotonic count of `maseQ` requests seen, and how many numbered above a mark have returned (B2). With both,
   * an upload counts as done only after its own `maseQ` returned; without them, only the card's label is checked.
   */
  uploadMark?: () => number;
  uploadsCompletedSince?: (mark: number) => number;
}

export interface FlowPageDriverOptions {
  /** The single persistent Flow tab (FlowSession.getPage), fetched per operation so a reopened tab is used. */
  getPage: () => Promise<DriverPage>;
  readFile: (path: string) => Promise<Buffer>;
  /** Copies a reference under its hashed name to the upload staging folder and returns the absolute path. */
  stageFile: StageFile;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  /** Project taint list (spec 10.3); the real one arrives with the guard (Task 8). */
  isTainted?: (url: string) => boolean;
  hooks?: DriverHooks;
}

export interface ShotSubmission {
  projectKey: string;
  /** Known Project URL for the key, or null to create a new Project. */
  projectUrl: string | null;
  settings: FrameSettings;
  /** Absolute paths, already validated (job/validate.ts). Order matters. */
  referencePaths: readonly string[];
  promptText: string;
  /**
   * Called with the Project URL as soon as the Project is open (created or reopened), BEFORE chips and Send, so the
   * caller can record it: a shot that fails later must not leak a new Project per retry (B1).
   */
  onProjectOpened?: (projectUrl: string) => void | Promise<void>;
}

export interface ShotSubmitResult {
  /** The Project actually used; differs from the input when a new Project was created. */
  projectUrl: string;
  settings: SettingsOutcome;
  chipsReused: boolean;
  /** The chips on the prompt box at Send, in order, with their image tokens (identity, not enforced yet). */
  chips: AttachedChip[];
}

export function stripMentionAt(text: string): string {
  return text.replace(MENTION_AT, "");
}

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** Origin + path, without query or hash. */
function projectUrlOf(url: string): string {
  const parsed = parseUrl(url);
  return parsed ? `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}` : url;
}

/** The observer's upload counters, when the hooks provide them. */
function uploadProgressOf(hooks: DriverHooks | undefined): UploadProgress | null {
  const uploadMark = hooks?.uploadMark;
  const uploadsCompletedSince = hooks?.uploadsCompletedSince;
  if (!uploadMark || !uploadsCompletedSince) {
    return null;
  }
  const pendingUploads = hooks?.pendingUploads ?? (() => 0);
  return { pendingUploads, uploadMark, uploadsCompletedSince };
}

export class FlowPageDriver {
  /** True from just before the Send click until the next shot starts. The network observer reads it. */
  generationSubmitted = false;
  private readonly chips: ChipAttacher;
  private readonly timing: UiTiming;
  private readonly isTainted: (url: string) => boolean;
  private currentProjectUrl: string | null = null;
  private settingsMemo: string | null = null;
  private lastPage: DriverPage | null = null;
  private uiLock: Promise<void> = Promise.resolve();

  constructor(private readonly options: FlowPageDriverOptions) {
    this.timing = { sleep: options.sleep ?? sleep, random: options.random ?? Math.random };
    this.isTainted = options.isTainted ?? (() => false);
    this.chips = new ChipAttacher(options.stageFile, uploadProgressOf(options.hooks));
  }

  /** Runs `work` alone on the UI (one tab, spec 4/11). Failures release the lock for the next caller. */
  withUiLock<T>(work: () => Promise<T>): Promise<T> {
    const run = this.uiLock.then(work);
    this.uiLock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** The whole UI phase of one shot, in spec order: Project → clear way → settings → chips → uploads → paste → Send. */
  submitShot(shot: ShotSubmission): Promise<ShotSubmitResult> {
    return this.withUiLock(async () => {
      this.generationSubmitted = false;
      await this.bringToFront();
      const references = await readReferences(shot.referencePaths, this.options.readFile);
      const projectUrl = await this.openProject(shot.projectUrl);
      await shot.onProjectOpened?.(projectUrl);
      await this.clearWay();
      const settings = await this.applySettings(shot.settings);
      const attached = await this.attachReferenceFiles(shot.projectKey, references);
      await this.waitUploadsDone();
      // Old text is selected away with the keyboard; B1 showed this never removes chips (they sit outside ProseMirror).
      await this.pastePrompt(shot.promptText);
      await this.assertChipCount(shot.projectKey, references.length);
      await this.send();
      return { projectUrl, settings, chipsReused: attached.reused, chips: attached.chips };
    });
  }

  /** Spec 7.1. Returns the Project URL in use. A tainted URL is never reopened: a new Project is made instead. */
  async openProject(projectUrl: string | null): Promise<string> {
    const ui = await this.ui();
    const wanted = projectUrl !== null && !this.isTainted(projectUrl) ? projectUrlOf(projectUrl) : null;
    if (wanted === null) {
      return this.createProject(ui);
    }
    if (projectUrlOf(ui.page.url()) === wanted && (await ui.isVisible(S.editor))) {
      await ui.pause(PROJECT_SETTLE_MS);
    } else {
      await this.navigate(ui, wanted);
      await ui.waitForEditor();
    }
    this.currentProjectUrl = wanted;
    return wanted;
  }

  /** Spec 7.2: cookie bar, Agent Mode off, then Close/Back/Done ≤ 2 and Escape ≤ 2 (10.5). */
  async clearWay(): Promise<void> {
    const ui = await this.ui();
    await ui.clickIfVisible(S.cookieButton);
    if (await this.isAgentModeOn(ui)) {
      await ui.clickIfVisible(S.agentChatClose);
      await ui.clickIfVisible(S.agentModeChip);
    }
    await ui.releaseUi();
  }

  /** Spec 7.3. Skipped while Agent Mode is on (trap B10) and when nothing changed in this Project and tab. */
  async applySettings(settings: FrameSettings): Promise<SettingsOutcome> {
    const ui = await this.ui();
    if (await this.isAgentModeOn(ui)) {
      return SettingsOutcome.SkippedAgentMode;
    }
    const key = JSON.stringify([this.currentProjectUrl, settings.aspectRatio, settings.imagesPerShot, settings.model ?? null]);
    if (key === this.settingsMemo) {
      return SettingsOutcome.Unchanged;
    }
    const countLabel = flowSelector.imageCountLabel(settings.imagesPerShot);
    await ui.click(S.settingsTrigger, "nút Settings");
    await ui.click(flowSelector.settingsToggle(FLOW_TEXT.imageTab), `thẻ "${FLOW_TEXT.imageTab}" trong Settings`);
    await ui.click(flowSelector.settingsToggle(settings.aspectRatio), `tỉ lệ khung ${settings.aspectRatio}`);
    await ui.click(flowSelector.settingsToggle(countLabel), `số ảnh ${countLabel}`);
    if (settings.model) {
      await ui.click(S.modelFamilyButton, 'menu "Select model family"');
      await ui.click(flowSelector.modelMenuItem(settings.model), `model ${settings.model}`);
    }
    await ui.closeOverlays();
    this.settingsMemo = key;
    return SettingsOutcome.Applied;
  }

  /** Spec 7.4. Says whether the chips already on the prompt box were reused, and which chips are there. */
  async attachReferences(projectKey: string, paths: readonly string[]): Promise<AttachResult> {
    const references = await readReferences(paths, this.options.readFile);
    return this.attachReferenceFiles(projectKey, references);
  }

  /** Spec 7.4: no pending `maseQ` upload and no spinner on any chip, then a ~1 s rest. */
  async waitUploadsDone(): Promise<void> {
    const ui = await this.ui();
    const pendingUploads = this.options.hooks?.pendingUploads ?? (() => 0);
    const polls = Math.ceil(UPLOADS_SETTLED_TIMEOUT_MS / UPLOAD_POLL_MS);
    for (let poll = 0; poll < polls; poll += 1) {
      const pending = pendingUploads();
      const spinners = await ui.page.locator(S.chipSpinner).count();
      if (pending === 0 && spinners === 0) {
        await ui.pause(UPLOAD_SETTLE_MS);
        return;
      }
      await ui.poll();
    }
    throw driverErrors.uploadTimeout("ảnh tham chiếu", UPLOADS_SETTLED_TIMEOUT_MS);
  }

  /**
   * Spec 7.5: strip mention `@`s, a REAL click on the editor (old tool parity: focus comes from a user-like click,
   * not only from a script), clear old text, cursor to end, paste through a ClipboardEvent, then a ~850 ms settle.
   */
  async pastePrompt(text: string): Promise<void> {
    const ui = await this.ui();
    const existing = await ui.page.evaluate(readEditorText, S.editor);
    if (existing === null) {
      throw driverErrors.editorNotFound();
    }
    await ui.click(S.editor, "ô soạn prompt");
    if (existing.trim() !== "") {
      await ui.moveCursorToEnd();
      await ui.press(SELECT_ALL_KEY);
      await ui.press(BACKSPACE_KEY);
    }
    await ui.moveCursorToEnd();
    const pasted = await ui.page.evaluate(pasteText, { selector: S.editor, text: `${PASTE_PREFIX}${stripMentionAt(text)}` });
    if (!pasted) {
      throw driverErrors.editorNotFound();
    }
    await ui.pause(PASTE_SETTLE_MS);
  }

  /** Spec 7.6 steps 1–2. `generationSubmitted` is set and `onBeforeSend` runs BEFORE the click (trap B9). */
  async send(): Promise<void> {
    const ui = await this.ui();
    const button = ui.page.locator(S.sendButton).first();
    try {
      await button.waitFor({ state: "visible", timeout: SEND_BUTTON_TIMEOUT_MS });
    } catch {
      throw driverErrors.sendButtonMissing(SEND_BUTTON_TIMEOUT_MS);
    }
    if (!(await button.isEnabled())) {
      // Angular may not have noticed the paste yet: one real keystroke wakes it (spec 7.5).
      await ui.moveCursorToEnd();
      await ui.page.keyboard.type(ACTIVATING_SPACE);
      await ui.pause();
      if (!(await button.isEnabled())) {
        throw driverErrors.sendButtonDisabled();
      }
    }
    this.generationSubmitted = true;
    try {
      await this.options.hooks?.onBeforeSend?.();
    } catch (error) {
      this.generationSubmitted = false;
      throw error;
    }
    try {
      await button.click({ timeout: UI_CONTROL_TIMEOUT_MS });
    } catch {
      this.generationSubmitted = false;
      throw driverErrors.sendClickFailed();
    }
  }

  /** DOM banner "We noticed some unusual activity" (appendix A). Read-only; usable outside the UI lock. */
  async detectUnusualActivityBanner(): Promise<boolean> {
    const page = await this.options.getPage();
    return page.evaluate(bodyTextContains, FLOW_TEXT.unusualActivity);
  }

  /** Drops chip and settings memory of a Project key, e.g. after the guard taints its Project. */
  forgetProject(projectKey: string): void {
    this.chips.forget(projectKey);
    this.settingsMemo = null;
  }

  /**
   * Old tool parity: the Flow tab is activated at the start of every shot. Best effort: a dead tab is reported by the
   * next real step with its own guided error, so a failed focus alone must not fail the shot.
   */
  private async bringToFront(): Promise<void> {
    const ui = await this.ui();
    await ui.page.bringToFront().catch(() => undefined);
  }

  private async attachReferenceFiles(projectKey: string, references: readonly ReferenceFile[]): Promise<AttachResult> {
    const ui = await this.ui();
    return this.chips.attach(ui, projectKey, this.currentProjectUrl, references);
  }

  /** Last line of defence before Send: never generate with fewer reference chips than the shot needs. */
  private async assertChipCount(projectKey: string, expected: number): Promise<void> {
    const ui = await this.ui();
    const actual = await this.chips.countChips(ui);
    if (actual !== expected) {
      this.chips.forget(projectKey);
      throw driverErrors.chipsMissingBeforeSend(expected, actual);
    }
  }

  private async createProject(ui: UiActions): Promise<string> {
    await this.navigate(ui, FLOW_HOME_URL);
    await ui.click(S.newProjectButton, 'nút "New project"');
    try {
      await ui.page.waitForURL((url) => isFlowProjectUrl(url.href) && !this.isTainted(url.href), {
        timeout: PROJECT_NAVIGATION_TIMEOUT_MS,
      });
    } catch {
      throw driverErrors.projectNavigation(FLOW_HOME_URL, PROJECT_NAVIGATION_TIMEOUT_MS);
    }
    await ui.waitForEditor();
    const created = projectUrlOf(ui.page.url());
    this.currentProjectUrl = created;
    this.settingsMemo = null;
    return created;
  }

  private async navigate(ui: UiActions, url: string): Promise<void> {
    try {
      await ui.page.goto(url, { waitUntil: "domcontentloaded", timeout: PROJECT_NAVIGATION_TIMEOUT_MS });
    } catch {
      throw driverErrors.projectNavigation(url, PROJECT_NAVIGATION_TIMEOUT_MS);
    }
    // A reload may reset Flow's settings panel; do not trust the memo across navigations.
    this.settingsMemo = null;
  }

  private async isAgentModeOn(ui: UiActions): Promise<boolean> {
    return (await ui.page.locator(S.agentModeActive).count()) > 0;
  }

  /** UI helpers bound to the current tab. A different tab means Flow state we remembered is gone. */
  private async ui(): Promise<UiActions> {
    const page = await this.options.getPage();
    if (page !== this.lastPage) {
      this.lastPage = page;
      this.settingsMemo = null;
      this.chips.forgetAll();
    }
    return new UiActions(page, this.timing);
  }
}

/** Production wiring: the real Playwright tab from FlowSession, real file reads and staging under `uploadsDir`. */
export function createFlowPageDriver(
  getPage: () => Promise<Page>,
  uploadsDir: string,
  options: Omit<FlowPageDriverOptions, "getPage" | "readFile" | "stageFile"> = {},
): FlowPageDriver {
  return new FlowPageDriver({ ...options, getPage, readFile: (path) => readFile(path), stageFile: createFileStager(uploadsDir) });
}
