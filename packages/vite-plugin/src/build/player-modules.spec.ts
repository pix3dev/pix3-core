// @vitest-environment node
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  devSource,
  postprocessingStubSource,
  sceneManifestSource,
  type SceneManifestModel,
} from './player-modules.ts';
import { parseProjectManifest } from './project-manifest.ts';

/** `virtual:pix3/dev`: a test run's `?run=` exists on the dev server only (core-tests/game10). */
describe('devSource', () => {
  /** `meta` stands for the page's `<meta name="pix3-rev">` content. */
  const evaluate = (source: string, search: string, meta: string | null = null) => {
    const module: Record<string, (...args: unknown[]) => unknown> = {};
    const body = source.replace(
      /export (async )?function (\w+)/g,
      (_, async: string | undefined, name: string) =>
        `module.${name} = ${async ?? ''}function ${name}`
    );
    const document = {
      querySelector: (selector: string) =>
        meta !== null && selector === 'meta[name="pix3-rev"]' ? { getAttribute: () => meta } : null,
    };
    new Function('module', 'location', 'URLSearchParams', 'console', 'document', body)(
      module,
      { search },
      URLSearchParams,
      { error: () => {} },
      document
    );
    return module;
  };

  it('reads ?run=<json> on the dev server', () => {
    const dev = devSource('dev', {
      overlayPath: '/o',
      editorLinkPath: '/l',
      adPlaceholderPath: '/a',
      runTapePath: '/t',
      editorUrl: null,
      testHostPath: null,
    });
    const run = encodeURIComponent(
      JSON.stringify({ seed: 7, config: { game: { rules: { moves: 3 } } } })
    );
    expect(evaluate(dev, `?clean&run=${run}`).devRunOverrides()).toEqual({
      seed: 7,
      config: { game: { rules: { moves: 3 } } },
    });
    expect(evaluate(dev, '?clean').devRunOverrides()).toBeNull();
    expect(evaluate(dev, '?run=%7Bnope').devRunOverrides()).toBeNull();
  });

  it('a build reads no ?run=, only what pix3 play injected before the page loaded (core-tests/game13)', () => {
    const build = devSource('none');
    expect(build).not.toContain("params.get('run')");
    expect(evaluate(build, '?run=%7B%22seed%22%3A1%7D').devRunOverrides()).toBeNull();
    const injected = globalThis as { __PIX3_RUN__?: unknown };
    injected.__PIX3_RUN__ = { seed: 3 };
    try {
      expect(evaluate(build, '').devRunOverrides()).toEqual({ seed: 3 });
      const dev = devSource('dev', {
        overlayPath: '/o',
        editorLinkPath: '/l',
        adPlaceholderPath: '/a',
        runTapePath: '/t',
        editorUrl: null,
        testHostPath: null,
      });
      expect(evaluate(dev, '').devRunOverrides()).toEqual({ seed: 3 });
    } finally {
      delete injected.__PIX3_RUN__;
    }
  });

  it('loads the run recorder only for a run that records or replays, and a build says it cannot', async () => {
    const dev = devSource('dev', {
      overlayPath: '/o',
      editorLinkPath: '/l',
      adPlaceholderPath: '/a',
      runTapePath: '/t/run-tape.js',
      editorUrl: null,
      testHostPath: null,
    });
    expect(dev).toContain('await import("/t/run-tape.js")');
    // A plain run imports nothing.
    await expect(evaluate(dev, '').installRunTape({}, { seed: 1 })).resolves.toBeUndefined();
    const errors: unknown[] = [];
    const body = devSource('none').replace(
      /export (async )?function (\w+)/g,
      'exports.$2 = $1function $2'
    );
    const build: Record<string, (...args: unknown[]) => Promise<void>> = {};
    new Function('exports', 'console', body)(build, { error: (m: unknown) => errors.push(m) });
    await build.installRunTape({}, { record: {} });
    expect(String(errors[0])).toContain('need the dev server');
  });

  it('reads the revision the plugin stamped into the page on the dev server, none in a build', () => {
    const dev = devSource('dev', {
      overlayPath: '/o',
      editorLinkPath: '/l',
      adPlaceholderPath: '/a',
      runTapePath: '/t',
      editorUrl: null,
      testHostPath: null,
    });
    expect(evaluate(dev, '').devPageRev()).toBeNull();
    expect(evaluate(dev, '', '42').devPageRev()).toBe(42);
    expect(evaluate(devSource('none'), '', '42').devPageRev()).toBeNull();
  });

  it('loads the test host and the bot policies only when asked, and never in a build', async () => {
    const options = {
      overlayPath: '/o',
      editorLinkPath: '/l',
      adPlaceholderPath: '/a',
      runTapePath: '/t',
      editorUrl: null,
    };
    const dev = devSource('dev', { ...options, testHostPath: '/h/page-test-host.js' });
    expect(dev).toContain('import(/* @vite-ignore */ testHostPath)');
    expect(dev).toContain("import('virtual:pix3/bot-policies')");
    expect(dev).toContain('const testHostPath = "/h/page-test-host.js"');
    expect(devSource('none')).not.toContain('bot-policies');

    // Without editor-core the page says why it has no tools, instead of a failed import.
    const state: { loadTools?: () => Promise<boolean> } = {};
    evaluate(devSource('dev', { ...options, testHostPath: null }), '?clean').installDevTools({
      state,
    });
    await expect(state.loadTools?.()).rejects.toThrow('@pix3/editor-core is not installed');
  });
});

describe('sceneManifestSource: runtimeBackButton', () => {
  const backButton = (format: SceneManifestModel['format'], yaml = ''): string => {
    const source = sceneManifestSource({
      scenePaths: [],
      entryScenePath: '',
      manifest: parseProjectManifest(yaml, 'x'),
      localization: null,
      netKindPrefabs: [],
      resourceBase: './',
      format,
    });
    return /export const runtimeBackButton = (.*);/.exec(source)?.[1] ?? '';
  };

  it('arms the history guard only on a zip build page unless the project says otherwise', () => {
    expect(backButton('zip')).toBe('"top-level"');
    expect(backButton('html')).toBe('false');
    expect(backButton('dev')).toBe('false');
    expect(backButton('html', 'app: { backButton: true }')).toBe('true');
    expect(backButton('zip', 'app: { backButton: false }')).toBe('false');
  });
});

describe('sceneManifestSource: runtimeStorageNamespace', () => {
  const namespace = (yaml: string, storageStripped = false): string => {
    const source = sceneManifestSource({
      scenePaths: [],
      entryScenePath: '',
      manifest: parseProjectManifest(yaml, 'My Game!'),
      localization: null,
      netKindPrefabs: [],
      resourceBase: './',
      format: 'zip',
      storageStripped,
    });
    return /export const runtimeStorageNamespace = (.*);/.exec(source)?.[1] ?? '';
  };

  it('is storage.namespace, else the project name as a slug, and null when stripped', () => {
    expect(namespace('storage: { namespace: cats-x7k2 }')).toBe('"cats-x7k2"');
    expect(namespace('')).toBe('"my-game"');
    expect(namespace('storage: { namespace: "bad:name" }')).toBe('"my-game"');
    expect(namespace('storage: { namespace: cats-x7k2 }', true)).toBe('null');
  });
});

describe('postprocessingStubSource', () => {
  it('names everything the pipeline takes from the library', () => {
    const pipeline = readFileSync(
      new URL('../../../runtime/src/core/PostProcessingPipeline.ts', import.meta.url),
      'utf8'
    );
    const used = new Set([...pipeline.matchAll(/\bpp\.(\w+)/g)].map(match => match[1]));
    const stub = postprocessingStubSource();
    expect(used.size).toBeGreaterThan(10);
    expect([...used].filter(name => !stub.includes(`export const ${name} =`))).toEqual([]);
  });
});
