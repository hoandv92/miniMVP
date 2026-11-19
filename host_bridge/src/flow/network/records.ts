/**
 * Pure readers for decoded batchexecute frames (Flow spec 5.3, 5.4).
 *
 * - `extractMediaIds`: upload results (`maseQ`) -> mediaId list.
 * - `extractImageRecords`: generated images from `ogiZ0b` (and, behind flags, the
 *   media-by-id / agent media lists).
 * - `extractAgentImageRecords`: Agent mode results (`as29s` / `bOKtO`, prompt or seed required).
 * - `extractProjectHistory`: what the Project already holds, from `Zzl0ze` (pre-Send exclusion set).
 *
 * Nothing here filters by pixel size or decides which image belongs to which shot;
 * the collector does that. Every function is total: garbage input yields `[]`.
 */
import type { Frame } from "./envelope.js";

/** Observed batchexecute rpcids (spec 5.3). */
export const RpcId = {
  /** Reference image upload; returns the new mediaId. */
  UPLOAD: "maseQ",
  /** Image generation result: the primary image source. */
  IMAGE_RESULT: "ogiZ0b",
  /**
   * Project history as the real Flow sends it when a Project opens (observed 2026-11-19, spec 5.3):
   * `payload[2]` is the list of media records. Pre-Send exclusion source.
   */
  PROJECT_HISTORY: "Zzl0ze",
  /**
   * "Get media by id" (confirmed by B1 on the real Flow, 2026-11-19): an existence check before an upload
   * (code 5 NOT_FOUND then, baseline noise) and the uploaded record afterwards. NOT the Project history
   * (that is `Zzl0ze`).
   */
  MEDIA_BY_ID: "as29s",
  /** Agent mode media list. */
  AGENT_MEDIA_LIST: "vrrFtb",
  /** Agent mode media URLs (often bare `/asb/<token>` URLs). */
  AGENT_MEDIA_URLS: "bOKtO",
  /**
   * Flow's client event-log packet (PAGE_VIEW, FLOW_UPLOAD, ADD_REFERENCE_INGREDIENT; response `[]`), confirmed
   * by B1. Not an Agent chat error: its errors are never fatal on their own (network/errors.ts).
   */
  EVENT_LOG: "WuwhI",
} as const;

export type RpcIdValue = (typeof RpcId)[keyof typeof RpcId];

/** Read by default (bẫy B11: never `as29s` by default). */
const DEFAULT_IMAGE_RPCIDS: readonly string[] = [RpcId.IMAGE_RESULT];
/**
 * Added by `includeHistory`: only for building the pre-Send exclusion set. `as29s` records seen before Send
 * (e.g. a just-uploaded reference) must never count as results.
 */
const HISTORY_IMAGE_RPCIDS: readonly string[] = [RpcId.MEDIA_BY_ID];
/** Added by `includeAgentMedia`. */
const AGENT_IMAGE_RPCIDS: readonly string[] = [RpcId.MEDIA_BY_ID, RpcId.AGENT_MEDIA_LIST, RpcId.AGENT_MEDIA_URLS];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HTTPS_PREFIX = "https://";
const VIDEO_URL_PATTERN = /\.mp4(?:[?#]|$)/i;

/** Positions inside a workflow node `[workflowId, _, _, [displayName], projectId]`. */
const WorkflowIndex = {
  ID: 0,
  NAMES: 3,
  PROJECT_ID: 4,
} as const;

/** Positions inside an image node `[mediaId, _, workflowId, _, _, _, [details, _, [w, h]]]`. */
const ImageIndex = {
  MEDIA_ID: 0,
  WORKFLOW_ID: 2,
  MEDIA: 6,
} as const;

/** Positions inside `node[6]`. */
const MediaIndex = {
  DETAILS: 0,
  SIZE: 2,
} as const;

/** Positions inside the `details` array. */
const DetailsIndex = {
  SEED: 1,
  PROMPT: 7,
  SIGNED_URL: 13,
} as const;

const SizeIndex = {
  WIDTH: 0,
  HEIGHT: 1,
} as const;

export interface ImageRecord {
  mediaId: string;
  workflowId: string;
  projectId?: string;
  displayName?: string;
  /** Signed original image URL (`details[13]`, else first non-video https URL in `details`). */
  url: string;
  seed: number | null;
  prompt: string | null;
  width: number | null;
  height: number | null;
  sourceRpcId: string;
}

export interface ExtractImageOptions {
  /** Also read `as29s` (media-by-id records). Use only before Send to build an exclusion set. */
  includeHistory?: boolean;
  /**
   * Also read `as29s`, `vrrFtb`, `bOKtO` (Agent mode). Records from frames other than
   * `ogiZ0b` must then carry a prompt or a seed, which drops freshly uploaded ingredients.
   */
  includeAgentMedia?: boolean;
}

interface WorkflowInfo {
  displayName?: string;
  projectId: string;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function isFrameLike(value: unknown): value is Frame {
  return typeof value === "object" && value !== null && typeof (value as Frame).rpcid === "string";
}

function usableFrames(frames: readonly Frame[], rpcids: ReadonlySet<string>): Frame[] {
  if (!Array.isArray(frames)) {
    return [];
  }
  return frames.filter(
    (frame) => isFrameLike(frame) && rpcids.has(frame.rpcid) && frame.payloadParsed !== false && Array.isArray(frame.payload),
  );
}

/**
 * Iterative depth-first walk over arrays in document order. `visit` returns `true`
 * to stop descending into that node. Cycle-safe and immune to deep nesting.
 */
function walkArrays(root: unknown, visit: (node: unknown[]) => boolean): void {
  const seen = new Set<unknown[]>();
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!Array.isArray(node) || seen.has(node)) {
      continue;
    }
    seen.add(node);
    if (visit(node)) {
      continue;
    }
    for (let index = node.length - 1; index >= 0; index -= 1) {
      stack.push(node[index]);
    }
  }
}

/** Depth-first, document-order search for the first string accepted by `accept`. */
function findString(root: unknown, accept: (value: string) => boolean): string | null {
  const seen = new Set<unknown[]>();
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node === "string") {
      if (accept(node)) {
        return node;
      }
    } else if (Array.isArray(node) && !seen.has(node)) {
      seen.add(node);
      for (let index = node.length - 1; index >= 0; index -= 1) {
        stack.push(node[index]);
      }
    }
  }
  return null;
}

/**
 * Upload results (`maseQ`) -> mediaIds, deduplicated, in document order.
 * Takes the first UUID of each frame: one upload RPC answers for one file.
 */
export function extractMediaIds(frames: readonly Frame[]): string[] {
  const ids = new Set<string>();
  for (const frame of usableFrames(frames, new Set([RpcId.UPLOAD]))) {
    const id = findString(frame.payload, isUuid);
    if (id !== null) {
      ids.add(id);
    }
  }
  return [...ids];
}

/** Position of the media record list inside a `Zzl0ze` payload. */
const HISTORY_RECORDS_INDEX = 2;

export interface ProjectHistory {
  /** `mediaId` (record `node[0]`) of every item already in the Project, in document order. */
  mediaIds: string[];
  /** Every `https://` string inside those records, deduplicated; callers derive image keys from them. */
  urls: string[];
}

/** Every `https://` string under `root`, document order. */
function collectHttpsUrls(root: unknown, into: Set<string>): void {
  const seen = new Set<unknown[]>();
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node === "string") {
      if (node.startsWith(HTTPS_PREFIX)) {
        into.add(node);
      }
    } else if (Array.isArray(node) && !seen.has(node)) {
      seen.add(node);
      for (let index = node.length - 1; index >= 0; index -= 1) {
        stack.push(node[index]);
      }
    }
  }
}

/**
 * What the Project already holds, from `Zzl0ze` frames: used only before Send to build the
 * exclusion set (never as results). Its records differ from `ogiZ0b` image records, so this reads
 * only the record id and every URL inside the record, and nothing else.
 */
export function extractProjectHistory(frames: readonly Frame[]): ProjectHistory {
  const mediaIds = new Set<string>();
  const urls = new Set<string>();
  for (const frame of usableFrames(frames, new Set([RpcId.PROJECT_HISTORY]))) {
    const records = (frame.payload as unknown[])[HISTORY_RECORDS_INDEX];
    if (!Array.isArray(records)) {
      continue;
    }
    for (const record of records) {
      if (!Array.isArray(record) || !isUuid(record[ImageIndex.MEDIA_ID])) {
        continue;
      }
      mediaIds.add(record[ImageIndex.MEDIA_ID] as string);
      collectHttpsUrls(record, urls);
    }
  }
  return { mediaIds: [...mediaIds], urls: [...urls] };
}

function selectedRpcIds(options: ExtractImageOptions): Set<string> {
  const rpcids = new Set(DEFAULT_IMAGE_RPCIDS);
  if (options.includeHistory === true) {
    for (const rpcid of HISTORY_IMAGE_RPCIDS) {
      rpcids.add(rpcid);
    }
  }
  if (options.includeAgentMedia === true) {
    for (const rpcid of AGENT_IMAGE_RPCIDS) {
      rpcids.add(rpcid);
    }
  }
  return rpcids;
}

/** Pass 1: workflowId -> {displayName, projectId} from `[uuid, _, _, [name], uuid]` nodes. */
function collectWorkflows(frames: readonly Frame[]): Map<string, WorkflowInfo> {
  const workflows = new Map<string, WorkflowInfo>();
  for (const frame of frames) {
    walkArrays(frame.payload, (node) => {
      const workflowId = node[WorkflowIndex.ID];
      const names = node[WorkflowIndex.NAMES];
      const projectId = node[WorkflowIndex.PROJECT_ID];
      if (!isUuid(workflowId) || !Array.isArray(names) || !isUuid(projectId)) {
        return false;
      }
      if (!workflows.has(workflowId)) {
        const name = names[0];
        workflows.set(workflowId, typeof name === "string" ? { displayName: name, projectId } : { projectId });
      }
      return true;
    });
  }
  return workflows;
}

function isImageUrl(value: string): boolean {
  return value.startsWith(HTTPS_PREFIX) && !VIDEO_URL_PATTERN.test(value);
}

function pickUrl(details: unknown[]): string | null {
  const signed = details[DetailsIndex.SIGNED_URL];
  if (typeof signed === "string" && isImageUrl(signed)) {
    return signed;
  }
  return findString(details, isImageUrl);
}

function readSize(size: unknown): { width: number | null; height: number | null } {
  if (!Array.isArray(size)) {
    return { width: null, height: null };
  }
  const width = size[SizeIndex.WIDTH];
  const height = size[SizeIndex.HEIGHT];
  return {
    width: typeof width === "number" && Number.isFinite(width) ? width : null,
    height: typeof height === "number" && Number.isFinite(height) ? height : null,
  };
}

/** Reads an image node, or returns `null` when the node is not one (or has no usable URL). */
function readImageNode(node: unknown[], sourceRpcId: string, workflows: Map<string, WorkflowInfo>): ImageRecord | null {
  const mediaId = node[ImageIndex.MEDIA_ID];
  const workflowId = node[ImageIndex.WORKFLOW_ID];
  const media = node[ImageIndex.MEDIA];
  if (!isUuid(mediaId) || !isUuid(workflowId) || !Array.isArray(media)) {
    return null;
  }
  const details = media[MediaIndex.DETAILS];
  if (!Array.isArray(details)) {
    return null;
  }
  const url = pickUrl(details);
  if (url === null) {
    return null;
  }
  const seed = details[DetailsIndex.SEED];
  const prompt = details[DetailsIndex.PROMPT];
  return {
    mediaId,
    workflowId,
    ...workflows.get(workflowId),
    url,
    seed: typeof seed === "number" && Number.isFinite(seed) ? seed : null,
    prompt: typeof prompt === "string" ? prompt : null,
    ...readSize(media[MediaIndex.SIZE]),
    sourceRpcId,
  };
}

function hasPromptOrSeed(record: ImageRecord): boolean {
  return record.seed !== null || (record.prompt !== null && record.prompt.length > 0);
}

/**
 * Image records from decoded frames (spec 5.4), deduplicated by mediaId, in frame order.
 * Default: only `ogiZ0b` (bẫy B11). See `ExtractImageOptions` for the two flags.
 */
export function extractImageRecords(frames: readonly Frame[], options: ExtractImageOptions = {}): ImageRecord[] {
  const flags = typeof options === "object" && options !== null ? options : {};
  const selected = usableFrames(frames, selectedRpcIds(flags));
  const workflows = collectWorkflows(selected);
  const requireProvenance = flags.includeAgentMedia === true;

  const records: ImageRecord[] = [];
  const seenMedia = new Set<string>();
  for (const frame of selected) {
    walkArrays(frame.payload, (node) => {
      const record = readImageNode(node, frame.rpcid, workflows);
      if (record === null) {
        return false;
      }
      const needsProvenance = requireProvenance && frame.rpcid !== RpcId.IMAGE_RESULT;
      if (!seenMedia.has(record.mediaId) && (!needsProvenance || hasPromptOrSeed(record))) {
        seenMedia.add(record.mediaId);
        records.push(record);
      }
      return true;
    });
  }
  return records;
}

/**
 * Agent mode results (FLW-1 amended 2026-11-19): the Agent's images arrive through `as29s` and `bOKtO` (`vrrFtb`
 * carries workflow nodes only), never through `ogiZ0b` in the trial; an `ogiZ0b` record is still read if one shows.
 * Records from the Agent frames must carry a prompt or a seed, which drops the reference lookups Flow sends right
 * after Send. The same image usually comes in both `as29s` and `bOKtO`: it is returned once (first frame wins).
 * Whether a record existed before Send is NOT decided here (observer exclusions and the ClaimRegistry do that).
 */
export function extractAgentImageRecords(frames: readonly Frame[]): ImageRecord[] {
  return extractImageRecords(frames, { includeAgentMedia: true });
}
