/**
 * Pancake answers read as decisions (PCK-1; contract "Pancake quick reply", P3-P6). Pure: the sub-workflow calls Pancake and
 * sends each answer here. Shapes come from the ecom-flow code that already syncs real templates; anything that does not match
 * is an error, never a guess. Never creates a URL, never overwrites an existing shortcut.
 */
import type { LogicIssue } from "./issue.js";
import { PANCAKE_TAG } from "./pancake.js";

export const PancakeOp = { Find: "find", Upload: "upload", Build: "build", Save: "save" } as const;
export type PancakeOp = (typeof PancakeOp)[keyof typeof PancakeOp];

const HTTP_OK_MIN = 200;
const HTTP_OK_MAX = 299;
const HTTPS_PREFIX = "https:";

export interface PancakeHttpAnswer {
  statusCode?: number | null;
  body?: unknown;
}

export interface PancakeAsset {
  id: string;
  content_id: string;
  fb_id: string | null;
  url: string;
  preview_url: string;
  image_data: Record<string, unknown>;
  mime_type: string;
  name: string;
}

type QuickReply = Record<string, unknown>;

export type PancakeReplyInput =
  | { op: typeof PancakeOp.Find; shortcut: string; response: PancakeHttpAnswer }
  | { op: typeof PancakeOp.Upload; file: string; response: PancakeHttpAnswer }
  | {
      op: typeof PancakeOp.Build;
      shortcut: string;
      intro_km: string;
      offer_km: string;
      assets: readonly PancakeAsset[];
      quick_replies: readonly QuickReply[];
      current_settings_key: string;
      /** The id of this page's TEST topic (from find); missing or empty leaves the template without a topic. */
      type_id?: string | null;
      /** A fresh UUID from the caller (the function stays pure). */
      new_id: string;
    }
  | { op: typeof PancakeOp.Save; response: PancakeHttpAnswer };

export type PancakeReplyResult =
  | { ok: true; op: typeof PancakeOp.Find; decision: "stop"; existing_id: string; message_vi: string }
  | { ok: true; op: typeof PancakeOp.Find; decision: "create"; current_settings_key: string; quick_replies: QuickReply[]; type_id: string | null }
  | { ok: true; op: typeof PancakeOp.Upload; asset: PancakeAsset }
  | { ok: true; op: typeof PancakeOp.Build; quick_replies: QuickReply[]; changes: string; current_settings_key: string }
  | { ok: true; op: typeof PancakeOp.Save; saved: true }
  | { ok: false; error: LogicIssue };

const fail = (code: string, message_vi: string, action_vi: string): { ok: false; error: LogicIssue } => ({ ok: false, error: { code, message_vi, action_vi } });
const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const statusOk = (response: PancakeHttpAnswer) => typeof response.statusCode === "number" && response.statusCode >= HTTP_OK_MIN && response.statusCode <= HTTP_OK_MAX;
const bodyMessage = (body: unknown): string => (isRecord(body) ? text(body.message) || text(body.error) : "");

/** A shortcut as Pancake shows it: no leading slash, no spaces, compared without case. */
export function normalizeShortcut(shortcut: unknown): string {
  return text(shortcut).replace(/^\/+/, "").trim().toLowerCase();
}

/** Pancake sometimes answers a protocol-relative url (`//content...`). Anything that is not http(s) is no url. */
function realUrl(value: unknown): string {
  const raw = text(value);
  const url = raw.startsWith("//") ? `${HTTPS_PREFIX}${raw}` : raw;
  return /^https?:\/\//i.test(url) ? url : "";
}

function find(input: Extract<PancakeReplyInput, { op: typeof PancakeOp.Find }>): PancakeReplyResult {
  const body = input.response.body;
  const settings = isRecord(body) && isRecord(body.settings) ? body.settings : null;
  const key = settings ? text(settings.current_settings_key) : "";
  if (!statusOk(input.response) || !isRecord(body) || body.success !== true || settings === null || key === "") {
    const why = bodyMessage(body) || `HTTP ${String(input.response.statusCode ?? "không rõ")}`;
    return fail("PANCAKE_SETTINGS_INVALID", `Không đọc được cài đặt mẫu trả lời nhanh trên Pancake (${why}).`, "Kiểm credential Pancake và mã Page Pancake, rồi gõ /retry.");
  }
  // The save writes the whole list back (P5): a list that is missing, not an array or holding a non-object would be saved as a shorter list.
  const raw = settings.quick_replies;
  if (!Array.isArray(raw) || !raw.every(isRecord)) {
    return fail("PANCAKE_SETTINGS_INVALID", "Pancake trả danh sách mẫu trả lời nhanh sai dạng: không lưu để khỏi xoá mẫu của trang.", "Kiểm cài đặt mẫu trả lời nhanh trên Pancake rồi gõ /retry; báo người phụ trách kỹ thuật nếu lặp lại.");
  }
  const list = raw as QuickReply[];
  const wanted = normalizeShortcut(input.shortcut);
  const existing = list.find((item) => normalizeShortcut(item.shortcut) === wanted);
  if (existing) {
    return {
      ok: true,
      op: PancakeOp.Find,
      decision: "stop",
      existing_id: text(existing.id),
      message_vi: `Phím tắt /${text(input.shortcut).replace(/^\/+/, "")} đã có trên Pancake (không biết do ai tạo): dừng, không ghi đè.`,
    };
  }
  const topics = Array.isArray(settings.quick_reply_types) ? settings.quick_reply_types.filter(isRecord) : [];
  const tag = topics.find((topic) => text(topic.text).toLowerCase() === PANCAKE_TAG.toLowerCase());
  return { ok: true, op: PancakeOp.Find, decision: "create", current_settings_key: key, quick_replies: list, type_id: tag && text(tag.id) !== "" ? text(tag.id) : null };
}

function upload(input: Extract<PancakeReplyInput, { op: typeof PancakeOp.Upload }>): PancakeReplyResult {
  const body = input.response.body;
  const url = isRecord(body) ? realUrl(body.content_url) || realUrl(body.url) || realUrl(body.path) : "";
  if (!statusOk(input.response) || !isRecord(body) || body.success === false || url === "") {
    const why = bodyMessage(body) || "phản hồi không có content_url hợp lệ";
    return fail("PANCAKE_UPLOAD_FAILED", `Không tải được ${input.file} lên kho ảnh Pancake: ${why}.`, "Kiểm file và credential Pancake rồi gõ /retry; hệ thống không tự tạo đường dẫn.");
  }
  const preview = realUrl(body.content_preview_url) || realUrl(body.preview_url) || url;
  const mime = text(body.mime_type);
  return {
    ok: true,
    op: PancakeOp.Upload,
    asset: {
      id: text(body.id),
      content_id: text(body.content_id),
      fb_id: body.fb_id === undefined || body.fb_id === null ? null : text(body.fb_id),
      url,
      preview_url: preview,
      image_data: isRecord(body.image_data) ? body.image_data : {},
      mime_type: mime || "image/jpeg",
      name: text(body.name) || input.file,
    },
  };
}

const toPhoto = (asset: PancakeAsset) => ({ ...asset, selected: true });

function build(input: Extract<PancakeReplyInput, { op: typeof PancakeOp.Build }>): PancakeReplyResult {
  const wanted = normalizeShortcut(input.shortcut);
  if (wanted === "") {
    return fail("PANCAKE_SHORTCUT_INVALID", "Phím tắt trống.", "Kiểm mã SKU rồi chạy lại.");
  }
  if (input.quick_replies.some((item) => normalizeShortcut(item.shortcut) === wanted)) {
    return fail("PANCAKE_SHORTCUT_EXISTS", `Phím tắt /${text(input.shortcut)} vừa xuất hiện trên Pancake: không ghi đè.`, "Kiểm mẫu đó trên Pancake, rồi gõ /retry nếu muốn chạy lại.");
  }
  if (input.assets.length === 0 || text(input.intro_km) === "" || text(input.offer_km) === "") {
    return fail("PANCAKE_TEMPLATE_INCOMPLETE", "Mẫu thiếu ảnh hoặc văn bản.", "Chạy lại bước ảnh và dịch Khmer rồi gõ /retry.");
  }
  const message = (body: string, photos: unknown[]) => ({ message: body, message_type: "", photos, files: [], folders: [], products: [] });
  const created: QuickReply = {
    id: input.new_id,
    shortcut: text(input.shortcut).replace(/^\/+/, ""),
    type: null,
    type_id: text(input.type_id) === "" ? null : text(input.type_id),
    // Same shape as the hand-made template: message 1 holds the photos alone, then the intro, then the offer.
    messages: [message("", input.assets.map(toPhoto)), message(text(input.intro_km), []), message(text(input.offer_km), [])],
  };
  const merged: QuickReply[] = [...input.quick_replies, created];
  return { ok: true, op: PancakeOp.Build, quick_replies: merged, changes: JSON.stringify({ quick_replies: merged }), current_settings_key: input.current_settings_key };
}

function save(input: Extract<PancakeReplyInput, { op: typeof PancakeOp.Save }>): PancakeReplyResult {
  const body = input.response.body;
  if (statusOk(input.response) && isRecord(body) && body.success === true) {
    return { ok: true, op: PancakeOp.Save, saved: true };
  }
  const why = bodyMessage(body) || `HTTP ${String(input.response.statusCode ?? "không rõ")}`;
  return fail("PANCAKE_SAVE_REFUSED", `Pancake không lưu mẫu trả lời nhanh (${why}).`, "Kiểm trên Pancake xem mẫu đã có chưa, rồi gõ /retry; hệ thống sẽ đọc lại trước khi tạo.");
}

export function pancakeReply(input: PancakeReplyInput): PancakeReplyResult {
  switch (input.op) {
    case PancakeOp.Find:
      return find(input);
    case PancakeOp.Upload:
      return upload(input);
    case PancakeOp.Build:
      return build(input);
    case PancakeOp.Save:
      return save(input);
  }
}
