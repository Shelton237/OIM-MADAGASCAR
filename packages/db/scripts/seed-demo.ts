/**
 * Demonstration data set: creates (or, with --reset, removes) a fictional Mpox project whose dashboard reproduces
 * docs/design/mockups/dashboard.png. See docs/ops/demo-data.md.
 *
 *   DEMO_SEED=1 pnpm db:seed-demo              create or refresh the demonstration project, then compute its aggregates
 *   DEMO_SEED=1 pnpm db:seed-demo -- --reset   remove the demonstration project and everything the seed created
 *
 * Refuses to run unless DEMO_SEED=1. All data is synthetic.
 */
import pg from "pg";
import { rebuildProject } from "../../../apps/worker/analytics/src/compute";
import { closeDb, createDb } from "../src/client";
import { loadRootEnv } from "../src/env-file";
import { resetDemo, seedDemo } from "./demo/seed";

loadRootEnv();

if (process.env.DEMO_SEED !== "1") {
  console.error("Refusing to run: the demonstration data is fictional. Set DEMO_SEED=1 to confirm (see docs/ops/demo-data.md).");
  process.exit(1);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const reset = process.argv.includes("--reset") || process.env.DEMO_RESET === "1";
const log = (m: string) => console.log(`[demo] ${m}`);

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  if (reset) {
    const r = await resetDemo(client, log);
    console.log(
      r.found
        ? `Demonstration data removed (${r.removedProject ? "project deleted" : "project archived"}, ${r.units} units, ${r.sites} sites, ${r.forms} forms).`
        : "No demonstration project found; nothing to remove.",
    );
  } else {
    const s = await seedDemo(client, log);
    console.log(`Demonstration data written: ${s.records} synthetic records, ${s.lots} lots, ${s.indicators} indicators.`);
    if (process.argv.includes("--no-compute")) {
      console.log("Aggregates not computed (--no-compute): the worker rebuilds them within a minute.");
    } else {
      const db = createDb(url, { max: 2 });
      try {
        const run = await rebuildProject(db, s.projectId);
        console.log(`Aggregates computed: ${run.indicators} indicators, ${run.rowsWritten} rows.`);
      } finally {
        await closeDb(db);
      }
      const check = await client.query<{ code: string; value: string }>(
        `SELECT i.code, sum(a.value)::text AS value FROM indicator_aggregates a JOIN indicators i ON i.id = a.indicator_id
         WHERE a.project_id = $1 AND a.grain = 'month' AND a.unit_level = 'country' AND a.category = '' AND i.code = ANY($2::text[]) GROUP BY i.code ORDER BY i.code`,
        [s.projectId, ["observed", "interviews", "entries", "exits", "active_points", "open_alerts", "duplicates", "unresolved_locations"]],
      );
      for (const row of check.rows) console.log(`  ${row.code.padEnd(22)} ${row.value}`);
    }
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
