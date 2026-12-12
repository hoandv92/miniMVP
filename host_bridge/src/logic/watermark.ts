import { restoreChannel, type SparkleMask } from "./watermark-mask.js";

export { WatermarkKind, type WatermarkKindValue } from "./watermark-mask.js";

/** Pixels of an image, row by row, `channels` bytes each (3 = RGB, 4 = RGBA with transparency last). */
export interface RawImage {
  width: number;
  height: number;
  channels: number;
  data: Uint8Array;
}

const COLOUR_CHANNELS = 3;

/**
 * WMK-1: gives back the background under the sparkle by reverse alpha blending. Only the colour channels inside the mask patch
 * change; every other byte, and the transparency channel, is copied as it was. The given image is not modified.
 */
export function removeSparkle(image: RawImage, mask: SparkleMask): RawImage {
  if (image.width !== mask.size || image.height !== mask.size) {
    throw new Error(`The sparkle mask is for ${mask.size}x${mask.size}, the image is ${image.width}x${image.height}.`);
  }
  const data = Uint8Array.from(image.data);
  for (let y = 0; y < mask.patch; y++) {
    for (let x = 0; x < mask.patch; x++) {
      const pixel = y * mask.patch + x;
      const alpha = mask.alpha[pixel] ?? 0;
      if (alpha === 0) continue;
      const at = ((mask.y + y) * image.width + (mask.x + x)) * image.channels;
      for (let channel = 0; channel < COLOUR_CHANNELS; channel++) {
        data[at + channel] = restoreChannel(image.data[at + channel] ?? 0, alpha, mask.light[pixel] ?? 0);
      }
    }
  }
  return { ...image, data };
}
