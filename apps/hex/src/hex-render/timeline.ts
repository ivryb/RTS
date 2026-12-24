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
  /** Between `finish` and `resume`. */
  isFinishing = false;
  private readonly tweens = new Set<Tween>();

  play(duration: number, step: (progress: number) => void, easing: Easing = easeInOut): Promise<void> {
    if (this.isFinishing) {
      step(easing(1));
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      step(easing(0));
      this.tweens.add({ elapsed: 0, duration, step: (progress) => step(easing(progress)), done: resolve });
    });
  }

  wait(duration: number) {
    return this.play(duration, () => {});
  }

  /**
   * Ends every tween now, and every later one as it starts, until `resume`. Playback is a chain in
   * which each step starts the next, so ending only the running ones would stop at the next step.
   */
  finish() {
    this.isFinishing = true;
    this.update(Infinity);
  }

  resume() {
    this.isFinishing = false;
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
