const PATHS = {
  titanium: "M4 9.5 12 4l8 5.5v6L12 20l-8-4.5v-6ZM4 9.5l8 4.5 8-4.5M12 14v6",
  energy: "M13.5 2.5 5 13.5h6l-1 8 9-12h-6.3l.8-7Z",
  moves: "M5 12h13M12.5 6.5 18 12l-5.5 5.5",
  attack: "M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z",
  mine: "M4.5 20 14 10.5M7 5.5C12 3.5 18.5 7 20 13.5M12.5 9l3-3M17 10.5l-2.5-2.5",
  hold: "M12 3.5 19 6v5.5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-2.5Z",
  add: "M12 5v14M5 12h14",
  menu: "M4 7h16M4 12h16M4 17h16",
  close: "M6 6l12 12M18 6 6 18",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5",
  squad: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.5 19c.5-3.5 2.5-5.5 5.5-5.5s5 2 5.5 5.5M15.5 5.5a3 3 0 0 1 0 5.5M17 14c2 .7 3.2 2.4 3.5 5",
  stop: "M7 7h10v10H7z",
  shell: "M4 5.5c5 .5 8.5 3.5 9.5 9M10 11.5l3.5 3.5 2.5-4M5 20h3M11 20h3M17 20h2",
  build: "M4 20 13 11M11 6l7 7M14.5 3l6.5 6.5-3 3L11.5 6Z",
  rally: "M6 21V3.5h13L16 8l3 4.5H6",
  box: "M4 8V5h3M10 5h4M17 5h3v3M20 11v2M20 16v3h-3M14 19h-4M7 19H4v-3M4 13v-2",
  sound: "M4 9v6h4l5 4V5L8 9H4ZM16.5 8.5a5 5 0 0 1 0 7",
  muted: "M4 9v6h4l5 4V5L8 9H4ZM16.5 9.5l5 5M21.5 9.5l-5 5",
  fullscreen: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  windowed: "M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5",
  diamond: "M12 2.5 21.5 12 12 21.5 2.5 12Z",
  hex: "M12 2.5 20.5 7.25v9.5L12 21.5 3.5 16.75v-9.5Z",
} as const;

export type IconName = keyof typeof PATHS;

export const icon = (name: IconName) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;

/** Draws the icons a page asks for with `data-icon="name"`. */
export const drawIcons = () => {
  for (const element of document.querySelectorAll<HTMLElement>("[data-icon]")) {
    element.insertAdjacentHTML("afterbegin", icon(element.dataset.icon as IconName));
  }
};
