// Clean Hex boards (no interface) plus where every label belongs, for the sketches.
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromiumArgs } from "../../../tools/chromium.ts";
import { chooseAction } from "../../../apps/hex/src/dune77/ai.ts";
import { forecastAttack } from "../../../apps/hex/src/dune77/combat.ts";
import { pieceRules } from "../../../apps/hex/src/dune77/pieces.ts";
import { attackOptions, energyOf, hexSkirmish, incomeOf, isReady, isUnit, maxHpOf } from "../../../apps/hex/src/dune77/rules.ts";
import { hexDistance } from "../../../apps/hex/src/hex-core/index.ts";
const out = "art/workbench/backdrops"; mkdirSync(out, { recursive: true });
const sizes = { desktop: { width: 1280, height: 800, s: 2 }, phone: { width: 390, height: 844, s: 3 } };
// Pick a fight: a Ghostrunner squad about to hit, no Scout Drones beside it.
let best = { score: 0 };
for (let seed = 1; seed <= 24; seed++) {
  let s = hexSkirmish.create({ seed });
  while (s.winner === undefined && s.turn < 34) {
    if (s.active === 0 && s.turn > 9) for (const a of s.pieces.filter((p) => p.owner === 0 && isUnit(p) && p.count > 2 && p.kind !== "scout-drone"))
      for (const t of attackOptions(s, a).filter((p) => isUnit(p) && p.count > 1 && p.kind !== "scout-drone")) {
        const f = forecastAttack(s.map, a, t); if (!f.losses || !f.targetHp) continue;
        const near = s.pieces.filter((p) => hexDistance(p, a) <= 4);
        const score = new Set(near.map((p) => p.owner + p.kind)).size * 5 + near.length * 2 - near.filter((p) => p.kind === "scout-drone").length * 6 + (a.kind === "hornet" ? 6 : 3);
        if (score > best.score) best = { score, seed, s, a, t, f };
      }
    s = hexSkirmish.apply(s, chooseAction(s)).state;
  }
}
console.log("fight", best.seed, best.s.turn, best.a.kind, best.t.kind, best.score);
let end = best.s, blow; while (end.winner === undefined) { blow = { s: end, a: chooseAction(end) }; end = hexSkirmish.apply(end, blow.a).state; }
console.log("end", end.winner, end.turn);
const browser = await chromium.launch({ args: chromiumArgs });
const only = undefined, wanted = process.argv[2];
for (const [size, { width, height, s }] of Object.entries(sizes)) {
  if (wanted && size !== wanted) continue;
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: s });
  page.setDefaultTimeout(180000);
  await page.goto(`http://localhost:5199/hex/?seed=${best.seed}&mode=ai&verify`);
  await page.waitForFunction(() => window.__hex && document.querySelector("#loading").hidden);
  await page.addStyleTag({ content: "body > :not(#board) { visibility: hidden !important }" });
  await page.evaluate(() => { window.__hex.match.view.timeline.speed = 20; });
  const shoot = async (name, state, camera, select) => {
    if (only && !name.includes(only)) return;
    const labels = await page.evaluate(async ([cam, sel]) => {
      const m = window.__hex.match;
      if (sel) m.select(m.session.getSnapshot().state.pieces.find((p) => p.id === sel)); else m.select(undefined);
      if (cam === "board") m.view.camera.frameBoard(); else m.view.focus(cam.hex, cam.d);
      m.view.camera.snap();
      const st = m.session.getSnapshot().state;
      for (const p of st.pieces) { const o = m.view.pieces.get(p.id)?.group; if (p.mining && o) o.visible = false; }
      if (m.view.beams) m.view.beams.visible = false;
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      const P = m.view.groundPoint({ q: 0, r: 0 }).clone();
      return m.session.getSnapshot().state.pieces.map((p) => { const q = m.view.labelPoint(p.id, P); return q ? { id: p.id, kind: p.kind, owner: p.owner, count: p.count, hp: p.hp, ...m.view.project(q) } : null; }).filter(Boolean);
    }, [camera, select]);
    await page.screenshot({ path: `${out}/hex-${name}-${size}.png`, timeout: 180000 });
    writeFileSync(`${out}/hex-${name}-${size}.json`, JSON.stringify({ width, height, turn: state.turn, titanium: state.titanium, income: [incomeOf(state, 0), incomeOf(state, 1)], energy: [energyOf(state, 0), energyOf(state, 1)], ready: state.pieces.filter((p) => isReady(state, p)).length, labels: labels.map((l) => ({ ...l, name: pieceRules(l.kind).name, max: maxHpOf(state.pieces.find((p) => p.id === l.id)) })) }));
    console.log("shot", name, size);
  };
  const play = async (target) => {
    let st = await page.evaluate(() => window.__hex.match.session.getSnapshot().state); const orders = [];
    while (JSON.stringify(st) !== JSON.stringify(target)) { const a = chooseAction(st); if (st.active === 0) orders.push(a); st = hexSkirmish.apply(st, a).state; }
    await page.evaluate(async (as) => { const m = window.__hex.match; for (const a of as) await m.session.dispatch(a); m.skip(); }, orders);
    await page.waitForFunction(() => window.__hex.match.isSettled);
  };
  const first = hexSkirmish.create({ seed: best.seed });
  const home = first.pieces.find((p) => p.owner === 0 && p.kind === "command-center");
  await shoot("opening", first, { hex: { q: home.q + (size === "phone" ? 0 : 2), r: home.r }, d: size === "phone" ? 46 : 40 });
  await play(best.s);
  const mid = { q: (best.a.q + best.t.q) / 2, r: (best.a.r + best.t.r) / 2 + (size === "phone" ? 1.6 : 0.6) };
  await shoot("fight", best.s, { hex: mid, d: size === "phone" ? 36 : 32 }, best.a.id);
  await shoot("fight-calm", best.s, { hex: mid, d: size === "phone" ? 36 : 32 });
  for (const [name, dx, dy, dz, lx, ly, fov] of size === "phone" ? [["low", 10, 11, 20, 1, -3.5, 46]] : [["low", -11, 8.5, 15, -7, 0.6, 32], ["low2", 13, 9, 15, -6, 0, 32], ["low3", 2, 9, 20, -5, 0.5, 32]]) {
    await page.evaluate(([hex, dx, dy, dz, lx, ly, fov]) => { const v = window.__hex.match.view, c = v.camera, g = v.groundPoint(hex); c.__place ??= c.place; c.place = () => { c.camera.fov = fov; c.camera.updateProjectionMatrix(); c.camera.position.set(g.x + dx, g.y + dy, g.z + dz); c.camera.lookAt(g.x + lx * 0.6, g.y + ly, g.z); c.camera.updateMatrixWorld(); }; }, [{ q: best.a.q, r: best.a.r }, dx, dy, dz, lx, ly, fov]);
    await shoot(name, best.s, { hex: mid, d: 30 });
  }
  await page.evaluate(() => { const c = window.__hex.match.view.camera; c.place = c.__place; c.camera.fov = 26; c.camera.updateProjectionMatrix(); });
  await shoot("close", best.s, { hex: { q: mid.q - (size === "phone" ? 0 : 1), r: mid.r }, d: 20 });
  await shoot("board", best.s, "board");
  writeFileSync(`${out}/hex-fight.json`, JSON.stringify({ seed: best.seed, attacker: best.a, target: best.t, forecast: best.f, map: best.s.map, pieces: best.s.pieces }));
  await play(blow.s);
  await shoot("blow", blow.s, { hex: blow.s.pieces.find((p) => p.id === blow.a.target) ?? end.map.bases[1], d: size === "phone" ? 40 : 34 });
  await play(end);
  const base = blow.s.pieces.find((p) => p.id === blow.a.target) ?? blow.s.pieces[0];
  await shoot("end", end, { hex: base, d: size === "phone" ? 44 : 38 });
  await page.close();
}
await browser.close();
