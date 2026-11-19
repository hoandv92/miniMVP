import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Frame, parseEnvelope } from "../../src/flow/network/envelope.js";
import { extractAgentImageRecords, extractImageRecords, extractMediaIds, extractProjectHistory, RpcId } from "../../src/flow/network/records.js";

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../fixtures/batchexecute/${name}`, import.meta.url)), "utf8");
}

function frame(rpcid: string, payload: unknown): Frame {
  return { rpcid, payload, payloadParsed: true };
}

const MEDIA_A = "00000000-0000-4000-8000-0000000000a1";
const MEDIA_B = "00000000-0000-4000-8000-0000000000b1";
const MEDIA_E = "00000000-0000-4000-8000-0000000000e1";
const WORKFLOW = "00000000-0000-4000-8000-0000000000c1";
const PROJECT = "00000000-0000-4000-8000-0000000000d1";
const URL_1 = "https://example.invalid/synthetic/image-1=s0";
const DETAILS_URL_INDEX = 13;

interface DetailsInput {
  seed?: unknown;
  prompt?: unknown;
  url?: unknown;
  extra?: unknown[];
}

/** Builds a `details` array with seed at [1], prompt at [7], URL at [13] (spec 5.4). */
function details({ seed = null, prompt = null, url = null, extra = [] }: DetailsInput): unknown[] {
  const out: unknown[] = new Array(DETAILS_URL_INDEX + 1).fill(null);
  out[1] = seed;
  out[7] = prompt;
  out[DETAILS_URL_INDEX] = url;
  return [...out, ...extra];
}

/** Builds an image record node: [mediaId, _, workflowId, _, _, _, [details, _, [w, h]]]. */
function imageNode(mediaId: string, workflowId: string, detailsArray: unknown[], size: unknown = [1024, 1536]): unknown[] {
  return [mediaId, null, workflowId, null, null, null, [detailsArray, null, size]];
}

function workflowNode(workflowId: string, name: string, projectId: string): unknown[] {
  return [workflowId, null, null, [name], projectId];
}

describe("extractMediaIds", () => {
  it("returns the mediaId of a maseQ upload result", () => {
    expect(extractMediaIds(parseEnvelope(fixture("upload-result.txt")))).toEqual([MEDIA_A]);
  });

  it("reads only maseQ frames and keeps document order without duplicates", () => {
    const frames = [
      frame(RpcId.UPLOAD, [[MEDIA_A, "a.png"]]),
      frame(RpcId.IMAGE_RESULT, [[MEDIA_E, "not-an-upload"]]),
      frame(RpcId.UPLOAD, [[MEDIA_B, "b.png"]]),
      frame(RpcId.UPLOAD, [[MEDIA_A, "a.png"]]),
    ];

    expect(extractMediaIds(frames)).toEqual([MEDIA_A, MEDIA_B]);
  });

  it("finds the mediaId through the multi-line fixture", () => {
    expect(extractMediaIds(parseEnvelope(fixture("multi-line.txt")))).toEqual([MEDIA_A]);
  });

  it("ignores maseQ frames without a UUID, with raw string payloads or with errors", () => {
    const frames: Frame[] = [
      frame(RpcId.UPLOAD, [["not-a-uuid"]]),
      { rpcid: RpcId.UPLOAD, payload: `[["${MEDIA_A}"`, payloadParsed: false },
      { rpcid: RpcId.UPLOAD, payload: null, payloadParsed: true, error: { code: 3, reasons: [], raw: [3] } },
    ];

    expect(extractMediaIds(frames)).toEqual([]);
  });

  it("never throws on garbage input", () => {
    const garbage = [null, undefined, 42, "x", {}, { rpcid: RpcId.UPLOAD }, frame(RpcId.UPLOAD, 7)] as unknown as Frame[];

    expect(extractMediaIds(garbage)).toEqual([]);
    expect(extractMediaIds(undefined as unknown as Frame[])).toEqual([]);
    expect(extractMediaIds([])).toEqual([]);
  });
});

describe("extractImageRecords: ogiZ0b (spec 5.4)", () => {
  it("reads URL, seed, prompt, size and project info from the image-result fixture", () => {
    const records = extractImageRecords(parseEnvelope(fixture("image-result.txt")));

    expect(records).toEqual([
      {
        mediaId: MEDIA_B,
        workflowId: WORKFLOW,
        projectId: PROJECT,
        displayName: "Synthetic project",
        url: URL_1,
        seed: 123456,
        prompt: "SYNTHETIC PROMPT: studio product shot",
        width: 1024,
        height: 1536,
        sourceRpcId: RpcId.IMAGE_RESULT,
      },
    ]);
  });

  it("returns every record of a frame, in document order", () => {
    const payload = [
      [workflowNode(WORKFLOW, "P", PROJECT)],
      [
        imageNode(MEDIA_A, WORKFLOW, details({ seed: 1, prompt: "one", url: "https://example.invalid/a" })),
        imageNode(MEDIA_B, WORKFLOW, details({ seed: 2, prompt: "two", url: "https://example.invalid/b" })),
      ],
    ];

    const records = extractImageRecords([frame(RpcId.IMAGE_RESULT, payload)]);

    expect(records.map((record) => [record.mediaId, record.url, record.seed])).toEqual([
      [MEDIA_A, "https://example.invalid/a", 1],
      [MEDIA_B, "https://example.invalid/b", 2],
    ]);
  });

  it("resolves workflow info declared in a different frame of the same response", () => {
    const frames = [
      frame(RpcId.IMAGE_RESULT, [imageNode(MEDIA_A, WORKFLOW, details({ url: URL_1 }))]),
      frame(RpcId.IMAGE_RESULT, [workflowNode(WORKFLOW, "Later", PROJECT)]),
    ];

    const [record] = extractImageRecords(frames);

    expect(record?.projectId).toBe(PROJECT);
    expect(record?.displayName).toBe("Later");
  });

  it("leaves projectId and displayName out when the workflow is unknown", () => {
    const [record] = extractImageRecords([frame(RpcId.IMAGE_RESULT, [imageNode(MEDIA_A, WORKFLOW, details({ url: URL_1 }))])]);

    expect(record).toBeDefined();
    expect(record).not.toHaveProperty("projectId");
    expect(record).not.toHaveProperty("displayName");
  });

  it("falls back to the first https URL that is not an .mp4 when details[13] is missing", () => {
    const fallback = details({
      url: null,
      extra: [
        "http://example.invalid/insecure.png",
        "https://example.invalid/clip.mp4",
        "https://example.invalid/clip.MP4?sig=abc",
        ["https://example.invalid/fallback=s512"],
        "https://example.invalid/second",
      ],
    });

    const [record] = extractImageRecords([frame(RpcId.IMAGE_RESULT, [imageNode(MEDIA_A, WORKFLOW, fallback)])]);

    expect(record?.url).toBe("https://example.invalid/fallback=s512");
  });

  it("falls back when details[13] is not an https string", () => {
    const fallback = details({ url: "http://example.invalid/plain", extra: ["https://example.invalid/ok"] });

    const [record] = extractImageRecords([frame(RpcId.IMAGE_RESULT, [imageNode(MEDIA_A, WORKFLOW, fallback)])]);

    expect(record?.url).toBe("https://example.invalid/ok");
  });

  it("skips a record that has no usable image URL", () => {
    const noUrl = details({ seed: 5, prompt: "p", extra: ["https://example.invalid/only-video.mp4"] });

    expect(extractImageRecords([frame(RpcId.IMAGE_RESULT, [imageNode(MEDIA_A, WORKFLOW, noUrl)])])).toEqual([]);
  });

  it("returns null seed, prompt and size when they are absent or of the wrong type", () => {
    const odd = details({ seed: "123", prompt: 9, url: URL_1 });

    const [record] = extractImageRecords([frame(RpcId.IMAGE_RESULT, [imageNode(MEDIA_A, WORKFLOW, odd, "big")])]);

    expect(record).toMatchObject({ seed: null, prompt: null, width: null, height: null, url: URL_1 });
  });

  it("keeps a seed of 0 and does not filter by pixel size", () => {
    const thumb = details({ seed: 0, prompt: "p", url: URL_1 });

    const [record] = extractImageRecords([frame(RpcId.IMAGE_RESULT, [imageNode(MEDIA_A, WORKFLOW, thumb, [382, 512])])]);

    expect(record).toMatchObject({ seed: 0, width: 382, height: 512 });
  });

  it("reports each mediaId once even when it appears twice", () => {
    const node = imageNode(MEDIA_A, WORKFLOW, details({ url: URL_1 }));

    expect(extractImageRecords([frame(RpcId.IMAGE_RESULT, [node, node])])).toHaveLength(1);
  });

  it("does not match nodes whose ids are not UUIDs", () => {
    const payload = [imageNode("not-a-uuid", WORKFLOW, details({ url: URL_1 })), imageNode(MEDIA_A, "nope", details({ url: URL_1 }))];

    expect(extractImageRecords([frame(RpcId.IMAGE_RESULT, payload)])).toEqual([]);
  });

  it("never throws on broken, empty or garbage frames", () => {
    const garbage = [
      null,
      7,
      { rpcid: RpcId.IMAGE_RESULT },
      frame(RpcId.IMAGE_RESULT, "text"),
      frame(RpcId.IMAGE_RESULT, [[MEDIA_A, null, WORKFLOW, null, null, null, [null]]]),
      frame(RpcId.IMAGE_RESULT, [[MEDIA_A, null, WORKFLOW, null, null, null, "x"]]),
    ] as unknown as Frame[];

    expect(extractImageRecords(parseEnvelope(fixture("broken-payload.txt")))).toEqual([]);
    expect(extractImageRecords(parseEnvelope(fixture("error-quota.txt")))).toEqual([]);
    expect(extractImageRecords(parseEnvelope(fixture("multi-line.txt")))).toEqual([]);
    expect(extractImageRecords(garbage)).toEqual([]);
    expect(extractImageRecords(null as unknown as Frame[])).toEqual([]);
    expect(extractImageRecords([])).toEqual([]);
  });

  it("survives deeply nested payloads without overflowing the stack", () => {
    let deep: unknown = [imageNode(MEDIA_A, WORKFLOW, details({ url: URL_1 }))];
    for (let level = 0; level < 20_000; level += 1) {
      deep = [deep];
    }

    expect(extractImageRecords([frame(RpcId.IMAGE_RESULT, deep)])).toHaveLength(1);
  });
});

describe("extractImageRecords: rpcid selection (bẫy B11)", () => {
  const historyOnly = imageNode(MEDIA_E, WORKFLOW, details({ url: "https://example.invalid/old-thumb" }), [382, 512]);
  const agentWithSeed = imageNode(MEDIA_A, WORKFLOW, details({ seed: 9, url: "https://example.invalid/agent" }));
  const agentWithPrompt = imageNode(MEDIA_B, WORKFLOW, details({ prompt: "agent prompt", url: "https://example.invalid/asb/token" }));
  const ownImage = imageNode(
    "00000000-0000-4000-8000-0000000000f1",
    WORKFLOW,
    details({ seed: 1, prompt: "own", url: "https://example.invalid/own" }),
  );

  const frames = [
    frame(RpcId.MEDIA_BY_ID, [historyOnly]),
    frame(RpcId.AGENT_MEDIA_LIST, [agentWithSeed]),
    frame(RpcId.AGENT_MEDIA_URLS, [agentWithPrompt]),
    frame(RpcId.IMAGE_RESULT, [ownImage]),
  ];

  function sources(options?: Parameters<typeof extractImageRecords>[1]): string[] {
    return extractImageRecords(frames, options).map((record) => `${record.sourceRpcId}:${record.mediaId.slice(-2)}`);
  }

  it("reads only ogiZ0b by default and never as29s", () => {
    expect(sources()).toEqual(["ogiZ0b:f1"]);
    expect(sources({})).toEqual(["ogiZ0b:f1"]);
    expect(extractImageRecords([frame(RpcId.MEDIA_BY_ID, [historyOnly])])).toEqual([]);
  });

  it("includeHistory adds as29s records without requiring prompt or seed", () => {
    expect(sources({ includeHistory: true })).toEqual(["as29s:e1", "ogiZ0b:f1"]);
  });

  it("includeAgentMedia adds as29s, vrrFtb and bOKtO but keeps only records with prompt or seed", () => {
    expect(sources({ includeAgentMedia: true })).toEqual(["vrrFtb:a1", "bOKtO:b1", "ogiZ0b:f1"]);
  });

  it("includeAgentMedia keeps the prompt-or-seed rule even when includeHistory is also set", () => {
    expect(sources({ includeHistory: true, includeAgentMedia: true })).toEqual(["vrrFtb:a1", "bOKtO:b1", "ogiZ0b:f1"]);
  });

  it("does not read vrrFtb or bOKtO with includeHistory alone", () => {
    expect(sources({ includeHistory: true })).not.toContain("vrrFtb:a1");
    expect(sources({ includeHistory: true })).not.toContain("bOKtO:b1");
  });

  it("ogiZ0b records never need prompt or seed", () => {
    const bare = imageNode(MEDIA_A, WORKFLOW, details({ url: URL_1 }));

    expect(extractImageRecords([frame(RpcId.IMAGE_RESULT, [bare])], { includeAgentMedia: true })).toHaveLength(1);
  });
});

describe("real masked sample: Zzl0ze project media list (Task 11)", () => {
  const frames = parseEnvelope(fixture("real-zzl0ze-project-media.txt"));

  it("decodes as one parsed, error-free Zzl0ze frame", () => {
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ rpcid: "Zzl0ze", payloadParsed: true });
    expect(frames[0]?.error).toBeUndefined();
    expect(Array.isArray(frames[0]?.payload)).toBe(true);
  });

  it("never yields image records, with or without the history and agent flags (bẫy B11)", () => {
    expect(extractImageRecords(frames)).toEqual([]);
    expect(extractImageRecords(frames, { includeHistory: true, includeAgentMedia: true })).toEqual([]);
  });

  // Assumption 30: the real Flow lists Project history in Zzl0ze, not as29s (spec 5.3).
  it("names Zzl0ze as the Project history rpcid", () => {
    expect(RpcId.PROJECT_HISTORY).toBe("Zzl0ze");
  });

  it("extracts every media id and image URL of the history list", () => {
    const history = extractProjectHistory(frames);
    expect(history.mediaIds).toEqual([
      "00000000-0000-4000-8000-000000000008",
      "00000000-0000-4000-8000-00000000000a",
      "00000000-0000-4000-8000-00000000000c",
    ]);
    expect(history.urls).toEqual([
      "https://example.invalid/asb/1",
      "https://example.invalid/asb/2",
      "https://example.invalid/asb/3",
    ]);
  });

  it("does not take workflow ids or tool text as media", () => {
    const history = extractProjectHistory(frames);
    expect(history.mediaIds).not.toContain("00000000-0000-4000-8000-000000000001");
    expect(history.mediaIds).not.toContain("00000000-0000-4000-8000-000000000003");
    expect(history.urls.some((url) => url.includes("/static/"))).toBe(false);
  });

  it("reads only Zzl0ze frames and never throws on garbage", () => {
    expect(extractProjectHistory(parseEnvelope(fixture("image-result.txt")))).toEqual({ mediaIds: [], urls: [] });
    expect(extractProjectHistory([])).toEqual({ mediaIds: [], urls: [] });
    expect(extractProjectHistory([frame("Zzl0ze", null), frame("Zzl0ze", "text"), frame("Zzl0ze", [null, [], 5])])).toEqual({
      mediaIds: [],
      urls: [],
    });
  });
});

describe("real masked sample: Zzl0ze of an empty Project (B2, flow-trial #60)", () => {
  const frames = parseEnvelope(fixture("real-zzl0ze-empty-project.txt"));

  it("decodes as one parsed, error-free Zzl0ze frame whose record list payload[2] is null", () => {
    const zzl0ze = frames.filter((parsed) => parsed.rpcid === RpcId.PROJECT_HISTORY);
    expect(zzl0ze).toHaveLength(1);
    const [history] = zzl0ze;
    expect(history).toMatchObject({ payloadParsed: true });
    expect(history?.error).toBeUndefined();
    const payload = history?.payload;
    expect(Array.isArray(payload)).toBe(true);
    expect((payload as unknown[])[2]).toBeNull();
  });

  it("gives an empty history and no image records, without throwing", () => {
    expect(extractProjectHistory(frames)).toEqual({ mediaIds: [], urls: [] });
    expect(extractImageRecords(frames, { includeHistory: true, includeAgentMedia: true })).toEqual([]);
  });
});

describe("real masked samples: maseQ upload and as29s media-by-id (B1, Task 11)", () => {
  const MEDIA_ID = "00000000-0000-4000-8000-000000000001";

  it("maseQ: the first UUID of the payload is the uploaded mediaId, not the Project or workflow id (flow-trial #20)", () => {
    expect(extractMediaIds(parseEnvelope(fixture("real-maseq-upload.txt")))).toEqual([MEDIA_ID]);
  });

  it("names as29s as the media-by-id lookup and Zzl0ze, not as29s, as the Project history", () => {
    expect(RpcId.MEDIA_BY_ID).toBe("as29s");
    expect(RpcId.PROJECT_HISTORY).not.toBe(RpcId.MEDIA_BY_ID);
  });

  it("as29s returns the record of one media id; it is never read as a result by default (bẫy B11)", () => {
    const frames = parseEnvelope(fixture("real-as29s-media-by-id.txt"));
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ rpcid: RpcId.MEDIA_BY_ID, payloadParsed: true });
    expect(extractImageRecords(frames)).toEqual([]);
    expect(extractProjectHistory(frames)).toEqual({ mediaIds: [], urls: [] });
  });
});

describe("real masked sample: ogiZ0b image result (Task 11, run B4)", () => {
  it("yields exactly one image record with seed, size and the signed URL", () => {
    const records = extractImageRecords(parseEnvelope(fixture("real-ogiz0b-image-result.txt")));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      mediaId: "00000000-0000-4000-8000-000000000001",
      seed: 1497654600,
      width: 768,
      height: 1376,
      sourceRpcId: "ogiZ0b",
    });
    expect(records[0]?.url).toBe("https://flow-content.google/image/00000000-0000-4000-8000-000000000001?MASKED_QUERY");
  });

  it("the media-by-id record of a generated image is not a result frame", () => {
    expect(extractImageRecords(parseEnvelope(fixture("real-as29s-generated-image.txt")))).toEqual([]);
  });
});


describe("real masked samples: Agent results after Send (Task 15, Agent JSON trial)", () => {
  const AGENT_MEDIA = "00000000-0000-4000-8000-000000000001";
  const UNTAGGED_MEDIA = "00000000-0000-4000-8000-000000000007";
  const frames = (name: string) => parseEnvelope(fixture(name));

  it("bOKtO: one generated record with seed, the Agent's prompt (tag kept), size and the asb URL", () => {
    const records = extractAgentImageRecords(frames("real-agent-bokto-shot-id.txt"));
    expect(records).toEqual([
      expect.objectContaining({
        mediaId: AGENT_MEDIA,
        seed: 589459,
        width: 768,
        height: 1376,
        url: "https://example.invalid/asb/1",
        sourceRpcId: RpcId.AGENT_MEDIA_URLS,
      }),
    ]);
    expect(records[0]?.prompt).toContain("[SHOT_ID: AG01]");
  });

  it("as29s after Send carries the same generated record; together they give it once", () => {
    const as29s = extractAgentImageRecords(frames("real-agent-as29s-shot-id.txt"));
    expect(as29s.map((record) => [record.mediaId, record.sourceRpcId])).toEqual([[AGENT_MEDIA, RpcId.MEDIA_BY_ID]]);
    const both = extractAgentImageRecords([...frames("real-agent-as29s-shot-id.txt"), ...frames("real-agent-bokto-shot-id.txt")]);
    expect(both.map((record) => record.mediaId)).toEqual([AGENT_MEDIA]);
  });

  it("bOKtO whose prompt lost the tag still carries the scene JSON (Project H0359 behaviour)", () => {
    const records = extractAgentImageRecords(frames("real-agent-bokto-no-shot-id.txt"));
    expect(records.map((record) => [record.mediaId, record.prompt])).toEqual([[UNTAGGED_MEDIA, '{"Scene:":"MASKED_TEXT_3"}']]);
  });

  it("an as29s reference lookup (no prompt, no seed) and a vrrFtb workflow list are never results", () => {
    expect(extractAgentImageRecords(frames("real-agent-as29s-reference.txt"))).toEqual([]);
    expect(extractAgentImageRecords(frames("real-agent-vrrftb.txt"))).toEqual([]);
  });

  it("the default reader (Direct Canvas) still ignores every Agent frame (bẫy B11)", () => {
    for (const name of ["real-agent-bokto-shot-id.txt", "real-agent-as29s-shot-id.txt", "real-agent-bokto-no-shot-id.txt"]) {
      expect(extractImageRecords(frames(name))).toEqual([]);
    }
  });

  it("drops a synthetic Agent record without prompt and seed, and never throws on garbage", () => {
    const bare = imageNode(MEDIA_A, WORKFLOW, details({ url: "https://example.invalid/asb/x" }));
    expect(extractAgentImageRecords([frame(RpcId.AGENT_MEDIA_URLS, [bare])])).toEqual([]);
    expect(extractAgentImageRecords(null as unknown as Frame[])).toEqual([]);
    expect(extractAgentImageRecords([frame(RpcId.AGENT_MEDIA_URLS, "garbage")])).toEqual([]);
  });
});
