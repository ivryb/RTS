interface Tween {
  elapsed: number;
  readonly duration: number;
  readonly step: (progress: number) => void;
  readonly done: () => void;
}

export type Easing = (progress: number) => number;
export const easeInOut: Easing = (t) => t * t * (3 - 2 * t);
export const easeOut: Easing = (t) => 1 - (1 - t) ** 3;
export const linear: Easing = (t) => t;

/** Runs tweens on the render loop's clock. Each one's promise resolves after its last step. */
export class Timeline {
  /** Playback rate; 2 plays everything twice as fast. */
  speed = 1;
  private readonly tweens = new Set<Tween>();

  play(duration: number, step: (progress: number) => void, easing: Easing = easeInOut): Promise<void> {
    return new Promise((resolve) => {
      step(easing(0));
      this.tweens.add({ elapsed: 0, duration, step: (progress) => step(easing(progress)), done: resolve });
    });
  }

  wait(duration: number) {
    return this.play(duration, () => {});
  }

  /** Runs every tween to its end now. */
  finish() {
    this.update(Infinity);
  }

  update(seconds: number) {
    for (const tween of [...this.tweens]) {
      tween.elapsed += seconds * this.speed;
      const progress = Math.min(1, tween.elapsed / tween.duration);
      tween.step(progress);
      if (progress < 1) continue;
      this.tweens.delete(tween);
      tween.done();
    }
  }
}
