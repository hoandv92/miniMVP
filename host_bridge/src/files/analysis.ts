import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { FilesError, FilesErrorCode } from "./errors.js";
import { listFiles, PRODUCT_INFO_FILE, SOURCE_FOLDER } from "./intake.js";
import { DataArea, MAX_REL_PATH_LENGTH, PathErrorCode, PathGuardError, resolveSkuPath } from "./paths.js";

export const SOP_EXTENSIONS = [".md", ".json", ".csv"] as const;
export const GEMINI_IMAGE_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};
/** Up to 14 source photos for the analysis call (INT-4, amend 2026-12-11; ten photos took 28-37 s on H0422). */
export const DEFAULT_MAX_SOURCE_IMAGES = 14;
/** 14 MB raw ≈ 18.7 MB base64, under the 20 MB request limit of Gemini and the 25 MB body limit of the relay. Photos are never shrunk so text stays readable. */
export const DEFAULT_MAX_SOURCE_INLINE_BYTES = 14_000_000;
/** 12 MB raw ≈ 16 MB base64 for explicit multi-image scoring (`paths`), safely under Gemini's 20 MB limit. */
export const DEFAULT_MAX_INLINE_BYTES = 12_000_000;
export const MIN_PREFERRED_IMAGE_BYTES = 5_000;
export const MIN_SOURCE_IMAGES_REQUIRED = 2;
const REFERENCE_DIR_REL = "01_analysis/reference";
const AUXILIARY_SOURCE_PATH = /(?:^|\/)(?:mã\s*sku|ma\s*sku)(?:\/|_|-)|-cover\.|(?:^|\/)screenshot|\s\(\d+\)\./i;
const BOM = "\uFEFF";
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const WINDOWS_RESERVED_CHARS = /[<>:"|?*]/;

export interface SopFileResult {
  path: string;
  text: string;
}

export interface SkuJsonResult {
  sku: string;
  path: string;
  content: unknown;
}

export interface EncodedImage {
  /** Relative to `00_source` when `pickSource` is true; otherwise equal to `sku_path`. */
  path: string;
  /** Relative to `<dataRoot>/sku/<SKU>/`, always with `/`. */
  sku_path: string;
  mime_type: string;
  bytes: number;
  data_base64: string;
}

export interface ReadSkuImagesOptions {
  pickSource?: boolean;
  paths?: readonly string[];
  maxCount?: number;
  maxTotalBytes?: number;
  skuPattern?: RegExp;
}

export interface ReadSkuImagesResult {
  sku: string;
  images: EncodedImage[];
  /** All image paths relative to `00_source` when `pickSource` is true (used by `/retry` of `sku_intake`). */
  source_files?: string[];
  /** Decoded `00_source/product_info.txt` when `pickSource` is true (or `null` if absent). */
  product_info_text?: string | null;
}

export interface CopyReferencesResult {
  sku: string;
  files: string[];
  /** `01_analysis/reference/anchor.<ext>` when a scale anchor photo was copied (spec ANC-2), otherwise null. */
  anchor_file: string | null;
}

/** Stem of the scale anchor copy beside `ref_N` (spec ANC). */
export const ANCHOR_FILE_STEM = "anchor";

function stripBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(1) : text;
}

function validateSafeRel(rel: string): string {
  if (rel === "" || rel.length > MAX_REL_PATH_LENGTH || CONTROL_CHARS.test(rel) || WINDOWS_RESERVED_CHARS.test(rel) || /^[\\/]/.test(rel) || /^[A-Za-z]:/.test(rel)) {
    throw new PathGuardError(PathErrorCode.PathInvalid, `Đường dẫn "${rel.slice(0, 80)}" không hợp lệ.`, "Chỉ truyền đường dẫn tương đối an toàn (không .., không ổ đĩa).");
  }
  const normalized = rel.replace(/\\/g, "/");
  for (const part of normalized.split("/")) {
    if (part === "" || /^\.+$/.test(part) || /[. ]$/.test(part)) {
      throw new PathGuardError(PathErrorCode.PathInvalid, `Đường dẫn "${rel.slice(0, 80)}" có đoạn không hợp lệ.`, "Chỉ truyền đường dẫn tương đối an toàn (không .., không đoạn rỗng).");
    }
  }
  return normalized;
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Reads a prompt, fanpages.json or scenes_seed.csv strictly inside `sopRoot`. */
export async function readSopFile(sopRoot: string, rel: string): Promise<SopFileResult> {
  const normalized = validateSafeRel(rel);
  const rootAbs = resolve(sopRoot);
  const target = resolve(rootAbs, ...normalized.split("/"));
  if (!isInside(rootAbs, target)) {
    throw new PathGuardError(PathErrorCode.PathInvalid, `Đường dẫn "${normalized}" thoát khỏi thư mục sop.`, "Chỉ đọc file bên trong thư mục sop/.");
  }
  const ext = extname(target).toLowerCase();
  if (!(SOP_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new FilesError(FilesErrorCode.ExtensionNotAllowed, `Đuôi file "${ext}" không cho phép trong sop/.`, `Chỉ đọc ${SOP_EXTENSIONS.join(", ")}.`);
  }
  try {
    const raw = await readFile(target, "utf8");
    return { path: normalized, text: stripBom(raw) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new FilesError(FilesErrorCode.SopNotFound, `Không thấy file sop/${normalized}.`, `Tạo hoặc kiểm tra đường dẫn sop/${normalized} (ví dụ chép fanpages.example.json sang fanpages.json).`);
    }
    throw error;
  }
}

/** Reads and parses a `.json` file inside `<dataRoot>/sku/<sku>/`. */
export async function readSkuJson(dataRoot: string, sku: string, rel: string, options: { skuPattern?: RegExp } = {}): Promise<SkuJsonResult> {
  const target = resolveSkuPath(dataRoot, sku, rel, { area: DataArea.Sku, skuPattern: options.skuPattern });
  const normalized = rel.replace(/\\/g, "/");
  if (extname(target).toLowerCase() !== ".json") {
    throw new FilesError(FilesErrorCode.ExtensionNotAllowed, `Chỉ đọc JSON cho file .json (nhận "${normalized}").`, "Truyền đường dẫn có đuôi .json như 01_analysis/brief.json.");
  }
  let text: string;
  try {
    text = stripBom(await readFile(target, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new FilesError(FilesErrorCode.SkuFileNotFound, `Không thấy file ${normalized} trong SKU ${sku}.`, "Kiểm bước trước đã tạo file này chưa rồi chạy lại.");
    }
    throw error;
  }
  try {
    return { sku, path: normalized, content: JSON.parse(text) };
  } catch {
    throw new FilesError(FilesErrorCode.JsonCorrupt, `File ${normalized} của SKU ${sku} hỏng định dạng JSON.`, `Mở sku\\${sku}\\${normalized.replace(/\//g, "\\")} sửa hoặc chạy lại bước sinh file.`);
  }
}

/** Text files `/files/read-text` may read (P4 Task 11: the Vietnamese content the Khmer translation starts from). */
export const READABLE_TEXT_EXTENSIONS: readonly string[] = [".txt", ".md"];

export interface SkuTextResult {
  sku: string;
  path: string;
  text: string;
}

/** Reads a `.txt` or `.md` file inside `<dataRoot>/sku/<sku>/` (UTF-8 BOM removed). */
export async function readSkuText(dataRoot: string, sku: string, rel: string, options: { skuPattern?: RegExp } = {}): Promise<SkuTextResult> {
  const target = resolveSkuPath(dataRoot, sku, rel, { area: DataArea.Sku, skuPattern: options.skuPattern });
  const normalized = rel.replace(/\\/g, "/");
  if (!READABLE_TEXT_EXTENSIONS.includes(extname(target).toLowerCase())) {
    throw new FilesError(FilesErrorCode.ExtensionNotAllowed, `Chỉ đọc chữ cho file ${READABLE_TEXT_EXTENSIONS.join(", ")} (nhận "${normalized}").`, "Truyền đường dẫn có đuôi .txt như 03_content/post_vi.txt; file .json đọc bằng /files/read-json.");
  }
  try {
    return { sku, path: normalized, text: stripBom(await readFile(target, "utf8")) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new FilesError(FilesErrorCode.SkuFileNotFound, `Không thấy file ${normalized} trong SKU ${sku}.`, "Kiểm bước trước đã tạo file này chưa rồi chạy lại.");
    }
    throw error;
  }
}

const PNG_EXTENSION = ".png";

/** 0 = normal jpg/jpeg/webp photo; larger numbers are label/copy files and png (usually 2K images downloaded from Flow). */
function sourcePriorityTier(relPath: string): number {
  const auxiliary = AUXILIARY_SOURCE_PATH.test(relPath) ? 1 : 0;
  const png = extname(relPath).toLowerCase() === PNG_EXTENSION ? 2 : 0;
  return auxiliary + png;
}

/** Reads up to `maxCount` images for Gemini inline_data within `maxTotalBytes`. */
export async function readSkuImages(dataRoot: string, sku: string, options: ReadSkuImagesOptions = {}): Promise<ReadSkuImagesResult> {
  const maxCount = options.maxCount ?? DEFAULT_MAX_SOURCE_IMAGES;
  const maxTotalBytes = options.maxTotalBytes ?? (options.pickSource ? DEFAULT_MAX_SOURCE_INLINE_BYTES : DEFAULT_MAX_INLINE_BYTES);
  const skuRoot = resolveSkuPath(dataRoot, sku, "", { area: DataArea.Sku, skuPattern: options.skuPattern });
  try {
    if (!(await stat(skuRoot)).isDirectory()) {
      throw new Error("not dir");
    }
  } catch {
    throw new FilesError(FilesErrorCode.SkuNotFound, `SKU ${sku} chưa có thư mục trong sku.`, `Chạy /intake ${sku} trước.`);
  }

  if (options.pickSource) {
    const sourceDir = join(skuRoot, SOURCE_FOLDER);
    const all = await listFiles(sourceDir);
    const supported = all
      .map((f) => ({ ...f, mime: GEMINI_IMAGE_MIME[extname(f.path).toLowerCase()] }))
      .filter((f): f is typeof f & { mime: string } => typeof f.mime === "string" && f.bytes > 0);
    if (supported.length < MIN_SOURCE_IMAGES_REQUIRED) {
      throw new FilesError(
        FilesErrorCode.SourceImagesInsufficient,
        `Thư mục 00_source của ${sku} chỉ có ${supported.length} ảnh (.jpg/.png/.webp), cần ít nhất ${MIN_SOURCE_IMAGES_REQUIRED} ảnh.`,
        `Bỏ ít nhất ${MIN_SOURCE_IMAGES_REQUIRED} ảnh sản phẩm rõ nét vào thư mục nguồn của ${sku} rồi thử lại.`,
      );
    }
    const largeEnough = supported.filter((f) => f.bytes >= MIN_PREFERRED_IMAGE_BYTES);
    const pool = (largeEnough.length >= MIN_SOURCE_IMAGES_REQUIRED ? largeEnough : supported).sort(
      (a, b) => sourcePriorityTier(a.path) - sourcePriorityTier(b.path) || b.bytes - a.bytes,
    );
    const collectDistinct = async (candidates: typeof pool): Promise<EncodedImage[]> => {
      const picked: EncodedImage[] = [];
      const seenHashes = new Set<string>();
      let total = 0;
      for (const item of candidates) {
        if (picked.length >= maxCount) {
          break;
        }
        if (total + item.bytes > maxTotalBytes) {
          continue;
        }
        const skuPath = `${SOURCE_FOLDER}/${item.path}`;
        const fullPath = resolveSkuPath(dataRoot, sku, skuPath, { area: DataArea.Sku, skuPattern: options.skuPattern });
        const buf = await readFile(fullPath);
        const hash = createHash("sha256").update(buf).digest("hex");
        if (seenHashes.has(hash)) {
          continue;
        }
        seenHashes.add(hash);
        picked.push({
          path: item.path,
          sku_path: skuPath,
          mime_type: item.mime,
          bytes: buf.length,
          data_base64: buf.toString("base64"),
        });
        total += buf.length;
      }
      return picked;
    };
    const collectWithFallback = async (candidates: typeof pool): Promise<EncodedImage[]> => {
      let found = await collectDistinct(candidates);
      // If one oversized image consumed nearly the entire budget leaving no room for a second image, drop the largest items and retry.
      for (let skip = 1; found.length < MIN_SOURCE_IMAGES_REQUIRED && candidates.length - skip >= MIN_SOURCE_IMAGES_REQUIRED; skip += 1) {
        found = await collectDistinct(candidates.slice(skip));
      }
      return found;
    };
    // Normal photos only while there are enough of them; label/copy files and png fill in just to reach the minimum (INT-4).
    const normal = pool.filter((item) => sourcePriorityTier(item.path) === 0);
    let images = normal.length >= MIN_SOURCE_IMAGES_REQUIRED ? await collectWithFallback(normal) : [];
    if (images.length < MIN_SOURCE_IMAGES_REQUIRED) {
      images = await collectWithFallback(pool);
    }
    if (images.length < MIN_SOURCE_IMAGES_REQUIRED) {
      throw new FilesError(
        FilesErrorCode.SourceImagesInsufficient,
        `Các ảnh khác nhau trong 00_source của ${sku} vượt ngân sách ${maxTotalBytes} byte hoặc trùng lặp (chỉ chọn được ${images.length} ảnh).`,
        `Thêm ít nhất ${MIN_SOURCE_IMAGES_REQUIRED} ảnh sản phẩm khác nhau, tổng dưới ${Math.floor(maxTotalBytes / 1_000_000)} MB, trong thư mục nguồn rồi chạy lại.`,
      );
    }
    const infoPath = join(sourceDir, PRODUCT_INFO_FILE);
    let productInfoText: string | null = null;
    try {
      productInfoText = stripBom(await readFile(infoPath, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
    return {
      sku,
      images,
      source_files: supported.map((f) => f.path),
      product_info_text: productInfoText,
    };
  }

  const targets: { path: string; skuPath: string; fullPath: string; mimeType: string; bytes: number }[] = [];
  let total = 0;
  for (const rel of options.paths ?? []) {
    const normalized = rel.replace(/\\/g, "/");
    const fullPath = resolveSkuPath(dataRoot, sku, normalized, { area: DataArea.Sku, skuPattern: options.skuPattern });
    const mimeType = GEMINI_IMAGE_MIME[extname(fullPath).toLowerCase()];
    if (!mimeType) {
      throw new FilesError(FilesErrorCode.ExtensionNotAllowed, `File "${normalized}" không phải ảnh .jpg/.png/.webp.`, "Chỉ truyền đường dẫn ảnh .jpg, .jpeg, .png hoặc .webp.");
    }
    let size: number;
    try {
      size = (await stat(fullPath)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new FilesError(FilesErrorCode.SkuFileNotFound, `Không thấy ảnh ${normalized} trong SKU ${sku}.`, "Kiểm đường dẫn ảnh rồi thử lại.");
      }
      throw error;
    }
    if (total + size > maxTotalBytes) {
      throw new FilesError(FilesErrorCode.WriteFailed, `Tổng dung lượng ảnh vượt giới hạn ${maxTotalBytes} byte.`, "Giảm số ảnh gửi một lần hoặc thu nhỏ ảnh.");
    }
    total += size;
    targets.push({ path: normalized, skuPath: normalized, fullPath, mimeType, bytes: size });
  }

  const images: EncodedImage[] = [];
  for (const item of targets) {
    const buf = await readFile(item.fullPath);
    images.push({
      path: item.path,
      sku_path: item.skuPath,
      mime_type: item.mimeType,
      bytes: buf.length,
      data_base64: buf.toString("base64"),
    });
  }
  return { sku, images };
}

/** Copies 2–3 chosen source images from `00_source/<rel>` to `01_analysis/reference/ref_N.<ext>` atomically, plus an optional scale anchor as `anchor.<ext>`. */
export async function copySkuReferences(
  dataRoot: string,
  sku: string,
  sourceFiles: readonly string[],
  options: { skuPattern?: RegExp; anchorFile?: string | null } = {},
): Promise<CopyReferencesResult> {
  const analysisDir = resolveSkuPath(dataRoot, sku, "01_analysis", { area: DataArea.Sku, skuPattern: options.skuPattern });
  const refDir = resolveSkuPath(dataRoot, sku, REFERENCE_DIR_REL, { area: DataArea.Sku, skuPattern: options.skuPattern });
  const resolveSource = async (rel: string): Promise<{ full: string; ext: string }> => {
    const normalized = rel.replace(/\\/g, "/");
    const skuRel = normalized.startsWith(`${SOURCE_FOLDER}/`) ? normalized : `${SOURCE_FOLDER}/${normalized}`;
    const full = resolveSkuPath(dataRoot, sku, skuRel, { area: DataArea.Sku, skuPattern: options.skuPattern });
    const ext = extname(full).toLowerCase();
    if (!GEMINI_IMAGE_MIME[ext]) {
      throw new FilesError(FilesErrorCode.ExtensionNotAllowed, `Ảnh tham chiếu "${rel}" không phải .jpg/.png/.webp.`, "Chỉ chọn file ảnh hợp lệ trong 00_source.");
    }
    try {
      if (!(await stat(full)).isFile()) {
        throw new Error("not file");
      }
    } catch {
      throw new FilesError(FilesErrorCode.SkuFileNotFound, `Ảnh tham chiếu "${rel}" không tồn tại trong 00_source của ${sku}.`, "Chỉ chọn ảnh có thật trong 00_source.");
    }
    return { full, ext };
  };

  const resolvedSources: { full: string; ext: string }[] = [];
  for (const rel of sourceFiles) {
    resolvedSources.push(await resolveSource(rel));
  }
  // The anchor may also be one of the references; it is then copied once more under its own name.
  const anchorSource = options.anchorFile ? await resolveSource(options.anchorFile) : null;

  await mkdir(analysisDir, { recursive: true });
  const staging = join(analysisDir, `.reference-tmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  const backup = join(analysisDir, `.reference-bak-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  await mkdir(staging, { recursive: true });
  const outFiles: string[] = [];
  let anchorFile: string | null = null;
  try {
    for (let i = 0; i < resolvedSources.length; i++) {
      const item = resolvedSources[i];
      if (!item) continue;
      const fileName = `ref_${i + 1}${item.ext}`;
      await copyFile(item.full, join(staging, fileName));
      outFiles.push(`${REFERENCE_DIR_REL}/${fileName}`);
    }
    if (anchorSource !== null) {
      const anchorName = `${ANCHOR_FILE_STEM}${anchorSource.ext}`;
      await copyFile(anchorSource.full, join(staging, anchorName));
      anchorFile = `${REFERENCE_DIR_REL}/${anchorName}`;
    }
    let hadOld = false;
    try {
      await stat(refDir);
      hadOld = true;
    } catch {
      hadOld = false;
    }
    if (hadOld) {
      await rename(refDir, backup);
    }
    await rename(staging, refDir);
    if (hadOld) {
      await rm(backup, { recursive: true, force: true });
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    // The old reference folder was moved aside before the swap: put it back so a failure never loses it.
    if (await stat(backup).then(() => true, () => false)) {
      if (!(await stat(refDir).then(() => true, () => false))) {
        await rename(backup, refDir).catch(() => undefined);
      }
    }
    throw new FilesError(FilesErrorCode.WriteFailed, `Không chép được ảnh tham chiếu cho ${sku} (${(error as NodeJS.ErrnoException).code ?? "lỗi"}).`, "Kiểm ổ đĩa và quyền ghi rồi chạy lại.");
  }
  return { sku, files: outFiles, anchor_file: anchorFile };
}
