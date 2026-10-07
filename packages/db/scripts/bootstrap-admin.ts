/**
 * Creates the initial administrator on a fresh database (production-safe, idempotent).
 * The generated password is written ONLY to the file named by BOOTSTRAP_PASSWORD_FILE (mode 600),
 * never printed. The account must change it at first login.
 *
 * Usage: BOOTSTRAP_ADMIN_EMAIL=... BOOTSTRAP_ADMIN_NAME=... BOOTSTRAP_PASSWORD_FILE=/path pnpm db:bootstrap-admin
 */
import { chmodSync, writeFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { DEFAULT_AUTH_POLICY } from "@mdp/shared";
import { recordAudit } from "../src/audit";
import { closeDb, createDb } from "../src/client";
import { generatePassword, hashPassword } from "../src/passwords";
import { countries, memberships, users } from "../src/schema";

const url = process.env.DATABASE_URL;
const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
const name = process.env.BOOTSTRAP_ADMIN_NAME?.trim() || "Administrator";
const passwordFile = process.env.BOOTSTRAP_PASSWORD_FILE;
if (!url || !email || !passwordFile) {
  console.error("DATABASE_URL, BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_PASSWORD_FILE are required");
  process.exit(1);
}

const db = createDb(url, { max: 2 });
try {
  const [mg] = await db.select().from(countries).where(eq(countries.code, "MG"));
  if (!mg) throw new Error("Run db:migrate first (country MG missing)");
  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing) {
    console.log("Administrator already exists; nothing to do.");
  } else {
    const password = generatePassword(DEFAULT_AUTH_POLICY);
    const [user] = await db
      .insert(users)
      .values({ countryId: mg.id, email, name, passwordHash: await hashPassword(password), passwordChangedAt: new Date(), mustChangePassword: true })
      .returning();
    await db.insert(memberships).values({ userId: user!.id, projectId: null, role: "administrator" });
    await recordAudit(db, { actor: null, countryId: mg.id, action: "user.create", entityType: "user", entityId: user!.id, next: { email, role: "administrator", source: "bootstrap" } });
    writeFileSync(passwordFile, `${password}\n`, { mode: 0o600 });
    chmodSync(passwordFile, 0o600);
    console.log(`Administrator created. Initial password written to ${passwordFile} (must be changed at first login).`);
  }
} finally {
  await closeDb(db);
}
