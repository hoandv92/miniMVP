import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { ImageRecord } from "../../src/flow/network/records.js";
import type { RpcErrorResult } from "../../src/flow/network/errors.js";
import { isBatchExecuteUrl, NetworkObserver, type SubmissionFlag } from "../../src/flow/network/observer.js";

/* ---------- synthetic batchexecute bodies (spec 5.2) ---------- */

const FLOW = "https://flow.google.com";
const UPLOAD_ID_1 = "00000000-0000-4000-8000-0000000000a1";
const UPLOAD_ID_2 = "00000000-0000-4000-8000-0000000000a2";
const HISTORY_MEDIA = "00000000-0000-4000-8000-0000000000e1";
const HISTORY_IMAGE = "00000000-0000-4000-8000-0000000000f1";
const NEW_MEDIA = "00000000-0000-4000-8000-0000000000b1";
const NEW_IMAGE = "00000000-0000-4000-8000-0000000000b2";
const WORKFLOW = "00000000-0000-4000-8000-0000000000c1";
const PROJECT = "00000000-0000-4000-8000-0000000000d1";

function batchUrl(rpcids: string, host = FLOW): string {
  return `${host}/_/FlowUi/data/batchexecute?rpcids=${rpcids}&source-path=%2Fproject&rt=c`;
}

function okFrame(rpcid: string, payload: unknown): unknown[] {
  return ["wrb.fr", rpcid, JSON.stringify(payload), null, null, null, "generic"];
}

function errorFrame(rpcid: string, code: number, reasons: string[] = []): unknown[] {
  return ["wrb.fr", rpcid, null, null, null, [code, null, reasons.map((reason) => ["type.googleapis.com/google.rpc.ErrorInfo", [reason]])], "generic"];
}

function body(...frames: unknown[][]): string {
  const line = JSON.stringify(frames);
  return `)]}'\n\n${line.length}\n${line}\n`;
}

function imageNode(mediaId: string, imageUuid: string, size: [number, number]): unknown[] {
  const details: unknown[] = new Array(14).fill(null);
  details[1] = 42;
  details[7] = "SYNTHETIC PROMPT";
  details[13] = `https://flow-content.google/image/${imageUuid}=w512`;
  return [mediaId, null, WORKFLOW, null, null, null, [details, null, size]];
}

function imagePayload(mediaId: string, imageUuid: string, size: [number, number] = [1024, 1536]): unknown {
  return [[[WORKFLOW, null, null, ["Synthetic"], PROJECT]], [imageNode(mediaId, imageUuid, size)]];
}

/* ---------- fake Playwright page ---------- */

/** `never` parameter: accepts any typed listener, like Playwright's overloaded `on`. */
type Listener = (arg: never) => void;

class FakeRequest {
  constructor(private readonly address: string) {}
  url(): string {
    return this.address;
  }
}

class FakeResponse {
  constructor(
    private readonly req: FakeRequest,
    private readonly read: () => Promise<string>,
  ) {}
  url(): string {
    return this.req.url();
  }
  request(): FakeRequest {
    return this.req;
  }
  text(): Promise<string> {
    return this.read();
  }
}

class FakePage {
  readonly listeners = new Map<string, Set<Listener>>();
  readonly offCalls: string[] = [];

  on(event: string, listener: Listener): this {
    const set = this.listeners.get(event) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(event, set);
    return this;
  }

  off(event: string, listener: Listener): this {
    this.offCalls.push(event);
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  count(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }

  emit(event: string, arg: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) (listener as (value: unknown) => void)(arg);
  }

  request(rpcids: string, host = FLOW): FakeRequest {
    const request = new FakeRequest(batchUrl(rpcids, host));
    this.emit("request", request);
    return request;
  }

  respond(request: FakeRequest, text: string | (() => Promise<string>)): void {
    const read = typeof text === "string" ? () => Promise.resolve(text) : text;
    this.emit("response", new FakeResponse(request, read));
  }

  /** Request + response in one go. */
  exchange(rpcids: string, text: string, host = FLOW): FakeRequest {
    const request = this.request(rpcids, host);
    this.respond(request, text);
    return request;
  }
}

function setup(options: { flag?: SubmissionFlag; onInternalError?: (error: unknown) => void } = {}) {
  const page = new FakePage();
  const observer = new NetworkObserver(page, options);
  const records: ImageRecord[][] = [];
  const errors: RpcErrorResult[] = [];
  observer.onRecords((batch) => records.push(batch));
  observer.onError((error) => errors.push(error));
  return { page, observer, records, errors };
}

describe("isBatchExecuteUrl", () => {
  it("accepts batchexecute on flow.google.com and labs.google only", () => {
    expect(isBatchExecuteUrl(batchUrl("ogiZ0b"))).toBe(true);
    expect(isBatchExecuteUrl(batchUrl("ogiZ0b", "https://labs.google"))).toBe(true);
    expect(isBatchExecuteUrl(batchUrl("ogiZ0b", "https://www.labs.google"))).toBe(true);
    expect(isBatchExecuteUrl(batchUrl("ogiZ0b", "https://evil.example"))).toBe(false);
    expect(isBatchExecuteUrl(batchUrl("ogiZ0b", "https://flow.google.com.evil.example"))).toBe(false);
    expect(isBatchExecuteUrl(`${FLOW}/project/abc`)).toBe(false);
    expect(isBatchExecuteUrl("not a url")).toBe(false);
  });
});

describe("NetworkObserver: uploads", () => {
  it("counts maseQ requests until their response is read, and records the mediaIds", async () => {
    const { page, observer } = setup();
    const first = page.request("maseQ");
    const second = page.request("maseQ");
    page.request("as29s");
    expect(observer.pendingUploads()).toBe(2);

    page.respond(first, body(okFrame("maseQ", [[UPLOAD_ID_1, "a.png"]])));
    await observer.whenIdle();
    expect(observer.pendingUploads()).toBe(1);
    expect([...observer.uploadedMediaIds]).toEqual([UPLOAD_ID_1]);

    page.respond(second, body(okFrame("maseQ", [[UPLOAD_ID_2, "b.png"]])));
    await observer.whenIdle();
    expect(observer.pendingUploads()).toBe(0);
    expect([...observer.uploadedMediaIds]).toEqual([UPLOAD_ID_1, UPLOAD_ID_2]);
    expect([...observer.exclusions().mediaIds]).toEqual(expect.arrayContaining([UPLOAD_ID_1, UPLOAD_ID_2]));
  });

  it("keeps the upload pending while the body is still being read, so its mediaId is known at zero", async () => {
    const { page, observer } = setup();
    const request = page.request("maseQ");
    let release: (text: string) => void = () => undefined;
    page.respond(
      request,
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    expect(observer.pendingUploads()).toBe(1);
    release(body(okFrame("maseQ", [[UPLOAD_ID_1, "a.png"]])));
    await observer.whenIdle();
    expect(observer.pendingUploads()).toBe(0);
    expect(observer.uploadedMediaIds.has(UPLOAD_ID_1)).toBe(true);
  });

  it("stops counting an upload whose request failed", () => {
    const { page, observer } = setup();
    const request = page.request("maseQ");
    expect(observer.pendingUploads()).toBe(1);
    page.emit("requestfailed", request);
    expect(observer.pendingUploads()).toBe(0);
  });

  it("does not count maseQ on a foreign host", () => {
    const { page, observer } = setup();
    page.request("maseQ", "https://evil.example");
    expect(observer.pendingUploads()).toBe(0);
    expect(observer.uploadMark()).toBe(0);
  });
});

describe("NetworkObserver: upload mark (B2, maseQ that started after the file was set)", () => {
  it("counts only uploads that started after the mark and whose response body was processed", async () => {
    const { page, observer } = setup();
    expect(observer.uploadMark()).toBe(0);
    const mark = observer.uploadMark();
    expect(observer.uploadsCompletedSince(mark)).toBe(0); // no maseQ seen yet

    const ours = page.request("maseQ");
    expect(observer.uploadMark()).toBe(1);
    expect(observer.uploadsCompletedSince(mark)).toBe(0); // in flight

    page.respond(ours, body(okFrame("maseQ", [[UPLOAD_ID_1, "a.png"]])));
    await observer.whenIdle();
    expect(observer.uploadsCompletedSince(mark)).toBe(1);
    expect(observer.uploadsCompletedSince(observer.uploadMark())).toBe(0);
  });

  it("an upload already in flight before the mark never counts for the new file", async () => {
    const { page, observer } = setup();
    const older = page.request("maseQ");
    const mark = observer.uploadMark();
    page.respond(older, body(okFrame("maseQ", [[UPLOAD_ID_1, "a.png"]])));
    await observer.whenIdle();
    expect(observer.uploadsCompletedSince(mark)).toBe(0);

    const ours = page.request("maseQ");
    page.respond(ours, body(okFrame("maseQ", [[UPLOAD_ID_2, "b.png"]])));
    await observer.whenIdle();
    expect(observer.uploadsCompletedSince(mark)).toBe(1);
    expect(observer.uploadsCompletedSince(0)).toBe(2);
  });

  it("keeps an upload not completed while its body is still being read", async () => {
    const { page, observer } = setup();
    const mark = observer.uploadMark();
    const request = page.request("maseQ");
    let release: (text: string) => void = () => undefined;
    page.respond(
      request,
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    expect(observer.uploadsCompletedSince(mark)).toBe(0);
    release(body(okFrame("maseQ", [[UPLOAD_ID_1, "a.png"]])));
    await observer.whenIdle();
    expect(observer.uploadsCompletedSince(mark)).toBe(1);
  });

  it("a failed upload request is not a completed upload", () => {
    const { page, observer } = setup();
    const mark = observer.uploadMark();
    const request = page.request("maseQ");
    page.emit("requestfailed", request);
    expect(observer.pendingUploads()).toBe(0);
    expect(observer.uploadsCompletedSince(mark)).toBe(0);
  });

  it("other rpcids never move the mark", async () => {
    const { page, observer } = setup();
    page.exchange("as29s", body(okFrame("as29s", imagePayload(HISTORY_MEDIA, HISTORY_IMAGE))));
    page.exchange("UpteDb", body(okFrame("UpteDb", [])));
    await observer.whenIdle();
    expect(observer.uploadMark()).toBe(0);
    expect(observer.uploadsCompletedSince(0)).toBe(0);
  });
});

function emptyProjectHistoryBody(): string {
  return readFileSync(fileURLToPath(new URL("../fixtures/batchexecute/real-zzl0ze-empty-project.txt", import.meta.url)), "utf8");
}

describe("NetworkObserver: Zzl0ze of an empty Project (B2, flow-trial #60)", () => {
  it("adds nothing to the exclusions, emits nothing and reports no internal error", async () => {
    const onInternalError = vi.fn();
    const { page, observer, records, errors } = setup({ onInternalError });
    page.exchange("Zzl0ze", emptyProjectHistoryBody());
    await observer.whenIdle();
    expect(observer.exclusions()).toEqual({ mediaIds: [], imageKeys: [] });
    expect(records).toEqual([]);
    expect(errors).toEqual([]);
    expect(onInternalError).not.toHaveBeenCalled();
  });
});

function realHistoryBody(): string {
  return readFileSync(fileURLToPath(new URL("../fixtures/batchexecute/real-zzl0ze-project-media.txt", import.meta.url)), "utf8");
}

describe("NetworkObserver: Zzl0ze project history (assumption 30, real sample)", () => {
  const HISTORY_IDS = [
    "00000000-0000-4000-8000-000000000008",
    "00000000-0000-4000-8000-00000000000a",
    "00000000-0000-4000-8000-00000000000c",
  ];

  it("turns the real history list into exclusions before Send", async () => {
    const { page, observer, records } = setup();
    page.exchange("Zzl0ze", realHistoryBody());
    await observer.whenIdle();
    expect(records).toEqual([]);
    for (const id of HISTORY_IDS) {
      expect(observer.preExistingMediaIds.has(id)).toBe(true);
    }
    expect([...observer.preExistingImageKeys].sort()).toEqual(["asb:1", "asb:2", "asb:3"]);
    expect(observer.exclusions().mediaIds).toEqual(expect.arrayContaining(HISTORY_IDS));
  });

  it("skips it when includeHistory is false", async () => {
    const page = new FakePage();
    const observer = new NetworkObserver(page, { includeHistory: false });
    page.exchange("Zzl0ze", realHistoryBody());
    await observer.whenIdle();
    expect(observer.preExistingMediaIds.size).toBe(0);
  });

  it("never emits history as results after Send", async () => {
    const { page, observer, records } = setup();
    observer.beginScene();
    observer.markSubmitted();
    page.exchange("Zzl0ze", realHistoryBody());
    await observer.whenIdle();
    expect(records).toEqual([]);
  });
});

describe("NetworkObserver: before Send", () => {
  it("feeds as29s history into the exclusion set and never emits it", async () => {
    const { page, observer, records } = setup();
    page.exchange("as29s", body(okFrame("as29s", imagePayload(HISTORY_MEDIA, HISTORY_IMAGE, [382, 512]))));
    await observer.whenIdle();
    expect(records).toEqual([]);
    expect(observer.preExistingMediaIds.has(HISTORY_MEDIA)).toBe(true);
    expect(observer.preExistingImageKeys.has(HISTORY_IMAGE)).toBe(true);
  });

  it("treats an ogiZ0b seen before Send as pre-existing, not as a result", async () => {
    const { page, observer, records } = setup();
    page.exchange("ogiZ0b", body(okFrame("ogiZ0b", imagePayload(HISTORY_MEDIA, HISTORY_IMAGE))));
    await observer.whenIdle();
    expect(records).toEqual([]);
    expect(observer.preExistingMediaIds.has(HISTORY_MEDIA)).toBe(true);
  });

  it("ignores RPC errors that arrive before Send", async () => {
    const { page, observer, errors } = setup();
    page.exchange("ogiZ0b", body(errorFrame("ogiZ0b", 8, ["RESOURCE_EXHAUSTED"])));
    page.exchange("as29s", body(errorFrame("as29s", 3, ["PUBLIC_ERROR_UNUSUAL_ACTIVITY"])));
    await observer.whenIdle();
    expect(errors).toEqual([]);
    expect(observer.fatalError).toBeNull();
  });

  it("can skip history when includeHistory is false", async () => {
    const page = new FakePage();
    const observer = new NetworkObserver(page, { includeHistory: false });
    page.exchange("as29s", body(okFrame("as29s", imagePayload(HISTORY_MEDIA, HISTORY_IMAGE))));
    await observer.whenIdle();
    expect(observer.preExistingMediaIds.size).toBe(0);
  });
});

describe("NetworkObserver: after Send", () => {
  it("pushes ogiZ0b records to subscribers", async () => {
    const { page, observer, records } = setup();
    observer.markSubmitted();
    page.exchange("ogiZ0b", body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE))));
    await observer.whenIdle();
    expect(records).toHaveLength(1);
    expect(records[0]?.[0]).toMatchObject({ mediaId: NEW_MEDIA, seed: 42, prompt: "SYNTHETIC PROMPT", width: 1024, height: 1536 });
  });

  it("never reads as29s after Send by default (trap B11), and does not exclude what it lists", async () => {
    const { page, observer, records } = setup();
    observer.markSubmitted();
    page.exchange("as29s", body(okFrame("as29s", imagePayload(NEW_MEDIA, NEW_IMAGE))));
    await observer.whenIdle();
    expect(records).toEqual([]);
    // A post-Send media list contains the new image itself: excluding it would block the claim.
    expect(observer.preExistingMediaIds.has(NEW_MEDIA)).toBe(false);
  });

  it("ignores responses that are not batchexecute even after Send", async () => {
    const { page, observer, records } = setup();
    observer.markSubmitted();
    const request = new FakeRequest(`${FLOW}/_/FlowUi/data/other?rpcids=ogiZ0b`);
    page.emit("request", request);
    page.respond(request, body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE))));
    page.exchange("ogiZ0b", body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE))), "https://evil.example");
    await observer.whenIdle();
    expect(records).toEqual([]);
  });

  it("reports a classified fatal error and keeps the first one for the scene", async () => {
    const { page, observer, errors } = setup();
    observer.markSubmitted();
    page.exchange("ogiZ0b", body(errorFrame("ogiZ0b", 8, ["RESOURCE_EXHAUSTED"])));
    await observer.whenIdle();
    page.exchange("ogiZ0b", body(errorFrame("ogiZ0b", 3, ["PUBLIC_ERROR_UNUSUAL_ACTIVITY"])));
    await observer.whenIdle();
    expect(errors.map((error) => [error.kind, error.fatal])).toEqual([
      ["quota", true],
      ["unusual_activity", true],
    ]);
    expect(observer.fatalError?.kind).toBe("quota");
    expect(observer.fatalError?.message_vi).toMatch(/hạn mức/);
  });

  it("passes non-fatal errors to subscribers without setting fatalError", async () => {
    const { page, observer, errors } = setup();
    observer.markSubmitted();
    page.exchange("vrrFtb", body(errorFrame("vrrFtb", 13)));
    await observer.whenIdle();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.fatal).toBe(false);
    expect(observer.fatalError).toBeNull();
  });

  it("clears the previous scene's fatal error on beginScene and markSubmitted", async () => {
    const { page, observer } = setup();
    observer.markSubmitted();
    page.exchange("ogiZ0b", body(errorFrame("ogiZ0b", 8)));
    await observer.whenIdle();
    expect(observer.fatalError).not.toBeNull();
    observer.beginScene();
    expect(observer.fatalError).toBeNull();
    expect(observer.generationSubmitted).toBe(false);
  });
});

describe("NetworkObserver: Send flag and scene boundaries", () => {
  it("shares the flag object: the driver setting it before the click is enough (trap B9)", async () => {
    const flag: SubmissionFlag = { generationSubmitted: false };
    const { page, observer, records } = setup({ flag });
    flag.generationSubmitted = true; // what FlowPageDriver.send() does right before click()
    page.exchange("ogiZ0b", body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE))));
    await observer.whenIdle();
    expect(records).toHaveLength(1);
    observer.beginScene();
    expect(flag.generationSubmitted).toBe(false);
    observer.markSubmitted();
    expect(flag.generationSubmitted).toBe(true);
  });

  it("judges a response by the moment its request left, not when the body arrived", async () => {
    const { page, observer, records } = setup();
    const historyRequest = page.request("as29s,ogiZ0b");
    observer.markSubmitted();
    page.respond(historyRequest, body(okFrame("ogiZ0b", imagePayload(HISTORY_MEDIA, HISTORY_IMAGE))));
    await observer.whenIdle();
    expect(records).toEqual([]);
    expect(observer.preExistingMediaIds.has(HISTORY_MEDIA)).toBe(true);
  });

  it("drops a late response whose request belonged to the previous scene", async () => {
    const { page, observer, records, errors } = setup();
    observer.markSubmitted();
    const late = page.request("ogiZ0b");
    observer.beginScene();
    observer.markSubmitted();
    page.respond(late, body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE)), errorFrame("ogiZ0b", 8)));
    await observer.whenIdle();
    expect(records).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("drops a response whose body finished reading after the scene changed", async () => {
    const { page, observer, records } = setup();
    observer.markSubmitted();
    const request = page.request("ogiZ0b");
    let release: (text: string) => void = () => undefined;
    page.respond(
      request,
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    observer.beginScene();
    release(body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE))));
    await observer.whenIdle();
    expect(records).toEqual([]);
  });

  it("falls back to the response moment when the request was never seen", async () => {
    const { page, observer, records } = setup();
    observer.markSubmitted();
    page.respond(new FakeRequest(batchUrl("ogiZ0b")), body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE))));
    await observer.whenIdle();
    expect(records).toHaveLength(1);
  });
});

describe("NetworkObserver: robustness", () => {
  it("never throws on unreadable bodies, garbage or broken response objects", async () => {
    const { page, observer, records } = setup();
    observer.markSubmitted();
    const upload = page.request("maseQ");
    expect(() => page.respond(upload, () => Promise.reject(new Error("No resource with given identifier")))).not.toThrow();
    expect(() => page.exchange("ogiZ0b", "<html>502</html>")).not.toThrow();
    expect(() => page.exchange("ogiZ0b", "")).not.toThrow();
    const broken = {
      url: () => {
        throw new Error("detached");
      },
    };
    expect(() => page.emit("response", broken)).not.toThrow();
    expect(() => page.emit("response", null)).not.toThrow();
    expect(() => page.emit("request", undefined)).not.toThrow();
    await expect(observer.whenIdle()).resolves.toBeUndefined();
    expect(observer.pendingUploads()).toBe(0);
    expect(records).toEqual([]);
  });

  it("isolates a throwing subscriber and reports it as an internal error", async () => {
    const onInternalError = vi.fn();
    const { page, observer, records } = setup({ onInternalError });
    observer.onRecords(() => {
      throw new Error("subscriber bug");
    });
    const late: ImageRecord[][] = [];
    observer.onRecords((batch) => late.push(batch));
    observer.markSubmitted();
    page.exchange("ogiZ0b", body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE))));
    await observer.whenIdle();
    expect(records).toHaveLength(1);
    expect(late).toHaveLength(1);
    expect(onInternalError).toHaveBeenCalledTimes(1);
  });

  it("unsubscribes a listener", async () => {
    const page = new FakePage();
    const observer = new NetworkObserver(page);
    const seen: ImageRecord[][] = [];
    const off = observer.onRecords((batch) => seen.push(batch));
    off();
    observer.markSubmitted();
    page.exchange("ogiZ0b", body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE))));
    await observer.whenIdle();
    expect(seen).toEqual([]);
  });

  it("detaches every page listener on dispose and goes quiet", async () => {
    const { page, observer, records } = setup();
    expect(page.count("request")).toBe(1);
    expect(page.count("response")).toBe(1);
    expect(page.count("requestfailed")).toBe(1);
    observer.markSubmitted();
    const request = page.request("ogiZ0b");
    observer.dispose();
    expect(page.count("request")).toBe(0);
    expect(page.count("response")).toBe(0);
    expect(page.count("requestfailed")).toBe(0);
    page.respond(request, body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE))));
    await observer.whenIdle();
    expect(records).toEqual([]);
    expect(observer.pendingUploads()).toBe(0);
    expect(() => observer.dispose()).not.toThrow();
  });

  it("drops a body that finishes reading after dispose", async () => {
    const { page, observer, records } = setup();
    observer.markSubmitted();
    const request = page.request("ogiZ0b");
    let release: (text: string) => void = () => undefined;
    page.respond(
      request,
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    observer.dispose();
    release(body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE))));
    await observer.whenIdle();
    expect(records).toEqual([]);
  });
});

/* ---------- Agent mode (Task 15): results come from as29s / bOKtO, never ogiZ0b ---------- */

function agentFixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../fixtures/batchexecute/${name}`, import.meta.url)), "utf8");
}

const AGENT_MEDIA = "00000000-0000-4000-8000-000000000001";
const AGENT_UNTAGGED = "00000000-0000-4000-8000-000000000007";
const AGENT_REFERENCE = "00000000-0000-4000-8000-000000000006";

describe("NetworkObserver: Agent mode", () => {
  it("after Send, emits the Agent records of as29s and bOKtO (real masked samples)", async () => {
    const { page, observer, records } = setup();
    observer.beginScene({ agentMode: true });
    expect(observer.agentMode).toBe(true);
    observer.markSubmitted();
    page.exchange("bOKtO", agentFixture("real-agent-bokto-shot-id.txt"));
    page.exchange("as29s", agentFixture("real-agent-bokto-no-shot-id.txt").replace('"bOKtO"', '"as29s"'));
    await observer.whenIdle();
    expect(records.flat().map((record) => [record.mediaId, record.sourceRpcId])).toEqual([
      [AGENT_MEDIA, "bOKtO"],
      [AGENT_UNTAGGED, "as29s"],
    ]);
  });

  it("never emits a reference lookup (no prompt, no seed) or a workflow list after Send", async () => {
    const { page, observer, records } = setup();
    observer.beginScene({ agentMode: true });
    observer.markSubmitted();
    page.exchange("as29s", agentFixture("real-agent-as29s-reference.txt"));
    page.exchange("vrrFtb", agentFixture("real-agent-vrrftb.txt"));
    await observer.whenIdle();
    expect(records).toEqual([]);
  });

  it("before Send, Agent records count as pre-existing (exclusions), not as results", async () => {
    const { page, observer, records } = setup();
    observer.beginScene({ agentMode: true });
    page.exchange("bOKtO", agentFixture("real-agent-bokto-shot-id.txt"));
    page.exchange("as29s", agentFixture("real-agent-as29s-reference.txt"));
    await observer.whenIdle();
    expect(records).toEqual([]);
    expect(observer.preExistingMediaIds.has(AGENT_MEDIA)).toBe(true);
    expect(observer.preExistingMediaIds.has(AGENT_REFERENCE)).toBe(false);
    expect(observer.preExistingImageKeys.has("asb:1")).toBe(true);
  });

  it("after Send, drops an Agent record that already existed before Send", async () => {
    const { page, observer, records } = setup();
    observer.beginScene({ agentMode: true });
    page.exchange("bOKtO", agentFixture("real-agent-bokto-shot-id.txt"));
    await observer.whenIdle();
    observer.markSubmitted();
    page.exchange("as29s", agentFixture("real-agent-as29s-shot-id.txt"));
    page.exchange("bOKtO", agentFixture("real-agent-bokto-no-shot-id.txt"));
    await observer.whenIdle();
    expect(records.flat().map((record) => record.mediaId)).toEqual([AGENT_UNTAGGED]);
  });

  it("drops a late Agent response of the previous batch", async () => {
    const { page, observer, records } = setup();
    observer.beginScene({ agentMode: true });
    observer.markSubmitted();
    const late = page.request("bOKtO");
    observer.beginScene({ agentMode: true });
    observer.markSubmitted();
    page.respond(late, agentFixture("real-agent-bokto-shot-id.txt"));
    await observer.whenIdle();
    expect(records).toEqual([]);
  });

  it("Direct Canvas scenes are unchanged: as29s / bOKtO after Send are not results, and the mode resets per scene", async () => {
    const { page, observer, records } = setup();
    observer.beginScene({ agentMode: true });
    observer.beginScene();
    expect(observer.agentMode).toBe(false);
    observer.markSubmitted();
    page.exchange("bOKtO", agentFixture("real-agent-bokto-shot-id.txt"));
    page.exchange("as29s", agentFixture("real-agent-as29s-shot-id.txt"));
    await observer.whenIdle();
    expect(records).toEqual([]);
  });

  it("still emits ogiZ0b results in Agent mode and keeps the RPC error rules", async () => {
    const { page, observer, records, errors } = setup();
    observer.beginScene({ agentMode: true });
    observer.markSubmitted();
    page.exchange("ogiZ0b", body(okFrame("ogiZ0b", imagePayload(NEW_MEDIA, NEW_IMAGE))));
    page.exchange("as29s", body(errorFrame("as29s", 13)));
    page.exchange("bOKtO", body(errorFrame("bOKtO", 7, ["PUBLIC_ERROR_UNUSUAL_ACTIVITY"])));
    await observer.whenIdle();
    expect(records.flat().map((record) => record.mediaId)).toEqual([NEW_MEDIA]);
    expect(observer.fatalError).toMatchObject({ rpcid: "bOKtO", kind: "unusual_activity" });
    expect(errors.some((error) => error.rpcid === "as29s" && error.fatal === false)).toBe(true);
  });
});
