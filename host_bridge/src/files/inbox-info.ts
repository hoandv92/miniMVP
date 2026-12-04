/**
 * product_info.txt of a SKU still in inbox (INT-3, amend 2026-12-04): the /intake dialog reads it for defaults and writes the
 * confirmed file before the folder moves, so 00_source stays read-only. Only this one file of inbox\<sku>\ is ever written.
 */
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FilesError, FilesErrorCode } from "./errors.js";
import { PRODUCT_INFO_FILE } from "./intake.js";
import { DataArea, resolveSkuPath } from "./paths.js";

const BOM = "\uFEFF";
const TEMP_MARKER = ".tmp-";

export interface InboxInfoOptions {
  skuPattern?: RegExp;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function readText(path: string): Promise<string | null> {
  try {
    const text = (await readFile(path)).toString("utf8");
    return text.startsWith(BOM) ? text.slice(BOM.length) : text;
  } catch {
    return null;
  }
}

export interface InboxInfo {
  sku: string;
  inbox_exists: boolean;
  /** True when sku\<sku>\ exists: /intake refuses it (SKU_EXISTS), so the dialog does not start. */
  sku_exists: boolean;
  text: string | null;
}

export async function readInboxProductInfo(dataRoot: string, sku: string, options: InboxInfoOptions = {}): Promise<InboxInfo> {
  const inboxDir = resolveSkuPath(dataRoot, sku, "", { area: DataArea.Inbox, skuPattern: options.skuPattern });
  const skuDir = resolveSkuPath(dataRoot, sku, "", { area: DataArea.Sku, skuPattern: options.skuPattern });
  const inbox_exists = await isDirectory(inboxDir);
  return { sku, inbox_exists, sku_exists: await isDirectory(skuDir), text: inbox_exists ? await readText(join(inboxDir, PRODUCT_INFO_FILE)) : null };
}

/** Writes inbox\<sku>\product_info.txt atomically (temp file, then rename). The inbox folder must exist: nothing is created. */
export async function writeInboxProductInfo(dataRoot: string, sku: string, text: string, options: InboxInfoOptions = {}): Promise<{ sku: string; path: string; bytes: number }> {
  const inboxDir = resolveSkuPath(dataRoot, sku, "", { area: DataArea.Inbox, skuPattern: options.skuPattern });
  if (!(await isDirectory(inboxDir))) {
    throw new FilesError(FilesErrorCode.InboxNotFound, `Không có thư mục inbox\\${sku}: không ghi product_info.txt.`, `Bỏ ảnh, video của SKU vào D:\\camflow\\inbox\\${sku}\\ rồi gõ lại /intake ${sku}.`);
  }
  const target = join(inboxDir, PRODUCT_INFO_FILE);
  const temp = join(inboxDir, `${PRODUCT_INFO_FILE}${TEMP_MARKER}${process.pid}-${Date.now()}`);
  try {
    await writeFile(temp, text, "utf8");
    await rename(temp, target);
  } catch (error) {
    throw new FilesError(FilesErrorCode.WriteFailed, `Không ghi được inbox\\${sku}\\${PRODUCT_INFO_FILE} (${(error as NodeJS.ErrnoException).code ?? "lỗi không rõ"}).`, "Đóng chương trình đang mở file đó rồi bấm Xác nhận lại, hoặc gõ lại /intake.");
  }
  return { sku, path: PRODUCT_INFO_FILE, bytes: Buffer.byteLength(text, "utf8") };
}
