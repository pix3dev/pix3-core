import type { Vector3 } from 'three';
import { applyEasing, isKeyframeEasing, type KeyframeEasing } from '../animation/easing';
import type { PropertySchema } from '../fw/property-schema';
import { ScaleEffect } from './ScaleEffect';

export interface PopInOptions {
  /**
   * Starting fraction of the resting scale (0 = from nothing). The resting scale is the one the
   * node has when the pop starts; an axis at 0 there (a node hidden by `scale: [0, 0]` until its
   * pop) rests where it did before, at 1 the first time.
   */
  from?: number;
  /** Duration in seconds. */
  duration?: number;
  /** Easing curve; `backOut` / `elasticOut` give the springy pop. */
  easing?: KeyframeEasing;
  /** Same as {@link easing}: the name `scene.tween.to` uses for it. */
  ease?: KeyframeEasing;
}

const DEFAULT_EASING: KeyframeEasing = 'backOut';

/**
 * Spawn "pop-in": scales the node from `from`× up to the scale it has with an overshoot easing.
 * Ticked through `node.tick`, so it respects `Time.scale`. The resting scale is taken anew by
 * every pop, so a node the game has resized since pops to its new size; one started while a pop or
 * a punch still plays takes that effect's resting scale. An axis at 0 keeps the rest it had (1 at
 * first): a node pre-shrunk to nothing so it stays invisible until its pop would otherwise "pop"
 * to zero and never appear. Reusable as the `core:PopIn` preset (auto-plays on start by default)
 * or via `scene.juice.popIn(node)`.
 */
export class PopInBehavior extends ScaleEffect {
  private elapsed = 0;
  /**
   * The options of the {@link play} call playing now — for that pop only; what it omits is read
   * from the config every frame (so an inspector edit still lands). `null` for a
   * {@link trigger}ed pop, which plays the config as authored.
   */
  private playing: { from?: number; duration?: number; easing?: KeyframeEasing } | null = null;

  private readonly onTriggerSignal = (): void => {
    this.trigger();
  };

  constructor(id: string, type: string) {
    super(id, type);
    this.config = {
      from: 0,
      duration: 0.4,
      easing: DEFAULT_EASING,
      triggerEvent: '',
      playOnStart: true,
    };
  }

  static getPropertySchema(): PropertySchema {
    return {
      nodeType: 'PopInBehavior',
      properties: [
        {
          name: 'from',
          type: 'number',
          ui: {
            label: 'From Scale',
            description: 'Starting fraction of the scale the node has when the pop starts',
            group: 'Pop In',
            min: 0,
            step: 0.05,
            precision: 2,
          },
          getValue: c => PopInBehavior.num((c as PopInBehavior).config.from, 0, 0),
          setValue: (c, v) => {
            (c as PopInBehavior).config.from = PopInBehavior.num(v, 0, 0);
          },
        },
        {
          name: 'duration',
          type: 'number',
          ui: { label: 'Duration', group: 'Pop In', min: 0, step: 0.05, precision: 2, unit: 's' },
          getValue: c => PopInBehavior.num((c as PopInBehavior).config.duration, 0.4, 0),
          setValue: (c, v) => {
            (c as PopInBehavior).config.duration = PopInBehavior.num(v, 0.4, 0);
          },
        },
        {
          name: 'easing',
          type: 'select',
          ui: {
            label: 'Easing',
            group: 'Pop In',
            options: ['backOut', 'elasticOut', 'bounceOut', 'cubicOut', 'quadOut', 'linear'],
          },
          getValue: c => PopInBehavior.easingOf((c as PopInBehavior).config.easing),
          setValue: (c, v) => {
            (c as PopInBehavior).config.easing = isKeyframeEasing(v) ? v : DEFAULT_EASING;
          },
        },
        {
          name: 'triggerEvent',
          type: 'string',
          ui: {
            label: 'Trigger Event',
            description: 'Node signal that triggers the pop (empty = manual/API only)',
            group: 'Pop In',
          },
          getValue: c => (c as PopInBehavior).getTriggerEvent(),
          setValue: (c, v) => {
            (c as PopInBehavior).setTriggerEvent(v);
          },
        },
        {
          name: 'playOnStart',
          type: 'boolean',
          ui: { label: 'Play On Start', group: 'Pop In' },
          getValue: c => !!(c as PopInBehavior).config.playOnStart,
          setValue: (c, v) => {
            (c as PopInBehavior).config.playOnStart = !!v;
          },
        },
      ],
      groups: { 'Pop In': { label: 'Pop In', expanded: true } },
    };
  }

  onStart(): void {
    // The authored scale, before a script hides the node at 0 until its pop.
    if (this.node) {
      this.keepRest(this.restingScaleOf(this.node));
    }
    this.bindTrigger();
    if (this.config.playOnStart) {
      this.trigger();
    }
  }

  override onDetach(): void {
    this.unbindTrigger();
    super.onDetach();
  }

  /**
   * (Re)start the pop with `options` for this pop only — the config is never written, so an
   * omitted option is the authored config's (the defaults on a component the juice API made),
   * never a previous call's. Used by the juice API.
   */
  play(options: PopInOptions = {}): void {
    const easing = options.easing ?? options.ease;
    this.start({
      from: options.from,
      duration: options.duration,
      easing: isKeyframeEasing(easing) ? easing : undefined,
    });
  }

  /** (Re)start the pop from `from`× the resting scale with the config as authored. */
  trigger(): void {
    this.start(null);
  }

  private start(options: PopInBehavior['playing']): void {
    if (!this.node) {
      return;
    }
    this.playing = options;
    this.keepRest(this.takeScale(this.node));
    this.elapsed = 0;
    // Snap to the starting scale immediately so there is no one-frame flash at
    // full size before the first update.
    const from = this.getFrom();
    this.node.scale.set(this.baseScale.x * from, this.baseScale.y * from, this.baseScale.z * from);
  }

  onUpdate(dt: number): void {
    if (!this.active || !this.node) {
      return;
    }

    this.elapsed += dt;
    const duration = this.getDuration();
    const t = duration > 0 ? Math.min(this.elapsed / duration, 1) : 1;
    const from = this.getFrom();
    const factor = from + (1 - from) * applyEasing(this.getEasing(), t);
    this.node.scale.set(
      this.baseScale.x * factor,
      this.baseScale.y * factor,
      this.baseScale.z * factor
    );

    if (t >= 1) {
      this.node.scale.copy(this.baseScale);
      this.active = false;
    }
  }

  /** The scale to end at. An axis at 0 rests where it did before; a mirrored -1 stays mirrored. */
  private keepRest(scale: Vector3): void {
    const base = this.baseScale;
    const rest = (axis: number, before: number) => (Math.abs(axis) < 1e-6 ? before : axis);
    base.set(rest(scale.x, base.x), rest(scale.y, base.y), rest(scale.z, base.z));
  }

  private bindTrigger(): void {
    const trigger = this.getTriggerEvent();
    if (this.node && trigger) {
      this.node.connect(trigger, this, this.onTriggerSignal);
    }
  }

  private unbindTrigger(): void {
    const trigger = this.getTriggerEvent();
    if (this.node && trigger) {
      this.node.disconnect(trigger, this, this.onTriggerSignal);
    }
  }

  private getFrom(): number {
    return PopInBehavior.num(this.playing?.from ?? this.config.from, 0, 0);
  }

  private getDuration(): number {
    return PopInBehavior.num(this.playing?.duration ?? this.config.duration, 0.4, 0);
  }

  private getEasing(): KeyframeEasing {
    return PopInBehavior.easingOf(this.playing?.easing ?? this.config.easing);
  }

  private static easingOf(value: unknown): KeyframeEasing {
    return isKeyframeEasing(value) ? value : DEFAULT_EASING;
  }

  private getTriggerEvent(): string {
    return typeof this.config.triggerEvent === 'string' ? this.config.triggerEvent.trim() : '';
  }

  private setTriggerEvent(value: unknown): void {
    const wasBound = Boolean(this.node);
    if (wasBound) {
      this.unbindTrigger();
    }
    this.config.triggerEvent = typeof value === 'string' ? value.trim() : '';
    if (wasBound) {
      this.bindTrigger();
    }
  }

  private static num(value: unknown, fallback: number, min: number): number {
    const parsed = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(parsed)) {
      return fallback;
    }
    return Math.max(min, parsed);
  }
}
