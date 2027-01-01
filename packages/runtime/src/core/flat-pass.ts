import { NoToneMapping, type Scene, type ToneMapping } from 'three';

/**
 * Runs `draw` — a pass of the 2D layer, or a compile for one — with the scene's fog and the
 * renderer's tone mapping off: they are the look of the 3D world, and the HUD is drawn from the same
 * `Scene`. Chosen by the pass, never by the camera: an orthographic `Camera3D` keeps both.
 */
export function flatPass<T>(
  renderer: { toneMapping?: ToneMapping }, // none on the renderers of the headless runs
  scene: Scene,
  draw: () => T
): T {
  const { fog } = scene;
  const { toneMapping = NoToneMapping } = renderer;
  const toned = toneMapping !== NoToneMapping;
  if (!fog && !toned) return draw();
  try {
    scene.fog = null;
    if (toned) renderer.toneMapping = NoToneMapping;
    return draw();
  } finally {
    scene.fog = fog;
    if (toned) renderer.toneMapping = toneMapping;
  }
}
