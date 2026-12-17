/**
 * files/* routes (docs/contracts/host_bridge_api.md): intake, SOP/JSON/text/image readers, reference copier, and atomic writers.
 * Authentication already ran in server.ts. Business decisions live in src/files/*; this file only parses and validates the body shape and maps results to HTTP.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { copySkuReferences, readSkuImages, readSkuJson, readSkuText, readSopFile } from "../files/analysis.js";
import { readSkuImageSizes } from "../files/image-sizes.js";
import { listInboxSkus } from "../files/inbox-list.js";
import { cleanRoundWatermarks } from "../files/watermark.js";
import { intakeSku } from "../files/intake.js";
import { checkSkuVideo, listSkuVideos, openSkuVideo } from "../files/videos.js";
import { approveRound, checkApprovedImages, prepareRound, readImageSetInputs, readRoundScripts } from "../files/rounds.js";
import { latestPrompts, promptMessages } from "../logic/prompts.js";
import { writeSkuJson, writeSkuText } from "../files/write.js";
import { readJsonObject } from "../http/body.js";
import { ApiError, ErrorCode, HttpStatus, sendJson } from "../http/errors.js";
import { MAX_PATH_LENGTH, MAX_SKU_LENGTH, skuPatternSchema } from "../http/schemas.js";
import { FIRST_VERSION, MAX_VERSION } from "../files/versions.js";
import { readInboxProductInfo, writeInboxProductInfo } from "../files/inbox-info.js";

export const ROUTE_FILES_INTAKE = "/files/intake";
/** MNU-6: SKU folders waiting in inbox. */
export const ROUTE_FILES_INBOX_LIST = "/files/inbox-list";
export const ROUTE_FILES_WRITE_JSON = "/files/write-json";
export const ROUTE_FILES_WRITE_TEXT = "/files/write-text";
export const ROUTE_FILES_READ_SOP = "/files/read-sop";
export const ROUTE_FILES_READ_JSON = "/files/read-json";
export const ROUTE_FILES_READ_TEXT = "/files/read-text";
export const ROUTE_FILES_READ_IMAGES = "/files/read-images";
export const ROUTE_FILES_COPY_REFERENCES = "/files/copy-references";
export const ROUTE_FILES_PREPARE_ROUND = "/files/prepare-round";
export const ROUTE_FILES_APPROVE_ROUND = "/files/approve-round";
export const ROUTE_FILES_CHECK_APPROVED = "/files/check-approved";
/** Pixel size of the images of a round (NOUP-3). */
export const ROUTE_FILES_IMAGE_SIZES = "/files/image-sizes";
/** WMK: removes the Flow sparkle from a round's images that are sure to carry it, keeping the originals. */
export const ROUTE_FILES_CLEAN_WATERMARKS = "/files/clean-watermarks";
/** Telegram messages with the image prompts of a SKU (IMG-4, amend 2026-12-02). */
export const ROUTE_FILES_IMAGE_PROMPTS = "/files/image-prompts";
/** `/images SKU` (IMG-3, Task 7): source photo count and every scene used by any image set of the SKU. */
export const ROUTE_FILES_IMAGE_SET_INPUTS = "/files/image-set-inputs";
/** Videos of a SKU in video\ and 00_source\ (VID-1, P5 Task 1). */
export const ROUTE_FILES_LIST_VIDEOS = "/files/list-videos";
/** Streams a SKU video (whole, from `offset`, or one `length`-byte chunk) for the Meta chunked upload (LCH-1, P5 Task 7). */
export const ROUTE_FILES_READ_VIDEO = "/files/read-video";
/** Checks one video before upload: an .mp4 must hold ftyp and moov (LCH-1, P6 Task 15). Answers 200 with `ok`. */
export const ROUTE_FILES_CHECK_VIDEO = "/files/check-video";
/** INT-3: product_info.txt of a SKU still in inbox (the /intake dialog). */
export const ROUTE_FILES_READ_INBOX_INFO = "/files/read-inbox-info";
export const ROUTE_FILES_WRITE_INBOX_INFO = "/files/write-inbox-info";

const DEFAULT_SOP_ROOT = fileURLToPath(new URL("../../../sop", import.meta.url));
const MAX_TEXT_CONTENT = 500_000;
const MAX_IMAGES_PER_READ = 20;
const MAX_INLINE_BYTES_CEILING = 20_000_000;
const MAX_REFERENCE_FILES = 10;

const skuPattern = skuPatternSchema;
/** Image set (IMG-3): 1 (default) = `02_images/`, NN >= 2 = `02_images/set_NN/`. */
const imageSet = z.number().int().min(FIRST_VERSION).max(MAX_VERSION).optional();

const intakeBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), sku_pattern: skuPattern });
const inboxListBody = z.strictObject({ sku_pattern: skuPattern });
const writeJsonBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), path: z.string().max(MAX_PATH_LENGTH), content: z.unknown(), sku_pattern: skuPattern });
const writeTextBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), path: z.string().max(MAX_PATH_LENGTH), content: z.string().max(MAX_TEXT_CONTENT), sku_pattern: skuPattern });
const readSopBody = z.strictObject({ path: z.string().min(1).max(MAX_PATH_LENGTH) });
const readJsonBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), path: z.string().max(MAX_PATH_LENGTH), sku_pattern: skuPattern });
/** Image numbers in a set (IMG-1 sets have 6; settings allow up to 20). */
const MAX_IMAGE_NO = 20;
const imagePromptsBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), image_no: z.number().int().min(1).max(MAX_IMAGE_NO).nullable().optional(), set: imageSet, sku_pattern: skuPattern });
const imageSetInputsBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), sku_pattern: skuPattern });
const listVideosBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), sku_pattern: skuPattern });
/** A product_info.txt is a few kilobytes; this bounds a wrong body. */
const MAX_PRODUCT_INFO_LENGTH = 20_000;
const readInboxInfoBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), sku_pattern: skuPattern });
const writeInboxInfoBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), text: z.string().min(1).max(MAX_PRODUCT_INFO_LENGTH), sku_pattern: skuPattern });
const checkVideoBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), path: z.string().max(MAX_PATH_LENGTH), sku_pattern: skuPattern });
const readVideoBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), path: z.string().max(MAX_PATH_LENGTH), offset: z.number().int().min(0).optional(), length: z.number().optional(), sku_pattern: skuPattern });
const readImagesBody = z
  .strictObject({
    sku: z.string().max(MAX_SKU_LENGTH),
    pick_source: z.boolean().optional(),
    paths: z.array(z.string().min(1).max(MAX_PATH_LENGTH)).min(1).max(MAX_IMAGES_PER_READ).optional(),
    max_count: z.number().int().min(1).max(MAX_IMAGES_PER_READ).optional(),
    max_total_bytes: z.number().int().min(1_000).max(MAX_INLINE_BYTES_CEILING).optional(),
    sku_pattern: skuPattern,
  })
  .refine((data) => Boolean(data.pick_source) !== Boolean(data.paths), {
    message: "chọn đúng một trong hai: pick_source=true hoặc paths=[...]",
  });
const copyReferencesBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  source_files: z.array(z.string().min(1).max(MAX_PATH_LENGTH)).min(1).max(MAX_REFERENCE_FILES),
  /** Scale anchor photo of `00_source` (spec ANC): copied as `anchor.<ext>`; null or "" means none. */
  anchor_file: z.string().max(MAX_PATH_LENGTH).nullable().optional(),
  sku_pattern: skuPattern,
});
const MAX_ROUND = 20;
const prepareRoundBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  set: imageSet,
  round: z.number().int().min(1).max(MAX_ROUND),
  keep: z.array(z.number().int().min(1).max(MAX_IMAGES_PER_READ)).max(MAX_IMAGES_PER_READ).optional(),
  images_per_set: z.number().int().min(1).max(MAX_IMAGES_PER_READ).optional(),
  sku_pattern: skuPattern,
});
const approveRoundBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  set: imageSet,
  round: z.number().int().min(1).max(MAX_ROUND),
  images_per_set: z.number().int().min(1).max(MAX_IMAGES_PER_READ).optional(),
  sku_pattern: skuPattern,
});
const checkApprovedBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  set: imageSet,
  images_per_set: z.number().int().min(1).max(MAX_IMAGES_PER_READ).optional(),
  sku_pattern: skuPattern,
});

const imageSizesBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  files: z.array(z.string().min(1).max(MAX_PATH_LENGTH)).min(1).max(MAX_IMAGES_PER_READ),
  sku_pattern: skuPattern,
});

const cleanWatermarksBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  files: z.array(z.string().min(1).max(MAX_PATH_LENGTH)).min(1).max(MAX_IMAGES_PER_READ),
  enabled: z.boolean(),
  sku_pattern: skuPattern,
});

export interface FilesRouteContext {
  method: string;
  path: string;
  /** Filled for the request log when the body carries a SKU. */
  sku: string | null;
}

export interface FilesRouteDeps {
  dataRoot: string;
  sopRoot?: string;
}

function bodyShapeError(error: z.ZodError): ApiError {
  const detail = error.issues.map((issue) => `${issue.path.join(".") || "thân"}: ${issue.message}`).join("; ");
  return new ApiError(
    HttpStatus.BadRequest,
    ErrorCode.BodyInvalid,
    `Thân yêu cầu sai dạng (${detail}).`,
    "Gửi thân JSON đúng dạng trong docs/contracts/host_bridge_api.md mục files/*.",
  );
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw bodyShapeError(result.error);
  }
  return result.data;
}

/** Binary answer: the bytes from `offset` (one chunk when `length` is given), with the whole size in `x-file-size` (headers sent once the file is open). */
async function sendVideo(res: ServerResponse, video: Awaited<ReturnType<typeof openSkuVideo>>): Promise<void> {
  res.writeHead(HttpStatus.Ok, {
    "content-type": video.content_type,
    "content-length": String(video.length),
    "content-disposition": `attachment; filename="${encodeURIComponent(video.name)}"`,
    "x-file-size": String(video.size),
    "x-offset": String(video.offset),
  });
  await pipeline(video.stream, res);
}

export async function handleFilesRoute(req: IncomingMessage, res: ServerResponse, ctx: FilesRouteContext, deps: FilesRouteDeps): Promise<boolean> {
  if (ctx.method !== "POST") {
    return false;
  }
  if (ctx.path === ROUTE_FILES_INTAKE) {
    const body = parse(intakeBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await intakeSku(deps.dataRoot, body.sku, { skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_INBOX_LIST) {
    const body = parse(inboxListBody, await readJsonObject(req));
    sendJson(res, HttpStatus.Ok, { skus: await listInboxSkus(deps.dataRoot, body.sku_pattern) });
    return true;
  }
  if (ctx.path === ROUTE_FILES_WRITE_JSON) {
    const body = parse(writeJsonBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await writeSkuJson(deps.dataRoot, body.sku, body.path, body.content, { skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_WRITE_TEXT) {
    const body = parse(writeTextBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await writeSkuText(deps.dataRoot, body.sku, body.path, body.content, { skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_READ_SOP) {
    const body = parse(readSopBody, await readJsonObject(req));
    sendJson(res, HttpStatus.Ok, await readSopFile(deps.sopRoot ?? DEFAULT_SOP_ROOT, body.path));
    return true;
  }
  if (ctx.path === ROUTE_FILES_READ_JSON) {
    const body = parse(readJsonBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await readSkuJson(deps.dataRoot, body.sku, body.path, { skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_LIST_VIDEOS) {
    const body = parse(listVideosBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await listSkuVideos(deps.dataRoot, body.sku, { skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_READ_INBOX_INFO) {
    const body = parse(readInboxInfoBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await readInboxProductInfo(deps.dataRoot, body.sku, { skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_WRITE_INBOX_INFO) {
    const body = parse(writeInboxInfoBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await writeInboxProductInfo(deps.dataRoot, body.sku, body.text, { skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_CHECK_VIDEO) {
    const body = parse(checkVideoBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, { sku: body.sku, ...(await checkSkuVideo(deps.dataRoot, body.sku, body.path, { skuPattern: body.sku_pattern })) });
    return true;
  }
  if (ctx.path === ROUTE_FILES_READ_VIDEO) {
    const body = parse(readVideoBody, await readJsonObject(req));
    ctx.sku = body.sku;
    const video = await openSkuVideo(deps.dataRoot, body.sku, body.path, { offset: body.offset, length: body.length, skuPattern: body.sku_pattern });
    await sendVideo(res, video);
    return true;
  }
  if (ctx.path === ROUTE_FILES_READ_TEXT) {
    const body = parse(readJsonBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await readSkuText(deps.dataRoot, body.sku, body.path, { skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_READ_IMAGES) {
    const body = parse(readImagesBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(
      res,
      HttpStatus.Ok,
      await readSkuImages(deps.dataRoot, body.sku, {
        pickSource: body.pick_source,
        paths: body.paths,
        maxCount: body.max_count,
        maxTotalBytes: body.max_total_bytes,
        skuPattern: body.sku_pattern,
      }),
    );
    return true;
  }
  if (ctx.path === ROUTE_FILES_COPY_REFERENCES) {
    const body = parse(copyReferencesBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await copySkuReferences(deps.dataRoot, body.sku, body.source_files, { skuPattern: body.sku_pattern, anchorFile: body.anchor_file }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_PREPARE_ROUND) {
    const body = parse(prepareRoundBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(
      res,
      HttpStatus.Ok,
      await prepareRound(deps.dataRoot, body.sku, {
        round: body.round,
        keep: body.keep,
        imagesPerSet: body.images_per_set,
        skuPattern: body.sku_pattern,
        set: body.set,
      }),
    );
    return true;
  }
  if (ctx.path === ROUTE_FILES_APPROVE_ROUND) {
    const body = parse(approveRoundBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(
      res,
      HttpStatus.Ok,
      await approveRound(deps.dataRoot, body.sku, {
        round: body.round,
        imagesPerSet: body.images_per_set,
        skuPattern: body.sku_pattern,
        set: body.set,
      }),
    );
    return true;
  }
  if (ctx.path === ROUTE_FILES_IMAGE_PROMPTS) {
    const body = parse(imagePromptsBody, await readJsonObject(req));
    ctx.sku = body.sku;
    const scripts = await readRoundScripts(deps.dataRoot, body.sku, { skuPattern: body.sku_pattern, set: body.set });
    sendJson(res, HttpStatus.Ok, promptMessages({ sku: body.sku, prompts: latestPrompts(scripts), image_no: body.image_no ?? null }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_IMAGE_SET_INPUTS) {
    const body = parse(imageSetInputsBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await readImageSetInputs(deps.dataRoot, body.sku, { skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_CHECK_APPROVED) {
    const body = parse(checkApprovedBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await checkApprovedImages(deps.dataRoot, body.sku, { imagesPerSet: body.images_per_set, skuPattern: body.sku_pattern, set: body.set }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_CLEAN_WATERMARKS) {
    const body = parse(cleanWatermarksBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await cleanRoundWatermarks(deps.dataRoot, body.sku, body.files, { enabled: body.enabled, skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_IMAGE_SIZES) {
    const body = parse(imageSizesBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await readSkuImageSizes(deps.dataRoot, body.sku, body.files, { skuPattern: body.sku_pattern }));
    return true;
  }
  return false;
}
