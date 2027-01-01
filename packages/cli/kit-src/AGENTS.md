{{# Template of the kit's AGENTS.md. Generated into projects by `pix3 kit` / `pix3 new`; see }}
{{# packages/cli/src/kit/generate.ts for the directive syntax. }}

<!-- Pix3 agent kit {{version}} — written by `pix3 kit`. You may edit it: `pix3 kit --update` never overwrites a kit file you changed. -->

# AGENTS.md — Pix3 game project

This folder is a **Pix3 game**: a 2D/3D browser game. You edit it by writing files. A human
has the same folder open in the Pix3 editor, moves things with the mouse and presses Play;
the editor saves their edits to the same files. The files are the whole contract.

A project made by `npm create pix3` starts **empty**: one entry scene (`scenes/main.pix3scene`,
a 2D root and background, or a 3D camera and lights) and no scripts. The game is yours to build.
(`--template story` starts from a scene that talks: stand-in people, voices and one script.)

## New-game architecture and UX gate

For a new game, keep the standard `startGame` + `pix3()` player/editor path. Use
`.pix3scene` files and Script components so the human can inspect and iterate on
the actual game in `/__pix3/`. A runtime import wrapped around a custom canvas or
DOM game is not equivalent. The consumer path is for an explicitly required host.
The engine renders through three.js, but this is not a three.js app: generic
three.js or game-engine skills (a `WebGLRenderer`, a hand-rolled render loop) do
not apply here, and the `pix3-*` skills win wherever they disagree.

Before implementation, translate supplied references into player actions, visible
feedback, hierarchy, control sizes and asset requirements. Treat a reference's
visual inventory slots as a requirement for visual selection, not merely a color
palette. Do not substitute numeric controls or prose for recognizable content.

**The play screen speaks in pictograms, never in prose.** While the game runs, the screen
carries icons, numbers and feedback in place: a resource is icon + number, an object's state is
icons beside it (needs met / missing, level pips), a cost is coin icon + number, a refused action
is a reason pictogram where it happened with a caption of at most four words under it (a drag
has no hover, so a tooltip cannot say why), a drag previews its outcome before release. No title,
mode banner, instruction, hint sentence, description panel or sentence-long error: no `Label2D`
on the play screen holds more than a number, a name of at most two words or that refusal caption. Teach by showing —
highlight what can be done next. Words belong only in menus, the result card, a tutorial
overlay the player closes, and hover tooltips (`core:Tooltip`) that say what a button does or
what a pictogram means — give every icon and button one. Draw the pictograms as SVG sprites (rule 5), one set, one style.

Write that translation (or the brief, when there are no references) to `design/GDD.md` with
the first playable change; an existing game keeps its own design doc instead. Sections:

- **Pitch** (2 lines).
- **Hypothesis** (1–2 lines): what this prototype tests, for which player, and what you would
  see in play if it holds or fails. It is the human's to state: when the brief does not say,
  it is the first open question — do not make one up.
- **Loop** (3–5 lines), one turn of it: starting state → the player's action → the reward →
  what changed for the next turn. The mechanic, not the setting or the story.
- **Like / unlike the references**: per reference, the mechanic taken as it is, then what
  differs. Take a proven mechanic before designing a control scheme or an interface of your own.
- **Not in this prototype**: what the Hypothesis does not need — meta, progression, a second
  mode, content volume, anything built "for later".
- **Decisions** (`X, because Y`, one line each). A departure from what the genre's players
  expect (orientation, session length, control scheme) is a decision and carries its reason.
- **Screens** (one line: each screen's focal point, its main action — `menu → play; result → again`).
- **Open questions**.

It holds the intent the code cannot show: do not restate controls, numbers or anything the
scenes and scripts already say. At most 60 lines; replace a superseded line, never append
history. What is not decided yet is an open question — do not invent a design.

Before the first build, hold the Loop against what the engine has (the contents lists of the
`pix3-*` skills). What Pix3 lacks for it — networked play, say — you name in one line, with the
smaller loop or the workaround you chose, and write under **Decisions** or **Not in this
prototype**: a prototype that waits on infrastructure tests nothing. Record the gap with
`pix3 gap` once you have worked around it.

Build and review a reusable UI kit using runtime UI nodes and skin textures:
panels, slots, tabs, buttons, bars, icons, selected/pressed/disabled states.
Use native InputService actions and control signals, including Joystick2D for
touch movement. Do not introduce a parallel DOM UI or browser-input layer.
Before implementing animation, camera, physics or input, read the installed
`.claude/skills/pix3-nodes/SKILL.md` and `.claude/skills/pix3-scripts/SKILL.md`; their
`reference*.md` files are lookups — each opens with a contents list, grep the one heading you
need, never read them whole. Use `.claude/skills/pix3-editor/SKILL.md` for iteration.

Completion requires inspection of the running editor and game at the target
device size, an interaction check through actual input, and comparison to the
reference. Check control sizes in CSS pixels on the smallest target screen — a
touch target at least 44 px, text at least 16 px. The game scales its design viewport
(`viewportBaseSize`) to fit the screen, so CSS px = design px × min(screen width / design
width, screen height / design height): a 1080×1920 design on a 390×844 phone is ×0.36, so a
16 px text needs `labelFontSize` ≥ 45 and a 44 px button ≥ 122 design px. On a phone taller than
the design the extra height is screen, not design: keep the HUD and the game together in the
starter's `design-area` (centred in the safe area, below the notch), not anchored to the screen's
edges (`pix3-scene-format` → "Tall phones and the notch"). **A landscape design on a portrait
phone** is the worst case — 1920×1080 on a 375 px wide screen is ×0.2, a 56 px icon is 11 px:
when the 2D layer is a HUD anchored to the screen's edges over a 3D (or camera-driven) world,
call `this.scene.setDesignFit({ orientation: 'adaptive', minScale: 0.45 })` once in the game
script's `onStart` (a design pixel is then never under 0.45 CSS px; the HUD must fit the
narrower layer — `pix3-scene-format` → "A HUD over a 3D world on a phone"), and look at
`npx pix3 play dev --size 375x667 --screenshot shot.png` before you say the HUD is done. A board of cells (an
8×8 match-3 on a 360 px phone is ~42 px a cell) cannot always reach 44 px: give the board the full
width, take the whole cell (no dead gaps) as the hit area, and say in the report that a cell is
below the guideline and why. On touch devices, also verify
simultaneous actions such as movement and jump when the game uses them. A build,
a debug command or a screenshot alone is not enough.

## Read first

1. `README.md` — file layout of this project.
2. `design/GDD.md`, if it exists (an existing game: its own design doc) — what was decided and
   why. Do not undo a choice listed there without asking.
3. The one scene or script you are about to change. Nothing else. Do not survey the repo.
   To find it, and to find your way inside it, use `pix3 tree` (every scene and prefab with
   node counts, types and components) and `pix3 tree <scene>` (one line per node: id, type,
   position, size, layout, components, prefab instances) — not a read of whole scene files.
   Read the file itself right before you edit it (rule 2).

## Layout

The layout is **whatever this project has** — do not assume folders. Three rules hold everywhere:

- **Scenes**: find them with a glob `**/*.pix3scene` outside `node_modules/` (and `.pix3/`).
  `defaultExportScenePath` in `pix3project.yaml` names the build's entry scene.
- **`res://` is always relative to the project root** (the folder with `pix3project.yaml`), so
  `res://src/assets/textures/x.png` is as normal as `res://sprites/x.png`. Copy the style the
  scene you are editing already uses.
- **Scripts** live under `scripts/**` or `src/scripts/**` (the only two roots the editor and
  `pix3 check` scan). `export class X extends Script` → `type: user:X`.

`pix3project.yaml` is the manifest (do not edit unless asked); `.pix3/` is editor + CLI
bookkeeping (`dev.json` of the running dev server, the version journal, script types) — read
`dev.json`, never edit anything there.

**The editor never creates, renames, moves or deletes a file, never edits `pix3project.yaml` and
never builds — you do.** New scene, rename/move/delete with every reference, a branch turned into
a prefab, a new flipbook, a locale added or removed, a cutscene, project settings, build options:
`.claude/skills/pix3-scene-format/project-files.md`.

Example — the layout `npm create pix3` sets up (`pix3 new`); other projects differ:

| Path                                          | What                                                                                                                 |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `scenes/*.pix3scene`                          | Scenes                                                                                                               |
| `scenes/ui/*.pix3scene`                       | Full-screen overlays (result card, modal), one file each, a `CanvasLayer2D` root, instanced hidden as the last child |
| `scenes/prefabs/*.pix3scene`                  | Prefabs: a scene file with exactly ONE root node (a top-level `prefabs/` works too)                                  |
| `scripts/*.ts`                                | Script components                                                                                                    |
| `sprites/`, `audio/`, `fonts/`, `models/` …   | Assets, referenced as `res://sprites/x.png`                                                                          |
| `design/GDD.md`                               | The design record (see "New-game architecture and UX gate"); notes and references beside it                          |
| `src/main.ts`, `index.html`, `vite.config.ts` | The Vite entry: `startGame('#app')` boots the entry scene; `pix3()` serves the editor at `/__pix3/`                  |

## The five rules

1. **Playable change first, questions after.** Make the change the user asked for, in the
   smallest form that plays, before asking anything. Choose small things yourself (a shade, a
   speed, a count) and say so in one line. At most ONE question per turn, and only about a
   fork that changes structure ("win by score or by time?"). Never open with a question.
   A structural choice you made, and anything the human decided or rejected, goes into
   `design/GDD.md` in the same turn; shades, positions and numbers do not. If the game and the
   GDD disagree, say so and fix neither silently. Lines the human wrote are theirs to change.
   A request that falls under **Not in this prototype** while the Hypothesis has no answer: say
   so once, in one line, and build its smallest form that plays — the human's choice then
   replaces the GDD line.
2. **Sync, then re-read a scene before you edit it.** The human may have moved things in the
   editor a minute ago; a successful `pix3_sync` puts their unsaved edits on disk. Edit the lines
   you mean to change (search/replace), never regenerate a whole scene from memory. After
   writing, `pix3_sync` again with `expect` = the sha256 of every file you wrote
   (`.claude/skills/pix3-editor/SKILL.md`).
3. **Own the requested UX and visual quality.** Implement layout, colours and fine-tuning
   against the references, then verify them at the target device size. Keep the result
   editable in the editor; that is an iteration tool, not a reason to leave polish undone.
4. **Run `pix3 check` after every batch of edits** and fix every error before you say "done".
   It checks YAML, node types, properties, `res://` paths, prefabs, components, and
   type-checks your scripts. Then run the game: with the editor open, `pix3_sync` with `expect`
   and `pix3_play` / `pix3_game_run` / `pix3_errors` / a screenshot of **your game page**
   (`pix3-editor`: the game runs on its own page; the human's Play window you read, never
   drive); without it, `pix3 smoke <the scene you changed>` — the game, not the menu, which never
   presses PLAY headless (`pix3-verify`). A sync that is not `ok` is not green, and a green smoke means
   nothing threw, not that it plays — so tell the human what to press and what they should see.
5. **Art: placeholder → SVG → a generated image, never emoji.** Placeholder = `ColorRect2D`, or
   a near-white PNG in `sprites/` tinted with a `core:tint` effect. Better art = an SVG you
   write into `sprites/` (`pix3-nodes` → "An SVG you write as a sprite") — or a drawn picture:
   `npx pix3 image gen "<prompt>" --out sprites/coin.png`, with real transparency, on the human's
   API key and **money** (`pix3-scene-format/project-files.md` → "Pictures from an image model"). A label/text that is only emoji is refused — emoji are not art. For a set
   of related art (enemies, tiles, icons), get one piece right at game scale first and make
   the rest from it — same palette, view, outline and detail. A generated sheet of several
   pictures becomes one PNG per picture with `pix3 slice <sheet> --blobs` (`--anim` for a
   flipbook) — never by hand-measured crops. Note the source and licence of
   every image you import or generate beside it. List every placeholder you leave.
   **Every sound is an entry in `design/sounds.json`, added in the change that first plays it** —
   `id`, `use` (when the player hears it), an English `prompt`, `seconds`, `level` — also when the
   file is only a stand-in (`pix3 sfx`, your own synthesis) or comes from elsewhere. The human
   generates, compares and picks sounds in the sound lab, and the lab shows only what is listed.
   Play it as `res://audio/<id>.wav`, so a pick replaces the stand-in with no code change; then
   `npx pix3 sound gen --all` makes the takes (`pix3-scene-format/project-files.md` → "The game's
   sounds").

## YAML essentials (`.pix3scene`) — details in `pix3-scene-format`

```yaml
version: 1.0.0
metadata: { description: 'what this scene is' }
root:
  - id: game-root # unique in the scene; never rename an existing id
    type: Group2D # exact node type name; a typo loads as an inert node
    name: Game Root
    properties:
      width: 1080
      height: 1920
      transform: { position: [0, 0], scale: [1, 1], rotation: 0 } # 2D, rotation in degrees
    components:
      - id: game-rules
        type: user:GameRules # user:<ExportedClassName> or core:<Builtin>
        enabled: true
        config: { targetScore: 18 } # keys = the script's schema names
    children:
      - id: result-overlay # prefab/overlay instance: NO type, NO components
        name: Result Overlay
        instance: res://scenes/ui/result.pix3scene
        properties: { visible: false }
```

- The sample assumes a 1080×1920 portrait 2D root; yours may not have one — read
  `viewportBaseSize` and `projectType` in `pix3project.yaml`, and place new HUD relative to the
  HUD that exists (`pix3-scene-format` → "2D transform").
- 2D space: design pixels, origin at the screen centre, **X right, Y up**. `position` is the
  node's centre. Tree order is paint order: later/deeper draws on top.
- **Quote every colour**: `color: "#141a2e"`. Unquoted, `#` starts a YAML comment.
- Textures: `texture: { type: 'texture', url: 'res://sprites/ph-target.png' }`.
- `visible: false` on an overlay instance hides it **in the editor only**; play mode reads
  `initiallyVisible` on the overlay file's root. Set both. The overlay's root is a `CanvasLayer2D`, so the game's
  juice effects stay under it (`pix3-scene-format` → "Full-screen UI").
- The loader is forgiving — unknown types, unknown keys and wrong value types load silently
  as nothing. That is why rule 4 exists.

## Script essentials — details in `pix3-scripts`

```ts
import { Script, type PropertySchema } from '@pix3/runtime';

export class Combo extends Script {
  constructor(id: string, type: string) {
    super(id, type);
    this.config = { windowSec: 1 }; // defaults; scene `config` merges over them
  }
  static getPropertySchema(): PropertySchema {
    // REQUIRED, or the class is not registered
    return {
      nodeType: 'Combo',
      properties: [
        /* one entry per config key */
      ],
      groups: {},
    };
  }
  onStart(): void {} // scene is loaded
  onUpdate(dt: number): void {} // dt in seconds
}
```

- One mechanic = one new script (most are 70–200 lines; keep the engine-free rules of a bigger
  one — a match-3 board, a level generator — in a plain module beside it).
- Talk between scripts the way the project already does. In a new project use signals on nodes:
  `node.emit('touch-scored', 1)` / `node.connect('touch-scored', this, fn)`; once named, never
  rename a signal or a node id other scripts use. An existing game may use its own event bus or
  store instead (next section).
- Transforms are mutated, never assigned: `node.position.set(x, y, 0)`, `node.rotation.z = rad`.
- Types come from `@pix3/runtime`: `pix3 check` type-checks against the bundled declarations in
  `.pix3/types/` (or against your own `node_modules` when the project has its own `tsconfig.json`).

## Hosting an existing game

A game that was not made from `npm create pix3` has its own architecture; plug into it, do not
add a second one — its event bus or store, its own shake/sound/tween helpers, and cleanup by
hand of everything that is not a node signal (`pix3-scripts` → "Hosting an existing game").

- **Two instruction files.** The project's own `AGENTS.md` wins on **process** (planning first,
  where config and tests go, commit rules); this kit wins on **Pix3 facts** (the YAML format,
  the runtime API, `pix3 check`).
- The project's own `package.json` means `npm install` before `pix3 check` can type-check.

## The CLI and the editor bridge

A project made by `npm create pix3` has them as npm scripts: `npm run dev` (Vite: the game at
`/`, the editor at `/__pix3/`, on the port Vite got — 5173 only if it was free; read
`.pix3/dev.json`), `npm run editor` (`pix3 editor`), `npm run build` (`dist/`),
`npm run preview` (serve the build), `npm run check` (`pix3 check`), `npm run smoke`
(`pix3 smoke`; pass the scene after `--`). Elsewhere call `npx pix3 …` or read `package.json`.

- `pix3 check [--json]` — after every batch (rule 4); `--json` prints `files` (`{ file, sha256 }`)
  for `pix3_sync`'s `expect`. It flushes the open editor's unsaved edits first (`--no-sync`
  skips that). `pix3 validate [paths…]` — scenes only, no type-check.
- `pix3 smoke [scene] [--frames N] [--json]` — run a scene headless (no browser); exit 1 on a
  script throw, `console.error` or unhandled rejection. Name the game scene.
- `pix3 tree [scene] [--types A,B] [--depth N] [--props] [--json]` — scene outline, one line
  per node; no scene = project overview.
- `pix3 render <scene|prefab> [--node <id>] [--views iso,front,right,top|all|az:el]` — draw a 3D
  model from several sides into one PNG (headless Chrome, no editor); Read the PNG after every
  change to a model you build from `GeometryMesh` parts. Its `look:` line says whether the model
  reads dark, dim or desaturated (numbers, not a verdict); `--reference <image>` puts a concept
  beside it, compares it with the first view and prints the concept's palette — take colours from
  it instead of guessing. One change per render; the PNG and the game decide. Before you build
  one: `pix3-nodes` `reference-3d.md` → "Making a model read well". With the editor open: `pix3_render_model`
  / `npx pix3 bridge render` (the scene as the editor holds it) and `pix3_bake` (see the
  `core:MergeStatic` bake in the viewport) — `pix3-editor`. A model built against a reference,
  stage by stage with the human's feedback: `pix3 model new` + `pix3 render --job` (`pix3-model`).
- `pix3 grid <scene> --parent <id> --prefab <res://…> --rows R --cols C [--step W[xH]]
[--checker '<json>'] [--replace]` — write a board's backing cells (rows × cols prefab instances,
  centred on the parent, row 0 on top) into the scene once, as plain YAML; never type them by hand.
- `pix3 font add <family>` — copy a bundled display font (Nunito, Rubik — both with Cyrillic —
  Baloo 2, Fredoka, Lilita One, Luckiest Guy; `pix3 font` lists them) into `fonts/` and register
  it in `pix3project.yaml`. Text without one renders in each machine's own system face.
- `pix3 editor` — find (or start) the dev server and open the editor in a Chrome reachable only
  through its token proxy; `pix3 agent-setup [claude|codex] [--repair]` — write the project's
  MCP config for `chrome-devtools-mcp`, once (never commit it).
- `pix3 gap "<what was missing>" --kind capability|tool|node|doc|other [--detail "…"] [--context "<file or task>"]`
  — when you had to **work around** something Pix3 does not have (an engine capability, a bridge
  tool, a node type, a doc that was missing or wrong), record it once, after the workaround: one
  line in `.pix3/gaps.jsonl` (local, read by the Pix3 team). Sparingly — not for your own
  mistakes, a question to the human, or a feature the game itself should implement.
- **The editor bridge.** With the editor tab open, the `pix3-browser` MCP server (Chrome
  DevTools) reaches it: `list_pages` → `select_page` → `list_3p_developer_tools` → the
  `pix3_*` tools — sync the editor with the disk, play, step the game with predicates, read the
  scene and the errors, prepare a screenshot. There is no scene-editing tool — you still edit
  files. No `pix3-browser` server → `npx pix3 agent-setup`, then a new thread — or, when you
  cannot start one (a subagent, CI), the same tools from the shell: `npx pix3 bridge <tool>`. The loop, the
  not-ok answers and the inline fallback: `.claude/skills/pix3-editor/SKILL.md`.

## Skills (read the one you need, when you need it)

- `.claude/skills/pix3-scene-format/SKILL.md` — full YAML format, prefabs, overlays; `.pix3anim` flipbooks and `pix3 character-compile` in `pix3anim.md` beside it; file and project operations the editor does not do in `project-files.md` beside it
- `.claude/skills/pix3-nodes/SKILL.md` — 2D node properties (Group2D, ColorRect2D, Sprite2D, Label2D, Button2D, Bar2D, CanvasLayer2D, PostProcess); every 2D node in `reference.md` beside it, 3D (and the look of a 3D scene, `WorldEnvironment`) in `reference-3d.md`
- `.claude/skills/pix3-scripts/SKILL.md` — Script API: lifecycle, schema, scene/input/juice/tween/audio/physics, the save, haptics, analytics, portal ads, `core:` components, traps
- `.claude/skills/pix3-editor/SKILL.md` — the editor bridge: find the tab, `pix3_sync` with `expect`, your game page and the human's, `pix3_game_run`, screenshots, inline fallback
- `.claude/skills/pix3-verify/SKILL.md` — `pix3 check` / `validate` / `smoke`, the diagnostic codes, goldens, replays, the run grid and screen gallery of `pix3 play`, how to report what was verified
- `.claude/skills/pix3-model/SKILL.md` — building a 3D model from `GeometryMesh` parts as a model job: stages, `pix3 render --job`, the human's feedback from the 3D Asset Generator panel
- `.claude/skills/pix3-mobile/SKILL.md` — the game on a phone and in a native shell (Capacitor): what the engine already does on background / back / notch, `window.__pix3Back` / `__pix3SetInsets`, haptics and storage adapters, a cloud-save merge, iOS audio, texture memory, a shell checklist

## Finish every turn with

What changed (files), what `pix3 check` said, whether you ran the game (and what `pix3_game_run`
answered) or what the human should press and see, placeholders left, decisions recorded in
`design/GDD.md` (or "none"), and 2–3 concrete next steps.
