/**
 * AnimationPlayer script component (`core:AnimationPlayer`).
 *
 * Plays keyframe animation clips authored in the editor timeline on the host
 * node and its descendants. Clip data lives in `config.animations` (see
 * `keyframe-types.ts`) and therefore serializes with the scene.
 *
 * Signals emitted on the host node:
 * - `animation_started` (clipName)
 * - `animation_finished` (clipName) — emitted when a non-looping clip reaches
 *   its end during playback, and by {@link AnimationPlayerBehavior.finish} for
 *   both looping and non-looping clips (used by the Cutscene Director on skip).
 * - `line_started` / `line_finished` (line, speaker) — a line of a dialogue track. The line is also
 *   heard (`voices` of the locale table) and shown (`scene.subtitles`) with nothing connected.
 *
 * The sounds of a clip are its own: `pause`, `stop`, `finish` and `seek` silence them, `resume` and
 * `seek` go on from the middle of whatever sounds at that moment. A clip that plays to its end lets
 * the last sounds ring out.
 */

import type { AudioBusName, AudioPlayback } from '../core/AudioService';
import { Script } from '../core/ScriptComponent';
import type { PropertySchema } from '../fw/property-schema';
import type { NodeBase } from '../nodes/NodeBase';
import {
  applyClipAtTime,
  collectAudioKeysInRange,
  collectEventKeysInRange,
  createClipBindings,
  fireEventKey,
  shotAt,
  type ClipBinding,
} from './clip-evaluator';
import {
  resolveClipTimeline,
  spokenSeconds,
  type ClipTimeline,
  type TimedLine,
} from './clip-timeline';
import {
  createEmptyAnimationSet,
  findKeyframeClip,
  normalizeKeyframeAnimationSet,
  type KeyframeAnimationSet,
  type KeyframeClip,
} from './keyframe-types';

/** A sound a clip started: loading, or playing. */
interface ClipSound {
  /** The dialogue track it speaks for; null — a key of an audio track. */
  readonly trackId: string | null;
  playback: AudioPlayback | null;
  silenced: boolean;
}

/** A line being said, and how to take its subtitle off. */
interface SpokenLine {
  readonly line: TimedLine;
  readonly hide: () => void;
}

export class AnimationPlayerBehavior extends Script {
  private cachedSet: KeyframeAnimationSet | null = null;
  private activeClipName: string | null = null;
  private binding: ClipBinding | null = null;
  private time = 0;
  private playing = false;
  private paused = false;
  /** Fire audio keys at exactly t=0 on the first update after play(). */
  private pendingStartAudio = false;
  private missingTargetsWarned = false;
  /** The active clip with its times worked out for the locale it was started in. */
  private timeline: ClipTimeline | null = null;
  private readonly sounds = new Set<ClipSound>();
  /** The line being said on each dialogue track. */
  private readonly spoken = new Map<string, SpokenLine>();
  /** The camera this player shows the scene through now. */
  private shotCamera: NodeBase | null = null;

  constructor(id: string, type: string) {
    super(id, type);
    this.config = {
      autoplay: '',
      speed: 1,
      animations: createEmptyAnimationSet(),
    };
  }

  static getPropertySchema(): PropertySchema {
    return {
      nodeType: 'AnimationPlayerBehavior',
      properties: [
        {
          name: 'autoplay',
          type: 'string',
          ui: {
            label: 'Autoplay Clip',
            description: 'Clip name to play automatically on start (empty = none)',
            group: 'Animation',
          },
          getValue: component => (component as AnimationPlayerBehavior).getAutoplay(),
          setValue: (component, value) => {
            (component as AnimationPlayerBehavior).config.autoplay =
              typeof value === 'string' ? value.trim() : '';
          },
        },
        {
          name: 'speed',
          type: 'number',
          ui: {
            label: 'Speed',
            description: 'Playback speed multiplier',
            group: 'Animation',
            min: 0,
            step: 0.1,
            precision: 2,
          },
          getValue: component => (component as AnimationPlayerBehavior).getSpeed(),
          setValue: (component, value) => {
            const num = typeof value === 'number' ? value : Number(value);
            (component as AnimationPlayerBehavior).config.speed = Number.isFinite(num)
              ? Math.max(0, num)
              : 1;
          },
        },
        {
          // Hidden from the inspector (edited via the Animation timeline panel).
          // Declaring it here gives free normalization when scenes load,
          // because SceneLoader re-applies config values through setValue.
          name: 'animations',
          type: 'object',
          ui: {
            label: 'Animations',
            group: 'Animation',
            hidden: true,
          },
          getValue: component => (component as AnimationPlayerBehavior).getAnimationSet(),
          setValue: (component, value) => {
            const player = component as AnimationPlayerBehavior;
            player.config.animations = normalizeKeyframeAnimationSet(value);
            player.invalidateBindings();
          },
        },
      ],
      groups: {
        Animation: {
          label: 'Animation',
          expanded: true,
        },
      },
    };
  }

  onStart(): void {
    this.warmUpAudio();
    const autoplay = this.getAutoplay();
    if (autoplay.length > 0) {
      this.play(autoplay);
    }
  }

  onUpdate(dt: number): void {
    if (!this.playing || this.paused) {
      return;
    }

    const clip = this.getActiveClip();
    if (!clip) {
      this.playing = false;
      return;
    }

    const binding = this.ensureBinding(clip);
    const includeStart = this.pendingStartAudio;
    this.pendingStartAudio = false;

    const prev = this.time;
    let next = prev + dt * this.getSpeed();

    if (next >= clip.duration) {
      if (clip.loop && clip.duration > 0) {
        this.fireTimeWindow(binding, prev, clip.duration, includeStart);
        next = next % clip.duration;
        this.time = next;
        applyClipAtTime(binding, next);
        this.fireTimeWindow(binding, 0, next, true);
        this.followClip(true, true);
      } else {
        this.fireTimeWindow(binding, prev, clip.duration, includeStart);
        this.time = clip.duration;
        applyClipAtTime(binding, clip.duration);
        this.playing = false;
        this.followClip();
        this.node?.emit('animation_finished', clip.name);
        return;
      }
      return;
    }

    this.time = next;
    applyClipAtTime(binding, next);
    this.fireTimeWindow(binding, prev, next, includeStart);
    this.followClip();
  }

  override onDetach(): void {
    this.playing = false;
    this.paused = false;
    this.followClip();
    this.silence(sound => sound.trackId !== null);
    this.binding = null;
    super.onDetach();
  }

  /**
   * Start playing a clip. Without an argument, plays the autoplay clip or the
   * first clip in the set. Returns false when no matching clip exists.
   */
  play(clipName?: string): boolean {
    const set = this.getAnimationSet();
    const requested = clipName ?? (this.getAutoplay() || undefined);
    const clip = findKeyframeClip(set, requested) ?? (requested ? null : (set.clips[0] ?? null));
    if (!clip) {
      return false;
    }

    // Of the clip before, somebody's words stop; its other sounds ring out.
    this.playing = false;
    this.followClip();
    this.silence(sound => sound.trackId !== null);
    this.sounds.clear();

    this.activeClipName = clip.name;
    this.binding = null;
    this.timeline = null;
    this.time = 0;
    this.playing = true;
    this.paused = false;
    this.pendingStartAudio = true;
    this.node?.emit('animation_started', clip.name);
    return true;
  }

  /** Halt playback and its sounds. The current pose is kept as-is (Godot-style). */
  stop(): void {
    const wasPlaying = this.playing;
    this.playing = false;
    this.paused = false;
    this.pendingStartAudio = false;
    if (!wasPlaying) return;
    this.silence();
    this.followClip();
  }

  /**
   * Immediately complete the active clip: silence it, fire every event key between the
   * current time and the clip's end (unless `fireRemainingKeys` is false), snap
   * to the end pose, stop, and emit `animation_finished`. This is what lets the
   * Cutscene Director "skip" without silently dropping state-changing event keys
   * authored near the end of a cinematic ("spawn boss", "unlock door") — which a
   * plain {@link seek} would lose, since seek only applies value tracks.
   *
   * The sounds that were still to come are not played: they would all sound at once.
   *
   * A looping clip has no "end", so this degrades to a plain stop + emit.
   * A no-op when not currently playing.
   */
  finish(fireRemainingKeys = true): void {
    if (!this.playing) {
      return;
    }

    const clip = this.getActiveClip();
    if (!clip) {
      this.stop();
      return;
    }

    if (clip.loop) {
      // No end to fast-forward to — just stop and signal completion.
      this.stop();
      this.node?.emit('animation_finished', clip.name);
      return;
    }

    const binding = this.ensureBinding(clip);
    this.silence();
    if (fireRemainingKeys) {
      this.fireEvents(binding, this.time, clip.duration, this.pendingStartAudio);
    }
    this.pendingStartAudio = false;
    this.time = clip.duration;
    applyClipAtTime(binding, clip.duration);
    this.playing = false;
    this.paused = false;
    this.followClip();
    this.node?.emit('animation_finished', clip.name);
  }

  /** Hold the clip and its sounds; a line being said stays on the screen. */
  pause(): void {
    if (this.playing && !this.paused) {
      this.paused = true;
      this.silence();
    }
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.soundFromPlayhead();
  }

  /**
   * Jump ahead as if everything on the way had happened: its events fire, its sounds and lines do
   * not (for looking at a cutscene from the middle). Back, it is a {@link seek}.
   */
  fastForward(time: number): void {
    const clip = this.getActiveClip();
    if (!clip || !this.playing) return;
    const to = Math.min(Math.max(0, time), clip.duration);
    const binding = this.ensureBinding(clip);
    if (to > this.time) this.fireEvents(binding, this.time, to, this.pendingStartAudio);
    // A handler may have ended it.
    if (!this.playing || this.binding !== binding) return;
    this.pendingStartAudio = false;
    this.seek(to);
  }

  /** Jump to a time within the active clip and (by default) apply the pose. */
  seek(time: number, apply = true): void {
    const clip = this.getActiveClip();
    if (!clip) {
      return;
    }
    this.time = Math.min(Math.max(0, time), clip.duration);
    if (apply) {
      applyClipAtTime(this.ensureBinding(clip), this.time);
    }
    if (!this.playing) return;
    this.silence();
    this.followClip(false);
    if (!this.paused) this.soundFromPlayhead();
  }

  /** The lines of the active clip at their times (a clip without lines: none). */
  get lines(): readonly TimedLine[] {
    this.getActiveClip();
    return this.timeline?.lines ?? [];
  }

  get currentTime(): number {
    return this.time;
  }

  get duration(): number {
    return this.getActiveClip()?.duration ?? 0;
  }

  get isPlaying(): boolean {
    return this.playing && !this.paused;
  }

  get isPaused(): boolean {
    return this.playing && this.paused;
  }

  get currentClipName(): string | null {
    return this.activeClipName;
  }

  /** The normalized animation set (cached until invalidateBindings). */
  getAnimationSet(): KeyframeAnimationSet {
    if (!this.cachedSet) {
      this.cachedSet = normalizeKeyframeAnimationSet(this.config.animations);
    }
    return this.cachedSet;
  }

  /**
   * Drop cached clip data and target bindings. The editor calls this after
   * mutating `config.animations` or after structural scene changes.
   */
  invalidateBindings(): void {
    this.cachedSet = null;
    this.binding = null;
    this.timeline = null;
    this.missingTargetsWarned = false;
  }

  private getActiveClip(): KeyframeClip | null {
    if (!this.activeClipName) {
      return null;
    }
    if (!this.timeline) {
      const clip = findKeyframeClip(this.getAnimationSet(), this.activeClipName);
      if (!clip) return null;
      const localization = this.scene?.localization ?? null;
      this.timeline = resolveClipTimeline(clip, line => spokenSeconds(localization, line));
      for (const { kind, line } of this.timeline.problems) {
        console.warn(
          `[AnimationPlayer] Clip "${clip.name}": a key is anchored to the line "${line}", which ${
            kind === 'cycle' ? 'waits for that key itself' : 'the clip does not have'
          }; it stays at its own time.`
        );
      }
      this.warmUpVoices(this.timeline.lines);
    }
    return this.timeline.clip;
  }

  private ensureBinding(clip: KeyframeClip): ClipBinding {
    if (!this.binding || this.binding.clip !== clip) {
      const host = this.node;
      if (!host) {
        return {
          clip,
          entries: [],
          audioTracks: [],
          eventEntries: [],
          shotEntries: [],
          missingTargets: [],
        };
      }
      this.binding = createClipBindings(host, clip);
      if (this.binding.missingTargets.length > 0 && !this.missingTargetsWarned) {
        this.missingTargetsWarned = true;
        console.warn(
          `[AnimationPlayer] Clip "${clip.name}" has unresolved tracks on node "${host.name}":`,
          this.binding.missingTargets
        );
      }
    }
    return this.binding;
  }

  /**
   * Fire all time-window keys (audio + events) crossed while advancing from
   * `from` to `to`. Audio and events share identical windowing so that keys on
   * either kind of track fire exactly once per crossing, including loop wraps.
   */
  private fireTimeWindow(
    binding: ClipBinding,
    from: number,
    to: number,
    includeStart: boolean
  ): void {
    for (const track of binding.audioTracks) {
      const keys = collectAudioKeysInRange(track, from, to, {
        wrapDuration: binding.clip.duration,
        includeStart,
      });
      for (const key of keys) {
        this.startSound(key.audioPath, { volume: key.volume });
      }
    }
    this.fireEvents(binding, from, to, includeStart);
  }

  private fireEvents(binding: ClipBinding, from: number, to: number, includeStart: boolean): void {
    for (const entry of binding.eventEntries) {
      const keys = collectEventKeysInRange(entry.track, from, to, {
        wrapDuration: binding.clip.duration,
        includeStart,
      });
      for (const key of keys) {
        fireEventKey(entry.node, key);
      }
    }
  }

  // ── Lines, shots and sounds ───────────────────────────────────────────────

  /**
   * Bring what lasts — the lines being said and the camera of the shot — to the playhead. Worked out
   * from the time alone, so a seek, a skip and a stop need nothing of their own. `wrapped`: a loop
   * began anew, and its lines are said again.
   */
  private followClip(aloud = true, wrapped = false): void {
    const { time } = this;
    const timeline = this.playing ? this.timeline : null;
    this.followShot();
    if (this.spoken.size === 0 && !timeline?.lines.length) return;

    // The last line begun on a track is the one it says; the line it cut in on does not come back.
    const now = new Map<string, TimedLine>();
    for (const line of timeline?.lines ?? []) {
      if (line.start <= time) now.set(line.trackId, line);
    }
    for (const [trackId, line] of now) if (time >= line.end) now.delete(trackId);

    const ended: TimedLine[] = [];
    for (const [trackId, { line, hide }] of [...this.spoken]) {
      if (!wrapped && now.get(trackId) === line) continue;
      this.spoken.delete(trackId);
      hide();
      ended.push(line);
    }
    for (const { line, speaker } of ended) this.node?.emit('line_finished', line, speaker);
    for (const line of now.values()) {
      // A handler of a signal may have stopped the clip, moved it or started another.
      if (!this.playing || this.timeline !== timeline || this.time !== time) return;
      if (this.spoken.has(line.trackId)) continue;
      const hide = this.scene?.subtitles.show(line.line, line.speaker) ?? (() => undefined);
      this.spoken.set(line.trackId, { line, hide });
      if (aloud) this.speak(line);
      this.node?.emit('line_started', line.line, line.speaker);
    }
  }

  private followShot(): void {
    const shot = this.playing && this.binding ? shotAt(this.binding, this.time) : null;
    const camera = shot?.camera ?? null;
    if (camera === this.shotCamera) return;
    this.shotCamera = camera;
    this.scene?.setShot(this, camera, shot?.blend ?? 0);
  }

  /** Say a line from where the playhead is in it, in place of what its track said before. */
  private speak({ trackId, line, start }: TimedLine): void {
    this.silence(sound => sound.trackId === trackId);
    const voice = this.scene?.localization.trVoice(line);
    if (!voice) return;
    this.scene?.audio.noteRequest(voice.file);
    this.startSound(voice.file, { trackId, bus: 'voice', since: start });
  }

  /** Everything that sounds at this moment, from its middle: after a pause or a seek. */
  private soundFromPlayhead(): void {
    for (const { line } of this.spoken.values()) this.speak(line);
    for (const { enabled, keys } of this.binding?.audioTracks ?? []) {
      if (!enabled) continue;
      for (const { time, audioPath, volume } of keys) {
        // Keys at the start of a clip not updated yet are still to be fired.
        if (time < this.time || (time === this.time && !this.pendingStartAudio)) {
          this.startSound(audioPath, { volume, since: time });
        }
      }
    }
  }

  private silence(which: (sound: ClipSound) => boolean = () => true): void {
    for (const sound of [...this.sounds]) {
      if (!which(sound)) continue;
      sound.silenced = true;
      this.sounds.delete(sound);
      sound.playback?.stop();
    }
  }

  /** `since`: when in the clip the sound began, to come in at the playhead; without it — at its start. */
  private startSound(
    path: string,
    options: { volume?: number; bus?: AudioBusName; trackId?: string; since?: number }
  ): void {
    const { scene } = this;
    const assetLoader = scene?.getAssetLoader();
    if (!scene || !assetLoader || !scene.getAudioService() || path.length === 0) return;
    const sound: ClipSound = { trackId: options.trackId ?? null, playback: null, silenced: false };
    this.sounds.add(sound);
    void this.playSound(sound, path, options).catch(error => {
      this.sounds.delete(sound);
      console.warn(`[AnimationPlayer] Failed to play audio "${path}":`, error);
    });
  }

  private async playSound(
    sound: ClipSound,
    path: string,
    { volume, bus, since }: { volume?: number; bus?: AudioBusName; since?: number }
  ): Promise<void> {
    const assetLoader = this.scene?.getAssetLoader();
    const buffer = await assetLoader?.loadAudio(path);
    // Asked after the load: the scene or the clip may have stopped.
    const audio = this.scene?.getAudioService();
    if (!buffer || !audio || sound.silenced) {
      this.sounds.delete(sound);
      return;
    }
    const speed = this.getSpeed() || 1;
    // A line lasts its recording in the time of the clip, so it is said as fast as the clip goes;
    // other sounds keep their pitch.
    const voice = sound.trackId !== null;
    const offset = since === undefined ? 0 : Math.max(0, (this.time - since) / (voice ? 1 : speed));
    if (offset > 0 && offset >= buffer.duration) {
      this.sounds.delete(sound);
      return;
    }
    const playback = audio.play(buffer, {
      resourcePath: path,
      sizeBytes: assetLoader?.getAudioMetadata(path)?.sizeBytes,
      volume,
      ...(bus ? { bus } : {}),
      ...(voice && speed !== 1 ? { playbackRate: speed } : {}),
      // A frame's worth is the start.
      ...(offset > 0.05 ? { offset } : {}),
    });
    sound.playback = playback;
    void playback?.ended?.then(() => this.sounds.delete(sound));
  }

  private warmUpVoices(lines: readonly TimedLine[]): void {
    const assetLoader = this.scene?.getAssetLoader();
    if (!assetLoader || !this.scene?.getAudioService()) return;
    for (const { line } of lines) {
      const file = this.scene.localization.trVoice(line)?.file;
      // A file that does not load is reported when its line comes.
      if (file) void assetLoader.loadAudio(file).catch(() => undefined);
    }
  }

  private warmUpAudio(): void {
    const assetLoader = this.scene?.getAssetLoader();
    if (!assetLoader) {
      return;
    }
    const paths = new Set<string>();
    for (const clip of this.getAnimationSet().clips) {
      for (const track of clip.tracks) {
        if (track.kind !== 'audio') {
          continue;
        }
        for (const key of track.keys) {
          if (key.audioPath.length > 0) {
            paths.add(key.audioPath);
          }
        }
      }
    }
    for (const path of paths) {
      void assetLoader.loadAudio(path).catch(error => {
        console.warn(`[AnimationPlayer] Failed to preload audio "${path}":`, error);
      });
    }
  }

  private getAutoplay(): string {
    const value = this.config.autoplay;
    return typeof value === 'string' ? value.trim() : '';
  }

  private getSpeed(): number {
    const value = this.config.speed;
    const num = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(num) && num >= 0 ? num : 1;
  }
}
