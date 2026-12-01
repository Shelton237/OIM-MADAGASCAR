import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memberships, users, type Db } from "@mdp/db";
import {
  DEFAULT_QUARANTINE_WATCH,
  DEFAULT_QUARANTINE_WATCH_CRON,
  planQuarantineNotices,
  quarantineMessage,
  quarantineRecipients,
  quarantineWatchConfig,
  quarantineWatchCron,
  runQuarantineWatch,
  stepOf,
  type OpenPlace,
} from "../src/quarantine-watch";
import { closeDb, describeDb, ensureCountry, makeAdmin, makeProject, openDb, TEST_URL } from "./helpers";

const NOW = new Date("2026-12-01T12:00:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const place = (id: string, hoursAgo: number, over: Partial<OpenPlace> = {}): OpenPlace => ({ id, countryId: "c1", projectIds: ["p1"], occurrences: 3, firstSeenAt: ago(hoursAgo), ...over });

describe("quarantine watch: configuration", () => {
  it("reads the delays and falls back to 24 h and 48 h on a missing, invalid or inconsistent value", () => {
    expect(quarantineWatchConfig({})).toEqual(DEFAULT_QUARANTINE_WATCH);
    expect(quarantineWatchConfig({ QUARANTINE_REMINDER_HOURS: "6", QUARANTINE_ESCALATION_HOURS: "12" })).toEqual({ reminderHours: 6, escalationHours: 12 });
    expect(quarantineWatchConfig({ QUARANTINE_REMINDER_HOURS: "abc", QUARANTINE_ESCALATION_HOURS: "0" })).toEqual(DEFAULT_QUARANTINE_WATCH);
    // An escalation that would not come after the reminder is not a configuration: defaults.
    expect(quarantineWatchConfig({ QUARANTINE_REMINDER_HOURS: "48", QUARANTINE_ESCALATION_HOURS: "24" })).toEqual(DEFAULT_QUARANTINE_WATCH);
  });

  it("schedules every hour unless told otherwise", () => {
    expect(quarantineWatchCron({})).toBe(DEFAULT_QUARANTINE_WATCH_CRON);
    expect(quarantineWatchCron({ QUARANTINE_WATCH_CRON: " " })).toBe(DEFAULT_QUARANTINE_WATCH_CRON);
    expect(quarantineWatchCron({ QUARANTINE_WATCH_CRON: "*/30 * * * *" })).toBe("*/30 * * * *");
    expect(quarantineWatchCron({ QUARANTINE_WATCH_CRON: "OFF" })).toBeNull();
  });
});

describe("quarantine watch: plan", () => {
  it("puts a label in the step of its age, at the hour exactly", () => {
    expect(stepOf(ago(0), NOW, DEFAULT_QUARANTINE_WATCH)).toBe("new");
    expect(stepOf(ago(23.9), NOW, DEFAULT_QUARANTINE_WATCH)).toBe("new");
    expect(stepOf(ago(24), NOW, DEFAULT_QUARANTINE_WATCH)).toBe("reminder");
    expect(stepOf(ago(47.9), NOW, DEFAULT_QUARANTINE_WATCH)).toBe("reminder");
    expect(stepOf(ago(48), NOW, DEFAULT_QUARANTINE_WATCH)).toBe("escalation");
  });

  it("gives one notice per project and step, with the counts of the step and of everything open", () => {
    const notices = planQuarantineNotices([place("a", 2), place("b", 5, { occurrences: 10 }), place("c", 30), place("d", 100, { occurrences: 1 })], NOW, DEFAULT_QUARANTINE_WATCH);
    expect(notices.map((n) => [n.step, n.places, n.submissions, n.oldestHours])).toEqual([
      ["new", 2, 13, 5],
      ["reminder", 1, 3, 30],
      ["escalation", 1, 1, 100],
    ]);
    expect(notices.every((n) => n.openPlaces === 4 && n.openSubmissions === 17 && n.projectId === "p1")).toBe(true);
    // The newest label of the step names the message.
    expect(notices.map((n) => n.dedupeKey)).toEqual(["quarantine:new:p1:a", "quarantine:reminder:p1:c", "quarantine:escalation:p1:d"]);
  });

  it("keeps the same key while nothing new reaches a step, and changes it when a label does", () => {
    const first = planQuarantineNotices([place("a", 2)], NOW, DEFAULT_QUARANTINE_WATCH);
    const later = planQuarantineNotices([place("a", 2)], new Date(NOW.getTime() + 3_600_000), DEFAULT_QUARANTINE_WATCH);
    expect(later[0]?.dedupeKey).toBe(first[0]?.dedupeKey);
    const withNew = planQuarantineNotices([place("a", 2), place("z", 1)], NOW, DEFAULT_QUARANTINE_WATCH);
    expect(withNew[0]?.dedupeKey).toBe("quarantine:new:p1:z");
    // The newer label is resolved: back to a key already sent, so nothing is said again.
    expect(planQuarantineNotices([place("a", 2)], NOW, DEFAULT_QUARANTINE_WATCH)[0]?.dedupeKey).toBe(first[0]?.dedupeKey);
  });

  it("tells each project of a shared label, and files a label without project under its country", () => {
    const notices = planQuarantineNotices([place("a", 1, { projectIds: ["p1", "p2"] }), place("b", 1, { projectIds: [] })], NOW, DEFAULT_QUARANTINE_WATCH);
    expect(notices.map((n) => [n.projectId, n.dedupeKey]).sort()).toEqual([
      [null, "quarantine:new:c1:b"],
      ["p1", "quarantine:new:p1:a"],
      ["p2", "quarantine:new:p2:a"],
    ].sort());
    expect(planQuarantineNotices([], NOW, DEFAULT_QUARANTINE_WATCH)).toEqual([]);
  });

  it("escalates to the project managers and never writes a label in a message", () => {
    expect(quarantineRecipients("new")).toEqual(quarantineRecipients("reminder"));
    expect(quarantineRecipients("new")).not.toContainEqual({ kind: "role", role: "project_manager" });
    expect(quarantineRecipients("escalation")).toContainEqual({ kind: "role", role: "project_manager" });
    expect(quarantineRecipients("escalation")).toContainEqual({ kind: "administrators" });

    const [n] = planQuarantineNotices([place("a", 50, { occurrences: 1 })], NOW, DEFAULT_QUARANTINE_WATCH);
    const m = quarantineMessage(n!, "Suivi Mpox");
    expect(m.subject).toBe("[MDP] Escalation: places unresolved (Suivi Mpox): 1");
    expect(m.text).toContain("1 place label has been waiting for more than 50 hours (Suivi Mpox): 1 submission is still out of the figures.");
    expect(m.text).toContain("1 lieu attend depuis plus de 50 heures (Suivi Mpox) : 1 fiche reste hors des chiffres.");
    const [fresh] = planQuarantineNotices([place("a", 1), place("b", 2)], NOW, DEFAULT_QUARANTINE_WATCH);
    expect(quarantineMessage(fresh!, null).text).toContain("2 nouveaux lieux ne sont pas reconnus : 6 fiches sont en attente.");
  });
});

describeDb("quarantine watch: outbox", () => {
  let db: Db;
  let countryId: string;
  let projectId: string;
  let adminId: string;
  let analystId: string;
  let managerId: string;

  const member = async (role: "country_analyst" | "project_manager") => {
    const [u] = await db.insert(users).values({ countryId, email: `${role}-${randomUUID().slice(0, 8)}@example.test`, name: role, passwordHash: "x", passwordChangedAt: new Date() }).returning();
    await db.insert(memberships).values({ userId: u!.id, role, projectId });
    return u!.id;
  };
  const quarantine = async (firstSeenAt: Date, status = "open") => {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO location_quarantine (id, country_id, location_key, label, project_ids, occurrences, status, first_seen_at)
      VALUES (${id}, ${countryId}, ${`key-${id}`}, 'Synthetic place', ARRAY[${projectId}]::uuid[], 4, ${status}, ${firstSeenAt.toISOString()}::timestamptz)`);
    return id;
  };
  const outbox = async () =>
    (await db.execute(sql`SELECT user_id, priority, source, event, payload, dedupe_key FROM notification_outbox WHERE project_id = ${projectId} ORDER BY id`)).rows as {
      user_id: string;
      priority: string;
      source: string;
      event: string;
      payload: { subject: string; text: string; link: string };
      dedupe_key: string;
    }[];

  beforeAll(async () => {
    if (!TEST_URL) return;
    db = openDb();
    countryId = await ensureCountry(db, "QW");
    projectId = (await makeProject(db, countryId)).id;
    adminId = (await makeAdmin(db, countryId)).id;
    analystId = await member("country_analyst");
    managerId = await member("project_manager");
  });
  afterAll(async () => {
    if (db) await closeDb(db);
  });

  it("notifies once, reminds once, escalates once, and stays silent in between and after the label is resolved", async () => {
    const id = await quarantine(ago(1));
    await quarantine(ago(200), "resolved");

    await runQuarantineWatch(db, { now: NOW, config: DEFAULT_QUARANTINE_WATCH });
    let rows = await outbox();
    expect(rows.map((r) => r.user_id).sort()).toEqual([adminId, analystId].sort());
    expect(rows.every((r) => r.source === "ingestion" && r.event === "ingestion_failure" && r.priority === "normal")).toBe(true);
    expect(rows[0]?.payload.link).toBe("/admin/geo");
    expect(rows[0]?.payload.subject).toBe("[MDP] Places to resolve (Synthetic project): 1");
    // Counts only: the label typed by the enumerator is never sent.
    expect(JSON.stringify(rows.map((r) => r.payload))).not.toContain("Synthetic place");

    // An hour later, nothing new.
    await runQuarantineWatch(db, { now: new Date(NOW.getTime() + 3_600_000), config: DEFAULT_QUARANTINE_WATCH });
    expect(await outbox()).toHaveLength(2);

    // A day later: the reminder, to the same two people.
    await runQuarantineWatch(db, { now: new Date(NOW.getTime() + 24 * 3_600_000), config: DEFAULT_QUARANTINE_WATCH });
    await runQuarantineWatch(db, { now: new Date(NOW.getTime() + 25 * 3_600_000), config: DEFAULT_QUARANTINE_WATCH });
    rows = await outbox();
    expect(rows).toHaveLength(4);
    expect(rows.slice(2).every((r) => r.dedupe_key.startsWith(`quarantine:reminder:${projectId}:${id}|`))).toBe(true);

    // Two days later: the escalation reaches the project manager too, as a critical message.
    await runQuarantineWatch(db, { now: new Date(NOW.getTime() + 48 * 3_600_000), config: DEFAULT_QUARANTINE_WATCH });
    await runQuarantineWatch(db, { now: new Date(NOW.getTime() + 72 * 3_600_000), config: DEFAULT_QUARANTINE_WATCH });
    rows = await outbox();
    expect(rows).toHaveLength(7);
    const escalation = rows.slice(4);
    expect(escalation.map((r) => r.user_id).sort()).toEqual([adminId, analystId, managerId].sort());
    expect(escalation.every((r) => r.priority === "critical")).toBe(true);

    // Resolved: it leaves the open set and is never mentioned again.
    await db.execute(sql`UPDATE location_quarantine SET status = 'resolved' WHERE id = ${id}`);
    await runQuarantineWatch(db, { now: new Date(NOW.getTime() + 96 * 3_600_000), config: DEFAULT_QUARANTINE_WATCH });
    expect(await outbox()).toHaveLength(7);
  });
});
