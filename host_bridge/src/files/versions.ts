/**
 * Versioned image sets and posts inside a SKU folder (TSK-1, IMG-3, TXT-3, amend 2026-12-02). The one place that builds
 * these folders: set 01 is `02_images/` and post 01 is `03_content/` (what every SKU had before tasks, so old SKUs move no
 * file); set NN >= 02 is `02_images/set_NN/` and post NN >= 02 is `03_content/post_NN/`, each with its own rounds,
 * `approved/`, drafts, Khmer texts and `checks.json`. Pure: touches no file system. Paths use `/`, relative to the SKU folder.
 */
import { PathErrorCode, PathGuardError } from "./paths.js";

export const IMAGES_DIR = "02_images";
export const CONTENT_DIR = "03_content";
export const ROUND_FOLDER_PREFIX = "round_";
export const APPROVED_FOLDER = "approved";
export const SET_FOLDER_PREFIX = "set_";
export const POST_FOLDER_PREFIX = "post_";
/** Runs are numbered 01..99, as the task run numbers (`tasks.run_no`) and the ad set names `SKU_NN`. */
export const FIRST_VERSION = 1;
export const MAX_VERSION = 99;
const VERSION_WIDTH = 2;
const FIRST_ROUND = 1;
const REL_SEPARATOR = "/";
const VERSION_FOLDER = new RegExp(`^(?:${SET_FOLDER_PREFIX}|${POST_FOLDER_PREFIX})\\d{${VERSION_WIDTH}}$`);

const SET_LABEL_VI = "bộ ảnh";
const POST_LABEL_VI = "bài";

/** True for a whole number 1..99. */
export function isValidVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= FIRST_VERSION && value <= MAX_VERSION;
}

function checkVersion(value: unknown, label_vi: string): number {
  if (!isValidVersion(value)) {
    throw new PathGuardError(
      PathErrorCode.PathInvalid,
      `Số ${label_vi} ${JSON.stringify(value)} không hợp lệ (cần số nguyên ${FIRST_VERSION}..${MAX_VERSION}).`,
      `Gửi số ${label_vi} từ ${FIRST_VERSION} đến ${MAX_VERSION}; bỏ trống là ${label_vi} 01.`,
    );
  }
  return value;
}

/** `7` → `07`. */
export function versionLabel(version: number): string {
  return String(checkVersion(version, "lượt")).padStart(VERSION_WIDTH, "0");
}

function versioned(base: string, prefix: string, version: unknown, label_vi: string): string {
  const checked = checkVersion(version, label_vi);
  return checked === FIRST_VERSION ? base : `${base}${REL_SEPARATOR}${prefix}${String(checked).padStart(VERSION_WIDTH, "0")}`;
}

/** Folder of image set `set`: `02_images` for set 01, `02_images/set_NN` otherwise. */
export function imageSetDir(set: number = FIRST_VERSION): string {
  return versioned(IMAGES_DIR, SET_FOLDER_PREFIX, set, SET_LABEL_VI);
}

/** `round_<round>` of an image set, e.g. `02_images/set_02/round_1`. */
export function imageRoundDir(set: number, round: number): string {
  if (!Number.isInteger(round) || round < FIRST_ROUND) {
    throw new PathGuardError(PathErrorCode.PathInvalid, `Vòng ảnh ${JSON.stringify(round)} không hợp lệ (cần số nguyên từ ${FIRST_ROUND}).`, "Gửi vòng ảnh là số nguyên từ 1 trở lên.");
  }
  return `${imageSetDir(set)}${REL_SEPARATOR}${ROUND_FOLDER_PREFIX}${round}`;
}

/** The approved images of a set, e.g. `02_images/approved` (set 01) or `02_images/set_02/approved`. */
export function approvedDir(set: number = FIRST_VERSION): string {
  return `${imageSetDir(set)}${REL_SEPARATOR}${APPROVED_FOLDER}`;
}

/** Folder of post `post`: `03_content` for post 01, `03_content/post_NN` otherwise. */
export function postDir(post: number = FIRST_VERSION): string {
  return versioned(CONTENT_DIR, POST_FOLDER_PREFIX, post, POST_LABEL_VI);
}

/** `set_NN` / `post_NN`: a name no other folder (a fanpage folder, for one) may take inside `02_images` or `03_content`. */
export function isVersionFolderName(name: string): boolean {
  return VERSION_FOLDER.test(name);
}

export interface VersionPaths {
  set: number;
  post: number;
  images_dir: string;
  approved_dir: string;
  content_dir: string;
}

/** The folders of one image set and one post (both default to 01), for workflows that build file paths. */
export function versionPaths(input: { set?: number; post?: number }): VersionPaths {
  const set = input.set ?? FIRST_VERSION;
  const post = input.post ?? FIRST_VERSION;
  return { set, post, images_dir: imageSetDir(set), approved_dir: approvedDir(set), content_dir: postDir(post) };
}
