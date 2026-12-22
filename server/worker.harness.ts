/**
 * Runs `worker.ts` in workerd for `worker.test.ts`. It is a Node process of its own because requests
 * to Wrangler's harness hang under Bun.
 */
import { createTestHarness } from "wrangler";

const harness = createTestHarness({
  root: import.meta.dirname,
  workers: [{
    config: {
      name: "dune77-test",
      main: "worker.ts",
      compatibility_date: "2026-08-04",
      durable_objects: { bindings: [{ name: "ROOM", class_name: "Room" }] },
      migrations: [{ tag: "v1", new_sqlite_classes: ["Room"] }],
    },
  }],
});

// The test closes the channel when it is done, and so does a test run that dies.
process.on("disconnect", async () => {
  await harness.close();
  process.exit();
});

process.send?.((await harness.listen()).url.href);
