import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentChatSignal, type AgentChatSignalValue } from "../../src/flow/agent/chat.js";
import {
  AGENT_COLLECT_TIMEOUT_MS,
  AgentBatchCollector,
  type AgentBatchCollectorOptions,
  AgentCollectErrorCode,
  AgentCollectStatus,
  AgentRejectReason,
} from "../../src/flow/agent/collector.js";
import { MappingMethod } from "../../src/flow/agent/mapping.js";
import { ClaimRegistry } from "../../src/flow/images/claims.js";
import type { DownloadedImage } from "../../src/flow/images/collector.js";
import type { ImageRecord } from "../../src/flow/network/records.js";

/*
 * One Agent batch (FLW-1/3/4 amended 2026-11-19): post-Send records from as29s/bOKtO, one image per shot, mapped by
 * [SHOT_ID] then similarity, NO FIFO; checks ≥ 1,024 px and bytes; image_<shotId>.<ext> written atomically; stops when
 * every shot has an image or after 150 s; a chat failure ends the batch.
 */

/* ---------- synthetic image bytes (headers only; a marker byte keeps contents distinct) ---------- */

const PADDED = 12_000;

function jpeg(width: number, height: number, marker: number, total = PADDED): Uint8Array {
  const bytes = Buffer.alloc(total);
  let at = 0;
  const put = (...values: number[]) => {
    for (const value of values) bytes[at++] = value;
  };
  put(0xff, 0xd8);
  put(0xff, 0xc0, 0x00, 0x11, 0x08);
  bytes.writeUInt16BE(height, at);
  bytes.writeUInt16BE(width, at + 2);
  bytes.writeUInt32BE(marker, total - 4);
  return bytes;
}

/* ---------- records ---------- */

const WORKFLOW = "00000000-0000-4000-8000-0000000000c1";
const SCENES: Record<string, string> = {
  AG01: "white ceramic mug on a wooden table near a bright window",
  AG02: "folded linen shirt on a marble shelf with soft morning light",
  AG03: "leather backpack hanging on a brass hook against a green wall",
};
const SHOTS = Object.entries(SCENES).map(([shotId, promptText]) => ({ shotId, promptText }));
const FIRST_SHOT = { shotId: "AG01", promptText: "white ceramic mug on a wooden table near a bright window" };

const mediaId = (n: number) => `aa000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const assetUrl = (n: number) => `https://lh3.googleusercontent.com/asb/SYNTHETIC_TOKEN_${n}`;
/** `lh3.googleusercontent.com/asb/<token>` URLs take `=s0` (spec 9.3). */
const downloadUrl = (n: number) => `${assetUrl(n)}=s0`;

function agentRecord(n: number, prompt: string | null, overrides: Partial<ImageRecord> = {}): ImageRecord {
  return {
    mediaId: mediaId(n),
    workflowId: WORKFLOW,
    url: assetUrl(n),
    seed: 500 + n,
    prompt,
    width: 768,
    height: 1376,
    sourceRpcId: "bOKtO",
    ...overrides,
  };
}

const tagged = (id: string) => `VERBATIM JSON [SHOT_ID: ${id}]: {"Scene:":"${SCENES[id]}"}`;
const untagged = (id: string) => `{"Scene:":"${SCENES[id]}"}`;

/* ---------- harness ---------- */

function fakeClock(idle: () => Promise<void>) {
  let time = 0;
  return {
    now: () => time,
    sleep: async (ms: number) => {
      await new Promise((resolve) => setImmediate(resolve));
      await idle();
      time += ms;
    },
    random: () => 0.5,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

let root: string;
let outputDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "camflow-agent-collector-"));
  outputDir = join(root, "sku", "A0123", "02_images", "round_1");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function served(n: number, width = 768, height = 1376, total = PADDED): [string, DownloadedImage] {
  return [downloadUrl(n), { bytes: jpeg(width, height, n, total), contentType: "image/jpeg" }];
}

function harness(overrides: Partial<AgentBatchCollectorOptions> = {}, files: Record<string, DownloadedImage | Error> = {}) {
  let ref: AgentBatchCollector | null = null;
  const clock = fakeClock(() => ref?.whenIdle() ?? Promise.resolve());
  const download = vi.fn(async (url: string): Promise<DownloadedImage> => {
    const entry = files[url];
    if (entry === undefined) throw new Error(`unexpected download ${url}`);
    if (entry instanceof Error) throw entry;
    return entry;
  });
  let submitted = true;
  const claims = overrides.claims ?? new ClaimRegistry();
  const collector = new AgentBatchCollector({
    shots: SHOTS,
    outputDir,
    claims,
    isSubmitted: () => submitted,
    download,
    clock,
    ...overrides,
  });
  ref = collector;
  return {
    collector,
    claims,
    download,
    clock,
    setSubmitted: (value: boolean) => {
      submitted = value;
    },
  };
}

function savedFiles(): string[] {
  try {
    return readdirSync(outputDir).sort();
  } catch {
    return [];
  }
}

const shotOf = (result: Awaited<ReturnType<AgentBatchCollector["wait"]>>, shotId: string) => result.shots.find((shot) => shot.shotId === shotId);

describe("AgentBatchCollector: a full batch", () => {
  it("maps tagged images to their shots, saves image_<shotId>.jpg and stops as soon as every shot has one", async () => {
    const { collector, download, clock } = harness({}, Object.fromEntries([served(1), served(2), served(3)]));
    collector.accept([agentRecord(3, tagged("AG03")), agentRecord(1, tagged("AG01"))]);
    collector.accept([agentRecord(2, tagged("AG02"))]);
    const result = await collector.wait();

    expect(result.status).toBe(AgentCollectStatus.COMPLETE);
    expect(clock.now()).toBeLessThan(AGENT_COLLECT_TIMEOUT_MS);
    expect(download.mock.calls.map(([url]) => url).sort()).toEqual([downloadUrl(1), downloadUrl(2), downloadUrl(3)]);
    expect(savedFiles()).toEqual(["image_AG01.jpg", "image_AG02.jpg", "image_AG03.jpg"]);
    expect(shotOf(result, "AG01")).toMatchObject({
      method: MappingMethod.SHOT_ID,
      error: null,
      image: { fileName: "image_AG01.jpg", flowMediaId: mediaId(1), seed: 501, width: 768, height: 1376, format: "jpeg" },
    });
    expect(readFileSync(join(outputDir, "image_AG02.jpg")).readUInt32BE(PADDED - 4)).toBe(2);
    expect(result.extras).toEqual([]);
  });

  it("maps by the scene sentence when the Agent dropped the tag (trial H0359)", async () => {
    const { collector } = harness({}, Object.fromEntries([served(1), served(2), served(3)]));
    collector.accept([agentRecord(1, untagged("AG02")), agentRecord(2, untagged("AG03")), agentRecord(3, untagged("AG01"))]);
    const result = await collector.wait();
    expect(result.status).toBe(AgentCollectStatus.COMPLETE);
    expect(result.shots.map((shot) => [shot.shotId, shot.image?.flowMediaId, shot.method])).toEqual([
      ["AG01", mediaId(3), MappingMethod.SIMILARITY],
      ["AG02", mediaId(1), MappingMethod.SIMILARITY],
      ["AG03", mediaId(2), MappingMethod.SIMILARITY],
    ]);
  });

  it("downloads a flow-content.google signed URL exactly as delivered (never rewritten)", async () => {
    const signed = "https://flow-content.google/image/bb000000-0000-4000-8000-000000000001?sig=x";
    const { collector, download } = harness(
      { shots: [FIRST_SHOT] },
      { [signed]: { bytes: jpeg(768, 1376, 1), contentType: "image/jpeg" } },
    );
    collector.accept([agentRecord(1, tagged("AG01"), { url: signed })]);
    expect((await collector.wait()).status).toBe(AgentCollectStatus.COMPLETE);
    expect(download).toHaveBeenCalledWith(signed);
  });
});

describe("AgentBatchCollector: what it accepts", () => {
  it("ignores records before Send without claiming them", async () => {
    const { collector, claims, setSubmitted, download, clock } = harness({ shots: [FIRST_SHOT] });
    setSubmitted(false);
    collector.accept([agentRecord(1, tagged("AG01"))]);
    setSubmitted(true);
    clock.advance(AGENT_COLLECT_TIMEOUT_MS);
    const result = await collector.wait();
    expect(download).not.toHaveBeenCalled();
    expect(result.rejections).toEqual([{ reason: AgentRejectReason.BEFORE_SEND, mediaId: mediaId(1) }]);
    expect(claims.tryClaim({ mediaId: mediaId(1) })).toBe(true);
  });

  it("excludes what existed before Send (history, uploads, DOM baseline) through the shared ClaimRegistry", async () => {
    const exclusions = vi.fn(() => ({ mediaIds: [mediaId(1)], imageKeys: ["asb:SYNTHETIC_TOKEN_2"] }));
    const { collector, download, clock } = harness({ exclusions });
    collector.accept([agentRecord(1, tagged("AG01")), agentRecord(2, tagged("AG02"))]);
    clock.advance(AGENT_COLLECT_TIMEOUT_MS);
    const result = await collector.wait();
    expect(exclusions).toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(result.rejections.map((entry) => entry.reason)).toEqual([AgentRejectReason.CLAIMED_OR_EXCLUDED, AgentRejectReason.CLAIMED_OR_EXCLUDED]);
  });

  it("takes an image delivered by both as29s and bOKtO once (same mediaId), without a rejection", async () => {
    const { collector, download } = harness({ shots: [FIRST_SHOT] }, Object.fromEntries([served(1)]));
    collector.accept([agentRecord(1, tagged("AG01"), { sourceRpcId: "as29s" })]);
    collector.accept([agentRecord(1, tagged("AG01"), { sourceRpcId: "bOKtO" })]);
    const result = await collector.wait();
    expect(download).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(AgentCollectStatus.COMPLETE);
    expect(result.rejections).toEqual([]);
  });

  it("dedupes by image key too: another mediaId pointing at the same asset is the same image", async () => {
    const { collector, download } = harness({ shots: [FIRST_SHOT] }, Object.fromEntries([served(1)]));
    collector.accept([agentRecord(1, tagged("AG01")), agentRecord(9, tagged("AG01"), { url: assetUrl(1) })]);
    await collector.wait();
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("never claims an image another collector of the Project already took", async () => {
    const claims = new ClaimRegistry();
    claims.tryClaim({ mediaId: mediaId(1) });
    const { collector, clock } = harness({ claims, shots: [FIRST_SHOT] });
    collector.accept([agentRecord(1, tagged("AG01"))]);
    clock.advance(AGENT_COLLECT_TIMEOUT_MS);
    const result = await collector.wait();
    expect(result.rejections).toEqual([
      { reason: AgentRejectReason.CLAIMED_OR_EXCLUDED, mediaId: mediaId(1), imageKey: "asb:SYNTHETIC_TOKEN_1" },
    ]);
  });

  it("drops network records whose long side is ≤ 512 px (thumbnails) before claiming", async () => {
    const { collector, claims, clock } = harness({ shots: [FIRST_SHOT] });
    collector.accept([agentRecord(1, tagged("AG01"), { width: 286, height: 512 })]);
    clock.advance(AGENT_COLLECT_TIMEOUT_MS);
    const result = await collector.wait();
    expect(result.rejections[0]).toMatchObject({ reason: AgentRejectReason.THUMBNAIL_RECORD, mediaId: mediaId(1) });
    expect(claims.tryClaim({ mediaId: mediaId(1) })).toBe(true);
  });

  it("rejects downloads under 10,000 bytes, under 1,024 px on the long side, unreadable, failed, or with the same bytes as another", async () => {
    const files = Object.fromEntries([
      served(1, 768, 1376, 9_000),
      served(2, 600, 800),
      [downloadUrl(3), { bytes: Buffer.alloc(PADDED, 7), contentType: "text/html" }],
      [downloadUrl(4), Object.assign(new Error("HTTP 403"), { code: "HTTP_403" })],
      served(5),
      [downloadUrl(6), served(5)[1]],
    ]);
    const shots = [
      { shotId: "S1", promptText: "alpha scene words" },
      { shotId: "S2", promptText: "bravo scene words" },
      { shotId: "S3", promptText: "charlie scene words" },
      { shotId: "S4", promptText: "delta scene words" },
      { shotId: "S5", promptText: "echo scene words" },
    ];
    const { collector, clock } = harness({ shots }, files);
    collector.accept([1, 2, 3, 4, 5, 6].map((n) => agentRecord(n, `[SHOT_ID: S${Math.min(n, 5)}]`)));
    await collector.whenIdle();
    clock.advance(AGENT_COLLECT_TIMEOUT_MS);
    const result = await collector.wait();

    expect(result.rejections.map((entry) => [entry.mediaId, entry.reason])).toEqual([
      [mediaId(1), AgentRejectReason.TOO_FEW_BYTES],
      [mediaId(2), AgentRejectReason.TOO_FEW_PIXELS],
      [mediaId(3), AgentRejectReason.UNKNOWN_FORMAT],
      [mediaId(4), AgentRejectReason.DOWNLOAD_FAILED],
      [mediaId(6), AgentRejectReason.DUPLICATE_CONTENT],
    ]);
    expect(result.rejections.find((entry) => entry.reason === AgentRejectReason.DOWNLOAD_FAILED)?.detail).toBe("HTTP_403");
    expect(JSON.stringify(result)).not.toContain("SYNTHETIC_TOKEN_4=s0");
    expect(savedFiles()).toEqual(["image_S5.jpg"]);
  });
});

describe("AgentBatchCollector: aspect ratio (FLW-9)", () => {
  it("refuses an image in the wrong ratio: the shot stays without an image and the error says ra 16:9, cần 1:1", async () => {
    const files = Object.fromEntries([served(1, 1024, 1024), served(2, 1376, 768)]);
    const { collector, clock } = harness({ shots: SHOTS.slice(0, 2), aspectRatio: "1:1" }, files);
    collector.accept([agentRecord(1, tagged("AG01")), agentRecord(2, tagged("AG02"))]);
    await collector.whenIdle();
    clock.advance(AGENT_COLLECT_TIMEOUT_MS);
    const result = await collector.wait();

    expect(result.rejections).toEqual([expect.objectContaining({ mediaId: mediaId(2), reason: AgentRejectReason.WRONG_ASPECT, width: 1376, height: 768 })]);
    const [first, second] = result.shots;
    expect(first?.image).not.toBeNull();
    expect(second?.image).toBeNull();
    expect(second?.error?.message_vi).toContain("ra 16:9, cần 1:1");
  });
});

describe("AgentBatchCollector: no FIFO", () => {
  it("a shot no image maps to is error FLOW_AGENT_SHOT_UNMAPPED, the image stays extra and is never saved", async () => {
    const { collector, clock } = harness({}, Object.fromEntries([served(1), served(2), served(3)]));
    collector.accept([agentRecord(1, tagged("AG01")), agentRecord(2, tagged("AG02")), agentRecord(3, "an unrelated caption")]);
    await collector.whenIdle();
    clock.advance(AGENT_COLLECT_TIMEOUT_MS);
    const result = await collector.wait();

    expect(result.status).toBe(AgentCollectStatus.PARTIAL);
    expect(shotOf(result, "AG03")).toMatchObject({ image: null, method: null, error: { code: AgentCollectErrorCode.SHOT_UNMAPPED } });
    expect(shotOf(result, "AG03")?.error?.message_vi).toContain("AG03");
    expect(shotOf(result, "AG03")?.error?.message_vi).toContain("0,35");
    expect(result.extras).toEqual([{ mediaId: mediaId(3), imageKey: "asb:SYNTHETIC_TOKEN_3", sourceRpcId: "bOKtO", prompt: "an unrelated caption" }]);
    expect(savedFiles()).toEqual(["image_AG01.jpg", "image_AG02.jpg"]);
  });

  it("an image without a prompt (seed only) is accepted but never assigned", async () => {
    const { collector, clock } = harness({ shots: [FIRST_SHOT] }, Object.fromEntries([served(1)]));
    collector.accept([agentRecord(1, null)]);
    await collector.whenIdle();
    clock.advance(AGENT_COLLECT_TIMEOUT_MS);
    const result = await collector.wait();
    expect(result.status).toBe(AgentCollectStatus.NONE);
    expect(result.extras.map((extra) => extra.mediaId)).toEqual([mediaId(1)]);
    expect(savedFiles()).toEqual([]);
  });

  it("an extra image (more images than shots) is reported, not saved", async () => {
    const { collector } = harness({ shots: [FIRST_SHOT] }, Object.fromEntries([served(1), served(2)]));
    collector.accept([agentRecord(1, tagged("AG01")), agentRecord(2, tagged("AG01"))]);
    const result = await collector.wait();
    expect(result.status).toBe(AgentCollectStatus.COMPLETE);
    expect(result.extras.map((extra) => extra.mediaId)).toEqual([mediaId(2)]);
    expect(savedFiles()).toEqual(["image_AG01.jpg"]);
  });

  it("a shot with nothing at all after 150 s is error FLOW_AGENT_IMAGES_TIMEOUT", async () => {
    const { collector, clock } = harness({ shots: [FIRST_SHOT] });
    const result = await collector.wait();
    expect(clock.now()).toBeGreaterThanOrEqual(AGENT_COLLECT_TIMEOUT_MS);
    expect(result.status).toBe(AgentCollectStatus.NONE);
    expect(result.shots[0]?.error?.code).toBe(AgentCollectErrorCode.IMAGES_TIMEOUT);
    expect(result.shots[0]?.error?.message_vi).toContain("150 giây");
  });
});

describe("AgentBatchCollector: while waiting", () => {
  it("asks the driver for See all on each poll (the driver caps it) and reports how many clicks worked", async () => {
    let calls = 0;
    const seeAll = vi.fn(async () => {
      calls += 1;
      return calls <= 2;
    });
    const { collector, clock } = harness({ shots: [FIRST_SHOT], seeAll, timeoutMs: 5_000, pollMs: 1_000 });
    const result = await collector.wait();
    expect(seeAll.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(result.seeAllClicks).toBe(2);
    expect(clock.now()).toBeGreaterThanOrEqual(5_000);
  });

  it("a See all that throws does not break the wait", async () => {
    const seeAll = vi.fn(async () => {
      throw new Error("locator detached");
    });
    const { collector } = harness({ shots: [FIRST_SHOT], seeAll, timeoutMs: 3_000 });
    await expect(collector.wait()).resolves.toMatchObject({ status: AgentCollectStatus.NONE, seeAllClicks: 0 });
  });

  it("a generic Agent chat failure ends the batch at once: shots without image get FLOW_AGENT_CHAT_ERROR, saved ones stay", async () => {
    let signal: AgentChatSignalValue | null = null;
    const { collector, clock } = harness({ checkChat: async () => signal }, Object.fromEntries([served(1)]));
    collector.accept([agentRecord(1, tagged("AG01"))]);
    await collector.whenIdle();
    signal = AgentChatSignal.GENERIC_FAILURE;
    const result = await collector.wait();
    expect(clock.now()).toBeLessThan(AGENT_COLLECT_TIMEOUT_MS);
    expect(result.status).toBe(AgentCollectStatus.CHAT_FAILED);
    expect(result.chatSignal).toBe(AgentChatSignal.GENERIC_FAILURE);
    expect(shotOf(result, "AG01")).toMatchObject({ error: null, image: { fileName: "image_AG01.jpg" } });
    expect(shotOf(result, "AG02")?.error?.code).toBe(AgentCollectErrorCode.CHAT_FAILURE);
    expect(shotOf(result, "AG03")?.error?.code).toBe(AgentCollectErrorCode.CHAT_FAILURE);
  });

  it("a quota notice ends the batch at once: saved shots stay, the others get FLOW_MODEL_QUOTA_EXHAUSTED, the hours are reported (FMS-5)", async () => {
    let notice: { exhausted: true; resets_in_hours: number | null } | null = null;
    const { collector, clock } = harness({ checkQuota: async () => notice }, Object.fromEntries([served(1)]));
    collector.accept([agentRecord(1, tagged("AG01"))]);
    await collector.whenIdle();
    notice = { exhausted: true, resets_in_hours: 19 };
    const result = await collector.wait();
    expect(clock.now()).toBeLessThan(AGENT_COLLECT_TIMEOUT_MS);
    expect(result.status).toBe(AgentCollectStatus.QUOTA_EXHAUSTED);
    expect(result.quota).toEqual({ resets_in_hours: 19 });
    expect(shotOf(result, "AG01")).toMatchObject({ error: null, image: { fileName: "image_AG01.jpg" } });
    expect(shotOf(result, "AG02")?.error?.code).toBe(AgentCollectErrorCode.QUOTA_EXHAUSTED);
    expect(shotOf(result, "AG03")?.error?.code).toBe(AgentCollectErrorCode.QUOTA_EXHAUSTED);
  });

  it("a quota check that throws or answers null is no signal", async () => {
    const throwing = harness({ shots: [FIRST_SHOT], timeoutMs: 2_000, checkQuota: async () => { throw new Error("page gone"); } });
    await expect(throwing.collector.wait()).resolves.toMatchObject({ status: AgentCollectStatus.NONE, quota: null });
    const quiet = harness({ shots: [FIRST_SHOT], timeoutMs: 2_000, checkQuota: async () => null });
    await expect(quiet.collector.wait()).resolves.toMatchObject({ status: AgentCollectStatus.NONE, quota: null });
  });

  it("unusual activity in the chat ends the batch without shot errors: the guard trips the breaker (shots back to pending)", async () => {
    const { collector } = harness({ checkChat: async () => AgentChatSignal.UNUSUAL_ACTIVITY });
    const result = await collector.wait();
    expect(result.status).toBe(AgentCollectStatus.UNUSUAL_ACTIVITY);
    expect(result.chatSignal).toBe(AgentChatSignal.UNUSUAL_ACTIVITY);
    expect(result.shots.every((shot) => shot.error === null && shot.image === null)).toBe(true);
  });

  it("a chat check that throws is treated as no signal", async () => {
    const { collector } = harness({
      shots: [FIRST_SHOT],
      timeoutMs: 2_000,
      checkChat: async () => {
        throw new Error("page gone");
      },
    });
    await expect(collector.wait()).resolves.toMatchObject({ status: AgentCollectStatus.NONE, chatSignal: null });
  });

  it("an abort (fatal RPC error) stops at once without shot errors and keeps what was saved", async () => {
    const controller = new AbortController();
    const { collector } = harness({}, Object.fromEntries([served(1)]));
    collector.accept([agentRecord(1, tagged("AG01"))]);
    await collector.whenIdle();
    controller.abort();
    const result = await collector.wait({ signal: controller.signal });
    expect(result.status).toBe(AgentCollectStatus.ABORTED);
    expect(shotOf(result, "AG01")?.image?.fileName).toBe("image_AG01.jpg");
    expect(shotOf(result, "AG02")?.error).toBeNull();
  });

  it("writes nothing and takes nothing after wait() resolved; repeated wait() shares one result", async () => {
    const { collector, download } = harness({ shots: [FIRST_SHOT], timeoutMs: 1_000 }, Object.fromEntries([served(1)]));
    const first = collector.wait();
    const result = await first;
    expect(collector.wait()).toBe(first);
    collector.accept([agentRecord(1, tagged("AG01"))]);
    await collector.whenIdle();
    expect(download).not.toHaveBeenCalled();
    expect(result.status).toBe(AgentCollectStatus.NONE);
    expect(savedFiles()).toEqual([]);
  });

  it("an image still downloading at the timeout is not saved and is reported", async () => {
    let release: (value: DownloadedImage) => void = () => undefined;
    const { collector, clock } = harness({
      shots: [FIRST_SHOT],
      timeoutMs: 2_000,
      download: () =>
        new Promise<DownloadedImage>((resolve) => {
          release = resolve;
        }),
    });
    collector.accept([agentRecord(1, tagged("AG01"))]);
    const result = await collector.wait();
    expect(clock.now()).toBeGreaterThanOrEqual(2_000);
    expect(result.rejections).toEqual([{ reason: AgentRejectReason.DOWNLOAD_PENDING, mediaId: mediaId(1), imageKey: "asb:SYNTHETIC_TOKEN_1" }]);
    release(served(1)[1]);
    await collector.whenIdle();
    expect(savedFiles()).toEqual([]);
  });
});

describe("AgentBatchCollector: writes", () => {
  it("a failed write leaves that shot in error FLOW_IMAGE_WRITE_FAILED and the others saved", async () => {
    const realFs = await import("node:fs/promises");
    const fs = {
      rename: vi.fn(async (from: string, to: string) => {
        if (to.endsWith("image_AG02.jpg")) throw Object.assign(new Error("busy"), { code: "ENOSPC" });
        return realFs.rename(from, to);
      }),
    };
    const { collector } = harness({ fs }, Object.fromEntries([served(1), served(2), served(3)]));
    collector.accept([agentRecord(1, tagged("AG01")), agentRecord(2, tagged("AG02")), agentRecord(3, tagged("AG03"))]);
    const result = await collector.wait();
    expect(result.status).toBe(AgentCollectStatus.PARTIAL);
    expect(shotOf(result, "AG02")).toMatchObject({ image: null, error: { code: AgentCollectErrorCode.WRITE_FAILED } });
    expect(savedFiles().filter((name) => name.startsWith("image_"))).toEqual(["image_AG01.jpg", "image_AG03.jpg"]);
  });
});

describe("AgentBatchCollector: options", () => {
  it("refuses 0 or more than 5 shots, duplicate or unsafe shot ids, and a relative outputDir", () => {
    const base = { outputDir, claims: new ClaimRegistry(), isSubmitted: () => true, download: async () => served(1)[1] };
    expect(() => new AgentBatchCollector({ ...base, shots: [] })).toThrow(RangeError);
    const six = Array.from({ length: 6 }, (_, i) => ({ shotId: `S${i}`, promptText: "scene words here" }));
    expect(() => new AgentBatchCollector({ ...base, shots: six })).toThrow(RangeError);
    expect(() => new AgentBatchCollector({ ...base, shots: [FIRST_SHOT, FIRST_SHOT] })).toThrow(RangeError);
    expect(() => new AgentBatchCollector({ ...base, shots: [{ shotId: "../x", promptText: "a" }] })).toThrow(RangeError);
    expect(() => new AgentBatchCollector({ ...base, shots: [FIRST_SHOT], outputDir: "relative/dir" })).toThrow(RangeError);
  });

  it("uses the 150 s Agent wait by default", () => {
    expect(AGENT_COLLECT_TIMEOUT_MS).toBe(150_000);
  });
});
