import type { SceneRunner } from '@pix3/runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Pix3DebugContext } from '../context';
import { RecordMode } from './record-mode';

const setup = (over: { status?: string; time?: string } = {}) => {
  const unlock = vi.fn();
  const context = {
    runner: {
      paused: false,
      getTimeMode: () => ({ mode: over.time ?? 'realtime' }),
    } as unknown as SceneRunner,
    audio: { unlock },
    renderer: {},
    state: { status: over.status ?? 'running', scene: 'scenes/main.pix3scene' },
  } as unknown as Pix3DebugContext;
  const options = { api: '/__pix3/api/', orientation: 'portrait', muted: false } as const;
  return { record: new RecordMode(context, options), unlock };
};

describe('RecordMode', () => {
  beforeEach(() => vi.stubGlobal('VideoEncoder', class {}));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('records nothing until the developer switches it on, and not after they switch it off', async () => {
    const { record, unlock } = setup();
    expect(await record.start()).toMatchObject({ ok: false, reason: 'record_mode_off' });
    record.setMode(true);
    expect(unlock).toHaveBeenCalled();
    expect(await record.start({ fps: 25 as 30 })).toMatchObject({ reason: 'invalid_params' });
    record.setMode(false);
    expect(await record.start()).toMatchObject({ reason: 'record_mode_off' });
  });

  it('the switch holds for the agent’s own page, and expires', async () => {
    vi.useFakeTimers();
    setup().record.setMode(true);
    const other = setup().record;
    expect(other.mode).toBe(true);
    vi.advanceTimersByTime(13 * 60 * 60 * 1000);
    expect(other.mode).toBe(false);
  });

  it('says why a take cannot start', async () => {
    const reason = async (over: Parameters<typeof setup>[0], params = {}) => {
      const { record } = setup(over);
      record.setMode(true);
      return ((await record.start(params)) as { reason: string }).reason;
    };
    expect(await reason({ status: 'booting' })).toBe('no_game');
    expect(await reason({ time: 'manual' })).toBe('paused');
    for (const params of [
      { screen: 'nokia' },
      { name: '../up' },
      { maxSeconds: 1000 },
      { format: '4x3' },
    ]) {
      expect(await reason({}, params), JSON.stringify(params)).toBe('invalid_params');
    }
    vi.stubGlobal('VideoEncoder', undefined);
    expect(await reason({})).toBe('unsupported');
  });

  it('a stop with nothing running, a cut of nothing', async () => {
    const { record } = setup();
    expect(await record.stop()).toMatchObject({ reason: 'idle' });
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"videos":[]}')));
    expect(await record.export({ take: 'x.mp4' })).toMatchObject({ reason: 'not_found' });
  });
});
