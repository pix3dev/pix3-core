---
name: pix3-editor
description: How to drive the open Pix3 editor tab through Chrome DevTools MCP (the `pix3-browser` server) — find the tab, list the page's `pix3_*` tools, the sync → read → edit → sync loop, what a not-ok `pix3_sync` means (`expect_mismatch`, `gesture_in_progress`), your own game page and the human's (`not_your_page`), `pix3_game_run`, screenshots of the game page, the inline `evaluate_script` fallback when `list_3p_developer_tools` is missing, and sync before a build. Use whenever you run, test or inspect the game in the editor, after every batch of file edits, and before `npm run build`.
---

<!-- Pix3 agent kit {{version}} -->
# Drive the editor

The human has this project open in the Pix3 editor: a tab at `<dev server>/__pix3/` in a Chrome
that `pix3 editor` started. That Chrome has no open debugging port: its DevTools protocol is
served by `pix3 editor`'s token proxy (`ws://127.0.0.1:9333/pix3`), and you reach the tab through
the `pix3-browser` MCP server (chrome-devtools-mcp), which `pix3 agent-setup` configured with the
proxy and its token. The tab registers its own tools on the page; you edit files, the editor
follows the disk, and `pix3_sync` is the barrier between the two.

**No `pix3-browser` server in this session** (you are a subagent, in CI, or `agent-setup` asked
for a new thread you cannot start): the same tools run from the shell through the same proxy —
`npx pix3 bridge`, section 9. Everything else here applies unchanged; only the transport differs.
Do not write your own CDP or MCP client.

## 1. Find the tab (once per thread, and again after any reload)

1. `.pix3/dev.json` in the project → `publicEditorUrl` when it is there (the address the
   browser reached the server at, e.g. through a port forward), else `editorUrl` (e.g.
   `http://localhost:5173/__pix3/` — but the port is whatever Vite got: 5174, 5175… when 5173 was
   taken, so always read it from `dev.json` or from what `npm run dev` / `npm run editor` printed,
   never assume 5173).
   No file, or the server does not answer → `npm run editor` (= `npx pix3 editor`: starts the
   dev server and Chrome). No `pix3-browser` server in
   your MCP list → `npx pix3 agent-setup` once, then start a new thread. The server cannot
   connect (`401`, connection refused) or `npm run editor` tells you to run
   `pix3 agent-setup --repair` → `npm run editor`, then `npx pix3 agent-setup --repair`, then a
   new thread (a running MCP server keeps the endpoint and token it started with). Never read,
   print or copy the token (`~/.pix3/cdp-token`, `~/.pix3/remote-cdp-token`,
   `~/.pix3/cdp-mcp.json`, `~/.pix3/remote-cdp.json`). An MCP config that still carries
   `--wsHeaders` is an old launch: `npx pix3 agent-setup --repair`.
   **Over SSH** (`npm run editor` answers «SSH session: Chrome is not launched here»): Chrome
   runs on the human's machine. Give the human the lines it printed for their machine — they run
   them, including the one ssh line that copies the token here — then `npx pix3 agent-setup
   --remote` and a new thread. `npm run editor` says `CDP forward: live` once it works.
   **No human to run those lines** (an unattended agent on a remote box): `npx pix3 editor
   --headless` starts a headless Chrome on this host instead — a system Chrome, else Playwright's
   Chromium from `~/.cache/ms-playwright` (`npx playwright install chromium` if there is none),
   with `--no-sandbox` where the box has no user namespaces — then `npx pix3 agent-setup` (not
   `--remote`) and a new thread. Screenshots and `click_at` work the same; there is no window.
2. `list_pages` → the page whose URL starts with that address → `select_page` with its id.
   **No such page** (the human closed it, or Chrome was started without it) → `npm run editor`
   again: it checks the tab through the proxy and opens it when missing; or open it yourself with
   chrome-devtools-mcp's `new_page` on that URL. Then `list_pages` again. Open one tab only: a
   second editor tab on the same project competes for the writer. With two open, use the one
   whose `pix3_status` says `writer: "self"` — the other answers `not_your_page` to `pix3_play`.
3. `list_3p_developer_tools {pageId}` → the `pix3` group with the nine `pix3_*` tools below. **Call it
   again after every `select_page` and after any page reload** — the registration lives in the
   page, and `execute_3p_developer_tool` answers `Tool … not found` until it is listed again in
   the same MCP process.

The game does not run in the editor tab. `pix3_play start` opens **your game page**, a second
page in the same Chrome (`<dev server>/?debug&role=agent&mute…`, a window of its own and a process of
its own — your runs do not slow the human's game); the human's Play window is another
(`…?debug&role=designer…`). `list_pages` shows them. The `pix3_*`
tools stay on the editor tab (`select_page` it for every `execute_3p_developer_tool`); only
`take_screenshot`, `click_at` and `press_key` go to a game page — `select_page` the one whose URL
the answer named (`page.url`), then select the editor tab again.

Call a tool with `execute_3p_developer_tool {pageId: <id>, toolName: "pix3_sync", params: "{\"timeoutMs\": 15000}"}`
— `params` is a **JSON string** (escape the quotes). The answer is JSON text; every refusal is
`{ok:false, reason, detail}` and says what to do. **`pageId`** (the editor tab's id from
`list_pages`) is required by the pinned chrome-devtools-mcp on `list_3p_developer_tools`,
`execute_3p_developer_tool`, `take_screenshot` and `evaluate_script` alike — "Input validation
error: pageId: expected number" means it was left out.

## 2. The tools

| Tool | Params | Does |
| --- | --- | --- |
| `pix3_status` | — | versions, `activeScene`, `scriptsStatus`, `writer` (`self` = this tab saves), `dirty` scenes, `pending` unsaved keys per scene, `gestureInProgress`, `pendingExternal`, `play` `{pages: [{role, url, loadId, rev, scene, status, paused, pausedBy?}]}` — the game pages open now: `designer` = the human's, `agent` = yours — `errorCount` |
| `pix3_sync` | `expect?` `{path: sha256}`, `timeoutMs?` | flush the editor's unsaved edits to disk, rescan, wait until the editor runs the files on disk; `{ok, rev, changed, expectMismatch}` |
| `pix3_scene` | `path?`, `maxDepth?`, `nodeId?`, `find?`, `page?` | the scene tree as the editor holds it (each node's `properties` = what the file gets, unsaved inspector edits included); with `nodeId` the answer is `{ok, node, saved, screen}` — `node` (with `components`), and **beside it, not inside it**, `saved` (the node as the file gets it) and `screen` (its origin in the editor tab, CSS px); the inline short form `node(id)` returns the node with `saved` merged in; with `find` the nodes whose name/type contains it, `{ok, path, matches: [{nodeId, type, name}]}` (no properties: read one with `nodeId`). **While a game page is open** `nodeId` / `find` also read the running game there: `live.components` (that node's components' play-time state) and `screen` are live — `node` stays the editor's, as authored (a label's `text`, a transform), so read play-time values from `live.components` or the game's snapshot (`pix3_game_run` → `game.snapshot`, your page only); `screen` (origin in CSS px **of that page** — `click_at {x, y}` there, not in the editor tab) and `page {role, loadId}`; `page` `designer\|agent` picks it (default: the human's while it is open, else yours). Both also reach nodes only the running game has — spawned by a script, or in the scene `changeScene` went to: they carry `runtimeOnly: true` and no `saved`, and `nodeId` may then be the node's name. Read-only |
| `pix3_play` | `action` `start\|stop\|restart\|pause\|resume\|status`, `scenePath?`, `run?`, `page?` | your game page: `start` writes the editor's unsaved edits and loads the page fresh with the active scene (or `scenePath`), and answers `page {role, url, loadId, rev, scene}` once it is ready; `run` `{seed?, config?}` with `start` / `restart` sets up a test run (`scene.random` seed, component config by node id → component id → keys, before the first `onStart`); `restart` = a fresh load with the last start's scene and `run`; `stop` closes the page; `pause` / `resume` set that state (no-op when already in it); `status` lists the pages. `page: "designer"` (the human's) is always `not_your_page`. Exact phone sizes: `npx pix3 play --size` |
| `pix3_game_run` | `until?`, `fail?`, `watch?`, `maxFrames?`, `maxWallMs?`, `settleMs?`, `bot?` | step the game on your page until a predicate holds or fails (an `until` is required, except that a policy ends its own run); read `verdict` first; after a `pix3_sync` that reloaded the page it waits for the new load; the answer carries `page` |
| `pix3_screenshot` | `target` `game\|viewport`, `page?` | `game`: brings a game page to the front (`page`; default the human's while it is open, else yours) and answers its `page {role, url, loadId}` — `select_page` that one for `take_screenshot`; `viewport`: the editor tab. The tool never returns image data |
| `pix3_render_model` | `nodeId?`, `views?`, `size?`, `lights?`, `background?`, `image?` | a node of the active scene (default: its 3D roots) as the editor holds it — unsaved edits and a `pix3_bake` included — alone on a plain background, from each view (`iso,front,right,top` by default; `all`, or `az:el`), in one labelled sheet laid over the editor until your next `pix3_*` call or a click: `take_screenshot` shows it. Answers `meshes`, `drawCalls`, `triangles`, `size`, `center`, `lights`, `baked` (merged nodes under it), `look` (as `pix3 render`'s: luminance, near-black, saturation, a `note` like "reads dark"). `image: true` returns the PNG data URL instead (the shell's `bridge render` uses it) |
| `pix3_bake` | `action?` `apply\|clear\|status`, `nodeId?` | `apply` (default) runs `core:MergeStatic`'s merge and light bake on every node that carries it (or on `nodeId`, with its settings or the defaults) so the viewport shows what play shows; `clear` shows the parts again; per node `merged` parts, `meshes`, `vertices`, `ms`. Writes nothing; a scene reload drops it — apply again after editing the model |
| `pix3_errors` | `since?` (epoch ms), `clear?`, `page?` | captured console / runtime errors of the editor and the game pages, newest last, each with `origin` (`editor`, `designer`, `agent`) and a page's `loadId` |

Scenes and scripts are changed as **files** (`pix3-scene-format`, `pix3-scripts`). There is no
tool that sets a property, creates a node or writes a file, and no input tool: tap or drag the
running game with chrome-devtools-mcp's `click_at {x, y}` / `press_key` **on your game page** at
the `screen` `pix3_scene {nodeId, page: "agent"}` gives — coordinates of the human's page or of an
older load of yours land nowhere. To prove a tap did something: `pix3_game_run` a few frames (its
`game.snapshot` is the before), tap, `pix3_game_run` a few frames again and compare the snapshots —
`gameStateChanged` counts only inside one run, and a tap lands between two.

## 3. The loop after you decide to change something

1. **`pix3_sync` first, then read.** A successful sync means the disk holds what the designer
   sees: their unsaved drags and inspector edits are written. Read the scene or script you are
   about to change after that sync, never from memory.
2. **Edit the lines you mean to change.** Search/replace in the `.pix3scene`; never regenerate a
   whole scene from memory and never rewrite a file you did not just read — the designer may have
   moved things a minute ago. Note the sha256 of every file you wrote (`pix3 check --json` prints
   them under `files`; or compute it yourself).
3. **`pix3_sync` with `expect`** = `{ "<path>": "<sha256>", … }` of the files you wrote. `ok:true`
   = the editor runs exactly those bytes; its open scenes are reloaded, your script edits are
   executed (`changed` lists what the rescan found).
4. **Then verify**: `npm run check` (`pix3 check`), and `pix3_play {action:"restart"}` (or
   `start`) → `pix3_game_run` with predicates → `pix3_errors` → `pix3_screenshot {target:"game",
   page:"agent"}` + `take_screenshot` of that page.

## 4. A not-ok sync is not a barrier

Read `reason`; nothing happened on the editor side until a sync answers `ok:true`.

| `reason` | Meaning | Do |
| --- | --- | --- |
| `gesture_in_progress` | the designer is mid-drag; nothing is written during a gesture | call again (the flush waits up to `timeoutMs` for pointerup) |
| `stale_modules` | a changed script has not been re-executed by the tab yet (`paths`) | call again |
| `expect_mismatch` | `expectMismatch` lists files whose sha256 on disk is not the one you passed: the designer or another writer changed them after your write | re-read those files, redo your edit on top of what is there, sync with the new hashes |
| `external_change`, `write_failed` | the flush itself could not write (`conflicts` / `failed`) | read the listed scenes, then sync again |

`expectMismatch` is also present on an `ok:true` answer when you passed `expect` for files that
match — an empty array. Never paste a `rev` or hash into a report. A game page never holds a sync
back.

The game pages answer with their own reasons:

| `reason` | Meaning | Do |
| --- | --- | --- |
| `not_your_page` | you aimed `start`/`restart`/`stop`/`pause`/`resume`/`pix3_game_run`/input at the human's page, or called from a read-only editor tab | read it with `page:"designer"`; drive your own page, from the tab whose `pix3_status` says `writer: "self"` |
| `no_game_page` | that page is not open (or did not answer) | `pix3_play {action:"start"}` |
| `popup_blocked` | the window did not open within 5 s (a popup blocker); the answer has `url` | open `url` with `new_page`, then `pix3_play` again (`npx pix3 bridge` does it itself) |
| `flush_failed` | the editor could not write its unsaved edits; nothing started | `pix3_status`, `pix3_sync`, then start again |
| `page_reloaded` | your page reloaded during the call (a script or bot-policy change does that) | run again |
| `page_stale` | your page is older than the last `pix3_sync` and did not reload by itself (a scene or asset changed) | `pix3_play {action:"restart"}`, then run |

## 5. Your game page and the human's

The human plays in their own window; you play on yours. Everything that changes a game —
`start`, `restart`, `stop`, `pause`, `resume`, `pix3_game_run`, `click_at`, `npx pix3 bridge
tap/swipe` — goes to your page; aimed at the human's it is `not_your_page`, whatever you pass.
Reading works on both: `pix3_scene`, `pix3_screenshot`, `pix3_errors` take `page:"designer"` to
look at the game exactly as the human has it. The whole running tree and the game's snapshot of the
human's page are not bridge tools: with MCP, `evaluate_script` `__PIX3_PLAYER__.debug.tree()` (or
`window.__PIX3_GAME_DEBUG__.snapshot()`) on that page; from the shell, ask the human (their page's
**Scene** tab shows the tree) or reproduce on yours. When the human found a bug,
they press **Show agent** on their page: the game pauses there and they paste you a message with
the page, its `loadId`, the scene, the frame and the latest errors — read that page as it is, then
reproduce on yours.

Each `start`/`restart` is a new load of the files on disk (`page.loadId` changes; `run` puts its
seed and config into the URL). A script or bot-policy change you sync reloads every game page by
itself — the human's too — so read their page before you change a script. Your page closes after
10 idle minutes; `start` opens it again.

`pix3_game_run` needs your page (`no_game_page` otherwise; `pix3_play start` first). It steps the game far faster
than real time: a game whose `onStart` awaits something real (assets, a WASM module, a fetch)
needs `settleMs` (e.g. `2000`) first, and a readiness predicate before the one you care about.
The same holds for a `changeScene` the game starts **during** a run: the async load is starved
while the run steps frames, so the new scene never shows up within `maxFrames`. Run until the
change is requested, then a second run with `settleMs` and a readiness predicate on the next
scene (`{kind:"nodeAppeared", name}` of one of its nodes) before you assert anything in it.
Predicates (`until` / `fail` are lists, OR over each): `{kind:"nodeProperty", name, path, op, value}`
(a live node by name or id, dot path into its properties — `position.x`, `text`),
`{kind:"gameState", path, op, value}` and `{kind:"gameStateChanged", path, by?}` (the game's
`registerGameDebug` snapshot; "changed" is against the snapshot at the **start of this run** — a
change between two `pix3_game_run` calls does not count, assert the value then), `{kind:"nodeAppeared", name}`, `{kind:"nodeGone", name}`,
`{kind:"nodeMoved", name}`, `{kind:"newErrors", min?}`, `{kind:"frames", n}`,
`{kind:"command", name}`, `{kind:"signal", name}`; `op` is `eq`, `ne`, `gt`, `gte`, `lt`,
`lte` or `contains`.

`bot: {name, channel?, args?}` lets a policy play while the predicates judge (`channel`:
`physical-input`, the default — real pointer and key events, the only proof a control works — or
`direct-action`, which calls interactions and sets axes directly): `design/tests/bots/<name>.ts`
exports `{ name, tick(bot) { … } } satisfies BotPolicy`. The types are the kit's
`design/tests/bots/pix3-test-bot.d.ts` (global, no import); a starter's `pix3 check`
type-checks the policy. `tick` runs after the game's tick and what it presses lands on the next
one; it starts on the run's first frame (`bot.frame` is 1 there), never during `settleMs`.
`bot.tap(node)` refuses a node that is hidden or inside a hidden parent (an overlay instance not
shown yet) with a bot error naming it — show the overlay first. Besides `tap(node)` / `press` / `axis` / `moveTo`, `bot.swipe(from, to, frames?)` drags
between two world points (a match-3 swap, a drag-and-drop), `bot.tapAt(point)` taps a world point
(both `physical-input` only, one finger — not while the other is still down; both press the left
mouse button unless a last argument says otherwise: `{ pointerType: 'touch' }` is a finger,
`{ button: 2 }` the right mouse button). **A board cell is a
point, not a node:** `bot.pointIn('board', x, y)` turns a position in the board node's own space
(the space its cells are laid out in) into the world point `tapAt` / `swipe` take —
`bot.swipe(bot.pointIn('board', x, y), bot.pointIn('board', x + cell, y))` — no need for the game
to publish world coordinates and
`bot.command(name, args?)` dispatches one of the game's `scene.commands`; `bot.screenshot(name)`
saves a picture of that frame under `pix3 play --bot` and is only a log marker here;
`bot.background(ms)` sends the app to the background and back (the game's `scene.app` handlers
run, held pointers drop — the stuck drag after an app switch); `bot.pinch(center, scale,
frames?)` pinches two touches around a world point (2 = spread to twice the gap, 0.5 = together;
`physical-input`, one at a time with the finger). `args` (one
JSON object) is what the policy reads as `bot.args` — one file for the win, the lose and the
specials run (`pix3 play --bot <name> --bot-args '<json>'` on the page). **Policy state between runs:** on
your page the policy module stays evaluated until the page loads again (`start`, `restart`, or a
`pix3_sync` of the policy, which reloads it), so **module-level variables carry over** from one
`pix3_game_run` to the next while the game keeps its own state too; `pix3 play` loads it fresh
every time. For state that starts fresh every run,
export a factory — `export default (() => ({ name, tick(bot) { … } })) satisfies () => BotPolicy`,
with the state as locals of the factory — or reset it in `start(bot)`. A policy that spans runs
reads where the game is (`bot.gameState()`, `bot.nodes()`) instead of remembering it. The same policy plays
the game's own page — the build too — with `npx pix3 play [dev|dist] --bot <name>` (no editor;
`pix3-verify` → "`pix3 play`"). A policy written or changed while your page is open needs only `pix3_sync`, not a restart: the page reloads, and the next `pix3_game_run` waits for it.

A tap-tap game (select a gem, then its neighbour) taps twice with a gap — a tap holds its finger
for 3 ticks and the next `tapAt` must not start while it is down — and reads the game's state
before judging:

```ts
const CELL = 120; // the board's cell size, in the board node's own space

export default {
  name: 'swap-once',
  tick(bot) {
    if (bot.frame === 1) bot.tapAt(bot.pointIn('board', 0, 0)!); // select
    if (bot.frame === 10) bot.tapAt(bot.pointIn('board', CELL, 0)!); // its right neighbour
    if (bot.frame === 70) {
      const state = bot.gameState() as { moves?: number } | null;
      bot.done((state?.moves ?? 0) > 0, `moves after the swap: ${state?.moves}`);
    }
  },
} satisfies BotPolicy;
```

The answer — a `fail` or a `timeout` is still `ok: true`; `ok: false` means the run never started:

```json
{
  "ok": true,
  "verdict": "PASS until[0] … (frame 42, 0.70s game) — ….",
  "outcome": { "kind": "until", "channel": "until", "index": 0, "frame": 42, "gameTimeMs": 700, "detail": "…" },
  "metrics": { "frames": 42, "gameTimeMs": 700, "wallMs": 95, "newErrors": 0, "framesPerSecond": 442 },
  "game": { "provider": "…", "snapshot": { "score": 1 }, "changed": { "score": [0, 1] } },
  "notes": [],
  "timeline": []
}
```

`outcome.kind` is `until`, `fail`, `timeout`, `error`, `precondition-already-met`,
`monkey-empty` or, in a bot run, `bot-pass`, `bot-fail`, `bot-error`, `bot-idle`. `game` is there
only when the game registers a snapshot (below): `game.snapshot` at the outcome frame,
`game.changed` = `{path: [atFrame0, atOutcome]}` for every scalar that moved. The run leaves the
game **paused on the outcome frame** (so a screenshot shows what was judged); `pix3_play
{action:"resume"}` lets it run on, or pass `pauseOnOutcome: false`. One run is at most
10800 frames (`maxFrames`, default 600) and 180 s of wall clock (`maxWallMs`, default 20000); a
larger budget is clamped and the result's `notes` say so. A whole round of a casual game fits one
run; a longer session is several runs in a row, the game keeps its state between them.

**Judging a run** — a clean compile and a clean `pix3_errors` say nothing about whether the change
works; a run with a stated success condition does:

- **Read `verdict` first**: it is the one line that already decided the run.
- **Assert the change, not the value.** A predicate that is already true at frame 0 ends the run
  with `PRECONDITION ALREADY MET` and proves nothing: assert `gameStateChanged` on `score`, not
  `gameState score gte 0`; restart play to get a clean board.
- **Put a crash net in `fail`**: `{kind:"newErrors"}`. A `fail` beats an `until` on the same frame.
- **Count frames, not wall time** (`maxFrames`, `{kind:"frames", n}`): the same test then means the
  same thing on a slow machine.
- **Make game state readable.** `gameState` / `gameStateChanged` read the snapshot the game
  registers with `registerGameDebug({ name, snapshot })` (from `@pix3/runtime`); without one the
  verdict says there is no provider. Keep it to the fields that decide a run (score, lives, phase,
  wave) and add the field of every mechanic you add — state nothing reports is state nothing can
  verify, and then only screenshots are left. `pix3 smoke` prints the same snapshot; in any page
  that runs the game (the dev server, a built `dist/index.html`) a test script of your own reads it
  as `window.__PIX3_GAME_DEBUG__.snapshot()` and calls `.action(name, args)` the same way.
- **Sound nobody can hear**: the answer's `sounds` lists what the game asked to play during the
  run — `{requested, last: [{sound, frame}]}`, a `scene.audio.play` path or `sfx:<preset>`, the
  frame counted like the timeline's — whether or not anything was audible; absent = nothing was
  asked. A match that should click and has no `sounds` never called the audio.
- **Slow motion for a photo of a short effect**: `this.scene.time.slowMotion(0.1)` from a debug
  action (`time.reset()` to end it) — it is the game's own clock, so effects play exactly as fast.
- **Transient effects** (a hover scale, a flash, a punch, a fade) are back at rest by the time a
  separate `take_screenshot` runs — judge them by state: a `nodeProperty` predicate on `scale.x`
  or `opacity` inside the run, not a picture after it. Screenshots are for layout, colour and
  placement. The game page on the dev server carries a small "Pix3 editor" link over the game;
  open it as `/?clean` (with `?scene=` if you need one: `/?clean&scene=…`) for screenshots and
  your own browser tests.
- **A black 3D screen** is usually a scene with no light or no camera, and the run's `notes` say
  so (`SCENE NOT RENDERABLE — …`); when they do not, suspect a camera that looks away from the
  content. The editor viewport lights the scene with fallback lights the running game does not
  have (so do the scene/prefab thumbnails in the assets panel), so neither is evidence either
  way.

### Gameplay video — Record mode

For a video of the game (a project page, a post), not for checking your work (`pix3 play` does that).
The human first turns on **Record** → **Record mode** in the debug panel of any game page
(`/?debug`); `record_mode_off` means they have not: ask, do not click it for them. Then, with
`evaluate_script` on your game page, which must be the visible tab (`select_page` with
`bringToFront`):

```js
async () =>
  __PIX3_PLAYER__.debug.record.start({
    name: 'round',
    screen: 'ip14',
    quality: 'high',
    fps: 30,
    format: 'screen',
    audio: true,
    pointer: 'touch',
    seed: 7,
    bot: { name: 'round', args: {} },
    maxSeconds: 30,
  });
```

- `screen`: `window`, `ip14`, `ip14pm`, `ipse`, `px7p`, `s23u`, `androg`, `ipadp`, `ipada`, `tabs8`,
  `tablg`; `orientation` is the project's unless you say. `quality`: `standard` / `high` / `best`.
  `format`: `screen`, `16x9`, `9x16`, `1x1`. Everything has a default.
- With a `bot` the take ends a second after its verdict; without one play yourself or ask the human
  to, then `record.stop()` (`stop({discard: true})` drops it).
- `record.status({waitSec: 20})` waits for the take; `last` is the saved file: `path`, `seconds`,
  `dropped`, `warnings`. Read the warnings: no sound, a hidden page, late frames. Many `dropped`
  means a lower `quality`, or another take when the machine is free.
- **Look at it before you show it:** `record.export({take: '<file>', target: 'sheet'})` makes a PNG of
  eight frames; read it. `export({take, from, to})` cuts, `target: 'preview'` makes a silent clip of
  at most 12 s.
- Only the canvas is recorded: HTML the game lays over it is missing from the video.

Takes are in `.pix3/videos/` (not in git, never overwritten). To put one on the game's MY.GAMES JAM
page: show the human the file, and after their yes send it with the JAM server's `push_media` and
`attach_media` (`video`, and the clip as `preview`). Ask before replacing a video that is there.

## 6. Before a build

`npm run build` flushes the editor itself (and fails with `E_EDITOR_UNSYNCED` when the editor
cannot write in time), so a successful `pix3_sync` right before it is the honest sequence: sync →
`npm run build` → check `dist/`. `pix3 check` and `pix3 smoke` flush the editor the same way
(`--no-sync` reads the disk as it is).

## 7. Inline fallback (no `list_3p_developer_tools`, or it answers an empty list)

The flag `--categoryExperimentalThirdParty=true` may be missing from the MCP config, or the
category may have moved in a chrome-devtools-mcp release. The same tools are on
`window.__PIX3_DEBUG__`; call them through `evaluate_script` with **`waitForStableDom: false`**
(otherwise every call waits up to 3 s for a DOM that never settles) and the page's `pageId`:

```js
async () => await window.__PIX3_DEBUG__.call('pix3_sync', { timeoutMs: 15000 })
```

Short forms exist for the common calls: `status()`, `sync({expect, timeoutMs})`, `scene(depth)`,
`node(id)`, `find(text)`, `screen(id)`, `play.start()` / `play.stop()` / `play.restart()` /
`play.pause()` / `play.resume()` / `play.status()` (`{pages}`), `errors()`. One tool per `evaluate_script` call: a refusal of one must not take
the others with it. The answers are the same objects the 3p path returns.

## 8. Keepalive

The tab is in the background while you work, and Chrome would throttle it. `pix3 editor` starts
Chrome with throttling off, and every bridge call keeps the editor's own loops running for 60 s.
Your game page keeps ticking while it is hidden for as long as a run or `watch` holds it (frames
from a worker). The Chrome `pix3 editor` started also lets the editor open your page without a
click (`--disable-popup-blocking`). Nothing to do on your side; a tab that was opened by hand in
another Chrome may still pause when hidden.

## 9. Without MCP: `npx pix3 bridge`

The same tab, tools, params and answers from the shell — `npx pix3 editor` (or `--headless` on a
box with no screen) must have started the Chrome; no `agent-setup`, no new thread. The tool keeps
its name (`pix3_sync`; the prefix may be dropped: `sync`); params are one JSON object in single
quotes; the answer is the tool's JSON (exit 1 on `ok:false`).

| MCP | Shell |
| --- | --- |
| `pix3_status` | `npx pix3 bridge status` |
| `pix3_sync {expect, timeoutMs}` | `npx pix3 bridge sync '{"expect":{"scenes/main.pix3scene":"<sha256>"},"timeoutMs":15000}'` |
| `pix3_scene {nodeId}` / `{find}` | `npx pix3 bridge scene '{"nodeId":"hud"}'`, `npx pix3 bridge scene '{"find":"gem"}'` |
| `pix3_play {action}` | `npx pix3 bridge play '{"action":"start"}'` (`restart`, `stop`, `resume`, `status`); a blocked window is opened by the CLI itself |
| `pix3_game_run {…}` | `npx pix3 bridge pix3_game_run '{"bot":{"name":"full-round"},"maxFrames":10800,"maxWallMs":180000}'` |
| `pix3_errors` | `npx pix3 bridge errors` |
| `pix3_render_model` + `take_screenshot` | `npx pix3 bridge render [--node <id>] [--views iso,front,right,top\|all\|az:el] [--size 384] [--out f.png]` — prints the PNG path and the counts; open the PNG |
| `pix3_bake {action}` | `npx pix3 bridge bake '{"action":"apply"}'` (`clear`, `status`, `nodeId`) |
| `pix3_screenshot` + `take_screenshot` | `npx pix3 bridge screenshot [--page designer\|agent] [--target viewport] [--out f.png]` — captures that game page without its debug overlay (or the editor); default file `.pix3/screenshots/<target>-<time>.png` in the project; then open the PNG |
| `click_at` at a `screen` | `npx pix3 bridge tap --node <id or name> [--touch]` or `tap <x> <y>` (page CSS px) — your page only, refused (`page_reloaded`) when the page reloaded since the node was read |
| a drag | `npx pix3 bridge swipe --from <id> --to <id> [--touch] [--ms 180]` or four page CSS px |

**`pix3_game_run` leaves the game paused on its outcome frame** (`pix3_play status` says
`pausedBy: "pix3_game_run"` on your page). `npx pix3 bridge tap` / `swipe` resume that pause before they send the input
and say so on stderr, so the gesture lands in a running game. A pause someone asked for — the Pause
button, `pix3_play pause` — stays: the CLI warns and the input reaches a frozen game, so
`npx pix3 bridge play '{"action":"resume"}'` first. The game's own page without the editor: `npx pix3 play`
(`pix3-verify`).
