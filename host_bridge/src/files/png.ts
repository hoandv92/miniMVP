import { constants as bufferConstants } from "node:buffer";
import { crc32, deflateSync, inflateSync } from "node:zlib";

/**
 * 8-bit, non-interlaced RGB/RGBA PNG reader and writer on node:zlib (ADR 0016).
 * Anything else (palette, grayscale, 16-bit, Adam7) is refused with a PngError so the caller
 * can keep the original file. Ancillary chunks are skipped on read and never written.
 */

export const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
/** zlib level for written IDAT data; level 1 is ~4x faster but ~10% larger (ADR 0016). */
export const PNG_DEFLATE_LEVEL = 6;

export enum PngColorType {
  RGB = 2,
  RGBA = 6,
}

export enum PngFilterType {
  None = 0,
  Sub = 1,
  Up = 2,
  Average = 3,
  Paeth = 4,
}

export enum PngErrorCode {
  BadSignature = "PNG_BAD_SIGNATURE",
  Truncated = "PNG_TRUNCATED",
  BadCrc = "PNG_BAD_CRC",
  MissingIhdr = "PNG_MISSING_IHDR",
  MissingIdat = "PNG_MISSING_IDAT",
  MissingIend = "PNG_MISSING_IEND",
  BadHeader = "PNG_BAD_HEADER",
  UnsupportedColorType = "PNG_UNSUPPORTED_COLOR_TYPE",
  UnsupportedBitDepth = "PNG_UNSUPPORTED_BIT_DEPTH",
  Interlaced = "PNG_INTERLACED",
  CorruptData = "PNG_CORRUPT_DATA",
  BadDataLength = "PNG_BAD_DATA_LENGTH",
  BadFilterType = "PNG_BAD_FILTER_TYPE",
  InvalidImage = "PNG_INVALID_IMAGE",
}

export class PngError extends Error {
  constructor(
    readonly code: PngErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "PngError";
  }
}

export interface DecodedPng {
  width: number;
  height: number;
  /** 3 for RGB, 4 for RGBA. */
  channels: 3 | 4;
  /** Unfiltered samples, rows back to back without padding: width * height * channels bytes. */
  data: Uint8Array;
}

enum ChunkType {
  Header = "IHDR",
  Data = "IDAT",
  End = "IEND",
}

const CHUNK_LENGTH_BYTES = 4;
const CHUNK_TYPE_BYTES = 4;
const CHUNK_HEAD_BYTES = CHUNK_LENGTH_BYTES + CHUNK_TYPE_BYTES;
const CHUNK_CRC_BYTES = 4;
const MAX_CHUNK_LENGTH = 0x7fffffff;
const IHDR_LENGTH = 13;
const SUPPORTED_BIT_DEPTH = 8;
const COMPRESSION_DEFLATE = 0;
const FILTER_METHOD_ADAPTIVE = 0;
const INTERLACE_NONE = 0;
const INTERLACE_ADAM7 = 1;
const MAX_DIMENSION = 0x7fffffff;
const FILTER_BYTE = 1;
const BYTE_MASK = 0xff;

const CHANNELS_BY_COLOR_TYPE: ReadonlyMap<number, 3 | 4> = new Map([
  [PngColorType.RGB, 3],
  [PngColorType.RGBA, 4],
]);
const COLOR_TYPE_BY_CHANNELS: ReadonlyMap<number, PngColorType> = new Map([
  [3, PngColorType.RGB],
  [4, PngColorType.RGBA],
]);

interface Header {
  width: number;
  height: number;
  channels: 3 | 4;
}

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function chunkCrc(type: Buffer, data: Uint8Array): number {
  return crc32(data, crc32(type));
}

function parseHeader(body: Buffer): Header {
  if (body.length !== IHDR_LENGTH) throw new PngError(PngErrorCode.BadHeader, `IHDR length ${body.length}`);
  const width = body.readUInt32BE(0);
  const height = body.readUInt32BE(4);
  const bitDepth = body.readUInt8(8);
  const colorType = body.readUInt8(9);
  const compression = body.readUInt8(10);
  const filterMethod = body.readUInt8(11);
  const interlace = body.readUInt8(12);
  if (width === 0 || height === 0 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new PngError(PngErrorCode.BadHeader, `size ${width}x${height}`);
  }
  if (compression !== COMPRESSION_DEFLATE || filterMethod !== FILTER_METHOD_ADAPTIVE) {
    throw new PngError(PngErrorCode.BadHeader, `compression ${compression}, filter method ${filterMethod}`);
  }
  const channels = CHANNELS_BY_COLOR_TYPE.get(colorType);
  if (channels === undefined) throw new PngError(PngErrorCode.UnsupportedColorType, `color type ${colorType}`);
  if (bitDepth !== SUPPORTED_BIT_DEPTH) throw new PngError(PngErrorCode.UnsupportedBitDepth, `bit depth ${bitDepth}`);
  if (interlace === INTERLACE_ADAM7) throw new PngError(PngErrorCode.Interlaced, "Adam7 interlace");
  if (interlace !== INTERLACE_NONE) throw new PngError(PngErrorCode.BadHeader, `interlace ${interlace}`);
  return { width, height, channels };
}

/** Walks the chunk list, checking every CRC; returns the header and the joined IDAT payload. */
function readChunks(buf: Buffer): { header: Header; compressed: Buffer } {
  let header: Header | undefined;
  const idat: Buffer[] = [];
  let offset = PNG_SIGNATURE.length;
  while (offset < buf.length) {
    if (offset + CHUNK_HEAD_BYTES + CHUNK_CRC_BYTES > buf.length) {
      throw new PngError(PngErrorCode.Truncated, `chunk header at ${offset}`);
    }
    const length = buf.readUInt32BE(offset);
    const dataStart = offset + CHUNK_HEAD_BYTES;
    const dataEnd = dataStart + length;
    if (length > MAX_CHUNK_LENGTH || dataEnd + CHUNK_CRC_BYTES > buf.length) {
      throw new PngError(PngErrorCode.Truncated, `chunk at ${offset} declares ${length} bytes`);
    }
    const typeBytes = buf.subarray(offset + CHUNK_LENGTH_BYTES, dataStart);
    const type = typeBytes.toString("latin1");
    const data = buf.subarray(dataStart, dataEnd);
    if (chunkCrc(typeBytes, data) !== buf.readUInt32BE(dataEnd)) {
      throw new PngError(PngErrorCode.BadCrc, `chunk ${type} at ${offset}`);
    }
    if (header === undefined) {
      if (type !== ChunkType.Header) throw new PngError(PngErrorCode.MissingIhdr, `first chunk is ${type}`);
      header = parseHeader(data);
    } else if (type === ChunkType.Data) {
      idat.push(data);
    } else if (type === ChunkType.End) {
      if (idat.length === 0) throw new PngError(PngErrorCode.MissingIdat, "no IDAT before IEND");
      return { header, compressed: Buffer.concat(idat) };
    }
    offset = dataEnd + CHUNK_CRC_BYTES;
  }
  if (header === undefined) throw new PngError(PngErrorCode.MissingIhdr, "no chunks");
  throw new PngError(PngErrorCode.MissingIend, "file ends without IEND");
}

function inflateExact(compressed: Buffer, expected: number): Buffer {
  let raw: Buffer;
  try {
    raw = inflateSync(compressed, { maxOutputLength: expected });
  } catch (error) {
    if (error instanceof RangeError) {
      throw new PngError(PngErrorCode.BadDataLength, `inflated data exceeds ${expected} bytes`);
    }
    throw new PngError(PngErrorCode.CorruptData, error instanceof Error ? error.message : String(error));
  }
  if (raw.length !== expected) {
    throw new PngError(PngErrorCode.BadDataLength, `inflated ${raw.length} bytes, expected ${expected}`);
  }
  return raw;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** Reverses the per-row filters of `raw` into `out` (PNG spec section 9). */
function unfilter(raw: Buffer, out: Uint8Array, header: Header): void {
  const bpp = header.channels;
  const stride = header.width * bpp;
  for (let y = 0; y < header.height; y++) {
    const src = y * (stride + FILTER_BYTE);
    const type = raw[src] ?? PngFilterType.None;
    const start = src + FILTER_BYTE;
    const row = y * stride;
    const prev = row - stride;
    const hasPrev = y > 0;
    switch (type) {
      case PngFilterType.None:
        out.set(raw.subarray(start, start + stride), row);
        break;
      case PngFilterType.Sub:
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? (out[row + i - bpp] ?? 0) : 0;
          out[row + i] = ((raw[start + i] ?? 0) + left) & BYTE_MASK;
        }
        break;
      case PngFilterType.Up:
        if (!hasPrev) {
          out.set(raw.subarray(start, start + stride), row);
          break;
        }
        for (let i = 0; i < stride; i++) {
          out[row + i] = ((raw[start + i] ?? 0) + (out[prev + i] ?? 0)) & BYTE_MASK;
        }
        break;
      case PngFilterType.Average:
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? (out[row + i - bpp] ?? 0) : 0;
          const up = hasPrev ? (out[prev + i] ?? 0) : 0;
          out[row + i] = ((raw[start + i] ?? 0) + ((left + up) >> 1)) & BYTE_MASK;
        }
        break;
      case PngFilterType.Paeth:
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? (out[row + i - bpp] ?? 0) : 0;
          const up = hasPrev ? (out[prev + i] ?? 0) : 0;
          const upLeft = hasPrev && i >= bpp ? (out[prev + i - bpp] ?? 0) : 0;
          out[row + i] = ((raw[start + i] ?? 0) + paethPredictor(left, up, upLeft)) & BYTE_MASK;
        }
        break;
      default:
        throw new PngError(PngErrorCode.BadFilterType, `row ${y} uses filter ${type}`);
    }
  }
}

function hasSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  return PNG_SIGNATURE.every((value, index) => bytes[index] === value);
}

function filteredLength(width: number, height: number, channels: number): number {
  return height * (width * channels + FILTER_BYTE);
}

export function decodePng(bytes: Uint8Array): DecodedPng {
  if (!hasSignature(bytes)) throw new PngError(PngErrorCode.BadSignature, "not a PNG signature");
  const { header, compressed } = readChunks(asBuffer(bytes));
  const expected = filteredLength(header.width, header.height, header.channels);
  if (expected > bufferConstants.MAX_LENGTH) {
    throw new PngError(PngErrorCode.BadHeader, `image ${header.width}x${header.height} too large`);
  }
  const raw = inflateExact(compressed, expected);
  const data = new Uint8Array(header.width * header.height * header.channels);
  unfilter(raw, data, header);
  return { width: header.width, height: header.height, channels: header.channels, data };
}

/**
 * Every row uses the fixed Sub filter. Measured 2026-12-12 on real 2048x2048 Flow images:
 * the per-row minimum-sum-of-absolute-differences heuristic over all five filters took
 * ~2.0 s per encode against ~1.25 s for Sub, with file sizes within 2.5% either way.
 */
function filterSub(data: Uint8Array, raw: Buffer, height: number, stride: number, bpp: number): void {
  const rowBytes = stride + FILTER_BYTE;
  for (let y = 0; y < height; y++) {
    const dst = y * rowBytes;
    const row = y * stride;
    raw[dst] = PngFilterType.Sub;
    raw.set(data.subarray(row, row + bpp), dst + FILTER_BYTE);
    for (let i = bpp; i < stride; i++) {
      raw[dst + FILTER_BYTE + i] = ((data[row + i] ?? 0) - (data[row + i - bpp] ?? 0)) & BYTE_MASK;
    }
  }
}

function makeChunk(type: ChunkType, data: Uint8Array): Buffer {
  const out = Buffer.alloc(CHUNK_HEAD_BYTES + data.length + CHUNK_CRC_BYTES);
  out.writeUInt32BE(data.length, 0);
  const typeBytes = out.subarray(CHUNK_LENGTH_BYTES, CHUNK_HEAD_BYTES);
  typeBytes.write(type, "latin1");
  out.set(data, CHUNK_HEAD_BYTES);
  out.writeUInt32BE(chunkCrc(typeBytes, data), CHUNK_HEAD_BYTES + data.length);
  return out;
}

function validateImage(image: DecodedPng): PngColorType {
  const { width, height, channels, data } = image;
  const colorType = COLOR_TYPE_BY_CHANNELS.get(channels);
  if (colorType === undefined) throw new PngError(PngErrorCode.InvalidImage, `channels ${channels}`);
  const validSide = (side: number): boolean => Number.isInteger(side) && side > 0 && side <= MAX_DIMENSION;
  if (!validSide(width) || !validSide(height)) throw new PngError(PngErrorCode.InvalidImage, `size ${width}x${height}`);
  if (data.length !== width * height * channels) {
    throw new PngError(PngErrorCode.InvalidImage, `data has ${data.length} bytes for ${width}x${height}x${channels}`);
  }
  return colorType;
}

/** Writes IHDR, one IDAT and IEND only; no ancillary chunk is carried over (ADR 0016). */
export function encodePng(image: DecodedPng): Uint8Array {
  const colorType = validateImage(image);
  const { width, height, channels, data } = image;
  const raw = Buffer.allocUnsafe(filteredLength(width, height, channels));
  filterSub(data, raw, height, width * channels, channels);

  const header = Buffer.alloc(IHDR_LENGTH);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(SUPPORTED_BIT_DEPTH, 8);
  header.writeUInt8(colorType, 9);
  header.writeUInt8(COMPRESSION_DEFLATE, 10);
  header.writeUInt8(FILTER_METHOD_ADAPTIVE, 11);
  header.writeUInt8(INTERLACE_NONE, 12);

  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    makeChunk(ChunkType.Header, header),
    makeChunk(ChunkType.Data, deflateSync(raw, { level: PNG_DEFLATE_LEVEL })),
    makeChunk(ChunkType.End, new Uint8Array(0)),
  ]);
}
