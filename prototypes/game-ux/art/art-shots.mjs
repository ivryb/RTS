import { chromium } from "@playwright/test"; import { mkdirSync } from "node:fs"; import { chromiumArgs } from "../../../tools/chromium.ts";
const out = "art/workbench/art"; mkdirSync(out, { recursive: true });
const scale = Number(process.env.SCALE ?? 1), b = await chromium.launch({ args: chromiumArgs });
await Promise.all(process.argv.slice(2).map(async (arg) => { const [name, w, h, q] = arg.split(","); const p = await b.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: scale });
  p.on("pageerror", (e) => console.log(name, e.message)); p.on("console", (m) => m.type() === "error" && console.log(name, m.text()));
  await p.goto(`http://localhost:5200/prototypes/game-ux/art/index.html?${q}`); await p.waitForFunction(() => window.__loadingArt, undefined, { timeout: 170000 });
  await p.screenshot({ path: `${out}/${name}.png`, timeout: 120000 }); console.log("shot", name); }));
await b.close();
