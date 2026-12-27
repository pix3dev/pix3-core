import type { AudioCodec, Input, InputVideoTrack, VideoSinkDecoderOptions } from 'mediabunny';

import { AUDIO_BITRATE, PREVIEW, previewBitrate, videoBitrate, type Size } from './presets';

/** MP4 in and out of the page: WebCodecs through `mediabunny`, loaded when a take needs it. */

const load = (): Promise<typeof import('mediabunny')> => import('mediabunny');

/** Frames the encoder may owe before the next one is dropped rather than queued. */
const MAX_QUEUED = 6;

export interface TakeEncoder {
  readonly audioCodec: AudioCodec | null;
  /** Sound is taken from here on, so the first frame must follow at once. */
  start(): Promise<void>;
  /** Encode the canvas as the frame of `slot`; false when the encoder is behind. */
  add(slot: number): boolean;
  /** The first failure of the encoder, or null. */
  readonly error: Error | null;
  finish(): Promise<Blob>;
  cancel(): Promise<void>;
}

export const openEncoder = async (
  canvas: HTMLCanvasElement,
  fps: number,
  audioTrack: MediaStreamAudioTrack | null
): Promise<TakeEncoder> => {
  const mb = await load();
  const { width, height } = canvas;
  const quality = new mb.Quality({ bitrate: videoBitrate(canvas, fps) });
  if (!(await mb.canEncodeVideo('avc', { width, height, quality }))) {
    throw new Error(`this browser has no H.264 encoder for ${width} × ${height}`);
  }
  const target = new mb.BufferTarget();
  const output = new mb.Output({
    format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
    target,
  });
  const video = new mb.CanvasSource(canvas, { codec: 'avc', quality, keyFrameInterval: 2 });
  output.addVideoTrack(video, { frameRate: fps });

  let failure: Error | null = null;
  const failed = (error: unknown): void => {
    failure ??= error instanceof Error ? error : new Error(String(error));
  };
  let audioCodec: AudioCodec | null = null;
  if (audioTrack) {
    const audioQuality = new mb.Quality({ bitrate: AUDIO_BITRATE });
    // AAC plays everywhere; Chromium without Chrome's codecs (Linux, headless) has only Opus.
    audioCodec = await mb.getFirstEncodableAudioCodec(['aac', 'opus'], { quality: audioQuality });
    if (audioCodec) {
      const audio = new mb.MediaStreamAudioTrackSource(audioTrack, {
        codec: audioCodec,
        quality: audioQuality,
      });
      audio.errorPromise.catch(failed);
      output.addAudioTrack(audio);
    }
  }
  let queued = 0;
  return {
    audioCodec,
    start: () => output.start(),
    get error() {
      return failure;
    },
    add: slot => {
      if (queued >= MAX_QUEUED || failure) return false;
      queued += 1;
      video
        .add(slot / fps, 1 / fps)
        .catch(failed)
        .finally(() => (queued -= 1));
      return true;
    },
    finish: async () => {
      await output.finalize();
      if (failure) throw failure;
      return mp4(target.buffer);
    },
    cancel: () => output.cancel(),
  };
};

const mp4 = (buffer: ArrayBuffer | null): Blob => {
  if (!buffer) throw new Error('the encoder wrote nothing');
  return new Blob([buffer], { type: 'video/mp4' });
};

export interface Cut {
  readonly from: number;
  readonly to: number;
}

const openTake = async (
  mb: typeof import('mediabunny'),
  take: Blob
): Promise<{ input: Input; track: InputVideoTrack; seconds: number; size: Size }> => {
  const input = new mb.Input({ source: new mb.BlobSource(take), formats: mb.ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error('the take has no video');
  const seconds = await input.computeDuration();
  const width = await track.getDisplayWidth();
  const height = await track.getDisplayHeight();
  return { input, track, seconds, size: { width, height } };
};

/** `[from, to]` of a take, the frames exact: re-encoded, a copy could only start on a key frame. */
export const cutTake = async (
  take: Blob,
  cut: Partial<Cut>,
  target: 'video' | 'preview',
  fps: number
): Promise<{ blob: Blob; size: Size; fps: number; cut: Cut; audio: boolean }> => {
  const mb = await load();
  const { size, seconds } = await openTake(mb, take);
  const preview = target === 'preview';
  const from = Math.max(0, cut.from ?? 0);
  const longest = preview ? from + PREVIEW.maxSeconds : seconds;
  const to = Math.min(cut.to ?? longest, longest, seconds);
  if (!(to - from >= 0.1)) {
    throw new Error(`nothing to cut: ${from}–${to} s of a take of ${seconds.toFixed(1)} s`);
  }
  const width = preview ? Math.min(PREVIEW.width, size.width) : size.width;
  const height = Math.round((size.height * width) / size.width / 2) * 2;

  const cutFps = preview ? Math.min(fps, PREVIEW.fps) : fps;

  let audio = false;
  const convert = async (bitrate: number): Promise<Blob> => {
    // A conversion reads its input once.
    const { input } = await openTake(mb, take);
    const sink = new mb.BufferTarget();
    const conversion = await mb.Conversion.init({
      input,
      output: new mb.Output({
        format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
        target: sink,
      }),
      trim: { start: from, end: to },
      video: {
        codec: 'avc',
        width,
        height,
        fit: 'fill',
        quality: new mb.Quality({ bitrate }),
        forceTranscode: true,
        ...(preview ? { frameRate: cutFps } : {}),
      },
      audio: preview
        ? { discard: true }
        : { quality: new mb.Quality({ bitrate: AUDIO_BITRATE }), forceTranscode: true },
      showWarnings: false,
    });
    if (!conversion.isValid) throw new Error('this browser cannot re-encode the take');
    audio = conversion.utilizedTracks.some(track => track.type === 'audio');
    await conversion.execute();
    return mp4(sink.buffer);
  };
  const wanted = preview ? previewBitrate(to - from) : videoBitrate({ width, height }, cutFps);
  let blob = await convert(wanted);
  if (preview && blob.size > PREVIEW.maxBytes) blob = await convert(Math.round(wanted * 0.6));
  return { blob, size: { width, height }, fps: cutFps, cut: { from, to }, audio };
};

/**
 * A decoder that writes into ordinary memory, where the browser has one: a picture of the hardware's
 * may be drawn before it is written, and a frame of the sheet came out green.
 */
const steadyDecoder = async (
  mb: typeof import('mediabunny'),
  track: InputVideoTrack
): Promise<VideoSinkDecoderOptions> => {
  const config = await track.getDecoderConfig();
  const software = { hardwareAcceleration: 'prefer-software' } as const;
  return config && (await mb.canDecodeVideo('avc', { ...config, ...software })) ? software : {};
};

const SHEET_FRAMES = 8;
const SHEET_HEIGHT = 480;

/** Eight frames of a take side by side, each with its second: how an agent looks at a video. */
export const sheetOf = async (take: Blob, cut: Partial<Cut>): Promise<Blob> => {
  const mb = await load();
  const { track, seconds, size } = await openTake(mb, take);
  const from = Math.max(0, cut.from ?? 0);
  const to = Math.min(cut.to ?? seconds, seconds);
  // Two rows of four; a landscape take is as wide as a portrait one is tall.
  const scale = SHEET_HEIGHT / Math.max(size.width, size.height);
  const width = Math.round(size.width * scale);
  const height = Math.round(size.height * scale);
  const canvas = document.createElement('canvas');
  const columns = SHEET_FRAMES / 2;
  canvas.width = width * columns;
  canvas.height = height * 2;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('no 2D canvas for the sheet');
  g.font = '600 16px sans-serif';
  const decoderOptions = await steadyDecoder(mb, track);
  const sink = new mb.CanvasSink(track, { width, height, fit: 'fill', decoderOptions });
  const times = Array.from(
    { length: SHEET_FRAMES },
    (_, i) => from + ((to - from) * (i + 0.5)) / SHEET_FRAMES
  );
  let i = 0;
  for await (const frame of sink.canvasesAtTimestamps(times)) {
    const x = (i % columns) * width;
    const y = Math.floor(i / columns) * height;
    if (frame) g.drawImage(frame.canvas, x, y);
    const label = `${times[i].toFixed(1)} s`;
    g.lineWidth = 4;
    g.strokeText(label, x + 8, y + 22);
    g.fillStyle = '#fff';
    g.fillText(label, x + 8, y + 22);
    i += 1;
  }
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error('the sheet could not be encoded'))),
      'image/png'
    )
  );
};
