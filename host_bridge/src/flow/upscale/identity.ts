import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { resolveSkuPath } from "../../files/paths.js";
import type { FlowJobStore } from "../runner-store.js";

/*
 * Which Flow image an approved file came from (FLW-8). `/files/approve-round` copies `round_<n>\image_<shotId>.*` to
 * `approved\image_<k>.*` under a new name, so the name says nothing. The bytes do: the job manifests list, per completed
 * shot, the round file and the `flowMediaIds` of the same image, and the probe showed that id is the grid tile's
 * `data-media-id`. So an approved file maps to (mediaId, projectKey) when exactly one Flow image of the SKU has the same
 * SHA-256. Read-only: job.json and manifest.json are read raw (no corrupt-copy side effects); unreadable ones are skipped.
 */

export interface ImageSource {
  mediaId: string;
  projectKey: string;
  jobId: string;
}

export interface SourceTarget {
  /** Name as sent, for messages. */
  file: string;
  /** Absolute path of the approved file. */
  path: string;
}

/** Per approved file: every distinct Flow image with the same bytes (0, 1 or, in theory, more). */
export type SourceMatches = Map<string, ImageSource[]>;

const jobFileSchema = z.looseObject({ job: z.looseObject({ jobId: z.string(), sku: z.string(), projectKey: z.string() }) });
const manifestSchema = z.looseObject({
  updatedAt: z.string().optional(),
  createdAt: z.string().optional(),
  shots: z.array(z.looseObject({ files: z.array(z.string()).optional(), flowMediaIds: z.array(z.string()).optional() })),
});

async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    const parsed = schema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

async function sha256(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

export interface FindSourcesOptions {
  store: FlowJobStore;
  dataRoot: string;
  sku: string;
  skuPattern?: RegExp;
}

/** Matches each target against the round files of every job of the SKU (size first, then SHA-256). */
export async function findImageSources(options: FindSourcesOptions, targets: readonly SourceTarget[]): Promise<SourceMatches> {
  const wanted = new Map<string, { file: string; size: number; hash: string }>();
  for (const target of targets) {
    const size = (await sizeOf(target.path)) ?? -1;
    wanted.set(target.file, { file: target.file, size, hash: await sha256(target.path) });
  }
  const sizes = new Set([...wanted.values()].map((entry) => entry.size));
  const matches: SourceMatches = new Map(targets.map((target) => [target.file, []]));
  const hashCache = new Map<string, string>();

  // A retry of a round writes the same `round_<n>\image_<shot>` paths again: only the job that wrote a path last owns the bytes now on disk.
  interface Candidate {
    path: string;
    mediaId: string;
    projectKey: string;
    jobId: string;
    writtenAt: number;
  }
  const candidates: Candidate[] = [];
  const newestWrite = new Map<string, number>();
  for (const jobId of await options.store.listJobIds()) {
    const jobFile = await readJson(options.store.jobFilePath(jobId), jobFileSchema);
    if (jobFile === null || jobFile.job.sku !== options.sku) continue;
    const manifest = await readJson(options.store.manifestPath(jobId), manifestSchema);
    if (manifest === null) continue;
    const parsedAt = Date.parse(manifest.updatedAt ?? manifest.createdAt ?? "");
    const writtenAt = Number.isNaN(parsedAt) ? 0 : parsedAt;
    for (const shot of manifest.shots) {
      const files = shot.files ?? [];
      const mediaIds = shot.flowMediaIds ?? [];
      for (let index = 0; index < files.length; index += 1) {
        const rel = files[index];
        const mediaId = mediaIds[index];
        if (rel === undefined || mediaId === undefined) continue;
        let path: string;
        try {
          path = resolveSkuPath(options.dataRoot, options.sku, rel, { skuPattern: options.skuPattern });
        } catch {
          continue;
        }
        candidates.push({ path, mediaId, projectKey: jobFile.job.projectKey, jobId, writtenAt });
        newestWrite.set(path, Math.max(newestWrite.get(path) ?? 0, writtenAt));
      }
    }
  }
  for (const candidate of candidates) {
    if (candidate.writtenAt < (newestWrite.get(candidate.path) ?? 0)) continue;
    const size = await sizeOf(candidate.path);
    if (size === null || !sizes.has(size)) continue;
    let hash = hashCache.get(candidate.path);
    if (hash === undefined) {
      hash = await sha256(candidate.path);
      hashCache.set(candidate.path, hash);
    }
    for (const entry of wanted.values()) {
      if (entry.size !== size || entry.hash !== hash) continue;
      const found = matches.get(entry.file) ?? [];
      const source = { mediaId: candidate.mediaId, projectKey: candidate.projectKey, jobId: candidate.jobId };
      if (!found.some((known) => known.mediaId === source.mediaId && known.projectKey === source.projectKey)) {
        found.push(source);
      }
      matches.set(entry.file, found);
    }
  }
  return matches;
}
