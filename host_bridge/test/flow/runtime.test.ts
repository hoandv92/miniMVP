import { describe, expect, it } from "vitest";
import { NetworkObserver, type ObservablePage } from "../../src/flow/network/observer.js";
import type { ImageRecord } from "../../src/flow/network/records.js";
import { PageBoundObserver } from "../../src/flow/runtime.js";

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
