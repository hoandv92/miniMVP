/**
 * Video files of a SKU (VID-1): only the top level of `video\` and `00_source\`, only `.mp4` and `.mov` (any case).
 */
import { createReadStream, type ReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { VIDEO_CHUNK_MAX_BYTES, type VideoFile } from "../logic/video.js";

export { VIDEO_CHUNK_MAX_BYTES };
import { FilesError, FilesErrorCode } from "./errors.js";
import { DataArea, resolveSkuPath } from "./paths.js";

export const VIDEO_EXTENSIONS: readonly string[] = [".mp4", ".mov"];
export const VIDEO_DIR = "video";
export const SOURCE_DIR = "00_source";

export interface SkuVideos {
  sku: string;
  video: VideoFile[];
  source: VideoFile[];
}

async function videosIn(skuRoot: string, folder: string): Promise<VideoFile[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(join(skuRoot, folder), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files = entries.filter((entry) => entry.isFile() && VIDEO_EXTENSIONS.includes(extname(entry.name).toLowerCase()));
  const listed = await Promise.all(
    files.map(async (entry) => ({ name: entry.name, path: `${folder}/${entry.name}`, bytes: (await stat(join(skuRoot, folder, entry.name))).size })),
  );
  return listed.sort((a, b) => a.name.localeCompare(b.name));
}

export async function listSkuVideos(dataRoot: string, sku: string, options: { skuPattern?: RegExp } = {}): Promise<SkuVideos> {
  const skuRoot = resolveSkuPath(dataRoot, sku, "", { area: DataArea.Sku, skuPattern: options.skuPattern });
  try {
    if (!(await stat(skuRoot)).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new FilesError(FilesErrorCode.SkuNotFound, `Không thấy thư mục SKU ${sku}.`, `Kiểm D:\\camflow\\sku\\${sku}\\ có tồn tại không (đã /intake chưa).`);
  }
  return { sku, video: await videosIn(skuRoot, VIDEO_DIR), source: await videosIn(skuRoot, SOURCE_DIR) };
}

/** Content type sent with each video extension (LCH-1: the n8n upload step forwards it to Meta). */
export const VIDEO_CONTENT_TYPES: Readonly<Record<string, string>> = { ".mp4": "video/mp4", ".mov": "video/quicktime" };
const VIDEO_FOLDERS: readonly string[] = [VIDEO_DIR, SOURCE_DIR];

export interface OpenedVideo {
  sku: string;
  path: string;
  name: string;
  /** Whole file size in bytes. */
  size: number;
  /** First byte sent. */
  offset: number;
  /** Bytes in `stream`: `length` when asked (clipped at the end of the file), otherwise size - offset. */
  length: number;
  content_type: string;
  stream: ReadStream;
}

/**
 * Opens a video of `video\` or `00_source\` (top level only) from `offset`, either to the end or for `length` bytes (clipped at
 * the end of the file, at most `VIDEO_CHUNK_MAX_BYTES`): one chunk of the Meta chunked upload, whose range Meta answers
 * (decision 0009, update 2026-11-27). The caller must consume or destroy `stream`.
 */
export async function openSkuVideo(dataRoot: string, sku: string, rel: string, options: { offset?: number; length?: number; skuPattern?: RegExp } = {}): Promise<OpenedVideo> {
  const target = resolveSkuPath(dataRoot, sku, rel, { area: DataArea.Sku, skuPattern: options.skuPattern });
  const normalized = rel.replace(/\\/g, "/");
  const parts = normalized.split("/");
  if (parts.length !== 2 || !VIDEO_FOLDERS.includes(parts[0] ?? "")) {
    throw new FilesError(FilesErrorCode.VideoPathInvalid, `Chỉ gửi video nằm ngay trong ${VIDEO_DIR}\\ hoặc ${SOURCE_DIR}\\ (nhận "${normalized}").`, "Dùng đường dẫn do /files/list-videos trả về, ví dụ video/clip.mp4.");
  }
  const extension = extname(target).toLowerCase();
  const contentType = VIDEO_CONTENT_TYPES[extension];
  if (!contentType) {
    throw new FilesError(FilesErrorCode.ExtensionNotAllowed, `Chỉ gửi file video ${VIDEO_EXTENSIONS.join(", ")} (nhận "${normalized}").`, "Chọn file .mp4 hoặc .mov trong thư mục video của SKU.");
  }
  const wanted = options.length;
  if (wanted !== undefined && (!Number.isInteger(wanted) || wanted < 1 || wanted > VIDEO_CHUNK_MAX_BYTES)) {
    throw new FilesError(FilesErrorCode.VideoLengthInvalid, `Độ dài đọc ${wanted} không hợp lệ (cần số nguyên từ 1 tới ${VIDEO_CHUNK_MAX_BYTES} byte).`, "Gửi length = end_offset - start_offset Meta trả về, không quá giới hạn một phần.");
  }
  let size: number;
  try {
    const info = await stat(target);
    if (!info.isFile()) throw Object.assign(new Error("not a file"), { code: "ENOENT" });
    size = info.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new FilesError(FilesErrorCode.SkuFileNotFound, `Không thấy video ${normalized} trong SKU ${sku}.`, `Gõ /video ${sku} để chọn lại video.`);
    }
    throw error;
  }
  const offset = options.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0 || offset >= size) {
    throw new FilesError(FilesErrorCode.VideoOffsetInvalid, `Vị trí đọc ${offset} không nằm trong video ${normalized} (${size} byte).`, "Gửi offset từ 0 tới kích thước file trừ 1, đúng start_offset Meta trả về.");
  }
  const length = wanted === undefined ? size - offset : Math.min(wanted, size - offset);
  return { sku, path: normalized, name: basename(target), size, offset, length, content_type: contentType, stream: createReadStream(target, { start: offset, end: offset + length - 1 }) };
}
