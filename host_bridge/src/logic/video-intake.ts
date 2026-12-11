/**
 * Which videos in a SKU's `00_source` /intake moves into `video\` (VIN-2, VIN-9; docs/specs/2026-12-11-video-intake.md).
 * Pure: the file layer reads the names and renames the files, this module only decides and words the note.
 * Selecting the video a post uses stays VID-1 (`files/videos.ts`); nothing here touches it.
 */

/** The only extension taken in; `.mov` is refused for real runs (P5), so it never reaches `video\` through intake. */
export const INTAKE_VIDEO_EXTENSION = ".mp4";
/** Extensions that make a file "a video" for this rule, so a wrong name is reported while a photo or a text file is not. */
const VIDEO_LIKE_EXTENSIONS: readonly string[] = [INTAKE_VIDEO_EXTENSION, ".mov", ".m4v", ".avi", ".mkv", ".webm"];
const MIN_NUMBER_DIGITS = 2;
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

export enum VideoSkipReason {
  BadName = "bad_name",
  NotMp4 = "not_mp4",
  AlreadyInVideo = "already_in_video",
  MoveFailed = "move_failed",
}

export interface SkippedVideo {
  file: string;
  reason: VideoSkipReason;
  /** Extra text for the note, e.g. the error code of a failed move. */
  detail?: string;
}

export interface IntakeVideoPlan {
  /** Right-named `.mp4` files, ordered by their number. */
  move: string[];
  skip: SkippedVideo[];
}

const REASON_TEXT_VI: Readonly<Record<VideoSkipReason, string>> = {
  [VideoSkipReason.BadName]: "sai tên (cần dạng MÃ_01.mp4)",
  [VideoSkipReason.NotMp4]: "chỉ nhận .mp4",
  [VideoSkipReason.AlreadyInVideo]: "đã có trong video",
  [VideoSkipReason.MoveFailed]: "không chuyển được",
};

function splitName(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? { stem: name, extension: "" } : { stem: name.slice(0, dot), extension: name.slice(dot).toLowerCase() };
}

function numberPattern(sku: string): RegExp {
  return new RegExp(`^${sku.replace(REGEX_SPECIALS, "\\$&")}_(\\d{${MIN_NUMBER_DIGITS},})$`, "i");
}

/** Splits the file names of `00_source` into the videos to move and the video-like files to report (VIN-2). */
export function planIntakeVideos(sku: string, names: readonly string[]): IntakeVideoPlan {
  const pattern = numberPattern(sku);
  const move: { name: string; number: number }[] = [];
  const skip: SkippedVideo[] = [];
  for (const name of names) {
    const { stem, extension } = splitName(name);
    if (!VIDEO_LIKE_EXTENSIONS.includes(extension)) {
      continue;
    }
    const match = pattern.exec(stem);
    if (!match) {
      skip.push({ file: name, reason: VideoSkipReason.BadName });
    } else if (extension !== INTAKE_VIDEO_EXTENSION) {
      skip.push({ file: name, reason: VideoSkipReason.NotMp4 });
    } else {
      move.push({ name, number: Number(match[1]) });
    }
  }
  move.sort((a, b) => a.number - b.number || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { move: move.map((item) => item.name), skip };
}

/** The line added to the /intake reply (VIN-9); `null` when there is nothing to say. */
export function videoIntakeNote(moved: readonly string[], skipped: readonly SkippedVideo[]): string | null {
  if (moved.length === 0 && skipped.length === 0) {
    return null;
  }
  const parts: string[] = [];
  if (moved.length > 0) {
    parts.push(`Đã chuyển ${moved.length} video sang video`);
  }
  if (skipped.length > 0) {
    const items = skipped.map((item) => `${item.file} (${REASON_TEXT_VI[item.reason]}${item.detail ? `: ${item.detail}` : ""})`);
    parts.push(`bỏ qua ${skipped.length}: ${items.join(", ")}`);
  }
  return parts.join("; ");
}
