import { Script } from '@pix3/runtime';

/**
 * engine-check: no built-in decides when a story scene starts.
 *
 * Plays the clip of the `core:AnimationPlayer` on this node as a cutscene when the screen is
 * tapped (a browser lets a page sound only after a tap). Escape, Space or another tap skips it.
 */
export class Intro extends Script {
  private playing = false;

  onUpdate(): void {
    if (this.playing) return;
    if (this.input?.pointerEvents.some(event => event.type === 'up')) void this.play();
  }

  private async play(): Promise<void> {
    if (!this.node || !this.scene) return;
    this.playing = true;
    this.showSign(false);
    await this.scene.cutscene.playCinematic(this.node.nodeId, {
      clip: 'intro',
      skippableAfter: 0.5,
    }).done;
    // The story is told (or skipped): here the game would begin.
    this.showSign(true);
    this.playing = false;
  }

  private showSign(shown: boolean): void {
    const sign = this.findNode('play-sign');
    if (sign) sign.visible = shown;
  }
}
