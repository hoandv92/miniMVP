/** Pure tab selection for the single persistent Flow tab (Flow spec 4, 10.3). */

export const FLOW_HOST = "flow.google.com";
const FLOW_PROTOCOL = "https:";
const PROJECT_PATH_PREFIX = "/project/";

const BLANK_URLS = new Set(["", "about:blank", "chrome://newtab/", "chrome://new-tab-page/"]);
const CHROME_ERROR_PREFIX = "chrome-error://";

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function isFlowUrl(url: string): boolean {
  const parsed = parse(url);
  return parsed !== null && parsed.protocol === FLOW_PROTOCOL && parsed.hostname === FLOW_HOST;
}

export function isFlowProjectUrl(url: string): boolean {
  if (!isFlowUrl(url)) {
    return false;
  }
  const { pathname } = new URL(url);
  return pathname.startsWith(PROJECT_PATH_PREFIX) && pathname.length > PROJECT_PATH_PREFIX.length;
}

/** New-tab, blank and Chrome error pages: safe to reuse for Flow instead of opening another tab. */
export function isBlankUrl(url: string): boolean {
  return BLANK_URLS.has(url) || url.startsWith(CHROME_ERROR_PREFIX);
}

/**
 * Index of the tab to reuse, in spec priority: a non-tainted `flow.google.com/project/…` tab,
 * else any non-tainted Flow tab, else null (the caller opens one). Tainted URLs are never chosen.
 */
export function pickTab(urls: readonly string[], isTainted: (url: string) => boolean): number | null {
  const eligible = (url: string) => isFlowUrl(url) && !isTainted(url);
  const project = urls.findIndex((url) => eligible(url) && isFlowProjectUrl(url));
  if (project !== -1) {
    return project;
  }
  const anyFlow = urls.findIndex(eligible);
  return anyFlow === -1 ? null : anyFlow;
}

/**
 * When `pickTab` finds nothing: a tab the caller may navigate to Flow home rather than opening a new one.
 * A remaining Flow tab (necessarily tainted) comes first so there is never more than one Flow tab; then a blank tab.
 */
export function pickFallbackTab(urls: readonly string[]): number | null {
  const flow = urls.findIndex(isFlowUrl);
  if (flow !== -1) {
    return flow;
  }
  const blank = urls.findIndex(isBlankUrl);
  return blank === -1 ? null : blank;
}
