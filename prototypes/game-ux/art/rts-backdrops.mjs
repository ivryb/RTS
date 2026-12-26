// Clean RTS battlefields from the live game, HUD hidden, for the sketches.
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromiumArgs } from "../../../tools/chromium.ts";
const out = "art/workbench/backdrops"; mkdirSync(out, { recursive: true });
const size = process.argv[2], [width, height, s] = size === "phone" ? [390, 844, 3] : [1280, 800, 2];
const browser = await chromium.launch({ args: chromiumArgs });
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
page.setDefaultTimeout(180000);
await page.goto("http://localhost:5173/rts/?seed=77&verify=1&ai=off&stockpile=9000" );
await page.waitForFunction(() => window.__dune77); await page.evaluate(() => window.__dune77.ready());
await page.waitForFunction(() => document.querySelector("#loading").hidden);
const hide = await page.addStyleTag({ content: "body > :not(#game) { opacity: 0 !important; } .piece { opacity: 1 }" });
const snap = () => page.evaluate(() => window.__dune77.inspect());
const at = (x, z, y = 0) => page.evaluate((a) => window.__dune77.project(...a), [x, z, y]);
const view = async (x, z, zoom) => { await page.evaluate((a) => window.__dune77.view(...a), [x, z, zoom]); await page.waitForTimeout(700); };
const shoot = async (name) => {
  const p = await snap(), marks = [];
  for (const e of [...p.units, ...p.buildings]) { const q = await at(e.x, e.z, 1); if (q.x > -60 && q.x < width + 60 && q.y > -60 && q.y < height + 60) marks.push({ id: e.id, kind: e.kind, owner: e.ownerId, health: e.health, x: q.x, y: q.y }); }
  await page.screenshot({ path: `${out}/rts-${name}-${size}.png`, timeout: 180000 });
  writeFileSync(`${out}/rts-${name}-${size}.json`, JSON.stringify({ width, height, tick: p.tick, marks, all: [...p.units, ...p.buildings].map(({ kind, ownerId, x, z }) => ({ kind, ownerId, x, z })) }));
  console.log("shot", name, size);
};
const click = async (id, ys) => { for (const y of ys) { const e = [...(await snap()).units, ...(await snap()).buildings].find((u) => u.id === id); const q = await at(e.x, e.z, y); await page.mouse.click(q.x, q.y); const sel = (await snap()).selected; if (sel.unitIds.includes(id) || sel.buildingIds.includes(id)) return; } throw new Error("no select " + id); };
const st = await snap(); const home = st.buildings.find((b) => b.id === "local-command-center"), foe = st.buildings.find((b) => b.id === "enemy-command-center");
await view(home.x, home.z, 1); await shoot("opening");
await click("local-command-center", [2.5, 4, 1.1, 6]);
for (const k of "xxvcvc") await page.keyboard.press(k);
console.log("queued", (await snap()).buildings.find((b) => b.id === home.id).productionQueue?.length);
const deadline = Date.now() + 230000;
while (Date.now() < deadline) { const n = (await snap()).units.filter((u) => u.ownerId === "local-player").length; if (n >= 10) break; await page.waitForTimeout(3000); }
await page.keyboard.press("Escape");
await view(home.x, home.z, 1); await shoot("army");
const q0 = await at(home.x, home.z);
await page.mouse.move(6, 60); await page.mouse.down(); await page.mouse.move(width - 6, height - 40, { steps: 6 }); await page.mouse.up();
console.log("selected", (await snap()).selected.unitIds.length);
await view(foe.x, foe.z, 1); const f = await at(foe.x, foe.z, 2.5);
await page.mouse.click(f.x, f.y, { button: "right" });
const end = Date.now() + 120000; let hits = 0;
while (Date.now() < end) { const p = await snap(); const e = p.units.filter((u) => u.ownerId === "enemy-player"), b = p.buildings.find((x) => x.id === foe.id);
  const near = p.units.filter((u) => u.ownerId === "local-player" && Math.hypot(u.x - foe.x, u.z - foe.z) < 26).length;
  if (p.outcome) break;
  if (near >= 4 && hits < 3) { hits++; const g = p.units.find((u) => u.ownerId === "local-player" && u.attacking) ?? foe; await view((g.x + foe.x) / 2, (g.z + foe.z) / 2, 1); await shoot(`fight${hits}`); await page.waitForTimeout(1500); }
  await page.waitForTimeout(400); }
await page.waitForTimeout(1500); await view(foe.x, foe.z, 1); await shoot("end"); console.log((await snap()).outcome);
await browser.close();
