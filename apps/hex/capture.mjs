// Plays matches through the real page and captures them. Needs a dev server, so run it on Boat:
//   box 'bun run dev >/tmp/vite-hex.log 2>&1 & sleep 5; bun run preview:capture:hex'
//   box pull art/workbench/renders/hex-track3/
// Usage: capture.mjs [main|states]
//   main    the four images of the opening, a fight, the whole board and training (default)
//   states  the rest of the interface: training, building, a shot in flight, hotseat, victory, phone
// Fails on any console or page error, and if the interface does not do what a click should.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { chromiumArgs } from "../../tools/chromium.ts";
import { chooseAction } from "./src/dune77/ai.ts";
import { forecastAttack } from "./src/dune77/combat.ts";
import { UNIT_KINDS } from "./src/dune77/pieces.ts";
import {
  attackOptions, buildingBlocker, buildingSites, hexSkirmish, isUnit, moveOptions, trainingBlocker, trainingSites,
} from "./src/dune77/rules.ts";
import { hexDistance, sameHex } from "./src/hex-core/index.ts";

const baseURL = process.env.VERIFY_BASE_URL ?? "http://localhost:5173";
const root = "art/workbench/renders/hex-track3";
const errors = [];
const check = (condition, message) => {
  if (!condition) throw new Error(message);
};

/** Opens a match and returns what a script needs to play and capture it. */
const openMatch = async (browser, { seed = 77, mode = "ai", viewport = { width: 1280, height: 800 }, opensAtHome = false } = {}) => {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(`${message.type()}: ${message.text()}`);
  });
  await page.addInitScript(() => localStorage.setItem("hex.tips-seen", "1"));
  await page.goto(`${baseURL}/hex/?seed=${seed}&mode=${mode}&verify`);
  await page.waitForFunction(() => window.__hex?.match && document.documentElement.dataset.screen === "match", undefined, { timeout: 60_000 });

  const setSpeed = (speed) => page.evaluate((value) => { window.__hex.match.view.timeline.speed = value; }, speed);
  const readState = () => page.evaluate(() => window.__hex.match.session.getSnapshot().state);
  const nextFrames = () => page.evaluate(() =>
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  /** Waits until every update has played and a frame has shown the result. */
  const settle = async () => {
    await page.waitForFunction(() => window.__hex.match.isSettled, undefined, { timeout: 60_000 });
    await nextFrames();
  };
  /** Places the camera at once: easing takes seconds on Boat's software renderer. */
  const view = (hex, distance) => page.evaluate(([target, zoom]) => {
    const { view } = window.__hex.match;
    if (target) view.focus(target, zoom);
    else view.camera.frameBoard();
    view.camera.snap();
  }, [hex, distance]);
  const screenPoint = (hex) => page.evaluate((target) => {
    const { view } = window.__hex.match;
    return view.project(view.groundPoint(target));
  }, { q: hex.q, r: hex.r });
  const hover = async (hex) => {
    const { x, y } = await screenPoint(hex);
    await page.mouse.move(x, y);
    await settle();
  };
  const press = async (hex) => {
    const { x, y } = await screenPoint(hex);
    await page.mouse.click(x, y);
  };
  const click = async (hex) => {
    await press(hex);
    await settle();
  };
  const shoot = async (name) => {
    await nextFrames();
    await page.screenshot({ path: `${root}/${name}.png`, timeout: 60_000 });
    console.log(`captured ${name}`);
  };
  /**
   * Plays on until `isDone`, the rules AI choosing for this side, and shows the result. The match
   * is worked out here first, which also proves that the page and the plain rules agree.
   */
  const playUntil = async (isDone) => {
    let state = await readState();
    const orders = [];
    while (!isDone(state)) {
      check(state.winner === undefined && state.turn < 80, "The match ended before the wanted state");
      const action = chooseAction(state);
      if (mode === "hotseat" || state.active === 0) orders.push(action);
      state = hexSkirmish.apply(state, action).state;
    }
    await page.evaluate(async (actions) => {
      const { match } = window.__hex;
      for (const action of actions) {
        const result = await match.session.dispatch(action);
        if (!result.ok) throw new Error(`Refused ${JSON.stringify(action)}: ${result.reason}`);
      }
      match.skip();
    }, orders);
    await settle();
    check(JSON.stringify(await readState()) === JSON.stringify(state), "The page and the rules disagree about the match");
    return state;
  };
  await setSpeed(6);
  if (!opensAtHome) await view();
  return { page, setSpeed, readState, settle, view, hover, press, click, shoot, playUntil };
};

const ownPiece = (state, owner, kind) => state.pieces.find((piece) => piece.owner === owner && piece.kind === kind);
/** A shot the player can take now at something other than the Command Center. */
const findAttack = (state) => state.pieces.filter((piece) => piece.owner === 0).flatMap((attacker) =>
  attackOptions(state, attacker).filter(({ kind }) => kind !== "command-center").map((target) => ({ attacker, target })))[0];
const inFight = (state) => state.turn >= 8 && state.active === 0 && findAttack(state) !== undefined;

/** The best moment for a picture in the matches the AI plays with itself on the first few maps. */
const findMoment = (rate, seeds = 20) => {
  let best = { score: 0 };
  for (let seed = 1; seed <= seeds; seed += 1) {
    let state = hexSkirmish.create({ seed });
    for (let step = 0; state.winner === undefined && state.turn < 40; step += 1) {
      const rated = state.active === 0 ? rate(state) : undefined;
      if (rated && rated.score > best.score) best = { ...rated, seed, state };
      state = hexSkirmish.apply(state, chooseAction(state)).state;
    }
  }
  check(best.score > 0, "No match had the wanted moment");
  return best;
};
const sameMoment = (moment) => (state) => JSON.stringify(state) === JSON.stringify(moment.state);

/** A melee strike that kills, in the thickest crowd of big squads. */
const rateSkirmish = (state) => {
  let best;
  for (const attacker of state.pieces.filter((piece) => piece.owner === 0 && isUnit(piece) && piece.count > 1)) {
    for (const target of attackOptions(state, attacker).filter((piece) => isUnit(piece) && piece.count > 1)) {
      const { losses, targetHp } = forecastAttack(state.map, attacker, target);
      if (losses === 0 || targetHp === 0) continue;
      const near = state.pieces.filter((piece) => isUnit(piece) && piece.count > 1 && hexDistance(piece, attacker) <= 4);
      const variety = new Set(near.map(({ owner, kind }) => `${owner} ${kind}`)).size;
      const score = variety * 6 + near.reduce((total, { count }) => total + count, 0) + (attacker.kind === "ghostrunner" ? 3 : 0);
      if (!best || score > best.score) best = { score, attacker, target };
    }
  }
  return best;
};

/** A Command Center that can train a unit into a squad beside it, with company around. */
const rateReinforcement = (state) => {
  let best;
  for (const center of state.pieces.filter(({ owner, kind }) => owner === 0 && kind === "command-center")) {
    for (const squad of state.pieces.filter((piece) => piece.owner === 0 && isUnit(piece) && piece.kind !== "scout-drone" && hexDistance(piece, center) === 1)) {
      if (trainingBlocker(state, center, squad.kind) || !trainingSites(state, center, squad.kind).some((hex) => sameHex(hex, squad))) continue;
      const near = state.pieces.filter((piece) => piece.owner === 0 && hexDistance(piece, center) <= 3);
      const score = squad.count * 3 + near.length * 2 + near.filter(({ mining }) => mining).length * 4;
      if (!best || score > best.score) best = { score, center, squad };
    }
  }
  return best;
};

const captureOpening = async (browser) => {
  const { page, readState, hover, click, shoot, settle } = await openMatch(browser, { opensAtHome: true });
  const state = await readState();
  const runners = ownPiece(state, 0, "ghostrunner");
  await click(runners);
  check(await page.locator("#strip .who b").textContent() === "Ghostrunner", "Clicking the Ghostrunners did not select them");
  check(await page.locator(".piece-label.is-selected .count").textContent() === String(runners.count), "The badge does not say how many there are");
  await page.mouse.move(640, 20);
  await shoot("v5-playable-squads/01-turn1-base-sunlit");

  const furthest = [...moveOptions(state, runners).values()].sort((a, b) => b.cost - a.cost || b.hex.q - a.hex.q)[0].hex;
  await hover(furthest);
  await click(furthest);
  check(sameHex((await readState()).pieces.find(({ id }) => id === runners.id), furthest), "The click did not move the squad");
  // The opponent's whole turn plays without being skipped, and hands the turn back.
  await page.keyboard.press("Space");
  await settle();
  const after = await readState();
  check(after.active === 0 && after.turn === 2, "The opponent's turn did not come back");
  await page.close();
};

const captureSkirmish = async (browser) => {
  const moment = findMoment(rateSkirmish);
  const { attacker, target, seed } = moment;
  const { page, readState, view, hover, click, shoot, playUntil } = await openMatch(browser, { seed });
  await playUntil(sameMoment(moment));
  await view({ q: (attacker.q + target.q) / 2 + 0.3, r: (attacker.r + target.r) / 2 + 1 }, 33);
  await click(attacker);
  await hover(target);
  check(await page.locator("#forecast").isVisible(), "Hovering an enemy in range did not show the combat preview");
  await shoot("v5-playable-squads/02-squads-combat-preview");
  await click(target);
  const { losses } = forecastAttack(moment.state.map, attacker, target);
  const left = (await readState()).pieces.find(({ id }) => id === target.id);
  check(left.count === target.count - losses, "The attack did not kill what the preview promised");
  check(await page.evaluate((id) => window.__hex.match.view.pieces.get(id).figures.length, target.id) === left.count,
    "The board does not show as many figures as the squad has units");
  await page.close();
};

const captureReinforcement = async (browser) => {
  const moment = findMoment(rateReinforcement);
  const { center, squad, seed } = moment;
  const { page, readState, view, hover, click, shoot, playUntil } = await openMatch(browser, { seed });
  await playUntil(sameMoment(moment));
  await view({ q: center.q + 0.4, r: center.r + 0.9 }, 27);
  await click(center);
  await page.keyboard.press(String(UNIT_KINDS.indexOf(squad.kind) + 1));
  await hover(squad);
  await shoot("v5-playable-squads/04-reinforce-and-build");
  await click(squad);
  check((await readState()).pieces.find(({ id }) => id === squad.id).count === squad.count + 1, "Training did not reinforce the squad");
  await page.close();
};

const captureOverview = async (browser) => {
  const { page, view, shoot, playUntil } = await openMatch(browser);
  const centers = (state, owner) => state.pieces.filter((piece) => piece.owner === owner && piece.kind === "command-center").length;
  await playUntil((state) => state.active === 0 && state.turn >= 20 && centers(state, 0) > 1 && centers(state, 1) > 1
    && state.pieces.filter((piece) => piece.count >= 3).length >= 6);
  await view();
  await page.mouse.move(640, 20);
  await shoot("v5-playable-squads/03-macro-overview-midgame");
  await page.close();
};

const captureOrders = async (browser) => {
  const { page, setSpeed, readState, settle, view, press, click, shoot, playUntil } = await openMatch(browser);
  let state = await readState();
  const base = ownPiece(state, 0, "command-center");
  await view({ q: base.q + 1, r: base.r + 1 }, 28);
  await click(base);
  await page.keyboard.press("2");
  await shoot("v5-states/training-pick-hex");
  await page.keyboard.press("Escape");
  state = await playUntil((next) => inFight(next) && findAttack(next).attacker.kind === "behemoth");
  const { attacker, target } = findAttack(state);
  await view({ q: (attacker.q + target.q) / 2 - 1, r: (attacker.r + target.r) / 2 + 1 }, 32);
  await click(attacker);
  check(await page.locator("#strip .who b").textContent() === "Behemoth", "Clicking the Behemoth did not select it");
  await setSpeed(0.25);
  await press(target);
  // The volley's bolts, flashes and trails are the only things this group ever holds.
  await page.waitForFunction(() => window.__hex.match.view.effects.group.children.length >= 10, undefined, { timeout: 30_000 });
  await shoot("v5-states/shot-in-flight");
  await setSpeed(6);
  await settle();
  await playUntil((next) => next.winner !== undefined);
  await view();
  await shoot("v5-states/match-over");
  await page.locator("#play-again").click();
  await page.waitForFunction(() => window.__hex.match?.session.getSnapshot().version === 0);
  check(await page.locator("#outcome").isHidden(), "Play again left the outcome on screen");
  await page.close();
};

const captureHotseat = async (browser) => {
  const { page, view, click, shoot, playUntil } = await openMatch(browser, { seed: 12, mode: "hotseat" });
  const findBuilder = (state) => state.pieces.find((piece) => piece.owner === 1 && piece.kind === "scout-drone"
    && !buildingBlocker(state, piece, "turret") && buildingSites(state, piece).length > 0);
  const scout = findBuilder(await playUntil((next) => next.turn >= 4 && next.active === 1 && findBuilder(next)));
  // It ignores presses at first, which may be meant for the turn before.
  await page.waitForTimeout(700);
  await page.click("#start-turn");
  await view(scout, 34);
  await click(scout);
  await shoot("v5-states/hotseat-scout");
  await page.locator("#strip button", { hasText: "Turret" }).click();
  await shoot("v5-states/hotseat-build-turret");
  await page.close();
};

const capturePhone = async (browser) => {
  const { page, readState, view, click, shoot } = await openMatch(browser, { viewport: { width: 390, height: 844 } });
  const base = ownPiece(await readState(), 0, "command-center");
  await view({ q: base.q, r: base.r + 1.5 }, 40);
  await click(base);
  check(await page.locator("#strip .who b").textContent() === "Command Center", "Tapping the Command Center did not select it");
  await shoot("v5-states/phone");
  await page.close();
};

const SCRIPTS = {
  main: [captureOpening, captureSkirmish, captureOverview, captureReinforcement],
  states: [captureOrders, captureHotseat, capturePhone],
};
const scripts = SCRIPTS[process.argv[2] ?? "main"];
for (const folder of ["v5-playable-squads", "v5-states"]) mkdirSync(`${root}/${folder}`, { recursive: true });
const browser = await chromium.launch({ args: chromiumArgs });
try {
  // One page at a time: an open page keeps drawing, and on Boat two of them starve each other.
  for (const script of scripts) await script(browser);
} finally {
  await browser.close();
  if (errors.length > 0) console.error(errors.join("\n"));
}
if (errors.length > 0) process.exit(1);
console.log("no console or page errors");
