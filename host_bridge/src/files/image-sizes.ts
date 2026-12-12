import { readFile } from "node:fs/promises";
import { readImageSize } from "../flow/images/collector.js";
import { DataArea, resolveSkuPath } from "./paths.js";

export interface SkuImageSize {
  /** Position in the request, 1-based: the number the reviewer sees on the image. */
  index: number;
  file: string;
  width: number | null;
  height: number | null;
  /** File size in bytes; null when the file cannot be read. */
  bytes: number | null;
}

export interface SkuImageSizes {
  sku: string;
  images: SkuImageSize[];
}

/**
 * NOUP-3: the pixel size of each file (paths relative to the SKU folder), so the review message can warn about an image under
 * 2048 px. A file that is missing or not an image gets null sizes instead of failing the whole list; a path outside the SKU
 * folder is refused (PathGuardError).
 */
export async function readSkuImageSizes(dataRoot: string, sku: string, files: readonly string[], options: { skuPattern?: RegExp } = {}): Promise<SkuImageSizes> {
  const images: SkuImageSize[] = [];
  for (const [position, file] of files.entries()) {
    const full = resolveSkuPath(dataRoot, sku, file, { area: DataArea.Sku, skuPattern: options.skuPattern });
    const content = await readFile(full).then(
      (bytes) => bytes,
      () => null,
    );
    const size = content === null ? null : readImageSize(content);
    images.push({ index: position + 1, file, width: size?.width ?? null, height: size?.height ?? null, bytes: content?.length ?? null });
  }
  return { sku, images };
}
