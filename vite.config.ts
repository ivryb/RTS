import { defineConfig } from "vite";
import { GAME_TITLE } from "./packages/game-ui/src/title.ts";

// The games catalog, each game, and each internal tool page; the build serves them at the same paths as the dev server.
const pages = [
  "index.html",
  "rts/index.html",
  "hex/index.html",
  "prototypes/terrain-playground/index.html",
  "prototypes/procedural-buildings/index.html",
  "tools/preview/index.html",
  "tools/ui-review/index.html",
];

export default defineConfig({
  plugins: [{ name: "game-title", transformIndexHtml: (html) => html.replaceAll("%GAME_TITLE%", GAME_TITLE) }],
  optimizeDeps: { exclude: ["recast-navigation"] },
  worker: { format: "es" },
  build: { rolldownOptions: { input: pages } },
  // Boat's preview links (`box url 5173`) reach the dev server from *.on.boat.dev.
  server: {
    host: true,
    allowedHosts: [".on.boat.dev"],
    // Multiplayer needs the Worker beside the dev server: `bunx wrangler dev`.
    proxy: { "/api": { target: process.env.MP_WORKER_URL ?? "http://127.0.0.1:8787", ws: true } },
  },
});
