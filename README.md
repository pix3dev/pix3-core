# pix3-core

Pix3 2.x: the Pix3 editor as a Vite plugin. A game is a plain Vite + TypeScript project; `@pix3/vite-plugin` serves the editor on the same dev server at `/__pix3/`, writes scene edits back to the files, and builds playable HTML. Coding agents (Codex, Claude Code) work on the same files and drive the open editor through Chrome DevTools MCP.

> **Status: development alpha.** `2.0.0-alpha.N` is on npm: `create-pix3`, `@pix3/editor-core` and `@pix3/vite-plugin` on `latest`, `@pix3/runtime` and `@pix3/cli` under `next`. Cross-platform checks and end-to-end dogfood are still being completed. The 1.6.x packages on `latest` come from [`pix3-editor-legacy`](https://github.com/pix3dev/pix3-editor-legacy), the archived 1.x browser editor.

## Quick start: make a game with an AI agent

You need [Node.js 24](https://nodejs.org/) (24.15 or newer), Google Chrome and a coding agent
(Claude Code or Codex).

### Create a new game

In Claude Code you can skip step 1 and let the agent do it: add the Pix3 plugin once
(`/plugin marketplace add pix3dev/pix3`, then `/plugin install pix3@pix3`) and say
"create a Pix3 project". It runs the commands below and tells you where to continue.

1. Create the project in a terminal (pick `2d` or `3d` for an empty one, `story` for a scene that talks) and install it:

   ```bash
   npm create pix3@latest my-game -- --template 2d
   cd my-game
   npm install
   npx pix3 agent-setup claude    # or: codex — lets the agent use the editor in Chrome
   ```

2. Open your agent **in the `my-game` folder** (for example, run `claude` there).

3. Describe the game you want. Example prompt:

   ```text
   Make a 2D portrait game for phones: the player taps falling fruit to slice it
   before it hits the ground. +1 point per fruit, 3 misses and the game is over, then
   a "Play again" screen. Bright cartoon style, like the attached screenshots.
   Build it in the Pix3 editor, play it yourself and fix what looks or feels wrong.
   ```

   Say what the player does, what they see, how they win or lose, and which devices it is for.
   Attach reference pictures if you have them. You don't need to explain how Pix3 works: the
   project already contains instructions for the agent.

4. Ask for changes the same way ("make the fruit bigger", "add a sound when it is sliced").

### Run the game

```bash
npm run dev
```

It prints an address, usually:

- `http://localhost:5173/` — play the game;
- `http://localhost:5173/__pix3/` — the Pix3 editor: see the scenes, move things, press Play.

Edits you make in the editor are saved to the project files, and the agent sees them.

### Publish the game

```bash
npm run build
```

This makes **one file, `dist/index.html`**, with the whole game inside. Put it on any website or
game portal that accepts an HTML game (for itch.io: zip the file and upload it as an HTML game).
`npm run preview` opens the built version so you can check it first.

### Notes for the agent

`create-pix3` / `pix3 new` installs the agent kit. Before writing game code in this
engine checkout, read `.claude/skills/pix3-game-dev/SKILL.md` and
`docs/nodes-and-systems.md`. In a generated game project, start with the installed
`pix3-nodes`, `pix3-scripts` and `pix3-editor` skills. Keep `startGame` + the Vite
plugin, authored `.pix3scene` files, native runtime UI controls and InputService.
The actual game must be editable and testable at `/__pix3/`; importing
RuntimeRenderer around a custom HTML/canvas game is not the default new-game workflow.

Treat visual references as UX requirements: identify the player's actions,
recognizable content, feedback and target device sizes. Create a reusable skinned
UI kit, then verify it through real input and visual inspection in the editor.
Do not leave layout and polish to the human merely because an editor is available.

## Packages

| Package                                        | npm                 | What it is                                                                                                          |
| ---------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| [`packages/runtime`](packages/runtime)         | `@pix3/runtime`     | The engine: scene graph, nodes, scripts, ECS, audio, resources                                                      |
| [`packages/cli`](packages/cli)                 | `@pix3/cli`         | `pix3 new`, `validate`, `check`, `smoke`, `tree`, `sfx`, `kit`, `character-compile`, `editor`, `agent-setup`, `gap` |
| [`packages/vite-plugin`](packages/vite-plugin) | `@pix3/vite-plugin` | Editor at `/__pix3/`, file API, sync barrier, build                                                                 |
| [`packages/editor-core`](packages/editor-core) | `@pix3/editor-core` | The editor UI (Lit), prebuilt                                                                                       |
| [`packages/create-pix3`](packages/create-pix3) | `create-pix3`       | `npm create pix3@latest <dir> -- --template 2d\|3d\|story`                                                          |

## Development

Node 24 (`.nvmrc`).

```bash
npm install
npm test
npm run lint
npm run format:check
npm run type-check
```

CI runs these checks and the package scan on Linux and Windows. For changes to the scene
writer, also run `npm run test:corpus` (requires the sibling `../DeepCore` checkout, or pass a
project directory with `npm run test:corpus -- <dir>`).

Docs: [`docs/pix3-specification.md`](docs/pix3-specification.md) (version of record), [`docs/nodes-and-systems.md`](docs/nodes-and-systems.md), [`docs/node-types-reference.md`](docs/node-types-reference.md). Code rules: [`AGENTS.md`](AGENTS.md).

## Releasing

Versions are lockstep (`2.0.0-alpha.N` for all five packages, plan §A.3); internal dependencies are pinned to that exact version, and a new project's `@pix3/*` versions are the same number (`{{PIX3_VERSION}}` is the CLI's own version). Every package has `publishConfig.access: "public"` and a `publishConfig.tag` that says where its prerelease goes: `next` for `@pix3/runtime` and `@pix3/cli`, whose `latest` stays 1.6.x from [`pix3-editor-legacy`](https://github.com/pix3dev/pix3-editor-legacy) until `2.0.0`; `latest` for `@pix3/editor-core`, `@pix3/vite-plugin` and `create-pix3`, which have no stable line — so a bare `npm create pix3` gets the current alpha. The tag is chosen at publish time because Trusted Publishing cannot move a dist-tag afterwards; `release:check` refuses a manifest whose tag differs (`PRERELEASE_TAG` in `scripts/release-check.mjs`).

**1. Bump** (on a clean `main`):

```bash
npm version 2.0.0-alpha.N --no-git-tag-version   # the root package.json only
npm run version:sync                             # stamp it into every package and internal dependency
npm install                                      # the lockfile records the workspace versions
git commit -am "release: 2.0.0-alpha.N" && git tag v2.0.0-alpha.N
```

**2. Check what would ship:**

```bash
npm run release:check            # pack, scan, then scratch 2D and 3D projects on the tarballs
npm run release:check -- --keep  # the same, and leave the project to try by hand
```

It runs `npm pack` for every package into a temp dir (each `prepack` builds what `files` lists), prints each tarball's name, size and file count, and refuses a tarball with a spec, fixture, plan, test harness, unexpected source map, the Spine runtime, a secret-looking file or value, or an absolute path of this machine; it checks the manifests (no `private`, the lockstep version, exact internal pins, `publishConfig.tag`, every `main` / `bin` / `exports` target present, LICENSE and README). Then, outside the repo, it installs the packed `create-pix3` with the packed `@pix3/cli`, runs its bin for a 2D project, points the project's `@pix3/*` dependencies at the tarballs (everything else from the registry), and runs `npm install`, `npm run check`, `npm run smoke`, then builds it twice — plain and with `pix3({ compress: true })` — and opens each `dist/index.html` in headless Chrome with `pix3 play dist`: the page must boot, count frames and report no error (a build that succeeds can still be a black page — 2.0.0-alpha.2 was one). A 3D starter, sharing that install, gets the same two builds and runs. It needs a Chrome `pix3 play` finds (a system Chrome or Chromium, Playwright's, or `PIX3_CHROME`). With `--keep` it prints the project's path; `npm run dev`, `npm run editor` and `npx pix3 agent-setup` work there as in a published project. A failure exits non-zero and keeps the temp dir. `--pack-only` stops after the scan (what CI runs).

**3. Publish** from CI: push the tag.

```bash
git push origin main v2.0.0-alpha.N
```

`.github/workflows/publish.yml` (npm Trusted Publishing, OIDC: no token, provenance attached by npm) checks that the tag equals the root version, runs `npm ci`, lint, format:check, type-check, tests and the full `npm run release:check`, then `npm publish` for each package in dependency order — a prerelease to the package's `publishConfig.tag`, a plain `X.Y.Z` to `latest`. A version already on npm is skipped, so re-running a failed run finishes the publish. Actions → "Publish" → Run workflow is a dry run (`npm publish --dry-run`) unless it runs on a `v*` tag with `dry_run` off. On npmjs.com every package's trusted publisher must be repository `pix3dev/pix3-core`, workflow `publish.yml`, environment `npm` (the GitHub environment `npm` can carry a required reviewer).

By hand instead, in dependency order, from a logged-in npm account with 2FA and publish rights on the `@pix3` scope (and on `create-pix3`):

```bash
cd packages/runtime     && npm publish && cd ../..
cd packages/editor-core && npm publish && cd ../..
cd packages/vite-plugin && npm publish && cd ../..
cd packages/cli         && npm publish && cd ../..
cd packages/create-pix3 && npm publish && cd ../..
git push origin main v2.0.0-alpha.N
```

or from the root, one at a time in the same order: `npm publish -w packages/runtime`, then `-w packages/editor-core`, `-w packages/vite-plugin`, `-w packages/cli`, `-w packages/create-pix3`. npm asks for the 2FA code (or pass `--otp <code>`). `prepack` builds `editor-core`, `vite-plugin` and `cli` again, so publish from the commit `release:check` passed on. `publishConfig.tag` picks the dist-tag; the final `2.0.0` goes out with `--tag latest`, which overrides it (CI picks it from the version).

**4. Verify:**

```bash
npm view @pix3/runtime dist-tags      # latest: 1.6.x, next: 2.0.0-alpha.N (the same for @pix3/cli)
npm view create-pix3 dist-tags        # latest: 2.0.0-alpha.N (the same for editor-core, vite-plugin)
npm create pix3@latest my-game -- --template 2d --yes
cd my-game && npm install && npm run check && npm run build
```

**5. Nothing to move by hand.** `latest` of `@pix3/editor-core`, `@pix3/vite-plugin` and `create-pix3` is set by the publish itself (their `publishConfig.tag`); their `next` stays on `2.0.0-alpha.12`, the last alpha published there — use `@latest` for them. `@pix3/runtime` and `@pix3/cli` keep `latest` on 1.6.x until `2.0.0`.

## License

Apache-2.0, see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
