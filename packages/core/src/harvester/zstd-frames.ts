/**
 * Multi-frame Zstandard container scanning for DSH session logs (`WOS-18`).
 *
 * DeepSeek Harness persists `$DSH_HOME/sessions/<projectKey>/<sessionId>/session.v4.jsonl.zstd`
 * by appending an independently compressed Zstandard frame on every durable flush. A finished
 * artifact is therefore a *concatenation* of frames, not a single stream
 * (`landmine-dsh-session-jsonl-concatenated-zstd-frames`).
 *
 * Calling `zlib.zstdDecompressSync(buffer)` on the whole artifact (or piping it through one
 * `zlib.createZstdDecompress()` stream) silently stops at the end of frame 0: only the one-line
 * `{"type":"session",...}` header row survives and every later turn, tool call, error, and
 * escalation is dropped without an error. This module parses frame boundaries structurally first
 * (`ZSTD_MAGIC` little-endian `u32` at every frame start), then decodes each complete
 * `[start, end)` range on its own and joins the UTF-8 chunks in order.
 *
 * Torn trailing frames (a crash/flush tore the tail of an active session) are tolerated: scanning
 * stops at the last complete frame and reports `tornStart`, so a single incomplete append cannot
 * fail an entire harvest batch. Only *complete* frames that then fail to decompress are loud
 * errors, because that is genuine artifact corruption rather than an in-flight flush.
 *
 * Only Node.js built-ins are used (`node:zlib`), keeping the harvester zero-dependency.
 */

import * as zlib from "node:zlib";

import type { ZstdFrameRange, ZstdFrameScanResult } from "../contracts/index.js";

/**
 * Zstandard frame magic number, read as a little-endian `u32` at every frame start.
 *
 * Frames 1..N exist because DSH appends one independent frame per durable flush: the byte after
 * a frame's optional content checksum is the next frame's magic, never end-of-stream.
 */
export const ZSTD_MAGIC = 0xfd2fb528;

/** Bytes of the little-endian magic prefix that begins every frame. */
const MAGIC_BYTES = 4;
/** Bytes of the frame descriptor byte that follows the magic. */
const FRAME_DESCRIPTOR_BYTES = 1;
/** Bytes of a block header (`lastBlock` bit 0, `blockType` bits 1-2, `blockSize` bits 3-23). */
const BLOCK_HEADER_BYTES = 3;
/** Bytes of the optional xxHash64 content checksum that trails a frame. */
const CONTENT_CHECKSUM_BYTES = 4;
/** Bytes of the optional window descriptor present when `singleSegment` is clear. */
const WINDOW_DESCRIPTOR_BYTES = 1;

/** Reserved block type (`3`) that no valid Zstandard encoder emits. */
const RESERVED_BLOCK_TYPE = 3;

/** Raw (`0`) / compressed (`2`) blocks carry exactly `blockSize` payload bytes. */
const RAW_BLOCK_TYPE = 0;
const RLE_BLOCK_TYPE = 1;
const COMPRESSED_BLOCK_TYPE = 2;

const FCS_BYTES_BY_FLAG = [0, 2, 4, 8] as const;
const DICT_ID_BYTES_BY_FLAG = [0, 1, 2, 4] as const;

/**
 * Scans every complete Zstandard frame in a concatenated `session.v4.jsonl.zstd` buffer.
 *
 * Frame layout parsed here (`RFC 8878`): magic `u32` LE, frame descriptor, optional window
 * descriptor (when not single-segment), optional dictionary id (`0/1/2/4` bytes), content-size
 * field (`0` bytes, or `1` byte only when single-segment, else `2/4/8` bytes by FCS flag), then
 * 3-byte little-endian block headers (`lastBlock` bit 0, `blockType` bits 1-2, `blockSize`
 * bits 3-23) until `lastBlock` is set. `RLE` blocks (type `1`) carry exactly one payload byte;
 * `raw`/`compressed` blocks carry `blockSize` bytes. A 4-byte content checksum follows the last
 * block only when the descriptor checksum bit is set.
 *
 * Never throws for torn or corrupt tails: an incomplete header/block payload, a reserved block
 * type, or a non-magic byte where a frame should start terminates the scan. The complete frames
 * seen so far are returned with `tornStart` set to the byte offset where the incomplete/unknown
 * frame began. An empty buffer returns `{ frames: [] }` with no `tornStart`.
 */
export function scanZstdFrames(buffer: Uint8Array): ZstdFrameScanResult {
  const frames: ZstdFrameRange[] = [];
  if (buffer.length === 0) {
    return { frames };
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let offset = 0;

  while (offset < buffer.length) {
    const frameStart = offset;

    // 1. Magic: every frame starts with the little-endian ZSTD magic. A non-magic byte here is
    //    leading garbage or the tail of a torn append; stop rather than guess.
    if (
      buffer.length - offset < MAGIC_BYTES ||
      view.getUint32(offset, true) !== ZSTD_MAGIC
    ) {
      return { frames, tornStart: frameStart };
    }
    offset += MAGIC_BYTES;

    // 2. Frame descriptor byte.
    if (offset + FRAME_DESCRIPTOR_BYTES > buffer.length) {
      return { frames, tornStart: frameStart };
    }
    const descriptor = buffer[offset] as number;
    offset += FRAME_DESCRIPTOR_BYTES;

    const fcsFlag = (descriptor >>> 6) & 0x03;
    const singleSegment = ((descriptor >>> 5) & 0x01) === 1;
    const hasContentChecksum = ((descriptor >>> 2) & 0x01) === 1;
    const dictIdFlag = descriptor & 0x03;

    // Reserved bit 3 must be zero (RFC 8878 §3.1.1.1.1). A set bit means we cannot trust the
    // derived layout, so treat the remainder as a corrupt tail instead of mis-slicing it.
    if (((descriptor >>> 3) & 0x01) === 1) {
      return { frames, tornStart: frameStart };
    }

    // 3. Window descriptor, present only when not single-segment.
    if (!singleSegment) {
      if (offset + WINDOW_DESCRIPTOR_BYTES > buffer.length) {
        return { frames, tornStart: frameStart };
      }
      offset += WINDOW_DESCRIPTOR_BYTES;
    }

    // 4. Optional dictionary id.
    const dictIdBytes = DICT_ID_BYTES_BY_FLAG[dictIdFlag] as number;
    if (offset + dictIdBytes > buffer.length) {
      return { frames, tornStart: frameStart };
    }
    offset += dictIdBytes;

    // 5. Frame content size: `0` bytes unless single-segment (`1`) or a wider FCS flag.
    let fcsBytes = FCS_BYTES_BY_FLAG[fcsFlag] as number;
    if (fcsFlag === 0 && singleSegment) {
      fcsBytes = 1;
    }
    if (offset + fcsBytes > buffer.length) {
      return { frames, tornStart: frameStart };
    }
    offset += fcsBytes;

    // 6. Block sequence: 3-byte LE headers until the last-block bit is set.
    let lastBlockSeen = false;
    while (!lastBlockSeen) {
      if (offset + BLOCK_HEADER_BYTES > buffer.length) {
        return { frames, tornStart: frameStart };
      }
      const blockHeader =
        ((buffer[offset] as number) | ((buffer[offset + 1] as number) << 8) | ((buffer[offset + 2] as number) << 16)) >>>
        0;
      offset += BLOCK_HEADER_BYTES;

      lastBlockSeen = (blockHeader & 0x01) === 1;
      const blockType = (blockHeader >>> 1) & 0x03;
      const blockSize = blockHeader >>> 3;

      if (blockType === RESERVED_BLOCK_TYPE) {
        // Corrupt/unknown frame body: the byte count of the payload is unknowable.
        return { frames, tornStart: frameStart };
      }

      const payloadBytes =
        blockType === RLE_BLOCK_TYPE ? 1 : blockType === RAW_BLOCK_TYPE || blockType === COMPRESSED_BLOCK_TYPE ? blockSize : 0;
      if (offset + payloadBytes > buffer.length) {
        return { frames, tornStart: frameStart };
      }
      offset += payloadBytes;
    }

    // 7. Optional 4-byte content checksum after the last block.
    if (hasContentChecksum) {
      if (offset + CONTENT_CHECKSUM_BYTES > buffer.length) {
        return { frames, tornStart: frameStart };
      }
      offset += CONTENT_CHECKSUM_BYTES;
    }

    frames.push({ start: frameStart, end: offset });
  }

  return { frames };
}

/**
 * Decompresses every complete frame of a concatenated Zstandard artifact and returns the joined
 * UTF-8 text, preserving frame order.
 *
 * Decompression is deliberately **per frame**
 * (`zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end))`). This is the hard-stop
 * rule from `landmine-dsh-session-jsonl-concatenated-zstd-frames`: a single-shot
 * `zstdDecompressSync` over the whole buffer silently returns only frame 0 — the session header —
 * and discards every appended turn/tool/escalation frame without throwing.
 *
 * A complete frame that still fails to decompress is real corruption (not a torn in-flight
 * append) and raises a loud error naming the frame index and byte range; a torn trailing frame is
 * simply ignored because only `scan.frames` ranges are decoded.
 */
export function decompressZstdFrames(
  buffer: Uint8Array,
  scan: ZstdFrameScanResult = scanZstdFrames(buffer),
): string {
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const chunks: string[] = [];

  for (const [frameIndex, frame] of scan.frames.entries()) {
    let plaintext: Uint8Array;
    try {
      plaintext = zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to decompress Zstandard frame ${frameIndex} at bytes [${frame.start}, ${frame.end}) of the concatenated session artifact: ${reason}`,
        { cause: error },
      );
    }
    chunks.push(decoder.decode(plaintext));
  }

  return chunks.join("");
}
