// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizePath, type Plugin } from 'vite';
import { WebSocket } from 'ws';

import { ScriptGraph } from './sync/script-graph.ts';
import { sleep, startProject, type TestProject } from './test-support/harness.ts';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const json = async (response: Response): Promise<Record<string, unknown>> =>
  (await response.json()) as Record<string, unknown>;

const SCENE = 'root:\n  - id: a\n    type: Group2D\n';
const runtimeAt = (version: string): Record<string, string> => ({
  'node_modules/@pix3/runtime/package.json': JSON.stringify({ name: '@pix3/runtime', version }),
});

let project: TestProject | null = null;
const start = async (...args: Parameters<typeof startProject>): Promise<TestProject> => {
  project = await startProject(...args);
  return project;
};

afterEach(async () => {
  await project?.close();
  project = null;
});

describe('editor page and discovery', () => {
  it('keeps the installed player out of dependency prebundling so its virtual imports reach Vite', async () => {
    const p = await start();
    expect(p.server.config.optimizeDeps.exclude).toContain('@pix3/vite-plugin/player');
  });

  it('serves raw HTML whose only module is the editor host, with no Vite client', async () => {
    const p = await start(runtimeAt('2.0.0-alpha.0'));
    const redirect = await p.fetch('/__pix3', { redirect: 'manual' });
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get('location')).toBe('/__pix3/');

    const page = await p.fetch('/__pix3/');
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('src="/@id/__x00__virtual:pix3/editor-host"');
    expect(html).not.toContain('@vite/client');
    // The contract-B probe runs before any module (plan §B.2).
    expect(html.indexOf('__PIX3_VITE_CLIENT__')).toBeGreaterThan(-1);
    expect(html.indexOf('__PIX3_VITE_CLIENT__')).toBeLessThan(html.indexOf('type="module"'));
  });

  it('generates the host module importing the editor script root and the page client by /@fs/', async () => {
    const p = await start();
    const code = await (await p.fetch('/@id/__x00__virtual:pix3/editor-host')).text();
    expect(code).toContain('virtual:pix3/editor-scripts');
    // Bot policies run on the game's page only (plan play-in-page D10).
    expect(code).not.toContain('virtual:pix3/bot-policies');
    expect(code).toMatch(/\/@fs\/.*client\/index\.ts/);
    expect(code).not.toMatch(/import[^;\n]*@vite\/client/);
  });

  it('shows the version gate instead of the editor when the project has no runtime', async () => {
    const p = await start();
    const page = await p.fetch('/__pix3/');
    expect(page.status).toBe(409);
    expect(await page.text()).toContain('npm i @pix3/runtime');
  });

  it('writes .pix3/dev.json while listening and removes it on close', async () => {
    const p = await start();
    const devJson = join(p.root, '.pix3', 'dev.json');
    const info = JSON.parse(readFileSync(devJson, 'utf8')) as Record<string, unknown>;
    expect(info.port).toBe(p.port);
    expect(info.editorUrl).toBe(`http://localhost:${p.port}/__pix3/`);
    expect(info.pid).toBe(process.pid);
    await p.close();
    project = null;
    expect(existsSync(devJson)).toBe(false);
  });

  it('records the address a tab reached the server at as publicUrl (a port forward that is not 1:1)', async () => {
    const p = await start();
    const devJson = join(p.root, '.pix3', 'dev.json');
    const read = () => JSON.parse(readFileSync(devJson, 'utf8')) as Record<string, unknown>;
    const open = async (origin: string): Promise<WebSocket> => {
      const host = new URL(origin).host;
      const socket = new WebSocket(`ws://127.0.0.1:${p.port}/__pix3/ws`, {
        headers: { Host: host, Origin: origin },
      });
      await new Promise<void>((resolve, reject) => {
        socket.once('message', () => resolve());
        socket.once('error', reject);
        socket.once('open', () =>
          socket.send(JSON.stringify({ type: 'hello', tabId: `tab-${host.replace(':', '-')}` }))
        );
      });
      return socket;
    };
    // A tab on the server's own address says nothing new.
    const local = await open(`http://localhost:${p.port}`);
    expect(read().publicUrl).toBeUndefined();
    // VS Code forwarded the port to another local one: the page's Origin is that address.
    const forwarded = await open('http://localhost:15999');
    await sleep(50);
    expect(read().publicUrl).toBe('http://localhost:15999/');
    expect(read().publicEditorUrl).toBe('http://localhost:15999/__pix3/');
    expect(read().editorUrl).toBe(`http://localhost:${p.port}/__pix3/`);
    local.close();
    forwarded.close();
  });

  it('the dev scene manifest finds locales/*.json without a localization block, as the build does', async () => {
    const table = (locale: string) => JSON.stringify({ $meta: { locale }, strings: {} });
    const p = await start({
      'scenes/main.pix3scene': SCENE,
      'locales/de.json': table('de'),
      'locales/en.json': table('en'),
    });
    const code = await (await p.fetch('/@id/__x00__virtual:pix3/scene-manifest')).text();
    const localization = /export const runtimeLocalization = ([\s\S]*?);\n/.exec(code)?.[1];
    expect(JSON.parse(localization ?? 'null')).toEqual({
      defaultLocale: 'en',
      locales: ['de', 'en'],
    });
  });

  it('the dev scene manifest carries the autoloads and follows pix3project.yaml', async () => {
    const p = await start({
      'scenes/main.pix3scene': SCENE,
      'pix3project.yaml':
        'autoloads:\n  - singleton: Counter\n    scriptPath: scripts/Counter.ts\n  - singleton: Off\n    scriptPath: scripts/Off.ts\n    enabled: false\n  - scriptPath: scripts/NoName.ts\n',
    });
    const autoloads = async (): Promise<unknown> => {
      const code = await (await p.fetch('/@id/__x00__virtual:pix3/scene-manifest')).text();
      return JSON.parse(/export const runtimeAutoloads = ([\s\S]*?);\n/.exec(code)?.[1] ?? 'null');
    };
    expect(await autoloads()).toEqual([
      { singleton: 'Counter', scriptPath: 'scripts/Counter.ts', enabled: true },
      { singleton: 'Off', scriptPath: 'scripts/Off.ts', enabled: false },
    ]);
  });

  it('dev tools: virtual:pix3/dev loads the overlay behind ?debug, else the editor link', async () => {
    const p = await start({ 'scenes/main.pix3scene': SCENE });
    const code = await (await p.fetch('/@id/__x00__virtual:pix3/dev')).text();
    expect(code).toContain("has('debug')");
    expect(code).toContain('mountDebugOverlay');
    expect(code).toContain('mountEditorLink');
    expect(code).toContain('const editorUrl = "/__pix3/"');
    expect(code).toContain("params.get('scene')");
    // Vite rewrote both paths to URLs it serves.
    for (const [file, exported] of [
      ['player/debug/index.ts', 'export function mountDebugOverlay'],
      ['player/dev/editor-link.ts', 'export function mountEditorLink'],
    ]) {
      const pattern = new RegExp(`import\\((["'])([^"']*${file.replace(/[./]/g, '\\$&')})\\1\\)`);
      const url = pattern.exec(code)?.[2];
      expect(url, file).toBeTruthy();
      const served = await p.fetch(url as string);
      expect(served.status).toBe(200);
      expect(await served.text()).toContain(exported);
    }
  });

  it('dev tools: no editor link when the plugin serves no editor', async () => {
    const p = await start({ 'scenes/main.pix3scene': SCENE }, { editor: false });
    const code = await (await p.fetch('/@id/__x00__virtual:pix3/dev')).text();
    expect(code).toContain('const editorUrl = null');
  });

  it("stamps the file revision into the game's page, and not into the editor's", async () => {
    const p = await start({ 'scenes/main.pix3scene': SCENE });
    const rev = async (): Promise<string | undefined> =>
      /<meta name="pix3-rev" content="(\d+)"/.exec(await (await p.fetch('/')).text())?.[1];
    expect(await rev()).toBe('0');
    await p.mutate('/__pix3/api/file?path=scenes/b.pix3scene', {
      method: 'PUT',
      body: SCENE,
      headers: { 'If-None-Match': '*' },
    });
    const { seq } = await json(await p.fetch('/__pix3/api/hello'));
    expect(seq).toBeGreaterThan(0);
    expect(await rev()).toBe(String(seq));
    expect(await (await p.fetch('/__pix3/')).text()).not.toContain('pix3-rev');
  });

  it("loads the early editor link in the game's page, ahead of the game's own script", async () => {
    const p = await start({ 'scenes/main.pix3scene': SCENE });
    const html = await (await p.fetch('/')).text();
    const link = /<script type="module" src="([^"]*\/player\/dev\/page-link\.ts)"/.exec(html);
    expect(link?.[1]).toMatch(/^\/@fs\//);
    expect(html.indexOf(link?.[1] ?? '?')).toBeLessThan(html.indexOf('/src/main.ts'));
    expect((await p.fetch(link?.[1] ?? '')).status).toBe(200);
  });

  it('stamps a change the watcher is still settling (Vite reloads the page on the same event)', async () => {
    const p = await start({ 'scenes/main.pix3scene': SCENE });
    const before = Number((await json(await p.fetch('/__pix3/api/hello'))).seq);
    const file = join(p.root, 'scenes/main.pix3scene');
    writeFileSync(file, `${SCENE}    name: changed\n`);
    // The watch event a full reload follows, on the channel the file index listens to: the disk's
    // own may come much later (macOS). The batch's quiet time has not begun to run out.
    p.server.watcher.emit('all', 'change', file);
    const stamped = Number(
      /<meta name="pix3-rev" content="(\d+)"/.exec(await (await p.fetch('/')).text())?.[1]
    );
    expect(stamped).toBeGreaterThan(before);
    expect(stamped).toBe(Number((await json(await p.fetch('/__pix3/api/hello'))).seq));
  });

  it('stamps no revision and loads no editor link without the editor', async () => {
    const p = await start({ 'scenes/main.pix3scene': SCENE }, { editor: false });
    const html = await (await p.fetch('/')).text();
    expect(html).not.toContain('pix3-rev');
    expect(html).not.toContain('page-link');
  });

  it('answers hello with the revision, seq and versions', async () => {
    const p = await start({ 'scenes/main.pix3scene': SCENE });
    const hello = await json(await p.fetch('/__pix3/api/hello'));
    expect(hello.seq).toBe(0);
    expect(typeof hello.revision).toBe('string');
    const { version } = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    ) as { version: string };
    expect((hello.versions as Record<string, unknown>).plugin).toBe(version);
    expect(hello.writerId).toBeNull();
  });
});

describe('write protection', () => {
  it('refuses a mutation without X-Pix3', async () => {
    const p = await start();
    const response = await p.fetch('/__pix3/api/file?path=a.txt', { method: 'PUT', body: 'x' });
    expect(response.status).toBe(403);
    expect((await json(response)).error).toBe('missing_x_pix3');
    expect(existsSync(join(p.root, 'a.txt'))).toBe(false);
  });

  it('refuses a mutation from another origin', async () => {
    const p = await start();
    const response = await p.mutate('/__pix3/api/file?path=a.txt', {
      method: 'PUT',
      body: 'x',
      headers: { Origin: 'http://evil.example' },
    });
    expect(response.status).toBe(403);
    expect((await json(response)).error).toBe('forbidden_origin');
  });

  it('refuses a foreign Host (DNS rebinding)', async () => {
    const p = await start();
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: p.port,
          path: '/__pix3/api/hello',
          headers: { Host: 'evil.example' },
        },
        res => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  it('refuses a rebound name that starts like a loopback address, over HTTP and the event socket', async () => {
    // A page on 127.evil.com (resolved to 127.0.0.1 by its attacker) sends its own name as the
    // Host and its own origin as the Origin — same-origin as far as the browser is concerned.
    // Vite's host check answers the HTTP request first in this Vite; the WebSocket upgrade
    // reaches the plugin's socket directly, so the plugin's own check is all there is.
    const p = await start();
    const host = `127.evil.com:${p.port}`;
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: p.port,
          path: '/__pix3/api/hello',
          headers: { Host: host, Origin: `http://${host}` },
        },
        res => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(403);
    const socket = new WebSocket(`ws://127.0.0.1:${p.port}/__pix3/ws`, {
      headers: { Host: host, Origin: `http://${host}` },
    });
    const outcome = await new Promise<string>(resolve => {
      socket.once('open', () => resolve('open'));
      socket.once('error', () => resolve('refused'));
      socket.once('unexpected-response', () => resolve('refused'));
    });
    socket.terminate();
    expect(outcome).toBe('refused');
  });

  it('refuses the event socket to a page of another origin', async () => {
    const p = await start();
    const socket = new WebSocket(`ws://127.0.0.1:${p.port}/__pix3/ws`, {
      headers: { Origin: 'http://evil.example' },
    });
    const outcome = await new Promise<string>(resolve => {
      socket.once('open', () => resolve('open'));
      socket.once('error', () => resolve('refused'));
      socket.once('unexpected-response', () => resolve('refused'));
    });
    expect(outcome).toBe('refused');
  });
});

describe('the sound lab', () => {
  const lab = `export const createSoundLab = ({ root }) => ({
    handle: (req, res, path, query) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ root, method: req.method, path, id: query.get('id') }));
    },
    busy: () => globalThis.pix3LabBusy === true,
    close: () => {},
  });`;

  it("hands /__pix3/api/sound/ to the project's @pix3/cli, behind the write guard", async () => {
    project = await startProject({
      'node_modules/@pix3/cli/package.json': '{ "name": "@pix3/cli", "type": "module" }',
      'node_modules/@pix3/cli/dist/sound-lab/server.js': lab,
    });
    const root = project.root.replaceAll('\\', '/'); // as Vite has it, on Windows too
    const read = await project.fetch('/__pix3/api/sound/take?id=door');
    expect(await read.json()).toEqual({ root, method: 'GET', path: 'take', id: 'door' });
    expect((await project.fetch('/__pix3/api/sound/pick', { method: 'POST' })).status).toBe(403);
    const written = await project.mutate('/__pix3/api/sound/pick', { method: 'POST' });
    expect(await written.json()).toMatchObject({ method: 'POST', path: 'pick' });
    // Updated under a running dev server: no restart.
    await sleep(20);
    project.write(
      'node_modules/@pix3/cli/dist/sound-lab/server.js',
      lab.replace('root, method', "version: 'new', method")
    );
    // Not over a lab that is generating.
    vi.stubGlobal('pix3LabBusy', true);
    const busy = await project.fetch('/__pix3/api/sound/take?id=door');
    expect(await busy.json()).toMatchObject({ root });
    vi.unstubAllGlobals();
    const updated = await project.fetch('/__pix3/api/sound/take?id=door');
    expect(await updated.json()).toMatchObject({ version: 'new' });
  });

  it('says what is missing in a project without the CLI', async () => {
    project = await startProject();
    const answer = await project.fetch('/__pix3/api/sound/client.js');
    expect(answer.status).toBe(404);
    expect(((await answer.json()) as { message: string }).message).toContain('@pix3/cli');
  });
});

describe('file API', () => {
  it('creates, reads with an ETag, and refuses a stale If-Match with 412', async () => {
    const p = await start();
    const created = await p.mutate('/__pix3/api/file?path=scenes/a.pix3scene', {
      method: 'PUT',
      body: SCENE,
      headers: { 'If-None-Match': '*' },
    });
    expect(created.status).toBe(200);
    expect((await json(created)).sha256).toBe(sha(SCENE));

    const read = await p.fetch('/__pix3/api/file?path=scenes/a.pix3scene');
    expect(read.headers.get('etag')).toBe(`"${sha(SCENE)}"`);
    expect(await read.text()).toBe(SCENE);

    const again = await p.mutate('/__pix3/api/file?path=scenes/a.pix3scene', {
      method: 'PUT',
      body: 'other',
      headers: { 'If-None-Match': '*' },
    });
    expect(again.status).toBe(412);
    expect((await json(again)).error).toBe('exists');

    const stale = await p.mutate('/__pix3/api/file?path=scenes/a.pix3scene', {
      method: 'PUT',
      body: 'overwrite',
      headers: { 'If-Match': `"${sha('something else')}"` },
    });
    expect(stale.status).toBe(412);
    const body = await json(stale);
    expect(body.error).toBe('base_mismatch');
    expect(body.currentHash).toBe(sha(SCENE));
    expect(readFileSync(join(p.root, 'scenes/a.pix3scene'), 'utf8')).toBe(SCENE);
  });

  it('hashes for real on an If-Match check: a same-size rewrite within one timestamp tick is a 412', async () => {
    const p = await start();
    const file = join(p.root, 'scenes/a.pix3scene');
    const first = 'root: [a]\n';
    const second = 'root: [b]\n'; // same length
    await p.mutate('/__pix3/api/file?path=scenes/a.pix3scene', {
      method: 'PUT',
      body: first,
      headers: { 'If-None-Match': '*' },
    });
    // The hash cache is keyed ino:size:mtimeNs. Pin the mtime, read the ETag (cached under that
    // key), then rewrite the file in place — same inode, same size — with the same mtime: the
    // agent's write within one tick of the editor's read.
    utimesSync(file, 1_700_000_000, 1_700_000_000);
    const read = await p.fetch('/__pix3/api/file?path=scenes/a.pix3scene');
    expect(read.headers.get('etag')).toBe(`"${sha(first)}"`);
    writeFileSync(file, second);
    utimesSync(file, 1_700_000_000, 1_700_000_000);
    // A cheap read may still answer the cached sha; the write precondition must not.
    const stale = await p.mutate('/__pix3/api/file?path=scenes/a.pix3scene', {
      method: 'PUT',
      body: 'editor bytes',
      headers: { 'If-Match': `"${sha(first)}"` },
    });
    expect(stale.status).toBe(412);
    expect((await json(stale)).currentHash).toBe(sha(second));
    expect(readFileSync(file, 'utf8')).toBe(second);
    const fresh = await p.mutate('/__pix3/api/file?path=scenes/a.pix3scene', {
      method: 'PUT',
      body: 'editor bytes',
      headers: { 'If-Match': `"${sha(second)}"` },
    });
    expect(fresh.status).toBe(200);
  });

  it('refuses paths outside the root and the plugin-private part of .pix3', async () => {
    const p = await start();
    expect((await p.fetch('/__pix3/api/file?path=../etc/passwd')).status).toBe(400);
    expect((await p.fetch('/__pix3/api/file?path=/etc/passwd')).status).toBe(400);
    const reserved = await p.fetch('/__pix3/api/file?path=.pix3/dev.json');
    expect(reserved.status).toBe(403);
    expect((await json(reserved)).error).toBe('reserved_path');
  });

  it('replays a retried mutation id instead of running it twice', async () => {
    const p = await start({ 'a.txt': 'a' });
    const move = () =>
      p.mutate('/__pix3/api/move', {
        method: 'POST',
        body: JSON.stringify({ from: 'a.txt', to: 'b.txt' }),
        headers: { 'X-Mutation-Id': 'm-1' },
      });
    const first = await move();
    expect(first.status).toBe(200);
    const second = await move();
    expect(second.status).toBe(200);
    expect(second.headers.get('x-mutation-replayed')).toBe('true');
    expect(existsSync(join(p.root, 'b.txt'))).toBe(true);
  });

  it('lists every file of the revision set with its hash, minus node_modules and .pix3', async () => {
    const p = await start({
      'scenes/a.pix3scene': SCENE,
      'node_modules/x/index.js': 'x',
      'dist/out.js': 'x',
    });
    const manifest = await json(await p.fetch('/__pix3/api/manifest'));
    const paths = (manifest.files as { path: string }[]).map(file => file.path);
    expect(paths).toContain('scenes/a.pix3scene');
    expect(paths).toContain('index.html');
    expect(paths.some(path => path.startsWith('node_modules'))).toBe(false);
    expect(paths.some(path => path.startsWith('dist'))).toBe(false);
    expect(paths.some(path => path.startsWith('.pix3'))).toBe(false);
  });
});

describe('events and the writer', () => {
  it('tells tabs about own writes as editor and about outside writes as external', async () => {
    const p = await start();
    const tab = await p.connectTab('tab-a');
    await p.mutate('/__pix3/api/handover/claim', {
      method: 'POST',
      body: JSON.stringify({ writerId: 'tab-a' }),
    });
    await p.mutate('/__pix3/api/file?path=scenes/a.pix3scene', {
      method: 'PUT',
      body: SCENE,
      writer: 'tab-a',
    });
    const own = await tab.waitFor(
      frame =>
        frame.type === 'pix3:fs' &&
        (frame.events as { path: string }[]).some(e => e.path === 'scenes/a.pix3scene')
    );
    expect(own.writerId).toBe('tab-a');
    expect(
      (own.events as { path: string; author: string }[]).find(e => e.path === 'scenes/a.pix3scene')
        ?.author
    ).toBe('editor');

    writeFileSync(join(p.root, 'scenes/a.pix3scene'), `${SCENE}# agent\n`);
    const outside = await tab.waitFor(
      frame =>
        frame.type === 'pix3:fs' &&
        (frame.events as { sha256?: string }[]).some(e => e.sha256 === sha(`${SCENE}# agent\n`))
    );
    expect((outside.events as { author: string }[])[0].author).toBe('external');
  });

  it('sends no pix3:fs event for an own write under .pix3/ (outside the revision set)', async () => {
    const p = await start();
    const tab = await p.connectTab('tab-a');
    await p.mutate('/__pix3/api/handover/claim', {
      method: 'POST',
      body: JSON.stringify({ writerId: 'tab-a' }),
    });
    const path = '.pix3/model-jobs/tower/feedback.jsonl';
    const first = await p.mutate(`/__pix3/api/file?path=${path}`, {
      method: 'PUT',
      body: '{"id":"f-1"}\n',
      headers: { 'If-None-Match': '*' },
      writer: 'tab-a',
    });
    expect(first.status).toBe(200);
    const second = await p.mutate(`/__pix3/api/file?path=${path}`, {
      method: 'PUT',
      body: '{"id":"f-1"}\n{"id":"f-2"}\n',
      headers: { 'If-Match': `"${sha('{"id":"f-1"}\n')}"` },
      writer: 'tab-a',
    });
    expect(second.status).toBe(200);
    // A write in the revision set after them: its frame is the fence for anything sent before.
    await p.mutate('/__pix3/api/file?path=scenes/a.pix3scene', {
      method: 'PUT',
      body: SCENE,
      writer: 'tab-a',
    });
    await tab.waitFor(
      frame =>
        frame.type === 'pix3:fs' &&
        (frame.events as { path: string }[]).some(e => e.path === 'scenes/a.pix3scene')
    );
    await sleep(700); // and the watcher's echo of the .pix3/ writes, which it ignores
    const paths = tab.frames
      .filter(frame => frame.type === 'pix3:fs')
      .flatMap(frame => (frame.events as { path: string }[]).map(e => e.path));
    expect(paths.filter(e => e.startsWith('.pix3'))).toEqual([]);
  });

  it('takes writes only from the current writer, and hands over under the write mutex', async () => {
    const p = await start({ 'a.txt': 'a' });
    const a = await p.connectTab('tab-a');
    await p.connectTab('tab-b');
    const claimA = await json(
      await p.mutate('/__pix3/api/handover/claim', {
        method: 'POST',
        body: JSON.stringify({ writerId: 'tab-a' }),
      })
    );
    expect(claimA.writerId).toBe('tab-a');
    expect((claimA.hashes as Record<string, string>)['a.txt']).toBe(sha('a'));

    const fromB = await p.mutate('/__pix3/api/file?path=a.txt', {
      method: 'PUT',
      body: 'b',
      writer: 'tab-b',
    });
    expect(fromB.status).toBe(409);
    expect((await json(fromB)).error).toBe('writer_superseded');

    await p.mutate('/__pix3/api/handover/claim', {
      method: 'POST',
      body: JSON.stringify({ writerId: 'tab-b' }),
    });
    await a.waitFor(frame => frame.type === 'pix3:writer' && frame.writerId === 'tab-b');
    const fromA = await p.mutate('/__pix3/api/file?path=a.txt', {
      method: 'PUT',
      body: 'a2',
      writer: 'tab-a',
    });
    expect(fromA.status).toBe(409);
    expect(readFileSync(join(p.root, 'a.txt'), 'utf8')).toBe('a');
  });
});

describe('sync barrier', () => {
  const sync = async (p: TestProject, body: Record<string, unknown> = {}) =>
    json(
      await p.mutate('/__pix3/api/sync', {
        method: 'POST',
        body: JSON.stringify({ timeoutMs: 3_000, ...body }),
      })
    );

  it('a frozen writer tab that said it holds nothing unsaved does not fail the flush (PipeBlast lab B4)', async () => {
    const p = await start({ 'a.txt': 'a' });
    const tab = await p.connectTab('tab-a');
    await p.mutate('/__pix3/api/handover/claim', {
      method: 'POST',
      body: JSON.stringify({ writerId: 'tab-a' }),
    });
    // The tab never answers a flush, as a tab Chrome froze in the background.
    const flush = async () =>
      json(
        await p.mutate('/__pix3/api/flush', {
          method: 'POST',
          body: JSON.stringify({ timeoutMs: 300 }),
        })
      );
    expect(await flush()).toMatchObject({ ok: false, reason: 'timeout' });
    tab.send({ type: 'state', unsaved: true });
    await sleep(50);
    expect(await flush()).toMatchObject({ ok: false, reason: 'timeout' });
    tab.send({ type: 'state', unsaved: false });
    await sleep(50);
    expect(await flush()).toMatchObject({ ok: true, editor: true, silentTab: 'tab-a' });
    // A tab that answers is still asked.
    tab.onRequest('flush', () => ({ ok: false, reason: 'external_change' }));
    expect(await flush()).toMatchObject({ ok: false, reason: 'external_change' });
  });

  it('without an editor tab: rescans and reports what changed', async () => {
    const p = await start({ 'scenes/a.pix3scene': SCENE });
    writeFileSync(join(p.root, 'scenes/a.pix3scene'), `${SCENE}# v2\n`);
    const result = await sync(p);
    expect(result.ok).toBe(true);
    expect(result.editor).toBe(false);
    expect((result.changed as Record<string, string>)['scenes/a.pix3scene']).toBe(
      sha(`${SCENE}# v2\n`)
    );
  });

  it('drops the cached scene manifest when a sync finds a new scene (play-in-page D6)', async () => {
    const p = await start({ 'scenes/a.pix3scene': SCENE });
    const scenePaths = async (): Promise<unknown> => {
      const code = await (await p.fetch('/@id/__x00__virtual:pix3/scene-manifest')).text();
      return JSON.parse(/export const scenePaths = ([\s\S]*?);\n/.exec(code)?.[1] ?? 'null');
    };
    expect(await scenePaths()).toEqual(['scenes/a.pix3scene']);
    // A game page loaded right after the sync must list the new scene — the watcher drops the
    // list too, on its own time; here it is off, so only the barrier can.
    await p.server.watcher.close();
    writeFileSync(join(p.root, 'scenes/b.pix3scene'), SCENE);
    expect((await sync(p)).ok).toBe(true);
    expect(await scenePaths()).toEqual(['scenes/a.pix3scene', 'scenes/b.pix3scene']);
  });

  it('reports expect mismatches as not ok, with the disk hash', async () => {
    const p = await start({ 'scenes/a.pix3scene': SCENE });
    const result = await sync(p, { expect: { 'scenes/a.pix3scene': sha('agent thought so') } });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('expect_mismatch');
    expect(result.expectMismatch).toEqual([
      { path: 'scenes/a.pix3scene', expected: sha('agent thought so'), actual: sha(SCENE) },
    ]);
  });

  it('stamps every project script with the sha of its bytes on disk', async () => {
    const source = 'export const foo = 1;\n';
    const p = await start({ 'scripts/Foo.ts': source });
    const code = await (await p.fetch('/scripts/Foo.ts')).text();
    expect(code).toContain(
      `(globalThis.__pix3Executed ??= {})["scripts/Foo.ts"] = "${sha(source)}"`
    );
  });

  it('is ok only when the tab executed the new bytes of every changed editor module', async () => {
    const p = await start({
      'scripts/Foo.ts': "import { helper } from '../lib/helper.ts';\nexport const foo = helper;\n",
      'lib/helper.ts': 'export const helper = 1;\n',
    });
    // Only the sync looks at the disk here. A late watch event (macOS) lets the watcher's batch take
    // the second write in first, and then the sync asks the tab for the revision alone.
    await p.server.watcher.close();
    await p.fetch('/'); // a batch that was waiting is done
    // Load the roots and the chain into the client graph, as the editor page would.
    await p.fetch('/@id/__x00__virtual:pix3/editor-scripts');
    await p.fetch('/scripts/Foo.ts');
    await p.fetch('/lib/helper.ts');
    const tab = await p.connectTab('tab-a');
    let executed: Record<string, string> = {};
    tab.onRequest('sync', request => ({ ok: true, rev: request.rev, executed }));

    const helperV2 = 'export const helper = 2;\n';
    writeFileSync(join(p.root, 'lib/helper.ts'), helperV2);
    const stale = await sync(p, { tabId: 'tab-a' });
    expect(stale.ok).toBe(false);
    expect(stale.reason).toBe('stale_modules');
    expect(stale.paths).toEqual(['lib/helper.ts']);

    executed = { 'lib/helper.ts': sha(helperV2) };
    writeFileSync(join(p.root, 'lib/helper.ts'), 'export const helper = 3;\n');
    const stillStale = await sync(p, { tabId: 'tab-a' });
    expect(stillStale.paths).toEqual(['lib/helper.ts']);

    executed = { 'lib/helper.ts': sha('export const helper = 3;\n') };
    const ok = await sync(p, { tabId: 'tab-a' });
    expect(ok.ok).toBe(true);
    expect(ok.tabId).toBe('tab-a');
  });

  it('does not accept an answer from an older revision: asks again, a bounded number of times', async () => {
    const p = await start({ 'scenes/a.pix3scene': SCENE });
    const tab = await p.connectTab('tab-a');
    let asked = 0;
    tab.onRequest('sync', request => {
      asked += 1;
      return { ok: true, rev: Number(request.rev) - 1, executed: {} };
    });
    writeFileSync(join(p.root, 'scenes/a.pix3scene'), `${SCENE}# v2\n`);
    const result = await sync(p, { tabId: 'tab-a' });
    expect(result).toMatchObject({ ok: false, reason: 'stale_modules', attempts: 4 });
    expect(result.ackRev).toBe(Number(result.rev) - 1);
    expect(asked).toBe(4);
    expect(result.ms).toBeLessThan(2_000);
  });

  it('is ok when the tab first acks the previous revision and then the current one', async () => {
    const p = await start({ 'scripts/Foo.ts': 'export const foo = 1;\n' });
    const tab = await p.connectTab('tab-a');
    const acks: number[] = [];
    tab.onRequest('sync', request => {
      // The first answer is a re-import that started before the rescan bumped the revision.
      const rev = acks.length === 0 ? Number(request.rev) - 1 : Number(request.rev);
      acks.push(rev);
      return { ok: true, rev, executed: { 'scripts/Foo.ts': sha('export const foo = 2;\n') } };
    });
    writeFileSync(join(p.root, 'scripts/Foo.ts'), 'export const foo = 2;\n');
    const result = await sync(p, { tabId: 'tab-a' });
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(acks).toEqual([Number(result.rev) - 1, Number(result.rev)]);
  });

  it('never asks again past timeoutMs, nor after a refusal', async () => {
    const p = await start({ 'scenes/a.pix3scene': SCENE });
    const tab = await p.connectTab('tab-a');
    let asked = 0;
    tab.onRequest('sync', request => {
      asked += 1;
      return { ok: true, rev: Number(request.rev) - 1, executed: {} };
    });
    const short = await sync(p, { tabId: 'tab-a', timeoutMs: 60 });
    // The deadline counts from the start of the sync (flush, rescan), so on a slow runner the first
    // answer may itself miss it: `timeout` instead of `stale_modules`. Either way, no more asking.
    expect(short).toMatchObject({ ok: false });
    expect(['stale_modules', 'timeout']).toContain(short.reason);
    expect(asked).toBeLessThanOrEqual(2);

    asked = 0;
    tab.onRequest('sync', () => {
      asked += 1;
      return { ok: false, reason: 'reload_failed', paths: ['scenes/a.pix3scene'] };
    });
    expect(await sync(p, { tabId: 'tab-a' })).toMatchObject({ ok: false, reason: 'reload_failed' });
    expect(asked).toBe(1);
  });

  it('a root request in flight from before the rescan does not answer for the sync (S15)', async () => {
    // The race of m3: the tab re-imports the roots on a watcher `pix3:scripts` (its `load()` ran at
    // the old seq) and the sync's own re-import arrives while that request is still in flight.
    // Vite dedupes requests by URL unless the module was invalidated since — and an HMR-only
    // invalidation does not count — so the sync's re-import got the old `__pix3Revision`.
    const ROOT = '\0virtual:pix3/editor-scripts';
    let hold: Promise<void> | null = null;
    let release = (): void => undefined;
    let held = (): void => undefined;
    const reached = new Promise<void>(resolve => (held = resolve));
    const gate: Plugin = {
      name: 'test:hold-root-transform',
      async transform(_code, id) {
        if (id !== ROOT || hold === null) return null;
        const waiting = hold;
        hold = null;
        held();
        await waiting;
        return null;
      },
    };
    const p = await start({ 'scripts/Foo.ts': 'export const foo = 1;\n' }, {}, [gate]);
    const rootUrl = () =>
      `/@id/__x00__virtual:pix3/editor-scripts?t=${String(Date.now()).padStart(13, '0')}`;
    const revisionOf = async (response: Promise<Response>): Promise<number> =>
      Number(/__pix3Revision = (\d+)/.exec(await (await response).text())?.[1] ?? -1);

    hold = new Promise<void>(resolve => (release = resolve));
    const inFlight = revisionOf(p.fetch(rootUrl()));
    await reached; // `load()` has run: this request carries the revision before the write
    const tab = await p.connectTab('tab-a');
    const acks: number[] = [];
    tab.onRequest('sync', async () => {
      const mine = revisionOf(p.fetch(rootUrl()));
      await sleep(50); // the sync's request reaches the server while the old one is held
      release();
      const rev = await mine;
      acks.push(rev);
      return { ok: true, rev, executed: { 'scripts/Foo.ts': sha('export const foo = 2;\n') } };
    });
    writeFileSync(join(p.root, 'scripts/Foo.ts'), 'export const foo = 2;\n');
    const result = await sync(p, { tabId: 'tab-a' });
    const old = await inFlight;
    expect(old).toBeLessThan(Number(result.rev));
    // The first answer is already current: the barrier did not need to ask again.
    expect(acks).toEqual([Number(result.rev)]);
    expect(result).toMatchObject({ ok: true });
    expect(result.attempts).toBeUndefined();
  });

  it('passes the page’s refusal through', async () => {
    const p = await start({ 'scenes/a.pix3scene': SCENE });
    const tab = await p.connectTab('tab-a');
    tab.onRequest('sync', () => ({
      ok: false,
      reason: 'reload_failed',
      paths: ['scenes/a.pix3scene'],
      executed: { 'scripts/Foo.ts': sha('x') },
    }));
    const result = await sync(p, { tabId: 'tab-a' });
    expect(result).toMatchObject({ ok: false, reason: 'reload_failed' });
    expect(result.executed).toBeUndefined(); // the stamps are the judge's, not the agent's
  });

  it('flushes through the writer tab when the caller is not a tab', async () => {
    const p = await start();
    const tab = await p.connectTab('tab-a');
    let flushes = 0;
    tab.onRequest('flush', () => {
      flushes += 1;
      return { ok: true, written: [] };
    });
    tab.onRequest('sync', request => ({ ok: true, rev: request.rev, executed: {} }));
    const noWriter = await json(await p.mutate('/__pix3/api/flush', { method: 'POST' }));
    expect(noWriter).toMatchObject({ ok: true, flushed: false });

    await p.mutate('/__pix3/api/handover/claim', {
      method: 'POST',
      body: JSON.stringify({ writerId: 'tab-a' }),
    });
    expect(await json(await p.mutate('/__pix3/api/flush', { method: 'POST' }))).toMatchObject({
      ok: true,
      flushed: true,
    });
    expect((await sync(p)).ok).toBe(true);
    expect(flushes).toBe(2);
  });

  it('flushes through the writer tab when another (read-only) tab asks', async () => {
    const p = await start();
    const writer = await p.connectTab('tab-a');
    const reader = await p.connectTab('tab-b');
    let flushes = 0;
    writer.onRequest('flush', () => {
      flushes += 1;
      return { ok: true, written: [] };
    });
    for (const tab of [writer, reader]) {
      tab.onRequest('sync', request => ({ ok: true, rev: request.rev, executed: {} }));
    }
    await p.mutate('/__pix3/api/handover/claim', {
      method: 'POST',
      body: JSON.stringify({ writerId: 'tab-a' }),
    });
    // The writer asked: it flushed itself before calling, nothing to do here.
    expect((await sync(p, { tabId: 'tab-a' })).ok).toBe(true);
    expect(flushes).toBe(0);
    // A read-only tab asked: its own flush wrote nothing (it holds no unsaved scene), the writer's
    // dirty scenes must reach the disk before the rescan.
    expect((await sync(p, { tabId: 'tab-b' })).ok).toBe(true);
    expect(flushes).toBe(1);
  });

  it('reports a gesture that outlasts the flush as not ok', async () => {
    const p = await start();
    const tab = await p.connectTab('tab-a');
    await p.mutate('/__pix3/api/handover/claim', {
      method: 'POST',
      body: JSON.stringify({ writerId: 'tab-a' }),
    });
    tab.onRequest('flush', () => ({ ok: false, reason: 'gesture_in_progress' }));
    const result = await sync(p);
    expect(result).toMatchObject({ ok: false, reason: 'gesture_in_progress', step: 'flush' });
  });

  it('takes a bot policy added, its helper changed and a policy deleted without the editor (plan play-in-page D10)', async () => {
    const BOTS = '/@id/__x00__virtual:pix3/bot-policies';
    const p = await start({
      'design/tests/bots/dodge.ts':
        "import { aim } from '../lib/aim.ts';\nexport default { name: 'dodge', tick: () => aim };\n",
      'design/tests/lib/aim.ts': 'export const aim = 1;\n',
      'design/tests/bots/pix3-test-bot.d.ts': 'declare const x: number;\n',
    });
    const root = await (await p.fetch(BOTS)).text();
    expect(root).toContain('export const __pix3Revision');
    expect(root).toContain('/design/tests/bots/dodge.ts');
    expect(root).not.toContain('pix3-test-bot.d.ts');
    await p.fetch('/design/tests/bots/dodge.ts');
    await p.fetch('/design/tests/lib/aim.ts');
    const tab = await p.connectTab('tab-a');
    tab.onRequest('sync', request => ({ ok: true, rev: request.rev, executed: {} }));

    // A new policy: the page's root globs it; the editor runs no policy, so no stamp is wanted.
    const rush = "export default { name: 'rush', tick: () => 2 };\n";
    writeFileSync(join(p.root, 'design/tests/bots/rush.ts'), rush);
    expect((await sync(p, { tabId: 'tab-a' })).ok).toBe(true);
    const withRush = await (await p.fetch(BOTS)).text();
    expect(withRush).toContain('/design/tests/bots/rush.ts');
    expect(withRush).toMatch(/__pix3Revision = [1-9]/);
    const rushCode = await (await p.fetch('/design/tests/bots/rush.ts')).text();
    expect(rushCode).toContain(
      `(globalThis.__pix3Executed ??= {})["design/tests/bots/rush.ts"] = "${sha(rush)}"`
    );

    // A helper only a policy imports is not in the chain the editor runs either.
    writeFileSync(join(p.root, 'design/tests/lib/aim.ts'), 'export const aim = 2;\n');
    expect((await sync(p, { tabId: 'tab-a' })).ok).toBe(true);

    // Deleted: reported as null, nothing to stamp, and the root no longer globs it.
    rmSync(join(p.root, 'design/tests/bots/rush.ts'));
    const deleted = await sync(p, { tabId: 'tab-a' });
    expect(deleted.ok).toBe(true);
    expect((deleted.changed as Record<string, unknown>)['design/tests/bots/rush.ts']).toBeNull();
    expect(await (await p.fetch(BOTS)).text()).not.toContain('rush.ts');
  });

  it('passes the page’s contract-B alarm through (/@vite/client on the editor page)', async () => {
    const p = await start();
    const tab = await p.connectTab('tab-a');
    tab.onRequest('sync', request => ({
      ok: true,
      rev: request.rev,
      executed: {},
      viteClient: true,
    }));
    const result = await sync(p, { tabId: 'tab-a' });
    expect(result).toMatchObject({ ok: true, viteClient: true });
    expect(String(result.warning)).toContain('pix3 check');
  });

  it('tells the editor to re-import its scripts when one changes outside a sync', async () => {
    const p = await start({ 'scripts/Foo.ts': 'export const foo = 1;\n' });
    await p.fetch('/@id/__x00__virtual:pix3/editor-scripts');
    await p.fetch('/scripts/Foo.ts');
    const tab = await p.connectTab('tab-a');
    await sleep(100);
    writeFileSync(join(p.root, 'scripts/Foo.ts'), 'export const foo = 2;\n');
    const frame = await tab.waitFor(f => f.type === 'pix3:scripts', 5_000);
    expect(frame.path).toBe('scripts/Foo.ts');
  });

  it('tells the editor to re-import its scripts when one is added or deleted outside a sync', async () => {
    const ROOT = '/@id/__x00__virtual:pix3/editor-scripts';
    const p = await start({ 'scripts/Foo.ts': 'export const foo = 1;\n' });
    expect(await (await p.fetch(ROOT)).text()).not.toContain('/scripts/Bar.ts');
    const tab = await p.connectTab('tab-a');
    await sleep(100);
    // Vite's legacy `handleHotUpdate` fires for an update only: a created script never reached
    // the editor, whose roots kept the old glob until the next sync.
    writeFileSync(join(p.root, 'scripts/Bar.ts'), 'export const bar = 1;\n');
    const created = await tab.waitFor(f => f.type === 'pix3:scripts' && f.op === 'create', 5_000);
    expect(created.path).toBe('scripts/Bar.ts');
    expect(await (await p.fetch(ROOT)).text()).toContain('/scripts/Bar.ts');

    rmSync(join(p.root, 'scripts/Bar.ts'));
    const deleted = await tab.waitFor(f => f.type === 'pix3:scripts' && f.op === 'delete', 5_000);
    expect(deleted.path).toBe('scripts/Bar.ts');
    expect(await (await p.fetch(ROOT)).text()).not.toContain('/scripts/Bar.ts');
  });
});

describe('the script graph', () => {
  it('excludes cache modules when Vite normalizes native filesystem paths', () => {
    const root = resolve('graph-project');
    const cache = join(root, '.vite-cache');
    const graph = new ScriptGraph(root, () => null, [cache]);
    expect(graph.wirePathOf(normalizePath(join(cache, 'deps/three.js')))).toBeNull();
    expect(graph.wirePathOf(normalizePath(join(root, 'scripts/A.ts')))).toBe('scripts/A.ts');
  });

  it('takes project sources, not an in-project cacheDir, node_modules or other files', () => {
    const graph = new ScriptGraph('/p', () => null, ['/p/.vite-cache/']);
    expect(graph.wirePathOf('/p/scripts/A.ts?t=1')).toBe('scripts/A.ts');
    expect(graph.wirePathOf('/p/src/game/x.js')).toBe('src/game/x.js');
    expect(graph.wirePathOf('/p/.vite-cache/deps/three.js')).toBeNull();
    expect(graph.wirePathOf('/p/node_modules/x/index.js')).toBeNull();
    expect(graph.wirePathOf('/p/scenes/a.pix3scene')).toBeNull();
    expect(graph.wirePathOf('/elsewhere/a.ts')).toBeNull();
  });
});
