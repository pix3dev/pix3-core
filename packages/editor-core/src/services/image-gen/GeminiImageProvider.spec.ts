import { describe, expect, it, vi } from 'vitest';

import { GeminiImageProvider } from './GeminiImageProvider';

describe('GeminiImageProvider', () => {
  const provider = new GeminiImageProvider();

  it('posts generateContent through the transport with no key of its own', async () => {
    const transport = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            candidates: [
              { content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'aGk=' } }] } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );
    const result = await provider.generate(
      { prompt: 'a red cube', aspectRatio: '1:1', imageSize: '1K' },
      { modelId: 'gemini-nano-banana-3', transport }
    );
    const [path, init] = transport.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('v1beta/models/gemini-nano-banana-3:generateContent');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body as string)).toMatchObject({
      generationConfig: { imageConfig: { aspectRatio: '1:1', imageSize: '1K' } },
    });
    expect(result.images).toEqual([{ mimeType: 'image/png', data: 'aGk=' }]);
  });

  it('asks for real transparency where the model has it, and skips a draft', async () => {
    const parts = [
      { thought: true, inlineData: { mimeType: 'image/png', data: 'ZHJhZnQ=' } },
      { inlineData: { mimeType: 'image/png', data: 'aGk=' } },
    ];
    const transport = vi.fn(
      async () => new Response(JSON.stringify({ candidates: [{ content: { parts } }] }))
    );
    const configs: unknown[] = [];
    for (const modelId of ['gemini-nano-banana-3', 'gemini-3-pro-image']) {
      const params = { prompt: 'x', background: 'transparent' } as const;
      const { images } = await provider.generate(params, { modelId, transport });
      expect(images).toEqual([{ mimeType: 'image/png', data: 'aGk=' }]);
      const [, init] = transport.mock.lastCall as unknown as [string, RequestInit];
      configs.push(JSON.parse(init.body as string).generationConfig.imageConfig);
    }
    expect(configs).toEqual([{ background: 'TRANSPARENT' }, {}]);
  });

  it("maps the dev server's refusals and keeps the provider's own errors", async () => {
    const answer = (status: number, body: unknown) =>
      vi.fn(async () => new Response(JSON.stringify(body), { status }));
    await expect(
      provider.generate(
        { prompt: 'x' },
        {
          modelId: 'gemini-nano-banana-3',
          transport: answer(409, { error: 'no_key', message: 'No gemini API key.' }),
        }
      )
    ).rejects.toMatchObject({ kind: 'missing-key', message: 'No gemini API key.' });
    await expect(
      provider.generate(
        { prompt: 'x' },
        {
          modelId: 'gemini-nano-banana-3',
          transport: answer(400, { error: { message: 'API key not valid.' } }),
        }
      )
    ).rejects.toMatchObject({ kind: 'http', status: 400, message: 'API key not valid.' });
  });
});
