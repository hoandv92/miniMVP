/**
 * Video files of a SKU (VID-1): only the top level of `video\` and `00_source\`, only `.mp4` and `.mov` (any case).
 */
import { readdir, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import type { VideoFile } from "../logic/video.js";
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
