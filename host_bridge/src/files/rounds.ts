import { copyFile, mkdir, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { GEMINI_IMAGE_MIME } from "./analysis.js";
import { FilesError, FilesErrorCode } from "./errors.js";
import { listFiles, SOURCE_FOLDER } from "./intake.js";
import { DataArea, resolveSkuPath } from "./paths.js";
import { approvedDir, FIRST_VERSION, IMAGES_DIR, imageRoundDir, imageSetDir, MAX_VERSION, ROUND_FOLDER_PREFIX, SET_FOLDER_PREFIX } from "./versions.js";

export const DEFAULT_IMAGES_PER_SET = 6;
const ROUND_FOLDER = new RegExp(`^${ROUND_FOLDER_PREFIX}(\\d+)$`);
const SCRIPT_FILE = "script.json";

export interface PrepareRoundOptions {
  round: number;
  keep?: readonly number[];
  imagesPerSet?: number;
  skuPattern?: RegExp;
  /** Image set (IMG-3): 1 (default) = `02_images/`, NN >= 2 = `02_images/set_NN/`. */
  set?: number;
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
  /** Image set (IMG-3): 1 (default) = `02_images/`, NN >= 2 = `02_images/set_NN/`. */
  set?: number;
}

export interface ApproveRoundResult {
  sku: string;
  round: number;
  /** Relative to `<dataRoot>/sku/<SKU>/`, ordered `image_1.<ext>` .. `image_<imagesPerSet>.<ext>`. */
  files: string[];
  /** Bare filenames inside the set's `approved/`. */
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
 * Creates `round_<round>/` of the image set (`02_images/` for set 01, `02_images/set_NN/` otherwise) and copies kept shot
 * images from `round_<round - 1>` of the same set. Validates all kept files exist BEFORE mutating the new round folder.
 */
export async function prepareRound(dataRoot: string, sku: string, options: PrepareRoundOptions): Promise<PrepareRoundResult> {
  const { round, keep = [], imagesPerSet = DEFAULT_IMAGES_PER_SET, skuPattern, set = FIRST_VERSION } = options;
  imageSetDir(set);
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

  const roundRel = imageRoundDir(set, round);
  const roundDir = resolveSkuPath(dataRoot, sku, roundRel, { area: DataArea.Sku, skuPattern });

  const toCopy: { srcFull: string; dstName: string }[] = [];
  if (round > 1 && uniqueKeep.length > 0) {
    const prevRel = imageRoundDir(set, round - 1);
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
 * Atomically copies all `1..imagesPerSet` images of `round_<round>/` of the image set into that set's
 * `approved/image_1..N.<ext>` (`02_images/approved/` for set 01, `02_images/set_NN/approved/` otherwise; another set's
 * `approved/` is never touched). Stages into a temporary directory first so an incomplete round or mid-copy crash never
 * corrupts an existing `approved/`.
 */
export async function approveRound(dataRoot: string, sku: string, options: ApproveRoundOptions): Promise<ApproveRoundResult> {
  const { round, imagesPerSet = DEFAULT_IMAGES_PER_SET, skuPattern, set = FIRST_VERSION } = options;
  imageSetDir(set);
  if (!Number.isInteger(round) || round < 1) {
    throw new FilesError(FilesErrorCode.RoundInvalid, `Số vòng "${round}" không hợp lệ (cần ≥ 1).`, "Truyền round là số nguyên từ 1 trở lên.");
  }
  const roundRel = imageRoundDir(set, round);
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

  const approvedRel = approvedDir(set);
  const setRoot = resolveSkuPath(dataRoot, sku, imageSetDir(set), { area: DataArea.Sku, skuPattern });
  const approvedAbs = resolveSkuPath(dataRoot, sku, approvedRel, { area: DataArea.Sku, skuPattern });
  await mkdir(setRoot, { recursive: true });
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const staging = join(setRoot, `.approved-tmp-${stamp}`);
  const backup = join(setRoot, `.approved-bak-${stamp}`);
  await mkdir(staging, { recursive: true });

  const files: string[] = [];
  const approved_names: string[] = [];
  try {
    for (const item of sources) {
      await copyFile(item.srcFull, join(staging, item.dstName));
      files.push(`${approvedRel}/${item.dstName}`);
      approved_names.push(item.dstName);
    }
    const hadOld = await isDirectory(approvedAbs);
    if (hadOld) {
      await rename(approvedAbs, backup);
    }
    await rename(staging, approvedAbs);
    if (hadOld) {
      await rm(backup, { recursive: true, force: true });
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    // The old approved folder was moved aside before the swap: put it back so a failure never leaves approved\ missing.
    if ((await isDirectory(backup)) && !(await isDirectory(approvedAbs))) {
      await rename(backup, approvedAbs).catch(() => undefined);
    }
    throw new FilesError(FilesErrorCode.WriteFailed, `Không chép được bộ ảnh duyệt cho ${sku} (${(error as NodeJS.ErrnoException).code ?? "lỗi"}).`, "Kiểm ổ đĩa và quyền ghi rồi thử lại.");
  }

  return { sku, round, files, approved_names };
}

/** Inspects the set's `approved/` for manual fallback (`ready: true` when >= `imagesPerSet` valid images exist). */
export async function checkApprovedImages(
  dataRoot: string,
  sku: string,
  options: { imagesPerSet?: number; skuPattern?: RegExp; set?: number } = {},
): Promise<CheckApprovedResult> {
  const imagesPerSet = options.imagesPerSet ?? DEFAULT_IMAGES_PER_SET;
  const approvedRel = approvedDir(options.set ?? FIRST_VERSION);
  const approvedAbs = resolveSkuPath(dataRoot, sku, approvedRel, { area: DataArea.Sku, skuPattern: options.skuPattern });
  if (!(await isDirectory(approvedAbs))) {
    return { sku, ready: false, files: [], approved_names: [] };
  }
  const entries = (await readdir(approvedAbs, { withFileTypes: true }))
    .filter((e) => e.isFile() && Boolean(GEMINI_IMAGE_MIME[extname(e.name).toLowerCase()]))
    .map((e) => e.name)
    .sort();
  return {
    sku,
    ready: entries.length >= imagesPerSet,
    files: entries.map((name) => `${approvedRel}/${name}`),
    approved_names: entries,
  };
}

/**
 * `round_<N>/script.json` of every round of ONE image set of a SKU (set 01 = `02_images/`, the default), parsed (null when
 * unreadable), for the prompt sender (IMG-4). Rounds of other sets are never read.
 */
export async function readRoundScripts(
  dataRoot: string,
  sku: string,
  options: { skuPattern?: RegExp; set?: number } = {},
): Promise<{ round: number; script: unknown }[]> {
  const setRel = imageSetDir(options.set ?? FIRST_VERSION);
  const skuRoot = resolveSkuPath(dataRoot, sku, "", { area: DataArea.Sku, skuPattern: options.skuPattern });
  try {
    if (!(await stat(skuRoot)).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new FilesError(FilesErrorCode.SkuNotFound, `Không thấy thư mục SKU ${sku}.`, `Kiểm D:\\camflow\\sku\\${sku}\\ có tồn tại không (đã /intake chưa).`);
  }
  const setDir = resolveSkuPath(dataRoot, sku, setRel, { area: DataArea.Sku, skuPattern: options.skuPattern });
  let names: string[];
  try {
    names = await readdir(setDir);
  } catch {
    return [];
  }
  const rounds = names.map((name) => ROUND_FOLDER.exec(name)).filter((match): match is RegExpExecArray => match !== null);
  return Promise.all(
    rounds.map(async (match) => {
      try {
        return { round: Number(match[1]), script: JSON.parse(await readFile(join(setDir, match[0], SCRIPT_FILE), "utf8")) as unknown };
      } catch {
        return { round: Number(match[1]), script: null };
      }
    }),
  );
}

const SET_FOLDER = new RegExp(`^${SET_FOLDER_PREFIX}(\\d{2})$`);

export interface ImageSetInputs {
  sku: string;
  /** Reference-usable photos (.jpg/.jpeg/.png/.webp) in `00_source`, the only reference of every set. */
  source_images: number;
  /** Every `scene_id` of every round of every set (set 01 first, then set_02, set_03…), without repeats. */
  used_scene_ids: string[];
  /** The same scenes per set (set 01 first), each in the order the set first used them; sets without a scene are left out (IMG-6). */
  used_by_set: { set: number; scene_ids: string[] }[];
}

/** Every distinct scene of one script: the top `scene_id` and the `scene_id` of each shot (IMG-5), in that order. */
function scriptSceneIds(script: unknown): string[] {
  if (script === null || typeof script !== "object") return [];
  const { scene_id: top, shots } = script as { scene_id?: unknown; shots?: unknown };
  const found: unknown[] = [top, ...(Array.isArray(shots) ? shots.map((shot) => (shot !== null && typeof shot === "object" ? (shot as { scene_id?: unknown }).scene_id : undefined)) : [])];
  return [...new Set(found.filter((id): id is string => typeof id === "string" && id.trim() !== "").map((id) => id.trim()))];
}

/**
 * What `/images SKU` needs from the SKU folder (IMG-3, Task 7): how many source photos it has and which scenes any image set
 * already used (a new set never reuses one). Unreadable scripts and folders that are not `set_NN` are skipped.
 */
export async function readImageSetInputs(dataRoot: string, sku: string, options: { skuPattern?: RegExp } = {}): Promise<ImageSetInputs> {
  const sets = [FIRST_VERSION];
  try {
    const names = await readdir(resolveSkuPath(dataRoot, sku, IMAGES_DIR, { area: DataArea.Sku, skuPattern: options.skuPattern }));
    for (const name of names) {
      const set = Number(SET_FOLDER.exec(name)?.[1] ?? Number.NaN);
      if (set > FIRST_VERSION && set <= MAX_VERSION) sets.push(set);
    }
  } catch {
    // No 02_images yet: only set 01 (empty) is looked at, and readRoundScripts checks the SKU folder.
  }
  const used: string[] = [];
  const usedBySet: { set: number; scene_ids: string[] }[] = [];
  for (const set of sets.sort((a, b) => a - b)) {
    const scripts = (await readRoundScripts(dataRoot, sku, { skuPattern: options.skuPattern, set })).sort((a, b) => a.round - b.round);
    const ofSet: string[] = [];
    for (const { script } of scripts) {
      for (const sceneId of scriptSceneIds(script)) {
        if (!ofSet.includes(sceneId)) ofSet.push(sceneId);
        if (!used.includes(sceneId)) used.push(sceneId);
      }
    }
    if (ofSet.length > 0) usedBySet.push({ set, scene_ids: ofSet });
  }
  let sourceImages = 0;
  try {
    const files = await listFiles(resolveSkuPath(dataRoot, sku, SOURCE_FOLDER, { area: DataArea.Sku, skuPattern: options.skuPattern }));
    sourceImages = files.filter((file) => Boolean(GEMINI_IMAGE_MIME[extname(file.path).toLowerCase()])).length;
  } catch {
    sourceImages = 0;
  }
  return { sku, source_images: sourceImages, used_scene_ids: used, used_by_set: usedBySet };
}
