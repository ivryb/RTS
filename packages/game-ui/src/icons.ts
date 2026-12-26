const PATHS = {
  titanium: "M4 9.5 12 4l8 5.5v6L12 20l-8-4.5v-6ZM4 9.5l8 4.5 8-4.5M12 14v6",
  energy: "M13.5 2.5 5 13.5h6l-1 8 9-12h-6.3l.8-7Z",
  squad: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.5 19c.5-3.5 2.5-5.5 5.5-5.5s5 2 5.5 5.5M15.5 5.5a3 3 0 0 1 0 5.5M17 14c2 .7 3.2 2.4 3.5 5",
  moves: "M5 12h13M12.5 6.5 18 12l-5.5 5.5",
  attack: "M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z",
  mine: "M4.5 20 14 10.5M7 5.5C12 3.5 18.5 7 20 13.5M12.5 9l3-3M17 10.5l-2.5-2.5",
  hold: "M12 3.5 19 6v5.5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-2.5Z",
  add: "M12 5v14M5 12h14",
  menu: "M4 7h16M4 12h16M4 17h16",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5",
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
