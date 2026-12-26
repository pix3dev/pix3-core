// @vitest-environment node
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { startProject, type TestProject } from '../test-support/harness.ts';

const API = '/__pix3/api/videos';

describe('Record mode takes (dev server)', () => {
  let project: TestProject;
  beforeEach(async () => {
    project = await startProject();
  });
  afterEach(() => project.close());

  const save = async (query: Record<string, string>, body = 'video') => {
    const response = await project.mutate(`${API}?${new URLSearchParams(query)}`, {
      method: 'PUT',
      body,
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const list = async (): Promise<Record<string, unknown>[]> =>
    ((await (await project.fetch(API)).json()) as { videos: Record<string, unknown>[] }).videos;

  it('keeps every take: a second one of the same name gets a number', async () => {
    const first = await save({ name: 'level-1', meta: JSON.stringify({ seconds: 2 }) }, 'one');
    expect(first).toMatchObject({ status: 200, body: { file: 'level-1.mp4', bytes: 3 } });
    expect(first.body.path).toBe(join(project.root, '.pix3', 'videos', 'level-1.mp4'));
    // Both at once: neither may see the other's name as free.
    const again = await Promise.all([save({ name: 'level-1' }), save({ name: 'level-1' })]);
    expect(again.map(({ body }) => body.file).sort()).toEqual(['level-1-2.mp4', 'level-1-3.mp4']);
    expect(readFileSync(String(first.body.path), 'utf8')).toBe('one');

    expect(await list()).toHaveLength(3);
    rmSync(String(first.body.path));
    expect((await list()).map(video => video.file)).not.toContain('level-1.mp4');
  });

  it('serves a take by its file name and nothing else of the project', async () => {
    await save({ name: 'a' }, 'bytes');
    const got = await project.fetch(`${API}/file?file=a.mp4`);
    expect(got.headers.get('content-type')).toBe('video/mp4');
    expect(await got.text()).toBe('bytes');
    const long = 'n'.repeat(64);
    await save({ name: long });
    const { body } = await save({ name: long });
    expect((await project.fetch(`${API}/file?file=${String(body.file)}`)).status).toBe(200);
    for (const file of ['a.mp4.json', '../dev.json', '..%2Fdev.json', 'b.mp4', '']) {
      expect((await project.fetch(`${API}/file?file=${file}`)).status, file).toBe(404);
    }
  });

  it('refuses a path for a name, another type, an empty body and a page of another origin', async () => {
    expect((await save({ name: '../x' })).body.error).toBe('bad_name');
    expect((await save({ name: 'x', type: 'html' })).body.error).toBe('bad_type');
    expect((await save({ name: 'x', meta: '[]' })).body.error).toBe('bad_meta');
    expect((await save({ name: 'x' }, '')).body.error).toBe('empty');
    expect(existsSync(join(project.root, '.pix3', 'videos', 'x.mp4'))).toBe(false);
    const foreign = await project.fetch(`${API}?name=x`, { method: 'PUT', body: 'x' });
    expect(foreign.status).toBe(403);
  });
});
