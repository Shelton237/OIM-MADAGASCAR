import { describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { auditEvents, login, reportRuns } from "@mdp/db";
import { reportParametersSchema } from "@mdp/shared";
import { makeProject, makeUser, strongPassword } from "../../../../packages/db/test/helpers";
import { describeDb, useWorld } from "./db-helpers";
import { docxText, makeDocx, PERIOD } from "./fixtures";
import { createReport, processNextReportRun, reportLinkUrl, requestRun, uploadTemplate } from "../src";

const ORIGIN = "http://localhost:3000";
const LOGIN_OPTS = { rateLimitMax: 100, rateLimitWindowSeconds: 60 };

type Handler = (req: Request, ctx?: { params: Promise<Record<string, string>> }) => Promise<Response>;

describeDb("integrations HTTP routes: session, permissions, secrets", () => {
  const world = useWorld("XC");

  async function cookieFor(roles: { role: "country_analyst" | "hq_reviewer" | "administrator"; projectId?: string }[]) {
    const w = world();
    const password = strongPassword();
    const u = await makeUser(w.db, w.countryId, { password, roles });
    const res = await login(w.db, { email: u.email, password }, LOGIN_OPTS, {});
    return { cookie: `mdp_session=${encodeURIComponent(res.token)}`, user: u.user };
  }
  const call = (h: Handler, method: string, cookie: string | null, body?: unknown, params: Record<string, string> = {}, query = "") =>
    h(
      new Request(`${ORIGIN}/api/integrations/x${query}`, {
        method,
        headers: { ...(cookie ? { cookie } : {}), origin: ORIGIN, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { params: Promise.resolve(params) },
    );

  it("requires a session and enforces can() on every area", async () => {
    const w = world();
    const targets = (await import("../../../web/app/api/(integrations)/integrations/export-targets/route")) as unknown as Record<string, Handler>;
    const jobs = (await import("../../../web/app/api/(integrations)/integrations/export-jobs/route")) as unknown as Record<string, Handler>;
    const provider = (await import("../../../web/app/api/(integrations)/integrations/ai/provider/route")) as unknown as Record<string, Handler>;
    const projectAi = (await import("../../../web/app/api/(integrations)/integrations/projects/[projectId]/ai/route")) as unknown as Record<string, Handler>;

    expect((await call(targets.GET!, "GET", null)).status).toBe(401);

    const reviewer = await cookieFor([{ role: "hq_reviewer", projectId: w.projectId }]);
    const analyst = await cookieFor([{ role: "country_analyst", projectId: w.projectId }]);
    const admin = await cookieFor([{ role: "administrator" }]);

    // Only administrators manage connectors and the AI provider (global actions).
    expect((await call(targets.POST!, "POST", analyst.cookie, { name: "t", kind: "flatfile" })).status).toBe(403);
    expect((await call(provider.GET!, "GET", analyst.cookie)).status).toBe(403);
    expect((await call(projectAi.PUT!, "PUT", analyst.cookie, { enabled: true }, { projectId: w.projectId })).status).toBe(403);
    // The reviewer holds no export:run: 404 (project readable) or 403, never data.
    const refused = await call(jobs.POST!, "POST", reviewer.cookie, { targetId: crypto.randomUUID(), projectId: w.projectId, period: PERIOD });
    expect(refused.status).toBe(403);

    // CSRF: a cross-origin write is rejected before anything else.
    const cross = await jobs.POST!(new Request(`${ORIGIN}/x`, { method: "POST", headers: { cookie: admin.cookie, origin: "https://evil.example" }, body: "{}" }));
    expect(cross.status).toBe(403);

    // Administrator creates a target: the secret is accepted but never echoed.
    const created = await call(targets.POST!, "POST", admin.cookie, {
      name: `route-target-${Date.now()}`,
      kind: "dhis2",
      config: { baseUrl: "https://dhis2.example.test", username: "svc" },
      secret: "route-secret-value-0001",
    });
    expect(created.status).toBe(201);
    const text = await created.text();
    expect(text).not.toContain("route-secret-value-0001");
    expect(JSON.parse(text)).toMatchObject({ secretSet: true, secretHint: "0001", liveEnabled: false });

    const list = await call(targets.GET!, "GET", admin.cookie);
    expect(await list.text()).not.toContain("route-secret-value-0001");

    // Analysts see targets only through export:run on their projects; dry-run job is accepted, live refused.
    const id = JSON.parse(text).id as string;
    const dry = await call(jobs.POST!, "POST", analyst.cookie, { targetId: id, projectId: w.projectId, period: PERIOD, mode: "dry_run" });
    expect(dry.status).toBe(202);
    const live = await call(jobs.POST!, "POST", analyst.cookie, { targetId: id, projectId: w.projectId, period: PERIOD, mode: "live" });
    expect(live.status).toBe(409);
    expect((await live.json()).error.code).toBe("live_disabled");
    const bad = await call(jobs.POST!, "POST", analyst.cookie, { targetId: id, projectId: w.projectId, period: PERIOD, mode: "dry_run", states: ["provisional"] });
    expect(bad.status).toBe(422);
    expect((await bad.json()).error.code).toBe("state_not_exportable");
  });

  it("lists the versions of every report, all projects together, limited to the projects whose data the caller reads", async () => {
    const w = world();
    const other = await makeProject(w.db, w.countryId);
    const tpl = await uploadTemplate(w.db, w.admin, { name: `All ${Math.random()}`, fileName: "all.docx", content: makeDocx(["{report.title}"]) });
    const parameters = reportParametersSchema.parse({ period: PERIOD });
    const mine = await createReport(w.db, w.admin, { projectId: w.projectId, templateId: tpl.id, title: "Mine", parameters });
    const theirs = await createReport(w.db, w.admin, { projectId: other.id, templateId: tpl.id, title: "Theirs", parameters });
    const mineRun = await requestRun(w.db, w.admin, mine.id, {});
    const theirsRun = await requestRun(w.db, w.admin, theirs.id, {});
    while (await processNextReportRun(w.db)) {
      // every queued version gets its file
    }

    const all = (await import("../../../web/app/api/(integrations)/integrations/report-runs/route")) as unknown as Record<string, Handler>;
    expect((await call(all.GET!, "GET", null)).status).toBe(401);

    type Item = { id: string; projectId: string; projectName: string; reportTitle: string; author: string | null; files: { format: string; name: string }[]; parameters: { templateName?: string } };
    const admin = await cookieFor([{ role: "administrator" }]);
    const seenByAdmin = (await (await call(all.GET!, "GET", admin.cookie, undefined, {}, "?limit=200")).json()) as { items: Item[]; total: number };
    const a = seenByAdmin.items.find((i) => i.id === mineRun.id)!;
    const b = seenByAdmin.items.find((i) => i.id === theirsRun.id)!;
    expect(a).toMatchObject({ projectId: w.projectId, reportTitle: "Mine", parameters: { templateName: tpl.name }, files: [{ format: "docx", name: expect.stringMatching(/\.docx$/) }] });
    expect(b).toMatchObject({ projectId: other.id, projectName: other.name, reportTitle: "Theirs" });
    expect(a.author).toEqual(expect.any(String));
    // Most recent first; the files themselves never travel in the list.
    expect(seenByAdmin.items.findIndex((i) => i.id === theirsRun.id)).toBeLessThan(seenByAdmin.items.findIndex((i) => i.id === mineRun.id));
    expect(a).not.toHaveProperty("file");
    expect(a).not.toHaveProperty("pdfFile");
    expect(seenByAdmin.total).toBeGreaterThanOrEqual(2);

    const paged = (await (await call(all.GET!, "GET", admin.cookie, undefined, {}, "?limit=1")).json()) as { items: Item[]; total: number };
    expect(paged.items).toHaveLength(1);
    expect(paged.total).toBe(seenByAdmin.total);

    // An analyst of one project sees that project only; a user without any project sees nothing.
    const analyst = await cookieFor([{ role: "country_analyst", projectId: w.projectId }]);
    const seenByAnalyst = (await (await call(all.GET!, "GET", analyst.cookie, undefined, {}, "?limit=200")).json()) as { items: Item[]; total: number };
    expect(seenByAnalyst.items.map((i) => i.id)).toContain(mineRun.id);
    expect(seenByAnalyst.items.every((i) => i.projectId === w.projectId)).toBe(true);
    const outsider = await cookieFor([{ role: "country_analyst", projectId: other.id }]);
    const seenByOutsider = (await (await call(all.GET!, "GET", outsider.cookie, undefined, {}, "?limit=200")).json()) as { items: Item[]; total: number };
    expect(seenByOutsider.items.map((i) => i.id)).toEqual([theirsRun.id]);
    expect(seenByOutsider.total).toBe(1);
  });

  it("serves the Reports screen: templates, create, generate (runs), history, sections and download by version id", async () => {
    const w = world();
    const analyst = await cookieFor([{ role: "country_analyst", projectId: w.projectId }]);
    const tpl = await uploadTemplate(w.db, w.admin, {
      name: `Screen ${Math.random()}`,
      fileName: "screen.docx",
      content: makeDocx(["{report.title}", "Arrivals {ind.arrivals} {ind.arrivals.label}", "{ai.summary}"]),
    });
    const templates = (await import("../../../web/app/api/(integrations)/integrations/report-templates/route")) as unknown as Record<string, Handler>;
    const reports = (await import("../../../web/app/api/(integrations)/integrations/reports/route")) as unknown as Record<string, Handler>;
    const runs = (await import("../../../web/app/api/(integrations)/integrations/reports/[id]/runs/route")) as unknown as Record<string, Handler>;
    const sections = (await import("../../../web/app/api/(integrations)/integrations/reports/[id]/sections/route")) as unknown as Record<string, Handler>;
    const download = (await import("../../../web/app/api/(integrations)/integrations/report-runs/[id]/download/route")) as unknown as Record<string, Handler>;

    const listed = await (await call(templates.GET!, "GET", analyst.cookie, undefined, {}, `?projectId=${w.projectId}`)).json();
    const mine = listed.items.find((t: { id: string }) => t.id === tpl.id);
    expect(mine.placeholders).toEqual(
      expect.arrayContaining([
        { key: "ind.arrivals", title: "ind.arrivals", kind: "generated" },
        { key: "ai.summary", title: "ai.summary", kind: "manual" },
      ]),
    );

    const parameters = { period: PERIOD, states: ["validated", "published"], locale: "fr" };
    const created = await call(reports.POST!, "POST", analyst.cookie, { projectId: w.projectId, templateId: tpl.id, title: "Screen report", parameters });
    expect(created.status).toBe(201);
    const reportId = (await created.json()).id as string;

    const queued = await call(runs.POST!, "POST", analyst.cookie, { parameters }, { id: reportId });
    expect(queued.status).toBe(202);
    expect(await queued.json()).toMatchObject({ status: "queued", files: [] });
    expect(await processNextReportRun(w.db)).not.toBeNull();

    const history = await (await call(runs.GET!, "GET", analyst.cookie, undefined, { id: reportId })).json();
    expect(history.items).toHaveLength(1);
    const run = history.items[0];
    expect(run).toMatchObject({ status: "succeeded", reportId, parameters: { templateName: tpl.name } });
    expect(run.files).toEqual([{ format: "docx", name: expect.stringMatching(/\.docx$/) }]);

    const secs = await (await call(sections.GET!, "GET", analyst.cookie, undefined, { id: reportId })).json();
    expect(secs.items.map((s: { key: string }) => s.key)).toEqual(expect.arrayContaining(["ind.arrivals", "ai.summary"]));
    expect(secs.items[0]).toMatchObject({ hasData: true });

    const file = await call(download.GET!, "GET", analyst.cookie, undefined, { id: run.id }, "?format=docx");
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toContain("wordprocessingml");
    expect(docxText(Buffer.from(await file.arrayBuffer()))).toContain("Screen report");
    expect((await call(download.GET!, "GET", analyst.cookie, undefined, { id: run.id }, "?format=xlsx")).status).toBe(404);
    expect((await call(download.GET!, "GET", null, undefined, { id: run.id })).status).toBe(401);
  });

  it("serves the structured preview, manual sections and the AI switch of the Reports screen", async () => {
    const w = world();
    const analyst = await cookieFor([{ role: "country_analyst", projectId: w.projectId }]);
    const tpl = await uploadTemplate(w.db, w.admin, { name: `Preview ${Math.random()}`, fileName: "p.docx", content: makeDocx(["{ind.arrivals}"]) });
    const reports = (await import("../../../web/app/api/(integrations)/integrations/reports/route")) as unknown as Record<string, Handler>;
    const preview = (await import("../../../web/app/api/(integrations)/integrations/reports/[id]/preview/route")) as unknown as Record<string, Handler>;
    const manual = (await import("../../../web/app/api/(integrations)/integrations/reports/[id]/sections/[s]/route")) as unknown as Record<string, Handler>;
    const review = (await import("../../../web/app/api/(integrations)/integrations/reports/[id]/sections/[s]/ai-draft/route")) as unknown as Record<string, Handler>;
    const aiSettings = (await import("../../../web/app/api/(integrations)/integrations/ai-settings/route")) as unknown as Record<string, Handler>;
    const aiPayload = (await import("../../../web/app/api/(integrations)/integrations/ai-payload/route")) as unknown as Record<string, Handler>;

    const parameters = { period: PERIOD, states: ["validated", "published"], locale: "fr" };
    const created = await call(reports.POST!, "POST", analyst.cookie, { projectId: w.projectId, templateId: tpl.id, title: "Preview report", parameters });
    const reportId = (await created.json()).id as string;

    // No layout in this project: a clear 404, not an empty page. Nothing can be saved or reviewed either.
    expect((await call(preview.GET!, "GET", analyst.cookie, undefined, { id: reportId }, "?section=overview")).status).toBe(404);
    expect((await call(manual.PUT!, "PUT", analyst.cookie, { body: "x" }, { id: reportId, s: "overview" })).status).toBe(404);
    expect((await call(review.PATCH!, "PATCH", analyst.cookie, { action: "accept" }, { id: reportId, s: "overview" })).status).toBe(404);
    expect((await call(preview.GET!, "GET", null, undefined, { id: reportId })).status).toBe(401);

    // AI is off by default, cannot be switched on before the administrator allowed it, and exposes no payload.
    const settings = await call(aiSettings.GET!, "GET", analyst.cookie, undefined, {}, `?projectId=${w.projectId}`);
    expect(await settings.json()).toMatchObject({ allowed: false, enabled: false });
    const on = await call(aiSettings.PUT!, "PUT", analyst.cookie, { projectId: w.projectId, enabled: true });
    expect(on.status).toBe(409);
    const payload = await call(aiPayload.POST!, "POST", analyst.cookie, { projectId: w.projectId, templateId: tpl.id, parameters });
    expect(payload.status).toBe(409);
    expect((await payload.json()).error.code).toBe("ai_disabled");
  });

  it("serves distribution, sendings, the field catalogue, the sample template and the template check, with rights", async () => {
    const w = world();
    const analyst = await cookieFor([{ role: "country_analyst", projectId: w.projectId }]);
    const reviewer = await cookieFor([{ role: "hq_reviewer", projectId: w.projectId }]);
    const tpl = await uploadTemplate(w.db, w.admin, { name: `Dist ${Math.random()}`, fileName: "d.docx", content: makeDocx(["{report.title} {ind.arrivals}"]) });
    const reports = (await import("../../../web/app/api/(integrations)/integrations/reports/route")) as unknown as Record<string, Handler>;
    const distribution = (await import("../../../web/app/api/(integrations)/integrations/reports/[id]/distribution/route")) as unknown as Record<string, Handler>;
    const deliveries = (await import("../../../web/app/api/(integrations)/integrations/reports/[id]/deliveries/route")) as unknown as Record<string, Handler>;
    const runs = (await import("../../../web/app/api/(integrations)/integrations/reports/[id]/runs/route")) as unknown as Record<string, Handler>;
    const settings = (await import("../../../web/app/api/(integrations)/integrations/report-settings/route")) as unknown as Record<string, Handler>;
    const catalog = (await import("../../../web/app/api/(integrations)/integrations/report-catalog/route")) as unknown as Record<string, Handler>;
    const sample = (await import("../../../web/app/api/(integrations)/integrations/report-catalog/sample/route")) as unknown as Record<string, Handler>;
    const validate = (await import("../../../web/app/api/(integrations)/integrations/report-templates/validate/route")) as unknown as Record<string, Handler>;
    vi.stubEnv("PDF_CONVERTER_URL", "");
    vi.stubEnv("SMTP_HOST", "");
    try {
      const parameters = { period: PERIOD, states: ["validated", "published"], locale: "fr" };
      const reportId = (await (await call(reports.POST!, "POST", analyst.cookie, { projectId: w.projectId, templateId: tpl.id, title: "Dist report", parameters })).json()).id as string;

      // Capabilities: no PDF service, no SMTP; a PDF version is refused clearly.
      expect(await (await call(settings.GET!, "GET", analyst.cookie, undefined, {}, `?projectId=${w.projectId}`)).json()).toMatchObject({ capabilities: { pdf: false, mail: false } });
      const pdf = await call(runs.POST!, "POST", analyst.cookie, { parameters, pdf: true }, { id: reportId });
      expect(pdf.status).toBe(409);
      expect((await pdf.json()).error.code).toBe("pdf_unavailable");

      // Reading needs project:read, writing report:publish (the reviewer has neither publish nor draft).
      const read = await call(distribution.GET!, "GET", reviewer.cookie, undefined, { id: reportId });
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ distribution: null, eligible: true, templateFormat: "docx" });
      const body = { enabled: false, schedule: null, onPublish: false, recipients: ["a@example.test"], formats: ["docx"], annexTemplateId: null };
      expect((await call(distribution.PUT!, "PUT", reviewer.cookie, body, { id: reportId })).status).toBe(403);
      expect((await call(distribution.PUT!, "PUT", analyst.cookie, { ...body, recipients: ["not an address"] }, { id: reportId })).status).toBe(422);
      const saved = await call(distribution.PUT!, "PUT", analyst.cookie, body, { id: reportId });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ distribution: { recipients: ["a@example.test"], formats: ["docx"] } });

      // Sending needs SMTP; then it is accepted (202) and listed.
      const refused = await call(deliveries.POST!, "POST", analyst.cookie, {}, { id: reportId });
      expect(refused.status).toBe(409);
      expect((await refused.json()).error.code).toBe("mail_not_configured");
      vi.stubEnv("SMTP_HOST", "smtp.example.test");
      expect((await call(deliveries.POST!, "POST", reviewer.cookie, {}, { id: reportId })).status).toBe(403);
      const sent = await call(deliveries.POST!, "POST", analyst.cookie, {}, { id: reportId });
      expect(sent.status).toBe(202);
      expect(await sent.json()).toMatchObject({ trigger: "manual", status: "queued", recipients: ["a@example.test"], period: { label: PERIOD.label } });
      const listed = await (await call(deliveries.GET!, "GET", reviewer.cookie, undefined, { id: reportId })).json();
      expect(listed.items).toHaveLength(1);

      // Catalogue and sample template (no indicator list registered here: only the general fields are checked).
      const cat = await (await call(catalog.GET!, "GET", analyst.cookie, undefined, {}, `?projectId=${w.projectId}&locale=en`)).json();
      expect(cat).toMatchObject({ locale: "en", indicatorsKnown: false });
      expect(cat.groups.find((g: { key: string }) => g.key === "meta").items).toEqual(expect.arrayContaining([{ tag: "project.name", snippet: "{project.name}", label: "Project name" }]));
      // Malagasy catalogue and sample (ADR-0030): descriptions, file name and document language follow the locale.
      const mg = await (await call(catalog.GET!, "GET", analyst.cookie, undefined, {}, `?projectId=${w.projectId}&locale=mg`)).json();
      expect(mg).toMatchObject({ locale: "mg" });
      expect(mg.groups.find((g: { key: string }) => g.key === "meta").items).toEqual(expect.arrayContaining([{ tag: "project.name", snippet: "{project.name}", label: "Anaran'ny tetikasa" }]));
      const mgFile = await call(sample.GET!, "GET", analyst.cookie, undefined, {}, `?projectId=${w.projectId}&locale=mg&format=pptx`);
      expect(mgFile.status).toBe(200);
      expect(mgFile.headers.get("content-disposition")).toContain("modely-ohatra-");
      expect((await call(catalog.GET!, "GET", analyst.cookie, undefined, {}, `?projectId=${w.projectId}&locale=de`)).status).toBe(422);
      const file = await call(sample.GET!, "GET", analyst.cookie, undefined, {}, `?projectId=${w.projectId}`);
      expect(file.status).toBe(200);
      expect(file.headers.get("content-type")).toContain("wordprocessingml");
      expect(docxText(Buffer.from(await file.arrayBuffer()))).toContain("{project.name}");
      expect((await call(sample.GET!, "GET", null, undefined, {}, `?projectId=${w.projectId}`)).status).toBe(401);

      // Dry run of a template: report:draft on the project, nothing stored.
      const check = (cookie: string) => {
        const form = new FormData();
        form.append("projectId", w.projectId);
        form.append("file", new Blob([new Uint8Array(makeDocx(["{ind.arrivals} {chart.pie.a+a} {mystery}"]))]), "check.docx");
        return validate.POST!(new Request(`${ORIGIN}/api/integrations/x`, { method: "POST", headers: { cookie, origin: ORIGIN }, body: form }));
      };
      expect((await check(reviewer.cookie)).status).toBe(403);
      const checked = await (await check(analyst.cookie)).json();
      expect(checked).toMatchObject({ format: "docx", ok: false });
      expect(checked.issues).toEqual([
        { name: "chart.pie.a+a", reason: "invalid_chart", detail: "duplicate_series" },
        { name: "mystery", reason: "unknown_syntax" },
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("serves a file through a signed link without a session, until it expires, and audits the download", async () => {
    const w = world();
    const secret = "r".repeat(40);
    vi.stubEnv("SECRET_KEY", secret);
    try {
      const files = (await import("../../../web/app/api/(integrations)/integrations/report-files/[runId]/[format]/route")) as unknown as Record<string, Handler>;
      const tpl = await uploadTemplate(w.db, w.admin, { name: `Link ${Math.random()}`, fileName: "l.docx", content: makeDocx(["{report.title}"]) });
      const report = await createReport(w.db, w.analyst, { projectId: w.projectId, templateId: tpl.id, title: "Linked", parameters: { period: PERIOD, states: ["validated", "published"], locale: "fr" } });
      const content = Buffer.from("PK synthetic docx");
      const [run] = await w.db
        .insert(reportRuns)
        .values({ reportId: report.id, versionNo: 1, templateId: tpl.id, templateSha256: tpl.sha256, parameters: report.parameters, status: "succeeded", file: content, fileName: "linked-v1.docx", fileSha256: "x", fileSize: content.length })
        .returning();
      const get = (url: string, format = "docx") => {
        const u = new URL(url);
        return files.GET!(new Request(`${ORIGIN}${u.pathname}${u.search}`), { params: Promise.resolve({ runId: run!.id, format }) });
      };
      const valid = reportLinkUrl(ORIGIN, { runId: run!.id, format: "docx", expiresAt: new Date(Date.now() + 3_600_000) }, secret);
      const ok = await get(valid);
      expect(ok.status).toBe(200);
      expect(Buffer.from(await ok.arrayBuffer()).equals(content)).toBe(true);
      expect(ok.headers.get("content-disposition")).toContain("linked-v1.docx");
      const [trail] = await w.db.select().from(auditEvents).where(and(eq(auditEvents.entityId, run!.id), eq(auditEvents.action, "report.download.link")));
      expect(trail).toMatchObject({ actorId: null, projectId: w.projectId });

      // Wrong format for the same signature, tampered signature, expired link, no PDF copy.
      expect((await get(valid, "pdf")).status).toBe(404);
      expect((await get(valid.replace(/sig=[\w-]{4}/, "sig=AAAA"))).status).toBe(404);
      expect((await get(reportLinkUrl(ORIGIN, { runId: run!.id, format: "docx", expiresAt: new Date(Date.now() - 1000) }, secret))).status).toBe(410);
      expect((await get(reportLinkUrl(ORIGIN, { runId: run!.id, format: "pdf", expiresAt: new Date(Date.now() + 3_600_000) }, secret), "pdf")).status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("configures the AI provider (write-only key bound to its origin), tests it and sets the project context", async () => {
    const w = world();
    const admin = await cookieFor([{ role: "administrator" }]);
    const analyst = await cookieFor([{ role: "country_analyst", projectId: w.projectId }]);
    const provider = (await import("../../../web/app/api/(integrations)/integrations/ai/provider/route")) as unknown as Record<string, Handler>;
    const test = (await import("../../../web/app/api/(integrations)/integrations/ai/provider/test/route")) as unknown as Record<string, Handler>;
    const projectAi = (await import("../../../web/app/api/(integrations)/integrations/projects/[projectId]/ai/route")) as unknown as Record<string, Handler>;
    const KEY = "sk-route-synthetic-key-00004321";

    const put = await call(provider.PUT!, "PUT", admin.cookie, { endpoint: "https://res-mdp.openai.azure.com", model: "gpt4o-reports", protocol: "azure_openai", apiVersion: "2024-10-21", apiKey: KEY });
    expect(put.status).toBe(200);
    const putText = await put.text();
    expect(putText).not.toContain(KEY);
    expect(JSON.parse(putText)).toMatchObject({ protocol: "azure_openai", apiVersion: "2024-10-21", maxOutputTokens: 2000, temperature: 0.2, credentialsSet: true, credentialsHint: "4321" });

    // Another origin without a new key: 422 credentials_required.
    const moved = await call(provider.PUT!, "PUT", admin.cookie, { endpoint: "https://other.example.test", model: "m", protocol: "openai_chat" });
    expect(moved.status).toBe(422);
    expect((await moved.json()).error.code).toBe("credentials_required");

    // Connection test: administrators only; the request goes to the Azure URL with the api-key header and no project data.
    expect((await call(test.POST!, "POST", analyst.cookie, {})).status).toBe(403);
    const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
    // The outbound guard resolves the host before calling fetch; listing it skips the DNS lookup (no network in tests).
    const savedHosts = process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS;
    process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS = "res-mdp.openai.azure.com";
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      seen.push({ url, headers: init?.headers as Record<string, string>, body: String(init?.body) });
      return new Response(JSON.stringify({ model: "gpt-4o-2024-08-06", choices: [{ finish_reason: "stop", message: { content: '{"ping":"ok"}' } }] }), { status: 200 });
    });
    try {
      const res = await call(test.POST!, "POST", admin.cookie, {});
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(KEY);
      expect(JSON.parse(text)).toMatchObject({ ok: true, model: "gpt-4o-2024-08-06", structured: true });
    } finally {
      vi.unstubAllGlobals();
      if (savedHosts === undefined) delete process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS;
      else process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS = savedHosts;
    }
    expect(seen[0]!.url).toBe("https://res-mdp.openai.azure.com/openai/deployments/gpt4o-reports/chat/completions?api-version=2024-10-21");
    expect(seen[0]!.headers["api-key"]).toBe(KEY);
    expect(seen[0]!.body).not.toMatch(/Analamanga|arrivals/);

    // Project setting: allowed + drafting context; administrators only for the write.
    expect((await call(projectAi.PUT!, "PUT", analyst.cookie, { context: { fr: "x" } }, { projectId: w.projectId })).status).toBe(403);
    const ctxPut = await call(projectAi.PUT!, "PUT", admin.cookie, { enabled: true, context: { fr: "Public : bailleurs.", en: "Audience: donors." } }, { projectId: w.projectId });
    expect(ctxPut.status).toBe(200);
    const got = await call(projectAi.GET!, "GET", analyst.cookie, undefined, { projectId: w.projectId });
    expect(await got.json()).toEqual({ projectId: w.projectId, enabled: true, context: { fr: "Public : bailleurs.", en: "Audience: donors.", mg: null, examples: null } });
    // Malagasy context and per-language style examples (ADR-0030), same JSON column.
    const mgPut = await call(projectAi.PUT!, "PUT", admin.cookie, { context: { mg: "Mpamatsy vola.", examples: { mg: "Nijanona ho marin-toerana ny fifamoivoizana." } } }, { projectId: w.projectId });
    expect(mgPut.status).toBe(200);
    expect((await (await call(projectAi.GET!, "GET", analyst.cookie, undefined, { projectId: w.projectId })).json()).context).toEqual({
      fr: null,
      en: null,
      mg: "Mpamatsy vola.",
      examples: { fr: null, en: null, mg: "Nijanona ho marin-toerana ny fifamoivoizana." },
    });
    expect((await call(projectAi.PUT!, "PUT", admin.cookie, { context: { de: "x" } }, { projectId: w.projectId })).status).toBe(422);
    expect((await call(projectAi.PUT!, "PUT", admin.cookie, { context: { fr: "x".repeat(2001) } }, { projectId: w.projectId })).status).toBe(422);
    expect((await call(projectAi.PUT!, "PUT", admin.cookie, {}, { projectId: w.projectId })).status).toBe(422);
  });

  it("caps the template upload while reading it, even without Content-Length, and refuses an archive bomb", async () => {
    const admin = await cookieFor([{ role: "administrator" }]);
    const templates = (await import("../../../web/app/api/(integrations)/integrations/report-templates/route")) as unknown as Record<string, Handler>;
    const chunk = new Uint8Array(1024 * 1024).fill(97);
    let sent = 0;
    // 20 MB streamed in chunks, no Content-Length: refused once the cap is passed, the rest is never read.
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= 20) return c.close();
        sent++;
        c.enqueue(chunk);
      },
    });
    const big = await templates.POST!(
      new Request(`${ORIGIN}/api/integrations/report-templates`, { method: "POST", headers: { cookie: admin.cookie, origin: ORIGIN, "content-type": "multipart/form-data; boundary=x" }, body, duplex: "half" } as RequestInit),
    );
    expect(big.status).toBe(422);
    expect((await big.json()).error.message).toBe("File too large");
    expect(sent).toBeLessThan(20);

    const bombZip = new (await import("pizzip")).default();
    bombZip.file("[Content_Types].xml", "<Types/>");
    bombZip.file("word/document.xml", new Uint8Array(60 * 1024 * 1024));
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bombZip.generate({ type: "nodebuffer", compression: "DEFLATE" }))], "bomb.docx"));
    const bomb = await templates.POST!(new Request(`${ORIGIN}/api/integrations/report-templates`, { method: "POST", headers: { cookie: admin.cookie, origin: ORIGIN }, body: form }));
    expect(bomb.status).toBe(422);
    expect((await bomb.json()).error.code).toBe("archive_too_large");
  });

  it("serves retention settings and erasure requests to administrators only (settings:manage)", async () => {
    const w = world();
    const admin = await cookieFor([{ role: "administrator" }]);
    const analyst = await cookieFor([{ role: "country_analyst", projectId: w.projectId }]);
    const retention = (await import("../../../web/app/api/(core)/core/retention/route")) as unknown as Record<string, Handler>;
    const subs = (await import("../../../web/app/api/(core)/core/retention/submissions/route")) as unknown as Record<string, Handler>;
    expect((await call(retention.GET!, "GET", null)).status).toBe(401);
    expect((await call(retention.GET!, "GET", analyst.cookie)).status).toBe(403);
    expect((await call(subs.POST!, "POST", analyst.cookie, { koboId: 1, reason: "Request REF-9" })).status).toBe(403);
    const list = await (await call(retention.GET!, "GET", admin.cookie)).json();
    expect(list.items.find((i: { projectId: string }) => i.projectId === w.projectId)).toMatchObject({ isDefault: true });
    const saved = await call(retention.PUT!, "PUT", admin.cookie, { projectId: w.projectId, aiLogDays: 30, rawPayloadMonths: null });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ isDefault: false, policy: { aiLogDays: 30, rawPayloadMonths: null } });
    expect((await call(retention.PUT!, "PUT", admin.cookie, { projectId: w.projectId, aiLogDays: 0 })).status).toBe(422);
    expect((await call(subs.GET!, "GET", admin.cookie, undefined, {}, "?koboId=abc")).status).toBe(422);
    expect(await (await call(subs.GET!, "GET", admin.cookie, undefined, {}, "?koboId=424242")).json()).toEqual({ items: [] });
    expect((await call(subs.POST!, "POST", admin.cookie, { koboId: 424242, reason: "Request REF-9" })).status).toBe(404);
  });
});

describe("route modules load", () => {
  it("exposes the expected handlers", async () => {
    const m = (await import("../../../web/app/api/(integrations)/integrations/reports/[id]/versions/route")) as Record<string, unknown>;
    expect(typeof m.GET).toBe("function");
    expect(typeof m.POST).toBe("function");
  });
});
