import { describe, expect, it } from "vitest";
import { checkTelegramVideo, TELEGRAM_VIDEO_MAX_BYTES } from "../src/logic/video.js";
import { createTelegramClient, TelegramError, TelegramErrorCode } from "../src/telegram/client.js";

const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
const base = { caption: "GF393", file_name: "clip.mp4", mime_type: "video/mp4", file_size: 5_000_000, sku_pattern: PATTERN, sku_exists: true };

describe("checkTelegramVideo (VID-1)", () => {
  it("accepts a video whose caption is an existing SKU and keeps a safe file name", () => {
    expect(checkTelegramVideo(base)).toEqual({ ok: true, sku: "GF393", file_name: "clip.mp4" });
    expect(checkTelegramVideo({ ...base, caption: "  gf393 \n" })).toMatchObject({ ok: true, sku: "GF393" });
    expect(checkTelegramVideo({ ...base, file_name: "Video Mẫu <1>.MOV" })).toMatchObject({ ok: true, file_name: "Video_M_u_1_.MOV" });
  });

  it("names the file from the MIME type when Telegram sends no usable name", () => {
    expect(checkTelegramVideo({ ...base, file_name: undefined })).toMatchObject({ ok: true, file_name: "GF393_telegram.mp4" });
    expect(checkTelegramVideo({ ...base, file_name: undefined, mime_type: "video/quicktime" })).toMatchObject({ ok: true, file_name: "GF393_telegram.mov" });
  });

  it.each([
    ["no caption", { caption: "" }, "chú thích"],
    ["a caption that is not a SKU", { caption: "video mới" }, "chú thích"],
    ["an unknown SKU", { sku_exists: false }, "/intake"],
    ["a format other than mp4/mov", { file_name: "clip.avi", mime_type: "video/x-msvideo" }, ".mp4"],
    ["a file above 20 MB", { file_size: TELEGRAM_VIDEO_MAX_BYTES + 1 }, "20 MB"],
  ])("refuses %s with a Vietnamese reason", (_label, change, expected) => {
    const result = checkTelegramVideo({ ...base, ...change });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message_vi).toContain(expected);
  });

  it("tells where to put a video above 20 MB", () => {
    const result = checkTelegramVideo({ ...base, file_size: TELEGRAM_VIDEO_MAX_BYTES + 1 });
    expect(!result.ok && result.message_vi).toContain("D:\\camflow\\sku\\GF393\\video\\");
  });
});

describe("TelegramApi.downloadFile (VID-1)", () => {
  const TOKEN = `123456:${"A".repeat(35)}`;

  it("asks getFile for the path, then downloads the bytes without the token ever leaving the client", async () => {
    const urls: string[] = [];
    const client = createTelegramClient({
      token: TOKEN,
      fetchImpl: async (url) => {
        urls.push(String(url));
        if (String(url).endsWith("/getFile")) {
          return new Response(JSON.stringify({ ok: true, result: { file_id: "F1", file_path: "videos/file_1.mp4", file_size: 3 } }), { status: 200 });
        }
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      },
    });
    const file = await client.downloadFile("F1", 10);
    expect([...file.data]).toEqual([1, 2, 3]);
    expect(urls[1]).toContain("/file/bot");
    expect(urls[1]).toContain("videos/file_1.mp4");
  });

  it("refuses a file above the limit before downloading it, and a failed download never shows the token", async () => {
    let downloads = 0;
    const big = createTelegramClient({
      token: TOKEN,
      fetchImpl: async (url) => {
        if (String(url).endsWith("/getFile")) {
          return new Response(JSON.stringify({ ok: true, result: { file_id: "F1", file_path: "v.mp4", file_size: 99 } }), { status: 200 });
        }
        downloads += 1;
        return new Response(new Uint8Array([1]), { status: 200 });
      },
    });
    const tooBig = (await big.downloadFile("F1", 10).catch((error: unknown) => error)) as TelegramError;
    expect(tooBig.code).toBe(TelegramErrorCode.FileTooBig);
    expect(downloads).toBe(0);

    const broken = createTelegramClient({
      token: TOKEN,
      fetchImpl: async (url) => {
        if (String(url).endsWith("/getFile")) {
          return new Response(JSON.stringify({ ok: true, result: { file_id: "F1", file_path: "v.mp4", file_size: 1 } }), { status: 200 });
        }
        throw new Error(`fetch failed ${String(url)}`);
      },
    });
    const failure = (await broken.downloadFile("F1", 10).catch((error: unknown) => error)) as TelegramError;
    expect(failure).toBeInstanceOf(TelegramError);
    expect(JSON.stringify({ m: failure.message, v: failure.message_vi, a: failure.action_vi })).not.toContain(TOKEN);
  });
});
