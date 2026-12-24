const paths = {
  move: "M5 19 19 5M6 5h13v13M4 12v8h8",
  attack: "m5 3 16 16-2 2L3 5V3h2ZM15 14l-4 7M14 15l7-4M4 20l5-5",
  "attack-ground": "M12 2v5m0 10v5M2 12h5m10 0h5M7 7l10 10m0-10L7 17",
  stop: "M5 5h14v14H5Z",
  build: "m4 20 11-11M14 3l7 7-3 3-7-7 3-3ZM3 17l4 4",
  turret: "M5 21h14M7 21v-5h10v5M12 16v-5M6 7h11v4H6ZM17 8h6M9 7V4h5v3",
  "command-center": "M3 10l5-4h8l5 4v8l-5 3H8l-5-3V10ZM3 10h18M8 6V3h8v3M9 21v-7h6v7M1 13h2m18 0h2M12 3V1",
  cancel: "M6 6l12 12M18 6 6 18",
  "box-select": "M4 8V4h4M12 4h2M18 4h2v4M20 12v2M20 18v2h-4M12 20h-2M6 20H4v-4M4 12v-1",
  help: "M9 9a3 3 0 1 1 4.6 2.5c-1 .7-1.6 1.2-1.6 2.5M12 17.5v.1",
  settings: "M4 7h9m5 0h2M4 17h2m5 0h9M13 4.5v5M6 14.5v5",
  multiplayer: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2.5 19c.4-3.3 2.6-5 5.5-5s5.1 1.7 5.5 5M16 5.2a3 3 0 0 1 0 5.6M17.5 14.3c2.2.5 3.6 2.1 4 4.7",
  surrender: "M6 21V4c4-2 7 2 12 0v9c-5 2-8-2-12 0",
  pause: "M8 5v14M16 5v14",
  "sound-on": "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5ZM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11",
  "sound-off": "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5ZM16 9.5l5 5M21 9.5l-5 5",
  fullscreen: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  "fullscreen-exit": "M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5",
  rally: "M6 22V3m0 1h13l-3 4 3 4H6M2 22h8",
};

export function hudIcon(kind: keyof typeof paths) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.4");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[kind]);
  svg.append(path);
  return svg;
}

export function healthMeter(health: number, maximum: number) {
  const meter = document.createElement("progress");
  meter.className = "health-meter";
  meter.max = maximum;
  meter.value = health;
  meter.setAttribute("aria-label", "Health");
  return meter;
}
