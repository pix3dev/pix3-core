/** The shape of the recordings of a timeline: read once per file, drawn at any zoom. */

/** Columns a second of sound is measured in. */
const PEAKS_PER_SECOND = 60;

export interface Waveform {
  readonly seconds: number;
  /** The loudest sample of every 1/60 s, 0..1. */
  readonly peaks: Float32Array;
}

export function measureWaveform(
  buffer: Pick<AudioBuffer, 'duration' | 'getChannelData'>
): Waveform {
  const samples = buffer.getChannelData(0);
  const count = Math.max(1, Math.ceil(buffer.duration * PEAKS_PER_SECOND));
  const peaks = new Float32Array(count);
  for (let i = 0; i < samples.length; i += 1) {
    const column = Math.min(count - 1, Math.floor((i / samples.length) * count));
    peaks[column] = Math.max(peaks[column], Math.abs(samples[i]));
  }
  return { seconds: buffer.duration, peaks };
}

/** An SVG path of vertical strokes `width` px wide in all and up to `height` tall. */
export function waveformPath({ peaks }: Waveform, width: number, height: number): string {
  const columns = Math.max(1, Math.min(peaks.length, Math.floor(width / 2)));
  let path = '';
  for (let i = 0; i < columns; i += 1) {
    const from = Math.floor((i / columns) * peaks.length);
    const to = Math.max(from + 1, Math.floor(((i + 1) / columns) * peaks.length));
    const half = Math.max(0.5, (Math.max(...peaks.subarray(from, to)) * height) / 2);
    const x = ((i + 0.5) / columns) * width;
    path += `M${x.toFixed(1)} ${(height / 2 - half).toFixed(1)}V${(height / 2 + half).toFixed(1)}`;
  }
  return path;
}

/** Waveforms by file; one that is not read yet is null, and `onRead` tells when it is. */
export class Waveforms {
  private read = new Map<string, Waveform | null>();

  constructor(
    private readonly load: (path: string) => Promise<AudioBuffer>,
    private readonly onRead: () => void
  ) {}

  get(path: string): Waveform | null {
    const known = this.read.get(path);
    if (known !== undefined) return known;
    this.read.set(path, null);
    const { read } = this;
    this.load(path).then(
      buffer => {
        // Forgotten since: the file has changed.
        if (read !== this.read) return;
        this.read.set(path, measureWaveform(buffer));
        this.onRead();
      },
      // No such file: the line has a bar and no wave; `pix3 check` names the file.
      () => undefined
    );
    return null;
  }

  clear(): void {
    this.read = new Map();
  }
}
