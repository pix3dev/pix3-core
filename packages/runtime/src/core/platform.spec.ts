import { afterEach, describe, expect, it, vi } from 'vitest';

import { createHeadlessGame, type HeadlessGame } from '../testing';
import {
  AD_CLOSE_TIMEOUT_MS,
  platform,
  setPlatformAdapter,
  setPlatformFallbackAdapter,
  type AdShow,
  type PlatformAdapter,
} from './platform';
import { platformHost, type PlatformHost } from './platform-host';
import { playable, setPlayableAdapter } from './PlayableSdk';

const SCENE = "version: '1.0.0'\nroot:\n  - id: r\n    type: Group2D\n";

/** An adapter that hands every show to the test, which plays the SDK's signals by hand. */
const captureShows = (): { shows: AdShow[]; adapter: PlatformAdapter } => {
  const shows: AdShow[] = [];
  return {
    shows,
    adapter: {
      showRewarded: show => void shows.push(show),
      showInterstitial: show => void shows.push(show),
    },
  };
};

let game: HeadlessGame | null = null;
const startGame = async (ads?: Parameters<typeof createHeadlessGame>[0]['ads']) => {
  game = await createHeadlessGame({
    files: { 'scenes/main.pix3scene': SCENE, 'scenes/other.pix3scene': SCENE },
    ...(ads !== undefined ? { ads } : {}),
  });
  await game.start('scenes/main.pix3scene');
  return game;
};

afterEach(async () => {
  setPlatformAdapter(null);
  setPlatformFallbackAdapter(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  await game?.disposeAsync();
  game = null;
});

describe('platform ads — the show contract', () => {
  it('is unavailable with no adapter (a build without a portal)', async () => {
    const result = await platform.showRewarded('revive', { onReward: () => {} });
    expect(result.outcome).toBe('unavailable');
    expect(result.id).toMatch(/^ad-\d+$/);
    expect(platform.showing).toBe(false);
  });

  it('rewards once and resolves closed, early reward included', async () => {
    const { shows, adapter } = captureShows();
    setPlatformAdapter(adapter);
    const onReward = vi.fn();
    const pending = platform.showRewarded('revive', { onReward });
    const [show] = shows;
    expect(show).toMatchObject({ kind: 'rewarded', placement: 'revive' });
    show.started();
    show.rewarded();
    show.rewarded();
    expect(onReward).toHaveBeenCalledTimes(1);
    show.closed();
    show.closed();
    show.failed('late');
    expect(await pending).toEqual({ id: show.id, outcome: 'closed' });
    expect(onReward).toHaveBeenCalledTimes(1);
  });

  it('a close before the reward is skipped; the late reward is dropped with a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { shows, adapter } = captureShows();
    setPlatformAdapter(adapter);
    const onReward = vi.fn();
    const pending = platform.showRewarded('chest', { onReward });
    shows[0].closed();
    shows[0].rewarded();
    expect((await pending).outcome).toBe('skipped');
    expect(onReward).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('came after it ended'));
  });

  it('an SDK failure is unavailable, thrown, rejected or signalled', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setPlatformAdapter({
      showRewarded: () => {
        throw new Error('no fill');
      },
      showInterstitial: () => Promise.reject(new Error('sdk down')),
    });
    expect((await platform.showRewarded('a')).outcome).toBe('unavailable');
    expect((await platform.showInterstitial('b')).outcome).toBe('unavailable');

    const { shows, adapter } = captureShows();
    setPlatformAdapter(adapter);
    const pending = platform.showRewarded('c');
    shows[0].failed();
    expect((await pending).outcome).toBe('unavailable');
  });

  it('a show that never closes is unavailable after the timeout; started restarts it', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { shows, adapter } = captureShows();
    setPlatformAdapter(adapter);
    let outcome: string | null = null;
    void platform.showInterstitial('level-end').then(result => (outcome = result.outcome));
    await vi.advanceTimersByTimeAsync(AD_CLOSE_TIMEOUT_MS - 1000);
    shows[0].started();
    await vi.advanceTimersByTimeAsync(AD_CLOSE_TIMEOUT_MS - 1000);
    expect(outcome).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(outcome).toBe('unavailable');
    shows[0].closed();
    expect(outcome).toBe('unavailable');
  });

  it('a second call during a show is unavailable and leaves the first alone', async () => {
    const { shows, adapter } = captureShows();
    setPlatformAdapter(adapter);
    const first = platform.showRewarded('a');
    expect(platform.showing).toBe(true);
    expect((await platform.showInterstitial('b')).outcome).toBe('unavailable');
    expect(shows).toHaveLength(1);
    shows[0].closed();
    expect((await first).outcome).toBe('skipped');
  });

  it('a throwing onReward does not break the show', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { shows, adapter } = captureShows();
    setPlatformAdapter(adapter);
    const pending = platform.showRewarded('a', {
      onReward: () => {
        throw new Error('game bug');
      },
    });
    shows[0].rewarded();
    shows[0].closed();
    expect((await pending).outcome).toBe('closed');
  });

  it("the game's adapter wins over the dev placeholder", async () => {
    const fallback = captureShows();
    setPlatformFallbackAdapter(fallback.adapter);
    const pending = platform.showInterstitial('x');
    expect(fallback.shows).toHaveLength(1);
    fallback.shows[0].closed();
    expect((await pending).outcome).toBe('closed');

    const own = captureShows();
    setPlatformAdapter(own.adapter);
    const next = platform.showInterstitial('y');
    expect(own.shows).toHaveLength(1);
    expect(fallback.shows).toHaveLength(1);
    own.shows[0].closed();
    await next;
  });

  it('levelStart / levelComplete reach the adapter as they are', () => {
    const levelStart = vi.fn();
    const levelComplete = vi.fn();
    platform.levelStart('1');
    setPlatformAdapter({ levelStart, levelComplete });
    platform.levelStart('1');
    platform.levelComplete('1', { stars: 3 });
    expect(levelStart).toHaveBeenCalledWith('1');
    expect(levelComplete).toHaveBeenCalledWith('1', { stars: 3 });
  });
});

describe('platform ads in a run', () => {
  it('holds the ad pause during a show and lifts it before the promise resolves', async () => {
    const { runner } = await startGame();
    const { shows, adapter } = captureShows();
    setPlatformAdapter(adapter);
    const pending = platform.showRewarded('revive').then(result => {
      expect(runner.getPauseReasons()).toEqual([]);
      return result;
    });
    expect(runner.getPauseReasons()).toEqual(['ad']);
    expect(runner.stepFrames(3)).toBe(0);
    shows[0].closed();
    await pending;
    expect(runner.stepFrames(3)).toBe(3);
  });

  it('a close while the tab is hidden starts nothing: the background reason still holds', async () => {
    const { runner } = await startGame();
    const { shows, adapter } = captureShows();
    setPlatformAdapter(adapter);
    const pending = platform.showInterstitial('level-end');
    runner.setPauseReason('background', true);
    shows[0].closed();
    expect((await pending).outcome).toBe('closed');
    expect(runner.getPauseReasons()).toEqual(['background']);
    expect(runner.stepFrames(1)).toBe(0);
  });

  it('a scene change during a show settles it unavailable and drops its reward', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const g = await startGame();
    const { shows, adapter } = captureShows();
    setPlatformAdapter(adapter);
    const onReward = vi.fn();
    const pending = platform.showRewarded('revive', { onReward });
    await g.scene.changeScene('scenes/other.pix3scene');
    await g.flush();
    expect((await pending).outcome).toBe('unavailable');
    expect(g.runner.getPauseReasons()).toEqual([]);
    shows[0].rewarded();
    expect(onReward).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('came after it ended'));
  });

  it('RunOverrides.ads decides each show in order, whatever adapter the game has', async () => {
    await startGame(['reward', 'skip', 'unavailable']);
    const { shows, adapter } = captureShows();
    setPlatformAdapter(adapter);
    const onReward = vi.fn();
    expect((await platform.showRewarded('a', { onReward })).outcome).toBe('closed');
    expect(onReward).toHaveBeenCalledTimes(1);
    expect((await platform.showRewarded('b', { onReward })).outcome).toBe('skipped');
    expect((await platform.showInterstitial('c')).outcome).toBe('unavailable');
    expect((await platform.showInterstitial('d')).outcome).toBe('unavailable');
    expect(onReward).toHaveBeenCalledTimes(1);
    expect(shows).toHaveLength(0);
  });

  it('one RunOverrides.ads value answers every show', async () => {
    await startGame('reward');
    const onReward = vi.fn();
    await platform.showRewarded('a', { onReward });
    await platform.showRewarded('b', { onReward });
    expect(onReward).toHaveBeenCalledTimes(2);
    expect((await platform.showInterstitial('c')).outcome).toBe('closed');
  });
});

describe('platform.openPage', () => {
  /** The page's own ways out, watched: what `window.open` answers is the browser's part. */
  const browser = (open: () => Window | null) => ({
    open: vi.spyOn(window, 'open').mockImplementation(open),
    assign: vi.spyOn(window.location, 'assign').mockImplementation(() => {}),
  });
  /** A running game that a person plays. */
  const played = (over: Partial<PlatformHost> = {}): PlatformHost => ({
    driven: false,
    pressing: false,
    saveNow: () => Promise.resolve(),
    setPauseReason: () => {},
    takeAdRunOutcome: () => null,
    noteAdOutcome: () => {},
    ...over,
  });
  const beside = (page: string) => new URL(page, document.baseURI).href;
  const elsewhere = 'https://studio.example/games';

  afterEach(() => {
    vi.unstubAllGlobals();
    if (platformHost.current) platformHost.deactivate(platformHost.current);
  });

  it('opens a tab that cannot reach back into the game', async () => {
    const tab = { opener: window } as unknown as Window;
    const { open, assign } = browser(() => tab);
    expect(await platform.openPage('rules.html')).toBe('opened');
    expect(open).toHaveBeenCalledWith(beside('rules.html'), '_blank');
    expect(tab.opener).toBeNull();
    expect(await platform.openPage(elsewhere)).toBe('opened');
    expect(assign).not.toHaveBeenCalled();
  });

  it.each([
    ['answers null (a sandboxed frame, a popup blocker)', () => null],
    [
      'throws (Firefox in a sandboxed frame)',
      () => {
        throw new Error('NS_ERROR_DOM_INVALID_ACCESS_ERR');
      },
    ],
  ])('where the browser %s the game gives way to its own page only', async (_, open) => {
    const { assign } = browser(open);
    expect(await platform.openPage(elsewhere)).toBe('blocked');
    expect(assign).not.toHaveBeenCalled();
    expect(await platform.openPage('rules.html#scoring')).toBe('replaced');
    expect(assign).toHaveBeenCalledExactlyOnceWith(beside('rules.html#scoring'));
  });

  it("asks the adapter first; false or a throw leaves it to the engine's own tab", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { open } = browser(() => ({}) as Window);
    const asked: string[] = [];
    setPlatformAdapter({ openPage: url => void asked.push(url) });
    expect(await platform.openPage('rules.html')).toBe('opened');
    expect(asked).toEqual([beside('rules.html')]);
    expect(open).not.toHaveBeenCalled();

    setPlatformAdapter({ openPage: () => false });
    expect(await platform.openPage('rules.html')).toBe('opened');
    expect(open).toHaveBeenCalledTimes(1);
    setPlatformAdapter({
      openPage: () => {
        throw new Error('sdk down');
      },
    });
    expect(await platform.openPage('rules.html')).toBe('opened');
    expect(open).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("waits for the finger to lift: a touch's `pressed` comes before a tab may open", async () => {
    const { open } = browser(() => ({}) as Window);
    const userActivation = { isActive: false };
    vi.stubGlobal('navigator', { userActivation });
    platformHost.activate(played({ pressing: true }));
    const opening = platform.openPage('rules.html');
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(open).not.toHaveBeenCalled();

    window.dispatchEvent(new Event('pointerup'));
    userActivation.isActive = true;
    expect(await opening).toBe('opened');
    expect(open).toHaveBeenCalledTimes(1);

    // A `click`, or a mouse still down: at once.
    platformHost.activate(played({ pressing: true }));
    expect(await platform.openPage('rules.html')).toBe('opened');
  });

  it('opens nothing for a touch the browser took away, and leaves no listener', async () => {
    const { open, assign } = browser(() => null);
    vi.stubGlobal('navigator', { userActivation: { isActive: false } });
    platformHost.activate(played({ pressing: true }));
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    const opening = platform.openPage('rules.html');
    window.dispatchEvent(new Event('pointercancel'));
    expect(await opening).toBe('blocked');
    expect(open).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    expect(added.mock.calls).toHaveLength(2);
    expect(removed.mock.calls).toEqual(added.mock.calls);
  });

  it('gives way once the save is written, or a second later', async () => {
    const { assign } = browser(() => null);
    let written = () => {};
    platformHost.activate(played({ saveNow: () => new Promise(resolve => (written = resolve)) }));
    const leaving = platform.openPage('rules.html');
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(assign).not.toHaveBeenCalled();
    written();
    expect(await leaving).toBe('replaced');

    vi.useFakeTimers();
    const stuck = platform.openPage('rules.html');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await stuck).toBe('replaced');
    expect(assign).toHaveBeenCalledTimes(2);
  });

  it('opens nothing that is not a page', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { open, assign } = browser(() => null);
    for (const address of ['javascript:alert(1)', 'mailto:a@b.example', 'https://', '', ' ']) {
      expect(await platform.openPage(address)).toBe('blocked');
    }
    expect(error).toHaveBeenCalledTimes(5);
    expect(open).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('keeps a run that a tool drives in the game', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { open, assign } = browser(() => null);
    const asked = vi.fn();
    setPlatformAdapter({ openPage: asked });
    await startGame(); // stepped time: a test, not a person
    expect(await platform.openPage('rules.html')).toBe('opened');
    expect(info).toHaveBeenCalledWith(expect.stringContaining('rules.html'));
    expect([open, assign, asked].some(way => way.mock.calls.length > 0)).toBe(false);
  });
});

describe('playable.openStore in a plain browser build', () => {
  it('opens the store in a tab, and says when the browser opened none', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const open = vi.spyOn(window, 'open').mockReturnValueOnce({} as Window);
    open.mockReturnValue(null);
    playable.openStore('https://store.example/app');
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(warn).not.toHaveBeenCalled();
    playable.openStore('https://store.example/app');
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(String(warn.mock.calls[0][0])).toContain('https://store.example/app');
  });

  it('opens none, and warns of nothing, in a run that a tool drives', async () => {
    await startGame();
    const said = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const network = { openStore: vi.fn() };
    for (const adapter of [null, network]) {
      setPlayableAdapter(adapter);
      playable.openStore('https://store.example/app');
    }
    setPlayableAdapter(null);
    expect(said).toHaveBeenCalledTimes(2);
    expect(said).toHaveBeenCalledWith(expect.stringContaining('https://store.example/app'));
    for (const way of [open, warn, network.openStore]) expect(way).not.toHaveBeenCalled();
  });
});
