import { describe, expect, it } from "vitest";
import {
  editedText,
  keyboardOf,
  localResumeUrl,
  MAX_MESSAGE_CHARS,
  parseCallbackData,
  routeCallback,
  StaleReason,
  type RouteCallbackInput,
} from "../src/logic/telegram-callback.js";

const RESUME = "https://n8n.example/webhook-waiting/123?signature=abc";
const LOCAL_RESUME = "http://localhost:5678/webhook-waiting/123?signature=abc";
const CHAT = "555";

function approval(over: Record<string, unknown> = {}) {
  return { approval_id: "ap1", sku: "a0123", stage: "images", state: "waiting", resume_url: RESUME, created_at: "2026-12-10T00:00:00Z", ...over };
}

function input(over: Partial<RouteCallbackInput> & { data?: string; approvalRow?: Record<string, unknown> | null; message?: object } = {}): RouteCallbackInput {
  const { data, approvalRow, message, ...rest } = over;
  const row = approvalRow === undefined ? approval() : approvalRow;
  return {
    update_id: 900,
    query: {
      id: "cb1",
      data: data ?? "a:ap1:ok",
      message: (message as never) ?? {
        message_id: 77,
        text: "Duyệt ảnh <1>",
        reply_markup: { inline_keyboard: [[{ text: "Duyệt", callback_data: "a:ap1:ok" }, { text: "Góp ý", callback_data: "a:ap1:fb" }], [{ text: "Link", url: "https://x" }]] },
      },
    },
    approvals: row ? [row] : [],
    skus: [{ sku: "A0123", status: "images" }],
    chat_id: CHAT,
    sku_pattern: "^[A-Z][A-Z0-9]{2,15}$",
    ...rest,
  };
}

describe("parseCallbackData", () => {
  it("reads approval id and choice", () => {
    expect(parseCallbackData("a:ap1:ok")).toEqual({ approval_id: "ap1", choice: "ok" });
  });
  it("rejects other shapes", () => {
    expect(parseCallbackData("x:ap1:ok")).toBeNull();
    expect(parseCallbackData("a:AP1:ok")).toBeNull();
    expect(parseCallbackData(undefined)).toBeNull();
  });
});

describe("routeCallback stale (TGL-4)", () => {
  it("invalid button", () => {
    expect(routeCallback(input({ data: "junk" }))).toMatchObject({ action: "stale", notice_text: StaleReason.Invalid, callback_query_id: "cb1" });
  });
  it("approval not found", () => {
    expect(routeCallback(input({ approvalRow: null }))).toMatchObject({ action: "stale", notice_text: StaleReason.NotFound });
  });
  it("expired", () => {
    expect(routeCallback(input({ approvalRow: approval({ state: "expired" }) }))).toMatchObject({ action: "stale", notice_text: StaleReason.Expired });
  });
  it("already handled (answered or awaiting text)", () => {
    expect(routeCallback(input({ approvalRow: approval({ state: "answered" }) }))).toMatchObject({ notice_text: StaleReason.Handled });
    expect(routeCallback(input({ approvalRow: approval({ state: "awaiting_text:fb:5" }) }))).toMatchObject({ notice_text: StaleReason.Handled });
  });
  it("unusable resume_url", () => {
    expect(routeCallback(input({ approvalRow: approval({ resume_url: "http://x/other" }) }))).toMatchObject({ action: "stale", notice_text: StaleReason.BadResumeUrl });
  });
});

describe("routeCallback resume / ask", () => {
  it("a plain choice resumes the approval", () => {
    const route = routeCallback(input());
    expect(route).toMatchObject({
      action: "resume",
      approval_id: "ap1",
      choice: "ok",
      resume_url: LOCAL_RESUME,
      chat_id: CHAT,
      message_id: 77,
      new_state: "answered",
      question: "",
    });
    expect(route.edited_text).toBe("Duyệt ảnh &lt;1&gt;\n\n<i>Đã chọn: Duyệt</i>");
  });

  it("Góp ý on image stage asks for per-image notes and waits for text", () => {
    const route = routeCallback(input({ data: "a:ap1:fb" }));
    expect(route).toMatchObject({ action: "ask", choice: "fb", new_state: "awaiting_text:fb:900" });
    expect(String(route.question)).toContain("Gõ góp ý theo từng ảnh");
  });

  it("content stage asks for rewrite notes", () => {
    const route = routeCallback(input({ data: "a:ap1:fb", approvalRow: approval({ stage: "content" }) }));
    expect(String(route.question)).toContain("Gõ góp ý cho lần viết lại");
  });

  it("image set and post names go in the question", () => {
    const set = routeCallback(input({ data: "a:ap1:fb", approvalRow: approval({ stage: "images_set_03" }) }));
    expect(String(set.question)).toMatch(/^a0123 · bộ ảnh 03: /);
    const post = routeCallback(input({ data: "a:ap1:fb", approvalRow: approval({ stage: "content_post_02" }) }));
    expect(String(post.question)).toMatch(/^a0123 · bài 02: Gõ góp ý cho lần viết lại/);
  });

  it("intake_info buttons ask their own questions", () => {
    const route = routeCallback(input({ data: "a:ap1:price", approvalRow: approval({ stage: "intake_info" }) }));
    expect(String(route.question)).toContain("Gõ giá bán bằng USD");
    expect(String(route.question)).toContain("nhập SKU");
  });

  it("falls back to the choice when the button label is unknown", () => {
    const route = routeCallback(input({ data: "a:ap1:zz", message: { message_id: 1, text: "x" } }));
    expect(route.edited_text).toContain("Đã chọn: zz");
  });
});

describe("routeCallback double press (TGL-5)", () => {
  it("the second press of the same button is stale once the state was written", () => {
    const first = routeCallback(input());
    expect(first.action).toBe("resume");
    // n8n writes new_state before it answers the webhook, so the next update loads the row as answered.
    const second = routeCallback(input({ approvalRow: approval({ state: first.new_state }), update_id: 901 }));
    expect(second).toMatchObject({ action: "stale", notice_text: StaleReason.Handled });
  });
});

describe("routeCallback prompt", () => {
  it("sends the prompts and keeps the keyboard of the pressed message (callback buttons only)", () => {
    const route = routeCallback(input({ data: "a:ap1:prompt", approvalRow: approval({ stage: "images_set_02" }) }));
    expect(route).toMatchObject({ action: "prompt", sku: "a0123", image_no: null, set: 2, chat_id: CHAT, callback_query_id: "cb1" });
    expect(route.buttons).toEqual([
      [
        { text: "Duyệt", callback_data: "a:ap1:ok" },
        { text: "Góp ý", callback_data: "a:ap1:fb" },
      ],
    ]);
  });
  it("set 01 has no `set` field", () => {
    expect(routeCallback(input({ data: "a:ap1:prompt" }))).not.toHaveProperty("set");
  });
});

describe("routeCallback cancel", () => {
  it("asks once, with the confirm buttons of the same approval", () => {
    const route = routeCallback(input({ data: "a:ap1:cancel" }));
    expect(route).toMatchObject({ action: "cancel_ask", confirm_ok: "a:ap1:cancelok", confirm_no: "a:ap1:cancelno", message_id: 77 });
    expect(String(route.confirm_text)).toContain("bộ ảnh 01 của a0123");
    expect(String(route.confirm_text)).toContain("luồng chính của SKU dừng ở bước này");
  });
  it("names run stages, /ads and /intake", () => {
    expect(String(routeCallback(input({ data: "a:ap1:cancel", approvalRow: approval({ stage: "images_set_02" }) })).confirm_text)).toContain("bộ ảnh 02 của a0123");
    expect(String(routeCallback(input({ data: "a:ap1:cancel", approvalRow: approval({ stage: "post_run_02" }) })).confirm_text)).toContain("lượt đăng 02 của a0123");
    expect(String(routeCallback(input({ data: "a:ap1:cancel", approvalRow: approval({ stage: "ads_choice" }) })).confirm_text)).toContain("/ads a0123");
    expect(String(routeCallback(input({ data: "a:ap1:cancel", approvalRow: approval({ stage: "intake_info" }) })).confirm_text)).toContain("nhập SKU a0123 (/intake)");
  });
  it("back keeps the approval waiting", () => {
    const route = routeCallback(input({ data: "a:ap1:cancelno" }));
    expect(route).toMatchObject({ action: "cancel_back" });
    expect(route.edited_text).toContain("Quay lại (lượt duyệt vẫn chờ)");
  });
  it("confirm hands the SKU row and the resume url to the cancel plan", () => {
    const route = routeCallback(input({ data: "a:ap1:cancelok" }));
    expect(route).toMatchObject({ action: "cancel", sku: "A0123", stage: "images", resume_url: LOCAL_RESUME, sku_row: { sku: "A0123", status: "images" }, sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" });
  });
  it("confirm of a SKU without a row passes null", () => {
    expect(routeCallback(input({ data: "a:ap1:cancelok", skus: [] }))).toMatchObject({ action: "cancel", sku_row: null });
  });
  it("a cancel press on an answered approval is stale", () => {
    expect(routeCallback(input({ data: "a:ap1:cancelok", approvalRow: approval({ state: "answered" }) }))).toMatchObject({ action: "stale" });
  });
});

describe("helpers", () => {
  it("localResumeUrl rewrites only the origin", () => {
    expect(localResumeUrl(RESUME)).toBe(LOCAL_RESUME);
    expect(localResumeUrl("http://n8n/other/1")).toBeNull();
    expect(localResumeUrl(null)).toBeNull();
  });
  it("keyboardOf drops link buttons and empty rows", () => {
    expect(keyboardOf({ reply_markup: { inline_keyboard: [[{ text: "L", url: "u" }]] } })).toEqual([]);
    expect(keyboardOf(undefined)).toEqual([]);
  });
  it("editedText stays within the Telegram limit and escapes html", () => {
    const out = editedText("x".repeat(MAX_MESSAGE_CHARS + 500), "Duyệt");
    expect(out.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS + "<i></i>".length);
    expect(out).toContain("…");
    expect(editedText("a<b", "x&y")).toBe("a&lt;b\n\n<i>Đã chọn: x&amp;y</i>");
  });
});
