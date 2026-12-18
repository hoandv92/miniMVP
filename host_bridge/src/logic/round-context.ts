/**
 * Round context rules (LOGIC-1, decision 0008): what of the brief the AI may see (never money), which scenes to avoid,
 * how scene rows are normalised for the picker, and how the round's files are put in image order for scoring.
 * Moved out of the image_round Code nodes; pure.
 */
import { promptMaxChars, ScaleAnchorMode, type ScaleAnchorModeValue } from "./scale-anchor.js";
import { DEFAULT_PICK_COUNT } from "./scenes.js";

/**
 * Brief fields that may go to the AI. Prices, promotions, budgets and fanpages never do (spec: AI does not set numbers), nor the
 * photo names of `image_fact_sources` (INT-5: never a source of allowed numbers).
 */
export const ALLOWED_BRIEF_KEYS = ["name", "category", "colors", "sizes", "gender", "age_min", "age_max", "selling_points", "material", "shape", "fragile_details", "image_facts"] as const;
/** Fields the AI only sees once the operator confirmed or wrote them (source `user`): unconfirmed image facts stay out (INT-5). */
export const CONFIRMED_ONLY_BRIEF_KEYS: readonly string[] = ["image_facts"];
/** Source of a brief item the operator confirmed or wrote. */
export const USER_SOURCE = "user";
const NO_FRAGILE_DETAILS_VI = "không có";
/** What the scorer reads when the brief lists no colours. */
const NO_PRODUCT_COLORS = "not listed";
const NO_IMAGE_FACTS_VI = "không có";
const FIRST_IMAGE_NO = 1;
/** Byte budget of the images sent to the scorer in one call (reference photos plus the round's images, inline base64). */
export const SCORING_MAX_IMAGE_BYTES = 18_000_000;

export interface ContextError {
  code: string;
  message_vi: string;
  action_vi: string;
}

type Row = Record<string, unknown>;

export interface RoundContextInput {
  sku: string;
  round: number;
  keep: readonly number[];
  recent_scene_window: number;
  explore_ratio: number;
  /** Row of this SKU in `skus` (category, scene_ids). */
  sku_row: Row;
  /** Parsed `01_analysis/brief.json`: fields are `{value, source}` items or plain values. */
  brief: Row;
  /** Every `skus` row. */
  skus: readonly Row[];
  /** Every `scenes` row. */
  scenes: readonly Row[];
  /** `settings.scale_anchor` as resolved by `resolveImageSettings` (ANC-8); missing means on. */
  scale_anchor?: ScaleAnchorModeValue;
  /** The previous round's `script.json` of a partial redo (IMG-5); missing for a new set or the first round. */
  prev_script?: unknown;
  /** Shot numbers being made again (the images not kept); with `prev_script` they get the `redo_scene_hint`. */
  redo_shots?: readonly number[];
}

export interface RoundContext {
  /** Line for the script request: each redone shot's previous scene, kept unless the feedback asks for another place (IMG-5); empty when nothing applies. */
  redo_scene_hint: string;
  reference_files: string[];
  /** Scale anchor photo of the SKU (ANC-3), null for an older brief or when the switch is off. */
  scale_anchor_file: string | null;
  /** Reference files that are the same source photo as the anchor (`reference_images[i] === scale_anchor_image`); empty without an anchor (ANC-3). */
  anchor_duplicate_files: string[];
  /** Characters the script writer may use for `prompt_en` (ANC-4): 360, or less when the anchor sentence follows. */
  prompt_max_chars: number;
  /** Confirmed `image_facts` as one line for the scorer and the script writer (ANC-5, ANC-7), or "không có". */
  image_facts_text: string;
  /** Colour variants of the product from the brief (`colors`), joined by `, `; the scorer must accept each of them. */
  product_colors_text: string;
  sanitized_brief: Row;
  category: string;
  fragile_details_text: string;
  recent_scene_ids: string[];
  scenes_for_pick: { scene_id: string; categories: unknown; uses: number; wins: number; active: boolean; last_used_at: string | null }[];
  pick_scenes_body: { category: string; scenes: RoundContext["scenes_for_pick"]; recent_scene_ids: string[]; n: number; explore_ratio: number; seed: string };
}

export type RoundContextResult = { ok: true; context: RoundContext } | { ok: false; error: ContextError };

const fail = (code: string, message_vi: string, action_vi: string): { ok: false; error: ContextError } => ({ ok: false, error: { code, message_vi, action_vi } });

/** A brief item is `{value, source}`; older files hold the bare value. */
export function itemValue(entry: unknown): unknown {
  return entry !== null && typeof entry === "object" && "value" in (entry as Row) ? (entry as Row).value : entry;
}

/** Whether a brief item is `{value, source: "user"}`: the operator wrote or confirmed it. */
export function isUserItem(entry: unknown): boolean {
  return entry !== null && typeof entry === "object" && (entry as Row).source === USER_SOURCE;
}

/**
 * The plain values of the brief fields the AI may see (ALLOWED_BRIEF_KEYS); money, promo, budget and fanpages are dropped, and so are
 * the CONFIRMED_ONLY_BRIEF_KEYS fields the operator has not confirmed.
 */
export function briefForAi(brief: Row): Row {
  const out: Row = {};
  for (const key of ALLOWED_BRIEF_KEYS) {
    if (CONFIRMED_ONLY_BRIEF_KEYS.includes(key) && !isUserItem(brief[key])) continue;
    const value = itemValue(brief[key]);
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

/** Scene ids stored as a JSON array string, an array, or nothing. */
export function idList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map(String).filter(Boolean);
  }
  if (typeof raw !== "string" || raw.trim() === "") {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function count(raw: unknown): number {
  return raw === null || raw === undefined || raw === "" ? 0 : Math.max(0, Number(raw) || 0);
}

function recentSceneIds(input: RoundContextInput, category: string): string[] {
  const sameCategory = input.skus
    .filter((row) => row.sku && row.sku !== input.sku && String(row.category ?? "").trim() === category && idList(row.scene_ids).length > 0)
    .sort((a, b) => (Date.parse(String(b.created_at ?? "")) || 0) - (Date.parse(String(a.created_at ?? "")) || 0))
    .slice(0, input.recent_scene_window);
  const recent = new Set<string>();
  for (const row of sameCategory) {
    for (const id of idList(row.scene_ids)) {
      recent.add(id);
    }
  }
  // Redoing the whole set must not repeat the scenes this SKU already used.
  if (input.round >= 2 && input.keep.length === 0) {
    for (const id of idList(input.sku_row.scene_ids)) {
      recent.add(id);
    }
  }
  return [...recent];
}

export type PickableScene = Omit<RoundContext["scenes_for_pick"][number], "categories"> & { categories: string | readonly string[] };

function categoriesOf(raw: unknown): string | readonly string[] {
  if (Array.isArray(raw)) {
    return raw.map(String);
  }
  return raw === undefined || raw === null ? "[]" : String(raw);
}

/** `scenes` rows as n8n returns them (JSON text categories, empty counters, extra columns) in the shape the scene pickers take. */
export function normalizeSceneRows(rows: readonly Row[]): PickableScene[] {
  return rows
    .filter((row) => row.scene_id)
    .map((row) => ({
      scene_id: String(row.scene_id),
      categories: categoriesOf(row.categories),
      uses: count(row.uses),
      wins: count(row.wins),
      active: row.active === undefined || row.active === null ? true : Boolean(row.active),
      last_used_at: row.last_used_at ? String(row.last_used_at) : null,
    }));
}

/**
 * Intake copies `reference_images[i]` (a `00_source` file) to `reference_files[i]`, and the anchor source to `anchor.<ext>`; when
 * both are one source photo the names differ but the bytes are the same. Pairs them by position and returns the copies of the anchor.
 */
function anchorDuplicateFiles(referenceImages: unknown, referenceFiles: readonly string[], anchorImage: unknown): string[] {
  if (!Array.isArray(referenceImages) || typeof anchorImage !== "string" || anchorImage.trim() === "") {
    return [];
  }
  const anchor = anchorImage.replace(/\\/g, "/");
  return referenceFiles.filter((_file, index) => String(referenceImages[index] ?? "").replace(/\\/g, "/") === anchor);
}

/**
 * IMG-5: a redone shot keeps the scene it had (`shots[].scene_id`, or the script's top `scene_id` for an older script) unless the
 * reviewer's feedback asks for another place. Returns "" when there is nothing to keep.
 */
function redoSceneHint(prevScript: unknown, redoShots: readonly number[] | undefined): string {
  if (prevScript === null || typeof prevScript !== "object" || !redoShots || redoShots.length === 0) {
    return "";
  }
  const { scene_id: top, shots } = prevScript as { scene_id?: unknown; shots?: unknown };
  const sceneOfShot = new Map<number, string>();
  if (Array.isArray(shots)) {
    for (const shot of shots) {
      const { shot_no, scene_id } = (shot ?? {}) as { shot_no?: unknown; scene_id?: unknown };
      if (Number.isInteger(shot_no) && typeof scene_id === "string" && scene_id.trim() !== "") sceneOfShot.set(Number(shot_no), scene_id.trim());
    }
  }
  const topScene = typeof top === "string" && top.trim() !== "" ? top.trim() : null;
  const parts = redoShots
    .map((no) => ({ no, scene: sceneOfShot.get(no) ?? topScene }))
    .filter((entry): entry is { no: number; scene: string } => entry.scene !== null)
    .map(({ no, scene }) => `shot ${no}: ${scene}`);
  if (parts.length === 0) {
    return "";
  }
  return `Previous scene of each shot being made again (${parts.join("; ")}). Keep each shot in its previous scene_id unless the feedback asks for a different place.`;
}

/** Everything the round needs from brief, SKU rows and scenes; errors carry the Vietnamese message the Code node throws. */
export function buildRoundContext(input: RoundContextInput): RoundContextResult {
  const rawRefs = itemValue(input.brief.reference_files);
  if (!Array.isArray(rawRefs) || rawRefs.length === 0) {
    return fail("BRIEF_NO_REFERENCES", "Thiếu reference_files trong 01_analysis/brief.json.", "Hãy xác nhận lại thông tin SKU hoặc kiểm thư mục 01_analysis/reference/.");
  }
  const reference_files = rawRefs.map((path) => String(path).replace(/\\/g, "/")).filter(Boolean);
  if (reference_files.length === 0) {
    return fail("BRIEF_NO_REFERENCES", "Danh sách reference_files trong brief.json rỗng.", "Xác nhận lại thông tin SKU để chọn lại ảnh tham chiếu.");
  }

  const sanitized_brief = briefForAi(input.brief);
  const rawAnchor = itemValue(input.brief.scale_anchor_file);
  const scale_anchor_file = input.scale_anchor !== ScaleAnchorMode.Off && typeof rawAnchor === "string" && rawAnchor.trim() !== "" ? rawAnchor.replace(/\\/g, "/") : null;
  const anchor_duplicate_files = scale_anchor_file === null ? [] : anchorDuplicateFiles(itemValue(input.brief.reference_images), reference_files, itemValue(input.brief.scale_anchor_image));
  const facts = Array.isArray(sanitized_brief.image_facts) ? sanitized_brief.image_facts.map(String).filter((fact) => fact.trim() !== "") : [];
  const image_facts_text = facts.length > 0 ? facts.join("; ") : NO_IMAGE_FACTS_VI;
  const colorList = Array.isArray(sanitized_brief.colors) ? sanitized_brief.colors.map(String).filter((color) => color.trim() !== "") : [];
  const product_colors_text = colorList.length > 0 ? colorList.join(", ") : NO_PRODUCT_COLORS;

  const category = String(sanitized_brief.category ?? input.sku_row.category ?? "").trim();
  if (category === "") {
    return fail("CATEGORY_MISSING", "Thiếu category trong brief.json và bảng skus.", "Xác nhận lại thông tin SKU và chọn ngành hàng.");
  }

  const fragile = sanitized_brief.fragile_details;
  const fragileList = Array.isArray(fragile) ? fragile.filter(Boolean) : fragile ? [String(fragile)] : [];
  const fragile_details_text = fragileList.length > 0 ? fragileList.join(", ") : NO_FRAGILE_DETAILS_VI;

  const scenes_for_pick = normalizeSceneRows(input.scenes);
  if (scenes_for_pick.filter((scene) => scene.active).length === 0) {
    return fail("NO_ACTIVE_SCENES", "Bảng scenes trên n8n chưa có bối cảnh nào hoạt động.", "Chạy n8n/scripts/import-scenes.mjs để nhập bối cảnh trước.");
  }

  const recent_scene_ids = recentSceneIds(input, category);
  return {
    ok: true,
    context: {
      redo_scene_hint: redoSceneHint(input.prev_script, input.redo_shots),
      reference_files,
      scale_anchor_file,
      anchor_duplicate_files,
      prompt_max_chars: promptMaxChars(scale_anchor_file !== null),
      image_facts_text,
      product_colors_text,
      sanitized_brief,
      category,
      fragile_details_text,
      recent_scene_ids,
      scenes_for_pick,
      pick_scenes_body: { category, scenes: scenes_for_pick, recent_scene_ids, n: DEFAULT_PICK_COUNT, explore_ratio: input.explore_ratio, seed: `${input.sku}-r${input.round}` },
    },
  };
}

export interface MatchFilesInput {
  sku: string;
  round: number;
  images_per_set: number;
  reference_files: readonly string[];
  /** New images from the Flow job, by image number (as text). */
  generated_by_shot: Record<string, string | null | undefined>;
  /** Images kept from the previous round, copied into this round's folder. */
  kept_files: readonly string[];
}

export type MatchFilesResult =
  | { ok: true; ordered_round_files: string[]; all_image_paths: string[]; max_total_bytes: number }
  | { ok: false; error: ContextError };

/** Puts the round's images in image order (new from Flow, otherwise kept) and lists the files the scorer must read. */
export function matchRoundFiles(input: MatchFilesInput): MatchFilesResult {
  const ordered: string[] = [];
  for (let n = FIRST_IMAGE_NO; n <= input.images_per_set; n += 1) {
    let path: string | null = input.generated_by_shot[String(n)] ?? null;
    if (!path) {
      const pattern = new RegExp(`/image_s?${n}\\.[^/]+$`, "i");
      path = input.kept_files.find((file) => pattern.test(file.replace(/\\/g, "/"))) ?? null;
    }
    if (!path) {
      return fail("ROUND_IMAGE_MISSING", `Thiếu ảnh số ${n} trong bộ ảnh vòng ${input.round} sau khi Flow hoàn tất.`, "Kiểm thư mục vòng ảnh và gõ /retry sau khi sửa.");
    }
    ordered.push(path.replace(/\\/g, "/"));
  }
  return { ok: true, ordered_round_files: ordered, all_image_paths: [...input.reference_files, ...ordered], max_total_bytes: SCORING_MAX_IMAGE_BYTES };
}
