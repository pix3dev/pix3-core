import type { VoiceState } from '../../voice/project-voices.ts';
import type { ProjectSound } from '../project-sounds.ts';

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

/** Of a spoken line: it is shown as a sound whose `use` is the words and `prompt` the manner. */
export interface LabVoice {
  readonly line: string;
  readonly locale: string;
  readonly speaker: string;
  readonly text: string;
  /** The recording's length by the locale table; null without one. */
  readonly seconds: number | null;
}

export interface LabSound extends ProjectSound {
  readonly state: VoiceState;
  readonly voice?: LabVoice;
  /** The finished file, from the project's root. */
  readonly target: string;
  /** Changes with the finished file's bytes; null when there is none. */
  readonly version: string | null;
  /** Take names, oldest first. */
  readonly takes: readonly string[];
  /** The prompt of each generated take; the words of a line's. */
  readonly prompts?: Readonly<Record<string, string>>;
  /** An agent that waited for comments was given this one. */
  readonly given?: boolean;
  /** Why its last generation failed. */
  readonly error?: string;
}

export interface LabState {
  readonly sounds: readonly LabSound[];
  readonly jobs: readonly LabJob[];
  /** The spoken lines, one per recorded language; the id begins with `voice/`. */
  readonly voices: readonly LabSound[];
  /** Why no take of a line can be made here (no command); null when one can. */
  readonly voicesNeed: string | null;
  /** An agent will see a comment at once (`pix3 sound list --wait`, `pix3 voice list --wait`). */
  readonly agentWaiting?: boolean;
  readonly voiceAgentWaiting?: boolean;
  readonly model: {
    readonly title: string;
    readonly installed: boolean;
    readonly licenseAccepted: boolean;
    readonly license: { readonly name: string; readonly url: string; readonly notice: string };
    readonly downloadBytes: number;
  };
  /** The list cannot be read: what is wrong in it. */
  readonly problem?: string;
  readonly voicesProblem?: string;
}

/** `GET state`: `tag` goes back as `?tag=`, and the same state then answers 204. */
export interface LabStateAnswer {
  readonly tag: string;
  readonly state: LabState;
}
