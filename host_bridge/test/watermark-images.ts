/** Synthetic images for the watermark tests: backgrounds and the marks laid over them the way Flow does. No real photos. */
import { aiPillTemplate } from "../src/logic/watermark-detect.js";
import type { RawImage } from "../src/logic/watermark.js";
import type { SparkleMask } from "../src/logic/watermark-mask.js";

const CHANNEL_MAX = 255;
const COLOUR_CHANNELS = 3;
const OPAQUE = 200;

type Channels = 3 | 4;
export type Rgb = readonly [number, number, number];

function clampChannel(value: number): number {
  return Math.min(CHANNEL_MAX, Math.max(0, Math.round(value)));
}

/** A small deterministic random generator (LCG), so every test image is the same on every run. */
export function random(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) / 0x1000000;
  };
}

function blank(width: number, height: number, channels: Channels): RawImage {
  const data = new Uint8Array(width * height * channels);
  if (channels === 4) for (let at = 3; at < data.length; at += 4) data[at] = OPAQUE;
  return { width, height, channels, data };
}

function setPixel(image: RawImage, x: number, y: number, rgb: Rgb): void {
  const at = (y * image.width + x) * image.channels;
  for (let channel = 0; channel < COLOUR_CHANNELS; channel++) image.data[at + channel] = clampChannel(rgb[channel] ?? 0);
}

/** A background with noise and two gradients, deterministic. */
export function background(size: number, channels: Channels): RawImage {
  const data = new Uint8Array(size * size * channels);
  let seed = 12345;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const noise = (seed >> 16) % 24;
      const at = (y * size + x) * channels;
      data[at] = Math.min(255, Math.round((x / size) * 200) + noise);
      data[at + 1] = Math.min(255, Math.round((y / size) * 200) + noise);
      data[at + 2] = Math.min(255, 40 + noise * 3);
      if (channels === 4) data[at + 3] = OPAQUE;
    }
  }
  return { width: size, height: size, channels, data };
}

/** One flat colour, the hard cases of the spec (flat bright white, flat dark). */
export function flat(width: number, height: number, rgb: Rgb, channels: Channels = 3): RawImage {
  const image = blank(width, height, channels);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) setPixel(image, x, y, rgb);
  return image;
}

/** A smooth diagonal gradient from `from` (top left) to `to` (bottom right), without noise. */
export function gradient(size: number, from: Rgb, to: Rgb): RawImage {
  const image = blank(size, size, 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const t = (x + y) / (2 * (size - 1));
      const mix = (channel: 0 | 1 | 2): number => from[channel] + (to[channel] - from[channel]) * t;
      setPixel(image, x, y, [mix(0), mix(1), mix(2)]);
    }
  }
  return image;
}

/** A flat colour with strong independent noise of +-`amplitude` levels. */
export function noisy(size: number, base: Rgb, amplitude: number, seed: number): RawImage {
  const next = random(seed);
  const image = blank(size, size, 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const noise = (next() * 2 - 1) * amplitude;
      setPixel(image, x, y, [base[0] + noise, base[1] + noise, base[2] + noise]);
    }
  }
  return image;
}

const BUSY_REGION = 480;
const BUSY_SHAPES = 40;
const BUSY_NOISE_MAX = 30;
const BUSY_STRIPE_PERIOD_MIN = 6;
const BUSY_STRIPE_PERIOD_SPAN = 60;
const BUSY_STRIPE_DEPTH = 60;

/**
 * A detailed bottom-right corner (wood-like stripes, rectangles, discs, noise) different for every seed. Only the corner that
 * the detector reads is drawn; the rest of the image is the base colour.
 */
export function busy(size: number, seed: number): RawImage {
  const next = random(seed);
  const colour = (): Rgb => [next() * CHANNEL_MAX, next() * CHANNEL_MAX, next() * CHANNEL_MAX];
  const base = colour();
  const image = flat(size, size, base);
  const start = size - BUSY_REGION;
  const period = BUSY_STRIPE_PERIOD_MIN + next() * BUSY_STRIPE_PERIOD_SPAN;
  const angle = next() * Math.PI;
  const noise = next() * BUSY_NOISE_MAX;
  const shapes = Array.from({ length: BUSY_SHAPES }, () => ({
    disc: next() < 0.5,
    x: start + next() * BUSY_REGION,
    y: start + next() * BUSY_REGION,
    w: 4 + next() * 120,
    h: 4 + next() * 120,
    rgb: colour(),
  }));
  for (let y = start; y < size; y++) {
    for (let x = start; x < size; x++) {
      const stripe = Math.sin(((x * Math.cos(angle) + y * Math.sin(angle)) / period) * 2 * Math.PI) * BUSY_STRIPE_DEPTH;
      let rgb: Rgb = [base[0] + stripe, base[1] + stripe, base[2] + stripe];
      for (const shape of shapes) {
        const inside = shape.disc
          ? (x - shape.x) ** 2 + (y - shape.y) ** 2 <= (shape.w / 2) ** 2
          : x >= shape.x && x < shape.x + shape.w && y >= shape.y && y < shape.y + shape.h;
        if (inside) rgb = shape.rgb;
      }
      const jitter = (next() * 2 - 1) * noise;
      setPixel(image, x, y, [rgb[0] + jitter, rgb[1] + jitter, rgb[2] + jitter]);
    }
  }
  return image;
}

export interface StampOptions {
  /** Multiplies the sparkle's opacity (and light), to make a mark that only half matches the model. */
  strength?: number;
  /** Only the left part of the patch, as a fraction of its width, gets the mark. */
  coverWidth?: number;
}

/** The sparkle laid over a background, the way Flow does: observed = (1 - a) * background + light. */
export function stamp(image: RawImage, mask: SparkleMask, options: StampOptions = {}): RawImage {
  const strength = options.strength ?? 1;
  const coverWidth = Math.round((options.coverWidth ?? 1) * mask.patch);
  const data = Uint8Array.from(image.data);
  for (let y = 0; y < mask.patch; y++) {
    for (let x = 0; x < coverWidth; x++) {
      const pixel = y * mask.patch + x;
      const at = ((mask.y + y) * image.width + (mask.x + x)) * image.channels;
      const alpha = (mask.alpha[pixel] ?? 0) * strength;
      const light = (mask.light[pixel] ?? 0) * strength;
      for (let channel = 0; channel < COLOUR_CHANNELS; channel++) {
        data[at + channel] = clampChannel((1 - alpha) * (image.data[at + channel] ?? 0) + light);
      }
    }
  }
  return { ...image, data };
}

/** The "AI" pill laid over the bottom-right corner, same blend as the sparkle; `strength` scales its opacity and light. */
export function stampPill(image: RawImage, strength = 1): RawImage {
  const pill = aiPillTemplate();
  const left = image.width - pill.width;
  const top = image.height - pill.height;
  const data = Uint8Array.from(image.data);
  for (let y = 0; y < pill.height; y++) {
    for (let x = 0; x < pill.width; x++) {
      const pixel = y * pill.width + x;
      const alpha = (pill.alpha[pixel] ?? 0) * strength;
      if (alpha === 0) continue;
      const light = (pill.light[pixel] ?? 0) * strength;
      const at = ((top + y) * image.width + (left + x)) * image.channels;
      for (let channel = 0; channel < COLOUR_CHANNELS; channel++) {
        data[at + channel] = clampChannel((1 - alpha) * (image.data[at + channel] ?? 0) + light);
      }
    }
  }
  return { ...image, data };
}

/** Largest colour difference inside the rectangle, and the number of bytes that differ outside it (any channel). */
export function compareImages(
  a: RawImage,
  b: RawImage,
  box: { x: number; y: number; width: number; height: number },
): { worstInside: number; changedOutside: number } {
  let worstInside = 0;
  let changedOutside = 0;
  for (let y = 0; y < a.height; y++) {
    const rowInside = y >= box.y && y < box.y + box.height;
    for (let x = 0; x < a.width; x++) {
      const inside = rowInside && x >= box.x && x < box.x + box.width;
      const at = (y * a.width + x) * a.channels;
      for (let channel = 0; channel < a.channels; channel++) {
        const difference = Math.abs((a.data[at + channel] ?? 0) - (b.data[at + channel] ?? 0));
        if (inside && channel < COLOUR_CHANNELS) worstInside = Math.max(worstInside, difference);
        else if (difference !== 0) changedOutside++;
      }
    }
  }
  return { worstInside, changedOutside };
}
