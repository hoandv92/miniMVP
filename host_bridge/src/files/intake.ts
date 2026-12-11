import { cp, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { type SkippedVideo, videoIntakeNote } from "../logic/video-intake.js";
import { FilesError, FilesErrorCode } from "./errors.js";
import { moveIntakeVideos } from "./intake-videos.js";
import { DataArea, resolveSkuPath } from "./paths.js";
import { CONTENT_DIR, IMAGES_DIR } from "./versions.js";
import { VIDEO_DIR } from "./videos.js";

/** Folders created next to `00_source` when a SKU is taken in (docs/specs/mini-mvp-detail.md section 6). */
export const SKU_SUBFOLDERS = ["01_analysis", IMAGES_DIR, CONTENT_DIR, "04_launch", "05_result", "video"] as const;
export const SOURCE_FOLDER = "00_source";
export const PRODUCT_INFO_FILE = "product_info.txt";

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm"]);
const ERROR_CODE_CROSS_DEVICE = "EXDEV";
const ERROR_CODE_EXISTS = "EEXIST";
const BOM = "\uFEFF";

export type SourceFileKind = "image" | "video" | "other";

export interface SourceFile {
  /** Relative to `00_source`, always with `/`. */
  path: string;
  kind: SourceFileKind;
  bytes: number;
}

export interface IntakeResult {
  sku: string;
  source_files: SourceFile[];
  product_info_text: string | null;
  /** VIN-5: `SKU_NN.mp4` files moved into `video\`, the video files left in `00_source` with the reason, and the Telegram line. */
  videos_moved: string[];
  videos_skipped: SkippedVideo[];
  videos_note_vi: string | null;
}

/** The file-system calls the intake needs; tests replace them to simulate another drive or a failure. */
export interface IntakeFs {
  rename(from: string, to: string): Promise<void>;
  cp(from: string, to: string): Promise<void>;
}

export interface IntakeOptions {
  skuPattern?: RegExp;
  fs?: IntakeFs;
}

const realFs: IntakeFs = {
  rename: (from, to) => rename(from, to),
  cp: (from, to) => cp(from, to, { recursive: true, errorOnExist: true, force: false }),
};

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (errnoCode(error) === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function kindOf(name: string): SourceFileKind {
  const dot = name.lastIndexOf(".");
  const extension = dot < 0 ? "" : name.slice(dot).toLowerCase();
  if (IMAGE_EXTENSIONS.has(extension)) {
    return "image";
  }
  return VIDEO_EXTENSIONS.has(extension) ? "video" : "other";
}

/** Every file under `root` with its size, sorted by path. Folders are walked, not listed. */
export async function listFiles(root: string): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        files.push({ path: relative(root, full).split(sep).join("/"), kind: kindOf(entry.name), bytes: (await stat(full)).size });
      }
    }
  }
  await walk(root);
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function sameFiles(a: SourceFile[], b: SourceFile[]): boolean {
  return a.length === b.length && a.every((file, index) => file.path === b[index]?.path && file.bytes === b[index]?.bytes);
}

/** Moves a folder: a rename inside one drive; across drives copy, verify every file and size, then delete the source. */
async function moveFolder(from: string, to: string, ops: IntakeFs): Promise<void> {
  try {
    await ops.rename(from, to);
    return;
  } catch (error) {
    if (errnoCode(error) !== ERROR_CODE_CROSS_DEVICE) {
      throw error;
    }
  }
  const before = await listFiles(from);
  await ops.cp(from, to);
  const after = await listFiles(to);
  if (!sameFiles(before, after)) {
    await rm(to, { recursive: true, force: true });
    throw new FilesError(
      FilesErrorCode.CopyMismatch,
      `Chép từ ${SOURCE_FOLDER} sang ổ đĩa khác không đủ file hoặc sai dung lượng (${after.length}/${before.length} file), nên host_bridge giữ nguyên thư mục trong inbox.`,
      "Kiểm ổ đĩa đích còn chỗ trống rồi chạy /intake lại; thư mục trong inbox chưa bị đụng tới.",
    );
  }
  await rm(from, { recursive: true, force: true });
}

/** Strips a UTF-8 BOM that Windows editors add. */
function decodeText(buffer: Buffer): string {
  const text = buffer.toString("utf8");
  return text.startsWith(BOM) ? text.slice(1) : text;
}

/**
 * Takes a SKU in: inbox\<sku>\ becomes sku\<sku>\00_source\ with the standard sub-folders next to it.
 * Order of refusals: invalid SKU (PathGuardError), SKU_EXISTS, INBOX_NOT_FOUND. On any failure the inbox folder is left as it was.
 */
export async function intakeSku(dataRoot: string, sku: string, options: IntakeOptions = {}): Promise<IntakeResult> {
  const ops = options.fs ?? realFs;
  const inboxDir = resolveSkuPath(dataRoot, sku, "", { area: DataArea.Inbox, skuPattern: options.skuPattern });
  const skuDir = resolveSkuPath(dataRoot, sku, "", { area: DataArea.Sku, skuPattern: options.skuPattern });
  const sourceDir = join(skuDir, SOURCE_FOLDER);

  if (await exists(skuDir)) {
    throw new FilesError(FilesErrorCode.SkuExists, `SKU ${sku} đã có thư mục trong sku, host_bridge không ghi đè.`, "Dùng mã SKU khác, hoặc xóa thư mục cũ bằng tay nếu chắc chắn không cần.");
  }
  if (!(await exists(inboxDir))) {
    throw new FilesError(FilesErrorCode.InboxNotFound, `Không có thư mục inbox\\${sku}.`, `Bỏ ảnh, video và product_info.txt của SKU vào D:\\camflow\\inbox\\${sku}\\ rồi gõ lại /intake ${sku}.`);
  }

  await mkdir(join(dataRoot, DataArea.Sku), { recursive: true });
  try {
    await mkdir(skuDir);
  } catch (error) {
    if (errnoCode(error) === ERROR_CODE_EXISTS) {
      throw new FilesError(FilesErrorCode.SkuExists, `SKU ${sku} đã có thư mục trong sku, host_bridge không ghi đè.`, "Dùng mã SKU khác, hoặc xóa thư mục cũ bằng tay nếu chắc chắn không cần.");
    }
    throw error;
  }
  try {
    await moveFolder(inboxDir, sourceDir, ops);
    for (const folder of SKU_SUBFOLDERS) {
      await mkdir(join(skuDir, folder));
    }
  } catch (error) {
    if (error instanceof FilesError) {
      await rm(skuDir, { recursive: true, force: true });
      throw error;
    }
    // The inbox folder still exists when the move failed; only drop the skeleton if it holds no source yet.
    if (!(await exists(inboxDir))) {
      throw new FilesError(FilesErrorCode.IntakeFailed, `Chuyển ${sku} gặp lỗi sau khi thư mục inbox đã di chuyển; dữ liệu nằm ở sku\\${sku}\\${SOURCE_FOLDER}.`, "Mở sku\\" + sku + " kiểm các thư mục con, tạo thiếu bằng tay hoặc báo MeoHuHong.");
    }
    await rm(skuDir, { recursive: true, force: true });
    throw new FilesError(FilesErrorCode.IntakeFailed, `Không chuyển được inbox\\${sku} sang sku (${errnoCode(error) ?? "lỗi không rõ"}).`, "Đóng chương trình đang mở file trong thư mục đó (trình xem ảnh, trình phát video) rồi chạy /intake lại; thư mục inbox còn nguyên.");
  }

  const videos = await moveIntakeVideos(sku, sourceDir, join(skuDir, VIDEO_DIR), ops);
  const source_files = await listFiles(sourceDir);
  const infoPath = join(sourceDir, PRODUCT_INFO_FILE);
  const product_info_text = (await exists(infoPath)) ? decodeText(await readFile(infoPath)) : null;
  return { sku, source_files, product_info_text, videos_moved: videos.moved, videos_skipped: videos.skipped, videos_note_vi: videoIntakeNote(videos.moved, videos.skipped) };
}
