import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { GAME_TITLE } from "@dune77/game-ui/title";

// With VERIFY_BASE_URL on `bunx wrangler dev` it checks the built site as players get it.
const evidenceDir = "art/workbench/verify/games";
const LOAD_MS = 120_000;

test.beforeAll(() => mkdirSync(evidenceDir, { recursive: true }));

const GAMES = [
  { name: GAME_TITLE, path: "/rts/" },
  { name: `${GAME_TITLE} Hex`, path: "/hex/" },
];

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  for (const { name, path } of GAMES) {
    test(`${name} opens from the catalog and leads back, ${viewport.width} wide`, async ({ browser }) => {
      const context = await browser.newContext({ viewport });
      const problems: string[] = [];
      // The context also hears the requests of Web Workers.
      context.on("response", (response) => {
        if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
        // The dev server answers a missing file with the catalog page.
        const type = response.headers()["content-type"] ?? "";
        if (type.includes("text/html") && response.request().resourceType() !== "document") problems.push(`page instead of ${response.url()}`);
      });
      context.on("requestfailed", (request) => problems.push(`${request.failure()?.errorText} ${request.url()}`));
      context.on("console", (message) => { if (message.type() === "error") problems.push(message.text()); });
      context.on("weberror", (error) => problems.push(error.error().message));

      const page = await context.newPage();
      await page.goto("./");
      const play = page.getByRole("link", { name: `Play ${name}`, exact: true });
      await play.scrollIntoViewIfNeeded();
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: `${evidenceDir}/catalog-${path.slice(1, 4)}-${viewport.width}.png` });
      await play.click();
      await expect(page).toHaveURL((url) => url.pathname === path);
      // Until the page is parsed, a loading screen that is not there yet counts as hidden.
      await page.waitForLoadState();
      await expect(page.locator("#loading")).toBeHidden({ timeout: LOAD_MS });
      await page.screenshot({ path: `${evidenceDir}/${path.slice(1, 4)}-${viewport.width}.png`, timeout: LOAD_MS });

      // Both open on their menu, which has the link in plain sight.
      const home = page.getByRole("link", { name: "All games" });
      await expect(home).toBeInViewport({ ratio: 1 });
      expect((await home.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: `${evidenceDir}/${path.slice(1, 4)}-home-${viewport.width}.png`, timeout: LOAD_MS });
      // The minifier once wrote a rule no browser reads, and only the built site lost its font.
      await expect(home).toHaveCSS("font-family", /^Saira/);
      expect(problems).toEqual([]);
      await home.click();
      await expect(page).toHaveURL((url) => url.pathname === "/");
      await expect(play).toBeVisible();
      await context.close();
    });
  }
}
