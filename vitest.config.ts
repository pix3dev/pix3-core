import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

// Windows writes to a pipe later, and vitest exits as soon as something fails inside it: four CI runs
// of forty ended there with code 1 and not a word. Written at once, the reason stays in the log.
if (process.platform === 'win32') {
  for (const stream of [process.stdout, process.stderr]) {
    const { _handle } = stream as { _handle?: { setBlocking?: (blocking: boolean) => void } };
    _handle?.setBlocking?.(true);
  }
}

export default defineConfig({
  test: {
    environment: 'happy-dom',
    // happy-dom fetches an iframe's `src` for real the moment one is attached; nothing under test
    // wants a loaded frame, so child-frame navigation is off for every spec.
    environmentOptions: {
      happyDOM: { settings: { navigation: { disableChildFrameNavigation: true } } },
    },
    // Repairs the ambient `localStorage` when Node hands us an unusable one (see the file).
    setupFiles: ['./vitest.setup.ts'],
    include: [
      'packages/runtime/src/**/*.spec.ts',
      // CLI specs are Node (`// @vitest-environment node` per file).
      'packages/cli/src/**/*.spec.ts',
      // `npm create pix3` end to end (Node; spawns the scaffolder).
      'packages/create-pix3/src/**/*.spec.ts',
      // Plugin specs are Node too; they start real Vite dev servers on port 0.
      'packages/vite-plugin/src/**/*.spec.ts',
      // The player's DOM-side modules (the debug overlay): happy-dom.
      'packages/vite-plugin/player/**/*.spec.ts',
      // The editor port (.plans/done/editor-core-port.md): specs join lane by lane.
      'packages/editor-core/src/**/*.spec.ts',
    ],
    // The default 'forks' pool reports "No test suite found" for every spec on win32-arm64
    // (vitest 4.x); threads run them fine everywhere. Four workers: the run is import-bound, and
    // one per core exhausts memory on high-core machines.
    pool: 'threads',
    maxWorkers: 4,
  },
  resolve: {
    // One three.js: `packages/runtime` lists it as both peer and dev dependency, and a nested copy
    // breaks `instanceof` across the seam.
    dedupe: ['three'],
    alias: {
      '@pix3/runtime': resolve(import.meta.dirname, 'packages/runtime/src'),
      // editor-core's own alias (its specs, and the runtime specs that reach editor modules).
      '@': resolve(import.meta.dirname, 'packages/editor-core/src'),
      'virtual:pix3/spine-loader': resolve(
        import.meta.dirname,
        'packages/editor-core/src/host/testing/spine-loader-stub.ts'
      ),
    },
  },
});
