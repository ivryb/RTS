/**
 * Runs `worker.ts` in workerd for `worker.test.ts`. It is a Node process of its own because requests
 * to Wrangler's harness hang under Bun.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestHarness } from "wrangler";

/** Stands in for the built website. */
const website = mkdtempSync(join(tmpdir(), "dune77-website-"));
writeFileSync(join(website, "index.html"), "the website");

const harness = createTestHarness({
  root: import.meta.dirname,
  workers: [{
    config: {
      name: "dune77-test",
      main: "worker.ts",
      compatibility_date: "2026-08-04",
      assets: { directory: website, binding: "ASSETS", run_worker_first: ["/api/*"] },
      durable_objects: {
        bindings: [
          { name: "DUNE77_ROOM", class_name: "Dune77Room" },
          { name: "HEX_ROOM", class_name: "HexRoom" },
        ],
      },
      migrations: [{ tag: "v1", new_sqlite_classes: ["Dune77Room", "HexRoom"] }],
    },
  }],
});

// The test closes the channel when it is done, and so does a test run that dies.
process.on("disconnect", async () => {
  await harness.close();
  rmSync(website, { recursive: true });
  process.exit();
});

process.send?.((await harness.listen()).url.href);
