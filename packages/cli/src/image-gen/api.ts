import {
  pixelsFor,
  type Background,
  type ImageModel,
  type ImageSize,
  type Provider,
} from './models.ts';

/**
 * The two providers' HTTP, without the network: a drawing as a request, an answer as an image.
 * `send` is the only call that leaves the machine.
 */

export interface Reference {
  /** What the prompt calls it (`hero.png`). */
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface Drawing {
  readonly model: ImageModel;
  readonly prompt: string;
  readonly references: readonly Reference[];
  readonly background: Background;
  readonly size: ImageSize;
  readonly aspect?: string;
  readonly quality?: string;
}

export interface ApiRequest {
  /** Under the provider's origin. */
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | FormData;
}

export interface Drawn {
  readonly mime: string;
  readonly bytes: Buffer;
  /** The provider's own token counts. */
  readonly usage: unknown;
}

/** The provider refused or drew nothing; the message is for the person. */
export class ImageApiError extends Error {}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

const geminiRequest = (drawing: Drawing): ApiRequest => {
  const { model, size, aspect, background } = drawing;
  const parts: unknown[] = [{ text: drawing.prompt }];
  for (const { name, mime, bytes } of drawing.references) {
    parts.push({ text: `Image ${name}:` });
    parts.push({ inlineData: { mimeType: mime, data: Buffer.from(bytes).toString('base64') } });
  }
  const imageConfig = {
    imageSize: typeof size === 'string' ? size : `${size.width}x${size.height}`,
    ...(aspect ? { aspectRatio: aspect } : {}),
    // Only the model with an alpha channel knows the field.
    ...(model.alpha && background !== 'auto' ? { background: background.toUpperCase() } : {}),
  };
  return {
    path: `v1beta/models/${model.id}:generateContent`,
    headers: JSON_HEADERS,
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig },
    }),
  };
};

const openaiRequest = (drawing: Drawing): ApiRequest => {
  const { references, size } = drawing;
  const { width, height } =
    typeof size === 'string' ? pixelsFor(drawing.aspect ?? '1:1', size) : size;
  const names = references.map(({ name }, i) => `Image ${i + 1} is ${name}.`).join(' ');
  const fields = {
    model: drawing.model.id,
    prompt: names ? `${names}\n\n${drawing.prompt}` : drawing.prompt,
    size: `${width}x${height}`,
    quality: drawing.quality ?? 'medium',
    background: drawing.background,
    output_format: 'png',
  };
  if (references.length === 0)
    return { path: 'v1/images/generations', headers: JSON_HEADERS, body: JSON.stringify(fields) };
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  for (const { name, mime, bytes } of references)
    form.append('image[]', new Blob([new Uint8Array(bytes)], { type: mime }), name);
  // `fetch` adds the multipart header with its boundary.
  return { path: 'v1/images/edits', headers: {}, body: form };
};

export const buildRequest = (drawing: Drawing): ApiRequest =>
  drawing.model.provider === 'gemini' ? geminiRequest(drawing) : openaiRequest(drawing);

interface GeminiPart {
  readonly text?: string;
  readonly thought?: boolean;
  readonly inlineData?: { readonly mimeType?: string; readonly data?: string };
}
interface Answer {
  readonly error?: { readonly message?: string };
  readonly promptFeedback?: { readonly blockReason?: string };
  readonly candidates?: readonly {
    readonly finishReason?: string;
    readonly finishMessage?: string;
    readonly content?: { readonly parts?: readonly GeminiPart[] };
  }[];
  readonly usageMetadata?: unknown;
  readonly data?: readonly { readonly b64_json?: string }[];
  readonly usage?: unknown;
}

const parseGemini = (answer: Answer): Drawn => {
  const candidate = answer.candidates?.[0];
  // A thinking model sends its drafts too, marked `thought`.
  const parts = (candidate?.content?.parts ?? []).filter(part => !part.thought);
  const image = parts.find(part => part.inlineData?.data)?.inlineData;
  if (image?.data)
    return {
      mime: image.mimeType ?? 'image/png',
      bytes: Buffer.from(image.data, 'base64'),
      usage: answer.usageMetadata ?? null,
    };
  const blocked = answer.promptFeedback?.blockReason;
  const said = parts
    .map(part => part.text ?? '')
    .join(' ')
    .trim();
  const why =
    (blocked && `blocked by the safety filter (${blocked})`) ||
    candidate?.finishMessage ||
    (said && `the model answered with text: ${said.slice(0, 500)}`) ||
    candidate?.finishReason ||
    'no reason given';
  throw new ImageApiError(`no image in the answer: ${why}`);
};

const parseOpenai = (answer: Answer): Drawn => {
  const data = answer.data?.[0]?.b64_json;
  if (!data) throw new ImageApiError('no image in the answer');
  return { mime: 'image/png', bytes: Buffer.from(data, 'base64'), usage: answer.usage ?? null };
};

export const parseAnswer = (provider: Provider, status: number, text: string): Drawn => {
  let answer: Answer = {};
  try {
    answer = (JSON.parse(text) as Answer | null) ?? {};
  } catch {
    // an HTML error page of something in between
  }
  if (status < 200 || status >= 300)
    throw new ImageApiError(
      `${provider} answered HTTP ${status}: ${answer.error?.message ?? 'no message'}`
    );
  return provider === 'gemini' ? parseGemini(answer) : parseOpenai(answer);
};

/** The same variables point the editor's proxy at a mock (`vite-plugin/src/server/image-proxy.ts`). */
const originOf = (provider: Provider, env: NodeJS.ProcessEnv): string =>
  provider === 'gemini'
    ? env.PIX3_PROXY_GEMINI_URL || 'https://generativelanguage.googleapis.com'
    : env.PIX3_PROXY_OPENAI_URL || 'https://api.openai.com';

const TIMEOUT_MS = 5 * 60_000;

/** One paid call. No retry: a call that timed out may have been billed. */
export const send = async (
  provider: Provider,
  request: ApiRequest,
  key: string,
  env: NodeJS.ProcessEnv
): Promise<Drawn> => {
  const auth: Record<string, string> =
    provider === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` };
  try {
    const response = await fetch(`${originOf(provider, env).replace(/\/+$/, '')}/${request.path}`, {
      method: 'POST',
      headers: { ...request.headers, ...auth },
      body: request.body,
      redirect: 'error', // the key goes to this host only
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return parseAnswer(provider, response.status, await response.text());
  } catch (error) {
    const { message, cause } = error instanceof Error ? error : new Error(String(error));
    const text = cause instanceof Error ? `${message} (${cause.message})` : message;
    // Some errors quote the key back.
    const clean = text.replaceAll(key, '[key]');
    throw new ImageApiError(
      error instanceof ImageApiError ? clean : `${provider} did not answer: ${clean}`
    );
  }
};
