import { describe, expect, it } from "vitest";
import { IMAGE_REVIEW_BUTTONS, KEYBOARD_ROW_SIZE, approvalKeyboard, promptKeyboard } from "../src/logic/approvals.js";

const waiting = (overrides: Record<string, unknown> = {}) => ({
  approval_id: "img00001",
  sku: "H0372",
  stage: "images",
  state: "waiting",
  created_at: "2026-12-02T10:00:00Z",
  ...overrides,
});

describe("approvalKeyboard (TSK-2): the keyboard request_approval sends, rebuilt", () => {
  it("lays the buttons out in rows of 3 with callback data a:<approval_id>:<choice>", () => {
    expect(KEYBOARD_ROW_SIZE).toBe(3);
    const rows = approvalKeyboard("abcd1234", [
      { label: "A", choice: "a" },
      { label: "B", choice: "b" },
      { label: "C", choice: "c" },
      { label: "D", choice: "d" },
    ]);
    expect(rows).toEqual([
      [
        { text: "A", callback_data: "a:abcd1234:a" },
        { text: "B", callback_data: "a:abcd1234:b" },
        { text: "C", callback_data: "a:abcd1234:c" },
      ],
      [{ text: "D", callback_data: "a:abcd1234:d" }],
    ]);
    expect(approvalKeyboard("abcd1234", [])).toEqual([]);
  });

  it("the image review buttons are the ones image_generation sends (same labels, same order)", () => {
    expect(IMAGE_REVIEW_BUTTONS.map((b) => [b.label, b.choice])).toEqual([
      ["Duyệt", "ok"],
      ["Góp ý", "fb"],
      ["Làm lại cả bộ", "redo"],
      ["Lấy prompt", "prompt"],
    ]);
  });
});

describe("promptKeyboard (TSK-2): the keyboard a typed /prompt repeats", () => {
  it("is the image review keyboard of the SKU's newest waiting set 01 approval", () => {
    const rows = [
      waiting({ approval_id: "old00001", created_at: "2026-12-01T10:00:00Z" }),
      waiting({ approval_id: "new00001", created_at: "2026-12-02T11:00:00Z" }),
    ];
    const picked = promptKeyboard({ sku: "h0372", rows });
    expect(picked?.approval_id).toBe("new00001");
    expect(picked?.buttons).toEqual(approvalKeyboard("new00001", IMAGE_REVIEW_BUTTONS));
  });

  it("is null when no set 01 approval of the SKU waits for a button (answered, expired, awaiting text, other SKU, other stage)", () => {
    const rows = [
      waiting({ state: "answered" }),
      waiting({ state: "expired" }),
      waiting({ state: "awaiting_text:fb:12" }),
      waiting({ sku: "GF393" }),
      waiting({ stage: "images_set_02" }),
      waiting({ stage: "content" }),
      waiting({ approval_id: "" }),
    ];
    expect(promptKeyboard({ sku: "H0372", rows })).toBeNull();
    expect(promptKeyboard({ sku: "H0372", rows: [] })).toBeNull();
  });

  it("skips an approval id that cannot be used in callback data", () => {
    expect(promptKeyboard({ sku: "H0372", rows: [waiting({ approval_id: "BAD ID" })] })).toBeNull();
  });
});
