// Renders the pictures behind the loading screen from the game's own models. Needs a dev server on
// port 5173 and Pillow, so run it on Boat:
//   box 'bun run dev >/tmp/vite.log 2>&1 & until curl -sf -o /dev/null http://localhost:5173; do sleep 1; done;
//        node tools/loading-art/capture.mjs'
//   box pull art/workbench/loading-art/
// Prints where each unit stands in the picture; rts/index.html pins its field notes to those places.
// QUERY="heading=90&sunHeight=8" tries another setup, and SHAPES=wide renders one picture.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { chromium } from "@playwright/test";
import { chromiumArgs } from "../chromium.ts";

const baseURL = process.env.VERIFY_BASE_URL ?? "http://localhost:5173";
const output = "art/workbench/loading-art";
const name = process.env.NAME ?? "loading";
const shapes = { wide: { width: 1920, height: 1080 }, tall: { width: 1080, height: 1920 } };
const wanted = (process.env.SHAPES || Object.keys(shapes).join()).split(",");
mkdirSync(output, { recursive: true });

const browser = await chromium.launch({ args: chromiumArgs });
try {
  for (const shape of wanted) {
    // Drawn at twice the size and scaled down, which smooths what antialiasing leaves.
    const page = await browser.newPage({ viewport: shapes[shape], deviceScaleFactor: Number(process.env.SCALE ?? 2) });
    page.on("pageerror", (error) => console.error(error.message));
    await page.goto(`${baseURL}/tools/loading-art/?${process.env.QUERY ?? ""}`);
    await page.waitForFunction(() => window.__loadingArt, undefined, { timeout: 180_000 });
    const png = `${output}/${name}-${shape}.png`;
    await page.screenshot({ path: png, timeout: 120_000 });
    execFileSync("python3", ["-c", `
import sys
from PIL import Image
picture = Image.open(sys.argv[1]).convert("RGB").resize((int(sys.argv[3]), int(sys.argv[4])), Image.LANCZOS)
picture.save(sys.argv[2], quality=86, method=6)
picture.resize((32, 18) if picture.width > picture.height else (18, 32), Image.LANCZOS).save(sys.argv[2].replace(".webp", "-blur.webp"), quality=40, method=6)
`, png, `${output}/${name}-${shape}.webp`, String(shapes[shape].width), String(shapes[shape].height)]);
    rmSync(png);
    console.log(name, shape, JSON.stringify(await page.evaluate(() => window.__loadingArt)));
    await page.close();
  }
} finally {
  await browser.close();
}
