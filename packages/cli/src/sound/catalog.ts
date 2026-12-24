/**
 * What `pix3 sound` downloads, pinned: a revision and a SHA-256 per file, so an upstream change
 * can neither alter nor break an installed model. Nothing here is in the npm package.
 */

export interface SoundModelFile {
  /** Name in the model's folder and, under {@link SoundModel.baseUrl}, on the server. */
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface SoundModel {
  readonly id: string;
  readonly title: string;
  /** Path on a Hugging Face host (`HF_ENDPOINT` picks a mirror), with the revision. */
  readonly repoPath: string;
  readonly files: readonly SoundModelFile[];
  /** The file whose int8 matmuls are switched to the integer kernels after the download. */
  readonly acceleratedFile: string;
  readonly license: { readonly name: string; readonly url: string; readonly notice: string };
}

/**
 * Stable Audio 3 Small SFX, Moonbox's int8 export. Chosen by ear on eight game sounds against its
 * 4-bit export and TinyAudio-MF, both of which were noisy or missed the prompt (2026-12-24).
 */
export const SOUND_MODEL: SoundModel = {
  id: 'stable-audio-3-small-sfx-int8',
  title: 'Stable Audio 3 Small SFX (int8)',
  repoPath:
    'moonbox-dev/stable-audio-3-small-sfx-ONNX/resolve/b1437122ba944578c4bdca23b9804418cd747a96/int8',
  files: [
    {
      name: 'tokenizer.json',
      bytes: 34362429,
      sha256: '7794135caa3ea73918949c902a781cc61dab674a4b59c17d85931c77c1114cbd',
    },
    {
      name: 'decoder.onnx',
      bytes: 109611941,
      sha256: '63cd2c8d330853edc7f8691682bc8c21dd7a9ba51fd100aba3f2fb37032b3a02',
    },
    {
      name: 'text_encoder.onnx',
      bytes: 564043717,
      sha256: '64b1d9358fb387a89106545b213014f60ca8429b93e574f01388fb53d11b5896',
    },
    {
      name: 'dit.onnx',
      bytes: 560508754,
      sha256: '99c9928fbb56f76371c032305861dcb3cdaf892add3d8c8a4f401a7307810c64',
    },
  ],
  acceleratedFile: 'dit.onnx',
  license: {
    name: 'Stability AI Community License',
    url: 'https://huggingface.co/stabilityai/stable-audio-3-optimized/blob/main/LICENSE.md',
    notice: [
      'Powered by Stability AI. The model is NOT covered by the license of Pix3:',
      '  - research and non-commercial use are free;',
      '  - commercial use needs a registration: https://stability.ai/community-license',
      '  - the license ends for you or your company, affiliates included, above USD 1M of yearly',
      '    revenue (from anything): then an enterprise license, https://stability.ai/enterprise',
      '  - the text encoder is under the Gemma Terms of Use: https://ai.google.dev/gemma/terms',
    ].join('\n'),
  },
};

export interface NpmTarball {
  readonly name: string;
  readonly version: string;
  /** Path on an npm registry. */
  readonly path: string;
  /** npm's `dist.integrity`, base64 of the SHA-512. */
  readonly sha512: string;
}

/** ONNX Runtime (MIT). Its tarball holds every platform; only the current one is unpacked. */
export const ONNX_RUNTIME: readonly NpmTarball[] = [
  {
    name: 'onnxruntime-common',
    version: '1.31.1',
    path: 'onnxruntime-common/-/onnxruntime-common-1.31.1.tgz',
    sha512:
      'F+nnYNiQtmNJ95V6R/isBJqiVpdANCrsMEg1OaF+Bkbl3GAtzWLR7Ng17Ld0QtYtYJyotOHPJzOQn1Y6PLZjpg==',
  },
  {
    name: 'onnxruntime-node',
    version: '1.31.1',
    path: 'onnxruntime-node/-/onnxruntime-node-1.31.1.tgz',
    sha512:
      'ijnSghbDHVWaQ2nDPmVccPlCHI8kH1Mx1aJ4a/qzRP16bBcVs4E3EqZQKZCkhWnbqN1tuQWxagimFtDpbPYYQw==',
  },
];

/** The `<platform>/<arch>` pairs ONNX Runtime publishes binaries for. */
export const SOUND_PLATFORMS: readonly string[] = [
  'linux/x64',
  'linux/arm64',
  'win32/x64',
  'win32/arm64',
  'darwin/arm64',
];
