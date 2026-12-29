import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { SAMPLE_RATE } from './finish.ts';

/** Reading a sound somebody else made: mono samples at {@link SAMPLE_RATE}. */

/** Sample readers by WAV format tag and bits (1 = PCM, 3 = float). */
const READERS: Record<string, (bytes: Buffer, at: number) => number> = {
  '1/8': (bytes, at) => (bytes[at] - 128) / 0x80,
  '1/16': (bytes, at) => bytes.readInt16LE(at) / 0x8000,
  '1/24': (bytes, at) => bytes.readIntLE(at, 3) / 0x800000,
  '1/32': (bytes, at) => bytes.readInt32LE(at) / 0x80000000,
  '3/32': (bytes, at) => bytes.readFloatLE(at),
};
const EXTENSIBLE = 0xfffe;

export const decodeWav = (bytes: Buffer): { samples: Float32Array; rate: number } => {
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE')
    throw new Error('not a WAV file');
  let format: { tag: number; channels: number; rate: number; bits: number } | null = null;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ' && body + 16 <= bytes.length) {
      const tag = bytes.readUInt16LE(body);
      format = {
        tag: tag === EXTENSIBLE && size >= 26 ? bytes.readUInt16LE(body + 24) : tag,
        channels: bytes.readUInt16LE(body + 2),
        rate: bytes.readUInt32LE(body + 4),
        bits: bytes.readUInt16LE(body + 14),
      };
    } else if (id === 'data' && format) {
      const { tag, channels, rate, bits } = format;
      const read = READERS[`${tag}/${bits}`];
      if (!read || channels < 1 || rate < 1)
        throw new Error(`WAV format ${tag}, ${bits} bit is not supported (PCM or 32-bit float is)`);
      const width = bits / 8;
      // A streamed WAV says 0 or 0xFFFFFFFF for a size it did not know.
      const end = size === 0 ? bytes.length : Math.min(bytes.length, body + size);
      const samples = new Float32Array(Math.floor((end - body) / (width * channels)));
      for (let i = 0; i < samples.length; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += read(bytes, body + (i * channels + c) * width);
        samples[i] = sum / channels;
      }
      return { samples, rate };
    }
    at = body + size + (size % 2);
  }
  throw new Error('a WAV file without sound data');
};

/** How long a WAV file is, by its header alone; null when that does not say. */
export const wavSeconds = (path: string): number | null => {
  const bytes = readFileSync(path);
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE')
    return null;
  let bytesPerSecond = 0;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ' && body + 12 <= bytes.length) bytesPerSecond = bytes.readUInt32LE(body + 8);
    if (id === 'data') {
      const end = size === 0 ? bytes.length : Math.min(bytes.length, body + size);
      return bytesPerSecond > 0 ? (end - body) / bytesPerSecond : null;
    }
    at = body + size + (size % 2);
  }
  return null;
};

/** Half the width of the resampling kernel, in zero crossings. */
const LOBES = 16;

/** Windowed-sinc resampling; going down it also filters what the new rate cannot hold. */
export const resample = (samples: Float32Array, from: number, to: number): Float32Array => {
  if (from === to) return samples;
  const cutoff = Math.min(1, to / from);
  const reach = LOBES / cutoff;
  const out = new Float32Array(Math.round((samples.length * to) / from));
  for (let i = 0; i < out.length; i++) {
    const center = (i * from) / to;
    let sum = 0;
    const last = Math.min(samples.length - 1, Math.floor(center + reach));
    for (let k = Math.max(0, Math.ceil(center - reach)); k <= last; k++) {
      const x = (k - center) * cutoff;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      sum += samples[k] * sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / LOBES));
    }
    out[i] = sum * cutoff;
  }
  return out;
};

/** A WAV by this code; anything else through `ffmpeg`, when the machine has one. */
export const readSoundFile = (path: string): Float32Array => {
  let bytes = readFileSync(path);
  if (bytes.toString('latin1', 0, 4) !== 'RIFF') {
    const run = spawnSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 'wav', '-'], {
      maxBuffer: 1 << 28,
    });
    if (run.error)
      throw new Error(`${path} is not a WAV, and there is no ffmpeg here to convert it`);
    if (run.status !== 0)
      throw new Error(`ffmpeg cannot read ${path}: ${String(run.stderr).trim()}`);
    bytes = run.stdout;
  }
  const { samples, rate } = decodeWav(bytes);
  return resample(samples, rate, SAMPLE_RATE);
};
