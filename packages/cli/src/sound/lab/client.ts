import {
  defaultCut,
  finishSound,
  SAMPLE_RATE,
  SOUND_LEVELS,
  type SoundCut,
  type SoundLevel,
} from '../finish.ts';
import type { SoundState } from '../project-sounds.ts';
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
  /** A finished file changed: the game drops the copy it holds. Path from the project's root. */
  readonly changed: (file: string) => void;
  readonly onClose: () => void;
}

const POLL_MS = 1000;
const LISTEN_MS = 120;
/** How long a row stays lit after its sound was heard: long enough to find and press it. */
const SOUNDING_MS = 1500;
const SAVE_MS = 500;

const STATES: Record<SoundState, string> = {
  new: 'no takes yet',
  choose: 'takes to choose from',
  picked: 'picked by the agent, not heard yet',
  accepted: 'in the game',
  rework: 'sent back to the agent',
};

const svg = (body: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
// Feather `play`, `square`, `x`.
const PLAY = svg('<polygon points="6 3 20 12 6 21 6 3"/>');
const STOP = svg('<rect x="5" y="5" width="14" height="14" rx="1"/>');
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
  let selected = '';
  /** The take shown, and its cut as edited here. */
  let take: string | null = null;
  let cut: SoundCut | null = null;
  let cutChanged = false;
  let samples: Float32Array | null = null;
  let closed = false;
  const heardAt = new Map<string, number>();
  const versions = new Map<string, string | null>();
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
  /** The playhead over the big wave: where in the take, seconds. */
  let head: { readonly from: number; readonly at: number; readonly length: number } | null = null;

  /** At the takes' own rate, so decoding changes no sample. */
  const context = (): AudioContext => (audio ??= new AudioContext({ sampleRate: SAMPLE_RATE }));

  /** Counts the stops: a sound still loading when one comes is not started. */
  let turn = 0;
  let frame = 0;
  const stop = (): void => {
    turn += 1;
    cancelAnimationFrame(frame);
    if (source) {
      source.onended = null;
      source.stop();
    }
    source = null;
    head = null;
    playButton.innerHTML = PLAY;
    drawBig();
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
    if (from === null) return;
    head = { from, at: out.currentTime, length: buffer.duration };
    playButton.innerHTML = STOP;
    frame = requestAnimationFrame(follow);
  };

  const follow = (): void => {
    if (!head) return;
    drawBig();
    frame = requestAnimationFrame(follow);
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

  /** The take as the game will have it. */
  const playTake = (): void => {
    const sound = current();
    if (!sound || !samples || !cut) return;
    const { level = 'normal', loop = false } = sound;
    play(finishSound(samples, SAMPLE_RATE, cut, { level, loop }), loop, cut.from);
  };

  const playFile = (id: string): void => {
    stop();
    const mine = turn;
    load(`file?${new URLSearchParams({ id })}`).then(
      file => {
        if (mine === turn) play(file, false, null);
      },
      (error: unknown) => say(error instanceof Error ? error.message : String(error), true)
    );
  };

  // --- the sound shown ---

  const current = (): LabSound | null => state?.sounds.find(sound => sound.id === selected) ?? null;
  const jobOf = (id: string): LabJob | null => state?.jobs.find(job => job.id === id) ?? null;

  const select = (id: string): void => {
    if (id === selected) return;
    void flush();
    stop();
    selected = id;
    take = null;
    const sound = current();
    prompt.value = sound?.prompt ?? '';
    seconds.value = String(sound?.seconds ?? '');
    comment.value = sound?.comment ?? '';
    license.hidden = true;
    say('');
    render();
    const first = sound?.pick && sound.takes.includes(sound.pick.take) ? sound.pick.take : null;
    void openTake(first ?? sound?.takes.at(-1) ?? null, false);
  };

  const openTake = async (name: string | null, thenPlay: boolean): Promise<void> => {
    stop();
    const id = selected;
    take = name;
    samples = null;
    cut = null;
    cutChanged = false;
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
    if (!state.model.licenseAccepted && !acceptLicense) {
      license.hidden = false;
      license.scrollIntoView({ block: 'nearest' });
      return;
    }
    license.hidden = true;
    const id = selected;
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
    render();
  };

  // --- the panel ---

  const root = el('div', { className: 'pix3-sound-lab' });
  const shadow = root.attachShadow({ mode: 'open' });
  const summary = el('span');
  const closeButton = iconButton(CLOSE, 'Close the sound lab');
  const list = el('div', { className: 'list' });
  const empty = el('div', { className: 'detail note' });

  const title = el('b');
  const about = el('span');
  const takes = el('div', { className: 'takes' });
  const wave = el('canvas', { className: 'wave', title: 'Drag an edge to trim; press to play' });
  const playButton = iconButton(PLAY, 'Play the take as the game will');
  playButton.onclick = () => (head ? stop() : playTake());
  const gain = el('input', { type: 'number', step: '1', min: '-40', max: '20' });
  gain.oninput = () => trim({ gain: Math.min(20, Math.max(-40, Number(gain.value) || 0)) });
  gain.onchange = playTake;
  const acceptButton = button('Use in the game', accept);
  acceptButton.className = 'main push';
  const unpick = button(
    'Reopen',
    () => void act(() => post('unpick', { id: selected })),
    'The choice is open again; the game keeps the file until another take is used'
  );
  const wavePart = el(
    'div',
    { className: 'line' },
    playButton,
    el('label', { title: 'On top of the level' }, 'dB', gain),
    acceptButton,
    unpick
  );

  const prompt = el('textarea', { rows: 3, spellcheck: false });
  prompt.setAttribute('aria-label', 'Prompt, in English');
  prompt.oninput = () => {
    // An empty prompt is not saved: it is on its way to another one.
    if (prompt.value.trim()) edit({ prompt: prompt.value.trim() });
  };
  const seconds = el('input', { type: 'number', min: '1', max: '30', step: '1' });
  seconds.oninput = () => {
    const value = Number(seconds.value);
    if (Number.isInteger(value) && value >= 1 && value <= 30) edit({ seconds: value });
  };
  const level = el(
    'select',
    { title: 'quiet: on every tap; loud: rare, a win or an explosion' },
    ...Object.keys(SOUND_LEVELS).map(name => el('option', { value: name, textContent: name }))
  );
  const loop = el('input', { type: 'checkbox' });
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
  level.onchange = () => reshape({ level: level.value as SoundLevel });
  loop.onchange = () => reshape({ loop: loop.checked });
  const generateButton = button('4 more takes', () => void generate());
  const cancelButton = button('Stop', () => void act(() => post('cancel', { id: selected })));
  const picker = el('input', { type: 'file', accept: 'audio/*', hidden: true });
  picker.onchange = () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (file) void importFile(file);
  };
  const progress = el('div', { className: 'note muted' });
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

  const message = el('div', { className: 'note muted', hidden: true });
  message.setAttribute('role', 'status');
  const detail = el(
    'div',
    { className: 'detail' },
    el('div', { className: 'head' }, title, about),
    takes,
    wave,
    wavePart,
    message,
    el(
      'div',
      { className: 'part' },
      prompt,
      el(
        'div',
        { className: 'line' },
        el('label', {}, 'Seconds', seconds),
        el('label', {}, 'Level', level),
        el('label', {}, loop, 'Loop')
      ),
      el(
        'div',
        { className: 'line' },
        generateButton,
        cancelButton,
        button('Add a file', () => picker.click(), 'A recording or a sound from elsewhere'),
        picker
      ),
      progress
    ),
    license,
    el('div', { className: 'part' }, comment, el('div', { className: 'line' }, sendBack))
  );
  const panel = el(
    'div',
    { className: 'lab' },
    el('header', {}, el('b', { textContent: 'Sounds' }), summary, closeButton),
    list,
    empty,
    detail
  );
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Sound lab');

  /** Rows by id, updated in place: one replaced between a press and its release loses the click. */
  let rows = new Map<string, HTMLElement>();
  const makeRow = (id: string): HTMLElement => {
    const open = el(
      'button',
      { type: 'button', className: 'open', onclick: () => select(id) },
      el('i'),
      el('span', { className: 'name', textContent: id }),
      el('span', { className: 'use' })
    );
    const listen = iconButton(PLAY, `Play ${id} as it is in the game`);
    listen.onclick = () => playFile(id);
    return el('div', {}, open, listen);
  };
  const renderList = (): void => {
    const now = performance.now();
    const sounds = state?.sounds ?? [];
    if ([...rows.keys()].join() !== sounds.map(sound => sound.id).join()) {
      rows = new Map(sounds.map(({ id }) => [id, rows.get(id) ?? makeRow(id)]));
      list.replaceChildren(...rows.values());
    }
    for (const sound of sounds) {
      const row = rows.get(sound.id)!;
      const [open, listen] = row.children as unknown as [HTMLButtonElement, HTMLButtonElement];
      const [dot, , use] = open.children;
      const busy = jobOf(sound.id) !== null;
      const sounding = now - (heardAt.get(sound.target) ?? -Infinity) < SOUNDING_MS;
      row.className = `row ${sound.id === selected ? 'selected' : ''} ${sounding ? 'sounding' : ''}`;
      dot.className = `dot ${busy ? 'busy' : sound.state}`;
      use.textContent = sound.use;
      open.title = `${sound.use} (${busy ? 'generating' : STATES[sound.state]})`;
      listen.disabled = sound.version === null;
    }
  };

  let shownTakes = '';
  const renderTakes = (sound: LabSound): void => {
    const key = JSON.stringify([sound.id, sound.takes]);
    if (key !== shownTakes) {
      shownTakes = key;
      takes.replaceChildren(
        ...sound.takes.map((name, i) => {
          const canvas = el('canvas');
          const item = el(
            'button',
            { type: 'button', className: 'take', title: name },
            String(i + 1),
            canvas
          );
          item.dataset.take = name;
          item.onclick = () => void openTake(name, true);
          void loadTake(sound.id, name).then(
            loaded => drawWave(canvas, loaded, '#b8b8b8'),
            () => undefined
          );
          return item;
        })
      );
    }
    for (const item of takes.children as HTMLCollectionOf<HTMLElement>) {
      item.setAttribute('aria-pressed', String(item.dataset.take === take));
      item.classList.toggle('pick', item.dataset.take === sound.pick?.take);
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
    else if (state.problem) empty.textContent = state.problem;
    else if (!sound)
      empty.textContent =
        'The game has no list of sounds yet.\n\nAsk your agent: "Write the sounds this game needs into design/sounds.json, the way the pix3-scene-format skill describes." They will show up here.';
    const all = state?.sounds ?? [];
    const ready = all.filter(one => one.state === 'accepted').length;
    summary.textContent = all.length > 0 ? `${ready} of ${all.length} accepted` : '';
    if (!state || !sound) return;

    title.textContent = sound.id;
    about.textContent = `${sound.use} · ${STATES[sound.state]}`;
    renderTakes(sound);
    takes.hidden = sound.takes.length === 0;
    wave.hidden = wavePart.hidden = take === null;
    const isPick = sound.pick !== undefined && sound.pick.take === take;
    const settled = isPick && !cutChanged && sound.state === 'accepted';
    playButton.disabled = !cut;
    gain.disabled = !cut;
    if (shadow.activeElement !== gain) gain.value = String(cut?.gain ?? 0);
    acceptButton.disabled = !cut || settled;
    acceptButton.textContent = settled ? 'In the game' : 'Use in the game';
    unpick.hidden = !isPick;
    level.value = sound.level ?? 'normal';
    loop.checked = sound.loop ?? false;

    const job = jobOf(sound.id);
    generateButton.disabled = job !== null;
    generateButton.textContent = sound.takes.length > 0 ? '4 more takes' : 'Generate 4 takes';
    cancelButton.hidden = job === null;
    progress.hidden = !job && !sound.error;
    progress.className = `note ${job ? 'muted' : 'bad'}`;
    progress.textContent = job ? `${job.note} ${job.left} to go` : (sound.error ?? '');
    const said = comment.value.trim();
    sendBack.disabled = said === (sound.comment ?? '');
    sendBack.textContent =
      sound.comment && !said ? 'Withdraw the comment' : 'Send back to the agent';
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
    for (const { target, version } of next.sounds) {
      if (!first && versions.get(target) !== version) host.changed(target);
      versions.set(target, version);
    }
    if (first) showLicense(next.model);
    const sound = current();
    if (!sound) {
      selected = '';
      if (next.sounds.length > 0) {
        // What waits for the listener first.
        const waiting = next.sounds.find(one => one.state === 'choose' || one.state === 'picked');
        select((waiting ?? next.sounds[0]).id);
        return;
      }
      stop();
      render();
      return;
    }
    const { pick } = sound;
    if (pick?.take === take && !cutChanged && JSON.stringify(pick) !== JSON.stringify(before?.pick))
      if (samples) cut = pick;
    // Someone else (the agent) changed it: follow, unless it is being typed here.
    const typed = shadow.activeElement;
    if (typed !== prompt && edits.prompt === undefined) prompt.value = sound.prompt;
    if (typed !== seconds && edits.seconds === undefined) seconds.value = String(sound.seconds);
    if ((before?.comment ?? '') !== (sound.comment ?? '')) comment.value = sound.comment ?? '';
    render();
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
