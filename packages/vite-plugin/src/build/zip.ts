import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { zipSync } from 'fflate';

/** Every file under `dir`, relative to it and `/`-separated. */
export const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.isFile()) return [entry.name];
    if (!entry.isDirectory()) return [];
    return filesUnder(join(dir, entry.name)).map(path => `${entry.name}/${path}`);
  });

/**
 * `build: 'zip'` (plan §B.6): nothing is inlined — the build's `index.html`, chunks and the
 * assets emitted beside them go into one `fflate` archive at `<outDir>/<name>.zip`, with paths
 * relative to `outDir` (unpack anywhere; the player's `ResourceManager('./')` is relative).
 */
export const zipDirectory = (outDir: string, zipName: string): string => {
  const files: Record<string, Uint8Array> = {};
  for (const path of filesUnder(outDir)) {
    if (path !== zipName) files[path] = new Uint8Array(readFileSync(join(outDir, path)));
  }
  const zipPath = join(outDir, zipName);
  writeFileSync(zipPath, zipSync(files, { level: 6 }));
  return zipPath;
};
