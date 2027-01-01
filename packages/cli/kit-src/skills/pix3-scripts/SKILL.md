---
name: pix3-scripts
description: How to write a Pix3 game script (scripts/*.ts, `export class X extends Script`, attached as `user:X`) — lifecycle, the required getPropertySchema, config, node lookup, signals, transforms, spawning, input, juice/tweens/audio, 2D physics, scene changes, the app lifecycle and back button (scene.app), the save (scene.storage), haptics, analytics, portal ads (platform), the built-in core:* components and their config keys (reference.md), and the traps that compile clean and break at runtime. Use BEFORE writing or editing any file in scripts/ or attaching a `core:*` component.
---

<!-- Pix3 agent kit {{version}} -->

# Writing a script

Everything here is exported from `@pix3/runtime`; use it directly instead of searching for
it. Import only from `@pix3/runtime`, `three`, and other files under the scripts root
(`scripts/` or `src/scripts/`, relative paths — they are bundled together). `pix3 check` type-checks every script
against the runtime's declarations (`.pix3/types/`, or your `node_modules` when the project
has its own `tsconfig.json`); your editor sees the same types through the root `tsconfig.json`.

`reference.md` beside this file has the rest of the API (wheel and multi-touch input, the full 2D
physics surface, `registerGameDebug`, cutscenes, multiplayer), the capability catalog and
**every `core:` component with its config keys and defaults** — reach for a built-in before
writing a script for the same effect.

## Shape (copy this)

```ts
import { Script, configNumber, configString, type NodeBase, type PropertySchema } from '@pix3/runtime';

export class Combo extends Script {
  private count = 0;
  private sinceLastHit = Infinity;
  private source: NodeBase | null = null;
  private readonly onScoredSignal = (...args: unknown[]): void => this.onScored(Number(args[0]) || 0);

  constructor(id: string, type: string) {
    super(id, type);
    // Defaults. A scene's `config:` block is merged over these, key by key.
    this.config = {
      sourceNode: 'game-root',
      windowSec: 1.2,
    };
  }

  // REQUIRED. A class without a static getPropertySchema() is not registered as a
  // component, and `user:Combo` in the scene stays pending forever.
  static getPropertySchema(): PropertySchema {
    return {
      nodeType: 'Combo',
      properties: [
        // One line per config key: (key, label, fallback, inspector hints).
        configString('sourceNode', 'Source Node', 'game-root', { group: 'Combo' }),
        configNumber('windowSec', 'Window (s)', 1.2, { group: 'Combo', min: 0.1, max: 10, step: 0.1 }),
      ],
      groups: { Combo: { label: 'Combo', expanded: true } },
    };
  }

  onStart(): void {
    this.source = this.findNode(String(this.config.sourceNode ?? ''));
    if (!this.source) {
      console.warn(`[Combo] Source node "${this.config.sourceNode}" not found.`);
      return;
    }
    this.source.connect('touch-scored', this, this.onScoredSignal);
  }

  onUpdate(dt: number): void {
    if (!this.scene) return; // editor previews may run without a scene
    this.sinceLastHit += dt;
  }

  onDetach(): void {
    // The 'touch-scored' handler on the source node is auto-disconnected (target === this).
    this.source = null;
    super.onDetach();
  }

  private onScored(_amount: number): void {
    const windowSec = Number(this.config.windowSec) || 1.2;
    this.count = this.sinceLastHit <= windowSec ? this.count + 1 : 1;
    this.sinceLastHit = 0;
    this.node?.emit('combo-changed', this.count); // a new signal for a new mechanic
  }
}
```

- Attach in a scene as `type: user:<ExportedClassName>` (here `user:Combo`). The id is the
  exported class name, not the file name — keep them equal.
- Every `config` key you want editable in the inspector gets one schema entry. The helpers
  write it in one line and coerce the scene's value: `configNumber(key, label, fallback,
  { group, min, max, step, slider })` (clamped), `configString(key, label, fallback, hints,
  'node'?)`, `configBoolean`, `configColor`, `configSelect(key, label, options, fallback)`.
  Anything else is a full entry: `name` (= the config key), `type` (`vector2` `vector3`
  `object` …), `ui` (`label`, `group`, …), `getValue`, `setValue` — `setValue` is what the
  loader calls with the scene's value; clamp and coerce there.
- Inspector tuning (drag, arrows, label wiggle) changes a value every frame: a cosmetic one (colour,
  uniform, opacity, material, transform) updates live objects in place; only a structural one (geometry
  size, count) rebuilds — key the rebuild on those alone. `{ wiggle: false }`: structural or play-only values.
- One mechanic = one script — most land at 70–200 lines; a board or level manager runs longer,
  so split pure rules (matching, scoring, generation) into a plain module beside it (no
  `extends Script`) that a Node test can import. Tunable numbers go into `config`, not into
  constants: the human tunes them in the inspector.
- Name methods after intent (`startGame()`, `restart()`, `addCombo()`), not after widgets.

## Lifecycle

`onAttach(node)` → `onStart()` (first frame, scene loaded) → `onUpdate(dt)` every frame
(`dt` = scaled seconds; frozen during hitstop) → `onDetach()`. Parent components start
before children's: a rules script on the root that drives a child's script (`board.newBoard()`)
does it in **`onReady()`** — called once at the end of the first frame, after every component
that started that frame ran `onStart` (its own first `onUpdate` has already run). Removed and
added again, a component starts again.

## Members of a Script

- `this.node` — the owner node. `this.config` — the merged config.
- `this.scene` — `SceneService`; may be `undefined` in editor previews, guard it.
- `this.input` — `InputService`; typed optional (unset in editor previews), so guard it like
  `this.scene`: `const input = this.input; if (!input) return;`.
- `this.findNode(query)` — id, name or slash path → `NodeBase | null`; the id of a prefab or
  overlay instance (`result` in `- id: result, instance: …`) finds that instance's root. A query
  that finds nothing warns once in the console (`[pix3] scene.findNode("…") found no node`).
  `NodeBase` has no 2D
  fields (`opacity`, `width`, `zIndex`): narrow first — `if (n instanceof Node2D) n.opacity = 0.5`,
  or `instanceof Sprite2D` / `Label2D` for theirs (`getNode<T>(q)` casts without checking).
  `this.getNode(query)` — same, throws when missing.
- Another script on a node: `import { Other } from './Other'; node.getComponent(Other)` —
  pass the **class**, never the `'user:Other'` string.

## Nodes

- Transforms are three.js objects, **mutate, never assign**: `node.position.set(x, y, 0)`,
  `node.position.x += dx`, `node.rotation.z = radians`, `node.scale.set(s, s, 1)`.
  `node.position = …` throws at runtime.
- 2D space: design pixels, origin centre, X right, **Y up**. YAML rotation is degrees;
  `rotation.z` is radians.
- `visible`, `name`, `nodeId` (the scene id; `id` is three.js's number), `children`,
  `parentNode`, `findById(nodeId)`, `findByName(name)`,
  `adoptChild(child)`, `queueFree()` (safe inside `onUpdate`), `getComponent(Class)`,
  `addComponent(c)`, `removeComponent(c)`.
- 2D node props as fields: `width`, `height`, `opacity`, `zIndex`, `blendMode`. Assigning
  `width`/`height` resizes the drawn mesh on `Sprite2D`, `ColorRect2D`, `Button2D`, `Label2D`,
  `Group2D` … (the same setter the inspector uses). One trap that looks like "it did not resize":
  a `Sprite2D` created without `width`/`height` takes the natural size of its first texture when that
  loads, and draws a later one in the same box — set both, or set them after the load.
  `Label2D.setText(text)`; `Bar2D.maxValue`, `Bar2D.setValue(v)`; `Slider2D.value`,
  `Checkbox2D.checked`. Check types with `instanceof Label2D` (import the class).
- **Assigning a display property redraws immediately** — no `setText` / `updateLabel` call
  needed: `label.label = 'x2'`, `label.labelColor = '#ff3355'`, `label.labelFontSize`,
  `label.glowStrength = 2` (clamped 0..4), `glowColor`, `outlineWidth`, `width`, `height` all
  repaint on assignment, exactly as an inspector edit does. `setText(text)` is the same as
  `label = text` plus clearing a bound `labelKey` (localization) and restarting the typewriter.
- Create at runtime with the YAML property names, then parent it:
  `const r = new ColorRect2D({ id: 'flash', width: 100, height: 100, color: '#ffffff' }); parent.adoptChild(r);`
  (also `Sprite2D({ id, texturePath: 'res://sprites/gem.svg', width, height })`, `Group2D`,
  `Label2D({ id, label, labelFontSize, labelColor })`). A file a node names loads by itself: on
  `adoptChild`, and when you assign another in play — `sprite.texturePath = 'res://…'` (another model: another node).
  Without a `name` a node is named by its `id`: give a readable one (`gem-3-5`), the runtime tree shows it.
- A board whose pieces must not draw outside it (new gems falling in from above): put them
  under a `Group2D` with `clipChildren: true` sized to the board.

## Signals

- `node.emit('name', ...args)`, `node.connect('name', this, handler)`,
  `node.disconnect('name', this, handler)`. Every handler connected with `this` as the target
  is **auto-disconnected on detach, like own-node signals** — including ones on another node
  (`gameRoot.connect('score', this, this.onScore)`). Window listeners, store subscriptions and
  timers are still yours to clean up in `onDetach` ("Hosting an existing game", below). Keep the
  handler in a field (no `.bind(this)`) so an early manual `disconnect` gets the same function.
- UI controls (`Button2D`, `Slider2D`, `Checkbox2D`, `InventorySlot2D`) emit `pressed` (touch
  went down inside), `released`, `click` (down and up inside — a completed tap),
  `pointerdown`, `pointerup`; `Checkbox2D` also `toggled`; `Label2D` emits
  `typewriter-complete`. Wire game buttons to `pressed` (instant); `click` can be
  cancelled by sliding off — use it for menus, web pages and anything costly (purchases):
  `button.connect('click', this, this.onBuy)`.
- What a button does or what an icon means goes in a hover tooltip, not on the screen:
  `core:Tooltip` (`config: { text: 'Probe: explore a zone' }` in the scene, or
  `node.addComponent(TooltipBehavior.create('…'))` on a node a script builds). The node needs a
  `width`/`height`; hover only, a touch never opens one. Look: `TooltipBehavior.style` once.
- Scripts talk through signals on a shared node such as `game-root` (`score-changed`,
  `lives-changed`, `game-won`, `game-lost`, …). Listen to the ones that exist; add new signal
  names for new mechanics; never rename existing ones.

## `this.scene`

- Lookup: `findNode(q)`, `findNodeById`, `findNodeByName`, `findNodeByPath`,
  `getRootNodes()`, `getViewportInfo()` (the screen in CSS px), `isPortrait()`.
- Pointer in 2D world space: `scene.screenToWorld2D(event)` for a `pointerEvents` entry (works
  for a tap that went down and up in one frame; `null` only when no scene is running);
  `scene.getPointer2DWorldPosition()` → `Vector2 | null` for the primary finger now.
- Spawn: `const n = await scene.instantiate('res://scenes/prefabs/x.pix3scene', { parent, instanceId })`
  (`parent` = node | query; prefab = a scene file with one root). Despawn: `n.queueFree()`.
  **What the designer sees:** a board a script spawns is empty in the editor's viewport outside
  Play. Split a board in two: the **backing cells** (the tiles that never move) are authored in
  the scene as instances of a cell prefab, so the designer sees and moves the grid. Do not type
  them: `npx pix3 grid scenes/main.pix3scene --parent cells --prefab res://scenes/prefabs/cell.pix3scene
  --rows 8 --cols 8 --checker '{"texture":{"type":"texture","url":"res://sprites/cell-b.svg"}}'` writes
  `cell-0-0` … `cell-7-7` (step = the prefab's size, or `--step`; row 0 on top; `--replace` rewrites
  them after a change); the **pieces** (gems that are matched, fall and refill) are spawned by the
  script into a separate `Group2D` above the cells (`clipChildren: true`), never into the cell nodes. It
  places a piece by the cells' positions (or the same `cell × size` formula); taps land on the cell rect.
- Scene change: `await scene.changeScene('res://scenes/menu.pix3scene', { transition: 'fade' | 'none', durationSec: 0.3, onLoaded })`
  (`durationSec` is each of fade-out and fade-in). State that must survive it is an autoload:
  `scene.getAutoload(GameState)` (recipe: `pix3-scene-format/project-files.md` → "An autoload").
- Wait in game time: `await this.scene.wait(0.25)` (scaled — hitstop stretches it; resolves
  `'cancelled'` if the scene stops, so check before touching nodes). No `setTimeout`: it runs on
  through pause and hitstop and outlives the scene.
- Time: `scene.time.hitstop(ms)` — no options; only on a contact START, never per frame.
  `scene.time.slowMotion(scale, { durationMs, blendMs })` — both real-time ms; no `durationMs`
  = until `scene.time.reset()`.
- Juice — call it in the same handler as the mechanic (the contact frame: damage, effects and
  sound together). Scale it to the event; the numbers are starting points, not laws:

  | Event                            | Effects                                                                                               | `haptics.play`        |
  | -------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------- |
  | pickup, tap                      | `sfx` + `popIn` / `punchScale`                                                                        | `selection` / `light` |
  | hit                              | `sfx('hit')` + `hitFlash` + `burst` ~14 sparks + `shake` ~6 px, 0.2–0.35 s; a blow + `hitstop(40–70)` | `medium`              |
  | big impact (a death, a boss hit) | + `hitstop` up to 150 + `flash`                                                                       | `heavy`               |
  | win / refused action             | `sfx('win')` / `sfx('deny')`                                                                          | `success` / `warning` |

  `hitstop` in ms; px scale like the defaults below. `shake`, `hitFlash`, `flash` play through the
  hitstop; `burst`, `punchScale`, `popIn` after it. Juice is brief and returns to rest; it never
  delays input or the simulation. More is not better — heavy juice reads as "too much" and makes
  players dizzy; when in doubt, less. Five hits with a 230 ms hitstop are a second of frozen game.
  Knockback (a velocity from the attacker, slowed by friction, not a fixed distance) is your code.
  Put each effect's number in the script's config (`getPropertySchema`) so it can be zeroed and
  compared; add effects one at a time. Every option is optional; defaults shown; a call's options
  are for that call only (an omitted one is the default, never your previous call's). Sizes and speeds are **design px** (the
`viewportBaseSize` space); the defaults below are for a 540-px short side and grow with yours —
×2 on a 1080×1920 design — while a value you pass is used as given. Note the three transform effects take
  `duration` (seconds), **not** `durationSec`:
  - `scene.juice.shake(target, { amplitude: 8, frequency: 24, duration: 0.35, decay: 1.5, direction })` —
    `amplitude` in the node's units (px in 2D), `duration: 0` = until stopped, `direction`
    (radians) = along the blow only; a weaker shake than the playing one is ignored. A screen shake is
    `shake('camera2d')`: the active `Camera2D`, or — in the 2D starter, which has none — its
    `design-area` (the HUD and the game; the background stays still).
  - `punchScale(target, { amount: 0.3, duration: 0.35, vibrato: 3, axis: 'all' })` — `amount` 0.3 = +30%;
    squash & stretch = `axis: 'y'`, −0.25 landing / 0.25 jump (width compensates; about the origin).
  - `hitFlash(target, { color: '#ffffff', durationSec: 0.06, amount: 1 })` — a `Sprite2D` /
    `AnimatedSprite2D` / `Button2D` / `GeometryMesh` turns flat colour, alpha kept (authored
    `core:flash` restored after). Nothing to warm up: the first flash of a kind of node compiles its
    shader once per session, in that call; later hits, on any node of that kind, compile nothing.
  - `popIn(target, { from: 0, duration: 0.4, ease: 'backOut' })` — `from` = start fraction of the node's resting scale: its scale when the pop starts, so set a new size first, then pop (an axis at 0 rests at its last resting scale, 1 the first time: a node kept at `scale: [0, 0]` until its pop appears at full size). `easing` is accepted too.
  - `flash({ color: '#ffffff', intensity: 1, durationSec: 0.2 })` — full-screen, no target; runs on
    the game's unscaled time (plays through a hitstop, stops with a pause).
  - `burst(anchor, { count: 14, speed: 260, spread: 2π, direction: π/2, lifeSec: 0.5, color | colors, sizePx: 10, gravityY: -600, fadeOut: true, additive: false, zIndex })` (angles in radians; `additive: true` is the neon look for a dark background — over bright sprites it burns to white; the sparks come from `scene.random`, so a seeded run repeats them).
  - `floatText('+25', { at, color: '#ffffff', fontSizePx: 28, fontFamily: 'Arial', fontWeight, outlineWidth: 0, outlineColor: '#000000', driftPx: 60, durationSec: 0.8, glow, glowStrength: 1.5, zIndex })`
    — over busy art give it `fontWeight: 900, outlineWidth: 4`.

  **Where an effect appears** (`anchor` / `at`): a node (its origin), a node id or name, a point
  `{ x, y }` in **2D world space** (the 2D root's: origin at the screen centre, Y up), or a point
  in a **node's own space** `{ x, y, in: 'board' }` — the space that node's children are positioned
  in. A board cell's centre is `{ x: cellX, y: cellY, in: 'board' }`; computed in the board's
  space but passed as a world point it lands beside the cell whenever the board's parent is not
  at the origin (the starter's `design-area` moves into the safe area on a phone with a notch).
  Bursts and float text draw above everything in their layer (`zIndex` 1000 by default — pass a
  lower one to put an effect under something); a trail keeps 0, under the thing it follows. A
  `scenes/ui/` overlay with a `CanvasLayer2D` root is a layer of its own, drawn above them; in a
  3D game, which has no 2D root, a bare point goes to the last overlay on screen.
  - `trail(node, { lifeSec: 0.35, widthPx: 14, color | colors, additive: true, zIndex, maxPoints: 48 })` → `trail.stop()`.

  `target` = node | query | `'camera'` | `'camera2d'`; `anchor` = node | query | `{ x, y }` — pass
  the node itself to burst at it; a world point of a node is `node.getWorldPosition(new Vector3())`
  (`Vector3` from `three`).
- Tweens: `scene.tween.to(node, { x, y, position: { x, y }, scale, rotation, opacity, width, height }, { durationSec: 0.3, ease: 'cubicOut', delaySec: 0, yoyo: false, repeat: 0, onUpdate, onComplete })`
  → `{ cancel(), finished, isRunning }` (`rotation` in radians, `repeat: -1` = forever, `ease` =
  any easing name: `linear`, `quadOut`, `cubicInOut`, `backOut`, `elasticOut`, … — a variable
  holding one is typed `KeyframeEasing`, imported from `@pix3/runtime`);
  `fadeIn(node, sec)` and `crossFade(a, b, sec)` — no options; `fadeOut(node, sec, { hide: true })`;
  `killAll(target?)` — **without a target it kills every tween of the scene**, a result card's
  fade included; pass the board's node to reset only its own. Default `sec` = 0.3. Prefer these over hand-lerping.
- Timing (starting points): answer input within ~100 ms — an anticipation never delays it. UI
  transitions 150–300 ms, a big panel or modal up to ~500 ms (`popIn`'s 0.4 s `backOut` is a game
  object's overshoot, not a UI transition). Entering = an `…Out` ease (`backOut` for a pop),
  leaving = an `…In` ease, `linear` only for loops and progress. Stagger 20–50 ms an item, the
  whole sequence ≤ ~500 ms (the stars on a result card). One star per transition; the rest is
  background. A character controller is your code (the engine has none): full speed in ~0.1 s,
  coyote time ~0.1 s, jump buffer ~0.12 s, a released jump halves the upward speed once.
- Audio with no asset: `scene.audio.sfx('tap' | 'score' | 'bounce' | 'explosion' | 'powerup' | 'win' | 'lose' | 'laser' | 'tick' | 'deny' | 'hit', { volume: 1, pitch: 1, pitchVariation: 0 })`
  (`deny`: a short low two-tone buzz for a wrong move or a refused swap; `lose` ends a round;
  `hit`: click + thump + ring, with `pitchVariation: 0.06`);
  a file: `await scene.audio.play('res://audio/hit.ogg', { bus: 'sfx' | 'music' | 'voice' | 'master', volume, loop, playbackRate, pan, pitchVariation: 0, volumeVariation: 0 })`.
  Every request (these two, `AudioPlayer`, `core:PlaySound`) is journaled even when nothing is
  audible: `scene.audio.requested()` → `{ total, last: [{ sound, frame }] }`, and a run reports it
  as `sounds` (`pix3 play`, `pix3_game_run`).
  Every sound you add is an entry in `design/sounds.json` in the same change, a stand-in
  (`pix3 sfx coin`) too; takes come from `pix3 sound gen --all`, the human picks by ear — recipe:
  `pix3-scene-format/project-files.md` → "The game's sounds". `scene.audio.sfx()` has no file for
  the lab to replace: a quick try, not a sound that stays.
  A tool's click is no user gesture, so the bridge cannot prove a sound audible: report "code path
  verified, audibility not" and ask the human to listen.
- Cutscenes, spoken lines, subtitles: `pix3-scene-format/project-files.md` → "Add a cutscene"; talk with answers → "Add a conversation".
- Overlap queries without physics response: `scene.collision2d.overlapPoint(x, y, group?)`,
  `overlapCircle(x, y, r, group?)`, `overlapRect(cx, cy, w, h, group?)`, `raycast(…)` over
  nodes carrying `core:Hitbox2D` (tappers, collectors, dodgers).
- 2D physics with response: `core:PhysicsBody2D` + `core:Collider2D` on the same node;
  `scene.physics2d.getBody(node)` → `setVelocity`, `applyImpulse`, `teleport`. Never
  hand-write a 2D solver, never import rapier for 2D. (A game that already runs its own
  solver keeps it — do not add engine physics on top of it.)
- App switch and back button: `this.scene.app.onBackground(this, () => save())`,
  `onForeground(this, ({ awayMs }) => …)`, `pushBack(this, () => { closePopup(); return true; })`
  → `pop()` when the popup closes. The engine pauses the game while it is hidden and caps a
  tick's `dt` at 0.1 s; never listen to `visibilitychange` / `popstate` yourself. A native shell
  calls `window.__pix3Back()` and `window.__pix3SetInsets(t, r, b, l)`.
- Reduced motion: `this.scene.app.reducedMotion` (the system's `prefers-reduced-motion`, or
  `scene.app.setReducedMotion(on | null)` from your settings toggle). The engine already shakes a
  quarter as far, skips `flash`, halves `hitFlash`; tweens are yours — skip a decorative one when it is true.
  `pix3 play --reduced-motion` checks the game that way.
- Save: `this.scene.storage` — `get('best', 0)` (a copy: change it, then `set` it back),
  `set('best', 12)`, `remove`, `clear`; values are JSON. It is read before the first `onStart`
  and written a moment after each change and when the app goes to the background — never call
  `localStorage` yourself. `await flush()` → `{ ok, error? }` before something that may close the
  page (a store link); `export()` / `import(json)` for a "transfer save" screen. A save shape that
  changes between releases: register `scene.storage.migrate(1, 2, data => ({ …data, gems: 0 }))`
  in an autoload's `onAttach` (before anything reads). Test a returning player with
  `pix3 play --storage '{"version":2,"data":{"best":40}}'` (or a file; `--storage memory` = a new
  player); the real save is untouched. A native shell / portal cloud save:
  `setStorageAdapter({ read(key), write(key, snapshot) })` before `startGame` (merging a cloud
  snapshot with the local one is the adapter's job, in `read` — `pix3-mobile` → "A cloud save").
- Touch feedback: `this.scene.haptics.play('light')` — kinds `selection` / `light` / `medium` /
  `heavy` / `success` / `warning` / `error`; which event gets which kind is your game's table
  (start from the Juice table). Buzz on every touch the player caused — even one kind for all
  beats none — in the same handler as its picture: a buzz out of sync reads as no buzz.
  Different materials, different kinds (a soft paddle `light`, a hard wall `heavy`); a fading
  `vibrate([…])` after a springy hit, a short pulse just before something appears; never imitate
  realism or ease in/out. A pulse no heavier than one under 60 ms ago is dropped (a burst of hits
  is one buzz). Raw `vibrate(30)` / `vibrate([20, 40, 20])` / `stop()`; `setEnabled(false)` for
  the player's settings toggle; `available`. A quiet `false` where nothing buzzes (desktop, iOS Safari, a hidden tab) —
  iOS needs a native shell that calls `setHapticsAdapter({ play(kind), vibrate(pattern) })`
  (Capacitor Haptics, `pix3-mobile`); never `navigator.vibrate` directly. Every call shows in the
  run report (`haptics` of `pix3 smoke --json` / `pix3 play --json`) with its frame, buzz or not.
- Intents: `scene.commands.register('name', handler, { description })`, `dispatch(name)`. A
  handler that cannot do it (a swap that matches nothing) returns `false`: `dispatch` — and a
  bot's `bot.command()` — answers `false`.
  Register one per game and publish state with `registerGameDebug` from one rules script —
  when you add a mechanic, add its field to that snapshot instead of registering a second one.
  **Test-only intents** (`place-special`, `set-moves`) go behind `if (import.meta.env.DEV)` and are
  named `test.…`: dev (Play included) and `pix3 smoke` have them, the build drops them. A short
  round or a set target needs no command at all — `pix3 play --config` / `pix3 smoke --config`
  override the component's config for one run (`pix3-verify`).
- Randomness: **`this.scene.random`**, not `Math.random` — `next()`, `int(min, max)`,
  `range(min, max)`, `pick(list)`, `shuffle(list)`, `fork('fx')` (an independent stream for
  cosmetics, so a particle does not change the board). A run seeded with `--seed N` (`pix3 play`,
  `pix3 smoke`, `pix3_play {run: {seed}}`) then replays the same board and spawns; `Math.random`
  cannot be seeded.

## Analytics (`this.scene.analytics`)

`this.scene.analytics.track('level_complete', { level, moves })` — events with a name and flat
props; `setUserProps({ cohort })`. Where they go is a sink the game adds once, in an autoload or
`src/main.ts`: `scene.analytics.addSink({ track: e => vendor.logEvent(e.name, e.props),
setUserProps: p => vendor.identify(p), flush: () => vendor.flush() })` — events tracked before it
wait (up to 500) and arrive in order; a throwing sink never breaks the game; sinks are flushed when
the app goes to the background. `defineEvents(['level_start', 'level_complete'])` once makes a
typo'd name warn. Check what a run tracked: `pix3 smoke --json` / `pix3 play --json` → `analytics`
(names, props, frames) — no sink needed.

## Ads, level events, web pages (`platform`)

`import { platform } from '@pix3/runtime'` — a module, not `this.scene`. A rewarded ad:

```ts
const { outcome } = await platform.showRewarded('revive', { onReward: () => this.revive() });
// 'closed' | 'skipped' | 'unavailable' — the reward is onReward (at most once, maybe before the
// close), never the outcome. Hide the button when the answer is 'unavailable'.
```

`platform.showInterstitial('level-end')` the same without a reward; `platform.levelStart(id)` /
`levelComplete(id, result)` tell the portal. The engine pauses the game (time, audio) for the show
and resumes it before the promise resolves; a scene change during the show ends it
`'unavailable'` and drops its reward; a second call during a show is `'unavailable'`. Never pause
or mute around a show yourself. Without an adapter the dev page shows a placeholder sheet and a
build answers `'unavailable'`. Test every branch: `pix3 play --ads reward` / `skip` /
`unavailable`, or a list by show order (`--ads reward,unavailable`); `pix3 smoke --ads …` the same.

**A web page** (the rules, a privacy text): `await platform.openPage('rules.html')` on a control's `click`,
never `window.open` — `public/rules.html` beside the game, or a full `https://` address. `'opened'`: a tab.
`'replaced'`: no tab may open here (a portal's frame), so your page took the game's place, the save written:
give it a link that calls `history.back()`, shown when `history.length > 1`. `'blocked'`: tell the player.

**A portal adapter in 30 lines** — one file of the game (`src/portal.ts`), imported by
`src/main.ts` before `startGame`. The SDK names below are a made-up portal; map yours:

```ts
import { setPlatformAdapter, type AdShow } from '@pix3/runtime';

interface PortalSdk {
  showAd(kind: 'rewarded' | 'midgame', callbacks: {
    onStart(): void; onReward(): void; onClose(): void; onError(e: unknown): void;
  }): void;
  gameplayStart(level: string): void;
  gameplayStop(level: string, result: unknown): void;
}

const sdk = (globalThis as { PortalSDK?: PortalSdk }).PortalSDK;

const show = (kind: 'rewarded' | 'midgame') => (ad: AdShow) =>
  sdk!.showAd(kind, {
    onStart: () => ad.started(),
    onReward: () => ad.rewarded(),
    onClose: () => ad.closed(),
    onError: error => ad.failed(error),
  });

if (sdk) {
  setPlatformAdapter({
    showRewarded: show('rewarded'),
    showInterstitial: show('midgame'),
    levelStart: id => sdk.gameplayStart(id),
    levelComplete: (id, result) => sdk.gameplayStop(id, result),
  });
}
```

Call the `AdShow` signals as the SDK reports them — in any order, any number of times; the engine
keeps the first that counts (a reward after the close is ignored, no close in 60 s is
`'unavailable'`). A `showAd` that throws or rejects is `'unavailable'`.

## `this.input`

- Per frame: `input.pointerEvents` → `{ type: 'down' | 'move' | 'up' | 'cancel', pointerId, x, y, pointerType, button }[]`
  (`cancel` is not a tap; `x, y` in canvas units, `input.unitsPerCssPx` to a CSS px — `scene.screenToWorld2D(event)` for world;
  `pointerType` `'mouse' | 'touch' | 'pen'`, `button` the one that started the press: 0 left/finger,
  2 right — for mouse-only bindings such as right-drag to pan; `buttons` the held mask now, 1 left
  2 right 4 middle: a right press during a left drag is only a `move` whose mask gained 2);
  `input.keyEvents`.
- Taps and swipes without the bookkeeping: `private readonly gestures = new GestureTracker()`
  (from `@pix3/runtime`; `{ swipeMinPx: 24, tapSlopPx: 12, maxTapMs: 500, maxTapFrames: 3 }` — a
  press released within `maxTapMs` OR `maxTapFrames` frames is a tap, so a slow headless page does
  not turn a bot's tap into a hold; call `update` every frame), then in `onUpdate`
  `for (const g of this.gestures.update(this.input?.pointerEvents ?? [], this.scene))` →
  `{ type: 'tap', at }` or `{ type: 'swipe', direction: 'left'|'right'|'up'|'down', from, to }`
  (world units; a swipe fires once, as the finger crosses the threshold — a match-3 swap — and a
  drag is never also a tap). Thresholds are CSS px at any pixel ratio. A press that began on UI
  (a button over the board, a list, a modal's `blocksPointerInput` backdrop) is skipped — the
  button's tap is not also a board tap (`ignoreUI: false` to get every press).
- Polled: `input.isPointerDown`, `input.pointerPosition` (canvas space — use
  `scene.getPointer2DWorldPosition()` for world), `input.getButton(name)`,
  `input.getAxis(name)`, `input.isPointerOverUI(pointerId)` (this press began on UI: known on its `'down'`).
- Keys held: `input.getButton('Key_ArrowLeft')`, `getButton('Key_D')` — `Key_` + the
  `KeyboardEvent.code` (the form player controllers use). In `input.keyEvents`
  compare `event.code` (`'KeyW'`, `'ArrowUp'`, `'Space'`) — case-sensitive.

## Hosting an existing game

- **Use the game's own channel.** Before wiring a script, find how the game talks:
  `grep -rn "CustomEvent\|dispatchEvent\|addEventListener\|subscribe(\|EventTarget\|emit(" src scripts`.
  Window `CustomEvent`s, an `EventTarget` bus or a store with `subscribe()` are common; node
  signals are only one option. Import the game's bus/store module with a relative path from
  your script.
- **`onDetach` cleans up node signals only** (any node, as long as the target is `this`).
  Everything else you register must be undone by hand, or each play/stop in the editor leaks
  one more listener:

  ```ts
  private readonly onScore = (e: Event): void => { /* (e as CustomEvent).detail */ };
  private unsubscribe: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  onStart(): void {
    window.addEventListener('score-changed', this.onScore);
    this.unsubscribe = store.subscribe(() => { /* … */ }); // the game's own store; keep what it returns
  }

  onDetach(): void {
    window.removeEventListener('score-changed', this.onScore);
    this.unsubscribe?.();
    if (this.timer !== null) clearInterval(this.timer);
    super.onDetach();
  }
  ```
- **Prefer the game's own feedback helpers.** When the game's camera controller writes the
  camera's position every frame, `scene.juice.shake('camera')` / `core:Shake` on that 3D camera
  (or on any node the game positions itself) is overwritten every frame and never shows. Use the
  game's own shake (`grep -rn "shake" src scripts`) when it has one; the same goes for its own
  sound and tween helpers.

## Traps (compile clean, break at runtime)

- Assigning `position` / `rotation` / `scale` throws. Mutate them.
- A component that throws in `onStart` / `onUpdate` is **auto-disabled** and the game keeps
  running — the thing just freezes. Guard lookups (`if (!node) { console.warn(...); return; }`).
  `pix3_errors` right after starting play (or `pix3 smoke`'s `E_SMOKE_SCRIPT`) shows the throw —
  read it before judging anything else.
- `as any` on `this.node` hides exactly the error above, and from `pix3 check`. Use
  `instanceof` narrowing.
- Hitstop every frame of an overlap freezes the game — edge-trigger it.
- A hidden `UIControl2D` takes no input; `onUpdate` still runs on hidden nodes.
- `getComponent('user:X')` is wrong — pass the class.
- `event.key` depends on the layout and on Shift — match `event.code`.
- **Moves the wrong way** (sideways, backwards) is a math bug, and flipping signs does not
  converge. With world +Y up, `rotation.z` turns the node's local +Y (its nose) to
  `(-sin θ, cos θ)`: forward is `vx = -Math.sin(rot) * speed`, `vy = Math.cos(rot) * speed`, and
  aiming the nose along `(dx, dy)` is `rotation.z = Math.atan2(-dx, dy)`.
- **A button does nothing**: something must `connect` to its signal (`pressed` / `click`) on the
  node id the scene really has — check the id in `pix3 tree`, then that the script carrying the
  handler is attached and `enabled`.
- Ending a run belongs to the one script that owns the rules: call it; do not show the result
  overlay from a second place.
- A parent's `onStart` that calls a child's script finds it not started yet: use `onReady()`.
- Scripts reach the engine only through `@pix3/runtime`'s public exports; anything the
  declarations do not show is not part of the contract.
