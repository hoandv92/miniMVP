import { describe, expect, it } from "vitest";
import { decideFlowPoll, FLOW_MAX_POLLS } from "../src/logic/flow-poll.js";

const base = { sku: "A0123", round: 2, job_id: "A0123-r2-1", shots_to_make: [2, 4], poll_count: 1 };
const manifest = (shots: Record<string, unknown>[]) => ({ shots });

describe("decideFlowPoll", () => {
  it("queued or running: wait and ask again", () => {
    expect(decideFlowPoll({ ...base, job: { status: "queued" } })).toEqual({ ok: true, done: false, status: "queued", poll_count: 1 });
    expect(decideFlowPoll({ ...base, poll_count: 5, job: { status: "running" } })).toMatchObject({ ok: true, done: false, status: "running", poll_count: 5 });
  });

  it("gives up after the last allowed poll with a timeout error naming the job", () => {
    const result = decideFlowPoll({ ...base, poll_count: FLOW_MAX_POLLS, job: { status: "running" } });
    expect(result).toMatchObject({ ok: false, error: { code: "FLOW_POLL_TIMEOUT", message_vi: expect.stringContaining("A0123-r2-1") } });
    expect(decideFlowPoll({ ...base, poll_count: FLOW_MAX_POLLS - 1, job: { status: "running" } })).toMatchObject({ ok: true, done: false });
    expect(decideFlowPoll({ ...base, poll_count: 3, max_polls: 3, job: { status: "queued" } })).toMatchObject({ ok: false });
  });

  it("paused, failed or cancelled: an error with the reason from Flow, or a default", () => {
    const paused = decideFlowPoll({ ...base, job: { status: "paused", reason: { code: "FLOW_BREAKER_OPEN", message_vi: "Cầu dao mở.", action_vi: "Gõ /resume_flow." } } });
    expect(paused).toEqual({ ok: false, error: { code: "FLOW_BREAKER_OPEN", message_vi: "Job Flow paused: Cầu dao mở.", action_vi: "Gõ /resume_flow." } });
    expect(decideFlowPoll({ ...base, job: { status: "failed" } })).toMatchObject({ ok: false, error: { code: "FLOW_FAILED", message_vi: "Job Flow failed: dừng bất thường." } });
    expect(decideFlowPoll({ ...base, job: { status: "cancelled" } })).toMatchObject({ error: { code: "FLOW_CANCELLED", action_vi: expect.stringContaining("/resume_flow") } });
  });

  it("completed: the first file of each image to make, by image number", () => {
    const result = decideFlowPoll({
      ...base,
      job: {
        status: "completed",
        manifest: manifest([
          { shotId: "S2", status: "completed", files: ["02_images\\round_2\\image_S2.jpg"] },
          { shotId: "S4", status: "completed", files: ["02_images/round_2/image_S4.png", "x"] },
          { shotId: "S1", status: "completed", files: ["ignored.jpg"] },
        ]),
      },
    });
    expect(result).toEqual({ ok: true, done: true, status: "completed", poll_count: 1, generated_by_shot: { "2": "02_images/round_2/image_S2.jpg", "4": "02_images/round_2/image_S4.png" } });
  });

  it("completed with a failed or missing shot: one error listing every failed shot with its code", () => {
    const result = decideFlowPoll({
      ...base,
      job: { status: "completed", manifest: manifest([{ shotId: "S2", status: "error", files: [], error: { code: "FLOW_AGENT_IMAGES_TIMEOUT", message_vi: "Chưa nhận được ảnh." } }]) },
    });
    expect(result).toMatchObject({ ok: false, error: { code: "FLOW_SHOTS_FAILED", action_vi: expect.stringContaining("/retry A0123") } });
    if (!result.ok) {
      expect(result.error.message_vi).toContain("S2: [FLOW_AGENT_IMAGES_TIMEOUT] Chưa nhận được ảnh.");
      expect(result.error.message_vi).toContain("S4: trạng thái thiếu");
      expect(result.error.message_vi).not.toContain('"');
    }
  });

  it("completed without a manifest, or an unknown status, is an error", () => {
    expect(decideFlowPoll({ ...base, job: { status: "completed" } })).toMatchObject({ ok: false, error: { code: "FLOW_MANIFEST_MISSING" } });
    expect(decideFlowPoll({ ...base, job: { status: "weird" } })).toMatchObject({ ok: false, error: { code: "FLOW_STATUS_UNKNOWN", message_vi: expect.stringContaining("weird") } });
    expect(decideFlowPoll({ ...base, job: {} })).toMatchObject({ ok: false, error: { code: "FLOW_STATUS_UNKNOWN" } });
  });
});
