import { describe, expect, it } from "vitest";
import { FLOW_SELECTORS } from "../../src/flow/driver/selectors.js";

const alternatives = (selector: string) => selector.split(",").map((part) => part.trim());

// Real Flow, 2026-11-19 (browser profile used by the older tool): on an EMPTY Project the Ingredients popover shows an
// empty-state layout whose upload control is an icon button with only aria-label "Upload media" (no
// `sidebar-upload-btn` class, no text) and whose search box has placeholder "Search". Once the Project holds an asset
// the popover shows the usual layout. The driver must find both, or every first shot on a new Project fails.
describe("selectors cover both Ingredients layouts", () => {
  it("upload control: usual layout and empty-state icon button", () => {
    const parts = alternatives(FLOW_SELECTORS.uploadMediaButton);
    expect(parts).toContain("button.sidebar-upload-btn:visible");
    expect(parts).toContain('.cdk-overlay-container button[aria-label="Upload media"]:visible');
  });

  it("search box: usual and empty-state placeholders", () => {
    const parts = alternatives(FLOW_SELECTORS.searchAssets);
    expect(parts).toContain('input[placeholder="Search assets"]');
    expect(parts).toContain('.cdk-overlay-container input[placeholder="Search"]');
  });
});

// Real Flow, 2026-11-20 (seed 20261119-040043.030000-production): replaced `button.agent-mode-chip` with
// `<flow-agent-mode-switch><button class="mat-mdc-tooltip-trigger switch" aria-pressed="false" aria-label="Flow Agent">`,
// flipping to `class="... switch checked" aria-pressed="true"` when Agent Mode is on.
describe("selectors cover both Agent Mode toggle layouts", () => {
  it("Agent Mode toggle control: legacy chip and flow-agent-mode-switch button", () => {
    const parts = alternatives(FLOW_SELECTORS.agentModeChip);
    expect(parts).toContain("button.agent-mode-chip:visible");
    expect(parts).toContain('flow-agent-mode-switch button[aria-label="Flow Agent"]:visible');
    expect(parts).toContain("flow-agent-mode-switch button.switch:visible");
  });

  it("Agent Mode active state: legacy chip and flow-agent-mode-switch checked/aria-pressed in plain CSS", () => {
    const parts = alternatives(FLOW_SELECTORS.agentModeActive);
    expect(parts).toContain("button.agent-mode-chip.agent-mode-chip-checked");
    expect(parts).toContain('button.agent-mode-chip[aria-pressed="true"]');
    expect(parts).toContain("flow-agent-mode-switch button.switch.checked");
    expect(parts).toContain('flow-agent-mode-switch button[aria-pressed="true"]');
    for (const part of parts) {
      expect(part).not.toMatch(/:visible|:has-text|:text-is/);
    }
  });
});
