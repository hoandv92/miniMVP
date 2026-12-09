/**
 * The ONLY place that knows Flow's DOM (Flow spec appendix A, trap B8).
 * When Flow changes its UI, this file is the one to patch.
 *
 * Alternatives for one purpose are joined into a Playwright selector list ("a, b"), so a locator matches
 * whichever variant the current Flow build renders. `:visible` is added where the first match in DOM order
 * could be a hidden twin of the control we want.
 *
 * Real Flow (English UI): Stage A, B1 and B2 (2026-11-19) checked the editor, Send, Settings, Ingredients, Upload media,
 * Search assets, asset cards, the detail panel's "Add to prompt" and the prompt chips; see docs/runbook/flow-trial.md
 * for what is still unverified.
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
  // Real Flow 2026-11-20 (seed 20261119-040043.030000-production): replaced `button.agent-mode-chip` with
  // `<flow-agent-mode-switch><button class="mat-mdc-tooltip-trigger switch" aria-pressed="false" aria-label="Flow Agent">`,
  // adding `.checked` and `aria-pressed="true"` when Agent Mode is on. `agentModeActive` stays plain CSS because
  // page scripts pass it to `document.querySelectorAll`.
  agentModeChip: anyOf(
    "button.agent-mode-chip:visible",
    'flow-agent-mode-switch button[aria-label="Flow Agent"]:visible',
    "flow-agent-mode-switch button.switch:visible",
  ),
  agentModeActive: anyOf(
    "button.agent-mode-chip.agent-mode-chip-checked",
    'button.agent-mode-chip[aria-pressed="true"]',
    "flow-agent-mode-switch button.switch.checked",
    'flow-agent-mode-switch button[aria-pressed="true"]',
  ),
  agentChatClose: 'button.header-action[aria-label="Close"]:visible',
  settingsTrigger: anyOf('button[aria-label="Settings trigger"]:visible', "button.settings-trigger-button:visible"),
  modelFamilyButton: 'button[aria-label="Select model family"]',
  /**
   * Flow UI of 2026-12-04 (probe, H0414): the aspect ratio is a menu trigger "Aspect ratio: 3:4" in the Settings
   * overlay; its items are `menuitemradio` such as "3:4 Portrait". The older toggle row is still tried when it is absent.
   */
  aspectRatioMenuTrigger: anyOf("button.aspect-ratio-menu-trigger:visible", 'button[aria-label^="Aspect ratio"]:visible'),
  ingredientsButton: anyOf(
    'button[aria-label="Add ingredients to the prompt box"]:visible',
    'button.empty-chip:has-text("Start"):visible',
  ),
  // Real Flow 2026-11-19: an EMPTY Project shows an empty-state popover whose upload control is an icon button with
  // only aria-label "Upload media" and whose search box says "Search"; scoped to the overlay so nothing on the page
  // behind it can match.
  uploadMediaButton: anyOf(
    "button.sidebar-upload-btn:visible",
    'button:has-text("Upload media"):visible',
    '.cdk-overlay-container button[aria-label="Upload media"]:visible',
  ),
  searchAssets: anyOf('input[placeholder="Search assets"]', '.cdk-overlay-container input[placeholder="Search"]'),
  /**
   * Asset cards of the Project library. Plain CSS: a page script reads each card's text once (file name and the
   * "Uploading" label, B2) instead of asking Playwright twice.
   */
  assetCard: "button.asset-item",
  /** The selected card (Flow pre-selects the first one; after an upload, the uploaded one). Plain CSS. */
  activeAssetCard: "button.asset-item.asset-item-active",
  /**
   * Detail panel button of the active card. B1 found no such step for a card that was already uploaded (the card
   * click adds the chip), but B2 showed the panel with this button right after an upload, so it is kept as the
   * fallback when a card click adds no chip.
   */
  addToPromptButton: "button.detail-add-to-prompt-btn:visible",
  /**
   * Reference chips of the prompt box (B1): `div.prompt-top-row > flow-ingredient-bar > div.ingredient-bar-container >
   * flow-ingredient-chip > button.chip-container[aria-label="Ingredient"]`, OUTSIDE the ProseMirror editor.
   * Plain CSS: counted by a page script that also checks the chip has a size.
   */
  promptChip: "flow-ingredient-bar button.chip-container",
  /** The chip's image (`alt="Ingredient image"`, src `…/asb/<token>=s512-rw`, B2). Plain CSS, inside one chip. */
  promptChipImage: "img",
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
  /*
   * Agent Batch (spec 8, appendix A). Copied from the older tool's agent helpers; used by the Agent trial (20/20 on the
   * real Flow, docs/runbook/flow-trial.md) and by the production driver (driver/agent.ts) since P1 Task 14.
   */
  /** Plain CSS twins of `editor` / `sendButton` for page scripts (no `:visible`): the Agent panel may add a second composer. */
  editorCss: 'div.ProseMirror[contenteditable="true"]',
  sendButtonCss: anyOf("button.generate-icon-button", 'button[aria-label="Start generation"]', 'button[aria-label="Send"]'),
  /** "See all" under an Agent turn whose images are collapsed. */
  agentExpandButton: anyOf("button.expand-button:visible", 'button:has-text("See all"):visible'),
  /** Agent plan confirmation ("Confirm before generating"). Clicked only after Send. */
  agentConfirmButton: anyOf(
    'button:has-text("Confirm"):visible',
    'button:has-text("Proceed"):visible',
    'button:has-text("Generate all"):visible',
  ),
  /** Result images in the page (plain CSS for a page script); chip thumbnails and loading tiles are skipped by class. */
  resultImage: anyOf("img.image", "img.image-thumbnail"),
  /** Every image of the page: pre-Send snapshot of what already exists (spec 9.1 `beforeImageKeys`). */
  anyImage: "img",
  /*
   * 2K upscale (FLW-8). Read-only probe on the real Flow, 2026-11-19 (Project H0358): a grid tile is
   * `flow-grid-tile-container[role=group] … flow-image-tile > div.container > img.image[data-media-id=<mediaId>]`, and
   * `data-media-id` equals the `flowMediaIds` the runner stores in manifest.json (24/24 ids of the five latest H0358 jobs were on the grid). Clicking
   * a tile opens the detail view at `/project/<id>/edit/<editId>` (editId is NOT the mediaId). Its header has
   * `button[aria-label="Download media"][aria-haspopup="menu"]`; the menu (`div.mat-mdc-menu-panel.flow-menu-panel`)
   * holds three `button[role=menuitem]`, each `span.label` + `span.caption`: "1K"/"Original size", "2K"/"Upscaled",
   * "4K"/"Upscaled". Opening the menu sent no generation request; the 2K item itself was NOT clicked in the probe.
   */
  /** Every image tile that carries a media id (plain CSS: a page script scrolls the last one into view). */
  tileImage: "img[data-media-id]",
  /** Opens the size menu of the detail view; the button itself downloads nothing. */
  downloadMediaButton: 'button[aria-label="Download media"][aria-haspopup="menu"]:visible',
  /** Leaves the detail view when Escape did not. */
  detailBackButton: 'button[aria-label="Back button to go to previous page"]:visible',
} as const;

export type FlowSelectorName = keyof typeof FLOW_SELECTORS;

/** Visible text Flow shows; matched as text, not as selectors. */
export const FLOW_TEXT = {
  /** DOM banner of the "unusual activity" flag (appendix A). Compared case-sensitively against `body.innerText`. */
  unusualActivity: "We noticed some unusual activity",
  /** Settings tab for still images. */
  imageTab: "Image",
  /** Label on an asset card while its file is uploading (B2: shown next to the file name from the first moment). */
  uploading: "Uploading",
  /** Class of a prompt chip's thumbnail image; never a result (spec 8.4 step 6). */
  chipImageClass: "chip-image",
  /** Class of a result tile that is still being generated (spec 8.4 step 6). */
  loadingClass: "loading",
  /**
   * Generic Agent chat failures (FLW-1 amended 2026-11-19), matched case-insensitively in the page's visible text and
   * counted against a pre-Send baseline. Trial 2 showed the first one ("Something went wrong. Please try again.") as
   * the only trace of a dead batch; the other two are the usual wordings of the same generic failure (not seen yet).
   */
  agentChatSomethingWrong: "Something went wrong",
  agentChatErrorOccurred: "An error occurred",
  agentChatUnexpectedError: "An unexpected error occurred",
  /** Label and caption of the 2K item in the detail view's "Download media" menu (probe 2026-11-19). */
  twoKLabel: "2K",
  upscaledCaption: "Upscaled",
  /** Path segment of the image detail view: `/project/<id>/edit/<editId>`. */
  detailPathSegment: "/edit/",
} as const;

/**
 * Text patterns, as `{source, flags}` so a page script can rebuild them (RegExp objects do not cross `evaluate`).
 * Agent completion sentence (appendix A); counted against a pre-Send baseline. The unusual-activity sentence is counted
 * case-insensitively for the Agent baseline, as the older tool did.
 */
export const FLOW_PATTERNS = {
  agentCompletion: { source: "I(?:'ve|\\s+have)\\s+generated\\s+(?:\\d+|the\\s+requested)\\s+[^\\n]*image", flags: "gi" },
  unusualActivity: { source: "We noticed some unusual activity", flags: "gi" },
} as const;

/** Parameterized selectors. Each output is a selector-table entry by construction. */
export const flowSelector = {
  /** A toggle inside the Settings overlay: "Image", an aspect ratio such as "3:4", or "x2". */
  settingsToggle: (label: string): string =>
    `.cdk-overlay-container button.mat-button-toggle-button:has-text(${quoted(label)})`,
  /** Image-count toggle label for `n` images per shot. */
  imageCountLabel: (count: number): string => `x${count}`,
  modelMenuItem: (model: string): string => `[role="menuitem"]:has-text(${quoted(model)})`,
  /** An item of the open Aspect ratio menu, e.g. "3:4" matches "3:4 Portrait". */
  aspectRatioMenuItem: (ratio: string): string => `.cdk-overlay-container [role="menuitemradio"]:has-text(${quoted(ratio)})`,
  /** An asset tile in the Project library, found by its (content-hashed) file name. */
  assetByName: (fileName: string): string => `${FLOW_SELECTORS.assetCard}:has-text(${quoted(fileName)})`,
  /** One grid tile by its media id. The caller checks the id format first (no selector injection). */
  tileByMediaId: (mediaId: string): string => `img[data-media-id=${quoted(mediaId)}]`,
  /**
   * An item of the open "Download media" menu by its exact label and caption, e.g. "2K" + "Upscaled". `:text-is` is
   * exact, so "2K" never matches "1K" or "4K".
   */
  downloadSizeItem: (label: string, caption: string): string =>
    `.cdk-overlay-container [role="menuitem"]:has(.label:text-is(${quoted(label)})):has(.caption:has-text(${quoted(caption)})):visible`,
} as const;
