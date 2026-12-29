import { describe, expect, it, vi } from 'vitest';

import { measureWaveform, Waveforms, waveformPath } from './waveform';

const buffer = (seconds: number, samples: number[]) =>
  ({
    duration: seconds,
    getChannelData: () => Float32Array.from(samples),
  }) as unknown as AudioBuffer;

describe('waveform', () => {
  it('measures the loudest sample of every column and draws no more strokes than fit', () => {
    const wave = measureWaveform(buffer(2 / 60, [0.1, -0.5, 0.2, 1]));
    expect([...wave.peaks]).toEqual([0.5, 1]);
    expect(waveformPath(wave, 40, 20)).toBe('M10.0 5.0V15.0M30.0 0.0V20.0');
    expect(waveformPath(wave, 2, 20)).toBe('M1.0 0.0V20.0');
  });

  it('reads a file once and tells when it is there; a missing one stays without a wave', async () => {
    const load = vi.fn((path: string) =>
      path === 'a' ? Promise.resolve(buffer(1, [1])) : Promise.reject(new Error('404'))
    );
    const onRead = vi.fn();
    const waves = new Waveforms(load, onRead);
    expect(waves.get('a')).toBeNull();
    expect(waves.get('b')).toBeNull();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(waves.get('a')?.seconds).toBe(1);
    expect(waves.get('b')).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    expect(onRead).toHaveBeenCalledTimes(1);
  });
});
