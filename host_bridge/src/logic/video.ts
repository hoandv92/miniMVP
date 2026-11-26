/**
 * Which video a SKU posts with (VID-1, docs/specs/mini-mvp-detail.md section 6): `video\` first, then `00_source\` when it
 * holds exactly one video, otherwise wait for Bắp Đại Ca (folder or Telegram). Pure; the listing comes from /files/list-videos.
 */

/** Buttons `v1`…`v9` of the Telegram choice (docs/contracts/telegram.md). */
export const VIDEO_CHOICE_MAX = 9;
/** A video sent to the bot can be at most this big (Bot API file download limit). */
export const TELEGRAM_VIDEO_MAX_MB = 20;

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
