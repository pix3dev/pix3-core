/**
 * When things happen in a clip with spoken lines. A key may stand at a moment of a line instead of
 * a number of seconds ({@link KeyAnchor}): a line recorded anew, or in another language, lasts
 * another time, and everything after it moves along. Pure: the runtime player, the editor and
 * `pix3 validate` work out the same times; the clip as authored is never changed.
 */

import type { LocalizationService } from '../core/localization/LocalizationService';
import type { DialogueKeyframe, DialogueTrack, KeyAnchor, KeyframeClip } from './keyframe-types';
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

export function resolveClipTimeline(
  clip: KeyframeClip,
  secondsOf: (line: string) => number
): ClipTimeline {
  if (!hasSpokenTiming(clip)) return { clip, lines: [], problems: [] };

  // A line said twice in a clip is anchored to by its first place.
  const keys = new Map<string, DialogueKeyframe>();
  for (const track of clip.tracks) {
    if (!isDialogue(track)) continue;
    for (const key of track.keys) if (!keys.has(key.line)) keys.set(key.line, key);
  }

  const problems: TimelineProblem[] = [];
  const starts = new Map<DialogueKeyframe, number>();
  const onTheWay = new Set<DialogueKeyframe>();

  const at = (key: { time: number; anchor?: KeyAnchor }): number => {
    const { anchor } = key;
    if (!anchor) return key.time;
    const target = keys.get(anchor.line);
    if (!target) {
      problems.push({ kind: 'unknown-line', line: anchor.line });
      return key.time;
    }
    if (onTheWay.has(target)) {
      problems.push({ kind: 'cycle', line: anchor.line });
      return key.time;
    }
    const start = startOf(target);
    const moment = anchor.edge === 'end' ? start + secondsOf(anchor.line) : start;
    return Math.max(0, moment + anchor.offset);
  };
  const startOf = (key: DialogueKeyframe): number => {
    const known = starts.get(key);
    if (known !== undefined) return known;
    onTheWay.add(key);
    const start = at(key);
    onTheWay.delete(key);
    starts.set(key, start);
    return start;
  };

  const place = <K extends { time: number; anchor?: KeyAnchor }>(source: readonly K[]): K[] =>
    source.map(key => ({ ...key, time: at(key) })).sort((a, b) => a.time - b.time);

  const lines: TimedLine[] = [];
  const tracks = clip.tracks.map(track => {
    if (!isDialogue(track)) return { ...track, keys: place<never>(track.keys as never[]) };
    const placed = track.keys
      .map(key => ({ ...key, time: startOf(key) }))
      .sort((a, b) => a.time - b.time);
    if (track.enabled) {
      for (const { line, speaker, time } of placed) {
        lines.push({
          trackId: track.id,
          line,
          speaker,
          start: time,
          end: time + secondsOf(line),
        });
      }
    }
    return { ...track, keys: placed };
  });
  lines.sort((a, b) => a.start - b.start);

  const duration = clip.end
    ? Math.max(MIN_CLIP_DURATION, at({ time: clip.duration, anchor: clip.end }))
    : clip.duration;
  return { clip: { ...clip, duration, tracks }, lines, problems };
}
