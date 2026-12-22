/**
 * Runs `server.fixture.ts` in workerd for `server.test.ts`. It is a Node process of its own because
 * requests to Wrangler's harness hang under Bun.
 */
import { createTestHarness } from "wrangler";

/** `hibernate` drops an idle room from memory, and `restart` reloads the whole server as a deploy does. */
export type HarnessRequest = { do: "hibernate"; code: string } | { do: "restart" };

/** The first reply says that the server is up, and each later one that a request is done. */
export type HarnessReply = { ok: true; origin: string } | { ok: false; error: string };

const [className = "", bannedToken = ""] = process.argv.slice(2);
const harness = createTestHarness({
  root: import.meta.dirname,
  workers: [{
    config: {
      name: className.toLowerCase(),
      main: "server.fixture.ts",
      compatibility_date: "2026-08-04",
      vars: { BANNED_TOKEN: bannedToken },
      durable_objects: { bindings: [{ name: "ROOMS", class_name: className }] },
      migrations: [{ tag: "v1", new_sqlite_classes: [className] }],
    },
  }],
});

const reply = (message: HarnessReply) => process.send?.(message);

const run = async (work: () => Promise<void>) => {
  try {
    await work();
    reply({ ok: true, origin: (await harness.listen()).url.href });
  } catch (error) {
    reply({ ok: false, error: String(error) });
  }
};

process.on("message", (request: HarnessRequest) => run(() => request.do === "restart"
  ? harness.update((options) => options)
  : harness.getWorker().evictDurableObject("ROOMS", { name: request.code, webSockets: "hibernate" })));

// The test closes the channel when it is done, and so does a test run that dies.
process.on("disconnect", async () => {
  await harness.close();
  process.exit();
});

await run(async () => {});
