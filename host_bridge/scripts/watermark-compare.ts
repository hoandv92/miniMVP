/**
 * WMK-2: puts the bottom-right corner of images before and after the watermark step side by side, at real size, so a person can
 * check that no mark or outline is left.
 *
 *   npx tsx scripts/watermark-compare.ts <out.png> <image.png> [<image.png> ...]
 *
 * For each image: left = the Flow original from the `original/` folder next to it, right = the image as it is now. An image with no
 * original (it was not changed) shows the same corner twice. Each row is `CORNER` x `CORNER` pixels per side. Read only.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { decodePng, encodePng } from "../src/files/png.js";
import { ORIGINAL_DIR_NAME } from "../src/files/watermark.js";

/** Large enough for the 2048 sparkle (256-428 px from the right edge) and the "AI" pill. */
const CORNER = 440;
const CHANNELS = 3;
const GAP = 8;

function corner(path: string): Uint8Array {
  const image = decodePng(readFileSync(path));
  const out = new Uint8Array(CORNER * CORNER * CHANNELS);
  for (let y = 0; y < CORNER; y++) {
    for (let x = 0; x < CORNER; x++) {
      const from = ((image.height - CORNER + y) * image.width + (image.width - CORNER + x)) * image.channels;
      for (let channel = 0; channel < CHANNELS; channel++) out[(y * CORNER + x) * CHANNELS + channel] = image.data[from + channel] ?? 0;
    }
  }
  return out;
}

function main(): void {
  const [outPath, ...files] = process.argv.slice(2);
  if (!outPath || files.length === 0) {
    console.error("usage: watermark-compare.ts <out.png> <image.png> [<image.png> ...]");
    process.exitCode = 1;
    return;
  }
  const width = CORNER * 2 + GAP;
  const height = (CORNER + GAP) * files.length;
  const sheet = new Uint8Array(width * height * CHANNELS).fill(255);
  files.forEach((file, row) => {
    const originalPath = join(dirname(file), ORIGINAL_DIR_NAME, basename(file));
    const before = corner(existsSync(originalPath) ? originalPath : file);
    const after = corner(file);
    console.log(`${row + 1}: ${file} ${existsSync(originalPath) ? "(original kept)" : "(unchanged)"}`);
    for (let y = 0; y < CORNER; y++) {
      for (let x = 0; x < CORNER; x++) {
        for (let channel = 0; channel < CHANNELS; channel++) {
          const to = (((CORNER + GAP) * row + y) * width + x) * CHANNELS + channel;
          sheet[to] = before[(y * CORNER + x) * CHANNELS + channel] ?? 0;
          sheet[to + (CORNER + GAP) * CHANNELS] = after[(y * CORNER + x) * CHANNELS + channel] ?? 0;
        }
      }
    }
  });
  writeFileSync(outPath, encodePng({ width, height, channels: CHANNELS, data: sheet }));
  console.log(`wrote ${outPath}`);
}

main();
