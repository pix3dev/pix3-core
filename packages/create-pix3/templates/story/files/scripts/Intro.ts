import { Script } from '@pix3/runtime';

/**
 * engine-check: no built-in decides when a story scene starts, nor what a wish is.
 *
 * A tap (a browser lets a page sound only after one) plays the clip of the `core:AnimationPlayer` on
 * this node as a cutscene — Escape, Space or another tap skips it — and then the two talk:
 * `dialogues/fire.json`.
 */
export class Intro extends Script {
  private playing = false;
  private wished = false;

  onUpdate(): void {
    if (this.playing) return;
    if (this.input?.pointerEvents.some(event => event.type === 'up')) void this.play();
  }

  private async play(): Promise<void> {
    if (!this.node || !this.scene) return;
    const { cutscene, dialogue } = this.scene;
    this.playing = true;
    this.wished = false;
    this.showSign(false);
    const intro = cutscene.playCinematic(this.node.nodeId, { clip: 'intro', skippableAfter: 0.5 });
    // 'stopped': the scene is over, or something else has taken its place.
    if ((await intro.done) === 'stopped') return this.rest();
    await dialogue.start('res://dialogues/fire.json', {
      conditions: { mayWish: () => !this.wished },
      onEvent: event => {
        if (event === 'wish') this.wish();
      },
    }).done;
    // The story is told: here the game would begin.
    this.rest();
  }

  private wish(): void {
    this.wished = true;
    // The star's core:PunchScale waits for this signal.
    this.findNode('star')?.emit('risen');
  }

  private rest(): void {
    this.showSign(true);
    this.playing = false;
  }

  private showSign(shown: boolean): void {
    const sign = this.findNode('play-sign');
    if (sign) sign.visible = shown;
  }
}
