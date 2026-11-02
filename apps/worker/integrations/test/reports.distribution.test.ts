import { and, desc, eq, inArray, sql } from "drizzle-orm";
import PizZip from "pizzip";
import { beforeAll, expect, it } from "vitest";
import { aiPayloadLogs, auditEvents, datasets, memberships, reportAiDrafts, reportDeliveries, reportRuns, reports, updateWorkflowConfig } from "@mdp/db";
import { reportParametersSchema } from "@mdp/shared";
import {
  createReport,
  enqueueOnPublishReports,
  getDistribution,
  getReport,
  listDeliveries,
  putDistribution,
  registerProviders,
  requestDelivery,
  runIntegrationsOnce,
  uploadTemplate,
  verifyReportLink,
  type ExportDeps,
  type ReportMail,
  type ReportMailer,
} from "../src";
import { ctxOf, makeUser } from "../../../../packages/db/test/helpers";
import { describeDb, useWorld } from "./db-helpers";
import { docxText, FakeReportProvider, makeDocx, PERIOD } from "./fixtures";

class FakeMailer implements ReportMailer {
  sent: ReportMail[] = [];
  fail: Error | null = null;
  async send(mail: ReportMail): Promise<void> {
    if (this.fail) throw this.fail;
    this.sent.push(mail);
  }
}

const PDF_URL = "http://gotenberg:3000";
const ENV = { PDF_CONVERTER_URL: PDF_URL, SMTP_HOST: "smtp.example.test" };
const params = reportParametersSchema.parse({ period: PERIOD });
const SCHEDULE = { frequency: "weekly" as const, hour: 6, minute: 0, weekday: 1, periodType: "weekly" as const };
const at = (iso: string) => () => new Date(iso);

describeDb("scheduled reports and distribution by e-mail", () => {
  const world = useWorld("XE");
  const pdfCalls: { url: string; body: unknown }[] = [];
  const fetchPdf: ExportDeps["fetch"] = async (url, init) => {
    pdfCalls.push({ url, body: init?.body });
    return new Response(new Uint8Array(Buffer.from("%PDF-1.7 synthetic")), { status: 200, headers: { "content-type": "application/pdf" } });
  };

  beforeAll(async () => {
    registerProviders({ report: new FakeReportProvider() });
    // This suite exercises the explicit "provisional data" path of the distribution: the project must allow it (ADR-0025).
    const w = world();
    await updateWorkflowConfig(w.db, w.admin, w.projectId, { exportableStates: ["validated", "published"], reports: { requireValidated: false } });
    // The worker pass sends every queued delivery of the shared test database: drop those another suite left behind.
    await w.db.execute(sql`DELETE FROM report_deliveries WHERE report_id NOT IN (SELECT id FROM reports WHERE project_id = ${w.projectId}::uuid)`);
  });

  async function newReport(states = params.states, lines: string[] = []) {
    const w = world();
    const tpl = await uploadTemplate(w.db, w.admin, {
      name: `Bulletin ${Math.random()}`,
      fileName: "bulletin.docx",
      content: makeDocx(["{report.title} {period.label}", "Arrivals {ind.arrivals} ({ind.arrivals.delta_pct})", "{chart.line.arrivals}", "{#alerts}Alert: {alert_indicator} {alert_severity}{/alerts}", "{data.notice}", ...lines]),
    });
    const created = await createReport(w.db, w.analyst, { projectId: w.projectId, templateId: tpl.id, title: "Weekly flows", parameters: { ...params, states } });
    return getReport(w.db, w.countryId, created.id);
  }

  /** Each test starts with no other distribution of the project, so the worker passes only see its own report. */
  async function quiet() {
    const w = world();
    await w.db.update(reports).set({ distribution: null, nextRunAt: null, publishWatermark: null }).where(eq(reports.projectId, w.projectId));
  }

  const run = (now: string, mailer: ReportMailer | null) => runIntegrationsOnce(world().db, { fetch: fetchPdf, now: at(now) }, { mailer, pdfUrl: PDF_URL, env: ENV });

  it("checks the settings: validated data only, a trigger, recipients, the PDF service, the template of the other format", async () => {
    const w = world();
    const report = await newReport();
    const base = { enabled: true, schedule: SCHEDULE, onPublish: false, recipients: ["a@example.test"], formats: ["docx"], annexTemplateId: null };
    await expect(putDistribution(w.db, w.analyst, report, { ...base, schedule: null }, { env: ENV })).rejects.toMatchObject({ code: "trigger_required", status: 422 });
    await expect(putDistribution(w.db, w.analyst, report, { ...base, recipients: [] }, { env: ENV })).rejects.toMatchObject({ code: "recipients_required" });
    await expect(putDistribution(w.db, w.analyst, report, { ...base, recipients: ["Jane <jane@example.test>"] }, { env: ENV })).rejects.toThrow();
    await expect(putDistribution(w.db, w.analyst, report, { ...base, formats: ["docx", "pdf"] }, { env: {} })).rejects.toMatchObject({ code: "pdf_unavailable" });
    await expect(putDistribution(w.db, w.analyst, report, { ...base, formats: ["docx", "xlsx"] }, { env: ENV })).rejects.toMatchObject({ code: "annex_template_required" });
    const provisional = await newReport(["validated", "provisional"]);
    await expect(putDistribution(w.db, w.analyst, provisional, base, { env: ENV })).rejects.toMatchObject({ code: "provisional_not_allowed" });
    expect(await getDistribution(w.db, provisional, ENV)).toMatchObject({ eligible: false, provisional: true, capabilities: { pdf: true, mail: true } });
    await expect(putDistribution(w.db, w.analyst, report, { ...base, recipientUserIds: ["00000000-0000-4000-8000-000000000000"] }, { env: ENV })).rejects.toMatchObject({
      code: "unknown_recipient",
    });
    // A converter URL that would leave the internal network over plain http is not a PDF service.
    await expect(putDistribution(w.db, w.analyst, report, { ...base, formats: ["docx", "pdf"] }, { env: { ...ENV, PDF_CONVERTER_URL: "http://pdf.example.com" } })).rejects.toMatchObject({
      code: "pdf_unavailable",
    });

    const saved = await putDistribution(w.db, w.analyst, report, { ...base, recipients: ["A@Example.test", "a@example.test"] }, { now: at("2026-01-07T10:00:00Z"), env: ENV });
    expect(saved).toMatchObject({
      templateFormat: "docx",
      eligible: true,
      nextRunAt: "2026-01-12T06:00:00.000Z",
      distribution: { enabled: true, recipients: ["a@example.test"], formats: ["docx"], configuredBy: w.analyst.actor.id },
    });
    const [trail] = await w.db.select().from(auditEvents).where(and(eq(auditEvents.entityId, report.id), eq(auditEvents.action, "report.distribution.update")));
    expect(trail!.newValue).toMatchObject({ recipients: ["a@example.test"], nextRunAt: "2026-01-12T06:00:00.000Z" });
  });

  it("sends the bulletin of the last complete week once, with the Word file, its PDF copy and a chart, and audits it", async () => {
    const w = world();
    await quiet();
    const report = await newReport();
    await putDistribution(w.db, w.analyst, report, { enabled: true, schedule: SCHEDULE, onPublish: false, recipients: ["a@example.test", "b@example.test"], formats: ["docx", "pdf"], annexTemplateId: null }, { now: at("2026-01-07T10:00:00Z"), env: ENV });
    const mailer = new FakeMailer();
    // Not due yet.
    await run("2026-01-12T05:00:00Z", mailer);
    expect(await listDeliveries(w.db, report.id)).toHaveLength(0);
    // Due: one delivery for 2026-W02, generated and sent in the same pass.
    await run("2026-01-12T06:01:00Z", mailer);
    const [d] = await listDeliveries(w.db, report.id);
    expect(d).toMatchObject({ trigger: "scheduled", status: "sent", period: { start: "2026-01-05", end: "2026-01-11", label: "2026-W02" }, recipients: ["a@example.test", "b@example.test"], attempts: 1 });
    expect(d!.files.map((f) => f.format)).toEqual(["docx", "pdf"]);
    expect(mailer.sent).toHaveLength(1);
    const mail = mailer.sent[0]!;
    expect(mail.bcc).toEqual(["a@example.test", "b@example.test"]);
    expect(mail.subject).toBe("Weekly flows - 2026-W02");
    expect(mail.text).toContain("Base : lots validés et publiés");
    expect(mail.text).toContain("Données arrêtées au 2026-01-12.");
    expect(mail.attachments.map((a) => a.filename)).toEqual([expect.stringMatching(/\.docx$/), expect.stringMatching(/\.pdf$/)]);
    expect(mail.attachments[1]!.content.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdfCalls.at(-1)!.url).toBe(`${PDF_URL}/forms/libreoffice/convert`);
    expect(pdfCalls.at(-1)!.body).toBeInstanceOf(FormData);

    const docx = mail.attachments[0]!.content;
    expect(docxText(docx)).toContain("Weekly flows 2026-W02");
    expect(docxText(docx)).toContain("Alert: Arrivals Critique");
    expect(new PizZip(docx).file("word/charts/chart1.xml")).not.toBeNull();
    const [version] = await w.db.select().from(reportRuns).where(eq(reportRuns.deliveryId, d!.id));
    expect(version).toMatchObject({ status: "succeeded", pdfRequested: true, includePendingDrafts: false });
    expect(version!.pdfFileName).toMatch(/\.pdf$/);

    // The next pass does not send the same week again; the schedule moved to the next Monday.
    await run("2026-01-12T06:30:00Z", mailer);
    expect(mailer.sent).toHaveLength(1);
    const [fresh] = await w.db.select().from(reports).where(eq(reports.id, report.id));
    expect(fresh!.nextRunAt!.toISOString()).toBe("2026-01-19T06:00:00.000Z");
    const actions = (await w.db.select().from(auditEvents).where(eq(auditEvents.entityId, d!.id))).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["report.delivery.request", "report.generate.request", "report.delivery.sent"]));
    const [sent] = await w.db.select().from(auditEvents).where(and(eq(auditEvents.entityId, d!.id), eq(auditEvents.action, "report.delivery.sent")));
    expect(sent!.newValue).toMatchObject({ recipients: ["a@example.test", "b@example.test"], status: "sent" });
  });

  it("never sends provisional figures nor a period whose AI draft waits for review; a reviewed draft of the period is sent marked", async () => {
    const w = world();
    await quiet();
    const mailer = new FakeMailer();
    const config = { enabled: false, schedule: null, onPublish: false, recipients: ["a@example.test"], formats: ["docx"], annexTemplateId: null };

    // The report states changed after the request: the version is provisional, the delivery is held back.
    const a = await newReport();
    await putDistribution(w.db, w.analyst, a, config, { env: ENV });
    await requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, a.id), {}, ENV);
    await w.db.update(reports).set({ parameters: { ...params, states: ["validated", "provisional"] } }).where(eq(reports.id, a.id));
    await run("2026-01-12T08:00:00Z", mailer);
    expect((await listDeliveries(w.db, a.id))[0]).toMatchObject({ status: "blocked", reason: "provisional_data" });
    expect(mailer.sent).toHaveLength(0);

    // A pending AI draft written for this period blocks; once reviewed it is sent with its mark.
    const b = await newReport(params.states, ["{ai.summary}"]);
    await putDistribution(w.db, w.analyst, b, config, { env: ENV });
    const [log] = await w.db
      .insert(aiPayloadLogs)
      .values({ countryId: w.countryId, projectId: w.projectId, reportId: b.id, endpoint: "https://ai.example.test", model: "m", payload: { period: { start: PERIOD.start, end: PERIOD.end, label: PERIOD.label } }, payloadSha256: "x", status: "sent" })
      .returning();
    const [draft] = await w.db.insert(reportAiDrafts).values({ reportId: b.id, sectionKey: "summary", text: "Arrivals rose.", originalText: "Arrivals rose.", status: "pending", payloadLogId: log!.id, model: "m" }).returning();
    await requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, b.id), {}, ENV);
    await run("2026-01-12T08:00:00Z", mailer);
    expect((await listDeliveries(w.db, b.id))[0]).toMatchObject({ status: "blocked", reason: "ai_draft_not_reviewed" });
    expect(mailer.sent).toHaveLength(0);
    await w.db.update(reportAiDrafts).set({ status: "accepted" }).where(eq(reportAiDrafts.id, draft!.id));
    await requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, b.id), {}, ENV);
    await run("2026-01-12T08:00:00Z", mailer);
    expect((await listDeliveries(w.db, b.id))[0]).toMatchObject({ status: "sent", trigger: "manual" });
    expect(docxText(mailer.sent[0]!.attachments[0]!.content)).toContain("[Brouillon IA - relu] Arrivals rose.");

    // A reviewed draft written for another period never travels with this one.
    await w.db.update(aiPayloadLogs).set({ payload: { period: { start: "2025-12-29", end: "2026-01-04", label: "2026-W01" } } }).where(eq(aiPayloadLogs.id, log!.id));
    await requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, b.id), {}, ENV);
    await run("2026-01-12T08:00:00Z", mailer);
    expect(mailer.sent).toHaveLength(2);
    expect(docxText(mailer.sent[1]!.attachments[0]!.content)).not.toContain("Arrivals rose.");
  });

  it("sends a Malagasy report with the file in Malagasy and the e-mail in French, naming the language (ADR-0030)", async () => {
    const w = world();
    await quiet();
    const report = await newReport();
    await w.db.update(reports).set({ parameters: { ...params, locale: "mg" } }).where(eq(reports.id, report.id));
    const mailer = new FakeMailer();
    await putDistribution(w.db, w.analyst, report, { enabled: false, schedule: null, onPublish: false, recipients: ["a@example.test"], formats: ["docx"], annexTemplateId: null }, { env: ENV });
    await requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, report.id), {}, ENV);
    await run("2026-01-12T08:00:00Z", mailer);
    expect((await listDeliveries(w.db, report.id))[0]).toMatchObject({ status: "sent", trigger: "manual" });
    const mail = mailer.sent[0]!;
    expect(mail.subject).toBe("Weekly flows - 2026-W02");
    expect(mail.text).toContain("Veuillez trouver ci-joint");
    expect(mail.text).toContain("Langue du document : malagasy.");
    expect(docxText(mail.attachments[0]!.content)).toContain("Alert: Arrivals Mafy");
  });

  it("holds back an automatic send when its author lost the right to distribute", async () => {
    const w = world();
    await quiet();
    const author = await makeUser(w.db, w.countryId, { roles: [{ role: "country_analyst", projectId: w.projectId }] });
    const report = await newReport();
    await putDistribution(w.db, ctxOf(author.user), report, { enabled: true, schedule: SCHEDULE, onPublish: false, recipients: ["a@example.test"], formats: ["docx"], annexTemplateId: null }, { now: at("2026-01-07T10:00:00Z"), env: ENV });
    await w.db.delete(memberships).where(eq(memberships.userId, author.user.id));
    const mailer = new FakeMailer();
    await run("2026-01-12T06:05:00Z", mailer);
    expect((await listDeliveries(w.db, report.id))[0]).toMatchObject({ status: "blocked", reason: "not_authorised" });
    expect(mailer.sent).toHaveLength(0);
  });

  it("retries an e-mail refused by the server twice, then gives up", async () => {
    const w = world();
    await quiet();
    const report = await newReport();
    await putDistribution(w.db, w.analyst, report, { enabled: false, schedule: null, onPublish: false, recipients: ["a@example.test"], formats: ["docx"], annexTemplateId: null }, { env: ENV });
    await requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, report.id), {}, ENV);
    const mailer = new FakeMailer();
    mailer.fail = new Error("451 try again later");
    await run("2026-01-12T09:00:00Z", mailer);
    expect((await listDeliveries(w.db, report.id))[0]).toMatchObject({ status: "retry_wait", reason: "mail_error", attempts: 1 });
    await run("2026-01-12T09:00:30Z", mailer);
    expect((await listDeliveries(w.db, report.id))[0]).toMatchObject({ status: "retry_wait", attempts: 1 });
    await run("2026-01-12T09:01:01Z", mailer);
    expect((await listDeliveries(w.db, report.id))[0]).toMatchObject({ status: "retry_wait", attempts: 2 });
    await run("2026-01-12T09:07:00Z", mailer);
    expect((await listDeliveries(w.db, report.id))[0]).toMatchObject({ status: "failed", reason: "mail_error", attempts: 3, error: "451 try again later" });
  });

  it("sends the period of each batch published after the trigger was switched on, once", async () => {
    const w = world();
    await quiet();
    const report = await newReport();
    await putDistribution(w.db, w.analyst, report, { enabled: true, schedule: null, onPublish: true, recipients: ["a@example.test"], formats: ["docx"], annexTemplateId: null }, { now: at("2026-02-01T00:00:00Z"), env: ENV });
    const batch = (code: string, changed: string, start: string | null) => ({
      countryId: w.countryId,
      projectId: w.projectId,
      code: `${code}-${Math.random().toString(36).slice(2, 8)}`,
      name: code,
      state: "published" as const,
      stateChangedAt: new Date(changed),
      periodStart: start,
      periodEnd: start ? "2026-02-08" : null,
      periodLabel: start ? "2026-W06" : null,
    });
    // Published before the trigger was switched on: ignored. Two batches of the same week: one e-mail.
    await w.db.insert(datasets).values([batch("old", "2026-01-31T12:00:00Z", "2026-02-02"), batch("w06a", "2026-02-09T08:00:00Z", "2026-02-02"), batch("w06b", "2026-02-09T09:00:00Z", "2026-02-02")]);
    const mailer = new FakeMailer();
    await run("2026-02-09T10:00:00Z", mailer);
    await run("2026-02-09T10:05:00Z", mailer);
    const list = await listDeliveries(w.db, report.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ trigger: "on_publish", status: "sent", period: { start: "2026-02-02", end: "2026-02-08", label: "2026-W06" } });
    expect(mailer.sent).toHaveLength(1);
    // The workflow may also call the trigger directly: same period, nothing new.
    expect(await enqueueOnPublishReports(w.db, { projectId: w.projectId, period: { start: "2026-02-02", end: "2026-02-08", label: "2026-W06", type: "custom" } })).toEqual([]);
  });

  it("asks for saved recipients and a mail server before a manual send", async () => {
    const w = world();
    await quiet();
    const report = await newReport();
    await expect(requestDelivery(w.db, w.analyst, report, {}, ENV)).rejects.toMatchObject({ code: "distribution_not_configured", status: 409 });
    await putDistribution(w.db, w.analyst, report, { enabled: false, schedule: null, onPublish: false, recipients: ["a@example.test"], formats: ["docx"], annexTemplateId: null }, { env: ENV });
    await expect(requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, report.id), {}, {})).rejects.toMatchObject({ code: "mail_not_configured" });
    // No SMTP in the worker: the delivery fails with a clear reason, nothing is lost.
    await requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, report.id), {}, ENV);
    await run("2026-01-12T10:00:00Z", null);
    const [d] = await w.db.select().from(reportDeliveries).where(eq(reportDeliveries.reportId, report.id)).orderBy(desc(reportDeliveries.createdAt));
    expect(d).toMatchObject({ status: "failed", reason: "mail_not_configured" });
    const versions = await w.db.select({ id: reportRuns.id }).from(reportRuns).where(inArray(reportRuns.id, d!.runIds));
    expect(versions).toHaveLength(1);
    expect((await w.db.execute(sql`SELECT count(*)::int AS n FROM report_deliveries WHERE report_id = ${report.id}`)).rows[0]).toEqual({ n: 1 });
  });

  it("sends provisional figures only when the distribution explicitly allows it, with a warning, and audits the choice", async () => {
    const w = world();
    await quiet();
    const report = await newReport(["validated", "provisional"]);
    const saved = await putDistribution(
      w.db,
      w.analyst,
      report,
      { enabled: false, schedule: null, onPublish: false, recipients: ["a@example.test"], formats: ["docx"], annexTemplateId: null, allowProvisional: true },
      { env: ENV },
    );
    expect(saved).toMatchObject({ provisional: true, distribution: { allowProvisional: true } });
    const [trail] = await w.db.select().from(auditEvents).where(and(eq(auditEvents.entityId, report.id), eq(auditEvents.action, "report.distribution.update")));
    expect(trail!.newValue).toMatchObject({ allowProvisional: true });
    await requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, report.id), {}, ENV);
    const mailer = new FakeMailer();
    await run("2026-01-12T11:00:00Z", mailer);
    expect((await listDeliveries(w.db, report.id))[0]).toMatchObject({ status: "sent" });
    const mail = mailer.sent[0]!;
    expect(mail.text).toContain("ATTENTION : ce rapport inclut des données provisoires");
    expect(mail.text).toContain("Base : tous les lots, y compris provisoires");
    expect(docxText(mail.attachments[0]!.content)).toContain("Données provisoires : ce document inclut des données non encore validées.");

    // Switching the permission off again holds the next send back.
    await putDistribution(w.db, w.analyst, await getReport(w.db, w.countryId, report.id), { enabled: false, schedule: null, onPublish: false, recipients: ["a@example.test"], formats: ["docx"], annexTemplateId: null, allowProvisional: true }, { env: ENV });
    await requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, report.id), {}, ENV);
    await w.db.update(reports).set({ distribution: sql`jsonb_set(${reports.distribution}, '{allowProvisional}', 'false'::jsonb)` }).where(eq(reports.id, report.id));
    await run("2026-01-12T11:05:00Z", mailer);
    expect((await listDeliveries(w.db, report.id))[0]).toMatchObject({ status: "blocked", reason: "provisional_data" });
    expect(mailer.sent).toHaveLength(1);
  });

  it("sends platform users who can read the project, and replaces attachments that are too large by signed links", async () => {
    const w = world();
    await quiet();
    const reader = await makeUser(w.db, w.countryId, { roles: [{ role: "country_analyst", projectId: w.projectId }] });
    const outsider = await makeUser(w.db, w.countryId);
    const report = await newReport();
    await putDistribution(
      w.db,
      w.analyst,
      report,
      { enabled: false, schedule: null, onPublish: false, recipients: ["a@example.test"], recipientUserIds: [reader.user.id, outsider.user.id], formats: ["docx"], annexTemplateId: null },
      { env: ENV },
    );
    await requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, report.id), {}, ENV);
    const secret = "s".repeat(40);
    const env = { ...ENV, REPORT_MAIL_ATTACH_MAX_MB: "0.001", APP_BASE_URL: "https://mdp.example.test", SECRET_KEY: secret, REPORT_LINK_TTL_HOURS: "48" };
    const mailer = new FakeMailer();
    await runIntegrationsOnce(world().db, { fetch: fetchPdf, now: at("2026-01-12T12:00:00Z") }, { mailer, pdfUrl: PDF_URL, env });
    const [d] = await listDeliveries(w.db, report.id);
    expect(d).toMatchObject({ status: "sent" });
    // The user without access to the project is left out; addresses are those of the e-mail actually sent.
    expect(d!.recipients).toEqual(["a@example.test", reader.user.email.toLowerCase()]);
    const mail = mailer.sent[0]!;
    expect(mail.bcc).toEqual(["a@example.test", reader.user.email.toLowerCase()]);
    expect(mail.attachments).toEqual([]);
    expect(mail.text).toContain("valables jusqu'au 2026-01-14");
    const link = /https:\/\/mdp\.example\.test\/api\/integrations\/report-files\/([0-9a-f-]+)\/docx\?exp=(\d+)&sig=([\w-]+)/.exec(mail.text);
    expect(link).not.toBeNull();
    expect(verifyReportLink({ runId: link![1]!, format: "docx", exp: link![2]!, sig: link![3]! }, new Date("2026-01-13T00:00:00Z"), secret)).toEqual({ ok: true });
    expect(verifyReportLink({ runId: link![1]!, format: "docx", exp: link![2]!, sig: link![3]! }, new Date("2026-01-15T00:00:00Z"), secret)).toEqual({ ok: false, reason: "expired" });
    const [sent] = await w.db.select().from(auditEvents).where(and(eq(auditEvents.entityId, d!.id), eq(auditEvents.action, "report.delivery.sent")));
    expect(sent!.newValue).toMatchObject({ delivery: "links" });

    // Without APP_BASE_URL no link can be built: the delivery fails with its reason, nothing is sent.
    await requestDelivery(w.db, w.analyst, await getReport(w.db, w.countryId, report.id), {}, ENV);
    await runIntegrationsOnce(world().db, { fetch: fetchPdf, now: at("2026-01-12T12:05:00Z") }, { mailer, pdfUrl: PDF_URL, env: { ...env, APP_BASE_URL: "" } });
    expect((await listDeliveries(w.db, report.id))[0]).toMatchObject({ status: "failed", reason: "attachment_too_large" });
    expect(mailer.sent).toHaveLength(1);
  });
});
