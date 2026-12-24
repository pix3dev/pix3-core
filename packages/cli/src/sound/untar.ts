import { closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const BLOCK = 512;

/**
 * Unpack the files of a tar stream that `target` gives a path for, one block at a time (ONNX
 * Runtime's tarball is 300 MB unpacked, a sixth of it wanted). Regular files with plain names
 * only, which is all npm's tarballs of these packages hold.
 */
export const untarSelected = async (
  tar: AsyncIterable<Uint8Array>,
  target: (name: string) => string | null
): Promise<string[]> => {
  const written: string[] = [];
  let pending = Buffer.alloc(0);
  let left = 0; // bytes of the current file still to come
  let padding = 0;
  let out: number | null = null;
  const closeFile = (): void => {
    if (out !== null) closeSync(out);
    out = null;
  };
  try {
    for await (const chunk of tar) {
      pending = pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([pending, chunk]);
      for (;;) {
        if (left > 0) {
          if (pending.length === 0) break;
          const piece = pending.subarray(0, Math.min(left, pending.length));
          if (out !== null) writeFileSync(out, piece); // continues where the last piece ended
          left -= piece.length;
          pending = pending.subarray(piece.length);
          if (left === 0) closeFile();
          continue;
        }
        if (padding > 0) {
          const skipped = Math.min(padding, pending.length);
          pending = pending.subarray(skipped);
          padding -= skipped;
          if (padding > 0) break;
        }
        if (pending.length < BLOCK) break;
        const header = pending.subarray(0, BLOCK);
        pending = pending.subarray(BLOCK);
        if (header[0] === 0) continue; // the end marker's zero blocks
        const text = (from: number, length: number): string =>
          header.toString('utf8', from, from + length).split('\0', 1)[0];
        const size = parseInt(text(124, 12).trim() || '0', 8);
        const prefix = text(345, 155);
        const name = prefix ? `${prefix}/${text(0, 100)}` : text(0, 100);
        const isFile = header[156] === 0x30 || header[156] === 0;
        left = size;
        padding = (BLOCK - (size % BLOCK)) % BLOCK;
        const path = isFile ? target(name) : null;
        if (path === null) continue;
        mkdirSync(dirname(path), { recursive: true });
        out = openSync(path, 'w');
        written.push(path);
        if (size === 0) closeFile();
      }
    }
  } finally {
    closeFile();
  }
  if (left > 0) throw new Error('truncated tarball');
  return written;
};
