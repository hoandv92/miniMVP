import { describe, expect, it } from "vitest";
import { menuRoute, type MenuRouteInput } from "../src/logic/menu-route.js";
import { IDEA_PROMPT_IMAGES, ideaPromptText, MENU_KEYBOARD, MenuButton, MenuSection, skuPromptText } from "../src/logic/menu.js";

const NOW = new Date("2026-12-16T00:00:00Z");
const base = (update: unknown, extra: Partial<MenuRouteInput> = {}): MenuRouteInput => ({
  update,
  tasks: [{ task_id: "H0422-images-01", sku: "H0422", type: "images", run_no: 1, status: "blocked", updated_at: "2026-12-15T00:00:00Z" }],
  approvals: [{ approval_id: "abc", sku: "H0422", stage: "images", state: "waiting", telegram_message_id: 77 }],
  skus: [{ sku: "H0422", name: "Đèn", status: "ready", created_at: "2026-12-15T00:00:00Z" }],
  settings: {},
  ...extra,
});
const run = (input: MenuRouteInput, inbox: string[] = []) => menuRoute(input, async () => inbox, NOW);
const say = (text: string, reply?: string) => ({ message: { message_id: 1, text, ...(reply ? { reply_to_message: { text: reply } } : {}) } });
const press = (data: string, text = "Menu") => ({
  callback_query: { id: "q", data, message: { message_id: 9, text, reply_markup: { inline_keyboard: [[{ text: "Nút", callback_data: data }]] } } },
});
const messages = async (input: MenuRouteInput, inbox?: string[]) => {
  const result = await run(input, inbox);
  if (result.kind !== "menu") throw new Error(`expected menu, got ${result.kind}`);
  return result.messages;
};
const command = async (input: MenuRouteInput) => {
  const result = await run(input);
  return result.kind === "command" ? result.text : null;
};

describe("menu route: typed text", () => {
  it("opens the keyboard on /menu and /start", async () => {
    for (const text of ["/menu", "/start", "/menu@bot"]) {
      expect((await messages(base(say(text))))[0]?.reply_keyboard).toEqual(MENU_KEYBOARD);
    }
  });

  it("answers each button label", async () => {
    expect((await messages(base(say(MenuButton.BOARD))))[0]?.text).toContain("Bảng việc");
    expect((await messages(base(say(MenuButton.INBOX)), ["GF393", "H0422"]))[0]?.buttons?.flat().map((b) => b.callback_data)).toEqual(["m:intake:GF393"]);
    expect((await messages(base(say(MenuButton.INBOX))))[0]?.text).toContain("Không có SKU chờ nhập");
    expect((await messages(base(say(MenuButton.PRODUCTS))))[0]?.buttons?.[0]?.[0]?.callback_data).toBe("m:sku:product:H0422");
    expect((await messages(base(say(MenuButton.POST_ADS))))[0]?.buttons?.[0]?.[0]?.callback_data).toBe("m:sku:postads:H0422");
  });

  it("turns an idea reply into the typed command and a SKU reply into its section", async () => {
    expect(await command(base(say("bãi biển", ideaPromptText(IDEA_PROMPT_IMAGES, "H0422"))))).toBe("/images H0422 bãi biển");
    expect((await messages(base(say("h0422", skuPromptText(MenuSection.PRODUCT)))))[0]?.text).toContain("H0422");
    expect((await messages(base(say("H9999", skuPromptText(MenuSection.IMAGES)))))[0]?.text).toContain("Không có SKU H9999");
  });

  it("gives the menu keyboard back after an answer to a question, which closes the client's reply box", async () => {
    const idea = await run(base(say("bãi biển", ideaPromptText(IDEA_PROMPT_IMAGES, "H0422"))));
    expect(idea).toMatchObject({ kind: "command", keyboard_back: { reply_keyboard: MENU_KEYBOARD } });
    const sku = await messages(base(say("h0422", skuPromptText(MenuSection.PRODUCT))));
    expect(sku.at(-1)?.reply_keyboard).toEqual(MENU_KEYBOARD);
    expect(await run(base(press("m:act:post:H0422")))).not.toHaveProperty("keyboard_back");
  });

  it("turns the verdict buttons into commands and the answer to the fail question into /fail with the reason (KQT-3)", async () => {
    expect(await command(base(press("m:act:win:H0422")))).toBe("/win H0422");
    expect(await command(base(press("m:act:fail:H0422")))).toBe("/fail H0422");
    const answer = await run(base(say("hết hàng,  lỗ 30%", "❌ Lý do fail · H0422")));
    expect(answer).toMatchObject({ kind: "command", text: "/fail H0422 hết hàng, lỗ 30%", keyboard_back: { reply_keyboard: MENU_KEYBOARD } });
    expect(await run(base(say("hết hàng")))).toEqual({ kind: "pass" });
  });

  it("passes ordinary text, other commands and unknown updates to the old flow", async () => {
    expect(await run(base(say("góp ý: sáng hơn")))).toEqual({ kind: "pass" });
    expect(await run(base(say("/status H0422")))).toEqual({ kind: "pass" });
    expect(await run(base({ message: { photo: [] } }))).toEqual({ kind: "pass" });
    expect(await run(base(press("a:abc:ok")))).toEqual({ kind: "pass" });
  });
});

describe("menu route: menu buttons", () => {
  it("strips the pressed keyboard and notes the choice", async () => {
    const result = await run(base(press("m:board", "Bảng cũ")));
    expect(result).toMatchObject({ kind: "menu", pressed: { message_id: 9, text: "Bảng cũ\nĐã chọn: Nút" } });
  });

  it("rewrites actions into typed commands", async () => {
    expect(await command(base(press("m:act:post:H0422")))).toBe("/post H0422");
    expect(await command(base(press("m:intake:GF393")))).toBe("/intake GF393");
    expect(await command(base(press("m:retry:H0422:images:1")))).toBe("/retry H0422 images 1");
    expect(await command(base(press("m:noidea:write:H0422")))).toBe("/write H0422");
  });

  it("asks for an idea or a code with force reply", async () => {
    expect((await messages(base(press("m:idea:images:H0422"))))[0]).toMatchObject({ text: "🖼 Ý tưởng ảnh mới · H0422", force_reply: {} });
    expect((await messages(base(press("m:typesku:write"))))[0]).toMatchObject({ text: "🔎 Gõ mã SKU · write", force_reply: {} });
  });

  it("opens the approval message by replying to it, with a fallback", async () => {
    const [message] = await messages(base(press("m:open:abc")));
    expect(message).toMatchObject({ reply_to_message_id: 77, not_found_text: expect.stringContaining("/status H0422") });
    expect((await messages(base(press("m:open:gone"))))[0]?.text).toContain("không còn");
  });

  it("pages the board and rejects a broken button", async () => {
    expect((await messages(base(press("m:page:1"))))[0]?.text).toContain("Bảng việc");
    expect((await messages(base(press("m:act:nope:H0422"))))[0]?.text).toContain("Nút không hợp lệ");
  });

  it("uses settings values and falls back on bad ones", async () => {
    const input = base(say(MenuButton.PRODUCTS), {
      skus: [1, 2, 3].map((n) => ({ sku: `H000${n}`, created_at: "2026-12-15T00:00:00Z" })),
      tasks: [],
      settings: { menu_sku_list_size: "2", menu_active_days: "x" },
    });
    expect((await messages(input))[0]?.buttons?.[0]).toHaveLength(2);
  });
});
