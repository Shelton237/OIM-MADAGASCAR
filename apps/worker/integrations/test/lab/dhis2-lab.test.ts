import pg from "pg";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db, ExportJobRow, RequestContext, SessionUser } from "@mdp/db";
import type { ExportMappingInput, ReportPeriod } from "@mdp/shared";
import {
  createExportJob,
  createTarget,
  defaultExportDeps,
  dhis2ConfigSchema,
  dhis2Connector,
  getJob,
  processNextExportJob,
  putMappings,
  putUnitMappings,
  registerProviders,
  testTargetConnection,
  type ExportDeps,
} from "../../src";
import { resetDemo, seedDemo, type SeedSummary } from "../../../../../packages/db/scripts/demo/seed";
import { migrateUp } from "../../../../../packages/db/src/migrate";
import { rebuildProject } from "../../../analytics/src/compute";
import { createAnalyticsProviders } from "../../../analytics/src/providers";
import { closeDb, ensureCountry, makeUser, openDb, TEST_URL } from "../../../../../packages/db/test/helpers";
import { rawQuery } from "../db-helpers";
import { Evidence } from "./evidence";
import { LAB_CODES, LabClient, labEnv, valueKey, type LabValue } from "./lab-client";

/**
 * Proof level "lab": the platform's DHIS2 connector against a REAL DHIS2 laboratory instance (deploy/lab/dhis2, official
 * image, synthetic metadata, fictitious identifiers), fed by the demonstration data set through the real analytics
 * providers. Distinct from the "mock" level (fake-dhis2.ts, export.test.ts: in-memory stand-in) and from the "national"
 * level (ministry instance: never reached by any automated test). Opt-in: runs only when DHIS2_LAB_URL is set
 * (workflow .github/workflows/lab-dhis2.yml, or locally, docs/runbooks/dhis2.md §6).
 */

const LAB_URL = process.env.DHIS2_LAB_URL;
if (!LAB_URL) {
  console.warn('[integrations lab] DHIS2_LAB_URL is not set: the DHIS2 laboratory tests (level "lab") are skipped. See deploy/lab/dhis2/README.md.');
}
const describeLab = describe.skipIf(!LAB_URL || !TEST_URL);

process.env.SECRET_KEY = process.env.SECRET_KEY ?? "test-secret-key-test-secret-key-0123456789";

const MARCH: ReportPeriod = { start: "2026-03-01", end: "2026-03-31", label: "2026-03", type: "monthly" };
const MARCH_ID = "202603";
const STEP_TIMEOUT = 180_000;
/** Syntactically valid uid that the laboratory metadata does not contain (checked before use). */
const UNKNOWN_ELEMENT = "LabNoSuchDE";

interface ImportCounts {
  imported: number;
  updated: number;
  ignored: number;
  deleted: number;
}
interface JobSummary {
  httpStatus?: number;
  status?: string;
  counts?: ImportCounts;
  conflicts?: unknown[];
  sent?: number;
  skippedUnchanged?: number;
  excluded?: Record<string, number>;
  retracted?: { requested: number; result: { counts?: ImportCounts; status?: string } | null };
  dryRun?: boolean;
  points?: number;
}
interface Payload {
  dataValues: LabValue[];
}

async function freshSchema(url: string): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await admin.end();
  }
  await migrateUp(url);
}

const asMap = (values: LabValue[]) => new Map(values.map((v) => [valueKey(v), v]));

describeLab("[lab] DHIS2 laboratory: demonstration data through the real connector", () => {
  const evidence = new Evidence("lab");
  const envBackup = { insecure: process.env.ALLOW_INSECURE_OUTBOUND, hosts: process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS };
  let lab: LabClient;
  let db: Db;
  let client: pg.Client;
  let seed: SeedSummary;
  let admin: SessionUser;
  let analyst: SessionUser;
  let cid: string;
  let root: string;
  let dataSet: string;
  let lockedDataSet: string;
  let lockedElements: Map<string, string>;
  let defaultCoc: string;
  let elements: Map<string, string>;
  let districtUnits: Map<string, string>;
  let targetId: string;
  let dryPayload: Payload;
  const ctx = (u: SessionUser): RequestContext => ({ actor: u, ip: "203.0.113.7", requestId: "req-dhis2-lab" });
  // The real guarded fetch of the platform (DNS check, no redirect), as in production.
  const deps: ExportDeps = { fetch: defaultExportDeps.fetch, now: () => new Date() };

  const config = (extra: Record<string, unknown> = {}) => ({
    baseUrl: lab.env.url,
    authType: "basic",
    username: lab.env.service.username,
    periodType: "monthly",
    dataSet,
    timeoutSeconds: 120,
    // Remote deletion is off by default (audit AUD-01) and needs a recorded decision: here, the synthetic laboratory.
    retractRemoved: true,
    retractDecisionRef: "LAB-ONLY synthetic laboratory, never a national instance",
    ...extra,
  });
  const mappings = (entriesScale = 1, extra: ExportMappingInput[] = []): ExportMappingInput[] => [
    { indicatorCode: "entries", targetElement: elements.get("entries")!, targetOptions: {}, transform: { scale: entriesScale, integer: true }, enabled: true },
    { indicatorCode: "exits", targetElement: elements.get("exits")!, targetOptions: { categoryOptionCombo: defaultCoc }, transform: { scale: 1, integer: true }, enabled: true },
    { indicatorCode: "observed", targetElement: elements.get("observed")!, targetOptions: {}, transform: { scale: 1, integer: true }, enabled: true },
    { indicatorCode: "interviews", targetElement: elements.get("interviews")!, targetOptions: {}, transform: { scale: 1, integer: true }, enabled: true },
    ...extra,
  ];
  const unitMappings = (except: string[] = []) => [...districtUnits].filter(([code]) => !except.includes(code)).map(([unitCode, targetUnit]) => ({ unitCode, targetUnit }));

  async function newTarget(name: string, opts: { config?: Record<string, unknown>; secret?: string; mappings: ExportMappingInput[] }): Promise<string> {
    const t = await createTarget(
      db,
      ctx(admin),
      { name, kind: "dhis2", projectId: seed.projectId, config: config(opts.config), secret: opts.secret ?? lab.env.service.password, liveEnabled: true },
      deps,
    );
    await putMappings(db, ctx(admin), t.id, opts.mappings);
    await putUnitMappings(db, ctx(admin), t.id, unitMappings());
    return t.id;
  }

  async function run(target: string, mode: "dry_run" | "live", force = false): Promise<ExportJobRow> {
    const { job } = await createExportJob(db, ctx(analyst), { targetId: target, projectId: seed.projectId, period: MARCH, mode, force });
    expect(await processNextExportJob(db, deps)).toBe(job.id);
    return getJob(db, cid, job.id);
  }
  const summaryOf = (j: ExportJobRow) => (j.summary ?? {}) as JobSummary;
  const readMarch = () => lab.readValues(dataSet, MARCH_ID, root);

  beforeAll(async () => {
    const env = labEnv();
    if (!env) throw new Error("DHIS2_LAB_URL is not set");
    lab = new LabClient(env);
    // The laboratory is plain HTTP on the loopback: allowed for this test process only (restored in afterAll).
    const host = new URL(env.url).hostname.replace(/^\[|\]$/g, "");
    if (new URL(env.url).protocol === "http:") process.env.ALLOW_INSECURE_OUTBOUND = "true";
    process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS = [envBackup.hosts, host].filter(Boolean).join(",");

    evidence.dhis2Version = await lab.version();
    root = (await lab.orgUnitsByCode([LAB_CODES.root])).get(LAB_CODES.root) ?? "";
    expect(root, "laboratory root unit: run deploy/lab/dhis2/seed/seed.mjs").not.toBe("");
    dataSet = await lab.dataSetByCode(LAB_CODES.dataSet);
    lockedDataSet = await lab.dataSetByCode(LAB_CODES.lockedDataSet);
    defaultCoc = await lab.defaultCategoryOptionCombo();
    elements = await lab.dataElementsByCode(["entries", "exits", "observed", "interviews"]);
    lockedElements = await lab.dataElementsByCode(["locked_entries", "locked_exits", "locked_observed", "locked_interviews"]);
    const purged = await lab.purge([dataSet, lockedDataSet], root, "2026-01-01", "2026-12-31");
    evidence.add("laboratory clean-up before the run", undefined, { purgedValues: purged });

    await freshSchema(TEST_URL as string);
    db = openDb();
    client = new pg.Client({ connectionString: TEST_URL });
    await client.connect();
    cid = await ensureCountry(db, "MG");
    seed = await seedDemo(client);
    await rebuildProject(db, seed.projectId);
    admin = (await makeUser(db, cid, { roles: [{ role: "administrator" }] })).user;
    analyst = (await makeUser(db, cid, { roles: [{ role: "country_analyst", projectId: seed.projectId }] })).user;
    registerProviders(createAnalyticsProviders(db));
  }, 600_000);

  afterAll(async () => {
    const file = evidence.write();
    console.info(`[integrations lab] evidence written to ${file}`);
    if (envBackup.insecure === undefined) delete process.env.ALLOW_INSECURE_OUTBOUND;
    else process.env.ALLOW_INSECURE_OUTBOUND = envBackup.insecure;
    if (envBackup.hosts === undefined) delete process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS;
    else process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS = envBackup.hosts;
    if (client) {
      await resetDemo(client).catch(() => undefined);
      await client.end();
    }
    if (db) await closeDb(db);
  });

  it("[lab] the laboratory mirrors the demonstration geography and indicators (codes)", async () => {
    const codes = (await rawQuery<{ code: string }>(db, sql`SELECT national_code AS code FROM admin_units WHERE level = 'district' AND national_code IS NOT NULL ORDER BY 1`)).map((r) => r.code);
    expect(codes.length).toBeGreaterThan(0);
    districtUnits = await lab.orgUnitsByCode(codes);
    // A demo district missing from the laboratory means seed/generate-metadata.mjs drifted from the demo data set.
    expect([...districtUnits.keys()].sort()).toEqual(codes);
    expect([...elements.keys()].sort()).toEqual(["entries", "exits", "interviews", "observed"]);
    expect(await lab.exists("dataElements", UNKNOWN_ELEMENT)).toBe(false);
    evidence.add("demo codes present in the laboratory", undefined, { districts: codes.length, dataElements: elements.size });
  });

  it("[lab] the connection test reads the DHIS2 version with the service account", async () => {
    targetId = await newTarget("DHIS2 laboratoire", { mappings: mappings() });
    const res = await testTargetConnection(db, ctx(admin), targetId, deps);
    expect(res.ok, res.detail).toBe(true);
    expect(res.detail).toMatch(/^DHIS2 2\.\d+/);
    evidence.add("connection test", res.ok ? "ok" : "failed", { detail: res.detail });
  }, STEP_TIMEOUT);

  it("[lab] dry run: the platform builds the payload without writing, DHIS2 validates it with dryRun=true", async () => {
    const job = await run(targetId, "dry_run");
    expect(job.status).toBe("dry_run");
    dryPayload = job.payload as Payload;
    expect(dryPayload.dataValues.length).toBeGreaterThan(0);
    for (const v of dryPayload.dataValues) {
      expect(v.period).toBe(MARCH_ID);
      expect([...districtUnits.values()]).toContain(v.orgUnit);
    }
    expect(await readMarch()).toEqual([]);

    // The ministry's own check (docs/runbooks/dhis2.md §3.3), here done by the laboratory: import with dryRun=true.
    const check = await dhis2Connector.send(dryPayload, {
      config: dhis2ConfigSchema.parse(config()),
      secret: lab.env.service.password,
      fetch: deps.fetch,
      dryRun: true,
    });
    expect(check.ok, `${check.error ?? ""} ${JSON.stringify((check as { conflicts?: unknown }).conflicts ?? [])}`).toBe(true);
    expect(await readMarch()).toEqual([]);
    evidence.add("dry run (platform) + dryRun=true (DHIS2)", job.status, { points: dryPayload.dataValues.length, payloadSha256: job.payloadSha256, dhis2DryRun: check.counts });
  }, STEP_TIMEOUT);

  it("[lab] live send: DHIS2 stores exactly the dry-run payload", async () => {
    const job = await run(targetId, "live");
    const s = summaryOf(job);
    expect(job.status, `${job.error ?? ""} ${JSON.stringify(s.conflicts ?? [])}`).toBe("succeeded");
    expect(s.counts?.imported).toBe(dryPayload.dataValues.length);
    const stored = asMap(await readMarch());
    expect(stored.size).toBe(dryPayload.dataValues.length);
    for (const v of dryPayload.dataValues) {
      const got = stored.get(valueKey(v));
      expect(got?.value, valueKey(v)).toBe(v.value);
      if (v.dataElement === elements.get("exits")) expect(got?.categoryOptionCombo).toBe(defaultCoc);
    }
    evidence.add("live send + read back", job.status, { sent: s.sent, counts: s.counts, readBack: stored.size, payloadSha256: job.payloadSha256 });
  }, STEP_TIMEOUT);

  it("[lab] replay is idempotent: nothing re-sent, then a forced re-send creates no duplicate", async () => {
    const replay = await run(targetId, "live");
    expect(replay.status).toBe("succeeded");
    expect(summaryOf(replay).sent).toBe(0);
    expect(summaryOf(replay).skippedUnchanged).toBe(dryPayload.dataValues.length);

    const forced = await run(targetId, "live", true);
    const c = summaryOf(forced).counts!;
    expect(forced.status, forced.error ?? "").toBe("succeeded");
    expect(c.imported).toBe(0);
    expect(c.updated + c.ignored).toBe(dryPayload.dataValues.length);
    expect((await readMarch()).length).toBe(dryPayload.dataValues.length);
    evidence.add("replay (ledger) and forced re-send", forced.status, { replaySent: 0, forcedCounts: c });
  }, STEP_TIMEOUT);

  it("[lab] a changed value is an update of the same data point", async () => {
    await putMappings(db, ctx(admin), targetId, mappings(2));
    const entries = dryPayload.dataValues.filter((v) => v.dataElement === elements.get("entries"));
    const changed = entries.filter((v) => Number(v.value) !== 0);
    expect(changed.length).toBeGreaterThan(0);
    const job = await run(targetId, "live");
    const s = summaryOf(job);
    expect(job.status, job.error ?? "").toBe("succeeded");
    expect(s.sent).toBe(changed.length);
    expect(s.counts?.imported).toBe(0);
    expect(s.counts?.updated).toBe(changed.length);
    const stored = asMap(await readMarch());
    expect(stored.size).toBe(dryPayload.dataValues.length);
    for (const v of entries) expect(stored.get(valueKey(v))?.value).toBe(String(Number(v.value) * 2));
    evidence.add("changed value = update", job.status, { sent: s.sent, counts: s.counts });
  }, STEP_TIMEOUT);

  it("[lab] values the platform no longer produces are retracted (importStrategy=DELETE)", async () => {
    const victimUid = dryPayload.dataValues[0]!.orgUnit;
    const victimCode = [...districtUnits].find(([, uid]) => uid === victimUid)![0];
    const expected = dryPayload.dataValues.filter((v) => v.orgUnit === victimUid).length;
    // The district loses its correspondence: its values are no longer produced for March.
    await putUnitMappings(db, ctx(admin), targetId, unitMappings([victimCode]));
    const job = await run(targetId, "live");
    const s = summaryOf(job);
    expect(job.status, job.error ?? "").toBe("succeeded");
    expect(s.retracted?.requested).toBe(expected);
    expect(s.retracted?.result?.counts?.deleted).toBe(expected);
    const stored = await readMarch();
    expect(stored.some((v) => v.orgUnit === victimUid)).toBe(false);
    expect(stored.length).toBe(dryPayload.dataValues.length - expected);
    evidence.add("retraction of a value no longer produced", job.status, { retracted: s.retracted?.requested, dhis2: s.retracted?.result?.counts });
  }, STEP_TIMEOUT);

  it("[lab] a locked (expired) period is refused: failed, nothing written", async () => {
    const before = await readMarch();
    const locked = await newTarget("DHIS2 laboratoire (période verrouillée)", {
      config: { dataSet: lockedDataSet },
      mappings: (["entries", "exits", "observed", "interviews"] as const).map((code) => ({
        indicatorCode: code,
        targetElement: lockedElements.get(`locked_${code}`)!,
        targetOptions: {},
        transform: { scale: 1, integer: true },
        enabled: true,
      })),
    });
    const job = await run(locked, "live");
    const s = summaryOf(job);
    expect(job.status).toBe("failed");
    expect(job.error).toBeTruthy();
    expect(asMap(await readMarch())).toEqual(asMap(before));
    evidence.add("locked period", job.status, { error: job.error, httpStatus: s.httpStatus, dhis2Status: s.status, counts: s.counts, conflicts: s.conflicts?.length ?? 0 });
  }, STEP_TIMEOUT);

  it("[lab] an unknown data element is rejected: partial or failed, never succeeded", async () => {
    const bogus: ExportMappingInput = { indicatorCode: "observed", targetElement: UNKNOWN_ELEMENT, targetOptions: {}, transform: { scale: 1, integer: true }, enabled: true };
    const rejected = await newTarget("DHIS2 laboratoire (élément inconnu)", {
      mappings: [mappings(1)[0]!, bogus],
    });
    const job = await run(rejected, "live");
    const s = summaryOf(job);
    expect(["partial", "failed"]).toContain(job.status);
    expect(job.error).toBeTruthy();
    const stored = await readMarch();
    expect(stored.some((v) => v.dataElement === UNKNOWN_ELEMENT)).toBe(false);
    evidence.add("unknown data element", job.status, { error: job.error, httpStatus: s.httpStatus, dhis2Status: s.status, counts: s.counts, conflicts: s.conflicts?.length ?? 0 });
  }, STEP_TIMEOUT);

  it("[lab] wrong credentials: HTTP 401, failed without retry, nothing written", async () => {
    const before = await readMarch();
    const denied = await newTarget("DHIS2 laboratoire (mauvais secret)", { secret: "Not-the-lab-password-0", mappings: mappings(3) });
    const conn = await testTargetConnection(db, ctx(admin), denied, deps);
    expect(conn.ok).toBe(false);
    expect(conn.detail).toBe("HTTP 401");
    const job = await run(denied, "live");
    expect(job.status).toBe("failed");
    expect(job.error).toBe("DHIS2 refused the credentials");
    expect(summaryOf(job).httpStatus).toBe(401);
    expect(asMap(await readMarch())).toEqual(asMap(before));
    evidence.add("wrong credentials", job.status, { connection: conn.detail, httpStatus: 401 });
  }, STEP_TIMEOUT);
});
