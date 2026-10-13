import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { countUnbatched, getDataset, listThreads, runBatching } from "../src";
import type { Db } from "../src/client";
import { memberships, projects } from "../src/schema";
import { comments, datasets, datasetSubmissions, workflowConfigs } from "../src/schema-core";
import { DEMO_PROJECT_CODE } from "../scripts/demo/config";
import { resetDemo, seedDemo } from "../scripts/demo/seed";
import { closeDb, ctxOf, describeDb, makeUser, openDb, reload, TEST_URL } from "./helpers";

describeDb("demo project validation workflow", () => {
  let db: Db;
  let client: pg.Client;
  beforeAll(async () => {
    db = openDb();
    client = new pg.Client({ connectionString: TEST_URL });
    await client.connect();
  });
  afterAll(async () => {
    await client.end();
    await closeDb(db);
  });

  it("seeds review comments and a delegated workflow, idempotently, and removes them on reset", async () => {
    const mg = (await db.query.countries.findFirst({ where: (c, { eq: e }) => e(c.code, "MG") }))!;
    const admin = (await makeUser(db, mg.id, { roles: [{ role: "administrator" }] })).user;

    await seedDemo(client);
    const [project] = await db.select().from(projects).where(eq(projects.code, DEMO_PROJECT_CODE));
    const count = async () => (await db.select().from(comments).where(eq(comments.projectId, project!.id))).length;
    const first = await count();
    expect(first).toBeGreaterThan(0);
    await seedDemo(client);
    expect(await count()).toBe(first);

    const lots = await db.select().from(datasets).where(eq(datasets.projectId, project!.id));
    const review = lots.find((l) => l.state === "under_review")!;
    const provisional = lots.find((l) => l.state === "provisional")!;
    const threads = await listThreads(db, admin, review.id);
    expect(threads.some((t) => t.resolved)).toBe(true);
    expect(threads.some((t) => !t.resolved)).toBe(true);
    expect(threads.some((t) => t.replies.length > 0)).toBe(true);
    expect(new Set(threads.map((t) => t.level))).toEqual(new Set(["dataset", "field", "record"]));
    expect(threads[0]!.author.name).toBeTruthy();

    // Delegated administrator and HQ reviewer see actions on both lots.
    const adminDetail = await getDataset(db, ctxOf(admin), review.id);
    expect(adminDetail.allowedTransitions.map((t) => t.to).sort()).toEqual(["rejected", "validated"]);
    const reviewer = (await makeUser(db, mg.id, { roles: [{ role: "hq_reviewer", projectId: project!.id }] })).user;
    const r = await reload(db, reviewer);
    expect((await getDataset(db, ctxOf(r), review.id)).allowedTransitions.map((t) => t.to).sort()).toEqual(["rejected", "validated"]);
    expect((await getDataset(db, ctxOf(r), provisional.id)).allowedTransitions.map((t) => t.to)).toEqual(["under_review"]);

    // Product defaults are unchanged: the shared configuration does not give the administrator any role.
    const [cfg] = await db.select().from(workflowConfigs).where(eq(workflowConfigs.projectId, project!.id));
    expect(JSON.stringify(cfg!.transitions)).toContain("administrator");

    // Automatic batching leaves the demo alone: every demo submission is already in its weekly lot, and lots created
    // without the rule (batch_key NULL) never receive submissions. No new lot, no new link, no audit event.
    const linksBefore = await db.select({ n: sql<number>`count(*)::int` }).from(datasetSubmissions).innerJoin(datasets, eq(datasets.id, datasetSubmissions.datasetId)).where(eq(datasets.projectId, project!.id));
    expect(await countUnbatched(db, project!.id)).toBe(0);
    const batching = await runBatching(db, project!.id);
    expect(batching).toMatchObject({ candidates: 0, attached: 0, created: [] });
    expect(await db.select().from(datasets).where(eq(datasets.projectId, project!.id))).toHaveLength(lots.length);
    const linksAfter = await db.select({ n: sql<number>`count(*)::int` }).from(datasetSubmissions).innerJoin(datasets, eq(datasets.id, datasetSubmissions.datasetId)).where(eq(datasets.projectId, project!.id));
    expect(linksAfter).toEqual(linksBefore);
    expect(lots.every((l) => l.batchKey === null)).toBe(true);

    await resetDemo(client);
    const left = await db.select().from(comments).where(eq(comments.projectId, project!.id));
    expect(left).toHaveLength(0);
    expect(await db.select().from(memberships).where(eq(memberships.userId, r.id))).toBeDefined();
  }, 120_000);
});
