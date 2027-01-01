# Sound: a local model and the sound lab

Why: procedural effects lose to samples and to a model's output, and every game (myciv3, roadlancer)
ended up writing its own lab to generate and approve sounds. Owner's request, 2026-12-24.

**Closed 2027-01-01: all four stages done.** What was not checked is in `.plans/TODO.md`.

## Stage 1 — generation in the CLI (done 2026-12-24)

`pix3 sound gen | install | status`, `packages/cli/src/sound/`. Decisions:

- **SL1. Stable Audio 3 Small SFX, int8 (Moonbox's ONNX export).** The owner compared eight game
  sounds by ear: the 4-bit export (0.49 GB) and TinyAudio-MF (MIT, 0.36 GB) were noisy or missed
  the prompt; int8 was the only usable one. Not tried: SFX-Forge 78M (MIT, no ONNX export),
  MOSS-SoundEffect 2.0 (Apache-2.0, 7 GB, 100 steps). Woosh is non-commercial.
- **SL2. ONNX Runtime in Node, downloaded on first use**, not a dependency: its npm package is
  294 MB for all platforms. Stability's own TFLite runtime needs Python; wasm took 43 s for what native did in 17.
- **SL3. `accuracy_level = 4` patched into the graph** after the download: 13 s → 5 s a take,
  latents' cosine 0.9997 to the unpatched fp16 model. The fp16 graph is as fast but 0.36 GB bigger and takes 4 GB of memory.
- **SL4. The license is shown before the first download** and accepted once per machine
  (`--accept-license`, exit 3 without it): free only below USD 1M of yearly revenue.
- **SL5. No outside services in Pix3** (Gemini TTS, ElevenLabs): keys and APIs are the agent's
  business; the lab takes any file as a take (stage 2).
- **SL6. No background process yet.** One command makes up to 16 takes on one load; the lab's dev
  server will hold the generator (stage 3).

Not checked: Windows, macOS, arm64.

## Stage 2 — the project's list of sounds (done 2026-12-24)

`design/sounds.json`, `pix3 sound list | gen --all | import | pick | build`. Decisions:

- **SL7. States are derived** (comment → `rework`, pick → `accepted`, takes → `choose`, else `new`),
  not stored: they cannot disagree with the files.
- **SL8. Three levels instead of decibels per sound**: a peak and a 50 ms RMS limit, the lower
  wins. The numbers come from myciv3's table; the owner has not judged them by ear yet.
- **SL9. The pick keeps its origin** (model, prompt, seconds, seed): takes are not in git, and
  `build` keeps the finished file where they are missing.
- **SL10. WAV only.** The JS MP3 encoders are LGPL, not for this package. If size hurts a playable,
  the lab page can encode in the browser.

## Stage 3 — the lab over the running game (2026-12-24)

"Pix3 editor" menu → **Sounds**. Decisions:

- **SL11. A panel over the game, not a page** (the owner's word): sounds are judged where they play,
  prompts changed and takes made while debugging. The game keeps running, an accepted sound is
  swapped in without a reload, and a row lights up when the game plays its sound.
- **SL12. The lab lives in `@pix3/cli`** (`src/sound/lab/`: server, client, worker); the vite-plugin
  loads it from the project and mounts it behind its own guard. One implementation of the list for
  the person and the agent, and the page runs `finish.ts` itself, so a take sounds as its file will.
- **SL13. The generator is a child process**, kept for 5 idle minutes: loading takes 10 s, a take 5,
  and 3 GB must not stay in the dev server. Stop = kill the process.
- **SL14. An agent's pick is marked** (`unheard`, state `picked`) so that it can work alone without
  its choice passing for a person's. `--heard` when a person said which.
- **SL15. Takes are numbered, their seed and origin only in the tooltip**: enough of a blind choice.
- **SL16. Two takes, not four** (the owner by ear: takes of one prompt hardly differ); the panel says
  to change the words. A deleted take leaves its origin file, so its seed is not made again.
- **SL17. "Send back" reaches the agent through `pix3 sound list --wait`**, which marks itself in
  `.pix3/sounds/agent-waiting`; the panel shows whether anyone listens.
- **SL18. The game's own sound is the first take** (`original`, "before"), kept once, before the first
  pick replaces the file: a new sound is judged against what the game had.
- **SL19. One press, one take, queued with the words of that moment** (the owner's layout of
  2026-12-24): the prompt above the takes, "+" and "from a file" as the last tiles of the list, the
  level and the loop as icon buttons, the volume as a slider, the comment in a popover.
- Not done: comparing models side by side (there is one worth it), adding a sound in the lab (the
  agent writes the list).

## Stage 4 — a real game (done)

PipeBlast: all 10 sounds of `design/sounds.json` are picked. Lakes (11) and Headche (25) keep their
lists too, with nothing picked in them yet (2027-01-01).
