import { jitter } from "../timing.js";
import { driverErrors } from "./errors.js";
import { moveCursorToEnd } from "./page-scripts.js";
import { FLOW_SELECTORS } from "./selectors.js";

/*
 * The narrow slice of Playwright's Page / Locator the driver uses, plus the small UI primitives shared by the
 * driver and the chip attacher. Production passes the real Playwright Page (structurally compatible);
 * tests pass a recording fake.
 */

/** Waits and limits (Flow spec appendix B; the ones marked "own" are not in the spec, verify in Task 11). */
export const PROJECT_NAVIGATION_TIMEOUT_MS = 45_000;
export const EDITOR_VISIBLE_TIMEOUT_MS = 30_000;
export const SEND_BUTTON_TIMEOUT_MS = 15_000;
export const FILE_CHOOSER_TIMEOUT_MS = 15_000;
/**
 * One reference upload must be done within ~20–25 s (appendix B): a `maseQ` started after the file was set has
 * returned, no `maseQ` is pending and the card no longer shows "Uploading". B2 measured ~7–8 s for one file.
 */
export const UPLOAD_WAIT_TIMEOUT_MS = 25_000;
/** All chip uploads settled: ~20–25 s at a 400 ms beat, then ~1 s rest (appendix B). */
export const UPLOADS_SETTLED_TIMEOUT_MS = 25_000;
export const UPLOAD_POLL_MS = 400;
export const UPLOAD_SETTLE_MS = 1_000;
/**
 * Rest after pasting the prompt, jittered ±25%. Copied from the older tool that ran without flags
 * (`jitter(850)` right after its paste); our earlier plain action pause was about half of it.
 */
export const PASTE_SETTLE_MS = 850;
/** Already on the right Project: let the UI settle instead of reloading (spec 7.1). */
export const PROJECT_SETTLE_MS = 2_500;
/** Own: base pause between two UI actions, jittered ±25% (spec 10.1 gives no base value). */
export const ACTION_PAUSE_MS = 400;
/** Own: polls (one `UPLOAD_POLL_MS` beat each, about 4 s) the Flow home gets to show its Projects / Quick Flows tabs after loading. */
export const HOME_TABS_POLLS = 10;
/** Own: how long one click on a known control may take before it counts as missing. */
export const UI_CONTROL_TIMEOUT_MS = 10_000;
/** Close / Back / Done clicks per clearing pass, and Escape presses per overlay pass (spec 7.3, 10.5). */
export const MAX_DRAWER_CLOSE_CLICKS = 2;
export const MAX_ESCAPE_PRESSES = 2;
/** Own: how long the prompt chip count may take to reach the expected value (after a card click or Clear prompt). */
export const CHIP_COUNT_TIMEOUT_MS = 5_000;
/**
 * Own: how long a card click gets to add the chip by itself before the detail panel's "Add to prompt" is used.
 * Real run B4: when the panel is shown the click only selects the card, so waiting the full timeout wasted ~5 s per image.
 */
export const CARD_CLICK_CHIP_GRACE_MS = 1_500;
/** Own: after a failed click, how long a closing control (e.g. the Agent chat's Close) may take to disappear. */
export const VANISH_GRACE_MS = 1_600;

export const ESCAPE_KEY = "Escape";
export const SELECT_ALL_KEY = "Control+A";
export const BACKSPACE_KEY = "Backspace";

export type WaitState = "attached" | "detached" | "visible" | "hidden";

export interface DriverLocator {
  first(): DriverLocator;
  count(): Promise<number>;
  isVisible(): Promise<boolean>;
  isEnabled(): Promise<boolean>;
  click(options?: { timeout?: number }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  inputValue(options?: { timeout?: number }): Promise<string>;
  waitFor(options: { state: WaitState; timeout: number }): Promise<void>;
}

export interface DriverFileChooser {
  /** An absolute path of a real file, like the older tool did (`setFiles([absolutePath])`). */
  setFiles(files: string): Promise<void>;
}

export interface DriverPage {
  url(): string;
  /** Activates the tab (and its window) so Flow sees a visible, focused page. */
  bringToFront(): Promise<void>;
  goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<unknown>;
  waitForURL(url: (url: URL) => boolean, options: { timeout: number }): Promise<void>;
  locator(selector: string): DriverLocator;
  keyboard: {
    press(key: string): Promise<void>;
    type(text: string): Promise<void>;
  };
  waitForEvent(event: "filechooser", options: { timeout: number }): Promise<DriverFileChooser>;
  evaluate<R, A>(script: (arg: A) => R, arg: A): Promise<R>;
}

export interface UiTiming {
  sleep(ms: number): Promise<void>;
  random(): number;
}

/** Small UI steps every operation is built from. Stateless apart from the page and timing it is given. */
export class UiActions {
  constructor(
    readonly page: DriverPage,
    private readonly timing: UiTiming,
  ) {}

  /** A jittered rest between actions (spec 10.1). */
  pause(baseMs: number = ACTION_PAUSE_MS): Promise<void> {
    return this.timing.sleep(jitter(baseMs, this.timing.random));
  }

  /** A fixed polling beat (not an action pause, so not jittered). */
  poll(ms: number = UPLOAD_POLL_MS): Promise<void> {
    return this.timing.sleep(ms);
  }

  isVisible(selector: string): Promise<boolean> {
    return this.page.locator(selector).first().isVisible();
  }

  /** Clicks a control that must exist; a missing one becomes a Vietnamese UI_CONTROL_MISSING error. */
  async click(selector: string, controlVi: string): Promise<void> {
    try {
      await this.page.locator(selector).first().click({ timeout: UI_CONTROL_TIMEOUT_MS });
    } catch {
      throw driverErrors.uiControlMissing(controlVi, UI_CONTROL_TIMEOUT_MS);
    }
    await this.pause();
  }

  /**
   * Clicks only when visible; returns whether it clicked. A control that vanishes during the click counts as not
   * clicked: the Agent trial (run 05:05) saw the chat panel's Close button detach mid-click while the panel closed.
   * A control that stays visible but cannot be clicked is a Vietnamese UI_CONTROL_MISSING error.
   */
  async clickIfVisible(selector: string, controlVi: string): Promise<boolean> {
    if (!(await this.isVisible(selector))) {
      return false;
    }
    try {
      await this.page.locator(selector).first().click({ timeout: UI_CONTROL_TIMEOUT_MS });
    } catch {
      if (await this.waitGone(selector)) {
        return false;
      }
      throw driverErrors.uiControlMissing(controlVi, UI_CONTROL_TIMEOUT_MS);
    }
    await this.pause();
    return true;
  }

  /** True once the control is no longer visible, polled for at most VANISH_GRACE_MS. */
  private async waitGone(selector: string): Promise<boolean> {
    const polls = Math.ceil(VANISH_GRACE_MS / UPLOAD_POLL_MS);
    for (let poll = 0; poll < polls; poll += 1) {
      await this.poll();
      if (!(await this.isVisible(selector))) {
        return true;
      }
    }
    return false;
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key);
    await this.pause();
  }

  /** Escape at most twice while an overlay pane is still shown (Angular stacks two layers, spec 7.3). */
  async closeOverlays(): Promise<void> {
    for (let pressed = 0; pressed < MAX_ESCAPE_PRESSES; pressed += 1) {
      if (!(await this.isVisible(FLOW_SELECTORS.overlayPane))) {
        return;
      }
      await this.press(ESCAPE_KEY);
    }
  }

  /** Spec 10.5: Close / Back / Done of an open drawer at most twice, then Escape at most twice. */
  async releaseUi(): Promise<void> {
    for (let clicked = 0; clicked < MAX_DRAWER_CLOSE_CLICKS; clicked += 1) {
      if (!(await this.clickIfVisible(FLOW_SELECTORS.drawerCloseButton, "nút Close / Back / Done"))) {
        break;
      }
    }
    await this.closeOverlays();
  }

  /** Spec 8.5, before every chip and before pasting. */
  async moveCursorToEnd(): Promise<void> {
    if (!(await this.page.evaluate(moveCursorToEnd, FLOW_SELECTORS.editor))) {
      throw driverErrors.editorNotFound();
    }
  }

  /** Waits for the editor; a missing one becomes EDITOR_NOT_FOUND. */
  async waitForEditor(timeoutMs: number = EDITOR_VISIBLE_TIMEOUT_MS): Promise<void> {
    try {
      await this.page.locator(FLOW_SELECTORS.editor).first().waitFor({ state: "visible", timeout: timeoutMs });
    } catch {
      throw driverErrors.editorNotFound(timeoutMs);
    }
  }
}
