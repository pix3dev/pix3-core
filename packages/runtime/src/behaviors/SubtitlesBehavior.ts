import { Script } from '../core/ScriptComponent';
import type { Subtitle } from '../core/SubtitlesApi';
import type { PropertySchema } from '../fw/property-schema';
import { Label2D } from '../nodes/2D/UI/Label2D';

/**
 * The game's own look of subtitles: put it on a `Label2D` and the lines spoken in the scene
 * (`scene.subtitles`) are written there instead of in the standard box. The label is hidden while
 * nobody speaks.
 */
export class SubtitlesBehavior extends Script {
  private removeView: (() => void) | null = null;

  constructor(id: string, type: string) {
    super(id, type);
    this.config = { showSpeaker: true };
  }

  static getPropertySchema(): PropertySchema {
    return {
      nodeType: 'SubtitlesBehavior',
      properties: [
        {
          name: 'showSpeaker',
          type: 'boolean',
          ui: {
            label: 'Show Speaker',
            description: "Write the speaker's name before the line",
            group: 'Subtitles',
          },
          getValue: component => (component as SubtitlesBehavior).config.showSpeaker !== false,
          setValue: (component, value) => {
            (component as SubtitlesBehavior).config.showSpeaker = Boolean(value);
          },
        },
      ],
      groups: { Subtitles: { label: 'Subtitles', expanded: true } },
    };
  }

  onStart(): void {
    const label = this.node;
    if (!(label instanceof Label2D)) {
      console.warn(`[Subtitles] "${this.node?.name ?? this.id}" is not a Label2D.`);
      return;
    }
    this.removeView =
      this.scene?.subtitles.addView(subtitle => this.write(label, subtitle)) ?? null;
  }

  override onDetach(): void {
    this.removeView?.();
    this.removeView = null;
    super.onDetach();
  }

  private write(label: Label2D, subtitle: Subtitle | null): void {
    label.visible = subtitle !== null;
    if (!subtitle) return;
    const named = this.config.showSpeaker !== false && subtitle.speakerName !== '';
    label.setText(named ? `${subtitle.speakerName}: ${subtitle.text}` : subtitle.text);
  }
}
