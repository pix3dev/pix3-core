import type { RuntimeRenderer } from '@pix3/runtime';

import type { Size } from './presets';

/**
 * The phone the game is recorded on: its canvas moved into a box of that screen's CSS size, with the
 * pixel ratio the video needs. A box larger than the window is scaled down to fit; the canvas is
 * still laid out and touched at the phone's size (`InputService` reads the scaled rect).
 */
export const mountStage = (
  renderer: RuntimeRenderer,
  screen: Size,
  pixelRatio: number
): (() => void) => {
  const canvas = renderer.domElement;
  const home = canvas.parentElement;
  if (!home) throw new Error('the game has no canvas on the page');
  const webgl = renderer.getWebGLRenderer();
  const ownRatio = webgl.getPixelRatio();

  const stage = document.createElement('div');
  stage.style.cssText = 'position:fixed;inset:0;background:#101012;overflow:hidden';
  const box = document.createElement('div');
  box.style.cssText = `position:absolute;transform-origin:0 0;width:${screen.width}px;height:${screen.height}px`;
  stage.append(box);
  home.append(stage);
  const fit = (): void => {
    const scale = Math.min(1, innerWidth / screen.width, innerHeight / screen.height);
    const left = Math.round((innerWidth - screen.width * scale) / 2);
    const top = Math.round((innerHeight - screen.height * scale) / 2);
    box.style.transform = `translate(${left}px, ${top}px) scale(${scale})`;
  };
  fit();
  addEventListener('resize', fit);
  // The ratio first: `attach` resizes, and that is what tells the runner the canvas was cleared.
  webgl.setPixelRatio(pixelRatio);
  renderer.attach(box);

  return () => {
    removeEventListener('resize', fit);
    webgl.setPixelRatio(ownRatio);
    renderer.attach(home);
    stage.remove();
  };
};
