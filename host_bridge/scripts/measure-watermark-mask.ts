/**
 * WMK-3: measures the sparkle mask of one image size from the flat black and flat white images Flow made.
 *
 *   npx tsx scripts/measure-watermark-mask.ts <black.png> <white.png> <size> <x> <y> <patch> <source-label>
 *
 * Writes `src/logic/watermark-masks/sparkle-<size>.json` (alpha per pixel as 16 bits, 0..65535) and two small crops of the
 * flat images to `test/fixtures/watermark/` (the patch only, never a product image).
 *
 * Model: observed = (1 - a) * background + c, with `c` the sparkle's own light (premultiplied). On black `observed = c`, on white
 * `observed = (1 - a) * 255 + c`, so `a = 1 - (white - black) / 255` and `c = black`, both per pixel (a constant colour does not fit the
 * antialiased edge: the error reached 21 levels).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng, encodePng } from "../src/files/png.js";

const MASK_DIR = fileURLToPath(new URL("../src/logic/watermark-masks/", import.meta.url));
const FIXTURE_DIR = fileURLToPath(new URL("../test/fixtures/watermark/", import.meta.url));
const ALPHA_LEVELS = 65_535;
/** Pixels with a below this are too faint to tell the colour from the noise. */
const COLOUR_MIN_ALPHA = 0.15;
const CHANNELS = 3;
const ARG_COUNT = 7;

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[sorted.length >> 1] ?? 0;
}

function crop(image: { width: number; channels: number; data: Uint8Array }, x0: number, y0: number, patch: number): Uint8Array {
  const out = new Uint8Array(patch * patch * CHANNELS);
  for (let y = 0; y < patch; y++) {
    for (let x = 0; x < patch; x++) {
      const from = ((y0 + y) * image.width + (x0 + x)) * image.channels;
      const to = (y * patch + x) * CHANNELS;
      for (let channel = 0; channel < CHANNELS; channel++) out[to + channel] = image.data[from + channel] ?? 0;
    }
  }
  return out;
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length !== ARG_COUNT) {
    console.error("usage: measure-watermark-mask.ts <black.png> <white.png> <size> <x> <y> <patch> <source-label>");
    process.exitCode = 1;
    return;
  }
  const [blackPath, whitePath, sizeText, xText, yText, patchText, source] = args as [string, string, string, string, string, string, string];
  const [size, x0, y0, patch] = [sizeText, xText, yText, patchText].map(Number) as [number, number, number, number];
  const black = decodePng(readFileSync(blackPath));
  const white = decodePng(readFileSync(whitePath));
  if (black.width !== size || black.height !== size || white.width !== size || white.height !== size) {
    throw new Error(`both images must be ${size}x${size}`);
  }
  const blackPatch = crop(black, x0, y0, patch);
  const whitePatch = crop(white, x0, y0, patch);
  const alpha = new Uint16Array(patch * patch);
  const premultiplied = new Uint8Array(patch * patch);
  const colours: number[][] = [[], [], []];
  for (let pixel = 0; pixel < patch * patch; pixel++) {
    const base = pixel * CHANNELS;
    let sum = 0;
    for (let channel = 0; channel < CHANNELS; channel++) sum += 1 - ((whitePatch[base + channel] ?? 0) - (blackPatch[base + channel] ?? 0)) / 255;
    const a = Math.min(1, Math.max(0, sum / CHANNELS));
    alpha[pixel] = Math.round(a * ALPHA_LEVELS);
    let light = 0;
    for (let channel = 0; channel < CHANNELS; channel++) light += blackPatch[base + channel] ?? 0;
    premultiplied[pixel] = Math.round(light / CHANNELS);
    if (a >= COLOUR_MIN_ALPHA) for (let channel = 0; channel < CHANNELS; channel++) colours[channel]?.push((blackPatch[base + channel] ?? 0) / a);
  }
  const colour = colours.map((values) => Math.round(median(values) * 10) / 10);
  const maxAlpha = Math.max(...alpha) / ALPHA_LEVELS;
  mkdirSync(MASK_DIR, { recursive: true });
  mkdirSync(FIXTURE_DIR, { recursive: true });
  const maskPath = join(MASK_DIR, `sparkle-${size}.json`);
  const mask = {
    kind: "sparkle",
    size,
    x: x0,
    y: y0,
    patch,
    alpha_levels: ALPHA_LEVELS,
    colour,
    measured_at: new Date().toISOString().slice(0, 10),
    source,
    alpha_base64: Buffer.from(alpha.buffer).toString("base64"),
    light_base64: Buffer.from(premultiplied).toString("base64"),
  };
  writeFileSync(maskPath, `${JSON.stringify(mask)}\n`);
  for (const [name, data] of [["black", blackPatch], ["white", whitePatch]] as const) {
    writeFileSync(join(FIXTURE_DIR, `${name}-${size}.png`), encodePng({ width: patch, height: patch, channels: CHANNELS, data }));
  }
  console.log(`${size}: patch ${patch} at (${x0},${y0}), max alpha ${maxAlpha.toFixed(3)}, colour ${colour.join("/")}, wrote ${dirname(maskPath)}`);
}

main();
