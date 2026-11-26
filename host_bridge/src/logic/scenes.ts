export const DEFAULT_PICK_COUNT = 5;
export const DEFAULT_EXPLORE_RATIO = 0.3;
export const FALLBACK_CATEGORY = "all";

export interface SceneRecord {
  scene_id: string;
  /** JSON array string from n8n Data Tables, semicolon-delimited string, or string array. */
  categories: string | readonly string[];
  uses?: number;
  wins?: number;
  active?: boolean;
  last_used_at?: string | null;
}

export interface PickScenesInput {
  category: string;
  scenes: readonly SceneRecord[];
  recent_scene_ids?: readonly string[];
  n?: number;
  explore_ratio?: number;
  seed?: string | number;
}

export interface PickScenesResult {
  scene_ids: string[];
}

interface NormalizedScene {
  scene_id: string;
  exactCategory: boolean;
  uses: number;
  wins: number;
  winRate: number;
  tieJitter: number;
}

/** Deterministic 32-bit PRNG (Mulberry32) hashed from an arbitrary string/number seed. */
export function makeRng(seed: string | number | undefined): () => number {
  if (seed === undefined) {
    return Math.random;
  }
  const str = String(seed);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  let state = h || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseCategories(raw: string | readonly string[]): string[] {
  if (Array.isArray(raw)) {
    return raw.map((c) => String(c).trim()).filter(Boolean);
  }
  const text = String(raw).trim();
  if (text.startsWith("[")) {
    try {
      const arr = JSON.parse(text);
      if (Array.isArray(arr)) {
        return arr.map((c) => String(c).trim()).filter(Boolean);
      }
    } catch {
      // fall through to delimiter split
    }
  }
  return text
    .split(/[;,]+/)
    .map((c) => c.trim())
    .filter(Boolean);
}

function selectFromPool(pool: readonly NormalizedScene[], targetTotal: number, exploreRatio: number): string[] {
  if (pool.length === 0 || targetTotal <= 0) {
    return [];
  }
  const n = Math.min(targetTotal, pool.length);
  const exploreTarget = Math.min(n, Math.max(0, Math.round(n * exploreRatio)));
  const exploitTarget = n - exploreTarget;

  const winners = pool
    .filter((s) => s.wins > 0)
    .sort((a, b) => b.winRate - a.winRate || b.wins - a.wins || a.tieJitter - b.tieJitter);
  const explore = pool
    .filter((s) => s.wins === 0)
    .sort((a, b) => a.uses - b.uses || a.tieJitter - b.tieJitter);

  const chosen = new Set<string>();
  const out: string[] = [];

  for (const s of winners) {
    if (out.length >= exploitTarget) break;
    chosen.add(s.scene_id);
    out.push(s.scene_id);
  }

  const explorePicked: string[] = [];
  for (const s of explore) {
    if (explorePicked.length >= exploreTarget) break;
    chosen.add(s.scene_id);
    explorePicked.push(s.scene_id);
  }
  out.push(...explorePicked);

  // Backfill unfilled slots (e.g. Day 1 with 0 winners, or mature pool with 0 untested scenes).
  if (out.length < n) {
    const rest = [...explore, ...winners].filter((s) => !chosen.has(s.scene_id));
    for (const s of rest) {
      if (out.length >= n) break;
      chosen.add(s.scene_id);
      out.push(s.scene_id);
    }
  }
  return out;
}

/**
 * Picks `n` candidate scenes (~70% winners ranked by wins/uses, ~30% untested/low-use explore).
 * Excludes `recent_scene_ids`; prefers exact `category` first, supplementing from `all` when needed.
 */
export function pickScenes(input: PickScenesInput): PickScenesResult {
  const n = input.n ?? DEFAULT_PICK_COUNT;
  const exploreRatio = input.explore_ratio ?? DEFAULT_EXPLORE_RATIO;
  const rng = makeRng(input.seed);
  const recentSet = new Set(input.recent_scene_ids ?? []);
  const targetCategory = input.category.trim();

  const exactFresh: NormalizedScene[] = [];
  const fallbackFresh: NormalizedScene[] = [];
  const exactRecent: NormalizedScene[] = [];
  const fallbackRecent: NormalizedScene[] = [];
  const seen = new Set<string>();

  for (const raw of input.scenes) {
    if (raw.active === false || !raw.scene_id || seen.has(raw.scene_id)) {
      continue;
    }
    const cats = parseCategories(raw.categories);
    const isExact = cats.includes(targetCategory);
    const isFallback = !isExact && cats.includes(FALLBACK_CATEGORY);
    if (!isExact && !isFallback) {
      continue;
    }
    seen.add(raw.scene_id);
    const uses = Math.max(0, Number(raw.uses ?? 0));
    const wins = Math.max(0, Number(raw.wins ?? 0));
    const item: NormalizedScene = {
      scene_id: raw.scene_id,
      exactCategory: isExact,
      uses,
      wins,
      winRate: wins > 0 ? wins / Math.max(1, uses) : 0,
      tieJitter: rng(),
    };
    if (recentSet.has(raw.scene_id)) {
      (isExact ? exactRecent : fallbackRecent).push(item);
    } else {
      (isExact ? exactFresh : fallbackFresh).push(item);
    }
  }

  const chosen = selectFromPool(exactFresh, n, exploreRatio);
  if (chosen.length < n) {
    chosen.push(...selectFromPool(fallbackFresh, n - chosen.length, exploreRatio));
  }
  if (chosen.length < n) {
    chosen.push(...selectFromPool([...exactRecent, ...fallbackRecent], n - chosen.length, exploreRatio));
  }
  return { scene_ids: chosen };
}
