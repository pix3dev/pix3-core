# Sound: a local model and the sound lab

Why: procedural effects lose to samples and to a model's output, and every game (myciv3, roadlancer)
ended up writing its own lab to generate and approve sounds. Owner's request, 2026-12-24.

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

## Stage 2 — the project's list of sounds

A file with, per sound: id, where it plays, prompt, seconds, status, comment, the picked take, trim,
fades, gain by kind of event (a click under a fanfare). Import of any file as a take. Loops with a
seam. Smaller files than WAV without ffmpeg, if a pure-JS encoder proves good enough.

## Stage 3 — the lab page

A page of the dev server, not an editor panel: takes side by side, blind pick, trimming on the
waveform, accept / reject / comment; the agent reads the comments and rewrites prompts. Models
compared side by side once there is a second one worth it. From roadlancer: `sounds.json`, the
waveform trim. From myciv3: statuses, comments, four takes with a blind choice.

## Stage 4 — a real game

Dogfood on PipeBlast or SkyDefender.
