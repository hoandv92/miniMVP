import { isAbsolute, relative, resolve, sep } from "node:path";

/** Default SKU format. The contract allows overriding it later via `settings.sku_pattern`. */
export const DEFAULT_SKU_PATTERN = /^[A-Z][A-Z0-9]{2,15}$/;

/** Longest relative path accepted inside a SKU folder; keeps the full Windows path well under MAX_PATH (260). */
export const MAX_REL_PATH_LENGTH = 200;

/** Longest raw input echoed back inside a Vietnamese error message. */
const MAX_ECHO_LENGTH = 80;

/** The only top-level folders under CAMFLOW_DATA_ROOT that the files API may touch. */
export enum DataArea {
  Inbox = "inbox",
  Sku = "sku",
}

export enum PathErrorCode {
  PathInvalid = "PATH_INVALID",
  SkuInvalid = "SKU_INVALID",
}

/** Typed path-guard failure; the HTTP layer maps it to a status (see http/errors.ts). */
export class PathGuardError extends Error {
  constructor(
    readonly code: PathErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
  ) {
    super(code);
    this.name = "PathGuardError";
  }
}

export interface ResolveSkuPathOptions {
  area?: DataArea;
  skuPattern?: RegExp;
}

const SEPARATORS = /[\\/]/;
const DRIVE_PREFIX = /^[A-Za-z]:/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const WINDOWS_RESERVED_CHARS = /[<>:"|?*]/;
const ONLY_DOTS = /^\.+$/;
const TRAILING_DOT_OR_SPACE = /[. ]$/;
/** Windows device names are reserved with or without an extension (e.g. `NUL`, `con.txt`, `COM1.json`). */
const WINDOWS_DEVICE_NAME = /^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])$/i;

const PATH_ACTION_VI =
  "Chỉ gửi đường dẫn tương đối trong thư mục SKU, dùng / để ngăn cách, ví dụ 02_images/round_1/image_3.jpg; không dùng .., ổ đĩa, đường dẫn mạng hay ký tự < > : \" | ? *.";
const SKU_ACTION_VI =
  "Sửa SKU cho khớp mẫu đang dùng (mặc định: chữ in hoa đầu, sau đó 2–15 chữ in hoa hoặc số, ví dụ A0123) rồi gửi lại.";

function echo(value: string): string {
  const shown = value.length > MAX_ECHO_LENGTH ? `${value.slice(0, MAX_ECHO_LENGTH)}…` : value;
  // JSON.stringify escapes control characters, so they never reach the message raw.
  return JSON.stringify(shown);
}

function pathError(rel: string, reasonVi: string): PathGuardError {
  return new PathGuardError(PathErrorCode.PathInvalid, `Đường dẫn ${echo(rel)} bị từ chối: ${reasonVi}.`, PATH_ACTION_VI);
}

function isWindowsDeviceName(segment: string): boolean {
  const [stem = ""] = segment.split(".");
  return WINDOWS_DEVICE_NAME.test(stem.trimEnd());
}

/** True when `sku` matches the pattern and is not a Windows device name. */
export function isValidSku(sku: string, pattern: RegExp = DEFAULT_SKU_PATTERN): boolean {
  // `search` ignores and restores `lastIndex`, so a /g or /y pattern from settings cannot make this stateful.
  return typeof sku === "string" && sku.search(pattern) !== -1 && !isWindowsDeviceName(sku);
}

/** True when `child` is strictly inside `parent`. Robust to the prefix trap (`sku-evil` vs `sku`). */
function isStrictlyInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function splitRelativePath(rel: string): string[] {
  if (rel === "") {
    return [];
  }
  if (rel.length > MAX_REL_PATH_LENGTH) {
    throw pathError(rel, `dài quá ${MAX_REL_PATH_LENGTH} ký tự`);
  }
  if (CONTROL_CHARS.test(rel)) {
    throw pathError(rel, "có ký tự điều khiển");
  }
  if (SEPARATORS.test(rel[0] ?? "")) {
    throw pathError(rel, "là đường dẫn tuyệt đối hoặc đường dẫn mạng (UNC)");
  }
  if (DRIVE_PREFIX.test(rel)) {
    throw pathError(rel, "có ký tự ổ đĩa");
  }
  if (WINDOWS_RESERVED_CHARS.test(rel)) {
    throw pathError(rel, 'có ký tự Windows không cho phép (< > : " | ? *)');
  }
  const segments = rel.split(SEPARATORS);
  for (const segment of segments) {
    if (segment === "") {
      throw pathError(rel, "có đoạn rỗng (hai dấu ngăn cách liền nhau hoặc dấu ngăn cách ở cuối)");
    }
    if (ONLY_DOTS.test(segment)) {
      throw pathError(rel, "có đoạn . hoặc .. (đi ra thư mục khác)");
    }
    if (TRAILING_DOT_OR_SPACE.test(segment)) {
      throw pathError(rel, "có tên kết thúc bằng dấu chấm hoặc khoảng trắng, Windows sẽ tự cắt bỏ");
    }
    if (isWindowsDeviceName(segment)) {
      throw pathError(rel, "dùng tên thiết bị dành riêng của Windows (CON, NUL, COM1…)");
    }
  }
  return segments;
}

/**
 * Resolves `rel` (relative to the SKU folder) to an absolute path under `<dataRoot>\<area>\<sku>\`.
 * Pure: touches no file system. Throws PathGuardError (SKU_INVALID or PATH_INVALID).
 */
export function resolveSkuPath(dataRoot: string, sku: string, rel: string, options: ResolveSkuPathOptions = {}): string {
  const { area = DataArea.Sku, skuPattern = DEFAULT_SKU_PATTERN } = options;
  if (!isValidSku(sku, skuPattern)) {
    throw new PathGuardError(PathErrorCode.SkuInvalid, `SKU ${echo(String(sku))} không đúng mẫu.`, SKU_ACTION_VI);
  }
  const segments = splitRelativePath(rel);

  const areaRoot = resolve(dataRoot, area);
  const skuRoot = resolve(areaRoot, sku);
  // Defence in depth for permissive custom patterns: the SKU must be exactly one folder directly under the area.
  if (!isStrictlyInside(areaRoot, skuRoot) || relative(areaRoot, skuRoot).includes(sep)) {
    throw pathError(rel, `SKU ${echo(sku)} trỏ ra ngoài thư mục ${area}`);
  }

  const target = resolve(skuRoot, ...segments);
  if (target !== skuRoot && !isStrictlyInside(skuRoot, target)) {
    throw pathError(rel, `kết quả nằm ngoài thư mục ${area}\\${sku}`);
  }
  return target;
}
