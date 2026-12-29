// Bundles the sound lab into `dist/sound-lab/`: `server.js` (loaded by `@pix3/vite-plugin` from the
// project's `@pix3/cli`), `worker.js` (the generator process it forks) and `client.js` (the panel
// over the game). A repo checkout uses these too: run it after an edit in `src/sound/`.
import { rmSync } from 'node:fs';
import { argv, stdout } from 'node:process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as esbuild from 'esbuild';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Another folder as the argument: the spec's.
const outdir = argv[2] ? resolve(argv[2]) : join(packageRoot, 'dist', 'sound-lab');
const entry = name => join(packageRoot, 'src', 'sound', 'lab', `${name}.ts`);
const shared = { outdir, bundle: true, format: 'esm', minify: true, legalComments: 'none' };

rmSync(outdir, { recursive: true, force: true });
await esbuild.build({
  ...shared,
  entryPoints: [entry('server'), entry('worker')],
  platform: 'node',
  target: 'node20',
  conditions: ['node', 'import'],
  mainFields: ['module', 'main'],
  // `yaml` is CommonJS for Node and `require`s its built-ins, as in `build-bin.mjs`.
  banner: {
    js: "import { createRequire as __pix3CreateRequire } from 'node:module'; const require = __pix3CreateRequire(import.meta.url);",
  },
});
await esbuild.build({
  ...shared,
  entryPoints: [entry('client')],
  platform: 'browser',
  target: 'es2022',
});
stdout.write(`build-sound-lab: wrote ${outdir}\n`);
