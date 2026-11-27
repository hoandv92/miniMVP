/**
 * Which video a SKU posts with (VID-1, docs/specs/mini-mvp-detail.md section 6): `video\` first, then `00_source\` when it
 * holds exactly one video, otherwise wait for Bắp Đại Ca (folder or Telegram). Pure; the listing comes from /files/list-videos.
 */

/** Buttons `v1`…`v9` of the Telegram choice (docs/contracts/telegram.md). */
export const VIDEO_CHOICE_MAX = 9;
/** A video sent to the bot can be at most this big (Bot API file download limit). */
export const TELEGRAM_VIDEO_MAX_MB = 20;
/**
 * Largest chunk `/files/read-video` returns, and the largest range launch_runner accepts from Meta in a chunked upload
 * (decision 0009, update 2026-11-27). Meta chooses each range (`start_offset`..`end_offset`); its documented example uses
 * 50 MiB (52,428,800 bytes). 64 MiB keeps room above that while bounding what n8n holds in memory for one chunk.
 */
export const VIDEO_CHUNK_MAX_BYTES = 64 * 1024 * 1024;

export interface VideoFile {
  name: string;
  /** Relative to the SKU folder, with `/`, e.g. `video/clip.mp4`. */
  path: string;
  bytes: number;
}

export interface PickVideoInput {
  sku: string;
  video: readonly VideoFile[];
  source: readonly VideoFile[];
}

export type PickVideoResult =
  | { decision: "use"; file: VideoFile; choices?: undefined; message_vi: string }
  | { decision: "ask"; file?: undefined; choices: VideoFile[]; message_vi: string }
  | { decision: "wait"; file?: undefined; choices?: undefined; message_vi: string };

const names = (files: readonly VideoFile[]) => files.map((file) => file.name).join(", ");

export function pickVideo(input: PickVideoInput): PickVideoResult {
  const { sku, video, source } = input;
  const [onlyVideo] = video;
  if (video.length === 1 && onlyVideo) {
    return { decision: "use", file: onlyVideo, message_vi: `SKU ${sku} dùng video ${onlyVideo.name} trong thư mục video.` };
  }
  if (video.length > 1) {
    const choices = video.slice(0, VIDEO_CHOICE_MAX);
    const more = video.length > VIDEO_CHOICE_MAX ? ` Chỉ hiện ${VIDEO_CHOICE_MAX} file đầu; muốn dùng file khác thì bỏ bớt file trong thư mục video.` : "";
    return { decision: "ask", choices, message_vi: `SKU ${sku} có ${video.length} video trong thư mục video. Chọn một video để đăng.${more}` };
  }
  const [onlySource] = source;
  if (source.length === 1 && onlySource) {
    return { decision: "use", file: onlySource, message_vi: `SKU ${sku} dùng video ${onlySource.name} trong thư mục 00_source.` };
  }
  if (source.length > 1) {
    return {
      decision: "wait",
      message_vi:
        `SKU ${sku} có ${source.length} video trong 00_source (${names(source)}). ` +
        `Chép video cần đăng vào D:\\camflow\\sku\\${sku}\\video\\ rồi gõ /video ${sku}.`,
    };
  }
  return {
    decision: "wait",
    message_vi:
      `SKU ${sku} chưa có video. Bỏ video (.mp4 hoặc .mov) vào D:\\camflow\\sku\\${sku}\\video\\ rồi gõ /video ${sku}, ` +
      `hoặc gửi video cho bot kèm chú thích ${sku} (tối đa ${TELEGRAM_VIDEO_MAX_MB} MB).`,
  };
}

/** Same limit in bytes: the Bot API cannot download a bigger file (getFile). */
export const TELEGRAM_VIDEO_MAX_BYTES = TELEGRAM_VIDEO_MAX_MB * 1024 * 1024;
/** Extensions of a post video (mirrors files/videos.ts VIDEO_EXTENSIONS). */
const VIDEO_FILE_EXTENSIONS: readonly string[] = [".mp4", ".mov"];
const VIDEO_MIME_EXTENSIONS: Readonly<Record<string, string>> = { "video/mp4": ".mp4", "video/quicktime": ".mov" };
const UNSAFE_NAME_RUN = /[^A-Za-z0-9._-]+/g;
const MAX_STEM_LENGTH = 80;
const TELEGRAM_NAME_SUFFIX = "_telegram";

export interface TelegramVideoInput {
  /** The message caption: must be the SKU. */
  caption?: string | null;
  file_name?: string | null;
  mime_type?: string | null;
  file_size?: number | null;
  /** Regular expression source of `settings.sku_pattern`. */
  sku_pattern: string;
  /** The SKU folder exists (checked by the route). */
  sku_exists: boolean;
}

export type TelegramVideoResult = { ok: true; sku: string; file_name: string } | { ok: false; message_vi: string };

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/** Whether a video sent to the bot may be saved to `sku\<SKU>\video\`, and under which file name (VID-1). */
export function checkTelegramVideo(input: TelegramVideoInput): TelegramVideoResult {
  const sku = String(input.caption ?? "").trim().toUpperCase();
  if (sku === "" || !new RegExp(input.sku_pattern).test(sku)) {
    return { ok: false, message_vi: "Gửi video kèm chú thích là đúng mã SKU (ví dụ GF393) để lưu vào thư mục video của SKU đó." };
  }
  if (!input.sku_exists) {
    return { ok: false, message_vi: `Chưa có SKU ${sku}. Gõ /intake ${sku} trước, rồi gửi lại video.` };
  }
  const name = String(input.file_name ?? "").trim();
  const nameExtension = extensionOf(name);
  let fileName: string;
  if (VIDEO_FILE_EXTENSIONS.includes(nameExtension)) {
    const stem = name.slice(0, name.length - nameExtension.length).replace(UNSAFE_NAME_RUN, "_").slice(0, MAX_STEM_LENGTH) || `${sku}${TELEGRAM_NAME_SUFFIX}`;
    fileName = `${stem}${name.slice(name.length - nameExtension.length)}`;
  } else if (name === "" && VIDEO_MIME_EXTENSIONS[String(input.mime_type ?? "")]) {
    fileName = `${sku}${TELEGRAM_NAME_SUFFIX}${VIDEO_MIME_EXTENSIONS[String(input.mime_type)]}`;
  } else {
    return { ok: false, message_vi: `Chỉ nhận video .mp4 hoặc .mov cho SKU ${sku}. Đổi định dạng rồi gửi lại.` };
  }
  if (Number(input.file_size ?? 0) > TELEGRAM_VIDEO_MAX_BYTES) {
    return {
      ok: false,
      message_vi: `Video quá ${TELEGRAM_VIDEO_MAX_MB} MB, bot không tải được. Hãy bỏ vào D:\\camflow\\sku\\${sku}\\video\\ rồi gõ /video ${sku}.`,
    };
  }
  return { ok: true, sku, file_name: fileName };
}
