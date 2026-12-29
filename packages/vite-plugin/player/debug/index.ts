import { installEditorRpc, pageRole } from '../dev/editor-rpc';
import type { Pix3DebugContext } from './context';
import { Cutscenes, startFromUrl } from './cutscenes';
import { DebugOverlay } from './overlay';
import { RecordMode } from './record/record-mode';
import { DebugSession } from './session';

/** `__PIX3_PLAYER__.debug`: the debug session's numbers, live scene and controls, for an agent. */
export type Pix3PlayerDebug = Pick<
  DebugSession,
  | 'snapshot'
  | 'tree'
  | 'node'
  | 'highlight'
  | 'pause'
  | 'resume'
  | 'step'
  | 'physicsWireframe'
  | 'directionAxes'
> & {
  /** Record mode: takes of the game as MP4, once the developer switched it on. */
  readonly record: Pick<RecordMode, 'status' | 'start' | 'stop' | 'list' | 'export'>;
  /** Clips of the live scene, played from any line. */
  readonly cutscene: Pick<Cutscenes, 'list' | 'play' | 'stop' | 'status'>;
};

/**
 * Debug mode (`/?debug` on the dev server; `virtual:pix3/dev` imports this only then, and a
 * build never). Mounts the overlay over the running game and exposes {@link Pix3PlayerDebug} as
 * `__PIX3_PLAYER__.debug` for an agent. `editorUrl` (null with `editor: false`) adds
 * the header's Editor button.
 *
 * A page the editor opened (`?role=designer|agent`, plan play-in-page D8) also links to the
 * editor (`dev/editor-rpc.ts`); `?mute` (the agent's page) silences the game;
 * `?cutscene=<node>/<clip>&from=<seconds|line>` begins with that clip. Returns the teardown.
 */
export function mountDebugOverlay(
  context: Pix3DebugContext,
  options: { readonly editorUrl?: string | null } = {}
): () => void {
  const session = new DebugSession(context);
  session.start();
  const params = new URLSearchParams(location.search);
  const muted = params.has('mute');
  if (muted) context.audio.mute();
  const role = pageRole(location.search);
  const rpc = role ? installEditorRpc({ state: context.state, debug: session }, role) : null;
  const { width, height } = context.viewportBaseSize;
  const record = new RecordMode(context, {
    api: options.editorUrl ? `${options.editorUrl}api/` : null,
    orientation: width > height ? 'landscape' : 'portrait',
    muted,
  });
  const cutscenes = new Cutscenes(context.runner);
  const overlay = new DebugOverlay(session, record, cutscenes, options.editorUrl ?? null, rpc);
  overlay.mount();
  const cancelStart = startFromUrl(cutscenes, context.runner, location.search, go => {
    // A person wants to hear it, and the browser may hold sounds back until they touch the page.
    if (role === 'agent' || muted || context.audio.isRunning) go();
    else overlay.waitForTap(go);
  });
  context.state.debug = {
    snapshot: () => session.snapshot(),
    tree: () => session.tree(),
    node: id => session.node(id),
    highlight: id => session.highlight(id),
    pause: () => session.pause(),
    resume: () => session.resume(),
    step: () => session.step(),
    physicsWireframe: on => session.physicsWireframe(on),
    directionAxes: on => session.directionAxes(on),
    record: {
      status: params => record.status(params),
      start: params => record.start(params),
      stop: params => record.stop(params),
      list: () => record.list(),
      export: params => record.export(params),
    },
    cutscene: {
      list: () => cutscenes.list(),
      play: (id, params) => cutscenes.play(id, params),
      stop: () => cutscenes.stop(),
      status: () => cutscenes.status(),
    },
  };
  return () => {
    cancelStart();
    cutscenes.dispose();
    rpc?.dispose();
    record.dispose();
    overlay.dispose();
    session.dispose();
    delete context.state.debug;
  };
}
