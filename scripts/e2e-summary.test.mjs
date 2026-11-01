import assert from "node:assert/strict";
import { test } from "node:test";
import { flatten, parseArgs, summarize } from "./e2e-summary.mjs";

/** Shape of the Playwright JSON reporter, reduced to what the summary reads. */
const report = {
  stats: { startTime: "2026-11-01T10:00:00.000Z", duration: 125_400, expected: 2, unexpected: 1, flaky: 1, skipped: 1 },
  suites: [
    {
      title: "auth.spec.ts",
      file: "auth.spec.ts",
      specs: [],
      suites: [
        {
          title: "Authentication",
          file: "auth.spec.ts",
          specs: [
            { title: "signs in", tests: [{ projectName: "chromium", status: "expected", results: [{ status: "passed", duration: 1500 }] }] },
            {
              title: "wrong password",
              tests: [{ projectName: "chromium", status: "unexpected", results: [{ status: "failed", duration: 900, error: { message: "expect(received).toHaveText()\nExpected: x" } }] }],
            },
            {
              title: "flaky one",
              tests: [{ projectName: "chromium", status: "flaky", results: [{ status: "failed", duration: 400, error: { message: "Timeout | pipe" } }, { status: "passed", duration: 300 }] }],
            },
          ],
        },
      ],
    },
    {
      title: "isolation.spec.ts",
      file: "isolation.spec.ts",
      specs: [{ title: "other project", tests: [{ projectName: "chromium", status: "skipped", results: [{ status: "skipped", duration: 0 }] }] }],
      suites: [],
    },
    { title: "global.setup.ts", file: "global.setup.ts", specs: [{ title: "setup", tests: [{ projectName: "setup", status: "expected", results: [{ status: "passed", duration: 70_000 }] }] }] },
  ],
};

test("flatten lists one row per test with file, nested titles, status and duration", () => {
  const rows = flatten(report);
  assert.equal(rows.length, 5);
  const wrong = rows.find((r) => r.title === "Authentication › wrong password");
  assert.ok(wrong);
  assert.equal(wrong.file, "auth.spec.ts");
  assert.equal(wrong.status, "unexpected");
  assert.equal(wrong.error, "expect(received).toHaveText()");
  const flaky = rows.find((r) => r.title === "Authentication › flaky one");
  assert.equal(flaky.attempts, 2);
  assert.equal(flaky.durationMs, 700);
  const other = rows.find((r) => r.file === "isolation.spec.ts");
  assert.equal(other.title, "other project");
  assert.equal(other.status, "skipped");
});

test("summarize writes a French Markdown record with verdict, counts, per-file tables and failures", () => {
  const { markdown, counts, verdict, total } = summarize(report, {
    version: "1.4.0",
    date: "2026-11-01",
    commit: "abc123def456",
    runUrl: "https://example.test/run/1",
    environment: "CI",
  });
  assert.equal(total, 5);
  assert.deepEqual(counts, { expected: 2, unexpected: 1, flaky: 1, skipped: 1 });
  assert.equal(verdict, "ÉCHEC");
  assert.match(markdown, /^# Recette E2E - version 1\.4\.0 - 2026-11-01/);
  assert.match(markdown, /\| Verdict \| \*\*ÉCHEC\*\* \|/);
  assert.match(markdown, /\| Commit \| `abc123def456` \|/);
  assert.match(markdown, /\| Durée totale \| 2 min 5 s \|/);
  assert.match(markdown, /### auth\.spec\.ts/);
  assert.match(markdown, /\| Authentication › wrong password \| Échec \| 900 ms \| 1 \|/);
  assert.match(markdown, /\| Authentication › flaky one \| Instable \(réussi après reprise\) \| 700 ms \| 2 \|/);
  assert.match(markdown, /## Échecs\n\n- \*\*auth\.spec\.ts\*\* › Authentication › wrong password : expect\(received\)\.toHaveText\(\)/);
  assert.match(markdown, /## Scénarios ignorés\n\n- isolation\.spec\.ts › other project/);
  // Pipes inside titles or messages never break the tables.
  assert.doesNotMatch(markdown, /Timeout \| pipe/);
});

test("summarize reports a success when nothing failed", () => {
  const ok = { stats: { duration: 10 }, suites: [{ title: "a.spec.ts", file: "a.spec.ts", specs: [{ title: "t", tests: [{ status: "expected", results: [{ status: "passed", duration: 10 }] }] }] }] };
  const { verdict, markdown } = summarize(ok, { version: "0.0.0", date: "2026-01-01" });
  assert.equal(verdict, "RÉUSSITE");
  assert.match(markdown, /## Échecs\n\nAucun\./);
  assert.doesNotMatch(markdown, /\| Commit \|/);
});

test("parseArgs reads --key value pairs and bare flags", () => {
  assert.deepEqual(parseArgs(["--version", "1.2.3", "--date", "2026-11-01", "--verbose", "--out", "x.md"]), {
    version: "1.2.3",
    date: "2026-11-01",
    verbose: "true",
    out: "x.md",
  });
});
