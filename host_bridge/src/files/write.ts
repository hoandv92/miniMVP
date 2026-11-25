import { mkdir, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative } from "node:path";
import { FilesError, FilesErrorCode } from "./errors.js";
import { DataArea, resolveSkuPath } from "./paths.js";
import { SOURCE_FOLDER } from "./intake.js";

/** Only these extensions may be written through the API (docs/contracts/host_bridge_api.md). */
export const WRITABLE_EXTENSIONS = [".json", ".txt", ".md"] as const;
const TEMP_MARKER = ".tmp-";
const JSON_INDENT = 2;

export interface WriteOptions {
  skuPattern?: RegExp;
}

export interface WriteResult {
  sku: string;
  path: string;
  bytes: number;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** True when `target` is the source folder or below it. Compared on the resolved path and case-insensitively (Windows). */
function isInsideSource(skuDir: string, target: string): boolean {
  const rel = relative(join(skuDir, SOURCE_FOLDER).toLowerCase(), target.toLowerCase());
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Writes `text` into the SKU folder atomically: a temp file next to the target, then a rename over it. */
export async function writeSkuText(dataRoot: string, sku: string, rel: string, text: string, options: WriteOptions = {}): Promise<WriteResult> {
  const target = resolveSkuPath(dataRoot, sku, rel, { area: DataArea.Sku, skuPattern: options.skuPattern });
  const skuDir = resolveSkuPath(dataRoot, sku, "", { area: DataArea.Sku, skuPattern: options.skuPattern });
  const extension = extname(target).toLowerCase();
  if (!(WRITABLE_EXTENSIONS as readonly string[]).includes(extension)) {
    throw new FilesError(FilesErrorCode.ExtensionNotAllowed, `Đuôi file "${extension}" không được ghi qua host_bridge.`, `Chỉ ghi file ${WRITABLE_EXTENSIONS.join(", ")} trong thư mục SKU.`);
  }
  const normalized = rel.replace(/\\/g, "/");
  if (isInsideSource(skuDir, target)) {
    throw new FilesError(FilesErrorCode.WriteForbidden, `Thư mục ${SOURCE_FOLDER} là dữ liệu gốc, host_bridge không ghi vào đó.`, "Ghi kết quả vào 01_analysis, 02_images, 03_content hoặc thư mục con khác của SKU.");
  }
  if (!(await isDirectory(skuDir))) {
    throw new FilesError(FilesErrorCode.SkuNotFound, `SKU ${sku} chưa có thư mục trong sku.`, `Chạy /intake ${sku} trước khi ghi file.`);
  }

  const temp = join(dirname(target), `.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}${TEMP_MARKER}${extension.slice(1)}`);
  try {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(temp, text, "utf8");
    await rename(temp, target);
  } catch (error) {
    throw new FilesError(FilesErrorCode.WriteFailed, `Không ghi được ${normalized} (${(error as NodeJS.ErrnoException).code ?? "lỗi không rõ"}).`, "Kiểm ổ đĩa còn chỗ và không có chương trình nào đang khóa file này, rồi chạy lại.");
  }
  return { sku, path: normalized, bytes: Buffer.byteLength(text, "utf8") };
}

/** JSON variant: pretty-printed with a final newline. */
export function writeSkuJson(dataRoot: string, sku: string, rel: string, content: unknown, options: WriteOptions = {}): Promise<WriteResult> {
  return writeSkuText(dataRoot, sku, rel, `${JSON.stringify(content, null, JSON_INDENT)}\n`, options);
}

/** Leftover temp files in a folder (a crash between write and rename); used by tests. */
export async function listTempFiles(dir: string): Promise<string[]> {
  return (await readdir(dir)).filter((name) => name.includes(TEMP_MARKER));
}
