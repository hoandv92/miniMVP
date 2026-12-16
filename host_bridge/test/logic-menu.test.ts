import { describe, expect, it } from "vitest";
import {
  classifyText,
  decodeMenuCallback,
  encodeMenuCallback,
  IDEA_PROMPT_IMAGES,
  IDEA_PROMPT_WRITE,
  ideaPromptText,
  MENU_KEYBOARD,
  MenuAction,
  MenuButton,
  MenuSection,
  skuPromptText,
} from "../src/logic/menu.js";

describe("menu keyboard", () => {
  it("is 2 rows of 3 with the six labels in order", () => {
    expect(MENU_KEYBOARD).toEqual([
      ["📋 Bảng việc", "📥 Nhập SKU", "📦 Sản phẩm"],
      ["🖼 Hình ảnh", "✍️ Viết bài", "🚀 Đăng & QC"],
    ]);
  });
});

describe("classifyText", () => {
  it("recognises every button label, ignoring outer spaces", () => {
    for (const button of Object.values(MenuButton)) {
      expect(classifyText(`  ${button} `)).toEqual({ kind: "menu_button", button });
    }
  });

  it("treats a label that differs by one character as ordinary text", () => {
    expect(classifyText("📋 Bảng việc.")).toEqual({ kind: "other" });
    expect(classifyText("Bảng việc")).toEqual({ kind: "other" });
  });

  it("reads an idea reply from the replied question", () => {
    expect(classifyText("  bãi biển \n hoàng hôn ", ideaPromptText(IDEA_PROMPT_IMAGES, "h0422"))).toEqual({
      kind: "idea_reply",
      command: "images",
      sku: "H0422",
      idea: "bãi biển hoàng hôn",
    });
    expect(classifyText("giá tốt", ideaPromptText(IDEA_PROMPT_WRITE, "H0422"))).toEqual({
      kind: "idea_reply",
      command: "write",
      sku: "H0422",
      idea: "giá tốt",
    });
  });

  it("reads a typed SKU from the SKU question", () => {
    expect(classifyText(" h0399 ", skuPromptText(MenuSection.IMAGES))).toEqual({ kind: "sku_reply", section: MenuSection.IMAGES, sku: "H0399" });
  });

  it("gives a button label priority over a replied question", () => {
    expect(classifyText(MenuButton.BOARD, ideaPromptText(IDEA_PROMPT_IMAGES, "H0422"))).toEqual({ kind: "menu_button", button: MenuButton.BOARD });
  });

  it("is ordinary text when the reply is to another message, or the answer is a command or empty", () => {
    expect(classifyText("abc", "Tin khác")).toEqual({ kind: "other" });
    expect(classifyText("abc")).toEqual({ kind: "other" });
    expect(classifyText("/status H0422", ideaPromptText(IDEA_PROMPT_IMAGES, "H0422"))).toEqual({ kind: "other" });
    expect(classifyText("   ", ideaPromptText(IDEA_PROMPT_IMAGES, "H0422"))).toEqual({ kind: "other" });
    expect(classifyText("x", skuPromptText("unknown" as MenuSection))).toEqual({ kind: "other" });
  });
});

describe("menu callback data", () => {
  it("round-trips an action with arguments", () => {
    const data = encodeMenuCallback(MenuAction.RETRY, "H0422", "images", "2");
    expect(data).toBe("m:retry:H0422:images:2");
    expect(decodeMenuCallback(data)).toEqual({ action: MenuAction.RETRY, args: ["H0422", "images", "2"] });
    expect(decodeMenuCallback(encodeMenuCallback(MenuAction.BOARD))).toEqual({ action: MenuAction.BOARD, args: [] });
  });

  it("refuses data over 64 bytes and arguments with a colon", () => {
    expect(() => encodeMenuCallback(MenuAction.SKU, "A".repeat(70))).toThrow(/64/);
    expect(() => encodeMenuCallback(MenuAction.SKU, "a:b")).toThrow();
  });

  it("returns null for approval data and unknown actions", () => {
    expect(decodeMenuCallback("a:abc:ok")).toBeNull();
    expect(decodeMenuCallback("m:nope")).toBeNull();
    expect(decodeMenuCallback("m:")).toBeNull();
    expect(decodeMenuCallback(`m:sku:${"A".repeat(70)}`)).toBeNull();
  });
});
