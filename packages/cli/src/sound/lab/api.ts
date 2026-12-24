import type { ProjectSound, SoundState } from '../project-sounds.ts';

/** What the lab's page and its server say to each other (`server.ts` ↔ `client.ts`). Types only. */

/** A generation asked for: one per sound at a time. */
export interface LabJob {
  readonly id: string;
  readonly running: boolean;
  /** Takes still to come. */
  readonly left: number;
  /** The last line about it: what is being downloaded, how long a take took. */
  readonly note: string;
}

export interface LabSound extends ProjectSound {
  readonly state: SoundState;
  /** The finished file, from the project's root. */
  readonly target: string;
  /** Changes with the finished file's bytes; null when there is none. */
  readonly version: string | null;
  /** Take names, in order. */
  readonly takes: readonly string[];
  /** Why its last generation failed. */
  readonly error?: string;
}

export interface LabState {
  readonly sounds: readonly LabSound[];
  readonly jobs: readonly LabJob[];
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
