/**
 * When things happen in a clip with spoken lines. A key may stand at a moment of a line instead of
 * a number of seconds ({@link KeyAnchor}): a line recorded anew, or in another language, lasts
 * another time, and everything after it moves along. Pure: the runtime player, the editor and
 * `pix3 validate` work out the same times; the clip as authored is never changed.
 */

import type { LocalizationService } from '../core/localization/LocalizationService';
import type {
  ClipTrack,
  DialogueKeyframe,
  DialogueTrack,
  KeyAnchor,
  KeyframeClip,
} from './keyframe-types';
import { MIN_CLIP_DURATION } from './keyframe-types';

/** A spoken line at its place in the clip. */
export interface TimedLine {
  readonly trackId: string;
  /** Locale key of the text (or the text itself, in a project without locales). */
  readonly line: string;
  readonly speaker: string;
  readonly start: number;
  readonly end: number;
}

export interface TimelineProblem {
  readonly kind: 'unknown-line' | 'cycle';
  /** The line that is anchored to; for a cycle, a line of it. */
  readonly line: string;
}

export interface ClipTimeline {
  /** The clip with every time worked out; the authored object itself when it has nothing to work out. */
  readonly clip: KeyframeClip;
  /** Lines of the enabled dialogue tracks, by start. */
  readonly lines: readonly TimedLine[];
  /** Anchors that lead nowhere: their keys stay at their own `time`. */
  readonly problems: readonly TimelineProblem[];
}

/** Seconds a line without a recording stays: long enough to be read. */
export const readingSeconds = (text: string): number => 1.4 + 0.065 * text.length;

/**
 * Seconds a line takes in the current locale: its recording's, else {@link readingSeconds}. In a
 * project without locales the line is its own text.
 */
export const spokenSeconds = (localization: LocalizationService | null, line: string): number =>
  localization?.trVoice(line)?.seconds ?? readingSeconds(localization?.tr(line) ?? line);

const isDialogue = (track: { kind: string }): track is DialogueTrack => track.kind === 'dialogue';

/** True when some time of the clip depends on its lines (or it has lines at all). */
export const hasSpokenTiming = (clip: KeyframeClip): boolean =>
  clip.end !== undefined ||
  clip.tracks.some(
    track =>
      isDialogue(track) ||
      (track.keys as readonly { anchor?: KeyAnchor }[]).some(key => key.anchor !== undefined)
  );

/** What has a place in time: a key, or the end of a clip. */
interface Placed {
  time: number;
  anchor?: KeyAnchor;
}

/** The keys lines are anchored to by: a line said twice in a clip, by its first place. */
export const lineKeysOf = (clip: KeyframeClip): Map<string, DialogueKeyframe> => {
  const keys = new Map<string, DialogueKeyframe>();
  for (const track of clip.tracks) {
    if (!isDialogue(track)) continue;
    for (const key of track.keys) if (!keys.has(key.line)) keys.set(key.line, key);
  }
  return keys;
};

/** When a key of `clip` happens: its own `time`, or the moment of the line it goes along with. */
export function keyTimes(
  clip: KeyframeClip,
  secondsOf: (line: string) => number,
  problems: TimelineProblem[] = []
): (key: Placed) => number {
  const keys = lineKeysOf(clip);
  const known = new Map<Placed, number>();
  const onTheWay = new Set<Placed>();

  const place = (key: Placed): number => {
    const { anchor } = key;
    if (!anchor) return key.time;
    const target = keys.get(anchor.line);
    if (!target || onTheWay.has(target)) {
      problems.push({ kind: target ? 'cycle' : 'unknown-line', line: anchor.line });
      return key.time;
    }
    const start = timeOf(target);
    const moment = anchor.edge === 'end' ? start + secondsOf(anchor.line) : start;
    return Math.max(0, moment + anchor.offset);
  };
  const timeOf = (key: Placed): number => {
    const before = known.get(key);
    if (before !== undefined) return before;
    onTheWay.add(key);
    const time = place(key);
    onTheWay.delete(key);
    known.set(key, time);
    return time;
  };
  return timeOf;
}

export function resolveClipTimeline(
  clip: KeyframeClip,
  secondsOf: (line: string) => number
): ClipTimeline {
  if (!hasSpokenTiming(clip)) return { clip, lines: [], problems: [] };

  const problems: TimelineProblem[] = [];
  const timeOf = keyTimes(clip, secondsOf, problems);
  const lines: TimedLine[] = [];
  const tracks = clip.tracks.map(track => {
    const keys = (track.keys as Placed[])
      .map(key => ({ ...key, time: timeOf(key) }))
      .sort((a, b) => a.time - b.time);
    const placed = { ...track, keys } as ClipTrack;
    if (isDialogue(placed) && placed.enabled) {
      for (const { line, speaker, time } of placed.keys) {
        lines.push({
          trackId: track.id,
          line,
          speaker,
          start: time,
          end: time + secondsOf(line),
        });
      }
    }
    return placed;
  });
  lines.sort((a, b) => a.start - b.start);

  const duration = clip.end
    ? Math.max(MIN_CLIP_DURATION, timeOf({ time: clip.duration, anchor: clip.end }))
    : clip.duration;
  return { clip: { ...clip, duration, tracks }, lines, problems };
}
