import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import { DEFAULT_SKU_PATTERN, PathErrorCode, PathGuardError, resolveSkuPath } from "../../files/paths.js";
import { approvedDir, FIRST_VERSION } from "../../files/versions.js";
import type { UpscaleImageOutcome, UpscaleImageRequest } from "../driver/upscale.js";
import { FlowSignalKind, type GuardContext } from "../guard/error-guard.js";
import { FlowJobStore, projectsFilePath } from "../runner-store.js";
import { FlowUpscaleError, FlowUpscaleErrorCode, type UpscaleFileResult, upscaleErrors } from "./errors.js";
import { findImageSources, type ImageSource } from "./identity.js";

/*
 * POST /flow/upscale (FLW-8): 2K copies of APPROVED images, made only through Flow's own "Download media → 2K" item.
 *
 * Order: check every name (only files directly inside the set's `approved\`: `02_images\approved\` for set 01,
 * `02_images\set_NN\approved\` otherwise), find each file's Flow image (identity.ts)
 * and Project, skip files whose 2K copy is already newer than the approved file, and only then take the single Flow
 * lane (FlowQueue.runExclusive: refused while paused or while any job is in the lane, never waits) and drive the UI one
 * file at a time. The first failure stops the request; nothing is retried, files already done stay on disk and are
 * listed on the error. Flow's unusual-activity banner is judged by the one ErrorGuard like during generation (spec 5,
 * FLW-5): breaker open, Project tainted, then the error reaches the caller.
 */

/** An approved set is image_1 … image_6 (contract `/files/approve-round`). */
export const MAX_UPSCALE_FILES = 6;
export const TWO_K_DIR_NAME = "2k";
const APPROVED_NAME_PATTERN = /^([A-Za-z0-9_-]{1,64})\.(jpe?g|png|webp)$/i;
const TWO_K_EXTENSIONS: readonly string[] = ["jpg", "jpeg", "png", "webp"];
const REL_SEPARATOR = "/";

export interface UpscaleRequest {
  sku: string;
  files: readonly string[];
  /** Image set (IMG-3): absent or 1 = `02_images/approved/`, NN >= 2 = `02_images/set_NN/approved/`. */
  set?: number;
}

export interface UpscaleView {
  sku: string;
  results: UpscaleFileResult[];
}

export interface UpscaleLane {
  runExclusive<T>(task: () => Promise<T>): Promise<T>;
}

export interface UpscaleUiDriver {
  upscaleToTwoK(request: UpscaleImageRequest): Promise<UpscaleImageOutcome>;
}

/** The ErrorGuard surface the upscaler uses (production: the runner's guard). */
export interface UpscaleGuard {
  handle(input: { signal: typeof FlowSignalKind.UNUSUAL_ACTIVITY_BANNER }, ctx: GuardContext): Promise<unknown>;
}

const UPSCALE_SHOT_PREFIX = "upscale:";

export interface FlowUpscalerOptions {
  dataRoot: string;
  skuPattern?: RegExp;
  lane: UpscaleLane;
  driver: UpscaleUiDriver;
  isTainted: (url: string) => boolean;
  /** Trips the breaker and taints the Project on the unusual-activity banner. */
  guard: UpscaleGuard;
  store?: FlowJobStore;
}

interface PlannedFile {
  file: string;
  path: string;
  baseName: string;
  mtimeMs: number;
}

interface WorkItem extends PlannedFile {
  source: ImageSource;
  projectUrl: string;
}

const projectsSchema = z.looseObject({ projects: z.record(z.string(), z.string()) });

const listInvalid = (message_vi: string, dir: string) =>
  upscaleErrors.invalid(message_vi, `Gửi {"sku", "files": ["image_1.jpg", …]}: 1–${MAX_UPSCALE_FILES} tên file khác nhau nằm trực tiếp trong ${dir}.`);

export class FlowUpscaler {
  private readonly store: FlowJobStore;
  private readonly skuPattern: RegExp;

  constructor(private readonly options: FlowUpscalerOptions) {
    this.store = options.store ?? new FlowJobStore(options.dataRoot);
    this.skuPattern = options.skuPattern ?? DEFAULT_SKU_PATTERN;
  }

  async upscale(request: UpscaleRequest): Promise<UpscaleView> {
    const dir = approvedDir(request.set ?? FIRST_VERSION);
    const planned = await this.plan(request, dir);
    const results: UpscaleFileResult[] = [];
    const todo: PlannedFile[] = [];
    for (const item of planned) {
      const fresh = await this.freshTwoK(item);
      if (fresh === null) {
        todo.push(item);
      } else {
        results.push({ file: item.file, status: "skipped_fresh", path: this.relTwoK(dir, fresh), width: null, height: null });
      }
    }
    if (todo.length === 0) {
      return { sku: request.sku, results: this.inRequestOrder(planned, results) };
    }
    const work = await this.identify(request.sku, todo);
    await this.options.lane.runExclusive(async () => {
      for (const item of work) {
        try {
          const outcome = await this.options.driver.upscaleToTwoK({
            projectUrl: item.projectUrl,
            mediaId: item.source.mediaId,
            targetDir: this.twoKDir(request.sku, dir),
            baseName: item.baseName,
          });
          results.push({ file: item.file, status: "upscaled", path: this.relTwoK(dir, basename(outcome.path)), width: outcome.width, height: outcome.height });
        } catch (error) {
          if (error instanceof FlowUpscaleError) {
            if (error.code === FlowUpscaleErrorCode.UNUSUAL_ACTIVITY) {
              await this.options.guard.handle(
                { signal: FlowSignalKind.UNUSUAL_ACTIVITY_BANNER },
                { shotId: `${UPSCALE_SHOT_PREFIX}${item.file}`, projectUrl: item.projectUrl, projectKey: item.source.projectKey, generationSubmitted: false },
              );
            }
            throw error.inRequest(item.file, this.inRequestOrder(planned, results));
          }
          throw error;
        }
      }
    });
    return { sku: request.sku, results: this.inRequestOrder(planned, results) };
  }

  /** Name checks and path guard for every file before anything else; nothing is touched on a refusal. */
  private async plan(request: UpscaleRequest, dir: string): Promise<PlannedFile[]> {
    const approvedAbs = resolveSkuPath(this.options.dataRoot, request.sku, dir, { skuPattern: this.skuPattern });
    if (request.files.length === 0 || request.files.length > MAX_UPSCALE_FILES) {
      throw listInvalid(`Danh sách file có ${request.files.length} tên; cần từ 1 đến ${MAX_UPSCALE_FILES}.`, dir);
    }
    const seen = new Set<string>();
    const planned: PlannedFile[] = [];
    for (const file of request.files) {
      const path = resolveSkuPath(this.options.dataRoot, request.sku, `${dir}${REL_SEPARATOR}${file}`, { skuPattern: this.skuPattern });
      if (resolve(dirname(path)) !== resolve(approvedAbs)) {
        throw new PathGuardError(
          PathErrorCode.PathInvalid,
          `File ${JSON.stringify(file.slice(0, 80))} không nằm trực tiếp trong ${dir}; chỉ ảnh đã duyệt được nâng 2K.`,
          `Chỉ gửi tên file trong ${dir}, ví dụ image_1.jpg; không gửi thư mục con hay ảnh của vòng chưa duyệt.`,
        );
      }
      const match = APPROVED_NAME_PATTERN.exec(file);
      if (match === null) {
        throw listInvalid(`Tên file ${JSON.stringify(file.slice(0, 80))} không phải ảnh .jpg, .jpeg, .png hoặc .webp với tên chỉ gồm chữ, số, _ và -.`, dir);
      }
      const key = file.toLowerCase();
      if (seen.has(key)) {
        throw listInvalid(`File ${JSON.stringify(file)} bị gửi hai lần.`, dir);
      }
      seen.add(key);
      let mtimeMs: number;
      try {
        const info = await stat(path);
        if (!info.isFile()) throw new Error("not a file");
        mtimeMs = info.mtimeMs;
      } catch {
        throw upscaleErrors.fileNotFound(file, dir).inRequest(file, []);
      }
      planned.push({ file, path, baseName: match[1] ?? "", mtimeMs });
    }
    return planned;
  }

  /** Every file must map to exactly one Flow image in a known, untainted Project, before the lane is taken. */
  private async identify(sku: string, todo: readonly PlannedFile[]): Promise<WorkItem[]> {
    const matches = await findImageSources({ store: this.store, dataRoot: this.options.dataRoot, sku, skuPattern: this.skuPattern }, todo);
    const projects = await this.readProjects();
    return todo.map((item) => {
      const found = matches.get(item.file) ?? [];
      if (found.length === 0) throw upscaleErrors.sourceUnknown(item.file).inRequest(item.file, []);
      if (found.length > 1) throw upscaleErrors.sourceAmbiguous(item.file, found.length).inRequest(item.file, []);
      const source = found[0] as ImageSource;
      const projectUrl = projects.get(source.projectKey);
      if (projectUrl === undefined) throw upscaleErrors.projectUnknown(source.projectKey).inRequest(item.file, []);
      if (this.options.isTainted(projectUrl)) throw upscaleErrors.projectTainted(projectUrl).inRequest(item.file, []);
      return { ...item, source, projectUrl };
    });
  }

  /** projects.json read raw (no side effects on a corrupt file; the runner owns that). */
  private async readProjects(): Promise<Map<string, string>> {
    try {
      const parsed = projectsSchema.safeParse(JSON.parse(await readFile(projectsFilePath(this.options.dataRoot), "utf8")));
      return parsed.success ? new Map(Object.entries(parsed.data.projects)) : new Map();
    } catch {
      return new Map();
    }
  }

  /** The existing 2K file of this image when it is at least as new as the approved file, else null. */
  private async freshTwoK(item: PlannedFile): Promise<string | null> {
    const dir = join(dirname(item.path), TWO_K_DIR_NAME);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return null;
    }
    for (const name of names) {
      const dot = name.lastIndexOf(".");
      if (dot < 0 || name.slice(0, dot) !== item.baseName || !TWO_K_EXTENSIONS.includes(name.slice(dot + 1).toLowerCase())) continue;
      try {
        const info = await stat(join(dir, name));
        if (info.isFile() && info.mtimeMs >= item.mtimeMs) return name;
      } catch {
        // vanished meanwhile: not fresh
      }
    }
    return null;
  }

  private twoKDir(sku: string, dir: string): string {
    return resolveSkuPath(this.options.dataRoot, sku, `${dir}${REL_SEPARATOR}${TWO_K_DIR_NAME}`, { skuPattern: this.skuPattern });
  }

  private relTwoK(dir: string, name: string): string {
    return `${dir}${REL_SEPARATOR}${TWO_K_DIR_NAME}${REL_SEPARATOR}${name}`;
  }

  private inRequestOrder(planned: readonly PlannedFile[], results: readonly UpscaleFileResult[]): UpscaleFileResult[] {
    return planned.flatMap((item) => results.filter((result) => result.file === item.file));
  }
}
