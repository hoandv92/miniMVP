import { createHash } from "node:crypto";
import { basename, extname } from "node:path";

/**
 * Flow reuses an uploaded reference when a file with the same NAME already sits in the Project (spec 7.4, trap B6).
 * Putting a content hash in the name makes "same name" mean "same pixels".
 */
export const HASH_LENGTH = 12;

const HASH_ALGORITHM = "sha256";
const UNSAFE_CHARACTERS = /[^A-Za-z0-9_-]+/g;
const EDGE_UNDERSCORES = /^_+|_+$/g;
const FALLBACK_STEM = "ref";

export function contentHash(bytes: Uint8Array): string {
  return createHash(HASH_ALGORITHM).update(bytes).digest("hex").slice(0, HASH_LENGTH);
}

/** `ref_1.jpg` + bytes → `ref_1-<hash>.jpg`. Directory parts and unsafe characters are dropped. */
export function hashedReferenceName(fileName: string, bytes: Uint8Array): string {
  const leaf = basename(fileName.replaceAll("\\", "/"));
  const extension = extname(leaf).toLowerCase();
  const rawStem = leaf.slice(0, leaf.length - extname(leaf).length);
  const stem = rawStem.replace(UNSAFE_CHARACTERS, "_").replace(EDGE_UNDERSCORES, "") || FALLBACK_STEM;
  return `${stem}-${contentHash(bytes)}${extension}`;
}
