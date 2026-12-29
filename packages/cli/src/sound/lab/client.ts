import {
  defaultCut,
  finishSound,
  measure,
  SAMPLE_RATE,
  SOUND_LEVELS,
  type SoundCut,
  type SoundLevel,
  ORIGINAL_TAKE,
} from '../finish.ts';
import type { VoiceState } from '../../voice/project-voices.ts';
import type { LabJob, LabSound, LabState, LabStateAnswer } from './api.ts';
import { STYLE } from './style.ts';

/**
 * The sound lab's page half: a panel over the running game (`Sounds` in the menu of the "Pix3
 * editor" link). A sound is heard as its file will be — the same `finishSound` the server writes
 * it with — and an accepted one is heard in the game at once. What an agent changes meanwhile
 * shows up by itself.
 */

export interface SoundLabHost {
  /** `/__pix3/api/sound/`. */
  readonly api: string;
  /** Resource paths of what the game started since the last call. */
  readonly played: () => readonly string[];
  /** A finished file or a locale table changed: the game reads it again. Path from the project's root. */
  readonly changed: (file: string) => void;
  readonly onClose: () => void;
}

const POLL_MS = 1000;
const LISTEN_MS = 120;
/** How long a row stays lit after its sound was heard: long enough to find and press it. */
const SOUNDING_MS = 1500;
const SAVE_MS = 500;

const STATES: Record<VoiceState, string> = {
  new: 'no takes yet',
  choose: 'takes to choose from',
  picked: 'picked by the agent, not heard yet',
  accepted: 'in the game',
  rework: 'waits for the agent',
  stale: 'the words changed since it was recorded',
};

const svg = (body: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
// Feather `play`, `square`, `plus`, `download`, `repeat`, `message-square`, `x`.
const PLAY = svg('<polygon points="6 3 20 12 6 21 6 3"/>');
const STOP = svg('<rect x="5" y="5" width="14" height="14" rx="1"/>');
const PLUS = svg('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>');
const FROM_FILE = svg(
  '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>'
);
const REPEAT = svg(
  '<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>'
);
const TALK = svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>');
/** A speaker with three waves; the style dims those above the level. */
const SPEAKER = svg(
  '<polygon points="10 6 6 9.5 2.5 9.5 2.5 14.5 6 14.5 10 18 10 6"/><path d="M13 9.6a3.6 3.6 0 0 1 0 4.8"/><path d="M16 7a7.4 7.4 0 0 1 0 10"/><path d="M19 4.4a11.2 11.2 0 0 1 0 15.2"/>'
);
const LEVEL_HINTS: Record<SoundLevel, string> = {
  quiet: 'quiet, for a sound on every tap',
  normal: 'normal',
  loud: 'loud, for the rare: a win, an explosion',
};
/** The volume slider's ends, dB on top of the level. */
const GAIN = 20;

/** The panel's two lists: the game's sounds and the recordings of its spoken lines. */
type Tab = 'sounds' | 'voices';
const TABS: Record<
  Tab,
  {
    readonly title: string;
    readonly words: string;
    readonly placeholder: string;
    readonly empty: string;
    /** Said to an agent that is not listening. */
    readonly callAgent: string;
  }
> = {
  sounds: {
    title: 'Sounds',
    words: 'Prompt, in English',
    placeholder: '',
    empty:
      'The game has no list of sounds yet.\n\nAsk your agent: "Write the sounds this game needs into design/sounds.json, the way the pix3-scene-format skill describes." They will show up here.',
    callAgent:
      'I left comments on the sounds in the sound lab. Work through them, then keep listening: `npx pix3 sound list --wait` returns when I send a sound back.',
  },
  voices: {
    title: 'Voices',
    words: 'How the line is said',
    placeholder: 'How it is said: tired, in a whisper…',
    empty:
      'Nobody says anything in this game yet.\n\nThe lines of cutscenes and conversations will show up here.',
    callAgent:
      'I left comments on the recorded lines in the sound lab. Work through them, then keep listening: `npx pix3 voice list --wait` returns when I send a line back.',
  },
};
const tabOf = (id: string): Tab => (id.startsWith('voice/') ? 'voices' : 'sounds');
/** The one shown is found again after a reload of the page. */
const SHOWN_KEY = 'pix3:sound-lab:shown';
/** The meter's quiet end, dBFS. */
const FLOOR = -48;
const CLOSE = svg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>');

type Child = Node | string;
const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const iconButton = (icon: string, label: string): HTMLButtonElement => {
  const button = el('button', { type: 'button', className: 'icon', title: label });
  button.innerHTML = icon;
  button.setAttribute('aria-label', label);
  return button;
};

const button = (text: string, run: () => void, title = ''): HTMLButtonElement =>
  el('button', { type: 'button', textContent: text, title, onclick: run });

/** Lowest and highest sample per pixel column. */
const drawWave = (canvas: HTMLCanvasElement, samples: Float32Array, color: string): void => {
  const ratio = window.devicePixelRatio || 1;
  const width = (canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio)));
  const height = (canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio)));
  const context = canvas.getContext('2d');
  if (!context) return;
  let peak = 1e-4;
  for (const value of samples) peak = Math.max(peak, Math.abs(value));
  context.fillStyle = color;
  for (let x = 0; x < width; x++) {
    let low = 0;
    let high = 0;
    const end = Math.floor(((x + 1) / width) * samples.length);
    for (let i = Math.floor((x / width) * samples.length); i < end; i++) {
      low = Math.min(low, samples[i]);
      high = Math.max(high, samples[i]);
    }
    const top = (1 - high / peak) * 0.5 * height;
    context.fillRect(x, top, 1, Math.max(1, ((high - low) / peak) * 0.5 * height));
  }
};

export const mountSoundLab = (host: SoundLabHost): (() => void) => {
  let state: LabState | null = null;
  let tag = '';
  let tab: Tab = 'sounds';
  let selected = '';
  /** The take shown, and its cut as edited here. */
  let take: string | null = null;
  let cut: SoundCut | null = null;
  let cutChanged = false;
  let samples: Float32Array | null = null;
  let closed = false;
  const heardAt = new Map<string, number>();
  /** Of each entry: its file, that file's version and, of a line, the words. */
  const versions = new Map<string, string>();
  /** Takes made while the lab is open and not heard yet. */
  const fresh = new Set<string>();
  const takeSamples = new Map<string, Promise<Float32Array>>();

  // --- the server ---

  const request = async (path: string, init?: RequestInit): Promise<Response> => {
    const response = await fetch(`${host.api}${path}`, {
      ...init,
      headers: init?.method === 'POST' ? { 'X-Pix3': '1' } : {},
    });
    if (response.ok) return response;
    const answer = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(answer?.message ?? `HTTP ${response.status}`);
  };

  const refresh = async (): Promise<void> => {
    const response = await request(`state?tag=${tag}`);
    if (response.status === 204 || closed) return;
    const answer = (await response.json()) as LabStateAnswer;
    tag = answer.tag;
    show(answer.state);
  };

  const say = (text: string, bad = false): void => {
    message.textContent = text;
    message.className = `note ${bad ? 'bad' : 'muted'}`;
    message.hidden = !text;
  };

  /** Do it and show what came of it; false when it failed (said on the panel). */
  const act = async (work: () => Promise<unknown>): Promise<boolean> => {
    try {
      await work();
      say('');
      await refresh();
      return true;
    } catch (error) {
      say(error instanceof Error ? error.message : String(error), true);
      return false;
    }
  };
  const post = (path: string, body: Record<string, unknown>): Promise<Response> =>
    request(path, { method: 'POST', body: JSON.stringify(body) });

  // --- playing ---

  let audio: AudioContext | null = null;
  let source: AudioBufferSourceNode | null = null;
  /** The row whose finished file plays. */
  let playingFile: string | null = null;
  /** The meter is about a finished file, also after its end (a tap is over at once). */
  let fileMeasured = false;
  /** The playhead over the big wave: where in the take, seconds. */
  let head: { readonly from: number; readonly at: number; readonly length: number } | null = null;

  /** At the takes' own rate, so decoding changes no sample. */
  const context = (): AudioContext => (audio ??= new AudioContext({ sampleRate: SAMPLE_RATE }));

  /** Counts the stops: a sound still loading when one comes is not started. */
  let turn = 0;
  let frame = 0;
  const animate = (): void => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(follow);
  };
  const stop = (): void => {
    turn += 1;
    cancelAnimationFrame(frame);
    hear();
    if (source) {
      source.onended = null;
      source.stop();
    }
    source = null;
    head = null;
    playingFile = null;
    playButton.innerHTML = PLAY;
    drawBig();
    renderList();
    if (shownLive > 0) animate();
  };

  const play = (sound: Float32Array, loop: boolean, from: number | null): void => {
    stop();
    if (closed || sound.length === 0) return;
    const out = context();
    void out.resume();
    const buffer = out.createBuffer(1, sound.length, SAMPLE_RATE);
    buffer.getChannelData(0).set(sound);
    source = out.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;
    source.connect(out.destination);
    source.onended = stop;
    source.start();
    startedAt = out.currentTime;
    heardTo = 0;
    if (from !== null) {
      head = { from, at: out.currentTime, length: buffer.duration };
      playButton.innerHTML = STOP;
    }
    animate();
  };

  /** The playhead, and the live bar: it falls slowly, a tap of 30 ms is to be seen too. */
  let shownLive = 0;
  let startedAt = 0;
  let heardTo = 0;
  /** All that sounded since the last frame, however long ago: a slow game skips no tap. */
  const hear = (): void => {
    if (!source?.buffer || !audio) return;
    const sound = source.buffer.getChannelData(0);
    if (!source.loop && heardTo >= sound.length) return;
    const from = heardTo % sound.length;
    const to = Math.round((audio.currentTime - startedAt) * SAMPLE_RATE);
    if (to <= heardTo) return;
    const part = sound.subarray(from, from + to - heardTo);
    heardTo = to;
    shownLive = Math.max(shownLive, meterAt(measure(part, SAMPLE_RATE).peak));
  };
  const follow = (): void => {
    if (closed) return;
    if (head) drawBig();
    shownLive = Math.max(0, shownLive - 1.5);
    hear();
    live.style.width = `${shownLive}%`;
    if (source || shownLive > 0) animate();
  };

  const load = async (path: string): Promise<Float32Array> => {
    const bytes = await (await request(path)).arrayBuffer();
    if (closed) throw new Error('The lab is closed.');
    return (await context().decodeAudioData(bytes)).getChannelData(0);
  };

  const loadTake = (id: string, name: string): Promise<Float32Array> => {
    const path = `take?${new URLSearchParams({ id, take: name })}`;
    let loading = takeSamples.get(path);
    if (!loading) {
      loading = load(path);
      takeSamples.set(path, loading);
      loading.catch(() => takeSamples.delete(path));
    }
    return loading;
  };

  /** How far along the meter, percent. */
  const meterAt = (db: number): number => Math.min(100, Math.max(0, (1 - db / FLOOR) * 100));
  const showLevel = (sound: Float32Array | null, what: string): void => {
    meter.hidden = levelText.hidden = !sound;
    if (!sound) return;
    const { peak, loudness } = measure(sound, SAMPLE_RATE);
    body.style.width = `${meterAt(loudness)}%`;
    tick.style.left = `${meterAt(peak)}%`;
    levelText.textContent = `${what}peak ${peak.toFixed(1)} dB, loudness ${loudness.toFixed(1)} dB`;
  };
  /** The take shown, cut and levelled: what its file would be. */
  const finished = (): Float32Array | null => {
    const sound = current();
    if (!sound || !samples || !cut) return null;
    const { level = 'normal', loop = false } = sound;
    return finishSound(samples, SAMPLE_RATE, cut, { level, loop });
  };

  /** The take as the game will have it. */
  const playTake = (): void => {
    const sound = current();
    if (!sound || !samples || !cut) return;
    if (take !== null && fresh.delete(take)) render();
    const { level = 'normal', loop = false } = sound;
    fileMeasured = false;
    showLevel(finished(), '');
    play(finishSound(samples, SAMPLE_RATE, cut, { level, loop }), loop, cut.from);
  };

  const playFile = (id: string): void => {
    stop();
    const mine = turn;
    load(`file?${new URLSearchParams({ id })}`).then(
      file => {
        if (mine !== turn) return;
        play(file, false, null);
        playingFile = id;
        fileMeasured = true;
        showLevel(file, `${id.split('/').at(-1)} in the game: `);
        renderList();
      },
      (error: unknown) => say(error instanceof Error ? error.message : String(error), true)
    );
  };

  // --- the sound shown ---

  const listed = (): readonly LabSound[] => state?.[tab] ?? [];
  const current = (): LabSound | null => listed().find(sound => sound.id === selected) ?? null;
  const jobsOf = (id: string): LabJob[] => state?.jobs.filter(job => job.id === id) ?? [];

  const select = (id: string): void => {
    if (id === selected) return;
    void flush();
    stop();
    selected = id;
    if (id) tab = tabOf(id);
    try {
      if (id) sessionStorage.setItem(SHOWN_KEY, id);
    } catch {
      // The first of the list is shown after a reload, then.
    }
    take = null;
    const sound = current();
    prompt.value = sound?.prompt ?? '';
    seconds.value = String(sound?.seconds ?? '');
    comment.value = sound?.comment ?? '';
    license.hidden = true;
    showNext = false;
    talk(false);
    say('');
    render();
    const first = sound?.pick && sound.takes.includes(sound.pick.take) ? sound.pick.take : null;
    void openTake(first ?? sound?.takes.at(-1) ?? null, false);
  };

  /** What waits for the listener, the first of the list otherwise. */
  const selectFirst = (): void => {
    const waiting = listed().find(({ state: now }) => ['choose', 'picked', 'stale'].includes(now));
    const first = waiting ?? listed().at(0);
    if (first) return select(first.id);
    void flush();
    stop();
    selected = '';
    take = null;
    render();
  };

  /** The next take made opens by itself: one was asked for and no other is being listened to. */
  let showNext = false;
  const openTake = async (name: string | null, thenPlay: boolean): Promise<void> => {
    stop();
    showNext = false;
    const id = selected;
    take = name;
    samples = null;
    cut = null;
    cutChanged = false;
    fileMeasured = false;
    render();
    if (name === null) return;
    try {
      const loaded = await loadTake(id, name);
      if (id !== selected || name !== take) return;
      const sound = current();
      samples = loaded;
      cut = sound?.pick?.take === name ? sound.pick : defaultCut(loaded, SAMPLE_RATE, sound?.loop);
      if (!cut) say('This take is silent.');
      render();
      if (thenPlay) playTake();
    } catch (error) {
      say(error instanceof Error ? error.message : String(error), true);
    }
  };

  /** What is typed is kept: saved when the typing stops, and before anything that depends on it. */
  let saving: ReturnType<typeof setTimeout> | undefined;
  let edits: Record<string, unknown> = {};
  /** One save after another: what waits for them (a generation) sees the last one. */
  let saved: Promise<boolean> = Promise.resolve(true);
  const flush = (): Promise<boolean> => {
    clearTimeout(saving);
    if (Object.keys(edits).length === 0) return saved;
    const id = selected;
    const changes = edits;
    edits = {};
    saved = saved
      .then(() => act(() => post('update', { id, ...changes })))
      .then(done => {
        // Not saved, still on the screen: it goes with the next save.
        if (!done && id === selected) edits = { ...changes, ...edits };
        return done;
      });
    return saved;
  };
  const edit = (change: Record<string, unknown>): void => {
    Object.assign(edits, change);
    clearTimeout(saving);
    saving = setTimeout(() => void flush(), SAVE_MS);
  };

  const generate = async (acceptLicense = false): Promise<void> => {
    if (!state) return;
    if (tab === 'sounds' && !state.model.licenseAccepted && !acceptLicense) {
      license.hidden = false;
      license.scrollIntoView({ block: 'nearest' });
      return;
    }
    license.hidden = true;
    const id = selected;
    showNext = true;
    if (await flush()) await act(() => post('generate', { id, acceptLicense }));
  };

  const accept = (): void => {
    const [id, name, chosen] = [selected, take, cut];
    if (name === null || !chosen) return;
    void act(() => post('pick', { id, take: name, cut: chosen })).then(done => {
      if (done && id === selected && cut === chosen) cutChanged = false;
      render();
    });
  };

  const remove = (names: readonly string[]): void => {
    const id = selected;
    // Its neighbour first: nothing is reopened later, over what the listener does by then.
    if (take !== null && names.includes(take)) {
      const all = current()?.takes ?? [];
      const stays = (name: string): boolean => !names.includes(name);
      const after = all.slice(all.indexOf(take)).find(stays) ?? all.filter(stays).at(-1);
      void openTake(after ?? null, false);
    }
    void act(() => post('delete', { id, takes: names }));
  };

  const importFile = async (file: File): Promise<void> => {
    const id = selected;
    if (!id) return;
    const query = new URLSearchParams({ id, name: file.name });
    let added = '';
    const done = await act(async () => {
      const response = await request(`import?${query}`, { method: 'POST', body: file });
      added = ((await response.json()) as { take: string }).take;
    });
    if (done && id === selected) await openTake(added, true);
  };

  const trim = (change: Partial<SoundCut>): void => {
    if (!cut) return;
    cut = { ...cut, ...change };
    cutChanged = true;
    fileMeasured = false;
    render();
  };

  // --- the panel ---

  const root = el('div', { className: 'pix3-sound-lab' });
  const shadow = root.attachShadow({ mode: 'open' });
  const summary = el('span');
  const makeTab = (name: Tab): HTMLButtonElement => {
    const one = button(TABS[name].title, () => {
      if (tab === name) return;
      // Before the list changes: what is typed belongs to the one shown.
      void flush();
      tab = name;
      selectFirst();
    });
    one.className = 'tab';
    return one;
  };
  const tabs: Record<Tab, HTMLButtonElement> = {
    sounds: makeTab('sounds'),
    voices: makeTab('voices'),
  };
  const closeButton = iconButton(CLOSE, 'Close the sound lab');
  const list = el('div', { className: 'list' });
  const empty = el('div', { className: 'detail note' });

  const title = el('b');
  const about = el('span');
  const said = el('div', { className: 'said' });
  const takes = el('div', { className: 'takes' });
  const wave = el('canvas', { className: 'wave', title: 'Drag an edge to trim; press to play' });
  const playButton = iconButton(PLAY, 'Play the take as the game will');
  playButton.onclick = () => (head ? stop() : playTake());
  const gain = el('input', {
    type: 'range',
    step: '1',
    min: String(-GAIN),
    max: String(GAIN),
    title: 'Volume, on top of the level; double-click for 0',
  });
  gain.setAttribute('aria-label', 'Volume, dB');
  const gainText = el('span', { className: 'muted db' });
  gain.oninput = () => trim({ gain: Number(gain.value) });
  gain.onchange = playTake;
  gain.ondblclick = () => {
    trim({ gain: 0 });
    playTake();
  };
  const acceptButton = button('Use in the game', accept);
  acceptButton.className = 'main';
  // The loudness as a bar, the peak as a tick, and what sounds right now over them.
  const body = el('i', { className: 'body' });
  const live = el('i', { className: 'live' });
  const tick = el('i', { className: 'tick' });
  const meter = el('div', { className: 'meter' }, body, live, tick);
  const levelText = el('div', { className: 'muted level' });
  const unpick = button(
    'Reopen',
    () => void act(() => post('unpick', { id: selected })),
    'The choice is open again; the game keeps the file until another take is used'
  );

  const prompt = el('textarea', { rows: 3, spellcheck: false });
  prompt.oninput = () => {
    // An empty prompt is not saved: it is on its way to another one. A line needs no manner.
    if (prompt.value.trim() || tab === 'voices') edit({ prompt: prompt.value.trim() });
    render();
  };
  const seconds = el('input', { type: 'number', min: '1', max: '30', step: '1' });
  seconds.oninput = () => {
    const value = Number(seconds.value);
    if (Number.isInteger(value) && value >= 1 && value <= 30) edit({ seconds: value });
  };
  const secondsLabel = el('label', {}, 'Seconds', seconds);
  const levels = Object.keys(SOUND_LEVELS) as SoundLevel[];
  const level = iconButton(SPEAKER, '');
  level.classList.add('volume');
  const showLevelChoice = (name: SoundLevel): void => {
    level.dataset.level = name;
    level.title = `Level: ${LEVEL_HINTS[name]}. Press for the next one`;
    level.setAttribute('aria-label', level.title);
  };
  const loop = iconButton(REPEAT, 'Loop: an engine, an ambience');
  loop.classList.add('toggle');
  /** Heard at once, and in the finished file at once. */
  const reshape = (change: { level?: SoundLevel; loop?: boolean }): void => {
    Object.assign(edits, change);
    void flush().then(done => {
      const sound = current();
      if (!done || !sound || !samples) return;
      if (change.loop !== undefined && !sound.pick)
        cut = defaultCut(samples, SAMPLE_RATE, sound.loop);
      render();
      playTake();
    });
  };
  level.onclick = () => {
    const next = levels[(levels.indexOf(level.dataset.level as SoundLevel) + 1) % levels.length];
    showLevelChoice(next);
    reshape({ level: next });
  };
  loop.onclick = () => {
    const on = loop.getAttribute('aria-pressed') !== 'true';
    loop.setAttribute('aria-pressed', String(on));
    reshape({ loop: on });
  };
  const wavePart = el('div', { className: 'line' }, playButton, gain, gainText, level, loop);
  // The last two of the takes: they stay where they are while takes come and go.
  const generateButton = iconButton(PLUS, 'Generate a take; press again for one more');
  generateButton.classList.add('add');
  generateButton.onclick = () => void generate();
  const fileButton = iconButton(FROM_FILE, 'Add a sound from a file (or drop it on the panel)');
  fileButton.classList.add('add');
  fileButton.onclick = () => picker.click();
  takes.append(generateButton, fileButton);
  const sameWords = el('div', { className: 'note muted' });
  const madeFrom = el('div', { className: 'note muted' });
  const deleteOld = button('', () => remove(oldTakes()));
  const picker = el('input', { type: 'file', accept: 'audio/*', hidden: true });
  picker.onchange = () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (file) void importFile(file);
  };
  const progress = el('div', { className: 'note muted' });
  const sent = el('div', { className: 'sent' });
  const callAgent = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(TABS[tab].callAgent);
      say('Copied: paste it to your agent.');
    } catch {
      say(TABS[tab].callAgent); // no clipboard on a page opened by http from another machine
    }
  };
  const copyCall = button('Copy a message for your agent', () => void callAgent());
  const license = el('div', { className: 'part', hidden: true });

  const comment = el('textarea', {
    rows: 2,
    placeholder: 'What is wrong with it: too long, too metallic…',
  });
  comment.setAttribute('aria-label', 'Comment for the agent');
  const sendBack = button('Send back to the agent', () => {
    void act(() => post('update', { id: selected, comment: comment.value }));
  });
  comment.oninput = () => render();
  comment.onkeydown = event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) sendBack.click();
  };
  const talkButton = iconButton(TALK, 'Tell the agent what is wrong with it');
  talkButton.classList.add('talk');
  const talkBox = el(
    'div',
    { className: 'pop', hidden: true },
    comment,
    el('div', { className: 'line' }, sendBack),
    sent,
    copyCall
  );
  const talk = (open: boolean): void => {
    talkBox.hidden = !open;
    talkButton.setAttribute('aria-expanded', String(open));
    if (open) comment.focus();
  };
  talkButton.onclick = () => talk(talkBox.hidden);
  const actions = el(
    'div',
    { className: 'line actions' },
    talkBox,
    unpick,
    talkButton,
    acceptButton
  );
  actions.onkeydown = event => {
    if (event.key !== 'Escape' || talkBox.hidden) return;
    talk(false);
    talkButton.focus();
  };

  const message = el('div', { className: 'note muted', hidden: true });
  message.setAttribute('role', 'status');
  const detail = el(
    'div',
    { className: 'detail' },
    el('div', { className: 'head' }, title, about),
    said,
    prompt,
    el('div', { className: 'line' }, secondsLabel, deleteOld),
    takes,
    picker,
    progress,
    sameWords,
    license,
    madeFrom,
    wave,
    meter,
    levelText,
    wavePart,
    actions,
    message
  );
  const panel = el(
    'div',
    { className: 'lab' },
    el('header', {}, ...Object.values(tabs), summary, closeButton),
    list,
    empty,
    detail
  );
  panel.addEventListener('pointerdown', event => {
    const inside = event.composedPath();
    if (!inside.includes(talkBox) && !inside.includes(talkButton)) talk(false);
  });
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Sound lab');

  /** Rows by id, updated in place: one replaced between a press and its release loses the click. */
  let rows = new Map<string, HTMLElement>();
  const makeRow = (id: string): HTMLElement => {
    const open = el(
      'button',
      { type: 'button', className: 'open', onclick: () => select(id) },
      el('i'),
      el('span', { className: 'name' }),
      el('span', { className: 'use' })
    );
    const listen = iconButton(PLAY, 'Play it as it is in the game');
    listen.onclick = () => (playingFile === id ? stop() : playFile(id));
    return el('div', {}, open, listen);
  };
  const renderList = (): void => {
    const now = performance.now();
    const sounds = listed();
    const languages = new Set(sounds.map(sound => sound.voice?.locale)).size;
    if ([...rows.keys()].join() !== sounds.map(sound => sound.id).join()) {
      rows = new Map(sounds.map(({ id }) => [id, rows.get(id) ?? makeRow(id)]));
      list.replaceChildren(...rows.values());
    }
    for (const sound of sounds) {
      const row = rows.get(sound.id)!;
      const [open, listen] = row.children as unknown as [HTMLButtonElement, HTMLButtonElement];
      const [dot, name, use] = open.children;
      const busy = jobsOf(sound.id).length > 0;
      const sounding = now - (heardAt.get(sound.target) ?? -Infinity) < SOUNDING_MS;
      row.className = `row ${sound.id === selected ? 'selected' : ''} ${sounding ? 'sounding' : ''}`;
      dot.className = `dot ${busy ? 'busy' : sound.state}`;
      const { voice } = sound;
      name.textContent = voice ? voice.speaker || voice.line : sound.id;
      use.textContent = `${voice && languages > 1 ? `${voice.locale} · ` : ''}${sound.use || '(no text)'}`;
      open.title = `${sound.use} (${busy ? 'generating' : STATES[sound.state]})`;
      listen.disabled = sound.version === null;
      const icon = playingFile === sound.id ? STOP : PLAY;
      if (listen.dataset.icon !== icon) listen.innerHTML = listen.dataset.icon = icon;
    }
  };

  /** The prompt on the screen, saved or not: what is deleted goes by what the listener sees. */
  const wordsNow = (sound: LabSound): string =>
    sound.voice ? sound.voice.text : prompt.value.trim() || sound.prompt;
  /** Of words the prompt no longer has; the one in the game stays. */
  const oldTakes = (): string[] => {
    const sound = current();
    if (!sound?.prompts) return [];
    const { prompts, pick } = sound;
    const now = wordsNow(sound);
    return sound.takes.filter(
      name => name in prompts && prompts[name] !== now && name !== pick?.take
    );
  };

  let shownTakes = '';
  const renderTakes = (sound: LabSound): void => {
    const coming = jobsOf(sound.id).map(({ job, running }) => ({ job, running }));
    const key = JSON.stringify([sound.id, sound.takes, coming]);
    if (key !== shownTakes) {
      shownTakes = key;
      const hasOriginal = sound.takes[0] === ORIGINAL_TAKE;
      while (takes.firstChild !== generateButton) takes.firstChild!.remove();
      generateButton.before(
        ...sound.takes.map((name, i) => {
          const canvas = el('canvas');
          const label = name === ORIGINAL_TAKE ? 'before' : String(hasOriginal ? i : i + 1);
          const title = name === ORIGINAL_TAKE ? 'The sound the game had before' : name;
          const open = el('button', { type: 'button', title }, label, canvas);
          open.onclick = () => void openTake(name, true);
          const drop = iconButton(CLOSE, `Delete take ${label}`);
          drop.classList.add('drop');
          drop.onclick = () => remove([name]);
          const item = el('div', {}, open, drop);
          item.dataset.take = name;
          item.onkeydown = event => {
            if (event.key === 'Delete' || event.key === 'Backspace') drop.click();
          };
          void loadTake(sound.id, name).then(
            loaded => drawWave(canvas, loaded, '#b8b8b8'),
            () => undefined
          );
          return item;
        }),
        ...coming.map(({ job, running }) => {
          const drop = iconButton(CLOSE, running ? 'Stop making it' : 'Take it off the queue');
          drop.classList.add('drop');
          drop.onclick = () => void act(() => post('cancel', { job }));
          const dot = el('i', { className: running ? 'dot busy' : 'dot' });
          return el('div', { className: 'take coming' }, dot, drop);
        })
      );
    }
    for (const item of takes.children as HTMLCollectionOf<HTMLElement>) {
      const name = item.dataset.take;
      if (name === undefined) continue;
      const [open, drop] = item.children as unknown as [HTMLButtonElement, HTMLButtonElement];
      const picked = name === sound.pick?.take;
      open.setAttribute('aria-pressed', String(name === take));
      item.className = `take ${picked ? 'pick' : ''} ${fresh.has(name) ? 'fresh' : ''}`;
      drop.hidden = picked; // the game has it
    }
  };

  const drawBig = (): void => {
    if (!samples || wave.hidden) return;
    drawWave(wave, samples, '#ffcf33');
    const drawing = wave.getContext('2d');
    if (!drawing || !cut) return;
    const { width, height } = wave;
    const x = (time: number): number => (time / (samples!.length / SAMPLE_RATE)) * width;
    const ratio = window.devicePixelRatio || 1;
    drawing.fillStyle = 'rgba(18, 18, 20, 0.75)';
    drawing.fillRect(0, 0, x(cut.from), height);
    drawing.fillRect(x(cut.to), 0, width - x(cut.to), height);
    drawing.fillStyle = '#ffffff';
    for (const edge of [x(cut.from), x(cut.to)])
      drawing.fillRect(
        Math.min(width - 2 * ratio, Math.max(0, edge - ratio)),
        0,
        2 * ratio,
        height
      );
    if (!head) return;
    const played = ((audio?.currentTime ?? 0) - head.at) % head.length;
    drawing.fillStyle = '#6fd3ff';
    drawing.fillRect(x(head.from + played), 0, 2 * ratio, height);
  };

  const render = (): void => {
    renderList();
    const sound = current();
    detail.hidden = !sound;
    empty.hidden = sound !== null;
    if (!state) empty.textContent = 'Loading…';
    else if (!sound)
      empty.textContent =
        (tab === 'voices' ? state.voicesProblem : state.problem) ?? TABS[tab].empty;
    for (const name of Object.keys(tabs) as Tab[])
      tabs[name].setAttribute('aria-pressed', String(name === tab));
    const all = listed();
    const ready = all.filter(one => one.state === 'accepted').length;
    summary.textContent = all.length > 0 ? `${ready} of ${all.length} accepted` : '';
    if (!state || !sound) return;

    const { voice } = sound;
    title.textContent = voice ? voice.speaker || voice.line : sound.id;
    about.textContent = voice
      ? `${voice.locale} · ${voice.line} · ${STATES[sound.state]}`
      : `${sound.use} · ${STATES[sound.state]}`;
    said.hidden = !voice;
    said.textContent = voice ? voice.text || 'The locale table has no text for this line.' : '';
    prompt.rows = voice ? 2 : 3;
    prompt.placeholder = TABS[tab].placeholder;
    prompt.setAttribute('aria-label', TABS[tab].words);
    secondsLabel.hidden = level.hidden = loop.hidden = voice !== undefined;
    const need = voice ? state.voicesNeed : null;
    generateButton.disabled = need !== null;
    generateButton.title = need ?? 'Generate a take; press again for one more';
    renderTakes(sound);
    wave.hidden = wavePart.hidden = acceptButton.hidden = take === null;
    if (!fileMeasured) showLevel(finished(), '');
    const words = take === null ? undefined : sound.prompts?.[take];
    madeFrom.hidden = words === undefined || words === wordsNow(sound);
    madeFrom.textContent = `Made from other words: ${words ?? ''}`;
    const isPick = sound.pick !== undefined && sound.pick.take === take;
    const settled = isPick && !cutChanged && sound.state === 'accepted';
    playButton.disabled = !cut;
    gain.disabled = !cut;
    if (shadow.activeElement !== gain) gain.value = String(cut?.gain ?? 0);
    const db = cut?.gain ?? 0;
    gainText.textContent = `${db > 0 ? '+' : ''}${db} dB`;
    acceptButton.disabled = !cut || settled;
    acceptButton.textContent = settled ? '✓ In the game' : 'Use in the game';
    acceptButton.classList.toggle('done', settled);
    unpick.hidden = !isPick;
    showLevelChoice(sound.level ?? 'normal');
    loop.setAttribute('aria-pressed', String(sound.loop ?? false));

    const job = jobsOf(sound.id).at(0);
    const typedPrompt = prompt.value.trim();
    const alike = Object.values(sound.prompts ?? {}).filter(one => one === typedPrompt).length;
    sameWords.hidden = voice !== undefined || job !== undefined || alike < 2;
    sameWords.textContent =
      'More takes of the same words sound much alike: change the words first.';
    const old = oldTakes();
    deleteOld.hidden = old.length === 0;
    deleteOld.textContent = `Delete ${old.length} old`;
    deleteOld.title = 'The takes made from earlier words of the prompt';
    progress.hidden = !job && !sound.error;
    progress.className = `note ${job ? 'muted' : 'bad'}`;
    progress.textContent = job?.note ?? sound.error ?? '';
    const typed = comment.value.trim();
    sendBack.disabled = typed === (sound.comment ?? '');
    sendBack.textContent =
      sound.comment && !typed ? 'Withdraw the comment' : 'Send back to the agent';
    const listening = (voice ? state.voiceAgentWaiting : state.agentWaiting) === true;
    const reached = sound.given === true || listening;
    sent.hidden = !sound.comment && !listening;
    copyCall.hidden = !sound.comment || reached;
    sent.className = `sent ${reached ? 'good' : ''}`;
    if (!sound.comment) sent.textContent = 'An agent is listening for comments.';
    else if (sound.given)
      sent.textContent = '✓ The agent has your comment. New takes will show up here.';
    else if (reached) sent.textContent = 'Sending it to the agent…';
    else sent.textContent = 'Saved, but no agent is listening right now. Tell yours to look:';
    talkButton.dataset.sent = !sound.comment ? '' : sound.given ? 'given' : 'waiting';
    drawBig();
  };

  const showLicense = (model: LabState['model']): void => {
    const size = `${(model.downloadBytes / 1e9).toFixed(1)} GB`;
    const yes = button(`Accept and download (${size})`, () => void generate(true));
    yes.className = 'main';
    license.replaceChildren(
      el('b', { textContent: `${model.title}: a license of its own` }),
      el('div', { className: 'note muted', textContent: model.license.notice }),
      el('a', {
        href: model.license.url,
        target: '_blank',
        rel: 'noreferrer',
        textContent: model.license.name,
      }),
      el(
        'div',
        { className: 'line' },
        yes,
        button('Not now', () => (license.hidden = true))
      )
    );
  };

  const show = (next: LabState): void => {
    const before = current();
    const first = state === null;
    state = next;
    const tables = new Set<string>();
    for (const { id, target, version, voice } of [...next.sounds, ...next.voices]) {
      const now = `${target} ${version} ${voice?.seconds} ${voice?.text}`;
      if (!first && versions.get(id) !== now) {
        host.changed(target);
        if (voice) tables.add(`locales/${voice.locale}.json`);
      }
      versions.set(id, now);
    }
    for (const table of tables) host.changed(table);
    if (first) {
      showLicense(next.model);
      let shown: string | null = null;
      try {
        shown = sessionStorage.getItem(SHOWN_KEY);
      } catch {
        // Not remembered.
      }
      if (shown && next[tabOf(shown)].some(one => one.id === shown)) return select(shown);
      if (next.sounds.length === 0 && next.voices.length > 0) tab = 'voices';
    }
    const sound = current();
    if (!sound) {
      selected = '';
      return selectFirst();
    }
    const { pick } = sound;
    if (pick?.take === take && !cutChanged && JSON.stringify(pick) !== JSON.stringify(before?.pick))
      if (samples) cut = pick;
    // Someone else (the agent) changed it: follow, unless it is being typed here.
    const typed = shadow.activeElement;
    if (typed !== prompt && edits.prompt === undefined) prompt.value = sound.prompt;
    if (typed !== seconds && edits.seconds === undefined) seconds.value = String(sound.seconds);
    if ((before?.comment ?? '') !== (sound.comment ?? '')) comment.value = sound.comment ?? '';
    const made = before ? sound.takes.filter(name => !before.takes.includes(name)) : [];
    if (before?.id === sound.id) for (const name of made) fresh.add(name);
    render();
    if (before?.comment && !sound.comment && before.prompt !== sound.prompt)
      say(`The agent changed ${sound.voice ? 'how the line is said' : 'the prompt'}.`);
    if (made.length > 0 && showNext && !source && !cutChanged && !made.includes(take ?? '')) {
      void openTake(made[0], false);
      return;
    }
    const gone = take !== null && !sound.takes.includes(take);
    if ((take === null || gone) && sound.takes.length > 0) void openTake(sound.takes[0], false);
    else if (gone) void openTake(null, false);
  };

  // Trimming: the nearer edge follows the pointer; a press without a drag plays.
  wave.onpointerdown = down => {
    if (!cut || !samples) return;
    const box = wave.getBoundingClientRect();
    const length = samples.length / SAMPLE_RATE;
    const timeAt = (event: PointerEvent): number =>
      Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * length;
    const at = timeAt(down);
    const edge = Math.abs(at - cut.from) < Math.abs(at - cut.to) ? 'from' : 'to';
    let dragged = false;
    wave.setPointerCapture(down.pointerId);
    wave.onpointermove = event => {
      if (!cut || (!dragged && Math.abs(event.clientX - down.clientX) < 3)) return;
      if (!dragged) stop();
      dragged = true;
      const time = Math.round(timeAt(event) * 1000) / 1000;
      trim(
        edge === 'from'
          ? { from: Math.min(time, cut.to - 0.02) }
          : { to: Math.max(time, cut.from + 0.02) }
      );
    };
    wave.onpointerup = wave.onpointercancel = () => {
      wave.onpointermove = wave.onpointerup = wave.onpointercancel = null;
      playTake();
    };
  };

  // Keep the game's own listeners (a tap on `window`, a key) out of the panel's input.
  for (const type of [
    'pointerdown',
    'pointerup',
    'mousedown',
    'mouseup',
    'click',
    'touchstart',
    'touchend',
    'wheel',
    'keydown',
    'keyup',
  ])
    root.addEventListener(type, event => event.stopPropagation());
  panel.addEventListener('dragover', event => {
    if (!selected || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    panel.classList.add('drop');
  });
  panel.addEventListener('dragleave', () => panel.classList.remove('drop'));
  panel.addEventListener('drop', event => {
    event.preventDefault();
    panel.classList.remove('drop');
    const file = event.dataTransfer?.files[0];
    if (file) void importFile(file);
  });

  const style = el('style', { textContent: STYLE });
  shadow.append(style, panel);
  document.body.append(root);
  render();

  let lost = false;
  let polling = false;
  const poll = async (): Promise<void> => {
    if (polling || document.hidden) return;
    polling = true;
    try {
      await refresh();
      if (lost) say('');
      lost = false;
    } catch (error) {
      if (!lost) say(error instanceof Error ? error.message : String(error), true);
      lost = true;
    } finally {
      polling = false;
    }
  };
  void poll();
  const pollTimer = setInterval(() => void poll(), POLL_MS);

  let lit = '';
  const listenTimer = setInterval(() => {
    const now = performance.now();
    for (const path of host.played()) heardAt.set(path.replace(/^res:\/\/\/?/, ''), now);
    const next = [...heardAt].filter(([, at]) => now - at < SOUNDING_MS).map(([file]) => file);
    if (next.join() === lit) return;
    lit = next.join();
    renderList();
  }, LISTEN_MS);

  const close = (): void => {
    if (closed) return;
    void flush();
    stop();
    closed = true;
    clearInterval(pollTimer);
    clearInterval(listenTimer);
    void audio?.close();
    root.remove();
  };
  closeButton.onclick = () => {
    close();
    host.onClose();
  };
  return close;
};
