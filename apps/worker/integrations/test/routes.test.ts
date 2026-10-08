import { describe, expect, it } from "vitest";
import { login } from "@mdp/db";
import { makeUser, strongPassword } from "../../../../packages/db/test/helpers";
import { describeDb, useWorld } from "./db-helpers";
import { docxText, makeDocx, PERIOD } from "./fixtures";
import { processNextReportRun, uploadTemplate } from "../src";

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
});

describe("route modules load", () => {
  it("exposes the expected handlers", async () => {
    const m = (await import("../../../web/app/api/(integrations)/integrations/reports/[id]/versions/route")) as Record<string, unknown>;
    expect(typeof m.GET).toBe("function");
    expect(typeof m.POST).toBe("function");
  });
});
