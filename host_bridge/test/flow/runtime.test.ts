import { describe, expect, it } from "vitest";
import { NetworkObserver, type ObservablePage } from "../../src/flow/network/observer.js";
import type { ImageRecord } from "../../src/flow/network/records.js";
import { boundPageSource, browserRestarter, PageBoundObserver } from "../../src/flow/runtime.js";

type Listener = (value: never) => void;

/** Minimal tab: records which listeners are attached so detaching can be checked. */
class FakePage implements ObservablePage {
  readonly listeners = new Map<string, Set<Listener>>();
  on(event: string, listener: Listener): this {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)?.add(listener);
    return this;
  }
  off(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }
  count(): number {
    return [...this.listeners.values()].reduce((total, set) => total + set.size, 0);
  }
}

const UPLOAD_URL = "https://flow.google.com/_/FlowUi/data/batchexecute?rpcids=maseQ&rt=c";
const UPLOAD_FRAME = JSON.stringify([["wrb.fr", "maseQ", JSON.stringify([["00000000-0000-4000-8000-0000000000a1", "a.png"]]), null, null, null, "generic"]]);
const UPLOAD_BODY = `)]}'\n\n${UPLOAD_FRAME.length}\n${UPLOAD_FRAME}\n`;

function maseq(): { url(): string } {
  return { url: () => UPLOAD_URL };
}

function emit(page: FakePage, event: string, arg: unknown): void {
  for (const listener of page.listeners.get(event) ?? []) (listener as (value: unknown) => void)(arg);
}

describe("PageBoundObserver", () => {
  it("re-creates the observer for a new tab, detaches the old one and keeps subscriptions", () => {
    const flag = { generationSubmitted: false };
    const created: NetworkObserver[] = [];
    const bound = new PageBoundObserver<FakePage>(flag, (page, options) => {
      const observer = new NetworkObserver(page, options);
      created.push(observer);
      return observer;
    });
    const received: ImageRecord[][] = [];
    bound.onRecords((records) => received.push(records));

    const first = new FakePage();
    bound.bind(first);
    bound.bind(first);
    expect(created).toHaveLength(1);
    expect(first.count()).toBe(3);

    const second = new FakePage();
    bound.bind(second);
    expect(created).toHaveLength(2);
    expect(first.count()).toBe(0);
    expect(second.count()).toBe(3);
    expect(bound.page()).toBe(second);
    expect(received).toEqual([]);
  });

  it("delivers records from the current tab's observer to listeners registered before the switch", () => {
    const flag = { generationSubmitted: false };
    const emitters: ((records: ImageRecord[]) => void)[] = [];
    const disposed: number[] = [];
    const bound = new PageBoundObserver<FakePage>(flag, () => {
      const index = emitters.length;
      const listeners = new Set<(records: ImageRecord[]) => void>();
      emitters.push((records) => {
        for (const listener of listeners) listener(records);
      });
      return {
        onRecords: (listener: (records: ImageRecord[]) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        onError: () => () => undefined,
        uploadMark: () => 0,
        dispose: () => disposed.push(index),
      } as unknown as NetworkObserver;
    });
    const received: ImageRecord[][] = [];
    bound.onRecords((records) => received.push(records));
    bound.bind(new FakePage());
    bound.bind(new FakePage());
    const record = { mediaId: "m-1" } as ImageRecord;
    emitters[0]?.([record]); // old tab: unsubscribed and disposed
    emitters[1]?.([record]);
    expect(disposed).toEqual([0]);
    expect(received).toEqual([[record]]);
  });

  it("keeps the upload mark monotonic across a tab switch, so an old mark never matches the new tab's history", async () => {
    const flag = { generationSubmitted: false };
    const bound = new PageBoundObserver<FakePage>(flag, (page, options) => new NetworkObserver(page, options));
    expect(bound.uploadMark()).toBe(0);
    expect(bound.uploadsCompletedSince(0)).toBe(0);

    const first = new FakePage();
    bound.bind(first);
    emit(first, "request", maseq());
    emit(first, "request", maseq());
    expect(bound.uploadMark()).toBe(2);

    const second = new FakePage();
    bound.bind(second);
    const mark = bound.uploadMark();
    expect(mark).toBe(2);
    const request = maseq();
    emit(second, "request", request);
    expect(bound.uploadMark()).toBe(3);
    expect(bound.pendingUploads()).toBe(1);
    emit(second, "response", { url: () => request.url(), request: () => request, text: async () => UPLOAD_BODY });
    await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(bound.uploadsCompletedSince(mark)).toBe(1);
    expect(bound.uploadsCompletedSince(bound.uploadMark())).toBe(0);
  });

  it("shares the Send flag before and after a tab is bound", () => {
    const flag = { generationSubmitted: false };
    const bound = new PageBoundObserver<FakePage>(flag, (page, options) => new NetworkObserver(page, options));
    bound.markSubmitted();
    expect(flag.generationSubmitted).toBe(true);
    bound.beginScene();
    expect(flag.generationSubmitted).toBe(false);
    expect(bound.pendingUploads()).toBe(0);
    expect(bound.exclusions()).toEqual({ mediaIds: [], imageKeys: [] });

    bound.bind(new FakePage());
    bound.markSubmitted();
    expect(flag.generationSubmitted).toBe(true);
    bound.beginScene();
    expect(flag.generationSubmitted).toBe(false);
  });
});

describe("browser restart wiring", () => {
  /** Session stand-in: `restart()` replaces the tab, as a fresh Chrome would. */
  class FakeSession {
    restarts = 0;
    current = new FakePage();
    async getPage(): Promise<FakePage> {
      return this.current;
    }
    async restart(): Promise<unknown> {
      this.restarts += 1;
      this.current = new FakePage();
      return null;
    }
  }

  it("re-binds the observer to the fresh Chrome's tab on the next page hand-out and detaches the dead tab", async () => {
    const session = new FakeSession();
    const created: NetworkObserver[] = [];
    const bound = new PageBoundObserver<FakePage>({ generationSubmitted: false }, (page, options) => {
      const observer = new NetworkObserver(page, options);
      created.push(observer);
      return observer;
    });
    const received: ImageRecord[][] = [];
    bound.onRecords((records) => received.push(records));
    const pageOf = boundPageSource(session, bound);
    const restart = browserRestarter(session);

    const before = await pageOf();
    expect(bound.page()).toBe(before);

    await restart();
    const after = await pageOf();

    expect(session.restarts).toBe(1);
    expect(after).not.toBe(before);
    expect(bound.page()).toBe(after);
    expect(created).toHaveLength(2);
    expect(before.count()).toBe(0);
    expect(after.count()).toBe(3);
  });
});
