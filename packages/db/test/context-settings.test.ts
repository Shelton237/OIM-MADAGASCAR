import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { DEFAULT_DISCLAIMER, updateDisclaimerInputSchema } from "@mdp/shared";
import { getDisclaimer, listProjectRounds, updateDisclaimer } from "../src";
import { requirePermission } from "../src/http";
import { auditEvents, projects } from "../src/schema";
import type { Db } from "../src/client";
import { closeDb, describeDb, ensureCountry, makeProject, makeUser, openDb } from "./helpers";

describeDb("disclaimer and rounds", () => {
  let db: Db;
  let countryId: string;
  beforeAll(async () => {
    db = openDb();
    countryId = await ensureCountry(db, "DC");
  });
  afterAll(async () => closeDb(db));

  it("returns the default wording, then the configured one, with audit", async () => {
    expect(await getDisclaimer(db, countryId)).toEqual(DEFAULT_DISCLAIMER);
    const admin = (await makeUser(db, countryId, { roles: [{ role: "administrator" }] })).user;
    const res = await updateDisclaimer(db, countryId, { fr: "Texte FR" }, { id: admin.id, email: admin.email }, {});
    expect(res).toEqual({ fr: "Texte FR", en: DEFAULT_DISCLAIMER.en });
    expect((await updateDisclaimer(db, countryId, { fr: "" }, { id: admin.id, email: admin.email })).fr).toBe(DEFAULT_DISCLAIMER.fr);
    const ev = (await db.select().from(auditEvents)).filter((e) => e.action === "settings.disclaimer.update" && e.actorId === admin.id);
    expect(ev).toHaveLength(2);
  });

  it("restricts writing to administrators and validates the body", async () => {
    const analyst = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: (await makeProject(db, countryId)).id }] })).user;
    expect(() => requirePermission(analyst, "settings:manage")).toThrow();
    expect(updateDisclaimerInputSchema.safeParse({ text: {} }).success).toBe(false);
    expect(updateDisclaimerInputSchema.safeParse({ text: { fr: "x".repeat(1001) } }).success).toBe(false);
  });

  it("reads rounds from the project settings, only for readable projects", async () => {
    const p = await makeProject(db, countryId);
    const member = (await makeUser(db, countryId, { roles: [{ role: "hq_reviewer", projectId: p.id }] })).user;
    const outsider = (await makeUser(db, countryId)).user;
    expect(await listProjectRounds(db, member, p.id)).toEqual([]);
    const round = { id: "round-1", label: "Round 1 · 2 mars-2 juin 2026 · publié", from: "2026-03-02", to: "2026-06-02", status: "published" };
    await db.update(projects).set({ settings: { rounds: [round, { bad: true }] } }).where(eq(projects.id, p.id));
    expect(await listProjectRounds(db, member, p.id)).toEqual([round]);
    await expect(listProjectRounds(db, outsider, p.id)).rejects.toMatchObject({ code: "not_found" });
  });
});
