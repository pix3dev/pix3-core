import { describe, expect, it } from 'vitest';
import { readingSeconds, resolveClipTimeline, spokenSeconds } from './clip-timeline';
import { normalizeKeyframeAnimationSet, type KeyframeClip } from './keyframe-types';
import { LocalizationService } from '../core/localization/LocalizationService';

const clipOf = (clip: Record<string, unknown>): KeyframeClip =>
  normalizeKeyframeAnimationSet({ clips: [{ name: 'intro', duration: 10, ...clip }] }).clips[0];

const after = (line: string, offset = 0) => ({ line, edge: 'end', offset });

const dialogue = (...keys: object[]) => ({ kind: 'dialogue', keys });

const TALK = {
  end: after('b', 1),
  tracks: [
    dialogue(
      { time: 1, line: 'a', speaker: 'ann' },
      { line: 'b', speaker: 'bob', anchor: after('a', 0.5) }
    ),
    {
      kind: 'event',
      keys: [{ time: 0, signal: 'door', anchor: { line: 'b', edge: 'start', offset: -0.25 } }],
    },
  ],
};

describe('resolveClipTimeline', () => {
  it('everything after a line moves along with its length', () => {
    const at = (seconds: number) => {
      const { clip, lines } = resolveClipTimeline(clipOf(TALK), () => seconds);
      return { b: lines[1].start, door: clip.tracks[1].keys[0].time, end: clip.duration };
    };
    expect(at(2)).toEqual({ b: 3.5, door: 3.25, end: 6.5 });
    expect(at(4)).toEqual({ b: 5.5, door: 5.25, end: 10.5 });
  });

  it('leaves the authored clip as it was, and gives back a clip without lines itself', () => {
    const authored = clipOf(TALK);
    const before = structuredClone(authored);
    resolveClipTimeline(authored, () => 3);
    expect(authored).toEqual(before);
    const plain = clipOf({
      tracks: [{ kind: 'audio', keys: [{ time: 1, audioPath: 'res://a.wav' }] }],
    });
    expect(resolveClipTimeline(plain, () => 3).clip).toBe(plain);
  });

  it('an anchor that leads nowhere or round to itself is named; the key stays at its time', () => {
    const lost = resolveClipTimeline(
      clipOf({ tracks: [dialogue({ time: 2, line: 'a', anchor: after('gone') })] }),
      () => 1
    );
    expect(lost.lines[0].start).toBe(2);
    expect(lost.problems).toEqual([{ kind: 'unknown-line', line: 'gone' }]);
    const round = resolveClipTimeline(
      clipOf({
        tracks: [
          dialogue(
            { time: 1, line: 'a', anchor: after('b') },
            { time: 2, line: 'b', anchor: after('a') }
          ),
        ],
      }),
      () => 1
    );
    expect(round.problems.map(problem => problem.kind)).toEqual(['cycle']);
  });

  it('lines of a muted track are not said, but still hold their anchors', () => {
    const muted = clipOf({
      ...TALK,
      tracks: [{ ...TALK.tracks[0], enabled: false }, TALK.tracks[1]],
    });
    const { clip, lines } = resolveClipTimeline(muted, () => 2);
    expect(lines).toEqual([]);
    expect(clip.duration).toBe(6.5);
  });

  it('a line lasts as its recording, else as long as it takes to read', () => {
    const localization = new LocalizationService();
    localization.configure({ defaultLocale: 'en', fallbackLocale: 'en', locales: ['en'] });
    localization.setTable({
      locale: 'en',
      strings: { a: 'Hello', b: 'Hello' },
      sprites: {},
      voices: { a: { file: 'res://a.wav', seconds: 0.7 } },
    });
    expect(spokenSeconds(localization, 'a')).toBe(0.7);
    expect(spokenSeconds(localization, 'b')).toBe(readingSeconds('Hello'));
  });
});
