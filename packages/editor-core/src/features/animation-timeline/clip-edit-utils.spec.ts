import { describe, expect, it } from 'vitest';
import {
  normalizeKeyframeAnimationSet,
  readingSeconds,
  type AudioTrack,
  type DialogueTrack,
  type EventTrack,
  type PropertyTrack,
} from '@pix3/runtime';
import {
  addAudioTrack,
  addClip,
  addEventTrack,
  addPropertyTrack,
  deleteClip,
  deleteKeys,
  duplicateClip,
  editAsPlayed,
  findTrack,
  followNearestLine,
  linesToFollow,
  moveKeys,
  removeTrack,
  renameClip,
  renameLine,
  setClipDuration,
  setKeyEasing,
  setTrackEnabled,
  upsertAudioKey,
  upsertEventKey,
  upsertKey,
} from './clip-edit-utils';

function emptySet() {
  return normalizeKeyframeAnimationSet({ clips: [] });
}

describe('clip CRUD', () => {
  it('adds clips with unique names', () => {
    const set = emptySet();
    expect(addClip(set).name).toBe('new-clip');
    expect(addClip(set).name).toBe('new-clip-2');
    expect(addClip(set, 'walk').name).toBe('walk');
    expect(set.clips).toHaveLength(3);
  });

  it('renames clips, rejecting duplicates and blanks', () => {
    const set = emptySet();
    addClip(set, 'a');
    addClip(set, 'b');

    expect(renameClip(set, 'a', 'c')).toBe(true);
    expect(set.clips[0].name).toBe('c');
    expect(renameClip(set, 'c', 'b')).toBe(false);
    expect(renameClip(set, 'c', '   ')).toBe(false);
    expect(renameClip(set, 'missing', 'x')).toBe(false);
  });

  it('duplicates a clip with fresh track ids', () => {
    const set = emptySet();
    const clip = addClip(set, 'walk');
    const track = addPropertyTrack(clip, {
      targetPath: '',
      property: 'opacity',
      valueType: 'number',
      initialValue: 1,
    });

    const copy = duplicateClip(set, 'walk');
    expect(copy?.name).toBe('walk-2');
    expect(copy?.tracks[0].id).not.toBe(track?.id);
    expect((copy?.tracks[0] as PropertyTrack | undefined)?.keys).toHaveLength(1);
  });

  it('deletes clips', () => {
    const set = emptySet();
    addClip(set, 'a');
    expect(deleteClip(set, 'a')).toBe(true);
    expect(deleteClip(set, 'a')).toBe(false);
    expect(set.clips).toHaveLength(0);
  });
});

describe('tracks', () => {
  it('rejects duplicate target+property pairs', () => {
    const set = emptySet();
    const clip = addClip(set);

    expect(
      addPropertyTrack(clip, { targetPath: '.', property: 'opacity', valueType: 'number' })
    ).not.toBeNull();
    expect(
      addPropertyTrack(clip, { targetPath: '', property: 'opacity', valueType: 'number' })
    ).toBeNull();
    expect(
      addPropertyTrack(clip, { targetPath: 'Child', property: 'opacity', valueType: 'number' })
    ).not.toBeNull();
  });

  it('adds audio tracks, toggles and removes tracks', () => {
    const set = emptySet();
    const clip = addClip(set);
    const audio = addAudioTrack(clip, 'SFX');

    expect(setTrackEnabled(clip, audio.id, false)).toBe(true);
    expect(clip.tracks[0].enabled).toBe(false);
    expect(removeTrack(clip, audio.id)).toBe(true);
    expect(removeTrack(clip, audio.id)).toBe(false);
  });

  it('adds host-targeted event tracks with a default name', () => {
    const set = emptySet();
    const clip = addClip(set);
    const event = addEventTrack(clip);

    expect(event.kind).toBe('event');
    expect(event.name).toBe('Events');
    expect(event.targetPath).toBe('');
    expect(event.enabled).toBe(true);
    expect(event.keys).toEqual([]);
  });
});

describe('keys', () => {
  function trackWithKeys(): PropertyTrack {
    const set = emptySet();
    const clip = addClip(set);
    const track = addPropertyTrack(clip, {
      targetPath: '',
      property: 'opacity',
      valueType: 'number',
    });
    if (!track) {
      throw new Error('track');
    }
    upsertKey(track, 0, 0);
    upsertKey(track, 0.5, 0.5);
    upsertKey(track, 1, 1);
    return track;
  }

  it('upsertKey keeps keys sorted and replaces keys at the same time', () => {
    const track = trackWithKeys();
    upsertKey(track, 0.25, 0.25, 'quadOut');
    expect(track.keys.map(k => k.time)).toEqual([0, 0.25, 0.5, 1]);

    upsertKey(track, 0.5 + 1e-6, 0.75);
    expect(track.keys).toHaveLength(4);
    expect(track.keys[2].value).toBe(0.75);
  });

  it('upsertAudioKey replaces within epsilon', () => {
    const set = emptySet();
    const clip = addClip(set);
    const audio = addAudioTrack(clip) as AudioTrack;

    upsertAudioKey(audio, 0.5, 'res://a.mp3', 0.8);
    upsertAudioKey(audio, 0.5, 'res://b.mp3');
    expect(audio.keys).toHaveLength(1);
    expect(audio.keys[0].audioPath).toBe('res://b.mp3');
    expect(audio.keys[0].volume).toBe(1);
  });

  it('upsertEventKey inserts, sorts, and replaces within epsilon', () => {
    const set = emptySet();
    const clip = addClip(set);
    const event = addEventTrack(clip) as EventTrack;

    upsertEventKey(event, 1, 'late');
    upsertEventKey(event, 0.5, 'flash', '["white"]');
    expect(event.keys.map(k => k.signal)).toEqual(['flash', 'late']);

    upsertEventKey(event, 0.5 + 1e-6, 'flash', '["red", 2]');
    expect(event.keys).toHaveLength(2);
    expect(event.keys[0].args).toBe('["red", 2]');
  });

  it('moveKeys shifts selected keys, clamps, and swallows collisions', () => {
    const track = trackWithKeys();
    const newTimes = moveKeys(track, [0.5, 1], -0.5, 2);

    expect(newTimes).toEqual([0, 0.5]);
    // The unselected key at 0 collided with the moved key and was removed.
    expect(track.keys.map(k => k.time)).toEqual([0, 0.5]);
    expect(track.keys[0].value).toBe(0.5);
  });

  it('deleteKeys removes keys by time', () => {
    const track = trackWithKeys();
    expect(deleteKeys(track, [0.5, 42])).toBe(1);
    expect(track.keys.map(k => k.time)).toEqual([0, 1]);
  });

  it('setKeyEasing updates a key in place', () => {
    const track = trackWithKeys();
    expect(setKeyEasing(track, 0.5, 'bounceOut')).toBe(true);
    expect(track.keys[1].easing).toBe('bounceOut');
    expect(setKeyEasing(track, 0.42, 'bounceOut')).toBe(false);
  });
});

describe('editAsPlayed: keys that go along with spoken lines', () => {
  // Without locales a line is its own text; "ab" takes `ab` seconds to read.
  const ab = readingSeconds('ab');
  const talk = () => {
    const set = normalizeKeyframeAnimationSet({
      clips: [
        {
          name: 'talk',
          duration: 9,
          end: { line: 'cd', edge: 'end', offset: 1 },
          tracks: [
            {
              id: 'lines',
              kind: 'dialogue',
              keys: [
                { time: 1, line: 'ab', speaker: 'ann' },
                { time: 2, line: 'cd', anchor: { line: 'ab', edge: 'end', offset: 0.5 } },
              ],
            },
            {
              id: 'cues',
              kind: 'event',
              keys: [{ time: 3, signal: 'door', anchor: { line: 'cd', edge: 'start', offset: 0 } }],
            },
          ],
        },
      ],
    });
    const clip = set.clips[0];
    const lines = findTrack(clip, 'lines') as DialogueTrack;
    const cues = findTrack(clip, 'cues') as EventTrack;
    return { clip, lines, cues };
  };
  const cd = 1 + ab + 0.5;

  it('an anchored key that is moved keeps its line, at another offset; the rest is as written', () => {
    const { clip, lines, cues } = talk();
    editAsPlayed(clip, () => moveKeys(cues, [cd], 0.25));
    expect(cues.keys[0].anchor).toEqual({ line: 'cd', edge: 'start', offset: 0.25 });
    expect(lines.keys[1]).toMatchObject({ time: 2, anchor: { offset: 0.5 } });
    expect(clip).toMatchObject({ duration: 9, end: { offset: 1 } });
  });

  it('what follows a line moves along with it, moved together with it too', () => {
    const { clip, lines, cues } = talk();
    editAsPlayed(clip, () => moveKeys(lines, [1], 1));
    expect(lines.keys.map(key => key.time)).toEqual([2, 2]);
    expect(cues.keys[0]).toMatchObject({ time: 3, anchor: { offset: 0 } });
    editAsPlayed(clip, () => {
      moveKeys(lines, [cd + 1], 0.25);
      moveKeys(cues, [cd + 1], 0.25);
    });
    expect(lines.keys[1].anchor?.offset).toBe(0.75);
    expect(cues.keys[0].anchor?.offset).toBe(0);
  });

  it('without its line a key goes along with what the line went along with, else stays in place', () => {
    const { clip, lines, cues } = talk();
    editAsPlayed(clip, () => deleteKeys(lines, [cd]));
    expect(cues.keys[0].anchor).toEqual({ line: 'ab', edge: 'end', offset: 0.5 });
    editAsPlayed(clip, () => deleteKeys(lines, [1]));
    expect(cues.keys[0]).toEqual({ time: Number(cd.toFixed(3)), signal: 'door', args: '' });
    expect(clip.end).toBeUndefined();
    expect(clip.duration).toBeCloseTo(cd + ab + 1, 3);
  });

  it('the length of a clip that ends with a line is the offset from it', () => {
    const { clip } = talk();
    editAsPlayed(clip, draft => setClipDuration(draft, cd + ab + 2));
    expect(clip.end?.offset).toBe(2);
    expect(clip.duration).toBeCloseTo(cd + ab + 2, 3);
  });

  it('a key takes the nearest moment before it, never of a line that waits for it', () => {
    const { clip, lines } = talk();
    editAsPlayed(clip, draft => {
      const track = addEventTrack(draft);
      track.keys.push({ time: 1.4, signal: 'nod', args: '' });
      expect(followNearestLine(draft, track.keys[0])).toBe(true);
      expect(linesToFollow(draft, lines.keys[0])).toEqual([]);
      expect(followNearestLine(draft, lines.keys[0])).toBe(false);
    });
    expect(clip.tracks[2].keys[0].anchor).toEqual({ line: 'ab', edge: 'start', offset: 0.4 });
  });

  it('a renamed line keeps its followers', () => {
    const { clip, cues } = talk();
    renameLine(clip, 'lines', cd, 'xyz');
    expect(cues.keys[0].anchor).toEqual({ line: 'xyz', edge: 'start', offset: 0 });
    expect(clip.end?.line).toBe('xyz');
  });

  it('of a line said twice only the one asked for is renamed, and the first keeps the followers', () => {
    const { clip, lines, cues } = talk();
    lines.keys.push({ time: 8, line: 'cd', speaker: '' });
    renameLine(clip, 'lines', 8, 'xyz');
    expect(lines.keys.map(key => key.line)).toEqual(['ab', 'cd', 'xyz']);
    expect(cues.keys[0].anchor?.line).toBe('cd');
  });

  it('a line moved onto the old place of the one after it does not push that one out', () => {
    const { clip, lines } = talk();
    editAsPlayed(clip, () => moveKeys(lines, [1], cd - 1));
    expect(lines.keys.map(key => key.line).sort()).toEqual(['ab', 'cd']);
  });

  it('lines that wait for each other can be deleted', () => {
    const { clip, lines, cues } = talk();
    lines.keys[0].anchor = { line: 'cd', edge: 'end', offset: 0 };
    editAsPlayed(clip, () => lines.keys.splice(0));
    expect(cues.keys[0].anchor).toBeUndefined();
  });
});
