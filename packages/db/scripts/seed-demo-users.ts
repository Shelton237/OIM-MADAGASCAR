/**
 * Creates one demonstration account per role on the demo project (idempotent).
 * Generated passwords are written ONLY to the file named by DEMO_USERS_FILE (mode 600), never printed.
 * Usage: DEMO_SEED=1 DEMO_USERS_FILE=/path pnpm --filter @mdp/db exec tsx scripts/seed-demo-users.ts [--reset]
 */
import { chmodSync, writeFileSync } from "node:fs";
import { and, eq, inArray } from "drizzle-orm";
import { DEFAULT_AUTH_POLICY, type Role } from "@mdp/shared";
import { recordAudit } from "../src/audit";
import { closeDb, createDb } from "../src/client";
import { generatePassword, hashPassword } from "../src/passwords";
import { countries, memberships, projects, users } from "../src/schema";

if (process.env.DEMO_SEED !== "1") {
  console.error("Set DEMO_SEED=1 to confirm demonstration data");
  process.exit(1);
}
const url = process.env.DATABASE_URL;
const outFile = process.env.DEMO_USERS_FILE;
if (!url || !outFile) {
  console.error("DATABASE_URL and DEMO_USERS_FILE are required");
  process.exit(1);
}

// Fictitious people with Malagasy names, so screens read like a real mission; emails stay on the reserved ".test" domain.
const ACCOUNTS: { email: string; name: string; role: Role; projectScoped: boolean }[] = [
  { email: "admin@demo.mdp.test", name: "Haingo Rasoanaivo", role: "administrator", projectScoped: false },
  { email: "chef-projet@demo.mdp.test", name: "Tojo Randriamanana", role: "project_manager", projectScoped: true },
  { email: "analyste@demo.mdp.test", name: "Fanja Rakotoarisoa", role: "country_analyst", projectScoped: true },
  { email: "validateur@demo.mdp.test", name: "Claire Moreau", role: "hq_reviewer", projectScoped: true },
];

const reset = process.argv.includes("--reset");
const db = createDb(url, { max: 2 });
try {
  const [mg] = await db.select().from(countries).where(eq(countries.code, "MG"));
  if (!mg) throw new Error("country MG missing");
  const emails = ACCOUNTS.map((a) => a.email);

  if (reset) {
    const found = await db.select().from(users).where(inArray(users.email, emails));
    for (const u of found) {
      await db.delete(memberships).where(eq(memberships.userId, u.id));
      await db.update(users).set({ status: "disabled" } as never).where(eq(users.id, u.id));
    }
    console.log(`Demo accounts disabled: ${found.length}`);
  } else {
    const [project] = await db.select().from(projects).where(and(eq(projects.countryId, mg.id), eq(projects.code, "mpox-demo")));
    if (!project) throw new Error("demo project mpox-demo missing: run db:seed-demo first");
    const lines: string[] = [];
    for (const a of ACCOUNTS) {
      const [existing] = await db.select().from(users).where(eq(users.email, a.email));
      if (existing) {
        // Keep the account and its password; only refresh the display name if it changed.
        if (existing.name !== a.name) await db.update(users).set({ name: a.name }).where(eq(users.id, existing.id));
        continue;
      }
      const password = generatePassword(DEFAULT_AUTH_POLICY);
      const [user] = await db
        .insert(users)
        .values({ countryId: mg.id, email: a.email, name: a.name, passwordHash: await hashPassword(password), passwordChangedAt: new Date(), mustChangePassword: false })
        .returning();
      await db.insert(memberships).values({ userId: user!.id, projectId: a.projectScoped ? project.id : null, role: a.role });
      await recordAudit(db, { actor: null, countryId: mg.id, action: "user.create", entityType: "user", entityId: user!.id, next: { email: a.email, role: a.role, source: "demo" } });
      lines.push(`${a.role}\t${a.email}\t${password}`);
    }
    if (lines.length) {
      writeFileSync(outFile, `${lines.join("\n")}\n`, { mode: 0o600 });
      chmodSync(outFile, 0o600);
    }
    console.log(`Demo accounts created: ${lines.length}`);
  }
} finally {
  await closeDb(db);
}
