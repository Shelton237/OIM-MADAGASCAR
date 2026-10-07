import { sql } from "drizzle-orm";
import { afterAll, beforeAll } from "vitest";
import type { Db, RequestContext } from "@mdp/db";
import { closeDb, ctxOf, describeDb, ensureCountry, makeProject, makeUser, openDb } from "../../../../packages/db/test/helpers";
import { registerProviders } from "../src/providers";
import { FakeBatchProvider, FakeIndicatorProvider } from "./fixtures";

export { describeDb };

process.env.SECRET_KEY = "test-secret-key-test-secret-key-0123456789";

export interface World {
  db: Db;
  countryId: string;
  projectId: string;
  admin: RequestContext;
  analyst: RequestContext;
  indicators: FakeIndicatorProvider;
  batches: FakeBatchProvider;
}

/** One country, one project, an administrator and an analyst, with fake providers registered. */
export function useWorld(countryCode: string): () => World {
  let world: World;
  beforeAll(async () => {
    const db = openDb();
    const countryId = await ensureCountry(db, countryCode);
    const project = await makeProject(db, countryId);
    const admin = await makeUser(db, countryId, { roles: [{ role: "administrator" }] });
    const analyst = await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] });
    const indicators = new FakeIndicatorProvider();
    const batches = new FakeBatchProvider();
    registerProviders({ indicators, batches });
    world = { db, countryId, projectId: project.id, admin: ctxOf(admin.user), analyst: ctxOf(analyst.user), indicators, batches };
  });
  afterAll(async () => {
    await closeDb(world.db);
  });
  return () => world;
}

export async function rawQuery<T = Record<string, unknown>>(db: Db, query: ReturnType<typeof sql>): Promise<T[]> {
  const res = await db.execute(query);
  return res.rows as T[];
}
