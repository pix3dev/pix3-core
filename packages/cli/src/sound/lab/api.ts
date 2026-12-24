import type { ProjectSound, SoundState } from '../project-sounds.ts';

/** What the lab's page and its server say to each other (`server.ts` ↔ `client.ts`). Types only. */

/** One take asked for; they are made in the order asked. */
export interface LabJob {
  /** The job's own number, for `cancel`. */
  readonly job: number;
  /** The sound it is for. */
  readonly id: string;
  readonly running: boolean;
  /** The last line about it: what is being downloaded, that the model loads. */
  readonly note: string;
}

export interface LabSound extends ProjectSound {
  readonly state: SoundState;
  /** The finished file, from the project's root. */
  readonly target: string;
  /** Changes with the finished file's bytes; null when there is none. */
  readonly version: string | null;
  /** Take names, oldest first. */
  readonly takes: readonly string[];
  /** The prompt of each generated take. */
  readonly prompts?: Readonly<Record<string, string>>;
  /** An agent that waited for comments was given this one. */
  readonly given?: boolean;
  /** Why its last generation failed. */
  readonly error?: string;
}

export interface LabState {
  readonly sounds: readonly LabSound[];
  readonly jobs: readonly LabJob[];
  /** An agent will see a comment at once (`pix3 sound list --wait`). */
  readonly agentWaiting?: boolean;
  readonly model: {
    readonly title: string;
    readonly installed: boolean;
    readonly licenseAccepted: boolean;
    readonly license: { readonly name: string; readonly url: string; readonly notice: string };
    readonly downloadBytes: number;
  };
  /** The list cannot be read: what is wrong in it. */
  readonly problem?: string;
}

/** `GET state`: `tag` goes back as `?tag=`, and the same state then answers 204. */
export interface LabStateAnswer {
  readonly tag: string;
  readonly state: LabState;
}
