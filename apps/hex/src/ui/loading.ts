import { requireElement } from "./shared";

/** The screen over a match that is being made ready. */
export const createLoadingScreen = () => {
  const screen = requireElement("#loading");
  const map = requireElement("#loading-map");
  const step = requireElement("#loading-step");
  const share = requireElement("#loading-share");
  const line = requireElement("#loading-line");

  const show = (text: string, done: number) => {
    step.textContent = text;
    share.textContent = `${Math.round(done * 100)}%`;
    line.style.scale = `${done} 1`;
  };
  return {
    /** `title` is empty until the map is known. */
    open(mode: string, title: string) {
      requireElement("#loading-mode").textContent = mode;
      map.textContent = title;
    },
    show,
    /** Fades to the match behind it. */
    async close() {
      show("Ready", 1);
      await screen.animate({ opacity: [1, 0] }, { duration: 320, easing: "ease-out" }).finished;
    },
  };
};
