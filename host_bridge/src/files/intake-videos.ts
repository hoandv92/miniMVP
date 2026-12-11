import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { planIntakeVideos, type SkippedVideo, VideoSkipReason } from "../logic/video-intake.js";
import type { IntakeFs } from "./intake.js";

const UNKNOWN_ERROR = "lỗi không rõ";
/** Stands in for the file name when the folder itself cannot be read. */
const SOURCE_LABEL = "00_source";

function errorCodeOf(error: unknown): string {
  return (error as NodeJS.ErrnoException | null)?.code ?? UNKNOWN_ERROR;
}

export interface IntakeVideosResult {
  moved: string[];
  skipped: SkippedVideo[];
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/**
 * VIN-1..VIN-7: moves the right-named `SKU_NN.mp4` files that sit directly in `sourceDir` into `videoDir`, same name.
 * A rename on Windows replaces an existing target, so the target is checked first and never overwritten. One locked file is
 * reported and the others still move: the SKU folder is already taken in at this point, so failing would only strand it.
 */
export async function moveIntakeVideos(sku: string, sourceDir: string, videoDir: string, ops: Pick<IntakeFs, "rename">): Promise<IntakeVideosResult> {
  let names: string[];
  try {
    names = (await readdir(sourceDir, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    return { moved: [], skipped: [{ file: SOURCE_LABEL, reason: VideoSkipReason.MoveFailed, detail: errorCodeOf(error) }] };
  }
  const plan = planIntakeVideos(sku, names);
  const moved: string[] = [];
  const skipped: SkippedVideo[] = [...plan.skip];
  for (const name of plan.move) {
    const target = join(videoDir, name);
    try {
      if (await exists(target)) {
        skipped.push({ file: name, reason: VideoSkipReason.AlreadyInVideo });
        continue;
      }
      await ops.rename(join(sourceDir, name), target);
      moved.push(name);
    } catch (error) {
      skipped.push({ file: name, reason: VideoSkipReason.MoveFailed, detail: errorCodeOf(error) });
    }
  }
  return { moved, skipped };
}
