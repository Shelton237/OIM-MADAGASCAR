import { describe, expect, it } from "vitest";
import { migrationTimeouts } from "../src/migrate";

describe("migration timeouts", () => {
  it("defaults to a short lock wait and a long statement limit", () => {
    expect(migrationTimeouts({})).toEqual({ lockTimeout: "5s", statementTimeout: "15min" });
  });

  it("reads PostgreSQL durations from the environment", () => {
    expect(migrationTimeouts({ MIGRATION_LOCK_TIMEOUT: "10s", MIGRATION_STATEMENT_TIMEOUT: "0" })).toEqual({ lockTimeout: "10s", statementTimeout: "0" });
    expect(migrationTimeouts({ MIGRATION_LOCK_TIMEOUT: " 2500ms " }).lockTimeout).toBe("2500ms");
  });

  it("rejects anything that is not a duration (the value reaches set_config)", () => {
    expect(() => migrationTimeouts({ MIGRATION_LOCK_TIMEOUT: "5s; DROP TABLE x" })).toThrow(/MIGRATION_LOCK_TIMEOUT/);
    expect(() => migrationTimeouts({ MIGRATION_STATEMENT_TIMEOUT: "forever" })).toThrow(/MIGRATION_STATEMENT_TIMEOUT/);
  });
});
