/**
 * The ONLY place that knows Flow's DOM (Flow spec appendix A, trap B8).
 * When Flow changes its UI, this file is the one to patch.
 *
 * Alternatives for one purpose are joined into a Playwright selector list ("a, b"), so a locator matches
 * whichever variant the current Flow build renders. `:visible` is added where the first match in DOM order
 * could be a hidden twin of the control we want.
 *
 * Real Flow (English UI): Stage A and B1 (2026-11-19) checked the editor, Send, Settings, Ingredients, Upload media,
 * Search assets, asset cards and the prompt chips; see docs/runbook/flow-trial.md for what is still unverified.
 */

/** Joins alternatives into one Playwright selector list. */
function anyOf(...alternatives: readonly string[]): string {
  return alternatives.join(", ");
}

/** A quoted Playwright text argument, e.g. `"3:4"`. JSON escaping is valid CSS string escaping. */
function quoted(text: string): string {
  return JSON.stringify(text);
}

export const FLOW_SELECTORS = {
  /** Prompt editor. Plain CSS (no Playwright pseudo-classes): page scripts pass it to `querySelector`. */
  editor: anyOf('div.ProseMirror[aria-label="What do you want to create?"]', 'div.ProseMirror[contenteditable="true"]'),
  sendButton: anyOf(
    "button.generate-icon-button:visible",
    'button[aria-label="Start generation"]:visible',
    'button[aria-label="Send"]:visible',
  ),
  agentModeChip: "button.agent-mode-chip",
  agentModeActive: anyOf("button.agent-mode-chip.agent-mode-chip-checked", 'button.agent-mode-chip[aria-pressed="true"]'),
  agentChatClose: 'button.header-action[aria-label="Close"]:visible',
  settingsTrigger: anyOf('button[aria-label="Settings trigger"]:visible', "button.settings-trigger-button:visible"),
  modelFamilyButton: 'button[aria-label="Select model family"]',
  ingredientsButton: anyOf(
    'button[aria-label="Add ingredients to the prompt box"]:visible',
    'button.empty-chip:has-text("Start"):visible',
  ),
  uploadMediaButton: anyOf("button.sidebar-upload-btn:visible", 'button:has-text("Upload media"):visible'),
  searchAssets: 'input[placeholder="Search assets"]',
  uploadingText: "text=Uploading",
  /**
   * Reference chips of the prompt box (B1): `div.prompt-top-row > flow-ingredient-bar > div.ingredient-bar-container >
   * flow-ingredient-chip > button.chip-container[aria-label="Ingredient"]`, OUTSIDE the ProseMirror editor.
   * Plain CSS: counted by a page script that also checks the chip has a size.
   */
  promptChip: "flow-ingredient-bar button.chip-container",
  chipSpinner: ".chip-container mat-progress-spinner",
  clearPrompt: 'button.clear-button[aria-label="Clear prompt"]',
  newProjectButton: anyOf("button.new-project-button:visible", 'button:has-text("New project"):visible'),
  cookieButton: "#glue-cookie-notification-bar-1 button",
  overlayPane: ".cdk-overlay-pane:visible",
  drawerCloseButton: anyOf(
    'button[aria-label="Close"]:visible',
    'button[aria-label="Back"]:visible',
    'button.done-button:has-text("Done"):visible',
  ),
} as const;

export type FlowSelectorName = keyof typeof FLOW_SELECTORS;

/** Visible text Flow shows; matched as text, not as selectors. */
export const FLOW_TEXT = {
  /** DOM banner of the "unusual activity" flag (appendix A). Compared case-sensitively against `body.innerText`. */
  unusualActivity: "We noticed some unusual activity",
  /** Settings tab for still images. */
  imageTab: "Image",
} as const;

/** Parameterized selectors. Each output is a selector-table entry by construction. */
export const flowSelector = {
  /** A toggle inside the Settings overlay: "Image", an aspect ratio such as "3:4", or "x2". */
  settingsToggle: (label: string): string =>
    `.cdk-overlay-container button.mat-button-toggle-button:has-text(${quoted(label)})`,
  /** Image-count toggle label for `n` images per shot. */
  imageCountLabel: (count: number): string => `x${count}`,
  modelMenuItem: (model: string): string => `[role="menuitem"]:has-text(${quoted(model)})`,
  /** An asset tile in the Project library, found by its (content-hashed) file name. */
  assetByName: (fileName: string): string => `button.asset-item:has-text(${quoted(fileName)})`,
} as const;
