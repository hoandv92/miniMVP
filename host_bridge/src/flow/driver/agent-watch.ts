import { AGENT_CHAT_NEEDLES, type AgentChatSignalValue, chatSignalSince } from "../agent/chat.js";
import { extractImageKey, normalizeImageUrl } from "../images/url.js";
import { countQuotaNotices, type ExhaustedNotice, parseQuotaNotice } from "../guard/quota-notice.js";
import { countTextOccurrences, listImageSources, readBodyText } from "./page-scripts.js";
import { FLOW_SELECTORS } from "./selectors.js";

/*
 * Read-only page checks around one Agent batch (FLW-1/3 amended 2026-11-19, spec 8.4 step 4 and 9.1):
 * - `captureBaseline()` runs in `submitBatch`'s `onReadyToSend` (after paste and chip checks, before Send): it records
 *   the image keys already on the page (never a result of this batch) and how often each chat failure phrase shows.
 * - `checkChat()` runs on each poll of the batch wait: a phrase that shows more often than in the baseline is a new
 *   chat message (generic failure or unusual activity).
 * It only reads the page (`evaluate` of two page scripts); it never clicks, so it needs no UI lock.
 */

/** The one page method this module uses; the driver's tab satisfies it. */
export interface WatchPage {
  evaluate<R, A>(script: (arg: A) => R, arg: A): Promise<R>;
}

export class AgentPageWatch {
  private chatBaseline: number[] | null = null;
  private quotaBaseline: number | null = null;
  private imageKeys: string[] = [];

  constructor(private readonly getPage: () => Promise<WatchPage>) {}

  /**
   * Pre-Send baseline. Throws when the page cannot be read: inside `onReadyToSend` that stops the batch BEFORE Send,
   * which is safer than sending without knowing what was already there.
   */
  async captureBaseline(model?: string): Promise<void> {
    this.chatBaseline = null;
    this.quotaBaseline = null;
    this.imageKeys = [];
    const page = await this.getPage();
    const sources = await page.evaluate(listImageSources, FLOW_SELECTORS.anyImage);
    const counts = await page.evaluate(countTextOccurrences, { needles: [...AGENT_CHAT_NEEDLES] });
    const keys = new Set<string>();
    for (const source of Array.isArray(sources) ? sources : []) {
      const key = typeof source === "string" ? extractImageKey(normalizeImageUrl(source)) : null;
      if (key !== null) {
        keys.add(key);
      }
    }
    this.imageKeys = [...keys];
    this.chatBaseline = Array.isArray(counts) ? [...counts] : null;
    if (model !== undefined) {
      this.quotaBaseline = countQuotaNotices(await page.evaluate(readBodyText, undefined), model);
    }
  }

  /** Image keys visible before Send, for `ClaimRegistry.exclude` (spec 9.1 `beforeImageKeys`). */
  baselineImageKeys(): string[] {
    return [...this.imageKeys];
  }

  /**
   * A NEW "out of quota" notice of `model` since the baseline (spec FMS-5), with the hours to reset, or null. A notice that was
   * already on the page before Send (an old message of this Project) never counts. Never throws.
   */
  async checkQuota(model: string): Promise<ExhaustedNotice | null> {
    if (this.quotaBaseline === null) {
      return null;
    }
    try {
      const page = await this.getPage();
      const text = await page.evaluate(readBodyText, undefined);
      if (countQuotaNotices(text, model) <= this.quotaBaseline) {
        return null;
      }
      const notice = parseQuotaNotice(text, model);
      return notice.exhausted ? notice : null;
    } catch {
      return null;
    }
  }

  /** A NEW chat failure since the baseline, or null. Never throws: a page that cannot be read is no signal. */
  async checkChat(): Promise<AgentChatSignalValue | null> {
    if (this.chatBaseline === null) {
      return null;
    }
    try {
      const page = await this.getPage();
      const counts = await page.evaluate(countTextOccurrences, { needles: [...AGENT_CHAT_NEEDLES] });
      return chatSignalSince(this.chatBaseline, counts);
    } catch {
      return null;
    }
  }
}
