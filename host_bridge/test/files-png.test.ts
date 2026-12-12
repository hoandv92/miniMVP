import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  type DecodedPng,
  decodePng,
  encodePng,
  PNG_DEFLATE_LEVEL,
  PNG_SIGNATURE,
  PngColorType,
  PngError,
  PngErrorCode,
  PngFilterType,
} from "../src/files/png.js";

const IEND_CRC = [0xae, 0x42, 0x60, 0x82];
const PERF_SIDE = 2048;
const PERF_BUDGET_MS = 5000;
const PERF_TEST_TIMEOUT_MS = 30_000;

/** Deterministic pseudo-random bytes (LCG) so failures are reproducible. */
function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 24;
  };
}

/** Gradient plus noise: exercises both smooth rows (Sub/Up win) and noisy ones (wraparound). */
function syntheticImage(width: number, height: number, channels: 3 | 4, seed = 7): DecodedPng {
  const next = makeRandom(seed);
  const data = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const base = (y * width + x) * channels;
      const noise = next() % 16;
      data[base] = (x * 255) / Math.max(1, width - 1) + noise;
      data[base + 1] = (y * 255) / Math.max(1, height - 1) - noise;
      data[base + 2] = ((x + y) * 3 + noise) & 0xff;
      if (channels === 4) data[base + 3] = (x * 7 + y * 13) & 0xff;
    }
  }
  return { width, height, channels, data };
}

function chunk(type: string, data: Uint8Array = new Uint8Array(0)): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data, crc32(Buffer.from(type, "ascii"))), 0);
  return Buffer.concat([head, data, crc]);
}

interface HeaderFields {
  width: number;
  height: number;
  bitDepth?: number;
  colorType?: number;
  interlace?: number;
}

function ihdr(fields: HeaderFields): Buffer {
  const body = Buffer.alloc(13);
  body.writeUInt32BE(fields.width, 0);
  body.writeUInt32BE(fields.height, 4);
  body[8] = fields.bitDepth ?? 8;
  body[9] = fields.colorType ?? PngColorType.RGB;
  body[12] = fields.interlace ?? 0;
  return chunk("IHDR", body);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Reference forward filter, written straight from the PNG spec, independent of the codec. */
function filterRows(image: DecodedPng, types: readonly PngFilterType[]): Buffer {
  const { width, height, channels, data } = image;
  const stride = width * channels;
  const out = Buffer.alloc(height * (stride + 1));
  const at = (y: number, i: number): number => (y < 0 || i < 0 ? 0 : (data[y * stride + i] ?? 0));
  for (let y = 0; y < height; y++) {
    const type = types[y % types.length] ?? PngFilterType.None;
    const rowStart = y * (stride + 1);
    out[rowStart] = type;
    for (let i = 0; i < stride; i++) {
      const x = at(y, i);
      const a = at(y, i - channels);
      const b = at(y - 1, i);
      const c = at(y - 1, i - channels);
      let predictor = 0;
      if (type === PngFilterType.Sub) predictor = a;
      else if (type === PngFilterType.Up) predictor = b;
      else if (type === PngFilterType.Average) predictor = (a + b) >> 1;
      else if (type === PngFilterType.Paeth) predictor = paeth(a, b, c);
      out[rowStart + 1 + i] = (x - predictor) & 0xff;
    }
  }
  return out;
}

interface BuildOptions extends Partial<HeaderFields> {
  raw?: Uint8Array;
  idatParts?: number;
  extraBefore?: Buffer[];
  extraBetween?: Buffer[];
  extraAfter?: Buffer[];
  omitEnd?: boolean;
}

/** Hand-assembles a PNG so the decoder is tested against bytes the encoder did not write. */
function buildPng(image: DecodedPng, options: BuildOptions = {}): Buffer {
  const raw = options.raw ?? filterRows(image, [PngFilterType.None]);
  const compressed = deflateSync(raw);
  const parts = options.idatParts ?? 1;
  const size = Math.ceil(compressed.length / parts);
  const idats: Buffer[] = [];
  for (let start = 0; start < compressed.length; start += size) {
    idats.push(chunk("IDAT", compressed.subarray(start, start + size)));
    if (start + size < compressed.length) idats.push(...(options.extraBetween ?? []));
  }
  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    ihdr({
      width: options.width ?? image.width,
      height: options.height ?? image.height,
      colorType: options.colorType ?? (image.channels === 4 ? PngColorType.RGBA : PngColorType.RGB),
      bitDepth: options.bitDepth,
      interlace: options.interlace,
    }),
    ...(options.extraBefore ?? []),
    ...idats,
    ...(options.extraAfter ?? []),
    ...(options.omitEnd ? [] : [chunk("IEND")]),
  ]);
}

function chunkTypes(bytes: Uint8Array): string[] {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const types: string[] = [];
  let offset = PNG_SIGNATURE.length;
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    types.push(buf.toString("ascii", offset + 4, offset + 8));
    offset += 12 + length;
  }
  return types;
}

function expectPngError(action: () => unknown, code: PngErrorCode): void {
  let caught: unknown;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(PngError);
  expect((caught as PngError).code).toBe(code);
}

const ALL_FILTERS = [
  PngFilterType.None,
  PngFilterType.Sub,
  PngFilterType.Up,
  PngFilterType.Average,
  PngFilterType.Paeth,
] as const;

describe("encodePng + decodePng round trip", () => {
  it.each([
    ["RGB", 64, 48, 3],
    ["RGBA", 37, 23, 4],
    ["RGB 1x1", 1, 1, 3],
    ["RGBA single column", 1, 9, 4],
  ] as const)("keeps every pixel of a synthetic %s image", (_label, width, height, channels) => {
    const image = syntheticImage(width, height, channels);
    const decoded = decodePng(encodePng(image));
    expect(decoded.width).toBe(width);
    expect(decoded.height).toBe(height);
    expect(decoded.channels).toBe(channels);
    expect(Buffer.from(decoded.data).equals(Buffer.from(image.data))).toBe(true);
  });

  it("writes only IHDR, IDAT and IEND, with the signature and a valid IEND CRC", () => {
    const bytes = encodePng(syntheticImage(16, 16, 3));
    expect(Array.from(bytes.subarray(0, PNG_SIGNATURE.length))).toEqual(Array.from(PNG_SIGNATURE));
    expect(chunkTypes(bytes)).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(Array.from(bytes.subarray(bytes.length - 4))).toEqual(IEND_CRC);
  });

  it("compresses at the named default level", () => {
    expect(PNG_DEFLATE_LEVEL).toBe(6);
  });

  it("rejects image data whose length does not match the size", () => {
    const image = syntheticImage(4, 4, 3);
    expectPngError(
      () => encodePng({ ...image, data: image.data.subarray(1) }),
      PngErrorCode.InvalidImage,
    );
    expectPngError(() => encodePng({ ...image, width: 0, data: new Uint8Array(0) }), PngErrorCode.InvalidImage);
  });
});

describe("decodePng on hand-built files", () => {
  it.each([
    ["RGB in spec order", 3, ALL_FILTERS],
    ["RGBA in reverse order", 4, [...ALL_FILTERS].reverse()],
  ] as const)("undoes all five row filters (%s)", (_label, channels, order) => {
    const image = syntheticImage(6, ALL_FILTERS.length * 2, channels, 99);
    const decoded = decodePng(buildPng(image, { raw: filterRows(image, order) }));
    expect(Buffer.from(decoded.data).equals(Buffer.from(image.data))).toBe(true);
  });

  it("joins several IDAT chunks and skips ancillary chunks around and between them", () => {
    const image = syntheticImage(20, 10, 3, 5);
    const bytes = buildPng(image, {
      raw: filterRows(image, ALL_FILTERS),
      idatParts: 3,
      extraBefore: [chunk("sBIT", Uint8Array.of(8, 8, 8)), chunk("zTXt", Buffer.from("k\0\0x")), chunk("caBX", Buffer.alloc(40, 1))],
      extraBetween: [chunk("tEXt", Buffer.from("Comment\0between"))],
      extraAfter: [chunk("tEXt", Buffer.from("Software\0test"))],
    });
    expect(chunkTypes(bytes).filter((type) => type === "IDAT").length).toBe(3);
    const decoded = decodePng(bytes);
    expect(Buffer.from(decoded.data).equals(Buffer.from(image.data))).toBe(true);
  });
});

describe("decodePng rejects what it cannot read", () => {
  const image = syntheticImage(4, 3, 3);

  it("bad signature", () => {
    const bytes = buildPng(image);
    bytes[1] = 0x51;
    expectPngError(() => decodePng(bytes), PngErrorCode.BadSignature);
    expectPngError(() => decodePng(new Uint8Array(3)), PngErrorCode.BadSignature);
  });

  it("first chunk is not IHDR", () => {
    const good = buildPng(image);
    const withoutHeader = Buffer.concat([good.subarray(0, 8), good.subarray(8 + 25)]);
    expectPngError(() => decodePng(withoutHeader), PngErrorCode.MissingIhdr);
  });

  it("missing IEND", () => {
    expectPngError(() => decodePng(buildPng(image, { omitEnd: true })), PngErrorCode.MissingIend);
  });

  it("chunk runs past the end of the file", () => {
    const good = buildPng(image);
    expectPngError(() => decodePng(good.subarray(0, good.length - 20)), PngErrorCode.Truncated);
  });

  it("chunk CRC mismatch", () => {
    const bytes = buildPng(image);
    const idatData = 8 + 25 + 8;
    bytes[idatData] = (bytes[idatData] ?? 0) ^ 0xff;
    expectPngError(() => decodePng(bytes), PngErrorCode.BadCrc);
  });

  it.each([
    ["palette", 3],
    ["grayscale", 0],
    ["grayscale with alpha", 4],
  ] as const)("%s colour type", (_label, colorType) => {
    expectPngError(() => decodePng(buildPng(image, { colorType })), PngErrorCode.UnsupportedColorType);
  });

  it("16-bit samples", () => {
    expectPngError(() => decodePng(buildPng(image, { bitDepth: 16 })), PngErrorCode.UnsupportedBitDepth);
  });

  it("interlaced (Adam7)", () => {
    expectPngError(() => decodePng(buildPng(image, { interlace: 1 })), PngErrorCode.Interlaced);
  });

  it("zero width", () => {
    expectPngError(() => decodePng(buildPng(image, { width: 0 })), PngErrorCode.BadHeader);
  });

  it("no IDAT chunk", () => {
    const bytes = Buffer.concat([Buffer.from(PNG_SIGNATURE), ihdr(image), chunk("IEND")]);
    expectPngError(() => decodePng(bytes), PngErrorCode.MissingIdat);
  });

  it("IDAT that is not a zlib stream", () => {
    const bytes = Buffer.concat([
      Buffer.from(PNG_SIGNATURE),
      ihdr(image),
      chunk("IDAT", Buffer.from("not zlib at all")),
      chunk("IEND"),
    ]);
    expectPngError(() => decodePng(bytes), PngErrorCode.CorruptData);
  });

  it("inflated data shorter or longer than the header implies", () => {
    const raw = filterRows(image, [PngFilterType.None]);
    expectPngError(() => decodePng(buildPng(image, { raw: raw.subarray(1) })), PngErrorCode.BadDataLength);
    expectPngError(
      () => decodePng(buildPng(image, { raw: Buffer.concat([raw, Buffer.alloc(1)]) })),
      PngErrorCode.BadDataLength,
    );
  });

  it("row filter type above Paeth", () => {
    const raw = filterRows(image, [PngFilterType.None]);
    raw[image.width * image.channels + 1] = 5;
    expectPngError(() => decodePng(buildPng(image, { raw })), PngErrorCode.BadFilterType);
  });
});

describe("speed on a Flow-sized image", () => {
  it(
    `encodes and decodes ${PERF_SIDE}x${PERF_SIDE} RGB within ${PERF_BUDGET_MS} ms`,
    () => {
      const image = syntheticImage(PERF_SIDE, PERF_SIDE, 3);
      const started = performance.now();
      const bytes = encodePng(image);
      const encoded = performance.now();
      const decoded = decodePng(bytes);
      const finished = performance.now();
      console.info(
        `png ${PERF_SIDE}: encode ${Math.round(encoded - started)} ms, decode ${Math.round(finished - encoded)} ms, ${bytes.length} bytes`,
      );
      expect(Buffer.from(decoded.data).equals(Buffer.from(image.data))).toBe(true);
      expect(finished - started).toBeLessThan(PERF_BUDGET_MS);
    },
    PERF_TEST_TIMEOUT_MS,
  );
});
