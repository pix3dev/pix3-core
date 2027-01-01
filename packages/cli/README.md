# @pix3/cli

Command line for Pix3:

```text
pix3 new [<2d|3d|story> [dir]] [--name <n>]   create an empty 2D or 3D project, or a scene that talks (npm create pix3)
pix3 editor [--project <dir>] [--stop] [--stop-chrome] [--chrome-only] [--no-chrome] [--port <n>] [--cdp-port <n>] [--headless]
                                              find/start the dev server, open the editor in Chrome (CDP behind the token proxy)
pix3 agent-setup [claude|codex] [--repair] [--cdp-port <n>] [--project <dir>]
                                              write the project's chrome-devtools-mcp config
pix3 validate [paths…] [--json] [--no-pixels] strict scene check (+ pixels of the PNGs it uses)
pix3 check [--json] [--no-hydrate] [--offline] [--no-sync] [--project <dir>]
                                              validate + tsc over the scripts + versions
pix3 smoke [scene] [--changed|--all] [--frames N] [--timeout S] [--json] [--project <dir>]
                                              run the game headless in Node, report what threw
pix3 tree [scene] [--depth N] [--types A,B] [--props] [--json] [--project <dir>]
                                              scene outline, one line per node; no scene = overview
pix3 kit [--update] [--migrate] [--project <dir>]
                                              install / update the agent kit; --migrate: a 1.x kit → 2.x
pix3 character-compile <spec> [--dry-run] [--force] [--json] [--project <dir>]
                                              a 2D character (.pix3anim + prefab) from frame PNGs
pix3 slice <sheet.png> --grid CxR | --blobs [--key auto|#rrggbb] [--anim <slug>] [--out <dir>]
                                              cut a generated sheet into frame PNGs (+ a .pix3anim)
pix3 image gen "<prompt>" [--ref <f>] [--bg transparent|opaque|auto] [--out <f.png>] [--slice] [--dry]
                                              draw a picture with Gemini / OpenAI (your key, paid)
pix3 image status                             which keys are set, models, prices
pix3 sound gen "<prompt>" [--seconds <n>] [--takes <n>] [--seed <n>] [--out <f.wav>] [--json]
pix3 sound list | gen --all | import <id> <file> | pick <id> <take> | build   # design/sounds.json
pix3 voice list | gen --all | import <line> <file> | pick <line> <take> | build   # design/voices.json
pix3 sfx <preset|"text"> [--out <f.wav>] [--seed <n>] [--json]
                                              synthesize a sound effect to WAV, offline
pix3 gap "<what was missing>" [--kind …] [--list] record what the agent had to work around
pix3 help [command]                           this overview, or one command's usage
```

`pix3 <command> --help` (or `-h`, or `pix3 help <command>`) prints that command's own usage —
every text lives in `src/usage.ts` (`USAGE`, `COMMAND_USAGE`), and `bin-bundle.spec` holds every
command the entry dispatches to an entry there, answered by the bundled bin. `validate --help`
adds its codes, `check --help` the ones it adds.

A usage error exits **2**: an unknown option, an option without its value, a bad argument, or no
`pix3project.yaml` above the folder — with the message (and, for a bad argument, the command's
usage) on stderr. That holds for `editor`, `agent-setup` and `gap` as for the checks; `kit`
refuses an unknown option rather than ignoring it (`pix3 kit --updat` is exit 2, not a plain
install).

`pix3 new` is what `npm create pix3` runs: the `base` layer of `packages/create-pix3/templates/`
(package.json, vite.config.ts with `pix3()`, index.html, src/main.ts, tsconfig.json, gitignore,
README.md) plus the `2d` or `3d` layer (one empty entry scene) or `story` (a 3D scene with voiced lines, subtitles, shots and a conversation), `{{PROJECT_NAME}}` /
`{{PACKAGE_NAME}}` / `{{PIX3_VERSION}}` substituted, `pix3project.yaml` generated (with
`storage.namespace`: the name as a slug plus four random hex digits — the key of the game's save,
`pix3:<namespace>:save`), then the agent kit. There are no game mechanics in it. Record: `.plans/done/templates.md`.

Two things a first run trips on: **2.0.0-alpha packages are not published yet** — a new
project's `npm install` fails until they are; the starter's README says how to link a pix3-core
checkout meanwhile (`node_modules` → the checkout's, `node <checkout>/packages/cli/src/index.ts`
for `pix3`). And **the dev port is Vite's**, 5173 only when free: `pix3 editor`, the kit and every
harness read `.pix3/dev.json` (`editorUrl`, `publicEditorUrl`), never a fixed port.

`new`, `kit`, `editor` and `agent-setup` load neither TypeScript nor the kit generator: the kit
and the runtime types are prebuilt into the package (`kit/`, `dist/runtime-types.json`, at
`prepack`).
`tree` reads YAML only; `smoke` and `tree --props` load the runtime from a bundle prebuilt at
`prepack` (`dist/smoke/prebuilt/`, like validate's), so none of this slows `new` / `editor`.

Coding agents drive the open editor tab through Chrome DevTools MCP (`chrome-devtools-mcp`): the
tab registers its `pix3_*` tools on the page (`packages/editor-core/src/host/bridge-tools.ts`),
`pix3 editor` puts that tab in a Chrome whose DevTools protocol is reachable only through its
token proxy, `pix3 agent-setup` points the agent's MCP config at the proxy with the token. There is no Pix3 MCP server (plan §D.2); the agent-facing procedure is
the kit's `pix3-editor` skill.

## `pix3 check` — everything an agent should run after a batch of edits

`pix3 check` = `pix3 validate` (both levels) + a TypeScript type-check of the project's scripts +
a version check. Exit 0 = no errors (warnings
allowed), 1 = at least one error, 2 = could not run. Files are the truth only once the editor has
written them: when `.pix3/dev.json` names a live dev server, `check` first asks it to flush the
editor's unsaved scenes (`POST /__pix3/api/flush`, up to 15 s; `--no-sync` skips it, a dead
server is ignored). Diagnostics are one list, validate's plus:

| Code | Severity | When |
| --- | --- | --- |
| `E_TYPE` | error | a tsc diagnostic (`message` starts with `TS<code>:`; `file`, `line`) |
| `E_TYPECHECK_UNAVAILABLE` | error | TypeScript could not be found or installed (`fix` = the command to run) |
| `E_EDITOR_UNSYNCED` | error | `.pix3/dev.json` points at a live dev server whose editor did not flush its unsaved scenes within 15 s (`--no-sync` reads the disk as it is). A writer tab that reported nothing unsaved and then went silent (Chrome froze it in a background window) does not count; one frozen with unsaved edits does — bring it to the front |
| `E_RUNTIME_VERSION` | error | the version gate: the project resolves a `node_modules/@pix3/runtime` that is not the runtime this CLI validates (and smoke-runs) with — run the project's own CLI (`npx pix3 …`) or install the matching runtime |
| `W_PIX3_VERSION_MISMATCH` | warning | an installed `@pix3/cli`, `@pix3/vite-plugin` or `@pix3/editor-core` is not this CLI's version (lockstep packages) |
| `W_RUNTIME_NOT_INSTALLED` | warning | own `tsconfig.json`, and no `node_modules/@pix3/runtime` |
| `W_KIT_OUTDATED` | warning | `metadata.agentKit.version` is not this CLI's version (`pix3 kit --update`) |
| `W_EDITOR_HMR_API` | warning | `import.meta.hot` in a module the editor runs |
| `W_EDITOR_CSS_IMPORT` | warning | a stylesheet import (not `?inline`/`?raw`/`?url`) in a module the editor runs |
| `W_EDITOR_DYNAMIC_IMPORT` | warning | an `import()` whose argument is not one plain string, in a module the editor runs |

"A module the editor runs" = the editor's script chain (plugin contract B): `scripts/**`,
`src/scripts/**` (`.ts`, minus specs/tests/`.d.ts`) and every local module they import,
transitively — bot policies are not in it (only the game's page imports them); `message` names the root that reaches it. Each of the three makes Vite
put `/@vite/client` on the editor page, and then the game's `full-reload` reloads the editor too.
The scan is lexical (`src/check/editor-chain.ts`), bare packages are not followed.

`--json`:

```text
{
  "ok": true, "projectRoot": "…", "errorCount": 0, "warningCount": 2,
  "level2": { "state": "ran", "filesHydrated": 5, "filesSkipped": 0, "filesSkippedForScripts?": 0 },
  "files": [{ "file": "scenes/main.pix3scene", "sha256": "<hex of the raw bytes>" }],
  "diagnostics": [{ "severity", "code", "file", "line?", "nodeId?", "path?", "message", "fix?" }],
  "notes": [],
  "typecheck": { "ok": true, "errors": 0, "tsconfig": ".pix3/tsconfig.check.json", "mode": "pix3-types",
                 "files": 5, "typescript": { "version": "5.8.3", "source": "cache" } },
  "kit": { "version": "1.6.0", "cliVersion": "1.6.0", "upToDate": true },
  "timingsMs": { "validate": 190, "typecheck": 1180, "total": 1380 }
}
```

`files` holds every scene validated and every script type-checked, hashed over the **raw bytes** —
the hashes `pix3_sync`'s `expect` takes. `typecheck.errors` counts the
`E_TYPE` / `E_TYPECHECK_UNAVAILABLE` entries of `diagnostics`.

**A compile error hides level 2.** When the scripts do not compile (`E_SCRIPT_COMPILE`), level 2
skips every scene with `user:` components — their `E_UNKNOWN_CONFIG_KEY` / `E_PROPERTY_TYPE` /
component checks are *missing*, not passed. The report says so: `level2.filesSkippedForScripts`,
a `SKIPPED: N scene(s) …` note, and the human summary line reads `0 scene file(s) loaded as the game loads
them, N NOT loaded (scripts do not compile — user: components unchecked)`. Fix the compile error and run again.

**Which tsconfig.** A project with its **own** root `tsconfig.json` (a Vite project — every
`npm create pix3` starter) is checked with it, as is, against its own
`node_modules` (`mode: "project"`); nothing is written into it. Otherwise (`mode: "pix3-types"`)
`check` uses `.pix3/tsconfig.check.json` against the bundled types in `.pix3/types/`, and first
(re)writes both when they are missing or from another CLI build.

**Where TypeScript comes from** — it is not a dependency of `@pix3/cli`: (1) the project's own
`node_modules/typescript` (or an ancestor's); (2) the CLI's sibling install
(`import.meta.resolve('typescript')`, e.g. the monorepo); (3) `~/.pix3/typescript/5.8.3/`,
installed there once with `npm install --prefix ~/.pix3/typescript/5.8.3 typescript@5.8.3 …`
(printed before it runs). `--offline` never installs: it fails with `E_TYPECHECK_UNAVAILABLE` and
the command. `PIX3_TYPESCRIPT=<package dir>` overrides the search. Loaded with a dynamic `import()`.

Measured (the 1.x recipe-tapper-2d, 5 scripts, packed CLI installed outside the repo, fresh `HOME`):
first `check` 2.1 s including the TypeScript install, then 1.45 s (validate ~0.2 s, tsc ~1.2 s).

### SVG sprites

Every texture in Pix3 (editor viewport, play mode, the single-file export) loads as bytes → `Blob`
→ object URL → three's `TextureLoader` → `<img>`, so an `.svg` renders exactly when a browser
`<img>` decodes it, at the size the `<img>` reports. Level 1 checks every `.svg` a scene
references (once per file per scene, at its first reference):

| Code | Severity | When |
| --- | --- | --- |
| `E_SVG_INVALID` | error | no `<svg>` root, or the root lacks `xmlns="http://www.w3.org/2000/svg"` (the browser refuses to decode it) |
| `E_SVG_NO_SIZE` | error | no absolute `width`/`height` and no `viewBox` (renders into a cropped 300x150 box), or one dimension without a `viewBox` |
| `W_SVG_VIEWBOX_ONLY` | warning | a `viewBox` but no absolute `width`/`height` (`%` and `style=` sizes count as none): Chrome gives it 300x150, art letterboxed |
| `W_SVG_EXTERNAL_REF` | warning | an `href`, CSS `url()` or `@import` to anything but `#fragment` / `data:` — never loads in SVG-as-image mode |

Measured in Chromium 129 through the runtime's own `ResourceManager` + `AssetLoader` + `Sprite2D`:
a sized SVG auto-sizes the sprite to its `width`×`height`; a viewBox-only one to 300×150; one
without `xmlns`, or any SVG whose Blob type is not `image/svg+xml`, fails to load (browsers do
not sniff SVG).

### `.pix3anim` frames, locale tables and keys

Level 1 also follows what a scene reaches through another file. Every `.pix3anim` (all of them on
a whole-project run, else those the validated scenes name) must be a JSON object, and every image
it names — each frame's `texturePath`, the spritesheet's top-level one — must exist; an `.svg`
frame gets the sprite rules above (`E_SVG_*`), reported on the `.pix3anim` with the frame's path.
An `AnimatedSprite3D` names its frames itself (`frames:` — `res://` paths, bare paths or
`{ url }`): each must exist (`E_MISSING_RESOURCE`, the SVG rules on an `.svg`), and an entry that
is not a texture is `E_PROPERTY_TYPE` (a blank frame).
The locales are the ones the plugin ships: the `localization:` block of `pix3project.yaml`, else
every `locales/*.json` (`en` the default when there is one). Severity is what the player would
see: the default or fallback locale's table not loading means every `labelKey` shows its key
(error); another locale's means its texts fall back (warning). A key is looked up the way
`LocalizationService` does — the default table, then the fallback's, `""` counting as none.

| Code | Severity | When |
| --- | --- | --- |
| `E_ANIM_JSON` | error | a `.pix3anim` is not JSON, not an object, or its `clips` are not a list |
| `E_MISSING_FRAME` | error | a frame image or the spritesheet a `.pix3anim` names does not exist (case hint as for `E_MISSING_RESOURCE`) |
| `E_LOCALE_MISSING` / `W_LOCALE_MISSING` | error / warning | a declared locale has no `locales/<id>.json` (default or fallback / another); on `pix3project.yaml` at its line |
| `E_LOCALE_JSON` / `W_LOCALE_JSON` | error / warning | the table is not JSON, not an object, or `strings` / `sprites` is not a map |
| `E_LOCALE_VALUE` / `W_LOCALE_VALUE` | error / warning | a `strings` / `sprites` value is not a string (the runtime drops it; nested keys are the usual cause), or `voices` is not a map, or its entry is not `{ file, seconds }` with a length above 0 |
| `W_LOCALE_KEY_MISSING` | warning | another locale has no text (or `""`) for a key the default table has — that locale shows the fallback's text. A plural (`<key>.one`, `.few`, …) is compared by the forms the other locale's `Intl.PluralRules` uses for a count 0–1000 (`ru` needs `few` and `many`, `ja` only `other`, `es`'s millions-only `many` is not asked for) |
| `W_LOCALE_PLURAL_OTHER` | warning | in any table, a plural with neither `<key>.other` nor `<key>`: a count no form covers falls through `trPlural` to the fallback's text or the key |
| `W_LOCALE_UNTRANSLATED` | warning | another locale's text, past 3 letters (`{param}` tokens not counted), is the default's word for word in two words or more (one word is too often the same: Taxi, Radio), or is in the default locale's script and none of its own (Cyrillic in `en`). A key meant to stay — a brand name — goes in that table's `"$meta": { "sameAsDefault": ["key"] }`; a `sameAsDefault` that is not a list of keys is a `W_LOCALE_JSON`. Text a script draws without `tr()` is not seen |
| `E_MISSING_LOCALE_SPRITE` | error | an image a table's `sprites` names does not exist — in any locale: the table wins over a node's own texture, so its keyed nodes draw nothing in that locale; an `.svg` gets `E_SVG_*`, on the table at `sprites.<key>` |
| `E_LOCALE_KEY` | error | a `labelKey` (on a node or an instance), a `line` of a clip's dialogue track or of a conversation, or a key of a table's `voices` with no text — the key shows on the screen |
| `E_MISSING_VOICE` | error | a recording a table's `voices` names does not exist — the line is silent |
| `W_VOICE_SECONDS` | warning | a WAV is more than 0.1 s longer or shorter than the `seconds` its entry says — what is anchored to the line comes too early or too late (other formats are not measured) |
| `E_CLIP_ANCHOR` | error | a key of a `core:AnimationPlayer` clip, or its `end`, is anchored to a line the clip does not have, or to one that waits for it in a circle |
| `E_CLIP_SHOT` | error | a shot's `camera` is not a `VirtualCamera3D` below the player's node, or nothing in the project has `core:CameraBrain` |
| `W_CLIP_CUTS_LINE` | warning | a clip is over before one of its lines is, with the locales where it is — give it an `end` on that line |
| `E_LOCALE_SCRIPT_KEY` | error | a key a script passes as a string literal to `tr` / `setTextKey` / `trPlural` with no text — the game shows the key (`trPlural`: neither `<key>.other` nor `<key>`, its last two steps). Every `.ts`/`.js` of the project but specs, tests and declarations (`*.spec.ts`, `*.test.ts`, `*.d.ts` — the project-script rule's exclusions, `PROJECT_SCRIPT_EXCLUDE_PATTERN`); the same scan as the editor's Localization Scan (`scanScriptLocalizationKeys` in the runtime). A computed key — a variable, an interpolated template — is skipped |
| `E_LOCALE_SPRITE_KEY` / `W_LOCALE_SPRITE_KEY` | error / warning | a `Sprite2D` `textureKey`, a `Button2D` `stateTextureKeys.<state>` (`texture<State>Key` on an instance) or a script's `trSprite('…')` with no `sprites` entry: an error for a `Sprite2D` with no `texture` of its own (it draws nothing), a warning otherwise (its own texture in every locale; a button keeps its skin; `trSprite` returns null) |
| `W_SPEAKER_NAME` | warning | a `speaker` of a line has no string `cast.<speaker>` — the id is shown for the name |
| `E_DIALOGUE` | error | a conversation (`dialogues/**/*.json`) is not JSON or not of the shape, a `next` or `start` names no node, or a `cutscene` names a clip no `core:AnimationPlayer` has. Read with the runtime's own `readConversation` |
| `W_DIALOGUE_UNREACHABLE` | warning | nothing leads to a node of a conversation from its start |

The tables, their images and the scripts' keys are checked on whole-project runs (as
`W_UNUSED_ASSET`); the keys a scene sets on every run. Nothing is said about keys when the project
has no tables or the default one does not load (that is its own error).

### Pixels of the PNGs a scene uses

Level 1 decodes every PNG a validated scene names and every frame of a sequence-mode `.pix3anim`
it reaches (the CLI's own decoder, `src/image/png.ts`; a 16-bit or interlaced PNG is skipped) and
warns about what an image generator or a bad slice leaves behind. What it measures per file
(`src/image/pixel-facts.ts`) is kept in `.pix3/cache/pixels.json` by modification time and size,
so a re-run decodes only what changed; a cache it cannot write is ignored. `--no-pixels` (on
`validate` and `check`) skips it all.

| Code | Severity | When |
| --- | --- | --- |
| `W_SPRITE_NO_ALPHA` | warning | the PNG has no transparency and is a picture on a flat backdrop: its border is one colour (90% within 12), 15–97% of it is that colour, and the picture keeps a margin from every edge (a screen mockup or a full-bleed background does not) — it draws as a box. On the PNG, once, naming a scene that uses it; the fix is `pix3 slice <file> --blobs` |
| `W_FRAME_CLIPPED` | warning | in a clip of three frames or more, a frame's art runs into an edge (a solid run of 3 px and 8% of the side) that two thirds of the clip's frames keep clear: a pose that reached out of its grid cell. Art that touches the edge in most frames — a bust, a ground line — is the design |
| `W_FRAME_BLEED` | warning | a frame holds, besides its picture, a shape under a quarter of the picture's size lying along an edge (60% of its extent on the edge line): a piece of the neighbour the cut took. A part of the picture that only touches the edge (a tail tip) does not count |

Tuned on real art before they were enabled (plan `.plans/done/jam-takeaways.md` E2): silent on
Skyways (its 23 scene PNGs and all 104 sprites), on the 273 sprite PNGs of the two jam games but
one opaque QR code, and on 394 frames `pix3 slice --blobs` cut from Codex and Skyways sheets;
firing on grids cut across the fixture sheets (`validate.spec.ts`). Spritesheet-mode frames (UV
rects) are not measured.

### Autoloads

`pix3project.yaml` `autoloads:` is checked on every run, against the rule every host builds them
by (the runtime's `normalizeAutoloads` / `autoloadComponentType`; the player — what the editor's
Play opens — and `pix3 smoke` run them): each entry needs a `singleton` and a `scriptPath`, the file must
be a script entry under `scripts/` or `src/scripts/` exporting a `Script` class named like the
file. A disabled entry is not checked.

| Code | Severity | When |
| --- | --- | --- |
| `E_AUTOLOAD` | error | an autoload that would never run: no `singleton`/`scriptPath`, a repeated singleton, a script that is missing, outside the script folders, not an entry, or exporting no class named like the file (level 1, by text); at level 2, the class named like the file is not a `Script` |
| `W_STORAGE_NAMESPACE` | warning | `storage.namespace` is missing while a project script says `storage`, or is not `[A-Za-z0-9][A-Za-z0-9._-]*`: the save falls back to the project name as a slug, which another game on the same origin can share; the fix carries a fresh namespace |

## `pix3 sound` — sound effects from a local model

```text
pix3 sound gen "heavy wooden door closes, latch click and a low thud, close, dry" --seconds 2
                                                # -> 2 takes in .pix3/sounds/takes/
pix3 sound gen "<the same prompt>" --seconds 2 --seed 3 --out audio/door.wav   # finish take 3
pix3 sound status                               # installed? license accepted? where
```

Stable Audio 3 Small SFX (int8) runs on the CPU through ONNX Runtime inside this Node process: no
Python, no key, no GPU. The first use downloads both into `~/.pix3/sound` (`PIX3_HOME` moves it),
once for every project; delete that folder to get the space back. An interrupted download is
continued; every file is checked against a SHA pinned in `src/sound/catalog.ts`. `HF_ENDPOINT` and
`npm_config_registry` point it at mirrors. Platforms: Linux x64/arm64, Windows x64/arm64, macOS on
Apple silicon. Loading takes ~10 s, a take of 1–3 s about 5 s on four cores, memory up to 3 GB.

**The model has a license of its own**, the Stability AI Community License: commercial use needs a
registration, and it ends above USD 1M of yearly revenue, affiliates included. The command prints
the terms and exits 3 until `--accept-license` is given (recorded once per machine); an agent asks
the person first.

A take is the model's raw output with a `.json` beside it (model, prompt, seconds, seed); the same
prompt, length and seed find it again, so finishing one is instant. `--out` cuts the silence at
both ends, fades the last 50 ms and levels it as `loud` below: 44.1 kHz mono WAV. Lengths are whole
seconds because the model turns fractional ones into noise.

### The game's list of sounds: `design/sounds.json`

```json
{
  "version": 1,
  "sounds": [
    {
      "id": "door",
      "use": "a room opens",
      "prompt": "heavy wooden door closes, low thud, close, dry",
      "seconds": 2,
      "level": "normal"
    }
  ]
}
```

The kit tells agents to add an entry for every sound in the change that first plays it, stand-ins
of `pix3 sfx` included: the lab shows only what is listed.

`pix3 sound gen --all` makes takes for every sound without a pick, `pick <id> <take|seed>` records
the one a person chose and writes `audio/<id>.wav` (`"file"` for another place), `build` writes the
files again after a changed level. The list is in git, the takes are not:
where a take is missing, `build` keeps the finished file.

- `level` is how loud by how often: `quiet` (every tap; peak -14 dB, loudest 50 ms at -24 dB RMS),
  `normal` (-6 / -16), `loud` (rare; -1 / -9). Whichever limit is met first holds, so a dense
  whoosh does not drown a click. `--gain=<dB>` of `pick` goes on top.
- `loop: true` blends the last 150 ms into the start; nothing is trimmed or faded.
- `import <id> <file>` brings a sound from elsewhere (a recording, Gemini TTS, ElevenLabs) as one
  more take. WAV is read directly, other formats need `ffmpeg` on the machine. Pix3 calls no
  outside service itself.
- The state in `list` is derived: `rework` (the listener left a `comment`), `accepted` (a pick a
  person heard), `picked` (one an agent took so the game has a sound: nobody has listened yet),
  `choose` (takes), `new`. `pick` removes the comment; it records `picked` unless `--heard` says a
  person chose.
- The sound the game had before the first pick is kept as the take `original`, the first in the
  list ("before" in the lab): to compare with, or `pick <id> original` to go back to it.
- `gen --sound <id> --more` counts on from the seeds the prompt already has takes of.

### The sound lab: listening and choosing over the running game

On the dev server the menu of the "Pix3 editor" link has **Sounds**: a panel over the game that
keeps running, with a tab for the sounds and one for the voices (`pix3 voice` below). It shows the list with states, and for a sound its takes, a waveform to trim, the
level, the volume and the loop, a meter (the bar is the loudest 50 ms, the tick the peak, blue what
sounds now), **Use in the game** and, beside it, a comment for the agent. The prompt is above the
takes; **+** at their end queues one more take of it, each press another, so changed words can be
queued without waiting; the tile after it takes a file. × or Delete drops a take. A take is
played exactly as its file will be (the page runs the same `src/sound/finish.ts`), and an accepted
one is heard in the game at once, without a reload. A row lights up when the game plays its sound,
so a sound heard in play can be found by ear. The first generation shows the license there.

The panel and the commands work on the same files through the same functions, so an agent can write
the list, generate and act on comments while a person listens; each sees the other's changes within
a second. A comment reaches an agent that runs `pix3 sound list --wait` (it returns on the first
comment); the panel says whether one is listening and otherwise offers a message to paste. The lab is this package's: `src/sound/lab/` → `dist/sound-lab/`, which
`@pix3/vite-plugin` loads from the project and serves at `/__pix3/api/sound/`
(`scripts/build-sound-lab.mjs`; a checkout needs it rerun after an edit). The model stays loaded in
a process of its own between requests and is let go after 5 idle minutes.

`src/sound/onnx-patch.ts` sets one attribute in the downloaded graph that makes ONNX Runtime use
its integer kernels: ~13 s a take becomes ~5 s.

## `pix3 voice` — recordings of the spoken lines

```text
pix3 voice list                          # every line and language, with its state
pix3 voice gen --all                     # a take for each line that has none for its present words
pix3 voice gen --line intro.back --takes 3
pix3 voice import intro.back actor.wav   # a take from a file
pix3 voice pick intro.back 2 --heard     # -> audio/voice/en/intro.back.wav + the table's entry
```

The lines are not listed by hand: they are those of the dialogue tracks in the scenes and of
`dialogues/*.json`, and their words are in the locale tables. A picked take is trimmed and levelled
like a sound (`normal`), written as a WAV and entered in `voices` of the table with its length, so
everything anchored to the line in a cutscene moves by itself. What the project does not say
elsewhere is in `design/voices.json` (in git), every key optional:

```json
{
  "version": 1,
  "command": "node tools/speak.mjs",
  "locales": ["en"],
  "speakers": { "ann": { "voice": "…", "manner": "calm, a little hoarse" } },
  "lines": { "intro.back": { "manner": "surprised" } }
}
```

- **Pix3 calls no voice service.** `command` is the project's own: run by the shell in the project's
  root, it reads `{ line, locale, text, speaker, voice, manner, out }` as JSON from its standard input
  and writes a sound file to `out`. `voice` is the speaker's entry as it stands, so it holds
  whatever the service wants. A key of a service belongs to the command's environment. No command:
  `import` still works.
- `locales`: languages that are recorded. By default those whose table has `voices`, else the
  default one; the others speak with the fallback's recordings.
- The state is derived, as with sounds, with one more: `stale`, when the words in the table are no
  longer those the take was picked for. Picking a take again, the same one too, settles it. A
  recording made before there was a list counts as `accepted`.
- The recording goes to the `.wav` the table names already, or to `audio/voice/<locale>/<line>.wav`
  when it names none, another format, or a file that two entries share.
- `gen --all` skips a line that has a take of its present words, so it can be run again after a
  failure. The default is one take a line: a command may cost money.
- Takes are in `.pix3/sounds/takes/voice/<locale>/<line>/<number>-<digest>.wav`, not in git; `pick` takes
  the number. The digest keeps `build` from taking another machine's take 1 for the picked one.

In the lab the tab **Voices** has the same takes, trimming and comments, the words above and a field
for the manner; an accepted recording and changed words reach the running game without a reload.
`pix3 voice list --wait` is for the comments left there. Code: `src/voice/`.

## `pix3 sfx` — synthesized blips, instant and offline

For a placeholder or a retro look; for a sound that should be believed, `pix3 sound` above.

```text
pix3 sfx coin                                   # -> audio/coin.wav in the project root
pix3 sfx "short high coin pickup" --out audio/pickup.wav --seed 7
pix3 sfx explosion --json                       # { path, res, durationMs, preset, seed, modifiers, bytes, peak, params }
```

Presets: `coin`, `jump`, `hit`, `explosion`, `powerup`, `click`, `whoosh`, `chime`, `win`, `lose`,
`deny` (a short low two-tone buzz: a wrong move, a refused swap — not `lose`, the end of a round).
Free text picks a preset named in it, else the one whose keyword appears first (`boom`, `pickup`,
`button`, `hurt`, `swap`, `bell`, `victory`, `game over`, `wrong`, `error`, `buzz`, …), and applies modifier words
(`high`/`low` pitch ×1.4/×0.7, `short`/`long` time ×0.65/×1.6 — never below 60 ms, `soft`). `--seed <n>` renders a
deterministic variation (pitch ±15 %, times ±20 %, duty/vibrato/cutoff nudged); without it the
preset as tuned. Output is 16-bit mono PCM WAV at 22.05 kHz (`--rate 44100` for the top octave; half the bytes a single-file build embeds as base64) — `AssetLoader.loadAudio` decodes it with
`decodeAudioData` like any `.ogg`/`.mp3`, and the export embeds it as `audio/wav`. `res` in the
JSON is the `res://` path when the file lands inside a project. Exit 2 on a bad argument or a
description that names no preset. Words of a description no preset or modifier knows are listed
(`unmatched` in the JSON) and, without `--seed`, seed a variation from the description's hash —
the same words, the same sound — so `"coin sparkle"` is never a byte-for-byte `coin`.

The synth (`src/sfx/synth.ts`, no dependencies) is one jsfxr-style voice: square / saw / sine /
triangle / noise, exponential pitch slide, pitch jump, vibrato, ADSR, resonant low-pass, DC
blocker, peak normalisation. It does not use the editor's `@txt2sfx/*` packages: their only
renderer drives an `OfflineAudioContext` the caller supplies, i.e. a native Web Audio module
(`node-web-audio-api`) in Node. Each preset renders in well under 10 ms; the whole command runs in
~0.12 s; files are 2–67 KiB (click 24 ms … explosion 772 ms).

## `pix3 font` — a font the game ships

```text
pix3 font                       # the families: Nunito, Rubik (both + Cyrillic), Baloo 2, Fredoka, Lilita One, Luckiest Guy
pix3 font add Nunito            # fonts/nunito-900-{latin,cyrillic}.woff2 + nunito-OFL.txt, two faces under fonts: in pix3project.yaml
pix3 font add "lilita one" --json   # { family, weight, copied, registered }
```

A `Label2D` with no font file renders in the machine's system face (Arial on one, DejaVu on a
headless Linux — core-tests/game7), so the starters' text looked different everywhere; the
starters carry no font on purpose (a face is 10–20 KiB of every single-file build). The CLI
carries pix3-full's UI Kit Forge families at the weight the forge uses each (`fonts/` in this
package, Google Fonts woff2 subsets with each `unicode-range`; SIL OFL 1.1, Luckiest Guy Apache
2.0; provenance in `src/font/catalog.ts`). `add` copies one family's subsets and licence into
the project's `fonts/` and appends its faces to `fonts:` (`parseDocument`: the rest of the
manifest, comments included, stays as written); `ProjectFontLoader` registers them before the first
frame in the editor, the player and `pix3 smoke`. Idempotent; a project file of the same name with
other bytes refuses the whole add (exit 1). Then `labelFontFamily` / `labelFontWeight` on the
labels and buttons.

## `pix3 character-compile` — a 2D character from frame PNGs

```text
pix3 character-compile art/goblin.yaml            # writes into the project around the cwd
pix3 character-compile art/goblin.yaml --dry-run  # the plan, nothing written
pix3 character-compile art/goblin.yaml --json     # { ok, name, slug, animationPath, prefabPath, clips, files, warnings }
```

The 1.x Store compiler (`character2d`, `pix3: src/services/library/character-compiler.ts`) as a
command. A spec (YAML or JSON; frame paths relative to the spec file) groups PNG frames into
`variant × state` clips:

```yaml
name: Goblin                     # display name, prefab file name
slug: goblin                     # sprite folder (default: from name)
anchor: { x: 0.5, y: 0.9 }       # frame anchor, y from the top: the feet land on the node position
defaultVariant: sword            # the pair the prefab starts on (default: the first clip's)
defaultState: idle
clips:
  - { variant: sword, state: idle, fps: 10, frames: [sword/idle_1.png, sword/idle_2.png] }
  - { variant: sword, state: attack, fps: 15, sequence: sword/attack }  # sword/attack_<n>.png, numeric order
  - { state: die, sequence: die/die }                                   # no variant: clip "die"
```

Output, in the managed-sprite-folder layout:
`sprites/<slug>/<slug>.pix3anim` (clips `<variant>.<state>`, every frame with `texturePath`,
`anchor`, `sourceSize`), the frames copied beside it as `<variant>_<state>_<nnnn>.png`, and
`scenes/prefabs/<Name>.pix3scene` — an `AnimatedSprite2D` root (`sizeMode: native`) carrying
`core:CharacterVisual2D` (`variant`, `state`, `separator`); game code calls
`playState('attack', { restart: true })` / `setVariant('bow')`. `spriteDirectory` /
`prefabDirectory` / `separator` override the defaults. Defaults are proposals and print as
warnings (fps 12; `loop: false` for `attack`, `die`, `death`, `hit`, `hurt`); a sequence with gaps
warns, one with a duplicate number fails. Writes are all or nothing: a target that exists with
other bytes is refused (exit 1, nothing written) unless `--force`; identical bytes are `current`.
Frames must be PNG (the size comes from the header; the Node-runnable CLI does not load the
engine's image reader). Exit 0 = written or current, 1 = refused, 2 = usage / no project.

`src/character/character.spec.ts` holds the output to the runtime (`normalizeAnimationResource` of
the written `.pix3anim` is the identity; the compiler's types are assignable to
`AnimationResource`), to the managed folder's frame naming (`<clip>_<nnnn>.png`), and to
`pix3 validate` on a starter that instances the prefab; `character.headless.spec.ts` boots the
prefab through the real loader and drives idle → attack → restart → die → variant switch. The
format itself: the kit's `.claude/skills/pix3-scene-format/pix3anim.md`.

## `pix3 image` — a picture from Gemini or OpenAI

```text
pix3 image status                                          # keys, models, prices
pix3 image gen "gold coin icon" --out sprites/coin.png     # real alpha, ~$0.034
pix3 image gen gems.prompt --ref sprites/coin.png --slice --names ruby,opal --out sprites/gems
pix3 image gen "night sky over a harbour" --bg opaque --aspect 9:16 --size 2K
```

What the editor's Asset Generator is for a person, for an agent. It is optional: without a key it
exits **3** with how to add one, and nothing else in Pix3 needs it. Plain `fetch`, no SDK, never part
of `@pix3/runtime`.

- **Keys**: `GEMINI_API_KEY` / `OPENAI_API_KEY`, then `~/.pix3/keys.json`, then
  `.pix3/local/keys.json` — the files the editor writes. Never an argument, never printed; a service's
  error that quotes the key is cleaned.
- **Money**: the price is printed before the call (an estimate of the output from the table in
  `src/image-gen/models.ts`, a snapshot of 2026-12-25), one picture by default, `-n` up to 4, no
  retries (a call that timed out may be billed), a taken `--out` refused before the call. `--dry`
  prints the prompt and the price and sends nothing.
- **Models**: Nano Banana 3 (`nb3`, the default; OpenAI's `flare` when only that key is set) and the
  OpenAI ones draw a real alpha channel, partial at edges and glows. `--bg transparent` on a model
  without one is a usage error rather than a picture to key out.
- **The result is a candidate**: `.pix3/images/<name>-<time>.png` with a `.json` (prompt, model,
  reference names, size, tokens). `--out` also writes it into the project. An opaque Gemini picture
  is a JPEG, so `--out sky.png` becomes `sky.jpg`, with a warning.
- **References**: `--ref [name=]<file>`; each goes with its name, so the prompt can say "the outline
  of hero.png".
- **`--slice`** is `pix3 slice --blobs` on the result (`--out` is then the folder); when the cut fails
  the sheet is kept, so it can be cut again without paying. `--hard-alpha T` snaps alpha for pixel art.

`PIX3_PROXY_GEMINI_URL` / `PIX3_PROXY_OPENAI_URL` point it at a mock, as they do the editor's proxy.
The model list is held equal to the editor's, and the key reader to the plugin's key store, by
`src/image-gen/image-gen.spec.ts`.

## `pix3 slice` — a generated sheet cut into frames

```text
pix3 slice art/icons.png --blobs --names coin,star,heart --out sprites/icons
pix3 slice art/run.png --grid 6x1 --anim hero --clip run --fps 12   # sprites/hero/run_0001.png …
pix3 slice art/sheet.png --blobs --dry-run --json                   # boxes only
```

An image generator returns a sheet: several icons, or the poses of a run cycle, on transparency
(Codex) or on a flat colour. `--grid CxR` cuts equal cells (an empty cell is skipped and named in a
warning); `--blobs` takes one frame per shape. The blob rules are the ones Skyways' own slicer used
on Codex sheets (`design/tools/slice-icons.py`): a pixel is solid at alpha > 40 — the generator's
speckle and the dark glow it leaves around a picture sit at alpha ≈ 0–40 —, solid parts closer than
`--join` pixels (Manhattan, default 10) are one frame, so a sparkle beside a gem or a halo ring
stays with its picture; shapes under 1% of the largest are dropped; inside a frame the
neighbours' pixels and everything at alpha ≤ 12 are cleared, and the frame is trimmed and padded
by `--pad` (2). Frames are numbered in reading order: a row ends where the next shape's centre
lies below every box in it, left to right within a row. A frame under a fifth of the largest
prints a warning (a part split off its picture: raise `--join`); `--count N` / `--names a,b,…`
keep exactly that many (fewer is exit 1).

`--key auto` (the default) uses the sheet's alpha; an opaque sheet whose border is one flat
colour (90% of the border within 12 of the median) has that colour keyed out — only where it is
reachable from the border, with thresholds from the backdrop's own noise, so a shadow inside the
art of the backdrop's colour survives. `--key #rrggbb` keys that colour everywhere (a chroma key;
holes included). The colour of a partly keyed pixel has the background's share taken out.

`--anim <slug>` writes the frames as `<clip>_0001.png …` into `sprites/<slug>/` of the project
(or `--out`) and a sequence-mode `<slug>.pix3anim` beside them; `--blobs` frames then share one
canvas, centred, bottoms aligned. A second sheet with `--clip <name>` adds (or replaces) that clip
in the same file. Frame files that exist are refused unless `--force`. `--json` prints `{ sheet,
mode, key, frames: [{ file, box, width, height }], anim, warnings, written }` — `box` is where the
frame's content came from on the sheet.

PNG only: `src/image/png.ts` reads 8-bit grey, grey+alpha, RGB, RGBA and palette (`tRNS`) PNGs
on `node:zlib` and refuses 16-bit and interlaced files with how to re-save them; the pixel rules
are `src/image/sheet.ts`. Checked against slice-icons.py on the seven Skyways sheets (54 frames,
every box identical); the spec runs on three of them cut down to a few KB
(`src/image/fixtures/`).

## `pix3 smoke` — run the game headless

`pix3 smoke [scene]` runs the game in Node — no browser, no editor, no dev server — for
`--frames N` fixed steps of 1/60 s (default 120) and reports everything that went wrong. It is the
behavioural check after `pix3 check` when no editor is connected; with the editor open,
`pix3_game_run` is the stronger one (it renders).

What runs: the project's scripts compiled with esbuild (as `validate` level 2 does, but bare
imports are bundled for real from the project's `node_modules` — Rapier, three addons — and only
what resolves nowhere becomes an empty module, reported as `W_SMOKE_STUBBED_IMPORT`), the scene
loaded from disk by the real `SceneLoader`, a real `SceneRunner` in manual time. Frame 0 is loading
and starting the scene (`onAttach`/`onStart`, then 128 event-loop turns so spawn chains land);
frame N is the N-th step. The run happens in a worker thread, so a script stuck in a loop is
stopped by `--timeout` (default 20 s).

`--seed N` and `--config '{"<nodeId>": {"<componentId>": {"moves": 3}}}'` set the run up through
`SceneRunner.setRunOverrides`: `scene.random` seeded (the same board every run), component config
overridden through the schema before the first `onStart`; a node, component or key the scene does
not have is a `console.error`, so an error of the run. `--ads reward | skip | unavailable` (or a
list by show order, `reward,skip`) decides every `platform` ad show (`RunOverrides.ads`); without it
a show is `unavailable`, as in a build with no portal adapter. `--locale <code>` starts the run
in that locale, `--storage memory | <snapshot> | <file>` from that save, `--size WxH` on that
canvas.

`--bot <name> [--bot-args '<json>']` plays `design/tests/bots/<name>.ts` in Node on the
`direct-action` channel: the policy is compiled with the project's scripts (one runtime), and
editor-core's `services/game-test/bot-host.ts` — the host the page and the editor tick policies
with, bundled into the smoke bundle as `bot-host.mjs` and held to `check-dist` with the page
host — ticks it from the runner's frame hook. `tap(node)` invokes the control's `click`
interaction, `press` / `axis` set the input service, `command()` dispatches; pointer gestures
(`tapAt`, `swipe`, `pinch`, `moveTo`) are refused, as on `direct-action` anywhere. The run ends at
the policy's `done()` (`--frames` defaults to 7200 with a bot, `--timeout` to 120); the report adds
`bot` (the policy's report) and a failed or crashed policy exits 1. With list values (`--seed
1..50`, `--config` / `--bot-args` / `--storage` repeated or a file with a list, `--locale ru,en`,
`--size a,b`) and `--parallel N` / `--check-determinism` / `--golden`, it is the grid of `pix3 play`
(below): a worker per combination, the same table, aggregate and exit rule — in a fraction of the
time, and exactly reproducible (manual ticks from the first one, no realtime boot).

Stubbed: rendering (a null renderer; post-processing never loads), audio (no Web Audio in Node),
input (no events), network (`scene.network` is null). Textures resolve empty, glTF models and
Spine skeletons referenced by nodes are not built; images a script loads through three's
`TextureLoader` "load" as blank 1×1 pictures (so preloaders finish). A small browser shim provides
`window` / `document` / canvas / `localStorage` / `matchMedia` / `requestAnimationFrame` (the
engine's own save, `scene.storage`, runs in memory and never touches that `localStorage`); any other
browser property a script reads is recorded, and an error right after such a read is
`E_SMOKE_DOM` with the read attached (`domAccess`).

Scene: the argument (`res://`, project-relative or a path) runs that one scene. With no argument
several run, one after another from one bundle, a line each (`src/smoke/select-scenes.ts`):

1. In a git work tree with uncommitted changes (staged, unstaged or untracked): the **top-level**
   scenes those changes reach — the scene itself, a prefab / `scenes/ui/` overlay it instances, a
   script exporting a class it attaches as `user:X`, a `res://` file it names. `--changed` forces
   this (exit 2 without git or without changes). Changes under `node_modules/`, `.yalc/` (a linked
   package copy), `.git/`, `.pix3/`, `dist/`, `.vite/`, `.cache/` are not project changes and are
   ignored, and a `*.spec.ts` / `*.test.ts` next to the scripts is not game code — a consumer
   project's `.yalc/@pix3/runtime/**` and its unit tests used to read as hundreds of changed
   scripts that reach no scene and widen every run to everything.
2. Otherwise — no git, nothing changed, a changed scene/script that reaches no top-level scene (a
   helper module, an unused prefab), or a changed `pix3project.yaml` — **every** top-level scene
   (not instanced by another, not under `prefabs/` / `ui/`, not a `.prefab` — those are only
   instanced, and a whole-project `pix3 validate` checks them as prefabs),
   `scenes/main.pix3scene` first (where the starters and the 1.x recipes put the game), then
   `defaultExportScenePath`, then by path.
   `--all` forces this.

It never picks `defaultExportScenePath` alone any more: in every 1.x recipe that is the menu, input is
empty, PLAY is never pressed, and a game whose `onStart` throws used to smoke green.

| Code | |
| --- | --- |
| `E_SMOKE_SCRIPT` | A script hook threw (`onAttach`/`onStart`/`onUpdate`…); the engine disabled that component |
| `E_SMOKE_DOM` | …and it was a browser API the shim does not provide (`domAccess` names it) |
| `E_SMOKE_TICK` / `E_SMOKE_COMMAND` | The engine tick / a game command handler threw |
| `E_SMOKE_CONSOLE_ERROR` | `console.error` (not the engine re-reporting one of the above) |
| `E_SMOKE_UNHANDLED` | An unhandled promise rejection, or a timer callback that threw |
| `E_SMOKE_LOAD` | The scene failed to load (missing prefab, invalid scene) |
| `E_SMOKE_SCRIPT_COMPILE` / `E_SMOKE_SCRIPT_IMPORT` | Scripts do not compile / throw at module top level |
| `W_SMOKE_MISSING_RESOURCE` | A `res://` file does not exist (the node loads without it) |
| `W_SMOKE_PENDING_COMPONENT` | A component type is not registered — it never runs |
| `W_SMOKE_COMMAND` | A `--command` named no registered game command, or its handler refused it |
| `W_SMOKE_UNTEXTURED` | A visible `Sprite2D` names a texture nothing loaded — a render would show a white quad |
| `W_SMOKE_CONSOLE_WARN`, `W_SMOKE_LOADER`, `W_SMOKE_STUBBED_IMPORT`, `W_SMOKE_STOPPED` | `console.warn`, loader warnings, an import replaced by `{}`, the game stopped itself |

Exit 0 = no errors (warnings allowed), 1 = errors, 2 = could not run (with several scenes, the
worst run decides): `E_SMOKE_NO_PROJECT`,
`E_SMOKE_NO_SCENE`, `E_SMOKE_BUNDLE`, `E_SMOKE_UNSUPPORTED` (no esbuild), `E_SMOKE_TIMEOUT`,
`E_SMOKE_CRASH`, `E_EDITOR_UNSYNCED` (a live editor named by `.pix3/dev.json` did not flush its
unsaved scenes first; `--no-sync` reads the disk as it is), `E_RUNTIME_VERSION` (the version gate:
the project installs another `@pix3/runtime` than the one bundled into this CLI, so a run would
test an engine the game does not ship). The human report prints the `game` snapshot whole — on one line when it is short, pretty-printed
and indented otherwise, cut only past 4 000 characters (`--json` always carries it whole).
`--json` prints `{ ok, scene, frames, framesRequested, firstFrameOk, errors:
[{ code, frame, script?, nodeId?, nodeName?, phase?, message, stack?, domAccess? }], warnings,
nodes: { start, end }, timingsMs: { compile, load, firstFrame, step: { total, mean, p95, max },
total }, scripts, domMissing, notes, game, logs, analytics?, haptics }` — `game` is the `registerGameDebug` provider's
`snapshot()` at the end (when the game registers one), `logs` the first `console.log` lines,
frame-stamped, `analytics` what the game tracked through `scene.analytics` (`{ total, dropped,
events: [{ name, props, frame }] }`, the last 500; absent when it tracked nothing), `haptics` every
`scene.haptics` call (`{ calls, byKind, byResult, eventsDropped, events: [{ kind, result, frame }] }`,
the last 500; headless every result is `unavailable` — the count is the point; one human line).
Stacks are source-mapped to the project's files. With no scene argument `--json`
prints `{ ok, selection: "changed" | "all", reason, changed?, runs: [<that report, per scene>] }`.
`--golden <file.json> [--write] [--tolerance …]` pins the run's end (one named scene) — see
"Goldens" below.

A green smoke run means nothing threw for N frames without input. It does not mean the game
plays: nothing was tapped, nothing was drawn.

## Goldens — `--golden` on `pix3 smoke` and `pix3 play`

A golden pins how a seeded fixed-step run **ends**, so a later change that moves it fails loudly:
`pix3 smoke <scene> --seed N --golden <file.json> [--write] [--tolerance '<path>=<eps>,…']`, and the
same flags on `pix3 play --bot <name> --seed N` (or `--run`; a page left to itself runs in real
time, so `play` refuses `--golden` without one). `--write` records the run into the file (a run
with errors, a failed bot or nothing to pin — no `registerGameDebug` snapshot and no tracked event —
is not written: `golden: NOT WRITTEN`, exit 1); without it the file is read before the run (missing
or not a golden → exit 2) and compared after it: `golden: MATCH`, or `golden: MISMATCH` with one
`path: expected → actual` line per difference (up to 50, then a count) and exit 1. `--json` adds
`golden: { file, status: "match" | "mismatch" | "written" | "not-written", diffs?: [{ path,
expected?, actual?, id? }], more?, reason? }` (a side with nothing there is left out). Every other
flag of the run (`--frames`, `--config`, `--ads`, `--storage`, `--bot-args`, …) is part of what the
golden pins: give the same ones each time.

The file: `{ "gameState": <the registerGameDebug snapshot at the end>, "analytics": [{ "name",
"props" }] }` — the events the game tracked through `scene.analytics`, in order, without their
frames (the last 500 of the run). Paths are the `gameState` predicate paths of `pix3_game_run`
(dot segments, a number indexes an array) rooted at the file: the predicate `score.best` is
`gameState.score.best` here, the second event's level `analytics.1.props.level`. The comparison
goes to every depth and is exact; an array whose items all carry a unique string or number `id` is
matched by it whatever the order (the path names the golden's index, `id` the item). `--tolerance`
lists the only numeric paths allowed to drift, each covering everything below it:
`--tolerance 'gameState.stats.avgMoves=0.01,gameState.units=0.5'`. Code `src/golden.ts`.

A **grid** (`pix3 play` or `pix3 smoke <scene>` with list values) pins its aggregate instead: `{ "aggregate": … }`,
paths under `aggregate.` — `--tolerance 'aggregate.numbers.gameState.ticks=5'`. A single run's
golden and a grid's are not interchangeable (exit 2 names which one the file is not).

## Replays — `--record` / `--replay` on `pix3 smoke` and `pix3 play`

A recording keeps what came from **outside** the game, at the tick it reached it — taps and drags
(canvas fractions, `pointerId`, cancel), keys, wheel, commands dispatched from outside (a bot's
`command`, `--command`), a trip to the background, a focus loss, ad outcomes — plus the run's
settings (`RunOverrides`, the save it started from) and every tick's time step, and checkpoints of
the game's `registerGameDebug` snapshot and live tree (every 30 ticks; `--every N`). The format is
the spec's "Replay files" (`docs/pix3-specification.md`). Code: `src/replay-file.ts`; the
runtime's `core/RunTape.ts`.

- `pix3 play [--bot <name> | --run …] --record run.pix3replay [--every N]` — the dev page (a build
  has no recorder: exit 2), with whatever drives it; the report says `recorded N tick(s): <file>`
  (`recorded: { file, ticks }` in `--json`).
- `pix3 smoke <scene> --record run.pix3replay [--every N] [--command …]` — the same in Node.
- `pix3 smoke --replay run.pix3replay` — **the guarantee**: Node, manual time, each recorded tick
  with its `dt`, loads let land before the next tick. The recording names the scene, the settings,
  the inputs and the length, so `--replay` takes no scene, `--frames`, `--command`, `--seed`,
  `--config`, `--ads` or `--golden`.
- `pix3 play --replay run.pix3replay` — the dev page in headless Chrome at the recorded screen,
  best-effort; on a divergence the page stays on that tick and `<file>.tick-<N>.png` is its picture.

Either replay prints `replay <file>: MATCH — N tick(s), M checkpoint(s)`, or `DIVERGED between tick
390 and 420` (`likely load timing` when a load or a scene change fell in that interval) with the
differing paths (`state.score`, `tree.player.p.0`, `commands.length`), the two checkpoints written
beside the file as `<file>.tick-<N>.recorded.json` / `.replayed.json`, and exit 1; `STOPPED` when
the game stopped or a recorded scene change never came. Record with `--every 1` for the exact tick.
A note says when the recording was made on other project files (`build` hash) and when a scene
started sooner than recorded (a fade, a slow load on the page: the replay skips those ticks). A
file that is not a recording is refused with every problem by line (`E_SMOKE_REPLAY_FILE`, exit
2). `--json` adds `replay: { file, ok, ticks, end, checkpoints, divergence: { from, to, paths,
morePaths, likelyLoad } | null, stopped, notes, buildChanged, snapshots?, screenshot? }`.

## `pix3 tree` — find your way around a scene

`pix3 tree <scene>` prints one line per node, indented by depth, from the YAML alone (no loader,
no project code — instant):

```text
scenes/main.pix3scene — 12 nodes
Group2D#game-root "Game Root" size=1080x1920 layout=stretch/stretch  components=[user:GameRules, user:TouchRules]
  CanvasLayer2D#hud "HUD" size=1080x1920 layout=stretch/stretch  components=[user:ScoreHud]
    Label2D#score-label "Score Label" text="SCORE 0" pos=(-340,850) layout=left/top
    Group2D#result-overlay "Result Overlay" ↳ instance res://scenes/ui/result.pix3scene (1 property) hidden
```

`--depth N` stops N levels below the roots (cut subtrees end in `… +K below`); `--types A,B` keeps
nodes of those types (or carrying those components; `instance` = prefab instances) with their
ancestors as `·` context lines; `--props` adds, under each node, the properties that differ from
the node type's defaults (read from a bare instance of the runtime class, through the disk-format
table — the one step that loads the runtime bundle); `--json` gives the same as nested
`{ id, type, name, depth, position?, size?, layout?, margins?, resolved?, hidden?, text?, groups?,
components, instance?: { path, rootType?, rootName?, overrides, properties }, props?, children }`.
On an instance
`overrides` counts every `overrides.byLocalId.*.properties` key (edits to nodes inside the prefab)
and `properties` the instance node's own `properties` keys (applied to the prefab root); the line
prints `(2 overrides, 1 property)`, or `(no overrides)` when both are 0.

A node anchored in the margin form (W21: `layout: { enabled, horizontalAlign, verticalAlign,
left?, right?, top?, bottom? }`, every side the alignment keeps written) holds `0` in the file for
the position component of an anchored axis and no `width`/`height` for a stretched one — the
margins are the rect. The line shows the margins beside the layout and, as `pos` / `size`, the
rect they give at the design size (the parent's size; `viewportBaseSize` for a root), the way
`Node2D`'s layout pass computes it; `?` where the file does not say enough (a parent or the node
without a size in the file):

```text
Group2D#hud size=1080x1920 layout=stretch/stretch(left=0,right=0,top=0,bottom=0)
  Group2D#bar pos=(0,-920) size=1000x40 layout=stretch/bottom(left=40,right=40,bottom=20)
    Group2D#knob pos=(480,5) size=20x20 layout=right/none(right=10)
  Sprite2D#unsized pos=(?,70) layout=left/none(left=10)
```

`--json` keeps `position` / `size` as the file has them and adds `margins` and
`resolved: { position: [x, y], size: [w, h] }` (`null` for `?`). A pre-W21 anchor (no margins in
the file) prints its file position as before.

`pix3 tree` with no scene is the project overview: manifest facts, the `user:` scripts, and every
scene/prefab/overlay with its node count, node types, components and instances (entry scene
marked `*`). Exit 0, 1 when a scene does not parse, 2 for bad arguments or a missing file.

## `pix3 grid` — a board's cells written into a scene

```bash
npx pix3 grid scenes/main.pix3scene --parent cells --prefab res://scenes/prefabs/cell.pix3scene \
  --rows 8 --cols 8 --checker '{"texture":{"type":"texture","url":"res://sprites/cell-b.svg"}}'
npx pix3 grid scenes/main.pix3scene --parent cells --prefab res://scenes/prefabs/cell.pix3scene \
  --rows 7 --cols 7 --step 140 --replace     # rewrite the cells an earlier run wrote
```

Writes rows × cols instances of one prefab as children of `--parent`, once: one `instance:` entry
per cell with `transform: { position: [x, y] }` and its overrides — the YAML core-tests/game18
typed 64 times, byte for byte. The grid is centred on the parent's origin, row 0 on top (Y up), the
step between centres is the prefab root's `width` × `height` unless `--step W[xH]` says otherwise.
Ids and names come from `--id` / `--name` patterns with `{row}` `{col}` `{i}` (default
`<prefab root id>-{row}-{col}`, `<prefab root name> {row}-{col}`); `--props '<json>'` overrides every
cell (the same placeholders fill its strings), `--checker '<json>'` the cells where row + col is odd.
The cells are **spliced** into the file's text — the parent's block `children:` gains them, an
empty `children: []` or a missing one becomes a block — so every other byte (comments, quotes,
`[0, 700]` spacing) stays as written. Refused, with nothing written: cells of the same pattern
already under the parent (an earlier run: `--replace` rewrites them where they were, keeping the
parent's other children), an id another node of the scene has, a parent that is a prefab
instance, more than 1024 cells (spawn those from a script). `--dry-run` prints the result,
`--json` the summary. It is a one-off write, not a node: nothing repeats at run time, and the
editor, `pix3 tree` and `pix3 validate` see ordinary instances. Code: `src/grid/`.

## `pix3 kit` — the agent kit

`pix3 kit` installs the agent kit into an existing project (one made without it, or after a CLI
upgrade); `pix3 new` runs the same step. What lands in the project:

| Path | What |
| --- | --- |
| `AGENTS.md` | Root rules (read by Codex, Cursor, …). If the project already has its own, it is kept and the kit goes to `AGENTS.pix3.md` (the command prints the line to add). |
| `CLAUDE.md` | `@AGENTS.md` (plus `@AGENTS.pix3.md` in that case). A `CLAUDE.md` of the project's own is never touched — the command prints the line to add. |
| `.claude/skills/pix3-{scene-format,nodes,scripts,verify,editor,model,mobile}/SKILL.md` + `reference.md` | Skills loaded on demand; the `reference.md` files are generated from `docs/` and the runtime's registry; `pix3-scene-format/pix3anim.md` is the `.pix3anim` format; `pix3-mobile` is the phone and native-shell recipe (Capacitor adapters, a cloud-save merge, texture budgets) |
| `.agents/skills/pix3-*/SKILL.md` | The same skills for Codex, which reads only this folder: the front matter of the real skill and a line that sends the agent to `.claude/skills/<name>/SKILL.md`. Generated with the kit, never edited by hand; not written where the project links one of the two `skills` folders to the other |
| `design/tests/screens.ts` | The screen gallery's list of states (`pix3 play --screens`), a one-state starter |
| `design/tests/bots/pix3-test-bot.d.ts` | Global types for bot policies (`Pix3TestBot`, `BotPolicy`, …): a policy is `export default { name, tick(bot) { … } } satisfies BotPolicy`, and the starter's `tsconfig.json` includes `design/tests`, so `pix3 check` type-checks it. The editor writes no project files; this is where the 1.x editor-written declaration went |
| `.gitignore` | `.pix3/*` with `!.pix3/kit-manifest.json` and `!.pix3/template.json` appended when no line ignores `.pix3` yet; existing content kept |
| `tsconfig.json`, `.pix3/tsconfig.check.json`, `.pix3/types/` | Only without a `tsconfig.json` of the project's own (see below) |
| `pix3project.yaml` | `metadata.agentKit: { version, files }` (everything else as written) |
| `.pix3/kit-manifest.json` | sha256 of every file the kit wrote |

Without `--update`, existing files are never replaced (missing ones are written; an unchanged file
from an older kit is reported `outdated`). `--update` replaces every kit file whose bytes still
match the hash in `.pix3/kit-manifest.json` and **skips** (and reports) every file edited since.
The starters ignore `.pix3/*` but not `.pix3/kit-manifest.json` (nor `.pix3/template.json`), so a
clone keeps the manifest. A project whose `.gitignore` ignores all of `.pix3/` (an older starter, or by
hand) loses it on a fresh clone, and every differing kit file then counts as
edited — replace that line with the three of the starter.

**The design record.** The kit writes no design doc, and `pix3 new` no empty skeleton (it would
rot). The kit's `AGENTS.md` has the agent write `design/GDD.md` with the first playable change and
read it before any other file: pitch, the hypothesis the prototype tests (the human's — an open
question until they state it), the loop as one turn (state → action → reward → what changed), what
is taken from the references and how the game differs, what is not in the prototype, decisions as
`X, because Y` (a departure from the genre's format among them), each screen's focal point (the line `pix3-verify` →
"Screens" checks the gallery against), open questions — at most 60 lines, superseded
lines replaced, nothing the scenes and scripts already say. A structural choice, or anything the
human decided or rejected, is recorded in the same turn, and the final report says which ("none"
otherwise). Before the first build the agent holds the loop against what the engine has and names
what is missing; a request from "not in this prototype" is flagged once and built in its smallest
form. It exists because intent, rejected options and scope otherwise live only in chat and
are lost on a new thread, a compaction or a switch of agent — after which the next agent "fixes"
a deliberate choice. A project with its own design doc keeps that one.

**Generated, not copied.** `scripts/build-kit.mjs` (run at `prepack`; a repo checkout regenerates
`kit/` automatically whenever an input changed) expands the templates in `kit-src/`: hand-written
prose plus `{{include:<repo path>#<heading>}}` / `{{include:<repo path>@<paragraph>}}` directives
over `docs/pix3-specification.md`, `docs/node-types-reference.md`, `docs/nodes-and-systems.md`,
`packages/cli/kit-includes/engine-api-map.md` and this README, and `{{generated:…}}` blocks
computed from code (the `core:` component table from the runtime's registry). Syntax:
`src/kit/generate.ts`. `src/kit.spec.ts` builds the kit and fails on drift: an unresolved
directive, a `pix3` command or flag not in the usage text, an `npm run` script the starter does
not have, a `pix3_*` tool, parameter or sync reason the bridge (`bridge-tools.ts`) does not have, a
retired 1.x in-editor tool, a verdict phrase `GameTestService` does not produce, a diagnostic code
no command emits, a node type the loader does not know, a property in the nodes skill's tables
that the disk-format descriptor (`packages/runtime/src/core/scene-disk-format.ts`) does not
accept, a `core:` component that does not exist, and a `.pix3anim` reference (`pix3anim.md`)
whose interfaces, fields, optionality, types or "Omitted →" defaults differ from
`packages/runtime/src/core/AnimationResource.ts` and `normalizeAnimationResource`, and bot-policy
types missing a member of `Pix3TestBot` / `BotPolicy` / `BotNodeView`
(`packages/editor-core/src/services/game-test/game-bots.ts`).

### `pix3 kit --migrate` — a 1.x project's kit to 2.x

Plan §A.4 step 2. It migrates **the kit only** (`src/kit/migrate.ts`), and reports every change:

| What | How |
| --- | --- |
| `.mcp.json` | the 1.x `pix3 mcp --workspace` server (`npx -y @pix3/cli@1.x mcp …`, or the dev `node …/packages/cli/src/index.ts mcp`) is removed; other servers stay; a file left empty is deleted |
| Retired kit files | files in `.pix3/kit-manifest.json` that the 2.x kit no longer ships: deleted when unchanged, kept and reported when edited |
| `pix3project.yaml` | `metadata.pix3Hybrid` (the 1.x cloud link) removed, its value printed; `metadata.agentKit` rewritten |
| The kit | installed with `--update` semantics: unchanged 1.x kit files replaced, edited ones kept; an edited one that still mentions `pix3 mcp` / `pix3 serve` / `pix3 read` / the live channel / the in-editor tools is flagged `STILL 1.x` and the 2.x text written to `.pix3/kit-migrate/<path>` for a manual merge |

Never touched: anything outside the project (`~/.codex/config.toml` — the report says to delete a
1.x `[mcp_servers.pix3]` table), a project `.codex/config.toml` (reported when it runs `pix3 mcp`),
the project's own `AGENTS.md` / `CLAUDE.md` (an edited copy of the 1.x kit's `AGENTS.md` is
reported), scenes, scripts, assets, `package.json`, `vite.config.*`. The 2.x agent config is
`pix3 agent-setup`'s (the report says to run it). Moving a 1.x project onto Vite (`pix3()` in
`vite.config`, plan §A.4 step 3) is optional and by hand; the report notes a project without
`@pix3/vite-plugin`. A second run finds nothing to migrate. Spec: `src/kit/migrate.spec.ts`
(a 1.x-shaped starter, edits kept, idempotence, a copy of `../DeepCore` when present).

### Script types (`.pix3/types/`)

`scripts/build-runtime-types.mjs` (at `prepack`; rebuilt on demand in a checkout when the runtime
sources change) runs `tsc -p packages/runtime/tsconfig.types.json` (declarations of what
`src/index.ts` reaches — no specs, samples or `testing/`) into `runtime-types/@pix3/runtime/`, and
copies `@types/three` (without its `node_modules`) to `runtime-types/@types/three/` — the runtime's
public types extend three.js. The tarball carries that tree packed into one file,
`dist/runtime-types.json` (see "Package layout" below); the installed CLI expands it on first use. `lit` (re-exported `property`/`state` decorators), `postprocessing`
and the Spine runtime are not shipped: they are only reached from inside declaration files, which
`skipLibCheck` leaves alone (they type as `any`). In a project without its own `tsconfig.json`:

```text
.pix3/types/@pix3/runtime/**      the runtime's .d.ts (+ package.json with the version)
.pix3/types/@types/three/**       three.js types
.pix3/types/version.json          which CLI build wrote them
.pix3/tsconfig.check.json         paths → ./types/…, strict, noEmit, skipLibCheck, lib ES2022 + DOM,
                                  include ../scripts/**/*.ts and ../src/scripts/**/*.ts
tsconfig.json                     { "extends": "./.pix3/tsconfig.check.json" } — so an IDE sees them
```

## `pix3 gap` — what the agent had to work around

Plan §G.3 «Чего не хватает?», §G.4. `pix3 gap "<what was missing>" --kind
capability|tool|node|doc|other [--detail <text>] [--context <file or task>] [--agent <name>]`
appends one line to the project's `.pix3/gaps.jsonl`:

```json
{"ts":"2026-10-10T12:00:00.000Z","agent":"claude-code","kind":"node","summary":"no 9-slice panel node","detail":"built from 9 Sprite2D","context":"scenes/ui/shop.pix3scene"}
```

`agent` comes from `--agent`, else the environment (`CLAUDECODE=1` → `claude-code`, a `CODEX_*`
variable → `codex`), else it is left out; the summary is one line of ≤200 characters. One
`O_APPEND` write per record, so two agents never interleave. `pix3 gap --list [--json]` prints
them. The kit's `AGENTS.md` tells the agent to record a gap only after it worked around
something Pix3 lacks — not its own mistakes or the game's features. A CLI command rather than a
bridge tool: it needs no editor, and on a Remote SSH host it runs where the project is. `.pix3/`
is gitignored in the starters: the file stays with the checkout.

## `pix3 editor` — the editor in Chrome, for the agent

Plan §D.3 / §D.4 / §D.5. Idempotent; run it from the project (or `--project <dir>`):

1. **Dev server.** `.pix3/dev.json` (written by `@pix3/vite-plugin` while Vite listens: `url`,
   `editorUrl`, `port`, `pid`) is probed with `GET <url>__pix3/api/hello`: the
   answer has to be the plugin's JSON (`versions.plugin`, `revision`, `root`) for this very
   project, a bare 200 is not enough (`src/editor/hello.ts`). A live server is reused; a stale
   record (no answer, another program or another project on the port) is reported and ignored, and `node_modules/vite/bin/vite.js` is started **detached**
   (`process.execPath`, `cwd` = the project, output in `.pix3/dev.log`), and the command waits
   up to 15 s for the new `dev.json`. `--port <n>` passes `--port --strictPort` to Vite.
   `--stop` sends SIGTERM to the recorded pid (and drops a record whose process is gone).
2. **Chrome, owned.** `PIX3_CHROME` names the binary (a wrapper script works if it `exec`s
   Chrome: the pipe is fds 3 and 4), else the platform's usual place (`google-chrome` /
   `chromium` on the PATH, `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
   `%ProgramFiles%\Google\Chrome\Application\chrome.exe`). `pix3 editor` starts a **detached
   Chrome owner** (`pix3 __chrome-owner`, log in `~/.pix3/chrome-owner.log`) and returns once its
   proxy answers; the owner launches Chrome with `--app=<editorUrl>
   --user-data-dir=~/.pix3/chrome --remote-debugging-pipe` — **no debugging port** — no first run,
   no default-browser check, background throttling off (`--disable-background-timer-throttling
   --disable-renderer-backgrounding --disable-backgrounding-occluded-windows`) and the popup
   blocker off (`--disable-popup-blocking`: the editor opens the agent's game page with
   `window.open` from a bridge call, which carries no click — spec "Play and Debug Mode"). The owner lives
   exactly as long as Chrome: Chrome gone → the owner closes every client, removes
   `~/.pix3/chrome.json` and exits; the owner gone (killed) → the pipe closes and Chrome exits
   with it. `--stop-chrome` asks the owner to close Chrome. Then, launched or reused, the editor
   tab is checked in the proxy's `/json/list` and, when it is not there, opened through the proxy
   (`Target.createTarget`: a new window, a tab in a headless Chrome) and checked again — a binary
   that ignores `--app` (`PIX3_CHROME` pointing at a `chrome-headless-shell`) still gets its tab,
   and `pix3 editor` fails rather than print success without one. A second project gets its tab
   the same way: the profile is never launched a second time (a headless one would start a
   second Chrome that nobody owns and `--stop-chrome` would not end). `--headless` opens the URL
   as a plain tab with `--headless=new` (headless Chrome ignores `--app`). On Linux, with no Chrome on
   the PATH, the newest Playwright Chromium in `~/.cache/ms-playwright` (`PLAYWRIGHT_BROWSERS_PATH`)
   is used; `--no-sandbox` is added where Chrome's sandbox cannot start (root, user namespaces
   off, Ubuntu's AppArmor userns restriction on a build without a distro profile;
   `PIX3_CHROME_NO_SANDBOX=1|0` decides by hand). `--no-chrome` stops after the server;
   under `SSH_CONNECTION` Chrome is not launched — see [Remote SSH](#remote-ssh--vs-code-on-a-remote-host-chrome-on-your-machine).
3. **The token proxy (9333).** The owner serves `ws://127.0.0.1:9333/pix3` (the browser target;
   `…/pix3/page/<targetId>` for one page) and `GET /json/version`, `/json/list` (`/json`) on
   loopback. Every request needs `Authorization: Bearer <token>`, the token of
   `~/.pix3/cdp-token` (32 random bytes, base64url, mode 0600, created once by whichever command
   needs it first; delete the file to rotate, then `agent-setup --repair` and a new Chrome);
   a request with an `Origin` (any web page) or a non-loopback `Host` is refused (403), a
   missing or wrong token is 401 — a WebSocket is refused before the upgrade. Several clients
   share the pipe (chrome-devtools-mcp, a harness, `pix3 editor` itself): each gets its own root
   session (`Target.attachToBrowserTarget`, or `attachToTarget {flatten}` for a page), message
   ids are remapped per client, events go only to the client owning their session, another
   client's session is "not found", a client that leaves is detached with its child sessions.
4. **The port.** The check sends `X-Pix3-Challenge` and **no token**: a proxy answering with the
   proof that it knows our token (`X-Pix3-Proof`, the HMAC of [Remote SSH](#remote-ssh--vs-code-on-a-remote-host-chrome-on-your-machine))
   = ours → reused (only then is it asked, with the token, for its tabs; when the editor tab is
   open there, nothing is launched). A proxy without that proof (another user's, another
   `PIX3_HOME`, a squatter), a foreign DevTools endpoint or any other listener — none of which
   ever sees the token — → the next of 9334–9339, with a line per skipped port, the chosen one
   recorded in `~/.pix3/chrome.json`, and the reminder to run `pix3 agent-setup --repair` (a
   running Codex / Claude Code session keeps the old endpoint: new thread). A plain DevTools port
   with a `/__pix3/` page (or on the recorded port) is the P1 launch (open port, no token): it
   holds the profile, so `pix3 editor` stops and says to close that Chrome. When the port is the
   usual one but the project's `.mcp.json` / `.codex/config.toml` entry is not the current launch
   (an older one — `--wsHeaders` with the token on its command line, `--browserUrl`), or the
   `~/.pix3/cdp-mcp.json` it names holds another port or token, it says to run
   `pix3 agent-setup --repair`. `--cdp-port <n>` moves the preferred port
   (test harnesses). `PIX3_HOME` relocates `~/.pix3`.

Keepalive is the editor's: every bridge call keeps its loops running for 60 s, agent play until
it stops (`AgentKeepaliveService`); the Chrome flags above keep Chrome from throttling the tab.

## `pix3 agent-setup` — chrome-devtools-mcp for Codex and Claude Code

Plan §D.6. Writes project-level config, idempotently:

- Claude Code — `.mcp.json`, `mcpServers["pix3-browser"]`, other servers kept;
- Codex — `.codex/config.toml`, the `[mcp_servers.pix3-browser]` table (`startup_timeout_sec =
  20`, `tool_timeout_sec = 300`: `pix3_game_run` outlives the 60 s default), replaced as a whole,
  every other byte of the file kept.

The entry is `npx -y chrome-devtools-mcp@1.10.1 --categoryExperimentalThirdParty=true
--experimentalVision=true --config=<~/.pix3/cdp-mcp.json>` (`cmd /c npx …` on Windows;
`experimentalVision` enables `click_at {x, y}`, the agent's input at the coordinates
`pix3_scene` returns as `screen`). `~/.pix3/cdp-mcp.json` (mode 0600, written by this command,
rewritten whenever the port or the token moves) holds `wsEndpoint` = `ws://127.0.0.1:<port>/pix3`
and `wsHeaders` = `{"Authorization":"Bearer <token>"}`: 1.10.1's `--config` reads a JSON object
with the flags' own options and coercions (`build/src/config/mcp-options.js`; `wsEndpoint` /
`wsHeaders` in `build/src/config/browser-options.js`, `wsHeaders` parsed as a JSON object); with
`wsEndpoint` puppeteer connects to that WebSocket only, sending the headers on the upgrade, and
makes no `/json/*` request. So **the token is in no project file and on no command line** (every
user of a box can read every process's command line). The version is **pinned**:
the third-party tool category is experimental and may move in a minor release, so it changes
only after the S4 transport run is repeated (`CHROME_DEVTOOLS_MCP_VERSION` in
`src/agent-setup/config.ts`); the inline fallback (`window.__PIX3_DEBUG__.call`) works on any
version. The port is `--cdp-port`, else what `~/.pix3/chrome.json` recorded, else 9333; the token
is `~/.pix3/cdp-token` (created here if `pix3 editor` has not run yet). `--remote` is the same
shape for an agent on a Remote SSH host, with `~/.pix3/remote-cdp.json` (see Remote SSH below).

The project files name a path in this machine's home, so the starters' `.gitignore` keeps
listing `.mcp.json` and `.codex/config.toml`. An entry that already matches is `up to date`; one
that differs (another version or config file, the P1 `--browserUrl` launch or the earlier
`--wsEndpoint` + `--wsHeaders` launch that carried the token, each named as such) is reported as
drift and exit 1 — `--repair` rewrites it after copying the file to `<file>.bak` (the `.bak` of a
`--wsHeaders` entry still holds the token: delete it); that is the migration of a P1 or an early
P2 project.
Nothing is done to a sandbox: Codex must be allowed to reach `127.0.0.1` once when it asks.
The alternative for every project at once is printed (`claude mcp add --scope user …`, or the
table in `~/.codex/config.toml`).

**The proxy (plan §D.5).** Chrome opens no debugging port; the only way in is the proxy with the
token, so another local user, a web page or a process that cannot read `~/.pix3/cdp-token`
cannot drive the editor's Chrome (checked: `../pix3-e2e/editor-e2e/gate-p2.mjs`). Same-user
processes can read the token file — the boundary is the user account, as for any file in the
home directory. Chrome on macOS / Windows is untested (`.plans/done/agent-bridge.md` debt).

## `pix3 play` — the game's page, or the build, in a headless Chrome

```bash
npx pix3 play                                  # the running dev server (?clean), else dist/
npx pix3 play dist --bot swiper --size 390x844 --screenshot shot.png
npx pix3 play --bot round --seed 7 --config '{"game-root":{"rules":{"moves":3}}}' --shots shots/
npx pix3 play dist --run '{"bot":{"name":"round"},"until":[{"kind":"gameState","path":"won","op":"eq","value":true}]}'
npx pix3 play https://example.com/game/ --seconds 5 --json
npx pix3 play dist --profile --seconds 8         # a performance report of the run (dev or dist)
npx pix3 play --tree                             # the running game's object tree at the end
npx pix3 play --screens --locale all --size 390x844@2,360x640@2   # the screen gallery
```

A private headless Chrome (its own temp profile, CDP over `--remote-debugging-pipe`, the Chrome
`pix3 editor` would use; `--no-sandbox` where it needs one) opens the page at a phone's CSS size
(`Emulation.setDeviceMetricsOverride`, `--scale` the device pixel ratio, touch emulation on), waits
for `__PIX3_PLAYER__.status` to say `running`, and reports page exceptions, `console.error`, the
player's errors, the game's `registerGameDebug` snapshot and, with `--screenshot`, a PNG. Exit 0 =
booted, frames went by, nothing threw, the bot or the run passed; 1 = otherwise (a page that says
`running` with no frame counted is an error too); 2 = could not run. Code: `src/play/`.

The dev server is the one `.pix3/dev.json` names, asked first (`/__pix3/api/hello`): a server that
does not answer, or is not this project's Pix3 editor, is refused with exit 2 (start it, or play `dist` explicitly) — the run does not
fall back to an old build. A page that never gets a running player says why: the navigation error,
or the page's requests that failed or answered ≥ 400 (a module Vite refused).

**The page's test tools.** `--run` and `--bot` drive the game through the test host on the page
itself, `window.__PIX3_PLAYER__.tools.call(name, params)` (`packages/editor-core/src/services/
game-test/page-test-host.ts`: the editor's own `GameTestService`, `GameInputService` and
`BotSession` behind a `GameRuntimeHandle` over the page's player). On the dev server the page
imports it (`__PIX3_PLAYER__.loadTools()`, `virtual:pix3/dev`: editor-core's prebuilt
`dist/page-test-host.js`, with `@pix3/runtime` and `three` the page's own) and plays the policies
Vite serves (`virtual:pix3/bot-policies`, like the editor); `?debug` loads it too. A build has no
such import: the CLI injects the host as an IIFE (bundled into `dist/play/prebuilt/` at `prepack`,
from source in a checkout) and the policy it compiles with the project's esbuild; neither carries
`@pix3/runtime` (a shim recognises the page's nodes by shape and brings the few runtime values the
host calls; `three` is a second copy there, math only). Tools: `game_run`, `game_controls`,
`game_cancel`, `bot_start` (`pace: 'realtime'` for a recording); a refusal is `{ok: false, reason, detail}` as on the bridge. One run
at a time (`run_active` for the second); a cancelled run, or one whose page goes away
(`pagehide`), cancels the pointer it held, lets the game run on and hands its frames back to rAF.
While a run holds the page its frames come from `BackgroundTicker`'s worker when the page is
hidden (a hidden page gets no rAF).

`--run '<json>'` is one `pix3_game_run` on the page, with the bridge tool's params (`until`/`fail`
predicates, `watch`, `monkey`, `bot` on `physical-input` or `direct-action`, `control`,
`maxFrames`, `maxWallMs`, `pauseOnOutcome`, …) and its report (`run` in `--json`, a verdict line
in the human one); it passes when an `until` is met or the policy's `done(true)` ends it. As on
the agent's game page: the negative control restores the starting state only through the
game's `reset(seed)` — the page does not restart a scene in place (a fresh game is a fresh page
load), so a game without one gets `isolation: none` and an `inconclusive` control — and reach
proofs last as long as the page (it does not write `design/tests/reachability.json`). `--bot` is
the realtime shorthand for a policy alone: `design/tests/bots/<name>.ts` with the page world
(taps, swipes and keys are DOM events on the canvas, `physical-input` only), ticked by
`SceneRunner.subscribeFrameStats`, with real pictures for `bot.screenshot`.

While a bot plays, the runner ticks a fixed 1/60 s per frame (`setTimeMode('fixed')`) whatever the
headless page paints, so `bot.frame` is game time; the budget is `--frames` game frames (default
7200) with `--seconds` as the wall-clock safety net (default 300; a heartbeat on stderr every 15 s,
and a page that reloads under the bot ends the run with that reason), the runner ticks four logic
frames per painted one (a picture or the verdict paints its own tick), and the game stays paused on the
frame of `done()` (what `--screenshot` then shows). `bot.screenshot(name)` pauses the runner on the
policy's frame; the CLI's poll (every 50 ms: `finished`, `frame`, the next picture) captures
`<name>.png` into `--shots <dir>` and resumes it. `bot.background(ms)` sends the game to the
background and back in one call (`scene.app` handlers, held pointers dropped, a 0 s first tick).
`--bot-args '<json>'` is the policy's `bot.args`. `bot.pinch(center, scale, frames?)` puts two
touches 60 CSS px either side of a world point and scales the gap to `scale` over the frames
(default 12; `BotPinch` in `game-bot-world.ts`), both lifted at the end — the pinch-zoom of a map or
a camera, `physical-input` only. `--locale <code>` starts the run in that locale
(`RunOverrides.locale`, ahead of the project's default).

**The screen gallery.** `--screens` photographs every state listed in `design/tests/screens.ts`
(the kit writes a starter; `ScreenState` is declared in `design/tests/bots/pix3-test-bot.d.ts`):
`export default [{ name, overrides, scene?, policy? }] satisfies ScreenState[]`. A state is *set*,
not played to — `overrides` is its `RunOverrides` (config, a storage snapshot, seed, ads, reduced
motion), `scene` another scene to boot (dev server only), `policy` a bot that walks there and ends
with `done(true)` (its `bot.screenshot` pictures are kept as extra tiles); without a policy the
picture is taken after `--seconds` (default 2). One picture per state × `--locale` (`all` = the
project's locales, `localization:` or `locales/*.json`; the axis wins over a state's own
`locale`) × `--size`, each a fresh load in a browser context of its own, `--parallel N` at a time;
`--only a,b` picks states. Into `--shots <dir>` (default `.pix3/screenshots/screens-<time>/`):
`<name>.<locale>.<size>.png`, `index.html` — the contact sheet, a row per state, each tile
labelled in its corner as on `pix3 render`'s sheet, an errored one outlined red — `sheet.png`
(that page photographed by the same Chrome; scaled down past 16000 px), `sheet-blur.png` (the
same sheet without the check boxes, under a gaussian blur of σ = 1.5 % of the first tile's width —
the squint test) and `screens.json` (`{ out, html, sheet, blurred, pictures: [{ screen, locale, size,
file, status, errors, shots, checks }] }`, also `--json`). The flags that set a run (`--bot`,
`--run`, `--seed`, `--config`, `--storage`, `--scene`, `--golden`, `--record`, …) are refused: they
belong in a state. Exit 1 when a picture errored (a page error, a policy that did not end
`done(true)`), 2 when the list does not load — never for a check.

**The checks.** Before each picture the runner is paused and a frame drawn; the page measures it
(`packages/vite-plugin/player/debug/screen-checks.ts`) and the frame is taken three times: as shown
(the picture), again (it must match itself pixel for pixel), and with every caption hidden. `checks`
of a picture: `{ viewport, targets, texts, violations, covered, notMeasured }` — `viewport` the page
in CSS px, `targets` / `texts` how many were measured, each violation `{ check, node, type, name,
measured, threshold, box }` with `box` in the viewport's CSS px:

- `tap-size` — a press target's shorter side under 44 CSS px; `measured` `{ width, height }`. A
  target's area is where the runtime's pick (`UIControl2D.pointerTargetAt`) answers that control,
  measured by asking it across the screen, so the design fit, the safe area, a Camera2D and the
  screen's edge are in it, a rotated control gives its own sides and a control partly under a
  blocker (`blocksPointerInput`) or another control is measured by the part a finger still
  reaches; a disabled one and one covered everywhere are left out. A node a script hit-tests
  itself (`containsScreenPoint` on a pointer event) is not a target here.
- `text-size` — a caption's font (`labelFontSize` through every scale to the screen, not the
  glyphs' height) under 16 CSS px; `measured` in CSS px.
- `contrast` — under 4.5:1, or 3:1 from 24 CSS px; `measured` `{ median, worstQuartile }`. The
  glyph mask is where the shown and the captionless frames differ inside the caption's box; the
  text colour is the shown frame there (as drawn: opacity, effects), the background the other one;
  with an outline the better of fill and outline counts; `median` (what decides) is the text
  against the background's median, `worstQuartile` the 25th percentile of the text's contrast with
  each background pixel (a busy background). A caption it cannot read — the frame
  did not repeat itself, or no glyph pixel is on the picture — is in `notMeasured` with the reason,
  never estimated. Icons are not checked.
- `covered` (not a warning) — a caption drawn under something that hides it: every sample point of
  its box (the centre and four points near the corners) is inside a visible mesh of a later paint
  slot — the overlay band (`CanvasLayer2D`) after the main 2D pass, then the `renderOrder` the
  runtime stamps from tree order and z — whose material opacity is at least 0.5, another caption's
  glyph plane excepted. Neither `text-size` nor `contrast` is judged for it; each entry is
  `{ node, type, name, box, by }`, `by` the node over its centre. A modal's dimmer over the HUD is
  the case it is for (PipeBlast: 17 HUD captions under the result and settings dimmers), whether or
  not the dimmer blocks input; the captions on the card above the dimmer are judged as usual.
  What it misses: a mesh's box counts as solid, so a sprite mostly transparent over a caption (a
  glow, a frame with a hole) covers it though the text shows; a cover under 0.5 opacity never does.

On `sheet.png` each violation is a box over its node (red a target, orange a font, dashed magenta
a contrast; `index.html` shows the finding on hover); the human report lists them under the
picture. Warnings, not failures: a board of cells under 44 px is allowed when the report says why
(kit `AGENTS.md`). Only the end picture is checked, not a policy's `bot.screenshot` tiles.

**The run grid.** List values make one run per combination, each a fresh load in a browser context
of its own (`Target.createBrowserContext`: its own storage), with `--bot` or `--run`:
`--seed 1..50` (or `1,4,9`), `--size 390x844@3,360x640@2` (each size its own scale), `--locale
ru,en`, and `--config` / `--bot-args` / `--storage` repeated or given a file holding a JSON list.
`--parallel N` runs N at a time (each page paints in software — mind the cores);
`--check-determinism` plays every combination twice and names the `gameState`/`analytics` paths
on which the two ends differ. The report is a row per combination (its label — the axes that vary
—, verdict `pass` / `fail` / `crash` / `error`, the bot's frames, `haptics` counts `{ calls, byKind,
byResult }` without events, the snapshot, its errors) and the
aggregate (`--json`: `{ runs, aggregate, golden? }`): the share of each verdict; `numbers` — every
number in the snapshots by path (`gameState.score`; an array counts by `….length`) with `n`, `min`,
`median`, `p90` (linear between ranks), `max`, six significant digits; `outcomes` — every string or
boolean value's share. `--golden` pins the aggregate. `--record`, `--replay`, `--screenshot`,
`--profile`, `--tree` take one run; `bot.screenshot` pictures go under `--shots <dir>/<label>/`.
Exit 1 when a run errored or crashed, a combination ended differently twice or the golden
differs; a lost round is a result the aggregate counts. A counter of realtime ticks the game runs
before the bot starts drifts by a tick or two between loads (the page boots in real time) — it
shows up under `--check-determinism`; leave it out of the snapshot or give it a tolerance. Code
`src/play/grid.ts`.
`--safe-area T,R,B,L` emulates the page's `env(safe-area-inset-*)` (CSS px) through
`Emulation.setSafeAreaInsetsOverride`, dev or `dist`, for `layout.safeArea` nodes. With it, every
picture (`--screenshot`, `bot.screenshot`) shades the unsafe bands in translucent magenta with a
dashed edge — fixed, pointer-transparent divs added to the page for the capture and removed right
after, so the game never sees them — which makes "nothing under the notch" a thing to look at
(core-tests/game18 worked it out by arithmetic); `--no-safe-area-overlay` takes them off.
`--reduced-motion` forces `scene.app.reducedMotion` for the run (`RunOverrides.reducedMotion`): a
quarter of every shake, no `flash` — what a player with the system setting sees.
`--storage memory | '<json>' | <file>` is the save `scene.storage` plays with (`RunOverrides.storage`):
`memory` starts empty, a snapshot (`{"version":1,"data":{…}}`, what `scene.storage.export()`
returns; inline or a file) starts from it — in memory either way, so a run never reads or writes
the page's real save. A returning player, a broken save, a migration: one flag each.
`--ads reward | skip | unavailable | <a,b,…>` decides every `platform.showRewarded` /
`showInterstitial` (`RunOverrides.ads`; one outcome for all shows, or one per show in order,
`unavailable` past the list), whatever adapter the game installed — without it the dev page shows
its placeholder sheet (a few seconds of real time; the game stands paused) and a build answers
`unavailable`.
`--seed N` / `--config '<json>'` / `--reduced-motion` / `--storage` / `--ads` are injected before the page loads
(`Page.addScriptToEvaluateOnNewDocument` → `globalThis.__PIX3_RUN__`), dev and `dist` alike; the
player's `devRunOverrides` (`virtual:pix3/dev`: `?run=`, else that global — the build reads the
global only) hands them to `SceneRunner.setRunOverrides`. A bot run defaults to `--scale 2`.
The report carries `sounds: { requested, last: [{ sound, frame }] }` read from the page's
`scene.audio.requested()` (a clip path or `sfx:<preset>`, the runner frame) — absent when the
game asked for no sound; `pix3_game_run` answers the same field for its run. Likewise
`analytics: { total, dropped, events: [{ name, props, frame }] }` — what the game tracked through
`scene.analytics` (the last 500 events, sink or no sink), absent when it tracked nothing; the human
report prints the event names. `haptics` is the same field as `pix3 smoke`'s (every
`scene.haptics` call with its frame and result; on a desktop page all `unavailable`); never part of
a golden. `--golden <file.json> [--write] [--tolerance …]` pins the end of a
`--bot` / `--run` round (the snapshot and those events) — see "Goldens" above.

`--tree` prints the running game's object tree at the end of the run (`tree` in `--json`:
`{count, truncated, roots}`, each object `{id, nodeId, type, name, visible, instances, children,
more}`), dev and `dist` alike: the same walk as the debug overlay's Scene tab and
`__PIX3_PLAYER__.debug.tree()` (`packages/vite-plugin/player/debug/tree.ts`, in `page-debug.js`)
over the live `THREE.Scene` — the nodes (`Type#id`) and every object the game made at run time
under them (`Type "name"`: spawned meshes, an instanced pool with `×N`), `hidden` for an object
whose own `visible` is false; at most 250 children per object and 5000 in all (`more`,
`truncated`).

`--profile` adds a performance report of the run (`profile` in `--json`, a block in the human
report), dev and `dist` alike: the CLI evaluates the debug overlay's collector in the page
(`packages/vite-plugin/player/debug/profile.ts`, bundled beside the test host into
`dist/play/prebuilt/page-debug.js`; the player ships none of it), so a built page — on any
runtime that has `SceneRunner.subscribeFrameStats`, 2.0.0-alpha.5 included — is profiled like
the dev one. It subscribes to the runner's frame stats as the overlay does and reports, over the
measured window: the **wall-clock interval between animation frames** (mean, p50/p95/p99, worst,
frames longer than 33.4 ms), the game's **work per frame** (every tick's logic plus the paint),
**logic per tick** and **per frame**, **render per painted frame**, the `FrameProfiler`
**activities** the game reports through `scene.reportFrameProfilerActivities` (self ms per tick,
mean and max; the engine reports none of its own), **renderer counters** of the painted frames
(draw calls and triangles mean / max, geometries, textures, programs, and programs linked during
the window — each one a main-thread stall; it is the net change of the program count, so a
program linked and deleted again inside the window — a shader variant only freed nodes used —
reads 0: suspect that when render p99 / max spikes with a flat count), **JS heap** (start, end, peak; Chrome is launched with
`--enable-precise-memory-info`), the Long Animation Frames, and the device with its GPU string.

How the numbers are kept honest: the first second (and at least 5 frames) after the profile
starts is warm-up and excluded (shader links, texture uploads, JIT); the profile starts after the
bot set its time mode. The runner notifies once per logic tick, so the collector groups the ticks
of one animation frame (all ticks of a rAF callback run synchronously; a microtask queued by the
first closes the group) — with `--bot` that is four fixed 1/60 s ticks and one paint, and logic
per tick is reported apart from logic per frame; the frame interval is measured on the wall clock,
never from `dt` (which is the authored 16.7 ms in fixed mode). The interval across a pause (a
bot's `bot.screenshot`, which also repaints) is dropped, and that frame's counters are not
sampled. Headless Chrome renders WebGL with SwiftShader: the report says so (`softwareGpu`), and
then render ms, the frame interval and fps are CPU rasterising, not a device; logic ms,
activities and the renderer counters are representative. `outside the runner` is the frame
interval minus the game's work — on SwiftShader mostly the GPU process rasterising what the paint
submitted. The page's frame rate also follows the box's load: compare runs on the same machine.

## `pix3 render` — look at a model from several sides

```bash
npx pix3 render scenes/prefabs/house.pix3scene                 # iso, front, right, top → one PNG
npx pix3 render res://scenes/main.pix3scene --node island-3 --views iso,game,below --size 384
npx pix3 render prefabs/mill.pix3scene --views all --lights studio --json
npx pix3 render prefabs/ship.pix3scene --views iso --reference design/ship-concept.png
```

A scene or prefab — or one node of it (`--node`, the rest hidden) — drawn from several sides into
**one PNG sheet** (two columns, each tile labelled with its view), in a private headless Chrome.
It exists because an agent that builds a model from `GeometryMesh` parts cannot see it: read the
sheet, fix the normals, the proportions, the gaps, render again. The scene loads and its
components start as in play (`core:MergeStatic` merges and bakes in `onReady`; the project's
scripts are compiled against the page's runtime and registered), `--frames` frames run, then a
camera framing the visible meshes takes each view. No dev server or editor: the CLI serves the
project folder itself on 127.0.0.1. It prints the PNG path (default
`.pix3/renders/<scene>[-<node>].png`), the mesh, draw-call and triangle counts of a view, the
model's size, which lights were used, and what each `core:MergeStatic` did (parts, vertices, ms).

Views: `iso` (35°/30°), `front` (0°/8°), `right`, `back`, `left`, `top`, `below` (35°/−30°),
`game` (0°/50°), `all`, or `azimuth:elevation` in degrees (azimuth 0 looks from +Z, 90 from +X).
Lights: `auto` (the scene's, a studio rig when it has none — a prefab), `studio`, `scene`.
Exit 1 when the scene fails, nothing is visible or the page logged an error; 2 when it cannot run
(no Chrome, no such file). Code: `src/render/` — `command.ts` (server, Chrome, report),
`page-host.ts` (the page: `SceneRunner` in manual time, the framing camera, the sheet; prebuilt
into `dist/render/prebuilt/` by `scripts/build-render.mjs`), `bundle.ts` (that build and the
project scripts' compile, `@pix3/runtime` / `three` taken from the host). The views, the
isolation, the framing camera and the sheet are the runtime's `renderModelSheet`
(`packages/runtime/src/nodes/3D/model-sheet.ts`), shared with the editor's `pix3_render_model`
(`pix3 bridge render`), which draws the open scene instead.

**How it reads** (every render; one `look:` line, `look` in `--json` with each view's under
`look.views`). Measured inside the model's exact mask — each view is drawn a second time against
another clear colour and a pixel is the model's where both agree — minus its 1-px boundary ring:
linear-light Rec.709 luminance p10/p50/p90 (mid grey `#808080` ≈ 0.22), the near-black share
(luminance < 0.01), the median HSV saturation of the sRGB values over the pixels bright enough to
carry one (luminance ≥ 0.05, and their share), and the flat share (pixels whose right and lower
neighbours have the same luma — a diagnostic; low-poly faces are flat on purpose). The note says
`reads dark` (near-black ≥ 10%, the one firm threshold), `reads dim` (p50 < 0.06) or
`desaturated` (saturation < 0.2) — soft words, no pass/fail, the exit code never changes. Under
400 interior pixels it says `too few pixels` instead of numbers. Calibration (2026-11-16, Skyways
prefabs under the studio rig): islands p50 0.02–0.26, saturation 0.06–0.44; build sets p50
0.05–0.10, saturation 0.26–0.61; the baked airship p50 0.10, saturation 0.64 — what makes it read
bright is saturation, not luminance.

**`--reference <image>`** (png / jpg / webp): the image is the sheet's first tile, labelled, and is
compared with the **first** of `--views` — so the reference must show the model from that view.
Its mask comes from its alpha, else from `--reference-background <hex>`, else from the colour of
its four corners when they agree; a keyed background is flood-filled from the border (the model's
own pixels of that colour stay — and so does a hole through the model that shows the background:
give such a reference alpha) and specks are dropped. A mask it cannot trust is reported (`mask failed: …`), never
guessed. Both masks are fitted to their own bounding boxes (scale and position drop out), then:
silhouette IoU, both boxes' aspect, mean luminance by height band (top, upper, lower, bottom) over
the cells both cover, the saturation ratio render/reference (none for a grey reference), the
reference's own look, and its palette — up to 6 colours as hex with their shares, background
excluded (k-means in CIELAB) — to sample colours from instead of guessing. All hints: a high
silhouette IoU does not prove the form (a lava island against the airship scores 0.75), and the
in-game look decides. The maths is the runtime's `model-look.ts` (pure, specced on synthetic
pixels); `pix3_render_model` answers the same `look`.

### `pix3 render --job` — a pass of a model job

```bash
npx pix3 render --job tower --stage form --note "lathe body, bevelled roof"
npx pix3 render --job tower --stage material --force "no separate form pass: one lathe"
```

With `--job <id> --stage <name>` the render is one **pass** of a model job (`pix3 model`, below):
the scene, node, reference (and its background), views and size come from the job, a flag given
here wins and is recorded in the pass's `params` (with `lights`, `background`, `frames` and the
reference's sha256 — two passes are comparable only when those are equal). The positional scene
is optional; `--out` is refused. The order of stages is checked before Chrome starts and again
when the pass is recorded: the first pass is the job's first stage, then the same stage (another
iteration) or the next one; anything else exits 2 with the stage that is missing, unless
`--force "<reason>"`, which is kept in `passes[].forced`. The sheet and the full report go into
`.pix3/model-jobs/<id>/passes/NN-<stage>/` (never rewritten), the pass — with metrics copied from
the report under `model-look.ts`'s names — into `job.json`; every feedback entry delivered to the
agent and not yet addressed gets `addressedBy: <seq>`. A render that fails or logs a page error
records nothing. The output ends with `N new feedback — pix3 model feedback <id>` when the human
said something the agent has not seen.

## `pix3 model` — the journal of a model the agent builds

```bash
npx pix3 model new tower --target res://scenes/prefabs/tower.prefab --reference design/tower.png
npx pix3 model feedback tower --wait        # what the human said in the editor, or wait for it
npx pix3 model next tower                   # stages, passes, what may come next, last verdict
npx pix3 model done tower                   # or --failed "<reason>", or --force
npx pix3 model list [--json]; npx pix3 model rm tower
```

The coding agent is the 3D model generator (as in img2threejs): it writes `GeometryMesh` parts and
renders them. A **model job** gives that loop an order and a memory — stages it may not skip
without a reason, every pass's sheet and numbers, and the human's feedback from the editor's
3D Asset Generator panel, which the agent cannot fail to notice. All of it is files in
`.pix3/model-jobs/` (local, ignored by git; no dev server needed); the plan is
`.plans/done/model-jobs.md`, the format `src/model/types.ts` (v1, validated on every read; the panel
keeps a copy), the methodology the kit's `pix3-model` skill.

- `new <id>` (`[a-z0-9-]`, ≤ 64; a taken id is refused) — `--target` a scene or prefab that
  exists (stored as `res://`), `--node`, `--reference` (png / jpg / webp, copied into the job as
  `reference.<ext>` with its sha256), `--reference-background`, `--title`, `--stages` (default
  `blockout,structure,form,material,bake`; unique slugs), `--views`, `--size`.
- `feedback <id>` — the entries of `feedback.jsonl` not yet delivered: pass and stage, verdict,
  text, each mark in words inside its own tile (`front: rect 20%×15%, top right`, from the
  pass's sheet layout) and the marked sheet to Read; then `deliveredAt` in `job.json`, only for
  what it printed. `--wait`: when there is none, writes `wait: { pid, since, expiresAt }`, polls
  every second up to `--timeout` (default 540 s), removes only its own `wait` (also on SIGINT);
  a timeout is exit 0, "No feedback yet", `timedOut: true` in `--json`.
- `next <id>` — the stages with their pass counts, the `--stage` values allowed next, the last
  verdict, the new-feedback line; `done` once the last stage has a pass and nothing is undelivered.
- `done <id>` — refused while feedback is undelivered or the last stage has no pass, unless
  `--force` (what was skipped becomes `result`); `--failed <reason>`. The human's verdict is not
  required.
- `list` — status, passes, last stage, "waiting for you" while a `--wait` is alive. `rm <id>` —
  refused while a `--wait` on the job is alive.

**Files and writes.** The CLI writes `job.json`, `index.json`, `reference.<ext>` and `passes/`;
the panel only `feedback.jsonl` (one immutable JSON line per entry, appended with `If-Match`) and
`feedback/<fid>.png`. Every read-modify-write of `job.json` runs under `.pix3/model-jobs/.lock`
(created with `wx`, holds pid and time, retried for up to 10 s; a lock older than 30 s whose
process is dead is taken over); Chrome renders outside it. A pass publishes `sheet.png` +
`report.json`, then `job.json`, then `index.json`, each through a temp file and a rename;
`index.json` is derived — rebuilt from every `job.json` on each write. Delivery is not reading:
`deliveredAt` says the agent was shown an entry, `addressedBy` the pass rendered after it. Code:
`src/model/` (`types.ts`, `store.ts` — lock, writes, stages, pass recording, metrics —
`command.ts`).

## `pix3 bridge` — the editor tab without MCP

```bash
npx pix3 bridge sync '{"timeoutMs":15000}'            # any pix3_* tool; the pix3_ prefix is optional
npx pix3 bridge play '{"action":"start"}'             # opens your game page
npx pix3 bridge scene '{"nodeId":"play-button","page":"agent"}'
npx pix3 bridge screenshot --page agent --out shot.png
npx pix3 bridge tap --node play-button --touch       # or: tap <x> <y> (page CSS px)
npx pix3 bridge swipe --from gem-2-3 --to gem-2-4    # or: swipe <x1> <y1> <x2> <y2> [--ms 180]
npx pix3 bridge bake '{"action":"apply"}'             # core:MergeStatic shown in the viewport
npx pix3 bridge render --node flagship --views iso,front --out ship.png
```

The same tab and the same CDP token proxy the `pix3-browser` MCP server uses, from the shell: for
an agent that cannot load an MCP server (a subagent, CI) or cannot start the new thread
`pix3 agent-setup` asks for. It reads `~/.pix3/chrome.json` and the token (the local proxy
`pix3 editor` started; else the Remote SSH forward and its token), lists the proxy's pages, takes
the one on the project's `editorUrl` (`.pix3/dev.json`) — with two editor tabs open, the writer
(`pix3_status` `writer: "self"`; the other refuses to drive the agent's game page) — and evaluates
`window.__PIX3_DEBUG__.call(tool, params)` there — the tools answer exactly as through MCP; exit 1
on `{ok:false}`, 2 when there is no editor to reach. `screenshot` brings the surface to the front
(`pix3_screenshot`) and saves `Page.captureScreenshot`; `tap` / `swipe` dispatch real mouse or
`--touch` events (`Input.dispatchMouseEvent` / `dispatchTouchEvent`) at page CSS px or at a node's
`pix3_scene` `screen` (the running node on the game page — a node a script spawned included, by id
or name). Before either, a pause `pix3_game_run` left on its outcome frame
(`pix3_play status` → `pausedBy: "pix3_game_run"`) is resumed and said on stderr — game18 spent a swipe
on a frozen game; a pause someone asked for (the Pause button, `pix3_play pause`) is only warned
about. `render` calls `pix3_render_model` with `image: true` and writes the sheet it returns
(default `.pix3/renders/editor-<node>.png`), then prints the path and the counts. The token is
never printed.

**The game on its own page** (the only play — spec "Play and Debug Mode"): the game is a CDP
target of its own, so
`pix3 bridge` picks the target per command. `screenshot --target game [--page designer|agent]`
captures the page `pix3_screenshot` names (the human's Play window by default while it is open,
else the agent's page), after `Page.bringToFront` — a background target paints nothing to capture —
with the page's debug overlay hidden for the capture (it sits over the game's top HUD);
exact sizes are `pix3 play --size`. `tap` / `swipe` go to the agent's page
only (`--page designer` is `not_your_page`; no agent page, `no_game_page`), a node's position is
read with `pix3_scene {nodeId, page: "agent"}`, and the input is refused with `page_reloaded` when
the page's `__PIX3_PLAYER__.loadId` is no longer the load the position came from. The game pages
are opened `noopener` (each in a renderer process of its own, so a run on the agent's page does not
stall the editor or the human's page), so the editor sees a blocked window only by its silence: a
`pix3_play start|restart` whose window has not said hello within 5 s is `popup_blocked`, and is
opened as a new target with `Target.createTarget` in the Chrome `pix3 editor` owns — unless a target
with that URL is there after all, only late (it waits up to 90 s for the page to boot and answers
`opened: "Target.createTarget"` or `"window.open"`); over a Remote SSH forward the refusal stands,
with its `url`. Code: `src/bridge/`.

## Remote SSH — VS Code on a remote host, Chrome on your machine

Plan §E.3. You work in VS Code connected to a Linux box over **Remote SSH**: the project, Vite and
the coding agent (Claude Code, Codex) run there; the browser runs on your machine. The editor
reaches your browser through VS Code's port forward; the agent reaches that browser through an SSH
`RemoteForward` of the CDP token proxy, back onto the remote host's loopback.

1. **On the remote host** (VS Code's terminal, in the project): `npm run editor`. Under
   `SSH_CONNECTION` it starts (or reuses) the dev server, launches no Chrome, and prints what to
   do on your machine — with the one remote port this host uses for the forward (9333, or
   `--cdp-port <n>`, which it stores):

   ```text
   On your machine, once — ~/.ssh/config, under the Host you connect to, then reconnect:
       RemoteForward 127.0.0.1:9333 127.0.0.1:9333
       ExitOnForwardFailure yes
   On your machine, each session — VS Code forwards port 5173 (its Ports tab shows the local address):
       npx @pix3/cli@<version> editor --chrome-only --url http://localhost:5173/__pix3/ --remote-port 9333
   ```

   VS Code forwards the dev server's port by itself (it sees the URL in the terminal; the Ports
   tab lists it). When the local port is not the same (5173 was taken on your machine), use the
   local address in `--url`.
2. **On your machine, once:** add the two lines to `~/.ssh/config` under that `Host`, close the
   remote window and connect again. The first port is the one on the remote host — one port,
   configured on both sides, never "the next free one": if another user of that host holds it,
   the forward must fail visibly (`pix3 editor` there says the port is held; pick another with
   `--cdp-port <n>` there, the same `<n>` in `RemoteForward` and in `--remote-port`); the second
   is your proxy (9333 unless `pix3 editor` said it had to use another). `ExitOnForwardFailure
   yes` is not optional: without it a connection whose forward failed — because someone else on
   the remote host took the port — comes up anyway, and the agent would hand its token to
   whoever holds the port.
3. **On your machine, each session:** the `npx @pix3/cli … editor --chrome-only --url …` line.
   No project needed there: it checks that the URL answers as a Pix3 editor, starts Chrome behind
   the token proxy (as `pix3 editor` always does), opens the editor, and records `--remote-port`
   (default 9333) in `~/.pix3/cdp-forward-ports.json`: the proxy proves its token for the ports
   listed there and for its own, nothing else. It then prints one line
   that copies its token to the remote host (`--ssh <host>` fills the host in):

   ```text
   ssh <host> 'umask 077 && mkdir -p ~/.pix3 && cat > ~/.pix3/remote-cdp-token' < ~/.pix3/cdp-token
   ```

   Run it once (again only after the token changes). The token goes from your token file through
   the SSH channel into a 0600 file on the remote host: it is never printed, typed, pasted or put
   on a command line.
4. **On the remote host, once:** `npx pix3 agent-setup --remote`, then a new agent thread. It
   asks the configured port (the one `pix3 editor` stored, or `--cdp-port <n>`) for **proof**
   that it knows the token (`X-Pix3-Challenge` + `X-Pix3-Proof-Scope: forward` → `X-Pix3-Proof`,
   an HMAC the proxy computes over the challenge **and the port the client dialled**; the token
   itself is never sent to a port that has not proven it), writes `~/.pix3/remote-cdp.json`
   (0600: the endpoint `ws://127.0.0.1:<port>/pix3` and the token, read by chrome-devtools-mcp's
   `--config`), and the project's `.mcp.json` / `.codex/config.toml` entry `npx -y
   chrome-devtools-mcp@1.10.1 … --config=<that file>`, which holds no secret. Something on the
   port that cannot give the proof gets nothing written (exit 1: a squatter waiting for the
   token, or your proxy not told the port — `--remote-port`); a port nothing answers on yet is
   written with a warning. Bound to the port, a proof cannot be relayed: a squatter on 9333 that
   passes the challenge to your real forward on 9334 gets an answer for 9334, which the agent's
   side rejects.
   `npm run editor` on the remote host says whether the forward is live (`CDP forward: live on
   127.0.0.1:9333`).

The agent finds its tab by `.pix3/dev.json`: `publicEditorUrl` is the address your browser
reached the dev server at — learnt from the editor tab's `Origin` when it differs from the
server's own (a port forward that is not 1:1), or set with `PIX3_PUBLIC_URL=http://localhost:5174`
in the environment of the dev server; absent, `editorUrl` is the address.

Why it is safe on a shared host: the remote host's loopback is reachable by every user of it, and
so is the forwarded port — that is what the token is for (no token → 401). On the remote host the
token lives only in two 0600 files of your home; not in the project, not in any process's command
line (readable by every user of a host), not in any output. What the token does not protect: a
process of your own account on the remote host can read it (the same boundary as on your
machine), and the dev server itself (`/__pix3/api/*` reads and writes the project) answers any
local user of the remote host, as every Vite dev server does. To rotate: delete
`~/.pix3/cdp-token` on your machine, `pix3 editor --stop-chrome`, run the `--chrome-only` line and
the copy line again, then `npx pix3 agent-setup --remote` and a new thread. Untested: a Windows
or macOS machine on the human side (the `type … | ssh` line is cmd's and PowerShell's).

## The editor bridge — what the tab exposes

`packages/editor-core/src/host/bridge-tools.ts` is the tool table (names, descriptions, JSON
Schemas), `debug-bridge.ts` the one implementation behind two transports: the page answers
chrome-devtools-mcp's `devtoolstooldiscovery` with the `pix3` group
(`list_3p_developer_tools` / `execute_3p_developer_tool {toolName, params: "<JSON>"}`), and
`window.__PIX3_DEBUG__.call(name, params)` is the same call from `evaluate_script`
(`waitForStableDom: false`). Tools: `pix3_status`, `pix3_sync` (`{expect?, timeoutMs?}` →
flush, rescan, barrier), `pix3_scene` (`{path?, maxDepth?, nodeId?, find?, page?}`; while a game
page is open `nodeId` and `find` also read the running game there — `live.components`, `screen`
on that page, the nodes only the running game has with `runtimeOnly: true`), `pix3_play`
(`{action: start|stop|restart|pause|resume|status, scenePath?, run?, page?}` — the agent's own
game page; the human's is `not_your_page`), `pix3_game_run` (`GameTestService.run` on the agent's
page), `pix3_screenshot` (`{target: game|viewport, page?}` brings the page to the front; the
picture is `take_screenshot`), `pix3_render_model` (`{nodeId?, views?, size?, lights?, background?, image?}`
— the node, or the scene's 3D roots, drawn alone from each view with the viewport's renderer
through the runtime's `renderModelSheet`, everything it hides restored in the same task; answers
meshes, draw calls, triangles, size, the baked nodes; the sheet is laid over the tab, removed by
the next call or a click, or returned as a data URL with `image`), `pix3_bake`
(`{action?: apply|clear|status, nodeId?}` — `mergeStatic` / `unmergeStatic` from `core:MergeStatic`'s
config on the editor's nodes, no cache, nothing written; a scene reload drops it; code
`src/host/bridge-model.ts`), `pix3_errors` (`{since?, clear?, page?}`). The game runs on its own
page — the play tools are executed in `src/host/bridge-play-page.ts` (spec "Play and Debug
Mode"), one table, `BRIDGE_TOOLS`. Params are validated on both paths;
every refusal is `{ok:false, reason, detail}`. `pix3 check`, `pix3 smoke` and `vite build`
flush the editor through `POST /__pix3/api/flush` (the CLI side is `src/editor-sync.ts`),
without the bridge. The kit's `pix3-editor` skill is held to the table by `src/kit.spec.ts`.

## Package layout and publishing

The published package has **no runtime `dependencies`**, so a cold `npx -y @pix3/cli@X.Y.Z …`
fetches one tarball and installs nothing else (measured in
`.plans/measurements/external-agent-phase0-cold-start.md`). `prepack` builds:

```text
dist/index.js               the bin: src/index.ts + yaml, one minified ESM file
                            (scripts/build-bin.mjs); lazy commands stay lazy
dist/validate/prebuilt/     validate + @pix3/runtime + three (scripts/build-validate.mjs)
dist/smoke/prebuilt/        smoke worker + tree defaults + @pix3/runtime + three (scripts/build-smoke.mjs)
dist/runtime-types.json     runtime-types/ packed into one file (scripts/build-runtime-types.mjs):
                            ~1 100 small .d.ts cost npm over a second to unpack on every npx run
kit/                        the agent kit (scripts/build-kit.mjs)
templates/                  copy of packages/create-pix3/templates (scripts/copy-templates.mjs; removed at postpack)
```

Left out of the bin on purpose: Node built-ins; `esbuild` (an `optionalDependency` — level 2 of
`validate`, `smoke` and `check` resolve it from the bin with `import.meta.resolve`, and degrade
with a note when it is absent) and `typescript` (fetched on demand by `check`); and the
checkout-only modules (`validate/bundle.ts`,
`smoke/bundle.ts`, the kit generator), which become a throwing stub. Every file the CLI reads from
its own package is addressed from the package root (`src/package-root.ts`), never relative to the
current module — in the bundle every module's `import.meta.url` is the bin's. The sources (`node
src/index.ts`, the specs) never use a prebuilt bundle, even when an old `dist/` exists.
`src/bin-bundle.spec.ts` builds the bin into a temp package layout and checks `--version` against
`package.json` (and that against the lockstep root version), the pinned `chrome-devtools-mcp`
launch `agent-setup` writes, and that nothing but built-ins and the optional externals is
imported at run time.

Publishing is `.github/workflows/publish-packages.yml` (npm Trusted Publishing / OIDC, no token):
a `runtime-vX.Y.Z` tag publishes `@pix3/runtime` and `@pix3/cli` together, `cli-vX.Y.Z` the CLI
alone, or run the workflow manually. The job runs `npm ci` at the repo root (the build needs the
runtime sources, the root TypeScript and esbuild), checks the lockstep version against the root
and the tag, type-checks, runs the CLI specs and `npm publish`es. Try the tarball locally with
`npm pack -w packages/cli` at the repo root, then `npx -y --package ./pix3-cli-X.Y.Z.tgz pix3 …`.
