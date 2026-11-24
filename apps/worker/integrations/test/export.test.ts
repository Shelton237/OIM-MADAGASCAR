import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auditEvents, exportJobs, exportMappings, exportTargets } from "@mdp/db";
import {
  createExportJob,
  createTarget,
  enqueueDueScheduledExports,
  getJob,
  getMappings,
  processNextExportJob,
  putMappings,
  putUnitMappings,
  retryExportJob,
  testTargetConnection,
  updateTarget,
  type ExportDeps,
} from "../src";
import { ensureCountry, makeProject } from "../../../../packages/db/test/helpers";
import { FakeDhis2 } from "./fake-dhis2";
import { describeDb, rawQuery, useWorld } from "./db-helpers";
import { PERIOD } from "./fixtures";

const PASSWORD = "pw-synthetic-0001";
let seq = 0;

describeDb("export layer and DHIS2 connector", () => {
  const world = useWorld("XA");
  let dhis2: FakeDhis2;
  let clock: Date;
  let deps: ExportDeps;
  let targetId: string;

  beforeEach(async () => {
    const w = world();
    dhis2 = new FakeDhis2();
    await w.db.delete(exportJobs);
    clock = new Date(Date.now() + 3_600_000);
    deps = { fetch: dhis2.fetch, now: () => clock };
    w.batches.rows = (await import("./fixtures")).defaultRows();
    const t = await createTarget(w.db, w.admin, {
      name: `DHIS2 test ${++seq}`,
      kind: "dhis2",
      projectId: w.projectId,
      config: { baseUrl: "https://dhis2.example.test", username: "svc" },
      secret: PASSWORD,
      liveEnabled: true,
    });
    targetId = t.id;
    await putMappings(w.db, w.admin, targetId, [
      { indicatorCode: "arrivals", targetElement: "DEarrivals1", targetOptions: {}, transform: { scale: 1, integer: true }, enabled: true },
      { indicatorCode: "share_women", targetElement: "DEwomen0001", targetOptions: { categoryOptionCombo: "COCwomen001" }, transform: { scale: 1, integer: false }, enabled: true },
    ]);
    await putUnitMappings(w.db, w.admin, targetId, [
      { unitCode: "MG-ANA", targetUnit: "OUanalaman1" },
      { unitCode: "MG-ATS", targetUnit: "OUatsimo001" },
      { unitCode: "MG-VAK", targetUnit: "OUvakinan01" },
    ]);
  });

  const job = (over: Record<string, unknown> = {}) =>
    createExportJob(world().db, world().analyst, { targetId, projectId: world().projectId, period: PERIOD, mode: "live", force: false, ...over } as never);

  it("stores the secret encrypted and never returns it (R-NF-10)", async () => {
    const w = world();
    const [raw] = await rawQuery<{ secret_encrypted: string; secret_hint: string }>(w.db, sql`SELECT secret_encrypted, secret_hint FROM export_targets WHERE id = ${targetId}`);
    expect(raw!.secret_encrypted).toMatch(/^v1:/);
    expect(raw!.secret_encrypted).not.toContain(PASSWORD);
    const view = await updateTarget(w.db, w.admin, targetId, { name: `renamed ${seq}` });
    expect(JSON.stringify(view)).not.toContain(PASSWORD);
    expect(view.secretSet).toBe(true);
    expect(view).not.toHaveProperty("secretEncrypted");
    const audit = await w.db.select().from(auditEvents).where(eq(auditEvents.entityId, targetId));
    expect(JSON.stringify(audit)).not.toContain(PASSWORD);
    expect(JSON.stringify(audit)).not.toContain("v1:");
  });

  it("binds the secret to the target origin and checks the project on update (ADR-0022)", async () => {
    const w = world();
    const cfg = (baseUrl: string) => ({ config: { baseUrl, username: "svc" } });
    await expect(updateTarget(w.db, w.admin, targetId, cfg("https://other-dhis2.example.test"))).rejects.toMatchObject({ code: "credentials_required", status: 422 });
    // Same origin, another path: the secret stays.
    await expect(updateTarget(w.db, w.admin, targetId, cfg("https://dhis2.example.test/dhis"))).resolves.toMatchObject({ secretSet: true });
    // Another origin with a new secret, or with the secret removed, in the same request: accepted.
    await expect(updateTarget(w.db, w.admin, targetId, { ...cfg("https://other-dhis2.example.test"), secret: "pw-synthetic-0002" })).resolves.toMatchObject({ secretSet: true });
    await expect(updateTarget(w.db, w.admin, targetId, { ...cfg("https://third-dhis2.example.test"), secret: null })).resolves.toMatchObject({ secretSet: false });
    // Private or plain-http URLs are refused when saved.
    await expect(updateTarget(w.db, w.admin, targetId, { ...cfg("https://10.0.0.8"), secret: null })).rejects.toMatchObject({ code: "outbound_refused", status: 422 });
    await expect(updateTarget(w.db, w.admin, targetId, { ...cfg("http://dhis2.example.test"), secret: null })).rejects.toMatchObject({ code: "outbound_refused" });
    // A project of another country is refused, as at creation.
    const foreign = await makeProject(w.db, await ensureCountry(w.db, "XZ"));
    await expect(updateTarget(w.db, w.admin, targetId, { projectId: foreign.id })).rejects.toMatchObject({ code: "not_found" });
    await expect(updateTarget(w.db, w.admin, targetId, { projectId: w.projectId })).resolves.toMatchObject({ projectId: w.projectId });
  });

  it("never follows a DHIS2 redirect with the credentials and does not retry it", async () => {
    const w = world();
    const inits: RequestInit[] = [];
    const redirecting: ExportDeps = {
      fetch: async (_u, init) => {
        inits.push(init ?? {});
        return new Response(null, { status: 301, headers: { location: "https://elsewhere.example/" } });
      },
      now: () => clock,
    };
    expect(await testTargetConnection(w.db, w.admin, targetId, redirecting)).toMatchObject({ ok: false });
    expect(inits[0]?.redirect).toBe("manual");
    const { job: j } = await job();
    await processNextExportJob(w.db, redirecting);
    const row = await getJob(w.db, w.countryId, j.id);
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(1);
    expect(row.error).toContain("redirect");
    expect(inits.every((i) => i.redirect === "manual")).toBe(true);
  });

  it("reports a redirect to the DHIS2 login page as refused authentication, without retrying (audit AUD-14)", async () => {
    const w = world();
    dhis2.loginRedirect = true;
    expect(await testTargetConnection(w.db, w.admin, targetId, deps)).toMatchObject({ ok: false, detail: expect.stringContaining("Authentication refused by DHIS2") });
    const { job: j } = await job();
    await processNextExportJob(w.db, deps);
    const row = await getJob(w.db, w.countryId, j.id);
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(1);
    expect(row.error).toContain("Authentication refused by DHIS2");
    expect(row.error).not.toContain("configure the final URL");
  });

  it("refuses basic authentication without a user name (audit AUD-13)", async () => {
    const w = world();
    await expect(updateTarget(w.db, w.admin, targetId, { config: { baseUrl: "https://dhis2.example.test" } })).rejects.toMatchObject({
      code: "invalid_config",
      details: [{ path: ["username"] }],
    });
    await expect(updateTarget(w.db, w.admin, targetId, { config: { baseUrl: "https://dhis2.example.test", authType: "basic", username: "  " } })).rejects.toMatchObject({ code: "invalid_config" });
    // A personal access token needs no user name.
    await expect(updateTarget(w.db, w.admin, targetId, { config: { baseUrl: "https://dhis2.example.test", authType: "token" } })).resolves.toMatchObject({ config: { authType: "token" } });
    // A target stored before the rule is refused when it runs, never sent with "Basic base64(':secret')".
    await w.db.update(exportTargets).set({ config: { baseUrl: "https://dhis2.example.test", authType: "basic" } }).where(eq(exportTargets.id, targetId));
    expect(await testTargetConnection(w.db, w.admin, targetId, deps)).toMatchObject({ ok: false, detail: expect.stringContaining("username") });
    expect(dhis2.requests).toHaveLength(0);
  });

  it("never transmits a small cell, nor the cell that would reveal it (R-NF-15)", async () => {
    const w = world();
    const base: Record<string, number> = { "arrivals|MG-ANA": 2, "arrivals|MG-ATS": 40, "arrivals|MG-VAK": 100, "share_women|MG-ANA": 60 };
    w.batches.rows = (await import("./fixtures")).defaultRows().map((r) => ({ ...r, base: base[`${r.indicatorCode}|${r.unitCode}`] }));
    const { job: j } = await job({ mode: "dry_run" });
    await processNextExportJob(w.db, deps);
    const done = await getJob(w.db, w.countryId, j.id);
    expect(done.status).toBe("dry_run");
    const payload = done.payload as { dataValues: { dataElement: string; orgUnit: string }[] };
    // MG-ANA rests on 2 records; MG-ATS is suppressed too, otherwise the total would give it away.
    expect(payload.dataValues.filter((d) => d.dataElement === "DEarrivals1")).toEqual([]);
    expect(payload.dataValues).toEqual([expect.objectContaining({ dataElement: "DEwomen0001", orgUnit: "OUanalaman1" })]);
    expect((done.summary as { excluded: Record<string, number> }).excluded).toMatchObject({ suppressed: 2 });
    // A provider that already flagged a cell is obeyed even without a base.
    w.batches.rows = (await import("./fixtures")).defaultRows().map((r) => (r.indicatorCode === "share_women" ? { ...r, value: null, suppressed: true } : r));
    const { job: j2 } = await job({ mode: "dry_run" });
    await processNextExportJob(w.db, deps);
    const second = await getJob(w.db, w.countryId, j2.id);
    expect((second.payload as { dataValues: { dataElement: string }[] }).dataValues.some((d) => d.dataElement === "DEwomen0001")).toBe(false);
  });

  it("tests the connection with the decrypted credential", async () => {
    expect(await testTargetConnection(world().db, world().admin, targetId, deps)).toEqual({ ok: true, detail: "DHIS2 2.41.1" });
    dhis2.validCredential = "other";
    expect((await testTargetConnection(world().db, world().admin, targetId, deps)).ok).toBe(false);
  });

  it("dry-run builds the payload without sending anything (R-IO-4)", async () => {
    const { job: j } = await job({ mode: "dry_run" });
    await processNextExportJob(world().db, deps);
    const done = await getJob(world().db, world().countryId, j.id);
    expect(done.status).toBe("dry_run");
    expect(dhis2.requests).toHaveLength(0);
    const payload = done.payload as { dataValues: Record<string, string>[] };
    expect(payload.dataValues).toEqual(
      expect.arrayContaining([
        { dataElement: "DEarrivals1", orgUnit: "OUanalaman1", period: "2026W2", value: "600" },
        { dataElement: "DEwomen0001", orgUnit: "OUanalaman1", period: "2026W2", value: "52", categoryOptionCombo: "COCwomen001" },
      ]),
    );
    expect(done.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(dhis2.values.size).toBe(0);
    // MDH-06: the offline preflight is part of the dry run result.
    expect(done.summary).toMatchObject({ preflight: { level: "offline", blocking: 0, checks: [] } });
  });

  it("refuses a live send blocked by the offline preflight and reports it in the dry run (MDH-06)", async () => {
    const w = world();
    // A mapping stored before identifiers were checked (AUD-05): the dry run lists it, the live send is refused.
    await w.db.update(exportMappings).set({ targetElement: "DE-legacy" }).where(and(eq(exportMappings.targetId, targetId), eq(exportMappings.indicatorCode, "arrivals")));
    const dry = await job({ mode: "dry_run" });
    await processNextExportJob(w.db, deps);
    const d = await getJob(w.db, w.countryId, dry.job.id);
    expect(d.status).toBe("dry_run");
    expect(d.summary).toMatchObject({
      preflight: { blocking: 1, checks: [{ code: "P-OFF-03", severity: "blocking", messageKey: "adm.export.preflight.P-OFF-03", detail: ["dataElement:DE-legacy"] }] },
    });
    const live = await job();
    await processNextExportJob(w.db, deps);
    const l = await getJob(w.db, w.countryId, live.job.id);
    expect(l.status).toBe("refused");
    expect(l.error).toBe("Preflight: 1 blocking check(s) (P-OFF-03): nothing was sent");
    expect(dhis2.requests).toHaveLength(0);
  });

  it("never deletes remotely without a recorded deletion decision (AUD-01, P-OFF-13)", async () => {
    const w = world();
    await updateTarget(w.db, w.admin, targetId, { config: { baseUrl: "https://dhis2.example.test", username: "svc", retractRemoved: true } });
    const first = await job();
    await processNextExportJob(w.db, deps);
    expect((await getJob(w.db, w.countryId, first.job.id)).status).toBe("succeeded");
    w.batches.rows = w.batches.rows.map((r) => (r.unitCode === "MG-ATS" ? { ...r, dataState: "under_review" as const } : r));
    const before = dhis2.requests.length;
    const second = await job();
    await processNextExportJob(w.db, deps);
    const j2 = await getJob(w.db, w.countryId, second.job.id);
    expect(j2.status).toBe("refused");
    expect(j2.error).toContain("P-OFF-13");
    expect(j2.summary).toMatchObject({ toRetract: 1, preflight: { checks: [{ code: "P-OFF-13", severity: "blocking", params: { count: 1 } }] } });
    expect(dhis2.requests.length).toBe(before);
    expect(dhis2.values.has("DEarrivals1|OUatsimo001|2026W2||")).toBe(true);
  });

  it("refuses a state that is not exportable and never transmits it (R-VW-4)", async () => {
    await expect(job({ states: ["provisional"] })).rejects.toMatchObject({ code: "state_not_exportable", status: 422 });
    await expect(job({ states: ["validated", "under_review"] })).rejects.toMatchObject({ code: "state_not_exportable" });
    // Even if the provider leaks a provisional row, it is excluded from the payload.
    const { job: j } = await job({ mode: "dry_run" });
    world().batches.calls.length = 0;
    await processNextExportJob(world().db, deps);
    expect(world().batches.calls[0]!.states.sort()).toEqual(["published", "validated"]);
    const done = await getJob(world().db, world().countryId, j.id);
    expect(JSON.stringify(done.payload)).not.toContain("OUvakinan01");
  });

  it("excludes rows whose state is outside the list even when a provider ignores the filter", async () => {
    const w = world();
    const leaky = { ...w.batches, calls: [], getProjectExportableStates: async () => null, getRows: async () => (await import("./fixtures")).defaultRows() };
    const { registerProviders } = await import("../src/providers");
    registerProviders({ batches: leaky as never });
    try {
      const { job: j } = await job({ mode: "dry_run" });
      await processNextExportJob(w.db, deps);
      const done = await getJob(w.db, w.countryId, j.id);
      expect(JSON.stringify(done.payload)).not.toContain("OUvakinan01");
      expect(done.excludedCount).toBeGreaterThan(0);
    } finally {
      registerProviders({ batches: w.batches });
    }
  });

  it("refuses live sends until the target is validated", async () => {
    await updateTarget(world().db, world().admin, targetId, { liveEnabled: false });
    await expect(job()).rejects.toMatchObject({ code: "live_disabled" });
    expect((await job({ mode: "dry_run" })).job.status).toBe("queued");
  });

  it("sends a period, then re-sends it without creating duplicates (R-DH-4)", async () => {
    const w = world();
    const first = await job();
    await processNextExportJob(w.db, deps);
    const j1 = await getJob(w.db, w.countryId, first.job.id);
    expect(j1.status).toBe("succeeded");
    expect((j1.summary as { counts: { imported: number } }).counts.imported).toBe(3);
    expect(dhis2.values.size).toBe(3);
    expect(dhis2.requests.every((r) => r.url.includes("dryRun=false"))).toBe(true);

    // Same period again: unchanged values are not re-sent.
    const requestsBefore = dhis2.requests.length;
    const second = await job();
    await processNextExportJob(w.db, deps);
    const j2 = await getJob(w.db, w.countryId, second.job.id);
    expect(j2.status).toBe("succeeded");
    expect((j2.summary as { sent: number; skippedUnchanged: number }).sent).toBe(0);
    expect((j2.summary as { skippedUnchanged: number }).skippedUnchanged).toBe(3);
    expect(dhis2.requests.length).toBe(requestsBefore);

    // Forced full re-send: DHIS2 sees the same keys again, nothing is duplicated.
    const third = await job({ force: true });
    await processNextExportJob(w.db, deps);
    const j3 = await getJob(w.db, w.countryId, third.job.id);
    expect(j3.status).toBe("succeeded");
    expect((j3.summary as { counts: { imported: number; ignored: number } }).counts).toMatchObject({ imported: 0, ignored: 3 });
    expect(dhis2.values.size).toBe(3);

    // A corrected value is sent as an update of the same key.
    w.batches.rows = w.batches.rows.map((r) => (r.unitCode === "MG-ANA" && r.indicatorCode === "arrivals" ? { ...r, value: 650 } : r));
    const fourth = await job();
    await processNextExportJob(w.db, deps);
    const j4 = await getJob(w.db, w.countryId, fourth.job.id);
    expect((j4.summary as { counts: { updated: number } }).counts.updated).toBe(1);
    expect(dhis2.values.size).toBe(3);
    expect(dhis2.values.get("DEarrivals1|OUanalaman1|2026W2||")).toBe("650");
  });

  it("splits a large send into several requests and adds up the DHIS2 summaries (audit AUD-10)", async () => {
    const w = world();
    await updateTarget(w.db, w.admin, targetId, { config: { baseUrl: "https://dhis2.example.test", username: "svc", maxValuesPerRequest: 2 } });
    const first = await job();
    await processNextExportJob(w.db, deps);
    const j1 = await getJob(w.db, w.countryId, first.job.id);
    expect(j1.status).toBe("succeeded");
    const posts = dhis2.requests.filter((r) => r.method === "POST");
    expect(posts.map((r) => r.body.dataValues.length)).toEqual([2, 1]);
    expect(posts.every((r) => r.url.includes("importStrategy=CREATE_AND_UPDATE"))).toBe(true);
    expect(j1.summary).toMatchObject({ counts: { imported: 3 }, expected: 3, sent: 3, requests: [{ index: 1, sent: 2, ok: true }, { index: 2, sent: 1, ok: true }] });
    expect(dhis2.values.size).toBe(3);

    // Conflicts in both requests (unknown organisation unit): the other value is updated, the job is partial, the
    // conflicts of every request are kept and the first failing request is named.
    dhis2.knownOrgUnits = new Set(["OUatsimo001"]);
    w.batches.rows = w.batches.rows.map((r) => (r.indicatorCode === "arrivals" ? { ...r, value: (r.value ?? 0) + 1 } : r));
    const second = await job({ force: true });
    await processNextExportJob(w.db, deps);
    const j2 = await getJob(w.db, w.countryId, second.job.id);
    expect(j2.status).toBe("partial");
    expect(j2.error).toMatch(/^Request 1 of 2: 1 conflict/);
    expect(j2.summary).toMatchObject({ counts: { updated: 1, ignored: 2 }, conflicts: [expect.anything(), expect.anything()] });
    // The stored configuration of an older target asking for CREATE is refused when it runs, never sent.
    const third = await job({ force: true });
    await w.db.update(exportTargets).set({ config: { baseUrl: "https://dhis2.example.test", username: "svc", importStrategy: "CREATE" } }).where(eq(exportTargets.id, targetId));
    const before = dhis2.requests.length;
    await processNextExportJob(w.db, deps);
    const j3 = await getJob(w.db, w.countryId, third.job.id);
    expect(j3.status).toBe("refused");
    expect(j3.error).toContain("importStrategy");
    expect(dhis2.requests.length).toBe(before);
  });

  it("does not queue a second identical job while one is in flight", async () => {
    const a = await job();
    const b = await job();
    expect(b.duplicateOf).toBe(a.job.id);
    const count = await world().db.select().from(exportJobs).where(eq(exportJobs.targetId, targetId));
    expect(count).toHaveLength(1);
  });

  it("retries transient failures with backoff, then succeeds (R-IO-1)", async () => {
    const w = world();
    dhis2.failNext = { status: 503, times: 1 };
    const { job: j } = await job();
    await processNextExportJob(w.db, deps);
    let row = await getJob(w.db, w.countryId, j.id);
    expect(row.status).toBe("retry_wait");
    expect(row.attempts).toBe(1);
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(clock.getTime());
    expect(await processNextExportJob(w.db, deps)).toBeNull(); // not due yet
    clock = new Date(clock.getTime() + 60_000);
    await processNextExportJob(w.db, deps);
    row = await getJob(w.db, w.countryId, j.id);
    expect(row.status).toBe("succeeded");
    expect(row.attempts).toBe(2);
  });

  it("fails after the attempts are exhausted and can be retried by hand", async () => {
    const w = world();
    dhis2.networkDown = true;
    const { job: j } = await job();
    await w.db.update(exportJobs).set({ maxAttempts: 2 }).where(eq(exportJobs.id, j.id));
    await processNextExportJob(w.db, deps);
    clock = new Date(clock.getTime() + 3_600_000);
    await processNextExportJob(w.db, deps);
    const failed = await getJob(w.db, w.countryId, j.id);
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("attempts exhausted");
    dhis2.networkDown = false;
    const retry = await retryExportJob(w.db, w.analyst, j.id);
    expect(retry.retryOf).toBe(j.id);
    clock = new Date(clock.getTime() + 3_600_000);
    await processNextExportJob(w.db, deps);
    expect((await getJob(w.db, w.countryId, retry.id)).status).toBe("succeeded");
  });

  it("does not retry refused credentials and keeps secrets out of the job and audit", async () => {
    const w = world();
    dhis2.validCredential = "something else";
    const { job: j } = await job();
    await processNextExportJob(w.db, deps);
    const row = await getJob(w.db, w.countryId, j.id);
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(1);
    const audit = await w.db.select().from(auditEvents).where(eq(auditEvents.entityId, j.id));
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["export.job.request", "export.job.complete"]));
    expect(JSON.stringify([row, audit])).not.toContain(PASSWORD);
    expect(JSON.stringify([row, audit])).not.toContain(Buffer.from(`svc:${PASSWORD}`).toString("base64"));
  });

  it("stores the import summary with DHIS2 conflicts (R-DH-3)", async () => {
    const w = world();
    dhis2.knownOrgUnits = new Set(["OUanalaman1", "OUatsimo001"]);
    w.batches.rows = (await import("./fixtures")).defaultRows().map((r) => (r.unitCode === "MG-VAK" ? { ...r, dataState: "validated" as const } : r));
    const { job: j } = await job();
    await processNextExportJob(w.db, deps);
    const row = await getJob(w.db, w.countryId, j.id);
    expect(row.status).toBe("partial");
    expect((row.summary as { conflicts: unknown[] }).conflicts).toHaveLength(1);
    expect(row.error).toContain("conflict");
  });

  it("reads locked periods, unassigned org units and 409 answers as failures, never as transmitted (audit AUD-12)", async () => {
    const w = world();
    // Period closed in DHIS2, 409 as DHIS2 2.38+ answers a failed import: failed, nothing recorded, not retried.
    dhis2.lockedPeriods = new Set(["2026W2"]);
    dhis2.conflictHttpStatus = 409;
    const a = await job();
    await processNextExportJob(w.db, deps);
    const ja = await getJob(w.db, w.countryId, a.job.id);
    expect(ja.status).toBe("failed");
    expect(ja.attempts).toBe(1);
    expect(ja.error).toContain("3 conflict(s)");
    expect(ja.summary).toMatchObject({ httpStatus: 409, status: "ERROR", counts: { imported: 0, ignored: 3 } });
    expect(dhis2.values.size).toBe(0);
    // One org unit not assigned to the data set: the others are imported, the job is partial.
    dhis2.lockedPeriods = null;
    dhis2.assignedOrgUnits = new Set(["OUanalaman1"]);
    const b = await job();
    await processNextExportJob(w.db, deps);
    const jb = await getJob(w.db, w.countryId, b.job.id);
    expect(jb.status).toBe("partial");
    expect(jb.summary).toMatchObject({ counts: { imported: 2, ignored: 1 }, conflicts: [{ object: "OUatsimo001" }] });
    // Nothing entered the ledger: once the org unit is assigned, the whole period is sent again.
    dhis2.assignedOrgUnits = null;
    const c = await job();
    await processNextExportJob(w.db, deps);
    const jc = await getJob(w.db, w.countryId, c.job.id);
    expect(jc.summary).toMatchObject({ sent: 3, counts: { imported: 1, ignored: 2 }, ignoredUnexplained: 2 });
    // The two values already stored are ignored by DHIS2; without a previous attempt nothing explains it (AUD-09).
    expect(jc.status).toBe("partial");
    // A WARNING without conflicts is not a success either.
    dhis2.statusOverride = "WARNING";
    const d = await job({ force: true });
    await processNextExportJob(w.db, deps);
    expect((await getJob(w.db, w.countryId, d.job.id)).status).not.toBe("succeeded");
  });

  it("never reports a transmission as successful without an explicit status and complete counts (audit DH-01)", async () => {
    const w = world();
    dhis2.statusOverride = "UNKNOWN";
    const a = await job();
    await processNextExportJob(w.db, deps);
    const ja = await getJob(w.db, w.countryId, a.job.id);
    expect(ja.status).not.toBe("succeeded");
    expect(ja.error).toContain("not confirmed");
    // Nothing is recorded as sent: the next export sends the same values again.
    dhis2.statusOverride = null;
    dhis2.uncounted = 1;
    const b = await job({ force: true });
    await processNextExportJob(w.db, deps);
    const jb = await getJob(w.db, w.countryId, b.job.id);
    expect(jb.status).not.toBe("succeeded");
    expect(jb.error).toContain("3 value(s) sent, 2 accounted");
    // A manual retry: DHIS2 already holds the values (identical, ignored), which the previous attempt explains.
    const c = await retryExportJob(w.db, w.analyst, b.job.id);
    await processNextExportJob(w.db, deps);
    const jc = await getJob(w.db, w.countryId, c.id);
    expect(jc.status).toBe("succeeded");
    expect(jc.summary).toMatchObject({ counts: { ignored: 3 }, ignoredIdentical: 3, ignoredUnexplained: 0 });
  });

  it("never records as transmitted a value DHIS2 ignored without explanation (audit AUD-09)", async () => {
    const w = world();
    dhis2.silentlyIgnoredOrgUnits = new Set(["OUatsimo001"]);
    const a = await job();
    await processNextExportJob(w.db, deps);
    const ja = await getJob(w.db, w.countryId, a.job.id);
    expect(ja.status).toBe("partial");
    expect(ja.error).toContain("1 value(s) ignored by DHIS2 without a conflict");
    expect(ja.summary).toMatchObject({ counts: { imported: 2, ignored: 1 }, ignoredIdentical: 0, ignoredUnexplained: 1 });
    // Nothing entered the ledger: the next export sends the three values again, and the two values DHIS2 now ignores
    // as identical are still unexplained without a previous attempt: partial again, visible.
    dhis2.silentlyIgnoredOrgUnits = null;
    const b = await job();
    await processNextExportJob(w.db, deps);
    const jb = await getJob(w.db, w.countryId, b.job.id);
    expect(jb.status).toBe("partial");
    expect(jb.summary).toMatchObject({ sent: 3, counts: { imported: 1, ignored: 2 }, ignoredUnexplained: 2 });
    // After checking DHIS2, "Retry" acknowledges them: the values enter the ledger and the next export sends nothing.
    const c = await retryExportJob(w.db, w.analyst, b.job.id);
    await processNextExportJob(w.db, deps);
    const jc = await getJob(w.db, w.countryId, c.id);
    expect(jc.status).toBe("succeeded");
    expect(jc.summary).toMatchObject({ sent: 3, counts: { ignored: 3 }, ignoredIdentical: 3 });
    const before = dhis2.requests.length;
    await job();
    await processNextExportJob(w.db, deps);
    expect(dhis2.requests.length).toBe(before);
  });

  it("refuses malformed DHIS2 identifiers and free option keys in mappings (audit AUD-05, AUD-06)", async () => {
    const w = world();
    const m = (targetElement: string, targetOptions: Record<string, string> = {}) => ({ indicatorCode: "arrivals", targetElement, targetOptions, transform: { scale: 1, integer: true }, enabled: true });
    for (const bad of ["DE1", "1DEarrivals", "DEarrivals12", "DE-arrivals", "DEarrivals_"]) {
      await expect(putMappings(w.db, w.admin, targetId, [m(bad)])).rejects.toMatchObject({ code: "invalid_mapping", status: 422, details: [{ field: "targetElement", value: bad, code: "invalid_uid" }] });
    }
    await expect(putMappings(w.db, w.admin, targetId, [m("DEarrivals1", { categoryOptionCombo: "C1" })])).rejects.toMatchObject({
      code: "invalid_mapping",
      details: [{ field: "targetOptions.categoryOptionCombo", code: "invalid_uid" }],
    });
    // A free key would make two mappings of the same DHIS2 data value look different: refused.
    await expect(
      putMappings(w.db, w.admin, targetId, [
        m("DEsame00001", { categoryOptionCombo: "COCsame0001" }),
        { ...m("DEsame00001", { categoryOptionCombo: "COCsame0001", note: "a" }), indicatorCode: "share_women" },
      ]),
    ).rejects.toMatchObject({ code: "invalid_mapping", details: [{ index: 1, field: "targetOptions.note", code: "unknown_option" }] });
    await expect(putUnitMappings(w.db, w.admin, targetId, [{ unitCode: "MG-ANA", targetUnit: "OU-1" }])).rejects.toMatchObject({
      code: "invalid_mapping",
      details: [{ index: 0, field: "targetUnit", value: "OU-1" }],
    });
    await expect(updateTarget(w.db, w.admin, targetId, { config: { baseUrl: "https://dhis2.example.test", username: "svc", dataSet: "ds1" } })).rejects.toMatchObject({
      code: "invalid_config",
    });
    await expect(updateTarget(w.db, w.admin, targetId, { config: { baseUrl: "https://dhis2.example.test", username: "svc", dataSet: "DSmonthly01" } })).resolves.toMatchObject({
      config: { dataSet: "DSmonthly01" },
    });
    // Nothing was replaced by the refused calls.
    expect((await getMappings(w.db, w.admin, targetId)).map((x) => x.targetElement).sort()).toEqual(["DEarrivals1", "DEwomen0001"]);
  });

  it("refuses two indicators on the same target element and never lets one value replace another (audit DH-02)", async () => {
    const w = world();
    await expect(
      putMappings(w.db, w.admin, targetId, [
        { indicatorCode: "arrivals", targetElement: "DEsame00001", targetOptions: { categoryOptionCombo: "COCsame0001" }, transform: { scale: 1, integer: true }, enabled: true },
        { indicatorCode: "share_women", targetElement: "DEsame00001", targetOptions: { categoryOptionCombo: "COCsame0001" }, transform: { scale: 1, integer: false }, enabled: true },
      ]),
    ).rejects.toMatchObject({ code: "duplicate_mapping" });
    await expect(
      putUnitMappings(w.db, w.admin, targetId, [
        { unitCode: "MG-ANA", targetUnit: "OUsame00001" },
        { unitCode: "MG-ATS", targetUnit: "OUsame00001" },
      ]),
    ).rejects.toMatchObject({ code: "duplicate_mapping" });
    // The reference data can still make two units meet on one target unit: neither value is sent.
    await putUnitMappings(w.db, w.admin, targetId, []);
    w.batches.rows = w.batches.rows.map((r) => (r.indicatorCode === "arrivals" && r.unitCode !== "MG-VAK" ? { ...r, externalUnitId: "OUshared001" } : r));
    const { job: j } = await job({ mode: "dry_run" });
    await processNextExportJob(w.db, deps);
    const row = await getJob(w.db, w.countryId, j.id);
    expect((row.summary as { excluded: Record<string, number> }).excluded.target_conflict).toBe(2);
    expect(JSON.stringify(row.payload)).not.toContain("OUshared001");
  });

  it("creates new targets without remote deletion unless chosen explicitly (audit AUD-01)", async () => {
    const w = world();
    const [stored] = await rawQuery<{ config: { retractRemoved?: boolean } }>(w.db, sql`SELECT config FROM export_targets WHERE id = ${targetId}`);
    expect(stored!.config.retractRemoved).toBe(false);
    const first = await job();
    await processNextExportJob(w.db, deps);
    expect((await getJob(w.db, w.countryId, first.job.id)).status).toBe("succeeded");
    // The lot of Atsimo-Andrefana is reopened: nothing is deleted from DHIS2, nothing is even announced.
    w.batches.rows = w.batches.rows.map((r) => (r.unitCode === "MG-ATS" ? { ...r, dataState: "under_review" as const } : r));
    const dry = await job({ mode: "dry_run" });
    await processNextExportJob(w.db, deps);
    expect((await getJob(w.db, w.countryId, dry.job.id)).summary).not.toHaveProperty("toRetract");
    await job();
    await processNextExportJob(w.db, deps);
    expect(dhis2.requests.some((r) => r.url.includes("importStrategy=DELETE"))).toBe(false);
    expect(dhis2.values.has("DEarrivals1|OUatsimo001|2026W2||")).toBe(true);
  });

  it("removes from DHIS2 the values the platform no longer has, at the next full export (audit DH-03)", async () => {
    const w = world();
    // Remote deletion is an explicit choice of the target, backed by a decision reference (AUD-01, P-OFF-13).
    await updateTarget(w.db, w.admin, targetId, {
      config: { baseUrl: "https://dhis2.example.test", username: "svc", retractRemoved: true, retractDecisionRef: "EXT-08 synthetic test decision" },
    });
    const first = await job();
    await processNextExportJob(w.db, deps);
    expect((await getJob(w.db, w.countryId, first.job.id)).status).toBe("succeeded");
    expect(dhis2.values.has("DEarrivals1|OUatsimo001|2026W2||")).toBe(true);

    // The lot of Atsimo-Andrefana is reopened: its value is no longer exportable.
    w.batches.rows = w.batches.rows.map((r) => (r.unitCode === "MG-ATS" ? { ...r, dataState: "under_review" as const } : r));
    const dry = await job({ mode: "dry_run" });
    await processNextExportJob(w.db, deps);
    expect(((await getJob(w.db, w.countryId, dry.job.id)).summary as { toRetract: number }).toRetract).toBe(1);
    expect(dhis2.values.has("DEarrivals1|OUatsimo001|2026W2||")).toBe(true); // a dry run changes nothing

    const second = await job();
    await processNextExportJob(w.db, deps);
    const j2 = await getJob(w.db, w.countryId, second.job.id);
    expect(j2.status).toBe("succeeded");
    expect((j2.summary as { retracted: { requested: number } }).retracted.requested).toBe(1);
    expect(dhis2.values.has("DEarrivals1|OUatsimo001|2026W2||")).toBe(false);
    expect(dhis2.values.size).toBe(2);
    expect(dhis2.requests.at(-1)!.url).toContain("importStrategy=DELETE");

    // Nothing left to retract: the next export sends nothing at all.
    const before = dhis2.requests.length;
    await job();
    await processNextExportJob(w.db, deps);
    expect(dhis2.requests.length).toBe(before);

    // A partial export (unit filter) never retracts, nor does a target configured not to.
    w.batches.rows = w.batches.rows.filter((r) => r.unitCode !== "MG-ANA" || r.indicatorCode !== "share_women");
    await job({ unitCodes: ["MG-ANA"] });
    await processNextExportJob(w.db, deps);
    expect(dhis2.values.size).toBe(2);
    await updateTarget(w.db, w.admin, targetId, { config: { baseUrl: "https://dhis2.example.test", username: "svc", retractRemoved: false } });
    await job();
    await processNextExportJob(w.db, deps);
    expect(dhis2.values.size).toBe(2);
  });

  it("queues every period missed while the worker was stopped, oldest first (audit DH-04)", async () => {
    const w = world();
    clock = new Date("2026-01-12T10:00:00Z");
    await updateTarget(w.db, w.admin, targetId, { trigger: "scheduled", schedule: { frequency: "weekly", weekday: 1, hour: 2, minute: 0, periodType: "weekly" } }, deps);
    clock = new Date("2026-01-19T02:05:00Z");
    expect(await enqueueDueScheduledExports(w.db, deps)).toHaveLength(1); // 2026-W03
    await w.db.delete(exportJobs);
    // Three weeks without a run: W04, W05 and W06 are all queued.
    clock = new Date("2026-02-09T09:00:00Z");
    const ids = await enqueueDueScheduledExports(w.db, deps);
    const labels = await Promise.all(ids.map(async (id) => ((await getJob(w.db, w.countryId, id)).scope as { period: { label: string } }).period.label));
    expect(labels).toEqual(["2026-W04", "2026-W05", "2026-W06"]);
  });

  it("queues scheduled exports when due, once per schedule slot", async () => {
    const w = world();
    clock = new Date("2026-01-12T10:00:00Z");
    await updateTarget(w.db, w.admin, targetId, { trigger: "scheduled", schedule: { frequency: "weekly", weekday: 1, hour: 2, minute: 0, periodType: "weekly" } }, deps);
    const [t] = await w.db.select().from(exportTargets).where(eq(exportTargets.id, targetId));
    expect(t!.nextRunAt!.toISOString()).toBe("2026-01-19T02:00:00.000Z");
    expect(await enqueueDueScheduledExports(w.db, deps)).toHaveLength(0);
    clock = new Date("2026-01-19T02:05:00Z");
    const ids = await enqueueDueScheduledExports(w.db, deps);
    expect(ids).toHaveLength(1);
    expect(await enqueueDueScheduledExports(w.db, deps)).toHaveLength(0);
    const queued = await getJob(w.db, w.countryId, ids[0]!);
    expect((queued.scope as { period: { label: string } }).period.label).toBe("2026-W03".replace("W03", "W03"));
    expect(queued.trigger).toBe("scheduled");
  });

  it("refuses a period that does not match the target's period type, at creation and at run time (audit AUD-02)", async () => {
    const w = world();
    const month = { start: "2026-01-01", end: "2026-01-31", label: "2026-01", type: "monthly" as const };
    await expect(job({ period: month })).rejects.toMatchObject({ code: "period_mismatch_target", status: 422, details: { periodType: "weekly" } });
    await expect(job({ period: month, mode: "dry_run" })).rejects.toMatchObject({ code: "period_mismatch_target" });
    expect(await w.db.select().from(exportJobs).where(eq(exportJobs.targetId, targetId))).toHaveLength(0);
    // A job queued for a week, then the target switched to monthly: refused when it runs, nothing is sent.
    const { job: queued } = await job();
    await updateTarget(w.db, w.admin, targetId, { config: { baseUrl: "https://dhis2.example.test", username: "svc", periodType: "monthly" } });
    await processNextExportJob(w.db, deps);
    const row = await getJob(w.db, w.countryId, queued.id);
    expect(row.status).toBe("refused");
    expect(row.error).toContain("not exactly one monthly period");
    expect(dhis2.requests).toHaveLength(0);
  });

  it("refuses a schedule whose period type differs from the target's (P-OFF-07)", async () => {
    const w = world();
    const schedule = { frequency: "weekly" as const, weekday: 1, hour: 2, minute: 0, periodType: "monthly" as const };
    await expect(updateTarget(w.db, w.admin, targetId, { trigger: "scheduled", schedule }, deps)).rejects.toMatchObject({ code: "schedule_period_mismatch", status: 422 });
    await expect(
      createTarget(w.db, w.admin, { name: `sched ${++seq}`, kind: "dhis2", config: { baseUrl: "https://dhis2.example.test", username: "svc", periodType: "weekly" }, trigger: "scheduled", schedule }, deps),
    ).rejects.toMatchObject({ code: "schedule_period_mismatch" });
    await expect(
      updateTarget(w.db, w.admin, targetId, { trigger: "scheduled", schedule, config: { baseUrl: "https://dhis2.example.test", username: "svc", periodType: "monthly" } }, deps),
    ).resolves.toMatchObject({ trigger: "scheduled" });
  });

  it("flat file connector produces a downloadable CSV", async () => {
    const w = world();
    const t = await createTarget(w.db, w.admin, { name: `csv ${++seq}`, kind: "flatfile", projectId: w.projectId, config: { format: "csv", delimiter: ";" }, liveEnabled: true });
    await putMappings(w.db, w.admin, t.id, [{ indicatorCode: "arrivals", targetElement: "arrivals", targetOptions: {}, transform: { scale: 1, integer: false }, enabled: true }]);
    await putUnitMappings(w.db, w.admin, t.id, [{ unitCode: "MG-ANA", targetUnit: "=HYPERLINK(1)" }, { unitCode: "MG-ATS", targetUnit: "ATS" }]);
    const { job: j } = await createExportJob(w.db, w.analyst, { targetId: t.id, projectId: w.projectId, period: PERIOD, mode: "live", force: false });
    await processNextExportJob(w.db, deps);
    const row = (await w.db.select().from(exportJobs).where(eq(exportJobs.id, j.id)))[0]!;
    expect(row.status).toBe("succeeded");
    const csv = row.artifact!.toString("utf8");
    expect(csv.startsWith("﻿element;org_unit")).toBe(true);
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(csv).not.toContain("MG-VAK");
  });
});

describe("export period helpers", () => {
  it("formats DHIS2 period ids", async () => {
    const { formatPeriodId, lastCompletePeriod, nextRunAfter, PeriodMismatchError } = await import("../src/export/periods");
    expect(formatPeriodId({ start: "2026-01-05", end: "2026-01-11", label: "x", type: "weekly" })).toBe("2026W2");
    expect(formatPeriodId({ start: "2026-01-01", end: "2026-01-31", label: "x", type: "monthly" })).toBe("202601");
    expect(formatPeriodId({ start: "2026-04-01", end: "2026-06-30", label: "x", type: "quarterly" })).toBe("2026Q2");
    // AUD-02: a week is never written under the identifier of its month, nor a month under that of a week.
    expect(() => formatPeriodId({ start: "2026-01-05", end: "2026-01-11", label: "x", type: "weekly" }, "monthly")).toThrow(PeriodMismatchError);
    expect(() => formatPeriodId({ start: "2026-03-01", end: "2026-03-31", label: "x", type: "monthly" }, "weekly")).toThrow(/not exactly one weekly period/);
    expect(formatPeriodId({ start: "2026-01-05", end: "2026-01-11", label: "x", type: "custom" }, "weekly")).toBe("2026W2");
    expect(lastCompletePeriod("weekly", new Date("2026-01-14T00:00:00Z"))).toMatchObject({ start: "2026-01-05", end: "2026-01-11", label: "2026-W02" });
    expect(lastCompletePeriod("monthly", new Date("2026-01-14T00:00:00Z"))).toMatchObject({ start: "2025-12-01", end: "2025-12-31" });
    expect(nextRunAfter({ frequency: "daily", hour: 2, minute: 0, periodType: "weekly" }, new Date("2026-01-12T03:00:00Z")).toISOString()).toBe("2026-01-13T02:00:00.000Z");
  });

  it("tells whether a range is exactly one period of a type (audit AUD-02)", async () => {
    const { periodMatchesType } = await import("../src/export/periods");
    const p = (start: string, end: string) => ({ start, end });
    expect(periodMatchesType(p("2026-01-05", "2026-01-11"), "weekly")).toBe(true);
    expect(periodMatchesType(p("2026-01-06", "2026-01-12"), "weekly")).toBe(false); // Tuesday to Monday
    expect(periodMatchesType(p("2026-01-05", "2026-01-12"), "weekly")).toBe(false);
    expect(periodMatchesType(p("2026-02-01", "2026-02-28"), "monthly")).toBe(true);
    expect(periodMatchesType(p("2028-02-01", "2028-02-28"), "monthly")).toBe(false); // leap year
    expect(periodMatchesType(p("2026-01-05", "2026-01-11"), "monthly")).toBe(false);
    expect(periodMatchesType(p("2026-04-01", "2026-06-30"), "quarterly")).toBe(true);
    expect(periodMatchesType(p("2026-02-01", "2026-04-30"), "quarterly")).toBe(false);
    expect(periodMatchesType(p("2026-01-01", "2026-12-31"), "yearly")).toBe(true);
    expect(periodMatchesType(p("2026-03-03", "2026-03-03"), "daily")).toBe(true);
    expect(periodMatchesType(p("2026-03-03", "2026-03-04"), "daily")).toBe(false);
    expect(periodMatchesType(p("2026-02-30", "2026-03-01"), "custom")).toBe(false); // not a calendar date
  });

  it("lists the periods missed since the previous scheduled run", async () => {
    const { missedPeriods } = await import("../src/export/periods");
    const at = (d: string) => new Date(`${d}T03:00:00Z`);
    expect(missedPeriods("weekly", null, at("2026-02-09")).map((p) => p.label)).toEqual(["2026-W06"]);
    expect(missedPeriods("weekly", at("2026-02-02"), at("2026-02-09")).map((p) => p.label)).toEqual(["2026-W06"]);
    expect(missedPeriods("weekly", at("2026-01-19"), at("2026-02-09")).map((p) => p.label)).toEqual(["2026-W04", "2026-W05", "2026-W06"]);
    expect(missedPeriods("monthly", at("2025-11-03"), at("2026-02-02")).map((p) => p.start)).toEqual(["2025-11-01", "2025-12-01", "2026-01-01"]);
    // Same period as the previous run (daily schedule of a monthly period): exported again, nothing more.
    expect(missedPeriods("monthly", at("2026-02-01"), at("2026-02-02")).map((p) => p.start)).toEqual(["2026-01-01"]);
    expect(missedPeriods("weekly", at("2024-01-01"), at("2026-02-09"))).toHaveLength(12);
  });
});

describe("strict reading of the DHIS2 import summary (audit DH-01)", () => {
  it("accepts only an explicit success whose counts account for every value", async () => {
    const { interpretImport } = await import("../src/export/connectors/dhis2");
    const envelope = (status: string, importCount: object, conflicts: unknown[] = []) => ({ status: "OK", response: { status, importCount, conflicts } });
    expect(interpretImport(200, envelope("SUCCESS", { imported: 2, updated: 1 }), 3).ok).toBe(true);
    expect(interpretImport(200, { status: "SUCCESS", importCount: { imported: 1, ignored: 1 } }, 2).ok).toBe(true); // legacy flat summary
    expect(interpretImport(200, envelope("SUCCESS", { deleted: 1 }), 1).ok).toBe(true);
    expect(interpretImport(200, {}, 2)).toMatchObject({ ok: false, error: expect.stringContaining("status UNKNOWN") });
    expect(interpretImport(200, envelope("WARNING", { imported: 2 }), 2)).toMatchObject({ ok: false, error: expect.stringContaining("WARNING") });
    expect(interpretImport(200, envelope("SUCCESS", { imported: 1 }), 2)).toMatchObject({ ok: false, error: expect.stringContaining("2 value(s) sent, 1 accounted") });
    expect(interpretImport(200, envelope("SUCCESS", { imported: 1, ignored: 1 }, [{ object: "x" }]), 2)).toMatchObject({ ok: false, conflicts: 1 });
    expect(interpretImport(409, envelope("ERROR", { ignored: 2 }), 2)).toMatchObject({ ok: false, error: "Import failed" });
    expect(interpretImport(400, null, 2)).toMatchObject({ ok: false, error: "DHIS2 rejected the request (400)" });
  });
});
