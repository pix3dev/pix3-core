# TODO

Open items with no active plan. A finished plan's follow-ups land here; an item that grows a plan
moves to its own file.

- **C1 dogfood** (gate P1, `.plans/pix3-core.md` §G.2): the remaining scenarios in Codex,
  plus the "Not yet" list in `CLAUDE.md` → Status.
- **Codex skill discovery**: `pix3 kit` installs skills only under `.claude/skills/`; Codex reads
  `.agents/skills/`. Change `packages/cli/src/kit/generate.ts` + `kit --migrate`.
- **Upstream**: a `pix3project.yaml` fingerprint ahead of the three.js row in
  gamedev-skills/awesome-gamedev-agent-skills' router (owner's call — external PR).
- **itch.io note**: `build: 'zip'` → `butler push`, five lines in the kit, if anyone ships there.

From `.plans/done/jam-takeaways.md` (2026-11-21):

- **On a real device, in a Capacitor shell (iOS and Android)** — none of it was run on hardware:
  `window.__pix3SetInsets` and `window.__pix3Back` from the shell (the kit's `pix3-mobile`
  `src/shell.ts`), haptics through Capacitor Haptics and Android's `navigator.vibrate`,
  `visibilitychange` / `pagehide` firing in the shell's WebView on home / lock, the save through
  Preferences surviving a kill. The player's shell hooks have no spec (`player/index.ts` imports
  `virtual:pix3/*`); an e2e row would cover them.
- **Dead AudioContext on iOS**: after a lock / unlock or a call iOS can hand back a context whose
  `state` is `running` and whose clock does not advance. `AudioService` resumes on foreground and
  on a touch but does not detect that; detect by `currentTime` not moving across a foreground and
  rebuild the context. Reproduce on a device first.
- **`--check-determinism` in Chrome**: the number of realtime ticks before the bot starts drifts
  (206–215), so a snapshot that carries a tick count is "not same-twice". Start the bot on a fixed
  tick (or the first fixed-step tick) instead of teaching the CLI which path to ignore.
- **Replay gaps**: a resize is recorded but not replayed; the page's locale is not replayed in
  Chrome (Node does); a node whose position its `layout` owns is re-laid out at render, which Node
  does not do, so a script moving such a node diverges in Node; no record / replay on `dist`
  (the recorder is not in a build).
- **Pixel warnings**: the facts cache has no override flag; spritesheet-mode `.pix3anim` frames
  (UV rects) and `AnimatedSprite3D.frames` are not measured.
- **`pix3 slice`**: half-transparent shadows near the key colour partly show through; frames of a
  clip that shrank are not deleted.
- **Quality tier `scene.quality`** (out of the plan): no weak-device telemetry, a first-frames
  probe is noisy (shader warm-up), `maxPixelRatio` is fixed at renderer creation. `runtimeQuality`
  through `RunOverrides` is enough for now.
- **The game's doc discipline** (`verify-docs`, `codemap-audit`) and `pix3 kit --with …` — on the
  owner's request.
- **A promo video** (`pix3 play --record` as video) and server time.

From `.plans/done/play-in-page.md` (S6, 2026-11-18):

- **Live property tweak (D11)**: an inspector edit reaching the running game page. One
  `property(...)` call is not parity — undo/redo, components, `LiveComponentService`, textures —
  and it must be bound to a `loadId`. Today: save and Play again.
- **`pix3-e2e` on the page flow**: `bridge-e2e` needs a project with the player and play rows
  for the page (`not_your_page`, `page`, no `playOwner`/`aspect`/`stale playing`); `debug-e2e`
  checks the removed run modes (Game Tab, Game Window, Browser Tab, Profiler).
- **Read the human's page from a shell**: a read-only bridge tool for the human page's
  `registerGameDebug` snapshot and live tree (`page: "designer"`); today only `evaluate_script`
  with chrome-devtools-mcp.
- **Brief `pix3_game_run` answers**: a mode with the verdict, `changed` and the notes only (a
  full answer is ~60 KB for a shell agent).
- **Negative control on the page** (owner's call, after S6): no scene restart on the page;
  `reset(seed)` is the only in-page reset. A possible future: a real page reload with the run
  resumed from URL params.
- **Agent page left behind / popup blocker** (owner's windowed Chrome): once an agent page stayed
  listed after `stop`, and the popup blocker behaved differently between runs. Confirm in a
  windowed Chrome that a `noopener` page can always `window.close()` itself; consider one
  reusable agent window so repeated starts never pile up windows.
- **Hand the human's window to the agent** ("continue from here"), out of scope of D7.
- **Screenshot right after a long run**: `pix3 bridge screenshot` timed out twice (30 s
  `Page.captureScreenshot`) on the agent page just after a 237-frame `pix3_game_run` in
  SwiftShader, then worked; not seen on a real GPU.

From `.plans/done/design-feedback.md` (2026-11-23), review findings left open on purpose:

- **Screen checks (`pix3 play --screens`)**: captions overlapping in one box mix their glyph masks
  (hide one caption at a time); a press target narrower than the 4 px seed scan is missed, and a
  non-rectangular one is under-measured (centroid chords of a triangle); the frame with captions
  hidden is not checked for repeating itself; a caption counts as `covered` (not judged) by a
  later mesh's whole box at ≥ 0.5 opacity, so a mostly transparent sprite over it (a glow, a frame
  with a hole) hides a caption that still shows; a press target that is a script-hit-tested sprite is invisible
  to the size check; the gallery checks never run in CI.
- **Run report**: `haptics` and `analytics` are read through the first live root, so a run that
  ends with no root loses them.
- **`juice.hitFlash`**: not yet looked at on real pixels in Chrome (a sprite with transparent
  edges); the first flash of a variant in a session still compiles it synchronously in that call
  (one hitch; `compileAsync` would need the flash to wait a frame); the program hold
  (`ProgramKeeper`) cannot reproduce render-time clipping state, so a clipped (`ScrollContainer`)
  flashed sprite may still compile per its own lifetime. Other effect variants only short-lived
  nodes use (a `core:tint` on spawned sprites) are not held and still relink after the last such
  node is freed (PipeBlast: the tint variant linked twice in a round).

From the PipeBlast 3D style lab (2026-11-24): `.plans/pipeblast-3d-lab-bugs.md` — the editor
writing invalid YAML into an empty `config: {}` (B1), four smaller bugs, and the renderer, bake and
editor-preview settings a 3D scene cannot reach without a dev global.

Known behaviour (owner's call): an agent's script or policy edit makes Vite full-reload every game
page, the human's included. `three` stays a peer dependency of `@pix3/vite-plugin`.

Found while fixing the gaps of the Lakes game (2.0.0-alpha.20, 2026-12-27). "Shown" = reproduced on
the real classes in Node, "read" = from the code only; none was seen in a running game. First two
first:

- **Who owns a press** (shown). One press can act twice: `input.isPointerOverUI(id)` is cleared at the
  start of every frame and filled by each control in its own tick, so a board that ticks before the
  HUD never sees it, and `GestureTracker` reports a tap under the button; a wall
  (`blocksPointerInput`) never counts at all. `ScrollContainer2D` and `Joystick2D` work through a wall
  and while hidden, and a hidden list claims the pointer. Settle the owner of each pointer once,
  before anything ticks, from what is drawn on top (`NodeBase.pointerTargetAt` has the order), and let
  all of them ask that. One change: fixing the first part alone hands every closed shop's list the
  taps of the board.
- **Motion on an anchored node or a flow child is lost** (shown; the owner's call, it changes a
  contract). The layout pass writes its position every frame after the scripts, so `juice.shake`,
  `core:Shake`, `core:Sine`, `core:Follow`, `core:PinToNode` and a tween of `x` / `y` / `width` /
  `height` do nothing on it and say nothing; an anchored floating `Joystick2D` does not come to the
  finger. Either the pass moves a node by the change of its anchored place, as `shiftBySafeOffset`
  does for an unanchored one, or effects keep an offset of their own that is added after it. The
  least: warn once.
- **A control under a scaled group answers at its own size** (shown): `isPointInBounds` of `Button2D`,
  `Slider2D`, `Checkbox2D`, `InventorySlot2D` and `Label2D`, `Joystick2D.isWithinBase` and the
  slider's drag take the node's place in the world with its unscaled `width` / `height` / `radius`,
  so at ×2 only the middle half of the picture reacts (`ColorRect2D` and the clip rects go through
  `worldToLocal`). A floating `Joystick2D` also writes the finger's world point into its local
  position. Settle first what a button that is popping in from 0 answers to: today, its full size.
- **Overlapping fades** (shown): `tween.fadeIn` during a `fadeOut` (a panel closed and reopened at once)
  takes the half-way opacity for the resting one, and the old fade still hides the node at its end;
  `Node2D.hide` / `Node3D.hide` the same (`TweenApi`, `Node2D.hide`).
- **A shake and an absolute position write** (shown): a node that lands on its cell during a shake
  rests a few pixels off; the offset is subtracted from whatever stands there.
- **`core:Sine`** (shown) rewrites the whole position it saw at the start, so nothing else can move a
  bobbing node: add only the change of the offset, on its own axis.
- **A camera inside a hidden group** (shown) still drives the view and takes the shake: `Camera2D`,
  `CameraBrainBehavior` and `SceneRunner` test the camera's own `visible`, not `isVisibleInTree()`.
- **`core:RadialProgress`** (shown) keeps the opacity and colour of its first frame: the ring does not
  fade with its sprite.
- **Properties that only store the value** (read): `color` of `AnimatedSprite2D` / `AnimatedSprite3D`
  once a picture shows (the reference calls it a tint), `Joystick2D.radius` (the touch area changes,
  the picture does not), `AudioPlayer.volume` of a sound already playing. `Label2D.texturePath` is
  saved and never loaded.
- **`VirtualCamera3D` with a look-at target may never settle** (shown for some camera places, in the
  arithmetic alone): the last digit of its quaternion moves every frame, so `setPaintPolicy` never
  rests. Stop within an angle of about 1e-6.
- **Prefabs**: an instance override of a key that is no schema property (`src`, `frames`, `effects`)
  lands in `node.properties` and changes nothing; an unsized `Sprite2D` in a prefab gives its clones
  the size of the prefab's picture, not of their own (read).
- **A model shown N times is parsed N times** (read): `MeshInstance` asks the loader for its own copy.
- **An `AnimatedSprite3D` in a scene file without `billboard`** (read) does not face the camera: the
  loader reads the missing key as false, the class and the reference say true. The saver always writes
  the key, so only hand-written files meet it.
- **The atlas** (read): `AssetLoader.loadTexture` looks in its cache before it looks at
  `{ atlas: false }`, so a picture a `Sprite2D` has already taken from the atlas reaches a
  `TiledSprite2D` or a `GeometryMesh` as the packed view.
- **A stop during the start** (read): `SceneRunner.runGraph` awaits the fonts, the locale's table and
  the save, and nothing looks at `stopEpoch` afterwards, so a stop that lands there is undone by the
  start it interrupted, as it once was for the parse (`abandonIfStopped`).
- **The first scene of a localized game** (shown) is parsed before the language is known: its localized
  pictures are downloaded in the authored language too, and not shown.
- **The editor: another picture for a `Sprite2D`** (read) leaves the old one's natural size in the
  inspector until the scene is opened again: nothing loads the picture on the node itself.
- **The first start of the editor in a project linked by `file:`** (shown, in 2.0.0-alpha.19 too) logs
  six `Service not registered` exceptions and reloads: `yaml` of `dist/optimize-deps.json` does not
  resolve from the project's root, Vite meets it late and bundles again in the middle of the load.
  Probably the same with pnpm, which hoists nothing. Name it through its owner, as
  `@pix3/vite-plugin > mediabunny` is (`editorOptimizeDeps`).
- **`pix3_sync` after the watcher** (shown): the stamps of the page's modules are held against the
  disk only for files the sync itself finds changed. About 0.3 s after a write the watcher has taken
  it in, `changed` is empty, and a page that acknowledges the revision passes whatever it runs. One
  that imports for real ran the new code after every wait tried (0 to 1.2 s), so this is a missing
  proof and no known failure. Judge every stamp the page reports by the file table, with
  `isEditorModule` asked after the re-import (a helper no longer imported keeps its old stamp), and
  reload the stale modules before asking again; then look at it in a real tab.
- **Ask for Node 24.16 or newer.** Node 24.15.0 on Windows can die on any outgoing connection, without
  a word (its libuv, fixed in 24.16.0: nodejs/node#62561). It fits the Windows CI runs that broke off
  silently: six in the middle of `npm test` since October (in five a spec with real connections was
  running), one in `npm ci`. `.nvmrc` is past it, and the CI log now keeps the real exit code, should
  one break off again. What we promise still says 24.15: `engines` in the root, `packages/cli` and
  `packages/create-pix3`, `README.md`, `claude-plugin/skills/new-project/SKILL.md`, `AGENTS.md` of
  pix3dev/pix3. Raise them together, with a release.
- **Record mode**: the contact sheet decodes in software, because a Windows laptop's hardware decoder
  gave a green frame; the cut (`export` with `from` / `to`, `preview`) still decodes in hardware. Step
  through a cut on such a machine first.
- **`platform.openPage` on an iPhone and in an Android WebView** (not tried). WebKit may want
  `window.open` inside the finger's own event, while a control's signals come from the frame loop: the
  answer would then be `'replaced'` or `'blocked'`. A WebView without multiple windows may load the
  page in the game's place and still answer `'opened'`.
- **The build's scan** (shown on throwaway projects). The word `network` in a code comment keeps the
  multiplayer stack (about 57 KiB; PipeBlast and Skyways today). A built page saved in the project
  outside `dist/` is read as the game's code. A `res://` path ends at a space. A comment that names a
  directory ships it. An autoload's `scriptPath` puts its `.ts` into the build. The build also reads
  `.mjs`, `.tsx` and `.vue`, `pix3 check` does not: a level tool of SkyDefender that names
  `'res://sprites'` ships them all, and check calls most of them unused.
- **`build: 'zip'`** (shown) packs all of `dist`, a `.git` of a pages branch checked out there too. A
  single html input under another name than `index.html` gets no classic script, only the line "no
  dist/index.html".
- **What still paints a still screen** (shown): a node that stretches on the axis its own
  `flow.autoSize` grows (two sizes in turn); an emitter stopped with `playing = false` while its
  particles live; a script that writes the same value every frame to a setter without a comparison
  (size of `Sprite2D`, `TiledSprite2D`, `Bar2D`, `Slider2D`, `Checkbox2D`, `InventorySlot2D`; slice
  borders; glow and outline of `Label2D`; `setTextKey`; `size` / `shading` of `GeometryMesh`).
- **A node added after the tick of the clip above it** (shown) is drawn for one frame without the
  clip, and in a scrolled list without the scroll: a "more" button further on in the tree adds a row,
  and the row flashes over the screen. `Group2D.tick` and `ScrollContainer2D.tick` do both at their
  end; do them before the draw, in the layout pass (which reaches only what stands under a `Node2D`).
- **A clip inside a clip** (read): the innermost rect alone cuts the drawing, so a `clipChildren` group
  half scrolled out of a list still draws beyond the list's viewport (a press there is refused, as it
  should be). All clip rects are axis-aligned: their intersection is still four planes.
- **`ScrollContainer2D`** (shown): a slider in a list lets go once the finger has drifted 6 px along the
  list, so a volume slider in a settings list stops half way (the list should leave a pointer to the
  control that captures it); hidden rows at its end count for the length; a list emptied with
  `remove` and refilled in one frame loses its scroll (with `queueFree` it keeps it).
- **A `Sprite2D` waiting for its picture's size** (read) counts as 0×0 for its children, for the flow
  it stands in and for margins derived in the inspector.
- **Small ones** (shown): the material of a border switched off stays registered on its `Bar2D`;
  `InstancedMesh3D.castShadow` / `receiveShadow` keep the first value when the schema changes the
  mesh.
