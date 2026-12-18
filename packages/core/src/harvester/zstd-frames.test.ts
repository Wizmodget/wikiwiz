/**
 * Unit tests for the multi-frame Zstandard scanner/decoder (`WOS-18`).
 *
 * Fixtures are built with the *real* `zlib.zstdCompressSync`, so every test exercises genuine
 * Zstandard frame headers, block sequences, and (for larger payloads) multi-block frames instead
 * of hand-rolled byte literals. Concatenated multi-frame buffers are exactly what DSH appends to
 * `session.v4.jsonl.zstd`, which is the trap guarded by
 * `landmine-dsh-session-jsonl-concatenated-zstd-frames`: a single-shot `zstdDecompressSync` sees
 * only frame 0 and silently drops every later frame.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as zlib from "node:zlib";

import type { ZstdFrameRange } from "../contracts/index.js";
import { ZSTD_MAGIC, decompressZstdFrames, scanZstdFrames } from "./zstd-frames.js";

interface ConcatenatedFrames {
  readonly buffer: Buffer;
  readonly frames: readonly ZstdFrameRange[];
}

/** Compresses each plaintext chunk into an independent frame and concatenates them. */
function concatenateFrames(plaintexts: readonly string[]): ConcatenatedFrames {
  const parts: Buffer[] = [];
  const frames: ZstdFrameRange[] = [];
  let offset = 0;
  for (const plaintext of plaintexts) {
    const compressed = zlib.zstdCompressSync(Buffer.from(plaintext, "utf8"));
    frames.push({ start: offset, end: offset + compressed.length });
    parts.push(compressed);
    offset += compressed.length;
  }
  return { buffer: Buffer.concat(parts), frames };
}

/** ZSTD magic + a single-segment frame descriptor, with the rest of the frame torn away. */
const TORN_FRAME_HEADER = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x20]);

describe("scanZstdFrames", () => {
  it("returns no frames (and no tornStart) for an empty buffer", () => {
    assert.deepEqual(scanZstdFrames(Buffer.alloc(0)), { frames: [] });
  });

  it("scans a single frame with exact [0, length) bounds", () => {
    const { buffer } = concatenateFrames(['{"type":"session","version":4}']);
    const scan = scanZstdFrames(buffer);
    assert.deepEqual(scan, { frames: [{ start: 0, end: buffer.length }] });
  });

  it("scans N >= 3 concatenated frames of differing sizes at contiguous offsets", () => {
    const { buffer, frames } = concatenateFrames([
      "header-frame",
      "x".repeat(4_000),
      "y".repeat(200_000),
    ]);

    const scan = scanZstdFrames(buffer);

    assert.equal(scan.frames.length, 3);
    assert.equal(scan.tornStart, undefined);
    for (const [index, frame] of scan.frames.entries()) {
      assert.deepEqual(frame, frames[index]);
    }
    // Contiguous and covering the whole buffer.
    assert.equal(scan.frames[0]?.start, 0);
    assert.equal(scan.frames[1]?.start, scan.frames[0]?.end);
    assert.equal(scan.frames[2]?.start, scan.frames[1]?.end);
    assert.equal(scan.frames[2]?.end, buffer.length);
    // Differing sizes: the parser walked distinct header/block layouts.
    assert.notEqual(scan.frames[0]?.end - scan.frames[0]?.start, scan.frames[2]?.end - scan.frames[2]?.start);
  });

  it("stops at a torn trailing frame after two complete frames with a byte-accurate tornStart", () => {
    const { buffer, frames } = concatenateFrames(["first-frame", "z".repeat(9_000), "third-frame"]);
    const torn = buffer.subarray(0, frames[2].start + 7);

    const scan = scanZstdFrames(torn);

    assert.equal(scan.frames.length, 2);
    assert.deepEqual(scan.frames, frames.slice(0, 2));
    assert.equal(scan.tornStart, frames[2].start);
  });

  it("stops when the torn frame is cut mid-header (magic only)", () => {
    const { buffer, frames } = concatenateFrames(["alpha", "beta", "gamma"]);
    const torn = buffer.subarray(0, frames[2].start + 4);

    const scan = scanZstdFrames(torn);

    assert.equal(scan.frames.length, 2);
    assert.equal(scan.tornStart, frames[2].start);
  });

  it("stops when the torn frame is cut inside a block payload", () => {
    const { buffer, frames } = concatenateFrames(["alpha", "beta", "c".repeat(150_000)]);
    const thirdFrame = frames[2];
    const cutPoint = thirdFrame.start + Math.floor((thirdFrame.end - thirdFrame.start) / 2);
    const torn = buffer.subarray(0, cutPoint);

    const scan = scanZstdFrames(torn);

    assert.equal(scan.frames.length, 2);
    assert.equal(scan.tornStart, thirdFrame.start);
  });

  it("stops at leading non-magic garbage without claiming any frames", () => {
    const { buffer } = concatenateFrames(["valid-frame"]);
    const withGarbage = Buffer.concat([Buffer.from([0xde, 0xad, 0xbe, 0xef]), buffer]);

    const scan = scanZstdFrames(withGarbage);

    assert.deepEqual(scan.frames, []);
    assert.equal(scan.tornStart, 0);
  });

  it("reports trailing non-frame bytes after complete frames as torn", () => {
    const { buffer } = concatenateFrames(["one-frame"]);
    const withTail = Buffer.concat([buffer, Buffer.from([0x00, 0x01])]);

    const scan = scanZstdFrames(withTail);

    assert.equal(scan.frames.length, 1);
    assert.equal(scan.tornStart, buffer.length);
  });

  it("names the documented magic constant", () => {
    assert.equal(ZSTD_MAGIC, 0xfd2fb528);
  });
});

describe("decompressZstdFrames", () => {
  it("decodes events appended in frames after the header frame (frame>0 regression)", () => {
    const chunks = [
      '{"type":"session","version":4,"id":"session-test"}\n',
      '{"type":"turn/start","seq":1,"time":1,"data":{"turn":1}}\n',
      '{"type":"tool/call","seq":2,"time":2,"data":{"callId":"c1","name":"bash"}}\n' +
        '{"type":"turn/end","seq":3,"time":3,"data":{"turn":1,"reason":{"kind":"completed"}}}\n',
    ];
    const { buffer } = concatenateFrames(chunks);

    const text = decompressZstdFrames(buffer);

    assert.equal(text, chunks.join(""));
    // Everything that lives beyond frame 0 is present (the single-shot landmine drops these).
    assert.match(text, /"type":"turn\/start"/);
    assert.match(text, /"type":"tool\/call"/);
    assert.match(text, /"type":"turn\/end"/);
  });

  it("equals the concatenation of each frame decompressed independently", () => {
    const chunks = ["frame-zero", "frame-one", "x".repeat(70_000), "tail-frame"];
    const { buffer, frames } = concatenateFrames(chunks);

    const expected = frames
      .map((frame) => zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end)).toString("utf8"))
      .join("");

    assert.equal(decompressZstdFrames(buffer), expected);
    assert.equal(decompressZstdFrames(buffer), chunks.join(""));
  });

  it("returns an empty string for an empty buffer", () => {
    assert.equal(decompressZstdFrames(Buffer.alloc(0)), "");
  });

  it("ignores a torn trailing frame instead of failing the harvest", () => {
    const chunks = ["complete-one", "complete-two"];
    const { buffer } = concatenateFrames(chunks);
    const torn = Buffer.concat([buffer, TORN_FRAME_HEADER]);

    assert.equal(decompressZstdFrames(torn), chunks.join(""));
  });

  it("throws a loud error naming the frame index and byte range for a corrupt complete frame", () => {
    const garbage = Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04]);

    assert.throws(
      () => decompressZstdFrames(garbage, { frames: [{ start: 0, end: garbage.length }] }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /frame 0/u);
        assert.match(error.message, /\[0, 5\)/u);
        return true;
      },
    );
  });

  it("names the failing later frame when only one frame in a concatenation is corrupt", () => {
    const { buffer, frames } = concatenateFrames(["healthy"]);
    const badBytes = Buffer.from([0xff, 0xff, 0xff, 0xff]);
    const corrupt = Buffer.concat([buffer, badBytes]);

    assert.throws(
      () =>
        decompressZstdFrames(corrupt, {
          frames: [...frames, { start: buffer.length, end: corrupt.length }],
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /frame 1/u);
        assert.match(error.message, new RegExp(`\\[${buffer.length}, ${corrupt.length}\\)`, "u"));
        return true;
      },
    );
  });
});
