import { copyFile, mkdir, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { GEMINI_IMAGE_MIME } from "./analysis.js";
import { FilesError, FilesErrorCode } from "./errors.js";
import { DataArea, resolveSkuPath } from "./paths.js";

export const DEFAULT_IMAGES_PER_SET = 6;
const IMAGES_DIR = "02_images";
const APPROVED_DIR_REL = "02_images/approved";

export interface PrepareRoundOptions {
  round: number;
  keep?: readonly number[];
  imagesPerSet?: number;
  skuPattern?: RegExp;
}

export interface PrepareRoundResult {
  sku: string;
  round: number;
  files: string[];
}

export interface ApproveRoundOptions {
  round: number;
  imagesPerSet?: number;
  skuPattern?: RegExp;
}

export interface ApproveRoundResult {
  sku: string;
  round: number;
  /** Relative to `<dataRoot>/sku/<SKU>/`, ordered `image_1.<ext>` .. `image_<imagesPerSet>.<ext>`. */
  files: string[];
  /** Bare filenames inside `02_images/approved/` (ready for `POST /flow/upscale`). */
  approved_names: string[];
}

export interface CheckApprovedResult {
  sku: string;
  ready: boolean;
  files: string[];
  approved_names: string[];
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Finds the image for shot `shotNo` (1..imagesPerSet) inside a round directory.
 * Flow job shots are named `S<shotNo>` (workflow image_round), so both modes write `image_S<shotNo>.<ext>`; the plain `image_<shotNo>` form is kept for hand-placed files.
 */
async function findShotFile(roundDir: string, shotNo: number): Promise<{ name: string; ext: string } | null> {
  const entries = await readdir(roundDir, { withFileTypes: true });
  const candidates = [`image_s${shotNo}`, `image_${shotNo}`];
  for (const prefix of candidates) {
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = extname(entry.name).toLowerCase();
      if (!GEMINI_IMAGE_MIME[ext]) continue;
      const stem = entry.name.slice(0, entry.name.length - ext.length).toLowerCase();
      if (stem === prefix) {
        return { name: entry.name, ext };
      }
    }
  }
  return null;
}

/**
 * Creates `02_images/round_<round>/` and copies kept shot images from `round_<round - 1>`.
 * Validates all kept files exist BEFORE mutating the new round folder.
 */
export async function prepareRound(dataRoot: string, sku: string, options: PrepareRoundOptions): Promise<PrepareRoundResult> {
  const { round, keep = [], imagesPerSet = DEFAULT_IMAGES_PER_SET, skuPattern } = options;
  if (!Number.isInteger(round) || round < 1) {
    throw new FilesError(FilesErrorCode.RoundInvalid, `Số vòng "${round}" không hợp lệ (cần ≥ 1).`, "Truyền round là số nguyên từ 1 trở lên.");
  }
  const skuDir = resolveSkuPath(dataRoot, sku, "", { area: DataArea.Sku, skuPattern });
  if (!(await isDirectory(skuDir))) {
    throw new FilesError(FilesErrorCode.SkuNotFound, `SKU ${sku} chưa có thư mục trong sku.`, `Chạy /intake ${sku} trước.`);
  }

  const uniqueKeep = [...new Set(keep)].sort((a, b) => a - b);
  for (const k of uniqueKeep) {
    if (!Number.isInteger(k) || k < 1 || k > imagesPerSet) {
      throw new FilesError(FilesErrorCode.RoundInvalid, `Số ảnh giữ lại "${k}" nằm ngoài 1..${imagesPerSet}.`, `Chỉ truyền số ảnh từ 1 đến ${imagesPerSet}.`);
    }
  }
  if (round === 1 && uniqueKeep.length > 0) {
    throw new FilesError(FilesErrorCode.RoundInvalid, "Vòng 1 không có vòng trước để giữ ảnh.", "Truyền keep=[] ở vòng 1.");
  }

  const roundRel = `${IMAGES_DIR}/round_${round}`;
  const roundDir = resolveSkuPath(dataRoot, sku, roundRel, { area: DataArea.Sku, skuPattern });

  const toCopy: { srcFull: string; dstName: string }[] = [];
  if (round > 1 && uniqueKeep.length > 0) {
    const prevRel = `${IMAGES_DIR}/round_${round - 1}`;
    const prevDir = resolveSkuPath(dataRoot, sku, prevRel, { area: DataArea.Sku, skuPattern });
    if (!(await isDirectory(prevDir))) {
      throw new FilesError(FilesErrorCode.RoundNotFound, `Chưa có thư mục ${prevRel} của SKU ${sku}.`, "Chạy vòng trước hoàn tất rồi mới chuẩn bị vòng kế tiếp.");
    }
    for (const k of uniqueKeep) {
      const found = await findShotFile(prevDir, k);
      if (!found) {
        throw new FilesError(
          FilesErrorCode.RoundIncomplete,
          `Không tìm thấy ảnh số ${k} trong ${prevRel} của SKU ${sku}.`,
          `Kiểm ${prevRel} đủ ảnh hoặc bỏ số ${k} khỏi danh sách giữ lại.`,
        );
      }
      toCopy.push({ srcFull: join(prevDir, found.name), dstName: found.name });
    }
  }

  await mkdir(roundDir, { recursive: true });
  const copiedRels: string[] = [];
  for (const item of toCopy) {
    await copyFile(item.srcFull, join(roundDir, item.dstName));
    copiedRels.push(`${roundRel}/${item.dstName}`);
  }
  return { sku, round, files: copiedRels };
}

/**
 * Atomically copies all `1..imagesPerSet` images of `02_images/round_<round>/` into `02_images/approved/image_1..N.<ext>`.
 * Stages into a temporary directory first so an incomplete round or mid-copy crash never corrupts an existing `approved/`.
 */
export async function approveRound(dataRoot: string, sku: string, options: ApproveRoundOptions): Promise<ApproveRoundResult> {
  const { round, imagesPerSet = DEFAULT_IMAGES_PER_SET, skuPattern } = options;
  if (!Number.isInteger(round) || round < 1) {
    throw new FilesError(FilesErrorCode.RoundInvalid, `Số vòng "${round}" không hợp lệ (cần ≥ 1).`, "Truyền round là số nguyên từ 1 trở lên.");
  }
  const roundRel = `${IMAGES_DIR}/round_${round}`;
  const roundDir = resolveSkuPath(dataRoot, sku, roundRel, { area: DataArea.Sku, skuPattern });
  if (!(await isDirectory(roundDir))) {
    throw new FilesError(FilesErrorCode.RoundNotFound, `Không thấy thư mục ${roundRel} của SKU ${sku}.`, "Kiểm số vòng cần duyệt rồi thử lại.");
  }

  const sources: { srcFull: string; dstName: string }[] = [];
  for (let k = 1; k <= imagesPerSet; k++) {
    const found = await findShotFile(roundDir, k);
    if (!found) {
      throw new FilesError(
        FilesErrorCode.RoundIncomplete,
        `Thư mục ${roundRel} của SKU ${sku} thiếu ảnh số ${k} (cần đủ ${imagesPerSet} ảnh).`,
        `Sinh đủ ${imagesPerSet} ảnh ở vòng ${round} trước khi duyệt.`,
      );
    }
    sources.push({ srcFull: join(roundDir, found.name), dstName: `image_${k}${found.ext}` });
  }

  const imagesRoot = resolveSkuPath(dataRoot, sku, IMAGES_DIR, { area: DataArea.Sku, skuPattern });
  const approvedDir = resolveSkuPath(dataRoot, sku, APPROVED_DIR_REL, { area: DataArea.Sku, skuPattern });
  await mkdir(imagesRoot, { recursive: true });
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const staging = join(imagesRoot, `.approved-tmp-${stamp}`);
  const backup = join(imagesRoot, `.approved-bak-${stamp}`);
  await mkdir(staging, { recursive: true });

  const files: string[] = [];
  const approved_names: string[] = [];
  try {
    for (const item of sources) {
      await copyFile(item.srcFull, join(staging, item.dstName));
      files.push(`${APPROVED_DIR_REL}/${item.dstName}`);
      approved_names.push(item.dstName);
    }
    const hadOld = await isDirectory(approvedDir);
    if (hadOld) {
      await rename(approvedDir, backup);
    }
    await rename(staging, approvedDir);
    if (hadOld) {
      await rm(backup, { recursive: true, force: true });
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    // The old approved folder was moved aside before the swap: put it back so a failure never leaves approved\ missing.
    if ((await isDirectory(backup)) && !(await isDirectory(approvedDir))) {
      await rename(backup, approvedDir).catch(() => undefined);
    }
    throw new FilesError(FilesErrorCode.WriteFailed, `Không chép được bộ ảnh duyệt cho ${sku} (${(error as NodeJS.ErrnoException).code ?? "lỗi"}).`, "Kiểm ổ đĩa và quyền ghi rồi thử lại.");
  }

  return { sku, round, files, approved_names };
}

/** Inspects `02_images/approved/` for manual fallback (`ready: true` when >= `imagesPerSet` valid images exist). */
export async function checkApprovedImages(
  dataRoot: string,
  sku: string,
  options: { imagesPerSet?: number; skuPattern?: RegExp } = {},
): Promise<CheckApprovedResult> {
  const imagesPerSet = options.imagesPerSet ?? DEFAULT_IMAGES_PER_SET;
  const approvedDir = resolveSkuPath(dataRoot, sku, APPROVED_DIR_REL, { area: DataArea.Sku, skuPattern: options.skuPattern });
  if (!(await isDirectory(approvedDir))) {
    return { sku, ready: false, files: [], approved_names: [] };
  }
  const entries = (await readdir(approvedDir, { withFileTypes: true }))
    .filter((e) => e.isFile() && Boolean(GEMINI_IMAGE_MIME[extname(e.name).toLowerCase()]))
    .map((e) => e.name)
    .sort();
  return {
    sku,
    ready: entries.length >= imagesPerSet,
    files: entries.map((name) => `${APPROVED_DIR_REL}/${name}`),
    approved_names: entries,
  };
}

/** `02_images/round_<N>/script.json` of every round of a SKU, parsed (null when unreadable), for the prompt sender (IMG-4). */
export async function readRoundScripts(dataRoot: string, sku: string, options: { skuPattern?: RegExp } = {}): Promise<{ round: number; script: unknown }[]> {
  const skuRoot = resolveSkuPath(dataRoot, sku, "", { area: DataArea.Sku, skuPattern: options.skuPattern });
  try {
    if (!(await stat(skuRoot)).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new FilesError(FilesErrorCode.SkuNotFound, `Không thấy thư mục SKU ${sku}.`, `Kiểm D:\camflow\sku\${sku}\ có tồn tại không (đã /intake chưa).`);
  }
  let names: string[];
  try {
    names = await readdir(join(skuRoot, IMAGES_DIR));
  } catch {
    return [];
  }
  const rounds = names.map((name) => /^round_(\d+)$/.exec(name)).filter((match): match is RegExpExecArray => match !== null);
  return Promise.all(
    rounds.map(async (match) => {
      try {
        return { round: Number(match[1]), script: JSON.parse(await readFile(join(skuRoot, IMAGES_DIR, match[0], "script.json"), "utf8")) as unknown };
      } catch {
        return { round: Number(match[1]), script: null };
      }
    }),
  );
}
