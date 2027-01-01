import { Vector2 } from 'three';

import { appLifecycle, type AppLifecycleChange } from './AppLifecycle';
import type { RunDomInput } from './run-tap';

export interface InputPointerFrameEvent {
  /**
   * `'cancel'` is deliberately NOT folded into `'up'`: a pointer that was taken
   * away (finger dragged off the screen edge, `pointercancel`, an input lock or
   * the window losing focus mid-press) must not read as a completed press. They
   * used to be the same event, which is why a finger slid off the edge of the
   * screen over a button still *clicked* it.
   */
  type: 'down' | 'move' | 'up' | 'cancel';
  pointerId: number;
  x: number;
  y: number;
  /**
   * Input units per CSS px of the canvas at this event (the canvas backing scale: the device
   * pixel ratio, capped by the quality setting). `x` / `y` stay in input units — the space the
   * 2D and 3D picking, UI hit tests and `screenToWorld2D` share; divide a distance by this to get
   * CSS px (what a finger travels). Absent on an event a test builds by hand: read it as 1.
   */
  unitsPerCssPx?: number;
  /**
   * The device behind this pointer: `'mouse'`, `'touch'` or `'pen'` (the DOM `pointerType`). Lets a
   * game give the mouse its own bindings (right-drag pans, left-click acts) while a finger keeps
   * its tap/drag gestures. Absent on an event a test builds by hand: read it as `'mouse'` or
   * `'touch'` as the test means.
   */
  pointerType?: string;
  /**
   * Which button **started** this press (the DOM `button` of its `pointerdown`): 0 the primary
   * (left mouse button, a finger, a pen tip), 1 the middle, 2 the secondary (right). Every later
   * `'move'` / `'up'` / `'cancel'` of the same `pointerId` repeats it, so a gesture is classified
   * once, on `'down'`. A second mouse button pressed during a held one is not a new pointer (the
   * DOM sends no `pointerdown` for it) and does not change this. Absent on a hand-built event: 0.
   */
  button?: number;
  /**
   * Every mouse button held at this event, as the DOM `buttons` bitmask: 1 left, 2 right, 4
   * middle. Unlike {@link button} it changes during a press — a second button pressed while the
   * first is held arrives only as a `'move'` with a new mask (the DOM sends no `pointerdown` for
   * it), which is how a game lets the right button cancel a left-button drag. 0 on `'up'` /
   * `'cancel'` when nothing is held; absent on a hand-built event.
   */
  buttons?: number;
}

/**
 * One pointer that is currently down, in the same units as
 * {@link InputService.pointerPosition}.
 *
 * `isPrimary` is *ours*, not the DOM's: the primary pointer is the oldest one
 * still down (the first entry of the active-pointer map), so when the first
 * finger lifts the next one inherits the role. The DOM's `PointerEvent.isPrimary`
 * would keep pointing at a finger that is already gone.
 */
export interface PointerSnapshot {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly isPrimary: boolean;
  /** The device: `'mouse'`, `'touch'` or `'pen'` (see {@link InputPointerFrameEvent.pointerType}). */
  readonly pointerType: string;
  /** The button that started the press (see {@link InputPointerFrameEvent.button}). */
  readonly button: number;
}

/**
 * @internal The stand-in for the shared, un-addressed pointer ({@link InputService.isPointerDown} +
 * {@link InputService.pointerPosition}) while no addressed pointer is down: a mouse at rest, and the
 * tests and harnesses that write those two fields. Negative, so it is never a DOM `pointerId`.
 */
export const LEGACY_POINTER_ID = -2;

/**
 * @internal One press and the node it belongs to, settled once: before anything ticks, by what is
 * drawn on top where the pointer came down.
 */
export interface UIPress {
  /** Where the pointer came down, in input units. */
  readonly x: number;
  readonly y: number;
  /** Not another button of a mouse: those press nothing, and are still over what they are over. */
  readonly primary: boolean;
  /** What the press began on, null for the free board. Does not change once it is settled. */
  target: object | null;
  /** Who may act on it: the target, until a slide-in control or a floating stick takes it. */
  holder: object | null;
  settled: boolean;
}

/** What a press at a point (input units) would go to. */
type PressPicker = (x: number, y: number) => object | null;

/** Internal, mutable counterpart of {@link PointerSnapshot}. */
interface TrackedPointer {
  pointerId: number;
  x: number;
  y: number;
  isPrimary: boolean;
  readonly pointerType: string;
  readonly button: number;
}

export interface InputKeyFrameEvent {
  type: 'down' | 'up';
  code: string;
  key: string;
  repeat: boolean;
}

/**
 * Which keyboard modifiers were held on the wheel events of the current frame.
 * A flag is `true` when **any** wheel event accumulated this frame carried it;
 * with several events of mixed modifiers in one frame more than one flag can
 * be set (the deltas themselves are still split by {@link InputService.wheelDelta}
 * vs {@link InputService.wheelZoomDelta}).
 */
export interface WheelModifierFlags {
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
}

/** Internal, mutable counterpart of {@link WheelModifierFlags}. */
interface MutableWheelModifierFlags {
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
}

const createWheelModifierFlags = (): MutableWheelModifierFlags => ({
  ctrl: false,
  meta: false,
  shift: false,
  alt: false,
});

const clearWheelModifiers = (flags: MutableWheelModifierFlags): void => {
  flags.ctrl = false;
  flags.meta = false;
  flags.shift = false;
  flags.alt = false;
};

/** True for the wheel events a browser reports as a zoom gesture: a trackpad pinch (`ctrlKey`) or Ctrl/⌘ + wheel. */
const isZoomWheelEvent = (event: WheelEvent): boolean => event.ctrlKey || event.metaKey;

/**
 * What the game asked the input layer for during a recording window.
 *
 * Deliberately named "observed **polls**": it records only that `getAxis` /
 * `getButton` were *called* with these names — it is an **observation, not proof
 * that any input was handled**. Proof that an input did something is an assert
 * on its effect. What it does close, in one line, is the class of agent flailing
 * where the harness presses `Key_ArrowLeft` while the game only ever polls
 * `Key_KeyA` / `Key_KeyD`.
 */
export interface ObservedPollsSnapshot {
  /** Action/axis names the game polled during the window (insertion-ordered). */
  observedPolls: string[];
  /** True when the input lock is held right now — nothing reaches the game at all. */
  locked: boolean;
  /**
   * True when the lock was held at any point during the window. Separates
   * "the game is not listening for that action" from "input was frozen", which
   * look identical from an empty/short poll list.
   */
  lockedDuringWindow: boolean;
  /** True when the name cap was hit and later distinct names were dropped. */
  truncated: boolean;
}

/**
 * Cap on distinct polled names kept per window. A game that polls generated
 * names (`Key_${i}`) must not grow this set without bound; 64 is far past what
 * any real control scheme uses.
 */
const MAX_OBSERVED_POLLS = 64;

/**
 * InputService - Central hub for handling user input.
 * Manages virtual axes, buttons, and raw pointer events.
 */
export class InputService {
  private axes = new Map<string, number>();
  /** The axes a control holds pushed, and whether it did so since the last frame began. */
  private readonly heldAxes = new Map<string, boolean>();
  private buttons = new Map<string, boolean>();

  /**
   * Position of the **primary** pointer (the oldest one still down); while no
   * pointer is down it follows hover moves, as it always has. Addressed
   * per-pointer positions live in {@link getActivePointers}/{@link getPointer}.
   */
  public readonly pointerPosition = new Vector2();

  /**
   * True while **any** pointer is down — "the map is not empty", not "the primary
   * pointer is down". With one finger the two are the same sentence, which is why
   * this stayed compatible through the multi-touch migration; with two they are
   * not, and this is the reading that matches every other multi-touch API.
   *
   * It is a *summary*, not a handle: it cannot tell you which finger, or how many.
   * Anything that has to follow one finger reads the addressed API instead
   * ({@link getActivePointers}, {@link getPointer}, {@link pointerDownCount}) —
   * inside the runtime nothing polls this flag to decide ownership any more.
   *
   * Writable because it is a long-standing part of the public surface that tests
   * and harnesses assign to directly; it is a *mirror* of {@link activePointers},
   * recomputed on every pointer event, so an external write only survives until
   * the next one.
   */
  get isPointerDown(): boolean {
    return this.anyPointerDown;
  }

  set isPointerDown(value: boolean) {
    if (value !== this.anyPointerDown) this.uiPresses.delete(LEGACY_POINTER_ID);
    this.anyPointerDown = value;
  }

  private anyPointerDown = false;

  /**
   * The primary (oldest still-down) pointer, or `null` when nothing is down.
   *
   * @deprecated Multi-touch made "the" pointer ambiguous. Use the addressed API
   * ({@link getActivePointers}, {@link getPointer}, {@link pointerDownCount},
   * {@link isPointerOverUI}) — a control must follow the finger that started on
   * it, not whichever finger happens to be primary this frame. Still maintained.
   */
  public activePointerId: number | null = null;

  /**
   * Scroll wheel delta accumulated over the last frame, **excluding** zoom
   * gestures: wheel events that carry `ctrlKey` or `metaKey` (a trackpad pinch,
   * Ctrl/⌘ + wheel) go to {@link wheelZoomDelta} instead, so a game that scrolls
   * on this value does not scroll while the player pinches. Shift/Alt-modified
   * wheel events still land here (Shift + wheel is the browser's horizontal
   * scroll); read {@link wheelModifiers} to tell them apart.
   */
  public wheelDelta = new Vector2();

  /**
   * Delta of the zoom-modified wheel events of the last frame (`ctrlKey` — which
   * is how every browser reports a trackpad pinch — or `metaKey`), in the same
   * units as {@link wheelDelta}. Positive `y` is a pinch-in / wheel-down, i.e. a
   * zoom **out** by the usual convention. Zero on frames without such an event.
   */
  public wheelZoomDelta = new Vector2();

  /** Mutable backing object of {@link wheelModifiers}; declared first so the alias below sees it. */
  private readonly currentWheelModifiers = createWheelModifierFlags();

  /**
   * Modifier keys held on this frame's wheel events (see {@link WheelModifierFlags}).
   * Reset every frame; all `false` when no wheel event happened.
   */
  public readonly wheelModifiers: WheelModifierFlags = this.currentWheelModifiers;

  public pointerEvents: readonly InputPointerFrameEvent[] = [];
  /**
   * Input units per CSS px of the canvas (see {@link InputPointerFrameEvent.unitsPerCssPx}): what
   * turns a size on the player's screen into input units. Like {@link width} / {@link height} it
   * is there from `onStart` on and follows every resize, whether or not anyone has touched the
   * screen yet.
   */
  public unitsPerCssPx = 1;
  public keyEvents: readonly InputKeyFrameEvent[] = [];

  /** The canvas in input units (its backing pixels), the space {@link pointerPosition} is in. */
  public width = 0;
  public height = 0;

  private hoveredUIElements = new Set<string>();
  private hoveredUIPointers = new Set<number>();

  /**
   * Every pointer that is currently down, keyed by `pointerId`, in **press
   * order** — `Map` iteration order is insertion order, so the first entry is
   * the oldest pointer and therefore the primary one. This map is the single
   * source of truth; `isPointerDown` / `activePointerId` / `pointerPosition`
   * are derived from it.
   */
  private readonly activePointers = new Map<number, TrackedPointer>();
  /** The presses of this frame, by pointer: held ones and those that end in it. */
  private readonly uiPresses = new Map<number, UIPress>();
  private pressPicker: PressPicker | null = null;
  private readonly uiHoverTargets = new Map<
    number,
    { x: number; y: number; target: object | null }
  >();

  private readonly pendingWheelDelta = new Vector2();
  private readonly pendingWheelZoomDelta = new Vector2();
  private readonly pendingWheelModifiers = createWheelModifierFlags();
  private pendingPointerEvents: InputPointerFrameEvent[] = [];
  private pendingKeyEvents: InputKeyFrameEvent[] = [];

  private element: HTMLElement | null = null;
  private previousTouchAction: string | null = null;

  /**
   * Depth-counted input lock. While > 0 the DOM handlers early-return so the
   * whole polled-input surface (`getAxis`/`getButton`/`pointerEvents`/
   * `pointerPosition`, and every UI control that polls it) goes quiet without
   * any per-consumer change. Used by the Cutscene Director to freeze gameplay
   * input during a cinematic. Nested locks stack; only the 0→1 transition
   * clears transient state.
   */
  private lockDepth = 0;

  /** `setRunTap`: a recording hears every DOM input here. */
  private runTap: ((input: RunDomInput) => void) | null = null;
  /** Set while {@link inject} replays a pointer: its canvas fraction instead of the DOM's. */
  private injectedFraction: { x: number; y: number } | null = null;

  /**
   * Names passed to {@link getAxis}/{@link getButton} while a harness recording
   * is active, or `null` when nobody is recording — which is the normal state.
   *
   * `null` and not an always-present empty Set on purpose: the getters run from
   * every script on every tick, so the disabled cost has to be a single
   * reference check with no `Set.add`, no allocation and no growth.
   */
  private polledActions: Set<string> | null = null;
  private pollsTruncated = false;
  private lockedDuringPollWindow = false;

  /**
   * Resets frame-based input state. Should be called at the start of each frame.
   */
  beginFrame(): void {
    const canvas = this.element;
    if (
      canvas &&
      canvas instanceof HTMLCanvasElement &&
      (canvas.width !== this.width || canvas.height !== this.height)
    ) {
      this.syncElementSize();
    }
    this.uiHoverTargets.clear();
    this.hoveredUIElements.clear();
    this.hoveredUIPointers.clear();
    this.wheelDelta.copy(this.pendingWheelDelta);
    this.pendingWheelDelta.set(0, 0);
    this.wheelZoomDelta.copy(this.pendingWheelZoomDelta);
    this.pendingWheelZoomDelta.set(0, 0);
    Object.assign(this.currentWheelModifiers, this.pendingWheelModifiers);
    clearWheelModifiers(this.pendingWheelModifiers);
    this.pointerEvents = this.pendingPointerEvents;
    this.pendingPointerEvents = [];
    this.keyEvents = this.pendingKeyEvents;
    this.pendingKeyEvents = [];
    this.renewUIPresses();
    this.releaseAbandonedAxes();
  }

  /** A stick taken out of the tree, or left behind with its scene, does not tick to let go. */
  private releaseAbandonedAxes(): void {
    for (const [name, held] of this.heldAxes) {
      if (held) this.heldAxes.set(name, false);
      else this.setAxis(name, 0);
    }
  }

  /**
   * Drop the presses that are over and open one for every pointer that came down. The frame that
   * carries the `'up'` / `'cancel'` still has its press.
   */
  private renewUIPresses(): void {
    for (const pointerId of this.uiPresses.keys()) {
      const held =
        pointerId === LEGACY_POINTER_ID
          ? this.activePointers.size === 0 && this.isPointerDown
          : this.activePointers.has(pointerId);
      if (!held && !this.pointerEvents.some(event => event.pointerId === pointerId)) {
        this.uiPresses.delete(pointerId);
      }
    }
    for (const event of this.pointerEvents) {
      if (event.type !== 'down') continue;
      const primary = event.pointerType !== 'mouse' || (event.button ?? 0) === 0;
      this.openUIPress(event.pointerId, event, primary);
    }
  }

  private openUIPress(pointerId: number, at: { x: number; y: number }, primary: boolean): UIPress {
    const press = { x: at.x, y: at.y, primary, target: null, holder: null, settled: false };
    this.uiPresses.set(pointerId, press);
    return press;
  }

  /** The un-addressed pointer sends no events: its press opens when it is asked about. */
  private findUIPress(pointerId: number): UIPress | undefined {
    const press = this.uiPresses.get(pointerId);
    if (press || pointerId !== LEGACY_POINTER_ID) return press;
    if (!this.isPointerDown || this.activePointers.size > 0) return undefined;
    return this.openUIPress(LEGACY_POINTER_ID, this.pointerPosition, true);
  }

  /** @internal What a press goes to in the whole scene (the runner's pick over its roots). */
  setPressPicker(pick: PressPicker | null): void {
    this.pressPicker = pick;
  }

  /** @internal Settle whose every new press is. The runner calls it before anything ticks. */
  settleUIPresses(): void {
    this.findUIPress(LEGACY_POINTER_ID);
    for (const press of this.uiPresses.values()) this.settleUIPress(press, this.pressPicker);
  }

  private settleUIPress(press: UIPress, pick: PressPicker | null): void {
    if (press.settled || !pick) return;
    // Before the pick: a hit test that throws leaves the press to nobody, and throws once. Without
    // the runner's picker each node sees its own tree only, so "nobody" is asked again.
    press.settled = pick === this.pressPicker;
    press.target = press.holder = pick(press.x, press.y);
    if (press.target) press.settled = true;
  }

  /**
   * @internal The press of a pointer, or null when it has none. `resolve` answers what it goes to
   * where no runner has settled it (nodes ticked by hand).
   */
  uiPress(pointerId: number, resolve: PressPicker): UIPress | null {
    const press = this.findUIPress(pointerId);
    if (!press) return null;
    this.settleUIPress(press, this.pressPicker ?? resolve);
    return press;
  }

  /** @internal Take a press that no other node may act on any more; what it began on stays. */
  takeUIPress(pointerId: number, holder: object): void {
    const press = this.findUIPress(pointerId);
    if (!press) return;
    press.holder = holder;
    press.settled = true;
  }

  /** @internal Whether a new press of this pointer came down this frame. */
  startedAnew(pointerId: number): boolean {
    return this.pointerEvents.some(event => event.type === 'down' && event.pointerId === pointerId);
  }

  /**
   * @internal The `'up'` / `'cancel'` that ended a press this frame, or null: of the press `'held'`
   * since before the frame, or of the `'new'` one, when the same id (a mouse's) went down again.
   */
  pressEnd(pointerId: number, which: 'held' | 'new' = 'held'): InputPointerFrameEvent | null {
    let end: InputPointerFrameEvent | null = null;
    for (const event of this.pointerEvents) {
      if (event.pointerId !== pointerId || event.type === 'move') continue;
      if (event.type !== 'down') end = event;
      else if (which === 'held') break;
      else end = null;
    }
    return end;
  }

  /** @internal One hover hit-test per pointer position per frame, shared by all controls. */
  getUIHoverTarget(pointerId: number, x: number, y: number, resolve: PressPicker): object | null {
    const cached = this.uiHoverTargets.get(pointerId);
    if (cached && cached.x === x && cached.y === y) return cached.target;
    const target = (this.pressPicker ?? resolve)(x, y);
    this.uiHoverTargets.set(pointerId, { x, y, target });
    return target;
  }

  /**
   * Registers that a UI element is currently being hovered by a pointer: for an overlay of the
   * game's own. The built-in controls need it for pretended pointers only, a real one's press is
   * settled before they tick.
   *
   * @param id Node id of the hovered control.
   * @param pointerId Which pointer is over it. Omitted (the legacy call), it is
   *   attributed to the primary pointer if one is down — which is exactly what
   *   an un-migrated control means, since it hit-tests against
   *   {@link pointerPosition}. With nothing down (mouse hover) there is no
   *   pointer to attribute it to and only the {@link isHoveringUI} aggregate moves.
   */
  registerHover(id: string, pointerId?: number): void {
    this.hoveredUIElements.add(id);
    const attributed = pointerId ?? this.activePointerId;
    if (attributed !== null && attributed !== undefined) {
      this.hoveredUIPointers.add(attributed);
    }
  }

  /**
   * True when UI is under a pointer: while anything is down, under one of the presses where it
   * began; with nothing down, under the resting mouse.
   *
   * Aggregate over every pointer. Gating a gesture on this is what makes
   * "hold a button with one thumb, drag the stick with the other" impossible —
   * for that, ask {@link isPointerOverUI} about *your* finger.
   */
  get isHoveringUI(): boolean {
    if (this.hoveredUIElements.size > 0) return true;
    if (this.uiPresses.size > 0) {
      for (const press of this.uiPresses.values()) if (press.target) return true;
      return false;
    }
    if (!this.pressPicker) return false;
    const { x, y } = this.pointerPosition;
    return this.getUIHoverTarget(LEGACY_POINTER_ID, x, y, this.pressPicker) !== null;
  }

  /**
   * Whether the press of this pointer is the UI's: it began on a control, a list, a fixed stick or
   * a `ColorRect2D` with `blocksPointerInput`. Settled before anything ticks, so it is right on the
   * frame of the `'down'` whoever asks, and it is the same until the frame of the `'up'`, wherever
   * the finger goes. Also true where a script called {@link registerHover} for it this frame.
   */
  isPointerOverUI(pointerId: number): boolean {
    return (
      (this.uiPresses.get(pointerId)?.target ?? null) !== null ||
      this.hoveredUIPointers.has(pointerId)
    );
  }

  // -- addressed pointer access (multi-touch) ------------------------------------

  /** Every pointer currently down, in press order (index 0 is the primary one). */
  getActivePointers(): readonly PointerSnapshot[] {
    return [...this.activePointers.values()];
  }

  /** The given pointer if it is down right now, otherwise `null`. */
  getPointer(pointerId: number): PointerSnapshot | null {
    return this.activePointers.get(pointerId) ?? null;
  }

  /** How many pointers are down right now. */
  get pointerDownCount(): number {
    return this.activePointers.size;
  }

  /**
   * Acquire the input lock (depth-counted). On the 0→1 transition, force-release
   * all transient input state so nothing stays "held" behind the lock: cancel
   * (not "release" — see {@link InputPointerFrameEvent}) every pointer that is
   * down, clear `isPointerDown`/`activePointerId`, drop the `Action_Primary`
   * button and every held `Key_*` button, and empty the pending pointer/key/wheel
   * queues. Clearing the held keys is what makes gameplay
   * actually go quiet (a movement key held at lock time would otherwise keep
   * polling `true`), and it prevents a key *released* during the lock — whose
   * keyup the guards swallow — from sticking `true` after {@link unlock}. Keys
   * physically still held re-assert via OS key-repeat after unlock.
   */
  lock(): void {
    this.lockDepth += 1;
    // Remember the lock even if it is released before the window is read: an
    // empty poll list under a lock means "input was frozen", not "the game is
    // not listening", and those two demand opposite fixes.
    if (this.polledActions !== null) this.lockedDuringPollWindow = true;
    if (this.lockDepth !== 1) {
      return;
    }
    this.pendingPointerEvents = [];
    this.pendingKeyEvents = [];
    this.clearWheelState();
    // Cancel *after* emptying the queues: dropping the queued gesture is the
    // point of the lock, but a control holding a finger still has to hear that
    // the finger went away, or it stays pressed for as long as the lock lasts.
    this.cancelActivePointers(true);
    this.isPointerDown = false;
    this.activePointerId = null;
    this.setButton('Action_Primary', false);
    this.clearHeldKeyButtons();
  }

  /**
   * Drop every pointer that is down: release its capture and, when
   * `emitEvents`, queue a `'cancel'` frame event for it. Used by {@link lock},
   * {@link detach} and the window blur handler — the three ways a press can end
   * without the DOM ever delivering a `pointerup`.
   */
  private cancelActivePointers(emitEvents: boolean): void {
    for (const pointer of this.activePointers.values()) {
      this.releasePointer(pointer.pointerId);
      if (emitEvents) {
        this.pendingPointerEvents.push({
          type: 'cancel',
          pointerId: pointer.pointerId,
          x: pointer.x,
          y: pointer.y,
          unitsPerCssPx: this.unitsPerCssPx,
          pointerType: pointer.pointerType,
          button: pointer.button,
          buttons: 0,
        });
      }
    }
    this.activePointers.clear();
    this.uiHoverTargets.clear();
    this.syncDerivedPointerState();
  }

  /**
   * Release every keyboard-derived button (`Key_*`, set by {@link onKeyDown}).
   * Custom, script-set virtual buttons are left untouched — the lock only
   * silences raw DOM input.
   */
  private clearHeldKeyButtons(): void {
    for (const name of this.buttons.keys()) {
      if (name.startsWith('Key_')) {
        this.buttons.set(name, false);
      }
    }
  }

  /**
   * Release one level of the input lock (floored at 0). Input flows again once
   * the depth returns to 0.
   */
  unlock(): void {
    if (this.lockDepth > 0) {
      this.lockDepth -= 1;
    }
  }

  /** True while the input lock is held (depth > 0). */
  get isLocked(): boolean {
    return this.lockDepth > 0;
  }

  /**
   * Set a virtual axis value (e.g. from a specialized controller or script).
   * @param name Name of the axis (e.g. "Horizontal", "Vertical")
   * @param value Value typically between -1 and 1
   */
  setAxis(name: string, value: number): void {
    this.axes.set(name, value);
    this.heldAxes.delete(name);
  }

  /** @internal Set an axis that returns to 0 by itself once a whole frame goes by without this call. */
  holdAxis(name: string, value: number): void {
    this.axes.set(name, value);
    this.heldAxes.set(name, true);
  }

  /**
   * Get a virtual axis value.
   * @param name Name of the axis
   * @returns The current value of the axis, or 0 if not set
   */
  getAxis(name: string): number {
    if (this.polledActions !== null) this.recordPoll(name);
    return this.axes.get(name) || 0;
  }

  /**
   * Set a virtual button state.
   * @param name Name of the button (e.g. "Jump", "Fire")
   * @param pressed Whether the button is pressed
   */
  setButton(name: string, pressed: boolean): void {
    this.buttons.set(name, pressed);
  }

  /**
   * Get a virtual button state.
   * @param name Name of the button
   * @returns True if the button is currently pressed
   */
  getButton(name: string): boolean {
    if (this.polledActions !== null) this.recordPoll(name);
    return this.buttons.get(name) || false;
  }

  // -- harness poll observation (plan §5.1 / §6 rule 5) --------------------------

  /**
   * Start (or restart) recording which actions the game polls. Clears whatever
   * a previous window collected, so each window reports only its own calls.
   *
   * Test-harness instrumentation, not a gameplay feature: leave it off in a
   * shipped game (that is also the only state with zero cost — see
   * {@link polledActions}).
   */
  startPollRecording(): void {
    this.polledActions = new Set();
    this.pollsTruncated = false;
    this.lockedDuringPollWindow = this.lockDepth > 0;
  }

  /** Stop recording and release the accumulated names. Idempotent. */
  stopPollRecording(): void {
    this.polledActions = null;
    this.pollsTruncated = false;
    this.lockedDuringPollWindow = false;
  }

  /** True while a recording window is open. */
  get isPollRecording(): boolean {
    return this.polledActions !== null;
  }

  /** Read the window so far without disturbing it. */
  getObservedPolls(): ObservedPollsSnapshot {
    return {
      observedPolls: this.polledActions ? [...this.polledActions] : [],
      locked: this.lockDepth > 0,
      lockedDuringWindow: this.lockedDuringPollWindow || this.lockDepth > 0,
      truncated: this.pollsTruncated,
    };
  }

  /**
   * Read the window and clear it, leaving recording ON — the call a harness
   * makes between two input steps to attribute polls to the step that caused
   * them. Use {@link stopPollRecording} to end recording entirely.
   */
  takeObservedPolls(): ObservedPollsSnapshot {
    const snapshot = this.getObservedPolls();
    if (this.polledActions !== null) {
      this.polledActions.clear();
      this.pollsTruncated = false;
      this.lockedDuringPollWindow = this.lockDepth > 0;
    }
    return snapshot;
  }

  private recordPoll(name: string): void {
    const polled = this.polledActions;
    if (!polled || polled.has(name)) return;
    if (polled.size >= MAX_OBSERVED_POLLS) {
      this.pollsTruncated = true;
      return;
    }
    polled.add(name);
  }

  /**
   * Attach global event listeners to a DOM element.
   * Monitors pointer events to update raw pointer state and trigger global actions.
   * @param element The DOM element (usually canvas) to listen to
   */
  attach(element: HTMLElement): void {
    this.detach(); // detach previous if any
    this.element = element;
    this.previousTouchAction = element.style.touchAction;
    element.style.touchAction = 'none';

    this.syncElementSize();

    element.addEventListener('pointerdown', this.onPointerDown);
    element.addEventListener('pointermove', this.onPointerMove);
    element.addEventListener('pointerup', this.onPointerUp);
    element.addEventListener('pointercancel', this.onPointerCancel);
    element.addEventListener('pointerleave', this.onPointerLeave);
    element.addEventListener('wheel', this.onWheel, { passive: false });

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    // Alt-tab / app switch / OS notification: the press never gets a pointerup,
    // so without this every finger held at that moment stays down forever.
    this.hadFocus = appLifecycle.focused;
    this.disposeLifecycle = appLifecycle.subscribe(this.onLifecycleChange);

    // Prevent context menu on right click for better game experience
    element.addEventListener('contextmenu', this.onContextMenu);
  }

  /**
   * Remove global event listeners.
   */
  detach(): void {
    if (!this.element) return;

    this.element.removeEventListener('pointerdown', this.onPointerDown);
    this.element.removeEventListener('pointermove', this.onPointerMove);
    this.element.removeEventListener('pointerup', this.onPointerUp);
    this.element.removeEventListener('pointercancel', this.onPointerCancel);
    this.element.removeEventListener('pointerleave', this.onPointerLeave);
    this.element.removeEventListener('wheel', this.onWheel);
    this.element.removeEventListener('contextmenu', this.onContextMenu);

    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.disposeLifecycle?.();
    this.disposeLifecycle = null;

    // Release captures before the element goes away. No frame events: nobody is
    // left to read them and the queues are emptied right below.
    this.cancelActivePointers(false);
    this.uiPresses.clear();

    if (this.previousTouchAction !== null) {
      this.element.style.touchAction = this.previousTouchAction;
      this.previousTouchAction = null;
    }

    this.element = null;
    this.isPointerDown = false;
    this.activePointerId = null;
    this.clearWheelState();
    this.pointerEvents = [];
    this.pendingPointerEvents = [];
    this.keyEvents = [];
    this.pendingKeyEvents = [];
    this.setButton('Action_Primary', false);
    // Never leak a lock into the next scene — the InputService instance is
    // reused across play/stop cycles (a stopped cutscene must not keep the
    // next run muted). Harness poll recording goes with it, for the same
    // reason: a window that outlived its scene would attribute the next run's
    // polls to the previous one.
    this.lockDepth = 0;
    this.stopPollRecording();
  }

  private onPointerDown = (event: PointerEvent): void => {
    this.tapPointer('down', event);
    if (this.lockDepth > 0) {
      return;
    }
    // A second `pointerdown` for a pointer that is already tracked is not a real
    // gesture (only synthetic events do it) and would corrupt press order.
    if (this.activePointers.has(event.pointerId)) {
      return;
    }

    const position = this.computePointerPosition(event);
    const wasIdle = this.activePointers.size === 0;
    this.activePointers.set(event.pointerId, {
      pointerId: event.pointerId,
      x: position.x,
      y: position.y,
      isPrimary: wasIdle,
      pointerType: event.pointerType,
      button: event.button,
    });
    this.syncDerivedPointerState();
    this.pendingPointerEvents.push({
      type: 'down',
      pointerId: event.pointerId,
      x: position.x,
      y: position.y,
      unitsPerCssPx: this.unitsPerCssPx,
      pointerType: event.pointerType,
      button: event.button,
      buttons: event.buttons,
    });
    this.capturePointer(event.pointerId);

    // Global "Tap to Action": `Action_Primary` stays a single shared flag meaning
    // "at least one pointer is down", so it is raised on the 0→1 transition only
    // and released by the last pointer to leave (see `endPointer`).
    if (wasIdle) {
      this.setButton('Action_Primary', true);
    }
  };

  private onPointerMove = (event: PointerEvent): void => {
    this.tapPointer('move', event);
    if (this.lockDepth > 0) {
      return;
    }

    const tracked = this.activePointers.get(event.pointerId);
    const position = this.computePointerPosition(event);
    if (!tracked) {
      // Hover: with nothing down, the shared position follows the mouse (as it
      // always has). With something down it must not be yanked away by a
      // hovering device that is not part of the gesture.
      if (this.activePointers.size === 0) {
        this.pointerPosition.set(position.x, position.y);
      }
      return;
    }

    tracked.x = position.x;
    tracked.y = position.y;
    if (tracked.isPrimary) {
      this.pointerPosition.set(position.x, position.y);
    }
    this.pendingPointerEvents.push({
      type: 'move',
      pointerId: event.pointerId,
      x: position.x,
      y: position.y,
      unitsPerCssPx: this.unitsPerCssPx,
      pointerType: tracked.pointerType,
      button: tracked.button,
      buttons: event.buttons,
    });
  };

  private onPointerUp = (event: PointerEvent): void => {
    this.tapPointer('up', event);
    this.endPointer(event, 'up');
  };

  private onPointerCancel = (event: PointerEvent): void => {
    this.tapPointer('cancel', event);
    this.endPointer(event, 'cancel');
  };

  /**
   * `pointerleave` for a pointer that is down means the gesture left the canvas
   * (finger dragged off the edge of the screen — constant on mobile), which is a
   * cancellation, not a completed tap. For an untracked pointer it is just the
   * mouse leaving the element: nothing to end.
   */
  private onPointerLeave = (event: PointerEvent): void => {
    // Recorded only when it ends a press: the mouse leaving the canvas is not an input.
    if (this.activePointers.has(event.pointerId)) this.tapPointer('cancel', event);
    this.endPointer(event, 'cancel');
  };

  private disposeLifecycle: (() => void) | null = null;
  private hadFocus = true;

  /** Focus lost or the app sent to the background (also `bot.background`): drop held pointers. */
  private onLifecycleChange = (change: AppLifecycleChange): void => {
    const lostFocus = this.hadFocus && !appLifecycle.focused;
    this.hadFocus = appLifecycle.focused;
    if (!lostFocus && !(change.stateChanged && change.state === 'background')) return;
    if (this.activePointers.size === 0) {
      return;
    }
    this.cancelActivePointers(true);
    this.setButton('Action_Primary', false);
  };

  private endPointer(event: PointerEvent, type: 'up' | 'cancel'): void {
    if (this.lockDepth > 0) {
      return;
    }
    const tracked = this.activePointers.get(event.pointerId);
    if (!tracked) {
      return;
    }

    const position = this.computePointerPosition(event);
    if (tracked.isPrimary) {
      this.pointerPosition.set(position.x, position.y);
    }
    this.activePointers.delete(event.pointerId);
    // Promotes the next-oldest pointer to primary (and re-points
    // `pointerPosition` at it) when the primary is the one that just left.
    this.syncDerivedPointerState();
    this.pendingPointerEvents.push({
      type,
      pointerId: event.pointerId,
      x: position.x,
      y: position.y,
      unitsPerCssPx: this.unitsPerCssPx,
      pointerType: tracked.pointerType,
      button: tracked.button,
      buttons: event.buttons,
    });
    this.releasePointer(event.pointerId);

    if (this.activePointers.size === 0) {
      this.setButton('Action_Primary', false);
    }
  }

  /**
   * Re-derive the shared, non-addressed state from the pointer map: which
   * pointer is primary, `isPointerDown`, `activePointerId` and — while anything
   * is down — `pointerPosition`. With the map empty the position is left where
   * it was, so a mouse keeps its last known spot after a click, as before.
   *
   * The three derived values answer three different questions on purpose, and
   * only one of them is about "the" pointer:
   *
   * - `isPointerDown` — **any** finger (map size), see its docs;
   * - `activePointerId` — the primary one, `@deprecated` but still maintained;
   * - `pointerPosition` — the primary one's position, because a single `Vector2`
   *   can only ever hold one finger's coordinates. Everything that needs another
   *   finger's position asks {@link getPointer} for it.
   */
  private syncDerivedPointerState(): void {
    let primary: TrackedPointer | null = null;
    for (const pointer of this.activePointers.values()) {
      const isPrimary = primary === null;
      pointer.isPrimary = isPrimary;
      if (isPrimary) primary = pointer;
    }
    this.isPointerDown = this.activePointers.size > 0;
    this.activePointerId = primary ? primary.pointerId : null;
    if (primary) {
      this.pointerPosition.set(primary.x, primary.y);
    }
  }

  /**
   * Pointer capture is best-effort. Real user gestures always have a live pointer, but synthetic
   * PointerEvents (automation, tests, or an agent harness driving the canvas) do not, so the DOM
   * throws `NotFoundError: No active pointer with the given id` — which would otherwise surface
   * as an uncaught runtime error during play. Capture failing is harmless: pointer tracking still
   * works from the event stream; capture only keeps events flowing during an out-of-bounds drag.
   */
  private capturePointer(pointerId: number): void {
    try {
      this.element?.setPointerCapture?.(pointerId);
    } catch {
      // No live pointer (synthetic event) — safe to ignore.
    }
  }

  private releasePointer(pointerId: number): void {
    try {
      this.element?.releasePointerCapture?.(pointerId);
    } catch {
      // Capture was never established or already released — safe to ignore.
    }
  }

  private onContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  private onWheel = (event: WheelEvent): void => {
    this.runTap?.({
      kind: 'wheel',
      dx: event.deltaX,
      dy: event.deltaY,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      shift: event.shiftKey,
      alt: event.altKey,
    });
    // Still swallow the gesture while locked (the page must not scroll behind
    // a cutscene), but accumulate nothing. Unconditional on purpose: it is also
    // what stops a Ctrl/⌘ + wheel or trackpad pinch from zooming the page
    // instead of the game (the listener is registered `passive: false`).
    event.preventDefault();
    if (this.lockDepth > 0) {
      return;
    }
    // Zoom gestures are routed away from `wheelDelta` so nothing scrolls while
    // the player pinches; everything else (plain, Shift, Alt) scrolls as before.
    const target = isZoomWheelEvent(event) ? this.pendingWheelZoomDelta : this.pendingWheelDelta;
    target.x += event.deltaX;
    target.y += event.deltaY;
    const modifiers = this.pendingWheelModifiers;
    if (event.ctrlKey) modifiers.ctrl = true;
    if (event.metaKey) modifiers.meta = true;
    if (event.shiftKey) modifiers.shift = true;
    if (event.altKey) modifiers.alt = true;
  };

  /** Zero every current and pending wheel value (lock / detach). */
  private clearWheelState(): void {
    this.wheelDelta.set(0, 0);
    this.pendingWheelDelta.set(0, 0);
    this.wheelZoomDelta.set(0, 0);
    this.pendingWheelZoomDelta.set(0, 0);
    clearWheelModifiers(this.currentWheelModifiers);
    clearWheelModifiers(this.pendingWheelModifiers);
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    this.tapKey('down', event);
    if (this.lockDepth > 0) {
      return;
    }
    this.setButton(`Key_${event.code}`, true);
    this.setButton(`Key_${event.key.toUpperCase()}`, true);
    this.pendingKeyEvents.push({
      type: 'down',
      code: event.code,
      key: event.key,
      repeat: event.repeat,
    });
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    this.tapKey('up', event);
    if (this.lockDepth > 0) {
      return;
    }
    this.setButton(`Key_${event.code}`, false);
    this.setButton(`Key_${event.key.toUpperCase()}`, false);
    this.pendingKeyEvents.push({
      type: 'up',
      code: event.code,
      key: event.key,
      repeat: event.repeat,
    });
  };

  /**
   * Event coordinates in input units (and a refresh of `width`/`height`).
   *
   * Does not touch {@link pointerPosition}: with several pointers alive, only
   * the caller knows whether this event belongs to the primary one.
   */
  private computePointerPosition(event: PointerEvent): { x: number; y: number } {
    const rect = this.syncElementSize();
    // An injected input is a fraction of the canvas: this canvas's size, whatever the recording's.
    const injected = this.injectedFraction;
    if (injected) return { x: injected.x * this.width, y: injected.y * this.height };
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      // The page has hidden the canvas: a finger lifts off it where it was.
      const { x, y } = this.activePointers.get(event.pointerId) ?? this.pointerPosition;
      return { x, y };
    }
    return {
      x: ((event.clientX - rect.left) * this.width) / rect.width,
      y: ((event.clientY - rect.top) * this.height) / rect.height,
    };
  }

  /**
   * Take the element's size: `width` / `height` (input units) and {@link unitsPerCssPx}. Every
   * pointer event does, and so does a frame that finds the canvas resized. Returns the element's
   * CSS rect. While the page hides the canvas the last size stands, as it does while detached
   * (null, or a rect without a size).
   */
  syncElementSize(): DOMRect | null {
    if (!this.element) return null;
    const rect = this.element.getBoundingClientRect();
    const { width, height } = this.getInputDimensions();
    if (width <= 0 || height <= 0) return null;
    this.width = width;
    this.height = height;
    if (rect.width > 0) this.takeUnits(width / rect.width);
    return rect;
  }

  /** The pixel ratio may change in play: what rests on the screen stays there, in the new units. */
  private takeUnits(unitsPerCssPx: number): void {
    const change = unitsPerCssPx / this.unitsPerCssPx;
    this.unitsPerCssPx = unitsPerCssPx;
    if (change === 1) return;
    const events = this.pendingPointerEvents;
    for (const point of [this.pointerPosition, ...this.activePointers.values(), ...events]) {
      point.x *= change;
      point.y *= change;
    }
    for (const event of events) event.unitsPerCssPx = unitsPerCssPx;
  }

  /** Where the event is, as a fraction of the canvas (an injected input carries its own). */
  private pointerFraction(event: PointerEvent, rect: DOMRect): { x: number; y: number } {
    if (this.injectedFraction) return this.injectedFraction;
    return {
      x: (event.clientX - rect.left) / (rect.width > 0 ? rect.width : 1),
      y: (event.clientY - rect.top) / (rect.height > 0 ? rect.height : 1),
    };
  }

  private tapPointer(type: 'down' | 'move' | 'up' | 'cancel', event: PointerEvent): void {
    if (!this.runTap || !this.element) return;
    const at = this.pointerFraction(event, this.element.getBoundingClientRect());
    this.runTap({
      kind: 'pointer',
      type,
      id: event.pointerId,
      x: at.x,
      y: at.y,
      pointerType: event.pointerType,
      button: event.button,
      buttons: event.buttons,
    });
  }

  private tapKey(type: 'down' | 'up', event: KeyboardEvent): void {
    this.runTap?.({ kind: 'key', type, code: event.code, key: event.key, repeat: event.repeat });
  }

  /** @internal The runner's run tape (`SceneRunner.setRunTap`): every DOM input as it arrives. */
  setRunTap(tap: ((input: RunDomInput) => void) | null): void {
    this.runTap = tap;
  }

  /**
   * Feed one input as if the DOM had delivered it to the canvas — a replay, or a host without a
   * DOM (`SceneRunner.injectRunInput`). Ignored while nothing is attached, as a real event would be.
   */
  inject(input: RunDomInput): void {
    if (!this.element) return;
    if (input.kind === 'key') {
      const event = { code: input.code, key: input.key, repeat: input.repeat } as KeyboardEvent;
      if (input.type === 'down') this.onKeyDown(event);
      else this.onKeyUp(event);
      return;
    }
    if (input.kind === 'wheel') {
      this.onWheel({
        deltaX: input.dx,
        deltaY: input.dy,
        ctrlKey: input.ctrl,
        metaKey: input.meta,
        shiftKey: input.shift,
        altKey: input.alt,
        preventDefault: () => {},
      } as WheelEvent);
      return;
    }
    const event = {
      pointerId: input.id,
      clientX: 0,
      clientY: 0,
      pointerType: input.pointerType,
      button: input.button,
      buttons: input.buttons,
    } as PointerEvent;
    this.injectedFraction = { x: input.x, y: input.y };
    try {
      if (input.type === 'down') this.onPointerDown(event);
      else if (input.type === 'move') this.onPointerMove(event);
      else if (input.type === 'up') this.onPointerUp(event);
      else this.onPointerCancel(event);
    } finally {
      this.injectedFraction = null;
    }
  }

  private getInputDimensions(): { width: number; height: number } {
    if (!this.element) {
      return { width: 0, height: 0 };
    }

    if (this.element instanceof HTMLCanvasElement) {
      const canvasWidth = this.element.width;
      const canvasHeight = this.element.height;
      if (canvasWidth > 0 && canvasHeight > 0) {
        return { width: canvasWidth, height: canvasHeight };
      }
    }

    const rect = this.element.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }
}
