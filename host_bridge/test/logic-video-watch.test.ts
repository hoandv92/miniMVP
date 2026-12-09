import { describe, expect, it } from "vitest";
import { campScheduleOfChoice, scheduleChoice, videoChoiceButtons, videoWatchTargets } from "../src/logic/video-watch.js";

const rows = [
  { sku: "GF393", status: "waiting_video" },
  { sku: "H018", status: "waiting_video" },
  { sku: "GM300", status: "ready" },
  { sku: "H013", status: "scheduled" },
];

describe("videoWatchTargets (VID-1)", () => {
  it("the 10-minute run takes every waiting_video SKU without an open approval", () => {
    const open = [{ sku: "H018", stage: "video_choice", state: "waiting" }];
    expect(videoWatchTargets({ source: "schedule", rows, open_approvals: open })).toEqual({ targets: ["GF393"], reply_vi: null });
  });

  it("/video SKU takes a waiting_video or ready SKU and answers otherwise", () => {
    expect(videoWatchTargets({ source: "command", sku: "gm300", rows, open_approvals: [] })).toEqual({ targets: ["GM300"], reply_vi: null });
    expect(videoWatchTargets({ source: "command", sku: "H013", rows, open_approvals: [] }).reply_vi).toContain("scheduled");
    expect(videoWatchTargets({ source: "command", sku: "ZZ999", rows, open_approvals: [] }).reply_vi).toContain("Không có SKU ZZ999");
    expect(videoWatchTargets({ source: "command", sku: "GF393", rows, open_approvals: [{ sku: "GF393", stage: "schedule", state: "waiting" }] }).reply_vi).toContain("đang chờ");
  });

  it("an answered or expired approval does not hold the SKU back", () => {
    const old = [{ sku: "GF393", stage: "schedule", state: "answered" }, { sku: "H018", stage: "video_choice", state: "expired" }];
    expect(videoWatchTargets({ source: "schedule", rows, open_approvals: old }).targets).toEqual(["GF393", "H018"]);
  });
});

describe("videoChoiceButtons", () => {
  it("numbers the choices v1… and shortens long names", () => {
    const buttons = videoChoiceButtons([{ name: "a.mp4" }, { name: `${"x".repeat(60)}.mp4` }]);
    expect(buttons[0]).toEqual({ label: "1. a.mp4", choice: "v1" });
    expect(buttons[1]?.choice).toBe("v2");
    expect(buttons[1]?.label.length).toBeLessThanOrEqual(40);
  });
});

describe("scheduleChoice (SCH-2, ADS-1)", () => {
  const input = {
    sku: "GF393",
    name: "Túi đeo chéo dáng hộp",
    fanpages: ["steelman"],
    video_name: "clip.mp4",
    price: 11,
    now: "2026-11-26T10:07:00+07:00",
    slots: [],
    settings: {},
  };

  it("shows the summary and the post time (always now), and asks only the camp schedule", () => {
    const result = scheduleChoice(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text_vi).toContain("GF393");
    expect(result.text_vi).toContain("Túi đeo chéo dáng hộp");
    expect(result.text_vi).toContain("steelman");
    expect(result.text_vi).toContain("clip.mp4");
    expect(result.text_vi).toContain("$11");
    // Default interval 3 minutes (SCH-2): the next mark after 10:07 is 10:09.
    expect(result.text_vi).toContain("10:09");
    expect(result.text_vi).toContain("Bài đăng ngay");
    expect(result.text_vi).not.toContain("Đăng ngày hôm sau");
    expect(result.text_vi).toContain("lịch camp");
    expect(result.buttons).toEqual([
      { label: "Camp chạy ngay", choice: "now" },
      { label: "Camp 0:05 ngày mai", choice: "next" },
    ]);
  });

  it("reads the camp schedule from a button choice", () => {
    expect(campScheduleOfChoice("now")).toMatchObject({ ok: true, camp_schedule: "now" });
    expect(campScheduleOfChoice(" NEXT ")).toMatchObject({ ok: true, camp_schedule: "tomorrow" });
    expect(campScheduleOfChoice("tomorrow")).toMatchObject({ ok: true, camp_schedule: "tomorrow" });
    expect(campScheduleOfChoice("later")).toMatchObject({ ok: false, error: { code: "CAMP_SCHEDULE_INVALID" } });
  });

  it("passes a schedule error through", () => {
    const result = scheduleChoice({ ...input, settings: { start_time: "25:99" } });
    expect(result.ok).toBe(false);
  });
});
