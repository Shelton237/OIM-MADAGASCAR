import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { aiPayloadLogs, auditEvents } from "@mdp/db";
import { reportParametersSchema } from "@mdp/shared";
import {
  assertAggregateOnly,
  buildAiPayload,
  createReport,
  getRun,
  listDrafts,
  listRuns,
  previewPayload,
  getReport,
  processNextReportRun,
  putProvider,
  requestDrafts,
  requestRun,
  reviewDraft,
  setAiSettings,
  setProjectAi,
  uploadTemplate,
  providerView,
  getProvider,
  isAiEnabled,
  type AiClient,
} from "../src";
import { describeDb, rawQuery, useWorld } from "./db-helpers";
import { docxText, makeDocx, PERIOD, sampleValues } from "./fixtures";

const API_KEY = "sk-synthetic-key-000000001234";
const params = reportParametersSchema.parse({ period: PERIOD });

class FakeAi implements AiClient {
  requests: unknown[] = [];
  fail = false;
  async complete(req: Parameters<AiClient["complete"]>[0]) {
    this.requests.push(req);
    if (this.fail) throw new Error("boom");
    return JSON.stringify({ summary: "Arrivals were 1 234,5 this week." });
  }
}

describeDb("report versions and AI narrative", () => {
  const world = useWorld("XB");

  async function newReport(w = world()) {
    const tpl = await uploadTemplate(w.db, w.admin, {
      name: `Weekly ${Math.random()}`,
      fileName: "weekly.docx",
      content: makeDocx(["{report.title} v{report.version}", "Arrivals {ind.arrivals}", "{ai.summary}", "{data.notice}"]),
    });
    return { tpl, report: await createReport(w.db, w.analyst, { projectId: w.projectId, templateId: tpl.id, title: "Weekly flows", parameters: params }) };
  }

  it("uploads a template, lists its named fields and versions re-uploads", async () => {
    const w = world();
    const name = `Versioned ${Math.random()}`;
    const content = makeDocx(["{ind.arrivals} {ai.summary}"]);
    const a = await uploadTemplate(w.db, w.admin, { name, fileName: "a.docx", content });
    const b = await uploadTemplate(w.db, w.admin, { name, fileName: "a.docx", content });
    expect([a.version, b.version]).toEqual([1, 2]);
    expect((a.placeholders as { name: string }[]).map((p) => p.name)).toEqual(["ai.summary", "ind.arrivals"]);
    await expect(uploadTemplate(w.db, w.admin, { name: "x", fileName: "macro.docm", content })).rejects.toMatchObject({ code: "unsupported_format" });
  });

  it("keeps every version with parameters and data state; two generations are identical (R-RP-3, R-RP-8)", async () => {
    const w = world();
    const { report } = await newReport();
    await requestRun(w.db, w.analyst, report.id, {});
    await new Promise((r) => setTimeout(r, 1100));
    await requestRun(w.db, w.analyst, report.id, {});
    expect(await processNextReportRun(w.db)).not.toBeNull();
    expect(await processNextReportRun(w.db)).not.toBeNull();
    const runs = await listRuns(w.db, report.id);
    expect(runs.map((r) => r.versionNo)).toEqual([2, 1]);
    for (const r of runs) {
      expect(r.status).toBe("succeeded");
      expect(r.parameters).toMatchObject({ period: { label: "2026-W02" }, states: ["validated", "published"] });
      expect(r.dataState).toMatchObject({ provisional: false, dataAsOf: "2026-01-12T08:00:00.000Z", batchIds: ["batch-1"] });
    }
    const [v2, v1] = runs;
    const f1 = (await getRun(w.db, report.id, v1!.id)).file!;
    const f2 = (await getRun(w.db, report.id, v2!.id)).file!;
    // Same template, parameters and data: only the version number placeholder differs, so compare with the same text.
    expect(docxText(f1)).toContain("Weekly flows v1");
    expect(docxText(f2)).toContain("Weekly flows v2");
    expect(v1!.fileSha256).not.toBe(v2!.fileSha256);
    // Re-running the very same version inputs yields the same bytes.
    const { renderDocument, buildRenderModel } = await import("../src");
    const model = buildRenderModel({
      title: "Weekly flows", versionNo: 1, project: { name: "Test project", code: "x" }, parameters: params,
      result: await w.indicators.getValues({ states: params.states }), drafts: [], includePendingDrafts: false,
    });
    const tpl = makeDocx(["{report.title}"]);
    const a = await renderDocument("docx", tpl, model);
    const b = await renderDocument("docx", tpl, model);
    expect(a.file.equals(b.file)).toBe(true);
  });

  it("records provisional data in the version and in the file", async () => {
    const w = world();
    const { report } = await newReport();
    const provisional = reportParametersSchema.parse({ period: PERIOD, states: ["validated", "provisional"] });
    const run = await requestRun(w.db, w.analyst, report.id, { parameters: provisional });
    await processNextReportRun(w.db);
    const done = await getRun(w.db, report.id, run.id);
    expect(done.dataState).toMatchObject({ provisional: true });
    expect(docxText(done.file!)).toContain("provisoires");
    expect(JSON.stringify(done.warnings)).toContain("provisional_data");
  });

  it("AI is disabled by default and needs a provider (R-RP-5, R-RP-6)", async () => {
    const w = world();
    const { report } = await newReport();
    const row = await getReport(w.db, w.countryId, report.id);
    expect(await isAiEnabled(w.db, w.projectId)).toBe(false);
    await expect(previewPayload(w.db, row)).rejects.toMatchObject({ code: "ai_disabled" });
    await setProjectAi(w.db, w.admin, w.projectId, true);
    await expect(previewPayload(w.db, row)).rejects.toMatchObject({ code: "ai_not_configured" });
  });

  it("stores the provider key encrypted and never shows it", async () => {
    const w = world();
    const view = await putProvider(w.db, w.admin, { endpoint: "https://ai.example.test/v1/chat/completions", model: "model-x", protocol: "chat_completions", apiKey: API_KEY, timeoutSeconds: 30 });
    expect(JSON.stringify(view)).not.toContain(API_KEY);
    expect(view).toMatchObject({ configured: true, credentialsSet: true, credentialsHint: "1234" });
    const [raw] = await rawQuery<{ api_key_encrypted: string }>(w.db, sql`SELECT api_key_encrypted FROM ai_providers WHERE country_id = ${w.countryId}`);
    expect(raw!.api_key_encrypted).toMatch(/^v1:/);
    expect(raw!.api_key_encrypted).not.toContain(API_KEY);
    // Omitting apiKey keeps the stored one.
    await putProvider(w.db, w.admin, { endpoint: "https://ai.example.test/v1/chat/completions", model: "model-y", protocol: "chat_completions", timeoutSeconds: 30 });
    expect(providerView(await getProvider(w.db, w.countryId))).toMatchObject({ model: "model-y", credentialsSet: true });
    const audit = await w.db.select().from(auditEvents).where(eq(auditEvents.entityType, "ai_provider"));
    expect(JSON.stringify(audit)).not.toContain(API_KEY);
    await expect(putProvider(w.db, w.admin, { endpoint: "http://insecure.example.test/x", model: "m", protocol: "chat_completions", timeoutSeconds: 30 })).rejects.toMatchObject({ status: 422 });
  });

  it("sends aggregates only, logs the payload, creates drafts that stay out of files until reviewed (R-RP-4, R-RP-7)", async () => {
    const w = world();
    await setProjectAi(w.db, w.admin, w.projectId, true);
    await setAiSettings(w.db, w.analyst, w.projectId, true);
    await putProvider(w.db, w.admin, { endpoint: "https://ai.example.test/v1/chat/completions", model: "model-x", protocol: "chat_completions", apiKey: API_KEY, timeoutSeconds: 30 });
    const { report } = await newReport();
    const preview = await previewPayload(w.db, await getReport(w.db, w.countryId, report.id));
    expect(preview.sections).toEqual(["summary"]);
    expect(JSON.stringify(preview.payload)).toContain("Analamanga");

    const ai = new FakeAi();
    const out = await requestDrafts(w.db, w.analyst, report.id, {}, ai);
    expect(ai.requests).toHaveLength(1);
    const sent = ai.requests[0] as { payload: unknown; apiKey: string };
    expect(sent.apiKey).toBe(API_KEY); // decrypted only for the call
    expect(sent.payload).toEqual(preview.payload);
    expect(() => assertAggregateOnly(sent.payload)).not.toThrow();

    const [log] = await w.db.select().from(aiPayloadLogs).where(eq(aiPayloadLogs.id, out.payloadLogId));
    expect(log).toMatchObject({ status: "sent", model: "model-x", reportId: report.id });
    expect(log!.payload).toEqual(preview.payload);
    expect(log!.payloadSha256).toBe(preview.payloadSha256);
    const audit = await w.db.select().from(auditEvents).where(eq(auditEvents.entityId, out.payloadLogId));
    expect(audit[0]).toMatchObject({ action: "ai.payload.send" });
    expect(JSON.stringify(audit)).not.toContain(API_KEY);

    const draft = out.drafts[0]!;
    expect(draft).toMatchObject({ status: "pending", isDraft: true, sectionKey: "summary" });

    // Pending draft: not in the file.
    const r1 = await requestRun(w.db, w.analyst, report.id, {});
    await processNextReportRun(w.db);
    expect(docxText((await getRun(w.db, report.id, r1.id)).file!)).not.toContain("Arrivals were");
    // Explicit opt-in: inserted, marked as unreviewed.
    const r2 = await requestRun(w.db, w.analyst, report.id, { includePendingDrafts: true });
    await processNextReportRun(w.db);
    expect(docxText((await getRun(w.db, report.id, r2.id)).file!)).toContain("[Brouillon IA - à relire] Arrivals were");
    // Accepted: inserted, still marked as an AI draft.
    await reviewDraft(w.db, w.analyst, report.id, draft.id, { action: "accept" });
    const r3 = await requestRun(w.db, w.analyst, report.id, {});
    await processNextReportRun(w.db);
    const run3 = await getRun(w.db, report.id, r3.id);
    expect(docxText(run3.file!)).toContain("[Brouillon IA - relu] Arrivals were");
    expect(run3.aiDraftIds).toEqual([draft.id]);
    // Rejected: gone.
    await reviewDraft(w.db, w.analyst, report.id, draft.id, { action: "reject" });
    const r4 = await requestRun(w.db, w.analyst, report.id, {});
    await processNextReportRun(w.db);
    expect(docxText((await getRun(w.db, report.id, r4.id)).file!)).not.toContain("Arrivals were");
    expect((await listDrafts(w.db, report.id))[0]!.status).toBe("rejected");
  });

  it("a provider failure is logged and leaves the report generable without narration", async () => {
    const w = world();
    await setProjectAi(w.db, w.admin, w.projectId, true);
    await setAiSettings(w.db, w.analyst, w.projectId, true);
    const { report } = await newReport();
    const ai = new FakeAi();
    ai.fail = true;
    await expect(requestDrafts(w.db, w.analyst, report.id, {}, ai)).rejects.toMatchObject({ code: "ai_provider_error" });
    const logs = await w.db.select().from(aiPayloadLogs).where(eq(aiPayloadLogs.reportId, report.id));
    expect(logs[0]).toMatchObject({ status: "failed" });
    const run = await requestRun(w.db, w.analyst, report.id, {});
    await processNextReportRun(w.db);
    expect((await getRun(w.db, report.id, run.id)).status).toBe("succeeded");
  });
});

describe("AI payload restriction (R-RP-7)", () => {
  const result = { indicators: [{ code: "arrivals", label: "Arrivals", unit: "persons" }], values: sampleValues(), dataAsOf: "x", batchIds: [] };

  it("builds an aggregate-only payload", () => {
    const p = buildAiPayload({ parameters: params, result, sectionKeys: ["summary"] });
    expect(p.indicators[0]!.values.map((v) => v.geography)).toContain("TOTAL");
    expect(Object.keys(p).sort()).toEqual(["dataStates", "indicators", "kind", "locale", "period", "sections"]);
  });

  it("refuses payloads carrying anything else", () => {
    const p = buildAiPayload({ parameters: params, result, sectionKeys: ["summary"] }) as Record<string, unknown>;
    expect(() => assertAggregateOnly({ ...p, respondents: [{ name: "Jane Doe", phone: "+261000000" }] })).toThrow();
    const ind = (p.indicators as Record<string, unknown>[])[0]!;
    expect(() => assertAggregateOnly({ ...p, indicators: [{ ...ind, values: [{ geography: "x", value: 1, respondentName: "Jane" }] }] })).toThrow();
    expect(() => assertAggregateOnly({ ...p, indicators: [{ ...ind, label: "x".repeat(500) }] })).toThrow();
  });
});
