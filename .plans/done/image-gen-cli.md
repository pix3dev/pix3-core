# Images: `pix3 image gen` and transparent Gemini images

Why: the editor's Asset Generator can draw, an agent cannot. So every game grows its own script
(roadlancer: `tools/imgen/gen.py`, Python) or goes through Codex. Owner's request, 2026-12-25.
Status: **stages 1–3 written 2026-12-25; paid run done 2026-12-26** (Gemini Nano Banana 3, 3 pictures,
about $0.10: a glowing flask, a sheet of four with `--ref --slice`, an opaque 9:16 backdrop; 7–13 s
each, real soft alpha). Not run for real: OpenAI, the editor panel. **Closed 2027-01-01**; stage 4 (only
if wanted) and the unchecked rows are in `.plans/TODO.md`.

## What exists

- `packages/editor-core/src/services/image-gen/`: Gemini and OpenAI providers, history, the panel.
- `packages/vite-plugin/src/server/image-keys.ts`: keys in `~/.pix3/keys.json` (0600), fallback
  `.pix3/local/keys.json`. `image-proxy.ts` adds the key; the page never sees it.
- `pix3 slice` cuts a sheet with alpha into sprites; `pix3 sound gen` is the model for the command.
- Gaps: the newest Gemini model in the panel is Nano Banana 2; every Gemini model there has
  `supportsTransparency: false`; the proxy lets through `v1` and `v1beta` only.

## As built — what differs from the plan below

- **B1. `v1beta`, not `v1alpha`.** The field now works there: the official page says so, and a call
  without a key (2026-12-25) gets past the schema check with `background` in `v1beta`, while an
  unknown field and `v1` answer "Unknown name". So `v1alpha` is not used, and the proxy's allowed
  paths did not change.
- **B2. No repeat without the field.** It would pay for an opaque picture nobody asked for. The model
  table says who has alpha; `--bg transparent` on another model is a usage error. The CLI warns when
  an opaque picture comes; the panel does not (the person sees it).
- **B3. The panel's OpenAI models were all shut down** (`gpt-image-1` on 2026-10-23, `1-mini` and `1.5`
  on 2026-12-01): replaced by GPT Image 2.6 Flare / Sunburst and 2.5 Flare. Gemini: Nano Banana 3 and
  2.1 added, 2 and the legacy one dropped (dearer or being shut down).
- **B4. An opaque Gemini picture is a JPEG**, which the CLI does not decode: `--out x.png` is written
  as `x.jpg`, with a warning.
- **B5. Added:** `--quality` (OpenAI prices depend on it), `--names` with `--slice`, `-n` up to 4. A
  reference is called by its file name unless `name=` says otherwise.
- The same model list in the CLI and in the panel, and the CLI's key reader against the plugin's
  store, are held by `packages/cli/src/image-gen/image-gen.spec.ts`.

## Proven in roadlancer (`gen.py`)

- Model `gemini-nano-banana-3`; about $0.034 an image by its README.
- Real alpha, partial at edges and glows: `imageConfig.background = TRANSPARENT`, accepted in
  `v1alpha` only (`v1beta` answers "Unknown name background").
- If the API refuses the field: repeat without it, ask by prompt, warn. Warn too when
  transparency was asked for and an opaque image came.
- Each reference goes with its label (`Image ref.png:`), so the prompt can name it.
- `imageSize` takes `1K` / `2K` or `WxH`; `WxH` cannot go with an aspect ratio. Tried 2026-12-25 on
  PipeBlast screenshots: 780x1688 came back exactly; 9:16 cropped a taller reference.

## Decisions (proposed)

- **IG1. In `@pix3/cli`, never in `@pix3/runtime`.** Drawing is development; no game ships it.
- **IG2. Optional.** No key: exit 3 and a text that says how to add one. Nothing else in Pix3 changes.
- **IG3. The same keys as the editor** (`~/.pix3/keys.json`, then the project fallback); the
  environment (`GEMINI_API_KEY`, `OPENAI_API_KEY`) wins. A key is never an argument (shell history)
  and is never printed.
- **IG4. Plain `fetch`, no SDK, no Python.** PNG work goes through the CLI's own `image/png.ts`.
- **IG5. It costs money, so it says so**: the price before the call, one image by default, a cap on
  `-n`, `--dry` that sends nothing.
- **IG6. The result is a candidate, not an asset**: `.pix3/images/<name>-<time>.png` with a `.json`
  (prompt, model, references, size, tokens, time). `--out` puts it in the project; an existing file
  needs `--force`.
- **IG7. This departs from SL5** ("no outside services in Pix3", `sound-lab.md`). For images the
  editor already calls the services with the person's key, and there is no usable local model.

## Stage 1 — the command

`pix3 image gen "<prompt>" | <file.prompt>` with `--ref [name=]<file>` (repeatable),
`--bg transparent|opaque|auto`, `--aspect`, `--size`, `--model`, `-n`, `--out`, `--force`, `--dry`,
`--json`; `pix3 image status` (which keys are set, models, prices).

- Request building and answer parsing in pure functions, tested without the network; the upstream
  can be overridden for a mock (`PIX3_PROXY_GEMINI_URL`, as in the proxy).
- Gemini first, then OpenAI.
- Keys: the CLI has no dependency on the plugin. Copy the reader and pin both with a spec, as
  `model/types.ts` does for model jobs.

## Stage 2 — the editor panel

- Add Nano Banana 3; check ids and prices against the official page at that time.
- Transparency for the models that accept it; `v1alpha` in the proxy's allowed paths (still
  `:generateContent` only) with its spec.
- The same fallback and the same warning as in the CLI.

## Stage 3 — sprites

- `pix3 image gen … --slice` = the existing `pix3 slice --blobs` on the result.
- `--hard-alpha <t>` for pixel art.
- Kit: rule 5 of AGENTS.md and a skill section (one piece right at game scale first, then the set;
  a reference from the game; what to send and what not). README and the specification, section 6.23.

## Stage 4 — subscriptions (after 1–3, if still wanted)

`--provider codex` through the installed Codex CLI, on the person's own login. Known here: it
returns its own size (853x1844 for a 780x1688 reference), writes to `~/.codex/generated_images/`,
takes minutes. Antigravity CLI (`agy`): not tried.

## Done when

- An agent in a fresh project makes a transparent icon and puts it in a scene with one key and
  without Python; without a key it gets a clear answer.
- `pix3 check` is quiet about the pixels of the result.
- No key in output, logs, `.json` files or the page. Tests use a mock; one paid run by hand.

## Open questions

- Should roadlancer move to the command afterwards and drop `gen.py`?
