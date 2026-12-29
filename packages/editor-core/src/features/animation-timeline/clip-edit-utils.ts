/**
 * Pure editing helpers for keyframe animation sets.
 *
 * These functions mutate a draft `KeyframeAnimationSet` in place and are meant
 * to be used inside `UpdateAnimationPlayerClipsOperation` updater closures
 * (the operation clones the current set before invoking the updater and
 * normalizes the result afterwards).
 */

import {
  createDefaultClip,
  findKeyframeClip,
  generateTrackId,
  getActiveLocalization,
  MIN_CLIP_DURATION,
  keyTimes,
  lineKeysOf,
  resolveClipTimeline,
  spokenSeconds,
  type AudioTrack,
  type ClipTimeline,
  type ClipTrack,
  type DialogueTrack,
  type EventTrack,
  type KeyAnchor,
  type KeyframeAnimationSet,
  type KeyframeClip,
  type KeyframeEasing,
  type KeyframeValue,
  type PropertyTrack,
  type ShotTrack,
  type TrackValueType,
} from '@pix3/runtime';

/** Two key times within this distance are treated as the same key. */
export const KEY_TIME_EPSILON = 1e-4;

/** Seconds a line takes in the preview language. */
export const secondsOf = (line: string): number => spokenSeconds(getActiveLocalization(), line);

/** The clip as it plays in the preview language: keys anchored to spoken lines at their times. */
export const timelineOf = (clip: KeyframeClip): ClipTimeline =>
  resolveClipTimeline(clip, secondsOf);

type AnyKey = { time: number; anchor?: KeyAnchor };

const keysOf = (clip: KeyframeClip): AnyKey[] =>
  clip.tracks.flatMap(track => track.keys as AnyKey[]);
const toMillis = (seconds: number): number => Number(seconds.toFixed(3));

const placedTimes = (clip: KeyframeClip): ((key: AnyKey) => number) => keyTimes(clip, secondsOf);

/**
 * Edit a clip by the times it plays at: `edit` sees every key where the timeline shows it, anchored
 * ones too. What it leaves alone stays as written; an anchored key it moves keeps going along with
 * its line, from the new place, and so do the keys that go along with a line it moves. Keys whose
 * line it deletes go along with what that line went along with.
 */
export function editAsPlayed(clip: KeyframeClip, edit: (clip: KeyframeClip) => void): void {
  const timeOf = placedTimes(clip);
  const linesBefore = lineKeysOf(clip);
  /** The end of the clip, as a key like any other. */
  const end: AnyKey = { time: clip.duration, ...(clip.end ? { anchor: clip.end } : {}) };
  const before = new Map(
    [...keysOf(clip), end].map(key => [key, { ...key, placed: timeOf(key) }] as const)
  );
  for (const [key, { placed }] of before) key.time = placed;
  for (const track of clip.tracks) sortKeysInPlace(track);
  clip.duration = end.time;

  edit(clip);

  if (!sameTime(clip.duration, end.time)) end.time = clip.duration;
  end.anchor = clip.end;
  const lines = lineKeysOf(clip);
  const keys = [...keysOf(clip), end];
  const touched = new Set<AnyKey>();
  for (const key of keys) {
    const was = before.get(key);
    if (!was || !sameTime(was.placed, key.time) || was.anchor !== key.anchor) touched.add(key);
    const passed = new Set<string>();
    while (key.anchor && !lines.has(key.anchor.line)) {
      const gone = linesBefore.get(key.anchor.line);
      // Anchored to a line there never was: not of this edit.
      if (!gone) break;
      touched.add(key);
      passed.add(key.anchor.line);
      const next: KeyAnchor | undefined = before.get(gone)?.anchor;
      // Lines that waited for each other lead nowhere.
      if (next && !passed.has(next.line)) key.anchor = next;
      else delete key.anchor;
    }
  }

  const onTheWay = new Set<AnyKey>();
  /** The moment an anchor points at, now that the lines are where the edit left them. */
  const momentOf = ({ line, edge }: KeyAnchor): number | null => {
    const target = lines.get(line);
    if (!target || onTheWay.has(target)) return null;
    onTheWay.add(target);
    const start = landing(target);
    onTheWay.delete(target);
    return edge === 'end' ? start + secondsOf(line) : start;
  };
  const landing = (key: AnyKey): number => {
    const moment = touched.has(key) || !key.anchor ? null : momentOf(key.anchor);
    return moment === null || !key.anchor ? key.time : Math.max(0, moment + key.anchor.offset);
  };
  const moved = [...touched].map(key => ({
    key,
    moment: key.anchor ? momentOf(key.anchor) : null,
  }));
  for (const { key, moment } of moved) {
    key.time = toMillis(key.time);
    if (key.anchor && moment !== null)
      key.anchor = { ...key.anchor, offset: toMillis(key.time - moment) };
  }
  for (const key of keys) {
    const was = before.get(key);
    if (was && !touched.has(key)) key.time = was.time;
  }
  clip.duration = Math.max(MIN_CLIP_DURATION, end.time);
  if (end.anchor) clip.end = end.anchor;
  else delete clip.end;
}

/** Lines a key can go along with: any but itself and those that go along with it. For {@link editAsPlayed}. */
export function linesToFollow(clip: KeyframeClip, key: object): string[] {
  const lines = lineKeysOf(clip);
  const follows = (line: string, seen = new Set<string>()): boolean => {
    const target = lines.get(line);
    if (target === key) return true;
    if (!target?.anchor || seen.has(line)) return false;
    return follows(target.anchor.line, seen.add(line));
  };
  return [...lines.keys()].filter(line => !follows(line));
}

/**
 * Make a key of a clip being edited ({@link editAsPlayed}) go along with the nearest moment of a line
 * at or before it, else after it; its place stays. False when there is no line to go along with.
 */
export function followNearestLine(clip: KeyframeClip, key: AnyKey): boolean {
  const lines = lineKeysOf(clip);
  let best: { line: string; edge: KeyAnchor['edge']; far: number } | null = null;
  for (const line of linesToFollow(clip, key)) {
    const start = lines.get(line)?.time ?? 0;
    for (const [edge, moment] of [
      ['start', start],
      ['end', start + secondsOf(line)],
    ] as const) {
      const after = key.time - moment;
      // A key right before a moment (a cut a frame ahead of the words) belongs to it.
      const far = after >= -0.25 ? Math.abs(after) : 1000 - after;
      if (!best || far < best.far) best = { line, edge, far };
    }
  }
  if (!best) return false;
  key.anchor = { line: best.line, edge: best.edge, offset: 0 };
  return true;
}

/**
 * Give the line a track says at `time` (as the timeline shows it) another key; what is anchored to it
 * stays with it, at the same offset (so not inside {@link editAsPlayed}, which keeps places).
 */
export function renameLine(clip: KeyframeClip, trackId: string, time: number, to: string): void {
  const track = findTrack(clip, trackId);
  const lines = lineKeysOf(clip);
  if (track?.kind !== 'dialogue' || !to || lines.has(to)) return;
  const timeOf = placedTimes(clip);
  const said = track.keys.find(key => sameTime(timeOf(key), time));
  if (!said) return;
  const from = said.line;
  said.line = to;
  // The same words said twice: keys go along with the first of them.
  if (lines.get(from) !== said) return;
  const follow = (anchor: KeyAnchor | undefined): KeyAnchor | undefined =>
    anchor?.line === from ? { ...anchor, line: to } : anchor;
  for (const track of clip.tracks) {
    for (const key of track.keys as AnyKey[]) {
      if (key.anchor) key.anchor = follow(key.anchor);
    }
  }
  if (clip.end) clip.end = follow(clip.end);
}

/** A name for a line nobody has written yet: `intro.line-3`. */
export function newLineName(clip: KeyframeClip, taken: (line: string) => boolean): string {
  const lines = lineKeysOf(clip);
  for (let n = lines.size + 1; ; n += 1) {
    const name = `${clip.name}.line-${n}`;
    if (!lines.has(name) && !taken(name)) return name;
  }
}

function sameTime(a: number, b: number): boolean {
  return Math.abs(a - b) < KEY_TIME_EPSILON;
}

function sortKeysInPlace(track: ClipTrack): void {
  (track.keys as Array<{ time: number }>).sort((a, b) => a.time - b.time);
}

function uniqueClipName(set: KeyframeAnimationSet, base: string): string {
  const trimmed = base.trim() || 'clip';
  if (!set.clips.some(clip => clip.name === trimmed)) {
    return trimmed;
  }
  let suffix = 2;
  while (set.clips.some(clip => clip.name === `${trimmed}-${suffix}`)) {
    suffix += 1;
  }
  return `${trimmed}-${suffix}`;
}

export function addClip(set: KeyframeAnimationSet, name = 'new-clip'): KeyframeClip {
  const clip = createDefaultClip(uniqueClipName(set, name));
  set.clips.push(clip);
  return clip;
}

export function renameClip(set: KeyframeAnimationSet, oldName: string, newName: string): boolean {
  const clip = findKeyframeClip(set, oldName);
  const trimmed = newName.trim();
  if (!clip || trimmed.length === 0 || clip.name === trimmed) {
    return false;
  }
  if (set.clips.some(other => other !== clip && other.name === trimmed)) {
    return false;
  }
  clip.name = trimmed;
  return true;
}

export function duplicateClip(set: KeyframeAnimationSet, name: string): KeyframeClip | null {
  const clip = findKeyframeClip(set, name);
  if (!clip) {
    return null;
  }
  const copy = structuredClone(clip);
  copy.name = uniqueClipName(set, clip.name);
  for (const track of copy.tracks) {
    track.id = generateTrackId();
  }
  set.clips.push(copy);
  return copy;
}

export function deleteClip(set: KeyframeAnimationSet, name: string): boolean {
  const index = set.clips.findIndex(clip => clip.name === name);
  if (index < 0) {
    return false;
  }
  set.clips.splice(index, 1);
  return true;
}

export function findTrack(clip: KeyframeClip, trackId: string): ClipTrack | null {
  return clip.tracks.find(track => track.id === trackId) ?? null;
}

export interface AddPropertyTrackParams {
  targetPath: string;
  property: string;
  valueType: TrackValueType;
  /** Seed key value at t=0 (usually the node's current value). */
  initialValue?: KeyframeValue;
}

/**
 * Add a property track. Returns null when a track for the same
 * targetPath+property pair already exists.
 */
export function addPropertyTrack(
  clip: KeyframeClip,
  params: AddPropertyTrackParams
): PropertyTrack | null {
  const targetPath = params.targetPath.trim() === '.' ? '' : params.targetPath.trim();
  const duplicate = clip.tracks.some(
    track =>
      track.kind === 'property' &&
      track.targetPath === targetPath &&
      track.property === params.property
  );
  if (duplicate) {
    return null;
  }

  const track: PropertyTrack = {
    id: generateTrackId(),
    kind: 'property',
    targetPath,
    property: params.property,
    valueType: params.valueType,
    enabled: true,
    keys:
      params.initialValue !== undefined
        ? [{ time: 0, value: params.initialValue, easing: 'linear' }]
        : [],
  };
  clip.tracks.push(track);
  return track;
}

export function addAudioTrack(clip: KeyframeClip, name = 'Audio'): AudioTrack {
  const track: AudioTrack = {
    id: generateTrackId(),
    kind: 'audio',
    name,
    enabled: true,
    keys: [],
  };
  clip.tracks.push(track);
  return track;
}

export function addEventTrack(clip: KeyframeClip, name = 'Events'): EventTrack {
  const track: EventTrack = {
    id: generateTrackId(),
    kind: 'event',
    name,
    targetPath: '',
    enabled: true,
    keys: [],
  };
  clip.tracks.push(track);
  return track;
}

export function addDialogueTrack(clip: KeyframeClip, name = 'Lines'): DialogueTrack {
  const track: DialogueTrack = {
    id: generateTrackId(),
    kind: 'dialogue',
    name,
    enabled: true,
    keys: [],
  };
  clip.tracks.push(track);
  return track;
}

export function addShotTrack(clip: KeyframeClip, name = 'Shots'): ShotTrack {
  const track: ShotTrack = { id: generateTrackId(), kind: 'shot', name, enabled: true, keys: [] };
  clip.tracks.push(track);
  return track;
}

export function removeTrack(clip: KeyframeClip, trackId: string): boolean {
  const index = clip.tracks.findIndex(track => track.id === trackId);
  if (index < 0) {
    return false;
  }
  clip.tracks.splice(index, 1);
  return true;
}

export function setTrackEnabled(clip: KeyframeClip, trackId: string, enabled: boolean): boolean {
  const track = findTrack(clip, trackId);
  if (!track) {
    return false;
  }
  track.enabled = enabled;
  return true;
}

/** The key of a track at a time, or null. */
export function keyAt<T extends ClipTrack>(track: T, time: number): T['keys'][number] | null {
  return (track.keys as T['keys'][number][]).find(key => sameTime(key.time, time)) ?? null;
}

/** Put a key on its track in place of the one at that time, if any. Keeps keys sorted. */
export function insertKey<T extends ClipTrack>(track: T, key: T['keys'][number]): void {
  const keys = track.keys as T['keys'][number][];
  const index = keys.findIndex(other => sameTime(other.time, key.time));
  if (index >= 0) keys[index] = key;
  else keys.push(key);
  sortKeysInPlace(track);
}

/** Insert or replace (within epsilon) a property key. Keeps keys sorted. */
export function upsertKey(
  track: PropertyTrack,
  time: number,
  value: KeyframeValue,
  easing: KeyframeEasing = 'linear'
): void {
  const clamped = Math.max(0, time);
  const existing = track.keys.find(key => sameTime(key.time, clamped));
  if (existing) {
    existing.value = value;
    existing.easing = easing;
    return;
  }
  track.keys.push({ time: clamped, value, easing });
  sortKeysInPlace(track);
}

/** Insert or replace (within epsilon) an audio key. Keeps keys sorted. */
export function upsertAudioKey(
  track: AudioTrack,
  time: number,
  audioPath: string,
  volume = 1
): void {
  const clamped = Math.max(0, time);
  const existing = track.keys.find(key => sameTime(key.time, clamped));
  if (existing) {
    existing.audioPath = audioPath;
    existing.volume = volume;
    return;
  }
  track.keys.push({ time: clamped, audioPath, volume });
  sortKeysInPlace(track);
}

/** Insert or replace (within epsilon) an event key. Keeps keys sorted. */
export function upsertEventKey(track: EventTrack, time: number, signal: string, args = ''): void {
  const clamped = Math.max(0, time);
  const existing = track.keys.find(key => sameTime(key.time, clamped));
  if (existing) {
    existing.signal = signal;
    existing.args = args;
    return;
  }
  track.keys.push({ time: clamped, signal, args });
  sortKeysInPlace(track);
}

/**
 * Shift the keys at the given times by delta (clamped to [0, maxTime]).
 * Unselected keys colliding with a moved key (within epsilon) are replaced.
 * Returns the new times in the same order as the input.
 */
export function moveKeys(
  track: ClipTrack,
  times: number[],
  delta: number,
  maxTime = Number.POSITIVE_INFINITY
): number[] {
  const keys = track.keys as AnyKey[];
  const moving = new Set<AnyKey>();
  const newTimes: number[] = [];

  for (const time of times) {
    const key = keys.find(candidate => !moving.has(candidate) && sameTime(candidate.time, time));
    if (!key) {
      newTimes.push(time);
      continue;
    }
    moving.add(key);
    newTimes.push(Math.min(Math.max(0, key.time + delta), maxTime));
  }

  let index = 0;
  for (const key of moving) {
    key.time = newTimes[index];
    index += 1;
  }

  // Drop non-moved keys that now collide with a moved key.
  for (let i = keys.length - 1; i >= 0; i -= 1) {
    const key = keys[i];
    // One that goes along with a line has its own place to come to once the lines are where they go.
    if (moving.has(key) || key.anchor) {
      continue;
    }
    const collides = [...moving].some(moved => sameTime(moved.time, key.time));
    if (collides) {
      keys.splice(i, 1);
    }
  }

  sortKeysInPlace(track);
  return newTimes;
}

export function deleteKeys(track: ClipTrack, times: number[]): number {
  const keys = track.keys as Array<{ time: number }>;
  let removed = 0;
  for (const time of times) {
    const index = keys.findIndex(key => sameTime(key.time, time));
    if (index >= 0) {
      keys.splice(index, 1);
      removed += 1;
    }
  }
  return removed;
}

export function setKeyEasing(track: PropertyTrack, time: number, easing: KeyframeEasing): boolean {
  const key = track.keys.find(candidate => sameTime(candidate.time, time));
  if (!key) {
    return false;
  }
  key.easing = easing;
  return true;
}

export function setKeyValue(track: PropertyTrack, time: number, value: KeyframeValue): boolean {
  const key = track.keys.find(candidate => sameTime(candidate.time, time));
  if (!key) {
    return false;
  }
  key.value = value;
  return true;
}

export function setClipDuration(clip: KeyframeClip, duration: number): void {
  clip.duration = Math.max(MIN_CLIP_DURATION, duration);
}

export function setClipLoop(clip: KeyframeClip, loop: boolean): void {
  clip.loop = loop;
}
