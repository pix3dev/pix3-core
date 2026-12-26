import type { AudioService, RuntimeRenderer, SceneRunner } from '@pix3/runtime';

import type { Pix3PlayerState } from '../index';

/** What the player hands the debug overlay (`virtual:pix3/dev`'s `installDevTools`). */
export interface Pix3DebugContext {
  readonly runner: SceneRunner;
  readonly renderer: RuntimeRenderer;
  readonly audio: AudioService;
  readonly state: Pix3PlayerState;
  /** The project's design size; its shape is the orientation the game is recorded in. */
  readonly viewportBaseSize: { readonly width: number; readonly height: number };
}
